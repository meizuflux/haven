import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';

test('demo transport prefixes resident routes, bootstraps once per session and retries once after 401', async () => {
  process.env.EXPO_PUBLIC_DEMO_MODE = '1';
  process.env.EXPO_PUBLIC_API_SAME_ORIGIN = '1';
  const lockNames: string[] = [];
  const calls: { url: string; method: string; headers: Headers; credentials: string | undefined }[] = [];
  (globalThis as { window?: unknown }).window = {};
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: async (name: string, run: () => Promise<void>) => {
          lockNames.push(name);
          return run();
        },
      },
    },
  });
  let dataCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), credentials: init?.credentials,
    });
    if (url.endsWith('/api/demo/session')) {
      return new Response(null, { status: 204 });
    }
    if (url.endsWith('/api/demo/resident/families/family_0062')) {
      dataCalls += 1;
      if (dataCalls === 1) {
        return new Response(JSON.stringify({ error: { message: 'Session expired' } }), {
          status: 401, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ id: 'family_0062' }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error('Unexpected request: ' + url);
  };
  try {
    const { makeHttpClient } = await import('../src/services/api/http');
    const client = makeHttpClient('', async () => 'stale-live-token');
    const family = await client('/api/families/family_0062', z.object({ id: z.string() }));
    assert.equal(family.id, 'family_0062');
    assert.deepEqual(calls.map((call) => call.url), [
      '/api/demo/session',
      '/api/demo/resident/families/family_0062',
      '/api/demo/session',
      '/api/demo/resident/families/family_0062',
    ]);
    assert.deepEqual(lockNames, ['haven-demo-session', 'haven-demo-session']);
    for (const call of calls) {
      assert.equal(call.headers.get('X-Haven-Demo'), '1');
      assert.equal(call.headers.get('Authorization'), null);
      assert.equal(call.credentials, 'same-origin');
    }
    assert.equal(calls[0]?.method, 'POST');
    assert.equal(calls[2]?.method, 'POST');
  } finally {
    globalThis.fetch = originalFetch;
    delete (globalThis as { window?: unknown }).window;
  }
});
