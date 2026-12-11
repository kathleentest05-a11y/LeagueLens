import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthContext, extractBearerToken, provisionUser } from './auth';
import { ErrorCode } from './errors';
import type { TokenVerifier, VerifiedIdentity } from './token-verifier';
import type { PrismaClient } from '../generated/prisma/client';

type Row = {
  id: string;
  firebaseUid: string | null;
  email: string;
  displayName: string | null;
  authProvider: string;
};

const identity = (overrides: Partial<VerifiedIdentity> = {}): VerifiedIdentity => ({
  uid: 'uid-1',
  email: 'fan@example.com',
  emailVerified: true,
  name: 'Fan One',
  signInProvider: 'google.com',
  ...overrides,
});

const row = (overrides: Partial<Row> = {}): Row => ({
  id: 'user-1',
  firebaseUid: 'uid-1',
  email: 'fan@example.com',
  displayName: 'Fan One',
  authProvider: 'firebase',
  ...overrides,
});

const uniqueViolation = () =>
  Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

// In-memory fake for the three user operations provisioning uses. It
// enforces the real unique constraints (firebaseUid, email) so conflict
// paths behave like Postgres rather than like hand-rolled mock returns.
function fakePrisma(initial: Row[] = []) {
  const rows = initial.map((r) => ({ ...r }));
  const findUnique = vi.fn(async ({ where }: { where: Partial<Row> }) => {
    const [key, value] = Object.entries(where)[0];
    return rows.find((r) => r[key as keyof Row] === value) ?? null;
  });
  const assertUnique = (candidate: Row, selfId?: string) => {
    if (
      rows.some(
        (r) =>
          r.id !== selfId &&
          (r.email === candidate.email ||
            (candidate.firebaseUid && r.firebaseUid === candidate.firebaseUid)),
      )
    ) {
      throw uniqueViolation();
    }
  };
  const create = vi.fn(async ({ data }: { data: Omit<Row, 'id'> }) => {
    const created = { id: `user-${rows.length + 1}`, ...data } as Row;
    assertUnique(created);
    rows.push(created);
    return created;
  });
  const update = vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
    const existing = rows.find((r) => r.id === where.id);
    if (!existing) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
    const next = { ...existing, ...data };
    assertUnique(next, existing.id);
    Object.assign(existing, data);
    return existing;
  });
  return {
    prisma: { user: { findUnique, create, update } } as unknown as PrismaClient,
    rows,
    findUnique,
    create,
    update,
  };
}

const authError = (reason?: string) =>
  expect.objectContaining({
    extensions: expect.objectContaining({
      code: ErrorCode.UNAUTHENTICATED,
      ...(reason ? { reason } : {}),
      http: { status: 401 },
    }),
  });

describe('extractBearerToken', () => {
  it.each([undefined, '', '   '])('returns null when the header is absent (%j)', (header) => {
    expect(extractBearerToken(header)).toBeNull();
  });

  it.each([
    ['Bearer abc.def.ghi', 'abc.def.ghi'],
    ['bearer abc.def.ghi', 'abc.def.ghi'],
    ['BEARER abc.def.ghi', 'abc.def.ghi'],
    ['Bearer    abc.def.ghi  ', 'abc.def.ghi'],
  ])('extracts the token from %j (scheme is case-insensitive per RFC 7235)', (header, token) => {
    expect(extractBearerToken(header)).toBe(token);
  });

  it.each([
    'Bearer',
    'Bearer ',
    'Basic dXNlcjpwYXNz',
    'Token abc',
    'Bearer a b',
    'abc.def.ghi',
    'Bearerabc',
  ])('rejects malformed header %j with MALFORMED_HEADER', (header) => {
    expect(() => extractBearerToken(header)).toThrowError(authError('MALFORMED_HEADER'));
  });

  it('rejects duplicate Authorization headers', () => {
    expect(() => extractBearerToken(['Bearer a', 'Bearer b'])).toThrowError(
      authError('MALFORMED_HEADER'),
    );
  });
});

