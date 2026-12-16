#!/usr/bin/env node
// Standalone responsive-layout smoke test for the public Haven demo.
//
// It drives an already-running local origin; it does not build, serve, seed or mutate a scenario.
// All 16 combinations of four viewports and four read-only screens are visited, each screenshot is
// kept in .runtime/layout (git-ignored), and the process exits nonzero when content, frame labels,
// viewport sizing or visible geometry is wrong.
//
//   node scripts/demo-smoke/layout.mjs --origin http://127.0.0.1:4173
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { launchBrowser } from './cdp.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
export const RUNTIME_DIR = join(REPO, '.runtime/layout')

export const VIEWPORTS = Object.freeze([
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
])

export const SCENARIOS = Object.freeze(['landing', 'operator', 'preview', 'resident'])

export const OPERATOR_TITLE = 'Haven operator dashboard'
export const RESIDENT_TITLE = 'Haven resident app at phone width'
const OPERATOR_FRAME = `iframe[title=${JSON.stringify(OPERATOR_TITLE)}]`
const RESIDENT_FRAME = `iframe[title=${JSON.stringify(RESIDENT_TITLE)}]`

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** Accept only a bare http origin on a loopback address. */
export function loopbackOrigin(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error(`--origin is not a URL: ${value}`)
  }
  if (url.protocol !== 'http:') throw new Error(`--origin must use http:// on loopback: ${value}`)
  if (url.username || url.password) throw new Error(`--origin must not include credentials: ${value}`)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error(`--origin must be a loopback address (127.0.0.1, localhost or [::1]): ${value}`)
  }
  if (!url.port) throw new Error(`--origin must include an explicit port: ${value}`)
  if (url.pathname !== '/' || url.search || url.hash) throw new Error(`--origin must not include a path, query or fragment: ${value}`)
  return url.origin
}

/** Read the pixel dimensions from a PNG header (avoids trusting the requested emulation). */
export function pngSize(buffer) {
  const png = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || [])
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (png.length < 24 || signature.some((byte, index) => png[index] !== byte)) {
    throw new Error('screenshot is not a PNG file')
  }
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

export function describeIssues(issues, limit = 12) {
  const lines = issues.slice(0, limit).map((issue) => `${issue.scope}: ${issue.message}`)
  if (issues.length > limit) lines.push(`… and ${issues.length - limit} more issue(s)`)
  return lines.join('\n')
}

// The page-side visibility helper reused by the node-side waits below.
const VISIBLE_FN = `(el) => {
  if (!el || !el.isConnected) return false;
  const style = el.ownerDocument.defaultView.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  return style.display !== 'none' && style.visibility === 'visible' &&
    Number(style.opacity) > 0 && rect.width > 0.5 && rect.height > 0.5;
}`

function docExpression(title) {
  return `document.querySelector(${JSON.stringify(`iframe[title=${JSON.stringify(title)}]`)})?.contentDocument`
}

function visibleExpression(docExpr, selector) {
  return `(() => {
    const doc = ${docExpr};
    if (!doc || !doc.documentElement) return false;
    const el = doc.querySelector(${JSON.stringify(selector)});
    return !!el && (${VISIBLE_FN})(el);
  })()`
}

