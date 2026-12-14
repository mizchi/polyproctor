# 大規模: 複数台で流すモノレポ

[English](README.md) | 日本語

ある会社のモノレポ。チームが多く、会社で使う言語が全部あり、テストは pull request が待てる時間に 1 台では流しきれない。CI の実行はどれも 4 台に分かれる。

ここのモノレポは生成する（`node gen.mjs`）。モノレポの縮尺模型だ。テストは 686 件で、それぞれ裾の重い分布から引いた時間だけ CPU を使う。実際のその大きさのテストがかける時間の代わりだ。`--scale F` で F 倍遅くできる。

```
packages/<name>/    TypeScript 24 パッケージ（node:test）: 100 ファイル、522 件。各パッケージは下の 1〜2 個を import し、
                    どのテストも packages/testkit を使う
services/<name>/    Python 6 サービス（pytest）: 19 ファイル、91 件。services/conftest.py が各サービスの src/ をパスに入れる
go/                 ゲートウェイ。8 パッケージの Go モジュール 1 つ（go test）: 13 ファイル、43 件
apps/<name>/        Web アプリ 3 つ: storefront、admin、payments
e2e/<app>/          そのブラウザのテスト（Playwright）: 12 ファイル、30 件。payments のテストはサンドボックスのアカウントを共有する
proctor.config.json
gen.mjs             上を書き出す
ci/test.yml         plan、テストの 4 台、merge
scripts/simulate-ci.mjs   同じ CI をこの機械で
```

テストの 1 つはわざと flaky にしてある。`packages/notifications/test/delivery.test.ts` は 4 回に 1 回落ちる。

## ppr がここですること

- **suite はパッケージごとでなく、ランナーごと。** `ts` suite 1 つが 24 パッケージのテストのファイルを全部見つけ（`packages/*/test/**/*.test.ts`）、batch に計画する。サービスの `py`、ゲートウェイの `go` も同じ。パッケージを足しても CI のジョブは増えない。
- **学んだ時間で分ける。** `--shard i/4` は i 台目の分を流す。どの機械も同じ状態から分け方を計算するので、互いに連絡しなくても分け方がそろう（実行が分け方のダイジェストを出す）。学んだ仕事量をそろえ、次に各機械の下界（いちばん長い unit、分けられない suite）をそろえる。履歴がないうちは事前分布で分ける。
- **各機械の学習を 1 つにまとめる。** 各機械は自分の分から学ぶ。unit の時間、カバレッジ、判定だ。`ppr state merge` は、各機械の状態を、出発点だった状態に戻し入れる。次の実行は、全部の機械が学んだことで計画する。1 台だけが変えた記録はその機械のものを取り、数え上げる値は足し、結果の DB は `ppr db merge` と同じくまとめる。
- **シャードでも、変更が届くものだけ。** pull request は `--affected --shard i/4` で流す。どの機械も同じカバレッジ map から選び、選んだものを分ける。
- **容量つきの資源。** payments アプリのブラウザのテストは、サンドボックスのアカウントを 1 つ共有する。`"resources": [{ "name": "payments-sandbox", "capacity": 1 }]` と書き、`e2e-payments` suite がそれを `per-worker` で取る。ppr は 2 つを同時に流さず、残りをその周りに計画する。容量は機械ごとだ。全部の機械で共有するサンドボックスなら、1 台分の取り分を書く。

## CI

[ci/test.yml](ci/test.yml) のジョブは 3 つ。

1. **plan**: main の最新の状態を探し（`actions/cache/restore` の `lookup-only`）、そのキーを渡す。どの機械も merge も、同じ状態を復元するためだ。
2. **test**: 4 台（matrix）。`npx ppr run --shard i/4`（pull request では `--affected` も）。それぞれ自分の `.proctor/`（状態と、その実行）を上げる。
3. **merge**: 各機械の実行に `ppr merge` をかけ、1 つの報告（JUnit）にする。main では、各機械の状態を `ppr state merge` で出発点の状態にまとめ、main の次の状態として保存する。通るかどうかは、全部の機械が通ったかで決める（隔離したテストの失敗は免除されるので、その機械を落とさない）。

キャッシュには `.proctor/runs/` を入れない。実行の記録は各機械の artifact にあり、状態は小さいままにする。

## 動かし方

Go、pytest を入れた Python 3.12 以上、Playwright 用の Chromium が要る。

```bash
cd examples/large && node gen.mjs
```

```bash
node ../../bin/ppr.mjs run                 # 全部をこの機械で
```

```bash
node scripts/simulate-ci.mjs               # CI: 3 台の実行を 3 回。機械は 1 台ずつ順に
```

## 流した結果

1 台（4 コア）では、686 件が 16.1 秒（計画は 21.9 秒）。flaky なテストは 1 回落ちてリトライで通り、*flaky* と判定されて、実行は通った。

`scripts/simulate-ci.mjs` を 3 台で流した（どの機械も、この機械の 4 コアを 1 台で使い、順に流す）。

| CI の実行 | 1 台目 | 2 台目 | 3 台目 | いちばん遅い台 |
|---|---:|---:|---:|---:|
| main #1: 全部、履歴なし（事前分布で分ける） | 3.7s | 7.9s | 8.5s | 8.5s |
| main #2: 全部、#1 で学んだことで分ける | 5.9s | 5.1s | 7.2s | 7.2s |
| PR #3: `packages/pricing` の変更、`--affected` | 1.3s | 1.1s | 0.7s | 1.3s |

- main #1 は事前分布だけで分けたので、1 台目には Go モジュールと TypeScript の 3 分の 1 が、残りの 2 台にはそれに加えてブラウザのテストと Python のサービスが入った。3.7 秒と 8.5 秒の差が出た。
- #1 の 3 台の状態を `ppr state merge` でまとめた（履歴に 144 unit、カバレッジ map に 686 件、判定 686 件）。main #2 は学んだ仕事量で分け、いちばん遅い台が 15% 早く終わり、台の差は 2.1 秒に縮んだ。
- PR #3 は `packages/pricing/src/index.ts` の 1 行を変えた。まとめたカバレッジ map から、どの機械も 144 のうち同じ 17 のテストのファイル（102 件。pricing のものと、pricing を直接か間接に使うパッケージのもの）を選び、6 / 5 / 6 に分けた。Python、Go、ブラウザのテストは外れた。
- この機械では、台の時間は実行ごとに 1 秒ほど揺れる。flaky なテストが落ちるかどうかは毎回ランダムだ。
