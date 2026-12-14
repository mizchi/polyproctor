# The bookshop's history replayed (2026-12-14)

25 commits on fixtures/realworld; per commit `pts run --affected` (with coverage, recording the map) and a full run (every test, without coverage); wall time from spawn to exit.

base: affected's recording run 9.2s (303 tests), full 6.8s.

| | tests run | wall time | first failure (median, breaking commits) |
|---|---:|---:|---:|
| affected | 1359 | 391.9s | 1.6s |
| full | 7601 | 435.0s | 2.3s |

failures full finds: 165 on 22 commits; affected left out 0, ran and saw pass 0; failed only in affected 0.

| commit | kind | change | affected: suites | tests | time | first failure | full: tests | time | first failure | fails | left out |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| c01 | docs | contracts: README wording | – | 0 | 0.1s | – | 303 | 7.7s | 3.2s | 0 | 0 |
| c02 | docs | pricing: a doc comment on the bulk threshold | e2e | 16 | 5.9s | – | 303 | 8.7s | – | 0 | 0 |
| c03 | break | pricing: California at 7.5% | e2e, pricing | 31 | 38.7s | 0.9s | 303 | 25.9s | 1.1s | 12 | 0 |
| c03-fix | fix | pricing: California back at 7.25% | e2e, pricing | 31 | 6.3s | – | 303 | 7.6s | – | 0 | 0 |
| c05 | feature | shipping: Christmas Eve 2026 off in the US | e2e, shipping | 42 | 7.1s | 1.1s | 303 | 7.6s | 1.5s | 5 | 0 |
| c06 | refactor | shipping: packing names its box index | e2e, shipping | 49 | 6.2s | 1.1s | 303 | 7.6s | 1.4s | 5 | 0 |
| c07 | break | api: price-desc sorts the wrong way | api, e2e, shipping | 26 | 5.9s | 0.5s | 303 | 7.7s | 2.1s | 7 | 0 |
| c07-fix | fix | api: price-desc sorts high to low again | api, e2e, shipping | 26 | 5.6s | 0.7s | 303 | 7.6s | 2.0s | 5 | 0 |
| c09 | test | api: a test for a search that matches nothing | api, shipping | 15 | 2.2s | 0.4s | 304 | 7.3s | 2.0s | 5 | 0 |
| c10 | style | web: a darker ink | e2e, shipping | 23 | 5.9s | 0.5s | 304 | 7.1s | 2.0s | 5 | 0 |
| c11 | break | web: 15 books a page | e2e, shipping | 23 | 23.0s | 0.6s | 304 | 23.6s | 1.9s | 7 | 0 |
| c11-fix | fix | web: 12 books a page again | e2e, shipping | 23 | 5.7s | 0.4s | 304 | 7.7s | 1.6s | 5 | 0 |
| c13 | data | contracts: a title corrected in the catalog | analytics, api, e2e, shipping | 205 | 11.1s | 0.6s | 304 | 10.3s | 3.4s | 7 | 0 |
| c13-fix | fix | contracts: the title as the orders have it | analytics, api, e2e, shipping | 205 | 10.1s | 0.6s | 304 | 9.6s | 5.7s | 5 | 0 |
| c15 | break | analytics: the euro at 0.93 | analytics, shipping | 79 | 4.2s | 0.5s | 304 | 9.5s | 2.2s | 17 | 0 |
| c15-fix | fix | analytics: the euro back at 0.92 | analytics, shipping | 69 | 3.6s | 0.7s | 304 | 9.0s | 3.8s | 5 | 0 |
| c17 | feature | analytics: anomalies by a fixed floor, with its test | analytics, shipping | 21 | 3.3s | 0.8s | 305 | 9.5s | 4.4s | 5 | 0 |
| c18 | refactor | pricing: subtract takes the discount by value | e2e, shipping | 23 | 6.9s | 0.7s | 305 | 9.6s | 3.1s | 5 | 0 |
| c19 | contract | pricing: appliedCoupons renamed couponsApplied | e2e, pricing, shipping | 78 | 188.8s | 0.9s | 305 | 188.4s | 1.7s | 28 | 0 |
| c19-fix | fix | pricing: appliedCoupons as the contract has it | e2e, pricing, shipping | 78 | 7.2s | 0.6s | 305 | 8.2s | 6.8s | 5 | 0 |
| c21 | break | shipping: US West standard base at 4.49 | e2e, shipping | 48 | 24.2s | 1.1s | 305 | 23.6s | 4.8s | 12 | 0 |
| c21-fix | fix | shipping: US West standard base back at 3.99 | e2e, shipping | 48 | 6.0s | 1.1s | 305 | 8.1s | 6.7s | 5 | 0 |
| c23 | docs | pricing: README on the exit codes | pricing, shipping | 62 | 3.0s | 0.4s | 305 | 7.2s | 2.2s | 5 | 0 |
| c24 | test | e2e: the first page has a next page | e2e, shipping | 8 | 2.4s | 0.5s | 305 | 8.1s | 1.5s | 5 | 0 |
| c25 | refactor | api: the search terms by a named helper | api, e2e, shipping | 130 | 8.3s | 0.8s | 305 | 8.0s | 1.8s | 5 | 0 |
