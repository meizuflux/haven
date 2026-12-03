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

To run the anonymous public demo landing and single-tab shell locally, seed the isolated demo database and set `VITE_DEMO_MODE=1`:

```sh
cd ../backend && just demo-seed && just demo-dev
```

```sh
cd frontend
VITE_DEMO_MODE=1 npm run dev
```

In demo mode, reads use the public `/api/demo/...` views over the isolated `demo.sqlite3` fixture, visitor edits live in this browser profile under `haven.demo.scenario.v1`, and plan-affecting edits are disabled so precomputed assignments stay consistent. The landing page lives at `/`, the dashboard at `/dashboard`, and the single-tab shell at `/demo/operator`.

Run `npm run typecheck` to type-check, `npm test` for the browser-store tests,
or `npm run build` to type-check and build the dashboard (`VITE_DEMO_MODE=1 npm run build` for the demo build).

## API types

The Litestar CLI generates TypeScript definitions from the backend's OpenAPI
schema. Regenerate them after changing an API response or request shape:

```sh
cd backend
just schema-typescript
```

This writes `frontend/src/api/api-specs.ts`. Friendly aliases and dashboard-only
additions live in `frontend/src/api/types.ts`.
