// Focused coverage for the demo session-isolation smoke script.
//
// Run with: node --test scripts/demo-smoke/session-isolation.test.mjs
import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import {
  IsolationError,
  describeFailure,
  main,
  parseOrigin,
  runSessionIsolation,
} from './session-isolation.mjs'

const FAMILY_ID = 'family_0062'
const OTHER_FAMILY_ID = 'family_0001'
const COOKIE_NAME = 'haven_demo_session'
const DISASTER_ID = 'golden_gate_hurricane'
const ANONYMOUS_FAMILY = `/api/demo/families/${FAMILY_ID}`
const OPERATOR_FAMILY = `/api/demo/operator/families/${FAMILY_ID}`
const RESIDENT_FAMILY = `/api/demo/resident/families/${FAMILY_ID}`
const OPERATOR_OTHER_FAMILY = `/api/demo/operator/families/${OTHER_FAMILY_ID}`
const RESIDENT_OTHER_FAMILY = `/api/demo/resident/families/${OTHER_FAMILY_ID}`
const SESSION = '/api/demo/session'
const RESET = '/api/demo/session/reset'

const BASELINE = {
  id: FAMILY_ID,
  disaster_id: DISASTER_ID,
  adults: 1,
  children: 0,
  needs: { accessibility_notes: 'Baseline accessibility', wheelchair: true },
  resources: { has_car: false, notes: 'Baseline resources' },
}

const OTHER_FAMILY = {
  id: OTHER_FAMILY_ID,
  disaster_id: DISASTER_ID,
  adults: 2,
  children: 1,
  needs: { accessibility_notes: 'None' },
  resources: {},
}

function familyWith(marker) {
  const family = structuredClone(BASELINE)
  if (marker) family.needs.accessibility_notes = marker
  return family
}

function listen(server) {
  return new Promise((done, fail) => {
    const onError = (error) => {
      server.off('listening', onListening)
      fail(error)
    }
    const onListening = () => {
      server.off('error', onError)
      done()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, '127.0.0.1')
  })
}

function closeServer(server) {
  return new Promise((done) => {
    if (!server.listening) {
      server.closeAllConnections()
      done()
      return
    }
    server.close(() => done())
    server.closeAllConnections()
  })
}

function sendJson(response, status, value, headers = {}) {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    ...headers,
  })
  response.end(body)
}

function sendEmpty(response, status, headers = {}) {
  response.writeHead(status, headers)
  response.end()
}

