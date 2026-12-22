# polyproctor

[English](README.md) | 日本語

言語に依存しないテストオーケストレーターの試作。CLI のコマンドは `ppr`。

## proctor は何か

多言語のリポジトリには、言語ごとのテストランナー（vitest、Playwright Test、node:test、pytest、go test、cargo test、moon test など）が並ぶ。
CI はふつう、それを `a && b && c` で順に流すか、全部同時に起動する。
どのテストを流すか、どこでリトライするか、flaky なテストをどう扱うかは、ランナーごとにばらばらになる。

proctor は、そのランナーの **外側** に立つ。

- テストを走らせるのは、これまでどおりランナー。
- proctor が決めるのは次のこと:
  - どのテストを流すか
  - どの順で、何回の起動に分け、いくつのワーカーで流すか
  - 落ちたテストをどこまで流し直すか
- ランナーの出力は 1 つのモデルで読み、1 つの判定と 1 つの結果の DB にまとめる。

ランナーとの契約は、Bazel の Test Encyclopedia と同じく小さい。

- コマンドを起動し、終了コードと結果の形式を読む。
  - 形式: TAP、JUnit / xUnit、go test2json、CTRF、各ランナーの JSON。
  - カバレッジ: V8、LCOV、go、istanbul、LLVM。
- 構成に `command` と形式を書けば、どのランナーも動かせる（[results.md](docs/results.md) の §13）。

proctor は、テストの実行を次の問いに分けて、それぞれに答える。

| 問い | proctor の答え | 主なファイル | 記録 |
|---|---|---|---|
| 何を流すか | 前回から変わったコードのブロックに届くテストだけ。テストごとのカバレッジを、そのときのファイルの中身と一緒に覚え（coverage-map）、カバレッジの外の入力は `inputs` の glob で見る | `affected.ts`, `blocks.ts`, `comments.ts`, `coverage.ts` | §14, §28, §34, §36, §42, §45, §46, §47, §48, §49, §50, §51, §52, §53, §54, §55, §56, §57 |
| どれが落ちそうか | 変わった行、ファイル、テストが、前にどのテストを壊したかの履歴から、unit が落ちる確率（risk）を見積もる | `risk.ts` | §15, §38 |
| どう並べるか | suite を moldable job とみなし、suite ごとの batch の数とワーカー数、優先度、投入上限を、シミュレータの上で探す。目的は makespan。fail-first なら、判定までの時間と、落ちるときも含めた終了時間の期待値 | `planner.ts`, `graph.ts`, `search.ts` | §1, §12, §15, §43, §44 |
| どう流すか | コア予算と資源の容量を守って batch を起動する。ブラウザや dev server はサービスとして 1 回だけ起動し、ランナーどうしで共有する。落ちたテストだけを新しいプロセスで流し直す | `executor.ts`, `services.ts`, `retry.ts`, `adapters.ts` | §4, §17, §42, §58, §59, §60, §61 |
| どう判定するか | 試行をまとめて、passed / failed / flaky / skipped / exonerated を判定する（ResultDB v2）。同じコードで通って落ちたテストを flaky として隔離し、隔離中も見張る。flaky の原因の行も出す | `verdict.ts`, `resultdb.ts`, `flaky.ts`, `causes.ts` | §17〜§27, §35, §37 |
| 次にどう生かすか | 実行ごとに、次のものを学ぶ。`f(n)` は同時ワーカー数による伸び | `history.ts`, `cpu.ts` | §2, §5〜§11, §43, §44 |

「次にどう生かすか」で学ぶものは次のとおり。

- unit の時間
- 起動のコスト
- CPU 重み
- 同時ワーカー数による伸び
- 干渉
- 落ちるときの時間
- 一緒に落ちる度合い

proctor がしないこと:

- テストを書く仕組み（アサーション、fixture、ブラウザの操作）は持たない。ランナーのものを使う。
- ビルドの依存グラフ（Bazel のような）は持たない。テストの入力は、カバレッジと `inputs` で見る。
- 複数台への分配では、分け方を出して、その 1 台分を流す（`shards`、`--shard`）。機械の手配はしない。

## 1 回の実行で起きること

`node bin/ppr.mjs run --config proctor.realworld.json --affected` の流れ。
状態は構成の横の `.proctor/` に、構成ごとに分けて置く（`proctor.realworld.json` なら `.proctor/proctor.realworld/`。`--state DIR` でほかの場所に）。

1. **discover**: suite ごとに unit を列挙する（`adapters.ts`）。unit はテストのファイルで、Go ならパッケージ。
2. **select**: 前回の実行から変わったブロックに届くテストを選ぶ（`affected.ts`）。結果は選んだ理由つき。
   - 読むもの: `coverage-map.json`
3. **risk**: 選んだ unit が落ちる確率を見積もる（`risk.ts`）。
4. **plan**: batch の形と順序を決め、シミュレーションで見積もる（`planner.ts`）。
   - 出すもの: makespan、下界、判定までの時間 E[V]、終了時間 E[T]
5. **execute**: 計画を順に実行する（`executor.ts`）。
   - サービスを起動し、batch を投入上限まで起動する。
   - 落ちたテストを、流し直す価値がある間だけ流し直す（`retry.ts`）。
6. **record**: 結果を記録する。
   - 時間と落ち方を `history.json` に書く。
   - カバレッジを `coverage-map.json` に書く。
   - 試行を `results.db` に書く。
   - 実行の記録を `runs/<id>/` に書く: `trace.json` は Perfetto で開ける。
7. **judge**: 判定を出す（`verdict.ts`、`flaky.ts`）。
   - 試行を 1 つの判定にまとめる。
   - 隔離中のテストを免除するか、見張りで落とすかを決める。
   - 結果を reporter（TAP、JUnit、dot、list）に書く。
   - 終了コードを返す。

## 計画の考え方

モデルの定義は [docs/model.md](docs/model.md) にある（E[T] は「落ちるときの終わり」）。

- batch の時間は `T = a + LPT_k({d_u·f(n) + b})` で表す。
  - `a`: 起動の固定コスト
  - `b`: unit ごとの隔離コスト
  - `d_u`: unit の時間
  - `f(n)`: 同じ suite のワーカーが n 個同時に走るときの伸び
- batch はコアを需要（忙しいワーカー × CPU 重み）だけ使う。
  - シミュレータは投入上限まで batch を起動し、コアを processor sharing で分ける。
- 目的は makespan。
  - 面積、最長の suite、資源の 3 つの下界との差（gap）で、スケジューリングで縮む問題かどうかを見る。
- fail-first では、落ちそうなテストを先に流す。比べるのは次の 2 つの和。
  - **E[V]**: 最初の失敗が分かるまでの時間の期待値
  - **E[T]**: 落ちるときも含めた終了時間の期待値
- E[T] の場合分け（§43、§44）:
  - 落ちそうな unit が落ちる場合を分ける。混ぜ方は、一緒に落ちる度合い ρ で決める。
    - 一緒に落ちる場合: 危ない順に落ちる。
    - 別々に落ちる場合: それぞれが独立に落ちる。
  - 落ちる unit は、落ちるテストの時間（タイムアウトまで）と、そのリトライの時間をとる。
  - 場合ごとに、計画の順序のまま再シミュレーションする。後ろの batch への遅れも数える。

## 動かし方

```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
```

- Chromium は `$PROCTOR_CHROMIUM` を使い、なければ `/opt/pw-browsers/chromium-*/chrome-linux64/chrome` を使う。
- fixture によっては pytest、Go、Python 3、cargo（Rust）が要る。

```bash
node bin/ppr.mjs plan --config proctor.config.json --strategy optimized   # 計画、下界、ガントチャート（実行しない）
```

```bash
node bin/ppr.mjs run --config proctor.config.json                         # 実行して学ぶ
```

