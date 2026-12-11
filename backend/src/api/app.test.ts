import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnsecuredJWT } from 'jose';
import { createApp } from './app';
import { FirebaseTokenVerifier, type TokenVerifier } from './token-verifier';
import { AuthUnavailableError, ErrorCode } from './errors';
import { InMemoryRateLimiter } from './rate-limiter';
import type { PrismaClient } from '../generated/prisma/client';
import type { SleeperAdapter } from './sleeper-adapter';

const PROJECT = 'demo-leaguelens';
const WEB_ORIGIN = 'http://localhost:3000';
const typeDefs = readFileSync(join(__dirname, 'schema.graphql'), 'utf-8');

function emulatorToken(overrides: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  return new UnsecuredJWT({
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT,
    sub: 'uid-1',
    iat: now - 10,
    exp: now + 3600,
    auth_time: now - 10,
    email: 'fan@example.com',
    email_verified: false,
    firebase: { sign_in_provider: 'password' },
    ...overrides,
  }).encode();
}

const userRow = {
  id: 'user-1',
  firebaseUid: 'uid-1',
  email: 'fan@example.com',
  displayName: null,
  authProvider: 'firebase',
  createdAt: new Date('2026-01-01T00:00:00Z'),
};

let prisma: {
  user: Record<string, ReturnType<typeof vi.fn>>;
  providerConnection: Record<string, ReturnType<typeof vi.fn>>;
};
let verifier: TokenVerifier;
let baseUrl: string;
let httpServer: Server;
let stop: () => Promise<void>;