function requestCookie(request) {
  const header = request.headers.cookie
  if (!header) return undefined
  const match = new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`).exec(header)
  return match?.[1]
}

async function readJsonBody(request) {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > 16_384) throw new Error('body too large')
  }
  return body ? JSON.parse(body) : undefined
}

async function startDemoFixture(options = {}) {
  const secret = `SECRET-${randomUUID()}`
  const state = {
    sessions: new Map(),
    sessionCount: 0,
    cookies: [],
    markers: {},
    resets: 0,
    resetSessionName: undefined,
    headerlessResets: 0,
    raceReads: 0,
    resetReadOverlap: false,
    inFlightUpdates: 0,
    maxInFlightUpdates: 0,
    overlap: false,
    protocolErrors: [],
    anonymousReads: 0,
  }

  let origin
  let releaseUpdates
  let overlapTimer
  let pendingReset
  let resetTimer
  const updatesReady = new Promise((done) => { releaseUpdates = done })

  const record = (message) => state.protocolErrors.push(message)

  function applyReset(session) {
    state.resets += 1
    state.resetSessionName = session.name
    session.marker = null
  }

  function finishReset(pending) {
    if (!pending || pendingReset !== pending) return
    clearTimeout(resetTimer)
    resetTimer = undefined
    pendingReset = undefined
    applyReset(pending.session)
    sendEmpty(pending.response, 204)
  }

  const server = http.createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) sendEmpty(response, 500)
      else response.destroy()
    })
  })

  async function handle(request, response) {
    const url = new URL(request.url, origin)
    if (url.pathname.startsWith('/api/demo/') === false) record('non-demo path')
    if (url.search) record('query string')

    if (request.headers.authorization !== undefined) record('authorization header')
    if (request.method !== 'GET' && request.headers.origin !== origin) {
      record('mutation origin')
      return sendEmpty(response, 403)
    }

    if (url.pathname === ANONYMOUS_FAMILY) {
      if (request.method !== 'GET') return sendEmpty(response, 405)
      if (requestCookie(request)) record('anonymous cookie')
      state.anonymousReads += 1
      if (options.redirectBaseline) {
        response.writeHead(302, {
          Location: `${origin}/redirected?token=${secret}`,
          'Content-Type': 'text/plain',
        })
        response.end(`redirect body ${secret}`)
        return
      }
      if (options.failBaseline) {
        sendJson(response, 500, { error: `response body ${secret}` }, {
          'Set-Cookie': `${COOKIE_NAME}=${secret}; HttpOnly`,
        })
        return
      }
      return sendJson(response, 200, BASELINE)
    }

    if (url.pathname === SESSION) {
      if (request.method !== 'POST') return sendEmpty(response, 405)
      if (request.headers['x-haven-demo'] !== '1') {
        record('session missing demo header')
        return sendEmpty(response, 403)
      }
      if (requestCookie(request)) record('session request sent a cookie')
      const name = state.sessionCount === 0 ? 'A' : state.sessionCount === 1 ? 'B' : 'C'
      const cookie = `cookie-${randomUUID()}`
      state.sessionCount += 1
      state.cookies.push(cookie)
      state.sessions.set(cookie, { name, marker: null })
      return sendEmpty(response, 204, {
        'Set-Cookie': options.cookieHeader
          ? options.cookieHeader.replace('{cookie}', cookie)
          : `${COOKIE_NAME}=${cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600`,
      })
    }

    if (url.pathname === RESET) {
      if (request.method !== 'POST') return sendEmpty(response, 405)
      const cookie = requestCookie(request)
      const session = cookie === undefined ? undefined : state.sessions.get(cookie)
      if (!session) return sendEmpty(response, 401)
      if (request.headers['x-haven-demo'] !== '1') {
        state.headerlessResets += 1
        if (!options.headerlessResetSucceeds) return sendEmpty(response, 403)
        applyReset(session)
        return sendEmpty(response, 204)
      }
      if (pendingReset) return sendEmpty(response, 409)
      pendingReset = { session, response }
      resetTimer = setTimeout(() => finishReset(pendingReset), 750)
      return
    }

    const roleMatch = /^\/api\/demo\/(operator|resident)\/families\/(family_\d+)$/.exec(url.pathname)
    if (!roleMatch) {
      record('unknown endpoint')
      return sendEmpty(response, 404)
    }
    const [, role, familyId] = roleMatch
    const cookie = requestCookie(request)
    const session = cookie === undefined ? undefined : state.sessions.get(cookie)

    if (request.method === 'GET') {
      if (!session) return sendEmpty(response, 401)
      if (familyId === OTHER_FAMILY_ID) {
        return role === 'operator'
          ? sendJson(response, 200, OTHER_FAMILY)
          : sendEmpty(response, 403)
      }
      if (familyId !== FAMILY_ID) return sendEmpty(response, 404)
      if (pendingReset && session.name === 'A') {
        state.raceReads += 1
        if (options.raceFailure && state.raceReads === 1) return sendEmpty(response, 500)
        if (state.raceReads >= 2) {
          state.resetReadOverlap = true
          finishReset(pendingReset)
        }
        return sendJson(response, 200, familyWith(session.marker))
      }
      let marker = session.marker
      if (options.leak && session.name === 'A' && state.markers.A && state.markers.B) {
        marker = state.markers.B
      }
      return sendJson(response, 200, familyWith(marker))
    }

    if (request.method === 'PATCH' && familyId === FAMILY_ID) {
      if (!session) return sendEmpty(response, 401)
      if (request.headers['x-haven-demo'] !== '1') {
        record('patch missing demo header')
        return sendEmpty(response, 403)
      }
      let body
      try {
        body = await readJsonBody(request)
      } catch {
        return sendEmpty(response, 400)
      }
      const marker = body?.needs?.accessibility_notes
      if (typeof marker !== 'string' || marker.length === 0) return sendEmpty(response, 400)

      state.inFlightUpdates += 1
      state.maxInFlightUpdates = Math.max(state.maxInFlightUpdates, state.inFlightUpdates)
      if (state.inFlightUpdates === 2) {
        state.overlap = true
        clearTimeout(overlapTimer)
        releaseUpdates()
      } else {
        overlapTimer ??= setTimeout(() => releaseUpdates(), 750)
      }
      await updatesReady
      state.inFlightUpdates -= 1
      session.marker = marker
      state.markers[session.name] = marker
      return sendJson(response, 200, familyWith(marker))
    }

    record('unexpected method')
    return sendEmpty(response, 405)
  }

  await listen(server)
  origin = `http://127.0.0.1:${server.address().port}`

  return {
    origin,
    secret,
    state,
    close: () => closeServer(server),
  }
}

async function startProxyTrap() {
  const state = { connections: 0 }
  const server = http.createServer((request, response) => {
    state.connections += 1
    sendEmpty(response, 599)
  })
  await listen(server)
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    state,
    close: () => closeServer(server),
  }
}

