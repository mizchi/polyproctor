# コマンド

実験で使ったコマンドの一覧。もとは README の「動かし方」にあった。数字の出どころは [results.md](results.md) の各節（括弧の数字が §n）。


```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
```

Chromium は `$PROCTOR_CHROMIUM`、なければ `/opt/pw-browsers/chromium-*/chrome-linux64/chrome` を使う。
pytest、Go、Python 3、cargo（Rust）が必要。

```bash
npm install --save-dev polyproctor              # プロジェクトで使う（Node.js 24 以上。パッケージには作った dist/ が入る）
npx ppr --help                                  # コマンドとフラグの一覧（src/cli.ts の頭）。構成は要らない。ppr help、ppr -h も同じ
npx ppr --version                               # パッケージの版（-v も同じ）
```

```bash
node src/cli.ts discover                        # unit を列挙して .proctor/units.json に保存。command.discover がコマンドなら plan と run でも毎回探索する（117）
node src/cli.ts plan --strategy optimized       # 計画と下界、ガントチャート（実行しない）
node src/cli.ts plan --order fail-first --mutator-selection js=.proctor/mutator.json  # plan と run。mutator select-tests --since HEAD --format json の出力を suite ごとに 1 つ。同じバッチで同点なら、見積もりが延びない範囲で変異を検出したファイルを先にする（103、108）
node src/cli.ts plan --affected --json --mutator-selection js=.proctor/mutator.json  # 選んだテスト、失敗確率、開始順と mutation の集計。対象がなければ null。--only、--scope も指定できる
node src/cli.ts run --affected --mutator-since js=HEAD  # plan と run。同点のファイルを繰り上げられる場合だけ、js の cwd で mutator select-tests --since HEAD --format json を呼ぶ。suite ごとに --mutator-selection とどちらか一方（109）
node src/cli.ts plan --affected --bail --mutator-since js=HEAD --json  # run にも同じ指定。先頭の検出ファイルを分けると判定が早まる場合、search.shapes.js.detectorProbe が先行バッチの unit 数（111）
node src/cli.ts run --affected --bail --mutator-since js=HEAD --mutator-cache  # 同じ入力で再実行する場合に検出ファイルを再利用する。plan でも同じ（112）
node src/cli.ts plan --order fail-first --detections rust=rust/mutants.out/outcomes.json --detections go=reports/go.json  # run でも同じ。入力の形式は §113。suite ごとに検出履歴は 1 つ
node src/cli.ts run --strategy optimized        # 実行して履歴を更新。.proctor/runs/<id>/trace.json を出す
node src/cli.ts analyze                         # suite ごとの a, b とオーバーヘッドの割合、学んだ f(n)
node src/cli.ts calibrate                       # 全 suite を既定の k で、次に k = 1〜C で単独に走らせて学ぶ（--ks 1,2,4 で k を選ぶ）
node src/cli.ts bench --reps 3                  # results.md の §1 の実験（戦略の比較）
node src/cli.ts plan --search full              # 広い探索で計画する（--search-margin 0 で、モデルの上での最良をそのまま取る）
node src/cli.ts bench-search --reps 5           # 座標降下、広い探索、最初のモデル、parallel を交互に走らせる（12）
node probes/summarize-bench.ts .proctor/bench-*.json  # ベンチの表
node probes/probe-cpu.ts                        # CPU の測り方の確認（ビジーループとスリープ）
node probes/compare-corrections.ts .proctor/runs    # 混雑の補正の候補を、sequential の実行（単独）と比べる
tar xzf results/runs-2026-12-08-measured-correction.tar.gz -C /tmp && node probes/compare-corrections.ts /tmp/runs-2026-12-08-measured-correction
node probes/sweep-k.ts 2 4                      # suite ごとに k を 1〜4 に変えて、単独で走らせる（f の正解）
node probes/stretch-by-rate.ts <較正の実行> <実行>...  # 補正後の unit の時間を、較正の実行と比べる（k、進行率ごと）
node probes/fixed-shapes.ts 3 'rigid|vitest=1x3,playwright=1x4,e2e=1x3,pytest=1x1,go=1x4|1'  # 形を固定して走らせ、見積もりと比べる
node probes/learned-vs-sequential.ts <ベンチの実行のディレクトリ> <その履歴>  # 学んだ unit の時間と solo の合計を、sequential と比べる
python3 probes/crowd-residual.py <ベンチの実行のディレクトリ>   # 混んだ batch の、補正しても残る遅れ（中央値と和）と、並んで走った suite
python3 probes/fit-interference.py <ベンチの実行のディレクトリ> <その履歴>  # suite の組ごとの干渉をフィットする（numpy が要る）
python3 probes/sim-vs-actual.py <ベンチの実行のディレクトリ>    # batch の実際の時間 ÷ シミュレーションの時間、suite ごと
node probes/resimulate.ts <ベンチの実行のディレクトリ> <その履歴>  # 計画した実行を今のモデルでシミュレーションし直す（単独での進行率や干渉を外した版も）
tar xzf results/runs-2026-12-08-self-rate-n.tar.gz -C /tmp
node probes/replay.ts /tmp/runs-2026-12-08-self-rate-n results/history-2026-12-08-self-rate-n.json          # 計画した実行を記録のまま再生する（12）
node probes/diagnose-runs.ts /tmp/runs-2026-12-08-self-rate-n results/history-2026-12-08-self-rate-n.json   # 下界との gap、使われなかったコア時間、Graham の証明書（--otlp <実行> で OTLP も）
node probes/search-compare.ts /tmp/runs-2026-12-08-self-rate-n results/history-2026-12-08-self-rate-n.json  # 探索の生成器を 1 つずつ足したときの、モデルの上でのメイクスパン
node probes/costmodel-replay.ts /tmp/runs-2026-12-08-self-rate-n results/history-2026-12-08-self-rate-n.json # 見積もりのモデルの変種で学び直して再生する、Monte Carlo
node probes/residuals.ts /tmp/runs-2026-12-08-self-rate-n                                                  # 再生の誤差を、batch、混み具合、suite に分ける
node src/cli.ts run --reporter dot --reporter junit=out.xml  # ケースを来たそばから dot で、終わったら JUnit で書く（13）
node src/cli.ts run --config proctor.generic.json --only node-test,shop-e2e  # command アダプターの構成。--only で suite を選ぶ
node src/cli.ts coverage --config proctor.generic.json  # 最後の実行のカバレッジを比べる（--run <実行> で選ぶ）。coverage.json と LCOV を書く
node src/cli.ts coverage unit=lcov:a.lcov e2e=v8:dir --web-root . --include 'src/**'  # ほかのツールのカバレッジから
node src/cli.ts affected --config proctor.generic.json       # 前回からの変更が触れるテストと、その理由（14）
node src/cli.ts run --config proctor.generic.json --affected # それだけを流す。カバレッジのある suite の実行は、毎回 coverage-map を更新する（--no-record で止める）
node probes/affected-mutants.ts                          # shop に変異を 1 つずつ入れ、選択の見落としと、全部流したときとの時間を比べる（14）
node src/cli.ts run --config proctor.generic.json --affected --order makespan  # --affected は既定で落ちそうなテストを先に流す（fail-first）。makespan で終わりを早くする順に（15）
node probes/fail-first-mutants.ts                        # 変異の正解を取り、順序ごとの最初の失敗までの時間と、実際の実行を比べる（15。--truth <前の結果の json> で正解を使い回す、--cores 1）
node src/cli.ts report unit=tap:a.tap py=junit:b.xml go=go-json:c.jsonl --reporter list  # 複数のランナーの結果を 1 つの報告に
node src/cli.ts exec --format tap -- node --test --test-reporter=./src/node-test-reporter.mjs test/graph.test.ts  # 任意のコマンドの出力を読みながら報告
node src/cli.ts exec --format junit --suite py --results out.xml -- npx some-runner  # 標準出力ではなく、コマンドが書いたファイルを終わってから読む（--suite で報告の suite の名前）
node fixtures/bench/gen.mjs                     # node:test と vitest のベンチの fixture を作る（16）
node probes/bench-native.ts --reps 10           # proctor と、node --test・vitest run を直接走らせたときを比べる（16。--only node-tiny で選ぶ）
PROCTOR_PROFILE=1 node bin/ppr.mjs run --config proctor.bench.json --only node-tiny --strategy parallel --no-learn  # 段ごとの時刻
node bin/ppr.mjs run ...                        # src/cli.ts と同じ CLI を、JS にした dist/ から速く起動する（16）
node bin/ppr.mjs run --config proctor.generic.json --retries 2  # 落ちたテストだけを、2 回まで新しいプロセスで流し直す（17）
node bin/ppr.mjs shards 3 --config proctor.generic.json      # 3 台への分け方を、件数、LPT、下界の局所探索で比べる（--out で書く）
node bin/ppr.mjs shards 3 --config proctor.generic.json --out split.json  # unit 一覧が変わったら全台で同じ計画を作り直して共有する（117）
node bin/ppr.mjs run --config proctor.generic.json --shard 2/3 --shard-plan split.json  # 全 unit がちょうど 1 回ずつ割り当てられていないと終了コード 2
node bin/ppr.mjs run --config proctor.generic.json --shard 2/3  # 2 台目のぶんだけ流す（--shard-by count|work|bound、--shard-plan FILE）
node bin/ppr.mjs merge .proctor/proctor.generic/runs/<id> ...    # シャードの実行を 1 つにまとめ、判定、reporter、終了コードを出す
node probes/shard-compare.ts                             # 3 通りの分け方を実際に流して比べる（17。--learn 8 --reps 3 --state DIR --label L: シャードごとの実行の時計と見積もりも、72）
node probes/estimate-bias.ts --learn 8 --reps 3 --state DIR --label L  # 空の状態から学習する実行と、学習しない実行の見積もりの誤差（72）
probes/pw-retry/run.sh                                   # Playwright の自前のリトライと、別のプロセスでの流し直しの時間（17）
node bin/ppr.mjs run --config proctor.flaky.json             # 結果を .proctor/proctor.flaky/results.db に記録し、隔離中のテストは見張りつきで免除する（18〜22。--no-quarantine、--no-watch、--watch-alpha 0.01、--watch-correction lond|spend|bonferroni|none、--watch-attempts 10、--watch-period N|90d|3mo、--watch-period-from DATE、--watch-lane i/L|auto|auto/W、--sources-by lines|files|suite、--no-relabel、--db FILE、--no-record）
node bin/ppr.mjs flaky --config proctor.flaky.json           # flaky なテスト、隔離、変化点、失敗の理由のクラスタ、原因の行（35。--json）
node bin/ppr.mjs db merge <シャードの results.db> ... --config proctor.flaky.json  # シャードの DB や、並んで走った実行の DB をまとめる。二重に使った見張りの番号と取り分を、借りの行で返す（24）
node bin/ppr.mjs state merge <各機械の .proctor/> ...                 # シャードの各機械の状態（履歴、カバレッジ map、結果の DB）を、出発点だったこの状態にまとめる（examples/large）
node bin/ppr.mjs run --state <DIR> --shard 1/3                     # 状態を DIR に置いて流す（1 台をその機械の写しで。examples/large/scripts/simulate-ci.mjs）
node bin/ppr.mjs db lanes --config proctor.flaky.json        # CI の実行のうち、どれがどれと同時に走ったかと、学んだレーンの数（25）
node probes/flaky-sim.ts --tag watch                     # fixtures/flaky を変えながら 55 回流し、検知、隔離、見張りを正解と比べる（18、19。--arms quarantine,quarantine-suite,retries で腕を選ぶ、--eval-only で前の DB を評価し直す、21。quarantine-bonferroni の腕は 22。quarantine-norelabel の腕は 33。原因の行の順位も出す、35）
node probes/sources-replay.ts                            # ファイルを 1 つずつ変えたことにして、テストごとの sources が変わるテストの割合を数える（21。--edits で実際の編集、28〜30）
node probes/affected-langs.ts --reps 2                   # fixtures/flaky の 7 つの suite に変異を入れ、選択の見落としと fail-first の順序を数える（34、テストのファイルの変異は 36）
node probes/fail-first-priors.ts                         # 2 つの probe が保存した picks で、fail-first の段の重みを比べる（オフライン、38）
node probes/affected-langs.ts --suites flaky-node         # flaky-node だけの変異（node-each のテストごとのカバレッジ、39）
node probes/watch-mc.ts                                  # 見張りの誤報と費用を、flaky-sim の履歴と m 件の flaky の族でオフラインに繰り返す（19、20。20 までの既定の bonferroni、6 試行で）
node probes/watch-online-mc.ts                           # 1000 回の実行を続け、見張りの誤報と、故障を落とすまでの実行を方式ごとに比べる（22。--m 50、--max-attempts 6、--breaks 0,0.02,0.1。--periods 1000,250 で期間ごとに配る方式も、23。--concurrent 1,2,4 で並んで走る実行も、24。--bursts 4 で同時に走る数が変わる CI と、レーンの割り当て方も、25。--d-by watches,breaks で LOND の D の数え方も、26。--calendar steady,growth,lumpy で、時刻のある実行と時間の期間も、27）
node src/go-tap.mjs --list [--go-flag -tags=x]   # go test ./... が組むテストのファイル（go list。Go の suite の discover、58）
node src/go-tap.mjs [--coverage DIR] [--go-flag F] [--test-flag -short] [--grep RE] FILE ...  # そのファイルのテストを go test と同じに流し、TAP 14 を書く（58。結果は go test -json と同じ、パッケージの点、59）
python3 -m pytest --collect-only -p no:cacheprovider -p no:terminal -p pytest_proctor --proctor-files  # pytest が集めるファイル（PYTHONPATH=src。pytest の suite の discover、58）
node src/cargo-each.mjs [--each] [--coverage DIR] [--only UNIT:NAME] -- UNIT ...  # cargo アダプターの cargo test（パッケージごと、doc tests も。58。全部を組んでから流す、プロジェクトの runner を通す、PROCTOR_CARGO_RUNNER=node で sh なし、59。パッケージが 1 つなら cargo test をそのまま流す、PROCTOR_GATE_WRITE で関所、PROCTOR_GATE で関所の答えを使う、60。cargo test が組むパッケージを全部 -p で渡す、ワークスペースも直に流す、cargo metadata の答えを ~/.cache/proctor に覚える、61。sh のない環境の別の doc tests はディレクトリの filter で、--each はバイナリを cargo の順に書く、62。関所のない batch の cargo test は、ppr が cargo-each を通さず直に流す。sh のない環境の別の doc tests は cargo test --list の名前で選ぶ、63）
npm run typecheck                               # tsrs で型チェック（npm run typecheck:tsc で tsc）
npm run lint                                    # oxlint。警告が 1 つでもあれば落ちる（--deny-warnings、77）
npm test                                        # 単体テストを ppr 自身で流す（proctor.self.json。node-each でテストごとのカバレッジ、リトライ 1 回、新しい 10 回分の実行だけを残す。77）
npm run test:changed                            # 前回からの変更が届くテストだけを流す（--affected、77）
npm run test:node                               # 同じテストを素の node --test で（ppr が壊れたとき用、77）
npm run mutation                                # mutator で、origin/main からの変更の mutant を流す（なければ HEAD から。Node 24、102）
npm run mutation -- --include src/risk.ts       # ファイルの mutant を全部（1,000 行のファイルで約 4,000 個、何時間もかかる。2 回目からは変わらないものの結果を使う、102）
npx mutator accept <key> --reason "<なぜ意味が変わらないか>"  # 生き残った mutant を、意味が変わらないものとして mutator.accepted.json に入れる（102）
npm run mutation -- --include src/comments.ts --config <そのファイルのテストだけを include する Vitest の構成>  # 届くテストのファイルを 1 つにして、1 回を短くする（comments.ts の全部で約 10 分、105）
npm run mutation -- --include src/comments.ts --only <key> --only <key>  # 見つからなかった mutant だけを流し直す（ほかは前の結果を使う、105）
npx vitest run -c mutation/vitest.config.ts     # mutation と同じ形で、テストを全部 Vitest で流す（Node 24、102）
npm run check                                   # 「通った」の定義: lint → tsrs → tsc → ppr でのテスト（fail-first、--bail）。最初に落ちた段で止まり、最後の行に通った段、落ちた段、流さなかった段を書く（--full で test:node も、--keep-going で全部、84）
node bin/ppr.mjs run --config proctor.self.json --order fail-first --bail  # 落ちそうなテストから流し、確定した最初の失敗で止める。走っている batch を殺し、残りは始めず、時間を学ばない。最後の行に流さなかったものを書く（84）
node bin/ppr.mjs run --config proctor.self.json --status github  # ppr の判定を commit status の `ppr` に書く。始めに pending、最初の失敗が確定した瞬間に failure（ジョブの終わりを待たない）、落ちなければ最後に success。PPR_STATUS_TOKEN か GITHUB_TOKEN（statuses: write）、GITHUB_REPOSITORY、PPR_STATUS_SHA か GITHUB_SHA を読む。PPR_STATUS_TOKEN はテストのプロセスに渡さない。書けなくても実行は落とさない（85）
node bin/ppr.mjs kpi --config proctor.self.json --last 50 --markdown  # 実行ごとの KPI（.proctor/<構成>/kpi.jsonl）を、どこで、どう流したか（イベント、順序、--bail、--affected）ごとに中央値と p90 の表にする。--json で数のまま。定義は docs/kpi.md（85）
PPR_KPI_TAG=mutation node bin/ppr.mjs run --no-kpi  # run は既定で KPI の 1 行を kpi.jsonl に足し、最後に kpi: の 1 行を出す。--no-kpi で足さない。PPR_KPI_TAG で何のための実行かを書く（: より前で表を分ける、85）
node scripts/ci-kpi.mjs --runs 8                # GitHub Actions の最近の 8 回: 待ち、準備、ppr、後片付け、赤（最初の failure の status、なければジョブの終わり）と緑までの時間（--json、--repo、--workflow、--job。ワークフローの中では、引数なしでその run の時刻を KPI の行に足し、表をジョブの summary に書く、85）
node bin/ppr.mjs run --config proctor.self.json --resume  # 同じコードのそれまでの実行で通らなかったものだけを流す: 落ちたユニット、--bail か --budget で止めた（止めた batch でも、持っているテストの数だけ報告して通ったユニットは通った、98）、始めなかったユニット、理由をテストが言わずに死んだ batch のユニット。同じコードとは、CI なら run と commit（GitHub の GITHUB_RUN_ID、GITHUB_JOB、GITHUB_SHA。「Re-run failed jobs」はそのまま。ほかの CI は PPR_RESUME_KEY）、手元なら git の HEAD と変えたファイルの中身（ppr の状態と、追跡しない出力 coverage/ や target/ などは除く）。suite の構成が変わればその suite は流し直す。全部通っていたら全部を流し直す。記録する実行はどれも（--resume でなくても）.proctor/<構成>/checkpoint.json を書く。PPR_RESUME=off（0、false、no）なら、--resume でも checkpoint を使わずに全部を流す（checkpoint は書く）。on、1、true、yes、空はそのまま。ほかの値は終了コード 2（86）
node bin/ppr.mjs run --affected --scope src/auth/  # 変更が届くテストのうち、自分の受け持ちに届くものだけを流す（87）。受け持ちは、ディレクトリ（/ で終わるか、実在するもの。その下の全部）、glob（* ? [）、ファイル。, で区切るか、--scope を繰り返す。空（--scope "$AGENT_SCOPE" の未設定）なら受け持ちなし。プロジェクトの外は終了コード 2。届くとは、記録の上で、受け持ちのファイルの関数のコードを走らせた（V8。読み込んで先頭の文だけが走ったのは届かない。関数のないファイルは、どこかを走らせた）、行を走らせた（ほかの形式）、読んだ、テストのファイルが受け持ちの中にある、受け持ちの中の変更がそのテストを選んだ、のどれか。外したテストは、名前と、前に走ったときの時間を出す。記録のないユニット、記録にないテストがあるかもしれないユニット（テストのファイルが記録の外で変わった）は丸ごと残す
node bin/ppr.mjs run --scope src/auth/,src/session.ts  # --affected なしなら、受け持ちに届くテストの全部（87）
node bin/ppr.mjs run --affected --scope src/fsck.rs:url_ok  # 関数の単位の受け持ち（88）。FILE:NAME は、ファイルの関数、メソッド、クラス、モジュール（bar、Foo::bar、Foo.bar、Foo > bar）。FILE:N、FILE:N-M は、今のファイルの行。届くとは、記録の上でその行のどれかを走らせたこと。行は、記録したときのファイル（記録が持つ写し）との差分で、そのときの行に写して比べる。デコレーター、Python の def の行（読み込んだときに走る）は入れない。今のファイルにその名前がなければ終了コード 2
node bin/ppr.mjs run --affected --scope src/index.ts:answering.failed  # 関数の中の関数（クロージャ、入れ子の関数）の受け持ち（89）。outer.inner、outer::inner、outer > inner、または名前だけ（どの関数の中の同じ名前も）。関数を名前に結び付ける文（const f = (x) => {、function f(、def f(、f = lambda、let f = |x| {、fn f(、f := func(、OCaml の let f x =）を、関数の中身から字下げで見つける。行は頭の次の行から（頭の行は外を呼んだときに走る）。1 行の関数は、その行
node bin/ppr.mjs affected --scope src/auth/         # 流さずに、何を選び、受け持ちで何を外すかを出す（87）
node bin/ppr.mjs state import ../ci-state/proctor.self  # ほかの場所で作った状態（CI の .proctor/<構成> を artifact にしたもの、別の checkout のもの）を、この checkout の状態に取り込む（87）。coverage map は、両方にあるテストなら新しい記録を取る（ただし、ここで落ちた記録は残す）。履歴は、観測の多いほう（同じならここの）。結果の DB は合わせる。取り込んだ後の --affected は、取り込んだ記録から選ぶ
node bin/ppr.mjs run --budget 1m              # ppr の起動からテストの終わりまでを 1 分に収め、その中で落ちそうなものから流す（98）。時間は 60、60s、1m、1m30s、500ms（数だけなら秒）。ユニットごとの落ちる見込み p の −ln(1 − p) を見積もりの時間で割った値の高い順に、見積もった終わりが残りの時間に収まるものを取る（収まらないものは飛ばし、後の短いものを取る）。変わった行の落ちる見込みは、その行を流したテストの間で分ける（n 件なら 1 − (1 − p1) の 1/n 乗。p1 は変わった行ごとに学ぶ）。その行のファイルの名前を挙げるテスト（同じファイル、同じ語幹、テストの名前の言葉がファイルの語幹か先頭で宣言する名前）には、重み W の分だけ多く分ける（W は学ぶ。事前の値は 4、100）。変更が届くテストの見込みがそろわないユニットは、見込みの高いテストだけ（ユニットの一部。見込みが同じテストは一緒に）と残りに分けて取る。残りは一部の後でだけ取り、両方を取れば丸ごと流す（99）。見積もりは、この構成の最近の 20 回の、最後まで流れて通った実行が見積もりの何倍かかったか（中央値。1〜2 倍、3 回より少なければ 1 倍）で直す（kpi.jsonl）。--affected か --scope があればその中から、なければ全部から選ぶ。順序の既定は fail-first。選んだものの計画が残りの時間を超えれば、減らして計画し直す（2 回まで）。始めに選んだ数、見積もり、選んだものと全部のどれかが落ちる見込み、外したもの（見込みの高い順に 6 つ）を stderr に書く。時間が来たら、走っている batch を殺し、残りは始めない（--bail と同じ。止めた実行は時間を学ばない）。時間切れは失敗ではない: 終わったテストが通れば終了コード 0。最後の行に、外したもの、止めたものを書く（その実行は、それらの判定ではない）。どのユニットも収まらなければ終了コード 2。止めた batch のユニットのうち、持っているテストの数（前に丸ごと流したときの数）だけ報告して全部通ったものは、通ったと数える。だから同じコードの --resume は、外したもの、終わる前に止めたもの、落ちたものから選ぶ
node bin/ppr.mjs run --pass-with-no-tests       # テストを見つけない suite、テストを 1 つも報告しない suite でも落とさない（既定は落とす、84）
node bin/ppr.mjs run --config proctor.self.json --keep-runs 3  # 実行の後、.proctor/<構成>/runs に新しい 3 回分だけを残す（履歴、coverage-map、結果の DB はそのまま。77）
node examples/single-machine.ts                 # 実践例（notes/patterns.md の表）
node examples/multi-machine.ts
node examples/objectives.ts
```

