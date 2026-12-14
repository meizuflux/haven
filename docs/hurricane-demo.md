# Hurricane evacuation demo

Haven is now a hurricane evacuation app. This document is the add-on contract for the live demo:
a hurricane status (peace or active), an "Initiate hurricane" control, an evacuation preview that
compares Haven's personalized allocation with the old nearest-shelter approach, and the household
app's reaction. It extends the existing API; no existing endpoint changes shape.

## Runtime and storage

The backend supports **Python 3.14 only** (`>=3.14,<3.15`). Install it with
`UV_PYTHON=3.14 uv sync --locked` from `backend/`; `uv.lock` and the CI workflow pin the same
runtime.

The interactive demo is written to a private server-side SQLite copy per browser profile, not to a
browser overlay. `POST /api/demo/session` creates or resumes an opaque HttpOnly session cookie;
`POST /api/demo/session/reset` replaces only that profile's copy. Both are bodyless and require
`X-Haven-Demo: 1`; a cross-site `Sec-Fetch-Site` or mismatched `Origin` is rejected. The immutable seed
at `DEMO_DATABASE_PATH` is opened read-only, verified through its `demo_seed` marker and version,
copied with SQLite's backup API, and never modified. Missing or expired cookies return `401` and
never fall back to the application database. See
[anonymous demo sessions](../backend/README.md#anonymous-demo-sessions) for settings, expiry, and
the copy limit.

The household app used by the public demo is the same Expo project as the native app. The native
quick start is in [`app/README.md`](../app/README.md#run-it); production serves its web export under
`/resident/` on the same origin as the dashboard and API.

## Demo flow

1. **Peace.** The government dashboard is all green: "All clear — no active hurricane." Shelters are
   on standby, households are registered, and Haven keeps their personalized plans pre-computed.
   The household app shows the household's plan and the needs Haven has on file.
2. **Preview evacuation.** The operator opens the preview. Every household animates from home to its
   destination (a simulation, straight-line paths). A toggle switches between **Nearest shelter**
   and **Haven personalized**. Side-by-side metrics show unmet needs (medication, medical staff,
   wheelchair access, pets, special care), people over capacity, overcrowded and idle shelters,
   utilization and travel. Clicking a need highlights the affected households.
3. **Initiate hurricane.** One click: the status becomes active, a critical evacuation broadcast goes to
   all households, and the personalized assignments are published. The dashboard turns to operations
   mode. The household app shows the evacuation broadcast as its latest official instruction, above
   the household's shelter, on its next refresh (every 30 seconds).
4. **Stop disaster.** Returns to peace and removes the demo run's broadcast and activity, so the demo
   can be rehearsed again. Household profiles and shelters are kept.

The comparison reports measured trade-offs. Personalized allocation can increase travel while
removing unmet needs and overcrowding. Supply labels are availability signals, not inventory; the
demo never invents quantities or costs.

## API add-on

All paths are under `/api`. Errors use the existing `{"error": {"code", "message"}}` envelope.
`404 disaster_not_found` applies to every path below. In the anonymous demo, the operator client
maps these calls to `/api/demo/operator/...` and the household client maps them to
`/api/demo/resident/...`; both namespaces read and write the same per-browser session copy. The
public `/api/demo/...` preview routes stay anonymous and read-only.

### Hurricane status

Stored in table `hurricane_status` (migration 4). A disaster with no row is in `peace`.

```
HurricaneStatus = {
  "disaster_id": str,
  "phase": "peace" | "active",
  "hurricane": {"name": str, "category": int} | null,   # null in peace
  "started_at": str | null,                             # ISO timestamp; null in peace
  "updated_at": str | null                              # null if never initiated
}
```

| Method and path | Auth | Result |
| --- | --- | --- |
| `GET /disasters/{disaster_id}/hurricane` | Public | `200 HurricaneStatus` |
| `POST /disasters/{disaster_id}/hurricane/initiate` | Operator | `200 HurricaneStatus` (active) |
| `POST /disasters/{disaster_id}/hurricane/reset` | Operator | `200 HurricaneStatus` (peace) |

**Initiate** body (all optional): `{"name": str (1–60 chars, default "Hurricane Delia"), "category": int 1–5 (default 4)}`.
`409 hurricane_already_active` if already active. In one transaction it:

1. stores the active status with name, category and `started_at`;
2. publishes a critical broadcast to all households — title `"{name} evacuation order"`, message
   `"Category {category} hurricane. Mandatory evacuation for {affected_area}. Open Haven for your
   personalized shelter assignment and follow instructions from local officials."` — and records its
   `update_published` activity exactly as `POST /disasters/{id}/updates` does;
3. records activity `hurricane_initiated` (ref kind `disaster`, ref id the disaster id), summary
   `"{name} (Category {category}) initiated: personalized assignments published to {n} households"`.

Assignments are not recomputed here: `current_assignments` is already kept current by every
family/shelter change and at startup, so publishing is instant.

**Reset** is idempotent. It deletes the status row, the broadcast created by initiate (and its
`broadcast_targets` row and activity entries), and the disaster's `hurricane_initiated` activity.

### Evacuation preview (nearest shelter vs. personalized)

`GET /disasters/{disaster_id}/evacuation/preview` — operator only, read-only, works in either phase.
`personalized` is the stored assignment (`current_assignments`), i.e. exactly what initiate publishes.
`naive` is computed on the fly: each household goes to the geographically closest shelter whose
status is `open` or `full` (ties by shelter id), ignoring needs, capacity and supplies.

```
EvacuationPreview = {
  "disaster_id": str,
  "generated_at": str,
  "households": [{
    "family_id": str,
    "location": {"latitude": float, "longitude": float},
    "people": int,
    "has_car": bool,
    "requirements": [Requirement],        # this household's needs, in REQUIREMENTS order
    "naive": Destination,
    "personalized": Destination
  }],
  "naive": EvacuationMetrics,
  "personalized": EvacuationMetrics
}
Destination = {"shelter_id": str | null, "distance_km": float | null, "unmet": [Requirement]}
Requirement = "medication" | "medical_staff" | "wheelchair_accessible" | "pets" | "child_friendly" | "special_care"
EvacuationMetrics = {
  "households": int,
  "people": int,
  "unassigned_households": int,
  "households_with_needs": int,          # households with at least one requirement
  "unmet_households": int,               # households whose destination lacks at least one requirement
  "needs": [{"requirement": Requirement, "households": int, "unmet_households": int}],  # all six, REQUIREMENTS order
  "people_over_capacity": int,           # sum over shelters of max(0, people - total_people)
  "overcrowded_shelters": int,           # shelters with people > total_people
  "idle_shelters": int,                  # open shelters with total_people > 0 and nobody assigned
  "max_utilization": float | null,       # people / total_people over open shelters with total_people > 0
  "min_utilization": float | null,
  "travel": {"mean_km": float | null, "p95_km": float | null, "max_km": float | null,
             "total_km": float, "no_car_mean_km": float | null},
  "shelters": [{"shelter_id": str, "name": str, "people": int, "total_people": int,
                "utilization": float | null, "people_over_capacity": int, "unmet_households": int}]
}
```

`REQUIREMENTS` order is `medication, medical_staff, wheelchair_accessible, pets, child_friendly,
special_care`. A household's requirements and a destination's unmet list use the same rules as the
allocator's `compatibility_mismatches` (medication means an immediate-medication need at a shelter
whose medication label is not `available` or `limited`).

### Offline comparison script

```sh
cd backend
just compare-naive                                   # synthetic fixture, fresh personalized solve
just compare-naive --database disaster_response.sqlite3   # stored assignments, read-only
just compare-naive --json comparison.json            # also write the full comparison
```

## Running the demo

The shortest path is the isolated one-origin command. It builds the landing page, dashboard, and
resident Expo web export, seeds disposable files under `.runtime/demo-smoke/db/`, prints the local
URL, and serves `/`, `/dashboard/`, `/resident/`, and `/api/` until you press Ctrl-C:

```sh
node scripts/demo-smoke/run.mjs --serve
```

The complete browser walkthrough is `node scripts/demo-smoke/run.mjs` (see
[demo smoke](demo-smoke.md)); neither command deploys anything.

For separate development servers:

```sh
cd backend
just demo-data                                 # destructive: rebuilds the disposable demo database
just dev                                       # API on http://127.0.0.1:8000
cd ../frontend && npm run dev                  # dashboard on http://localhost:5173
cd ../app && npm start                         # household app on http://localhost:8081 (press w)
```

Those separate servers run the live authenticated apps. The anonymous demo shell additionally
needs `VITE_DEMO_MODE=1`, `EXPO_PUBLIC_DEMO_MODE=1`, and `DEMO_DATABASE_PATH`; see
[demo shell](demo-shell.md). `node scripts/demo-smoke/run.mjs --serve` configures all of it.

**Stop the API before running `just demo-data` or any other command that replaces a database.**
`just demo-data` deletes and recreates `DATABASE_PATH` (or `DEMO_DATABASE_PATH` when set) and
discards its accounts, records, and sessions. `just demo-seed` rebuilds only the isolated demo seed.
`just schema` is non-destructive. From a clean checkout, `node scripts/demo-smoke/run.mjs --serve`
avoids touching either configured database.

Sign in to the dashboard as `gov@gov.com` (password `gov`) and to the household app as
`family@family.com` (password `family`). Then: show the green peace dashboard and the household's plan on the phone →
**Preview evacuation**, play "Nearest shelter" and point at the red households and the
over-capacity shelters → switch to "Haven personalized" → **Initiate hurricane** (the phone shows the
evacuation order within 30 seconds) → **Stop disaster** to rehearse again. Keep the
dashboard tab in front while the animation plays; browsers pause animation in background tabs.

The anonymous demo resident is `family_0062` (the same household the resident web demo opens). Its
help reports are available at `/api/demo/resident/families/family_0062/reports` and in the
operator report queue.

The initiate broadcast is stored with an explicit `{"type": "all"}` target so reset can find and
remove it; families see it like any broadcast to all households.

## Demo household

`just demo-data` also gives `family@family.com` a household profile: 2 adults, 1 child, a pet,
immediate medication (insulin), a wheelchair-accessible entrance need and no car, placed where the
nearest shelter has no medical staff or medication. Nearest-shelter routing would fail them; Haven's
plan sends them to a shelter that supports every need. The anonymous demo resident is the synthetic
`family_0062`; it is a separate record in the disposable seed.

## Production one-origin deployment

The public demo must be served over HTTPS from one origin, because both frames share one session
cookie and the same-origin mutation header is required. Mount the landing page and dashboard at
`/`, the dashboard client at `/dashboard/`, the Expo web export at `/resident/`, and redirect `/app/`
and `/app/*` to `/resident/`. Proxy `/api/`, `/health`, and `/schema` to the single Litestar process.

- Terminate TLS in front of the API and forward the original `Host`; do not trust unchecked
  `X-Forwarded-*` headers from the open internet.
- The session cookie is `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` on HTTPS. Session-bound
  API responses are `Cache-Control: no-store`; HTML documents should be `no-store` as well.
- Run one API worker. The session registry and locks are in-process, with `DEMO_SESSION_MAX`
  (default 32) and `DEMO_SESSION_IDLE_SECONDS` (default 3600) bounds. Copies are removed on restart.
- Keep `DEMO_DATABASE_PATH` outside the web root and point `DEMO_SESSION_DIR` at private temporary
  storage that contains no seed or application database.
- Do not expose the application API or resident build on a second hostname; the browser cookie and
  the same-origin check would not apply.
