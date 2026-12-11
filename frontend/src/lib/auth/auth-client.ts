// Browser auth session manager. Owns the Firebase session (ID + refresh
// token), persists it, refreshes ID tokens before expiry, and runs the
// Google redirect flow. UI-framework agnostic so it is unit-testable;
// AuthProvider.tsx adapts it to React.

import {
  AuthError,
  isSessionEndedError,
  type AuthTokens,
  type IdentityToolkit,
} from './identity-toolkit';

export const SESSION_STORAGE_KEY = 'leaguelens.auth.session.v1';
export const PENDING_IDP_KEY = 'leaguelens.auth.pendingIdp.v1';
// Same window the Firebase SDK uses: refresh when <5 minutes remain.
const REFRESH_WINDOW_MS = 5 * 60_000;
const PENDING_IDP_TTL_MS = 10 * 60_000;
const OAUTH_RESPONSE_PARAMS = ['code', 'state', 'id_token', 'access_token', 'oauth_token', 'error'];

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface AuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
}

export type AuthState =
  { status: 'loading' } | { status: 'signedOut' } | { status: 'signedIn'; user: AuthUser };

interface Session extends AuthUser {
  idToken: string;
  refreshToken: string;
  expiresAt: number;
}

interface PendingIdp {
  sessionId: string;
  continueUri: string;
  createdAt: number;
}

export interface AuthClientOptions {
  toolkit: IdentityToolkit;
  /** Persistent storage for the session (localStorage in the browser). */
  storage: KeyValueStorage;
  /** Per-tab storage for the in-flight Google redirect (sessionStorage). */
  pendingStorage: KeyValueStorage;
  now?: () => number;
}

function safeGet(storage: KeyValueStorage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(storage: KeyValueStorage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // Storage unavailable: the session still works in memory for this tab.
  }
}

function safeRemove(storage: KeyValueStorage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Ignore: nothing persisted to remove.
  }
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isNullableStr = (v: unknown): v is string | null => v === null || typeof v === 'string';

function parseSession(raw: string | null): Session | null | 'corrupt' {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      isStr(value.uid) &&
      isStr(value.idToken) &&
      isStr(value.refreshToken) &&
      typeof value.expiresAt === 'number' &&
      Number.isFinite(value.expiresAt) &&
      isNullableStr(value.email ?? null) &&
      isNullableStr(value.displayName ?? null)
    ) {
      return {
        uid: value.uid,
        idToken: value.idToken,
        refreshToken: value.refreshToken,
        expiresAt: value.expiresAt,
        email: (value.email as string | null | undefined) ?? null,
        displayName: (value.displayName as string | null | undefined) ?? null,
      };
    }
  } catch {
    // fall through
  }
  return 'corrupt';
}

function sameUser(a: AuthUser | null, b: AuthUser | null): boolean {
  if (!a || !b) return a === b;
  return a.uid === b.uid && a.email === b.email && a.displayName === b.displayName;
}

export class AuthClient {
  private readonly toolkit: IdentityToolkit;
  private readonly storage: KeyValueStorage;
  private readonly pendingStorage: KeyValueStorage;
  private readonly now: () => number;
  private readonly listeners = new Set<(state: AuthState) => void>();
  private state: AuthState = { status: 'loading' };
  private session: Session | null = null;
  private refreshing: Promise<string | null> | null = null;
  // Bumped on every identity change so late refresh results are discarded.
  private generation = 0;

  constructor(options: AuthClientOptions) {
    this.toolkit = options.toolkit;
    this.storage = options.storage;
    this.pendingStorage = options.pendingStorage;
    this.now = options.now ?? Date.now;
  }

  getState(): AuthState {
    return this.state;
  }

