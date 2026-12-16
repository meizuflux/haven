// Narrow regression coverage for the demo smoke harness lifecycle.
//
// Run with: node --test scripts/demo-smoke/run.test.mjs
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http, { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { freePort, startBackend, stopProcess } from './run.mjs'
import { createOriginServer } from './serve.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const RUN = join(HERE, 'run.mjs')

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

function temporaryRuntime() {
  return mkdtempSync(join(tmpdir(), 'haven-smoke-test-'))
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

async function waitForExit(pid, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!alive(pid)) return true
    await sleep(50)
  }
  return !alive(pid)
}

test('an early build failure replaces the old report and stale runtime evidence', () => {
  const runtime = temporaryRuntime()
  try {
    mkdirSync(join(runtime, 'artifacts'), { recursive: true })
    mkdirSync(join(runtime, 'db'), { recursive: true })
    const reportPath = join(runtime, 'report.json')
    writeFileSync(reportPath, JSON.stringify({ status: 'passed', old_marker: true, generated_at: '2000-01-01T00:00:00.000Z' }))
    writeFileSync(join(runtime, 'artifacts', 'stale.png'), 'old')
    writeFileSync(join(runtime, 'access.jsonl'), '{"old":true}\n')
    writeFileSync(join(runtime, 'db', 'demo.sqlite3'), 'old seed')
    writeFileSync(join(runtime, 'db', 'app.sqlite3'), 'old app')

    const started = Date.now()
    const result = spawnSync(process.execPath, [RUN, '--no-build'], {
      cwd: REPO,
      encoding: 'utf8',
      env: { ...process.env, HAVEN_SMOKE_RUNTIME: runtime },
    })

    assert.notEqual(result.status, 0, `expected a nonzero exit, got ${result.status}\n${result.stdout}\n${result.stderr}`)
    assert.ok(existsSync(reportPath), 'early failure did not write report.json')
    const report = JSON.parse(readFileSync(reportPath, 'utf8'))
    assert.equal(report.status, 'failed')
    assert.equal(report.stage, 'build')
    assert.match(report.failed, /--no-build requires an earlier frontend build/)
    assert.equal(report.old_marker, undefined, 'the previous run report survived')
    assert.equal(typeof report.run_id, 'string')
    assert.ok(report.run_id.length > 0)
    assert.ok(Date.parse(report.generated_at) >= started - 1_000, 'report timestamp is not from this run')
    assert.deepEqual(report.checks, [])
    assert.equal(existsSync(join(runtime, 'artifacts', 'stale.png')), false, 'stale artifact survived')
    assert.equal(existsSync(join(runtime, 'access.jsonl')), false, 'stale access log survived')
    assert.equal(existsSync(join(runtime, 'db', 'demo.sqlite3')), false, 'stale demo database survived')
    assert.equal(existsSync(join(runtime, 'db', 'app.sqlite3')), false, 'stale application database survived')
  } finally {
    rmSync(runtime, { recursive: true, force: true })
  }
})