async function rejected(promise) {
  try {
    await promise
    assert.fail('expected the session isolation run to fail')
  } catch (error) {
    return error
  }
}

test('real fetch passes isolated overlapping sessions against the loopback fixture', async (t) => {
  const fixture = await startDemoFixture()
  const proxy = await startProxyTrap()
  t.after(() => fixture.close())
  t.after(() => proxy.close())

  const saved = {
    HTTP_PROXY: process.env.HTTP_PROXY,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
    ALL_PROXY: process.env.ALL_PROXY,
    NO_PROXY: process.env.NO_PROXY,
    no_proxy: process.env.no_proxy,
  }
  process.env.HTTP_PROXY = proxy.origin
  process.env.HTTPS_PROXY = proxy.origin
  process.env.ALL_PROXY = proxy.origin
  if (typeof Bun === 'undefined') {
    delete process.env.NO_PROXY
    delete process.env.no_proxy
  } else {
    // Bun's built-in fetch honors HTTP_PROXY by default, unlike the Node 22 runtime the script
    // targets; keep loopback exempt there so this test still exercises the isolated sessions.
    process.env.NO_PROXY = '127.0.0.1,::1'
    process.env.no_proxy = process.env.NO_PROXY
  }

  const logs = []
  let result
  try {
    result = await runSessionIsolation(fixture.origin, {
      timeoutMs: 2_000,
      log: (message) => logs.push(message),
    })
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }

  assert.deepEqual(result, { sessions: 2, markers: 2, reset: 1 })
  assert.equal(fixture.state.overlap, true, 'the concurrent PATCH requests did not overlap')
  assert.equal(fixture.state.maxInFlightUpdates, 2)
  assert.equal(fixture.state.headerlessResets, 1)
  assert.equal(fixture.state.resetReadOverlap, true, 'the reset and reads did not overlap')
  assert.ok(fixture.state.raceReads >= 2)
  assert.equal(fixture.state.resets, 1)
  assert.equal(fixture.state.resetSessionName, 'A')
  assert.equal(fixture.state.sessions.size, 2)
  const sessions = [...fixture.state.sessions.values()]
  assert.deepEqual(sessions.map((session) => session.name).sort(), ['A', 'B'])
  assert.equal(sessions.filter((session) => session.marker === null).length, 1)
  assert.equal(fixture.state.anonymousReads, 3)
  assert.deepEqual(fixture.state.protocolErrors, [])
  assert.equal(proxy.state.connections, 0, 'fetch routed through a proxy environment variable')
  assert.ok(logs.includes('ok concurrent updates'))
  assert.ok(logs.includes('ok reset isolation'))
})

