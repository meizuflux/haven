#!/usr/bin/env node
// Integrated local smoke test for issue #30.
//
// Builds the landing/dashboard and the resident Expo web export, mounts them with the Litestar
// backend on one origin, rebuilds an isolated disposable SQLite database with `just demo-data`,
// then drives a real headless Chromium through the anonymous walkthrough:
//
//   landing -> operator preview -> initiate -> switch resident -> assert broadcast + shelter
//   -> reload -> independent browser -> reset -> backend baseline unchanged
//
// The demo reads its base data from the same-origin API and keeps visitor edits in a browser
// overlay. Network evidence therefore must show /api requests and no /demo/*.json seed fallback.
// No external deployment and no writes to the seeded database.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser } from './cdp.mjs'
import { createOriginServer } from './serve.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
// Tests point HAVEN_SMOKE_RUNTIME at a temporary directory so a deliberately failing run cannot
// disturb the normal .runtime/demo-smoke workspace.
const RUNTIME = process.env.HAVEN_SMOKE_RUNTIME
  ? resolve(process.env.HAVEN_SMOKE_RUNTIME)
  : join(REPO, '.runtime/demo-smoke')
const BUILD = join(RUNTIME, 'build')
const WWW = join(RUNTIME, 'www')
const DB = join(RUNTIME, 'db/demo.sqlite3')
const APP_DB = join(RUNTIME, 'db/app.sqlite3')
const LOG = join(RUNTIME, 'access.jsonl')
const REPORT = join(RUNTIME, 'report.json')
const ARTIFACTS = join(RUNTIME, 'artifacts')
const HEALTH_TIMEOUT_MS = envMilliseconds('HAVEN_SMOKE_HEALTH_TIMEOUT_MS', 60_000)
const PROCESS_GRACE_MS = 5_000

const DEMO_RESIDENT_ID = 'family_0062'
const DASH = 'iframe[title="Haven operator dashboard"]'
const RES = 'iframe[title="Haven resident app at phone width"]'

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

function flag(name) {
  return process.argv.includes(name)
}

function envMilliseconds(name, fallback) {
  const raw = process.env[name]
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

function log(message) {
  console.log(message)
}

function run(command, args, options = {}) {
  log(`$ ${[command, ...args].join(' ')}${options.cwd ? `  (cwd ${options.cwd})` : ''}`)
  execFileSync(command, args, { stdio: 'inherit', ...options })
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function gitState() {
  const read = (args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8' }).trim()
  try {
    return {
      head: read(['rev-parse', 'HEAD']),
      branch: read(['branch', '--show-current']),
      status: read(['status', '--porcelain']).split('\n').filter(Boolean),
      source: 'working tree (committed content unless status is non-empty)',
    }
  } catch (error) {
    return { head: 'unknown', branch: 'unknown', status: [], error: error instanceof Error ? error.message : String(error) }
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

export async function freePort() {
  return new Promise((done, fail) => {
    const server = net.createServer()
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => done(port))
    })
  })
}

function processRunning(proc) {
  return Boolean(proc) && proc.pid != null && proc.exitCode === null && proc.signalCode === null
}

function groupExists(pgid) {
  if (!pgid) return false
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    // EPERM still means the group exists; any other error means it is gone.
    return error.code === 'EPERM'
  }
}

function signalGroup(pgid, signal) {
  if (!pgid) return false
  try {
    process.kill(-pgid, signal)
    return true
  } catch {
    return false
  }
}

async function waitForGroupExit(pgid, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!groupExists(pgid)) return true
    await sleep(Math.min(50, Math.max(1, deadline - Date.now())))
  }
  return !groupExists(pgid)
}

/**
 * Stop a process and its children. On POSIX the detached child PID is the process-group ID, so
 * keep signalling that group even after the leader exits: a uvicorn child can outlive uv. Best
 * effort by design: teardown must never replace the error that ended the run.
 */
export async function stopProcess(proc, { graceMs = PROCESS_GRACE_MS } = {}) {
  if (!proc) return
  if (process.platform === 'win32') {
    if (!processRunning(proc)) return
    const exited = new Promise((done) => proc.once('exit', done))
    try {
      proc.kill('SIGTERM')
    } catch {
      /* already gone */
    }
    const force = setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        /* already gone */
      }
    }, graceMs)
    force.unref?.()
    try {
      await Promise.race([exited, sleep(graceMs + 2_000)])
    } finally {
      clearTimeout(force)
    }
    try {
      proc.kill('SIGKILL')
    } catch {
      /* already gone */
    }
    return
  }

  const pgid = proc.pid
  if (!pgid || !groupExists(pgid)) return
  signalGroup(pgid, 'SIGTERM')
  if (await waitForGroupExit(pgid, graceMs)) return
  // The leader may already be gone while a resistant child still holds the group open.
  signalGroup(pgid, 'SIGKILL')
  await waitForGroupExit(pgid, 2_000)
}

function ensureNodeModules(app) {
  const bin = join(REPO, app, 'node_modules/.bin')
  assert(existsSync(bin), `${app}/node_modules is missing. Run npm install in ${app} first.`)
  return bin
}

