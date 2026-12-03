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
| `/` | `frontend/` landing + demo shell | Built with `VITE_DEMO_MODE=1`; SPA fallback for client routes |
| `/dashboard/*` | `frontend/` | Dashboard document with router basename `/dashboard` |
| `/resident/*` | `app/` Expo web export | Built with `EXPO_PUBLIC_DEMO_MODE=1` and `HAVEN_RESIDENT_BASE_URL=/resident` |
| `/api/*`, `/health`, `/schema*` | `backend/` Litestar | Proxied to an isolated uvicorn process |

The resident build is also compiled with `EXPO_PUBLIC_API_SAME_ORIGIN=1`, so its HTTP client uses
relative `/api/...` URLs against the page origin instead of `http://127.0.0.1:8000`. This is the
one-origin contract required for both frames to share `localStorage`.

The demo reads only the isolated, read-only routes under `/api/demo/...`. It never signs in, creates
a session, or writes to the database; initiate publishes only to the browser overlay. The protected
`/api/families...` and operator preview routes stay closed (401 without a token), and the ordinary
`/api/disasters` surface reads a separate application database.

Two SQLite files are used:

| File | Purpose |
| --- | --- |
| `.runtime/demo-smoke/db/demo.sqlite3` | Disposable synthetic demo seed, `DEMO_DATABASE_PATH` |
| `.runtime/demo-smoke/db/app.sqlite3` | Empty application database, `DATABASE_PATH` |

`just demo-data` recreates only the demo file. Demo routes fail closed (`404 demo_not_configured`)
when `DEMO_DATABASE_PATH` is unset or missing, so a deployment without the disposable source cannot
serve anonymous demo data. The browser only writes visitor edits to a browser overlay, so the seeded
demo database must stay unchanged for the whole run.

`app/app.config.js` supplies `experiments.baseUrl` from `HAVEN_RESIDENT_BASE_URL`. Leaving the
variable unset keeps `expo start --web` at the root for local development.

## Checks

The harness asserts:

1. The landing page renders the hero, both entry links, and the demo facts.
2. Demo reads are isolated to `DEMO_DATABASE_PATH`: the empty application database stays empty,
   a non-demo disaster is 404, and the protected family/preview routes are 401 without a token.
3. The operator dashboard mounts inside the shell at `/dashboard/` with no sign-in gate.
4. The evacuation comparison returns the live demo totals (Haven 0 unmet vs nearest-shelter 450).
5. Initiate publishes a critical broadcast and changes the browser's phase to active.
6. The resident view shows the broadcast above the same assigned shelter as the API plan, with no
   onboarding prompt.
7. Reload preserves the active order in both frames, and switching views keeps it.
8. A second browser profile still sees the peace baseline (independent `localStorage`).
9. Reset restores both frames to peace without removing the assigned shelter.
10. The demo baseline fingerprint is unchanged after the walkthrough and reset.
11. Plan-affecting edits (`Recompute all plans`, `Edit profile`) are disabled in demo mode.
12. Shelter-targeted broadcasts for another shelter (`shelter_08`) do not appear in the demo resident view (`shelter_01`).
13. Resident help messages reach the operator `Family reports` queue and clear on reset.
14. Direct links (`/dashboard/evacuation-preview`, `/families/family_0062` redirect, `/resident` -> `/resident/`, `/resident/*` catch-all) resolve without error.
15. The browser made only GET requests to `/api/demo/...` and requested no `/demo/*.json` seed
    fallback; no login, initiate, family write, or application-database read reached the server.
16. Both builds' assets were served under `/assets/` and `/resident/_expo/` without failures.
17. There were no uncaught browser runtime exceptions or console errors.

## Evidence

The run writes:

- `.runtime/demo-smoke/report.json` — checks, baseline values, request log, browser errors, build paths
- `.runtime/demo-smoke/access.jsonl` — every request served by the origin, including proxy status
- `.runtime/demo-smoke/artifacts/*.png` — landing, comparison, initiated, resident, second browser, reset

The request log is the network evidence for the isolated contract: a passing run contains only GET
requests to `/api/demo/...`, with no `/api/auth/login`, no write method, no application-database
read, and no `/demo/v1/seed.json`, `/demo/seed.v1.json`, or any other `/demo/*.json` request.

## Demo-read isolation

`/api/demo/...` opens `DEMO_DATABASE_PATH` for every collection, detail, and derived response. The
application database is never consulted, so a record introduced into `golden_gate_hurricane` in the
normal database cannot appear in the demo, and previews/alerts are computed only from the seeded
demo rows. When `DEMO_DATABASE_PATH` is unset or the file is missing, every demo route returns
`404 demo_not_configured`; there is no fallback to `DATABASE_PATH`. The route also requires the
`demo_seed` marker that `just demo-data` writes, so pointing the setting at an ordinary application
database fails closed instead of exposing it. `just demo-data` seeds the demo file without creating
a second seed artifact.

## Build outputs and ignore rules

`frontend/dist/`, `app/dist/`, and `.runtime/` are disposable. They are covered by the existing
ignore rules (`frontend/.gitignore`, the root `dist/` rule, and `.runtime/`), so no generated build
output should be staged. The harness writes only under `.runtime/demo-smoke/`.

## Scope

This verifies the production-shaped file layout, route fallbacks, asset prefixes, same-origin API
proxying, anonymous browser state, reset, and independent-browser isolation on localhost over HTTP.
It does not test an HTTPS certificate, CDN, external DNS, or a deployed host. Rerun against the final
source commits before calling the deployment issue closed.
