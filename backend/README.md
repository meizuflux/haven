# Haven API

Litestar REST API backed by async APSW/SQLite, managed with [uv](https://docs.astral.sh/uv/).

Python 3.14 is the only supported runtime. `pyproject.toml` declares `>=3.14,<3.15`, `.python-version`
selects 3.14 for uv, and `uv.lock` is committed. The suite is not validated on older interpreters;
Python 3.13.5 previously failed to import `apsw.AsyncConnection` in `auth.py`.

```sh
cd backend
UV_PYTHON=3.14 uv sync --locked
just dev
```

The CI workflow in `.github/workflows/backend.yml` performs a clean locked install, runs lint,
format and type checks, runs the test suite on Python 3.14, then seeds a disposable demo database,
starts the API and checks `/health` plus the anonymous demo bootstrap and a session-scoped resident
read. The same workflow also runs the dashboard and resident app checks on Node.js 22 and the
harness tests with Bun.

Run the development checks with `just check`. The individual recipes are `just lint`,
`just format-check`, `just typecheck`, and `just test`; use `just format` to apply Ruff formatting.

The API listens on `http://127.0.0.1:8000`. Check `GET /health` or visit `/schema` for Swagger UI or `/schema/openapi.json` for the generated OpenAPI document. The Swagger UI loads its assets from a CDN and needs internet access. Run tests with `just test`.

Use `just prod` to run without reload (configure `HOST`, `PORT`, and `WEB_CONCURRENCY` through environment variables). Keep `WEB_CONCURRENCY=1` when serving the anonymous demo: session copies and their locks are process-local. Run `just schema` to create missing tables without starting the server. Run `just` to list all recipes.

Database operations use APSW’s async interface. Password hashing runs off the event loop.

On startup, the application creates the base tables in `src/haven/schema.sql`, applies versioned database migrations, and reconciles existing plans with the allocation ledger before serving requests. The current schema version is 6; migration 6 defensively creates the `reports` table and its family/created index for older databases, and no migration rewrites stored family or shelter JSON. The default database is `disaster_response.sqlite3` in the current working directory; set `DATABASE_PATH` to change it. Run `just schema` to perform the same database setup without starting the server.

## Authentication

All application routes use the `/api` prefix. Register a family account with `POST /api/auth/register` using `{"email":"family@example.com","password":"..."}` (at least 8 characters). Public registration never accepts a role. Sign in with the same JSON at `POST /api/auth/login`; send the returned opaque token as `Authorization: Bearer <token>` to `GET /api/me` and `POST /api/auth/logout`. Sessions expire after 24 hours and logout revokes the current session. A newly registered user has `family_id: null` until a family profile is created.

To create an operator, run `just create-operator` locally and enter credentials interactively. Login attempts are limited to five per account and 50 per direct client IP in a 15-minute window; successful login clears the account counter, while the IP counter remains. The production recipe disables forwarded headers; behind a proxy, configure trusted proxy handling before relying on client-IP limits. Passwords use Argon2id with random salts, and only hashes of session tokens are stored.

Family profiles, plans, and report submissions require the owning family's bearer token or an operator token. Shelter edits, official update publishing, report listings and report status changes require an operator token. Disaster, shelter, and official update listings are public.

Existing accounts created with the earlier scrypt implementation cannot sign in; recreate those development accounts.

## Demo data

With the API stopped, run `just demo-data` to delete and recreate the configured SQLite database (`DATABASE_PATH`, default `disaster_response.sqlite3`). Set `DEMO_DATABASE_PATH` to seed a dedicated disposable demo file instead; the recipe uses that path as the seed target while the application database stays separate. Both `just demo-data` and `just demo-seed` refuse to overwrite an existing non-empty database that lacks the Golden Gate `demo_seed` marker unless `HAVEN_DEMO_DATA_FORCE=1` is set. Every run starts fresh, discarding all existing records, edits, accounts, and sessions. The command creates a family account (`family@family.com`, password `family`) and a government operator (`gov@gov.com`, password `gov`). These fixed passwords are for the disposable local demo only. Restart the API and sign in.

The anonymous public preview reads only `/api/demo/...`. Those routes open `DEMO_DATABASE_PATH` read-only and fail closed with `404 demo_not_configured` when it is unset, not a regular SQLite file, or lacks the `demo_seed` marker written by `just demo-data`/`just demo-seed`; they never fall back to `DATABASE_PATH`. This isolates the published collections, details, plans, reports, activity, alerts, shelters, updates, hurricane status, and evacuation preview from records in the application database, even when both use the `golden_gate_hurricane` ID. The protected `/api/demo/operator/...` and `/api/demo/resident/...` namespaces read and write a per-browser copy of that verified seed. `just demo-seed` seeds a separate local `demo.sqlite3` file by default, and `just demo-dev` runs the development server with `DATABASE_PATH=disaster_response.sqlite3` and `DEMO_DATABASE_PATH=demo.sqlite3`.

### Anonymous demo sessions

The interactive demo is server-scoped, not a browser overlay. A browser profile receives one
opaque `haven_demo_session` cookie from `POST /api/demo/session` (bodyless; `204`). The cookie is
`HttpOnly`, `SameSite=Lax`, `Path=/`, has a bounded `Max-Age`, and is `Secure` when the request is
HTTPS. Sending the same cookie again resumes that browser profile's copy; refresh and same-profile
tabs therefore share one scenario. `POST /api/demo/session/reset` replaces only that session's copy
with a fresh seed snapshot. Missing or expired cookies receive `401 unauthorized`; there is no
fallback to the application database.

Every demo mutation, including the session bootstrap and reset, must send `X-Haven-Demo: 1`. A
present `Sec-Fetch-Site` must be `same-origin` or `none`; otherwise, when `Origin` is present it must
match the request's own scheme and `Host`. This stays compatible with a development proxy that
rewrites `Host` while keeping the browser's first-party classification. The demo must be served from the same origin as the
dashboard and resident web builds so the cookie and custom header are first-party. Run one API
worker: the session registry and its locks are process-local.

| Method and path | Session | Behavior |
| --- | --- | --- |
| `GET /api/demo/...` | Not required | Immutable, read-only preview used by the landing page. |
| `POST /api/demo/session` | Optional | Create or resume this profile's isolated copy. |
| `POST /api/demo/session/reset` | Required | Replace only this profile's copy. |
| `/api/demo/operator/...` | Required | Operator identity against the session copy. |
| `/api/demo/resident/...` | Required | Household identity restricted to `family_0062`, including its reports and current hurricane status. |

Snapshots are created with SQLite's online backup API from `DEMO_DATABASE_PATH` opened read-only.
The seed must contain the `demo_seed` marker for `golden_gate_hurricane` at the expected
`seed_version`; a missing, outdated, aliased, or invalid seed fails closed with
`404 demo_not_configured`. The seed is never written. Each session copy is private (`0700`
directory, `0600` file) and is used for reads, writes and allocation in that request.

Settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DEMO_DATABASE_PATH` | unset | Immutable seed for the public demo. Required for any demo session. |
| `DEMO_SESSION_DIR` | `$TMPDIR/haven-demo-sessions-<uid>` | Dedicated storage root. Each process writes only below its private `instance-<pid>-<token>` child. |
| `DEMO_SESSION_IDLE_SECONDS` | `3600` | Idle lifetime before a copy is discarded. |
| `DEMO_SESSION_MAX` | `32` | Maximum live copies; further visitors receive `503 demo_busy`. |

Every process creates a private owner-only `instance-<pid>-<token>` directory below
`DEMO_SESSION_DIR`, records its PID and process start time in an instance marker, and writes all
of its disposable copies inside it. On startup it removes only its own previous snapshots and, in
a bounded pass, instance trees whose marker proves the owning Haven process is gone (PID reuse is
detected with the recorded start time). Live servers and any unrecognized directories, including
unrelated `session-*` entries, are left untouched. Idle copies still expire after
`DEMO_SESSION_IDLE_SECONDS`. Never point `DEMO_SESSION_DIR` at a directory that contains the seed
or application database; startup refuses that configuration. The registry, locks and cleanup are
process-local, so keep one API worker as described above.

The script creates a fictional active hurricane in **Golden Gate Estates, Naples**, 1,000 synthetic households at distinct real houses, nine simulated shelter hubs at public school and community sites, allocated plans, and an official demo update. Synthetic family accounts cannot sign in. The demo family account (`family@family.com`, password `family`) owns one extra household (`demo_family_resident`: 2 adults, 1 child, 1 pet, insulin, a wheelchair-accessible entrance need, no car) placed at `DEMO_FAMILY_LOCATION`, where the nearest shelter has no medical staff so nearest-shelter routing fails it while Haven's plan assigns a compatible shelter; `backend/tests/test_demo_data.py` verifies that mismatch. Register a new account to exercise profile creation independently. The household characteristics, shelter operations, capacities, capabilities, and supplies are fictional; these records do not describe actual residents or current shelter availability.

Household profiles use a repeatable random sample (seed 42), shuffled across the house locations. Sizes range from one to eight people, including single adults, single parents, couples, families with children, and larger households. Car access, pets, medication urgency, accessibility needs, and other care needs vary across profiles, with specific notes about dogs/cats, prescription refills, walkers/wheelchairs, infant supplies, allergies, and power-dependent equipment. Structured mobility, step-free access, equipment power, refrigeration, pickup need, and pet counts come from a separate deterministic stream, while shelter support counts are explicit finite fixture values rather than values inferred from labels or prose. Guaranteed examples include a four-person household with a car and dog, a single adult without a car who needs mobility and medication assistance, and a multi-need wheelchair household. The distribution is designed for demo coverage rather than population estimates; seeding generates current plans for every household.

House locations come from Collier County's current single-family address points on Estates roads. Every selected point was checked to intersect a distinct 2025 building footprint. Nearby campuses are consolidated into Palmetto Ridge/Corkscrew and Cypress Palm/Sabal Palm hubs; Big Cypress and Max Hasse share a community hub. Estates Elementary is retained. Five additional destinations are Big Corkscrew Island Regional Park, Estates Branch Library, Palmetto Elementary, Bear Creek Elementary, and Greater Naples Fire Rescue Station 74. Coordinates come from county address points, with facility references recorded per hub. These public locations are simulated destinations for the exercise, not confirmed operational shelters. The fixture and its source links are in [`src/haven/data/golden_gate_estates.json`](src/haven/data/golden_gate_estates.json). Seeding works offline. To deliberately refresh the source snapshot, run `python scripts/refresh_demo_locations.py` with network access; review the resulting fixture before committing it.

The simulated shelter capacity totals 6,000. Shelter hubs have stable IDs and explicit simulated capacities/capabilities. To update an existing demo network while keeping accounts, households, reports, and plan history, preview with `uv run --locked python -m haven.refresh_demo_shelters`, then add `--apply`. The command requires the demo `demo_seed` marker, refuses a database whose demo hurricane operation is active, and with `--apply` writes a consistent SQLite backup under `.runtime/demo-shelter-backups/` (override with `--backup-dir`) before changing curated demo sites only; merged legacy site rows are removed only after their households are reassigned atomically. Use `just demo-data` when a complete disposable reset is intended. Disaster creation is otherwise outside the REST contract.

## Disaster response API

All paths below start with `/api`. Handlers are grouped in `haven/routers`, with shared authorization in `api_common.py` and native async APSW connections in `db.py`.

CORS allows all origins by default; set `CORS_ORIGINS` to a comma-separated list to restrict it.

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/disasters` | List active disasters. |
| GET | `/families?disaster_id=...` | List family profiles for a disaster (operator only; paginated). |
| GET | `/disasters/{disaster_id}/plans` | List latest family plans for a disaster (operator only; paginated). |
| POST | `/families` | Create the signed-in family's profile (one per account). |
| GET, PATCH | `/families/{family_id}` | Read or merge changes into a family profile. |
| GET | `/families/{family_id}/reports` | List that household's reports, newest first (family owner or operator only). |
| GET | `/shelters?disaster_id=...` | List shelters for a disaster. |
| POST | `/shelters` | Create a shelter as an operator. |
| PATCH | `/shelters/{shelter_id}` | Merge shelter changes as an operator. |
| POST | `/families/{family_id}/plan/generate` | Reallocate the affected disaster when it is inactive and retrieve this family's plan; during an active operation it returns the latest plan (or persists a pending plan for a new household) without republishing. |
| POST | `/disasters/{disaster_id}/allocation/draft` | Operator only. During an active operation, solve and store a reviewed allocation draft without changing published assignments. |
| POST | `/disasters/{disaster_id}/allocation/publish` | Operator only, atomic. Body `{"revision": "..."}` publishes exactly the reviewed draft; a stale draft or changed planning inputs return `409 allocation_draft_stale`. |
| GET | `/families/{family_id}/plan` | Retrieve the latest persisted plan, generated automatically when the profile is created. |
| GET, POST | `/disasters/{disaster_id}/updates` | Read official updates or publish one as an operator. |
| POST | `/disasters/{disaster_id}/updates/preview` | Count family profiles currently matching an update target (operator only). |
| POST | `/families/{family_id}/reports` | Submit an idempotent family report. |
| GET | `/families/{family_id}/reports` | List this household's reports (owner or operator). |
| GET | `/disasters/{disaster_id}/reports` | List family reports as an operator. |
| PATCH | `/reports/{report_id}` | Set a report's `status` to `received`, `acknowledged` or `resolved` (operator only). Each change is recorded in the activity timeline. |
| GET | `/disasters/{disaster_id}/activity` | Operator timeline of recorded actions, newest first; optional `limit` (1–1000, default 50). |

Family and plan listings accept `limit` (1–1000, default 100) and `offset` (default 0), and return `total`, `limit`, and `offset`. Shelter listings include resource availability labels, capabilities, and capacity; these describe shelter readiness and are not an inventory tracker or resource request system.

Family `needs` may also carry structured planning inputs: `mobility` (`independent`, `assisted`, `wheelchair`), `step_free_access`, `equipment_power`, `refrigeration`, `pickup_required`, and `pet_count`. For the new fields, `null` means unknown, `false` means the support is not needed, and `true` means it is required; `pet_count` is an explicit nonnegative count and the legacy `pets` boolean remains for older consumers. Shelter `capacity` may carry finite `accessible_spaces`, `powered_spaces`, `refrigerated_spaces`, and `pet_spaces` counts; `null` is unknown and must not be read as zero. These keys are additive inside existing JSON documents, so older profiles and shelters keep their original shape. See [`docs/synthetic-household-assumptions.md`](../docs/synthetic-household-assumptions.md) for the fixture assumptions and demand interpretation.

PATCH requests merge supplied nested fields, preserving omitted fields. Nullable notes may be cleared with `null`. Coordinates, counts, capacities, and enumerated values are validated. The structured yes/no fields accept only JSON booleans or `null`. Errors use `{"error":{"code":"...","message":"..."}}` consistently.

Official updates can target the families currently assigned to a shelter by adding
`"target": {"type": "shelter", "shelter_id": "shelter_..."}` when publishing.
Omit the target or use `{"type": "all"}` for a general update. Operators see all
updates; anonymous visitors see general updates; authenticated families also see
updates for their current assignment. Reassignment changes which targeted updates
are visible. The shelter must belong to the same disaster.

To preview the current number of matching family profiles, post
`{"target": {"type": "all"}}` or a shelter target to the updates preview
endpoint. It returns `{"recipient_count": 0}`; the count is a snapshot of
current assignments, not a delivery or read count.

## Coordinated allocation and plan changes

While an evacuation operation is inactive (peace), family creation and relevant profile or shelter edits recompute assignments for the affected disaster in the same database transaction as the edit. Moving a family or shelter to another disaster recomputes both pools. Once an operation is active, planning edits never silently publish new assignments: the published ledger and plans stay intact, pending drafts are marked stale, cross-disaster moves are rejected with `409 active_disaster_move`, and a new household receives a provisional pending plan without reserving capacity. Operators review a fresh `/allocation/draft` and publish it explicitly with `/allocation/publish`; active family-size edits reconcile the existing reservation's people count, capacity and alerts without changing its destination. Assignments reserve shelter spaces for the whole household. Reassignment releases the former reservation atomically; repeating a request does not reserve more places. Existing assignments can change when a better overall allocation becomes available, including when a new shelter opens. Avoiding moves is a final tie-breaker, rather than a reservation lock.

The allocator uses **Google OR-Tools CP-SAT** to consider every household in a disaster together. Every household receives exactly one open or full shelter whenever such a shelter exists; households are never split. Closed shelters are excluded. The policy uses strict priority tiers, so improving a lower tier cannot worsen a higher one:

1. Minimize unmet medical, medication, accessibility, and special-care requirements for each household.
2. Minimize other unmet requirements (pets and child-friendly facilities).
3. Minimize people over listed physical capacity, then people over operator allocation budgets, the largest unavoidable overflow as a proportion of shelter size, and overflow of quantified support resources (accessible, powered, refrigerated, and pet spaces). A full shelter has zero usable budget.
4. Apply the selected profile's utilization objective before supplies/travel. The default `headroom` profile penalizes occupancy above 95%; `balanced` balances utilization relative to each site's usable capacity (the smaller of physical capacity and its operator budget) with a convex congestion cost in 5% bands; `needs_first` skips utilization/headroom; `travel_then_balance` places utilization after travel. Required support always takes precedence; identical utilization is not guaranteed when needs or household sizes constrain placement.
5. Prefer better food, water, and clothes availability labels, plus medication availability for immediate-medication needs. Label penalties are weighted by household size: available (0), limited (1), unknown (2), unavailable (3).
6. Minimize total household travel distance for households without cars.
7. Minimize total household travel distance for everyone.
8. Minimize changes to existing destinations.

Needs are evaluated first for each household. Because capacity may overflow, every household can simultaneously receive its best needs match. Worse matches are excluded before optimization, guaranteeing that capacity, supplies, distance, or a search timeout cannot trade away supported needs. The remaining objectives are solved one at a time, fixing each proven optimum before proceeding. Attained mathematical lower bounds skip unnecessary search; a common optimal utilization band can be expressed as simple per-site load bounds. A complete deterministic seed and the prior assignments are compared under the same objective; the solver cannot replace them with a worse result. Search has a shared five-second budget per disaster pool (excluding input preparation and persistence). An unproved stage stops further optimization, preserving the best complete placement found; large pools may therefore return a feasible result rather than a proven optimum. Stable input ordering and a single solver worker make ordering repeatable; timing limits may still affect the degree of improvement. Optimization runs off the API event loop.

`capacity.available_people` is the unreserved operator allocation budget, floored at zero and capped at listed physical capacity. An internal budget preserves operator capacity accounting while allocations change the free count. Capacity is a warning threshold, so a household whose only supported destination is full still receives that destination. Plans carry `shelter_capacity_overflow` alerts for physical/budget overflow or a full shelter. If no shelter meets every requirement, the best clinical/other-needs match is assigned with a critical `shelter_needs_mismatch` alert listing the unmet requirements. If no open or full shelter exists, the plan has no destination and a critical `no_open_shelter` alert; the allocator cannot invent a real destination.

Geographic distance is great-circle distance rounded to meters, not a verified route or a transportation booking. Car ownership creates a strict preference for shorter travel for households without cars, rather than a hard travel-radius cutoff. Free-text needs use the existing broad capability flags; the backend does not verify a particular medication or interpret clinical notes. Food, water, medication, and clothes remain availability labels, not quantities or reserved inventory. Immediate-medication matching requires an available or limited medication label alongside medical staff.

Plans are persisted snapshots, including the selected shelter's capabilities and resources. The `alerts` array is returned by family plan endpoints and the operator disaster plan listing so clients can display capacity overflow, unmet needs, placement status, or the absence of an open shelter. In an inactive disaster, relevant family or selected-shelter changes automatically publish a new version even when the destination stays the same; unchanged results keep their existing version and timestamp. During an active operation, published plans change only when an operator publishes a reviewed allocation draft; `POST /families/{family_id}/plan/generate` returns the latest plan (or creates a provisional pending plan for a new household) without republishing. Derived free-space changes alone do not churn a family's plan. Startup reconciles existing profiles and legacy recommendations for inactive pools with the allocation ledger and leaves active operations untouched. Internal input fingerprints are stored for version comparison and omitted from API responses.

Plan retrieval supports `?after_version=1&wait_seconds=25` (0–25 seconds). It returns a newer plan with 200 or an empty 204 when unchanged at timeout, rechecking authorization during the wait. Family report retries reuse `client_request_id`; an identical retry returns the stored report, while a changed payload with the same key returns 409.

Clients can read the initial plan after profile creation, then repeat long polls using the last received version. Replace the cached plan on a newer 200 response; retain it and poll again after 204. Updates use this existing long-polling contract rather than a separate push channel.

## Allocation experiments

The measured comparison and per-site reference loads are saved in [`analysis/reference-report.md`](analysis/reference-report.md), with machine-readable evidence in [`analysis/reference-results.json`](analysis/reference-results.json). The balanced profile passed all three base seeds with zero unmet listed needs, zero overflow, zero empty/full sites, and zero repeat-run moves. The demo network uses roughly 45–50% of each site; this reflects 2,747 people across 6,000 simulated spaces in the primary seed.

Run the pure in-memory benchmark without changing the app database:

```sh
uv run --locked python scripts/analyze_allocation.py --repeat
```

The default run compares four profiles across three repeatable household seeds and four scenarios: base, reduced capacity (40% of normal), loss of medical support, and closure of the largest medical site. Add `--scenarios base,capacity_shortage,medical_outage,shelter_closed,no_open` to include the no-destination case. Use `--profiles balanced --seeds 42 --scenarios base --seconds 10` for a focused iteration with a longer search budget. `--repeat` measures assignment changes on a second base run.

Profiles share the same protected needs and overflow objectives. `needs_first` reproduces the original supply/travel-first policy; `headroom` (the app default) penalizes occupancy above 95% before supplies/travel; `balanced` balances utilization before supplies/travel; `travel_then_balance` leaves balance until after travel. Comparing them exposes tradeoffs rather than declaring one universally best.

Reports are written under `.runtime/allocation-analysis/latest/` (choose `--output` to keep each iteration):

- `report.md`: comparison table, per-site loads, and a measured-profile recommendation.
- `report.json`: all metrics, input/allocator fingerprints, search bounds/statuses, travel percentiles by car/care/pet groups, unavoidable vs avoidable mismatches, and repeat moves.
- `assignments.csv`: per-household destinations, distance, unmet requirements, and allocation coverage.

To inspect stored allocations and compare alternatives without editing them:

```sh
uv run --locked python scripts/analyze_allocation.py --database disaster_response.sqlite3 --scenarios base --repeat
```

Database input opens SQLite read-only and uses operator allocation budgets, not already-consumed free counts. The report includes the stored plan baseline. Missing databases and empty household pools fail explicitly. The command returns a nonzero exit status for avoidable unmet needs, invalid destinations, or missing assignments when a destination exists; capacity/medical/no-open stress shortages are reported honestly and are not hidden as successful placements.

For each iteration: retain a report with a distinct output path, inspect unmet needs and per-site loads first, compare no-car travel tails and assignment stability next, change one profile or fixture factor, and rerun the same seeds. A profile is recommended only when every measured base seed has complete allocation, no unmet listed needs/overflow, and no empty/full open sites; among qualifying profiles, lower no-car mean travel wins, followed by overall mean travel. This acceptance gate is specific to the demo, not proof that every real network should fill every site. Missing care capabilities or insufficient capacity require network changes rather than repeated priority tuning.

## Operational alerts feed

Operators can poll `GET /api/disasters/{disaster_id}/alerts?limit=100&offset=0`
with `Authorization: Bearer <token>`. The response is
`{"alerts": [...], "total": 0, "limit": 100, "offset": 0}`.
Each alert includes a stable `id`, `disaster_id`, `code`, `severity`, `message`,
nullable `shelter_id` and `family_id`, `updated_at`, and structured `details`.
Render `message` and `severity`; use `id` as the frontend list key.

The feed shows current conditions: shelter physical/allocation overflow or full
capacity, limited/unavailable supplies, and latest-plan warnings for unmet family
needs or no available shelter. Capacity warnings are deduplicated per shelter.
Critical alerts sort before warnings, then by newest update with stable ID ties.
Resolved conditions disappear when the frontend fetches again; this is not an
historical event log. Replace the displayed list on refresh. Offset pagination
can shift as conditions change. Limits range from 1 to 1000. The endpoint is
operator-only because family alerts expose operational household information.

## Hurricane demo

The live demo adds a peace/active hurricane status, an evacuation preview comparing the old nearest-shelter approach with Haven's personalized allocation, and an "initiate" control. The binding contract is [`../docs/hurricane-demo.md`](../docs/hurricane-demo.md).

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/disasters/{disaster_id}/hurricane` | Public. Current phase (`peace` or `active`), hurricane name and category. |
| POST | `/disasters/{disaster_id}/hurricane/initiate` | Operator only. Optional body `{"name", "category"}`; activates, publishes a critical broadcast and records activity. `409 hurricane_already_active` if already active. |
| POST | `/disasters/{disaster_id}/hurricane/reset` | Operator only, idempotent. Returns to peace and removes the broadcast and activity created by initiate. |
| GET | `/disasters/{disaster_id}/evacuation/preview` | Operator only, read-only. Per-household nearest vs. personalized destinations and aggregate metrics. |

The same comparison runs offline: `just compare-naive` (synthetic fixture, fresh solve), `just compare-naive --database disaster_response.sqlite3` (stored assignments, read-only), and `--json comparison.json` to also write the full result.