/** A page-side audit. Kept as a standalone function so tests can run the same code. */
function pageLayoutAudit() {
  const ROUNDING = 2
  const CLIP_SLOP = 4
  const MIN_OVERLAP_PX = 4
  const MIN_OVERLAP_RATIO = 0.2
  const MAX_PER_SCOPE_KIND = 6
  const MAX_ISSUES = 80

  const issues = []
  const scopeCounts = new Map()
  const seenDocs = new Set()
  const normalise = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

  const push = (scope, kind, message, detail = {}) => {
    const key = `${scope}|${kind}`
    const count = scopeCounts.get(key) ?? 0
    scopeCounts.set(key, count + 1)
    if (issues.length >= MAX_ISSUES || count >= MAX_PER_SCOPE_KIND) return
    issues.push({ scope, kind, message, detail })
  }

  const styleOf = (el) => el.ownerDocument.defaultView.getComputedStyle(el)
  const rectOf = (el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
  }

  const visible = (el) => {
    if (!el || !el.isConnected) return false
    const style = styleOf(el)
    if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false
    if (el.checkVisibility) {
      try {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) return false
      } catch {
        /* older Chromium: the explicit style and rect checks stand on their own */
      }
    }
    const r = el.getBoundingClientRect()
    return r.width > 0.5 && r.height > 0.5
  }

  // Decorative, hidden and non-textual media are deliberately out of scope.
  const noisy = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const tag = node.tagName.toLowerCase()
      if (['svg', 'canvas', 'img', 'video', 'script', 'style', 'template', 'noscript'].includes(tag)) return true
      if (node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true') return true
      if (node.getAttribute('role') === 'img') return true
      const classes = typeof node.className === 'string' ? node.className : ''
      if (/(^|\s)(leaflet[\w-]*|sr-only|visually-hidden)(\s|$)/.test(classes)) return true
      const style = styleOf(node)
      if (style.clip !== 'auto' || style.clipPath !== 'none') return true
    }
    return false
  }

  const selectorOf = (el) => {
    const parts = []
    let node = el
    for (let depth = 0; depth < 3 && node && node.nodeType === 1; depth += 1) {
      const tag = node.tagName.toLowerCase()
      if (node.id) {
        parts.unshift(`${tag}#${node.id}`)
        break
      }
      const classes = (typeof node.className === 'string' ? node.className : '')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((name) => `.${name.replace(/[^\w-]/g, '\\$&')}`)
        .join('')
      parts.unshift(`${tag}${classes}`)
      node = node.parentElement
    }
    return parts.join(' > ')
  }

  const labelOf = (el) => {
    const tag = el.tagName.toLowerCase()
    const own = el.getAttribute('aria-label') || el.getAttribute('title') || (tag === 'input' ? el.value : '')
    return normalise(own || el.innerText || el.textContent || '').slice(0, 90)
  }

  const isHeading = (el) => /^h[1-6]$/.test(el.tagName.toLowerCase()) || el.getAttribute('role') === 'heading'
  const isControl = (el) => el.matches(
    'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="switch"], [role="menuitem"]',
  )
  const isBlock = (el) => /^(block|flex|grid|list-item|table-cell|flow-root)$/.test(styleOf(el).display)

  const auditScope = (doc, name) => {
    const win = doc.defaultView
    const root = doc.documentElement
    if (!win || !root) return null

    const viewWidth = root.clientWidth || win.innerWidth
    const viewHeight = root.clientHeight || win.innerHeight
    const scrollWidth = Math.max(root.scrollWidth || 0, doc.body?.scrollWidth || 0)
    const overflowX = scrollWidth - viewWidth
    if (overflowX > ROUNDING) {
      push(name, 'overflow', `horizontal document overflow: ${scrollWidth}px of content in a ${viewWidth}px viewport`, {
        overflow: overflowX,
        scrollWidth,
        viewWidth,
      })
    }

    const items = []
    const itemSet = new Set()
    const addItem = (el, kind) => {
      if (!el || itemSet.has(el) || !visible(el) || noisy(el)) return
      const r = rectOf(el)
      if (r.width < 1 || r.height < 1) return
      itemSet.add(el)
      items.push({ el, kind, label: labelOf(el), rect: r, selector: selectorOf(el) })
    }

    for (const el of doc.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="switch"], [role="menuitem"]')) {
      addItem(el, 'control')
    }
    for (const el of doc.querySelectorAll('h1, h2, h3, h4, h5, h6, p, li, dt, dd, td, th, label, legend, figcaption, [role="heading"], [role="paragraph"]')) {
      addItem(el, isHeading(el) ? 'heading' : 'text')
    }
    if (doc.body) {
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (normalise(node.nodeValue).length < 2) continue
        const parent = node.parentElement
        if (!parent || ['script', 'style', 'template', 'noscript', 'option'].includes(parent.tagName.toLowerCase())) continue
        addItem(parent, isHeading(parent) ? 'heading' : 'text')
      }
    }

    // Nested controls and text wrappers with exactly the same copy are noise; inner controls stay.
    const kept = items.filter((item) => {
      if (!item.el.parentElement) return true
      for (let node = item.el.parentElement; node && node !== doc.body; node = node.parentElement) {
        if (!itemSet.has(node)) continue
        if (item.kind !== 'control' && isControl(node)) return false
        if (item.kind !== 'control' && !isControl(node)) {
          if (normalise(node.innerText) === normalise(item.el.innerText)) return false
        }
      }
      return true
    })

    const inHorizontalScroller = (el) => {
      for (let node = el.parentElement; node && node !== doc.body; node = node.parentElement) {
        const style = styleOf(node)
        if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && node.scrollWidth > node.clientWidth + 1) return true
      }
      return false
    }

    for (const item of kept) {
      const { rect } = item
      if (overflowX <= ROUNDING && !inHorizontalScroller(item.el)) {
        if (rect.left < -CLIP_SLOP || rect.right > viewWidth + CLIP_SLOP) {
          push(name, 'viewport-clip', `${item.kind} "${item.label}" is clipped horizontally by the viewport (${Math.round(rect.left)}–${Math.round(rect.right)}px in ${viewWidth}px)`, {
            selector: item.selector,
            rect,
            viewWidth,
          })
        }
      }

      // A scrollport below a clipping ancestor means the part past that ancestor is reachable, so the
      // ancestor does not actually clip this item on that axis. Track scrollports per axis as we walk.
      let scrollportX = false
      let scrollportY = false
      for (let node = item.el.parentElement; node && node !== doc.body; node = node.parentElement) {
        const style = styleOf(node)
        const portX = style.overflowX === 'auto' || style.overflowX === 'scroll'
        const portY = style.overflowY === 'auto' || style.overflowY === 'scroll'
        const clipX = (style.overflowX === 'hidden' || style.overflowX === 'clip') && !scrollportX
        const clipY = (style.overflowY === 'hidden' || style.overflowY === 'clip') && !scrollportY
        if (clipX || clipY) {
          const clip = node.getBoundingClientRect()
          const overlapWidth = Math.max(0, Math.min(rect.right, clip.right) - Math.max(rect.left, clip.left))
          const overlapHeight = Math.max(0, Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top))
          if (overlapWidth * overlapHeight !== 0) { // wholly offscreen is usually an intentional slide
            const beyondX = clipX ? Math.max(clip.left - rect.left, rect.right - clip.right) : 0
            const beyondY = clipY ? Math.max(clip.top - rect.top, rect.bottom - clip.bottom) : 0
            if (beyondX > CLIP_SLOP || beyondY > CLIP_SLOP) {
              const side = beyondX > CLIP_SLOP
                ? (rect.right > clip.right ? 'right' : 'left')
                : (rect.bottom > clip.bottom ? 'bottom' : 'top')
              push(name, 'clip', `${item.kind} "${item.label}" is clipped ${side} by overflow:hidden on ${selectorOf(node)}`, {
                selector: item.selector,
                ancestor: selectorOf(node),
                side,
                beyond: Math.round(Math.max(beyondX, beyondY)),
              })
              break
            }
          }
        }
        scrollportX = scrollportX || portX
        scrollportY = scrollportY || portY
      }
    }

    // Overlap is only checked for normal-flow copy and controls. Absolute/sticky overlays (maps,
    // floating panels, badges) are intentional by design and would otherwise be endless noise. The
    // full-viewport fixed root used by each app (`/dashboard` and the demo shell) is layout, not an
    // overlay, so it is allowed as an ancestor.
    const fillsViewport = (el) => {
      const r = el.getBoundingClientRect()
      return r.width >= viewWidth * 0.9 && r.height >= viewHeight * 0.8
    }
    const flowish = (el) => {
      const own = styleOf(el).position
      if (['absolute', 'fixed', 'sticky'].includes(own) && !fillsViewport(el)) return false
      for (let node = el.parentElement; node && node !== doc.body; node = node.parentElement) {
        const position = styleOf(node).position
        if (['absolute', 'fixed'].includes(position) && !fillsViewport(node)) return false
      }
      return true
    }
    const blocks = kept
      .filter((item) => item.kind === 'control' || item.kind === 'heading' || (item.kind === 'text' && isBlock(item.el)))
      .filter((item) => flowish(item.el) && item.rect.width * item.rect.height > 180)
      .map((item) => {
        // Only the part inside every clipping ancestor/scrollport is visible; hidden portions must
        // not count as overlapping an adjacent control.
        let { left, top, right, bottom } = item.rect
        for (let node = item.el.parentElement; node && node !== doc.body; node = node.parentElement) {
          const style = styleOf(node)
          const clipX = ['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowX)
          const clipY = ['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowY)
          if (!clipX && !clipY) continue
          const clip = node.getBoundingClientRect()
          if (clipX) {
            left = Math.max(left, clip.left)
            right = Math.min(right, clip.right)
          }
          if (clipY) {
            top = Math.max(top, clip.top)
            bottom = Math.min(bottom, clip.bottom)
          }
        }
        return {
          ...item,
          visibleRect: {
            left,
            top,
            right,
            bottom,
            width: Math.max(0, right - left),
            height: Math.max(0, bottom - top),
          },
        }
      })
      .sort((a, b) => a.visibleRect.top - b.visibleRect.top)
    for (let i = 0; i < blocks.length; i += 1) {
      for (let j = i + 1; j < blocks.length; j += 1) {
        const a = blocks[i]
        const b = blocks[j]
        const aRect = a.visibleRect
        const bRect = b.visibleRect
        if (aRect.bottom + MIN_OVERLAP_PX <= bRect.top) break
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue
        const width = Math.min(aRect.right, bRect.right) - Math.max(aRect.left, bRect.left)
        const height = Math.min(aRect.bottom, bRect.bottom) - Math.max(aRect.top, bRect.top)
        if (width < MIN_OVERLAP_PX || height < MIN_OVERLAP_PX) continue
        const area = width * height
        const smaller = Math.min(aRect.width * aRect.height, bRect.width * bRect.height)
        if (area / smaller < MIN_OVERLAP_RATIO) continue
        push(name, 'overlap', `${a.kind} "${a.label}" overlaps ${b.kind} "${b.label}" by ${Math.round((area / smaller) * 100)}% of the smaller element`, {
          a: { selector: a.selector, label: a.label, rect: aRect },
          b: { selector: b.selector, label: b.label, rect: bRect },
        })
      }
    }

    return {
      name,
      pathname: doc.location?.pathname || '',
      viewport: { width: viewWidth, height: viewHeight },
      stats: {
        headings: kept.filter((item) => item.kind === 'heading').length,
        controls: kept.filter((item) => item.kind === 'control').length,
        text: kept.filter((item) => item.kind === 'text').length,
        elements: kept.length,
      },
    }
  }

  const scopes = []
  const visit = (doc, name, depth) => {
    if (!doc || seenDocs.has(doc) || depth > 3) return
    seenDocs.add(doc)
    const scope = auditScope(doc, name)
    if (scope) scopes.push(scope)
    for (const frame of doc.querySelectorAll('iframe')) {
      if (!visible(frame)) continue
      const title = normalise(frame.getAttribute('title')) || 'untitled frame'
      if (!frame.getAttribute('title')) push(name, 'frame-label', 'visible iframe has no title')
      let child = null
      try {
        child = frame.contentDocument
      } catch {
        /* cross-origin */
      }
      if (!child) {
        push(name, 'frame-label', `visible iframe "${title}" is not same-origin readable`)
        continue
      }
      visit(child, `frame "${title}"`, depth + 1)
    }
  }
  visit(document, 'page', 0)

  return { scopes, issues, viewWidth: window.innerWidth, viewHeight: window.innerHeight, devicePixelRatio: window.devicePixelRatio }
}

