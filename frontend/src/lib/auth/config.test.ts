import { describe, expect, it } from 'vitest';
import { loadFirebaseWebConfig } from './config';

describe('loadFirebaseWebConfig', () => {
  it('targets the emulator with a fake API key and demo project by default', () => {
    expect(loadFirebaseWebConfig({ emulatorHost: '127.0.0.1:9099' })).toEqual({
      apiKey: 'fake-api-key',
      projectId: 'demo-leaguelens',
      emulatorHost: '127.0.0.1:9099',
      identityToolkitUrl: 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1',
      secureTokenUrl: 'http://127.0.0.1:9099/securetoken.googleapis.com/v1',
    });
  });

  it('keeps an explicit API key and project id in emulator mode', () => {
    expect(
      loadFirebaseWebConfig({ emulatorHost: 'localhost:9099', apiKey: 'k', projectId: 'demo-x' }),
    ).toMatchObject({ apiKey: 'k', projectId: 'demo-x' });
  });

  it('targets Google endpoints over https in production', () => {
    expect(loadFirebaseWebConfig({ apiKey: 'AIza-key', projectId: 'leaguelens-prod' })).toEqual({
      apiKey: 'AIza-key',
      projectId: 'leaguelens-prod',
      emulatorHost: null,
      identityToolkitUrl: 'https://identitytoolkit.googleapis.com/v1',
      secureTokenUrl: 'https://securetoken.googleapis.com/v1',
    });
  });

  it('treats blank/whitespace values as unset', () => {
    expect(
      loadFirebaseWebConfig({ emulatorHost: '  ', apiKey: ' AIza-key ', projectId: ' p-roject ' }),
    ).toMatchObject({ emulatorHost: null, apiKey: 'AIza-key', projectId: 'p-roject' });
  });

  it('requires an API key outside the emulator', () => {
    expect(() => loadFirebaseWebConfig({ projectId: 'leaguelens-prod' })).toThrow(
      /NEXT_PUBLIC_FIREBASE_API_KEY/,
    );
  });

  it('requires a project id outside the emulator', () => {
    expect(() => loadFirebaseWebConfig({ apiKey: 'k' })).toThrow(/NEXT_PUBLIC_FIREBASE_PROJECT_ID/);
  });

  it.each(['http://localhost:9099', 'localhost', 'localhost:abc', 'localhost:0', 'host/path:9099'])(
    'rejects malformed emulator host %j',
    (emulatorHost) => {
      expect(() => loadFirebaseWebConfig({ emulatorHost })).toThrow(
        /NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST/,
      );
    },
  );
});
