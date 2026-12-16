#!/usr/bin/env node
// Integrated local smoke test for issue #30.
//
// Builds the landing/dashboard and the resident Expo web export, mounts them with the Litestar
// backend on one origin, rebuilds an isolated disposable SQLite database with `just demo-data`,
// then drives a real headless Chromium through the anonymous walkthrough:
//
//   Try Haven -> operator shell -> Compare plans -> edit a household -> issue the order
//   -> switch to the resident view -> resident help -> operator Acknowledge/Resolve
//   -> reload -> independent browser -> reset -> seed unchanged
//
// Every read and write goes through the browser's temporary server-side demo session. Network
// evidence therefore must show session API requests (with X-Haven-Demo on mutations) and no
// /demo/*.json seed fallback. No external deployment and no writes to the seeded database.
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

function resetRuntime() {
  // Remove previous run evidence and both disposable databases before anything else so an early
  // crash or an interrupted --serve session can never leave stale results or a half-seeded copy.
  rmSync(REPORT, { force: true })
  rmSync(ARTIFACTS, { recursive: true, force: true })
  rmSync(LOG, { force: true })
  mkdirSync(ARTIFACTS, { recursive: true })
  mkdirSync(dirname(DB), { recursive: true })
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    rmSync(DB + suffix, { force: true })
    rmSync(APP_DB + suffix, { force: true })
  }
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
    if (proc.pid == null || !processRunning(proc)) return
    // Windows has no process-group signalling; taskkill /T stops the whole child tree (uv and its
    // uvicorn child) before the leader disappears.
    await new Promise((done) => {
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        done()
      }
      const timer = setTimeout(finish, Math.max(graceMs, 2_000))
      const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
      killer.once('error', finish)
      killer.once('exit', finish)
    })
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
  const directory = join(REPO, app)
  const bin = join(directory, 'node_modules/.bin')
  if (!existsSync(bin)) {
    log(`Installing ${app} dependencies from its lockfile…`)
    run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: directory })
  }
  return bin
}

function prepareBackend() {
  // uv keeps each checkout's environment under backend/.venv. Syncing is a fast no-op when it is
  // already current, and the explicit interpreter keeps worktrees on the supported runtime.
  run('uv', ['sync', '--locked'], {
    cwd: join(REPO, 'backend'),
    env: { ...process.env, UV_PYTHON: process.env.UV_PYTHON || '3.14' },
  })
}

