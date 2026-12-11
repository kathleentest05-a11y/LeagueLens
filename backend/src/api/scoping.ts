// User scoping helpers (TDD §2.2)
// Every resolver must scope to ctx.userId; no resolver returns another user's data

import { NotFoundError, UnauthenticatedError } from './errors';

type AuthLike = { userId?: string | null } | null | undefined;

/**
 * Require authentication and return the userId
 * Throws UNAUTHENTICATED if not authenticated
 */
export function requireAuth(ctx: AuthLike): string {
  if (!ctx?.userId) {
    throw UnauthenticatedError();
  }
  return ctx.userId;
}

/**
 * Check if a resource belongs to the authenticated user.
 * Another user's resource is reported as NOT_FOUND, indistinguishable from a
 * missing one: it avoids an ID-enumeration oracle, and UNAUTHENTICATED would
 * wrongly tell the client its session is bad (triggering refresh/sign-out).
 */
export function assertOwnership(ctx: AuthLike, resourceUserId: string, resourceName: string): void {
  const userId = requireAuth(ctx);
  if (resourceUserId !== userId) {
    throw NotFoundError(resourceName);
  }
}
