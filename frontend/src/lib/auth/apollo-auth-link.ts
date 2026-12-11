// Apollo link that sends the Firebase ID token to the GraphQL API and, if
// the API reports TOKEN_EXPIRED (e.g. clock skew, laptop wake), force-
// refreshes the token and retries the operation exactly once.

import { ApolloLink, Observable, type FetchResult, type Operation } from '@apollo/client';

export interface TokenSource {
  getIdToken(options?: { forceRefresh?: boolean }): Promise<string | null>;
}

type GraphQLErrorLike = { extensions?: Record<string, unknown> };
type Failure = { kind: 'result'; result: FetchResult } | { kind: 'error'; error: unknown };

function hasExpiredToken(errors: ReadonlyArray<GraphQLErrorLike> | undefined): boolean {
  return (errors ?? []).some(
    (e) => e.extensions?.code === 'UNAUTHENTICATED' && e.extensions?.reason === 'TOKEN_EXPIRED',
  );
}

function isExpiredTokenResponse(result: FetchResult): boolean {
  return hasExpiredToken(result.errors as ReadonlyArray<GraphQLErrorLike> | undefined);
}

function isExpiredTokenError(error: unknown): boolean {
  const serverError = error as {
    statusCode?: unknown;
    result?: { errors?: ReadonlyArray<GraphQLErrorLike> };
  };
  return serverError?.statusCode === 401 && hasExpiredToken(serverError.result?.errors);
}

function withToken(operation: Operation, token: string | null): void {
  operation.setContext(({ headers = {} }: { headers?: Record<string, string> }) => {
    const next = { ...headers };
    delete next.authorization;
    if (token) next.authorization = `Bearer ${token}`;
    return { headers: next };
  });
}

export function createAuthLink(source: TokenSource): ApolloLink {
  return new ApolloLink(
    (operation, forward) =>
      new Observable<FetchResult>((observer) => {
        let closed = false;
        let inner: { unsubscribe(): void } | null = null;

        const attempt = async (forceRefresh: boolean, previous?: Failure) => {
          const isRetry = previous !== undefined;
          let token: string | null;
          try {
            token = await source.getIdToken({ forceRefresh });
          } catch (error) {
            if (!closed) observer.error(error);
            return;
          }
          if (closed) return;
          if (previous && token === null) {
            // Session ended during the refresh: report what the API said.
            if (previous.kind === 'result') {
              observer.next(previous.result);
              observer.complete();
            } else {
              observer.error(previous.error);
            }
            return;
          }
          withToken(operation, token);

          let retrying = false;
          const retry = (failure: Failure) => {
            retrying = true;
            inner?.unsubscribe();
            void attempt(true, failure);
          };
          inner = forward(operation).subscribe({
            next: (result) => {
              if (!isRetry && isExpiredTokenResponse(result))
                return retry({ kind: 'result', result });
              observer.next(result);
            },
            error: (error) => {
              if (!isRetry && isExpiredTokenError(error)) return retry({ kind: 'error', error });
              observer.error(error);
            },
            complete: () => {
              if (!retrying) observer.complete();
            },
          });
        };

        void attempt(false);
        return () => {
          closed = true;
          inner?.unsubscribe();
        };
      }),
  );
}
