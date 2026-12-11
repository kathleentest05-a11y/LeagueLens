// Request authentication (FR-1.1, TDD 2.2): parse the bearer header, verify
// the Firebase ID token, and map the Firebase identity to a LeagueLens User.
// Runs once per request in the context factory; field-level enforcement
// lives in field-auth.ts.

import type { PrismaClient } from '../generated/prisma/client';
import { AccountConflictError, InvalidCredentialsError } from './errors';
import type { TokenVerifier, VerifiedIdentity } from './token-verifier';

export type { TokenVerifier, VerifiedIdentity } from './token-verifier';

export interface AuthContext {
  userId: string | null;
  firebaseUid: string | null;
}

interface ProvisionedUser {
  id: string;
  firebaseUid: string | null;
  email: string;
  displayName: string | null;
  authProvider: string;
}

const BEARER_PATTERN = /^Bearer +(\S+)$/i;

/**
 * Returns the bearer token, or null when no Authorization header was sent.
 * A header that is present but malformed is an error, not anonymous access.
 */
export function extractBearerToken(header: string | string[] | undefined): string | null {
  if (Array.isArray(header)) {
    throw InvalidCredentialsError('Multiple Authorization headers', 'MALFORMED_HEADER');
  }
  const value = header?.trim();
  if (!value) return null;
  const match = BEARER_PATTERN.exec(value);
  if (!match) {
    throw InvalidCredentialsError(
      'Authorization header must be "Bearer <Firebase ID token>"',
      'MALFORMED_HEADER',
    );
  }
  return match[1];
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Find-or-create the User for a verified Firebase identity.
 *
 * Reads first and only writes on first sign-in or when the token's email/name
 * changed, so steady-state requests cost one indexed read. If the email is
 * already on another row (Firebase account deleted and recreated, emulator
 * reset), the row is relinked to the new uid only when Firebase says the
 * email is verified; otherwise anyone could sign up with a victim's address
 * and inherit their data.
 */
export async function provisionUser(
  identity: VerifiedIdentity,
  prisma: PrismaClient,
): Promise<ProvisionedUser> {
  if (!identity.email) {
    throw InvalidCredentialsError('Account has no email address', 'INVALID_TOKEN');
  }
  const email = identity.email.trim().toLowerCase();
  const firebaseUid = identity.uid;

  const existing = await prisma.user.findUnique({ where: { firebaseUid } });
  if (existing) {
    const data: { email?: string; displayName?: string } = {};
    if (existing.email.toLowerCase() !== email) data.email = email;
    if (identity.name && identity.name !== existing.displayName) data.displayName = identity.name;
    if (Object.keys(data).length === 0) return existing;
    try {
      return await prisma.user.update({ where: { id: existing.id }, data });
    } catch (error) {
      if (isUniqueViolation(error)) return existing;
      throw error;
    }
  }

  try {
    return await prisma.user.create({
      data: { firebaseUid, email, displayName: identity.name, authProvider: 'firebase' },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;

    const raced = await prisma.user.findUnique({ where: { firebaseUid } });
    if (raced) return raced;

    const byEmail = await prisma.user.findUnique({ where: { email } });
    if (!byEmail) throw error;
    if (byEmail.authProvider !== 'firebase' || !identity.emailVerified) {
      throw AccountConflictError();
    }
    return prisma.user.update({
      where: { id: byEmail.id },
      data: { firebaseUid, ...(identity.name ? { displayName: identity.name } : {}) },
    });
  }
}

/**
 * Build the auth part of the GraphQL context. No header → anonymous (public
 * fields still work). Bad header/token → the whole request fails with 401 so
 * the client refreshes or signs in instead of silently seeing a logged-out view.
 */
export async function createAuthContext(
  authHeader: string | string[] | undefined,
  verifier: TokenVerifier,
  prisma: PrismaClient,
): Promise<AuthContext> {
  const token = extractBearerToken(authHeader);
  if (token === null) {
    return { userId: null, firebaseUid: null };
  }
  const identity = await verifier.verifyToken(token);
  const user = await provisionUser(identity, prisma);
  return { userId: user.id, firebaseUid: identity.uid };
}
