# Playwright 1.6x と npm `e2e` の機能メモ（スケジューラから見た性質）

2026-12-07 時点。`@playwright/test@1.65.2`、`e2e@0.26.1` + `@e2e-dev/web@0.17.2` をこのディレクトリにインストールし、ソースと同梱ドキュメントで確かめた。
「確認済み」と書いたものは、このリポジトリの `probes/` か本体で実際に動かしたもの。

## Playwright Test

### ドライバ（ブラウザ）の外部化

| 機能 | 版 | スケジューラにとっての意味 |
|---|---|---|
| `PW_TEST_CONNECT_WS_ENDPOINT` | 以前から | ワーカースコープの `browser` fixture が `launch` の代わりに `connect` する（`playwright/lib/index.js` の `connectOptionsFromEnv()`）。**ユーザーの設定を一切変えずに**、ブラウザを外部サービスにできる。確認済み |
| `chromium.launchServer()` + `--remote-debugging-port` | 以前から | 1つの Chromium を Playwright プロトコル（ws）と CDP の両方で公開できる。Playwright Test と e2e のワーカーが同じブラウザを共有できる。確認済み（`probes/probe-dual.mjs`） |
| `browser.bind(title, { host, port })` | 1.59 | 起動済みのブラウザを後から ws で公開する。`playwright-cli` / MCP / エージェントがテスト中のブラウザに接続する用途。確認済み（`probes/probe-browser.mjs`） |
| client/server の版一致 | — | `connect` はクライアントとサーバの **major.minor が一致**しないと拒否される（`Playwright version mismatch`）。複数の Playwright 版が混在するリポジトリでは、版ごとにブラウザサービスを分けるか CDP を使う |

### スケジューリングに関わる機能

| 機能 | 版 | メモ |
|---|---|---|
| `lock` オプション（test / describe / `describe.configure`） | 1.63-1.64 | 同じ lock 名のテストは、ファイル・ワーカー・プロジェクトをまたいで同時に走らない。lock はランナーがテストグループ単位で管理しているので（`group.locks`）、**1回の `playwright test` の中だけで効く**。オーケストレーターが suite を複数の起動に分割すると、起動をまたいだ排他は守られない。lock を使う suite は分割しないか、lock をオーケストレーターの resource に持ち上げる必要がある |
| `-exclusive-` 組み込み lock | 1.65 | 他のテストが走っていないときだけ始まり、終わるまで他のテストを始めない。上と同じく1起動の中だけで効く |
| `testConfig.retryStrategy: 'isolated'` | 1.62 | リトライを最後に回して1ワーカーで1つずつ流す。flaky なテストの再実行が末尾に溜まるので、makespan の末尾（tail）を伸ばす要因になる |
| `testProject.workers` | 1.52 | プロジェクトごとのワーカー上限。ランナー内部の moldable 性を細かく制御できる |
| `testProject.default: false` | 1.64 | `--project` で明示したときだけ走るプロジェクト |
| `--test-list` / `--test-list-invert` | 1.56 | 実行するテストを外部のファイルで指定できる。ファイルより細かいテスト単位で分割するときの受け口になる |
| `--shard=i/n` | 以前から | ソース（`runner/index.js` の `filterForShard`）を読むと、テストグループを**件数**で連続に切り出していて、実行時間は見ていない。シャードごとの重みは、ドキュメントにない env `PWTEST_SHARD_WEIGHTS="2:1:1"` で付けられる（性能の違う機械に配る Q‖Cmax 向け）。実行時間ベースの分割は外でやる必要がある |
| `TestRun.skipSharding()` / `exclude()`（`reporter.preprocess()` の中） | `preprocess` は 1.62。`skipSharding` が入った版は未確認（1.65.2 にはある） | reporter が shard の割り当てを引き受けられる（「Only one reporter may handle sharding」）。外部のプランナーが決めた割り当てを、Playwright の中で reporter として適用する公式の口になる |
| `--shuffle[=seed]` | 1.64 | 順序依存の検出。順序を変えるスケジューラを入れる前に流しておきたい |
| `--only-changed[=ref]` / `--last-failed` | 1.46 / 1.44 | テスト選択 |
| `failOnFlakyTests`, `--max-failures` | 1.52 / 以前から | fail-fast |
| `webServer.wait`（stdout/stderr の正規表現、名前付きグループを env に） | 1.57 | このプロトタイプの `command` サービスの `ready` / `exports` は同じ考え方を真似た |
| `PLAYWRIGHT_TRANSFORM_CACHE_DIR` | 1.65 | 変換結果のキャッシュの場所を指定できる。CI でキャッシュを共有すれば、起動1回あたりの固定コストが下がる |
| `perfetto` reporter | 1.63 | Perfetto のトレースを出す。オーケストレーターの trace と同じビューアで見られる |
| `npx playwright mcp` / `playwright-cli` 同梱、`--debug=cli` | 1.62 / 1.59 | エージェントがテストやブラウザに接続する入口 |
| `bunx --bun playwright test` | 1.65 | Bun 上でランナーを動かせる（watch と `--only-changed` の import 追跡には制限あり） |

