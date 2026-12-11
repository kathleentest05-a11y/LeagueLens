// Thin client for Firebase Auth's REST API (Identity Toolkit v1 + Secure
// Token), the same endpoints the Firebase JS SDK calls and the Auth emulator
// serves. https://firebase.google.com/docs/reference/rest/auth
// Network I/O only: session state lives in auth-client.ts.

import type { FirebaseWebConfig } from './config';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type AuthErrorCode =
  | 'EMAIL_EXISTS'
  | 'INVALID_CREDENTIALS'
  | 'USER_DISABLED'
  | 'WEAK_PASSWORD'
  | 'INVALID_EMAIL'
  | 'MISSING_PASSWORD'
  | 'TOO_MANY_ATTEMPTS'
  | 'OPERATION_NOT_ALLOWED'
  | 'SESSION_ENDED'
  | 'INVALID_IDP_RESPONSE'
  | 'ACCOUNT_EXISTS_WITH_DIFFERENT_CREDENTIAL'
  | 'NETWORK_REQUEST_FAILED'
  | 'UNKNOWN';

const MESSAGES: Record<AuthErrorCode, string> = {
  EMAIL_EXISTS: 'An account with this email already exists. Sign in instead.',
  INVALID_CREDENTIALS: 'Incorrect email or password.',
  USER_DISABLED: 'This account has been disabled.',
  WEAK_PASSWORD: 'Password must be at least 6 characters.',
  INVALID_EMAIL: 'Enter a valid email address.',
  MISSING_PASSWORD: 'Enter your password.',
  TOO_MANY_ATTEMPTS: 'Too many attempts. Try again later.',
  OPERATION_NOT_ALLOWED: 'This sign-in method is not enabled.',
  SESSION_ENDED: 'Your session has ended. Please sign in again.',
  INVALID_IDP_RESPONSE: 'Google sign-in failed. Please try again.',
  ACCOUNT_EXISTS_WITH_DIFFERENT_CREDENTIAL:
    'An account already exists with this email. Sign in with your password first.',
  NETWORK_REQUEST_FAILED:
    'Could not reach the sign-in service. Check your connection and try again.',
  UNKNOWN: 'Sign-in failed. Please try again.',
};

const FIREBASE_CODE_MAP: Record<string, AuthErrorCode> = {
  EMAIL_EXISTS: 'EMAIL_EXISTS',
  EMAIL_NOT_FOUND: 'INVALID_CREDENTIALS',
  INVALID_PASSWORD: 'INVALID_CREDENTIALS',
  INVALID_LOGIN_CREDENTIALS: 'INVALID_CREDENTIALS',
  USER_DISABLED: 'USER_DISABLED',
  WEAK_PASSWORD: 'WEAK_PASSWORD',
  INVALID_EMAIL: 'INVALID_EMAIL',
  MISSING_PASSWORD: 'MISSING_PASSWORD',
  TOO_MANY_ATTEMPTS_TRY_LATER: 'TOO_MANY_ATTEMPTS',
  OPERATION_NOT_ALLOWED: 'OPERATION_NOT_ALLOWED',
  TOKEN_EXPIRED: 'SESSION_ENDED',
  INVALID_REFRESH_TOKEN: 'SESSION_ENDED',
  USER_NOT_FOUND: 'SESSION_ENDED',
  INVALID_ID_TOKEN: 'SESSION_ENDED',
  INVALID_IDP_RESPONSE: 'INVALID_IDP_RESPONSE',
};

// The refresh token is dead for good: stop retrying and sign the user out.
const SESSION_ENDING_FIREBASE_CODES = new Set([
  'TOKEN_EXPIRED',
  'INVALID_REFRESH_TOKEN',
  'USER_NOT_FOUND',
  'USER_DISABLED',
  'INVALID_ID_TOKEN',
]);

export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    readonly firebaseCode: string | null = null,
  ) {
    super(MESSAGES[code]);
    this.name = 'AuthError';
  }
}

export function isSessionEndedError(error: unknown): boolean {
  return (
    error instanceof AuthError &&
    error.firebaseCode !== null &&
    SESSION_ENDING_FIREBASE_CODES.has(error.firebaseCode)
  );
}

