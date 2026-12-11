'use client';

import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { ApolloClient, ApolloProvider, HttpLink, InMemoryCache, from } from '@apollo/client';
import { useAuth } from '@/lib/auth/AuthProvider';
import { createAuthLink } from '@/lib/auth/apollo-auth-link';

export default function ApolloWrapper({ children }: { children: ReactNode }) {
  const { client: authClient, state } = useAuth();

  const client = useMemo(
    () =>
      new ApolloClient({
        link: from([
          createAuthLink({
            getIdToken: (options) =>
              authClient ? authClient.getIdToken(options) : Promise.resolve(null),
          }),
          new HttpLink({
            uri: process.env.NEXT_PUBLIC_GRAPHQL_URL ?? 'http://localhost:4000/graphql',
          }),
        ]),
        cache: new InMemoryCache(),
      }),
    [authClient],
  );

  // Never show one account's cached data to another: drop the cache whenever
  // the signed-in user changes (sign-out, sign-in, or another tab's switch).
  const uid = state.status === 'signedIn' ? state.user.uid : null;
  const previousUid = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (state.status === 'loading') return;
    if (previousUid.current !== undefined && previousUid.current !== uid) {
      void (uid ? client.resetStore() : client.clearStore()).catch(() => {});
    }
    previousUid.current = uid;
  }, [client, state.status, uid]);

  return <ApolloProvider client={client}>{children}</ApolloProvider>;
}
