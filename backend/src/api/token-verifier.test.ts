import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  SignJWT,
  UnsecuredJWT,
  createLocalJWKSet,
  errors as joseErrors,
  exportJWK,
  generateKeyPair,
  type JWTPayload,
  type JWTVerifyGetKey,
  type KeyLike,
} from 'jose';
import { FirebaseTokenVerifier, MAX_TOKEN_LENGTH } from './token-verifier';
import { ErrorCode } from './errors';

const PROJECT = 'leaguelens-prod';
const DEMO = 'demo-leaguelens';
const NOW = 1_800_000_000;
const KID = 'key-1';

const prodConfig = { mode: 'production', projectId: PROJECT } as const;
const emulatorConfig = {
  mode: 'emulator',
  projectId: DEMO,
  emulatorHost: 'localhost:9099',
} as const;

function claims(projectId: string, overrides: Record<string, unknown> = {}): JWTPayload {
  return {
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: 'uid-abc',
    user_id: 'uid-abc',
    iat: NOW - 60,
    exp: NOW + 3540,
    auth_time: NOW - 120,
    email: 'Fan@Example.com',
    email_verified: true,
    name: 'Fan One',
    firebase: { sign_in_provider: 'google.com', identities: {} },
    ...overrides,
  };
}

function withoutClaim(payload: JWTPayload, key: string): JWTPayload {
  const copy = { ...payload };
  delete copy[key];
  return copy;
}

let privateKey: KeyLike;
let otherPrivateKey: KeyLike;
let jwks: JWTVerifyGetKey;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  otherPrivateKey = other.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
  jwks = createLocalJWKSet({ keys: [jwk] });
});

async function sign(
  payload: JWTPayload,
  opts: { key?: KeyLike; kid?: string | null; alg?: string } = {},
): Promise<string> {
  const header: { alg: string; kid?: string; typ: string } = {
    alg: opts.alg ?? 'RS256',
    typ: 'JWT',
  };
  if (opts.kid !== null) header.kid = opts.kid ?? KID;
  return new SignJWT(payload).setProtectedHeader(header).sign(opts.key ?? privateKey);
}

function unsigned(payload: JWTPayload): string {
  return new UnsecuredJWT(payload).encode();
}

function prodVerifier(keys: JWTVerifyGetKey = jwks) {
  return new FirebaseTokenVerifier({ config: prodConfig, keys, now: () => NOW });
}

function emulatorVerifier() {
  return new FirebaseTokenVerifier({ config: emulatorConfig, now: () => NOW });
}

async function expectAuthError(promise: Promise<unknown>, code: ErrorCode, reason?: string) {
  await expect(promise).rejects.toMatchObject({
    extensions: expect.objectContaining({
      code,
      ...(reason ? { reason } : {}),
      http: { status: code === ErrorCode.UNAUTHENTICATED ? 401 : 503 },
    }),
  });
}

