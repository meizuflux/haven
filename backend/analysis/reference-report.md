# Allocation experiments

Input: structured fixture /data/tmp/haven-bench/structured.json

All profiles protect required needs before people and resource capacity, utilization, supplies, and travel.
Search status OPTIMAL proves that profile's objective; FEASIBLE/TIME_LIMIT/UNKNOWN does not.

| Scenario | Seed | Profile | Unassigned | Unmet | Overflow | Resource deficits | Empty/full sites | Utilization range | No-car mean/p95 km | All mean km | Search (runtime) |
| --- | --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | ---: | --- |
| base | 42 | needs_first | 0 | 0 | 0 | 0 | 0/0 | 14%–100% | 3.488/6.923 | 6.675 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| base | 42 | headroom | 0 | 0 | 0 | 0 | 0/0 | 14%–95% | 3.488/6.923 | 6.693 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| base | 42 | balanced | 0 | 0 | 0 | 0 | 0/0 | 45%–50% | 3.498/6.95 | 6.968 | UNKNOWN (timed_out_or_unknown, 1.12s) |
| base | 42 | travel_then_balance | 0 | 0 | 0 | 0 | 0/0 | 14%–100% | 3.488/6.923 | 6.675 | UNKNOWN (timed_out_or_unknown, 1.14s) |
| resource_shortage | 42 | needs_first | 0 | 0 | 0 | accessible_spaces=101, pet_spaces=416 | 0/0 | 20%–88% | 3.488/6.923 | 6.795 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| resource_shortage | 42 | headroom | 0 | 0 | 0 | accessible_spaces=101, pet_spaces=416 | 0/0 | 20%–95% | 4.26/10.564 | 4.214 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| resource_shortage | 42 | balanced | 0 | 0 | 0 | accessible_spaces=101, pet_spaces=416 | 0/0 | 45%–48% | 5.931/13.697 | 5.956 | UNKNOWN (timed_out_or_unknown, 1.12s) |
| resource_shortage | 42 | travel_then_balance | 0 | 0 | 0 | accessible_spaces=101, pet_spaces=416 | 0/0 | 20%–88% | 3.488/6.923 | 6.795 | UNKNOWN (timed_out_or_unknown, 1.14s) |
| unknown_capacity | 42 | needs_first | 0 | 0 | 0 | 0 | 0/0 | 16%–100% | 3.488/6.923 | 6.769 | UNKNOWN (timed_out_or_unknown, 1.17s) |
| unknown_capacity | 42 | headroom | 0 | 0 | 0 | 0 | 0/0 | 14%–94% | 3.488/6.923 | 6.722 | UNKNOWN (timed_out_or_unknown, 1.09s) |
| unknown_capacity | 42 | balanced | 0 | 0 | 0 | 0 | 0/0 | 45%–50% | 3.498/6.95 | 6.968 | UNKNOWN (timed_out_or_unknown, 1.10s) |
| unknown_capacity | 42 | travel_then_balance | 0 | 0 | 0 | 0 | 0/0 | 16%–100% | 3.488/6.923 | 6.769 | UNKNOWN (timed_out_or_unknown, 1.13s) |
| shelter_closed | 42 | needs_first | 0 | 0 | 0 | 0 | 0/2 | 19%–100% | 4.101/8.02 | 4.6 | OPTIMAL (proven_optimal, 0.97s) |
| shelter_closed | 42 | headroom | 0 | 0 | 0 | 0 | 0/0 | 19%–95% | 4.102/8.02 | 4.875 | OPTIMAL (proven_optimal, 1.01s) |
| shelter_closed | 42 | balanced | 0 | 0 | 0 | 0 | 0/0 | 50%–87% | 6.112/14.157 | 6.232 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| shelter_closed | 42 | travel_then_balance | 0 | 0 | 0 | 0 | 0/2 | 19%–100% | 4.101/8.02 | 4.6 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| medical_outage | 42 | needs_first | 0 | 270 | 0 | 0 | 0/0 | 16%–92% | 3.345/6.592 | 6.496 | UNKNOWN (timed_out_or_unknown, 1.12s) |
| medical_outage | 42 | headroom | 0 | 270 | 0 | 0 | 0/0 | 16%–93% | 3.345/6.592 | 6.609 | UNKNOWN (timed_out_or_unknown, 1.12s) |
| medical_outage | 42 | balanced | 0 | 270 | 0 | 0 | 0/0 | 45%–49% | 3.345/6.592 | 6.843 | UNKNOWN (timed_out_or_unknown, 1.12s) |
| medical_outage | 42 | travel_then_balance | 0 | 270 | 0 | 0 | 0/0 | 16%–92% | 3.345/6.592 | 6.496 | UNKNOWN (timed_out_or_unknown, 1.16s) |
| no_open | 42 | needs_first | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |
| no_open | 42 | headroom | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |
| no_open | 42 | balanced | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |
| no_open | 42 | travel_then_balance | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |
| base | 7 | needs_first | 0 | 0 | 0 | 0 | 0/0 | 16%–97% | 3.616/7.078 | 6.688 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| base | 7 | headroom | 0 | 0 | 0 | 0 | 0/0 | 13%–95% | 3.616/7.078 | 6.681 | UNKNOWN (timed_out_or_unknown, 1.12s) |
| base | 7 | balanced | 0 | 0 | 0 | 0 | 0/0 | 45%–48% | 3.816/7.512 | 7.035 | FEASIBLE (feasible_not_proven, 1.11s) |
| base | 7 | travel_then_balance | 0 | 0 | 0 | 0 | 0/0 | 16%–97% | 3.616/7.078 | 6.688 | UNKNOWN (timed_out_or_unknown, 1.15s) |
| resource_shortage | 7 | needs_first | 0 | 0 | 0 | accessible_spaces=97, pet_spaces=467 | 0/0 | 21%–96% | 3.616/7.078 | 6.577 | UNKNOWN (timed_out_or_unknown, 1.12s) |
| resource_shortage | 7 | headroom | 0 | 0 | 0 | accessible_spaces=97, pet_spaces=467 | 0/0 | 20%–95% | 3.616/7.078 | 6.972 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| resource_shortage | 7 | balanced | 0 | 0 | 0 | accessible_spaces=97, pet_spaces=467 | 0/0 | 45%–49% | 6.576/14.174 | 6.076 | UNKNOWN (timed_out_or_unknown, 1.13s) |
| resource_shortage | 7 | travel_then_balance | 0 | 0 | 0 | accessible_spaces=97, pet_spaces=467 | 0/0 | 21%–96% | 3.616/7.078 | 6.577 | UNKNOWN (timed_out_or_unknown, 1.15s) |
| unknown_capacity | 7 | needs_first | 0 | 0 | 0 | 0 | 0/1 | 16%–100% | 3.616/7.078 | 6.764 | UNKNOWN (timed_out_or_unknown, 1.10s) |
| unknown_capacity | 7 | headroom | 0 | 0 | 0 | 0 | 0/0 | 14%–95% | 3.616/7.078 | 6.763 | UNKNOWN (timed_out_or_unknown, 1.10s) |
| unknown_capacity | 7 | balanced | 0 | 0 | 0 | 0 | 0/0 | 45%–48% | 3.816/7.512 | 7.035 | FEASIBLE (feasible_not_proven, 1.19s) |
| unknown_capacity | 7 | travel_then_balance | 0 | 0 | 0 | 0 | 0/1 | 16%–100% | 3.616/7.078 | 6.764 | UNKNOWN (timed_out_or_unknown, 1.12s) |
| shelter_closed | 7 | needs_first | 0 | 0 | 0 | pet_spaces=41 | 0/2 | 5%–100% | 4.205/8.115 | 7.323 | FEASIBLE (feasible_not_proven, 1.09s) |
| shelter_closed | 7 | headroom | 0 | 0 | 0 | pet_spaces=41 | 0/0 | 7%–95% | 4.397/8.534 | 7.562 | UNKNOWN (timed_out_or_unknown, 1.08s) |
| shelter_closed | 7 | balanced | 0 | 0 | 0 | pet_spaces=41 | 0/0 | 46%–92% | 6.37/14.551 | 6.134 | UNKNOWN (timed_out_or_unknown, 1.10s) |
| shelter_closed | 7 | travel_then_balance | 0 | 0 | 0 | pet_spaces=41 | 0/2 | 5%–100% | 4.205/8.115 | 7.323 | FEASIBLE (feasible_not_proven, 1.11s) |
| medical_outage | 7 | needs_first | 0 | 265 | 0 | 0 | 0/0 | 20%–98% | 3.479/7.071 | 6.801 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| medical_outage | 7 | headroom | 0 | 265 | 0 | 0 | 0/0 | 21%–93% | 3.479/7.071 | 6.8 | UNKNOWN (timed_out_or_unknown, 1.10s) |
| medical_outage | 7 | balanced | 0 | 265 | 0 | 0 | 0/0 | 45%–50% | 3.523/7.072 | 7.057 | FEASIBLE (feasible_not_proven, 1.11s) |
| medical_outage | 7 | travel_then_balance | 0 | 265 | 0 | 0 | 0/0 | 20%–98% | 3.479/7.071 | 6.801 | UNKNOWN (timed_out_or_unknown, 1.15s) |
| no_open | 7 | needs_first | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |
| no_open | 7 | headroom | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |
| no_open | 7 | balanced | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |
| no_open | 7 | travel_then_balance | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |
| base | 97 | needs_first | 0 | 0 | 0 | 0 | 0/0 | 10%–100% | 3.545/6.767 | 6.817 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| base | 97 | headroom | 0 | 0 | 0 | 0 | 0/0 | 12%–95% | 3.545/6.767 | 6.671 | UNKNOWN (timed_out_or_unknown, 1.10s) |
| base | 97 | balanced | 0 | 0 | 0 | 0 | 0/0 | 45%–50% | 3.558/6.767 | 6.934 | UNKNOWN (timed_out_or_unknown, 1.13s) |
| base | 97 | travel_then_balance | 0 | 0 | 0 | 0 | 0/0 | 10%–100% | 3.545/6.767 | 6.817 | UNKNOWN (timed_out_or_unknown, 1.16s) |
| resource_shortage | 97 | needs_first | 0 | 0 | 0 | accessible_spaces=72, pet_spaces=411 | 0/0 | 18%–93% | 3.587/6.871 | 6.777 | FEASIBLE (feasible_not_proven, 1.10s) |
| resource_shortage | 97 | headroom | 0 | 0 | 0 | accessible_spaces=72, pet_spaces=411 | 0/0 | 19%–93% | 3.545/6.767 | 6.933 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| resource_shortage | 97 | balanced | 0 | 0 | 0 | accessible_spaces=72, pet_spaces=411 | 0/0 | 46%–50% | 5.724/12.666 | 5.895 | UNKNOWN (timed_out_or_unknown, 1.13s) |
| resource_shortage | 97 | travel_then_balance | 0 | 0 | 0 | accessible_spaces=72, pet_spaces=411 | 0/0 | 18%–93% | 3.587/6.871 | 6.777 | FEASIBLE (feasible_not_proven, 1.15s) |
| unknown_capacity | 97 | needs_first | 0 | 0 | 0 | 0 | 0/1 | 10%–100% | 3.545/6.767 | 6.743 | UNKNOWN (timed_out_or_unknown, 1.07s) |
| unknown_capacity | 97 | headroom | 0 | 0 | 0 | 0 | 0/0 | 11%–95% | 3.545/6.767 | 6.656 | UNKNOWN (timed_out_or_unknown, 1.10s) |
| unknown_capacity | 97 | balanced | 0 | 0 | 0 | 0 | 0/0 | 45%–50% | 3.558/6.767 | 6.934 | UNKNOWN (timed_out_or_unknown, 1.16s) |
| unknown_capacity | 97 | travel_then_balance | 0 | 0 | 0 | 0 | 0/1 | 10%–100% | 3.545/6.767 | 6.743 | UNKNOWN (timed_out_or_unknown, 1.15s) |
| shelter_closed | 97 | needs_first | 0 | 0 | 0 | 0 | 0/2 | 17%–100% | 4.212/8.081 | 4.86 | OPTIMAL (proven_optimal, 1.01s) |
| shelter_closed | 97 | headroom | 0 | 0 | 0 | 0 | 0/0 | 17%–95% | 4.325/8.081 | 5.075 | OPTIMAL (proven_optimal, 0.91s) |
| shelter_closed | 97 | balanced | 0 | 0 | 0 | 0 | 0/0 | 51%–89% | 6.445/14.137 | 6.272 | UNKNOWN (timed_out_or_unknown, 1.11s) |
| shelter_closed | 97 | travel_then_balance | 0 | 0 | 0 | 0 | 0/2 | 17%–100% | 4.212/8.081 | 4.86 | UNKNOWN (timed_out_or_unknown, 1.09s) |
| medical_outage | 97 | needs_first | 0 | 263 | 0 | 0 | 0/0 | 15%–96% | 3.34/6.58 | 6.966 | UNKNOWN (timed_out_or_unknown, 1.12s) |
| medical_outage | 97 | headroom | 0 | 263 | 0 | 0 | 0/0 | 13%–90% | 3.34/6.58 | 6.866 | UNKNOWN (timed_out_or_unknown, 1.13s) |
| medical_outage | 97 | balanced | 0 | 263 | 0 | 0 | 0/0 | 45%–49% | 3.34/6.58 | 7.084 | UNKNOWN (timed_out_or_unknown, 1.12s) |
| medical_outage | 97 | travel_then_balance | 0 | 263 | 0 | 0 | 0/0 | 15%–96% | 3.34/6.58 | 6.966 | UNKNOWN (timed_out_or_unknown, 1.16s) |
| no_open | 97 | needs_first | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |
| no_open | 97 | headroom | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |
| no_open | 97 | balanced | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |
| no_open | 97 | travel_then_balance | 1000 | 0 | 0 | 0 | 0/0 | — | None/None | None | NO_DESTINATION (no_search, 0.00s) |