beforeAll(async () => {
  prisma = {
    user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    providerConnection: { findMany: vi.fn() },
  };
  const emulatorVerifier = new FirebaseTokenVerifier({
    config: { mode: 'emulator', projectId: PROJECT, emulatorHost: 'localhost:9099' },
  });
  verifier = { verifyToken: (token) => emulatorVerifier.verifyToken(token) };
  const { app, server } = await createApp({
    typeDefs,
    webOrigin: WEB_ORIGIN,
    deps: {
      prisma: prisma as unknown as PrismaClient,
      tokenVerifier: { verifyToken: (token) => verifier.verifyToken(token) },
      sleeperAdapter: {} as SleeperAdapter,
      leagueRefreshLimiter: new InMemoryRateLimiter(300),
      connectSleeperLimiter: new InMemoryRateLimiter(600),
    },
  });
  httpServer = app.listen(0);
  await new Promise((resolve) => httpServer.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  stop = async () => {
    await server.stop();
    await new Promise((resolve) => httpServer.close(resolve));
  };
});

afterAll(async () => {
  await stop();
});

beforeEach(() => {
  vi.clearAllMocks();
  prisma.user.findUnique.mockImplementation(async ({ where }: { where: Record<string, string> }) =>
    where.firebaseUid === 'uid-1' || where.id === 'user-1' ? userRow : null,
  );
  prisma.providerConnection.findMany.mockResolvedValue([]);
});

async function gql(query: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${baseUrl}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ query }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

describe('API over HTTP', () => {
  it('serves /healthz without auth', async () => {
    const response = await fetch(`${baseUrl}/healthz`);
    expect(response.status).toBe(200);
  });

  it('serves the public health field anonymously', async () => {
    const { status, body } = await gql('{ health { status } }');
    expect(status).toBe(200);
    expect(body.data.health.status).toBe('ok');
  });

  it('returns me = null anonymously', async () => {
    const { body } = await gql('{ me { id email } }');
    expect(body.errors).toBeUndefined();
    expect(body.data.me).toBeNull();
  });

  it('rejects protected fields anonymously with UNAUTHENTICATED as a GraphQL error (HTTP 200, partial data kept)', async () => {
    const { status, body } = await gql('{ health { status } alerts { id } }');
    expect(status).toBe(200);
    expect(body.errors[0].extensions).toMatchObject({
      code: ErrorCode.UNAUTHENTICATED,
      reason: 'MISSING_TOKEN',
    });
    expect(body.errors[0].path).toEqual(['alerts']);
  });

  it('resolves me for a valid emulator token and scopes to the provisioned user', async () => {
    const { status, body } = await gql('{ me { id email connections { id } } }', {
      authorization: `Bearer ${emulatorToken()}`,
    });
    expect(status).toBe(200);
    expect(body.errors).toBeUndefined();
    expect(body.data.me).toEqual({ id: 'user-1', email: 'fan@example.com', connections: [] });
    expect(prisma.providerConnection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-1' } }),
    );
  });

  it.each([
    ['garbage token', 'Bearer not-a-jwt', 'INVALID_TOKEN'],
    [
      'wrong project',
      `Bearer ${emulatorToken({ aud: 'demo-other', iss: 'https://securetoken.google.com/demo-other' })}`,
      'INVALID_TOKEN',
    ],
    [
      'expired token',
      `Bearer ${emulatorToken({ exp: Math.floor(Date.now() / 1000) - 120 })}`,
      'TOKEN_EXPIRED',
    ],
    ['non-bearer scheme', 'Basic dXNlcjpwYXNz', 'MALFORMED_HEADER'],
  ])('fails the whole request with HTTP 401 for a %s', async (_label, authorization, reason) => {
    const { status, body } = await gql('{ health { status } }', { authorization });
    expect(status).toBe(401);
    expect(body.errors[0].extensions).toMatchObject({ code: ErrorCode.UNAUTHENTICATED, reason });
    expect(body.errors[0].extensions.http).toBeUndefined();
    expect(body.data).toBeUndefined();
  });

  it('maps a verifier outage to HTTP 503 AUTH_UNAVAILABLE', async () => {
    const original = verifier;
    verifier = {
      verifyToken: async () => {
        throw AuthUnavailableError();
      },
    };
    try {
      const { status, body } = await gql('{ health { status } }', {
        authorization: 'Bearer anything',
      });
      expect(status).toBe(503);
      expect(body.errors[0].extensions.code).toBe(ErrorCode.AUTH_UNAVAILABLE);
    } finally {
      verifier = original;
    }
  });

  it('does not leak internal error details when provisioning hits a DB failure', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    prisma.user.findUnique.mockRejectedValueOnce(
      new Error('password authentication failed for user "leaguelens"'),
    );
    const { status, body } = await gql('{ health { status } }', {
      authorization: `Bearer ${emulatorToken()}`,
    });
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('password authentication failed');
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('masks resolver crashes but keeps typed domain errors', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    prisma.providerConnection.findMany.mockRejectedValueOnce(
      new Error('relation "provider_connections" does not exist'),
    );
    const { body } = await gql('{ me { connections { id } } }', {
      authorization: `Bearer ${emulatorToken()}`,
    });
    expect(body.errors[0]).toEqual({
      message: 'Internal server error',
      extensions: { code: 'INTERNAL_SERVER_ERROR' },
    });
    log.mockRestore();
  });

  it('passes GraphQL validation errors through to the client', async () => {
    const { body } = await gql('{ nope }');
    expect(body.errors[0].extensions.code).toBe('GRAPHQL_VALIDATION_FAILED');
  });

  it('allows the web origin to send Authorization in a CORS preflight', async () => {
    const response = await fetch(`${baseUrl}/graphql`, {
      method: 'OPTIONS',
      headers: {
        origin: WEB_ORIGIN,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type',
      },
    });
    expect(response.headers.get('access-control-allow-origin')).toBe(WEB_ORIGIN);
    expect(response.headers.get('access-control-allow-headers')?.toLowerCase()).toContain(
      'authorization',
    );
  });

  it('does not grant CORS to other origins', async () => {
    const response = await fetch(`${baseUrl}/graphql`, {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example.com', 'access-control-request-method': 'POST' },
    });
    expect(response.headers.get('access-control-allow-origin')).not.toBe(
      'https://evil.example.com',
    );
  });
});
