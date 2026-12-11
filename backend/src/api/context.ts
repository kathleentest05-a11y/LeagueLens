// Apollo context (TDD §2.2)
// Every resolver receives this context with userId scoping

import type { PrismaClient } from '../generated/prisma/client';
import type { SleeperAdapter } from './sleeper-adapter';
import type { TokenVerifier } from './token-verifier';
import type { InMemoryRateLimiter } from './rate-limiter';
import { createAuthContext, type AuthContext } from './auth';

export interface GraphQLContext extends AuthContext {
  prisma: PrismaClient;
  sleeperAdapter: SleeperAdapter;
  leagueRefreshLimiter: InMemoryRateLimiter;
  connectSleeperLimiter: InMemoryRateLimiter;
}

export interface ContextFactoryDeps {
  prisma: PrismaClient;
  tokenVerifier: TokenVerifier;
  sleeperAdapter: SleeperAdapter;
  leagueRefreshLimiter: InMemoryRateLimiter;
  connectSleeperLimiter: InMemoryRateLimiter;
}

/**
 * Create the GraphQL context for each request.
 * Verifies the Firebase ID token once and sets userId for resolver scoping.
 */
export async function createGraphQLContext(
  req: { headers: Record<string, string | string[] | undefined> },
  deps: ContextFactoryDeps,
): Promise<GraphQLContext> {
  const authContext = await createAuthContext(
    req.headers.authorization,
    deps.tokenVerifier,
    deps.prisma,
  );

  return {
    ...authContext,
    prisma: deps.prisma,
    sleeperAdapter: deps.sleeperAdapter,
    leagueRefreshLimiter: deps.leagueRefreshLimiter,
    connectSleeperLimiter: deps.connectSleeperLimiter,
  };
}
