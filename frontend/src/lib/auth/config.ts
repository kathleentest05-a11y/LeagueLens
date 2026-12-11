// Browser Firebase Auth config (TDD 9.2: NEXT_PUBLIC_* only, non-secret).
// The Web API key is not a secret; it only identifies the project to Google.

export interface FirebaseWebConfig {
  apiKey: string;
  projectId: string;
  emulatorHost: string | null;
  identityToolkitUrl: string;
  secureTokenUrl: string;
}

export interface FirebaseWebEnv {
  apiKey?: string;
  projectId?: string;
  emulatorHost?: string;
}

const HOST_PORT_PATTERN = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/;

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** Next.js only inlines NEXT_PUBLIC_* when referenced literally. */
export function readPublicFirebaseEnv(): FirebaseWebEnv {
  return {
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    emulatorHost: process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST,
  };
}

export function loadFirebaseWebConfig(env: FirebaseWebEnv): FirebaseWebConfig {
  const emulatorHost = clean(env.emulatorHost);
  const apiKey = clean(env.apiKey);
  const projectId = clean(env.projectId);

  if (emulatorHost) {
    const match = HOST_PORT_PATTERN.exec(emulatorHost);
    const port = match ? Number(match[2]) : NaN;
    if (!match || port < 1 || port > 65535) {
      throw new Error(
        'Invalid NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST: expected "host:port" (e.g. 127.0.0.1:9099)',
      );
    }
    return {
      apiKey: apiKey ?? 'fake-api-key',
      projectId: projectId ?? 'demo-leaguelens',
      emulatorHost,
      identityToolkitUrl: `http://${emulatorHost}/identitytoolkit.googleapis.com/v1`,
      secureTokenUrl: `http://${emulatorHost}/securetoken.googleapis.com/v1`,
    };
  }

  if (!apiKey) {
    throw new Error(
      'Missing NEXT_PUBLIC_FIREBASE_API_KEY (or set NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST for local dev)',
    );
  }
  if (!projectId) {
    throw new Error('Missing NEXT_PUBLIC_FIREBASE_PROJECT_ID');
  }
  return {
    apiKey,
    projectId,
    emulatorHost: null,
    identityToolkitUrl: 'https://identitytoolkit.googleapis.com/v1',
    secureTokenUrl: 'https://securetoken.googleapis.com/v1',
  };
}
