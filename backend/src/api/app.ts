import { ApolloServer, type ApolloServerOptions } from '@apollo/server';
import { ApolloServerErrorCode, unwrapResolverError } from '@apollo/server/errors';
import { expressMiddleware } from '@apollo/server/express4';
import cors from 'cors';
import express, { type Express } from 'express';
import { resolvers } from './resolvers';
import { applyFieldAuth } from './field-auth';
import { createGraphQLContext, type ContextFactoryDeps, type GraphQLContext } from './context';
import { ErrorCode } from './errors';

export interface CreateAppOptions {
  typeDefs: string;
  webOrigin: string;
  deps: ContextFactoryDeps;
}

const CLIENT_SAFE_CODES = new Set<string>([
  ...Object.values(ErrorCode),
  ...Object.values(ApolloServerErrorCode).filter(
    (code) => code !== ApolloServerErrorCode.INTERNAL_SERVER_ERROR,
  ),
]);

// Errors we raise on purpose carry a known code and are safe to show.
// Anything else (Prisma, driver, bugs) is masked so connection strings,
// SQL, or stack details never reach the browser; it is logged server-side.
const formatError: ApolloServerOptions<GraphQLContext>['formatError'] = (formatted, error) => {
  const code = formatted.extensions?.code;
  if (typeof code === 'string' && CLIENT_SAFE_CODES.has(code)) {
    return formatted;
  }
  console.error('Unhandled GraphQL error:', unwrapResolverError(error));
  return {
    message: 'Internal server error',
    extensions: { code: ApolloServerErrorCode.INTERNAL_SERVER_ERROR },
  };
};

export async function createApp({ typeDefs, webOrigin, deps }: CreateAppOptions): Promise<{
  app: Express;
  server: ApolloServer<GraphQLContext>;
}> {
  const app = express();
  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/readyz', (_req, res) => {
    res.json({ status: 'ready' });
  });

  const server = new ApolloServer<GraphQLContext>({
    typeDefs,
    resolvers: applyFieldAuth(
      typeDefs,
      resolvers,
    ) as ApolloServerOptions<GraphQLContext>['resolvers'],
    formatError,
  });
  await server.start();

  app.use(
    '/graphql',
    cors({
      origin: webOrigin,
      allowedHeaders: ['authorization', 'content-type', 'apollo-require-preflight'],
    }),
    express.json({ limit: '100kb' }),
    // Typed auth errors thrown here keep their code/reason and become the
    // HTTP status via extensions.http (401/409/503).
    expressMiddleware(server, {
      context: async ({ req }) => createGraphQLContext(req, deps),
    }),
  );

  return { app, server };
}
