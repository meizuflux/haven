// Static origin for the integrated Haven demo smoke test.
//
// One HTTP server presents the three production-shaped documents plus the API:
//   /dashboard/*  -> the operator build (frontend/dist)
//   /resident/*   -> the resident Expo web export (app/dist mounted at /resident)
//   /*            -> the landing page and demo shell (frontend/dist SPA)
//   /api/*,/health,/schema* -> the Litestar backend on the same origin
//
// Every request is appended to an access log so the smoke test can prove which seed URL was
// fetched (the app tries the canonical versioned path first and only falls back on failure).
import { createReadStream, existsSync, statSync, createWriteStream, mkdirSync } from 'node:fs'
import http from 'node:http'
import { dirname, extname, normalize, resolve, sep } from 'node:path'

const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

function inside(root, relative) {
  const path = resolve(root, normalize(relative).replace(/^([/\\])+/, ''))
  return path === root || path.startsWith(root + sep) ? path : null
}

function fileAt(root, relative) {
  const path = inside(root, relative)
  if (!path) return null
  try {
    const stat = statSync(path)
    return stat.isFile() ? { path, size: stat.size } : null
  } catch {
    return null
  }
}

function sendError(res, status, message = 'Not found') {
  if (res.headersSent) {
    res.destroy()
    return
  }
  const body = `${message}\n`
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function sendFile(res, file, status = 200) {
  if (!file) {
    sendError(res, 404)
    return
  }
  const ext = extname(file.path).toLowerCase()
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': file.size,
    'Cache-Control': ext === '.html' ? 'no-store' : ext === '.json' ? 'no-cache' : 'public, max-age=3600',
  }
  const stream = createReadStream(file.path)
  let finished = false
  stream.once('open', () => {
    if (finished || res.destroyed || res.headersSent) {
      stream.destroy()
      return
    }
    finished = true
    res.writeHead(status, headers)
    stream.pipe(res)
  })
  stream.on('error', () => {
    if (finished) {
      if (!res.writableEnded) res.destroy()
      return
    }
    finished = true
    if (!res.headersSent) sendError(res, 500, 'Could not read file')
    else res.destroy()
  })
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy()
  })
}

function isAssetPath(pathname) {
  const last = pathname.slice(pathname.lastIndexOf('/') + 1)
  return (
    /\.[A-Za-z0-9]+$/.test(last) ||
    pathname === '/assets' ||
    pathname.startsWith('/assets/') ||
    pathname === '/resident/_expo' ||
    pathname.startsWith('/resident/_expo/')
  )
}

/**
 * @param {object} options
 * @param {string} options.frontendDist absolute path to the dashboard/landing build
 * @param {string} options.residentDist absolute path to the resident web export
 * @param {string} options.apiOrigin e.g. http://127.0.0.1:8000
 * @param {number} options.port 0 chooses a free port
 * @param {string} options.logPath JSONL access log path
 */
