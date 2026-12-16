import type { z } from 'zod';
import { config } from '../../constants/config';
export class ApiError extends Error {
  constructor(message: string, public status = 0) { super(message); this.name = 'ApiError'; }
}

/** Map one app API path onto the resident demo namespace, exactly once. */
export function residentDemoPath(path: string): string {
  if (!path.startsWith('/api/')) return path;
  if (path.startsWith('/api/demo/resident/')) return path;
  if (path.startsWith('/api/demo/')) return `/api/demo/resident/${path.slice('/api/demo/'.length)}`;
  return `/api/demo/resident/${path.slice('/api/'.length)}`;
}

export interface HttpClientOptions {
  /** Explicit platform signal. Native builds pass false so browser demo routing never runs there. */
  isWeb?: boolean;
}

export function makeHttpClient(baseUrl: string, getToken: () => Promise<string | null>, timeoutMs = 15000, options: HttpClientOptions = {}) {
  // The default keeps standalone/test callers working when they provide a browser-like window.
  const browser = options.isWeb ?? (typeof window !== 'undefined');
  const demoEnabled = config.demoMode && browser;
  let demoReady = false;
  let demoBootstrap: Promise<void> | null = null;

  const postDemoSession = async (path = '/api/demo/session') => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { Accept: 'application/json', 'X-Haven-Demo': '1' },
      });
      if (!response.ok) {
        let detail = '';
        try { const error = await response.json(); if (typeof error?.error?.message === 'string') detail = error.error.message.slice(0, 400); } catch {}
        throw new ApiError(detail || (response.status === 503 ? 'The demo is temporarily at capacity. Please try again.' : 'Could not start the demo session.'), response.status);
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(controller.signal.aborted
        ? 'The demo session request timed out. Please try again.'
        : 'Could not reach the demo session. Check your connection and try again.');
    } finally { clearTimeout(timer); }
  };

  /** Create or resume the server-side demo session once, serialized across same-origin tabs. */
  const ensureDemoSession = async (force = false) => {
    if (!demoEnabled || typeof window === 'undefined') return;
    if (force) demoReady = false;
    if (demoReady) return;
    if (!demoBootstrap) {
      demoBootstrap = (async () => {
        const run = async () => {
          if (demoReady) return;
          await postDemoSession();
          demoReady = true;
        };
        if (typeof navigator !== 'undefined' && navigator.locks?.request) await navigator.locks.request('haven-demo-session', run);
        else await run();
      })().finally(() => { demoBootstrap = null; });
    }
    try {
      await demoBootstrap;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError('Could not start the demo session. Please try again.');
    }
  };

  return async function request<T>(path: string, schema: z.ZodType<T>, options: { method?: string; body?: unknown; signal?: AbortSignal; timeout?: number; idempotencyKey?: string } = {}): Promise<T> {
    // Keep an already-cancelled caller from starting a session bootstrap or a data request.
    if (options.signal?.aborted) throw new ApiError('Request cancelled.');
    const demoResident = path.startsWith('/api/demo/resident/');
    const demoRequest = demoEnabled && (demoResident || (path.startsWith('/api/') && !path.startsWith('/api/demo/')));
    if (demoRequest) await ensureDemoSession();
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, options.timeout ?? timeoutMs);
    try {
      // Demo reads use the opaque session cookie; a bearer token left by another build must not win.
      const token = demoEnabled ? null : await getToken();
      const requestPath = demoRequest ? residentDemoPath(path) : path;
      const headers = {
        Accept: 'application/json',
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
        ...(demoEnabled ? { 'X-Haven-Demo': '1' } : {}),
      };
      const send = () => fetch(`${baseUrl}${requestPath}`, {
        method: options.method ?? 'GET', signal: controller.signal, headers, credentials: 'same-origin',
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      });
      let response = await send();
      if (demoRequest && response.status === 401) {
        await ensureDemoSession(true);
        response = await send();
      }
      if (!response.ok) {
        let detail = '';
        try { const error = await response.json(); if (typeof error?.error?.message === 'string') detail = error.error.message.slice(0, 400); } catch {}
        throw new ApiError(detail || (response.status === 401 ? 'Please sign in again.' : response.status === 503 ? 'The service is temporarily unavailable. Please try again.' : `Request failed (${response.status}). Please try again.`), response.status);
      }
      let data: unknown = null;
      if (response.status !== 204) {
        try { data = await response.json(); } catch { throw new ApiError('The server returned invalid JSON. Please try again.'); }
      }
      const parsed = schema.safeParse(data);
      if (!parsed.success) throw new ApiError('The server response did not match the expected API contract.');
      return parsed.data;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (controller.signal.aborted) throw new ApiError(options.signal?.aborted ? 'Request cancelled.' : 'The request timed out. Please try again.');
      throw new ApiError('Unable to reach Haven. Check your connection and try again.');
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
    }
  };
}