## npm `e2e`（Tester Army のエージェント型 E2E）

自然言語のゴール（`agent.act` / `agent.assert`）と決定的な locator（`expect(screen.getByRole(...))`）を混ぜて書く E2E フレームワーク。
web は Playwright（`playwright-core` 1.65.1）、モバイルは iOS/Android シミュレータ（agent-device）、ほかに macOS と Electron。

| 機能 | スケジューラにとっての意味 |
|---|---|
| `web({ connect: { cdpEndpoint } })` | 外部の Chromium に CDP で接続する。`reconnectEndpoint` を指定しなければ、共有ブラウザの上に試行ごとの独立コンテキストを作る。cdpEndpoint はワーカーの初期化時に呼ばれる。確認済み |
| ローカル起動には `executablePath` を渡す手段がない | `launch.args` と `preferences` だけ。同梱の `playwright-core` が期待する版のブラウザが入っていないと起動できない。この環境もそうだったので、**オーケストレーターのブラウザサービスが必須**になった |
| `BrowserProvider`（`scope: 'worker' \| 'attempt'`） | ホスト型ブラウザ（Kernel、Notte、BrowserStack、smol の microVM など）の lease。取得に時間のかかりうる資源なので、先に確保しておく対象になる |
| `services`（async generator で起動→`yield`→後片付け） | e2e 内のサービス寿命の管理。全ワーカーで共有される。**1回の `e2e run` の中だけ**なので、ランナーをまたいだ共有はオーケストレーター側の仕事になる |
| `--workers` / `--fully-parallel` | 既定のワーカー数は「コア数の半分、CI では 1」 |
| `--timings <file>` | ワーカーが複数のとき、記録のないファイルを先に、残りを長い順に流す（LPT を内蔵） |
| `--shard i/n` | 件数で連続に切り出す。serial グループは分割しない |
| `--changed-since` + `filters`（decision model） | 変更に関係しそうなテストを選び、可能性の高い順に流す。p/t 順（失敗確率 ÷ 時間）の考え方に近い |
| リプレイキャッシュ（`.e2e/cache/`）、`--strict-cache` | 一度通った `agent.act` を記録し、次からモデルを呼ばずに再生する。**キャッシュに当たるかどうかで所要時間とコストの分布が別物になる**。スケジューラは「再生可能か」を unit の属性として持つべき |
| `--debug` | フェーズ別の時間（`engine.init`、`session.launch` など）と、ステップごとのモデル時間・トークン・コスト（$）を出す |
| `--reporter json` / `junit` / `ctrf`、`e2e list --reporter json` | アダプタはこれで書いた。`--output` はプロジェクトの中でないと拒否される |

### エージェント型 E2E を OR のモデルに入れると

- **資源制約**: モデル API のレート制限や同時接続数は、ワーカー単位で消費する容量つき資源になる。`proctor.config.json` の `resources` と suite 側の `"resources": { "model-api": "per-worker" }` で表せる。プランナーは k をその容量で頭打ちにする（`test/planner.test.ts` の 'a per-worker resource caps concurrency across suites'）
- **コスト目的**: 時間だけでなく $ も最小化したい。キャッシュに当たる unit を先に回し、当たらない unit は予算の範囲で選ぶ（ナップサック）
- **ばらつき**: エージェントのステップは所要時間のばらつきが大きい。平均ではなく p90 で見積もり、長いものを先に流す
- **リトライ**: エージェントは非決定的なので、リトライは別ワーカーで行い（ci-queue と同じ）、末尾に溜めない
