'use client';

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { AuthClient, type AuthState, type KeyValueStorage } from './auth-client';
import { loadFirebaseWebConfig, readPublicFirebaseEnv, type FirebaseWebConfig } from './config';
import { createIdentityToolkit } from './identity-toolkit';
import { LOGIN_PATH } from './redirect';

const NEXT_PATH_KEY = 'leaguelens.auth.next.v1';

interface BrowserAuth {
  client: AuthClient | null;
  config: FirebaseWebConfig | null;
  configError: string | null;
}

// Storage accessors are lazy: merely touching window.localStorage throws in
// some privacy modes, and AuthClient already tolerates throwing storage.
const lazyStorage = (pick: () => Storage): KeyValueStorage => ({
  getItem: (key) => pick().getItem(key),
  setItem: (key, value) => pick().setItem(key, value),
  removeItem: (key) => pick().removeItem(key),
});

let browserAuth: BrowserAuth | undefined;

function getBrowserAuth(): BrowserAuth {
  if (browserAuth) return browserAuth;
  try {
    const config = loadFirebaseWebConfig(readPublicFirebaseEnv());
    const toolkit = createIdentityToolkit({
      config,
      fetch: (input, init) => window.fetch(input, init),
    });
    const client = new AuthClient({
      toolkit,
      storage: lazyStorage(() => window.localStorage),
      pendingStorage: lazyStorage(() => window.sessionStorage),
    });
    browserAuth = { client, config, configError: null };
  } catch (error) {
    browserAuth = {
      client: null,
      config: null,
      configError: error instanceof Error ? error.message : String(error),
    };
  }
  return browserAuth;
}

const LOADING: AuthState = { status: 'loading' };
const SIGNED_OUT: AuthState = { status: 'signedOut' };
const noopSubscribe = () => () => {};

export interface AuthContextValue {
  state: AuthState;
  client: AuthClient | null;
  isEmulator: boolean;
  configError: string | null;
  signIn(email: string, password: string): Promise<void>;
  signUp(email: string, password: string): Promise<void>;
  /** Redirects the browser to Google; resolves only if the redirect fails to start. */
  signInWithGoogle(nextPath: string): Promise<void>;
  /** Completes a Google redirect on the login page; returns the saved next path when it did. */
  completeGoogleSignIn(): Promise<string | null>;
  signOut(): void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function requireClient(client: AuthClient | null): AuthClient {
  if (!client) throw new Error('Authentication is not configured');
  return client;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [auth] = useState<BrowserAuth>(() =>
    typeof window === 'undefined'
      ? { client: null, config: null, configError: null }
      : getBrowserAuth(),
  );
  const { client } = auth;

  const state = useSyncExternalStore(
    client ? (listener) => client.subscribe(listener) : noopSubscribe,
    () => (client ? client.getState() : auth.configError ? SIGNED_OUT : LOADING),
    () => LOADING,
  );

  useEffect(() => {
    if (!client) return;
    client.init();
    const onStorage = (event: StorageEvent) => client.handleStorageEvent(event.key);
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [client]);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      client,
      isEmulator: Boolean(auth.config?.emulatorHost),
      configError: auth.configError,
      signIn: (email, password) => requireClient(client).signIn(email, password),
      signUp: (email, password) => requireClient(client).signUp(email, password),
      async signInWithGoogle(nextPath) {
        const authUri = await requireClient(client).startGoogleSignIn(
          `${window.location.origin}${LOGIN_PATH}`,
        );
        try {
          window.sessionStorage.setItem(NEXT_PATH_KEY, nextPath);
        } catch {
          // Without storage we just land on the dashboard afterwards.
        }
        window.location.assign(authUri);
      },
      async completeGoogleSignIn() {
        if (!client) return null;
        const completed = await client.completeGoogleSignIn(window.location.href);
        if (!completed) return null;
        let next: string | null = null;
        try {
          next = window.sessionStorage.getItem(NEXT_PATH_KEY);
          window.sessionStorage.removeItem(NEXT_PATH_KEY);
        } catch {
          // ignore
        }
        return next ?? '/';
      },
      signOut: () => client?.signOut(),
    }),
    [state, client, auth.config, auth.configError],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
