<p align="center">
  <img src="frontend/public/haven-mark.svg" alt="Haven logo" width="200" height="200" />
</p>

<h1 align="center">Haven</h1>

<p align="center">Disaster response coordination for government operations teams.</p>

<p align="center"><a href="https://github.com/meizuflux/haven/actions/workflows/backend.yml"><img src="https://github.com/meizuflux/haven/actions/workflows/backend.yml/badge.svg" alt="CI" /></a></p>

Haven is a disaster response coordination project. It brings together a government operations dashboard and an API for managing family profiles, shelters, allocation plans, alerts, official updates, and reports.

## Project structure

- [`app/`](app/) — React Native/Expo household app. See the [native app quick start](app/README.md#run-it) for Expo Go, simulators, and the web build.
- [`backend/`](backend/) — Litestar API with an SQLite database, authentication, family profiles, shelters, alerts, reports, and shelter allocation.
- [`frontend/`](frontend/) — React/Vite operations dashboard and landing page.
- [`scripts/demo-smoke/`](scripts/demo-smoke/) — one-origin local demo server and browser smoke harness.

## Requirements

- **Python 3.14 only.** The backend declares `>=3.14,<3.15`; older minors are not supported (Python 3.13.5 failed importing `apsw.AsyncConnection`).
- [uv](https://docs.astral.sh/uv/), [just](https://github.com/casey/just), Node.js 22 or newer, and npm.
  CI and the demo harness target Node.js 22; Bun is optional for running the harness regression tests.
- Chromium or Chrome only for the optional browser smoke and layout tests. Set `CHROME_PATH` to override the detected browser.

Every backend check starts with a locked install:

```sh
cd backend
UV_PYTHON=3.14 uv sync --locked
```

The CI workflow in `.github/workflows/backend.yml` runs the backend checks on Python 3.14, the
dashboard and resident app checks on Node.js 22, and the demo harness tests with Bun.

## Getting started

Start the API from one terminal:

```sh
cd backend
UV_PYTHON=3.14 uv sync --locked
just demo-data      # destructive: replaces the demo database, see below
just dev
```

The API runs at http://127.0.0.1:8000. Visit http://127.0.0.1:8000/health to check the database connection or http://127.0.0.1:8000/schema for the API documentation. The Swagger UI requires internet access to load its assets.

Start the operations dashboard in another terminal:

```sh
cd frontend
npm install
npm run dev
```

Open http://localhost:5173 and sign in with the demo operator (`gov@gov.com`, password `gov`). Vite forwards `/api` requests to the local API by default. Set `HAVEN_API_URL` before starting Vite to change the target.

For the household app, follow the [native app quick start](app/README.md#run-it). In short:

```sh
cd app
npm install
npm start          # press w for web, or scan the QR code with Expo Go
```

Sign in with `family@family.com` (password `family`) in live development. `just demo-data` seeds that account with a household (`demo_family_resident`: 2 adults, 1 child, a pet, insulin, a wheelchair-accessible entrance need, no car) placed where the nearest shelter lacks medical staff, so nearest-shelter routing fails it and Haven's plan finds a compatible shelter. Register a new account to exercise profile creation independently. The public demo serves the same Expo web export under `/resident/` on the main origin; native builds and Expo Go call the API directly and do not use the browser session cookie.

## Run the complete demo locally

One command builds the landing page and dashboard, builds the resident Expo web export, seeds an isolated disposable database, and serves everything with the API on one local origin until you stop it:

```sh
node scripts/demo-smoke/run.mjs --serve
```

It prints the local URL and serves `/`, `/dashboard/`, `/resident/` (including `/app/` redirects), and `/api/`. Press Ctrl-C to stop the server and child processes. The launcher runs `npm ci --no-audit --no-fund` in `frontend/` or `app/` only when that app's `node_modules/.bin` is missing, runs `UV_PYTHON=3.14 uv sync --locked` in `backend/`, and limits Expo to two workers by default (`HAVEN_EXPO_MAX_WORKERS`). It first clears `.runtime/demo-smoke/report.json`, `access.jsonl`, `artifacts/`, and both isolated SQLite files. The configured databases live only under `.runtime/demo-smoke/db/`, and per-browser copies live in private temporary session storage; the command does not deploy anything or touch a database outside those locations. The browser walkthrough is `node scripts/demo-smoke/run.mjs`; it uses the same automatic locked install and rebuilds the isolated runtime, so no separate `npm install` step is needed.

The demo uses server-side sessions: the first visit creates an opaque HttpOnly cookie and a private copy of the seed. Refresh and same-profile tabs resume that copy; **Reset demo** replaces only that copy. The seeded file is never modified. See [anonymous demo sessions](backend/README.md#anonymous-demo-sessions) for the cookie, header, origin, expiry, and capacity rules.

## Databases and destructive commands

**Stop the API before replacing a database.** SQLite connections are single-process and the demo session registry is process-local.

| Command | What it replaces | Notes |
| --- | --- | --- |
| `just demo-data` | Deletes and recreates `DATABASE_PATH` (or `DEMO_DATABASE_PATH` when set). | Discards every record, account, and session in that file. Refuses an existing non-empty file without the `demo_seed` marker unless `HAVEN_DEMO_DATA_FORCE=1`. Creates `gov@gov.com`/`gov`, `family@family.com`/`family`, and the demo household (`demo_family_resident`). |
| `just demo-seed` | Deletes and recreates the isolated demo seed (default `demo.sqlite3`, or `DEMO_DATABASE_PATH`). | Leaves the application database alone; this file is the immutable source for demo sessions. Same overwrite guard and `HAVEN_DEMO_DATA_FORCE=1` override. |
| `just schema` | Nothing. Creates missing tables and applies migrations. | Non-destructive. Use for a fresh application database without starting the server. |
| `node scripts/demo-smoke/run.mjs --serve` | Recreates only `.runtime/demo-smoke/db/demo.sqlite3` and `app.sqlite3`. | Safe isolated local option; also rebuilds both web bundles. |

Set `DEMO_DATABASE_PATH` to a dedicated disposable file so the public demo never reads the application database. Normal authenticated traffic uses `DATABASE_PATH`; the anonymous `/api/demo/...` surface fails closed when the seed is missing, invalid, outdated, or aliases the application database. Never point a destructive recipe at a database you need to keep.

For a separate local API instance without the browser harness:

```sh
cd backend
DATABASE_PATH=/data/tmp/haven-app.sqlite3 \
DEMO_DATABASE_PATH=/data/tmp/haven-demo.sqlite3 \
UV_PYTHON=3.14 uv run --locked litestar --app haven.app:app run
```

## Production shape: one HTTPS origin

Serve both web builds and the API from a single HTTPS origin. This keeps the demo cookie first-party, lets the dashboard and resident frames share the same session, and avoids wildcard CORS with credentials.

- `/` — landing page and demo shell.
- `/dashboard/` — operator build; client routes stay under this prefix.
- `/resident/` — resident Expo web export, with `/app/` (and `/app/*`) redirected to `/resident/` for older links.
- `/api/`, `/health`, `/schema` — the Litestar process.
- Send the original `Host` and HTTPS scheme to the API; configure trusted proxy headers only for a proxy you control. A client-supplied `Host` must not be trusted from the open internet.
- Set a real TLS certificate. The demo cookie is `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` on HTTPS. Mutations require `X-Haven-Demo: 1` and a matching same-origin `Origin`.
- Mark HTML documents `Cache-Control: no-store` and session-specific API responses `no-store`; the local harness already does this.
- Run **one API worker**. Sessions and their locks are process-local, and the demo is bounded by `DEMO_SESSION_MAX` (default 32) and `DEMO_SESSION_IDLE_SECONDS` (default 3600).
- Keep `DEMO_SESSION_DIR` on private temporary storage and keep `DEMO_DATABASE_PATH` outside the web root. Each process writes only inside its own private `instance-<pid>-<token>` directory; startup removes only its own previous snapshots and, in a bounded pass, instance trees proven stale, leaving live servers and unrelated entries untouched.
- Do not expose the application API and the demo API on different hostnames; the browser will not send the cookie or accept the same-origin mutation header.

## Development and checks

The backend initializes its schema and applies migrations on startup. Its default database is `disaster_response.sqlite3` in the working directory; set `DATABASE_PATH` to use another file. To initialize it without starting the server, run `just schema` from `backend/`.

```sh
# Backend lint, formatting, type checks, and tests
cd backend
UV_PYTHON=3.14 uv sync --locked
just check

# Dashboard typecheck, unit tests, production build, and demo build
cd ../frontend
npm run typecheck
npm test
npm run build
VITE_DEMO_MODE=1 npm run build

# Resident app typecheck, unit tests, and Expo web export
cd ../app
npm run typecheck
npm test
npm run build:web

# Harness regression tests from the repository root (use bun test or Node 22's node --test directly)
bun run test:harness
bun run test:session-isolation
bun run test:layout        # launches headless Chrome; skipped when no Chrome is found
```

See the [backend README](backend/README.md) for API, authentication, allocation, demo sessions, and settings; the [dashboard README](frontend/README.md) for frontend information; and the [demo smoke guide](docs/demo-smoke.md) for the local one-origin harness.