function buildFrontend() {
  const bin = ensureNodeModules('frontend')
  const out = join(BUILD, 'frontend')
  rmSync(out, { recursive: true, force: true })
  const env = { ...process.env, VITE_DEMO_MODE: '1' }
  run(join(bin, 'tsc'), ['--noEmit'], { cwd: join(REPO, 'frontend'), env })
  run(join(bin, 'vite'), ['build', '--outDir', out, '--emptyOutDir'], { cwd: join(REPO, 'frontend'), env })
  assert(existsSync(join(out, 'index.html')), 'frontend build did not produce index.html')
  return out
}

function buildResident() {
  const bin = ensureNodeModules('app')
  const out = join(BUILD, 'resident')
  rmSync(out, { recursive: true, force: true })
  // Clear Metro's transform cache before every export. A stale cache can omit Expo Router's route
  // context and produce a blank resident document ("No routes found") even when the source and
  // dependencies are unchanged, which surfaces as the resident iframe timing out.
  run(join(bin, 'expo'), ['export', '--platform', 'web', '--clear', '--output-dir', out], {
    cwd: join(REPO, 'app'),
    // One origin: explicit web demo mode, assets under /resident/, and API calls relative to the page origin.
    env: {
      ...process.env,
      CI: '1',
      EXPO_PUBLIC_DEMO_MODE: '1',
      HAVEN_RESIDENT_BASE_URL: '/resident',
      EXPO_PUBLIC_API_SAME_ORIGIN: '1',
    },
  })
  assert(existsSync(join(out, 'index.html')), 'resident export did not produce index.html')
  const html = readFileSync(join(out, 'index.html'), 'utf8')
  assert(html.includes('/resident/_expo/'), 'resident export is not mounted under /resident/')
  return out
}

function assemble(frontendDist, residentDist) {
  rmSync(WWW, { recursive: true, force: true })
  mkdirSync(WWW, { recursive: true })
  cpSync(frontendDist, WWW, { recursive: true })
  cpSync(residentDist, join(WWW, 'resident'), { recursive: true })
}

/**
 * Start the isolated backend and wait for /health. A process that exits before the health check or
 * never becomes healthy is stopped together with its children before the error is rethrown.
 */
export async function startBackend({
  backendDir = join(REPO, 'backend'),
  appDatabase = APP_DB,
  demoDatabase = DB,
  command = 'uv',
  args = null,
  port: requestedPort,
  healthTimeoutMs = HEALTH_TIMEOUT_MS,
  environment = process.env,
} = {}) {
  const port = requestedPort ?? (await freePort())
  const commandArgs = args ?? ['run', '--locked', 'uvicorn', 'haven.app:app', '--no-proxy-headers', '--host', '127.0.0.1', '--port', String(port)]
  const origin = `http://127.0.0.1:${port}`
  log(`$ DATABASE_PATH=${appDatabase} DEMO_DATABASE_PATH=${demoDatabase} ${[command, ...commandArgs].join(' ')}`)
  const proc = spawn(command, commandArgs, {
    cwd: backendDir,
    env: { ...environment, DATABASE_PATH: appDatabase, DEMO_DATABASE_PATH: demoDatabase },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  })
  let output = ''
  let exitInfo = null
  let spawnError = null
  proc.stdout?.on('data', (chunk) => (output += chunk))
  proc.stderr?.on('data', (chunk) => (output += chunk))
  proc.on('exit', (code, signal) => {
    exitInfo = { code, signal }
  })
  proc.on('error', (error) => {
    spawnError = error
  })
  const describe = () => `code ${exitInfo?.code ?? 'null'}, signal ${exitInfo?.signal ?? 'null'}`
  const withOutput = (message) => (output.trim() ? `${message}\nBackend output:\n${output}` : message)
  const deadline = Date.now() + healthTimeoutMs
  try {
    while (Date.now() < deadline) {
      if (spawnError) throw new Error(`Backend failed to spawn: ${spawnError.message}`)
      if (exitInfo) throw new Error(`Backend exited before becoming healthy (${describe()})`)
      try {
        const remaining = Math.max(1, Math.min(1_000, deadline - Date.now()))
        const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(remaining) })
        if (response.ok) return { proc, origin, output: () => output, stop: () => stopProcess(proc) }
      } catch {
        /* starting: connection refused, reset, or a health probe timed out */
      }
      await sleep(300)
    }
    throw new Error(`Backend did not become healthy within ${healthTimeoutMs}ms (${describe()})`)
  } catch (error) {
    await stopProcess(proc).catch(() => {})
    throw new Error(withOutput(error instanceof Error ? error.message : String(error)))
  }
}

async function api(origin, path, token, init = {}) {
  const response = await fetch(`${origin}${path}`, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  })
  const body = await response.json().catch(() => null)
  return { status: response.status, body }
}