test('a backend that never becomes healthy is stopped before the timeout error is reported', async () => {
  const runtime = temporaryRuntime()
  const pidFile = join(runtime, 'backend.pid')
  try {
    const port = await freePort()
    const script = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`
    await assert.rejects(
      startBackend({
        command: process.execPath,
        args: ['-e', script],
        cwd: runtime,
        appDatabase: join(runtime, 'app.sqlite3'),
        demoDatabase: join(runtime, 'demo.sqlite3'),
        port,
        healthTimeoutMs: 600,
      }),
      /Backend did not become healthy within 600ms/,
    )
    const pid = Number(readFileSync(pidFile, 'utf8'))
    assert.ok(Number.isInteger(pid) && pid > 0, 'fake backend did not record its pid')
    assert.ok(await waitForExit(pid), `partially started backend ${pid} was left running`)
  } finally {
    rmSync(runtime, { recursive: true, force: true })
  }
})

test('a backend that exits before health is detected without waiting for the full timeout', async () => {
  const runtime = temporaryRuntime()
  try {
    const started = Date.now()
    await assert.rejects(
      startBackend({
        command: process.execPath,
        args: ['-e', 'process.exit(3)'],
        cwd: runtime,
        appDatabase: join(runtime, 'app.sqlite3'),
        demoDatabase: join(runtime, 'demo.sqlite3'),
        port: await freePort(),
        healthTimeoutMs: 10_000,
      }),
      /Backend exited before becoming healthy \(code 3,/,
    )
    assert.ok(Date.now() - started < 5_000, 'early backend exit was not detected promptly')
  } finally {
    rmSync(runtime, { recursive: true, force: true })
  }
})

test('a backend spawn error fails promptly without a cleanup error', async () => {
  const runtime = temporaryRuntime()
  try {
    const started = Date.now()
    await assert.rejects(
      startBackend({
        command: join(runtime, 'missing-uv-binary'),
        args: [],
        cwd: runtime,
        appDatabase: join(runtime, 'app.sqlite3'),
        demoDatabase: join(runtime, 'demo.sqlite3'),
        port: await freePort(),
        healthTimeoutMs: 10_000,
      }),
      /Backend failed to spawn:/,
    )
    assert.ok(Date.now() - started < 5_000, 'spawn failure waited for the health timeout')
  } finally {
    rmSync(runtime, { recursive: true, force: true })
  }
})

test('stopProcess kills a TERM-resistant child after the group leader exits', { skip: process.platform === 'win32' }, async () => {
  const runtime = temporaryRuntime()
  const childPidFile = join(runtime, 'child.pid')
  try {
    const childScript = [
      "const { writeFileSync } = require('node:fs')",
      "process.on('SIGTERM', () => {})",
      `writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid))`,
      'setInterval(() => {}, 1000)',
    ].join(';')
    const leaderScript = [
      "const { spawn } = require('node:child_process')",
      `spawn(process.execPath, ['-e', ${JSON.stringify(childScript)}], { stdio: 'ignore' }).unref()`,
    ].join(';')
    const leader = spawn(process.execPath, ['-e', leaderScript], { detached: true, stdio: 'ignore' })
    try {
      const deadline = Date.now() + 5_000
      while (!existsSync(childPidFile) && Date.now() < deadline) await sleep(20)
      assert.ok(existsSync(childPidFile), 'forked child did not start')
      const childPid = Number(readFileSync(childPidFile, 'utf8'))
      await new Promise((done) => (leader.exitCode !== null ? done() : leader.once('exit', done)))
      assert.ok(alive(childPid), 'TERM-resistant child did not outlive its group leader')

      await stopProcess(leader, { graceMs: 300 })
      assert.ok(await waitForExit(childPid), `TERM-resistant child ${childPid} survived cleanup`)
    } finally {
      try {
        process.kill(-leader.pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    }
  } finally {
    rmSync(runtime, { recursive: true, force: true })
  }
})

test('the origin proxy preserves the browser Host header and query string', async () => {
  const runtime = temporaryRuntime()
  const seen = []
  const upstream = createServer((req, res) => {
    seen.push({ host: req.headers.host, url: req.url, demo: req.headers['x-haven-demo'] ?? null })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  })
  await new Promise((done, fail) => {
    upstream.once('error', fail)
    upstream.listen(0, '127.0.0.1', done)
  })
  const upstreamPort = upstream.address().port
  const frontend = join(runtime, 'frontend')
  const resident = join(runtime, 'resident')
  mkdirSync(frontend, { recursive: true })
  mkdirSync(resident, { recursive: true })
  writeFileSync(join(frontend, 'index.html'), '<!doctype html><title>frontend</title>')
  writeFileSync(join(resident, 'index.html'), '<!doctype html><title>resident</title>')
  const origin = await createOriginServer({
    frontendDist: frontend,
    residentDist: resident,
    apiOrigin: `http://127.0.0.1:${upstreamPort}`,
    logPath: join(runtime, 'access.jsonl'),
  })
  try {
    const response = await fetch(`${origin.origin}/api/echo?disaster_id=golden_gate_hurricane`, {
      headers: { 'X-Haven-Demo': '1' },
    })
    assert.equal(response.status, 200)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].host, new URL(origin.origin).host, 'proxy rewrote the browser Host header')
    assert.equal(seen[0].url, '/api/echo?disaster_id=golden_gate_hurricane')
    assert.equal(seen[0].demo, '1', 'proxy dropped the demo mutation header')
    assert.equal(origin.requests.at(-1)?.demo_header, '1', 'origin log missed the demo mutation header')
    await response.text()
  } finally {
    upstream.closeAllConnections?.()
    await origin.close()
    await new Promise((done) => upstream.close(done))
    rmSync(runtime, { recursive: true, force: true })
  }
})
test('one origin redirects /app links with query strings and preserves the browser Host for the API', async () => {
  const runtime = temporaryRuntime()
  const frontend = join(runtime, 'frontend')
  const resident = join(runtime, 'resident')
  mkdirSync(frontend, { recursive: true })
  mkdirSync(resident, { recursive: true })
  writeFileSync(join(frontend, 'index.html'), 'frontend')
  writeFileSync(join(resident, 'index.html'), 'resident')
  const upstream = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ host: req.headers.host }))
  })
  await new Promise((done) => upstream.listen(0, '127.0.0.1', done))
  const server = await createOriginServer({
    frontendDist: frontend,
    residentDist: resident,
    apiOrigin: `http://127.0.0.1:${upstream.address().port}`,
  })
  try {
    for (const [from, to] of [
      ['/resident', '/resident/'],
      ['/resident?resident=family_0062', '/resident/?resident=family_0062'],
      ['/dashboard?tab=logs', '/dashboard/?tab=logs'],
      ['/app/family_0062?x=1&y=2', '/resident/family_0062?x=1&y=2'],
      ['/app', '/resident/'],
    ]) {
      const redirect = await fetch(`${server.origin}${from}`, { redirect: 'manual' })
      assert.equal(redirect.status, 308, from)
      assert.equal(redirect.headers.get('location'), to, from)
      await redirect.text()
    }

    const host = await new Promise((done, fail) => {
      const request = http.request(
        {
          hostname: '127.0.0.1',
          port: server.port,
          path: '/api/demo/session',
          method: 'POST',
          headers: { host: 'demo.example' },
        },
        (response) => {
          let body = ''
          response.setEncoding('utf8')
          response.on('data', (chunk) => (body += chunk))
          response.on('end', () => done(JSON.parse(body).host))
        },
      )
      request.on('error', fail)
      request.end()
    })
    assert.equal(host, 'demo.example')
  } finally {
    upstream.closeAllConnections?.()
    await server.close()
    await new Promise((done) => upstream.close(done))
    rmSync(runtime, { recursive: true, force: true })
  }
})

