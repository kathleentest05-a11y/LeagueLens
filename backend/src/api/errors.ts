// Typed GraphQL errors (TDD §2.2)
// Use via errors.extensions.code for structured error handling in the UI

import { GraphQLError } from 'graphql';

export enum ErrorCode {
  // Auth errors
  UNAUTHENTICATED = 'UNAUTHENTICATED',
  AUTH_UNAVAILABLE = 'AUTH_UNAVAILABLE',
  ACCOUNT_CONFLICT = 'ACCOUNT_CONFLICT',

  // Provider errors
  SLEEPER_USER_NOT_FOUND = 'SLEEPER_USER_NOT_FOUND',
  SLEEPER_NO_LEAGUES = 'SLEEPER_NO_LEAGUES',
  PROVIDER_UNAVAILABLE = 'PROVIDER_UNAVAILABLE',
  
  // Rate limiting
  REFRESH_COOLDOWN = 'REFRESH_COOLDOWN',
  
  // Generic errors
  NOT_FOUND = 'NOT_FOUND',
}

// Why authentication failed. Clients branch on this: TOKEN_EXPIRED means
// force-refresh the ID token and retry once; anything else means sign in.
export type AuthFailureReason = 'MISSING_TOKEN' | 'MALFORMED_HEADER' | 'INVALID_TOKEN' | 'TOKEN_EXPIRED';

export interface ErrorExtensions {
  code: ErrorCode;
  retryAfterSeconds?: number;
  reason?: AuthFailureReason;
  // Apollo Server uses this as the HTTP status when the error is thrown while
  // building the request context, and strips it from the response body.
  http?: { status: number };
}

export function createGraphQLError(
  message: string,
  code: ErrorCode,
  extensions?: Omit<ErrorExtensions, 'code'>,
): GraphQLError {
  return new GraphQLError(message, {
    extensions: {
      code,
      ...extensions,
    },
  });
}

// Convenience error factories
// Field-level: a resolver needs a user and the request had none. Stays a
// GraphQL error (HTTP 200) so public sibling fields still resolve.
export const UnauthenticatedError = (
  message = 'Authentication required',
  reason: AuthFailureReason = 'MISSING_TOKEN',
): GraphQLError => createGraphQLError(message, ErrorCode.UNAUTHENTICATED, { reason });

// Request-level: the credentials sent are unusable, so the whole request
// fails with HTTP 401 (thrown while building the context).
export const InvalidCredentialsError = (message: string, reason: AuthFailureReason): GraphQLError =>
  createGraphQLError(message, ErrorCode.UNAUTHENTICATED, { reason, http: { status: 401 } });

export const AuthUnavailableError = (): GraphQLError =>
  createGraphQLError('Authentication is temporarily unavailable', ErrorCode.AUTH_UNAVAILABLE, {
    http: { status: 503 },
  });

export const AccountConflictError = (): GraphQLError =>
  createGraphQLError(
    'This email is already linked to a different account; verify your email or contact support',
    ErrorCode.ACCOUNT_CONFLICT,
    { http: { status: 409 } },
  );

export const NotFoundError = (resource: string): GraphQLError =>
  createGraphQLError(`${resource} not found`, ErrorCode.NOT_FOUND);

export const SleeperUserNotFoundError = (username: string): GraphQLError =>
  createGraphQLError(
    `Sleeper user "${username}" not found`,
    ErrorCode.SLEEPER_USER_NOT_FOUND,
  );

export const SleeperNoLeaguesError = (username: string): GraphQLError =>
  createGraphQLError(
    `No current-season NFL leagues found for Sleeper user "${username}"`,
    ErrorCode.SLEEPER_NO_LEAGUES,
  );

export const ProviderUnavailableError = (provider: string): GraphQLError =>
  createGraphQLError(
    `Provider ${provider} is temporarily unavailable`,
    ErrorCode.PROVIDER_UNAVAILABLE,
  );

export const RefreshCooldownError = (retryAfterSeconds: number): GraphQLError =>
  createGraphQLError(
    `Please wait ${retryAfterSeconds} seconds before refreshing again`,
    ErrorCode.REFRESH_COOLDOWN,
    { retryAfterSeconds },
  );
