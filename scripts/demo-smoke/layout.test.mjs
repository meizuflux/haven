// Focused tests for the standalone layout audit. No server is started: the geometry rules run against
// synthetic about:blank documents and same-origin srcdoc frames using the same CDP page driver.
//
// Run with: node --test scripts/demo-smoke/layout.test.mjs
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { findChrome, launchBrowser } from './cdp.mjs'
import { auditLayout, loopbackOrigin, pngSize, waitForSettled } from './layout.mjs'

const GOOD_FRAME = `<style>html,body{margin:0;font:14px/1.4 sans-serif}div{padding:12px}h2{font-size:20px;margin:0 0 8px}button{padding:8px 12px;font:inherit}</style>
<div><h2>Frame heading</h2><p>Frame copy stays inside its box.</p><button type="button">Frame action</button></div>`

const BROKEN_FRAME = `<style>html,body{margin:0;font:14px/1.4 sans-serif}div{padding:12px}h2{margin:0;white-space:nowrap;width:400px}</style>
<div style="width:120px;overflow:hidden"><h2>A frame heading wider than its box</h2></div>`

const escapeAttribute = (value) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const GOOD_HTML = `<!doctype html><html><body>
<style>
  html, body { margin: 0; font: 16px/1.4 sans-serif; background: #fff; color: #111; }
  .app { position: fixed; inset: 0; overflow: auto; }
  main { padding: 24px; }
  h1 { font-size: 28px; margin: 0 0 12px; }
  p { margin: 0 0 12px; max-width: 420px; }
  .row { display: flex; gap: 12px; align-items: center; margin: 12px 0; }
  button, a.btn { padding: 10px 14px; border: 1px solid #333; background: #eee; color: #111; text-decoration: none; font: inherit; }
  .scroll { width: 220px; max-width: 100%; overflow: auto; border: 1px solid #ccc; margin: 12px 0; }
  .scroll p { width: 600px; max-width: none; margin: 0; white-space: nowrap; }
  iframe { display: block; width: 420px; height: 170px; border: 1px solid #ccc; margin-top: 8px; }
</style>
<div class="app"><main>
  <h1>Good layout</h1>
  <p>A readable paragraph that stays inside its column.</p>
  <div class="row"><a class="btn" href="#ok">Continue</a><button type="button">Save</button></div>
  <div class="scroll"><p>Wide but intentionally horizontally scrollable content.</p></div>
  <iframe title="Good frame" srcdoc="${escapeAttribute(GOOD_FRAME)}"></iframe>
</main></div>
</body></html>`

const BROKEN_HTML = `<!doctype html><html><body>
<style>
  html, body { margin: 0; font: 16px/1.4 sans-serif; background: #fff; color: #111; }
  main { padding: 20px; }
  h1 { font-size: 28px; margin: 0 0 16px; }
  .wide { width: 1200px; height: 4px; background: #ccc; }
  .row { display: flex; gap: 0; margin: 20px 0; }
  .row button { padding: 10px 18px; border: 1px solid #333; background: #eee; font: inherit; position: relative; }
  .row button + button { margin-left: -60px; }
  .clip { width: 150px; overflow: hidden; border: 1px solid #ccc; }
  .clip p { width: 500px; margin: 0; white-space: nowrap; }
  iframe { display: block; width: 420px; height: 160px; border: 1px solid #ccc; margin-top: 12px; }
</style>
<main>
  <h1>Broken layout</h1>
  <div class="wide"></div>
  <div class="row"><button type="button">Alpha</button><button type="button">Beta</button></div>
  <div class="clip"><p>Clipped copy runs well past its box.</p></div>
  <iframe title="Broken frame" srcdoc="${escapeAttribute(BROKEN_FRAME)}"></iframe>
  <iframe title="Hidden frame" style="display: none" srcdoc="${escapeAttribute('<div style="width:2000px">Hidden overflow</div>')}"></iframe>
</main>
</body></html>`

// A scrollport nested inside an overflow:hidden panel: the panel must not be reported as clipping
// the item on either axis, and the hidden part must not overlap the adjacent control.
const HIDDEN_SCROLL_FRAME = `<style>
  html, body { margin: 0; font: 14px/1.4 sans-serif; }
  h2 { font-size: 18px; margin: 0 0 8px; }
  .row { display: flex; gap: 8px; align-items: flex-start; }
  .panel { width: 220px; height: 140px; overflow: hidden; border: 1px solid #333; }
  .scroller { width: 260px; height: 180px; overflow: auto; }
  .grid { width: 420px; height: 320px; }
  .copy { width: 360px; height: 200px; margin: 0; background: #eee; }
  button { padding: 8px 12px; font: inherit; }
</style>
<h2>Hidden scroll panel</h2>
<div class="row">
  <div class="panel"><div class="scroller"><div class="grid"><p class="copy">Scrollable copy stays reachable in both directions.</p></div></div></div>
  <button type="button">Adjacent action</button>
</div>`

const HIDDEN_SCROLL_HTML = `<!doctype html><html><body>
<style>
  html, body { margin: 0; font: 16px/1.4 sans-serif; background: #fff; color: #111; }
  h1 { font-size: 24px; margin: 12px; }
  iframe { display: block; width: 520px; height: 320px; border: 1px solid #ccc; margin: 0 12px 12px; }
</style>
<h1>Hidden scroll panel regression</h1>
<iframe title="Hidden scroll frame" srcdoc="${escapeAttribute(HIDDEN_SCROLL_FRAME)}"></iframe>
</body></html>`