test('missing static assets return 404 instead of the SPA HTML and route fallbacks stay 200', async () => {
  const runtime = temporaryRuntime()
  const frontend = join(runtime, 'frontend')
  const resident = join(runtime, 'resident')
  mkdirSync(frontend, { recursive: true })
  mkdirSync(resident, { recursive: true })
  writeFileSync(join(frontend, 'index.html'), '<!doctype html><title>frontend</title>')
  writeFileSync(join(resident, 'index.html'), '<!doctype html><title>resident</title>')
  const upstream = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise((done) => upstream.listen(0, '127.0.0.1', done))
  const server = await createOriginServer({
    frontendDist: frontend,
    residentDist: resident,
    apiOrigin: `http://127.0.0.1:${upstream.address().port}`,
  })
  try {
    for (const asset of ['/assets/missing.js', '/missing.css', '/resident/_expo/static/missing.js']) {
      const response = await fetch(`${server.origin}${asset}`)
      assert.equal(response.status, 404, asset)
      assert.match(response.headers.get('content-type') || '', /^text\/plain/, asset)
      await response.text()
    }
    for (const [route, expected] of [
      ['/', 'frontend'],
      ['/dashboard/families/family_0001', 'frontend'],
      ['/resident/', 'resident'],
      ['/resident/check', 'resident'],
    ]) {
      const response = await fetch(`${server.origin}${route}`)
      assert.equal(response.status, 200, route)
      assert.match(response.headers.get('content-type') || '', /^text\/html/, route)
      assert.match(await response.text(), new RegExp(expected), route)
    }
  } finally {
    upstream.closeAllConnections?.()
    await server.close()
    await new Promise((done) => upstream.close(done))
    rmSync(runtime, { recursive: true, force: true })
  }
})

