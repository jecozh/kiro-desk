const DEFAULT_SESSION_COOKIE = 'kiro-desk.sid';

export interface SessionCookie {
  name: string;
  value: string;
}

/**
 * Extracts a named cookie value from one or more `Set-Cookie` header values.
 * Handles both `Headers.getSetCookie()` arrays and comma-joined single header strings.
 */
export function extractSessionCookie(
  setCookieHeaders: string | string[] | null | undefined,
  cookieName: string = DEFAULT_SESSION_COOKIE,
): SessionCookie | null {
  if (!setCookieHeaders) return null;

  const rawList = Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : setCookieHeaders.split(/,(?=\s*[^;=,\s]+=)/);

  for (const header of rawList) {
    const firstPart = header.split(';', 1)[0]?.trim();
    if (!firstPart) continue;
    const eq = firstPart.indexOf('=');
    if (eq <= 0) continue;
    const name = firstPart.slice(0, eq).trim();
    const value = firstPart.slice(eq + 1).trim();
    if (name === cookieName && value.length > 0) {
      return { name, value };
    }
  }
  return null;
}

/**
 * Authenticates against the local server's `/api/login` endpoint and returns the
 * `kiro-desk.sid` cookie so Electron can inject it into the BrowserWindow session
 * without exposing the launch token to renderer code.
 */
export async function loginAndGetCookie(
  baseUrl: string,
  token: string,
  cookieName: string = DEFAULT_SESSION_COOKIE,
  fetchImpl: typeof fetch = fetch,
): Promise<SessionCookie> {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/login`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Kiro Desk Desktop',
    },
    body: JSON.stringify({ token }),
  });

  if (!res.ok) {
    throw new Error(`Desktop login failed with HTTP ${res.status}`);
  }

  const headerList =
    typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const cookie =
    extractSessionCookie(headerList.length > 0 ? headerList : res.headers.get('set-cookie'), cookieName);

  if (!cookie) {
    throw new Error(`Desktop login succeeded but did not return cookie "${cookieName}"`);
  }
  return cookie;
}
