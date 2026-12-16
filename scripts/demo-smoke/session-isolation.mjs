#!/usr/bin/env node
// Session-isolation smoke test for the public Haven demo.
//
// Run against an already running Haven test origin:
//
//   node scripts/demo-smoke/session-isolation.mjs --origin http://127.0.0.1:8000
//
// The origin must be a literal loopback origin. The script only calls the fixed public demo
// endpoints below, uses no credentials or proxy routing, and prints no response bodies, cookies,
// markers, or raw input. It creates two anonymous demo sessions, edits the same household from
// opposite roles concurrently, and proves that the views stay isolated until one session resets.
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const FAMILY_ID = 'family_0062'
const DISASTER_ID = 'golden_gate_hurricane'
const OTHER_FAMILY_ID = 'family_0001'
const COOKIE_NAME = 'haven_demo_session'
const REQUEST_TIMEOUT_MS = 10_000
const MUTATION_HEADER = { name: 'X-Haven-Demo', value: '1' }

const ANONYMOUS_FAMILY = `/api/demo/families/${FAMILY_ID}`
const OPERATOR_FAMILY = `/api/demo/operator/families/${FAMILY_ID}`
const RESIDENT_FAMILY = `/api/demo/resident/families/${FAMILY_ID}`
const OPERATOR_OTHER_FAMILY = `/api/demo/operator/families/${OTHER_FAMILY_ID}`
const RESIDENT_OTHER_FAMILY = `/api/demo/resident/families/${OTHER_FAMILY_ID}`
const SESSION = '/api/demo/session'
const RESET = '/api/demo/session/reset'

const ALLOWED_PATHS = new Set([
  ANONYMOUS_FAMILY,
  OPERATOR_FAMILY,
  RESIDENT_FAMILY,
  OPERATOR_OTHER_FAMILY,
  RESIDENT_OTHER_FAMILY,
  SESSION,
  RESET,
])

const ORIGIN_PATTERN = /^(https?):\/\/(127\.0\.0\.1|\[::1\])(?::([1-9][0-9]{0,4}))?\/?$/

export class IsolationError extends Error {
  constructor(stage, message) {
    super(message)
    this.name = 'IsolationError'
    this.stage = stage
  }
}

function fail(stage, message) {
  throw new IsolationError(stage, message)
}

// Accept only an explicit literal loopback origin. No DNS names, credentials, paths, queries,
// fragments, uppercase variants, or port spellings that a URL parser would normalize.
export function parseOrigin(value) {
  if (typeof value !== 'string') fail('origin', 'origin must be a string')
  const match = ORIGIN_PATTERN.exec(value)
  if (!match) {
    fail('origin', 'origin must be http(s)://127.0.0.1 or http(s)://[::1] with an optional port')
  }
  const [, scheme, host, port] = match
  if (port !== undefined) {
    const number = Number(port)
    if (!Number.isInteger(number) || number < 1 || number > 65_535) {
      fail('origin', 'origin port must be between 1 and 65535')
    }
  }
  const literal = `${scheme}://${host}${port === undefined ? '' : `:${port}`}`
  // Strip a default port so Origin uses the same canonical host as the request's Host header.
  return new URL(literal).origin
}

