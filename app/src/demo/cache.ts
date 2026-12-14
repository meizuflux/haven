import { DEMO_RESIDENT_ID } from './ids';

/** Browser cache key written by storage/cache.web.ts for checklist ticks and unsent messages. */
export const DEMO_RESIDENT_CACHE_KEY = `haven:resident:${DEMO_RESIDENT_ID}`;

/** Drop the demo household's device cache, including any data restored after an operator reset. */
export function clearDemoCache() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(DEMO_RESIDENT_CACHE_KEY);
  } catch {
    /* Storage can be unavailable in hardened browser modes. */
  }
}