function expoWorkers() {
  const raw = Number(process.env.HAVEN_EXPO_MAX_WORKERS)
  return Number.isInteger(raw) && raw > 0 ? String(raw) : '2'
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
  run(join(bin, 'expo'), ['export', '--platform', 'web', '--output-dir', out, '--max-workers', expoWorkers()], {
    cwd: join(REPO, 'app'),
    // One origin: explicit web demo mode, assets under /resident/, and API calls relative to the page origin.
    env: {
      ...process.env,
      CI: '1',
      EXPO_NO_TELEMETRY: '1',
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
const BACKEND_OUTPUT_LIMIT = 64 * 1024

function isBindConflict(message) {
  return /EADDRINUSE|address already in use|only one usage of each socket address|errno (?:98|48|10048)/i.test(message)
}

async function startBackendOnce({
  cwd,
  appDatabase,
  demoDatabase,
  command,
  args,
  port,
  healthTimeoutMs,
  environment,
  signal,
}) {
  const commandArgs = args ?? ['run', '--locked', 'python', '-m', 'uvicorn', 'haven.app:app', '--no-proxy-headers', '--host', '127.0.0.1', '--port', String(port)]
  const origin = `http://127.0.0.1:${port}`
  log(`$ DATABASE_PATH=${appDatabase} DEMO_DATABASE_PATH=${demoDatabase} ${[command, ...commandArgs].join(' ')}`)
  const proc = spawn(command, commandArgs, {
    cwd,
    env: { ...environment, DATABASE_PATH: appDatabase, DEMO_DATABASE_PATH: demoDatabase },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  })
  let output = ''
  let truncated = false
  let exitInfo = null
  let spawnError = null
  const appendOutput = (chunk) => {
    output += chunk
    if (output.length > BACKEND_OUTPUT_LIMIT) {
      output = output.slice(-BACKEND_OUTPUT_LIMIT)
      truncated = true
    }
  }
  proc.stdout?.on('data', appendOutput)
  proc.stderr?.on('data', appendOutput)
  proc.stdout?.on('error', () => {})
  proc.stderr?.on('error', () => {})
  proc.on('exit', (code, signal) => {
    exitInfo = { code, signal }
  })
  proc.on('error', (error) => {
    spawnError = error
  })
  const describe = () => `code ${exitInfo?.code ?? 'null'}, signal ${exitInfo?.signal ?? 'null'}`
  const getOutput = () => (truncated ? `… (earlier output truncated)\n${output}` : output)
  const withOutput = (message) => (getOutput().trim() ? `${message}\nBackend output:\n${getOutput()}` : message)
  const deadline = Date.now() + healthTimeoutMs
  let abortReason = null
  const onAbort = () => {
    abortReason = signal?.reason instanceof Error ? signal.reason : new Error('Backend startup was aborted')
    void stopProcess(proc).catch(() => {})
  }
  if (signal) {
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    while (Date.now() < deadline) {
      if (abortReason) throw abortReason
      if (spawnError) throw new Error(`Backend failed to spawn: ${spawnError.message}`)
      if (exitInfo) throw new Error(`Backend exited before becoming healthy (${describe()})`)
      try {
        const remaining = Math.max(1, Math.min(1_000, deadline - Date.now()))
        const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(remaining) })
        if (response.ok) {
          await response.text().catch(() => {})
          if (abortReason) throw abortReason
          return { proc, origin, output: getOutput, stop: () => stopProcess(proc) }
        }
        await response.text().catch(() => {})
      } catch {
        /* starting: connection refused, reset, or a health probe timed out */
      }
      if (abortReason) throw abortReason
      await sleep(300)
    }
    if (abortReason) throw abortReason
    throw new Error(`Backend did not become healthy within ${healthTimeoutMs}ms (${describe()})`)
  } catch (error) {
    await stopProcess(proc).catch(() => {})
    throw new Error(withOutput(error instanceof Error ? error.message : String(error)))
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

export async function startBackend({
  backendDir = join(REPO, 'backend'),
  cwd = backendDir,
  appDatabase = APP_DB,
  demoDatabase = DB,
  command = 'uv',
  args = null,
  port: requestedPort,
  healthTimeoutMs = HEALTH_TIMEOUT_MS,
  environment = process.env,
  signal = null,
} = {}) {
  // freePort closes its probe socket before the child binds, so another process can briefly steal
  // the port. Retry only for an automatically chosen port and only on an actual bind conflict.
  const attempts = requestedPort == null ? 3 : 1
  let lastError = null
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const port = requestedPort ?? (await freePort())
    try {
      return await startBackendOnce({
        cwd,
        appDatabase,
        demoDatabase,
        command,
        args,
        port,
        healthTimeoutMs,
        environment,
        signal,
      })
    } catch (error) {
      lastError = error
      const message = error instanceof Error ? error.message : String(error)
      if (attempt < attempts && isBindConflict(message)) {
        log(`Port ${port} was taken while starting the backend; retrying on another free port…`)
        continue
      }
      throw error
    }
  }
  throw lastError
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

// The landing and comparison pages word their own summaries from the API metrics. The smoke test
// deliberately does not re-implement that copy: it reads the rendered values and compares them with
// the preview the same browser session fetched. Only the small contract checks live here.
function placementOutcomes(metrics) {
  const outcomes = metrics?.placement_outcomes
  if (!outcomes || typeof outcomes !== 'object') return null
  const count = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
  return {
    confirmed: count(outcomes.confirmed),
    provisional: count(outcomes.provisional),
    requires_intervention: count(outcomes.requires_intervention),
  }
}

function interventionCount(metrics) {
  const outcomes = placementOutcomes(metrics)
  return outcomes ? outcomes.requires_intervention : null
}

// `unmet_households` counts per-household compatibility mismatches, not every unmet need. Zero
// mismatches must never be rendered as every need being met while placements remain unresolved.
const COMPLETENESS_CLAIMS = [/every listed need/i, /all needs (?:are )?met/i]

function assertNoCompletenessClaim(text, where) {
  for (const pattern of COMPLETENESS_CLAIMS) {
    assert(!pattern.test(text), `${where} claims every need is met (${text.match(pattern)?.[0]})`)
  }
}

function landingSummary(page) {
  return page.evaluate(`(() => {
    const rows = {};
    for (const row of document.querySelectorAll('.lp-data-row')) {
      const label = row.querySelector('span')?.innerText.trim();
      const value = row.querySelector('b')?.innerText.trim();
      if (label) rows[label] = value;
    }
    const metrics = {};
    for (const item of document.querySelectorAll('.lp-metrics > div')) {
      const label = item.querySelector('span')?.innerText.trim();
      const value = item.querySelector('b')?.innerText.trim();
      if (label) metrics[label] = value;
    }
    return { rows, metrics };
  })()`)
}

function comparisonTableRow(page, frame, label) {
  return page.evaluate(`(() => {
    const doc = document.querySelector(${JSON.stringify(frame)})?.contentDocument;
    const table = doc?.querySelector('table[aria-label="Nearest shelter and Haven plan comparison"]');
    if (!table) return null;
    const row = Array.from(table.tBodies[0]?.rows ?? [])
      .find((tr) => (tr.cells[0]?.innerText ?? '').trim() === ${JSON.stringify(label)});
    if (!row) return null;
    return {
      nearest: row.querySelector('.c-naive')?.innerText.trim() ?? null,
      haven: row.querySelector('.c-personalized')?.innerText.trim() ?? null,
    };
  })()`)
}

function placementCards(page, frame) {
  return page.evaluate(`(() => {
    const doc = document.querySelector(${JSON.stringify(frame)})?.contentDocument;
    const list = doc?.querySelector('ul[aria-label="Placement outcomes"]');
    if (!list) return null;
    const cards = {};
    for (const item of list.querySelectorAll('li')) {
      const label = item.querySelector('.lbl')?.innerText.trim();
      const value = item.querySelector('.val')?.innerText.trim();
      if (label) cards[label] = value;
    }
    return cards;
  })()`)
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

const DIALOG = '[role="dialog"]'

function frameDocumentExpression(frame) {
  return frame
    ? `const root = document.querySelector(${JSON.stringify(frame)})?.contentDocument; if (!root) return false;`
    : 'const root = document;'
}

function waitDialog(page, text, { frame = null, timeoutMs = 20_000 } = {}) {
  return page.waitFor(
    `(() => {
      ${frameDocumentExpression(frame)}
      const dialog = root.querySelector(${JSON.stringify(DIALOG)});
      return !!dialog && dialog.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())});
    })()`,
    { label: `dialog contains ${JSON.stringify(text)}`, timeoutMs },
  )
}

function waitDialogGone(page, { frame = null, timeoutMs = 20_000 } = {}) {
  return page.waitFor(
    `(() => {
      ${frameDocumentExpression(frame)}
      return !root.querySelector(${JSON.stringify(DIALOG)});
    })()`,
    { label: 'dialog closed', timeoutMs },
  )
}

async function fillDialogField(page, labelText, value, { frame = null } = {}) {
  return page.evaluate(`(() => {
    ${frameDocumentExpression(frame)}
    const dialog = root.querySelector(${JSON.stringify(DIALOG)});
    if (!dialog) return false;
    const label = Array.from(dialog.querySelectorAll('label')).find((item) => item.textContent.includes(${JSON.stringify(labelText)}));
    const field = label?.querySelector('input, textarea, select');
    if (!field) return false;
    const proto = field instanceof root.defaultView.HTMLTextAreaElement
      ? root.defaultView.HTMLTextAreaElement.prototype
      : field instanceof root.defaultView.HTMLSelectElement
        ? root.defaultView.HTMLSelectElement.prototype
        : root.defaultView.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    descriptor.set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`)
}

async function clickDialogName(page, names, { frame = null } = {}) {
  for (const name of names) {
    const present = await page.evaluate(`(() => {
      ${frameDocumentExpression(frame)}
      const dialog = root.querySelector(${JSON.stringify(DIALOG)});
      if (!dialog) return false;
      const wanted = ${JSON.stringify(name)}.toLowerCase().replace(/\\s+/g, ' ').trim();
      return Array.from(dialog.querySelectorAll('button, a, [role="button"]')).some((el) => {
        if (el.disabled) return false;
        const label = (el.getAttribute('aria-label') || el.innerText || el.textContent || '').toLowerCase().replace(/\\s+/g, ' ').trim();
        return label === wanted || label.includes(wanted);
      });
    })()`)
    if (present) return page.clickName(name, { frame, within: DIALOG })
  }
  throw new Error(`dialog has none of: ${names.join(', ')}`)
}

async function browserFetch(page, path, init = {}) {
  return page.evaluate(`fetch(${JSON.stringify(path)}, ${JSON.stringify({
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    ...init,
  })}).then(async (response) => ({
    status: response.status,
    body: await response.json().catch(() => null),
  }))`)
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
  if (state.cleanupPromise) return state.cleanupPromise
  state.cleanupPromise = (async () => {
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
  })()
  return state.cleanupPromise
}

export async function main() {
  if (flag('--serve')) return serveLocal()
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
    cleanupPromise: null,
    abortController: new AbortController(),
    startupPromise: null,
  }
  const signals = process.platform === 'win32' ? ['SIGINT', 'SIGTERM', 'SIGBREAK'] : ['SIGINT', 'SIGTERM', 'SIGHUP']
  let signalExit = null
  const onSignal = (signal) => {
    if (signalExit) {
      process.exit(130)
      return
    }
    signalExit = signal
    const code = signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 129
    state.abortController.abort(new Error(`Interrupted by ${signal}`))
    log(`\nReceived ${signal}; stopping browser, origin server and backend…`)
    void (async () => {
      try {
        if (state.stage !== 'report') {
          writeReport(failureReport(state, new Error(`Interrupted by ${signal}`)))
        }
      } catch {
        /* report is best effort during shutdown */
      }
      if (state.startupPromise) await state.startupPromise.catch(() => {})
      await cleanup(state)
      process.exit(code)
    })()
  }
  for (const signal of signals) process.on(signal, onSignal)

  try {
    resetRuntime()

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
    prepareBackend()
    run('just', ['demo-data'], {
      cwd: join(REPO, 'backend'),
      env: { ...process.env, DATABASE_PATH: APP_DB, DEMO_DATABASE_PATH: DB },
    })
    assert(existsSync(DB), 'just demo-data did not create the isolated demo database')

    state.stage = 'backend'
    state.startupPromise = startBackend({ signal: state.abortController.signal })
    const backend = await state.startupPromise
    state.startupPromise = null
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
        `nearest mismatches ${naiveUnmet}, Haven mismatches ${personalizedUnmet}`,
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
    log('\n== Browser A: landing, compare, edit, order, resident help, reset ==')

    await check('landing starts the demo from one Try Haven call to action', async () => {
      await pageA.goto(`${origin}/`)
      await pageA.waitFor('document.body.innerText.trim().length > 0', { label: 'landing content' })
      const preview = baseline.preview
      const seededTotals = `${preview.naive.unmet_households.toLocaleString()} → ${preview.personalized.unmet_households.toLocaleString()}`
      const capacityTotals = `${preview.naive.people_over_capacity.toLocaleString()} → ${preview.personalized.people_over_capacity.toLocaleString()}`
      const nearestIntervention = interventionCount(preview.naive)
      const havenIntervention = interventionCount(preview.personalized)
      const interventionTotals = nearestIntervention == null || havenIntervention == null
        ? 'Unknown'
        : `${nearestIntervention.toLocaleString()} → ${havenIntervention.toLocaleString()}`
      const deficits = preview.personalized?.resource_deficits
      const deficitsReported = Boolean(deficits && typeof deficits === 'object')
      const positiveDeficits = deficitsReported
        ? Object.entries(deficits).filter(([, units]) => typeof units === 'number' && Number.isFinite(units) && units > 0)
        : []
      await pageA.waitFor(`document.body.innerText.includes(${JSON.stringify(seededTotals)})`, {
        label: 'seeded landing metrics',
        timeoutMs: 30_000,
      })
      await pageA.waitFor('document.body.innerText.includes("Household compatibility mismatches")', {
        label: 'landing compatibility mismatch row',
        timeoutMs: 30_000,
      })
      const links = await pageA.evaluate('Array.from(document.querySelectorAll("a")).map((a) => a.getAttribute("href"))')
      assert(links.includes('/demo/operator'), 'landing has no /demo/operator link from Try Haven')
      assert(!links.includes('/demo/resident'), 'landing still links directly to the resident view')
      const text = await pageA.text()
      const { rows, metrics } = await landingSummary(pageA)
      assert(!text.includes('Households with unmet needs'), 'landing still presents mismatches as unmet needs')
      assert(rows['Household compatibility mismatches'] === seededTotals, `landing shows ${rows['Household compatibility mismatches']} mismatches, preview says ${seededTotals}`)
      assert(rows['People over shelter capacity'] === capacityTotals, `landing shows ${rows['People over shelter capacity']} people over capacity, preview says ${capacityTotals}`)
      assert(rows['Placements requiring intervention'] === interventionTotals, `landing shows ${rows['Placements requiring intervention']} intervention placements, preview says ${interventionTotals}`)
      const deficitsRow = rows['Quantified resource deficits']
      assert(typeof deficitsRow === 'string' && deficitsRow.length > 0, 'landing is missing the quantified resource deficits row')
      if (!deficitsReported) {
        assert(deficitsRow === 'Not reported', `landing shows ${JSON.stringify(deficitsRow)} deficits although the preview did not report them`)
      } else if (positiveDeficits.length === 0) {
        assert(deficitsRow === 'None reported', `landing shows ${JSON.stringify(deficitsRow)} deficits although the reported map has none`)
      } else {
        assert(deficitsRow !== 'None reported' && deficitsRow !== 'Not reported', `landing hides reported resource deficits: ${deficitsRow}`)
        for (const [resource, units] of positiveDeficits) {
          assert(deficitsRow.includes(units.toLocaleString()), `landing omits the reported ${resource} deficit of ${units}`)
        }
      }
      assert(metrics.households === preview.personalized.households.toLocaleString(), `landing shows ${metrics.households} households, preview says ${preview.personalized.households}`)
      assert(metrics.people === preview.personalized.people.toLocaleString(), `landing shows ${metrics.people} people, preview says ${preview.personalized.people}`)
      assert(metrics.shelters === preview.personalized.shelters.length.toLocaleString(), `landing shows ${metrics.shelters} shelters, preview says ${preview.personalized.shelters.length}`)
      assertNoCompletenessClaim(text, 'landing')
      await pageA.clickName('Try Haven')
      await pageA.waitFor('location.pathname === "/demo/operator"', { label: 'Try Haven route' })
      await waitFrame(pageA, DASH, 'Issue evacuation order')
      await pageA.screenshot(join(ARTIFACTS, '01-landing.png'))
      return `Try Haven -> /demo/operator with ${seededTotals} household compatibility mismatches and ${interventionTotals} intervention placements`
    })

    await check('operator dashboard mounts inside the demo shell', async () => {
      await waitFrame(pageA, DASH, 'All clear')
      await waitFrame(pageA, DASH, 'Issue evacuation order')
      const text = await pageA.frameText(DASH)
      assert(text.includes(baseline.disaster.name), 'dashboard does not show the seeded disaster')
      assert(!/sign in/i.test(text), 'operator dashboard still asks for a sign-in')
      const passwordInputs = await pageA.evaluate(
        `document.querySelector(${JSON.stringify(DASH)})?.contentDocument?.querySelectorAll('input[type="password"]').length ?? 0`,
      )
      assert(passwordInputs === 0, 'operator dashboard rendered a password field')
      return 'peace dashboard at /dashboard/ with no sign-in gate'
    })

    await check('Compare plans matches the session preview for mismatches and placement outcomes', async () => {
      await pageA.clickName('Compare plans', { frame: DASH })
      await waitFrame(pageA, DASH, 'Nearest shelter vs Haven', 90_000)
      const session = await browserFetch(pageA, `/api/demo/operator/disasters/${baseline.disaster.id}/evacuation/preview`)
      assert(
        session.status === 200 && session.body?.naive && session.body?.personalized,
        `session evacuation preview did not load: ${session.status} ${JSON.stringify(session.body)}`,
      )
      const preview = session.body
      const nearestUnmet = preview.naive.unmet_households
      const havenUnmet = preview.personalized.unmet_households
      const households = preview.personalized.households
      await waitFrame(pageA, DASH, 'Household compatibility mismatches', 90_000)
      const row = await comparisonTableRow(pageA, DASH, 'Household compatibility mismatches')
      assert(row, 'comparison table is missing the household compatibility mismatch row')
      assert(row.nearest === nearestUnmet.toLocaleString(), `comparison nearest column is ${row.nearest}, session preview says ${nearestUnmet}`)
      assert(row.haven === havenUnmet.toLocaleString(), `comparison Haven column is ${row.haven}, session preview says ${havenUnmet}`)
      const text = await pageA.frameText(DASH)
      const nearestLabel = `Nearest: ${nearestUnmet.toLocaleString()}`
      assert(new RegExp(`(?<![\\d,])${nearestLabel}(?![\\d,])`).test(text), `comparison is missing the nearest-shelter mismatch total ${nearestUnmet}`)
      const householdLabel = `${households.toLocaleString()} households`
      assert(new RegExp(`(?<![\\d,])${householdLabel}`).test(text), 'comparison household count is missing')
      assertNoCompletenessClaim(text, 'comparison')

      // Placement outcomes are additive; confirm the cards whenever the server reports the map.
      const outcomes = placementOutcomes(preview.personalized)
      await waitFrame(pageA, DASH, 'Confirmed placements', 45_000)
      const cards = await placementCards(pageA, DASH)
      assert(cards, 'comparison is missing the placement outcome cards')
      const expectedCard = (value) => (value == null ? 'Unknown' : value.toLocaleString())
      if (outcomes) {
        assert(
          outcomes.confirmed + outcomes.provisional + outcomes.requires_intervention === households,
          `placement outcomes ${JSON.stringify(preview.personalized.placement_outcomes)} do not classify ${households} households exactly once`,
        )
        assert(cards['Confirmed placements'] === expectedCard(outcomes.confirmed), `confirmed placements card is ${cards['Confirmed placements']}, session preview says ${outcomes.confirmed}`)
        assert(cards['Provisional placements'] === expectedCard(outcomes.provisional), `provisional placements card is ${cards['Provisional placements']}, session preview says ${outcomes.provisional}`)
        assert(cards['Requires intervention'] === expectedCard(outcomes.requires_intervention), `requires-intervention card is ${cards['Requires intervention']}, session preview says ${outcomes.requires_intervention}`)
        if (outcomes.provisional > 0 || outcomes.requires_intervention > 0) {
          assert(
            !/all [\d,]+ placements confirmed/i.test(text),
            'comparison claims every placement is confirmed despite unresolved outcomes',
          )
          assert(
            !/Neither plan has a household compatibility mismatch/i.test(text) || havenUnmet === 0,
            'comparison says neither plan has a mismatch while Haven reports some',
          )
        }
      } else {
        assert(cards['Confirmed placements'] === 'Unknown', 'comparison shows a confirmed count although outcomes were not reported')
        assert(cards['Provisional placements'] === 'Unknown', 'comparison shows a provisional count although outcomes were not reported')
        assert(cards['Requires intervention'] === 'Unknown', 'comparison shows an intervention count although outcomes were not reported')
      }
      await pageA.screenshot(join(ARTIFACTS, '02-compare.png'))
      const placementEvidence = outcomes
        ? `${outcomes.confirmed} confirmed, ${outcomes.provisional} provisional, ${outcomes.requires_intervention} requiring intervention of ${households}`
        : 'placement outcomes not reported'
      return `table nearest ${nearestUnmet} / Haven ${havenUnmet} matched /api/demo/operator; ${placementEvidence}`
    })

    await check('a real household edit is saved to the visitor session and survives reload', async () => {
      const marker = 'Medical note from browser A'
      await pageA.goto(`${origin}/dashboard/families/family_0001`)
      await pageA.waitFor('document.body.innerText.includes("Family family_0001")', { label: 'family_0001 detail' })
      await pageA.clickName('Edit profile')
      await waitDialog(pageA, 'Edit family profile')
      assert(await fillDialogField(pageA, 'Medical notes', marker), 'could not fill the Medical notes field')
      await pageA.clickName('Save changes', { within: DIALOG })
      await waitDialogGone(pageA)
      await pageA.waitFor(`document.body.innerText.includes(${JSON.stringify(marker)})`, { label: 'saved family note' })

      const stored = await browserFetch(pageA, '/api/demo/operator/families/family_0001')
      assert(stored.status === 200, `session family read failed: ${stored.status}`)
      assert(stored.body?.needs?.medical_notes === marker, 'the edit did not persist in the session database')

      await pageA.reload()
      await pageA.waitFor(`document.body.innerText.includes(${JSON.stringify(marker)})`, { label: 'persisted family note after reload' })
      await pageA.screenshot(join(ARTIFACTS, '03-family-edit.png'))
      return `family_0001 PATCH persisted ${JSON.stringify(marker)} across reload`
    })

    await check('operator issues the evacuation order from the scoped dialog', async () => {
      await pageA.goto(`${origin}/demo/operator`)
      await waitFrame(pageA, DASH, 'Issue evacuation order')
      await pageA.clickName('Issue evacuation order', { frame: DASH })
      await waitDialog(pageA, 'Issue evacuation order', { frame: DASH })
      // The confirmation must come from the dialog, not the header button with the same name.
      await pageA.clickName('Issue order', { frame: DASH, within: DIALOG })
      await waitDialogGone(pageA, { frame: DASH })
      await waitFrame(pageA, DASH, 'Evacuation active')
      await waitFrame(pageA, DASH, `${hurricaneName} · Cat ${hurricaneCategory}`)
      await pageA.screenshot(join(ARTIFACTS, '04-issued.png'))
      return `${broadcastTitle}; status active in the visitor session`
    })

    await check('resident view reads the same active order and assigned shelter', async () => {
      await pageA.clickName('Resident view')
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

      const plan = await browserFetch(pageA, `/api/demo/resident/families/${DEMO_RESIDENT_ID}/plan`)
      assert(plan.status === 200 && plan.body?.shelter?.id === expectedShelterId, 'resident session plan is missing the assigned shelter')
      await pageA.screenshot(join(ARTIFACTS, '05-resident.png'))
      return `${broadcastTitle} above ${expectedShelterId} ${expectedShelter} from /api/demo/resident`
    })

    await check('shelter-targeted broadcast for another shelter does not leak to the demo resident', async () => {
      const otherBroadcast = 'Shelter 08 parking update'
      await pageA.clickName('Operator dashboard')
      await pageA.clickName('Broadcasts', { frame: DASH })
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
      await pageA.clickName('Send info broadcast', { frame: DASH })
      await waitFrame(pageA, DASH, otherBroadcast)
      await pageA.clickName('Resident view')
      await waitFrame(pageA, RES, broadcastTitle)
      await pageA.clickName('Updates', { frame: RES })
      await waitFrame(pageA, RES, broadcastTitle)
      assert(!(await pageA.frameText(RES)).includes(otherBroadcast), 'shelter-targeted broadcast leaked to unrelated resident')
      await pageA.clickName('Plan', { frame: RES })
      return `broadcast targeted to ${sentOther} excluded from ${DEMO_RESIDENT_ID} (${expectedShelterId})`
    })

    await check('resident help is a real report that the operator acknowledges and resolves', async () => {
      const helpMessage = 'Need water at home'
      await pageA.clickName('Messages', { frame: RES })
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

      await pageA.clickName('Operator dashboard')
      await pageA.clickName('Family reports', { frame: DASH })
      await waitFrame(pageA, DASH, helpMessage)
      await pageA.clickName('Acknowledge', { frame: DASH })
      await waitFrame(pageA, DASH, 'Acknowledged')
      await pageA.clickName('Resolve', { frame: DASH })
      await waitFrame(pageA, DASH, 'Resolved')

      const reports = await browserFetch(pageA, `/api/demo/operator/disasters/${baseline.disaster.id}/reports`)
      const report = (reports.body?.reports ?? []).find((item) => item.message === helpMessage)
      assert(report, 'the resident report is missing from the operator session')
      assert(report.status === 'resolved', 'the report was not resolved in the session database')
      await pageA.screenshot(join(ARTIFACTS, '06-reports.png'))
      return `POST resident report -> Acknowledge -> Resolve (${report.id})`
    })

    await check('reload preserves the active order and resolved report', async () => {
      await pageA.reload()
      await waitFrame(pageA, DASH, 'Evacuation active')
      await pageA.clickName('Family reports', { frame: DASH })
      await waitFrame(pageA, DASH, 'Resolved')
      await pageA.clickName('Resident view')
      await waitFrame(pageA, RES, broadcastTitle)
      await waitFrame(pageA, RES, expectedShelter)
      return 'active order and resolved report survived a reload'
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
      await pageB.screenshot(join(ARTIFACTS, '07-second-browser-baseline.png'))
      return 'peace, no broadcast, baseline shelter in an independent session'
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
      const edit = await pageB.evaluate(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find((el) => el.innerText.includes('Edit profile'));
        return btn ? { disabled: !!btn.disabled } : null;
      })()`)
      assert(edit, 'the family detail has no Edit profile button')
      assert(!edit.disabled, 'Edit profile is still disabled in the demo')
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

    await check('a second profile edits without changing the first profile', async () => {
      const marker = 'Medical note from browser B'
      await pageB.goto(`${origin}/dashboard/families/family_0002`)
      await pageB.waitFor('document.body.innerText.includes("Family family_0002")', { label: 'family_0002 detail' })
      await pageB.clickName('Edit profile')
      await waitDialog(pageB, 'Edit family profile')
      assert(await fillDialogField(pageB, 'Medical notes', marker), 'could not fill the Medical notes field in browser B')
      await pageB.clickName('Save changes', { within: DIALOG })
      await waitDialogGone(pageB)

      const stored = await browserFetch(pageB, '/api/demo/operator/families/family_0002')
      assert(stored.body?.needs?.medical_notes === marker, 'browser B edit did not persist')
      const other = await browserFetch(pageA, '/api/demo/operator/families/family_0002')
      assert(other.body?.needs?.medical_notes !== marker, "browser A saw browser B's private edit")
      await pageB.screenshot(join(ARTIFACTS, '08-second-browser-edit.png'))
      return 'browser B PATCH persisted only in browser B'
    })

    await check('reset restores browser A and leaves browser B untouched', async () => {
      const aMarker = 'Medical note from browser A'
      const bMarker = 'Medical note from browser B'
      await pageA.clickName('Resident view')
      await waitFrame(pageA, RES, broadcastTitle)
      await pageA.clickName('Reset demo')
      await pageA.waitFor(`document.querySelector(${JSON.stringify(DIALOG)}) !== null`, { label: 'reset confirmation' })
      await clickDialogName(pageA, ['Reset demo', 'Restart demo'])
      await waitFrameMissing(pageA, RES, broadcastTitle)
      await waitFrameMissing(pageA, RES, 'OFFICIAL INSTRUCTION')
      await waitFrame(pageA, RES, expectedShelter)
      await waitFrame(pageA, DASH, 'All clear')
      await waitFrameMissing(pageA, DASH, 'Evacuation active')

      const family = await browserFetch(pageA, '/api/demo/operator/families/family_0001')
      assert(family.body?.needs?.medical_notes !== aMarker, 'reset did not restore the edited household')
      const reports = await browserFetch(pageA, `/api/demo/operator/disasters/${baseline.disaster.id}/reports`)
      assert(!(reports.body?.reports ?? []).some((item) => item.message === 'Need water at home'), 'reset kept the resident report')

      const stillB = await browserFetch(pageB, '/api/demo/operator/families/family_0002')
      assert(stillB.body?.needs?.medical_notes === bMarker, 'resetting browser A changed browser B')
      await pageB.goto(`${origin}/demo/operator`)
      await waitFrame(pageB, DASH, 'All clear')
      await pageA.screenshot(join(ARTIFACTS, '09-reset.png'))
      return 'browser A back to peace, its edit and report gone; browser B edit retained'
    })

    await check('the operator ends an evacuation without discarding browser B edits', async () => {
      const marker = 'Medical note from browser B'
      await pageB.goto(`${origin}/demo/operator`)
      await waitFrame(pageB, DASH, 'Issue evacuation order')
      await pageB.clickName('Issue evacuation order', { frame: DASH })
      await waitDialog(pageB, 'Issue evacuation order', { frame: DASH })
      await pageB.clickName('Issue order', { frame: DASH, within: DIALOG })
      await waitDialogGone(pageB, { frame: DASH })
      await waitFrame(pageB, DASH, 'Evacuation active')
      await pageB.clickName('End evacuation', { frame: DASH })
      await waitDialog(pageB, 'End evacuation', { frame: DASH })
      await pageB.clickName('End evacuation', { frame: DASH, within: DIALOG })
      await waitDialogGone(pageB, { frame: DASH })
      await waitFrame(pageB, DASH, 'All clear')

      const family = await browserFetch(pageB, '/api/demo/operator/families/family_0002')
      assert(family.body?.needs?.medical_notes === marker, 'ending the evacuation reset browser B edits')
      return 'Issue evacuation order -> End evacuation returned browser B to peace with its edit intact'
    })

    await check('shared seeded baseline is unchanged after both sessions', async () => {
      const after = await readBaseline(origin)
      assert(after.fingerprint === baseline.fingerprint, 'the seeded database changed during the browser walkthrough')
      assert(after.householdCount === baseline.householdCount, 'household count changed')
      assert(after.stable.hurricane.phase === 'peace', 'seeded hurricane status was mutated')
      return `baseline fingerprint ${baseline.fingerprint.slice(0, 16)}… unchanged across edits, reset and isolation checks`
    })

    log('\n== Network evidence ==')
    await check('walkthrough used the session routes and never requested a seed JSON fallback', async () => {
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
        '/api/demo/session',
        '/api/demo/session/reset',
        '/api/demo/operator/disasters',
        `/api/demo/operator/families/${DEMO_RESIDENT_ID}`,
        `/api/demo/resident/families/${DEMO_RESIDENT_ID}/plan`,
      ]) {
        assert(apiPaths.some((path) => path === expected || path.startsWith(`${expected}?`)), `no ${expected} request reached the origin`)
      }
      assert(resources.some((path) => path.startsWith('/api/demo/operator')), 'the operator did not use the session API routes')
      assert(resources.some((path) => path.startsWith('/api/demo/resident')), 'the resident did not use the session API routes')
      assert(!resources.some((path) => /^\/demo\/.*\.json$/.test(path)), `seed JSON was requested: ${resources.filter((path) => path.endsWith('.json')).join(',')}`)
      assert(!apiPaths.some((path) => /^\/demo\/.*\.json$/.test(path)), 'the origin served a seed JSON fallback')
      assert(!apiPaths.some((path) => path === '/demo/v1/seed.json'), 'legacy v1 seed path was requested')
      assert(!apiPaths.some((path) => path === '/demo/seed.v1.json'), 'flat seed fallback was requested')
      return `${apiPaths.filter((path) => path.startsWith('/api/demo/operator') || path.startsWith('/api/demo/resident')).length} session API request(s), 0 seed JSON requests`
    })

    await check('browser writes were real POST/PATCH calls carrying X-Haven-Demo', async () => {
      const proxied = server.requests.filter((entry) => entry.proxied && entry.path.startsWith('/api/'))
      const writes = proxied.filter((entry) => !['GET', 'HEAD', 'OPTIONS'].includes((entry.method || '').toUpperCase()))
      assert(writes.length > 0, 'the browser made no mutating API requests')
      for (const entry of writes) {
        assert(entry.demo_header === '1', `${entry.method} ${entry.path} did not carry X-Haven-Demo`)
      }
      const methods = new Set(writes.map((entry) => entry.method))
      assert(methods.has('POST'), `no POST reached the API: ${[...methods].join(',')}`)
      assert(methods.has('PATCH'), `no PATCH reached the API: ${[...methods].join(',')}`)
      assert(writes.some((entry) => entry.path === `/api/demo/operator/disasters/${baseline.disaster.id}/hurricane/initiate`), 'the issue-order POST is missing')
      assert(writes.some((entry) => entry.path === `/api/demo/operator/disasters/${baseline.disaster.id}/hurricane/reset`), 'the end-order POST is missing')
      assert(writes.some((entry) => entry.path === `/api/demo/operator/disasters/${baseline.disaster.id}/updates`), 'the broadcast POST is missing')
      assert(writes.some((entry) => entry.path.startsWith('/api/demo/resident/families/') && entry.path.endsWith('/reports')), 'the resident report POST is missing')
      assert(writes.some((entry) => entry.method === 'PATCH' && entry.path.startsWith('/api/demo/operator/families/')), 'the household PATCH is missing')
      assert(writes.some((entry) => entry.method === 'PATCH' && entry.path.startsWith('/api/demo/operator/reports/')), 'the report status PATCH is missing')

      assert(!proxied.some((entry) => entry.path === '/api/auth/login'), 'the browser called the login endpoint')
      assert(!proxied.some((entry) => entry.path.startsWith('/api/families') || entry.path.startsWith('/api/disasters') || entry.path.startsWith('/api/shelters') || entry.path.startsWith('/api/reports')), 'the browser called a non-demo protected route')
      assert(!proxied.some((entry) => entry.path.includes('/hurricane/initiate') && !entry.path.startsWith('/api/demo/operator/')), 'the browser called the shared initiate endpoint')
      assert(proxied.every((entry) => entry.status >= 200 && entry.status < 300), 'an API request failed')
      return `${writes.length} mutating calls (${[...methods].sort().join(', ')}) with X-Haven-Demo; no login or shared route`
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
    for (const signal of signals) process.removeListener(signal, onSignal)
    await cleanup(state)
  }
}

async function serveLocal() {
  resetRuntime()
  let backend = null
  let server = null
  let stopping = false
  let finish = () => {}
  const abortController = new AbortController()
  const stopped = new Promise((done) => {
    finish = done
  })
  const stop = () => {
    if (stopping) return
    stopping = true
    abortController.abort(new Error('Interrupted while starting the local server'))
    finish()
  }
  const signals = process.platform === 'win32' ? ['SIGINT', 'SIGTERM', 'SIGBREAK'] : ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const signal of signals) process.once(signal, stop)
  try {
    ensureNodeModules('frontend')
    ensureNodeModules('app')
    prepareBackend()
    if (stopping) return
    const frontendDist = buildFrontend()
    const residentDist = buildResident()
    if (stopping) return
    assemble(frontendDist, residentDist)
    run('just', ['demo-data'], {
      cwd: join(REPO, 'backend'),
      env: { ...process.env, DATABASE_PATH: APP_DB, DEMO_DATABASE_PATH: DB },
    })
    if (stopping) return
    backend = await startBackend({ signal: abortController.signal })
    if (stopping) return
    server = await createOriginServer({
      frontendDist: WWW,
      residentDist: join(WWW, 'resident'),
      apiOrigin: backend.origin,
      logPath: LOG,
    })
    if (stopping) return
    log(`\nHaven is available at ${server.origin}`)
    log(`Isolated data: ${DB}`)
    log('Press Ctrl-C to stop the server.')
    await stopped
  } catch (error) {
    if (!stopping) throw error
  } finally {
    for (const signal of signals) process.removeListener(signal, stop)
    await server?.close()
    await backend?.stop()
    log('Stopped the local Haven server.')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`\nSMOKE FAILED: ${error instanceof Error ? error.stack : error}`)
    process.exitCode = 1
  })
}