export async function createOriginServer({ frontendDist, residentDist, apiOrigin, port = 0, logPath }) {
  const frontend = resolve(frontendDist)
  const resident = resolve(residentDist)
  const api = new URL(apiOrigin)
  if (logPath) mkdirSync(dirname(resolve(logPath)), { recursive: true })
  const log = logPath ? createWriteStream(logPath, { flags: 'a' }) : null

  const requests = []
  log?.on('error', (error) => {
    console.error(`origin access log error: ${error.message}`)
  })
  const record = (entry) => {
    requests.push(entry)
    try {
      log?.write(JSON.stringify(entry) + '\n')
    } catch {
      /* access-log write errors must not crash the origin */
    }
  }

  const proxy = (req, res, path) => {
    const evidence = {
      method: req.method,
      path,
      demo_header: req.headers['x-haven-demo'] || null,
    }
    let recorded = false
    const finish = (status, extra = {}) => {
      if (recorded) return
      recorded = true
      record({ ...evidence, status, proxied: true, ...extra })
    }
    const upstream = http.request(
      {
        hostname: api.hostname,
        port: api.port || 80,
        method: req.method,
        path,
        // Preserve the browser's same-origin Host header across the proxy boundary.
        headers: { ...req.headers, host: req.headers.host },
      },
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 502
        if (res.headersSent) {
          upstreamRes.resume()
          res.destroy()
          finish(status, { error: 'response headers already sent' })
          return
        }
        upstreamRes.on('error', (error) => {
          finish(status, { error: error.message })
          if (!res.writableEnded) res.destroy()
        })
        upstreamRes.on('aborted', () => {
          finish(status, { error: 'upstream response aborted' })
          if (!res.writableEnded) res.destroy()
        })
        res.on('close', () => {
          if (!upstreamRes.complete) {
            finish(status, { error: 'client closed response' })
            upstreamRes.destroy()
          }
        })
        res.writeHead(status, upstreamRes.headers)
        upstreamRes.on('end', () => finish(status))
        upstreamRes.pipe(res)
      },
    )
    upstream.on('error', (error) => {
      if (res.headersSent) {
        res.destroy()
        finish(res.statusCode || 502, { error: error.message })
        return
      }
      const body = JSON.stringify({ error: { code: 'upstream_unavailable', message: error.message } })
      res.writeHead(502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
      })
      res.end(body)
      finish(502, { error: error.message })
    })
    req.on('error', () => {
      upstream.destroy()
    })
    res.on('close', () => {
      if (!res.writableEnded) upstream.destroy()
    })
    req.pipe(upstream)
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    const path = url.pathname
    const started = Date.now()
    res.on('finish', () => {
      if (!path.startsWith('/api') && path !== '/health' && !path.startsWith('/schema')) {
        record({ method: req.method, path, status: res.statusCode, ms: Date.now() - started })
      }
    })

    if (path === '/health' || path.startsWith('/api/') || path.startsWith('/schema')) {
      return proxy(req, res, path + url.search)
    }

    if (path === '/resident') {
      res.writeHead(308, { Location: `/resident/${url.search}` })
      return res.end()
    }
    if (path === '/dashboard') {
      res.writeHead(308, { Location: `/dashboard/${url.search}` })
      return res.end()
    }
    // Older native-app links used /app/. Keep them working on the same origin.
    if (path === '/app' || path.startsWith('/app/')) {
      const rest = path === '/app' ? '' : path.slice('/app/'.length)
      res.writeHead(308, { Location: `/resident/${rest}${url.search}` })
      return res.end()
    }

    if (path.startsWith('/resident/')) {
      const relative = path.slice('/resident/'.length)
      if (relative) {
        const file = fileAt(resident, relative)
        if (file) return sendFile(res, file)
        if (isAssetPath(path)) return sendError(res, 404)
      }
      // Expo Router client routes and the document itself fall back to the resident shell.
      const index = fileAt(resident, 'index.html')
      if (!index) return sendError(res, 500, 'Resident build index.html is missing')
      return sendFile(res, index)
    }

    if (path.startsWith('/dashboard/')) {
      const relative = path.slice('/dashboard/'.length)
      if (relative) {
        const file = fileAt(frontend, relative)
        if (file && isAssetPath(path)) return sendFile(res, file)
        if (isAssetPath(path)) return sendError(res, 404)
      }
      const index = fileAt(frontend, 'index.html')
      if (!index) return sendError(res, 500, 'Dashboard build index.html is missing')
      return sendFile(res, index)
    }

    const file = path === '/' ? null : fileAt(frontend, path.replace(/^\/+/, ''))
    if (file) return sendFile(res, file)
    if (isAssetPath(path)) return sendError(res, 404)
    // The landing/demo shell is a browser-router SPA.
    const index = fileAt(frontend, 'index.html')
    if (!index) return sendError(res, 500, 'Frontend build index.html is missing')
    return sendFile(res, index)
  })

  await new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', done)
  })
  const address = server.address()
  const origin = `http://127.0.0.1:${address.port}`

  return {
    origin,
    port: address.port,
    logPath,
    requests,
    async close() {
      server.closeAllConnections?.()
      await new Promise((done) => server.close(done))
      await new Promise((done) => {
        if (!log) return done()
        log.end(done)
      })
    },
  }
}
