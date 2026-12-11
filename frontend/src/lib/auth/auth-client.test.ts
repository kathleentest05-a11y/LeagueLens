import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AuthClient,
  PENDING_IDP_KEY,
  SESSION_STORAGE_KEY,
  type KeyValueStorage,
  type AuthState,
} from './auth-client';
import { AuthError, type AuthTokens, type IdentityToolkit } from './identity-toolkit';

const T0 = 1_800_000_000_000;

function memoryStorage(
  initial: Record<string, string> = {},
): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const tokens = (overrides: Partial<AuthTokens> = {}): AuthTokens => ({
  idToken: 'id-1',
  refreshToken: 'refresh-1',
  expiresIn: 3600,
  uid: 'uid-1',
  email: 'fan@example.com',
  displayName: null,
  ...overrides,
});

const storedSession = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    uid: 'uid-1',
    email: 'fan@example.com',
    displayName: 'Fan',
    idToken: 'stored-id',
    refreshToken: 'stored-refresh',
    expiresAt: T0 + 30 * 60_000,
    ...overrides,
  });

function fakeToolkit(): { [K in keyof IdentityToolkit]: ReturnType<typeof vi.fn> } {
  return {
    signUp: vi.fn(async () => tokens()),
    signInWithPassword: vi.fn(async () => tokens()),
    refresh: vi.fn(async () => ({
      idToken: 'id-2',
      refreshToken: 'refresh-2',
      expiresIn: 3600,
      uid: 'uid-1',
    })),
    createAuthUri: vi.fn(async () => ({
      authUri: 'https://accounts.google.com/o/oauth2/auth?s=1',
      sessionId: 'sess-1',
    })),
    signInWithIdp: vi.fn(async () =>
      tokens({ uid: 'uid-g', email: 'g@example.com', displayName: 'G Fan' }),
    ),
  };
}

let now: number;
let toolkit: ReturnType<typeof fakeToolkit>;
let storage: ReturnType<typeof memoryStorage>;
let pending: ReturnType<typeof memoryStorage>;

function makeClient() {
  return new AuthClient({
    toolkit: toolkit as unknown as IdentityToolkit,
    storage,
    pendingStorage: pending,
    now: () => now,
  });
}

beforeEach(() => {
  now = T0;
  toolkit = fakeToolkit();
  storage = memoryStorage();
  pending = memoryStorage();
});

