// Pure helpers for Cerebra URLs (SDLC §4.4).

export interface GetDataRef {
  /** The inner endpoint without its own query string, e.g. "/assetMonitoring/getHmiParameters". */
  endpoint: string;
  /** The whole inner `url` value, with its own query string. */
  innerUrl: string;
}

/** `…/getData?url=/assetMonitoring/x?y=1` → { endpoint: "/assetMonitoring/x", innerUrl: "/assetMonitoring/x?y=1" }; anything else → null. */
export function parseGetData(rawUrl: string): GetDataRef | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!u.pathname.endsWith('/getData')) return null;
  const inner = u.searchParams.get('url');
  if (!inner || !inner.startsWith('/')) return null;
  const q = inner.indexOf('?');
  return { endpoint: q === -1 ? inner : inner.slice(0, q), innerUrl: inner };
}

const LOGIN_HOSTS = new Set([
  'login.microsoftonline.com',
  'login.microsoft.com',
  'login.live.com',
  'login.windows.net',
]);

/** True when the address is Microsoft's sign-in page (SRW-FR-11). */
export function isLoginUrl(rawUrl: string): boolean {
  try {
    return LOGIN_HOSTS.has(new URL(rawUrl).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Origin and path only, for printing: a query string or fragment can hold sign-in codes. */
export function safeUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '(not a URL)';
  }
}