describe('provisionUser', () => {
  it('returns an existing user without writing when nothing changed (no write per request)', async () => {
    const db = fakePrisma([row()]);
    const user = await provisionUser(identity(), db.prisma);
    expect(user.id).toBe('user-1');
    expect(db.create).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  });

  it('creates a user on first sign-in with normalized email and display name', async () => {
    const db = fakePrisma();
    const user = await provisionUser(identity({ email: '  Fan@Example.COM ' }), db.prisma);
    expect(db.create).toHaveBeenCalledWith({
      data: {
        firebaseUid: 'uid-1',
        email: 'fan@example.com',
        displayName: 'Fan One',
        authProvider: 'firebase',
      },
    });
    expect(user).toMatchObject({ firebaseUid: 'uid-1', email: 'fan@example.com' });
  });

  it('creates a user with a null display name for email/password sign-ups', async () => {
    const db = fakePrisma();
    await provisionUser(
      identity({ name: null, signInProvider: 'password', emailVerified: false }),
      db.prisma,
    );
    expect(db.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ displayName: null }),
    });
  });

  it('syncs a changed email and display name from the token', async () => {
    const db = fakePrisma([row()]);
    await provisionUser(identity({ email: 'new@example.com', name: 'New Name' }), db.prisma);
    expect(db.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { email: 'new@example.com', displayName: 'New Name' },
    });
  });

  it('does not wipe a stored display name when the token has none', async () => {
    const db = fakePrisma([row()]);
    await provisionUser(identity({ name: null }), db.prisma);
    expect(db.update).not.toHaveBeenCalled();
  });

  it('treats email case differences as unchanged', async () => {
    const db = fakePrisma([row()]);
    await provisionUser(identity({ email: 'FAN@example.com' }), db.prisma);
    expect(db.update).not.toHaveBeenCalled();
  });

  it('keeps the old email (and still authenticates) if the new one belongs to another row', async () => {
    const db = fakePrisma([
      row(),
      row({ id: 'user-2', firebaseUid: 'uid-2', email: 'taken@example.com' }),
    ]);
    const user = await provisionUser(identity({ email: 'taken@example.com' }), db.prisma);
    expect(user).toMatchObject({ id: 'user-1', email: 'fan@example.com' });
  });

  it('resolves a first-request race: concurrent create loses, re-reads the winner', async () => {
    const db = fakePrisma();
    db.create.mockImplementationOnce(async ({ data }) => {
      db.rows.push({ id: 'user-winner', ...data } as Row);
      throw uniqueViolation();
    });
    const user = await provisionUser(identity(), db.prisma);
    expect(user.id).toBe('user-winner');
  });

  it('relinks a firebase row to a new uid when the email is verified (e.g. emulator reset, account recreated)', async () => {
    const db = fakePrisma([row({ firebaseUid: 'old-uid' })]);
    const user = await provisionUser(identity({ uid: 'new-uid', emailVerified: true }), db.prisma);
    expect(user).toMatchObject({ id: 'user-1', firebaseUid: 'new-uid' });
  });

  it('refuses to relink on an unverified email (prevents account takeover by email squatting)', async () => {
    const db = fakePrisma([row({ firebaseUid: 'old-uid' })]);
    await expect(
      provisionUser(
        identity({ uid: 'attacker', emailVerified: false, signInProvider: 'password' }),
        db.prisma,
      ),
    ).rejects.toMatchObject({
      extensions: expect.objectContaining({ code: ErrorCode.ACCOUNT_CONFLICT }),
    });
    expect(db.rows[0].firebaseUid).toBe('old-uid');
  });

  it('never relinks the seeded demo user, even with a verified email', async () => {
    const db = fakePrisma([
      row({ firebaseUid: null, authProvider: 'demo', email: 'demo@leaguelens.local' }),
    ]);
    await expect(
      provisionUser(identity({ email: 'demo@leaguelens.local', emailVerified: true }), db.prisma),
    ).rejects.toMatchObject({
      extensions: expect.objectContaining({ code: ErrorCode.ACCOUNT_CONFLICT }),
    });
  });

  it('rejects identities without an email (our User.email is required)', async () => {
    const db = fakePrisma();
    await expect(provisionUser(identity({ email: null }), db.prisma)).rejects.toThrowError(
      authError('INVALID_TOKEN'),
    );
    expect(db.create).not.toHaveBeenCalled();
  });

  it('propagates unexpected database errors', async () => {
    const db = fakePrisma();
    db.findUnique.mockRejectedValueOnce(new Error('connection refused'));
    await expect(provisionUser(identity(), db.prisma)).rejects.toThrow('connection refused');
  });

  it('rethrows a unique violation it cannot explain', async () => {
    const db = fakePrisma();
    db.create.mockRejectedValueOnce(uniqueViolation());
    await expect(provisionUser(identity(), db.prisma)).rejects.toMatchObject({ code: 'P2002' });
  });
});

describe('createAuthContext', () => {
  let verifier: TokenVerifier & { verifyToken: ReturnType<typeof vi.fn> };
  let db: ReturnType<typeof fakePrisma>;

  beforeEach(() => {
    verifier = { verifyToken: vi.fn().mockResolvedValue(identity()) };
    db = fakePrisma([row()]);
  });

  it('returns an anonymous context without calling the verifier when no header is sent', async () => {
    await expect(createAuthContext(undefined, verifier, db.prisma)).resolves.toEqual({
      userId: null,
      firebaseUid: null,
    });
    expect(verifier.verifyToken).not.toHaveBeenCalled();
  });

  it('verifies the bearer token and scopes the context to the provisioned user', async () => {
    await expect(createAuthContext('Bearer tok', verifier, db.prisma)).resolves.toEqual({
      userId: 'user-1',
      firebaseUid: 'uid-1',
    });
    expect(verifier.verifyToken).toHaveBeenCalledWith('tok');
  });

  it('fails the request (never downgrades to anonymous) when the token is invalid', async () => {
    const failure = Object.assign(new Error('Invalid ID token'), {
      extensions: { code: ErrorCode.UNAUTHENTICATED, reason: 'INVALID_TOKEN' },
    });
    verifier.verifyToken.mockRejectedValue(failure);
    await expect(createAuthContext('Bearer bad', verifier, db.prisma)).rejects.toBe(failure);
    expect(db.findUnique).not.toHaveBeenCalled();
  });

  it('fails the request on a malformed header without calling the verifier', async () => {
    await expect(createAuthContext('Basic abc', verifier, db.prisma)).rejects.toThrowError(
      authError('MALFORMED_HEADER'),
    );
    expect(verifier.verifyToken).not.toHaveBeenCalled();
  });
});
