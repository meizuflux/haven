import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';

// The app's demo transport always talks to the resident namespace, regardless of which build calls it.
process.env.EXPO_PUBLIC_DEMO_MODE = '1';
process.env.EXPO_PUBLIC_API_SAME_ORIGIN = '1';

type Call = { url: string; method: string; headers: Headers; credentials: string | undefined };

function demoBrowser() {
  (globalThis as { window?: unknown }).window = {};
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: async (_name: string, run: () => Promise<void>) => run(),
      },
    },
  });
}

function restoreBrowser(originalFetch: typeof fetch) {
  globalThis.fetch = originalFetch;
  delete (globalThis as { window?: unknown }).window;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: undefined });
}

test('every demo data route carries exactly one resident prefix and the demo header', async () => {
  const calls: Call[] = [];
  const originalFetch = globalThis.fetch;
  demoBrowser();
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), credentials: init?.credentials,
    });
    if (url.endsWith('/api/demo/session')) return new Response(null, { status: 204 });
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const { makeHttpClient } = await import('../src/services/api/http');
    const { residentEndpoints } = await import('../src/resident/endpoints');
    const client = makeHttpClient('', async () => 'stale-live-token');
    const schema = z.object({});
    const requests: { path: string; options?: { method?: string; body?: unknown } }[] = [
      { path: residentEndpoints.disasters },
      { path: residentEndpoints.family('family_0062') },
      { path: residentEndpoints.plan('family_0062') },
      { path: residentEndpoints.generatePlan('family_0062'), options: { method: 'POST' } },
      { path: residentEndpoints.reports('family_0062') },
      { path: residentEndpoints.reports('family_0062'), options: { method: 'POST', body: { type: 'need_help', client_request_id: 'msg-1' } } },
      { path: residentEndpoints.updates('golden_gate_hurricane') },
      { path: residentEndpoints.shelters('golden_gate_hurricane') },
      { path: residentEndpoints.hurricane('golden_gate_hurricane') },
      { path: residentEndpoints.me },
      // A path already in the resident namespace must never be prefixed a second time.
      { path: '/api/demo/resident/families/family_0062' },
    ];
    for (const request of requests) await client(request.path, schema, request.options);

    const session = calls[0];
    assert.equal(session?.url, '/api/demo/session');
    assert.equal(session?.method, 'POST');
    assert.deepEqual(calls.slice(1).map((call) => call.url), [
      '/api/demo/resident/disasters',
      '/api/demo/resident/families/family_0062',
      '/api/demo/resident/families/family_0062/plan',
      '/api/demo/resident/families/family_0062/plan/generate',
      '/api/demo/resident/families/family_0062/reports',
      '/api/demo/resident/families/family_0062/reports',
      '/api/demo/resident/disasters/golden_gate_hurricane/updates',
      '/api/demo/resident/shelters?disaster_id=golden_gate_hurricane',
      '/api/demo/resident/disasters/golden_gate_hurricane/hurricane',
      '/api/demo/resident/me',
      '/api/demo/resident/families/family_0062',
    ]);
    for (const call of calls) {
      assert.equal(call.headers.get('X-Haven-Demo'), '1');
      assert.equal(call.headers.get('Authorization'), null);
      assert.equal(call.credentials, 'same-origin');
    }
    for (const call of calls.slice(1)) {
      assert.equal(call.url.split('/api/demo/resident/').length - 1, 1, call.url);
      assert.doesNotMatch(call.url, /\/api\/demo\/resident\/api\//);
    }
  } finally {
    restoreBrowser(originalFetch);
  }
});

test('204 responses, pre-aborted requests, timeouts and network failures keep the original client behaviour', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    const { makeHttpClient, ApiError } = await import('../src/services/api/http');

    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      const url = String(input);
      if (url === '/health') return new Response(null, { status: 204 });
      if (url === '/slow') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
        });
      }
      throw new TypeError('network down');
    };
    const client = makeHttpClient('', async () => null, 20);

    assert.equal(await client('/health', z.null(), { method: 'POST' }), null);

    const controller = new AbortController();
    controller.abort();
    const before = calls;
    await assert.rejects(client('/health', z.null(), { signal: controller.signal }), (error: unknown) =>
      error instanceof ApiError && error.message === 'Request cancelled.');
    assert.equal(calls, before, 'a pre-aborted request must not start a network call');

    await assert.rejects(client('/slow', z.null(), { timeout: 5 }), (error: unknown) =>
      error instanceof ApiError && /timed out/i.test(error.message));

    await assert.rejects(client('/offline', z.null()), (error: unknown) =>
      error instanceof ApiError && /Unable to reach Haven/i.test(error.message));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an already-prefixed resident route still bootstraps exactly once', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  demoBrowser();
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/api/demo/session')) return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ id: 'family_0062' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const { makeHttpClient } = await import('../src/services/api/http');
    const client = makeHttpClient('', async () => null);
    const family = await client('/api/demo/resident/families/family_0062', z.object({ id: z.string() }));
    assert.equal(family.id, 'family_0062');
    assert.deepEqual(calls, [
      '/api/demo/session',
      '/api/demo/resident/families/family_0062',
    ]);
    assert.equal(calls[1]?.split('/api/demo/resident/').length, 2);
  } finally {
    restoreBrowser(originalFetch);
  }
});

test('a native client never rewrites requests to the browser demo namespace', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Call[] = [];
  demoBrowser();
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', headers: new Headers(init?.headers), credentials: init?.credentials });
    return new Response(JSON.stringify({ id: 'fam_1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    // config.demoMode is true in this file via EXPO_PUBLIC_DEMO_MODE, but the native platform flag wins.
    const { makeHttpClient } = await import('../src/services/api/http');
    const client = makeHttpClient('http://127.0.0.1:8000', async () => 'live-token', 1000, { isWeb: false });
    const family = await client('/api/families/fam_1', z.object({ id: z.string() }));
    assert.equal(family.id, 'fam_1');
    assert.deepEqual(calls.map((call) => call.url), ['http://127.0.0.1:8000/api/families/fam_1']);
    assert.equal(calls[0]?.headers.get('Authorization'), 'Bearer live-token');
    assert.equal(calls[0]?.headers.get('X-Haven-Demo'), null);
  } finally {
    restoreBrowser(originalFetch);
  }
});

test('a demo bootstrap failure times out cleanly and a later request can retry', async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; method: string }[] = [];
  let sessionCalls = 0;
  demoBrowser();
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url.endsWith('/api/demo/session')) {
      sessionCalls += 1;
      if (sessionCalls === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
        });
      }
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ id: 'family_0062' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const { makeHttpClient } = await import('../src/services/api/http');
    const client = makeHttpClient('', async () => null, 20);
    await assert.rejects(client('/api/families/family_0062', z.object({ id: z.string() })), /demo session request timed out/i);
    assert.equal(calls.length, 1);
    const family = await client('/api/families/family_0062', z.object({ id: z.string() }));
    assert.equal(family.id, 'family_0062');
    assert.equal(sessionCalls, 2);
    assert.deepEqual(calls.map((call) => call.url), [
      '/api/demo/session',
      '/api/demo/session',
      '/api/demo/resident/families/family_0062',
    ]);
  } finally {
    restoreBrowser(originalFetch);
  }
});
