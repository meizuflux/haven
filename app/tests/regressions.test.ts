import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canUseSameOriginApi, resolveBaseUrl } from '../src/constants/config';
import { colors, darkColors } from '../src/constants/theme';
import { createTextElement } from '../src/components/resident/safeMap';
import { householdSaveNotice } from '../src/resident/save';
import { subscribeRefresh } from '../src/resident/refresh';
import { createRequestSequencer } from '../src/resident/sequence';
import { newMessageId } from '../src/resident/reports';
import { dateTime, localMinute } from '../src/resident/time';
import { clearTokenSafely, endSession, isAlreadyRegistered, isAuthRejection, registrationRetryMessage } from '../src/services/api/auth';
import { ApiError } from '../src/services/api/http';
import { cachedConnection } from '../src/storage/connection';
import { contrast } from '../src/utils/contrast';

test('auth restore only rejects tokens on 401 or 403, never on offline or 500 errors', () => {
  assert.equal(isAuthRejection(new ApiError('expired', 401)), true);
  assert.equal(isAuthRejection(new ApiError('forbidden', 403)), true);
  assert.equal(isAuthRejection(new ApiError('server', 500)), false);
  assert.equal(isAuthRejection(new ApiError('timeout', 0)), false);
  assert.equal(isAuthRejection(new TypeError('network down')), false);
  assert.equal(isAuthRejection(undefined), false);
});

test('sign out clears the token even when logout fails or storage throws', async () => {
  let cleared = 0;
  await endSession(async () => { throw new ApiError('Unable to reach Haven.', 0); }, async () => { cleared += 1; });
  assert.equal(cleared, 1);
  await endSession(async () => {}, async () => { cleared += 1; throw new Error('storage unavailable'); });
  assert.equal(cleared, 2);
  let safeCleared = 0;
  await clearTokenSafely(async () => { safeCleared += 1; });
  await clearTokenSafely(async () => { throw new Error('storage unavailable'); });
  assert.equal(safeCleared, 1);
});

test('register-then-login failures tell the resident how to retry', () => {
  const message = registrationRetryMessage(new ApiError('Unable to reach Haven.', 0));
  assert.match(message, /account was created/i);
  assert.match(message, /Sign in/i);
  assert.match(message, /Unable to reach Haven/);
  assert.equal(isAlreadyRegistered(new ApiError('exists', 409)), true);
  assert.equal(isAlreadyRegistered(new ApiError('server', 500)), false);
});

test('native API configuration never becomes empty on a non-browser platform', () => {
  assert.equal(resolveBaseUrl(true, undefined, true), '');
  assert.equal(resolveBaseUrl(true, undefined, false), 'http://127.0.0.1:8000');
  assert.equal(resolveBaseUrl(true, 'http://192.168.1.5:8000/', false), 'http://192.168.1.5:8000');
  assert.equal(resolveBaseUrl(false, 'http://example.test/', true), 'http://example.test');
  assert.equal(canUseSameOriginApi({}), false);
  assert.equal(canUseSameOriginApi({ window: {} }), false);
  assert.equal(canUseSameOriginApi({ window: { location: {} } }), false);
  assert.equal(canUseSameOriginApi({ window: { location: {} }, document: {} }), true);
});

test('refresh subscriptions never touch DOM listeners on native and always clean up', () => {
  let refreshed = 0;
  let removed = 0;
  const state: { listener: ((state: string) => void) | null } = { listener: null };
  const appState = {
    addEventListener: (_type: 'change', listener: (state: string) => void) => {
      state.listener = listener;
      return { remove: () => { removed += 1; state.listener = null; } };
    },
  };
  // React Native has a global-like window object without DOM listener methods.
  const nativeWindow = {} as { addEventListener?: () => void; removeEventListener?: () => void };
  const unsubscribe = subscribeRefresh({ platform: 'ios', win: nativeWindow, doc: null, appState, refresh: () => { refreshed += 1; } });
  state.listener?.('background');
  assert.equal(refreshed, 0);
  state.listener?.('active');
  assert.equal(refreshed, 1);
  unsubscribe();
  assert.equal(removed, 1);
  state.listener?.('active');
  assert.equal(refreshed, 1);

  // Web uses DOM listeners and removes both on cleanup.
  const listeners = new Map<string, () => void>();
  const win = {
    addEventListener: (type: string, listener: () => void) => { listeners.set(`win:${type}`, listener); },
    removeEventListener: (type: string) => { listeners.delete(`win:${type}`); },
  };
  const doc = {
    visibilityState: 'visible',
    addEventListener: (type: string, listener: () => void) => { listeners.set(`doc:${type}`, listener); },
    removeEventListener: (type: string) => { listeners.delete(`doc:${type}`); },
  };
  let webRefreshed = 0;
  const stopWeb = subscribeRefresh({ platform: 'web', win, doc, appState, refresh: () => { webRefreshed += 1; } });
  listeners.get('win:focus')?.();
  assert.equal(webRefreshed, 1);
  doc.visibilityState = 'hidden';
  listeners.get('doc:visibilitychange')?.();
  assert.equal(webRefreshed, 1);
  doc.visibilityState = 'visible';
  listeners.get('doc:visibilitychange')?.();
  assert.equal(webRefreshed, 2);
  stopWeb();
  assert.equal(listeners.size, 0);
});

