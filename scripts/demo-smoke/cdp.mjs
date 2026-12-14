// Minimal Chrome DevTools Protocol driver for the demo smoke test.
//
// No npm dependency: it launches the Playwright-cached headless Chromium (or CHROME_PATH), then
// speaks CDP over the built-in WebSocket. Cross-document work is done by evaluating JavaScript in
// the top document and reaching into same-origin iframes, which is exactly the production shape
// (dashboard and resident builds share one origin).
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const home = process.env.HOME || ''
  const cache = `${home}/Library/Caches/ms-playwright`
  const candidates = []
  try {
    for (const dir of readdirSync(cache)) {
      if (dir.startsWith('chromium_headless_shell-')) {
        candidates.push(`${cache}/${dir}/chrome-headless-shell-mac-arm64/chrome-headless-shell`)
        candidates.push(`${cache}/${dir}/chrome-headless-shell-mac-x64/chrome-headless-shell`)
        candidates.push(`${cache}/${dir}/chrome-headless-shell-linux64/chrome-headless-shell`)
      }
      if (dir.startsWith('chromium-')) {
        candidates.push(`${cache}/${dir}/chrome-mac/Chromium.app/Contents/MacOS/Chromium`)
        candidates.push(`${cache}/${dir}/chrome-linux/chrome`)
      }
    }
  } catch {
    /* fall through to installed browsers */
  }
  candidates.push(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  )
  const found = candidates.find((path) => path && existsSync(path))
  if (!found) throw new Error('No Chrome executable found. Set CHROME_PATH to a headless-capable browser.')
  return found
}

class CdpSession {
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.id) {
        const pending = this.pending.get(message.id)
        if (!pending) return
        this.pending.delete(message.id)
        if (message.error) pending.reject(new Error(`${message.error.message} (${message.error.code})`))
        else pending.resolve(message.result)
        return
      }
      for (const listener of this.listeners.get(message.method) || []) listener(message.params)
    })
    socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) pending.reject(new Error('CDP socket closed'))
      this.pending.clear()
    })
  }

  static async connect(url) {
    const socket = new WebSocket(url)
    await new Promise((done, fail) => {
      socket.addEventListener('open', done, { once: true })
      socket.addEventListener('error', () => fail(new Error(`Could not connect to ${url}`)), { once: true })
    })
    return new CdpSession(socket)
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, [])
    this.listeners.get(method).push(listener)
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        reject(new Error(`CDP ${method} timed out`))
      }, 20_000)
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  close() {
    try {
      this.socket.close()
    } catch {
      /* ignore */
    }
  }
}

export class BrowserPage {
  constructor(proc, session, userDataDir) {
    this.proc = proc
    this.session = session
    this.userDataDir = userDataDir
    this.exceptions = []
    this.consoleErrors = []
    session.on('Runtime.exceptionThrown', (params) => {
      this.exceptions.push(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'exception')
    })
    session.on('Runtime.consoleAPICalled', (params) => {
      if (params.type !== 'error') return
      const text = params.args
        .map((arg) => arg.value ?? arg.description ?? arg.unserializableValue ?? arg.type)
        .join(' ')
      this.consoleErrors.push(text)
    })
    session.on('Log.entryAdded', (params) => {
      if (params.entry.level === 'error') this.consoleErrors.push(params.entry.text)
    })
  }

  async init() {
    await this.session.send('Page.enable')
    await this.session.send('Runtime.enable')
    await this.session.send('Log.enable')
  }