export async function auditLayout(page) {
  return page.evaluate(`(${pageLayoutAudit.toString()})()`)
}

const SETTLE_SNAPSHOT = `(() => {
  const docs = [document]
  const out = []
  for (let i = 0; i < docs.length && i < 6; i += 1) {
    const doc = docs[i]
    if (!doc || !doc.documentElement) continue
    out.push([doc.documentElement.clientWidth, doc.documentElement.scrollWidth, doc.documentElement.scrollHeight, doc.body ? doc.body.innerText.length : 0].join(':'))
    for (const frame of doc.querySelectorAll('iframe')) {
      const style = getComputedStyle(frame)
      const rect = frame.getBoundingClientRect()
      if (style.display !== 'none' && style.visibility === 'visible' && rect.width > 0 && rect.height > 0) {
        try {
          if (frame.contentDocument) docs.push(frame.contentDocument)
        } catch {
          /* cross-origin */
        }
      }
    }
  }
  return out.join('|')
})()`

export async function waitForSettled(page) {
  try {
    await page.waitFor(`(() => {
      const docs = [document];
      for (let index = 0; index < docs.length && index < 6; index += 1) {
        const doc = docs[index];
        if (!doc) continue;
        for (const frame of doc.querySelectorAll('iframe')) {
          const style = getComputedStyle(frame);
          const rect = frame.getBoundingClientRect();
          if (style.display !== 'none' && style.visibility === 'visible' && rect.width > 0 && rect.height > 0) {
            try {
              if (frame.contentDocument) docs.push(frame.contentDocument);
            } catch {
              /* cross-origin */
            }
          }
        }
      }
      return docs.every((doc) => !doc.fonts || doc.fonts.status === 'loaded');
    })()`, { label: 'fonts in all frames', timeoutMs: 10_000 })
  } catch {
    /* fonts are best effort; content waits still gate the checks */
  }
  let previous = null
  let stable = 0
  for (let attempt = 0; attempt < 16; attempt += 1) {
    try {
      const snapshot = await page.evaluate(SETTLE_SNAPSHOT)
      if (snapshot === previous) stable += 1
      else {
        previous = snapshot
        stable = 0
      }
      if (stable >= 2) break
    } catch {
      /* the document can be replaced while a same-frame route settles */
    }
    await sleep(120)
  }
  try {
    await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))')
  } catch {
    /* ignore a navigation in progress */
  }
}