test('session cross-contamination fails without exposing markers or cookies', async (t) => {
  const fixture = await startDemoFixture({ leak: true })
  t.after(() => fixture.close())

  const failure = await rejected(runSessionIsolation(fixture.origin, { timeoutMs: 2_000 }))
  assert.ok(failure instanceof IsolationError)
  const diagnostic = describeFailure(failure)
  assert.match(diagnostic, /session A operator isolation/)
  assert.match(diagnostic, /did not contain this session marker/)

  const leakedMarker = fixture.state.markers.B
  assert.ok(leakedMarker)
  assert.ok(!diagnostic.includes(leakedMarker))
  for (const cookie of fixture.state.cookies) assert.ok(!diagnostic.includes(cookie))
})

test('a headerless reset that succeeds is rejected', async (t) => {
  const fixture = await startDemoFixture({ headerlessResetSucceeds: true })
  t.after(() => fixture.close())

  const failure = await rejected(runSessionIsolation(fixture.origin, { timeoutMs: 2_000 }))
  assert.ok(failure instanceof IsolationError)
  const diagnostic = describeFailure(failure)
  assert.match(diagnostic, /headerless reset/)
  assert.match(diagnostic, /status 204/)
  assert.equal(fixture.state.headerlessResets, 1)
  assert.equal(fixture.state.resets, 1)
})