export interface AuthTokens {
  idToken: string;
  refreshToken: string;
  expiresIn: number;
  uid: string;
  email: string | null;
  displayName: string | null;
}

export type RefreshedTokens = Pick<AuthTokens, 'idToken' | 'refreshToken' | 'expiresIn' | 'uid'>;

export interface IdentityToolkit {
  signUp(email: string, password: string): Promise<AuthTokens>;
  signInWithPassword(email: string, password: string): Promise<AuthTokens>;
  refresh(refreshToken: string): Promise<RefreshedTokens>;
  createAuthUri(
    providerId: 'google.com',
    continueUri: string,
  ): Promise<{ authUri: string; sessionId: string }>;
  signInWithIdp(input: {
    requestUri: string;
    sessionId: string;
    postBody?: string;
  }): Promise<AuthTokens>;
}

type Json = Record<string, unknown>;

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function seconds(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(n) || n <= 0) throw new AuthError('UNKNOWN');
  return n;
}

function toAuthTokens(body: Json): AuthTokens {
  const idToken = str(body.idToken);
  const refreshToken = str(body.refreshToken);
  const uid = str(body.localId);
  if (!idToken || !refreshToken || !uid) throw new AuthError('UNKNOWN');
  return {
    idToken,
    refreshToken,
    expiresIn: seconds(body.expiresIn),
    uid,
    email: str(body.email),
    displayName: str(body.displayName),
  };
}

export function createIdentityToolkit({
  config,
  fetch,
}: {
  config: FirebaseWebConfig;
  fetch: FetchLike;
}): IdentityToolkit {
  const key = `?key=${encodeURIComponent(config.apiKey)}`;

  async function post(url: string, body: string, contentType: string): Promise<Json> {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': contentType },
        body,
      });
    } catch {
      throw new AuthError('NETWORK_REQUEST_FAILED');
    }
    let json: Json;
    try {
      json = (await response.json()) as Json;
    } catch {
      throw new AuthError('UNKNOWN');
    }
    if (!response.ok) {
      const raw = (json.error as { message?: unknown } | undefined)?.message;
      const firebaseCode = typeof raw === 'string' ? raw.split(' : ')[0].trim() : null;
      throw new AuthError(
        (firebaseCode && FIREBASE_CODE_MAP[firebaseCode]) || 'UNKNOWN',
        firebaseCode,
      );
    }
    return json;
  }

  const postJson = (endpoint: string, body: Json) =>
    post(
      `${config.identityToolkitUrl}/${endpoint}${key}`,
      JSON.stringify(body),
      'application/json',
    );

  return {
    async signUp(email, password) {
      return toAuthTokens(
        await postJson('accounts:signUp', {
          email: email.trim(),
          password,
          returnSecureToken: true,
        }),
      );
    },

    async signInWithPassword(email, password) {
      return toAuthTokens(
        await postJson('accounts:signInWithPassword', {
          email: email.trim(),
          password,
          returnSecureToken: true,
        }),
      );
    },

    async refresh(refreshToken) {
      const form = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      const body = await post(
        `${config.secureTokenUrl}/token${key}`,
        form.toString(),
        'application/x-www-form-urlencoded',
      );
      const idToken = str(body.id_token);
      const nextRefresh = str(body.refresh_token);
      const uid = str(body.user_id);
      if (!idToken || !nextRefresh || !uid) throw new AuthError('UNKNOWN');
      return { idToken, refreshToken: nextRefresh, expiresIn: seconds(body.expires_in), uid };
    },

    async createAuthUri(providerId, continueUri) {
      const body = await postJson('accounts:createAuthUri', { providerId, continueUri });
      const authUri = str(body.authUri);
      const sessionId = str(body.sessionId);
      if (!authUri || !sessionId) throw new AuthError('UNKNOWN');
      return { authUri, sessionId };
    },

    async signInWithIdp({ requestUri, sessionId, postBody }) {
      const body = await postJson('accounts:signInWithIdp', {
        requestUri,
        sessionId,
        ...(postBody ? { postBody } : {}),
        returnSecureToken: true,
        returnIdpCredential: true,
      });
      if (body.needConfirmation === true)
        throw new AuthError('ACCOUNT_EXISTS_WITH_DIFFERENT_CREDENTIAL');
      return toAuthTokens(body);
    },
  };
}
