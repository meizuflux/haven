const sameOrigin = process.env.EXPO_PUBLIC_API_SAME_ORIGIN === '1';

export const config = {
  /**
   * Haven backend. For a phone on the same network, set this to your computer's LAN IP.
   * Deployment builds set EXPO_PUBLIC_API_SAME_ORIGIN=1 so /api resolves against the page's origin.
   */
  baseUrl: sameOrigin ? '' : (process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:8000').replace(/\/$/, ''),
  /** Live authenticated flows are default; only explicit web demo builds set EXPO_PUBLIC_DEMO_MODE=1. */
  demoMode: process.env.EXPO_PUBLIC_DEMO_MODE === '1',
  timeoutMs: 15000,
};