async function setViewport(page, viewport) {
  await page.session.send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await page.waitFor(
    `innerWidth === ${viewport.width} && innerHeight === ${viewport.height} && devicePixelRatio === 1`,
    { label: `viewport ${viewport.width}x${viewport.height}`, timeoutMs: 10_000 },
  )
  const actual = await page.evaluate('({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })')
  if (actual.width !== viewport.width || actual.height !== viewport.height) {
    throw new Error(`viewport is ${actual.width}x${actual.height}, expected ${viewport.width}x${viewport.height}`)
  }
  if (actual.dpr !== 1) throw new Error(`devicePixelRatio is ${actual.dpr}, expected 1`)
  return actual
}

async function frameSummary(page) {
  return page.evaluate(`(() => {
    const visible = ${VISIBLE_FN};
    return [...document.querySelectorAll('iframe')].map((frame) => {
      const style = getComputedStyle(frame);
      const rect = frame.getBoundingClientRect();
      let doc = null;
      try { doc = frame.contentDocument; } catch { /* cross-origin */ }
      return {
        title: frame.getAttribute('title') || '',
        visible: style.display !== 'none' && style.visibility === 'visible' && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0,
        intersectsViewport: rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight,
        ready: !!doc && doc.readyState === 'complete' && !!doc.body,
        readable: !!doc,
        pathname: doc?.location?.pathname || '',
        textLength: doc?.body ? (doc.body.innerText || '').length : 0,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        labels: [...(doc?.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]') || [])].filter(visible).length,
        controls: [...(doc?.querySelectorAll('a[href],button,input:not([type="hidden"]),select,textarea,[role="button"],[role="link"],[role="tab"]') || [])].filter(visible).length,
      };
    });
  })()`)
}

