export const LOGIN_PATH = '/login';

const BASE = 'http://leaguelens.invalid';

/** Same-origin path to return to after sign-in; anything else becomes "/". */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || /[\\\s]/.test(raw)) return '/';
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return '/';
  }
  if (decoded.startsWith('//') || /[\\\s]/.test(decoded)) return '/';
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return '/';
  }
  if (url.origin !== BASE || url.pathname === LOGIN_PATH) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}

export function loginRedirectFor(pathname: string, search: string): string {
  const current = `${pathname}${search}`;
  return current === '/' ? LOGIN_PATH : `${LOGIN_PATH}?next=${encodeURIComponent(current)}`;
}