  async evaluate(expression) {
    const result = await this.session.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    })
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails
      throw new Error(detail.exception?.description || detail.text || 'Evaluation failed')
    }
    return result.result?.value
  }

  async goto(url) {
    await this.session.send('Page.navigate', { url })
    await this.waitFor('document.readyState === "complete"', { label: `load ${url}`, timeoutMs: 45_000 })
  }

  async reload() {
    await this.session.send('Page.reload', { ignoreCache: true })
    await sleep(150)
    await this.waitFor('document.readyState === "complete"', { label: 'reload', timeoutMs: 45_000 })
  }

  async waitFor(expression, { label = expression, timeoutMs = 20_000, intervalMs = 150 } = {}) {
    const deadline = Date.now() + timeoutMs
    let lastError = null
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(expression)) return true
      } catch (error) {
        // Navigating documents briefly destroy the execution context; retry until the deadline.
        lastError = error
      }
      await sleep(intervalMs)
    }
    throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`)
  }

  async text() {
    return (await this.evaluate('document.body ? document.body.innerText : ""')) || ''
  }

  /**
   * Click the first button/link/tab whose accessible name matches. `aria-label` wins over visible
   * text, and `within` scopes the search (for example to an open dialog).
   */
  async clickName(name, { frame = null, within = null, timeoutMs = 15_000 } = {}) {
    const frameStart = frame ? `const root = document.querySelector(${JSON.stringify(frame)})?.contentDocument; if (!root) return false;` : 'const root = document;'
    const expression = `(() => {
      ${frameStart}
      const scope = ${JSON.stringify(within)} ? root.querySelector(${JSON.stringify(within)}) : root;
      if (!scope) return false;
      const wanted = ${JSON.stringify(name)}.toLowerCase().replace(/\\s+/g, ' ').trim();
      const nodes = Array.from(scope.querySelectorAll('button, a, [role="button"], [role="tab"], [role="link"], [role="menuitem"]'))
        .filter((el) => !el.disabled && !el.getAttribute('aria-disabled'));
      const label = (el) => (el.getAttribute('aria-label') || el.innerText || el.textContent || '').toLowerCase().replace(/\\s+/g, ' ').trim();
      const node = nodes.find((el) => label(el) === wanted) || nodes.find((el) => label(el).includes(wanted));
      if (!node) return false;
      node.scrollIntoView({ block: 'center' });
      node.click();
      return true;
    })()`
    await this.waitFor(expression, { label: `click accessible name "${name}"${within ? ` inside ${within}` : ''}`, timeoutMs })
  }

  /** Backwards-compatible alias for smoke text clicks; accessible names are preferred. */
  async clickText(text, { frame = null, timeoutMs = 15_000 } = {}) {
    return this.clickName(text, { frame, timeoutMs })
  }

  async screenshot(path) {
    const { data } = await this.session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, Buffer.from(data, 'base64'))
    return path
  }

  async frameText(frame) {
    return (
      (await this.evaluate(
        `(() => { const frame = document.querySelector(${JSON.stringify(frame)}); return frame?.contentDocument?.body?.innerText || ''; })()`,
      )) || ''
    )
  }

  async frameReady(frame) {
    return this.evaluate(
      `(() => {
        const frame = document.querySelector(${JSON.stringify(frame)});
        const doc = frame?.contentDocument;
        return !!doc && doc.readyState === 'complete' && !!doc.body && doc.body.innerText.trim().length > 0;
      })()`,
    )
  }

  async close() {
    this.session.close()
    try {
      this.proc.kill('SIGTERM')
    } catch {
      /* ignore */
    }
    await sleep(200)
    try {
      if (this.proc.exitCode === null) this.proc.kill('SIGKILL')
    } catch {
      /* ignore */
    }
    try {
      rmSync(this.userDataDir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      /* best effort */
    }
  }
}

export async function launchBrowser({ executable = findChrome(), args = [] } = {}) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'haven-smoke-chrome-'))
  const proc = spawn(
    executable,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--disable-sync',
      '--disable-extensions',
      '--mute-audio',
      '--window-size=1440,1000',
      'about:blank',
      ...args,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  let stderr = ''
  proc.stderr?.on('data', (chunk) => {
    stderr += chunk
    if (stderr.length > 8000) stderr = stderr.slice(-8000)
  })
  const portFile = join(userDataDir, 'DevToolsActivePort')
  const deadline = Date.now() + 15_000
  while (!existsSync(portFile)) {
    if (Date.now() > deadline) {
      proc.kill('SIGKILL')
      throw new Error(`Chrome did not expose a debugging port. ${stderr}`)
    }
    await sleep(100)
  }
  const [port] = readFileSync(portFile, 'utf8').split('\n')
  let targets = []
  for (let i = 0; i < 50; i += 1) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      if (targets.some((target) => target.type === 'page')) break
    } catch {
      /* starting */
    }
    await sleep(100)
  }
  const target = targets.find((item) => item.type === 'page')
  if (!target) {
    proc.kill('SIGKILL')
    throw new Error('Chrome exposed no page target')
  }
  const session = await CdpSession.connect(target.webSocketDebuggerUrl)
  const page = new BrowserPage(proc, session, userDataDir)
  await page.init()
  return page
}
