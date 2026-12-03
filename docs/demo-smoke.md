# Local integrated demo smoke test (#30)

This is the repeatable local stand-in for deploying the public Haven demo. It builds the landing
page/dashboard and the resident Expo web export, mounts both next to the Litestar API on one HTTP
origin, rebuilds an isolated disposable database with `just demo-data`, and drives a real headless
Chromium through the anonymous walkthrough. It does not deploy anything externally.

## Command

```sh
# Build both apps, rebuild the isolated demo database, and run the browser walkthrough.
node scripts/demo-smoke/run.mjs

# Reuse the previous builds (faster when only the harness changed).
node scripts/demo-smoke/run.mjs --no-build
```

Prerequisites: Node.js 22 or newer, `just`, `uv`, `npm install` already run in `frontend/` and
`app/`, and a Chromium/Chrome binary. The harness looks in the Playwright browser cache, then
common install locations; set `CHROME_PATH` to override.

The command exits nonzero on the first failed check and writes a report even when it fails.

## What it builds and serves

| Origin path | Source | Notes |
| --- | --- | --- |
| `/` | `frontend/` landing + demo shell | SPA fallback for client routes |
| `/dashboard/*` | `frontend/` | Dashboard document with router basename `/dashboard` |
| `/resident/*` | `app/` Expo web export | Built with `HAVEN_RESIDENT_BASE_URL=/resident`; assets stay under `/resident/` |
| `/api/*`, `/health`, `/schema*` | `backend/` Litestar | Proxied to an isolated uvicorn process |

The resident build is also compiled with `EXPO_PUBLIC_API_SAME_ORIGIN=1`, so its HTTP client uses
relative `/api/...` URLs against the page origin instead of `http://127.0.0.1:8000`. This is the
one-origin contract required for both frames to share `localStorage`.

The disposable database is `.runtime/demo-smoke/db/demo.sqlite3`. `just demo-data` recreates it and
the browser only writes visitor edits to a browser overlay, so the seeded database must stay
unchanged for the whole run.

`app/app.config.js` supplies `experiments.baseUrl` from `HAVEN_RESIDENT_BASE_URL`. Leaving the
variable unset keeps `expo start --web` at the root for local development.

## Checks

The harness asserts:

1. The landing page renders the hero, both entry links, and the demo facts.
2. The operator dashboard mounts inside the shell at `/dashboard/`.
3. The evacuation comparison returns the live API totals (Haven 0 unmet vs nearest-shelter 450).
4. Initiate publishes a critical broadcast and changes the browser's phase to active.
5. The resident view shows the broadcast above the same assigned shelter as the API plan.
6. Reload preserves the active order in both frames, and switching views keeps it.
7. A second browser profile still sees the peace baseline (independent `localStorage`).
8. Reset restores both frames to peace without removing the assigned shelter.
9. The seeded API baseline fingerprint is unchanged after the walkthrough and reset.
10. The browser made same-origin `/api` calls and requested no `/demo/*.json` seed fallback.
11. Both builds' assets were served under `/assets/` and `/resident/_expo/` without failures.
12. There were no uncaught browser runtime exceptions.

## Evidence

The run writes:

- `.runtime/demo-smoke/report.json` — checks, baseline values, request log, browser errors, build paths
- `.runtime/demo-smoke/access.jsonl` — every request served by the origin, including proxy status
- `.runtime/demo-smoke/artifacts/*.png` — landing, comparison, initiated, resident, second browser, reset

The request log is the network evidence for the seed contract: a passing run contains
`POST /api/auth/login` and the `/api/disasters`, `/api/families/family_0062`,
`/api/families/family_0062/plan` reads, and no `/demo/v1/seed.json`, `/demo/seed.v1.json`, or any
other `/demo/*.json` request.

## Build outputs and ignore rules

`frontend/dist/`, `app/dist/`, and `.runtime/` are disposable. They are covered by the existing
ignore rules (`frontend/.gitignore`, the root `dist/` rule, and `.runtime/`), so no generated build
output should be staged. The harness writes only under `.runtime/demo-smoke/`.

## Scope

This verifies the production-shaped file layout, route fallbacks, asset prefixes, same-origin API
proxying, anonymous browser state, reset, and independent-browser isolation on localhost over HTTP.
It does not test an HTTPS certificate, CDN, external DNS, or a deployed host. Rerun against the final
source commits before calling the deployment issue closed.