  subscribe(listener: (state: AuthState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Restore the persisted session. Call once on the client after mount. */
  init(): void {
    if (this.state.status !== 'loading') return;
    this.adopt(this.readStoredSession(), { notifyAlways: true });
  }

  async signUp(email: string, password: string): Promise<void> {
    this.establish(await this.toolkit.signUp(email, password));
  }

  async signIn(email: string, password: string): Promise<void> {
    this.establish(await this.toolkit.signInWithPassword(email, password));
  }

  /** Returns the URL to send the browser to. */
  async startGoogleSignIn(continueUri: string): Promise<string> {
    const { authUri, sessionId } = await this.toolkit.createAuthUri('google.com', continueUri);
    const pending: PendingIdp = { sessionId, continueUri, createdAt: this.now() };
    safeSet(this.pendingStorage, PENDING_IDP_KEY, JSON.stringify(pending));
    return authUri;
  }

  /**
   * Finish a Google redirect if `currentUrl` is the return trip of one this
   * tab started. Returns true when a sign-in completed.
   */
  async completeGoogleSignIn(currentUrl: string): Promise<boolean> {
    const pending = this.takePendingIdp();
    if (!pending) return false;

    const url = new URL(currentUrl);
    const expected = new URL(pending.continueUri);
    if (url.origin !== expected.origin || url.pathname !== expected.pathname) return false;
    if (this.now() - pending.createdAt > PENDING_IDP_TTL_MS) return false;

    const fragment = new URLSearchParams(url.hash.slice(1));
    const hasResponse = OAUTH_RESPONSE_PARAMS.some(
      (p) => url.searchParams.has(p) || fragment.has(p),
    );
    if (!hasResponse) return false;
    if (url.searchParams.has('error') || fragment.has('error')) {
      throw new AuthError('INVALID_IDP_RESPONSE');
    }

    let request: { requestUri: string; sessionId: string; postBody?: string };
    if (url.hash.length > 1) {
      if (!fragment.has('providerId')) fragment.set('providerId', 'google.com');
      const requestUri = new URL(url);
      requestUri.hash = '';
      request = {
        requestUri: requestUri.toString(),
        sessionId: pending.sessionId,
        postBody: fragment.toString(),
      };
    } else {
      request = { requestUri: currentUrl, sessionId: pending.sessionId };
    }
    this.establish(await this.toolkit.signInWithIdp(request));
    return true;
  }

  signOut(): void {
    this.generation += 1;
    this.refreshing = null;
    safeRemove(this.storage, SESSION_STORAGE_KEY);
    this.adopt(null);
  }

  /**
   * A valid ID token for the API, refreshed if it expires within 5 minutes
   * (or on demand). Null when signed out or the session has ended.
   */
  async getIdToken(options: { forceRefresh?: boolean } = {}): Promise<string | null> {
    const session = this.session;
    if (!session) return null;
    if (!options.forceRefresh && session.expiresAt - this.now() > REFRESH_WINDOW_MS) {
      return session.idToken;
    }
    this.refreshing ??= this.refresh(session).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  /** Call from a window `storage` event to sync sign-in/out across tabs. */
  handleStorageEvent(key: string | null): void {
    if (key !== null && key !== SESSION_STORAGE_KEY) return;
    if (this.state.status === 'loading') return;
    const next = this.readStoredSession();
    if (next?.uid !== this.session?.uid) this.generation += 1;
    this.adopt(next);
  }

  private async refresh(session: Session): Promise<string | null> {
    const generation = this.generation;
    try {
      const refreshed = await this.toolkit.refresh(session.refreshToken);
      if (generation !== this.generation) return this.session?.idToken ?? null;
      if (refreshed.uid !== session.uid) {
        this.signOut();
        return null;
      }
      const next: Session = {
        ...session,
        idToken: refreshed.idToken,
        refreshToken: refreshed.refreshToken,
        expiresAt: this.now() + refreshed.expiresIn * 1000,
      };
      this.persist(next);
      this.session = next;
      return next.idToken;
    } catch (error) {
      if (generation !== this.generation) return this.session?.idToken ?? null;
      if (isSessionEndedError(error)) {
        this.signOut();
        return null;
      }
      if (session.expiresAt > this.now()) return session.idToken;
      throw error;
    }
  }

  private establish(tokens: AuthTokens): void {
    const session: Session = {
      uid: tokens.uid,
      email: tokens.email,
      displayName: tokens.displayName,
      idToken: tokens.idToken,
      refreshToken: tokens.refreshToken,
      expiresAt: this.now() + tokens.expiresIn * 1000,
    };
    this.generation += 1;
    this.refreshing = null;
    this.persist(session);
    this.adopt(session);
  }

  private adopt(session: Session | null, { notifyAlways = false } = {}): void {
    const previous = this.session;
    this.session = session;
    if (!notifyAlways && sameUser(previous, session)) return;
    this.state = session
      ? {
          status: 'signedIn',
          user: { uid: session.uid, email: session.email, displayName: session.displayName },
        }
      : { status: 'signedOut' };
    for (const listener of [...this.listeners]) {
      try {
        listener(this.state);
      } catch {
        // A broken subscriber must not break auth for the others.
      }
    }
  }

  private persist(session: Session): void {
    safeSet(this.storage, SESSION_STORAGE_KEY, JSON.stringify(session));
  }

  private readStoredSession(): Session | null {
    const parsed = parseSession(safeGet(this.storage, SESSION_STORAGE_KEY));
    if (parsed === 'corrupt') {
      safeRemove(this.storage, SESSION_STORAGE_KEY);
      return null;
    }
    return parsed;
  }

  private takePendingIdp(): PendingIdp | null {
    const raw = safeGet(this.pendingStorage, PENDING_IDP_KEY);
    if (raw === null) return null;
    safeRemove(this.pendingStorage, PENDING_IDP_KEY);
    try {
      const value = JSON.parse(raw) as Partial<PendingIdp>;
      if (
        isStr(value.sessionId) &&
        isStr(value.continueUri) &&
        typeof value.createdAt === 'number'
      ) {
        return value as PendingIdp;
      }
    } catch {
      // fall through
    }
    return null;
  }
}