test('a missing resident index is a handled 500 rather than a null dereference', async () => {
  const runtime = temporaryRuntime()
  const frontend = join(runtime, 'frontend')
  const resident = join(runtime, 'resident')
  mkdirSync(frontend, { recursive: true })
  mkdirSync(resident, { recursive: true })
  writeFileSync(join(frontend, 'index.html'), '<!doctype html><title>frontend</title>')
  const upstream = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise((done) => upstream.listen(0, '127.0.0.1', done))
  const server = await createOriginServer({
    frontendDist: frontend,
    residentDist: resident,
    apiOrigin: `http://127.0.0.1:${upstream.address().port}`,
  })
  try {
    const response = await fetch(`${server.origin}/resident/`)
    assert.equal(response.status, 500)
    await response.text()
    const health = await fetch(`${server.origin}/api/ping`)
    assert.equal(health.status, 200)
    await health.text()
  } finally {
    upstream.closeAllConnections?.()
    await server.close()
    await new Promise((done) => upstream.close(done))
    rmSync(runtime, { recursive: true, force: true })
  }
})

test('backend output is capped while retaining the tail in failure diagnostics', async () => {
  const runtime = temporaryRuntime()
  try {
    const script = `process.stdout.write('x'.repeat(200000)); process.stderr.write('FINAL-MARKER'); setTimeout(() => {}, 1000)`
    await assert.rejects(
      startBackend({
        command: process.execPath,
        args: ['-e', script],
        cwd: runtime,
        appDatabase: join(runtime, 'app.sqlite3'),
        demoDatabase: join(runtime, 'demo.sqlite3'),
        port: await freePort(),
        healthTimeoutMs: 500,
      }),
      (error) => {
        assert.match(error.message, /FINAL-MARKER/)
        assert.match(error.message, /earlier output truncated/)
        assert.ok(error.message.length < 90_000, `diagnostic grew to ${error.message.length} chars`)
        return true
      },
    )
  } finally {
    rmSync(runtime, { recursive: true, force: true })
  }
})

test('startBackend retries an automatically chosen port on EADDRINUSE', { skip: process.platform === 'win32' }, async () => {
  const runtime = temporaryRuntime()
  const marker = join(runtime, 'attempts')
  const wrapper = join(runtime, 'fake-backend.mjs')
  try {
    const script = `#!${process.execPath}
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import http, { createServer } from 'node:http'
const params = process.argv.slice(2)
const port = Number(params[params.indexOf('--port') + 1])
const attempts = existsSync(${JSON.stringify(marker)}) ? Number(readFileSync(${JSON.stringify(marker)}, 'utf8')) : 0
writeFileSync(${JSON.stringify(marker)}, String(attempts + 1))
if (attempts === 0) {
  console.error('Error: listen EADDRINUSE: address already in use 127.0.0.1')
  process.exit(1)
}
createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end('{"status":"ok"}')
}).listen(port, '127.0.0.1')
`
    writeFileSync(wrapper, script, { mode: 0o755 })
    chmodSync(wrapper, 0o755)
    const backend = await startBackend({
      command: wrapper,
      cwd: runtime,
      appDatabase: join(runtime, 'app.sqlite3'),
      demoDatabase: join(runtime, 'demo.sqlite3'),
      healthTimeoutMs: 10_000,
    })
    await backend.stop()
    assert.equal(Number(readFileSync(marker, 'utf8')), 2, 'backend did not retry after the bind conflict')
  } finally {
    rmSync(runtime, { recursive: true, force: true })
  }
})