test('overlapping syncs only allow the newest request ticket to apply', () => {
  const sequencer = createRequestSequencer();
  const first = sequencer.begin();
  const second = sequencer.begin();
  assert.equal(first.isCurrent(), false);
  assert.equal(second.isCurrent(), true);
  assert.equal(sequencer.isCurrent(first.id), false);
  assert.equal(sequencer.isCurrent(second.id), true);
});

test('household save copy never claims a plan update when refresh failed or version did not advance', () => {
  const failed = householdSaveNotice({ planUpdated: false, refreshFailed: true });
  assert.equal(failed.tone, 'attention');
  assert.match(failed.body, /could not refresh/i);
  assert.doesNotMatch(failed.body, /has been updated/i);
  const unchanged = householdSaveNotice({ planUpdated: false, refreshFailed: false });
  assert.equal(unchanged.tone, 'confirmed');
  assert.match(unchanged.body, /did not change/i);
  assert.doesNotMatch(unchanged.body, /has been updated/i);
  const updated = householdSaveNotice({ planUpdated: true, refreshFailed: false });
  assert.equal(updated.tone, 'confirmed');
  assert.match(updated.body, /has been updated/i);
});

test('map tooltip text is assigned as text, never as HTML', () => {
  let htmlTouched = false;
  const element = {
    textContent: '' as string | null,
    get innerHTML() { return ''; },
    set innerHTML(_value: string) { htmlTouched = true; },
  };
  const created = createTextElement({
    createElement(tag: 'span') {
      assert.equal(tag, 'span');
      return element;
    },
  }, '<img src=x onerror=alert(1)> & "Shelter"');
  assert.equal(created, element);
  assert.equal(element.textContent, '<img src=x onerror=alert(1)> & "Shelter"');
  assert.equal(htmlTouched, false);
});

test('new message ids do not collide within the same millisecond or with existing ids', () => {
  const first = newMessageId(123456, () => 0.5);
  const second = newMessageId(123456, () => 0.25, [first]);
  assert.notEqual(first, second);
  const fallback = newMessageId(123456, () => 0.5, [first]);
  assert.notEqual(fallback, first);
  assert.ok(fallback.startsWith('msg-'));
  assert.equal(fallback, newMessageId(123456, () => 0.5, [first]));
});

test('updates and notices keep the date as well as the time', () => {
  const d = new Date(2026, 10, 8, 9, 5);
  assert.equal(dateTime(localMinute(d)), 'Nov 8, 09:05');
});

test('a rejected database connection is retried instead of cached forever', async () => {
  let attempts = 0;
  const open = cachedConnection(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('database busy');
    return { id: attempts };
  });
  await assert.rejects(open(), /database busy/);
  const connection = await open();
  assert.equal(connection.id, 2);
  const again = await open();
  assert.equal(again, connection);
  assert.equal(attempts, 2);
});

test('web focus ring tokens meet contrast in light and dark themes and avoid hardcoded colors', () => {
  const cssPath = decodeURIComponent(new URL('../src/styles/web.css', import.meta.url).pathname);
  const css = readFileSync(cssPath, 'utf8');
  const lightMatches = [...css.matchAll(/:root\s*\{[^}]*--color-focus:\s*(#[0-9a-fA-F]{6})/g)];
  const light = lightMatches[lightMatches.length - 1]?.[1];
  const dark = /html\[data-theme="dark"\]\s*\{[^}]*--color-focus:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1];
  assert.ok(light, 'light focus token should exist');
  assert.ok(dark, 'dark focus token should exist');
  assert.ok(contrast(light!, '#F0F6FC') >= 4.5, `light focus ${contrast(light!, '#F0F6FC').toFixed(2)}:1`);
  assert.ok(contrast(dark!, '#0D1117') >= 4.5, `dark focus ${contrast(dark!, '#0D1117').toFixed(2)}:1`);
  assert.doesNotMatch(css, /outline:\s*2px\s+solid\s+#07717C/i);
  // Keep the palette tokens imported so this test fails loudly if theme exports break.
  assert.ok(colors && darkColors);
});
