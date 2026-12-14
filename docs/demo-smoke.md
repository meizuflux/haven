# Local integrated demo smoke test (#30)

This is the repeatable local stand-in for deploying the public Haven demo. It builds the landing
page/dashboard and the resident Expo web export, mounts both next to the Litestar API on one HTTP
origin, rebuilds an isolated disposable seed database with `just demo-data`, and drives a real
headless Chromium through the anonymous walkthrough. Operator edits, broadcasts, and resident help
requests are real POST/PATCH calls against the browser's temporary server-side session. It does not
deploy anything externally and never writes to the immutable seed.

## Commands

```sh
# Run the browser walkthrough.
node scripts/demo-smoke/run.mjs

# Build both apps, rebuild the isolated demo database, and keep serving the stack until Ctrl-C.
node scripts/demo-smoke/run.mjs --serve

# Reuse the previous builds (faster when only the harness changed).
node scripts/demo-smoke/run.mjs --no-build
```

The launcher is intended to work from a clean checkout:

- It runs `npm ci --no-audit --no-fund` only in an app whose `node_modules/.bin` is missing.
- It runs `UV_PYTHON=3.14 uv sync --locked` in the backend worktree, so each checkout gets its own
  environment.
- It limits the Expo export to two Metro workers by default; override with
  `HAVEN_EXPO_MAX_WORKERS`.
- `--serve` uses the same build, database, and origin setup as the smoke test, prints the local URL,
  and stops the origin server, backend process group, and any partially started child on Ctrl-C,
  SIGTERM, or SIGHUP.

Prerequisites: Node.js 22 or newer, `just`, `uv`, and a Chromium/Chrome binary. The harness looks in
the Playwright browser cache, then common install locations; set `CHROME_PATH` to override.

The command exits nonzero on the first failed check and writes a report even when it fails during
setup, build, seeding, backend startup, baseline reads, or browser checks. A run starts by deleting
the previous report and writing a `status: "running"` report, so a crashed or early-failed run can
never leave an old pass looking current.

Run the harness lifecycle and proxy regression tests (no build, database, or browser needed):

```sh
node --test scripts/demo-smoke/run.test.mjs
```

## Failure handling

- The report identifies the run (`run_id`), the phase that failed (`stage`), and the error message.
  Successful reports use `status: "passed"`; failures use `status: "failed"` with `failed` and
  `error` fields.
- The backend must answer `/health` within 60 seconds. Override the wait for local experiments with
  `HAVEN_SMOKE_HEALTH_TIMEOUT_MS`. A process that exits before the health check fails immediately
  instead of waiting for the full timeout.
- The backend runs in its own process group. On a health timeout, spawn failure, early exit, or any
  later failure, teardown sends `SIGTERM`, then `SIGKILL` after five seconds, to the whole group so
  uv and uvicorn cannot be left holding the port.
- Teardown closes both browsers, the origin server, and the backend even when setup was only
  partially complete. Each teardown step is best effort; cleanup errors are logged and never mask
  the original failure.
- Tests can isolate a deliberately failing harness run with `HAVEN_SMOKE_RUNTIME=/tmp/...`; the
  normal runtime stays `.runtime/demo-smoke/`.

## What it builds and serves

| Origin path | Source | Notes |
| --- | --- | --- |
| `/` | `frontend/` landing + demo shell | Built with `VITE_DEMO_MODE=1`; SPA fallback for client routes |
| `/dashboard/*` | `frontend/` | Dashboard document with router basename `/dashboard` |
| `/resident/*` | `app/` Expo web export | Built with `EXPO_PUBLIC_DEMO_MODE=1` and `HAVEN_RESIDENT_BASE_URL=/resident` |
| `/api/*`, `/health`, `/schema*` | `backend/` Litestar | Proxied to an isolated uvicorn process; the browser Host header is preserved |

The resident build is also compiled with `EXPO_PUBLIC_API_SAME_ORIGIN=1`, so its HTTP client uses
relative `/api/...` URLs against the page origin instead of `http://127.0.0.1:8000`. This is the
one-origin contract required for both frames to share the demo cookie.

Each run clears Metro's transform cache before the resident export. A stale cache can omit Expo
Router's route context and emit a blank resident document (`No routes found`) even when the source
and dependencies are unchanged, which otherwise appears as the resident iframe timing out.

## Session and database isolation

The browser starts a temporary session with `POST /api/demo/session` and resets it with
`POST /api/demo/session/reset`. Both are bodyless POSTs carrying `X-Haven-Demo: 1`. The server sets
an opaque HttpOnly cookie and copies the seed into a per-session SQLite file; reads and writes for
`/api/demo/operator/...` and `/api/demo/resident/...` are bound to that copy. If a protected call
returns 401, the frontend bootstraps once through the `haven-demo-session` Web Lock and retries the
call once. Mutations also require `X-Haven-Demo: 1`; the origin access log records whether each
proxied request carried it.

Two SQLite files are used:

| File | Purpose |
| --- | --- |
| `.runtime/demo-smoke/db/demo.sqlite3` | Disposable synthetic demo seed, `DEMO_DATABASE_PATH` |
| `.runtime/demo-smoke/db/app.sqlite3` | Empty application database, `DATABASE_PATH` |

`just demo-data` recreates only the seed. The immutable public `/api/demo/disasters/...` routes stay
available for landing figures and fail closed when `DEMO_DATABASE_PATH` is unset or missing. The
browser's session copy is separate, so the seed must stay unchanged for the whole run even while
visitors edit households, shelters, broadcasts, and reports.

`app/app.config.js` supplies `experiments.baseUrl` from `HAVEN_RESIDENT_BASE_URL`. Leaving the
variable unset keeps `expo start --web` at the root for local development.

## Checks

The harness asserts:

1. The landing page renders the seeded plan comparison and its stated trade-off, exposes exactly one
   **Try Haven** entry point, a **How it works** anchor, and one **Source on GitHub** link, and its
   skip link moves focus to the main content. It does not link directly to the resident view.
2. The operator dashboard mounts at `/dashboard/` with no sign-in gate and shows **Issue evacuation
   order**.
3. **Compare plans** reaches the live nearest-vs-personalized totals for the session.
4. A household profile edit made through **Edit profile** is a real PATCH, appears after reload, and
   is read back from `/api/demo/operator/...`.
5. **Issue evacuation order** opens a confirmation dialog; the confirmation is scoped to that dialog
   rather than clicking the header button again. Success shows **Evacuation active**.
6. The resident view reads the same active order and assigned shelter from
   `/api/demo/resident/...`, with no onboarding or sign-in prompt.
7. A shelter-targeted broadcast for another shelter does not appear in the demo resident view.
8. The resident message is a real report POST; the operator sees it in **Family reports**, clicks
   **Acknowledge**, then **Resolve**, and the session API reports it resolved.
9. Reload preserves the active order and the resolved report.
10. A second browser profile sees the untouched baseline, then edits a different household without
    changing the first profile's session.
11. **Reset demo** restores browser A's copy to peace and removes its edit and report, while browser
    B's independent edit stays intact.
12. Browser B can **Issue evacuation order** and then **End evacuation**, returning to peace without
    discarding its household edit.
13. The immutable seed fingerprint is unchanged after edits, writes, reloads, resets, and ending an
    order.
14. Direct links (`/dashboard/evacuation-preview`, `/families/family_0062` redirect,
    `/resident` -> `/resident/`, `/resident/*` catch-all) resolve without error.
15. The browser used `/api/demo/session`, `/api/demo/operator/...`, and `/api/demo/resident/...`,
    requested no `/demo/*.json` seed fallback, and called no login or shared protected route.
16. Every mutating API request was a real POST/PATCH and carried `X-Haven-Demo: 1`; the session
    bootstrap/reset and the issue-order, end-order, broadcast, household, resident-report, and
    report-status writes all reached the isolated server.
17. Both builds' assets were served under `/assets/` and `/resident/_expo/` without failures.
18. There were no uncaught browser runtime exceptions.

## Evidence

The run writes:

- `.runtime/demo-smoke/report.json` — run status/stage, checks, baseline values, request log, browser errors, build paths
- `.runtime/demo-smoke/access.jsonl` — every request served by the origin, including proxy status and the demo mutation header
- `.runtime/demo-smoke/artifacts/*.png` — landing, comparison, household edit, issue order, resident, reports, second browser, reset

The request log is the network evidence for the session contract: a passing run contains session
POSTs, role-scoped demo reads and writes, no `/api/auth/login`, no shared `/api/families` or
`/api/disasters` call, and no `/demo/v1/seed.json`, `/demo/seed.v1.json`, or any other
`/demo/*.json` request. Every non-GET demo request in the log has `demo_header: "1"`.

## Demo-read isolation

`/api/demo/...` opens `DEMO_DATABASE_PATH` for every public collection, detail, and derived response.
The application database is never consulted, so a record introduced into `golden_gate_hurricane` in
the normal database cannot appear in the demo, and previews/alerts are computed only from the seeded
demo rows. When `DEMO_DATABASE_PATH` is unset or the file is missing, every public demo route returns
`404 demo_not_configured`; there is no fallback to `DATABASE_PATH`. The route also requires the
`demo_seed` marker that `just demo-data` writes, so pointing the setting at an ordinary application
database fails closed instead of exposing it.

## Build outputs and ignore rules

`frontend/dist/`, `app/dist/`, and `.runtime/` are disposable. They are covered by the existing
ignore rules (`frontend/.gitignore`, the root `dist/` rule, and `.runtime/`), so no generated build
output should be staged. The harness writes only under `.runtime/demo-smoke/`. The root
`.gitignore` also ignores `/.worktree/`, so Orca worktrees created inside the checkout stay out of
the repository status.

## Scope

This verifies the production-shaped file layout, route fallbacks, asset prefixes, same-origin session
cookie and proxying, persisted edits, reset, and independent-browser isolation on localhost over
HTTP. It does not test an HTTPS certificate, CDN, external DNS, or a deployed host. Rerun against the
final source commits before calling the deployment issue closed.
