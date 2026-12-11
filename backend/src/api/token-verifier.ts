// Firebase ID-token verification (FR-1.1), implemented on `jose` per
// Firebase's documented third-party verification rules:
// https://firebase.google.com/docs/auth/admin/verify-id-tokens#verify_id_tokens_using_a_third-party_jwt_library
//
// Production: RS256 signature against Google's rotating public keys (fetched
// and cached by jose's remote JWKS), iss/aud bound to the project, exp/iat/
// auth_time sanity, non-empty sub <= 128 chars.
// Emulator: the Auth emulator issues unsigned (alg "none") tokens; the same
// claim rules apply, and loadFirebaseAuthConfig() only allows emulator mode
// for demo- projects, so these can never pass for a real project.
//
// Revocation is intentionally not checked (it needs an Admin API round trip
// and a service account); tokens are short-lived (1h).

import {
  UnsecuredJWT,
  createRemoteJWKSet,
  decodeProtectedHeader,
  errors as joseErrors,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';
import type { FirebaseAuthConfig } from '../shared/firebase-config';
import { AuthUnavailableError, InvalidCredentialsError } from './errors';

export const GOOGLE_SECURETOKEN_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

// Firebase ID tokens are ~1KB (custom claims are capped at 1000 bytes).
export const MAX_TOKEN_LENGTH = 8192;
export const DEFAULT_ALLOWED_SIGN_IN_PROVIDERS = ['password', 'google.com'] as const;
const MAX_UID_LENGTH = 128;

export interface VerifiedIdentity {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  signInProvider: string | null;
}

export interface TokenVerifier {
  /** Verify a Firebase ID token. Throws a typed GraphQLError on failure. */
  verifyToken(token: string): Promise<VerifiedIdentity>;
}

export interface FirebaseTokenVerifierOptions {
  config: FirebaseAuthConfig;
  /** Key resolver; defaults to Google's remote JWKS (production mode only). */
  keys?: JWTVerifyGetKey;
  clockToleranceSeconds?: number;
  allowedSignInProviders?: readonly string[];
  /** Current time in epoch seconds (tests). */
  now?: () => number;
}

const INVALID_TOKEN_ERRORS = [
  joseErrors.JWSInvalid,
  joseErrors.JWTInvalid,
  joseErrors.JWTClaimValidationFailed,
  joseErrors.JWSSignatureVerificationFailed,
  joseErrors.JOSEAlgNotAllowed,
  joseErrors.JOSENotSupported,
  joseErrors.JWKSNoMatchingKey,
  joseErrors.JWKSMultipleMatchingKeys,
];

function safeDecodeHeader(token: string): { kid?: unknown } | undefined {
  try {
    return decodeProtectedHeader(token);
  } catch {
    return undefined;
  }
}

function invalid(): never {
  throw InvalidCredentialsError('Invalid ID token', 'INVALID_TOKEN');
}

export class FirebaseTokenVerifier implements TokenVerifier {
  private readonly config: FirebaseAuthConfig;
  private readonly clockTolerance: number;
  private readonly allowedProviders: ReadonlySet<string>;
  private readonly now: () => number;
  private keys: JWTVerifyGetKey | undefined;

  constructor(options: FirebaseTokenVerifierOptions) {
    this.config = options.config;
    this.keys = options.keys;
    this.clockTolerance = options.clockToleranceSeconds ?? 5;
    this.allowedProviders = new Set(
      options.allowedSignInProviders ?? DEFAULT_ALLOWED_SIGN_IN_PROVIDERS,
    );
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  async verifyToken(token: string): Promise<VerifiedIdentity> {
    if (typeof token !== 'string' || token.trim() === '' || token.length > MAX_TOKEN_LENGTH) {
      invalid();
    }
    const payload = await this.verifySignatureAndStandardClaims(token);
    return this.toIdentity(payload);
  }

  private async verifySignatureAndStandardClaims(token: string): Promise<JWTPayload> {
    const { projectId } = this.config;
    const options = {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      clockTolerance: this.clockTolerance,
      currentDate: new Date(this.now() * 1000),
      requiredClaims: ['sub', 'iat', 'exp', 'auth_time'],
    };
    try {
      if (this.config.mode === 'emulator') {
        return UnsecuredJWT.decode(token, options).payload;
      }
      if (typeof safeDecodeHeader(token)?.kid !== 'string') {
        invalid();
      }
      this.keys ??= createRemoteJWKSet(new URL(GOOGLE_SECURETOKEN_JWKS_URL));
      const { payload } = await jwtVerify(token, this.keys, { ...options, algorithms: ['RS256'] });
      return payload;
    } catch (error) {
      if (error instanceof joseErrors.JWTExpired) {
        throw InvalidCredentialsError('ID token has expired', 'TOKEN_EXPIRED');
      }
      if (INVALID_TOKEN_ERRORS.some((cls) => error instanceof cls)) {
        invalid();
      }
      if (error instanceof Error && 'extensions' in error) {
        throw error;
      }
      // Key fetch failures (network, timeout, non-200 from Google) are our
      // outage, not a bad credential: don't make clients sign users out.
      throw AuthUnavailableError();
    }
  }

  private toIdentity(payload: JWTPayload): VerifiedIdentity {
    const now = this.now();
    const { sub, iat, auth_time: authTime } = payload as JWTPayload & { auth_time?: unknown };

    if (typeof sub !== 'string' || sub.length === 0 || sub.length > MAX_UID_LENGTH) invalid();
    if (typeof iat !== 'number' || iat > now + this.clockTolerance) invalid();
    if (typeof authTime !== 'number' || authTime > now + this.clockTolerance) invalid();

    const firebase = payload.firebase as { sign_in_provider?: unknown } | undefined;
    const signInProvider =
      typeof firebase?.sign_in_provider === 'string' ? firebase.sign_in_provider : null;
    if (!signInProvider || !this.allowedProviders.has(signInProvider)) invalid();

    const email = typeof payload.email === 'string' && payload.email !== '' ? payload.email : null;
    const name = typeof payload.name === 'string' && payload.name !== '' ? payload.name : null;
    return {
      uid: sub,
      email,
      emailVerified: payload.email_verified === true,
      name,
      signInProvider,
    };
  }
}