test('session cookie attributes are enforced', async (t) => {
  const cases = [
    ['missingsamesite', `${COOKIE_NAME}={cookie}; Path=/; HttpOnly; Max-Age=3600`, /SameSite=Lax/],
    ['missingmaxage', `${COOKIE_NAME}={cookie}; Path=/; HttpOnly; SameSite=Lax`, /Max-Age/],
    ['badpath', `${COOKIE_NAME}={cookie}; Path=/other; HttpOnly; SameSite=Lax; Max-Age=3600`, /Path=\//],
    ['secureonhttp', `${COOKIE_NAME}={cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600; Secure`, /Secure on a non-HTTPS/],
    ['nothttponly', `${COOKIE_NAME}={cookie}; Path=/; SameSite=Lax; Max-Age=3600`, /HttpOnly/],
  ]
  for (const [name, cookieHeader, pattern] of cases) {
    const fixture = await startDemoFixture({ cookieHeader })
    t.after(() => fixture.close())
    const failure = await rejected(runSessionIsolation(fixture.origin, { timeoutMs: 2_000 }))
    assert.ok(failure instanceof IsolationError, name)
    assert.match(describeFailure(failure), pattern, name)
  }
})

test('a racing reset read that returns 500 is rejected', async (t) => {
  const fixture = await startDemoFixture({ raceFailure: true })
  t.after(() => fixture.close())

  const failure = await rejected(runSessionIsolation(fixture.origin, { timeoutMs: 2_000 }))
  assert.ok(failure instanceof IsolationError)
  const diagnostic = describeFailure(failure)
  assert.match(diagnostic, /reset race/)
  assert.match(diagnostic, /unexpected HTTP status 500/)
})

test('environment proxy modes fail closed before any fetch', async (t) => {
  const fixture = await startDemoFixture()
  t.after(() => fixture.close())

  const savedEnv = {
    NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY,
    NODE_OPTIONS: process.env.NODE_OPTIONS,
  }
  const savedArgv = [...process.execArgv]

  async function expectProxyFailure() {
    const failure = await rejected(runSessionIsolation(fixture.origin, { timeoutMs: 2_000 }))
    assert.ok(failure instanceof IsolationError)
    assert.match(describeFailure(failure), /environment proxying is enabled/)
  }

  try {
    process.env.NODE_USE_ENV_PROXY = '1'
    delete process.env.NODE_OPTIONS
    await expectProxyFailure()

    delete process.env.NODE_USE_ENV_PROXY
    process.env.NODE_OPTIONS = '--use-env-proxy'
    await expectProxyFailure()

    delete process.env.NODE_OPTIONS
    process.execArgv = [...savedArgv, '--use-env-proxy']
    await expectProxyFailure()
  } finally {
    process.execArgv = savedArgv
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }

  assert.equal(fixture.state.anonymousReads, 0)
})

test('redirects fail safely without leaking the location or response body', async (t) => {
  const fixture = await startDemoFixture({ redirectBaseline: true })
  t.after(() => fixture.close())

  const failure = await rejected(runSessionIsolation(fixture.origin, { timeoutMs: 2_000 }))
  assert.ok(failure instanceof IsolationError)
  const diagnostic = describeFailure(failure)
  assert.match(diagnostic, /network or redirect/)
  assert.ok(!diagnostic.includes(fixture.secret))
  assert.ok(!diagnostic.includes(fixture.origin))
})

test('error bodies and cookies are redacted from diagnostics', async (t) => {
  const fixture = await startDemoFixture({ failBaseline: true })
  t.after(() => fixture.close())

  const failure = await rejected(runSessionIsolation(fixture.origin, { timeoutMs: 2_000 }))
  assert.ok(failure instanceof IsolationError)
  const diagnostic = describeFailure(failure)
  assert.match(diagnostic, /unexpected HTTP status 500/)
  assert.ok(!diagnostic.includes(fixture.secret))
  assert.ok(!diagnostic.includes('response body'))
  assert.ok(!diagnostic.includes(COOKIE_NAME))
})

test('origin guard accepts only explicit literal loopback origins', () => {
  assert.equal(parseOrigin('http://127.0.0.1'), 'http://127.0.0.1')
  assert.equal(parseOrigin('http://127.0.0.1:8000'), 'http://127.0.0.1:8000')
  assert.equal(parseOrigin('https://[::1]'), 'https://[::1]')
  assert.equal(parseOrigin('https://[::1]:444/'), 'https://[::1]:444')
  assert.equal(parseOrigin('http://127.0.0.1:65535/'), 'http://127.0.0.1:65535')
  assert.equal(parseOrigin('http://127.0.0.1:80/'), 'http://127.0.0.1')
  assert.equal(parseOrigin('https://[::1]:443/'), 'https://[::1]')

  for (const value of [
    '',
    'localhost',
    'http://localhost:8000',
    'http://127.0.0.2:8000',
    'http://127.1:8000',
    'http://[0:0:0:0:0:0:0:1]',
    'http://user@127.0.0.1',
    'http://user:pass@127.0.0.1:8000',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:080',
    'http://127.0.0.1/path',
    'http://127.0.0.1//',
    'http://127.0.0.1:8000?query',
    'http://127.0.0.1:8000#fragment',
    'HTTP://127.0.0.1:8000',
    'ftp://127.0.0.1:8000',
    'http://127.0.0.1:8000/raw-input-SECRET',
  ]) {
    assert.throws(
      () => parseOrigin(value),
      (error) => {
        assert.ok(error instanceof IsolationError)
        assert.match(describeFailure(error), /origin/)
        assert.ok(!describeFailure(error).includes('raw-input-SECRET'))
        return true
      },
      `accepted ${value}`,
    )
  }
})

test('CLI requires exactly one origin and does not echo bad arguments', async () => {
  const logs = []
  const errors = []
  const io = {
    log: (message) => logs.push(message),
    error: (message) => errors.push(message),
  }
  const previous = process.exitCode
  let codes
  try {
    codes = [
      await main([], io),
      await main(['--origin'], io),
      await main(['--origin', 'http://localhost:8000/raw-input-SECRET'], io),
      await main(['--origin', 'http://127.0.0.1:8000', '--origin', 'http://127.0.0.1:8001'], io),
    ]
  } finally {
    // Bun keeps a previously assigned nonzero exitCode when it is restored to undefined.
    process.exitCode = previous ?? 0
  }

  assert.deepEqual(codes, [1, 1, 1, 1])
  const output = [...logs, ...errors].join('\n')
  assert.match(output, /expected one --origin argument/)
  assert.ok(!output.includes('localhost'))
  assert.ok(!output.includes('raw-input-SECRET'))
  assert.ok(!output.includes('127.0.0.1:8001'))
})