Suggested profile: **headroom**.
Measured base scenarios only; not a universal optimum or clinical validation.

## Revised `headroom` policy versus nearest shelter (identical inputs)

| Scenario | Seed | Nearest unmet/unassigned/overflow | Policy unmet/unassigned/overflow | Nearest mean/p95 km | Policy mean/p95 km |
| --- | ---: | --- | --- | --- | --- |
| base | 42 | 450/0/308 | 0/0/0 | 2.545/4.417 | 6.693/15.405 |
| resource_shortage | 42 | 450/0/308 | 0/0/0 | 2.545/4.417 | 4.214/8.865 |
| unknown_capacity | 42 | 450/0/308 | 0/0/0 | 2.545/4.417 | 6.722/15.405 |
| shelter_closed | 42 | 505/0/327 | 0/0/0 | 2.618/4.609 | 4.875/9.462 |
| medical_outage | 42 | 546/0/308 | 270/0/0 | 2.545/4.417 | 6.609/15.236 |
| no_open | 42 | 0/1000/0 | 0/1000/0 | None/None | None/None |
| base | 7 | 448/0/333 | 0/0/0 | 2.545/4.417 | 6.681/14.608 |
| resource_shortage | 7 | 448/0/333 | 0/0/0 | 2.545/4.417 | 6.972/14.904 |
| unknown_capacity | 7 | 448/0/333 | 0/0/0 | 2.545/4.417 | 6.763/14.681 |
| shelter_closed | 7 | 515/0/357 | 0/0/0 | 2.618/4.609 | 7.562/15.228 |
| medical_outage | 7 | 556/0/333 | 265/0/0 | 2.545/4.417 | 6.8/14.648 |
| no_open | 7 | 0/1000/0 | 0/1000/0 | None/None | None/None |
| base | 97 | 467/0/371 | 0/0/0 | 2.545/4.417 | 6.671/14.629 |
| resource_shortage | 97 | 467/0/371 | 0/0/0 | 2.545/4.417 | 6.933/14.895 |
| unknown_capacity | 97 | 467/0/371 | 0/0/0 | 2.545/4.417 | 6.656/14.657 |
| shelter_closed | 97 | 525/0/384 | 0/0/0 | 2.618/4.609 | 5.075/9.954 |
| medical_outage | 97 | 569/0/371 | 263/0/0 | 2.545/4.417 | 6.866/14.904 |
| no_open | 97 | 0/1000/0 | 0/1000/0 | None/None | None/None |

