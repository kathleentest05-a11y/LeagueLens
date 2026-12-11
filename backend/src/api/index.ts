import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../shared/config';
import { loadEnvFiles } from '../shared/env';
import { getDb } from '../shared/db';
import { loadFirebaseAuthConfig } from '../shared/firebase-config';
import { createApp } from './app';
import { FirebaseTokenVerifier } from './token-verifier';
import { StubSleeperAdapter } from './sleeper-adapter';
import { InMemoryRateLimiter } from './rate-limiter';

async function main(): Promise<void> {
  loadEnvFiles();
  const config = loadConfig();
  const firebaseAuth = loadFirebaseAuthConfig();
  const typeDefs = readFileSync(join(__dirname, 'schema.graphql'), 'utf-8');

  if (firebaseAuth.mode === 'emulator') {
    console.warn(
      `[auth] Firebase Auth EMULATOR mode (project ${firebaseAuth.projectId}): unsigned tokens accepted. Local development only.`,
    );
  }

  const prisma = getDb();
  const { app, server } = await createApp({
    typeDefs,
    webOrigin: config.webOrigin,
    deps: {
      prisma,
      tokenVerifier: new FirebaseTokenVerifier({ config: firebaseAuth }),
      sleeperAdapter: new StubSleeperAdapter(),
      leagueRefreshLimiter: new InMemoryRateLimiter(300), // 5 minutes
      connectSleeperLimiter: new InMemoryRateLimiter(600), // 10 minutes
    },
  });

  const httpServer = app.listen(config.port, () => {
    console.log(`LeagueLens API listening on http://localhost:${config.port}/graphql`);
  });

  const shutdown = async () => {
    await server.stop();
    await prisma.$disconnect();
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((error: unknown) => {
  console.error('API failed to start:', error instanceof Error ? error.message : error);
  process.exit(1);
});