**エージェントが main や dev に速く push する流れで**（87。[results.md](results.md) の §87）

自分の受け持ちを宣言し、rebase の後で、変更が届くテストのうち受け持ちに届くものだけを流す。ほかの人の変更だけが届くテストは、その人と CI に任せる（外したものは名前で出る）。

```bash
ppr state import ci-state/proctor.config         # 初めの checkout で 1 回: CI の状態から始める（ない記録は、最初の実行が全部を流して作る）
git fetch origin && git rebase origin/dev
ppr run --affected --scope "$AGENT_SCOPE" --bail  # 受け持ちと、受け持ちの変更が届くテスト。落ちたら直してから push
```

受け持ちが関数なら、`AGENT_SCOPE=src/fsck.rs:url_ok,src/fsck.rs:credential_ok` のように関数で書く（88）。テストが 1 つのバイナリを起動し、そのバイナリが多くのファイルを走らせるプロジェクト（newvcs の nv）では、ファイルの受け持ちはほとんど絞れず、関数の受け持ちが絞る。

newvcs の `nv.toml` なら、書き込みのたびに後ろで流す検査にできる（`auto = true`）。nv は、流している間にファイルが変わった検査の結果を捨てる。ppr は、その間に書かれたファイルを走らせたテストの記録を古い（stale）として、次の `--affected` で流し直す。