## Original revision 33bca099 versus revised policy (same structured inputs)

| Scenario | Seed | Original unmet/unassigned/overflow | Revised unmet/unassigned/overflow | Original deficits | Revised deficits | Original mean/p95 km | Revised mean/p95 km |
| --- | ---: | --- | --- | --- | --- | --- | --- |
| base | 42 | 0/0/0 | 0/0/0 | not modeled | 0 | 6.767/15.432 | 6.693/15.405 |
| resource_shortage | 42 | 0/0/0 | 0/0/0 | not modeled | accessible_spaces=101, pet_spaces=416 | 6.767/15.432 | 4.214/8.865 |
| unknown_capacity | 42 | 0/0/0 | 0/0/0 | not modeled | 0 | 6.767/15.432 | 6.722/15.405 |
| shelter_closed | 42 | 0/0/0 | 0/0/0 | not modeled | 0 | 4.875/9.462 | 4.875/9.462 |
| medical_outage | 42 | 270/0/0 | 270/0/0 | not modeled | 0 | 6.622/15.342 | 6.609/15.236 |
| no_open | 42 | 0/1000/0 | 0/1000/0 | not modeled | 0 | None/None | None/None |
| base | 7 | 0/0/0 | 0/0/0 | not modeled | 0 | 6.818/14.908 | 6.681/14.608 |
| resource_shortage | 7 | 0/0/0 | 0/0/0 | not modeled | accessible_spaces=97, pet_spaces=467 | 6.818/14.908 | 6.972/14.904 |
| unknown_capacity | 7 | 0/0/0 | 0/0/0 | not modeled | 0 | 6.818/14.908 | 6.763/14.681 |
| shelter_closed | 7 | 0/0/0 | 0/0/0 | not modeled | pet_spaces=41 | 4.943/9.758 | 7.562/15.228 |
| medical_outage | 7 | 265/0/0 | 265/0/0 | not modeled | 0 | 6.778/14.772 | 6.8/14.648 |
| no_open | 7 | 0/1000/0 | 0/1000/0 | not modeled | 0 | None/None | None/None |
| base | 97 | 0/0/0 | 0/0/0 | not modeled | 0 | 6.656/14.657 | 6.671/14.629 |
| resource_shortage | 97 | 0/0/0 | 0/0/0 | not modeled | accessible_spaces=72, pet_spaces=411 | 6.656/14.657 | 6.933/14.895 |
| unknown_capacity | 97 | 0/0/0 | 0/0/0 | not modeled | 0 | 6.656/14.657 | 6.656/14.657 |
| shelter_closed | 97 | 0/0/0 | 0/0/0 | not modeled | 0 | 5.075/9.954 | 5.075/9.954 |
| medical_outage | 97 | 263/0/0 | 263/0/0 | not modeled | 0 | 6.941/14.919 | 6.866/14.904 |
| no_open | 97 | 0/1000/0 | 0/1000/0 | not modeled | 0 | None/None | None/None |

