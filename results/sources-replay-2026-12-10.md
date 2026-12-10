# sources-replay 2026-12-10

Each file under a suite's directory changed in turn: the share of the suite's tests whose digest changes (new code for them). With the suite's digest it is 1 for every file.

| config | suite | tests | with coverage | files | in its inputs | mean share | median share | mean share, files in its inputs | files that change every test |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| pts.generic.json | node-test | 12 | 12 | 18 | 11 | 0.148 | 0.167 | 0.242 | 0 |
| pts.generic.json | shop-e2e | 5 | 5 | 18 | 12 | 0.556 | 1 | 0.833 | 9 |
| pts.flaky.json | flaky-node | 12 | 12 | 5 | 5 | 0.4 | 0.417 | 0.4 | 0 |

## pts.generic.json node-test

| file | tests whose digest changes |
|---|---:|
| shop/app.mjs | 0 / 12 |
| shop/e2e/cart.spec.ts | 0 / 12 |
| shop/e2e/checkout.spec.ts | 0 / 12 |
| shop/e2e/coupon.spec.ts | 0 / 12 |
| shop/e2e/cov.ts | 0 / 12 |
| shop/index.html | 0 / 12 |
| shop/playwright.config.ts | 0 / 12 |
| shop/src/address.mjs | 2 / 12 |
| shop/src/cart.mjs | 4 / 12 |
| shop/src/coupon.mjs | 5 / 12 |
| shop/src/format.mjs | 2 / 12 |
| shop/src/price.mjs | 7 / 12 |
| shop/unit/address.test.mjs | 2 / 12 |
| shop/unit/cart.test.mjs | 3 / 12 |
| shop/unit/coupon.test.mjs | 1 / 12 |
| shop/unit/format.test.mjs | 2 / 12 |
| shop/unit/price.test.mjs | 3 / 12 |
| shop/unit/smoke.test.mjs | 1 / 12 |

## pts.generic.json shop-e2e

| file | tests whose digest changes |
|---|---:|
| shop/app.mjs | 5 / 5 |
| shop/e2e/cart.spec.ts | 2 / 5 |
| shop/e2e/checkout.spec.ts | 1 / 5 |
| shop/e2e/coupon.spec.ts | 2 / 5 |
| shop/e2e/cov.ts | 5 / 5 |
| shop/index.html | 5 / 5 |
| shop/playwright.config.ts | 5 / 5 |
| shop/src/address.mjs | 5 / 5 |
| shop/src/cart.mjs | 5 / 5 |
| shop/src/coupon.mjs | 5 / 5 |
| shop/src/format.mjs | 5 / 5 |
| shop/src/price.mjs | 5 / 5 |
| shop/unit/address.test.mjs | 0 / 5 |
| shop/unit/cart.test.mjs | 0 / 5 |
| shop/unit/coupon.test.mjs | 0 / 5 |
| shop/unit/format.test.mjs | 0 / 5 |
| shop/unit/price.test.mjs | 0 / 5 |
| shop/unit/smoke.test.mjs | 0 / 5 |

## pts.flaky.json flaky-node

| file | tests whose digest changes |
|---|---:|
| flaky/node/src/cart.mjs | 10 / 12 |
| flaky/node/src/debounce.mjs | 2 / 12 |
| flaky/node/tests/cart.test.mjs | 5 / 12 |
| flaky/node/tests/debounce.test.mjs | 2 / 12 |
| flaky/node/tests/price.test.mjs | 5 / 12 |