function requireVisibleFrame(frames, title) {
  const target = frames.find((frame) => frame.title === title)
  if (!target) throw new Error(`no iframe titled "${title}" (found: ${frames.map((frame) => frame.title || 'untitled').join(', ') || 'none'})`)
  if (!target.visible) throw new Error(`iframe "${title}" is not visible (${target.width}x${target.height} at ${target.left},${target.top})`)
  if (!target.readable || !target.ready) throw new Error(`iframe "${title}" is not a ready same-origin document`)
  if (!target.intersectsViewport) throw new Error(`iframe "${title}" is outside the viewport (${target.width}x${target.height} at ${target.left},${target.top})`)
  if (target.width < 80 || target.height < 80) throw new Error(`iframe "${title}" collapsed to ${target.width}x${target.height}`)
  return target
}

function requireVisibleFramesTitled(frames) {
  for (const frame of frames.filter((entry) => entry.visible)) {
    if (!frame.title) throw new Error('a visible iframe has no title')
  }
}

async function openLanding(page, origin) {
  await page.goto(`${origin}/`)
  await waitForSettled(page)
}

async function checkLandingContent(page) {
  const heading = await page.evaluate(`(() => {
    const visible = ${VISIBLE_FN};
    const el = [...document.querySelectorAll('h1')].find(visible);
    return el ? { text: (el.innerText || '').replace(/\\s+/g, ' ').trim(), width: el.getBoundingClientRect().width } : null;
  })()`)
  if (!heading) throw new Error('landing page has no visible h1')
  if (heading.text.length < 8) throw new Error(`landing h1 is too short: "${heading.text}"`)
  if (heading.width < 40) throw new Error(`landing h1 is only ${Math.round(heading.width)}px wide`)
  await page.waitFor(`(() => {
    const visible = ${VISIBLE_FN};
    return [...document.querySelectorAll('a[href]')].some((link) => {
      try { return new URL(link.href, location.href).pathname === '/demo/operator' && visible(link); } catch { return false; }
    });
  })()`, { label: 'landing link /demo/operator', timeoutMs: 15_000 })
}

async function waitForOperatorFrame(page) {
  await page.waitFor(visibleExpression('document', OPERATOR_FRAME), { label: `visible ${OPERATOR_TITLE}`, timeoutMs: 60_000 })
  await page.waitFor(`(() => {
    const doc = ${docExpression(OPERATOR_TITLE)};
    return !!doc && doc.readyState === 'complete' && !!doc.body && (doc.body.innerText || '').length > 80;
  })()`, { label: 'operator dashboard content', timeoutMs: 60_000 })
  await page.waitFor(`(() => {
    const doc = ${docExpression(OPERATOR_TITLE)};
    if (!doc) return false;
    return [...doc.querySelectorAll('a[href]')].some((link) => {
      try { return new URL(link.href, doc.baseURI).pathname.endsWith('/evacuation-preview'); } catch { return false; }
    });
  })()`, { label: 'operator navigation link /evacuation-preview', timeoutMs: 60_000 })
}

