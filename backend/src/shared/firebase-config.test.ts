import { describe, expect, it } from 'vitest';
import { DEFAULT_EMULATOR_PROJECT_ID, loadFirebaseAuthConfig } from './firebase-config';

describe('loadFirebaseAuthConfig', () => {
  describe('emulator mode', () => {
    it('defaults to the demo project when only the emulator host is set', () => {
      expect(loadFirebaseAuthConfig({ FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' })).toEqual({
        mode: 'emulator',
        projectId: DEFAULT_EMULATOR_PROJECT_ID,
        emulatorHost: '127.0.0.1:9099',
      });
      expect(DEFAULT_EMULATOR_PROJECT_ID).toMatch(/^demo-/);
    });

    it('accepts an explicit demo- project id', () => {
      const config = loadFirebaseAuthConfig({
        FIREBASE_AUTH_EMULATOR_HOST: 'auth-emulator:9099',
        FIREBASE_PROJECT_ID: 'demo-custom',
      });
      expect(config).toEqual({
        mode: 'emulator',
        projectId: 'demo-custom',
        emulatorHost: 'auth-emulator:9099',
      });
    });

    it('trims surrounding whitespace from values', () => {
      const config = loadFirebaseAuthConfig({
        FIREBASE_AUTH_EMULATOR_HOST: '  localhost:9099 ',
        FIREBASE_PROJECT_ID: ' demo-leaguelens ',
      });
      expect(config).toMatchObject({
        emulatorHost: 'localhost:9099',
        projectId: 'demo-leaguelens',
      });
    });

    it('refuses a non-demo project id, so unsigned tokens can never pass for a real project', () => {
      expect(() =>
        loadFirebaseAuthConfig({
          FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099',
          FIREBASE_PROJECT_ID: 'leaguelens-prod',
        }),
      ).toThrow(/demo-/);
    });

    it.each([
      'http://localhost:9099',
      'localhost',
      'localhost:',
      ':9099',
      'localhost:0',
      'localhost:70000',
      'localhost:99a',
      'local host:9099',
    ])('rejects malformed emulator host %j', (host) => {
      expect(() => loadFirebaseAuthConfig({ FIREBASE_AUTH_EMULATOR_HOST: host })).toThrow(
        /FIREBASE_AUTH_EMULATOR_HOST/,
      );
    });

    it('accepts a bracketed IPv6 emulator host', () => {
      expect(loadFirebaseAuthConfig({ FIREBASE_AUTH_EMULATOR_HOST: '[::1]:9099' })).toMatchObject({
        emulatorHost: '[::1]:9099',
      });
    });

    it('refuses emulator mode under NODE_ENV=production without an explicit opt-in', () => {
      expect(() =>
        loadFirebaseAuthConfig({
          NODE_ENV: 'production',
          FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099',
        }),
      ).toThrow(/FIREBASE_ALLOW_EMULATOR_IN_PRODUCTION/);
    });

    it.each(['1', 'yes', 'TRUE ', 'false', ''])(
      'treats opt-in value %j as not opted in (only the exact string "true" counts)',
      (value) => {
        expect(() =>
          loadFirebaseAuthConfig({
            NODE_ENV: 'production',
            FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099',
            FIREBASE_ALLOW_EMULATOR_IN_PRODUCTION: value,
          }),
        ).toThrow(/FIREBASE_ALLOW_EMULATOR_IN_PRODUCTION/);
      },
    );

    it('allows emulator mode under NODE_ENV=production with the explicit opt-in (local Docker images)', () => {
      expect(
        loadFirebaseAuthConfig({
          NODE_ENV: 'production',
          FIREBASE_AUTH_EMULATOR_HOST: 'auth-emulator:9099',
          FIREBASE_ALLOW_EMULATOR_IN_PRODUCTION: 'true',
        }),
      ).toMatchObject({ mode: 'emulator' });
    });

    it('treats an empty emulator host as unset', () => {
      expect(
        loadFirebaseAuthConfig({
          FIREBASE_AUTH_EMULATOR_HOST: '  ',
          FIREBASE_PROJECT_ID: 'leaguelens-prod',
        }),
      ).toEqual({ mode: 'production', projectId: 'leaguelens-prod' });
    });
  });

  describe('production mode', () => {
    it('uses FIREBASE_PROJECT_ID when no emulator host is set', () => {
      expect(loadFirebaseAuthConfig({ FIREBASE_PROJECT_ID: 'leaguelens-prod' })).toEqual({
        mode: 'production',
        projectId: 'leaguelens-prod',
      });
    });

    it('requires FIREBASE_PROJECT_ID and names both ways to fix it', () => {
      expect(() => loadFirebaseAuthConfig({})).toThrow(
        /FIREBASE_PROJECT_ID.*FIREBASE_AUTH_EMULATOR_HOST/s,
      );
      expect(() => loadFirebaseAuthConfig({ FIREBASE_PROJECT_ID: '' })).toThrow(
        /FIREBASE_PROJECT_ID/,
      );
    });

    it('rejects a demo- project id without the emulator (it has no real backend)', () => {
      expect(() => loadFirebaseAuthConfig({ FIREBASE_PROJECT_ID: 'demo-leaguelens' })).toThrow(
        /FIREBASE_AUTH_EMULATOR_HOST/,
      );
    });

    it.each([
      'Leaguelens',
      'abc',
      'has_underscore',
      '1starts-with-digit',
      'ends-with-hyphen-',
      'a'.repeat(31),
    ])('rejects malformed project id %j', (projectId) => {
      expect(() => loadFirebaseAuthConfig({ FIREBASE_PROJECT_ID: projectId })).toThrow(
        /Invalid FIREBASE_PROJECT_ID/,
      );
    });

    it('never echoes unrelated secret values in errors', () => {
      try {
        loadFirebaseAuthConfig({ FIREBASE_PRIVATE_KEY: 'super-secret-value' });
        expect.unreachable();
      } catch (error) {
        expect(String(error)).not.toContain('super-secret-value');
      }
    });
  });
});
