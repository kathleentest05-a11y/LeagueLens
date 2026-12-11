// Tests for user scoping enforcement

import { describe, it, expect } from 'vitest';
import { requireAuth, assertOwnership } from './scoping';
import { ErrorCode } from './errors';
import type { GraphQLContext } from './context';

describe('requireAuth', () => {
  it('should return userId when authenticated', () => {
    const ctx = { userId: 'user-123' } as GraphQLContext;
    const userId = requireAuth(ctx);
    expect(userId).toBe('user-123');
  });

  it.each([undefined, null, {}])('should throw UNAUTHENTICATED for a missing context (%j)', (ctx) => {
    expect(() => requireAuth(ctx as GraphQLContext)).toThrowError(
      expect.objectContaining({ extensions: expect.objectContaining({ code: ErrorCode.UNAUTHENTICATED }) }),
    );
  });

  it('should throw UNAUTHENTICATED when not authenticated', () => {
    const ctx = { userId: null } as GraphQLContext;
    expect(() => requireAuth(ctx)).toThrowError(
      expect.objectContaining({
        extensions: expect.objectContaining({
          code: ErrorCode.UNAUTHENTICATED,
        }),
      }),
    );
  });
});

describe('assertOwnership', () => {
  it('should pass when resource belongs to user', () => {
    const ctx = { userId: 'user-123' } as GraphQLContext;
    expect(() => assertOwnership(ctx, 'user-123', 'Team')).not.toThrow();
  });

  it('should report another users resource as NOT_FOUND (no existence oracle, no bogus sign-out)', () => {
    const ctx = { userId: 'user-123' } as GraphQLContext;
    expect(() => assertOwnership(ctx, 'user-456', 'Team')).toThrowError(
      expect.objectContaining({
        message: 'Team not found',
        extensions: expect.objectContaining({
          code: ErrorCode.NOT_FOUND,
        }),
      }),
    );
  });

  it('should treat an empty-string userId as unauthenticated', () => {
    const ctx = { userId: '' } as unknown as GraphQLContext;
    expect(() => assertOwnership(ctx, '', 'Team')).toThrowError(
      expect.objectContaining({ extensions: expect.objectContaining({ code: ErrorCode.UNAUTHENTICATED }) }),
    );
  });

  it('should throw when not authenticated', () => {
    const ctx = { userId: null } as GraphQLContext;
    expect(() => assertOwnership(ctx, 'user-123', 'Team')).toThrowError(
      expect.objectContaining({
        extensions: expect.objectContaining({
          code: ErrorCode.UNAUTHENTICATED,
        }),
      }),
    );
  });
});