async function openOperator(page, origin) {
  await page.goto(`${origin}/demo/operator`)
  await waitForOperatorFrame(page)
  await waitForSettled(page)
}

async function checkResidentFrame(page) {
  await page.waitFor(visibleExpression('document', RESIDENT_FRAME), { label: `visible ${RESIDENT_TITLE}`, timeoutMs: 60_000 })
  await page.waitFor(`(() => {
    const doc = ${docExpression(RESIDENT_TITLE)};
    if (!doc || doc.readyState !== 'complete' || !doc.body) return false;
    const text = doc.body.innerText || '';
    return text.includes('Your assigned shelter') && !text.includes('Loading your household plan');
  })()`, { label: 'resident ready signal "Your assigned shelter"', timeoutMs: 60_000 })
  const resident = await page.evaluate(`(() => {
    const doc = ${docExpression(RESIDENT_TITLE)};
    const visible = ${VISIBLE_FN};
    if (!doc) return null;
    const headings = [...doc.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')].filter(visible);
    const controls = [...doc.querySelectorAll('a[href],button,input:not([type="hidden"]),select,textarea,[role="button"],[role="link"],[role="tab"]')].filter(visible);
    return {
      text: (doc.body?.innerText || '').length,
      headings: headings.map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim()).slice(0, 8),
      controls: controls.length,
      tabs: controls.filter((el) => el.getAttribute('role') === 'tab').length,
      error: (doc.body?.innerText || '').includes('load your plan') &&
        ((doc.body?.innerText || '').includes('Can’t') || (doc.body?.innerText || '').includes("Can't")),
    };
  })()`)
  if (!resident) throw new Error('resident iframe is not same-origin readable')
  if (resident.error) throw new Error('resident app is showing its load error instead of a plan')
  if (!resident.headings.some((heading) => heading.includes('Your assigned shelter'))) {
    throw new Error(`resident app has no visible "Your assigned shelter" heading (found: ${resident.headings.join(' | ') || 'none'})`)
  }
  if (resident.controls < 4) throw new Error(`resident app exposes only ${resident.controls} visible controls`)
  if (resident.tabs < 3) throw new Error(`resident React Native Web tab bar exposes only ${resident.tabs} visible tabs`)
  if (resident.text < 80) throw new Error(`resident app has only ${resident.text} characters of visible text`)
}

async function checkOperatorFrames(page) {
  const frames = await frameSummary(page)
  requireVisibleFramesTitled(frames)
  const operator = requireVisibleFrame(frames, OPERATOR_TITLE)
  if (operator.textLength < 80) throw new Error(`operator frame has only ${operator.textLength} characters of visible text`)
  if (operator.labels < 1) throw new Error('operator frame has no visible semantic heading')
  if (operator.controls < 1) throw new Error('operator frame has no visible controls')
  return operator
}

async function checkResidentFrames(page) {
  const frames = await frameSummary(page)
  requireVisibleFramesTitled(frames)
  const resident = requireVisibleFrame(frames, RESIDENT_TITLE)
  if (resident.labels < 1) throw new Error('resident frame has no visible semantic heading')
  if (resident.controls < 4) throw new Error(`resident frame has only ${resident.controls} visible controls`)
  return resident
}

async function checkPreview(page) {
  const shellPath = await page.evaluate('location.pathname')
  if (shellPath !== '/demo/operator') throw new Error(`preview left the operator shell (top-level path is ${shellPath})`)
  const frames = await frameSummary(page)
  requireVisibleFramesTitled(frames)
  const operator = requireVisibleFrame(frames, OPERATOR_TITLE)
  if (!operator.pathname.endsWith('/evacuation-preview')) {
    throw new Error(`operator frame is at ${operator.pathname || 'an unknown path'}, not /evacuation-preview`)
  }
  const preview = await page.evaluate(`(() => {
    const doc = ${docExpression(OPERATOR_TITLE)};
    const visible = ${VISIBLE_FN};
    if (!doc) return null;
    const heading = [...doc.querySelectorAll('h2')].find((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim() === 'Nearest shelter vs Haven' && visible(el));
    const table = [...doc.querySelectorAll('table')].find((el) => {
      const copy = (el.innerText || '').replace(/\\s+/g, ' ');
      return visible(el) && el.rows.length >= 3 && /Nearest/.test(copy) && /Haven/.test(copy);
    });
    const tableCopy = table ? (table.innerText || '').replace(/\\s+/g, ' ').trim() : '';
    return {
      heading: heading ? (heading.innerText || '').replace(/\\s+/g, ' ').trim() : '',
      table: !!table,
      rows: table ? table.rows.length : 0,
      columns: table?.tHead ? table.tHead.rows[0]?.cells.length || 0 : 0,
      tableCopy: tableCopy.slice(0, 180),
    };
  })()`)
  if (!preview) throw new Error('operator iframe is not same-origin readable after opening the preview')
  if (!preview.heading) throw new Error('preview is missing the visible "Nearest shelter vs Haven" heading')
  if (!preview.table) throw new Error('preview comparison table did not load')
  if (preview.rows < 3) throw new Error(`preview comparison table has only ${preview.rows} rows`)
  if (preview.columns < 3) throw new Error(`preview comparison table has only ${preview.columns} columns`)
  if (!/Nearest/.test(preview.tableCopy) || !/Haven/.test(preview.tableCopy)) {
    throw new Error(`preview comparison table has unexpected copy: "${preview.tableCopy}"`)
  }
}