## Search diagnostics: headroom, base, seed 42

Profile `headroom`, status `UNKNOWN`, conclusion `timed_out_or_unknown`, elapsed 1.111s.

| Objective | Status | Value | Bound | Seconds |
| --- | --- | ---: | ---: | ---: |
| physical_overflow | OPTIMAL | 0 | 0 | 0.000 |
| budget_overflow | OPTIMAL | 0 | 0 | 0.000 |
| peak_overflow | OPTIMAL | 0 | 0 | 0.000 |
| resource_overflow | OPTIMAL | 0 | 0 | 0.000 |
| headroom | OPTIMAL | 0 | 0 | 0.000 |
| supplies | OPTIMAL | 0 | 0 | 0.000 |
| no_car_distance | OPTIMAL | 934674.0 | 934674.0 | 0.360 |
| distance | UNKNOWN | — | 0.0 | 0.624 |
Stage values are the solver's reported objective values, not independent outcome checks.

## Per-site base results

### needs_first (seed 42)

| Shelter | Assigned people | Usable capacity | Utilization |
| --- | ---: | ---: | ---: |
| Palmetto Ridge / Corkscrew School Hub | 359 | 1800 | 19.9% |
| Cypress Palm / Sabal Palm School Hub | 984 | 1200 | 82.0% |
| Big Cypress / Max Hasse Community Hub | 499 | 500 | 99.8% |
| Estates Elementary School | 72 | 500 | 14.4% |
| Big Corkscrew Island Regional Park | 169 | 500 | 33.8% |
| Estates Branch Library | 72 | 250 | 28.8% |
| Palmetto Elementary School | 267 | 500 | 53.4% |
| Bear Creek Elementary School | 225 | 500 | 45.0% |
| Greater Naples Fire Rescue Station 74 | 100 | 250 | 40.0% |

