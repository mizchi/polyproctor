# ファイルの地図

実験のディレクトリの中身と、ファイルごとの役割。括弧の数字は、それを入れた [results.md](results.md) の節（§n）。層ごとの見取り図は [concepts.md](concepts.md) の 1 にある。


```
src/
  model.ts      データモデル（Suite, Unit, Batch, Service, Resource, Plan）
  planner.ts    スケジューラ: LPT, シミュレータ（投入上限 + processor sharing）, 下界, 探索。fail-first の順序と、判定までの時間の期待値 E[V]（15）。落ちそうな unit が落ちるときの期待終了時間 E[T]（43）。一緒に落ちる場合と別々の場合の混合、再シミュレーション、リトライ（44）
  graph.ts      汎用のタスクグラフ（ノード、辺、資源、機械）と、そのイベント駆動のシミュレータ。planner.ts はこれを通してシミュレーションする（12）
  replay.ts     記録した計画を、batch・順序・投入のコスト・上限のまま、モデルの時間で再生する（12）
  diagnose.ts   投入の判断、クリティカルチェーン、slack、Graham の証明書（12）
  otlp.ts       実行を OTLP/JSON のトレースにする（span link、cicd.* / test.* / sched.* の属性）（12）
  search.ts     広い探索: Perotin–Sun の始点、upward rank、serial SGS と FBI、random keys、挿入。モデルの誤差の中では座標降下の計画を残す（12）
  costmodel.ts  見積もりのモデルの変種（log 空間、USL、ワーカー数による干渉、因子分解）、記録からの学び直し、Monte Carlo（12）
  results.ts    テストケースのモデルと、TAP / go test2json（ストリーム）、JUnit / xUnit、CTRF、vitest・Playwright・e2e の JSON の読み込み（13）。cargo の Running の行のソースと doc test の名前は空白を含んでよい。`harness = false` のバイナリ（`CargoNames.plain`）と、batch のものでない doc tests は読まない（63）
  reporters.ts  ケースを TAP 14、JUnit XML、CTRF、dot、list で書き出す（13）
  coverage.ts   V8（node、Chromium）、LCOV、go、istanbul のカバレッジを行と文字の範囲にそろえ、重なり、集合被覆、ユニットと e2e の比較を出す（13）。coveralls（moon）、bisect_ppx の .coverage、LLVM の profile（Rust。build id でバイナリを探す）も読む（29）。go のテストごとの profile のディレクトリと、cargo のテストごとの profile も読む（31、32）。行の中の部分: bisect の点（37）、V8 は構文（oxc-parser）から（39）。JS/TS のコードの行（`codeLines`）は comments.ts の字句で決める（47）。TS の型と import の文は外す（48）。const enum も外す（50）。変換したコードは source map で元のソースに戻す（51）。map がなく、テキストがファイルと違うスクリプトは、ファイル全体（52）。合うかを関数の名前の位置でも見て、BOM のずれを直す。変換と mapper をプロセスの中で覚える（53）。V8 の行は、テキストごとの空白でない文字の数の累積で、文字ごとに正規表現を試さない（54）。NODE_V8_COVERAGE の記録では、node-texts-hook.cjs が書いたテキストを使う（55、56）
  affected.ts   テストごとのカバレッジを、その時のファイルの中身と一緒に覚え（coverage-map）、変わった行に触れるテストを選ぶ（14）。JS/TS 以外では、テストが届くのにカバレッジが測らないブロック（const、型）への変更でも選ぶ（34）。コメントだけを変えた差分の塊は外す。行末のコメントも（45）。ランナーが読んだだけのファイル（テストのファイル自身）は、走らなかったブロックを持たない（46）。TS の型だけの変更の塊も外す。テストが読んだファイルは型を含めて比べる（49）。const enum の変更は、import と同じく、そのファイルを読み込んだテストすべてに触れる（50）
  sourcemap.ts  v3 の source map を読み（VLQ、インライン、横のファイル）、V8 の範囲を元のソースの位置に移す。map は粗いので、走った側に寄せる（51）。index map、トークンまでの区切り（差分）、バンドルが消した関数とクラス（52）。変換が作ったコード（53）。区切りを平らな配列で持ち、コメントは隠さずにトークンから捨てる（54）
  comments.ts   ソースのコメントの正確な位置。文字列の中の // や # はコメントにしない。JS/TS は oxc-parser、Python、Go、Rust、MoonBit、OCaml は文字列とコメントの走査。指示や pragma のように、道具が読むコメントはコードとみる（45）。複数行の文字列の位置も返し、blocks.ts が使う（46）。TS の型の除去が消す範囲と、import と re-export の文の範囲も AST から返し、coverage.ts が使う（48）。型を外したテキストの空白をそろえる（`cutOut`）。デコレーターのついたクラスの型には印をつける（49）。const enum の範囲も返す（50）。トップレベルの文と、関数とクラスの宣言の範囲も返す（52）。その範囲は、呼んだときに走るもの（関数、メソッド、インスタンスのフィールド）に限る（53）。AST は 1 回だけたどる（54）
  risk.ts       テストがどれくらい落ちそうかを、変わった行、ファイル、テスト、理由ごとの履歴から見積もる（15）
  node-test-reporter.mjs  node:test の reporter。全部のテストに場所を付けた TAP 14 を書く（13）
  playwright-tap-reporter.mjs  Playwright の reporter。テストが終わるたびに、場所を付けた TAP 14 を書く（15）。読み込めないファイルは落ちた点にし、関所の答えでテストを流さずに止まる（61）。`PW_TEST_REPORTER` で、ほかの reporter と並べても関所に使える（62）。Playwright の v2 の reporter で、onConfigure で待たせた batch の順番を待つ（63）
  playwright-gate.mjs  Playwright の関所。batch は読み込めなかったファイルを書き、onBegin でほかの batch の答えを待つ。`--list --reporter=` で関所、`--reporter=json,` で JSON の結果のアダプターの batch（61）。止まった batch は `stopped-<id>.json` を書き、ppr はそれを読み込めなかったファイルの点にする（62）。`PROCTOR_HOLD` の batch は、onBegin で関所を通ったあとに順番を待つ。global setup、web server、plugin のある設定では、onConfigure で、ファイルを `playwright test --list` で別に読み込んでから待つ（`setsUp`、`listArgs`）。待ったときを `waits-<id>.json` に書く。v2 の reporter（63）
  history.ts    実行時間の履歴（EWMA）と、オーバーヘッドの最小二乗フィット。通る時間と落ちるテストの時間を分けて学び、落ちるときの unit の時間を出す（43）。落ちるテストの割合と、一緒に落ちる度合い ρ も学ぶ（44）。待たせた batch のメモリー（`heldRss`、63）
  adapters.ts   ランナー固有のコードはここだけ（discover / invocation / parse / cases）。`command` は、どのランナーもコマンドと形式で動かす（13）。`cargo` は cargo test（17）。カバレッジが llvm なら `-C instrument-coverage` で組む（29）。`coverage.perTest` なら `cargo-each.mjs` で 1 件ずつ流す（32）。`go` は go test -json。unit は go list のテストのあるパッケージ、流し直しは `-run`（58）。落ちたテストのないパッケージの失敗はパッケージのケースで、その流し直しはパッケージを丸ごと流す。テストのファイルのビルド制約を treeKey に入れる（59）。`gate` は suite の関所のコマンド（cargo は全部を組んで書き留める、pytest は集める）。`go` のバイナリは `go-exec.sh` を通して走らせる。パッケージのケースの流し直しは、ほかのパッケージと別の go test にする（60）。pytest と Playwright は batch が自分で集めて待ち合う（`batchesGate`）。command の関所は、pytest と Playwright のコマンドから推す（`inferredGate`）。cargo の discover は `cargo-meta.mjs` の覚えた答えから、cargo test が流すパッケージの target を返す（61）。`fast` は関所のない cargo の batch を、間に何も挟まない cargo test にする（流しながら名前を付け、終わってから途中で終わったバイナリを直す）。`holds` の suite（pytest と、pytest の command）は遅れて起動する batch を先に起動させて待たせる（62）。`holds` は Playwright と、`playwright test` の command にも。`fast` は `harness = false`、`cargo-exit.c` のないとき、テストを選ぶとき、まとめて取るカバレッジ、doc test のある lib の一部も受け、batch の環境を受け取る（63）
  services.ts   ドライバ管理: browser（Playwright ws + CDP）, static, command
  executor.ts   計画をオンラインで実行する（コア予算、資源、サービスの寿命）。実行後に履歴と CPU 重みを学習する。suite の環境に NODE_V8_COVERAGE があれば、node-texts-hook.cjs を NODE_OPTIONS の `--require` で、suite のものより先に読み込ませる（55、56）。batch が 2 つ以上の suite は、初めにアダプターの関所（`gate`）を 1 回だけ走らせ、計画した batch に `PROCTOR_GATE` でその場所を渡す（60）。batch が自分で集める suite では、最初の batch が起動したときにまだ起動していない batch の分だけを関所に渡す（`gate.json`、`plan.json`、`exit-<id>`）。流し直しにも渡し、全部が終われば関所をすぐ止める（61）。`holds` の suite では、遅れて起動する batch を最初の batch と一緒に起動し（`PROCTOR_HOLD`）、集めて待ち合ったところで止めておく。順番が来れば `go-<id>` を書いて放し、時間と CPU は放してからを数える。使わなかった batch は最後に止める。アダプターの `fast` があれば、その argv と環境で流す（62）。待たせるのはメモリーに入る数だけで（`heldRoom`、`HELD_MEMORY_SHARE`、`heldMemoryMb`）、残りは関所が集める。batch の時間と CPU は、プロセスを起動したときから数え、`waits-<id>.json` の待った分を引く（`readWaits`、`waitedMs`）。待たせた batch のメモリーを順番が来たときに測って学ぶ（`heldRssMb`、63）
  cpu.ts        /proc から CPU を測る: batch のプロセスツリーの CPU 時間、実行待ち（schedstat）、I/O の詰まり（PSI）。待たせた batch の放すまでの CPU（`treeCpuMs`、62）。プロセスツリーの RSS（`treeRssMb`）と、使えるメモリー（`memAvailableMb`、63）
  report.ts     ASCII ガントチャート, Chrome trace（Perfetto で開ける）
  cli.ts        discover / plan / run / analyze / calibrate / bench / bench-search / report / exec / coverage / state merge
  profile.ts    PROCTOR_PROFILE=1 のとき、段ごとの時刻を stderr に出す（16）
  verdict.ts    試行をまとめた判定（ResultDB v2: passed / failed / flaky / skipped / exonerated）（17）
  retry.ts      流し直す価値: 落ちた試行のあとで flake である確率と、赤の費用と、次の試行の時間で、流し直すかを決める（42）。壊れた unit が何回流し直されるかを、計画のために数える（44）
  shard.ts      シャードの分け方（件数、学習した時間の LPT、下界での局所探索）と、その digest（17）
  statemerge.ts シャードの各機械の状態（履歴、カバレッジ map）を、出発点の状態に 3-way でまとめる（`ppr state merge`。examples/large）
  pytest_proctor.py pytest の plugin。テストごとに、場所を付けた TAP 14 を書く（17）。PROCTOR_COVERAGE で、テストごとの LCOV も書く（29）。行は sys.monitoring で取り、テストが読んだファイルも書く（42）。`--proctor-files` で pytest が集めるファイルを出す。集められないファイルは落ちた点にする（58）。pytest と同じにそこで止め、流れなかったテストは skip の点にする（59）。`pytest_gate` を読み込む（60）
  moon-tap.mjs  moon test を 1 件ずつ流し、TAP 14 とテストごとの coveralls を書く（29）
  go-tap.mjs    go test のバイナリを 1 回組み、TAP 14 を書く。カバレッジを取るときはテストを 1 件ずつ並べて流し、テストごとの coverprofile を書く（31）。取らないときはパッケージごとに 1 プロセス（42）。`--list` で go list のテストのファイルを出す。テストは go test の規則で探し、go test と同じフラグで流す（58）。結果は go test -json と同じで、結果のないテストは skip、落ちたテストのないパッケージの失敗はパッケージの点。テストごとに流して終わり方がきれいでなければ、パッケージを丸ごと流し直す（59）
  cargo-each.mjs  cargo アダプターの cargo test。テストごとのカバレッジなら 1 件ずつのプロセスで流し、テストごとの LLVM の profile を書く（32）。unit は cargo metadata で target に結び、パッケージごとに cargo test と doc tests を流す。`harness = false` のバイナリは target の名前のテストにする（58）。先に全部のパッケージを、書き留めるだけの runner で組み、組めなければ何も流さない。バイナリは node から、プロジェクトの runner（cargo と同じ順で探す）を通して流す。途中で終わったバイナリは target の名前の落ちたテストにし、テストごとのときは丸ごと流し直す。doc tests もテストごとにカバレッジを取る。`--capture` は sh のない環境の runner（59）。関所（`PROCTOR_GATE_WRITE`）では書き留めたものを `capture.json` に書き、batch（`PROCTOR_GATE`）はそれを使う。パッケージが 1 つなら cargo test をそのまま流す。doc test は profile の中の名前で見分け、k 件ずつ流す。k>1 で終わらせたテストは、結果のないテストを 1 件ずつ流し直して決める。`--only UNIT:NAME`（60）。どの cargo test にも cargo test が組むパッケージを全部 `-p` で渡し、ワークスペース、環境の runner、triple が 2 つ以上、カバレッジの doc tests でも直に流す。書き留めるのも 1 回の cargo test。別に流す doc tests は ppr の rustdoc でほかのクレートを飛ばす。Linux では `cargo-exit.c` を読ませ、終わらせたテストをスレッドの名前で決める（61）。終わらせたテストはスレッドを作った順の番号で決める。`fast` と `rewrite` は、関所のないときに cargo test を直に流し（runner も sh も挟まない）、終わってから出力の名前と途中で終わったバイナリを直す。sh のない環境の別の doc tests は、ディレクトリの filter で同じ cargo test にする。`--each` はバイナリを cargo の順に書く（62）。fast は `harness = false`（`RUST_TEST_THREADS`）、`cargo-exit.c` のないとき（途中で終わったバイナリだけ cargo を通して書き留め直す）、テストを選ぶとき（`--exact`）、まとめて取るカバレッジ（doc tests の binary も写す）、doc test のある lib の一部（あとに `cargo test --doc`）でも使い、flag が選びすぎたバイナリを main の前で終わらせる。sh のない環境の別の doc tests は、feature が同じならそのパッケージだけ、そうでなければ `--list` の名前で選ぶ（`docSkips`、63）
  cargo-meta.mjs  `cargo metadata` の答えを、読んだもの（manifest、config、target を探すファイルとディレクトリ）の大きさと時刻と一緒に覚える。ここから cargo test が流すパッケージ（default members かメンバー）と target（61）。大きさと時刻のほかに中身の sha1 も見る。一部の unit だけのとき、`cargo tree` で feature が変わらないかを見て、流すパッケージを絞る（62）
  cargo-exit.c  テストのバイナリに LD_PRELOAD で読ませる小さなライブラリ。exit か abort を呼んだスレッドの名前（libtest のテストの名前）を書く。cc で一度だけ組む（61）。pthread_create と pthread_setname_np を挟み、スレッドに main から作った順の番号と最初の名前を持たせる。ディレクトリの書き方（`PROCTOR_CARGO_EXIT_DIR`）では、target の `deps` のバイナリの引数、場所、環境、終わり方を書く（62）。main から作ったスレッドの番号と最初の名前の表も書く。`PROCTOR_CARGO_EXIT_SKIP` の crate のバイナリは main の前で終わり、`PROCTOR_CARGO_EXIT_DOC` では rustdoc の doc tests の binary を写す（63）
  cargo-rustdoc.sh  doc tests の rustdoc。`PROCTOR_RUSTDOC_SKIP` のクレートの doc tests を流さない（61）
  cargo-run.sh  cargo の target runner（58）。バイナリ、引数、場所、環境を書き留めるだけで、何も流さない。doc tests のカバレッジでは、バイナリに番号を付けてコピーし、profile の場所を決めて、プロジェクトの runner を通して exec する（59）。直に流すときは、libtest のバイナリに `--test-threads` を足して exec し、途中で終われば印の行を書いて待つ（60）。最初の引数 `--proctor-chain=FILE` で triple ごとのプロジェクトの runner を受け、環境の runner を元の値に戻してから走らせる。rustdoc の `rust_out` はカバレッジのときに残す（61）
  pytest_gate.py pytest の関所の plugin。`--collect-only` の関所は集めたときのエラーの数を `collected.json` に書き、batch の pytest はテストを流す前にそれを待ち、エラーがあれば pytest と同じく止まる（60）。batch も自分で集めた答えを `collected-<id>.json` に書き、ほかの batch の答えを待つ（61）。`PROCTOR_HOLD` の batch は、待ち合ったあと、そのファイルができるまで待つ。起こした ppr（`PROCTOR_HOLD_PID`）がいなくなれば止まる（62）。待ったときを `waits-<id>.json` に書く（63）
  go-exec.sh    `go` アダプターの `go test -exec`。バイナリを（GOFLAGS の `-exec` があればそれを通して）走らせ、落ちたら `exit status N` を出す。`go-exec.mjs` は sh のない環境のもので、`--groups` で go test を順に流す（60）
  node-each.mjs   node --test をテストのファイルごとのプロセスで流し、TAP 14 とテストごとの V8 カバレッジを書く（39、41）。ケースのスクリプトの source map も入れる（51）。node が変換した TS の生成したテキストを、それが入る最初のファイルにだけ入れる（54）
  node-each-hook.mjs  node-each が先に読み込むフック: テストの間に V8 のカバレッジを取る（41）。テストが読んだファイルも記録する（42）。終わるときに、走ったスクリプトの source map を node の source-map-cache の形で書く（51）。node が変換した TS の生成したテキストも書く（54）
  node-texts-hook.cjs  NODE_V8_COVERAGE のときに先に読み込むフック: node が変換する TS のテキストを、記録の横に `.texts` で書く。node の代わりに、node が変換するところ（ES モジュールの読み込み、CommonJS の `_compile`）で、node と同じ呼び出しと名前で変換する（55、56）。re-export とグラフの CommonJS はコンパイルのところで渡し、worker でも動く（57）
  causes.ts     flaky なテストの原因の行: 落ちた試行と通った試行のカバレッジを Ochiai で比べる（35）。行の中の部分（37）。同じコードで通りも落ちもした試行だけを比べる（39）。同点なら、失敗のスタックが指す行を後ろに（40）
  resultdb.ts   結果の DB（SQLite）: 実行、テスト × variant、試行、判定、免除、隔離。シャードの DB をまとめる（18）。見張りの列（22）と、並んで走った実行の DB のまとめ方（24）。CI の実行の番号と、写しになかった実行（25）。テストが走ったコードの記録（33）と、試行ごとの走った行（35）
  flaky.ts      flaky の証拠、隔離（ヒステリシス）、変化点（ベータ二項の二分割）、失敗の理由のクラスタ、flip rate（18）、隔離中のテストの見張り（19）と、その誤報の抑え方（20、22、23、24、26、27）。CI の番号からのレーン（25）
  sources.ts    テストごとの sources: そのテストが触るファイル（coverage-map）、テストのファイル、どのテストのカバレッジにも出ない入力の digest（21）。JS/TS は、走らせたブロックと import だけを、コメントを除いて使う（28）。py、rust、MoonBit、OCaml も同じ。const や型は、名前が出てくるときだけ使う（29）。過去のラベルを、そのコードが今の map で同じ digest になる限り引き継ぐ（33）
  blocks.ts     ファイルの先頭の文（ブロック）、その id と、コメントを除いた中身。テストが走らせたブロックと、ほかのテストのブロック（28）。JS/TS、Python、Rust、MoonBit、OCaml の表（29）。入れ物のメンバー（30）。Go（31）。コメントと文字列は comments.ts の字句で読み、文字列やコメントの中で始まる行はブロックを始めない（46）。ブロックのテキストは TS の型を外して作る（49）
bin/ppr.mjs     速く起動する入口: src/ を oxc-transform で JS にした dist/ を、Node のコンパイルキャッシュつきで読む（16）
scripts/build.mjs  src/*.ts → dist/*.js（oxc-transform、変わったファイルだけ。source map つき）（16）
fixtures/       各ランナーのサンプル（gen.mjs で生成。CPU を使う仕事量が決まっている）。shop/ はカバレッジを比べる小さなページ（手書き、13）。bench/ は node:test と vitest を直接走らせたときと比べる 40 ファイル × 10 件（bench/gen.mjs、16）。cargo/ は cargo test の crate（17）。flaky/ は 7 つのランナー（node:test、pytest、cargo test、Playwright、moon test、OCaml の自前の TAP、go test）の 36 件で、10 件が既知の率で落ちる（正解は truth.json、18、29、31。原因の行も、35）。realworld/ は本屋のモノレポ（Rust、Go、TypeScript、Python、Playwright と共有の contracts/、42）
probes/         ブラウザ共有や CPU の測り方などを確かめた使い捨てのスクリプト、ベンチの集計、混雑の補正の比較
examples/       ppr を使うプロジェクトを 3 つの規模で（small、medium、large: ソース、テスト、構成、GitHub Actions、結果）。*.ts は実践例のシミュレーション（1 台、複数台、makespan 以外の目的）で、ランナーは動かさない
notes/          Playwright / e2e の機能メモ、パターン集、Google と LUCI の flaky テストへの取り組み（flaky-tests.md、18）
docs/           この実験の概念（concepts.md）、入れた最適化と効き目（optimizations.md）、見張りの統計（watch.md）のまとめ
reports/        汎用の依存グラフ solver に向けた先行実装・研究の調査報告
research_notes/ その調査の観点ごとのメモ（出典つき）
test/           プランナー、グラフ、探索、診断、見積もりのモデル、CPU の測定、履歴、結果の形式、command アダプター、カバレッジ、テストの選択、失敗の見積もりと fail-first、リトライとシャード、結果の DB と flaky の検知、テストごとの sources とブロック、ランナーと同じテストを流すこと（go test、cargo test、pytest。58）、suite の関所（gate.test.ts、60。Playwright も、61）の単体テスト（node:test）。data/ に実際のランナーの出力とカバレッジ
proctor.config.json サンプルの構成（4コア、5 suite、2 service）
proctor.generic.json 同じ fixtures と shop を、command アダプターだけで動かす構成（13）。状態は .proctor/proctor.generic/ に分ける。shop-e2e は Playwright の TAP reporter を使う（15）
proctor.bench.json  fixtures/bench を proctor から走らせる構成（16）
proctor.flaky.json  fixtures/flaky を node:test、pytest、cargo test、Playwright、moon test、OCaml、go test で流す構成。全 suite でリトライ 2 回（18）。node:test はカバレッジも取る（21）。ほかの 5 つも取る（29）。go はテストごと（31）、cargo もテストごと（32）
proctor.realworld.json  fixtures/realworld の 5 つの suite（cargo、go-tap、node-each、pytest、Playwright と、e2e のスタック）。カバレッジをテストごとに取る（42）。e2e はテストのタイムアウト 30s と、ファイルの中のテストを並べて流すこと（43）
```