async function clickPreviewLink(page) {
  await page.waitFor(`(() => {
    const doc = ${docExpression(OPERATOR_TITLE)};
    const visible = ${VISIBLE_FN};
    if (!doc) return false;
    return [...doc.querySelectorAll('a[href]')].some((link) => {
      try { return new URL(link.href, doc.baseURI).pathname.endsWith('/evacuation-preview') && visible(link); } catch { return false; }
    });
  })()`, { label: 'visible /evacuation-preview link', timeoutMs: 60_000 })
  const clicked = await page.evaluate(`(() => {
    const doc = ${docExpression(OPERATOR_TITLE)};
    const visible = ${VISIBLE_FN};
    if (!doc) return false;
    const link = [...doc.querySelectorAll('a[href]')].find((anchor) => {
      try { return new URL(anchor.href, doc.baseURI).pathname.endsWith('/evacuation-preview') && visible(anchor); } catch { return false; }
    });
    if (!link) return false;
    link.click();
    return true;
  })()`)
  if (!clicked) throw new Error('could not click the /evacuation-preview anchor inside the operator frame')
  await page.waitFor(`(() => {
    const doc = ${docExpression(OPERATOR_TITLE)};
    const visible = ${VISIBLE_FN};
    if (!doc) return false;
    const path = doc.location.pathname || '';
    const heading = [...doc.querySelectorAll('h2')].some((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim() === 'Nearest shelter vs Haven' && visible(el));
    const table = [...doc.querySelectorAll('table')].some((el) => {
      const copy = (el.innerText || '').replace(/\\s+/g, ' ');
      return visible(el) && el.rows.length >= 3 && /Nearest/.test(copy) && /Haven/.test(copy);
    });
    return path.endsWith('/evacuation-preview') && heading && table;
  })()`, { label: 'operator frame preview heading and comparison table at /evacuation-preview', timeoutMs: 60_000 })
  await waitForSettled(page)
}

function semanticFailure(scopes, scenario) {
  if (!scopes.length) return 'layout audit found no visible document scope'
  if (scenario === 'landing') {
    const shell = scopes.find((scope) => scope.name === 'page')
    if (!shell || shell.stats.headings < 1) return 'landing shell has no visible semantic heading'
    if (shell.stats.controls < 1) return 'landing shell has no visible controls'
  }
  if (scenario === 'operator' || scenario === 'preview') {
    const frame = scopes.find((scope) => scope.name === `frame "${OPERATOR_TITLE}"`)
    if (!frame) return 'operator frame was not included in the visible layout audit'
    if (frame.stats.headings < 1) return 'operator frame has no visible semantic heading'
    if (frame.stats.controls < 1) return 'operator frame has no visible controls'
    if (frame.stats.text < 1) return 'operator frame has no visible text content'
  }
  if (scenario === 'resident') {
    const frame = scopes.find((scope) => scope.name === `frame "${RESIDENT_TITLE}"`)
    if (!frame) return 'resident frame was not included in the visible layout audit'
    if (frame.stats.headings < 1) return 'resident frame has no visible semantic heading'
    if (frame.stats.controls < 4) return `resident frame has only ${frame.stats.controls} visible controls`
    if (frame.stats.text < 1) return 'resident frame has no visible text content'
    const shell = scopes.find((scope) => scope.name === 'page')
    if (!shell || shell.stats.controls < 1) return 'resident demo shell has no visible controls'
  }
  return null
}

