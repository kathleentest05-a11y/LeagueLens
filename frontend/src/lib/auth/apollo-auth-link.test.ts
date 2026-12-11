import { describe, expect, it, vi } from 'vitest';
import { ApolloLink, Observable, execute, gql, type FetchResult } from '@apollo/client';
import { createAuthLink, type TokenSource } from './apollo-auth-link';

const QUERY = gql`
  query Me {
    me {
      id
    }
  }
`;

type Responder = (
  headers: Record<string, string | undefined>,
  attempt: number,
) => FetchResult | Error;

function terminating(responder: Responder) {
  const seen: Array<Record<string, string | undefined>> = [];
  const link = new ApolloLink((operation) => {
    const headers = { ...(operation.getContext().headers ?? {}) } as Record<
      string,
      string | undefined
    >;
    seen.push(headers);
    const outcome = responder(headers, seen.length);
    return new Observable<FetchResult>((observer) => {
      if (outcome instanceof Error) {
        observer.error(outcome);
      } else {
        observer.next(outcome);
        observer.complete();
      }
    });
  });
  return { link, seen };
}

function tokenSource(
  ...tokens: Array<string | null>
): TokenSource & { getIdToken: ReturnType<typeof vi.fn> } {
  const queue = [...tokens];
  return { getIdToken: vi.fn(async () => (queue.length > 1 ? queue.shift()! : queue[0])) };
}

function run(
  link: ApolloLink,
  context: Record<string, unknown> = {},
): Promise<{ results: FetchResult[]; error?: unknown }> {
  return new Promise((resolve) => {
    const results: FetchResult[] = [];
    execute(link, { query: QUERY, context }).subscribe({
      next: (r) => results.push(r),
      error: (error) => resolve({ results, error }),
      complete: () => resolve({ results }),
    });
  });
}

const ok: FetchResult = { data: { me: { id: 'user-1' } } };

function serverError(status: number, extensions: Record<string, unknown>) {
  return Object.assign(new Error(`Response not successful: Received status code ${status}`), {
    name: 'ServerError',
    statusCode: status,
    result: { errors: [{ message: 'x', extensions }] },
  });
}

const expired401 = () => serverError(401, { code: 'UNAUTHENTICATED', reason: 'TOKEN_EXPIRED' });

