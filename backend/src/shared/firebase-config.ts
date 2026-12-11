// Firebase Auth config for ID-token verification (TDD Section 9.4: validate
// once at startup, fail fast, never log values). Kept separate from
// loadConfig() because only the API verifies tokens; the worker and Prisma
// CLI must not fail on missing auth settings.
//
// Two modes:
// - production: tokens are RS256-signed by Google; only the project ID is
//   needed (public keys are fetched from Google), so no service-account
//   secret is required for verification.
// - emulator: the Firebase Auth emulator issues *unsigned* tokens. To make
//   that safe, emulator mode only accepts `demo-*` project IDs (Firebase
//   reserves that prefix for emulator-only projects with no cloud backend),
//   so an unsigned token can never satisfy the audience of a real project.

export const DEFAULT_EMULATOR_PROJECT_ID = 'demo-leaguelens';

export type FirebaseAuthConfig =
  | { mode: 'production'; projectId: string }
  | { mode: 'emulator'; projectId: string; emulatorHost: string };

const PROJECT_ID_PATTERN = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const HOST_PORT_PATTERN = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/;

function read(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function validateEmulatorHost(host: string): string {
  const match = HOST_PORT_PATTERN.exec(host);
  const port = match ? Number(match[2]) : NaN;
  if (!match || port < 1 || port > 65535) {
    throw new Error(
      'Invalid FIREBASE_AUTH_EMULATOR_HOST: expected "host:port" without a scheme (e.g. 127.0.0.1:9099)',
    );
  }
  return host;
}

function validateProjectId(projectId: string): string {
  if (!PROJECT_ID_PATTERN.test(projectId)) {
    throw new Error(
      'Invalid FIREBASE_PROJECT_ID: expected 6-30 lowercase letters, digits, or hyphens, starting with a letter',
    );
  }
  return projectId;
}

export function loadFirebaseAuthConfig(env: NodeJS.ProcessEnv = process.env): FirebaseAuthConfig {
  const emulatorHost = read(env, 'FIREBASE_AUTH_EMULATOR_HOST');
  const projectId = read(env, 'FIREBASE_PROJECT_ID');

  if (emulatorHost) {
    validateEmulatorHost(emulatorHost);
    const emulatorProjectId = validateProjectId(projectId ?? DEFAULT_EMULATOR_PROJECT_ID);
    if (!emulatorProjectId.startsWith('demo-')) {
      throw new Error(
        'FIREBASE_AUTH_EMULATOR_HOST requires a demo- FIREBASE_PROJECT_ID: emulator tokens are unsigned, ' +
          'so they are only accepted for emulator-only demo- projects',
      );
    }
    if (
      (env.NODE_ENV ?? 'development') === 'production' &&
      env.FIREBASE_ALLOW_EMULATOR_IN_PRODUCTION !== 'true'
    ) {
      throw new Error(
        'FIREBASE_AUTH_EMULATOR_HOST is set with NODE_ENV=production; set FIREBASE_ALLOW_EMULATOR_IN_PRODUCTION=true ' +
          'only for local Docker images, never for a deployment',
      );
    }
    return { mode: 'emulator', projectId: emulatorProjectId, emulatorHost };
  }

  if (!projectId) {
    throw new Error(
      'Missing FIREBASE_PROJECT_ID: set it to your Firebase project ID, or set FIREBASE_AUTH_EMULATOR_HOST ' +
        'to use the local Auth emulator',
    );
  }
  validateProjectId(projectId);
  if (projectId.startsWith('demo-')) {
    throw new Error(
      'FIREBASE_PROJECT_ID is a demo- project, which only exists in the emulator; set FIREBASE_AUTH_EMULATOR_HOST',
    );
  }
  return { mode: 'production', projectId };
}
