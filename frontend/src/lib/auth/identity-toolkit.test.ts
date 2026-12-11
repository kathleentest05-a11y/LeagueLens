import { describe, expect, it, vi } from 'vitest';
import {
  AuthError,
  createIdentityToolkit,
  isSessionEndedError,
  type FetchLike,
} from './identity-toolkit';
import type { FirebaseWebConfig } from './config';

const config: FirebaseWebConfig = {
  apiKey: 'test-key',
  projectId: 'demo-leaguelens',
  emulatorHost: 'localhost:9099',
  identityToolkitUrl: 'http://localhost:9099/identitytoolkit.googleapis.com/v1',
  secureTokenUrl: 'http://localhost:9099/securetoken.googleapis.com/v1',
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function firebaseError(message: string, status = 400): Response {
  return jsonResponse(status, { error: { code: status, message, errors: [{ message }] } });
}

function setup(response: Response | Error) {
  const fetchMock = vi.fn<FetchLike>(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  return { toolkit: createIdentityToolkit({ config, fetch: fetchMock }), fetchMock };
}

const tokenBody = {
  idToken: 'id-token',
  refreshToken: 'refresh-token',
  expiresIn: '3600',
  localId: 'uid-1',
  email: 'fan@example.com',
};

describe('identity toolkit: email/password', () => {
  it('signs up with a JSON POST to accounts:signUp', async () => {
    const { toolkit, fetchMock } = setup(jsonResponse(200, tokenBody));
    const tokens = await toolkit.signUp(' fan@example.com ', 'hunter22');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${config.identityToolkitUrl}/accounts:signUp?key=test-key`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({
      email: 'fan@example.com',
      password: 'hunter22',
      returnSecureToken: true,
    });
    expect(tokens).toEqual({
      idToken: 'id-token',
      refreshToken: 'refresh-token',
      expiresIn: 3600,
      uid: 'uid-1',
      email: 'fan@example.com',
      displayName: null,
    });
  });

  it('signs in with accounts:signInWithPassword and does not trim the password', async () => {
    const { toolkit, fetchMock } = setup(jsonResponse(200, { ...tokenBody, displayName: 'Fan' }));
    const tokens = await toolkit.signInWithPassword('fan@example.com', ' spaced ');
    expect(fetchMock.mock.calls[0][0]).toBe(
      `${config.identityToolkitUrl}/accounts:signInWithPassword?key=test-key`,
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).password).toBe(' spaced ');
    expect(tokens.displayName).toBe('Fan');
  });

  it('URL-encodes the API key', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => jsonResponse(200, tokenBody));
    const toolkit = createIdentityToolkit({
      config: { ...config, apiKey: 'a&b=c' },
      fetch: fetchMock,
    });
    await toolkit.signUp('fan@example.com', 'pw1234');
    expect(fetchMock.mock.calls[0][0]).toContain('?key=a%26b%3Dc');
  });

  it.each([
    ['EMAIL_EXISTS', 'EMAIL_EXISTS', /already exists/],
    ['EMAIL_NOT_FOUND', 'INVALID_CREDENTIALS', /Incorrect email or password/],
    ['INVALID_PASSWORD', 'INVALID_CREDENTIALS', /Incorrect email or password/],
    ['INVALID_LOGIN_CREDENTIALS', 'INVALID_CREDENTIALS', /Incorrect email or password/],
    ['USER_DISABLED', 'USER_DISABLED', /disabled/],
    ['WEAK_PASSWORD : Password should be at least 6 characters', 'WEAK_PASSWORD', /at least 6/],
    ['INVALID_EMAIL', 'INVALID_EMAIL', /valid email/],
    ['MISSING_PASSWORD', 'MISSING_PASSWORD', /password/i],
    [
      'TOO_MANY_ATTEMPTS_TRY_LATER : Access temporarily disabled',
      'TOO_MANY_ATTEMPTS',
      /Too many attempts/,
    ],
    ['OPERATION_NOT_ALLOWED', 'OPERATION_NOT_ALLOWED', /not enabled/],
    ['SOMETHING_NEW', 'UNKNOWN', /Sign-in failed/],
  ])('maps Firebase error %s to %s', async (message, code, text) => {
    const { toolkit } = setup(firebaseError(message));
    const error = await toolkit.signInWithPassword('a@b.co', 'pw').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthError);
    expect(error).toMatchObject({ code });
    expect((error as AuthError).message).toMatch(text);
  });

  it('does not reveal whether the email or the password was wrong', async () => {
    const a = await setup(firebaseError('EMAIL_NOT_FOUND'))
      .toolkit.signInWithPassword('a@b.co', 'x')
      .catch((e) => e);
    const b = await setup(firebaseError('INVALID_PASSWORD'))
      .toolkit.signInWithPassword('a@b.co', 'x')
      .catch((e) => e);
    expect(a.message).toBe(b.message);
    expect(a.code).toBe(b.code);
  });

  it('maps a fetch rejection to NETWORK_REQUEST_FAILED', async () => {
    const { toolkit } = setup(new TypeError('Failed to fetch'));
    await expect(toolkit.signUp('a@b.co', 'pw1234')).rejects.toMatchObject({
      code: 'NETWORK_REQUEST_FAILED',
    });
  });

  it('maps a non-JSON error page to UNKNOWN', async () => {
    const { toolkit } = setup(new Response('<html>502</html>', { status: 502 }));
    await expect(toolkit.signUp('a@b.co', 'pw1234')).rejects.toMatchObject({ code: 'UNKNOWN' });
  });

  it('rejects a 200 response missing tokens instead of storing a broken session', async () => {
    const { toolkit } = setup(jsonResponse(200, { localId: 'uid-1' }));
    await expect(toolkit.signUp('a@b.co', 'pw1234')).rejects.toMatchObject({ code: 'UNKNOWN' });
  });

  it('rejects a non-numeric expiresIn', async () => {
    const { toolkit } = setup(jsonResponse(200, { ...tokenBody, expiresIn: 'soon' }));
    await expect(toolkit.signUp('a@b.co', 'pw1234')).rejects.toMatchObject({ code: 'UNKNOWN' });
  });
});

describe('identity toolkit: token refresh', () => {
  it('POSTs a form-encoded refresh_token grant to securetoken /token', async () => {
    const { toolkit, fetchMock } = setup(
      jsonResponse(200, {
        id_token: 'new-id',
        refresh_token: 'new-refresh',
        expires_in: '3600',
        user_id: 'uid-1',
      }),
    );
    const tokens = await toolkit.refresh('old/refresh+token');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${config.secureTokenUrl}/token?key=test-key`);
    expect(new Headers(init?.headers).get('content-type')).toBe(
      'application/x-www-form-urlencoded',
    );
    expect(String(init?.body)).toBe('grant_type=refresh_token&refresh_token=old%2Frefresh%2Btoken');
    expect(tokens).toEqual({
      idToken: 'new-id',
      refreshToken: 'new-refresh',
      expiresIn: 3600,
      uid: 'uid-1',
    });
  });

  it.each([
    'TOKEN_EXPIRED',
    'INVALID_REFRESH_TOKEN',
    'USER_NOT_FOUND',
    'USER_DISABLED',
    'INVALID_ID_TOKEN',
  ])('flags %s as session-ended', async (message) => {
    const { toolkit } = setup(firebaseError(message));
    const error = await toolkit.refresh('r').catch((e: unknown) => e);
    expect(isSessionEndedError(error)).toBe(true);
  });

  it.each([
    new TypeError('Failed to fetch'),
    firebaseError('TOO_MANY_ATTEMPTS_TRY_LATER'),
    new Response('oops', { status: 503 }),
  ])('does not treat transient failures as session-ended (%#)', async (response) => {
    const { toolkit } = setup(response);
    const error = await toolkit.refresh('r').catch((e: unknown) => e);
    expect(isSessionEndedError(error)).toBe(false);
  });

  it('isSessionEndedError is false for non-AuthErrors', () => {
    expect(isSessionEndedError(new Error('x'))).toBe(false);
    expect(isSessionEndedError(undefined)).toBe(false);
  });
});

describe('identity toolkit: Google (federated) sign-in', () => {
  it('creates an auth URI for google.com with the continue URI', async () => {
    const { toolkit, fetchMock } = setup(
      jsonResponse(200, {
        authUri: 'https://accounts.google.com/o/oauth2/auth?x=1',
        sessionId: 'sess-1',
      }),
    );
    const result = await toolkit.createAuthUri('google.com', 'http://localhost:3000/login');
    expect(fetchMock.mock.calls[0][0]).toBe(
      `${config.identityToolkitUrl}/accounts:createAuthUri?key=test-key`,
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      providerId: 'google.com',
      continueUri: 'http://localhost:3000/login',
    });
    expect(result).toEqual({
      authUri: 'https://accounts.google.com/o/oauth2/auth?x=1',
      sessionId: 'sess-1',
    });
  });

  it('rejects a createAuthUri response without authUri/sessionId', async () => {
    const { toolkit } = setup(jsonResponse(200, { kind: 'x' }));
    await expect(
      toolkit.createAuthUri('google.com', 'http://localhost:3000/login'),
    ).rejects.toMatchObject({
      code: 'UNKNOWN',
    });
  });

  it('exchanges the IdP redirect via accounts:signInWithIdp', async () => {
    const { toolkit, fetchMock } = setup(
      jsonResponse(200, { ...tokenBody, displayName: 'Google Fan', providerId: 'google.com' }),
    );
    const tokens = await toolkit.signInWithIdp({
      requestUri: 'http://localhost:3000/login?code=abc&state=xyz',
      sessionId: 'sess-1',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      requestUri: 'http://localhost:3000/login?code=abc&state=xyz',
      sessionId: 'sess-1',
      returnSecureToken: true,
      returnIdpCredential: true,
    });
    expect(tokens).toMatchObject({ uid: 'uid-1', displayName: 'Google Fan' });
  });

  it('includes postBody when provided', async () => {
    const { toolkit, fetchMock } = setup(jsonResponse(200, tokenBody));
    await toolkit.signInWithIdp({
      requestUri: 'http://x/login',
      sessionId: 's',
      postBody: 'id_token=abc&providerId=google.com',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).postBody).toBe(
      'id_token=abc&providerId=google.com',
    );
  });

  it('maps INVALID_IDP_RESPONSE to a Google-specific message', async () => {
    const { toolkit } = setup(firebaseError('INVALID_IDP_RESPONSE : bad state'));
    await expect(
      toolkit.signInWithIdp({ requestUri: 'http://x', sessionId: 's' }),
    ).rejects.toMatchObject({
      code: 'INVALID_IDP_RESPONSE',
      message: expect.stringMatching(/Google sign-in failed/),
    });
  });

  it('treats needConfirmation (account exists with another method) as an error', async () => {
    const { toolkit } = setup(
      jsonResponse(200, { needConfirmation: true, email: 'fan@example.com' }),
    );
    await expect(
      toolkit.signInWithIdp({ requestUri: 'http://x', sessionId: 's' }),
    ).rejects.toMatchObject({
      code: 'ACCOUNT_EXISTS_WITH_DIFFERENT_CREDENTIAL',
    });
  });
});