describe('FirebaseTokenVerifier (production mode)', () => {
  it('returns the verified identity for a valid Google token', async () => {
    const identity = await prodVerifier().verifyToken(await sign(claims(PROJECT)));
    expect(identity).toEqual({
      uid: 'uid-abc',
      email: 'Fan@Example.com',
      emailVerified: true,
      name: 'Fan One',
      signInProvider: 'google.com',
    });
  });

  it('returns null name and unverified email for a fresh email/password user', async () => {
    const payload = withoutClaim(
      claims(PROJECT, { email_verified: false, firebase: { sign_in_provider: 'password' } }),
      'name',
    );
    const identity = await prodVerifier().verifyToken(await sign(payload));
    expect(identity).toMatchObject({
      name: null,
      emailVerified: false,
      signInProvider: 'password',
    });
  });

  it('coerces malformed optional claims to safe defaults', async () => {
    const identity = await prodVerifier().verifyToken(
      await sign(claims(PROJECT, { email: 42, email_verified: 'yes', name: '' })),
    );
    expect(identity).toMatchObject({ email: null, emailVerified: false, name: null });
  });

  it('flags an expired token with reason TOKEN_EXPIRED so the client can refresh', async () => {
    const token = await sign(claims(PROJECT, { iat: NOW - 4000, exp: NOW - 60 }));
    await expectAuthError(
      prodVerifier().verifyToken(token),
      ErrorCode.UNAUTHENTICATED,
      'TOKEN_EXPIRED',
    );
  });

  it('tolerates small clock skew on exp', async () => {
    const token = await sign(claims(PROJECT, { exp: NOW - 3 }));
    await expect(prodVerifier().verifyToken(token)).resolves.toMatchObject({ uid: 'uid-abc' });
  });

  it.each([
    ['audience', { aud: 'some-other-project' }],
    ['issuer', { iss: 'https://securetoken.google.com/some-other-project' }],
    ['issuer host', { iss: `https://evil.example.com/${PROJECT}` }],
  ])('rejects a token for the wrong %s', async (_label, overrides) => {
    const token = await sign(claims(PROJECT, overrides));
    await expectAuthError(
      prodVerifier().verifyToken(token),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it('rejects an unsigned (alg none) token: emulator tokens never work in production mode', async () => {
    await expectAuthError(
      prodVerifier().verifyToken(unsigned(claims(PROJECT))),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it('rejects an HS256 token (algorithm confusion)', async () => {
    const secret = new TextEncoder().encode('x'.repeat(32));
    const token = await new SignJWT(claims(PROJECT))
      .setProtectedHeader({ alg: 'HS256', kid: KID })
      .sign(secret);
    await expectAuthError(
      prodVerifier().verifyToken(token),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it('rejects a token signed by an unknown key that reuses a valid kid', async () => {
    const token = await sign(claims(PROJECT), { key: otherPrivateKey });
    await expectAuthError(
      prodVerifier().verifyToken(token),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it('rejects a token whose kid is not in the key set', async () => {
    const token = await sign(claims(PROJECT), { kid: 'rotated-away' });
    await expectAuthError(
      prodVerifier().verifyToken(token),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it('rejects a token without a kid header', async () => {
    const token = await sign(claims(PROJECT), { kid: null });
    await expectAuthError(
      prodVerifier().verifyToken(token),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it('rejects a token whose payload was tampered with after signing', async () => {
    const token = await sign(claims(PROJECT));
    const [header, , signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify(claims(PROJECT, { sub: 'victim' }))).toString(
      'base64url',
    );
    await expectAuthError(
      prodVerifier().verifyToken(`${header}.${forged}.${signature}`),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it.each([
    ['missing sub', (p: JWTPayload) => withoutClaim(p, 'sub')],
    ['empty sub', (p: JWTPayload) => ({ ...p, sub: '' })],
    ['sub longer than 128 chars', (p: JWTPayload) => ({ ...p, sub: 'u'.repeat(129) })],
    ['missing exp', (p: JWTPayload) => withoutClaim(p, 'exp')],
    ['missing iat', (p: JWTPayload) => withoutClaim(p, 'iat')],
    ['iat in the future', (p: JWTPayload) => ({ ...p, iat: NOW + 600 })],
    ['missing auth_time', (p: JWTPayload) => withoutClaim(p, 'auth_time')],
    ['non-numeric auth_time', (p: JWTPayload) => ({ ...p, auth_time: 'yesterday' })],
    ['auth_time in the future', (p: JWTPayload) => ({ ...p, auth_time: NOW + 600 })],
  ])('rejects a token with %s', async (_label, mutate) => {
    const token = await sign(mutate(claims(PROJECT)));
    await expectAuthError(
      prodVerifier().verifyToken(token),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it('accepts a sub of exactly 128 chars', async () => {
    const token = await sign(claims(PROJECT, { sub: 'u'.repeat(128) }));
    await expect(prodVerifier().verifyToken(token)).resolves.toMatchObject({
      uid: 'u'.repeat(128),
    });
  });

  it.each([
    ['anonymous', { firebase: { sign_in_provider: 'anonymous' } }],
    ['custom token', { firebase: { sign_in_provider: 'custom' } }],
    ['missing firebase claim', { firebase: undefined }],
  ])('rejects sign-in providers outside the allowlist (%s)', async (_label, overrides) => {
    const token = await sign(claims(PROJECT, overrides));
    await expectAuthError(
      prodVerifier().verifyToken(token),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it('honours a custom provider allowlist', async () => {
    const verifier = new FirebaseTokenVerifier({
      config: prodConfig,
      keys: jwks,
      now: () => NOW,
      allowedSignInProviders: ['password'],
    });
    await expectAuthError(
      verifier.verifyToken(await sign(claims(PROJECT))),
      ErrorCode.UNAUTHENTICATED,
    );
  });

  it.each([
    ['empty string', ''],
    ['whitespace', '   '],
    ['garbage', 'not-a-jwt'],
    ['two segments', 'abc.def'],
  ])('rejects a malformed token (%s)', async (_label, token) => {
    await expectAuthError(
      prodVerifier().verifyToken(token),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it('rejects oversized tokens before doing any crypto or key lookups', async () => {
    const keys = vi.fn(jwks);
    await expectAuthError(
      prodVerifier(keys).verifyToken('a'.repeat(MAX_TOKEN_LENGTH + 1)),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
    expect(keys).not.toHaveBeenCalled();
  });

  it('reports AUTH_UNAVAILABLE (not UNAUTHENTICATED) when Google keys cannot be fetched', async () => {
    const failingKeys: JWTVerifyGetKey = async () => {
      throw new Error('getaddrinfo ENOTFOUND www.googleapis.com');
    };
    await expectAuthError(
      prodVerifier(failingKeys).verifyToken(await sign(claims(PROJECT))),
      ErrorCode.AUTH_UNAVAILABLE,
    );
  });

  it('reports AUTH_UNAVAILABLE on a JWKS timeout', async () => {
    const timeoutKeys: JWTVerifyGetKey = async () => {
      throw new joseErrors.JWKSTimeout();
    };
    await expectAuthError(
      prodVerifier(timeoutKeys).verifyToken(await sign(claims(PROJECT))),
      ErrorCode.AUTH_UNAVAILABLE,
    );
  });

  it('never echoes the token in error messages', async () => {
    const token = await sign(claims(PROJECT, { aud: 'wrong' }));
    const error = await prodVerifier()
      .verifyToken(token)
      .catch((e: unknown) => e);
    expect(JSON.stringify(error)).not.toContain(token);
    expect(String((error as Error).message)).not.toContain(token);
  });
});

describe('FirebaseTokenVerifier (emulator mode)', () => {
  it('accepts an unsigned emulator token for the demo project', async () => {
    const identity = await emulatorVerifier().verifyToken(
      unsigned(claims(DEMO, { firebase: { sign_in_provider: 'password' } })),
    );
    expect(identity).toMatchObject({ uid: 'uid-abc', signInProvider: 'password' });
  });

  it('rejects an unsigned token minted for a real project', async () => {
    await expectAuthError(
      emulatorVerifier().verifyToken(unsigned(claims(PROJECT))),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it('rejects signed tokens (the emulator never issues them)', async () => {
    await expectAuthError(
      emulatorVerifier().verifyToken(await sign(claims(DEMO))),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it('still enforces expiry with TOKEN_EXPIRED', async () => {
    await expectAuthError(
      emulatorVerifier().verifyToken(unsigned(claims(DEMO, { exp: NOW - 60 }))),
      ErrorCode.UNAUTHENTICATED,
      'TOKEN_EXPIRED',
    );
  });

  it('still enforces the claim rules (missing sub)', async () => {
    await expectAuthError(
      emulatorVerifier().verifyToken(unsigned(withoutClaim(claims(DEMO), 'sub'))),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });

  it.each(['not-a-jwt', 'abc.def', 'a.b.c', ''])(
    'rejects malformed token %j as INVALID_TOKEN',
    async (token) => {
      await expectAuthError(
        emulatorVerifier().verifyToken(token),
        ErrorCode.UNAUTHENTICATED,
        'INVALID_TOKEN',
      );
    },
  );

  it('still enforces the provider allowlist', async () => {
    await expectAuthError(
      emulatorVerifier().verifyToken(
        unsigned(claims(DEMO, { firebase: { sign_in_provider: 'anonymous' } })),
      ),
      ErrorCode.UNAUTHENTICATED,
      'INVALID_TOKEN',
    );
  });
});