### headroom (seed 42)

| Shelter | Assigned people | Usable capacity | Utilization |
| --- | ---: | ---: | ---: |
| Palmetto Ridge / Corkscrew School Hub | 355 | 1800 | 19.7% |
| Cypress Palm / Sabal Palm School Hub | 1020 | 1200 | 85.0% |
| Big Cypress / Max Hasse Community Hub | 475 | 500 | 95.0% |
| Estates Elementary School | 72 | 500 | 14.4% |
| Big Corkscrew Island Regional Park | 168 | 500 | 33.6% |
| Estates Branch Library | 68 | 250 | 27.2% |
| Palmetto Elementary School | 263 | 500 | 52.6% |
| Bear Creek Elementary School | 228 | 500 | 45.6% |
| Greater Naples Fire Rescue Station 74 | 98 | 250 | 39.2% |

### balanced (seed 42)

| Shelter | Assigned people | Usable capacity | Utilization |
| --- | ---: | ---: | ---: |
| Palmetto Ridge / Corkscrew School Hub | 811 | 1800 | 45.1% |
| Cypress Palm / Sabal Palm School Hub | 560 | 1200 | 46.7% |
| Big Cypress / Max Hasse Community Hub | 250 | 500 | 50.0% |
| Estates Elementary School | 225 | 500 | 45.0% |
| Big Corkscrew Island Regional Park | 225 | 500 | 45.0% |
| Estates Branch Library | 113 | 250 | 45.2% |
| Palmetto Elementary School | 225 | 500 | 45.0% |
| Bear Creek Elementary School | 225 | 500 | 45.0% |
| Greater Naples Fire Rescue Station 74 | 113 | 250 | 45.2% |