/** Visit one read-only scenario and return failures; never throws past this boundary. */
export async function runLayoutScenario(page, scenario, origin, { artifactPath } = {}) {
  const failures = []
  const pass = async (label, fn) => {
    try {
      return { ok: true, value: await fn() }
    } catch (error) {
      failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
      return { ok: false }
    }
  }

  if (scenario === 'landing') {
    const loaded = await pass('load /', () => openLanding(page, origin))
    if (loaded.ok) await pass('landing content', () => checkLandingContent(page))
  } else if (scenario === 'operator') {
    const loaded = await pass('load /demo/operator', () => openOperator(page, origin))
    if (loaded.ok) {
      await pass('operator frame labels', async () => {
        await checkOperatorFrames(page)
      })
    }
  } else if (scenario === 'preview') {
    const loaded = await pass('load /demo/operator', () => openOperator(page, origin))
    if (loaded.ok) {
      const opened = await pass('open preview in operator frame', () => clickPreviewLink(page))
      if (opened.ok) await pass('preview content', () => checkPreview(page))
    }
  } else if (scenario === 'resident') {
    const loaded = await pass('load /demo/resident', async () => {
      await page.goto(`${origin}/demo/resident`)
      await waitForSettled(page)
    })
    if (loaded.ok) {
      const ready = await pass('resident ready signal', () => checkResidentFrame(page))
      if (ready.ok) {
        await waitForSettled(page)
        await pass('resident frame labels', async () => {
          await checkResidentFrames(page)
        })
      }
    }
  } else {
    failures.push(`unknown scenario ${scenario}`)
  }

  let audit = null
  await pass('layout geometry', async () => {
    audit = await auditLayout(page)
    if (audit.issues.length) throw new Error(describeIssues(audit.issues))
    const semantic = semanticFailure(audit.scopes, scenario)
    if (semantic) throw new Error(semantic)
  })

  let screenshot = null
  if (artifactPath) {
    rmSync(artifactPath, { force: true })
    const shot = await pass('screenshot', async () => {
      await page.screenshot(artifactPath)
      return artifactPath
    })
    if (shot.ok) {
      screenshot = shot.value
      await pass('screenshot dimensions', async () => {
        const size = pngSize(readFileSync(artifactPath))
        const viewport = await page.evaluate('({ width: innerWidth, height: innerHeight })')
        if (size.width !== viewport.width || size.height !== viewport.height) {
          throw new Error(`screenshot is ${size.width}x${size.height}, expected ${viewport.width}x${viewport.height}`)
        }
      })
    }
  }

  return { scenario, failures, audit, screenshot }
}

export async function runLayoutSmoke({ origin, log = console.log } = {}) {
  const base = loopbackOrigin(origin)
  mkdirSync(RUNTIME_DIR, { recursive: true })

  let page = null
  const results = []
  const failures = []
  try {
    page = await launchBrowser()
    for (const viewport of VIEWPORTS) {
      try {
        await setViewport(page, viewport)
      } catch (error) {
        const message = `page size: ${error instanceof Error ? error.message : String(error)}`
        failures.push({ viewport, scenario: 'all', failures: [message] })
        log(`✗ ${viewport.width}x${viewport.height} page size — ${message}`)
      }

      for (const scenario of SCENARIOS) {
        const artifactPath = join(RUNTIME_DIR, `${viewport.width}x${viewport.height}-${scenario}.png`)
        const result = await runLayoutScenario(page, scenario, base, { artifactPath })
        const label = `${viewport.width}x${viewport.height} ${scenario}`
        results.push({ viewport, ...result })
        if (result.failures.length) {
          failures.push({ viewport, scenario, failures: result.failures })
          log(`✗ ${label}${result.screenshot ? `  ${result.screenshot}` : ''}`)
          for (const failure of result.failures) log(`    ${failure}`)
        } else {
          log(`✓ ${label}${result.screenshot ? `  ${result.screenshot}` : ''}`)
        }
      }
    }
  } finally {
    if (page) await page.close()
  }
  return { origin: base, runtime: RUNTIME_DIR, results, failures }
}

function usage() {
  return 'Usage: node scripts/demo-smoke/layout.mjs --origin http://127.0.0.1:PORT'
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage())
    return
  }
  let origin = null
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--origin') {
      origin = args[index + 1]
      index += 1
    } else if (args[index].startsWith('--origin=')) {
      origin = args[index].slice('--origin='.length)
    } else {
      throw new Error(`unknown argument: ${args[index]}\n${usage()}`)
    }
  }
  if (!origin) throw new Error(usage())

  const report = await runLayoutSmoke({ origin })
  const total = report.results.length
  const failed = report.results.filter((result) => result.failures.length).length
  console.log(`\nLayout smoke: ${total - failed}/${total} combinations passed. Screenshots: ${report.runtime}`)
  if (report.failures.length) {
    console.error('Actionable failures:')
    for (const entry of report.failures) {
      console.error(`- ${entry.viewport.width}x${entry.viewport.height} ${entry.scenario}`)
      for (const failure of entry.failures) console.error(`  ${failure}`)
    }
    process.exitCode = 1
  }
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : ''
if (import.meta.url === entry) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