describe('createAuthLink', () => {
  it('attaches the ID token as a Bearer header', async () => {
    const { link, seen } = terminating(() => ok);
    const { results } = await run(createAuthLink(tokenSource('tok-1')).concat(link));
    expect(seen[0].authorization).toBe('Bearer tok-1');
    expect(results).toEqual([ok]);
  });

  it('sends no Authorization header when signed out (public fields still work)', async () => {
    const { link, seen } = terminating(() => ok);
    await run(createAuthLink(tokenSource(null)).concat(link), {
      headers: { authorization: 'Bearer stale' },
    });
    expect('authorization' in seen[0]).toBe(false);
  });

  it('preserves other headers', async () => {
    const { link, seen } = terminating(() => ok);
    await run(createAuthLink(tokenSource('tok')).concat(link), { headers: { 'x-trace': '1' } });
    expect(seen[0]).toEqual({ 'x-trace': '1', authorization: 'Bearer tok' });
  });

  it('asks for a token per operation, so rotated tokens are picked up', async () => {
    const source = tokenSource('tok-1', 'tok-2');
    const { link, seen } = terminating(() => ok);
    const authed = createAuthLink(source).concat(link);
    await run(authed);
    await run(authed);
    expect(seen.map((h) => h.authorization)).toEqual(['Bearer tok-1', 'Bearer tok-2']);
    expect(source.getIdToken).toHaveBeenNthCalledWith(1, { forceRefresh: false });
  });

  it('on a 401 TOKEN_EXPIRED, force-refreshes and retries once with the new token', async () => {
    const source = tokenSource('old', 'new');
    const { link, seen } = terminating((_h, attempt) => (attempt === 1 ? expired401() : ok));
    const { results, error } = await run(createAuthLink(source).concat(link));
    expect(error).toBeUndefined();
    expect(results).toEqual([ok]);
    expect(seen.map((h) => h.authorization)).toEqual(['Bearer old', 'Bearer new']);
    expect(source.getIdToken).toHaveBeenLastCalledWith({ forceRefresh: true });
  });

  it('also retries when TOKEN_EXPIRED arrives as a GraphQL error in a 200 response', async () => {
    const { link, seen } = terminating((_h, attempt) =>
      attempt === 1
        ? ({
            errors: [
              {
                message: 'expired',
                extensions: { code: 'UNAUTHENTICATED', reason: 'TOKEN_EXPIRED' },
              },
            ],
          } as FetchResult)
        : ok,
    );
    const { results } = await run(createAuthLink(tokenSource('a', 'b')).concat(link));
    expect(results).toEqual([ok]);
    expect(seen).toHaveLength(2);
  });

  it('retries at most once', async () => {
    const { link, seen } = terminating(() => expired401());
    const { error } = await run(createAuthLink(tokenSource('a', 'b', 'c')).concat(link));
    expect(error).toMatchObject({ statusCode: 401 });
    expect(seen).toHaveLength(2);
  });

  it('does not retry when the forced refresh ends the session; surfaces the original error', async () => {
    const source = tokenSource('a', null);
    const { link, seen } = terminating(() => expired401());
    const { error } = await run(createAuthLink(source).concat(link));
    expect(error).toMatchObject({ statusCode: 401 });
    expect(seen).toHaveLength(1);
  });

  it('emits the original 200 result when the forced refresh ends the session', async () => {
    const expiredResult = {
      errors: [
        { message: 'expired', extensions: { code: 'UNAUTHENTICATED', reason: 'TOKEN_EXPIRED' } },
      ],
    } as unknown as FetchResult;
    const { link, seen } = terminating(() => expiredResult);
    const { results, error } = await run(createAuthLink(tokenSource('a', null)).concat(link));
    expect(error).toBeUndefined();
    expect(results).toEqual([expiredResult]);
    expect(seen).toHaveLength(1);
  });

  it.each([
    ['INVALID_TOKEN 401', serverError(401, { code: 'UNAUTHENTICATED', reason: 'INVALID_TOKEN' })],
    ['AUTH_UNAVAILABLE 503', serverError(503, { code: 'AUTH_UNAVAILABLE' })],
    ['ACCOUNT_CONFLICT 409', serverError(409, { code: 'ACCOUNT_CONFLICT' })],
    ['plain network failure', new TypeError('Failed to fetch')],
  ])('does not retry other failures (%s)', async (_label, failure) => {
    const { link, seen } = terminating(() => failure);
    const { error } = await run(createAuthLink(tokenSource('a', 'b')).concat(link));
    expect(error).toBe(failure);
    expect(seen).toHaveLength(1);
  });

  it('passes field-level UNAUTHENTICATED (no token sent) straight through', async () => {
    const result = {
      data: null,
      errors: [
        {
          message: 'Authentication required',
          extensions: { code: 'UNAUTHENTICATED', reason: 'MISSING_TOKEN' },
        },
      ],
    } as unknown as FetchResult;
    const { link, seen } = terminating(() => result);
    const { results } = await run(createAuthLink(tokenSource(null)).concat(link));
    expect(results).toEqual([result]);
    expect(seen).toHaveLength(1);
  });

  it('fails the operation if the token cannot be obtained (never silently downgrades to anonymous)', async () => {
    const failure = new Error('NETWORK_REQUEST_FAILED');
    const source: TokenSource = {
      getIdToken: vi.fn(async () => {
        throw failure;
      }),
    };
    const { link, seen } = terminating(() => ok);
    const { error } = await run(createAuthLink(source).concat(link));
    expect(error).toBe(failure);
    expect(seen).toHaveLength(0);
  });

  it('does not forward if unsubscribed before the token resolves', async () => {
    let release!: (t: string) => void;
    const source: TokenSource = {
      getIdToken: () =>
        new Promise((r) => {
          release = r;
        }),
    };
    const { link, seen } = terminating(() => ok);
    const subscription = execute(createAuthLink(source).concat(link), { query: QUERY }).subscribe(
      {},
    );
    subscription.unsubscribe();
    release('tok');
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toHaveLength(0);
  });
});
