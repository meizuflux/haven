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

Start the seeded demo API (`cd ../backend && just demo-data && just dev`), then run:

```sh
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. The public demo has no sign-in and no embedded
credentials: reads use the public `/api/demo/...` views over the `just demo-data`
fixture. Visitor edits live in this browser profile under
`haven.demo.scenario.v1`; reset clears them without changing the seeded database.
The landing page lives at `/`, the dashboard at `/dashboard`, and the single-tab
shell at `/demo/operator`.

Run `npm run typecheck` to type-check, `npm test` for the browser-store tests,
or `npm run build` to type-check and build the dashboard.

## API types

The Litestar CLI generates TypeScript definitions from the backend's OpenAPI
schema. Regenerate them after changing an API response or request shape:

```sh
cd backend
just schema-typescript
```

This writes `frontend/src/api/api-specs.ts`. Friendly aliases and dashboard-only
additions live in `frontend/src/api/types.ts`.