### travel_then_balance (seed 42)

| Shelter | Assigned people | Usable capacity | Utilization |
| --- | ---: | ---: | ---: |
| Palmetto Ridge / Corkscrew School Hub | 359 | 1800 | 19.9% |
| Cypress Palm / Sabal Palm School Hub | 984 | 1200 | 82.0% |
| Big Cypress / Max Hasse Community Hub | 499 | 500 | 99.8% |
| Estates Elementary School | 72 | 500 | 14.4% |
| Big Corkscrew Island Regional Park | 169 | 500 | 33.8% |
| Estates Branch Library | 72 | 250 | 28.8% |
| Palmetto Elementary School | 267 | 500 | 53.4% |
| Bear Creek Elementary School | 225 | 500 | 45.0% |
| Greater Naples Fire Rescue Station 74 | 100 | 250 | 40.0% |


## Interpretation

- Zero unmet needs means every assigned household matches the current broad capability flags; specific treatments and inventory are not verified.
- Resource demand uses explicit structured counts only. Unknown counts are provisional and are never converted into deficits or confirmed placements.
- Quantified resource overbooking and people overflow require intervention; unresolved placements never count as confirmed.
- Missing medical support and closed-site scenarios expose infrastructure gaps. Priority changes cannot create missing capabilities or destinations.
- Travel is straight-line distance. Balance can increase travel and exposure to limited supply labels; compare those columns before choosing a profile.
- `stable=True` keeps previous destinations ahead of utilization, supply and travel preferences, after requirements and capacity.
- assignments.csv contains every per-household result; report.json includes per-site loads, unmet requirements, resource deficits, repeat moves, and full solver stages.

