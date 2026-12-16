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
  if (process.env.CHROME_PATH) {
    if (!existsSync(process.env.CHROME_PATH)) {
      throw new Error(`CHROME_PATH does not exist: ${process.env.CHROME_PATH}`)
    }
    return process.env.CHROME_PATH
  }
  const home = process.env.HOME || process.env.USERPROFILE || ''
  const localAppData = process.env.LOCALAPPDATA || (home ? join(home, 'AppData/Local') : '')
  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    home ? join(home, 'Library/Caches/ms-playwright') : '',
    home ? join(home, '.cache/ms-playwright') : '',
    localAppData ? join(localAppData, 'ms-playwright') : '',
  ].filter(Boolean)
  const candidates = []
  for (const cache of cacheRoots) {
    try {
      for (const dir of readdirSync(cache)) {
        const root = join(cache, dir)
        if (dir.startsWith('chromium_headless_shell-')) {
          candidates.push(
            join(root, 'chrome-headless-shell-mac-arm64/chrome-headless-shell'),
            join(root, 'chrome-headless-shell-mac-x64/chrome-headless-shell'),
            join(root, 'chrome-headless-shell-linux64/chrome-headless-shell'),
            join(root, 'chrome-headless-shell-win64/chrome-headless-shell.exe'),
          )
        }
        if (dir.startsWith('chromium-')) {
          candidates.push(
            join(root, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
            join(root, 'chrome-linux/chrome'),
            join(root, 'chrome-linux64/chrome'),
            join(root, 'chrome-win/chrome.exe'),
            join(root, 'chrome-win64/chrome.exe'),
          )
        }
      }
    } catch {
      /* fall through to installed browsers */
    }
  }
  candidates.push(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/opt/google/chrome/chrome',
  )
  if (process.env.ProgramFiles) {
    candidates.push(
      join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
      join(process.env.ProgramFiles, 'Chromium/Application/chrome.exe'),
    )
  }
  if (process.env['ProgramFiles(x86)']) {
    candidates.push(
      join(process.env['ProgramFiles(x86)'], 'Google/Chrome/Application/chrome.exe'),
      join(process.env['ProgramFiles(x86)'], 'Chromium/Application/chrome.exe'),
    )
  }
  if (localAppData) {
    candidates.push(
      join(localAppData, 'Google/Chrome/Application/chrome.exe'),
      join(localAppData, 'Chromium/Application/chrome.exe'),
    )
  }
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

  off(method, listener) {
    const listeners = this.listeners.get(method)
    if (!listeners) return
    const index = listeners.indexOf(listener)
    if (index !== -1) listeners.splice(index, 1)
    if (listeners.length === 0) this.listeners.delete(method)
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

  async navigateAndWait(action, label, timeoutMs = 45_000) {
    let settled = false
    let frameNavigated = false
    let loaded = false
    let finish = () => {}
    let timer
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      this.session.off('Page.frameNavigated', onFrameNavigated)
      this.session.off('Page.loadEventFired', onLoad)
    }
    const complete = (error) => {
      if (settled) return
      settled = true
      cleanup()
      finish(error || null)
    }
    const onFrameNavigated = (params) => {
      if (params.frame?.parentId) return
      frameNavigated = true
      if (loaded) complete()
    }
    const onLoad = () => {
      if (frameNavigated) complete()
    }
    const navigation = new Promise((resolve, reject) => {
      finish = (error) => (error ? reject(error) : resolve())
      this.session.on('Page.frameNavigated', onFrameNavigated)
      this.session.on('Page.loadEventFired', onLoad)
      timer = setTimeout(() => complete(new Error(`Timed out waiting for ${label}`)), timeoutMs)
    })
    // The action below can fail before navigation completes; keep the pending promise quiet then.
    navigation.catch(() => {})
    try {
      const result = await action()
      if (result && result.errorText) throw new Error(`Navigation to ${label} failed: ${result.errorText}`)
    } catch (error) {
      complete(error instanceof Error ? error : new Error(String(error)))
      await navigation.catch(() => {})
      throw error
    }
    await navigation
    await this.waitFor('document.readyState === "complete"', { label: `load ${label}`, timeoutMs: 10_000 })
  }

  async goto(url) {
    await this.navigateAndWait(() => this.session.send('Page.navigate', { url }), `load ${url}`)
  }

  async reload() {
    await this.navigateAndWait(() => this.session.send('Page.reload', { ignoreCache: true }), 'reload')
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

export async function launchBrowser({ executable = findChrome(), args = [], timeoutMs = 15_000 } = {}) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'haven-smoke-chrome-'))
  let proc = null
  let session = null
  const cleanup = () => {
    try {
      session?.close()
    } catch {
      /* ignore */
    }
    try {
      if (proc && proc.exitCode === null) proc.kill('SIGKILL')
    } catch {
      /* ignore */
    }
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      /* best effort */
    }
  }
  try {
    proc = spawn(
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
    let spawnError = null
    let exited = false
    proc.on('error', (error) => {
      spawnError = error
    })
    proc.on('exit', () => {
      exited = true
    })
    proc.stderr?.on('data', (chunk) => {
      stderr += chunk
      if (stderr.length > 8000) stderr = stderr.slice(-8000)
    })
    proc.stderr?.on('error', () => {})
    const portFile = join(userDataDir, 'DevToolsActivePort')
    const deadline = Date.now() + timeoutMs
    let port = null
    while (!port) {
      if (spawnError) throw new Error(`Chrome failed to spawn: ${spawnError.message}${stderr ? ` ${stderr}` : ''}`)
      if (exited) throw new Error(`Chrome exited before exposing a debugging port. ${stderr}`)
      if (existsSync(portFile)) {
        try {
          const [candidate] = readFileSync(portFile, 'utf8').split('\n')
          if (candidate && /^\d+$/.test(candidate.trim())) port = candidate.trim()
        } catch {
          /* the file may still be flushing */
        }
      }
      if (port) break
      if (Date.now() > deadline) throw new Error(`Chrome did not expose a debugging port. ${stderr}`)
      await sleep(100)
    }
    let targets = []
    for (let i = 0; i < 50; i += 1) {
      if (spawnError) throw new Error(`Chrome failed to spawn: ${spawnError.message}`)
      if (exited) throw new Error(`Chrome exited before exposing a page target. ${stderr}`)
      try {
        targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
        if (targets.some((target) => target.type === 'page')) break
      } catch {
        /* starting */
      }
      await sleep(100)
    }
    const target = targets.find((item) => item.type === 'page')
    if (!target) throw new Error(`Chrome exposed no page target. ${stderr}`)
    session = await CdpSession.connect(target.webSocketDebuggerUrl)
    const page = new BrowserPage(proc, session, userDataDir)
    await page.init()
    return page
  } catch (error) {
    cleanup()
    throw error
  }
}
