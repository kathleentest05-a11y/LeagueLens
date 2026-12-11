import { describe, expect, it } from 'vitest';
import { LOGIN_PATH, loginRedirectFor, safeNextPath } from './redirect';

describe('safeNextPath', () => {
  it.each([
    ['/teams/abc', '/teams/abc'],
    ['/settings?tab=alerts#x', '/settings?tab=alerts#x'],
    ['/', '/'],
  ])('keeps same-origin path %j', (raw, expected) => {
    expect(safeNextPath(raw)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    '',
    'teams',
    'https://evil.example.com',
    '//evil.example.com',
    '/\\evil.example.com',
    '\\\\evil.example.com',
    'javascript:alert(1)',
    '/%2F%2Fevil.example.com',
    ' /teams',
    '/\t/evil.example.com',
  ])('falls back to / for unsafe value %j', (raw) => {
    expect(safeNextPath(raw)).toBe('/');
  });

  it.each([LOGIN_PATH, `${LOGIN_PATH}?next=/x`])(
    'never redirects back to the login page (%j)',
    (raw) => {
      expect(safeNextPath(raw)).toBe('/');
    },
  );
});

describe('loginRedirectFor', () => {
  it('encodes the current location as next', () => {
    expect(loginRedirectFor('/teams/abc', '?week=3')).toBe('/login?next=%2Fteams%2Fabc%3Fweek%3D3');
  });

  it('omits next for the home page', () => {
    expect(loginRedirectFor('/', '')).toBe('/login');
  });
});