## Reproduction

Measured 2026-12-14 with Python 3.14.8 and OR-Tools 9.15.6755. Every solve used
`num_search_workers = 1`, `random_seed = 0` and a 1.0 s total search budget per
case. These commands do not modify the application database or any checkout.

```sh
# Read-only archive of the original revision (no worktree or checkout change).
mkdir -p /data/tmp/haven-baseline
git archive 33bca099 backend/src | tar -x -C /data/tmp/haven-baseline

cd backend
# 3 seeds x 6 scenarios with explicit structured fields and quantified counts.
UV_PYTHON=3.14 uv run --locked python analysis/structured_cases.py \
  --output /data/tmp/haven-bench/structured.json

# Before: original revision 33bca099 policy on the same fixture.
PYTHONPATH=/data/tmp/haven-baseline/backend/src UV_PYTHON=3.14 \
  uv run --locked python analysis/baseline_replay.py \
  /data/tmp/haven-bench/structured.json --seconds 1.0 \
  --output /data/tmp/haven-bench/baseline.json

# After: revised policy and nearest-shelter comparison on identical inputs.
UV_PYTHON=3.14 uv run --locked python -m haven.allocation_analysis \
  --fixture /data/tmp/haven-bench/structured.json \
  --baseline /data/tmp/haven-bench/baseline.json --seconds 1.0 --repeat \
  --output /data/tmp/haven-bench/revised
```

Evidence identifiers:

- Fixture file sha256 `3b42c52339d223a352c99fd819e8cf2b312b7359d85972328cd1e54f40d4653d`;
  canonical cases sha256 `d6c41a0956867d6b52d84675193c1a02a68cf5dbbaeec773adc8bfb25f7fde1a`.
- Original allocator sha256 `2b1c33b7feecdcee78b41f0b060409cc5e158a9148f189227bda950969e66226`
  (`haven.allocation_policy` loaded from the 33bca099 archive).
- Revised allocator sha256 `8283eb020c4b44edab90ac256d2de5dda6f154c6265e5672a56776c7944687d5`.
- All 72 before/after cases matched by `(seed, scenario, profile)`.

Measured summary (headroom, seeds 42/7/97):

- Base: revised and original both assigned every household with zero unmet needs,
  people overflow and resource deficits; revised mean travel 6.67-6.69 km versus
  nearest shelter 2.545 km, but nearest left 448-467 households with unmet needs,
  308-371 people over capacity and 20-36 pet-space units short.
- Resource shortage: revised kept people overflow at zero and reported quantified
  accessible-space (72-101) and pet-space (411-467) deficits as intervention for
  491-544 households. Nearest shelter left 448-467 unmet and 308-371 people over
  capacity. Unavoidable deficits are not counted as confirmed placements.
- Unknown capacity: 162-173 households were provisional; deficits stayed zero
  because missing counts are not invented. Original revision has no resource
  model, so its resource columns read "not modeled".
- Closure: revised assigned every household; seed 7 retained a 41-unit pet-space
  deficit (408 intervention) while seeds 42 and 97 had none. Nearest left 505-525
  unmet and 327-384 people over capacity.
- Medical outage: 263-270 unmet requirements remain for both revisions because
  no site lists medical support; nearest has 546-569 unmet.
- No open shelter: 1000 households require intervention with no destination.
- Stable repeat solve on base cases moved 0 households.

Limitations: quantified resource counts are total fixture capability, not a live
reservation ledger (people reservations are represented by `allocation_budget`).
Travel is straight-line distance, not a road route. A 1.0 s budget produced many
UNKNOWN/FEASIBLE statuses, so no optimality is claimed on timeout; FEASIBLE and
UNKNOWN results retain the best complete placement and are reported as unproven.

The seeded 1,000-household demo is a separate, scarcer fixture from the
structured base cases above. It declares 737 pet spaces of demand against 666
declared pet spaces, and special-care eligibility leaves one pets-allowed site
unavailable to those households. The resulting 154-space constrained deficit
and 225 households requiring intervention for `pet_spaces_shortage` are kept
visible rather than removed by increasing inventory or confirming unresolved
placements.