describe('AuthClient: initial state and restore', () => {
  it('starts in loading until init() runs (avoids SSR/hydration flashes)', () => {
    expect(makeClient().getState()).toEqual({ status: 'loading' });
  });

  it('is signed out after init with empty storage', () => {
    const client = makeClient();
    client.init();
    expect(client.getState()).toEqual({ status: 'signedOut' });
  });

  it('restores a persisted session', () => {
    storage.setItem(SESSION_STORAGE_KEY, storedSession());
    const client = makeClient();
    client.init();
    expect(client.getState()).toEqual({
      status: 'signedIn',
      user: { uid: 'uid-1', email: 'fan@example.com', displayName: 'Fan' },
    });
  });

  it('restores a session whose ID token already expired (the refresh token is what matters)', () => {
    storage.setItem(SESSION_STORAGE_KEY, storedSession({ expiresAt: T0 - 1000 }));
    const client = makeClient();
    client.init();
    expect(client.getState().status).toBe('signedIn');
  });

  it.each([
    ['invalid JSON', '{nope'],
    ['missing refresh token', storedSession({ refreshToken: undefined })],
    ['non-string uid', storedSession({ uid: 42 })],
    ['non-numeric expiresAt', storedSession({ expiresAt: 'later' })],
    ['JSON null', 'null'],
    ['an array', '[]'],
  ])('discards a corrupted stored session (%s)', (_label, raw) => {
    storage.setItem(SESSION_STORAGE_KEY, raw);
    const client = makeClient();
    client.init();
    expect(client.getState()).toEqual({ status: 'signedOut' });
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('survives storage that throws (e.g. Safari private mode)', async () => {
    const broken: KeyValueStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };
    const client = new AuthClient({
      toolkit: toolkit as unknown as IdentityToolkit,
      storage: broken,
      pendingStorage: broken,
      now: () => now,
    });
    client.init();
    expect(client.getState()).toEqual({ status: 'signedOut' });
    await client.signIn('fan@example.com', 'pw');
    expect(client.getState().status).toBe('signedIn');
    await expect(client.getIdToken()).resolves.toBe('id-1');
    client.signOut();
    expect(client.getState()).toEqual({ status: 'signedOut' });
  });

  it('init is idempotent', () => {
    const client = makeClient();
    const listener = vi.fn();
    client.subscribe(listener);
    client.init();
    client.init();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('AuthClient: email/password', () => {
  it('signs up, persists the session, and notifies subscribers', async () => {
    const client = makeClient();
    client.init();
    const states: AuthState[] = [];
    client.subscribe((s) => states.push(s));
    await client.signUp('fan@example.com', 'hunter22');

    expect(toolkit.signUp).toHaveBeenCalledWith('fan@example.com', 'hunter22');
    expect(states.at(-1)).toEqual({
      status: 'signedIn',
      user: { uid: 'uid-1', email: 'fan@example.com', displayName: null },
    });
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!)).toMatchObject({
      uid: 'uid-1',
      idToken: 'id-1',
      refreshToken: 'refresh-1',
      expiresAt: T0 + 3600_000,
    });
  });

  it('signs in with password', async () => {
    const client = makeClient();
    client.init();
    await client.signIn('fan@example.com', 'hunter22');
    expect(toolkit.signInWithPassword).toHaveBeenCalledWith('fan@example.com', 'hunter22');
    expect(client.getState().status).toBe('signedIn');
  });

  it('propagates AuthErrors and stays signed out', async () => {
    toolkit.signInWithPassword.mockRejectedValue(new AuthError('INVALID_CREDENTIALS'));
    const client = makeClient();
    client.init();
    await expect(client.signIn('fan@example.com', 'bad')).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
    expect(client.getState()).toEqual({ status: 'signedOut' });
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('signOut clears storage, state, and notifies', async () => {
    const client = makeClient();
    client.init();
    await client.signIn('fan@example.com', 'pw');
    const listener = vi.fn();
    client.subscribe(listener);
    client.signOut();
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(client.getState()).toEqual({ status: 'signedOut' });
    expect(listener).toHaveBeenCalledWith({ status: 'signedOut' });
    await expect(client.getIdToken()).resolves.toBeNull();
  });

  it('unsubscribe stops notifications', async () => {
    const client = makeClient();
    client.init();
    const listener = vi.fn();
    const unsubscribe = client.subscribe(listener);
    unsubscribe();
    await client.signIn('fan@example.com', 'pw');
    expect(listener).not.toHaveBeenCalled();
  });

  it('a throwing subscriber does not break other subscribers or the sign-in', async () => {
    const client = makeClient();
    client.init();
    const good = vi.fn();
    client.subscribe(() => {
      throw new Error('boom');
    });
    client.subscribe(good);
    await expect(client.signIn('fan@example.com', 'pw')).resolves.toBeUndefined();
    expect(good).toHaveBeenCalled();
  });
});

describe('AuthClient: getIdToken and refresh', () => {
  async function signedIn() {
    const client = makeClient();
    client.init();
    await client.signIn('fan@example.com', 'pw');
    return client;
  }

  it('returns null when signed out, without network', async () => {
    const client = makeClient();
    client.init();
    await expect(client.getIdToken()).resolves.toBeNull();
    expect(toolkit.refresh).not.toHaveBeenCalled();
  });

  it('returns the cached token while it has more than 5 minutes left', async () => {
    const client = await signedIn();
    now = T0 + 54 * 60_000;
    await expect(client.getIdToken()).resolves.toBe('id-1');
    expect(toolkit.refresh).not.toHaveBeenCalled();
  });

  it('refreshes proactively inside the 5 minute window and persists the rotated tokens', async () => {
    const client = await signedIn();
    now = T0 + 56 * 60_000;
    await expect(client.getIdToken()).resolves.toBe('id-2');
    expect(toolkit.refresh).toHaveBeenCalledWith('refresh-1');
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!)).toMatchObject({
      idToken: 'id-2',
      refreshToken: 'refresh-2',
      expiresAt: now + 3600_000,
      email: 'fan@example.com',
    });
  });

  it('forceRefresh refreshes even with a fresh token', async () => {
    const client = await signedIn();
    await expect(client.getIdToken({ forceRefresh: true })).resolves.toBe('id-2');
  });

  it('coalesces concurrent refreshes into one network call (refresh tokens rotate)', async () => {
    const client = await signedIn();
    now = T0 + 3600_000;
    let resolve!: (v: unknown) => void;
    toolkit.refresh.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const calls = [
      client.getIdToken(),
      client.getIdToken(),
      client.getIdToken({ forceRefresh: true }),
    ];
    resolve({ idToken: 'id-2', refreshToken: 'refresh-2', expiresIn: 3600, uid: 'uid-1' });
    await expect(Promise.all(calls)).resolves.toEqual(['id-2', 'id-2', 'id-2']);
    expect(toolkit.refresh).toHaveBeenCalledTimes(1);
  });

  it('allows a new refresh after the previous one settles', async () => {
    const client = await signedIn();
    await client.getIdToken({ forceRefresh: true });
    toolkit.refresh.mockResolvedValueOnce({
      idToken: 'id-3',
      refreshToken: 'refresh-3',
      expiresIn: 3600,
      uid: 'uid-1',
    });
    await expect(client.getIdToken({ forceRefresh: true })).resolves.toBe('id-3');
    expect(toolkit.refresh).toHaveBeenLastCalledWith('refresh-2');
  });

  it('signs out when Firebase says the refresh token is dead', async () => {
    const client = await signedIn();
    toolkit.refresh.mockRejectedValue(new AuthError('SESSION_ENDED', 'INVALID_REFRESH_TOKEN'));
    await expect(client.getIdToken({ forceRefresh: true })).resolves.toBeNull();
    expect(client.getState()).toEqual({ status: 'signedOut' });
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('signs out when the account was disabled', async () => {
    const client = await signedIn();
    toolkit.refresh.mockRejectedValue(new AuthError('USER_DISABLED', 'USER_DISABLED'));
    await expect(client.getIdToken({ forceRefresh: true })).resolves.toBeNull();
    expect(client.getState().status).toBe('signedOut');
  });

  it('keeps the session and serves the still-valid token on a transient refresh failure', async () => {
    const client = await signedIn();
    now = T0 + 56 * 60_000;
    toolkit.refresh.mockRejectedValue(new AuthError('NETWORK_REQUEST_FAILED'));
    await expect(client.getIdToken()).resolves.toBe('id-1');
    expect(client.getState().status).toBe('signedIn');
  });

  it('throws (but stays signed in) on a transient failure when the token is already expired', async () => {
    const client = await signedIn();
    now = T0 + 3600_000 + 1;
    toolkit.refresh.mockRejectedValue(new AuthError('NETWORK_REQUEST_FAILED'));
    await expect(client.getIdToken()).rejects.toMatchObject({ code: 'NETWORK_REQUEST_FAILED' });
    expect(client.getState().status).toBe('signedIn');
  });

  it('does not resurrect a session if the user signs out while a refresh is in flight', async () => {
    const client = await signedIn();
    let resolve!: (v: unknown) => void;
    toolkit.refresh.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const pendingToken = client.getIdToken({ forceRefresh: true });
    client.signOut();
    resolve({ idToken: 'id-2', refreshToken: 'refresh-2', expiresIn: 3600, uid: 'uid-1' });
    await expect(pendingToken).resolves.toBeNull();
    expect(client.getState()).toEqual({ status: 'signedOut' });
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('does not overwrite a different user who signed in while a refresh was in flight', async () => {
    const client = await signedIn();
    let resolve!: (v: unknown) => void;
    toolkit.refresh.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const pendingToken = client.getIdToken({ forceRefresh: true });
    client.signOut();
    toolkit.signInWithPassword.mockResolvedValueOnce(tokens({ uid: 'uid-b', idToken: 'id-b' }));
    await client.signIn('b@example.com', 'pw');
    resolve({ idToken: 'id-2', refreshToken: 'refresh-2', expiresIn: 3600, uid: 'uid-1' });
    await expect(pendingToken).resolves.toBe('id-b');
    await expect(client.getIdToken()).resolves.toBe('id-b');
  });

  it('signs out if a refresh returns a different uid (never mix identities)', async () => {
    const client = await signedIn();
    toolkit.refresh.mockResolvedValueOnce({
      idToken: 'x',
      refreshToken: 'y',
      expiresIn: 3600,
      uid: 'someone-else',
    });
    await expect(client.getIdToken({ forceRefresh: true })).resolves.toBeNull();
    expect(client.getState().status).toBe('signedOut');
  });

  it('does not notify subscribers on a same-user refresh (no spurious cache resets)', async () => {
    const client = await signedIn();
    const listener = vi.fn();
    client.subscribe(listener);
    await client.getIdToken({ forceRefresh: true });
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('AuthClient: Google redirect flow', () => {
  const continueUri = 'http://localhost:3000/login';

  it('starts by creating an auth URI and remembering the session for the return trip', async () => {
    const client = makeClient();
    client.init();
    await expect(client.startGoogleSignIn(continueUri)).resolves.toBe(
      'https://accounts.google.com/o/oauth2/auth?s=1',
    );
    expect(toolkit.createAuthUri).toHaveBeenCalledWith('google.com', continueUri);
    expect(JSON.parse(pending.getItem(PENDING_IDP_KEY)!)).toEqual({
      sessionId: 'sess-1',
      continueUri,
      createdAt: T0,
    });
  });

  it('returns false (no network) when there is no pending Google sign-in', async () => {
    const client = makeClient();
    client.init();
    await expect(client.completeGoogleSignIn(`${continueUri}?code=abc`)).resolves.toBe(false);
    expect(toolkit.signInWithIdp).not.toHaveBeenCalled();
  });

  it('completes with query-string OAuth params (production Google)', async () => {
    const client = makeClient();
    client.init();
    await client.startGoogleSignIn(continueUri);
    const returned = `${continueUri}?state=xyz&code=abc`;
    await expect(client.completeGoogleSignIn(returned)).resolves.toBe(true);
    expect(toolkit.signInWithIdp).toHaveBeenCalledWith({
      requestUri: returned,
      sessionId: 'sess-1',
    });
    expect(client.getState()).toEqual({
      status: 'signedIn',
      user: { uid: 'uid-g', email: 'g@example.com', displayName: 'G Fan' },
    });
    expect(pending.getItem(PENDING_IDP_KEY)).toBeNull();
  });

  it('completes with fragment params (emulator widget) by forwarding them as postBody', async () => {
    const client = makeClient();
    client.init();
    await client.startGoogleSignIn(continueUri);
    await client.completeGoogleSignIn(`${continueUri}#id_token=fake.jwt&providerId=google.com`);
    expect(toolkit.signInWithIdp).toHaveBeenCalledWith({
      requestUri: continueUri,
      sessionId: 'sess-1',
      postBody: 'id_token=fake.jwt&providerId=google.com',
    });
  });

  it('adds providerId to a fragment postBody that lacks it', async () => {
    const client = makeClient();
    client.init();
    await client.startGoogleSignIn(continueUri);
    await client.completeGoogleSignIn(`${continueUri}#id_token=fake.jwt`);
    expect(toolkit.signInWithIdp.mock.calls[0][0].postBody).toBe(
      'id_token=fake.jwt&providerId=google.com',
    );
  });

  it('is one-shot: the pending state is consumed even when the exchange fails (no replay on reload)', async () => {
    toolkit.signInWithIdp.mockRejectedValue(new AuthError('INVALID_IDP_RESPONSE'));
    const client = makeClient();
    client.init();
    await client.startGoogleSignIn(continueUri);
    await expect(client.completeGoogleSignIn(`${continueUri}?code=abc`)).rejects.toMatchObject({
      code: 'INVALID_IDP_RESPONSE',
    });
    expect(pending.getItem(PENDING_IDP_KEY)).toBeNull();
    expect(client.getState().status).toBe('signedOut');
  });

  it('clears a stale pending flow when the URL has no OAuth response (user came back without finishing)', async () => {
    const client = makeClient();
    client.init();
    await client.startGoogleSignIn(continueUri);
    await expect(client.completeGoogleSignIn(continueUri)).resolves.toBe(false);
    expect(pending.getItem(PENDING_IDP_KEY)).toBeNull();
    expect(toolkit.signInWithIdp).not.toHaveBeenCalled();
  });

  it('surfaces a provider error returned on the redirect (e.g. user denied consent)', async () => {
    const client = makeClient();
    client.init();
    await client.startGoogleSignIn(continueUri);
    await expect(
      client.completeGoogleSignIn(`${continueUri}?error=access_denied&state=xyz`),
    ).rejects.toMatchObject({
      code: 'INVALID_IDP_RESPONSE',
    });
    expect(toolkit.signInWithIdp).not.toHaveBeenCalled();
  });

  it('ignores a pending flow that belongs to a different page', async () => {
    const client = makeClient();
    client.init();
    await client.startGoogleSignIn(continueUri);
    await expect(client.completeGoogleSignIn('http://localhost:3000/other?code=abc')).resolves.toBe(
      false,
    );
    expect(toolkit.signInWithIdp).not.toHaveBeenCalled();
  });

  it('ignores an expired pending flow (older than 10 minutes)', async () => {
    const client = makeClient();
    client.init();
    await client.startGoogleSignIn(continueUri);
    now = T0 + 11 * 60_000;
    await expect(client.completeGoogleSignIn(`${continueUri}?code=abc`)).resolves.toBe(false);
    expect(toolkit.signInWithIdp).not.toHaveBeenCalled();
  });

  it('ignores corrupted pending state', async () => {
    pending.setItem(PENDING_IDP_KEY, '{bad');
    const client = makeClient();
    client.init();
    await expect(client.completeGoogleSignIn(`${continueUri}?code=abc`)).resolves.toBe(false);
    expect(pending.getItem(PENDING_IDP_KEY)).toBeNull();
  });
});

describe('AuthClient: cross-tab sync', () => {
  it('adopts a sign-in from another tab', () => {
    const client = makeClient();
    client.init();
    const listener = vi.fn();
    client.subscribe(listener);
    storage.setItem(SESSION_STORAGE_KEY, storedSession({ uid: 'uid-other' }));
    client.handleStorageEvent(SESSION_STORAGE_KEY);
    expect(client.getState()).toMatchObject({ status: 'signedIn', user: { uid: 'uid-other' } });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('follows a sign-out from another tab', async () => {
    const client = makeClient();
    client.init();
    await client.signIn('fan@example.com', 'pw');
    storage.removeItem(SESSION_STORAGE_KEY);
    client.handleStorageEvent(SESSION_STORAGE_KEY);
    expect(client.getState()).toEqual({ status: 'signedOut' });
  });

  it('picks up rotated tokens from another tab silently', async () => {
    const client = makeClient();
    client.init();
    await client.signIn('fan@example.com', 'pw');
    const listener = vi.fn();
    client.subscribe(listener);
    storage.setItem(SESSION_STORAGE_KEY, storedSession({ idToken: 'tab2-id', displayName: null }));
    client.handleStorageEvent(SESSION_STORAGE_KEY);
    await expect(client.getIdToken()).resolves.toBe('tab2-id');
    expect(listener).not.toHaveBeenCalled();
  });

  it.each([null, 'unrelated-key'])('ignores storage events for key %j unless it is ours', (key) => {
    const client = makeClient();
    client.init();
    storage.setItem(SESSION_STORAGE_KEY, storedSession());
    client.handleStorageEvent(key);
    expect(client.getState()).toEqual({
      status: key === null ? 'signedIn' : 'signedOut',
      ...(key === null ? { user: expect.any(Object) } : {}),
    });
  });
});
