import { config } from '../constants/config';
import { clearDemoCache } from './cache';
import { DEMO_RESIDENT_ID } from './ids';
import { isDemoMode } from './mode';

const demoHeaders = { Accept: 'application/json', 'X-Haven-Demo': '1' };
const RESET_EVENT = 'haven:demo-reset';

async function post(path: string) {
  return fetch(`${config.baseUrl}${path}`, {
    method: 'POST', credentials: 'same-origin', headers: demoHeaders,
  });
}

/** Reset only this browser's server-side demo session, then discard its cached resident state. */
export async function resetDemoSession() {
  if (!isDemoMode) return;
  let response = await post('/api/demo/session/reset');
  if (response.status === 401) {
    const created = await post('/api/demo/session');
    if (!created.ok) throw new Error('Could not start the demo session.');
    response = await post('/api/demo/session/reset');
  }
  if (!response.ok) throw new Error('Could not reset the demo session.');
  clearDemoCache();
}

/**
 * The shared demo shell dispatches a reset event before reloading both frames. Clear this app's
 * cached resident state synchronously so old checklist ticks or help messages cannot reappear.
 */
export function listenForDemoReset() {
  if (typeof window === 'undefined') return () => {};
  const clear = () => clearDemoCache();
  const onMessage = (event: MessageEvent) => {
    if (event.origin === window.location.origin && event.data?.type === RESET_EVENT) clear();
  };
  window.addEventListener(RESET_EVENT, clear);
  window.addEventListener('message', onMessage);
  return () => {
    window.removeEventListener(RESET_EVENT, clear);
    window.removeEventListener('message', onMessage);
  };
}

export { DEMO_RESIDENT_ID };
