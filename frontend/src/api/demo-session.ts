// Browser side of the anonymous demo session contract.
//
// The server owns an opaque HttpOnly cookie and a temporary database per browser. This module only
// bootstraps or resets that cookie, serializes those two calls through one Web Lock, and maps the
// operator API paths onto the role-scoped demo namespace.

export const DEMO_SESSION_LOCK = 'haven-demo-session'
export const DEMO_MUTATION_HEADER = 'X-Haven-Demo'
export const DEMO_SESSION_PATH = '/api/demo/session'
export const DEMO_SESSION_RESET_PATH = '/api/demo/session/reset'

export type DemoRole = 'operator' | 'resident'

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type LockManagerLike = {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>
}

export class DemoSessionError extends Error {
  status: number
  code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'DemoSessionError'
    this.status = status
    this.code = code
  }
}

/** Only state-changing calls need the demo header; the session POSTs carry it themselves. */
export function isDemoMutation(method: string): boolean {
  const normalized = method.toUpperCase()
  return normalized !== 'GET' && normalized !== 'HEAD' && normalized !== 'OPTIONS'
}

/**
 * Paths under /demo are the immutable read-only dataset used by the landing figures. Everything
 * else is scoped to the visitor's session and role, e.g. /disasters -> /api/demo/operator/disasters.
 */
export function demoApiPath(path: string, role: DemoRole = 'operator'): string {
  const suffix = path.startsWith('/') ? path : `/${path}`
  if (suffix === '/demo' || suffix.startsWith('/demo/')) return `/api${suffix}`
  return `/api/demo/${role}${suffix}`
}

export function isPublicDemoPath(path: string): boolean {
  const suffix = path.startsWith('/') ? path : `/${path}`
  return suffix === '/demo' || suffix.startsWith('/demo/')
}

type Options = {
  role?: DemoRole
  fetch?: FetchLike
  locks?: LockManagerLike | null
}

function browserFetch(): FetchLike {
  return (input, init) => fetch(input, init)
}

function browserLocks(): LockManagerLike | null {
  try {
    return typeof navigator !== 'undefined' ? navigator.locks ?? null : null
  } catch {
    return null
  }
}

async function failure(response: Response, action: string): Promise<DemoSessionError> {
  let message = ''
  try {
    const data = (await response.clone().json()) as { error?: { message?: string } } | null
    message = data?.error?.message ?? ''
  } catch {
    /* the server may answer without a JSON body */
  }
  return new DemoSessionError(
    response.status,
    'demo_session_failed',
    message || `Could not ${action} (${response.status}).`,
  )
}

export function createDemoSession({
  role = 'operator',
  fetch: send = browserFetch(),
  locks = browserLocks(),
}: Options = {}) {
  let ready: Promise<void> | null = null
  let creating: Promise<void> | null = null

  const post = (reset: boolean) =>
    send(reset ? DEMO_SESSION_RESET_PATH : DEMO_SESSION_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', [DEMO_MUTATION_HEADER]: '1' },
    })

  const serialized = <T>(task: () => Promise<T>): Promise<T> =>
    locks ? locks.request(DEMO_SESSION_LOCK, task) : task()

  const check = async (response: Response, action: string) => {
    if (!response.ok) throw await failure(response, action)
  }

  const ensure = (): Promise<void> => {
    if (ready) return ready
    if (!creating) {
      creating = serialized(async () => {
        // A reset (or another tab) may have resolved the session while this call waited for the lock.
        if (ready) return
        await check(await post(false), 'start the demo session')
      })
        .then(() => {
          ready = Promise.resolve()
          creating = null
        })
        .catch((error: unknown) => {
          creating = null
          ready = null
          throw error
        })
    }
    return creating
  }

  const reset = async (): Promise<void> => {
    ready = null
    creating = null
    try {
      await serialized(async () => {
        let response = await post(true)
        if (response.status === 401) {
          // The cookie can be missing after expiry or a fresh tab that has not bootstrapped yet.
          // Create the session first, then retry the reset exactly once.
          await check(await post(false), 'start the demo session')
          response = await post(true)
        }
        await check(response, 'reset the demo session')
      })
      ready = Promise.resolve()
    } catch (error) {
      ready = null
      throw error
    }
  }

  return {
    ensure,
    reset,
    invalidate() {
      ready = null
      creating = null
    },
    path: (path: string) => demoApiPath(path, role),
  }
}

export type DemoSession = ReturnType<typeof createDemoSession>
