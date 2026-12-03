# Browser demo seed

The anonymous demo reads one static, versioned JSON snapshot. `just demo-data` remains the source
of truth: it recreates the existing SQLite demo with its accounts, households, shelters and
allocator output, then exports that snapshot read-only for the browser.

## URL and files

| What | Path |
| --- | --- |
| Public URL | `/demo/seed.v1.json` |
| Committed seed | `frontend/public/demo/seed.v1.json` |
| Read-only exporter | `backend/scripts/export_demo_seed.py` |

The resident web build is embedded at `/resident/` on the same origin, so it fetches the same URL.
There is no second copy under `app/public`.

## Regeneration

```sh
cd backend
just demo-data      # rebuild the demo database and re-export the seed
just demo-export    # re-export the current database without resetting it
```

The exporter only reads the demo database. It never seeds, allocates, or writes SQLite. It calls the
existing alert and evacuation-comparison reads, then writes the flat seed. All timestamps are
normalized to the fixed `generated_at`, so the same seeded data produces the same seed bytes on
every run.

## Flat version 1 schema

The file has exactly these top-level keys:

| Key | Type | Meaning |
| --- | --- | --- |
| `version` | number | `1`. |
| `generated_at` | string | Fixed deterministic timestamp. |
| `disaster` | Disaster | The `golden_gate_hurricane` record. |
| `shelters` | Shelter[] | Nine API-shaped shelters. |
| `families` | Family[] | 1,000 API-shaped household profiles. |
| `updates` | Update[] | Official updates visible at reset. |
| `reports` | Report[] | Reports visible at reset (empty). |
| `activity` | ActivityEntry[] | Activity timeline at reset. |
| `alerts` | AlertPage | Current-condition alerts derived by the existing feed. |
| `plans` | Plan[] | Latest plan for every household. |
| `preview` | EvacuationPreview | Nearest-shelter versus personalized comparison. |
| `hurricane` | HurricaneStatus | `phase: "peace"` at reset. |
| `demo_resident_id` | string | Seeded household used by the anonymous resident view. |

Nested records use the existing API response shapes from
[`docs/hurricane-demo.md`](hurricane-demo.md). `plans` are the public plan objects, without internal
allocation fingerprints.

`demo_resident_id` is `family_0062`, an existing seeded household at the demo home. The exporter
fails if that household or its shelter assignment is missing. Its actual seeded profile drives the
resident view; it is not overridden by a second generator.

Initial `v1` comparison:

| Measure | Nearest shelter | Haven personalized |
| --- | ---: | ---: |
| Households / people | 1,000 / 2,747 | 1,000 / 2,747 |
| Unmet households | 450 | 0 |
| People over capacity | 308 | 0 |
| Overcrowded shelters | 2 | 0 |
| Idle shelters | 0 | 0 |

## Ownership split

- Browser state lives under `haven.demo.scenario.v1`.
- The browser owns hurricane initiation, broadcasts and reset, layering changes over the seed.
- The server is used only for computations that need it, through the existing API reads and plan
  endpoints. There are no separate demo mutation endpoints or duplicate allocator paths.
- Integration owns auth, providers, adapters and the resident gate; the shell owns frontend entry,
  layout, styles, routing and the iframe.
