# Synthetic household and shelter assumptions

The backend demo and analysis fixtures are fictional planning inputs, not census
estimates or statements about real facilities. `generate_households(seed=42)`
uses a local pseudorandom generator and fixed featured profiles, so the same
seed and count produce the same household records. A second, independently
seeded stream supplies the structured planning inputs (`seed` plus
`":structured-household-needs"`), so adding those fields did not renumber the
older generated profiles or change their published demo metrics.

`demo_shelter_snapshots()` is likewise a deterministic projection of
`DEMO_SHELTER_OPERATIONS` and `golden_gate_estates.json`.

## Structured household requirements

Structured fields are collected and stored independently of free-text notes.
`null` means the planning input is unknown; `false` means the household says the
support is not needed; `true` means it is required.

| Field | Values | Meaning |
|---|---|---|
| `mobility` | `independent`, `assisted`, `wheelchair`, `null` | declared travel mobility |
| `step_free_access` | `true`, `false`, `null` | needs a step-free route or entrance |
| `equipment_power` | `true`, `false`, `null` | needs power for medical equipment |
| `refrigeration` | `true`, `false`, `null` | needs refrigerated supplies, such as insulin |
| `pickup_required` | `true`, `false`, `null` | needs transport pickup rather than driving |
| `pet_count` | nonnegative integer, `null` | declared number of animals; `null` means unknown |

`pet_count` is an explicit count, while the legacy `pets` boolean remains
intact for older consumers. In generated fixtures the two agree: a household
with `pets: false` has `pet_count: 0`, and a household with `pets: true` has a
count of one to three. No quantity is inferred from descriptive notes. For
example, "One dog" remains prose; the count comes from the structured field.

The new keys are additive inside the existing `needs_json` document, so no
schema migration rewrites families. Migration 6 only defensively ensures the
`reports` table and adds its family/created index for older databases; it does
not alter stored family or shelter JSON. A profile written before these fields
existed keeps its original document: omitted keys stay omitted (unknown) when it
is read, and a later merge update touches only the fields in that request.
Legacy `needs` keys, including the notes, are preserved.

## Shelter support resources

Shelter support counts are additive inside `capacity_json`:

| Field | Values | Meaning |
|---|---|---|
| `accessible_spaces` | nonnegative integer, `null` | declared accessible places |
| `powered_spaces` | nonnegative integer, `null` | declared places with equipment power |
| `refrigerated_spaces` | nonnegative integer, `null` | declared refrigerated storage places |
| `pet_spaces` | nonnegative integer, `null` | declared animal places |

`null` is unknown and must not be read as zero. `total_people` and
`available_people` are unchanged. Support counts are never derived from
availability labels such as "limited" or from special-care prose.

In the Golden Gate Estates fixture the support counts are invented finite
scenario values declared explicitly in `DEMO_SHELTER_SUPPORT`; they are not
computed from capability or availability labels, and zeros are known-none. The
values create a deterministic shortage for at least one support while other
supports remain adequate. A real deployment would need an owner, a measurement
time, and a freshness policy before these values could be treated as
operational inventory; the household lane stores values but does not claim
freshness.

## Demand interpretation

A household declares demand for a support, not a stock level:

- an accessible place when `mobility` is `assisted` or `wheelchair`, or when
  `step_free_access` is `true`;
- one powered place when `equipment_power` is `true`;
- one refrigerated place when `refrigeration` is `true`;
- pet places equal to a positive `pet_count`; when `pets` is `true` but
  `pet_count` is absent or `0` (a contradictory legacy combination such as
  `pets: true, pet_count: 0`), the household still requests pet space but the
  count is unknown rather than zero.

A household may require several supports at once; the fixed featured profiles
include a wheelchair user who also needs step-free access, powered equipment,
refrigeration and pickup. An explicit `null` structured flag does not become a
request, and an unknown pet count is never treated as zero or guessed:
`resource_deficits` excludes unknown demand, while placement outcomes report an
unknown pet count as `provisional` (or `requires_intervention` when a shelter
declares zero pet spaces). In the generated fixture, `pets` and `pet_count` agree
(`pets: false` has `pet_count: 0`; `pets: true` has a count of one to three), so
unknown-count handling is exercised by legacy/partial profiles instead. Solver
enforcement, placement status (`confirmed`, `provisional`,
`requires_intervention`), reservations and unresolved totals are allocation
lane behaviour; these fixtures only make the inputs representable.

## Deterministic scarce scenarios

`backend/tests/test_synthetic_scenarios.py` defines fixed fixtures for normal
load, a closure, missing capacity data, a medical resource outage, a shortage
and a scenario with no open shelter. They are test data, not a visitor-facing
scenario picker. Each fixture keeps closed shelters in the input so capacity
exclusion can be checked, keeps `null` support counts distinct from zero, and
states deficits explicitly. Their demand/supply helpers are deliberately
data-layer only and can be reused by allocation tests.

The demo itself is the featured explainable case: `test_demo_family_is_failed_by_nearest_shelter_but_not_by_haven`
shows a household whose nearest shelter lacks medical support while the
personalized plan chooses a farther, compatible shelter. The wording of that
household's medical note is intentional and is not used as a structured input.
