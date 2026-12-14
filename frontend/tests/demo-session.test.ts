import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEMO_MUTATION_HEADER,
  DEMO_SESSION_LOCK,
  DEMO_SESSION_PATH,
  DEMO_SESSION_RESET_PATH,
  createDemoSession,
  demoApiPath,
  isDemoMutation,
  isPublicDemoPath,
  type FetchLike,
  type LockManagerLike,
} from '../src/api/demo-session'

type Call = { url: string; init: RequestInit }
type Reply = (url: string, init: RequestInit) => Response | Promise<Response>

function recorder(reply: Reply) {
  const calls: Call[] = []
  const fetchImpl: FetchLike = async (input, init = {}) => {
    const url = String(input)
    calls.push({ url, init })
    return reply(url, init)
  }
  return { calls, fetchImpl }
}

function header(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name)
}

function serialLocks(): { locks: LockManagerLike; maxActive: () => number } {
  let tail = Promise.resolve()
  let active = 0
  let max = 0
  return {
    locks: {
      request<T>(name: string, callback: () => Promise<T>): Promise<T> {
        assert.equal(name, DEMO_SESSION_LOCK)
        const run = tail.then(async () => {
          active += 1
          max = Math.max(max, active)
          try {
            return await callback()
          } finally {
            active -= 1
          }
        })
        tail = run.then(
          () => undefined,
          () => undefined,
        )
        return run
      },
    },
    maxActive: () => max,
  }
}

test('operator paths are role-scoped while /demo paths stay on the immutable dataset', () => {
  assert.equal(demoApiPath('/disasters'), '/api/demo/operator/disasters')
  assert.equal(demoApiPath('/families/family_0062/plan'), '/api/demo/operator/families/family_0062/plan')
  assert.equal(demoApiPath('/disasters', 'resident'), '/api/demo/resident/disasters')
  assert.equal(demoApiPath('/demo/disasters'), '/api/demo/disasters')
  assert.equal(demoApiPath('/demo/disasters/golden_gate_hurricane/evacuation/preview'), '/api/demo/disasters/golden_gate_hurricane/evacuation/preview')
  assert.equal(isPublicDemoPath('/demo/disasters'), true)
  assert.equal(isPublicDemoPath('/demo'), true)
  assert.equal(isPublicDemoPath('/disasters'), false)
})

test('only state-changing methods are demo mutations', () => {
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE', 'post']) assert.equal(isDemoMutation(method), true)
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'get']) assert.equal(isDemoMutation(method), false)
})

test('concurrent callers bootstrap one session through the shared lock', async () => {
  const { locks, maxActive } = serialLocks()
  const { calls, fetchImpl } = recorder(() => new Response(null, { status: 204 }))
  const session = createDemoSession({ fetch: fetchImpl, locks })

  await Promise.all([session.ensure(), session.ensure(), session.ensure()])

  assert.equal(calls.length, 1, `expected one bootstrap POST, got ${calls.length}`)
  assert.equal(calls[0].url, DEMO_SESSION_PATH)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(header(calls[0].init, DEMO_MUTATION_HEADER), '1')
  assert.equal(header(calls[0].init, 'Accept'), 'application/json')
  assert.equal(calls[0].init.credentials, 'same-origin')
  assert.equal(maxActive(), 1, 'session bootstrap was not serialized')
})

test('a later call does not bootstrap again after a successful session', async () => {
  const { fetchImpl, calls } = recorder(() => new Response(null, { status: 204 }))
  const session = createDemoSession({ fetch: fetchImpl, locks: null })
  await session.ensure()
  await session.ensure()
  assert.equal(calls.length, 1)
})

test('a failed bootstrap is not cached and can be retried', async () => {
  let attempts = 0
  const { fetchImpl } = recorder(() => {
    attempts += 1
    return attempts === 1
      ? new Response(JSON.stringify({ error: { message: 'not configured' } }), { status: 404 })
      : new Response(null, { status: 204 })
  })
  const session = createDemoSession({ fetch: fetchImpl, locks: null })

  await assert.rejects(session.ensure(), /not configured/)
  await session.ensure()
  assert.equal(attempts, 2)
})

test('reset retries once by creating the missing session first', async () => {
  const { fetchImpl, calls } = recorder((url) => {
    if (url === DEMO_SESSION_RESET_PATH) {
      return new Response(null, { status: calls.filter((call) => call.url === url).length === 1 ? 401 : 204 })
    }
    return new Response(null, { status: 204 })
  })
  const session = createDemoSession({ fetch: fetchImpl, locks: null })
  await session.reset()

  assert.deepEqual(
    calls.map((call) => call.url),
    [DEMO_SESSION_RESET_PATH, DEMO_SESSION_PATH, DEMO_SESSION_RESET_PATH],
  )
  for (const call of calls) {
    assert.equal(call.init.method, 'POST')
    assert.equal(header(call.init, DEMO_MUTATION_HEADER), '1')
  }
})

test('reset stops after a second unauthorized response instead of looping', async () => {
  const { fetchImpl, calls } = recorder((url) =>
    new Response(null, { status: url === DEMO_SESSION_PATH ? 204 : 401 }),
  )
  const session = createDemoSession({ fetch: fetchImpl, locks: null })
  await assert.rejects(session.reset(), /demo session/)
  assert.deepEqual(
    calls.map((call) => call.url),
    [DEMO_SESSION_RESET_PATH, DEMO_SESSION_PATH, DEMO_SESSION_RESET_PATH],
  )
})

test('invalidate forces the next data call to bootstrap again', async () => {
  const { fetchImpl, calls } = recorder(() => new Response(null, { status: 204 }))
  const session = createDemoSession({ fetch: fetchImpl, locks: null })
  await session.ensure()
  session.invalidate()
  await session.ensure()
  assert.equal(calls.length, 2)
})