async function readBaseline(origin) {
  // The anonymous demo reads only the isolated public demo routes; no credential or session is involved.
  const disasters = await api(origin, '/api/demo/disasters')
  const disasterList = disasters.body?.disasters
  assert(disasters.status === 200 && Array.isArray(disasterList), `demo disasters endpoint did not return a list: ${disasters.status} ${JSON.stringify(disasters.body)}`)
  const disaster = disasterList.find((item) => item.status === 'active') ?? disasterList[0]
  assert(disaster, 'seeded disaster is missing')

  const family = await api(origin, `/api/demo/families/${DEMO_RESIDENT_ID}`)
  assert(family.status === 200, `resident ${DEMO_RESIDENT_ID} did not load: ${family.status} ${JSON.stringify(family.body)}`)

  const plan = await api(origin, `/api/demo/families/${DEMO_RESIDENT_ID}/plan`)
  assert(plan.status === 200 && plan.body?.shelter, `resident plan did not load: ${plan.status} ${JSON.stringify(plan.body)}`)

  const hurricane = await api(origin, `/api/demo/disasters/${disaster.id}/hurricane`)
  assert(hurricane.status === 200 && hurricane.body?.phase === 'peace', 'seeded disaster is not at peace')

  const updates = await api(origin, `/api/demo/disasters/${disaster.id}/updates`)
  assert(updates.status === 200, `updates endpoint failed: ${updates.status}`)

  const shelters = await api(origin, `/api/demo/disasters/${disaster.id}/shelters`)
  assert(shelters.status === 200, `shelters endpoint failed: ${shelters.status}`)

  const reports = await api(origin, `/api/demo/disasters/${disaster.id}/reports`)
  assert(reports.status === 200, `reports endpoint failed: ${reports.status}`)

  const preview = await api(origin, `/api/demo/disasters/${disaster.id}/evacuation/preview`)
  assert(preview.status === 200, `evacuation preview failed: ${preview.status} ${JSON.stringify(preview.body)}`)

  const families = await api(origin, `/api/demo/disasters/${disaster.id}/families?limit=1&offset=0`)
  assert(families.status === 200 && typeof families.body?.total === 'number', 'family count is missing')

  const stable = {
    family: family.body,
    plan: plan.body,
    hurricane: hurricane.body,
    shelter_ids: (shelters.body?.shelters ?? []).map((shelter) => shelter.id),
    update_ids: (updates.body?.updates ?? []).map((update) => update.id),
    report_ids: (reports.body?.reports ?? []).map((report) => report.id),
    family_total: families.body.total,
  }
  return {
    disaster,
    family: family.body,
    plan: plan.body,
    preview: preview.body,
    householdCount: families.body.total,
    fingerprint: sha256(JSON.stringify(stable)),
    stable,
  }
}

function waitFrame(page, frame, text, timeoutMs = 45_000) {
  return page.waitFor(
    `(() => { const d = document.querySelector(${JSON.stringify(frame)})?.contentDocument; return !!d && d.body.innerText.includes(${JSON.stringify(text)}); })()`,
    { label: `${frame} contains ${JSON.stringify(text)}`, timeoutMs },
  )
}

function waitFrameMissing(page, frame, text, timeoutMs = 45_000) {
  return page.waitFor(
    `(() => { const d = document.querySelector(${JSON.stringify(frame)})?.contentDocument; return !!d && !d.body.innerText.includes(${JSON.stringify(text)}); })()`,
    { label: `${frame} no longer contains ${JSON.stringify(text)}`, timeoutMs },
  )
}

function browserEvidence(page) {
  return page ? { exceptions: page.exceptions, console_errors: page.consoleErrors } : null
}

function reportEnvelope(state, status) {
  return {
    schema_version: 1,
    run_id: state.runId,
    started_at: state.startedAt,
    generated_at: new Date().toISOString(),
    status,
    stage: state.stage,
    source: state.source ?? null,
    origin: state.server?.origin ?? null,
    backend_origin: state.backend?.origin ?? null,
    database: { demo: DB, application: APP_DB },
    health_timeout_ms: HEALTH_TIMEOUT_MS,
    checks: state.checks,
    requests: state.server?.requests ?? [],
    browser_a: browserEvidence(state.pageA),
    browser_b: browserEvidence(state.pageB),
    artifacts: ARTIFACTS,
  }
}

function writeReport(report) {
  mkdirSync(dirname(REPORT), { recursive: true })
  writeFileSync(REPORT, JSON.stringify(report, null, 2))
}

function failureReport(state, error) {
  const report = reportEnvelope(state, 'failed')
  const message = error instanceof Error ? error.message : String(error)
  report.failed = message
  report.error = {
    name: error instanceof Error ? error.name : 'Error',
    message,
    stack: error instanceof Error ? error.stack : null,
  }
  report.baseline = state.baseline?.fingerprint ?? null
  return report
}