```toml
auto = true                 # 書き込みのたびに、後ろで流す

[checks.unit]
run = "ppr run --affected --bail --config proctor.config.json"
timeout = 600
```

CI は、main（や dev）の push で、状態を artifact に残す。

```yaml
- run: npx ppr run --config proctor.config.json
- uses: actions/upload-artifact@v4
  if: always()
  with: { name: ppr-state, path: .proctor/proctor.config, retention-days: 7 }
```

**CI に出す前に、手元で 1 分だけ**（98。[results.md](results.md) の §98）

落ちそうなテストから、1 分に収まるだけを流す。落ちたら直してから push し、通ったら残りを CI に任せる。

```bash
ppr run --budget 1m              # 全部のユニットから
ppr run --affected --budget 1m   # 変更が届くユニットから
ppr run --budget 1m --resume     # 同じコードで、まだ通っていないもの（外したもの、止めたもの）から、もう 1 分
```

`--strategy` は `sequential`（`a && b && c`）、`parallel`（全部同時）、`optimized`。
`--order makespan|fail-first` で、終わりを早くするか、最初の失敗を早く知るかを選ぶ（`--affected` か `--budget` のときの既定は fail-first）。
`--admit 1` で投入上限をコア数に固定する（過剰投入しない）。`--shapes vitest=1x3,e2e=2x1` で、optimized の suite の形（batch の数 × ワーカー数）を固定する（残りの suite は探索する）。
`--own-browser` で、Playwright のワーカーが自分で Chromium を起動する（共有のブラウザのサービスを待たない）。`--quiet` で batch ごとのログを出さない。`--measure-cpu` で、学ばない実行でも batch の CPU を測る。
`--red-cost S|off` で、fail-first のときのリトライの基準（リトライで緑になったはずの赤い実行の費用、秒。既定 600）を変える。`off` なら suite のリトライの回数どおりに流し直す。
`coverage --compare A:B` で、2 つの suite のカバレッジを比べる（unit と e2e など）。
`--cpu-model workers|util|learned` で需要のモデルを選ぶ（既定は `learned`）。CPU の測定は Linux の `/proc` を使い、ほかの OS では測らずに w = 1 のまま動く。
fixtures を作り直すときは `node fixtures/gen.mjs` を実行する。各言語のループの速さを測り、1ms あたりの反復回数を焼き込む。

終了コード: 0 は通った（`--budget` の時間が来て止めた実行で、終わったテストが通った、も含む）。1 はテストが落ちた（テストを 1 つも報告しなかった、`--bail` で止めた、も含む）。2 は使い方か構成の誤りで、`error: …` の 1 行と、次の行に直し方を書く（スタックは出さない）。3 は ppr 自身の誤りで、スタックを出す（84）。
