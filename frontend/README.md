# Haven Operations dashboard

React + TypeScript + Vite dashboard for government operators managing hurricane
evacuation. The backend's OpenAPI schema is the API contract and is used to
generate the dashboard's API types. The dashboard covers family operations,
shelter management, allocation plans, operational alerts, official updates, and
reports.

The interface is a dark, map-first design. The Command center opens on a live
map of shelters (each ring shows how full a shelter is), households and family
reports, with a "Needs action" list of critical alerts and help requests beside
it. Map tiles come from OpenStreetMap and are darkened in CSS, so no tile API key
is needed. Styles live in `src/styles.css`, scoped under the `.hx` root.

The Logistics section contains preview-only WIP screens for Needs, Dispatch,
and Inventory. Shelter names, reserved capacity, resource availability, and update
times use the shelters already loaded from the API. Example requests and delivery
stages are generated from that shelter data; controls are disabled and no logistics
API calls or changes are saved. Stock quantities are shown as not tracked because
shelters only report availability labels.

## Run

Live authenticated operations are the default:

```sh
cd ../backend && just demo-data && just dev
```

```sh
cd frontend
npm install
npm run dev
```

Open http://localhost:5173 and sign in with an operator account (such as `gov@gov.com` / `gov` after `just demo-data`). Vite proxies `/api` to `http://127.0.0.1:8000` by default.

To run the anonymous public demo and the operator/resident shell locally, seed the isolated demo database and set `VITE_DEMO_MODE=1`:

```sh
cd ../backend && just demo-seed && just demo-dev
```

```sh
cd frontend
VITE_DEMO_MODE=1 npm run dev
```

In demo mode, reads and writes go through a per-browser server session. The first request creates a temporary SQLite copy of the isolated `demo.sqlite3` fixture and sets an opaque HttpOnly cookie; the operator frame uses `/api/demo/operator/...` and the resident frame uses `/api/demo/resident/...`. Household, shelter, broadcast, report, and plan-affecting edits are real writes to that browser's disposable copy; while the scenario is at peace those edits recompute assignments there just like live mode, and once an evacuation order is active the published ledger stays fixed until an operator reviews and publishes a new allocation draft. The seeded file and other browser profiles stay untouched. Refresh and same-profile tabs resume that copy, and **Reset demo** replaces only that copy through `/api/demo/session/reset`. Browser storage keeps local UI preferences only, not the scenario.

The landing page lives at `/` with one **Try Haven** action that opens the operator shell at `/demo/operator`; switch to **Resident view** in the shell for `/demo/resident`. The dashboard is mounted at `/dashboard/*` and the resident web build at `/resident/*`.

To run the complete demo (landing, dashboard, resident export, and isolated seed) on one origin without separate dev servers, use the local launcher from the repository root:

```sh
node scripts/demo-smoke/run.mjs --serve
```

It installs missing npm dependencies from the lockfile, rebuilds both web bundles, prints the local
URL, and stops the origin server and backend on Ctrl-C. The browser walkthrough runs with
`node scripts/demo-smoke/run.mjs`. The separate `expo start --web` resident dev port is a different
origin, so it cannot share the shell's cookie/session; see `docs/demo-shell.md`.

Run `npm run typecheck` to type-check, `npm test` for the dashboard unit tests,
or `npm run build` to type-check and build the dashboard (`VITE_DEMO_MODE=1 npm run build` for the demo build). Node.js 22 or newer is required for CI and the full demo harness; the package itself declares `>=20`.

## API types

The Litestar CLI generates TypeScript definitions from the backend's OpenAPI
schema. Regenerate them after changing an API response or request shape:

```sh
cd backend
just schema-typescript
```

This writes `frontend/src/api/api-specs.ts`. Friendly aliases and dashboard-only
additions live in `frontend/src/api/types.ts`.