```bash
node bin/ppr.mjs affected --config proctor.realworld.json                 # 前回からの変更が触れるテストと、その理由
```

```bash
node bin/ppr.mjs run --config proctor.realworld.json --affected           # それだけを、落ちそうな順で流す
```

```bash
node bin/ppr.mjs flaky --config proctor.flaky.json                        # flaky なテスト、隔離、変化点、原因の行
```

```bash
npm run check
```

- `npm run check` が、このリポジトリで「通った」の意味だ（[AGENTS.md](AGENTS.md)、§84）。lint、型チェック（tsrs）、tsc、ppr でのテストを、安い順に流す。
  - 最初に落ちた段で止まり、最後の行に、通った段、落ちた段、流さなかった段を書く。
  - テストは落ちそうなものから流し、確定した最初の失敗で止める（`--order fail-first --bail`）。`npm run check -- --full` で `npm run test:node` も流す。
- ppr の終了コードで、何が落ちたかが分かる（§84）。0 は通った。1 はテストが落ちた（テストを 1 つも報告しなかった、も含む）。2 は使い方か構成の誤りで、`error: …` の 1 行と、次の行に直し方を書く。3 は ppr 自身の誤りで、スタックを出す。
- CI（[.github/workflows/ci.yml](.github/workflows/ci.yml)、§84）: pull request では、落ちそうなテストから流し、最初の失敗で止める。main への push では、全部を最後まで流す。ppr の状態（時間、カバレッジの map、結果の DB）は、actions/cache で実行から実行へ渡す。ツールは同時に入れ、ppr の判定は、最初の失敗が確定した瞬間に commit status の `ppr` に書き（`--status github`）、実行の KPI をジョブの summary に書く（§85）。再実行（「Re-run failed jobs」）は、前の試行の続きから流し、そこで通ったユニットは流さない（`--resume`、§86）。
- `npm test` は、ppr 自身のテストを ppr で流す（[proctor.self.json](proctor.self.json)、§77）。
  - `test/*.test.ts` を全部、node-each で、ファイルごとに 1 つのプロセスで流し、`src/` のカバレッジをテストごとに取る。
  - 落ちたテストは 1 回流し直し、通れば flaky とする。実行の最後に、最後まで落ちたテストと、その理由の 1 行目を並べる。
  - `.proctor/proctor.self/runs` には、新しい 10 回分の実行のディレクトリだけを残す（`--keep-runs 10`）。
- `npm run test:changed` は、前回の実行からの変更が届くテストだけを流す（`--affected`）。
  - どのテストのカバレッジにもない `src/` のファイルや、`test/`、`fixtures/`、`scripts/`、`bin/`、package のファイルの変更では、suite を全部流す。ドキュメントの変更では、それを読む test/docs.test.ts だけを流す（§84）。