let page = null
let chromeSkip = false
try {
  findChrome()
} catch {
  chromeSkip = 'Chrome executable not found; set CHROME_PATH to run browser layout tests'
}

before(async () => {
  if (chromeSkip) return
  page = await launchBrowser()
  await page.session.send('Emulation.setDeviceMetricsOverride', {
    width: 800,
    height: 600,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await page.waitFor('innerWidth === 800 && innerHeight === 600', { label: 'test viewport' })
})

after(async () => {
  if (page) await page.close()
})

async function loadHtml(html) {
  await page.goto('about:blank')
  await page.evaluate(`document.body.innerHTML = ${JSON.stringify(html)}`)
  await page.waitFor('document.body && document.body.innerText.length > 20', { label: 'synthetic document' })
  await waitForSettled(page)
}

async function waitForFrame(title, expected) {
  await page.waitFor(`(() => {
    const doc = document.querySelector(${JSON.stringify(`iframe[title=${JSON.stringify(title)}]`)})?.contentDocument;
    return !!doc && doc.readyState === 'complete' && !!doc.body && (doc.body.innerText || '').includes(${JSON.stringify(expected)});
  })()`, { label: `frame ${title}`, timeoutMs: 5_000 })
  await waitForSettled(page)
}

test('accepts a bare loopback http origin and rejects anything external or ambiguous', () => {
  assert.equal(loopbackOrigin('http://127.0.0.1:8123'), 'http://127.0.0.1:8123')
  assert.equal(loopbackOrigin('http://localhost:3000/'), 'http://localhost:3000')
  assert.equal(loopbackOrigin('http://[::1]:9000'), 'http://[::1]:9000')

  for (const bad of [
    'https://127.0.0.1:8123',
    'http://example.com:8123',
    'http://127.0.0.1:8123/demo/operator',
    'http://127.0.0.1:8123/?q=1',
    'http://user:pass@127.0.0.1:8123',
    'http://127.0.0.1',
    'file:///tmp/index.html',
    'not a url',
  ]) {
    assert.throws(() => loopbackOrigin(bad), undefined, `expected ${bad} to be rejected`)
  }
})

test('reads screenshot dimensions from the PNG header', () => {
  const png = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png)
  png.writeUInt32BE(390, 16)
  png.writeUInt32BE(844, 20)
  assert.deepEqual(pngSize(png), { width: 390, height: 844 })
  assert.throws(() => pngSize(Buffer.from('not a png')), /not a PNG/)
})

test('a well-formed shell and same-origin srcdoc frame report no geometry issues', { skip: chromeSkip }, async () => {
  await loadHtml(GOOD_HTML)
  await waitForFrame('Good frame', 'Frame heading')
  const audit = await auditLayout(page)

  assert.deepEqual(audit.issues, [], `unexpected layout issues:\n${audit.issues.map((issue) => `${issue.scope}: ${issue.message}`).join('\n')}`)
  const shell = audit.scopes.find((scope) => scope.name === 'page')
  const frame = audit.scopes.find((scope) => scope.name === 'frame "Good frame"')
  assert.ok(shell, 'the shell document was not audited')
  assert.ok(frame, 'the visible srcdoc frame was not audited')
  assert.ok(shell.stats.headings >= 1)
  assert.ok(shell.stats.controls >= 2)
  assert.ok(frame.stats.headings >= 1)
  assert.ok(frame.stats.controls >= 1)
})

test('broken layouts report document overflow, clipping and control overlap; hidden frames stay out', { skip: chromeSkip }, async () => {
  await loadHtml(BROKEN_HTML)
  await waitForFrame('Broken frame', 'A frame heading')
  const audit = await auditLayout(page)

  const inShell = audit.issues.filter((issue) => issue.scope === 'page')
  assert.ok(inShell.some((issue) => issue.kind === 'overflow'), 'horizontal document overflow was not reported')
  assert.ok(inShell.some((issue) => issue.kind === 'clip'), 'clipping by an overflow:hidden ancestor was not reported')
  assert.ok(inShell.some((issue) => issue.kind === 'overlap'), 'overlapping unrelated controls were not reported')
  assert.ok(
    audit.issues.some((issue) => issue.scope === 'frame "Broken frame"' && issue.kind === 'clip'),
    'clipping inside the visible frame was not reported',
  )
  assert.ok(
    !audit.issues.some((issue) => issue.scope.includes('Hidden frame')),
    'a display:none frame must not be audited',
  )
  assert.ok(
    !audit.scopes.some((scope) => scope.name.includes('Hidden frame')),
    'a display:none frame must not contribute a scope',
  )
})

test('a scrollport inside an overflow:hidden panel is not clipped or overlapping its neighbour', { skip: chromeSkip }, async () => {
  await loadHtml(HIDDEN_SCROLL_HTML)
  await waitForFrame('Hidden scroll frame', 'Scrollable copy')
  const audit = await auditLayout(page)

  const frameIssues = audit.issues.filter((issue) => issue.scope === 'frame "Hidden scroll frame"')
  assert.deepEqual(
    frameIssues,
    [],
    `unexpected layout issues:\n${frameIssues.map((issue) => `${issue.kind}: ${issue.message}`).join('\n')}`,
  )
})
