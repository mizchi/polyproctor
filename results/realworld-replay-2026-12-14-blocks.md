# The bookshop's history replayed (2026-12-14)

26 commits on fixtures/realworld; per commit `ppr run --affected` (with coverage, recording the map) and a full run (every test, without coverage); wall time from spawn to exit.

base: affected's recording run 13.1s (303 tests), full 8.2s.

| | tests run | wall time | first failure (median, breaking commits) |
|---|---:|---:|---:|
| affected | 830 | 224.8s | 2.0s |
| full | 7904 | 607.3s | 2.6s |

failures full finds: 66 on 8 commits; affected left out 0, ran and saw pass 0; failed only in affected 0.

| commit | kind | change | affected: suites | tests | time | first failure | full: tests | time | first failure | fails | left out |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| c01 | docs | contracts: README wording | analytics | 1 | 1.1s | – | 303 | 7.6s | 2.6s | 0 | 0 |
| c02 | docs | pricing: a doc comment on the bulk threshold | – | 0 | 0.3s | – | 303 | 9.4s | – | 0 | 0 |
| c03 | break | pricing: California at 7.5% | e2e, pricing | 31 | 16.7s | 0.9s | 303 | 40.6s | 1.1s | 12 | 0 |
| c03-fix | fix | pricing: California back at 7.25% | e2e, pricing | 31 | 7.5s | – | 303 | 9.5s | 4.8s | 0 | 0 |
| c05 | feature | shipping: Christmas Eve 2026 off in the US | e2e, shipping | 42 | 7.9s | 1.0s | 303 | 9.9s | 2.2s | 5 | 0 |
| c05-tests | test | shipping: the calendar and estimate tests know Christmas Eve | shipping | 7 | 1.2s | – | 303 | 10.0s | – | 0 | 0 |
| c06 | refactor | shipping: packing names its box index | e2e, shipping | 39 | 6.7s | – | 303 | 7.7s | – | 0 | 0 |
| c07 | break | api: price-desc sorts the wrong way | api, e2e | 19 | 6.1s | 0.4s | 303 | 7.5s | 3.6s | 2 | 0 |
| c07-fix | fix | api: price-desc sorts high to low again | api, e2e | 19 | 5.4s | – | 303 | 7.0s | – | 0 | 0 |
| c09 | test | api: a test for a search that matches nothing | api | 8 | 0.9s | – | 304 | 7.2s | – | 0 | 0 |
| c10 | style | web: a darker ink | api, e2e | 18 | 5.2s | – | 304 | 7.4s | – | 0 | 0 |
| c11 | break | web: 15 books a page | api, e2e | 17 | 9.4s | 8.0s | 304 | 25.0s | 10.4s | 2 | 0 |
| c11-fix | fix | web: 12 books a page again | api, e2e | 17 | 5.8s | – | 304 | 7.5s | – | 0 | 0 |
| c13 | data | contracts: a title corrected in the catalog | analytics, api, e2e | 63 | 10.8s | 2.0s | 304 | 13.0s | 5.9s | 2 | 0 |
| c13-fix | fix | contracts: the title as the orders have it | analytics, api, e2e | 69 | 8.5s | – | 304 | 8.8s | – | 0 | 0 |
| c15 | break | analytics: the euro at 0.93 | analytics | 72 | 3.6s | 0.3s | 304 | 9.3s | 2.3s | 12 | 0 |
| c15-fix | fix | analytics: the euro back at 0.92 | analytics | 62 | 2.4s | – | 304 | 9.1s | – | 0 | 0 |
| c17 | feature | analytics: anomalies by a fixed floor, with its test | analytics | 22 | 1.8s | – | 305 | 8.8s | – | 0 | 0 |
| c18 | refactor | pricing: subtract takes the discount by value | e2e, pricing | 49 | 6.8s | – | 305 | 8.4s | – | 0 | 0 |
| c19 | contract | pricing: appliedCoupons renamed couponsApplied | e2e, pricing | 71 | 76.9s | 0.9s | 305 | 330.6s | 1.0s | 23 | 0 |
| c19-fix | fix | pricing: appliedCoupons as the contract has it | e2e, pricing | 71 | 8.2s | – | 305 | 9.1s | – | 0 | 0 |
| c21 | break | shipping: US West standard base at 4.49 | e2e, shipping | 38 | 17.1s | 1.0s | 305 | 24.1s | 3.5s | 8 | 0 |
| c21-fix | fix | shipping: US West standard base back at 3.99 | e2e, shipping | 38 | 6.8s | – | 305 | 9.1s | – | 0 | 0 |
| c23 | docs | pricing: README on the exit codes | – | 0 | 0.2s | – | 305 | 6.9s | – | 0 | 0 |
| c24 | test | e2e: the first page has a next page | e2e | 1 | 2.1s | – | 305 | 6.9s | 4.0s | 0 | 0 |
| c25 | refactor | api: the search terms by a named helper | api, e2e | 25 | 5.3s | – | 305 | 6.9s | – | 0 | 0 |
