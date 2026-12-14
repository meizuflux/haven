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
  if (!path || !existsSync(path)) return null
  const stat = statSync(path)
  return stat.isFile() ? { path, size: stat.size } : null
}

function sendFile(res, file, status = 200) {
  const ext = extname(file.path).toLowerCase()
  res.writeHead(status, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': file.size,
    'Cache-Control': ext === '.html' ? 'no-store' : ext === '.json' ? 'no-cache' : 'public, max-age=3600',
  })
  createReadStream(file.path).pipe(res)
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
  const record = (entry) => {
    requests.push(entry)
    log?.write(JSON.stringify(entry) + '\n')
  }

  const proxy = (req, res, path) => {
    const evidence = {
      method: req.method,
      path,
      demo_header: req.headers['x-haven-demo'] || null,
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
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers)
        upstreamRes.pipe(res)
        upstreamRes.on('end', () => record({ ...evidence, status: upstreamRes.statusCode || 502, proxied: true }))
      },
    )
    upstream.on('error', (error) => {
      res.writeHead(502, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 'upstream_unavailable', message: error.message } }))
      record({ ...evidence, status: 502, proxied: true, error: error.message })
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
      res.writeHead(308, { Location: '/resident/' })
      return res.end()
    }
    if (path === '/dashboard') {
      res.writeHead(308, { Location: '/dashboard/' })
      return res.end()
    }
    // Older native-app links used /app/. Keep them working on the same origin.
    if (path === '/app' || path.startsWith('/app/')) {
      res.writeHead(308, { Location: `/resident/${path.slice('/app/'.length)}` })
      return res.end()
    }

    if (path.startsWith('/resident/')) {
      const relative = path.slice('/resident/'.length)
      if (relative) {
        const file = fileAt(resident, relative)
        if (file) return sendFile(res, file)
      }
      // Expo Router client routes and the document itself fall back to the resident shell.
      return sendFile(res, fileAt(resident, 'index.html'))
    }

    if (path.startsWith('/dashboard/')) {
      return sendFile(res, fileAt(frontend, 'index.html'))
    }

    const file = fileAt(frontend, path.replace(/^\/+/, ''))
    if (file) return sendFile(res, file)
    // The landing/demo shell is a browser-router SPA.
    return sendFile(res, fileAt(frontend, 'index.html'))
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