// Node 22 can send built-in fetch traffic through environment proxies when this mode is enabled.
export function assertNoEnvProxy(env = process.env, execArgv = process.execArgv) {
  const nodeOptions = typeof env.NODE_OPTIONS === 'string' ? env.NODE_OPTIONS : ''
  const enabled = env.NODE_USE_ENV_PROXY === '1'
    || execArgv.includes('--use-env-proxy')
    || /(?:^|\s)["']?--use-env-proxy["']?(?=\s|$)/.test(nodeOptions)
  if (enabled) fail('proxy', 'environment proxying is enabled; rerun without --use-env-proxy')
}

function parseArguments(argv) {
  if (argv.length !== 2 || argv[0] !== '--origin') {
    fail('arguments', 'expected one --origin argument')
  }
  return parseOrigin(argv[1])
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function expectStatus(response, expected, stage) {
  if (!expected.includes(response.status)) {
    fail(stage, `unexpected HTTP status ${response.status}`)
  }
}

async function readJson(response, stage) {
  try {
    return await response.json()
  } catch {
    fail(stage, 'response was not valid JSON')
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertFamily(family, id, stage) {
  if (!isObject(family)) fail(stage, 'household response was not an object')
  if (family.id !== id) fail(stage, 'household response had the wrong id')
  if (family.disaster_id !== DISASTER_ID) fail(stage, 'household response had the wrong disaster id')
  if (!isObject(family.needs)) fail(stage, 'household response had no needs object')
}

function assertBaseline(family, baseline, stage) {
  assertFamily(family, FAMILY_ID, stage)
  if (!isDeepStrictEqual(family, baseline)) fail(stage, 'session view did not match the baseline')
}

function assertMarker(family, marker, stage) {
  assertFamily(family, FAMILY_ID, stage)
  if (family.needs.accessibility_notes !== marker) {
    fail(stage, 'household response did not contain this session marker')
  }
}

function assertUnchanged(family, baseline, stage) {
  assertFamily(family, FAMILY_ID, stage)
  if (!isDeepStrictEqual(family, baseline)) fail(stage, 'public baseline changed')
}

function assertRaceFamily(family, baseline, patched, stage) {
  assertFamily(family, FAMILY_ID, stage)
  if (!isDeepStrictEqual(family, baseline) && !isDeepStrictEqual(family, patched)) {
    fail(stage, 'racing read returned unrelated household data')
  }
}

function sessionCookie(response, stage, { secure = false } = {}) {
  const setCookies = response.headers.getSetCookie()
  for (const header of setCookies) {
    const [pair, ...rawAttributes] = header.split(';')
    const separator = pair.indexOf('=')
    if (separator <= 0 || pair.slice(0, separator).trim() !== COOKIE_NAME) continue
    const value = pair.slice(separator + 1).trim()
    if (!value || /[\s;,]/.test(value)) fail(stage, 'session cookie was empty or malformed')
    const attributes = new Map()
    for (const raw of rawAttributes) {
      const attribute = raw.trim()
      if (!attribute) continue
      const equals = attribute.indexOf('=')
      const name = (equals === -1 ? attribute : attribute.slice(0, equals)).trim().toLowerCase()
      const attributeValue = equals === -1 ? '' : attribute.slice(equals + 1).trim()
      attributes.set(name, attributeValue)
    }
    if (!attributes.has('httponly')) fail(stage, 'session cookie was not HttpOnly')
    if (attributes.get('path') !== '/') fail(stage, 'session cookie did not set Path=/')
    if (attributes.get('samesite')?.toLowerCase() !== 'lax') {
      fail(stage, 'session cookie did not set SameSite=Lax')
    }
    const maxAge = attributes.get('max-age')
    if (!maxAge || !/^[1-9][0-9]*$/.test(maxAge)) {
      fail(stage, 'session cookie did not set a positive integer Max-Age')
    }
    const seconds = Number(maxAge)
    if (!Number.isSafeInteger(seconds) || seconds > 24 * 60 * 60) {
      fail(stage, 'session cookie Max-Age was outside the supported bounded range')
    }
    const hasSecure = attributes.has('secure')
    if (secure && !hasSecure) fail(stage, 'session cookie was not Secure on HTTPS')
    if (!secure && hasSecure) fail(stage, 'session cookie was Secure on a non-HTTPS origin')
    return value
  }
  fail(stage, `response did not set a ${COOKIE_NAME} cookie`)
}

function optionalSessionCookie(response, stage, options = {}) {
  const setCookies = response.headers.getSetCookie()
  if (setCookies.length === 0) return undefined
  return sessionCookie(response, stage, options)
}

// Built-in fetch has no cookie jar, but Node can route through environment proxies. Refuse that
// mode before fetching, and do not add a dispatcher, agent, Authorization header, or redirects.
async function request(context, stage, method, path, options = {}) {
  if (!ALLOWED_PATHS.has(path)) fail(stage, 'refused a path outside the fixed demo endpoints')

  const headers = { Accept: 'application/json' }
  if (method !== 'GET') {
    headers.Origin = context.origin
    if (options.demoHeader !== false) headers[MUTATION_HEADER.name] = MUTATION_HEADER.value
  }
  if (options.cookie !== undefined) headers.Cookie = `${COOKIE_NAME}=${options.cookie}`
  let body
  if (options.json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.json)
  }

  try {
    return await fetch(`${context.origin}${path}`, {
      method,
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(context.timeoutMs),
    })
  } catch (error) {
    const reason = error instanceof Error && error.name === 'TimeoutError'
      ? 'request timed out'
      : 'request failed (network or redirect)'
    fail(stage, reason)
  }
}

async function getFamily(context, stage, path, cookie) {
  const response = await request(context, stage, 'GET', path, { cookie })
  expectStatus(response, [200], stage)
  return readJson(response, stage)
}

async function createSession(context, stage) {
  const response = await request(context, stage, 'POST', SESSION)
  expectStatus(response, [204], stage)
  return sessionCookie(response, stage, { secure: context.origin.startsWith('https://') })
}

async function patchFamily(context, stage, path, cookie, marker) {
  const response = await request(context, stage, 'PATCH', path, {
    cookie,
    json: { needs: { accessibility_notes: marker } },
  })
  expectStatus(response, [200], stage)
  const family = await readJson(response, stage)
  assertMarker(family, marker, stage)
  return family
}

async function resetSession(context, stage, cookie) {
  const response = await request(context, stage, 'POST', RESET, { cookie })
  expectStatus(response, [204], stage)
  return optionalSessionCookie(response, stage, { secure: context.origin.startsWith('https://') }) ?? cookie
}

async function requireHeaderlessResetRejected(context, stage, cookie) {
  const response = await request(context, stage, 'POST', RESET, { cookie, demoHeader: false })
  expectStatus(response, [403], stage)
}

export async function runSessionIsolation(originInput, options = {}) {
  const origin = parseOrigin(originInput)
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    fail('arguments', 'timeout must be a positive number')
  }
  assertNoEnvProxy()
  const log = options.log ?? (() => {})
  const context = { origin, timeoutMs }

  const anonymous = await getFamily(context, 'anonymous baseline', ANONYMOUS_FAMILY)
  assertFamily(anonymous, FAMILY_ID, 'anonymous baseline')
  const baseline = clone(anonymous)
  log('ok anonymous baseline')

  const firstCookie = await createSession(context, 'session A')
  const secondCookie = await createSession(context, 'session B')
  if (firstCookie === secondCookie) fail('session creation', 'sessions received the same cookie')
  log('ok distinct sessions')

  const roles = ['operator', 'resident']
  const first = { cookie: firstCookie }
  const second = { cookie: secondCookie }
  for (const [session, name] of [[first, 'A'], [second, 'B']]) {
    for (const role of roles) {
      const path = role === 'operator' ? OPERATOR_FAMILY : RESIDENT_FAMILY
      const family = await getFamily(context, `session ${name} ${role} baseline`, path, session.cookie)
      assertBaseline(family, baseline, `session ${name} ${role} baseline`)
    }
  }
  log('ok role baselines')

  const visible = await getFamily(
    context,
    'operator access',
    OPERATOR_OTHER_FAMILY,
    first.cookie,
  )
  assertFamily(visible, OTHER_FAMILY_ID, 'operator access')
  const denied = await request(
    context,
    'resident access',
    'GET',
    RESIDENT_OTHER_FAMILY,
    { cookie: first.cookie },
  )
  expectStatus(denied, [403, 404], 'resident access')
  log('ok role access')

  const firstMarker = randomUUID()
  const secondMarker = randomUUID()
  if (firstMarker === secondMarker) fail('marker creation', 'session markers collided')

  const [firstUpdated, secondUpdated] = await Promise.all([
    patchFamily(context, 'session A update', OPERATOR_FAMILY, first.cookie, firstMarker),
    patchFamily(context, 'session B update', RESIDENT_FAMILY, second.cookie, secondMarker),
  ])
  assertMarker(firstUpdated, firstMarker, 'session A update')
  assertMarker(secondUpdated, secondMarker, 'session B update')
  log('ok concurrent updates')

  for (const [session, name, marker] of [
    [first, 'A', firstMarker],
    [second, 'B', secondMarker],
  ]) {
    for (const role of roles) {
      const path = role === 'operator' ? OPERATOR_FAMILY : RESIDENT_FAMILY
      const family = await getFamily(context, `session ${name} ${role} isolation`, path, session.cookie)
      assertMarker(family, marker, `session ${name} ${role} isolation`)
    }
  }
  log('ok isolated reads')

  assertUnchanged(
    await getFamily(context, 'anonymous after edits', ANONYMOUS_FAMILY),
    baseline,
    'anonymous after edits',
  )
  log('ok anonymous after edits')

  await requireHeaderlessResetRejected(context, 'headerless reset', first.cookie)
  assertMarker(
    await getFamily(context, 'session A after headerless reset', OPERATOR_FAMILY, first.cookie),
    firstMarker,
    'session A after headerless reset',
  )
  log('ok headerless reset rejected')

  const preResetCookie = first.cookie
  const [resetCookie, ...raceFamilies] = await Promise.all([
    resetSession(context, 'session A reset', preResetCookie),
    getFamily(context, 'session A reset race operator', OPERATOR_FAMILY, preResetCookie),
    getFamily(context, 'session A reset race resident', RESIDENT_FAMILY, preResetCookie),
  ])
  first.cookie = resetCookie
  raceFamilies.forEach((family, index) => {
    const role = index === 0 ? 'operator' : 'resident'
    assertRaceFamily(family, baseline, firstUpdated, `session A reset race ${role}`)
  })
  log('ok reset race')

  assertUnchanged(
    await getFamily(context, 'anonymous after reset', ANONYMOUS_FAMILY),
    baseline,
    'anonymous after reset',
  )
  for (const role of roles) {
    const path = role === 'operator' ? OPERATOR_FAMILY : RESIDENT_FAMILY
    assertBaseline(
      await getFamily(context, `session A ${role} restored`, path, first.cookie),
      baseline,
      `session A ${role} restored`,
    )
  }
  for (const role of roles) {
    const path = role === 'operator' ? OPERATOR_FAMILY : RESIDENT_FAMILY
    assertMarker(
      await getFamily(context, `session B ${role} preserved`, path, second.cookie),
      secondMarker,
      `session B ${role} preserved`,
    )
  }
  log('ok reset isolation')

  return { sessions: 2, markers: 2, reset: 1 }
}

export function describeFailure(error) {
  if (error instanceof IsolationError) return `failed (${error.stage}): ${error.message}`
  return 'failed: unexpected internal error'
}

export async function main(argv, io = {}) {
  const log = io.log ?? ((message) => console.log(message))
  const error = io.error ?? ((message) => console.error(message))
  try {
    const origin = parseArguments(argv)
    await runSessionIsolation(origin, { log })
    log('session-isolation: passed')
    return 0
  } catch (failure) {
    error(`session-isolation: ${describeFailure(failure)}`)
    process.exitCode = 1
    return 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2))
}
