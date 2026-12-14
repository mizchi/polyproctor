# shipping

The bookshop's shipping service (Go 1.24, standard library only). It implements the
"Shipping estimate" contract of `../contracts/README.md`: `POST /estimate` and `GET /healthz`.

```sh
go build ./cmd/shipping && PORT=8081 ./shipping   # PORT unset or 0: any free port
# shipping listening on http://127.0.0.1:8081
curl -s localhost:8081/estimate -d '{"destination":"US-CA","date":"2026-12-14","items":[{"sku":"bk-001","weightGrams":450,"qty":2}]}'
go vet ./... && go test ./...
```

| package | does |
|---|---|
| `internal/zones` | region code to zone and currency |
| `internal/calendar` | business days per country, holiday tables 2025-2027 |
| `internal/packing` | boxes by first-fit decreasing (10 000 g a box, 200 g packaging) |
| `internal/rates` | the rate card: cost, carrier, transit days per zone and service |
| `internal/ratelimit` | per-client token buckets |
| `internal/estimate` | the estimate: validation, packing, pricing, ETA |
| `internal/server` | HTTP handlers, JSON errors, rate limiting and request logging middleware |
| `cmd/shipping` | the binary: listens on 127.0.0.1, graceful shutdown on SIGINT/SIGTERM |

## Decisions the contract leaves open

- Zones from the Sacramento warehouse: 1 CA NV OR WA AZ UT ID; 2 MT WY CO NM ND SD NE KS OK TX MN
  IA MO AR LA; 3 the other states, DC, AK, HI; 4 `CA` (Canada), `MX`; 5 `DE` `FR` `GB`; 6 `JP`.
  Codes are case-sensitive (`us-ca` is unknown).
- Currency: the contract's (US USD, DE/FR EUR, GB GBP, JP JPY), plus Canada CAD and Mexico MXN.
- Cost = base + per started kg of gross weight + surcharge per box after the first, from a rate card
  per zone, service and currency (`internal/rates`). The contract example (US-CA, 1100 g) is
  599 / 1499 cents.
- `businessDays` count the destination country's business days, from the day after `date`.
  Canada and Mexico have no holiday table (weekends only). `date` must be in 2025-2027, and an ETA
  past 2027-12-31 is a 400, as the holiday tables end there.
- Validation (400): destination known, `date` `YYYY-MM-DD`, 1-100 items, unique non-empty `sku`,
  `weightGrams` > 0, `qty` 1-99, no unit heavier than a box. Unknown JSON fields are ignored.
- Other errors: 405 with `Allow`, 404, 413 over 1 MiB, 429 with `Retry-After` (100 requests/s,
  burst 200 per client IP, `/estimate` only), 500 `internal error` (details in the log). All JSON
  `{"error": ...}`. Request logs go to stderr; stdout has only the listening line.

## Tests

Each top-level test runs alone (`-test.run '^TestX$'`); there is no `TestMain`. The heavier ones
are `TestAddBusinessDaysOverThreeYears`, `TestPackRandomOrdersKeepInvariants` and
`TestComputeRandomCartsKeepInvariants`. One test is timing-sensitive on purpose:
`TestLimiterRefillsOnRealClock` (`internal/ratelimit`) sleeps on the real clock and asserts the
refill within 4 ms, so it can fail on a heavily loaded machine.