- `npm run test:node` は、同じファイルを素の `node --test` で流す。ppr 自身が壊れたとき用だ。
- `npm run mutation` は、`src/` の mutation tests を [mutator](https://github.com/mizchi/mutator) で流す（§102）。コードを 1 か所ずつ変え、そこに届くテストを Vitest で流す（[mutation/vitest.config.ts](mutation/vitest.config.ts) が `node:test` を Vitest のものに向ける）。引数なしなら origin/main からの変更を、`-- --include src/risk.ts` ならファイルの全部を流す。Node 24 が要る。コードのすることを変えられない mutant は、理由を付けて [mutator.accepted.json](mutator.accepted.json) に入れる（`npx mutator accept <key> --reason <text>`）。CI は、push と pull request の変更で流す。報告で、関所ではない。
- `npm run lint` は、警告が 1 つでもあれば落ちる（`oxlint --deny-warnings`。examples も見る）。
- `bin/ppr.mjs` は、`src/` を JS にした `dist/` から速く起動する。`node src/cli.ts` でも同じ CLI が動く。
- 実験で使ったコマンドの一覧は [docs/commands.md](docs/commands.md) にある。
  - probe、ベンチ、再生、シミュレーションのコマンドも含む。

## プロジェクトで使う

```bash
npm install --save-dev polyproctor
```

```bash
npx ppr run --affected
```

**実験機能。** [mutator](https://github.com/mizchi/mutator) を変更前に一度流し、変異を検出したテストを記録しておく。suite 名が `js`、`cwd` が `.` なら、編集ごとに次を実行する。

```sh
mkdir -p .proctor
npx mutator select-tests --since HEAD --format json > .proctor/mutator.json &&
  npx ppr run --affected --mutator-selection js=.proctor/mutator.json
```

`plan` と `run` の fail-first で同点のとき、変異を検出したファイルを先にする。テストの選択と失敗確率は変えない。フラグは suite ごとに 1 つ渡せる。JSON の場所はコマンドを打つディレクトリから、JSON 内のテストの場所は suite の `cwd` からの相対パス。

`schemaVersion: 1` では検出数が正の `detections[].file` を読む。静的解析だけの場合と検出が空の場合は順序を変えない。バージョンのない旧形式は `killers` を読む。未対応のバージョンはテスト実行前に終了コード 2 で止まる。

`ppr plan --affected --json --mutator-selection js=.proctor/mutator.json` で実行前に計画を確認できる。`mutation.matchedUnits` は選んだファイルのうち検出履歴がある数、`mutation.mixedTies` は検出の有無が分かれた同点グループの数。同点でも並列実行の開始順が変わらないことがある。前回のスナップショットを更新する前に JSON を作る。[測定結果は §103](docs/results.md#103-fail-first-で同点のときに変異の検出履歴を使う2026-12-23)。

- Node.js 24 以上が要る。
- 試したのは Linux だけ（CI は ubuntu-latest）。macOS と Windows では試していない。
- 0.x の試作。構成、フラグ、状態（`.proctor/`）の形は、マイナーバージョンの間で変わりうる。
- `ppr --help` はコマンドとフラグの一覧（src/cli.ts の頭）を出す。`ppr --version` は版を出す。
- パッケージには作った `dist/` が入っている（`npm pack` が `prepack` で作る）。だから ppr が書き込めない場所に入れても、そのまま動く。main を入れるなら `npm install --save-dev github:mizchi/polyproctor`。こちらには dist/ がなく、ppr が最初の起動で作るので、書き込める場所に入れる。
- プロジェクトは構成のあるディレクトリ（既定は今のディレクトリの `proctor.config.json`）か、構成の `root`。
- ランナーは npm scripts と同じように探す: suite の `cwd` から上へ `node_modules/.bin`、最後に ppr 自身のもの。
- コマンドの中の `{root}` はプロジェクト、`{ppr}` は ppr のパッケージ（その reporter や plugin）。
- `.proctor/` は CI の実行の間で残す（actions/cache）。`--shard` なら、あとで各機械の状態を `ppr state merge` でまとめる。

## 例

[examples/](examples/README.ja.md) に、ppr を使う 3 つのプロジェクトがある。それぞれにソース、テスト、構成、GitHub Actions のワークフロー、動かした結果がある。

| | 何か | テスト | 見せるもの |
|---|---|---:|---|
| [small](examples/small/README.ja.md) | チップの計算機: node:test と Playwright | 13 | いちばん小さい構成、両方からのカバレッジ、`--affected` |
| [medium](examples/medium/README.ja.md) | 弁当の注文: TypeScript、Go、Python、Playwright | 26 | どの言語も読む契約のファイル、起動するスタック、PR での見張り |
| [large](examples/large/README.ja.md) | 生成したモノレポ: 24 パッケージ、6 サービス、Go の 8 パッケージ、3 アプリ | 686 | 4 台、共有のサンドボックス、`state merge`、flaky なテスト |

## 構成

構成は JSON で書く（`src/model.ts` の `Config`）。例は `proctor.realworld.json`。

```json
{
  "cores": 4,
  "services": [{ "name": "browser", "kind": "browser" }],
  "suites": [
    {
      "name": "api",
      "adapter": "command",
      "cwd": "fixtures/realworld/api",
      "defaultWorkers": 2,
      "retries": 2,
      "command": {
        "run": ["node", "{ppr}/src/node-each.mjs", "--concurrency={workers}", "--coverage={out}/coverage", "--", "{units}"],
        "discover": { "glob": "tests/**/*.test.ts" },
        "format": "tap"
      },
      "coverage": { "format": "v8", "path": "coverage", "include": ["src/**"], "role": "unit", "inputs": ["**", "!**/*.md"] }
    }
  ]
}
```

| 項目 | 意味 |
|---|---|
| `root` | プロジェクトのディレクトリ。構成からの相対パス（既定は構成のディレクトリ）。構成をほかの場所に置くとき |
| `cores` | 使ってよいコアの数（既定は機械のコアの数） |
| `services` | 起動して共有するもの: `browser`（Playwright の ws と CDP）、`static`、`command`（起動を待つ正規表現と、env に流す値） |
| `resources` | 容量つきの共有資源（API のレート制限、端末など）。`per-worker` か `per-batch` で数える |
| `suites[].adapter` | `command`（どのランナーでも）か、専用のアダプタ（`vitest`、`playwright`、`e2e`、`pytest`、`go`、`cargo`） |
| `suites[].command` | 起動のコマンドを書く。`{units}`、`{workers}`、`{out}`、`{grep}`、`{cwd}`、`{root}`（構成のディレクトリ）、`{ppr}`（ppr のパッケージ）を埋める。ほかに unit の見つけ方、結果の形式、テストの選び方、`gate`（batch の前に 1 回だけ組むか集めるコマンド。そのエラーで全部の batch が止まる。§60。pytest と Playwright のコマンドでは推し、`false` で止める。§61） |
| `suites[].coverage` | カバレッジの形式と場所。`perTest`: テストごとに取る。`role`: unit か e2e か。`inputs`: カバレッジに出ない入力（データ、設定）の glob。git が無視するファイルは、glob でなく名前をそのまま書いたものだけ |
| `suites[].services` | 起動を待つサービス |
| `suites[].resources` | 使う資源 |
| `suites[].maxWorkers`、`defaultWorkers` | ワーカー数の上限と、ランナーの既定 |
| `suites[].splittable` | 複数の起動に分けてよいか |
| `suites[].retries` | 落ちたテストを流し直す回数の上限。ランナーの自前のリトライは切る |
| `suites[].testTimeoutMs` | テストのタイムアウト。落ちるときの時間の事前分布になる |
| `suites[].parallelTests` | 1 つのファイルのテストをワーカーに散らすか（Playwright の fullyParallel） |
| `suites[].env` | 起動に渡す env |

## ディレクトリ

ファイルごとの役割は [docs/files.md](docs/files.md) にある。

```
src/          proctor 本体（上の表のファイル）。ランナー固有のコードは adapters.ts と、ランナーの横に置く reporter や plugin だけ
bin/ppr.mjs   速く起動する入口
test/         単体テスト（node:test のファイル。ppr 自身で流す: proctor.self.json）
fixtures/     各ランナーのサンプル。realworld/ は多言語の本屋（Rust、Go、TypeScript、Python、Playwright）
probes/       確かめるためのスクリプト: ベンチ、再生、変異、シミュレーション
examples/     ppr を使うプロジェクト（small、medium、large）と、実践例のシミュレーション
results/      実験の生データと表
docs/         モデル、概念、最適化、見張り、実験の記録、コマンド、ファイル
notes/        Playwright と e2e の機能、パターン集、flaky なテストの取り組み
reports/      汎用の依存グラフ solver に向けた調査報告（research_notes/ はその観点ごとのメモ）
proctor.*.json    構成: config（4 コア、5 suite）、generic（command アダプタだけ）、bench、flaky（7 つのランナー）、realworld（本屋）、self（ppr 自身のテスト）
```

## 分かったこと

実験の記録は [docs/results.md](docs/results.md) にある（§1〜§105）。主なもの:

- **1 台で CPU が律速なら、全部同時に起動して OS に任せるのが強いベースライン**（§1、§12）。
  - スケジューラが効くのは次の 3 つ:
    - 分けられないランナーを分ける
    - rigid な仕事を過剰投入から守る
    - 下界との差で、問題の種類を判定する
  - 測る側（記録と再生、診断）がいちばん役に立った。
- **見積もりは、測った実行待ち、単独の観測、suite の同時ワーカー数で学ぶと ±数% に入る**（§6〜§11）。
  - いちばん危なかったのはコールドスタートの観測。
  - 計画した実行は、§72 まで 9.5% 楽観的だった（同じ計画を繰り返すと 18%）。理由は 7 つあった。混雑の補正で戻した時間で学んだ CPU 重み、steal と ppr が取るコア、探索が使った順序の逆の f(n)、平均で持った batch の需要、アダプターの起動の時間、サンプラーが ppr の CPU を読む時刻、状態ごとに振れた vitest の起動とファイルの固定費。今は −3.5〜−5.4% と −3〜0% で、同じ計画は 11.1s でなく 9.5s で走る。学習した時間でシャードに分けた計画は、最大 −17% から −2〜−9% になった。
  - go のテストのバイナリは、goroutine が runtime のスレッドの間を移り、離れたスレッドが仕事のないまま CPU を待つので、CPU の share が進行を低く見る（0.47、本当は 0.56）。§73 で、開始時刻のある unit を、CPU の密度と、batch のスレッドがほとんど待たなかった区間の密度の比で直すようにした。go の学んだ時間は、単独の時間に対して状態ごとに −12〜+11% だったのが −2〜+5% になり、件数で分けた 4 シャードは −18% から −10% になった。
  - vitest の JUnit の `timestamp` は書いた時刻で、unit に開始時刻がなかった。§74 で、JSON reporter から開始時刻を読み、ワーカーを最初のファイルから最後のファイルまで（ファイルの間の import も）忙しいと数え、単独の密度を、混んだときの忙しいワーカー 1 つあたりの需要から取るようにした。需要は、ワーカーが 1 つのスレッドで走る suite では 1 コアに収まり（pytest と vitest で 0.98〜1.04）、go では超える（1.14〜1.22）。vitest の学んだ時間は、単独の時間に対して +19% だったのが +3〜+5% になり、go と pytest は −4〜+3% のままだ。
  - §74 は unit を、空いたワーカーのうちいちばん遅く終わったものに並べた。そのため、次のファイルを import しているワーカーを終わったとみることがあり、その tick の CPU が、残ったワーカーの短い unit に入った（その tick の vitest の 200ms 未満の unit で +9〜+12%）。§75 で、始まっていない unit があるうちは全部のワーカーが忙しく、その後 1 つずつ空くと数えるようにした。その tick の偏りはなくなり、200ms 未満の unit は 2% ほど短く学ぶ。1 つの状態では、ひどく混んだ最初の実行で vitest の需要を 1 コアを超える 1.14 と読み、単独の密度を 0.8〜0.9 の tick（0.80）から取って、基準の k=3 に +9% が残った。その状態では計画の見積もりが悪くなった（固定した計画で −12%）。
  - ひどく混むと、vitest の需要も 1 コアを超えて読める。取り分 0.3〜0.6 の tick で、最初の実行は 1.14 だった（後ろの短いファイルの段が重なった）。§76 で、需要を実行の混んだ tick のうち混み方の軽いほうの半分から取り、1 スレッドとみる上限を、最初の実行の vitest（1.06 まで）と go（1.09 から）の間の 1.07 にした。15 の状態で辿り直すと、vitest の最初の実行の補正は +3.9%（最大 +21.8%）から +1.3%（+8.7%）になった。シャードの計画の誤差は平均 3.3%、計画した実行は −4.7%（同じ計画を繰り返すと −4.0%）だ。
- **選択は、行の中の文字の範囲、import の行、ブロックまで見たカバレッジで、見落としなしに効く**（§14、§28、§34、§36）。
  - 本屋の 26 のコミットでは、流したテストは全部の 10%、時間は 51%（§42）。
  - 効かなかったのは、カバレッジの外にあるもの。コメント、データ、ヘルパーの追加、タイムアウトのリトライで、それぞれ直した。
  - コメントは、行の始まり方ではなく字句で見分ける（§45）。行末に足したコメントは何も流さない（前は 968 個のうち 840 個でテストを流した）。`*` で始まる Rust の行も、コードとして見る。CSS、HTML、XML、YAML、TOML、shell も同じに読む（§66）。YAML の block scalar の行のコメントと、shell の `"$(...)"` の中のコメントはコメントとみる。`"..."` の中の backquote の中の引用符の文字列は、もうコメントと読まない（§68）。SQL（plpgsql の関数の本体も）、C と C++、make、Dockerfile、INI、.env も字句で読み、suite の入力のそれらのファイルのコメントだけの変更は何も流さない。方言や道具で引用符の読み方が違うところは、ファイルのコメントを分からないとする（§69）。Java、Kotlin、Scala、Swift、C#、R、Ruby も字句で読む（text block、テンプレート、raw string、ヒアドキュメント）。Ruby の `/` と `%(` のように、名前がメソッドか変数かで読み方が変わるところは、ファイルのコメントを分からないとする。Perl はどの変更も変更とみる（§70）。
  - ブロックも同じ字句で区切る（§46）。文字列の中の行は、もうブロックを始めない。その途中で、node のテストのファイルが「ランナーが読んだファイル」として記録され、自分のテストからも全部のブロックを隠していたのを見つけた。テストの本体の変更で何も選んでいなかったが、いまはそのテストを選ぶ。V8 のコードの行も同じ字句で決める（§47）。テンプレート文字列の中の行は、コメントのように始まっていてもコードだ。
  - TS の型だけの行（`interface`、`type`、オーバーロード）は、コードの行とみない（§48）。node の型の除去やバンドラが消すので、V8 は数えない。前は、そのファイルを読み込んだテストが全員それを走らせたことになっていた。いまは、`interface` の変更で何も選ばない。コードの行の中の型（戻り値の型、`as T`、`private`）だけの変更も、何も選ばない（§49）。本屋の 200 個の型の変更では、前は延べ 8254 件のテストを選んでいた。`const enum` もコードの行とみないが、tsc が値を使うところに埋め込むので、その変更は import と同じく、そのファイルを読み込んだテストすべてを選ぶ（§50）。
  - V8 の位置は、V8 が走らせたコードのものだ。変換したり生成したりしたコード（node の `--experimental-transform-types`、ビルドの出力、バンドル、開発サーバーの配った TS）は、source map で元のソースに戻す（§51）。前は、変換した TS のファイルで、だれも呼ばない関数を走ったとし、走った行を見落としていた。粗い map は、生成したテキストとソースが共有するトークンまで細かくする。index map も読む。ブラウザーのテストのカバレッジには、開発サーバーの map を入れる（§52）。バンドルが消したコードのうち、呼んだときに走るもの（関数、クラスのメソッドとインスタンスのフィールド）は走らなかったとみる。読み込むときに走るもの（定数、enum、クラスの頭と static のメンバー）は、変えれば残るようになりうるので、走ったとみる。変換が作ったコードの走らなかった範囲は、map が指すソースについて何も言わない（§53）。map がなく、テキストがファイルと違うスクリプト（長さと、関数の名前の位置で見る）は、ファイル全体を走ったとみる。map がなくても、見落としではなく、選びすぎになる。変換したファイルの初めの読みは、同じ結果のまま 15〜50% 速くなった（§54）。mapper を平らな配列にし、コメントを隠さずにトークンから捨て、AST を 1 回だけたどり、V8 の行で文字ごとに正規表現を試すのをやめた。node-each は、フックが手にしている生成したテキストを書くので、変換し直さない。NODE_V8_COVERAGE の記録も変換し直さない（§55）。ppr が先に読み込むフックが、ES モジュールを node の代わりに node と同じ呼び出しで変換し、走らせたテキストを記録の横に書く。node が走らせるものと記録は、フックがあってもなくても同じで、9 ファイルの初めの読みは 248 → 201ms になった。require と CommonJS の TS も変換し直さない（§56）。フックを `--require` で読み込み、node の CommonJS の読み込みが変換するところ（`Module.prototype._compile`）でも、node と同じ名前で変換する。23 の例で、node 22、24、25 の出力と記録はフックがあってもなくても同じで、readV8 の変換し直しは 50 回から 4 回になった。re-export する TS、require したグラフの CommonJS、worker も変換し直さない（§57）。エクスポートの字句には node と同じく TS を渡し、モジュールの `_compile` を getter にして、テキストを bind した node の `_compile` を返す。スタックにフレームは増えない。31 の例で出力と記録はフックがあってもなくても同じで、readV8 の変換し直しは 72 回から 0 回（node 24 は 2 回）になった。
  - その場で呼ぶ関数（ファイルのコードを包む IIFE）、AMD の `define`、メソッドのオブジェクト（`Object.assign(X.prototype, {...})`、`module.exports = {...}`）のメンバーもブロックにする（§68）。テストが呼ばない関数やメソッドの変更は、そのテストの新しいコードにならない。
  - テストが起動した子プロセスが走らせた行も、そのテストのものにする（§78）。node-each は、テストごとに子プロセスのカバレッジのディレクトリを渡す（`NODE_V8_COVERAGE`）。node-each の中で node-each を流すテストには、内のテストが走らせた行が全部入る。ppr 自身のテストでは、`src/node-each.mjs` や `src/go-tap.mjs` の変更が、全部でなく 30 のうち 3 つのファイルを流すようになった。
  - テストが起動した子プロセスが読んだファイルも、そのテストが読んだものにする（§79）。node-each は、テストが起動する node のプロセスに小さなフックを読み込ませる（`NODE_OPTIONS`）。フックは子が読んだファイルを読んだときに書くので、殺された子や走り続ける子の分も入る。ppr 自身のテストでは、関所のテストが起動する Playwright だけが読む `tsconfig.json` の変更が、全部でなく 30 のうち 1 つのファイルを流すようになった。
  - JS、TS、Python のモジュールの一番上に足した文は、モジュールを読み込むときに走るので、ファイルを読み込んだテスト全部に触れる（§78）。前は、最後の関数の後に足すと、周りの行を走らせたテストにしか触れず、たいてい何も選ばなかった（`src/coverage.ts` の最後に足しても何も流れなかった）。
- **落ちるときの時間も計画に入れる**（§43、§44）。
  - 30s のタイムアウトが k=1 の batch に直列に並ぶと、通るときの計画では見えない。
  - 落ちるときの時間と、一緒に落ちる度合いと、リトライを期待終了時間に入れた。
- **ランナーを外から起動しても、上乗せは 1〜7%**（§16）。
  - 大半は TypeScript の読み込みだった。oxc 系の道具で JS にして縮めた。
- **go test、cargo test、pytest は、ppr を通しても、それぞれで流すのと同じに流れる**（§58〜§66）。
  - unit は `go list`、`cargo metadata`、pytest 自身の集め方で集める。ビルド制約、ワークスペース、doc tests、`harness = false`、pytest の設定は、ランナーのとおりだ。
  - cargo のテストのバイナリは、cargo の target runner を通して、cargo が走らせる場所と環境で走る。テストを 1 件ずつ流すとき（テストごとのカバレッジ）は、runner は書き留めるだけで、ppr がそこでテストを流す。
  - 16 の例で、テストとその結果が、ランナーを直接走らせたときと同じだった。時間は Go と Python が前と同じ、cargo は 85〜90ms 増えた。
  - ランナーが止めるところで止める（§59）。go test -json と同じに、結果のないテストは skip、落ちたテストのないパッケージの失敗はパッケージの点になる。テストごとに流してテストがバイナリを終わらせたら、パッケージやバイナリを丸ごと流し直す。cargo は先に全部のパッケージを組み、組めなければ何も流さない。pytest は集められないファイルで止まる。
  - プロジェクトの cargo の runner は cargo と同じ順で探し、通したまま流す。doc tests もテストごとにカバレッジを取り、`sh` がなくても流せる。
  - batch に分けた suite も、ランナーを 1 回で流したときと同じに止まる（§60）。初めに関所が 1 回だけ、組むか（cargo）集める（pytest）。全部の batch がその答えを待つので、1 つの組めないパッケージや集められないファイルで全部が止まる。cargo のパッケージが 1 つなら cargo test をそのまま流し、cargo test を直接流すのとの差は約 90ms で、前より速い。doc test は profile の中の名前で見分けるので、テストごとのカバレッジでも k 件ずつ流せる。`go` アダプターは、落ちたバイナリの終わりの状態を出す。
  - pytest と Playwright の batch は、自分で集めた答えを書き、テストを流す前にほかの batch の答えを待つ（§61）。関所はまだ起動していない batch の分だけを集めるので、並べて起動すれば走らない。cargo は、どの cargo test にも cargo test が組むパッケージを全部渡すので、ワークスペースの feature も cargo test と同じになる。ワークスペースも 1 回の cargo test で直に流し、`cargo metadata` の答えを覚えるので、cargo test を直接流すのとの差は約 46ms（ワークスペースで約 60ms）になった。Linux では、バイナリを終わらせたテストを、exit を呼んだスレッドの名前で決める。
  - 関所のない cargo の batch は、間に ppr の何も挟まない `cargo test` で流す（§62）。cargo test を直接流すのとの差は約 4ms（ワークスペースで約 7ms）だ。テストのバイナリに読ませる小さなライブラリが、バイナリの引数と環境を書き留め、libtest がテストを始める順にスレッドへ番号を付ける。だからプロジェクトの runner を通しても、バイナリを終わらせたテストが流し直さずに分かる。pytest では、後から起動する batch も最初の batch と一緒に起動し、自分のファイルを集めてから順番を待つ。どのファイルも 1 回だけ集められる（3 つの batch で約 15% 速い）。Playwright の関所はどの reporter の横にも入り、`cargo metadata` のキャッシュはファイルの中身で見る。
  - 間に何も挟まない `cargo test` で流すものを広げた（§63）。`harness = false` のパッケージ、テストのバイナリに読ませるライブラリがないとき、テストを選ぶリトライ、まとめて取るカバレッジ、doc test のある lib の一部も、そのまま流す（`harness = false` の例で、cargo-each の 156ms が 74ms。cargo test は 65ms）。flag が unit より多く選んだバイナリは main の前で終わり、main が libtest より先に作ったスレッドは番号から除く。`sh` がなければ、doc tests をディレクトリでなく名前で選ぶ。Playwright の後の batch も待たせ（global setup があればその前で）、待たせるのはメモリーに入る数だけだ（3 つの batch で約 17% 速い）。どの batch の時間からも待った時間を引くので、待った batch と最初の batch の overhead が同じくらいになった。
  - doc test やバイナリと同じ名前のテストを選ぶとき、unit と同じ crate の名前の target があるとき、テストのバイナリに読ませるライブラリのないときも、そのまま `cargo test` で流す（§64。同じ名前の target で、cargo-each の 98ms が 55ms。cargo test は 45ms）。関所のある batch とテストごとのカバレッジは cargo-each のままにした。関所のある batch は、測っても速くならなかった（49ms と 52ms）。待たせる Playwright の batch は、別の読み込みを全部で 1 回にし（1 コアで約 14% 速い）、Playwright の時計を待った分だけ戻すので、`globalTimeout` が待ちを数えない。待たせる数は、走っている batch がこれから使うメモリーを引いて決め、足りなくなれば待っている batch がメモリーを放す。
  - globalTimeout だけの設定の待たせる Playwright の batch は、ファイルを 1 回だけ読み込む（§65）。Playwright の globalTimeout のタイマーを待った分だけ延ばすので、1 コアで 3 つの batch が 4230ms から 3520ms になった。`test-results` は suite の最初の batch だけが消すので、ほかの batch の出力を消さない。カバレッジを取るとき、Rust のテストが開いたファイル（読ませたライブラリが見る）と Go のテストが開いたファイル（go のテストの記録）を、node や pytest と同じく map に入れる（費用はばらつきの中）。cargo の原因の行は、LLVM の領域で行の中まで分ける。
  - Playwright の `.last-run.json` は、実行全体のものになる（§66）。batch ごとの結果を合わせるので、`--last-failed` は、どの batch で落ちたテストも流し、リトライで通ったテストは流さない。pytest のモジュールが import のときに走らせる行は、そのモジュールを読み込むテストにだけ入る（本屋の analytics で、テストとモジュールの組が延べ 792 から 449）。Go のテストの読んだファイルから、書いたファイルを外す。
  - node:test、Go のパッケージ単位、cargo-each も、テストの開始時刻を出す（§68）。node:test は reporter がテストのプロセスに渡すフックから、Go はテストの `=== RUN` の行（並列のテストは `=== CONT`）から、cargo-each は libtest の結果の行から取る。ファイルごとのプロセスで、後のファイルのテストが前のファイルの終わりに始まったように見えることがなくなった。OTLP は既定で http/protobuf で送り（JSON の 46% の大きさ。10000 個の span で 18.5ms）、gRPC と、HTTPS_PROXY / HTTP_PROXY / NO_PROXY のプロキシも使う。gRPC は受け手の RetryInfo の時間だけ待ち、`https://` のプロキシには http の受け手の要求も TLS で送る（§69）。OTLP/HTTP も、受け手の Status の RetryInfo の時間だけ待つ（§71）。
- **実行は一時ディレクトリに何も残さない**（§80〜§83）。
  - batch のプロセスと関所のプロセスは、それぞれの一時ディレクトリ（`PROCTOR_TMP`）を受け取る。ppr のランナー（node-each、go-tap、cargo-each、Playwright の関所）はその中に作り、ppr はプロセスが終わったら消す。時間切れで殺した batch や、メモリーのために放した batch も、何も残さない。テストや道具が自分で作る一時ファイルは、そのままにする。
  - ppr 自身のテストも、プロセスが終わるときに自分のものを消す。`npm test` 1 回で `/tmp` に 135 のディレクトリとファイル（576MB）が残っていたが、0 になった。
  - ppr 自身が殺されたとき（SIGKILL、SIGTERM、Ctrl-C）は、ppr がセッションを分けて起動した小さな片付け役が、ppr とのパイプが終わったのを見る。そして、ppr が終わりを見なかった batch のプロセス（そのディレクトリを環境に持つプロセスも）を殺し、ディレクトリを消す。約 60ms 以内だ（§81）。前は、ディレクトリが残り、batch も走り続けた。片付け役は ppr のプロセスの木の外で走るので、木ごと殺しても殺されない。先に片付け役が殺されたときは、ppr が新しいのを起こす。どちらも、ディレクトリは約 10ms で消える（§82）。片付け役の名前は node でないので、`pkill node` でも残って片付ける（§83）。ppr と同時に殺されたときは、ほかの片付け役が、起動するときと、待っている間の 1 分ごとに、片付け役ごといなくなった ppr の残りのプロセスを殺してディレクトリを消す（§83）。ppr の起動に約 2ms かかり、シェルの分が約 0.5ms 増えた。
- **壊れた変更は数秒で分かる。変更が触れたテストを先に流し、決まった失敗が出たところで止める**（§84）。
  - `--bail` は、リトライしても落ちたテストを見たところで、走っている batch を殺し、残りを始めない（リトライのない suite で、結果を流しながら報告する runner なら、落ちたその場で）。
  - ppr 自身のテスト（343 件、4 コア）で `src/` の 1 行を壊すと、`--order fail-first --bail` は 0.3s で失敗を知り、4.5〜5.7s で終わった。全部流すと、失敗を知るのは 19〜54s、終わりは 60〜68s だった。
  - 前の fail-first は、変更が触れた 1 件を後ろに置いていた（52.5s）。変更が触れないテストの多いファイルが、事前値だけでそれより高い risk になり、同じ理由で選んだテストも別々に落ちるとして数えていたからだ。今は、何も触れないときの各テストの率を全部のテストの率から始め、同じ理由で選んだテストは一緒に落ちるとみる。変更が触れた unit は、risk が小さくても先に流す。
  - polyproctor の CI は、PR ではこう流し、main では全部を最後まで流す。ppr の状態は actions のキャッシュで引き継ぐ。「緑」の定義は `npm run check` の 1 つだ。lint、型、そして同じ流し方のテスト。最後の行に、流さなかったものを出す。
  - テストを見つけない suite と、unit がテストを 1 件も報告しない suite は、失敗にする（`--pass-with-no-tests` で許す）。終了コードで、テストの失敗（1）、使い方の誤り（2、直し方つき）、ppr 自身の誤り（3）を分ける。ドキュメントのリンクとフラグは、テストで ppr と突き合わせる。
  - どれも、Anthropic の Rattle のリポジトリのプラクティスの調査（mizchi/playground の `2026-12-18-rattle-survey/`）から取り入れた。
- **CI が赤か緑かを言うまでの時間を KPI にし、実行ごとに記録する**（§85、[docs/kpi.md](docs/kpi.md)）。
  - `ppr run` は、実行ごとに 1 行を `.proctor/<構成>/kpi.jsonl` に足す。実行の始まり、最初の失敗が確定した時刻、終わりを、それぞれの見積もりと一緒に書く。変更の影響範囲の予測（カバレッジの map で変更が触れる unit）と、落ちたテスト、予測の外で落ちたテストも書く。`ppr kpi` は、イベントと流し方ごとにまとめる。CI では、`scripts/ci-kpi.mjs` が待ちと準備を足し、表をジョブの summary に書く。
  - §85 の前の polyproctor の CI では、壊れた PR が赤になったのは run ができてから 48s 後だった。そのうち 26s が準備で、ppr は 9s だった。§86 の後の draft PR は 23.2s で赤になった（待ち 7.0s、準備 11.8s、ppr の起動 2.2s、確定まで 2.3s）。
  - リトライのある suite では、危ない unit を 1 つずつの batch で流すようにした。失敗は、その unit のリトライだけで確定する。ppr 自身のテストで src/retry.ts を壊すと、`--order fail-first --bail` が止まるまでが 6.5〜7.9s から 0.9〜1.0s に、プロセス全体が 8.3〜10.1s から 2.4〜2.5s になった。
  - ppr の起動は 1.7〜1.9s から 1.4s になった。選択が、同じ変更を、そのファイルを走らせたテストごとに字句解析し直していたのを、1 回にした。
  - CI は、ツールを同時に入れる。失敗は、確定した瞬間に commit status の `ppr` に書き、ジョブの終わりを待たない。詳細のない TAP の失敗は、次の行を待たず、静かになって 100ms で出す。
- **同じコードの再実行は、通らなかったものだけを流す**（§86）。
  - 記録する実行は、通ったユニットを、コードの鍵と一緒に checkpoint に書く。鍵は、CI では run、job、commit（再実行はこれを変えない。ほかの CI は `PPR_RESUME_KEY`）、手元では git の HEAD と変えたファイルの中身だ。
  - `ppr run --resume` は、同じ鍵と suite の構成で通ったユニットを流さない。全部通っていたら、全部を流し直す。`PPR_RESUME=off` なら、それでも全部を流す。ppr の CI では、「Enable debug logging」を付けた再実行がこれを付ける。
  - ppr 自身のテストで 1 つを壊して最後まで流し、直して再実行すると、再実行は 63.1s から 1.9s になった。`--bail` で早く止めた実行は、終えたものが少ない。draft PR の「Re-run failed jobs」は、1 回目の状態を戻し、そこで通った 3 unit を流さなかった。
- **プロジェクトの一部を受け持つ書き手は、受け持ちに届くテストを流す**（§87）。
  - `ppr run --affected --scope src/auth/` は、変更が触れたテストのうち、記録の上で受け持ちのコードを走らせた（V8 では、その関数。モジュールを読み込んだだけのテストは数えない）か、受け持ちの中の変更が触れたものを残す。外したテストは名前で出す。ほかの人の変更は、その人と CI に任せる。
  - テストが走っている間に、そのファイルが書かれた記録は古いとし、次の `--affected` で流し直す。`ppr state import DIR` で、ほかの checkout や CI の状態を新しい checkout に取り込む。
  - mizchi/newvcs の server の写し（node:test の 164 件）で、ほかの人の変更と自分の壊す変更は 54 件を選び、受け持ちを付けると 23 件だった（12.3s。付けないと 17.5s、素の全部は 84.2s）。どちらも落ちる 1 件を見つけた。23 件は少なすぎた。§88 で、§87 がプロセスの 2 つ目からのテストが呼んだ関数の多くを「読み込んだだけ」にしていたと分かり、直すと 53 件になった。Rust の側（cargo の 1,083 件。ほとんどが `nv` を起動する）では、受け持ちで外れたのは 516 件のうち 4 件だった。ほとんどのテストが、ほとんどのファイルのコードを走らせるからだ。
- **書き手は、関数を受け持てる**（§88）。
  - `--scope src/fsck.rs:url_ok` は、関数、メソッド、クラス、モジュールを名前で（`Foo::bar`、`Foo.bar`）、`--scope FILE:N-M` は行で受け持つ。記録の上でその行を走らせたテストを残す。記録の後にファイルが変わったら、記録したときの写しとの差で行を戻す。
  - newvcs の Rust では、ファイルの受け持ちは 512 件を 324.7s で流した。`url_ok` なら 2 件（作り直しの後のテストは 0.4s）で、落ちる 2 件はその中にあった。server では、`curlOk` で 54 件が 1 件（0.9s）になった。
  - V8 は、テストごとの 2 回目からの取り出しに、ファイル自身の範囲を入れない。そのため §87 は、呼んだ関数の多くを「読み込んだだけ」にしていた。直すと、server の `src/fsck.ts` に届くテストは 44 件から 116 件になった。JS/TS の `///` の説明コメントは、コードの行に数えなくした。
- **書き手は、関数の中の関数を受け持てる**（§89）。
  - `--scope src/index.ts:answering.failed` は、クロージャや入れ子の関数を、外と一緒に（`outer.inner`、`outer::inner`、`outer > inner`）、または名前だけで指す。関数を名前に結び付ける文（`const f = (x) => {`、`def f(`、`let f = |x| {`、`f := func(` など）を、関数の中身から字下げで見つける。その行は頭の次の行からだ。頭の行は外を呼んだときに走る。
  - newvcs の server では、`answering` で 53 件、`answering.failed` で 1 件（1.2s。`--affected` だけでは 18.2s）になり、その 1 件が落ちるテストだった。Rust の側では、`SameToGit::of` に届くテストは 209 件、その中のクロージャ `entry` には 8 件だ。2 つの変更で流すと、8 件は 33.1s（起動 27.2s）で、落ちる 5 件を見つけた。
- **ppr 自身のテストを、ファイル、関数、クロージャで受け持つ**（§90）。
  - ppr の worktree に本体の checkout の状態を取り込み、2 人の書き手を置いた。1 人は `simulateGraph` の中のクロージャ `mutexOk` を壊し、もう 1 人はコメントの字句解析を変える。全部は 396 件で 46.3s、`--affected` は 106 件で 9.6s、ファイル、関数、クロージャの受け持ちは 11 件でおよそ 5s だった。どれも落ちる 1 件を見つけた。`execute` の中の `textOf` を壊すと、9 件を 3.7s で流した。
  - 見つけたものを直した。V8 で `;` や `,` や TS の型で終わる行は、その前のコードのものだ。source map は、それを持つ記録にだけ使い、同じ URL のほかの記録には使わない。JS/TS のクロージャの行は頭から始まり、V8 は頭の行をクロージャの回数で数える（`mutexOk` は 8 件から 55 件になった）。git が無視するもの（fixture の Cargo.lock、dist/）は出力で、変更でない。`inputs` に名前をそのまま書いたものは除く。
- **簡単に直せる限界から直す**（§91）。
  - V8 で、クラスのフィールドの関数（`static f =`、`#f =`、`private readonly f: T =`）と、型の引数に `=` のある const を、それを読み込むクラスやモジュールでなく、関数の回数で数える。引数を次の行から書くアロー関数（`const f = (`）を、中の関数とファイルの関数に数える。
  - 名前がない、同じ名前が 2 つ、知らないアダプタ、command に `run` や `format` がない suite は、使い方の誤り（終了コード 2）だ。前は、4 つが ppr の内部の誤り（3）で、知らない format はテストの失敗（1）で終わった。
  - 記録が測らないテストのファイルの helper を `--scope` で受け持つと、そのファイルで選んだテストを残す（前は 1 件も残さなかった）。
- **次に簡単な限界を直す**（§92）。
  - dist を source map で戻した記録で、map が関数の始まりを引数の中に置いても（`(k: LineKey) =>` の `k`）、宣言する行を関数の回数で数える。bin/ppr.mjs を起動するテストが届く src の関数のブロックは 321 個から 292 個、中の関数は 107 個から 79 個になった。
  - checkpoint を、batch が終わるたびに書く。途中で殺された実行（ジョブの時間切れ、取り消し）でも、終わった batch で通ったユニットが `--resume` に残る。
  - 頭の行で引数を書き始めるアロー関数（`const f = (a,`）と、引数の中に呼び出しのあるもの（`b = f()`）を関数に数える。その場で呼ぶ関数（`(() => {…})()`）は関数とみない。
- **さらに次の簡単な限界を直す**（§93）。
  - 失敗した実行は、終わったときに commit status の failure を、数と最初の失敗の説明に書き直す（`1 passed, 1 failed in 1.2s; first: a.t at 0.4s`）。前は最初の失敗の説明のままだった。
  - 外を書かない `--scope FILE:inner` が 2 つ以上の関数に当たると、当たったものと、1 つに絞る書き方（`outer.inner`）を stderr に書く。受け持つのは全部のままだ。
  - 3 段の呼び出しのある引数（`b = f(g(h()))`）と、括弧に包んだ関数の値（`f = ((x) => …) as T`）を関数に数える。その場で呼ぶ関数は、これまでどおり関数とみない。
- **続けて簡単な限界を直す**（§94）。
  - suite の cwd がない、ディレクトリでない、`cwd` を書かない設定と、run で command の suite のランナーが起動できない設定は、使い方の誤り（終了コード 2）だ。前は `spawn /bin/sh ENOENT`（1）、ppr の内部の誤り（3）、「テストを報告しなかった」（1）で終わった。
  - 関数の中のオブジェクトとクラスのメソッド（`async get(x) {`）を、包むものの名前の下の中の関数にする（`--scope FILE:make.api.get`、`make.Box.open`）。ppr の中の関数は 1305 個から 1375 個に、newvcs の写しでは 252 個から 287 個になった。前のメンバーの後ろのジェネレーターのメソッド（`*gen() {`）は、前のメソッドに混ざらない。
  - 括弧に包んだ関数の値の後ろに `.bind(…)` が続くものも、関数に数える。
- **自分のテストに受け持ちを当てる、2 回目**（§95）。
  - ppr の 11 個の関数を 1 行ずつ壊し、全部、`--affected`、`--affected --scope`、`--scope` だけで流した。どの流し方も、全部で落ちたテストを落とした。全部は 406 件（45.6〜56.9s）、`--affected` は 10〜33 件（3.1〜19.8s）だった。
  - 名前に `\` のあるテストに、カバレッジの記録がなかった（TAP の読み込みが `\\` を戻さなかった）。流れたのに自分のカバレッジのないテストは、そのことと一緒に記録し、`--affected` と `--scope` が、自分の記録ができるまで残す。
  - 11 個のうち 5 個は、どのテストも落ちなかった。そのうち 3 個に、落ちるテストを足した。
- **自分のテストに受け持ちを当てる、3 回目**（§96）。
  - ppr の src を、決まった規則と乱数で 30 か所（関数の中 20、関数の外 6、2 つのファイルの組 4）壊し、全部と `--affected` で流した。全部（409 件、60.2〜109.6s）で落ちた 13 個のうち、`--affected`（中央値 10 件、4.75s）が見逃したのは 1 個の 3 件だった。
  - その 3 件は、node を自分の `NODE_V8_COVERAGE` で起動する。そのプロセスが走らせたコードは、どのテストのものにもなっていなかった。そのプロセスが終わるときにテストのものにした。記録が届く `src/node-texts-hook.cjs` の行は、516 行のうち 21 行から 312 行になり、見逃しは 0 件になった。
  - どのテストも落ちなかった 17 個のうち、7 個は等価かほぼ等価だった。3 個に、落ちるテストを足した。遅くなるだけのもの（98.1s）と、関数の外の定数で 305 件を選び、全部より長くかかった `--affected` もあった。
- **自分のテストに受け持ちを当てる、4 回目: 実際の修正を戻す**（§97）。
  - ppr の 12 個の修正（§87〜§96）の src を 1 つずつ戻し、その修正と一緒に足したテストのまま流した。全部で落ちたテストを、`--affected` はどれも落とした。ただし、12 個のうち 9 個で、全部より長くかかった。
  - fail-first の batch が、長くて risk の小さい unit を最後に回していた。見積もりとオーバーヘッドは、ランナーが batch の順に取る形でなく、LPT の順で数えていた。batch の順を、その batch にとって一番よいものを 3 つ（risk の順、長い unit を間に合うように先に出した順、長い順）から選び、見積もりとオーバーヘッドをその順で数えるようにした。12 個の `--affected` の合計は、710.6s から 580.6s になった。
  - 1 つのプロセスで流すとき、読み込めないテストのファイルの失敗にファイルがなく、再試行が batch の全部（20〜40 個の unit）を流し直した。そのファイルの失敗にし、再試行はそのファイルだけを流す。
- **予算の中で、落ちそうなテストから流す**（§98）。
  - `ppr run --budget 1m` は、ppr の起動からテストの終わりまでを、その時間に収める。時間あたりに落ちそうな unit から、収まるものを取り（−ln(1 − p) を見積もりの時間で割った値で、貪欲に）、fail-first で流し、時間が来たら止める。止めたのは失敗ではない（終わったテストが通れば 0）。外したものと止めたものは、`--budget 1m --resume` で次に流す。
  - §97 の 12 個の戻した修正で、20s は 12 個のどれでも 1 件以上を落とし、落ちる 36 件のうち 31 件を落とした。確定した最初の失敗は、ppr の起動から中央値 4.3s だった（全部は 50.4〜102.8s）。10s では 20 件だった。見逃したものの多くは、同じか高い見込みの、もっと短い unit に負けた、5〜10s の unit のものだ。
- **落ちる見込みを、変わった行を流したテストの間で分ける。長い unit は、見込みの高いテストだけを取る**（§99）。
- **変わった行の見込みを、そのファイルの名前を挙げるテストに多く分ける**（§100）。
  - 変わった行を n 件のテストが流せば、テストごとに 1 − (1 − p1) の 1/n 乗で、p1 は実行ごとに学ぶ。§97 では、変わった行を 1 件だけが流したテストの 0.389 が落ち、128 件より多くが流したテストは 0.002 だった。
  - `--budget` は、変更が届くテストの見込みがそろわない unit を、見込みの高いテストの一部と、その後でだけ取る残りに分ける。同じ 12 個で、10s は 36 件のうち 24 件（§98 は 20 件）を落とし、20s の確定した最初の失敗は中央値 3.85s（4.3s）になった。§98 がどの予算でも外した 31.7s の test/cargo.test.ts は、変わった行をほかのテストが流さない、落ちる 1 件を、どの予算でも流した。
- **npm が入れる形のパッケージで試す**（§101）。
  - tarball を空白を含むパスに入れると、ppr が起動しなかった。パッケージの場所を URL の pathname で取り、`%20` が残っていた。node_modules の下では、node-each が .ts を読んだ。node はそこでは型を剥がさない。dist/ を時刻で選んでいて、npm は src/ を dist/ の後に展開する。どちらもリポジトリの中のテストでは起きない。test/package.test.ts は、npm が置く形のパッケージから ppr を流す。
  - パッケージには、作った dist/（`prepack`）、ライセンス（MIT）、`ppr --help` と `ppr --version` がある。ppr が書き込めない場所に入れても、そのまま動く。
- **ppr 自身のコードの mutation tests**（§102、§105）。
  - mutator が流すのは Vitest、Jest、Bun で、node:test ではない。ppr のテストは、`node:test` を Vitest に向けて、Vitest で流す。そこで流すと、ppr とそのテストの問題が 4 つ見つかった。道具の問題はなかった。Node 24 はメインスレッドに MainThread という名前を付け、node のプロセスを名前で選ぶテストは 3 つしか見つけなかった。Vitest はプロセスを殺すので、テストの一時ディレクトリが /tmp に残った（3,884 個）。Vitest は文字列の中の `@vitest-environment` を読んだ。ppr の node:test の reporter は、テストの結果と開始のあいだにほかのファイルのキューのイベントが来ると、テストの開始時刻をなくした。
  - src/risk.ts は、4 つのテストを足して、見つけた mutant が 83.6% から 98.8% になった。何も変えない 2 個を受け入れて 100% だ。子プロセスだけが届く mutant（多くのテストが起動する ppr の CLI）は見えない。
  - src/comments.ts は、自分のテストのファイルで見つけた mutant が 51.1% から 84.7% に、全部のテストでは 85.7% になった（§105）。どのテストも見つけなかった mutant ごとに、元のコードと違う読み方をするテキストを探した。少ないテキストで多くの mutant を見分けるものを選び、コメントと文字列に印を付けた 205 個のテキストの表にした。78 個は、どのテキストでも見分けられない理由（memo、oxc の木の形、テキストの終わり）を付けて受け入れた。残りは 432 個で、多いのは Ruby の文字列と言語の表だ。選んだテキストの結果を読むと、正しくないが安全な側の読み方が 3 つ見つかった。負荷の下で全部のテストを流すと、1ms の余裕では足りないテストが 1 つ見つかった。
- **flaky は、同じコードで通って落ちたかで見つけ、隔離する**（§18、§21、§28）。
  - 「同じコード」は、テストが走らせたコードのブロックで見る。
  - 失敗の理由は、毎回変わるもの（数字、UUID、一時ディレクトリのパス、ランダムな id、日付）を伏せてまとめる（§67）。前の版の DB は、開くときに作り直す。
- **隔離中のテストの見張りの誤報は、4 つの順に抑える**（§19〜§27）。
  - 実行の中では Bonferroni で抑える。
  - 実行の列では e-LOND で抑える。
  - 運用の期間で α を配る。
  - 並んで走る実行はレーンで分ける。レーンは CI の番号から自動で割り当てる。
- **flaky の原因の行は、落ちた試行と通った試行のカバレッジを比べると出る**（§35、§37、§39、§40）。
  - 比べ方は Ochiai。
  - 1 行の分岐は、走った部分で分ける（Go は coverprofile の block で、§67）。
  - 同点は失敗のスタックで分ける。
  - タイミングの故障では何も出ない。

## 限界と次の一歩

- 測ったのは 1 台の機械だけ。複数台では、OS の共有が効かず段取りが重いので、この枠組みがもっと効くはずだ。複数台への分割（CI shard）は、1 台に見立てて分け方を比べただけ（§17）。
- fail-first の段の重みは、fixture によって効き目が逆になった（§38）。実際の変更の列で確かめていない。
- 落ちたところが原因でもある行（py の raise）を、症状の行と見分けられない。
- 期待終了時間の場合分けは、一緒に落ちる度合いを 1 つの数 ρ で持つ（§44）。unit の組ごとの相関は持たない。
- 次にやるなら:
  - ランナーのプロセスを残したまま流し直す。
  - 実行をまたいでドライバを常駐させるかを決める。
- 節ごとの結論と次の一歩は、[docs/results.md](docs/results.md) の「節ごとの結論」にある。
- §105 の時点で残っている限界は、層ごとに、述べた節と一緒に [docs/limits.md](docs/limits.md) にまとめた（268 項目）。

## 文書の地図

| 文書 | 中身 |
|---|---|
| [docs/README.md](docs/README.md) | docs の索引と読む順 |
| [docs/concepts.md](docs/concepts.md) | 入れた概念を層ごとに |
| [docs/optimizations.md](docs/optimizations.md) | 入れた最適化と測った効き目（効かなかったものも） |
| [docs/model.md](docs/model.md) | プランナーとシミュレータのモデル: batch の時間、需要、履歴、混雑の補正、落ちるときの終わり（E[T]）、ドライバ |
| [docs/watch.md](docs/watch.md) | 隔離中のテストの見張りの統計と、その保証 |
| [docs/kpi.md](docs/kpi.md) | KPI: 赤と緑までの時間（待ち、準備、ppr の起動、確定）、見積もりの誤差、影響範囲の予測の見落としと精度。§86 の時点の値と目標 |
| [docs/results.md](docs/results.md) | 実験の記録（§1〜§105）。行った順。数字、表、生データへの道筋 |
| [docs/limits.md](docs/limits.md) | §105 の時点で残っている限界 |
| [docs/commands.md](docs/commands.md) | コマンドの一覧 |
| [docs/files.md](docs/files.md) | ファイルの地図 |
| [notes/playwright-and-e2e.md](notes/playwright-and-e2e.md) | Playwright 1.6x と npm `e2e` について確かめた機能 |
| [notes/patterns.md](notes/patterns.md) | 症状ごとの打ち手、既存ツールの対応する機能、実践例のシミュレーション |
| [notes/flaky-tests.md](notes/flaky-tests.md) | Google と LUCI の flaky テストへの取り組み（出典つき） |
| [reports/](<reports/多言語テスト 依存グラフ solver 調査.md>) | 汎用の依存グラフ solver に向けた先行実装と研究の調査、設計の提案 |

参考にした前例:

- Bazel の Test Encyclopedia
- Buck2 の外部テストランナー（TPX）
- CTest の `COST`
- Nx の Atomizer
- Knapsack Pro
- Shopify の ci-queue
- vitest-pool-fastforks、VMVM
- Google と Chromium の LUCI（ResultDB、flaky の隔離）

## ライセンス

MIT（[LICENSE](LICENSE)）