async function cleanup(state) {
  const steps = [
    ['browser B', () => state.pageB?.close()],
    ['browser A', () => state.pageA?.close()],
    ['origin server', () => state.server?.close()],
    ['backend', () => state.backend?.stop()],
  ]
  for (const [name, step] of steps) {
    try {
      await step()
    } catch (error) {
      // Cleanup is best effort: log it, but keep the original failure (or the passing result).
      log(`cleanup: ${name} failed (ignored): ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

export async function main() {
  const state = {
    runId: randomUUID(),
    startedAt: new Date().toISOString(),
    stage: 'initialize',
    source: null,
    baseline: null,
    backend: null,
    server: null,
    pageA: null,
    pageB: null,
    checks: [],
  }

  try {
    // Remove the previous report before doing anything else so an early crash can never leave an
    // old pass looking like the result of this run. A running marker is written immediately after.
    rmSync(REPORT, { force: true })
    rmSync(ARTIFACTS, { recursive: true, force: true })
    rmSync(LOG, { force: true })
    mkdirSync(ARTIFACTS, { recursive: true })
    mkdirSync(dirname(DB), { recursive: true })
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      rmSync(DB + suffix, { force: true })
      rmSync(APP_DB + suffix, { force: true })
    }

    state.stage = 'source'
    writeReport(reportEnvelope(state, 'running'))
    const source = gitState()
    state.source = source
    log(`\nSource ${source.head} on ${source.branch}${source.status.length ? ` with ${source.status.length} uncommitted path(s)` : ' (clean)'}`)

    state.stage = 'build'
    log('\n== Build ==')
    let frontendDist = join(BUILD, 'frontend')
    let residentDist = join(BUILD, 'resident')
    if (flag('--no-build')) {
      assert(existsSync(join(frontendDist, 'index.html')), '--no-build requires an earlier frontend build')
      assert(existsSync(join(residentDist, 'index.html')), '--no-build requires an earlier resident build')
      log('reusing previous builds')
    } else {
      frontendDist = buildFrontend()
      residentDist = buildResident()
    }
    state.stage = 'assemble'
    assemble(frontendDist, residentDist)

    state.stage = 'database'
    log('\n== Isolated backend database ==')
    run('just', ['demo-data'], {
      cwd: join(REPO, 'backend'),
      env: { ...process.env, DATABASE_PATH: APP_DB, DEMO_DATABASE_PATH: DB },
    })
    assert(existsSync(DB), 'just demo-data did not create the isolated demo database')

    state.stage = 'backend'
    const backend = await startBackend()
    state.backend = backend

    state.stage = 'origin'
    const server = await createOriginServer({
      frontendDist: WWW,
      residentDist: join(WWW, 'resident'),
      apiOrigin: backend.origin,
      logPath: LOG,
    })
    state.server = server
    const origin = server.origin
    log(`origin ${origin} -> api ${backend.origin}`)

    state.stage = 'baseline'
    const baseline = await readBaseline(origin)
    state.baseline = baseline
    const expectedShelter = baseline.plan.shelter.name
    const expectedShelterId = baseline.plan.shelter.id
    const hurricaneName = 'Hurricane Delia'
    const hurricaneCategory = 4
    const broadcastTitle = `${hurricaneName} evacuation order`
    const naiveUnmet = baseline.preview.naive.unmet_households
    const personalizedUnmet = baseline.preview.personalized.unmet_households
    log(
      `baseline: ${baseline.householdCount} households, resident ${DEMO_RESIDENT_ID} -> ${expectedShelterId} ${expectedShelter}, ` +
        `nearest unmet ${naiveUnmet}, Haven unmet ${personalizedUnmet}`,
    )

    state.stage = 'browser'
    const checks = state.checks
    const check = async (name, fn) => {
      const evidence = await fn()
      checks.push({ name, ok: true, evidence })
      log(`PASS  ${name}${evidence ? ` — ${evidence}` : ''}`)
    }

    let pageA = null
    let pageB = null
    log('\n== Same-origin backend ==')
    await check('backend health on the demo origin', async () => {
      const response = await fetch(`${origin}/health`)
      const body = await response.json()
      assert(response.status === 200 && body.status === 'ok', `unexpected health response ${response.status} ${JSON.stringify(body)}`)
      return `${response.status} ${JSON.stringify(body)}`
    })
    await check('seeded demo API is reachable through the origin', async () => {
      const response = await api(origin, '/api/demo/disasters')
      const ids = Array.isArray(response.body?.disasters) ? response.body.disasters.map((item) => item.id) : []
      assert(response.status === 200, `unexpected demo disasters response ${response.status}`)
      assert(ids.includes(baseline.disaster.id), `seeded disaster ${baseline.disaster.id} missing from ${JSON.stringify(ids)}`)
      return `${response.status} ${ids.join(',')}`
    })
    await check('demo reads are isolated and protected routes stay closed', async () => {
      const demo = await api(origin, `/api/demo/disasters/${baseline.disaster.id}/families?limit=1`)
      assert(demo.status === 200 && demo.body?.total === baseline.householdCount, 'demo family list is not scoped to the seeded disaster')
      // The ordinary application database was initialized empty and must not feed demo reads.
      const application = await api(backend.origin, '/api/disasters')
      assert(application.status === 200 && Array.isArray(application.body?.disasters), 'application disasters route failed')
      assert(application.body.disasters.length === 0, 'the application database was unexpectedly seeded')
      // Probe the backend directly so the intentionally unauthorized calls do not pollute the
      // browser/origin request log used as network evidence below.
      const other = await api(backend.origin, '/api/demo/disasters/another-disaster/families')
      assert(other.status === 404, `non-demo disaster leaked through the demo route: ${other.status}`)
      const protectedFamily = await api(backend.origin, `/api/families/${DEMO_RESIDENT_ID}`)
      assert(protectedFamily.status === 401, `protected family route is open without a token: ${protectedFamily.status}`)
      const protectedPreview = await api(backend.origin, `/api/disasters/${baseline.disaster.id}/evacuation/preview`)
      assert(protectedPreview.status === 401, `operator preview is open without a token: ${protectedPreview.status}`)
      return 'demo 200, empty application DB isolated, other disaster 404, protected family/preview 401'
    })

    pageA = await launchBrowser()
    state.pageA = pageA
    log('\n== Browser A: landing, compare, initiate, resident, reload, reset ==')

    await check('landing page renders the public brief and entry links', async () => {
      await pageA.goto(`${origin}/`)
      await pageA.waitFor('document.body.innerText.includes("Hurricane evacuation demo")', { label: 'landing heading' })
      const text = await pageA.text()
      for (const expected of [
        'Hurricane evacuation demo',
        'Haven started as a hackathon project for coordinating evacuations.',
        'Try the demo with synthetic data and no sign-in.',
        'Open operator demo',
        'Resident view',
        'From operator to household',
        'Source on GitHub',
      ]) {
        assert(text.includes(expected), `landing is missing ${JSON.stringify(expected)}`)
      }
      const links = await pageA.evaluate('Array.from(document.querySelectorAll("a")).map((a) => a.getAttribute("href"))')
      const count = (href) => links.filter((value) => value === href).length
      assert(count('/demo/operator') === 1, `landing should have exactly one /demo/operator link, found ${count('/demo/operator')}`)
      assert(count('/demo/resident') === 1, `landing should have exactly one /demo/resident link, found ${count('/demo/resident')}`)
      const repoUrl = 'https://github.com/meizuflux/haven'
      assert(count(repoUrl) === 1, `landing should have exactly one repository link, found ${count(repoUrl)}`)
      await pageA.screenshot(join(ARTIFACTS, '01-landing.png'))
      return 'brief heading, simulation and no-sign-in copy, one operator, resident, and source link each'
    })

    await check('operator dashboard mounts inside the demo shell', async () => {
      await pageA.goto(`${origin}/demo/operator`)
      await waitFrame(pageA, DASH, 'All clear')
      await waitFrame(pageA, DASH, 'Initiate hurricane')
      const text = await pageA.frameText(DASH)
      assert(text.includes(baseline.disaster.name), 'dashboard does not show the seeded disaster')
      assert(!/sign in/i.test(text), 'operator dashboard still asks for a sign-in')
      const passwordInputs = await pageA.evaluate(
        `document.querySelector(${JSON.stringify(DASH)})?.contentDocument?.querySelectorAll('input[type="password"]').length ?? 0`,
      )
      assert(passwordInputs === 0, 'operator dashboard rendered a password field')
      return 'peace dashboard at /dashboard/ with no sign-in gate'
    })

    await check('evacuation comparison shows measured nearest-vs-personalized totals', async () => {
      await pageA.clickText('Evacuation preview', { frame: DASH })
      await waitFrame(pageA, DASH, 'Nearest shelter vs Haven', 90_000)
      const headline = `Haven meets every listed need: 0 vs ${naiveUnmet.toLocaleString()} households with unmet needs`
      await waitFrame(pageA, DASH, headline, 90_000)
      const text = await pageA.frameText(DASH)
      assert(personalizedUnmet === 0, `API personalized unmet total is ${personalizedUnmet}, expected 0`)
      assert(text.includes('Households with unmet needs'), 'comparison table is missing')
      assert(text.includes(`${baseline.householdCount.toLocaleString()} households`), 'comparison household count is missing')
      await pageA.screenshot(join(ARTIFACTS, '02-compare.png'))
      return `${headline}; ${baseline.householdCount} households from the live API preview`
    })

    await check('operator initiates the hurricane and broadcasts to all households', async () => {
      await pageA.clickText('Initiate hurricane', { frame: DASH })
      await waitFrame(pageA, DASH, 'Publishes a critical evacuation broadcast')
      await pageA.clickText('Initiate', { frame: DASH })
      await waitFrame(pageA, DASH, 'Evacuation active')
      // The combined status line is responsive: below 1440px the incident name and
      // category sit in the accessible status label instead of the visible pill.
      // Keep the same evidence by checking the status DOM and accessible name.
      await pageA.waitFor(
        `(() => {
          const d = document.querySelector(${JSON.stringify(DASH)})?.contentDocument;
          const status = d?.querySelector('[data-hx-status]');
          if (!status || !d.body.innerText.includes('Evacuation active')) return false;
          const text = status.textContent || '';
          const label = status.getAttribute('aria-label') || '';
          return text.includes(${JSON.stringify(`${hurricaneName} · Cat ${hurricaneCategory}`)})
            && label.includes(${JSON.stringify(`${hurricaneName}, category ${hurricaneCategory}`)});
        })()`,
        { label: `active status identifies ${hurricaneName} category ${hurricaneCategory}`, timeoutMs: 45_000 },
      )
      assert(!(await pageA.frameText(DASH)).includes('Publishes a critical evacuation broadcast'), 'initiate dialog stayed open')
      await pageA.screenshot(join(ARTIFACTS, '03-initiated.png'))
      return `${broadcastTitle}; status active in this browser`
    })

    await check('resident view shows the broadcast above the matching assigned shelter', async () => {
      await pageA.clickText('Resident view')
      await pageA.waitFor('location.pathname === "/demo/resident"', { label: '/demo/resident route' })
      await waitFrame(pageA, RES, 'Your assigned shelter')
      await waitFrame(pageA, RES, broadcastTitle)
      await waitFrame(pageA, RES, expectedShelter)
      const text = await pageA.frameText(RES)
      assert(text.includes('OFFICIAL INSTRUCTION · MANDATORY'), 'resident does not show a mandatory official instruction')
      assert(text.includes('Recommended for you'), 'resident does not show the recommendation card')
      assert(!text.includes('Set up your household'), 'resident still asks for onboarding')
      assert(!/sign in/i.test(text), 'resident still asks for a sign-in')
      assert(text.indexOf(broadcastTitle) < text.indexOf(expectedShelter), 'broadcast is not above the assigned shelter')
      const overlay = await pageA.evaluate('JSON.parse(localStorage.getItem("haven.demo.scenario.v1") || "null")')
      assert(overlay?.hurricane?.phase === 'active', 'browser overlay did not record the active hurricane')
      assert(overlay?.hurricane_update_id, 'browser overlay did not record the broadcast id')
      await pageA.screenshot(join(ARTIFACTS, '04-resident.png'))
      return `${broadcastTitle} above ${expectedShelterId} ${expectedShelter}`
    })

    await check('shelter-targeted broadcast for another shelter does not leak to the demo resident', async () => {
      const otherBroadcast = 'Shelter 08 parking update'
      await pageA.clickText('Operator dashboard')
      await pageA.clickText('Broadcasts', { frame: DASH })
      await waitFrame(pageA, DASH, 'New broadcast')
      const sentOther = await pageA.evaluate(`(() => {
        const doc = document.querySelector(${JSON.stringify(DASH)})?.contentDocument;
        if (!doc) return false;
        const form = doc.querySelector('form.hx-compose');
        if (!form) return false;
        const titleInput = form.querySelector('input');
        const messageInput = form.querySelector('textarea');
        const selects = form.querySelectorAll('select');
        const targetSelect = selects[selects.length - 1];
        if (!titleInput || !messageInput || !targetSelect) return false;
        const setVal = (el, v) => {
          const proto = el instanceof doc.defaultView.HTMLTextAreaElement
            ? doc.defaultView.HTMLTextAreaElement.prototype
            : doc.defaultView.HTMLInputElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          desc.set.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal(titleInput, ${JSON.stringify(otherBroadcast)});
        setVal(messageInput, 'Move vehicles to the east lot.');
        const opt = Array.from(targetSelect.options).find((o) => o.value && o.value !== ${JSON.stringify(expectedShelterId)});
        if (!opt) return false;
        const sDesc = Object.getOwnPropertyDescriptor(doc.defaultView.HTMLSelectElement.prototype, 'value');
        sDesc.set.call(targetSelect, opt.value);
        targetSelect.dispatchEvent(new Event('change', { bubbles: true }));
        return opt.value;
      })()`)
      assert(sentOther, 'could not populate shelter-targeted broadcast form')
      await pageA.clickText('Send info broadcast', { frame: DASH })
      await waitFrame(pageA, DASH, otherBroadcast)
      await pageA.clickText('Resident view')
      await waitFrame(pageA, RES, broadcastTitle)
      await pageA.clickText('Updates', { frame: RES })
      await waitFrame(pageA, RES, broadcastTitle)
      assert(!(await pageA.frameText(RES)).includes(otherBroadcast), 'shelter-targeted broadcast leaked to unrelated resident')
      await pageA.clickText('Plan', { frame: RES })
      return `broadcast targeted to ${sentOther} excluded from ${DEMO_RESIDENT_ID} (${expectedShelterId})`
    })

    await check('resident help message reaches operator Family reports and plan-affecting edits stay disabled', async () => {
      const helpMessage = 'Need water at home'
      await pageA.clickText('Messages', { frame: RES })
      await waitFrame(pageA, RES, 'Messages go to the coordination team')
      const typed = await pageA.evaluate(`(() => {
        const doc = document.querySelector(${JSON.stringify(RES)})?.contentDocument;
        const ta = doc?.querySelector('textarea[aria-label="Message the coordination desk"], textarea');
        if (!ta) return false;
        const desc = Object.getOwnPropertyDescriptor(doc.defaultView.HTMLTextAreaElement.prototype, 'value');
        desc.set.call(ta, ${JSON.stringify(helpMessage)});
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        const send = doc.querySelector('[aria-label="Send message"]');
        if (!send) return false;
        send.click();
        return true;
      })()`)
      assert(typed, 'could not send message in resident composer')
      await waitFrame(pageA, RES, helpMessage)
      await waitFrame(pageA, RES, 'Sent')

      await pageA.clickText('Operator dashboard')
      await pageA.clickText('Family reports', { frame: DASH })
      await waitFrame(pageA, DASH, helpMessage)

      await pageA.clickText('Families', { frame: DASH })
      await waitFrame(pageA, DASH, 'family_0001')
      const recomputeDisabled = await pageA.evaluate(`(() => {
        const doc = document.querySelector(${JSON.stringify(DASH)})?.contentDocument;
        const btn = Array.from(doc?.querySelectorAll('button') || []).find((el) => el.innerText.includes('Recompute all plans'));
        return !!btn?.disabled;
      })()`)
      assert(recomputeDisabled, 'Recompute all plans should be disabled in demo mode')
      await pageA.clickText('Resident view')
      await pageA.clickText('Plan', { frame: RES })
      return 'resident help message synced to operator Family reports; Recompute all plans disabled'
    })

    await check('reload preserves the active order in both views', async () => {
      await pageA.reload()
      await waitFrame(pageA, RES, broadcastTitle)
      await waitFrame(pageA, RES, expectedShelter)
      await pageA.clickText('Operator dashboard')
      await waitFrame(pageA, DASH, 'Evacuation active')
      await pageA.clickText('Resident view')
      await waitFrame(pageA, RES, broadcastTitle)
      const overlay = await pageA.evaluate('JSON.parse(localStorage.getItem("haven.demo.scenario.v1") || "null")')
      assert(overlay?.hurricane?.phase === 'active', 'active state did not survive reload')
      return 'resident and operator frames still active after reload and view switching'
    })

    log('\n== Browser B: independent browser profile ==')
    pageB = await launchBrowser()
    state.pageB = pageB
    await check('a second browser profile sees the untouched baseline', async () => {
      await pageB.goto(`${origin}/demo/operator`)
      await waitFrame(pageB, DASH, 'All clear')
      const dash = await pageB.frameText(DASH)
      assert(!dash.includes('Evacuation active'), "second browser inherited the first browser's active order")
      await pageB.goto(`${origin}/demo/resident`)
      await waitFrame(pageB, RES, 'Your assigned shelter')
      const resident = await pageB.frameText(RES)
      assert(!resident.includes(broadcastTitle), "second browser inherited the first browser's broadcast")
      assert(!resident.includes('OFFICIAL INSTRUCTION'), 'second browser inherited an official instruction')
      assert(resident.includes(expectedShelter), 'baseline resident plan is missing its shelter')
      const overlay = await pageB.evaluate('JSON.parse(localStorage.getItem("haven.demo.scenario.v1") || "null")')
      assert(!overlay?.hurricane || overlay.hurricane.phase === 'peace', 'second browser overlay is not at peace')
      await pageB.screenshot(join(ARTIFACTS, '05-second-browser-baseline.png'))
      return 'peace, no broadcast, baseline shelter, no active overlay'
    })

    await check('direct links and legacy redirects resolve on the single origin', async () => {
      await pageB.goto(`${origin}/dashboard/evacuation-preview`)
      await pageB.waitFor('document.body.innerText.includes("Nearest shelter vs Haven")', {
        label: 'direct /dashboard/evacuation-preview',
        timeoutMs: 90_000,
      })
      await pageB.goto(`${origin}/families/${DEMO_RESIDENT_ID}`)
      await pageB.waitFor(`location.pathname === "/dashboard/families/${DEMO_RESIDENT_ID}"`, {
        label: 'legacy family redirect',
      })
      await pageB.waitFor(`document.body.innerText.includes("Family ${DEMO_RESIDENT_ID}")`, {
        label: 'redirected family detail',
      })
      const editDisabled = await pageB.evaluate(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find((el) => el.innerText.includes('Edit profile'));
        return !!btn?.disabled;
      })()`)
      assert(editDisabled, 'Edit profile should be disabled in demo mode')
      await pageB.goto(`${origin}/resident`)
      await pageB.waitFor('location.pathname === "/resident/" && document.body.innerText.includes("Your assigned shelter")', {
        label: 'direct /resident redirect',
      })
      await pageB.goto(`${origin}/resident/check`)
      await pageB.waitFor('document.body.innerText.includes("Your assigned shelter")', {
        label: 'direct /resident/check catch-all',
      })
      return '/dashboard/evacuation-preview, legacy /families/:id redirect, /resident -> /resident/, /resident/check'
    })

    await check('reset restores both frames and keeps the baseline intact', async () => {
      await pageA.clickText('Resident view')
      await waitFrame(pageA, RES, broadcastTitle)
      await pageA.clickText('Reset demo')
      await pageA.waitFor('document.body.innerText.includes("Restart the demo?")', { label: 'reset confirmation' })
      await pageA.clickText('Restart demo')
      await waitFrameMissing(pageA, RES, broadcastTitle)
      await waitFrameMissing(pageA, RES, 'OFFICIAL INSTRUCTION')
      await waitFrame(pageA, RES, expectedShelter)
      await waitFrame(pageA, DASH, 'All clear')
      await waitFrameMissing(pageA, DASH, 'Evacuation active')
      const overlay = await pageA.evaluate('JSON.parse(localStorage.getItem("haven.demo.scenario.v1") || "null")')
      assert(!overlay?.hurricane || overlay.hurricane.phase === 'peace', 'reset overlay is not at peace')
      await pageA.screenshot(join(ARTIFACTS, '06-reset.png'))
      return 'both views back to peace, assigned shelter retained, no broadcast'
    })

    await check('shared seeded baseline is unchanged after the walkthrough', async () => {
      const after = await readBaseline(origin)
      assert(after.fingerprint === baseline.fingerprint, 'the seeded database changed during the browser walkthrough')
      assert(after.householdCount === baseline.householdCount, 'household count changed')
      assert(after.stable.hurricane.phase === 'peace', 'seeded hurricane status was mutated')
      await pageB.goto(`${origin}/demo/operator`)
      await waitFrame(pageB, DASH, 'All clear')
      assert(!(await pageB.frameText(DASH)).includes('Evacuation active'), 'second browser was affected by the first browser reset')
      return `baseline fingerprint ${baseline.fingerprint.slice(0, 16)}… unchanged across reload and reset`
    })

    log('\n== Network evidence ==')
    await check('walkthrough read the public demo API and never used a seed JSON fallback', async () => {
      const resources = await pageA.evaluate(`(() => {
        const paths = [];
        for (const frame of document.querySelectorAll('iframe')) {
          try {
            for (const entry of frame.contentWindow.performance.getEntriesByType('resource')) paths.push(new URL(entry.name).pathname);
          } catch {}
        }
        return Array.from(new Set(paths));
      })()`)
      const apiPaths = server.requests.map((entry) => entry.path)
      for (const expected of [
        '/api/demo/disasters',
        `/api/demo/families/${DEMO_RESIDENT_ID}`,
        `/api/demo/families/${DEMO_RESIDENT_ID}/plan`,
        `/api/demo/disasters/${baseline.disaster.id}/families`,
      ]) {
        assert(apiPaths.some((path) => path === expected || path.startsWith(expected)), `no ${expected} request reached the origin`)
      }
      assert(resources.some((path) => path.startsWith('/api/demo/')), 'the browser did not use the public demo routes')
      assert(!resources.some((path) => /^\/demo\/.*\.json$/.test(path)), `seed JSON was requested: ${resources.filter((path) => path.endsWith('.json')).join(',')}`)
      assert(!apiPaths.some((path) => /^\/demo\/.*\.json$/.test(path)), 'the origin served a seed JSON fallback')
      assert(!apiPaths.some((path) => path === '/demo/v1/seed.json'), 'legacy v1 seed path was requested')
      assert(!apiPaths.some((path) => path === '/demo/seed.v1.json'), 'flat seed fallback was requested')
      return `${apiPaths.filter((path) => path.startsWith('/api/')).length} API request(s), public demo routes used, 0 seed JSON requests`
    })

    await check('clean browser needed no login and the walkthrough wrote nothing to the shared API', async () => {
      const apiRequests = server.requests.filter((entry) => entry.path.startsWith('/api/'))
      const methods = Array.from(new Set(apiRequests.map((entry) => entry.method))).sort()
      assert(methods.length === 1 && methods[0] === 'GET', `non-read API methods reached the server: ${methods.join(',')}`)
      assert(apiRequests.every((entry) => entry.path.startsWith('/api/demo/')), 'a browser read escaped the isolated demo routes')
      assert(!apiRequests.some((entry) => entry.path === '/api/auth/login'), 'the browser called the login endpoint')
      assert(!apiRequests.some((entry) => entry.path.includes('/hurricane/initiate')), 'the browser called the shared initiate endpoint')
      assert(!apiRequests.some((entry) => entry.path === '/api/families' || entry.path.startsWith('/api/families/')), 'the browser called the protected family routes')
      assert(apiRequests.every((entry) => entry.status === 200), 'an API request failed')
      return `${apiRequests.length} GET-only /api/demo requests; no login, initiate, or family write`
    })

    await check('both final builds and their assets were served from the single origin', async () => {
      const requested = new Set(server.requests.map((entry) => entry.path))
      for (const path of ['/dashboard/', '/resident/']) {
        assert(requested.has(path), `no request for ${path} reached the origin`)
      }
      const residentAssets = server.requests.filter((entry) => entry.path.startsWith('/resident/_expo/static/'))
      assert(residentAssets.length > 0, 'resident bundle was not served under /resident/_expo/')
      assert(residentAssets.every((entry) => entry.status === 200), 'a resident asset failed to load')
      const dashboardAssets = server.requests.filter((entry) => entry.path.startsWith('/assets/'))
      assert(dashboardAssets.length > 0, 'dashboard bundle was not served from /assets/')
      assert(dashboardAssets.every((entry) => entry.status === 200), 'a dashboard asset failed to load')
      return `${dashboardAssets.length} dashboard assets, ${residentAssets.length} resident assets, 0 failures`
    })

    await check('no uncaught runtime exceptions in the walkthrough browsers', async () => {
      assert(pageA.exceptions.length === 0, `browser A exceptions: ${pageA.exceptions.join(' | ')}`)
      assert(pageB.exceptions.length === 0, `browser B exceptions: ${pageB.exceptions.join(' | ')}`)
      return `0 exceptions, ${pageA.consoleErrors.length + pageB.consoleErrors.length} console error(s)`
    })

    state.stage = 'report'
    const report = {
      ...reportEnvelope(state, 'passed'),
      finished_at: new Date().toISOString(),
      baseline: {
        disaster_id: baseline.disaster.id,
        resident_family_id: DEMO_RESIDENT_ID,
        resident_shelter_id: expectedShelterId,
        resident_shelter_name: expectedShelter,
        households: baseline.householdCount,
        nearest_unmet_households: naiveUnmet,
        haven_unmet_households: personalizedUnmet,
        fingerprint: baseline.fingerprint,
      },
      builds: { frontend: frontendDist, resident: residentDist, origin_root: WWW },
    }
    writeReport(report)
    log(`\nAll ${checks.length} checks passed. Report: ${REPORT}`)
    log(`Screenshots: ${ARTIFACTS}`)
  } catch (error) {
    const report = failureReport(state, error)
    try {
      writeReport(report)
    } catch (reportError) {
      log(`Could not write failure report: ${reportError instanceof Error ? reportError.message : String(reportError)}`)
    }
    if (state.pageA) await state.pageA.screenshot(join(ARTIFACTS, '99-failure.png')).catch(() => {})
    throw error
  } finally {
    await cleanup(state)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`\nSMOKE FAILED: ${error instanceof Error ? error.stack : error}`)
    process.exitCode = 1
  })
}
