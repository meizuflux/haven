const sameOrigin = process.env.EXPO_PUBLIC_API_SAME_ORIGIN === '1';

/** Same-origin relative API paths only work in a browser page, never in a native app. */
export function canUseSameOriginApi(
  globals: { window?: unknown; document?: unknown } = globalThis as { window?: unknown; document?: unknown },
): boolean {
  const win = globals.window as { location?: unknown } | undefined;
  return !!win && typeof win.location !== 'undefined' && typeof globals.document !== 'undefined';
}

/** Resolve the API base, keeping a real absolute fallback when same-origin is set outside a browser. */
export function resolveBaseUrl(sameOriginSetting: boolean, envBaseUrl: string | undefined, browserPage: boolean): string {
  const fallback = (envBaseUrl ?? 'http://127.0.0.1:8000').replace(/\/$/, '');
  return sameOriginSetting && browserPage ? '' : fallback;
}

export const config = {
  /**
   * Haven backend. For a phone on the same network, set this to your computer's LAN IP.
   * Deployment builds set EXPO_PUBLIC_API_SAME_ORIGIN=1 so /api resolves against the page's origin.
   * On native there is no page origin, so a relative base would silently break requests.
   */
  baseUrl: resolveBaseUrl(sameOrigin, process.env.EXPO_PUBLIC_API_BASE_URL, canUseSameOriginApi()),
  /** Live authenticated flows are default; only explicit web demo builds set EXPO_PUBLIC_DEMO_MODE=1. */
  demoMode: process.env.EXPO_PUBLIC_DEMO_MODE === '1',
  timeoutMs: 15000,
};
