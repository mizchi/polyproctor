# polyglot-test-scheduler

言語に依存しないテストオーケストレーターの試作。
既存のテストランナー（vitest / Playwright Test / npm `e2e` / pytest / go test / cargo test）をアダプタで束ねて、次の2つを試した。

1. 全体の実行時間をスケジューリング問題（OR）として定式化し、ボトルネックを見つけて最適化する
2. 起動の重いドライバ（ブラウザなど）をオーケストレーターが持ち、複数のランナーで共有する

参考にした前例: Bazel の Test Encyclopedia（終了コード、env、JUnit XML による言語非依存の契約）、Buck2 の外部テストランナー（TPX）、CTest の `COST`（履歴で長い順に流す LPT）、Nx の Atomizer、Knapsack Pro、Shopify の ci-queue、vitest-pool-fastforks と VMVM（隔離コストの削減）。
Playwright 1.6x と npm `e2e` について確かめた機能は [notes/playwright-and-e2e.md](notes/playwright-and-e2e.md) にまとめた。
症状ごとの打ち手と、既存ツールの対応する機能、実践例のシミュレーションは [notes/patterns.md](notes/patterns.md) にまとめた。
この実験を言語に依存しない汎用の依存グラフ solver に広げるための先行実装と研究の調査（ビルドシステム、スケジューリング理論とソルバー、分散クラウドテスト、干渉と所要時間の予測、分散トレーシング）と、その上での設計の提案は [reports/多言語テスト 依存グラフ solver 調査.md](<reports/多言語テスト 依存グラフ solver 調査.md>) にまとめた。観点ごとの調査メモは `research_notes/多言語テスト 依存グラフ solver 調査/` にある。提案の 8 段のうち、既存の記録で確かめられる段 1〜4 を実装して試した（結果の 12）。
テストの結果とカバレッジも言語から外した（結果の 13）。どのランナーの出力（TAP、JUnit / xUnit、go test2json、CTRF、各ランナーの JSON）も 1 つのモデルで読み、TAP、JUnit、dot などで書き出す。コマンドと形式を書くだけで、どのランナーでも動かせる。node:test と Playwright のカバレッジを行と文字の範囲で比べ、ユニットテストに寄せる候補、消す候補を出す。
そのカバレッジをプランナーに入れ、前回から変わった行に触れるテストだけを流せるようにした（結果の 14）。テストのファイルの変更でも、変わったブロックに届くテストだけを選ぶ（36）。
さらに、変わった行がこれまでにどのテストを壊したかを覚え、落ちそうなテストを先に流せるようにした（結果の 15）。その段ごとの重みは、オフラインで比べた（38）。
node:test と vitest をそのまま走らせたときと比べ、pts の上乗せを 1〜7% まで縮めた。型チェック、lint、JS への変換は oxc 系の道具（tsrs、oxlint、oxc-transform）にした（結果の 16）。
リトライとシャードを Playwright から pts に移し、どのランナーでも同じ規則で流し直し、学習した時間で機械に配るようにした。cargo test と pytest も、テスト 1 件ごとに読み、選んで流せるようにした（結果の 17）。
Google と Chromium の LUCI にならって、試行ごとの結果を DB に溜め、同じコードで通ったか落ちたかで flaky なテストを見つけて隔離する。変化点で、壊した変更も探す（結果の 18）。
隔離中のテストも見張り、新しいコードや新しい理由で落ち続けたら、免除せずに実行を落とす（結果の 19）。見張りの誤報は、隔離中のテストの数で割って実行あたりに抑える（結果の 20）。
「同じコード」は、テストが触るファイル（カバレッジ）だけで見るようにした。関係のないファイルの変更では、flaky の証拠が途切れず、見張りも流し直さない（結果の 21）。さらに、その中でテストが走らせたコードのブロックだけを見る。コメント、呼ばない関数、同じファイルのほかのテストの変更は、新しいコードにしない（結果の 28）。py、rust、web のカバレッジも取り、MoonBit と OCaml の suite を足して、5 つの言語で同じように見る（結果の 29）。ブロックはクラスのメソッドや describe の中のテストまで分け（30）、Go も足した（31）。カバレッジが学んでもコードが同じなら、過去のラベルを引き継ぐ（33）。flaky なテストには、落ちた試行だけが走らせた行を原因の行として出す（35）。1 行の分岐は、bisect の点で行の中の部分に分けて数える（37）。
見張りの誤報が実行を重ねても積もらないように、α を実行ごとではなく、これまでの見張りの列に配るようにした（結果の 22）。運用の期間を決めれば、その中で α を配り切る（結果の 23）。期間は、実行の回数でも、90 日や暦の四半期のような時間でも区切れる（結果の 27）。同じ DB の写しから並んで走る実行（PR の CI など）には、見張りの番号と期間の α をレーンで分け、DB をまとめるときに二重に使った分を返す（結果の 24）。レーンは、CI の実行の通し番号から自動で割り当てる（結果の 25）。誤報の割合を抑える e-LOND の D は、レーンごとの警報ではなく、故障の数で数える（結果の 26）。
入れた概念と最適化は、横に読めるように [docs/](docs/README.md) にまとめた（概念、最適化と効き目、見張りの統計）。

## 構成

```
src/
  model.ts      データモデル（Suite, Unit, Batch, Service, Resource, Plan）
  planner.ts    スケジューラ: LPT, シミュレータ（投入上限 + processor sharing）, 下界, 探索。fail-first の順序と、判定までの時間の期待値 E[V]（15）。落ちそうな unit が落ちるときの期待終了時間 E[T]（43）
  graph.ts      汎用のタスクグラフ（ノード、辺、資源、機械）と、そのイベント駆動のシミュレータ。planner.ts はこれを通してシミュレーションする（12）
  replay.ts     記録した計画を、batch・順序・投入のコスト・上限のまま、モデルの時間で再生する（12）
  diagnose.ts   投入の判断、クリティカルチェーン、slack、Graham の証明書（12）
  otlp.ts       実行を OTLP/JSON のトレースにする（span link、cicd.* / test.* / sched.* の属性）（12）
  search.ts     広い探索: Perotin–Sun の始点、upward rank、serial SGS と FBI、random keys、挿入。モデルの誤差の中では座標降下の計画を残す（12）
  costmodel.ts  見積もりのモデルの変種（log 空間、USL、ワーカー数による干渉、因子分解）、記録からの学び直し、Monte Carlo（12）
  results.ts    テストケースのモデルと、TAP / go test2json（ストリーム）、JUnit / xUnit、CTRF、vitest・Playwright・e2e の JSON の読み込み（13）
  reporters.ts  ケースを TAP 14、JUnit XML、CTRF、dot、list で書き出す（13）
  coverage.ts   V8（node、Chromium）、LCOV、go、istanbul のカバレッジを行と文字の範囲にそろえ、重なり、集合被覆、ユニットと e2e の比較を出す（13）。coveralls（moon）、bisect_ppx の .coverage、LLVM の profile（Rust。build id でバイナリを探す）も読む（29）。go のテストごとの profile のディレクトリと、cargo のテストごとの profile も読む（31、32）。行の中の部分: bisect の点（37）、V8 は構文（oxc-parser）から（39）
  affected.ts   テストごとのカバレッジを、その時のファイルの中身と一緒に覚え（coverage-map）、変わった行に触れるテストを選ぶ（14）。JS/TS 以外では、テストが届くのにカバレッジが測らないブロック（const、型）への変更でも選ぶ（34）
  risk.ts       テストがどれくらい落ちそうかを、変わった行、ファイル、テスト、理由ごとの履歴から見積もる（15）
  node-test-reporter.mjs  node:test の reporter。全部のテストに場所を付けた TAP 14 を書く（13）
  playwright-tap-reporter.mjs  Playwright の reporter。テストが終わるたびに、場所を付けた TAP 14 を書く（15）
  history.ts    実行時間の履歴（EWMA）と、オーバーヘッドの最小二乗フィット。通る時間と落ちるテストの時間を分けて学び、落ちるときの unit の時間を出す（43）
  adapters.ts   ランナー固有のコードはここだけ（discover / invocation / parse / cases）。`command` は、どのランナーもコマンドと形式で動かす（13）。`cargo` は cargo test（17）。カバレッジが llvm なら `-C instrument-coverage` で組む（29）。`coverage.perTest` なら `cargo-each.mjs` で 1 件ずつ流す（32）
  services.ts   ドライバ管理: browser（Playwright ws + CDP）, static, command
  executor.ts   計画をオンラインで実行する（コア予算、資源、サービスの寿命）。実行後に履歴と CPU 重みを学習する
  cpu.ts        /proc から CPU を測る: batch のプロセスツリーの CPU 時間、実行待ち（schedstat）、I/O の詰まり（PSI）
  report.ts     ASCII ガントチャート, Chrome trace（Perfetto で開ける）
  cli.ts        discover / plan / run / analyze / calibrate / bench / bench-search / report / exec / coverage
  profile.ts    PTS_PROFILE=1 のとき、段ごとの時刻を stderr に出す（16）
  verdict.ts    試行をまとめた判定（ResultDB v2: passed / failed / flaky / skipped / exonerated）（17）
  retry.ts      流し直す価値: 落ちた試行のあとで flake である確率と、赤の費用と、次の試行の時間で、流し直すかを決める（42）
  shard.ts      シャードの分け方（件数、学習した時間の LPT、下界での局所探索）と、その digest（17）
  pytest_pts.py pytest の plugin。テストごとに、場所を付けた TAP 14 を書く（17）。PTS_COVERAGE で、テストごとの LCOV も書く（29）。行は sys.monitoring で取り、テストが読んだファイルも書く（42）
  moon-tap.mjs  moon test を 1 件ずつ流し、TAP 14 とテストごとの coveralls を書く（29）
  go-tap.mjs    go test のバイナリを 1 回組み、TAP 14 を書く。カバレッジを取るときはテストを 1 件ずつ並べて流し、テストごとの coverprofile を書く（31）。取らないときはパッケージごとに 1 プロセス（42）
  cargo-each.mjs  cargo test のテストを 1 件ずつのプロセスで流し、テストごとの LLVM の profile を書く（32）
  node-each.mjs   node --test をテストのファイルごとのプロセスで流し、TAP 14 とテストごとの V8 カバレッジを書く（39、41）
  node-each-hook.mjs  node-each が先に読み込むフック: テストの間に V8 のカバレッジを取る（41）。テストが読んだファイルも記録する（42）
  causes.ts     flaky なテストの原因の行: 落ちた試行と通った試行のカバレッジを Ochiai で比べる（35）。行の中の部分（37）。同じコードで通りも落ちもした試行だけを比べる（39）。同点なら、失敗のスタックが指す行を後ろに（40）
  resultdb.ts   結果の DB（SQLite）: 実行、テスト × variant、試行、判定、免除、隔離。シャードの DB をまとめる（18）。見張りの列（22）と、並んで走った実行の DB のまとめ方（24）。CI の実行の番号と、写しになかった実行（25）。テストが走ったコードの記録（33）と、試行ごとの走った行（35）
  flaky.ts      flaky の証拠、隔離（ヒステリシス）、変化点（ベータ二項の二分割）、失敗の理由のクラスタ、flip rate（18）、隔離中のテストの見張り（19）と、その誤報の抑え方（20、22、23、24、26、27）。CI の番号からのレーン（25）
  sources.ts    テストごとの sources: そのテストが触るファイル（coverage-map）、テストのファイル、どのテストのカバレッジにも出ない入力の digest（21）。JS/TS は、走らせたブロックと import だけを、コメントを除いて使う（28）。py、rust、MoonBit、OCaml も同じ。const や型は、名前が出てくるときだけ使う（29）。過去のラベルを、そのコードが今の map で同じ digest になる限り引き継ぐ（33）
  blocks.ts     ファイルの先頭の文（ブロック）、その id と、コメントを除いた中身。テストが走らせたブロックと、ほかのテストのブロック（28）。JS/TS、Python、Rust、MoonBit、OCaml の表（29）。入れ物のメンバー（30）。Go（31）
bin/pts.mjs     速く起動する入口: src/ を oxc-transform で JS にした dist/ を、Node のコンパイルキャッシュつきで読む（16）
scripts/build.mjs  src/*.ts → dist/*.js（oxc-transform、変わったファイルだけ。source map つき）（16）
fixtures/       各ランナーのサンプル（gen.mjs で生成。CPU を使う仕事量が決まっている）。shop/ はカバレッジを比べる小さなページ（手書き、13）。bench/ は node:test と vitest を直接走らせたときと比べる 40 ファイル × 10 件（bench/gen.mjs、16）。cargo/ は cargo test の crate（17）。flaky/ は 7 つのランナー（node:test、pytest、cargo test、Playwright、moon test、OCaml の自前の TAP、go test）の 36 件で、10 件が既知の率で落ちる（正解は truth.json、18、29、31。原因の行も、35）。realworld/ は本屋のモノレポ（Rust、Go、TypeScript、Python、Playwright と共有の contracts/、42）
probes/         ブラウザ共有や CPU の測り方などを確かめた使い捨てのスクリプト、ベンチの集計、混雑の補正の比較
examples/       実践例のシミュレーション（1 台、複数台、makespan 以外の目的）。ランナーは動かさない
notes/          Playwright / e2e の機能メモ、パターン集、Google と LUCI の flaky テストへの取り組み（flaky-tests.md、18）
docs/           この実験の概念（concepts.md）、入れた最適化と効き目（optimizations.md）、見張りの統計（watch.md）のまとめ
reports/        汎用の依存グラフ solver に向けた先行実装・研究の調査報告
research_notes/ その調査の観点ごとのメモ（出典つき）
test/           プランナー、グラフ、探索、診断、見積もりのモデル、CPU の測定、履歴、結果の形式、command アダプター、カバレッジ、テストの選択、失敗の見積もりと fail-first、リトライとシャード、結果の DB と flaky の検知、テストごとの sources とブロックの単体テスト（node:test）。data/ に実際のランナーの出力とカバレッジ
pts.config.json サンプルの構成（4コア、5 suite、2 service）
pts.generic.json 同じ fixtures と shop を、command アダプターだけで動かす構成（13）。状態は .pts/pts.generic/ に分ける。shop-e2e は Playwright の TAP reporter を使う（15）
pts.bench.json  fixtures/bench を pts から走らせる構成（16）
pts.flaky.json  fixtures/flaky を node:test、pytest、cargo test、Playwright、moon test、OCaml、go test で流す構成。全 suite でリトライ 2 回（18）。node:test はカバレッジも取る（21）。ほかの 5 つも取る（29）。go はテストごと（31）、cargo もテストごと（32）
pts.realworld.json  fixtures/realworld の 5 つの suite（cargo、go-tap、node-each、pytest、Playwright と、e2e のスタック）。カバレッジをテストごとに取る（42）。e2e はテストのタイムアウト 30s と、ファイルの中のテストを並べて流すこと（43）
```

## モデル

- **機械**: C 個の同一コア
- **unit**: スケジュールの最小単位。テストファイル、Go ならパッケージ
- **suite**: 1つのランナーと1つのプロジェクト。**moldable job** として扱う。オーケストレーターは suite ごとに
  - m: 何回の起動（batch）に分けるか
  - k: 1回の起動に何ワーカー渡すか（`--maxWorkers` / `--workers` / `-p`。pytest は xdist がないので k=1 固定）
  を決める
- **batch の所要時間**: `T = a + LPT_k({d_u·f(k) + b})`
  - `d_u`: ランナーが報告した unit の時間（基準の同時ワーカー数での値）
  - `f(n)`: 同じ suite のワーカーが n 個同時に走っているときの unit の伸び。suite ごとに学ぶ（下の「履歴」）。batch が 1 つだけなら n = k
  - `a`: 起動1回あたりの固定コスト（プロセス起動、設定の読み込み、変換、ワーカーの spawn）
  - `b`: unit 1つあたりの隔離コスト（vitest forks のファイルごとの fork と import、Go のパッケージごとのテストバイナリのリンク）
  - `a` と `b` は、残差 `R = 実測の wall − LPT_k(d)` を `R ≈ a + b·(n/k)` で最小二乗フィットして求める。**`b` は vitest-pool-fastforks が削る部分、`a` の一部はドライバ共有が削る部分**
- **service**: ブラウザや dev server。t=0 に並行して起動し、それを宣言した suite は起動完了まで始められない（release time）。最後の利用者が終わったら止める
- **resource**: 容量つきの共有資源（モデル API のレート制限、端末ファームなど）。`per-worker` なら k 単位、`per-batch` なら1単位を消費する
- **batch が求めるコア数（需要）**: `w × (a + Σ(d_u + b)) / T`。`(a + Σ(d_u + b)) / T` は batch の生存期間中に平均して忙しいワーカーの数で、`w` は忙しいワーカー 1 つが使うコア数（CPU 重み、suite ごとに学習する。下の「CPU 重み」）。以前のモデルは需要を k としていた（`--cpu-model workers`）
- **シミュレータ**: 優先度順にキューを見て、サービスが起動済みで、資源が足り、投入上限に収まる batch を始める（greedy backfilling）。需要の合計がコア数を超えたら、全員が C/需要 の速度で進む（processor sharing、つまり OS のタイムスライス）。同じ suite のほかの batch と並んで走っている間（n > k）は、unit の部分がさらに f(k)/f(n) の速度になる。同じサービスを使うほかの suite の batch と並んで走っている間は、unit の部分がさらに 1/c の速度になる（下の「履歴」の干渉）。suite のワーカーが合わせて n 個走っている間は、全体がさらに「単独で n 個走らせたときの進行率」の速度になる（自分のスレッドどうしの取り合い。下の「履歴」）。ただし、需要でコア数を超えた分の遅れ（C/需要）とは二重に数えない
  - 投入上限 = C: 古典的なリストスケジューリング（rigid、過剰投入しない）
  - 投入上限 = ∞: 全部同時に起動して OS に任せる（`a & b & c & wait`）
- **目的**: makespan を最小化し、同点ならコア時間を小さくする
- **下界**: `LB = max(面積下界, 最長 suite の下界, 資源の下界)`
  - 面積下界: `Σ w(a + Σd) / C`
  - 最長 suite の下界: `release + a + max(最長 unit, Σd / 使えるスロット数)`。スロット数は資源の容量でも頭打ちになる
  - 資源の下界: 資源ごとに `利用者が資源を握る時間の合計 / 容量`（`per-worker` なら `a + Σd`、`per-batch` なら `a + Σd / k の上限`）
  - 見積もりとの差（gap）を出す。差が小さければ、これ以上の改善は分割か固定コストの削減でしか得られない
- **探索**: suite ごとの (m, k) を座標降下で選ぶ。評価は、優先度規則（LPT / 面積 / release）× 投入上限（1, 1.5, 2, ∞ × C）の全組み合わせのシミュレーションの最良値
- **履歴**: CTest の `COST` と同じ考え方で、unit ごとの EWMA（新しい観測の重み 0.5）。見たことのない unit には同じ suite の中央値を使う
  - **混雑の補正**: 過剰投入した実行で測った時間は、他の batch とコアを分け合った分だけ長い。そのまま学習すると見積もりが毎回膨らむ（実際に、下界が 13.7s から 18.3s に膨らんだ）。単独で走った場合の時間に直してから学習する。直す割合（進行率 r）は batch ごとに、unit ごとにはその unit が走っていた間について、実行待ちから測る（下の「混雑の補正」）
  - **同時ワーカー数による伸び `f(n)`**: unit の時間は、同じ suite のワーカーが同時にいくつ走っているか（n）で変わる。e2e は単独で、補正した後でも k=4 で k=1 の 1.5 倍、3 つの起動（k=1）を並べても 1.2〜1.5 倍になった（結果の 8）。1 回の起動の k だけを見ると、分割すれば伸びが消えるように見えてしまう
    - n は、batch の生存期間中の、自分の k と、重なった同じ suite の batch のワーカー数（重なった時間で重み付け）の和を四捨五入したもの
    - suite ごとに、最初に見た n を基準（f = 1）にして、unit の時間は基準に直して持つ（観測 ÷ f(n)）。別の n の実行は、すでに知っている unit の「観測 ÷ 持っている値」の中央値で f(n) を教える（EWMA、コールドの扱いは unit と同じ）。進行率が 0.5 未満の batch は f を教えない（補正が足りず、その分が f に入る。結果の 8）
    - 単独で走った batch から学んだ f は、混んだ実行からの f より優先する（`s_alone` と同じ。混んだ観測は空きを埋めるだけ）。混んだ実行からの f は最大 0.24 ずれ、その誤差が基準の unit の時間にも入った（結果の 8、9）
    - 単独の観測は較正（`node src/cli.ts calibrate`）で作る。既定の k で全 suite を sequential に走らせた後、k = 1〜C ごとに、その k をまだ走らせていない suite を sequential に走らせる。4 コアで sequential 約 4 回分
    - 見積もりは `持っている値 × f(n)`。見た n の間は線形に補間し、外側は端の値のまま（以前の仮定と同じく、変わらないとみなす）。下界は、unit が最も短くなる k で数える
  - **同じサービスを使う suite どうしの干渉 `c(S, T)`**: 混んだ batch の unit は、補正した後でも単独より長いことがある。CPU 以外の何かを待っていて、実行待ちには表れない。これを基準の時間に入れると、混んだ計画の見積もりは合うが、単独の計画（sequential）が悲観的になる（結果の 9 で +8%）。そこで基準の時間から分けて持つ（結果の 10）
    - unit ごとに、単独で走った温かい batch だけから学ぶ時間（solo、基準の n に直したもの）を別に持つ。較正が作る
    - 混んだ batch は、遅れ `ρ = Σ 補正後の unit の時間 ÷ Σ solo × f(n)` を教える。中央値ではなく和の比にする（pytest は比の中央値が 0.54 でも、和の比は 1.01 だった）
    - suite S ごとに、同じサービスを宣言した suite T について、T の batch が並んで走っていた割合 x_T から `ln ρ = Σ x_T ln c(S, T)` を最小二乗でフィットする（c ≥ 1、直近 30 個の混んだ batch）。並んで走った時間が合わせて batch 1 つ分に満たない組は c = 1。サービスを共有しない組は持たない（学習の数回では、全組の係数は過学習する。結果の 10）
    - 基準の時間は、これまでどおり全部の実行から学ぶ（コードの変化に追従させるため）。混んだ batch の unit は `Π c(S, T)^x_T` で割ってから学ぶ。solo は c を決めるためだけに使う
  - **単独での進行率 `r_alone(n)`**: 既定より大きい k で単独に走った batch は、補正で自分のスレッドどうしの取り合いが unit の時間から除かれ、進行率 r < 1 になる（k=4 の e2e で 0.84）。シミュレータの需要（忙しいワーカー × w）はコア数を下回るので、これだけではこの batch を遅くしない（結果の 10）。そこで suite と k ごとに、単独で走った温かい batch（1 秒以上）の r を EWMA で持ち、シミュレータが suite の同時ワーカー数 n で引く（見た k の間は線形に補間、外側は端の値、観測がなければ 1）。batch 1 つなら n = k。k=2 の batch 2 つが並ぶと n = 4 で、k=4 の単独と同じだけ遅れる（結果の 11）
  - **コールドな実行**: 機械がディスクの I/O で詰まっていた batch（PSI の `some` が生存期間の 10% 超）は、履歴の空きを埋めるだけで、温かい観測で得た値を上書きしない。最初の温かい観測はコールドな値を置き換える。いつもコールドな機械（毎回新しい CI ランナー）では、コールドな観測どうしで学習が進む

### CPU 重み

`w` = 忙しいワーカー 1 つが使うコア数。Playwright のワーカーはブラウザのレンダラーを伴うので 1 より大きいはずで、モデルの応答を待つエージェント型 E2E のワーカーは 1 より小さいはず。
「batch が k コアを使う」という仮定は 2 つの別々の理由で外れるので、分けて扱う。

1. **忙しいワーカーの数**: 起動中はランナー本体しか働かず、終わり際は LPT で割り当てたファイルが尽きたワーカーから遊ぶ。これは計画の見積もりから分かる（`(a + Σ(d_u + b)) / T`）。順番に実行したとき、vitest（k=3）は平均 2.9 コア、go（k=4）は 2.5 コアしか使っていなかった
2. **忙しいワーカー 1 つのコア数 `w`**: k に依らない。これだけを学習する

batch が時間 T で終わったら、`w = CPU / (r × busy)` とする（`src/cpu.ts`、`src/executor.ts`）。

- **CPU**: batch のプロセスツリーの CPU 時間。ランナーをシェルで包み、ランナーが終わった後でシェル自身の `cutime + cstime`（待ち合わせた子孫全部）を `/proc/$$/stat` から読む。100ms で終わる fork も漏れない。共有サービス（ブラウザ）の CPU は、使っている batch にワーカー数で按分して足す
- **busy**: 観測した忙しいワーカー時間。`残差 + b·n·(1 − 1/k) + Σd`。残差は wall なので、ファイルごとの隔離費 b を k で割った分しか含まない。計画は b を全ワーカーの忙しい時間として数えるので、差を足し戻す（これがないと vitest は 1.03 ではなく 1.24 になった）
- **r**: 下の混雑の補正で測った、batch の進行率（単独のときに比べて何倍の速さで進んだか）
- **学習**: EWMA（新しい観測の重み 0.5、最初の観測はそのまま使う）。r < 0.25 の batch、1 秒未満の batch、コールドな batch からは学習しない。観測がないうちは 1（以前のモデルと同じ）

`--cpu-model` で需要のモデルを選べる: `workers`（k、以前のモデル）、`util`（忙しいワーカーの数、w = 1）、`learned`（忙しいワーカーの数 × 学習した w、既定）。

### 混雑の補正

batch の進行率 `r = min(1, s / s_alone)`（`src/executor.ts`、`src/cpu.ts` の `Share`）。

- `s`: batch のスレッドが CPU を求めた時間のうち、得られた割合。200ms ごとに `/proc/<pid>/task/<tid>/schedstat` からスレッドごとの CPU 上の時間 `c_i` と実行待ちの時間 `q_i` を読む
  - 1 回の測定区間の中では、スレッドを CPU で重み付けする: `s_t = Σ c_i² / (c_i + q_i) ÷ Σ c_i`
  - 区間をまたいでは、batch が CPU を求めた時間（`Σ (c_i + q_i)`）で重み付けして平均する
  - 共有サービス（ブラウザ）のスレッドも、使っている batch にワーカー数で按分して入れる
- `s_alone`: 同じ取り分を、ほかに誰もいないときに測ったもの。suite ごとに履歴で学ぶ（EWMA）。自分のバーストで待つ suite は、単独でも 1 にならない（go は 0.85）
  - 他の batch と一度も重ならなかった batch（sequential の実行）は、生存期間全体の取り分を教える。この観測は、混んだ実行からの観測より優先する（コールドと温かいの関係と同じ。混んだ観測は空きを埋めるだけで、単独の値を上書きしない）
  - 単独の観測がないうちは、混んだ実行で機械が過剰投入になっていなかった区間（全 batch と全サービスが求めたコア数の合計 ≤ コア数）から学ぶ。その区間は少なく、ほかの batch の起動や終わり際にあたるので、値がずれる（結果の 6）
  - 単独で走った batch も、進行率は `s / s_alone` で計算する。`s_alone` を学んだ k では 1 になる。別の k では、自分のスレッドどうしの取り合いが入る（k=4 の playwright は単独で 0.80、k=2 では 0.90）。その分は unit の時間ではなく需要（w）の側に入れ、プランナーが k に応じて見積もる（結果の 7）。補正しても残る伸びは f(n) に入る（結果の 8）。需要がコア数を下回っても残る、自分のスレッドどうしの取り合いは、単独での進行率としてシミュレータが数える（結果の 11）
  - ベンチは、学習の前に較正を走らせる。既定の k の sequential が `s_alone` と f(n) の基準を教え、ほかの k の sequential が単独の f(n) を教える（7 では既定の k で `s_alone` だけを学んでいた）。ほかの k の実行からは `s_alone` を学ばない。補正は既定の k の `s_alone` で割るので、別の k で単独に走った batch では、自分のスレッドどうしの取り合いが補正で除かれ、残りが f に入る。k を混ぜると、これが崩れる。strategy の sequential は `s_alone` だけを学び続ける
- unit の時間は、その unit が走っていた区間の `s` で直す。ランナーが開始時刻を出さない（pytest）か、測れた量が少なければ、batch の `r` を使う
- 計測できないとき（Linux 以外）は、モデルの一様な進行率 `mean(min(1, C / 需要(t)))` に戻る。需要(t) は生きている batch が求めたコア数（CPU 上の時間 + 実行待ち）の合計。混雑した機械では、batch が得た CPU からは、求めた量が分からない（4 コアで 8 本のビジーループ: CPU 3.97 コア、CPU + 実行待ち 7.98 コア）

重み付けの理由:

- スレッドを CPU で重み付けする: unit の仕事をするのは長く走るスレッドで、一瞬だけ起きるスレッド（vite の補助スレッド、GC）は少ししか走らないのに長く待たされ、単純な取り分 `Σc / Σ(c + q)` を引き下げる
- 区間を時間で重み付けする: batch は待っている間ずっと遅れる。区間ごとの値をそのまま足すと、CPU を多く得た（空いていた）区間ほど重く数えられ、取り分が高く出る（1 区間目に 1、2 区間目に 0.2 なら、時間では 0.6、CPU の重みでは 0.87）。最初の版はこれで、混んだ実行の補正が足りなかった（結果の 6）
- サービスを入れる: Playwright のテストはレンダラーを待つが、レンダラーも混雑で遅くなる

モデルの一様な進行率は、全スレッドが同じ割合で遅くなるとみなすが、I/O やブラウザを待っているスレッドは遅くならないので、補正が強すぎた（結果の 6）。

## ドライバ管理

`services.ts` の `browser` サービスは、`chromium.launchServer()` を `--remote-debugging-port` 付きで起動し、1つの Chromium を2つのプロトコルで公開する。

| 渡す env | 誰が読むか | 効果 |
|---|---|---|
| `PW_TEST_CONNECT_WS_ENDPOINT` | `@playwright/test`（組み込み） | ワーカースコープの `browser` fixture が launch せずに connect する。**ユーザーの設定は変えなくてよい** |
| `PTS_CDP_ENDPOINT` | npm `e2e` の設定（`web({ connect: { cdpEndpoint } })` の1行） | e2e のワーカーが CDP で接続し、試行ごとに独立コンテキストを作る |
| `PTS_BASE_URL` | 両方の設定 | `static` サービス（サンプルアプリ）の URL |

`command` サービスは任意のコマンドを起動し、stdout/stderr の正規表現の名前付きグループを env に流す（Playwright 1.57 の `webServer.wait` と同じ考え方）。エミュレータや dev server 用。

ドライバについて分かったこと:

- **版の結合**: Playwright の `connect` はクライアントとサーバの major.minor が一致しないと拒否する。複数の Playwright 版が混在するなら、版ごとにブラウザサービスを分けるか、CDP 経由にする
- **共有しないと動かない場合がある**: この環境に入っている Chromium は 1243 で、`playwright-core` 1.65 が期待するのは 1255。Playwright Test は `launchOptions.executablePath` で逃げられるが、e2e の web エンジンはローカル起動に `executablePath` を渡す手段がない。オーケストレーターがブラウザを持つことで e2e が動いた
- **サービスをオーケストレーターのプロセス内で動かすなら、イベントループを止めてはいけない**: 最初の試作は子プロセスを `spawnSync` で起動していて、同じプロセスの static サーバと Playwright サーバが応答できず、e2e が `app.open` で 120 秒止まった
- **分割すると、ランナー内部の排他が効かなくなる**: Playwright の `lock` / `-exclusive-`（1.63-1.65）と e2e の serial グループは、1回の起動の中でしか効かない。lock を使う suite は分割しないか、lock をオーケストレーターの resource に持ち上げる必要がある

まだやっていないこと: 実行をまたいでドライバを常駐させるか止めるか（使う間隔と起動コストを比べる ski-rental 問題）、エミュレータのプール、ヘルスチェックと、共有ブラウザが落ちたときに影響が全ワーカーに及ぶ問題。

## 動かし方

```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
```

Chromium は `$PTS_CHROMIUM`、なければ `/opt/pw-browsers/chromium-*/chrome-linux64/chrome` を使う。
pytest、Go、Python 3、cargo（Rust）が必要。

```bash
node src/cli.ts discover                        # unit を列挙して .pts/units.json に保存
node src/cli.ts plan --strategy optimized       # 計画と下界、ガントチャート（実行しない）
node src/cli.ts run --strategy optimized        # 実行して履歴を更新。.pts/runs/<id>/trace.json を出す
node src/cli.ts analyze                         # suite ごとの a, b とオーバーヘッドの割合、学んだ f(n)
node src/cli.ts calibrate                       # 全 suite を既定の k で、次に k = 1〜C で単独に走らせて学ぶ（--ks 1,2,4 で k を選ぶ）
node src/cli.ts bench --reps 3                  # README の実験
node src/cli.ts plan --search full              # 広い探索で計画する（--search-margin 0 で、モデルの上での最良をそのまま取る）
node src/cli.ts bench-search --reps 5           # 座標降下、広い探索、最初のモデル、parallel を交互に走らせる（12）
node probes/summarize-bench.ts .pts/bench-*.json  # ベンチの表
node probes/probe-cpu.ts                        # CPU の測り方の確認（ビジーループとスリープ）
node probes/compare-corrections.ts .pts/runs    # 混雑の補正の候補を、sequential の実行（単独）と比べる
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
node src/cli.ts run --config pts.generic.json --only node-test,shop-e2e  # command アダプターの構成。--only で suite を選ぶ
node src/cli.ts coverage --config pts.generic.json  # 最後の実行のカバレッジを比べる（--run <実行> で選ぶ）。coverage.json と LCOV を書く
node src/cli.ts coverage unit=lcov:a.lcov e2e=v8:dir --web-root . --include 'src/**'  # ほかのツールのカバレッジから
node src/cli.ts affected --config pts.generic.json       # 前回からの変更が触れるテストと、その理由（14）
node src/cli.ts run --config pts.generic.json --affected # それだけを流す。カバレッジのある suite の実行は、毎回 coverage-map を更新する（--no-record で止める）
node probes/affected-mutants.ts                          # shop に変異を 1 つずつ入れ、選択の見落としと、全部流したときとの時間を比べる（14）
node src/cli.ts run --config pts.generic.json --affected --order makespan  # --affected は既定で落ちそうなテストを先に流す（fail-first）。makespan で終わりを早くする順に（15）
node probes/fail-first-mutants.ts                        # 変異の正解を取り、順序ごとの最初の失敗までの時間と、実際の実行を比べる（15。--truth <前の結果の json> で正解を使い回す、--cores 1）
node src/cli.ts report unit=tap:a.tap py=junit:b.xml go=go-json:c.jsonl --reporter list  # 複数のランナーの結果を 1 つの報告に
node src/cli.ts exec --format tap -- node --test --test-reporter=./src/node-test-reporter.mjs test/graph.test.ts  # 任意のコマンドの出力を読みながら報告
node fixtures/bench/gen.mjs                     # node:test と vitest のベンチの fixture を作る（16）
node probes/bench-native.ts --reps 10           # pts と、node --test・vitest run を直接走らせたときを比べる（16。--only node-tiny で選ぶ）
PTS_PROFILE=1 node bin/pts.mjs run --config pts.bench.json --only node-tiny --strategy parallel --no-learn  # 段ごとの時刻
node bin/pts.mjs run ...                        # src/cli.ts と同じ CLI を、JS にした dist/ から速く起動する（16）
node bin/pts.mjs run --config pts.generic.json --retries 2  # 落ちたテストだけを、2 回まで新しいプロセスで流し直す（17）
node bin/pts.mjs shards 3 --config pts.generic.json      # 3 台への分け方を、件数、LPT、下界の局所探索で比べる（--out で書く）
node bin/pts.mjs run --config pts.generic.json --shard 2/3  # 2 台目のぶんだけ流す（--shard-by count|work|bound、--shard-plan FILE）
node bin/pts.mjs merge .pts/pts.generic/runs/<id> ...    # シャードの実行を 1 つにまとめ、判定、reporter、終了コードを出す
node probes/shard-compare.ts                             # 3 通りの分け方を実際に流して比べる（17）
probes/pw-retry/run.sh                                   # Playwright の自前のリトライと、別のプロセスでの流し直しの時間（17）
node bin/pts.mjs run --config pts.flaky.json             # 結果を .pts/pts.flaky/results.db に記録し、隔離中のテストは見張りつきで免除する（18〜22。--no-quarantine、--no-watch、--watch-alpha 0.01、--watch-correction lond|spend|bonferroni|none、--watch-attempts 10、--watch-period N|90d|3mo、--watch-period-from DATE、--watch-lane i/L|auto|auto/W、--sources-by lines|files|suite、--no-relabel、--db FILE、--no-record）
node bin/pts.mjs flaky --config pts.flaky.json           # flaky なテスト、隔離、変化点、失敗の理由のクラスタ、原因の行（35。--json）
node bin/pts.mjs db merge <シャードの results.db> ... --config pts.flaky.json  # シャードの DB や、並んで走った実行の DB をまとめる。二重に使った見張りの番号と取り分を、借りの行で返す（24）
node bin/pts.mjs db lanes --config pts.flaky.json        # CI の実行のうち、どれがどれと同時に走ったかと、学んだレーンの数（25）
node probes/flaky-sim.ts --tag watch                     # fixtures/flaky を変えながら 55 回流し、検知、隔離、見張りを正解と比べる（18、19。--arms quarantine,quarantine-suite,retries で腕を選ぶ、--eval-only で前の DB を評価し直す、21。quarantine-bonferroni の腕は 22。quarantine-norelabel の腕は 33。原因の行の順位も出す、35）
node probes/sources-replay.ts                            # ファイルを 1 つずつ変えたことにして、テストごとの sources が変わるテストの割合を数える（21。--edits で実際の編集、28〜30）
node probes/affected-langs.ts --reps 2                   # fixtures/flaky の 7 つの suite に変異を入れ、選択の見落としと fail-first の順序を数える（34、テストのファイルの変異は 36）
node probes/fail-first-priors.ts                         # 2 つの probe が保存した picks で、fail-first の段の重みを比べる（オフライン、38）
node probes/affected-langs.ts --suites flaky-node         # flaky-node だけの変異（node-each のテストごとのカバレッジ、39）
node probes/watch-mc.ts                                  # 見張りの誤報と費用を、flaky-sim の履歴と m 件の flaky の族でオフラインに繰り返す（19、20。20 までの既定の bonferroni、6 試行で）
node probes/watch-online-mc.ts                           # 1000 回の実行を続け、見張りの誤報と、故障を落とすまでの実行を方式ごとに比べる（22。--m 50、--max-attempts 6、--breaks 0,0.02,0.1。--periods 1000,250 で期間ごとに配る方式も、23。--concurrent 1,2,4 で並んで走る実行も、24。--bursts 4 で同時に走る数が変わる CI と、レーンの割り当て方も、25。--d-by watches,breaks で LOND の D の数え方も、26。--calendar steady,growth,lumpy で、時刻のある実行と時間の期間も、27）
npm run typecheck                               # tsrs で型チェック（npm run typecheck:tsc で tsc）
npm run lint                                    # oxlint
npm test                                        # 単体テスト
node examples/single-machine.ts                 # 実践例（notes/patterns.md の表）
node examples/multi-machine.ts
node examples/objectives.ts
```

`--strategy` は `sequential`（`a && b && c`）、`parallel`（全部同時）、`optimized`。
`--order makespan|fail-first` で、終わりを早くするか、最初の失敗を早く知るかを選ぶ（`--affected` のときの既定は fail-first）。
`--admit 1` で投入上限をコア数に固定する（過剰投入しない）。`--shapes vitest=1x3,e2e=2x1` で、optimized の suite の形（batch の数 × ワーカー数）を固定する（残りの suite は探索する）。
`--cpu-model workers|util|learned` で需要のモデルを選ぶ（既定は `learned`）。CPU の測定は Linux の `/proc` を使い、ほかの OS では測らずに w = 1 のまま動く。
fixtures を作り直すときは `node fixtures/gen.mjs` を実行する。各言語のループの速さを測り、1ms あたりの反復回数を焼き込む。

## 結果

4 コア（このクラウド環境の VM）。ワークロードは 5 suite、80 unit、CPU 仕事量の合計は約 45 秒（`fixtures/workload.json`）。
各 unit は決まった量の CPU 仕事をするので、コアを取り合うと遅くなる。
1〜4 は 2026-12-07 に、最初のモデル（batch は k コアを使う）で測った。12 は 2026-12-10 に、調査の提案を実装してから測った。13 は同じ日に、結果とカバレッジの形式を足してから測った（ベンチではない）。生データは `results/bench-2026-12-07.json`、学習後の履歴は `results/history-2026-12-07.json` にある。
5 は 2026-12-08 に、CPU 重みを学習するモデルで測った。6 は同じ日に、混雑の補正を実行待ちで測るようにしてから測った。7 は、その `s_alone` を単独で走った batch から学ぶようにしてから測った。8 は、unit の時間が同じ suite の同時ワーカー数で伸びる分（f(n)）を学ぶようにしてから測った。9 は、その f を単独の観測（k ごとの較正）から学ぶようにしてから測った。10 は、混んだ実行での遅れを基準の時間から分けて持つようにしてから測った。
表は `node probes/summarize-bench.ts results/<ファイル>` で作れる。

### 1. 戦略の比較（各 3 回の中央値）

| 戦略 | 実測 | 3 回の値 | 見積もり | 下界 | 選ばれた形（batch 数 × ワーカー数） |
|---|---:|---|---:|---:|---|
| sequential（`a && b && c`、各ランナーの既定ワーカー数） | **26.7s** | 27.7 / 26.7 / 26.6 | 30.6s | 13.1s | |
| parallel（全部同時に起動して OS に任せる） | **14.2s** | 13.8 / 14.5 / 14.2 | 17.2s | 13.1s | |
| optimized（rigid、投入上限 = C） | **16.0s** | 16.0 / 16.0 / 15.9 | 14.3s | 13.1s | vitest 1×1, playwright 3×1, e2e 3×1, pytest 2×1, go 1×1 |
| optimized（投入上限も探索） | **14.8s** | 14.8 / 14.6 / 14.9 | 13.8s | 13.1s | vitest 1×1, playwright 2×1, e2e 1×1, pytest 3×1, go 3×1、投入上限 1.5C |

```
optimized（投入上限も探索）, actual 14.9s
[svc] browser    |·────────────────────────────────────────────────────────────   | 14.0s
[svc] web        |─────────────────────────────────────────────────────────────   | 14.2s
go#3 k=1         |██████████████████                                              | 4.3s
pytest#2 k=1     |██████████████████████                                          | 5.1s
pytest#3 k=1     |██████████████████                                              | 4.1s
pytest#1 k=1     |████████████████                                                | 3.7s
go#1 k=1         |████████████████████                                            | 4.6s
vitest k=1       |████████████████████████████████████████████████████████████████| 14.9s
playwright#1 k=1 |                █████████████████████████████████████████████   | 10.4s
e2e k=1          |                  █████████████████████████████████████████     | 9.5s
playwright#2 k=1 |                  ███████████████████████████████████████       | 9.0s
go#2 k=1         |                    ███████████████                             | 3.5s
                  0                                                          14.9s
```

読み取れること:

- **下界は面積で決まっている**（13.1s = 総作業量 ÷ 4 コア）。最長 suite の下界は 5.2s しかない。この機械でこれ以上速くするには、総作業量を減らすしかない（unit ごとの隔離コスト、テスト選択、キャッシュ）。スケジューリングの改善では下界を越えられない
- **ほとんどの改善は、同時に走らせるだけで得られる**。sequential → parallel で 1.87 倍。OS の processor sharing は work-conserving（空いたコアを必ず使う）なので、面積が下界を決めている間は最適に近い（下界の +8%）
- **コアを rigid に予約すると負ける**（16.0s、下界の +22%）。batch は予約した k コアを、起動中やファイル間の待ちでは使い切らないからだと考えている
- **投入上限を 1.5C まで許すと、ほぼ parallel に並ぶ**（14.8s、下界の +13%）。見積もりは 13.8s（下界の +5.7%）だったので、残りの差はモデルの誤差（約 1s）。誤差の原因として一番疑っているのは、Playwright と e2e のワーカーがブラウザのレンダラープロセスを伴い、1 ワーカー = 1 コアより多く使うこと（未検証）。→ 5 で測った。ブラウザ付きのワーカーは 1.06〜1.09 コアで、1s の誤差の主因ではなかった。今の版でも最適化の見積もりは 8% 楽観的で、原因はまだ分かっていない
- pytest（xdist なし、k=1 固定）を 3 つの起動に分けるのは期待どおりに効いた（単独で 7.8s → 各 4〜5s）

### 2. 学習（履歴が空の状態から）

| 実行 | 実測 | 見積もり | 下界 |
|---|---:|---:|---:|
| optimized #1（先行値だけ） | 21.2s | 14.5s | 13.4s |
| optimized #2 | 14.3s | 13.4s | 12.9s |
| optimized #3 | 15.1s | 14.0s | 13.1s |

1 回目は先行値（全ファイル 500ms）で計画した。実際には 14s かかる Playwright を k=1 にしてしまい、それがクリティカルパスになった。
2 回目からは履歴で直る。**初回の見積もりの誤差（コールドスタート）が一番大きな損失**で、知らない suite には余裕を持たせる（悲観的に見積もる、k を多めにする）べきだった。

混雑の補正を入れる前の版では、過剰投入した実行の測定値をそのまま学習して、下界が 13.7s から 18.3s に膨らんだ（モデルの節を参照）。

### 3. ボトルネックの分解（`node src/cli.ts analyze`、学習後）

```
suite        units  work    per-invocation  per-unit  overhead share  (of core-time at k=1, one batch)
vitest          40    8.6s           2.03s       8ms             21%
playwright      12   15.0s           1.13s       0ms              7%
e2e              6    7.6s           0.95s       0ms             11%
pytest          16    8.1s           0.30s       2ms              4%
go               6    7.2s           0.18s     114ms             11%
service startup: web 123ms, browser 339ms
```

- Go はパッケージごとのテストバイナリのビルドとリンクが見えている（unit あたり 114ms）
- vitest は固定費の比率が一番高い（21%）。ただし、起動1回あたり（a）とファイル1つあたり（b）の分け方は観測した n/k の幅が狭いと安定しない。別の実行では a=0.22s、b=105ms と出た。a と b を分離するには、batch の大きさを意図的に変えた観測が要る
- Playwright の work（15.0s）は fixtures の名目値（10.8s）より大きい。テストの時間に、ページやコンテキストの作成と、レンダラーとの CPU の取り合いが含まれるからだと考えている

### 4. ドライバ共有（Playwright だけ、CPU 仕事を 0 にしてオーバーヘッドだけを見る、各 3 回の中央値）

| 構成 | wall | batch 部分 | ブラウザサービスの起動 |
|---|---:|---:|---:|
| 共有ブラウザ、1 起動 × 4 ワーカー | 2.32s | 2.16s | 0.10s |
| 共有ブラウザ、4 起動 × 1 ワーカー | 2.42s | 2.27s | 0.10s |
| ワーカーごとに起動、1 × 4 | 2.28s | 2.28s | - |
| ワーカーごとに起動、4 × 1 | 2.38s | 2.38s | - |

**この環境では差が出なかった**。Chromium の起動は 0.1〜0.15s、接続は 0.05s 程度（`probes/probe-dual.mjs`）で、Playwright の起動1回あたり約 2.2s のうち、ブラウザの分は 0.1s 程度で、残り（Node の起動、設定と変換、ワーカーの spawn）が大半を占める。
ドライバ共有で得をするのは「起動 − 接続」がこの固定費より大きいとき。つまり、エミュレータやシミュレータ（数十秒）、ホスト型ブラウザの lease、コールドなディスクの CI、ランナーが自分では起動できない場合（今回の e2e）。

### 5. ワーカーごとの CPU 重み（2026-12-08）

生データ:

| ファイル | 中身 |
|---|---|
| `results/bench-2026-12-08.json`、`results/history-2026-12-08.json` | 最終版。コールドスタートを模擬するため、ページキャッシュを捨て、ディスクの読み込みを 40 MB/s に絞った cgroup（blkio）の中で、履歴が空の状態から始めた。キャッシュが温まるので、絞りが効くのは最初の 1 回だけ |
| `results/bench-2026-12-08-cold-reboot.json`、`results/history-2026-12-08-cold-reboot.json` | コールドな batch の判定を入れる前の版。たまたま VM の再起動 3 分後に始まった |
| `results/bench-2026-12-08-before-fixes.json` | 再起動の前。busy に b を足し戻す修正と、r による重み付けを入れる前の版 |

再起動の後、この VM は約 7% 遅くなった（sequential 24.6s → 26.2s）。比べるのは同じベンチの中だけにする。

**測った w**（最終版、sequential。各 batch は単独で走るので r ≈ 1。3 回の中央値）:

| suite | k | CPU ÷ T（平均のコア数） | 求めたコア数（CPU + 実行待ち） | w（忙しいワーカー 1 つのコア数） |
|---|---:|---:|---:|---:|
| vitest | 3 | 2.86 | 3.15 | 1.03 |
| playwright | 2 | 2.00 | 2.09 | 1.09 |
| e2e | 2 | 2.02 | 2.17 | 1.06 |
| pytest | 1 | 0.99 | 0.99 | 0.99 |
| go | 4 | 2.49 | 3.04 | 0.98 |

- **この fixture では w ≈ 1.0〜1.1**。ブラウザ付きの suite（playwright、e2e）が 1 より 6〜9% 大きいのは、共有ブラウザのレンダラーの CPU を按分して足しているから。ページが軽いので小さい。CPU 仕事が 0 の Playwright 1 起動（4 ワーカー）では、CPU 5.1s のうち 2.5s がブラウザのプロセスだった（ドライバの表）
- **需要の見積もりで w より大きく外れていたのは、忙しいワーカーの数**: k=4 の go が求めたのは平均 3.0 コア、使ったのは 2.5 コア。w のずれは 1 割以内

**見積もりの誤差**（最終版、3 回の中央値）:

| 実行 | 実測 | workers（需要 = k、最初のモデル） | util（忙しいワーカーの数、w = 1） | learned（忙しいワーカーの数 × w） |
|---|---:|---:|---:|---:|
| sequential | 26.2s | 25.2s（−4%） | 25.2s（−4%） | 25.2s（−4%） |
| parallel | 14.2s | 14.0s（−1%） | 12.9s（−9%） | 13.8s（−3%） |

| 計画に使ったモデル | 実測 | 見積もり | 選ばれた形、投入上限 |
|---|---:|---:|---|
| learned（既定） | **14.1s** | 13.0s（−8%） | vitest 1×3, playwright 1×4, e2e 1×2, pytest 1×1, go 1×3、2C |
| workers（最初のモデル） | 14.7s | 12.6s（−14%） | vitest 3×1, playwright 3×1, e2e 2×1, pytest 1×1, go 4×1、1.5C |

- 学習したモデルで計画すると、最初のモデルより 0.6s（4%）速く、見積もりの誤差はほぼ半分になった。最初のモデルは k の小さい batch を多く選ぶ。起動中のワーカーも k コアを握るとみなすので、k の大きい batch は詰め込みにくく見えるからだと考えている
- どちらのモデルも、自分が計画した実行を楽観的に見積もる（−8%、−14%）。parallel の見積もりは、最初のモデルがいちばん当たる（−1%、再起動前のベンチでは +4%）。理由は分かっていない
- util で計画した実行は測っていない。w が 1.0〜1.1 なので、learned と util の計画はほとんど変わらないはず

**混雑した batch の w は高く出る**（最終版、strategy の温かい batch。r 別の中央値）:

| 進行率 r | vitest | playwright | e2e | pytest | go |
|---|---:|---:|---:|---:|---:|
| 0.8 以上 | 1.04 | 1.09 | 1.03 | 1.00 | 0.98 |
| 0.5〜0.8 | 1.14 | 1.07 | 1.08 | 1.16 | 1.28 |
| 0.5 未満 | 1.26 | 1.21 | 1.23 | 1.10 | 1.26 |

この版の補正（モデルの一様な進行率 r）は、混雑すると全員が同じ割合で遅くなるとみなす。実際には、I/O やブラウザを待っているスレッドは混雑で遅くならないので、`r × busy` が小さすぎ、w が大きく出る。
この版では r で重みを付けて学習し、r < 0.5 は捨てた。それでも学習後の値（vitest 1.15、pytest 1.17、e2e 1.08、playwright 1.02、go 1.02）は、単独で測った値より最大 17% 高かった。学習に使う最適化の実行（投入上限 2C まで）では、r ≥ 0.8 の batch が少ないから。→ 6 で、補正を batch ごとの実行待ちで測るようにして直した。

**コールドスタート**（再起動の後の 2 つのベンチ。どちらも機械の速さは同じ）:

| | 判定なし（VM の再起動 3 分後） | 判定あり（キャッシュを捨て、40 MB/s に絞った模擬） |
|---|---|---|
| 学習の 1 回目 | 実測 17.4s、見積もり 13.6s | 実測 20.7s、見積もり 13.6s |
| 1 回目の batch の w | vitest 0.76、pytest 0.72、go 0.61、e2e 0.80 | vitest 0.66、pytest 0.53、go 0.57、e2e 0.63。I/O の詰まり 58%、43%、26%、16% でコールドと判定 |
| 学習後の w | vitest 0.76、pytest 0.81、go 0.61、e2e 0.87、playwright 1.09 | vitest 1.15、pytest 1.17、go 1.02、e2e 1.08、playwright 1.02 |
| 学習後の go の b（パッケージごとの固定費） | 493ms | 141ms |
| 最適化（投入上限も探索）の形 | go 6×1（4 コアに go だけで 6 ワーカー）、2C | go 1×3、2C |
| その実測と見積もり | 14.6s、11.3s（−22%） | 14.1s、13.0s（−8%） |

- 再起動の直後は、ランナー、Python と Go のツールチェイン、Chromium をディスクから読む。最初の 2.5s、機械は 0.7 コアしか使っていなかった。ディスクを待つワーカーは CPU 上にも実行待ちにもいないので、モデルの応答を待つワーカーと同じに見え、w < 1 を覚える。同じ実行の残差で、go の b も 3 倍以上に膨らんだ
- 覚えた w < 1 が学習を壊す: プランナーは go に 4 コアで 6 ワーカーを割り当て、以後の実行は混みすぎて（r < 0.5）w を学習できない。誤った値がそのまま残った
- 判定は、batch の生存期間中に機械が I/O で詰まっていた割合（`/proc/pressure/io` の `some`）が 10% を超えるか。sequential で測ると、温かいときは batch ごとに 0.3% 以下、ページキャッシュを捨てただけ（ホストがディスクをキャッシュしている）だと 1.8% 以下で遅くならない。40 MB/s に絞ると vitest 41%、go 38%、playwright 12% で、w は温かいときの 1.02、0.83、1.11 から 0.84、0.68、0.92 に落ちた。pytest（4.6%）は 1.00 から 0.94、e2e（1.1%）は 1.02 から 0.98 で、影響は小さい（このときの履歴は判定なしのベンチのもので、go の b が膨らんでいたので、温かい go も 0.83 だった）
- 判定は再起動そのものでは確かめていない。判定なしのベンチは I/O の詰まりを記録していないし、ページキャッシュを捨てるだけでは再現しなかった

**測定の確かさとコスト**:

- `probes/probe-cpu.ts`: 4 コアで 4 本ずつ 2 組のビジーループを同時に回すと、ループ 1 本あたり 0.98〜0.99 コアと測れる（素朴な `CPU ÷ (k × T)` だと 0.48〜0.49）。スリープするだけのプロセスは 0.00 コア
- 混雑のモデルの進行率 r と、schedstat で測った CPU の取り分（CPU ÷ (CPU + 実行待ち)）の差は、batch ごとの中央値で 0.03〜0.07。rigid の計画（0.14）と、単独の batch（自分のバーストで待つので、取り分 0.93 に対して r = 1）は外れる。後者があるので、w の補正には測った取り分ではなく r を使う
- サンプラーは 200ms ごとに `/proc` を読み、1 回 2.4ms（1 コアの約 1.2%）

### 6. 混雑の補正を実行待ちで測る（2026-12-08）

生データ。runs の tar には各実行の `result.json`（サンプラーの区間ごとの記録を含む）が入っていて、`tar xzf results/runs-<名前>.tar.gz -C /tmp && node probes/compare-corrections.ts /tmp/runs-<名前>` で下の表を作り直せる:

| ファイル | 中身 |
|---|---|
| `results/bench-2026-12-08-correction-data.json`、`results/runs-2026-12-08-correction.tar.gz` | 補正の候補を比べるためのベンチ。学習はモデルの一様な進行率のままで、スレッドごとの実行待ちを記録した |
| `results/bench-2026-12-08-correction-v1.json`、`results/history-2026-12-08-correction-v1.json`、`results/runs-2026-12-08-correction-v1.tar.gz` | 測った進行率で学習した最初の版（区間を CPU で重み付け） |
| `results/bench-2026-12-08-measured-correction.json`、`results/history-2026-12-08-measured-correction.json`、`results/runs-2026-12-08-measured-correction.tar.gz` | 最終版（区間を時間で重み付け） |

3 つとも温かい機械で、履歴が空の状態から始めた。最終版の sequential の 1 回目の最中に、評価スクリプト（1 コアで数秒）を誤って同時に走らせた。その回は 25.8s で、ほかの 2 回（25.6s、26.1s）と変わらない。

**比べ方**（`probes/compare-corrections.ts`）:

- 正解は同じベンチの sequential（各 batch が単独で走る）での unit の時間と w
- 混んだ実行の unit の時間と w を、それぞれの補正で直して正解と比べる
- 「偏り」は log 比の中央値、「誤差」は |log 比| の中央値を % に直したもの。w は suite ごとの sequential の中央値との比
- 「混んだ batch」は、sequential と同じ k で、モデルの進行率が 0.5 未満の batch

**候補の比較**（比べるためのベンチ。82 batch、1120 unit。混んだ batch は 15、208 unit。どれも unit の区間で測り、`s_alone` はベンチ全体の空いていた区間から取った）:

| 補正 | unit の偏り | unit の誤差 | w の偏り | 混んだ batch: unit の偏り | 誤差 | w の偏り |
|---|---:|---:|---:|---:|---:|---:|
| なし | +34% | 34% | −35% | +116% | 116% | −58% |
| モデルの一様な進行率（以前） | −5% | 21% | +9% | −19% | 27% | +19% |
| 単純な取り分 `Σc / Σ(c + q)` | −2% | 13% | +4% | −4% | 14% | +13% |
| CPU 重み + サービス、区間を CPU で重み付け（最初の版） | 0% | 10% | −2% | +4% | 12% | −1% |
| CPU 重み + サービス、区間を時間で重み付け（最終版） | 0% | 10% | +1% | +2% | 13% | +4% |

**オンラインでの確認**（「実際に使った値」は executor が学習に使った進行率で、`s_alone` は学習の実行から覚えた値。ほかの行は記録から計算し直した）:

| ベンチ | 補正 | unit の偏り | unit の誤差 | w の偏り | 混んだ batch: unit の偏り | 誤差 | w の偏り |
|---|---|---:|---:|---:|---:|---:|---:|
| 最初の版（86 batch、混んだ batch 24） | モデルの一様な進行率 | −13% | 20% | +8% | −22% | 31% | +14% |
| | 実際に使った値（区間を CPU で重み付け） | +2% | 11% | −6% | +7% | 22% | −10% |
| | 区間を時間で重み付け（`s_alone` はベンチ全体から） | −3% | 10% | 0% | −1% | 16% | 0% |
| 最終版（85 batch、混んだ batch 10） | モデルの一様な進行率 | −6% | 14% | +3% | −21% | 29% | +16% |
| | 実際に使った値（区間を時間で重み付け） | +3% | 10% | −1% | +12% | 19% | −2% |
| | 同じ補正で、`s_alone` を sequential から | −1% | 9% | +1% | +2% | 12% | −2% |

- **一様な進行率は、混んだ batch ほど補正しすぎる**（unit を 2 割短く、w を 1〜2 割高く覚える）。測った進行率は、混んだ実行の中央値でモデルより高い（parallel で 0.45 対 0.37、最適化で 0.60 対 0.49）
- **区間を CPU で重み付けすると、混雑が変わる実行では補正が足りない**。比べるためのベンチでは差が小さかったが、最初の版を実際に使うと w が −6%、混んだ batch の unit が +7% だった。同じ記録を時間で重み付けし直すと 0%、−1%
- **最終版の残りの誤差は、ほとんどが `s_alone`**。sequential の値を使うと、混んだ batch の unit の偏りは +12% から +2% に下がる。ずれ方は 2 通りあった
  - 学習の実行（投入上限 2C）では、機械が空いている区間が suite ごとに 200ms の区間で 2〜10 個しかなく、値がばらつく（vitest は 1 個ずつ見ると 0.60〜1.00）。vitest は 0.84 と覚えた（sequential では 0.96）
  - go（k=4）は単独でも、自分のバーストでコア数より多くを求める。その区間は「空いていない」ので `s_alone` から外れ、自分のバーストで待つ分が `s_alone` に入らない。go は 0.94 と覚え（sequential の生存期間全体では 0.85）、単独で走った sequential でも r = 0.89 になって、w が 1.11〜1.13 に出る（5 では 0.98）
- 学習後の unit の時間の合計は、sequential と比べて vitest +20%、playwright +13%、e2e +3%、pytest +3%、go −13%（最初の版では playwright +45%、vitest +17%、pytest +16%、e2e +8%、go −10%）

**`s_alone` は判定を変えても直らない。効くのは、どの実行から学ぶか**（3 つのベンチの記録から計算し直した。どれも区間を時間で重み付けした補正で、`s_alone` の取り方だけを変えた。unit の偏り、全 batch / 混んだ batch）:

| `s_alone` の取り方 | 比べるためのベンチ | 最初の版 | 最終版 |
|---|---:|---:|---:|
| 学習の 3 回から EWMA。判定 = 全 batch の合計がコア数以下（今の executor。最終版では executor が使った値と一致した） | +8% / +17% | 0% / +2% | +3% / +12% |
| 同じ。判定 = 他の batch が、自分が単独で使う分の残り `C − min(自分, C)` に収まる（自分だけでコア数を超えるなら、他がほぼ 0） | +8% / +17% | 0% / +3% | +4% / +12% |
| 同じ。判定 = 他の batch がほぼ何も求めていない（0.1 コア以下） | +9% / +18% | +1% / +3% | +4% / +13% |
| 学習の 3 回を、空いていた時間で重み付けしてまとめる | +9% / +22% | +1% / +3% | +3% / +12% |
| ベンチの全実行（sequential を含む）をまとめる。判定 = 合計 | 0% / +2% | −3% / −1% | 0% / +4% |
| 同じ。判定 = 他の batch が残りに収まる | +3% / +6% | −1% / +2% | +1% / +6% |
| 同じ。判定 = 他の batch が残りに収まる、k ごと | +4% / +3% | 0% / −1% | +2% / +4% |
| sequential の生存期間全体（正解に近い値） | 0% / +3% | −3% / 0% | −1% / +2% |

- 判定による差は 1〜2% で、どの実行から学ぶかによる差（混んだ batch で最大 15%）より小さい
- 学習の実行（投入上限 2C）には、単独のときを代表する区間がほとんどない。他の batch がほぼ何も求めていない区間は、3 回で playwright と e2e にしか無く、値も 0.76〜0.90 で単独のとき（0.89〜0.92）と違う。どの判定でも、空いている区間はほかの batch の起動や終わり際にあたる
- 単独で走った実行を含めれば、判定を変えると go は単独の値に近づく（ベンチ全体で 0.88 → 0.85。sequential では 0.85）。代わりに e2e と playwright が下がる（0.89 → 0.83 など）。k=4 で自分だけでコア数を超える区間が入り、k=2 の単独より待つから。差し引きで w の偏りは 0% から −2% になったので、executor の判定は変えていない

**見積もりの誤差**（最終版、3 回の中央値。カッコは最初の版）:

| 戦略 | 実測 | 見積もり | 誤差 | 選ばれた形、投入上限 |
|---|---:|---:|---:|---|
| sequential | 25.8s（26.6s） | 27.7s | +7%（+17%） | |
| parallel | 13.6s（14.3s） | 13.9s | +3%（+6%） | |
| optimized（rigid、投入上限 = C） | 17.1s（16.0s） | 14.9s | −13%（−3%） | vitest 1×3, playwright 1×4, e2e 2×2, pytest 1×1, go 1×4 |
| optimized（投入上限も探索） | 14.0s（13.9s） | 13.2s | −6%（−7%） | vitest 1×2, playwright 1×3, e2e 1×4, pytest 1×1, go 1×2、2C |
| 同じく、最初のモデル（workers）で計画 | 15.3s（13.7s） | 13.4s | −13%（+10%） | vitest 1×1, playwright 3×1, e2e 2×1, pytest 1×1, go 2×1、1C |

- sequential と parallel の見積もりは悲観的になった。最初の版で sequential が +17% だったのは、playwright の unit を 45% 長く覚えたから。最終版では +7%
- 自分が計画した実行（最適化）の見積もりは、今も楽観的（−6%）。理由は調べていない
- 最初のモデルとの比較は、ベンチによって入れ替わる（5 の版で 14.1s 対 14.7s、最初の版で 13.9s 対 13.7s、最終版で 14.0s 対 15.3s）。どれも 1 回のベンチなので、計画の良し悪しの差とは言えない。最初のモデルが選ぶ投入上限（1C〜1.5C）で大きく変わるように見える

**混雑しても w が高く出なくなった**（最終版、strategy の温かい batch。r 別の中央値。5 の表と同じ集計）:

| 進行率 r | vitest | playwright | e2e | pytest | go |
|---|---:|---:|---:|---:|---:|
| 0.8 以上 | 1.00 | 1.10 | 1.03 | 0.95 | 1.14 |
| 0.5〜0.8 | 0.95 | 1.09 | 1.12 | 0.95 | 1.15 |
| 0.5 未満 | 0.97 | - | 1.00 | - | 1.18 |

そこで、学習を捨てる閾値を r < 0.5 から r < 0.25 に下げ、r による重み付けもやめた（ふつうの EWMA）。

### 7. `s_alone` を単独で走った batch から学ぶ（2026-12-08）

6 の残りの誤差は `s_alone` から来ていたので、他の batch と一度も重ならなかった batch（sequential の実行）から学ぶようにした（モデルの節の「混雑の補正」）。ベンチは、学習の前に sequential を 1 回走らせて `s_alone` だけを学び（較正）、strategy の sequential も `s_alone` だけを学び続ける。

| ファイル | 中身 |
|---|---|
| `results/bench-2026-12-08-solo-alone.json`、`results/history-2026-12-08-solo-alone.json`、`results/runs-2026-12-08-solo-alone.tar.gz` | 最終版。温かい機械で、履歴が空の状態から |
| `results/bench-2026-12-08-solo-alone-after-reboot.json`、`results/history-2026-12-08-solo-alone-after-reboot.json`、`results/runs-2026-12-08-solo-alone-after-reboot.tar.gz` | 同じ版を、たまたま VM の再起動 4 分後に始めたもの。較正の vitest と go がコールド（I/O の詰まり 30%、31%）と判定されたので、この 2 つは単独の値を学ばずに学習が進んだ |

**学習の 3 回が使った `s_alone`**（最終版）:

| | vitest | playwright | e2e | pytest | go |
|---|---:|---:|---:|---:|---:|
| 較正の sequential から（今回） | 0.94 | 0.91 | 0.88 | 1.00 | 0.84 |
| sequential の 3 回の生存期間全体（正解に近い値） | 0.95 | 0.90 | 0.87 | 1.00 | 0.84 |
| 混んだ実行から（6 の最終版） | 0.84 | 0.93 | 0.88 | 0.96 | 0.94 |

**補正の誤差**（同じベンチの sequential を正解に。6 と同じ集計）:

| ベンチ | 補正 | unit の偏り | unit の誤差 | w の偏り | 混んだ batch: unit の偏り | 誤差 | w の偏り |
|---|---|---:|---:|---:|---:|---:|---:|
| 6 の最終版 | 実際に使った値 | +3% | 10% | −1% | +12% | 19% | −2% |
| 7、再起動後 | 実際に使った値 | 0% | 10% | +1% | −1% | 13% | 0% |
| 7、最終版 | 実際に使った値 | −3% | 9% | +1% | 0% | 11% | +1% |
| | 同じ補正で、`s_alone` を sequential から（記録から計算し直し） | −4% | 8% | +1% | 0% | 11% | +1% |
| | モデルの一様な進行率（記録から計算し直し） | −10% | 17% | +7% | −24% | 33% | +14% |

- **実際に使った値が、sequential の値を使った場合と並んだ**。混んだ batch の unit の偏りは +12% から 0% に、w の偏りは +1%。`s_alone` から来る誤差はなくなった
- 再起動後のベンチでは、vitest と go は混んだ実行の値（vitest は 1.00 から 0.84、go は 0.82）で学習したが、たまたま正解に近く、誤差は同じくらいだった。単独の値は、後の strategy の sequential で入った
- `s_alone` が単独の値になったので、sequential の go の進行率は 1 に、w は 0.97〜0.98 に戻った（6 では r = 0.89、w は 1.11〜1.13）

**見積もりの誤差**（3 回の中央値。カッコは 6 の最終版）:

| 戦略 | 実測 | 見積もり | 誤差 | 選ばれた形、投入上限 |
|---|---:|---:|---:|---|
| sequential | 26.6s | 26.7s | +0%（+7%） | |
| parallel | 14.1s | 13.8s | −2%（+3%） | |
| optimized（rigid、投入上限 = C） | 16.1s | 14.6s | −9%（−13%） | vitest 1×3, playwright 1×4, e2e 1×3, pytest 1×1, go 1×4 |
| optimized（投入上限も探索） | 14.0s | 12.8s | −8%（−6%） | vitest 1×2, playwright 1×4, e2e 1×1, pytest 1×1, go 4×1、1.5C |
| 同じく、最初のモデル（workers）で計画 | 15.1s | 12.9s | −14%（−13%） | vitest 1×1, playwright 2×1, e2e 3×1, pytest 1×1, go 4×1、1C |

再起動後のベンチでは、順に +1%、+2%、−9%、−5%、−12%。

- sequential と parallel の見積もりは ±2% に入った
- 計画した実行（最適化）の見積もりは、今も 5〜9% 楽観的。`s_alone` では直らなかった
- 学習した unit の時間の合計は、sequential に対して vitest +2%、playwright +14%、e2e −13%、pytest +4%、go +2%（再起動後のベンチでは全部 ±4%）。学習の 3 回は、playwright を k=4、e2e を k=1 で走らせた。sequential は両方 k=2。補正した unit の時間は、k=4 の playwright で 9〜15% 長く、k=1 の e2e で 12〜14% 短い

**unit の時間は k で変わる**。rigid の実行（投入上限 = C）では、k=4 の batch がほかの batch と重ならずに走ったので、単独のまま k だけが違う比較になった:

| 単独で走った batch | unit の時間（sequential に対して、中央値） | CPU の取り分（sequential では） |
|---|---:|---:|
| go 1×4（sequential も k=4） | −2〜0% | 0.84〜0.86（0.84） |
| playwright 1×4（sequential は k=2） | +12〜+18% | 0.78〜0.80（0.90） |
| e2e 1×4（sequential は k=2。再起動後のベンチ） | +41〜+47% | 0.73〜0.74（0.88） |

- go は k が同じなので一致する（測り方の確かめ）
- playwright と e2e は、k=4 では自分のワーカーとブラウザが求める CPU がコア数を超え、取り分が下がる。これで playwright の 12%、e2e の 20% 分は説明できる。e2e の残りの約 2 割は CPU では説明できない（共有ブラウザや web サーバーの取り合いなどを疑っているが、確かめていない）
- 最初は「単独で走った batch の進行率は 1」としていた。それだと、別の k で単独に走った batch の、自分のスレッドどうしの取り合いが unit の時間に入る。今は単独でも `s / s_alone` で計算し、取り合いは w（需要）の側に入れる。このベンチは進行率 1 の版で走らせたが、単独の batch は学習の実行には無く（rigid の strategy の実行だけ）、学習した値は変わらない。上の補正の誤差の表の「`s_alone` を sequential から」の行が、今の版の計算にほぼあたる

### 8. unit の時間の、同時ワーカー数による伸び f(n)（2026-12-08）

7 で、同じ unit でも k=4 で単独に走らせると長い（e2e は +41〜+47%）ことが分かった。プランナーは unit の時間が k に依らないとみなしていたので、k を変えて測り、その伸びを学ぶようにした。

| ファイル | 中身 |
|---|---|
| `results/sweep-k-2026-12-08.json`、`results/runs-2026-12-08-sweep-k.tar.gz` | 各 suite を k = 1〜4 で単独に、2 回ずつ（`probes/sweep-k.ts`） |
| `results/bench-2026-12-08-stretch-v1.json` ほか `-v1` | 最初の版: k ごとの f(k)、進行率の下限なし |
| `results/bench-2026-12-08-stretch-v2.json` ほか `-v2` | f(k) に、進行率 0.5 未満の batch からは学ばない下限をつけた版 |
| `results/bench-2026-12-08-stretch.json`、`results/history-2026-12-08-stretch.json`、`results/runs-2026-12-08-stretch.tar.gz` | 最終版: 同じ suite の同時ワーカー数 n ごとの f(n)。形を固定した実行（`results/fixed-shapes-2026-12-08.json`）も入っている |
| `results/fixed-shapes-2026-12-08-v1.json`、`results/runs-2026-12-08-fixed-shapes-v1.tar.gz` | 最初の版の履歴で、形を固定して走らせたもの（`probes/fixed-shapes.ts`） |

ベンチの較正の sequential は、今回から unit の時間も学ぶ（各 suite がランナーの既定の k で単独に走るので、f の基準になる）。

**単独で k を変える**（`probes/sweep-k.ts`。unit の時間は同じ unit の k=1 に対する比の中央値。補正後は、executor が学ぶ値と同じく実行待ちで直したもの）:

| suite | k | 補正前 | 補正後 | CPU の取り分 | モデルの単独の進行率 min(1, C/kw) | CPU（秒） |
|---|---:|---:|---:|---:|---:|---:|
| vitest | 1 / 2 / 3 / 4 | 1.00 / 1.00 / 0.98 / 0.97 | 1.00 / 1.00 / 0.95 / 0.88 | 0.99 / 0.97 / 0.93 / 0.88 | 1.00 / 1.00 / 1.00 / 0.91 | 12.3 / 12.2 / 11.7 / 11.5 |
| playwright | 1 / 2 / 3 / 4 | 1.00 / 1.05 / 1.05 / 1.18 | 1.00 / 1.04 / 1.01 / 1.05 | 0.95 / 0.91 / 0.86 / 0.80 | 1.00 / 1.00 / 1.00 / 0.89 | 13.8 / 14.4 / 14.2 / 14.6 |
| e2e | 1 / 2 / 3 / 4 | 1.00 / 1.12 / 1.46 / 1.80 | 1.00 / 1.10 / 1.34 / 1.51 | 0.95 / 0.89 / 0.81 / 0.73 | 1.00 / 1.00 / 1.00 / 0.91 | 8.3 / 9.1 / 9.9 / 11.2 |
| go | 1 / 2 / 3 / 4 | 1.00 / 1.00 / 0.99 / 1.01 | 1.00 / 1.00 / 0.99 / 1.01 | 1.00 / 0.99 / 0.97 / 0.86 | 1.00 / 1.00 / 1.00 / 1.00 | 8.0 / 7.8 / 7.8 / 8.0 |

pytest は k=1 だけ。

- vitest と go は k で変わらない
- playwright は k=4 で 18% 伸びるが、その大部分は CPU 待ちで、補正すると 5% になる
- e2e は補正しても 1.5 倍残る。CPU も 8.3 秒から 11.2 秒に増えている（ワーカーが増えると、unit あたりの仕事そのものが増える）
- モデルの単独の進行率は、k·w がコア数を超えるまで 1。取り分は k=3 でもう下がっている（e2e 0.81）。この差（自分のバーストでの待ち）は、プランナーの需要のモデルでは表せていない

**最初の版: k ごとの f(k)**。学んだ playwright の f(4) = 1.42 は、単独の 1.01 より大きかった。e2e の f(3) = 1.22 は単独と同じ値だったが、同じ k で混んだ実行の batch（進行率 0.79〜0.85）は 0.91〜1.00 だった。どちらも、学習の 1 回目（投入上限 ∞、17 ワーカーを 4 コアに、進行率 0.33〜0.36）だけから学んでいた。補正後の unit の時間を、較正の実行に対して k と進行率ごとに並べると（`probes/stretch-by-rate.ts`、v1 の実行全部）:

| suite | k（基準） | 進行率 | batch | 補正後 / 基準 |
|---|---|---|---:|---:|
| playwright | 4（2） | 単独 | 3 | 1.03 |
| | | 0.75〜1 | 2 | 1.12 |
| | | 0.5〜0.75 | 1 | 1.11 |
| | | 0.5 未満 | 1 | 1.42 |
| e2e | 3（2） | 0.75〜1 | 3 | 0.91 |
| | | 0.5 未満 | 1 | 1.22 |
| vitest | 3（3） | 0.75〜1 | 6 | 0.93 |
| | | 0.5 未満 | 3 | 1.03 |
| go | 1（4） | 0.75〜1 | 17 | 1.02 |
| | | 0.5 未満 | 4 | 1.04 |

- 進行率が 0.5 未満だと補正が足りず、残りが f に入る（playwright で +27%、e2e で +34%）。go は進行率が低くても崩れない
- この f で、k=4 を使う計画（7 の最終版で選ばれた形）を見積もると、悲観的になった:

| 計画（7 の形を固定、3 回） | 実測 | f なし | 学んだ f | 単独の sweep から作った f |
|---|---:|---:|---:|---:|
| rigid（playwright 1×4、e2e 1×3） | 15.6s | −5% | +8% | −1% |
| 投入上限も探索（playwright 1×4、e2e 1×1、1.5C） | 13.8s | −5% | +6% | −4% |

正しい f（単独の sweep）なら、k=4 の rigid の見積もりは −5% から −1% になる。一方で、f が効かない計画（このベンチで選ばれた形）の −5〜−7% は、f を変えても変わらなかった。

**2 つ目の版: 進行率 0.5 未満の batch から f を学ばない**。今度は rigid が e2e を 3×1 に分けて、18.6s かかった（見積もり 16.8s、−10%）。k=1 の起動を 3 つ並べれば伸びがないと、プランナーが考えたから。しかし、e2e の unit の時間は、同時に走るほかの e2e ワーカーの数で伸びていた（2 つ目の版の実行、補正後、較正に対して）:

| e2e の batch | 進行率 | 並んで走ったほかの e2e ワーカー（時間平均） | 並んで走った playwright のワーカー | 補正後 / 基準 |
|---|---:|---:|---:|---:|
| 3×1 の 1 つ目（3 回） | 0.94〜0.96 | 1.8 | 0.2 | 0.97〜1.02 |
| 3×1 の 2、3 つ目（3 回） | 0.89〜0.94 | 1.5〜1.9 | 0 | 1.06〜1.48（6 個中 5 個が 1.24 以上） |
| 1×1、playwright の横（6 回） | 0.59〜0.75 | 0 | 1.7〜2.0 | 0.87〜0.94 |

- 進行率は 0.9 前後で、CPU はほとんど待っていない。それでも 2、3 つ目は 1.2〜1.5 倍になる。同じ共有ブラウザを使う playwright と並んでも伸びない
- つまり e2e の伸びは、1 回の起動の k ではなく、**e2e のワーカーが同時にいくつ走っているか**で決まる。最初に始まった起動だけ伸びないので、先に取った者が勝つ何か（e2e のワーカーが共有する `.e2e/` 以下のキャッシュや、ブラウザ側の処理の列を疑っているが、確かめていない）を取り合っている
- f を k ごとに持つと、分割すればその伸びが消えるように見える。そこで、f を同じ suite の同時ワーカー数 n の関数にした（モデルの節の「履歴」。1 つの batch だけなら n = k で、前と同じ）

**最終版: f(n)**。

形を固定して、2 つの悪い形を走らせた（3 回、この版の履歴で見積もり）:

| 計画 | 実測 | f(n) あり | f なし |
|---|---:|---:|---:|
| 7 の rigid（playwright 1×4、e2e 1×3） | 15.9s | +2% | −1% |
| 2 つ目の版の rigid（playwright 4×1、e2e 3×1） | 18.4s | +2% | +2% |

2 つ目の版の履歴で、同じ 3×1 の計画を見積もり直すと、16.8s（−10%）が、f(n) を入れたシミュレータで 17.5s（学んだ f、−6%）、18.0s（sweep の f、−3%）になる。

**見積もりの誤差**（3 回の中央値。カッコは 7 の最終版）:

| 戦略 | 実測 | 見積もり | 誤差 | f を無視した見積もり | 選ばれた形、投入上限 |
|---|---:|---:|---:|---:|---|
| sequential | 27.1s | 28.8s | +6%（+0%） | +6% | |
| parallel | 14.0s | 14.8s | +5%（−2%） | +5% | |
| optimized（rigid、投入上限 = C） | 16.1s | 15.3s | −5%（−9%） | −6% | vitest 1×3, playwright 1×4, e2e 2×2, pytest 1×1, go 2×2 |
| optimized（投入上限も探索） | 14.0s | 13.4s | −4%（−8%） | +14% | vitest 1×4, playwright 1×4, e2e 1×1, pytest 2×1, go 1×4、2C |
| 同じく、最初のモデル（workers）で計画 | 14.5s | 13.1s | −10%（−14%） | +8% | vitest 2×1, playwright 2×1, e2e 1×1, pytest 2×1, go 1×1、2C |

最初の版と 2 つ目の版では、順に +4%、−0%、−7%、−5%、−7% と、+7%、+2%、−10%、−3%、−4%。

- 計画した実行の見積もりの楽観は、−8〜−9% から −4〜−5% に減った。形を固定した悪い計画も ±2% に入った
- 計画の速さは 7 と同じ（rigid 16.1s、探索 14.0s）。最初の版では rigid が 15.0s、2 つ目の版では 18.6s だった
- かわりに、sequential と parallel の見積もりが +5〜+6% に悪くなった。学んだ unit の時間の合計が、sequential（単独、基準の k）に対して vitest +11%、playwright +9%、e2e +16%、pytest +6%、go −1% と長い（最初の版では −4〜+9%、2 つ目の版では −2〜+18%）
  - f と基準の値は一緒に学ぶ。f のある n での誤差は、その n で観測した unit を基準に直すときに、そのまま基準の値に入る。e2e の f(1) は 0.73 で、単独の sweep（0.91）より 2 割小さい。k=1 の観測を基準に直すと 25% 長くなる
  - 混んだ実行からの観測は、進行率が 0.5 以上でも、補正後にまだ少し長いことがある（上の表の playwright k=4 で 1.11〜1.12、単独で 1.03）
  - 7 の最終版の sequential の +0% は、suite ごとのずれ（playwright +14%、e2e −13%）が打ち消し合ったものだった
- 学んだ f（最終版）: vitest n=2 0.98、n=4 0.96（基準 n=3）、playwright n=4 1.04（基準 n=2）、e2e n=1 0.73、n=4 1.13（基準 n=2）、go n=2 1.03（基準 n=4）。単独の sweep では、順に 1.05、0.92、1.01、0.91、1.37、0.99。混んだ実行の 3 回から学ぶと、最大で 0.24 ずれる

### 9. f を単独の観測から学ぶ（2026-12-08）

8 の最終版の f は混んだ実行の 3 回から学んでいて、最大 0.24 ずれた。その誤差は基準の unit の時間にも入っていた（e2e の f(1) は 0.73 で、e2e の基準が sequential より 16% 長い）。そこで `s_alone` と同じく、単独で走った batch から学んだ f を、混んだ実行からの f より優先するようにした。単独の観測は、k ごとの較正（`node src/cli.ts calibrate`、モデルの節の「履歴」）で作る。ベンチの学習は、この較正から始まる。

| ファイル | 中身 |
|---|---|
| `results/bench-2026-12-08-stretch-solo.json`、`results/history-2026-12-08-stretch-solo.json`、`results/runs-2026-12-08-stretch-solo.tar.gz` | 履歴が空の状態から。形を固定した実行（`results/fixed-shapes-2026-12-08-solo.json`）も入っている |

**較正**:

| 実行 | 実測 | 見積もり |
|---|---:|---:|
| 既定の k（vitest 3、playwright 2、e2e 2、pytest 1、go 4） | 28.2s | 30.5s |
| k=1（vitest、playwright、e2e、go） | 39.8s | 43.4s |
| k=2（vitest、go） | 10.4s | 10.5s |
| k=3（playwright、e2e、go） | 12.7s | 12.5s |
| k=4（vitest、playwright、e2e） | 11.8s | 10.8s |

合わせて 103 秒。sequential（26.6s）の約 4 回分。

**学んだ f**（基準の n に対して）:

| suite（基準の n） | n | 較正（単独）から | 8 の最終版（混んだ実行から） | 単独の sweep（8） |
|---|---|---|---|---|
| vitest（3） | 1 / 2 / 4 | 1.01 / 1.02 / 0.92 | − / 0.98 / 0.96 | 1.05 / 1.05 / 0.92 |
| playwright（2） | 1 / 3 / 4 | 0.95 / 1.03 / 0.99 | − / − / 1.04 | 0.96 / 0.98 / 1.01 |
| e2e（2） | 1 / 3 / 4 | 0.91 / 1.11 / 1.14 | 0.73 / − / 1.13 | 0.91 / 1.22 / 1.37 |
| go（4） | 1 / 2 / 3 | 1.01 / 1.03 / 1.03 | − / 1.03 / − | 0.99 / 0.99 / 0.98 |

- 単独の sweep とほぼ合う。e2e の n=3、4 だけ小さい。ただし単独の k=4 の e2e は、このベンチの中でも 1.08〜1.24 とばらつく（sweep は 2 回で 1.37）

**見積もりの誤差**（3 回の中央値。カッコは 8 の最終版）:

| 戦略 | 実測 | 見積もり | 誤差 | 選ばれた形、投入上限 |
|---|---:|---:|---:|---|
| sequential | 26.6s | 28.8s | +8%（+6%） | |
| parallel | 14.1s | 15.0s | +6%（+5%） | |
| optimized（rigid、投入上限 = C） | 17.8s | 17.7s | −1%（−5%） | vitest 1×2, playwright 1×4, e2e 1×4, pytest 1×1, go 1×4 |
| optimized（投入上限も探索） | **13.4s** | 13.5s | +0%（−4%） | vitest 1×4, playwright 1×4, e2e 1×1, pytest 2×1, go 1×4、2C |
| 同じく、最初のモデル（workers）で計画 | 13.7s | 13.7s | +0%（−10%） | vitest 1×4, playwright 2×1, e2e 1×1, pytest 2×1, go 1×1、1.5C |

形を固定した 2 つの悪い計画（8 と同じ形、3 回）: 7 の rigid は 17.4s で +1%、2 つ目の版の rigid（e2e 3×1）は 18.8s で −1%。

- 計画した実行の見積もりは ±1% に入った
- 探索した計画は 13.4s で、これまでで最も速い（8 では 14.0s）。3 回目はどの最適化も遅く（14.8s、15.0s、19.0s）、中央値には入っていない。rigid は e2e を 1×4 にして 17.8s かかったが、見積もりは合っている（rigid が遅いのは前から）
- e2e の基準の時間のずれは、sequential に対して +16% から +2% になった。f の誤差が基準に入らなくなった
- sequential と parallel は +8% と +6% のまま。学んだ unit の時間の合計は、sequential に対して vitest +15%、playwright +26%、e2e +2%、pytest +4%、go −1%。較正の直後（既定の k の単独の観測）は +2%、+4%、+3%、+2%、0% だった。学習の 3 回（混んだ実行）で膨らんでいる
  - 補正後の unit の時間を、較正（既定の k）に対して並べると（`probes/stretch-by-rate.ts`）、playwright は k=4 の混んだ batch（進行率 0.5〜0.75、6 個）で 1.18（1.11〜1.23）。単独の k=4（rigid の実行と、形を固定した実行）は 1.00（5 個）。vitest の k=4 は 1.03（6 個）で、較正の単独の k=4 から学んだ f は 0.92
  - CPU 以外の何か（共有ブラウザを e2e と取り合うなど）で遅れていて、実行待ちの補正では見えない。その分が基準の時間に入り、混んだ計画の見積もりを合わせ、単独の計画を悲観的にしている。打ち消し合いなので、混んだ実行での遅れは基準の時間から分けて持つ必要がある

### 10. 混んだ実行での遅れを基準の時間から分ける（2026-12-08）

9 では、補正しても残る混んだ実行での遅れが、基準の unit の時間に入っていた。混んだ計画の見積もりはそれで合っていたが、単独の計画（sequential）は +8% と悲観的だった。そこで unit ごとに、単独で走った batch だけから学ぶ時間（solo）を別に持ち、混んだ batch の遅れをそれと比べて測って、基準の時間とは別に持つようにした（モデルの節の「履歴」）。基準の時間は、これまでどおり全部の実行から学ぶ。コードが変われば unit の時間も変わるので、単独の実行だけに頼ると古くなる。混んだ batch の unit は、遅れの分を割ってから学ぶ。

| ファイル | 中身 |
|---|---|
| `results/bench-2026-12-08-crowd-v1.json`、`results/history-2026-12-08-crowd-v1.json`、`results/runs-2026-12-08-crowd-v1.tar.gz`、`results/fixed-shapes-2026-12-08-crowd-v1.json` | 最初の版（遅れを進行率の指数で持つ）。履歴が空の状態から |
| `results/bench-2026-12-08-interference.json`、`results/history-2026-12-08-interference.json`、`results/runs-2026-12-08-interference.tar.gz`、`results/fixed-shapes-2026-12-08-interference.json` | 今の版（同じサービスを使う suite どうしの干渉で持つ）。同上 |

**最初の版: 進行率の指数。** 9 のベンチで、補正後の unit の時間を較正（同じ k の単独）と比べると、unit ごとの比の中央値は、k=4 の playwright で 1.15〜1.28（進行率 0.56〜0.68）、k=4 の vitest で 1.11〜1.18（進行率 0.50〜0.60）、pytest で 0.57〜0.61（進行率 0.56）だった。進行率が低いほど外れて見えたので、混んだ batch の unit は r ではなく r^g で遅れるとし、g を suite と n ごとに `ln ρ = (1 − g) ln r` でフィットした。シミュレータは、過剰投入した機械をほかの batch と分け合っている間、unit を rate^g の速さにした。

これは外れた（下の表の「最初の版」）。理由は 2 つある。

- pytest が補正しすぎに見えたのは、中央値のせいだった。pytest は unit の開始時刻を出さないので、全 unit を batch の進行率で直す。大半の unit はほとんど遅れず、長い unit が遅れる。parallel の 3 回とも、比の中央値は 0.54〜0.56 で、和の比は 0.99〜1.01（進行率 0.54〜0.55）。中央値から g = 0.36 を学び、長い unit を直し足りず、pytest の基準の時間が +19% になった
- 和の比で見ると、遅れは進行率とほとんど関係がなかった。同じ suite の batch が並んでいない batch で g をフィットすると（`probes/crowd-residual.py`）、vitest 1.04、e2e 1.09、pytest 1.01、go 0.94 で、playwright だけが 1.22。playwright の遅れは、e2e が並んで走っていたかどうかで決まっていた。playwright と e2e は同じブラウザ（サービス）を使う

playwright の batch（最初の版のベンチ、補正後の unit の時間の和 ÷ 同じ k の単独）:

| 並んで走った batch | 進行率 | 遅れ ρ |
|---|---:|---:|
| e2e 1 と playwright 1（形を固定した rigid、playwright 4×1 と e2e 3×1）のうち 3 個 | 0.90〜0.91 | 1.49〜1.53 |
| 同じ形の残りの 9 個（うち 3 個は e2e と並んだ） | 0.90〜0.95 | 0.98〜1.04 |
| e2e 2、playwright 2、pytest（探索した計画） | 0.71〜0.74 | 1.22〜1.30 |
| e2e 1 と pytest（学習の 1 回目、k=4） | 0.73 | 1.54 |
| e2e 2、go 4、vitest 3、pytest（parallel） | 0.54 | 1.06〜1.07 |

e2e と並ぶと遅れることが多いが、いつもではない。全部の組の干渉を、このベンチの混んだ batch 134 個でフィットすると（`probes/fit-interference.py`、c ≥ 1）、e2e と並んだ playwright の 1.22 のほかは 1.00〜1.09 だった。ただし学習の 3 回だけからフィットすると、e2e と go では、残りの実行を「遅れなし」より悪く予測した（rmse 0.18 と 0.22。遅れなしで 0.09 と 0.03）。組の数に対して観測が少ない。

**今の版: 同じサービスを使う suite どうしの干渉。** suite S ごとに、同じサービスを宣言した suite T だけについて、T の batch が並んで走っていた割合 x_T から `ln ρ = Σ x_T ln c(S, T)` をフィットする（ρ は和の比）。シミュレータは、T が並んで走っている間、S の unit を 1/c の速さにする。学んだ c は、e2e と並んだ playwright が 1.28、playwright と並んだ e2e が 1.08（学習の 3 回のうち、並んだ 2 回から）。ベンチの全部の混んだ batch でフィットすると 1.25 と 1.10。

**見積もりの誤差**（3 回の中央値）:

| 戦略 | 実測 | 見積もり | 誤差 | 最初の版 | 9 | 選ばれた形、投入上限 |
|---|---:|---:|---:|---:|---:|---|
| sequential | 26.9s | 27.5s | **+2%** | +6% | +8% | |
| parallel | 14.3s | 15.1s | +6% | +1% | +6% | |
| optimized（rigid、投入上限 = C） | 15.9s | 15.1s | −5% | −19% | −1% | vitest 1×3, playwright 2×2, e2e 1×4, pytest 1×1, go 1×3 |
| optimized（投入上限も探索） | 15.2s | 13.8s | −9% | −9% | +0% | vitest 1×3, playwright 1×4, e2e 1×4, pytest 1×1, go 1×2、1.5C |
| 同じく、最初のモデル（workers）で計画 | 14.1s | 13.9s | −1% | −8% | +0% | vitest 2×1, playwright 1×4, e2e 2×1, pytest 1×1, go 1×1、2C |

形を固定した 2 つの悪い計画（3 回）: 7 の rigid は 16.6s で −6%（最初の版 −3%、9 で +1%）、e2e 3×1 の rigid は 19.3s で −5%（+1%、−1%）。

**学んだ unit の時間の合計**（sequential の 3 回の中央値に対して。`probes/learned-vs-sequential.ts`）:

| suite | 9 | 最初の版 | 今の版 | 今の版の solo |
|---|---:|---:|---:|---:|
| vitest | +14% | +9% | +15% | +3% |
| playwright | +26% | +1% | +9% | +3% |
| e2e | +1% | −0% | −1% | −3% |
| pytest | +4% | +19% | +2% | +2% |
| go | −3% | +2% | −6% | −2% |

（9 の本文の数字は別の集計で、1〜2 ポイント違う）

**batch ごとの、実際の時間 ÷ シミュレーションの時間**（計画した実行、中央値。`probes/sim-vs-actual.py`）:

| suite | 9（混んだ / rigid） | 今の版（混んだ / rigid） |
|---|---|---|
| vitest | 1.00 / 0.90 | 0.94 / 0.95 |
| playwright | 1.02 / 0.91 | 1.03 / 1.03 |
| e2e | 1.02 / 1.07 | 1.14 / 1.18 |
| pytest | 0.98 / 1.04 | 0.99 / 1.02 |
| go | 1.02 / 1.24 | 0.97 / 1.09 |

- sequential の見積もりは +8% から +2% になった。playwright の基準の時間は、sequential に対して +26% から +9% になった
- playwright のシミュレーションは、混んだ計画でも rigid でも ±3% に入った（9 では rigid で 0.91）。基準の時間を膨らませずに、e2e との干渉で合わせている
- そのかわり、計画した実行の見積もりは ±1% から −5〜−9% と楽観的になった。9 の計画で見積もりが合っていたのは、膨らんだ基準の時間がシミュレータのほかの穴を埋めていたからで、それが見えるようになった
  - e2e が足りない（1.14、1.18）。k=4 の e2e が rigid の最後に単独で走ると、進行率は 0.83〜0.85 で、シミュレーションの 1.17〜1.23 倍かかった。`s_alone` は既定の k=2 での値なので、補正は自分のスレッドどうしの取り合いを unit の時間から除き、需要（w）の側に入れる。ところがシミュレータの需要（忙しいワーカー × w）はコア数を下回るので、この batch を遅くしない。この穴は 9 にもあった（rigid の最後の k=4 の e2e は 1.12〜1.33 倍）。9 では、膨らんだ playwright と vitest の基準の時間（rigid のシミュレーションで 0.91 と 0.90）が打ち消していた
  - vitest は、k=4 で混んだ学習の 3 回に 1.06〜1.15 倍遅れた（進行率 0.52〜0.79）。vitest はサービスを共有しないので、この遅れは基準の時間に入る（+15%）。シミュレーションは vitest を 5〜6% 長く見積もる
- 探索した計画は 15.2s で、9（13.4s）より遅い。k=4 の e2e を短く見積もるので（上）、e2e を 1×4 にした。最初のモデルで計画すると 14.1s
- 学習は、混んだ batch 2 つから c を学んだ。並び方が変わると遅れも変わる（上の表）ので、c の誤差はまだ大きい

### 11. 自分のスレッドどうしの取り合いをシミュレータで数える（2026-12-08）

10 で表に出た穴をふさぐ。既定より大きい k で単独に走った batch は、補正で自分のスレッドどうしの取り合いが unit の時間から除かれ、需要（w）の側に入る。ところが需要（忙しいワーカー × w）はコア数を下回るので、シミュレータはこの batch を遅くしない。そこで、単独で走った batch の進行率 r を suite と k ごとに持ち（モデルの節の「単独での進行率」）、シミュレータが batch の速さに掛けるようにした。需要だけでコア数を超える suite（k=4 の go）は C/需要 ですでに遅くしているので、その分で割って二重に数えない。sequential の見積もりも同じ値で割る。

| ファイル | 中身 |
|---|---|
| `results/bench-2026-12-08-self-rate.json`、`results/history-2026-12-08-self-rate.json`、`results/runs-2026-12-08-self-rate.tar.gz`、`results/fixed-shapes-2026-12-08-self-rate.json` | 最初の版（batch の k で引く）。履歴が空の状態から |
| `results/bench-2026-12-08-self-rate-n.json`、`results/history-2026-12-08-self-rate-n.json`、`results/runs-2026-12-08-self-rate-n.tar.gz`、`results/fixed-shapes-2026-12-08-self-rate-n.json` | 今の版（suite の同時ワーカー数 n で引く）。同上 |

学んだ単独での進行率（較正の sequential から。10 のベンチの値は、その単独の batch から学び直したもの。3 つのベンチの範囲）:

| suite | k=1 | k=2 | k=3 | k=4 |
|---|---:|---:|---:|---:|
| vitest | 1.00 | 1.00 | 1.00 | 0.95〜0.99 |
| playwright | 1.00 | 0.99〜1.00 | 0.93〜0.94 | 0.86 |
| e2e | 1.00 | 1.00 | 0.90〜0.92 | 0.82〜0.84 |
| pytest | 1.00 | | | |
| go | 1.00 | 1.00 | 1.00 | 0.98〜1.00 |

既定の k（2）以下で 1 なのは、`s_alone` を既定の k で学び、r を 1 で頭打ちにするから。

**最初の版: batch の k で引く。** 最初の版のベンチでは、rigid の計画（playwright 2×2、e2e 2×2）が −12% と、10（−5%）より楽観的になった。rigid の最後に e2e の k=2 の batch が 2 つ並んで走り、シミュレーションの 1.37〜1.47 倍かかった。k=2 の単独の進行率は 1 なので、シミュレータは遅くしない。でも 2 つ並ぶと suite のワーカーは 4 つで、k=4 の単独と同じだけ取り合う（f(n) と同じ理由。8）。そこで、batch の k ではなく suite の同時ワーカー数 n で引くようにした（今の版）。

**見積もりの誤差**（3 回の中央値。各ベンチの計画した実行を、そのベンチの履歴でシミュレーションし直したもの。`probes/resimulate.ts`）:

| ベンチ | 計画 | 実測 | 進行率なし | k で引く | n で引く（今の版） |
|---|---|---:|---:|---:|---:|
| 10 | rigid（playwright 2×2, e2e 1×4） | 15.9s | −5% | −1% | +3% |
| 10 | 投入上限も探索（playwright 1×4, e2e 1×4、1.5C） | 15.2s | −9% | −1% | −1% |
| 10 | 7 の rigid（形を固定） | 16.6s | −6% | +1% | +1% |
| 10 | e2e 3×1 の rigid（形を固定） | 19.3s | −5% | −4% | −3% |
| 11 最初の版 | rigid（playwright 2×2, e2e 2×2） | 16.9s | −13% | −12% | −6% |
| 11 最初の版 | 投入上限も探索（playwright 1×2, e2e 1×1、1.5C） | 14.1s | −9% | −8% | −8% |
| 11 最初の版 | 7 の rigid | 16.1s | −0% | +6% | +6% |
| 11 最初の版 | e2e 3×1 の rigid | 18.8s | −5% | −5% | −4% |
| 11 今の版 | rigid（playwright 1×3, e2e 1×2） | 14.7s | −5% | −3% | −3% |
| 11 今の版 | 投入上限も探索（playwright 1×2, e2e 1×2, go 3×1、1.5C） | 14.9s | −12% | −11% | −11% |
| 11 今の版 | 7 の rigid | 16.3s | −6% | +1% | +1% |
| 11 今の版 | e2e 3×1 の rigid | 19.6s | −9% | −9% | −8% |

sequential はどのベンチでも +2%、parallel は +6%、−0%、+1% で、進行率を入れても変わらない（0.1s 以内）。最初のモデル（workers）で計画した実行は、今のモデルの需要では別の batch が投入されるので、シミュレーションし直せない。表から外した。

- 計画した実行 12 個で、誤差の平均は −7% から −3% に、絶対値の平均は 7.0% から 4.6% になった
- k=4 の e2e が単独で最後に走る 7 の rigid は、−6% から +1% になった（最初の版のベンチだけ +6%）
- n で引くと、e2e の batch が 2 つ並ぶ rigid（最初の版のベンチ）は −12% から −6% に、playwright の batch が 2 つ並ぶ rigid（10 のベンチ）は −1% から +3% になった。ほかの計画は ±1 ポイントしか変わらない
- 今の版のベンチの rigid は 14.7s で、これまでの rigid（10 で 15.9s、最初の版で 16.9s）より速い。投入上限も探索した計画は 14.9s で、最初のモデル（workers）の計画（全部 k=1、13.9s、見積もり −7%）より遅い。探索した計画のクリティカルパスは e2e と並ぶ playwright で、シミュレーションの 9.2s に対して 10.3〜10.7s かかった（3 回は 13.9〜15.0s とばらつく）

**干渉の学習は、並んだ suite のワーカー数で変わる。** 楽観が残るのは、playwright と e2e が並ぶ計画。最初の版のベンチでは、干渉 c を学ばなかった。学習の 3 回では、playwright（k=2）が e2e（k=1）と生存期間の 43% だけ並び、遅れ ρ は 1.00〜1.04 だった（並んだ時間も batch 1 つ分に満たず、c = 1）。10 のベンチの学習では、playwright（k=4）が e2e（k=2〜3）と 84〜94% 並び、ρ は 1.22〜1.28。今の版のベンチでは、k=3 の playwright が 92% 並んで 1.19、k=2〜3 で 58〜76% 並んで 1.05（c = 1.13）。10 で学んだ c（1.28 と 1.08）を入れて最初の版のベンチをシミュレーションし直すと、上の n で引いた誤差は −6%、−8%、+6%、−4% から −5%、−3%、+6%、−2% になる。干渉は「T の batch が並んで走っていたか」だけでなく、両方のワーカー数で決まる。

### 5〜11 の限界

- w は suite ごとに 1 つで、batch の生存期間を通して一定とみなす。起動中と unit の実行中、重いページと軽いページの違いは表せない
- I/O の詰まりは機械全体の値なので、ほかのプロセスの I/O でもコールドと判定される。ディスクを本当に使う suite は、温かい値がある限り更新されない。タスクごとの遅延の計測（`delayacct_blkio_ticks`、`kernel.task_delayacct=1` が要る）を使えば batch ごとにできる
- コールド以外の理由で w を低く覚えても、同じ罠（過剰投入 → r が下がって学習しない → 直らない）にはまる。6 で学習を捨てる閾値を r < 0.25 に下げたので、罠は狭くなったが消えてはいない。学習の回数が少ないうちは k をコア数で頭打ちにする、といった安全装置はまだない
- unit の時間の伸び f(n) は、同じ suite の同時ワーカー数だけで決まるとみなす。ほかの suite のワーカーの影響（共有ブラウザの取り合いなど）は、CPU の分しか表さない。n は batch の生存期間で平均するので、batch の中で n が変わる（後から並んだ起動にだけ伸びが出る、など）ことは表せない（8）
- f は単独の観測（較正）から学ぶが、較正には sequential 約 4 回分かかる。較正していない n は混んだ実行から学び、最大 0.24 ずれる。f と基準の値を一緒に学ぶので、f の誤差は基準の値にも入る（8、9）
- 混んだ実行での、CPU 以外の遅れは、同じサービスを使う suite の組についてだけ基準の時間から分けて持つ（10）。サービスを共有しない suite の遅れ（k=4 で混んだ vitest の 1.06〜1.15 倍）は、今も基準の時間に入る。干渉は「T の batch が並んで走っていたか」だけで決まるとみなし、両方のワーカー数や、何を待っているか（ブラウザの中の何か）は表さない。同じ形の実行でも、e2e と並んだ playwright の遅れは 1.0〜1.5 倍とばらつく。学習の実行で playwright のワーカーが少ないと、干渉を学ばない（11 の最初の版のベンチ: k=2 の playwright で 1.00〜1.04 倍、c = 1）
- 自分のスレッドどうしの取り合い（単独での進行率）は、suite の同時ワーカー数 n だけで決まるとみなす（11）。単独で走った batch からしか学ばないので、較正をしない（単独で走らせない）と 1 のまま。混んだ実行でも同じ値を掛けるので、C/需要 の遅れと一部重なっているかもしれない（parallel の見積もりは 0.1s 以内しか変わらなかった）
- `s_alone` は単独で走った k での値。別の k で単独に走った batch（混んでいない rigid の実行など）も、同じ値として学ぶので混ざる。ベンチで単独に走って `s_alone` を教えるのは sequential だけなので、k は揃っている
- `s_alone` は suite ごとに 1 つ。単独の観測がないうちは、機械が過剰投入になっていなかった区間から学ぶ。混んだ実行ではその区間が少なくてばらつき、自分だけでコア数を超える batch（k=4 の go）では自分のバーストの区間が抜ける。6 の誤差の大部分はこれだった。判定を「ほかの batch が求めた分」に変えても、k ごとに持っても、学習の実行から学ぶ限り直らなかった。7 で、単独で走った batch（sequential）から学ぶようにした。単独で走らせない限り（混んだ実行しかしない CI）、ずれは残る。`s_alone` は単独で走った k での値で、k で変わるかは確かめていない
- スレッドを CPU で重み付けするのは経験則。「unit の仕事をするのは長く走るスレッド」という仮定が崩れる suite（仕事を短いタスクに分けて多数のスレッドに配る）では外れるかもしれない
- pytest は unit の開始時刻を出さないので、unit の時間を batch 全体の進行率で直す
- 学習は待ちの種類を区別するようになったが、プランナーのシミュレーションは今も、過剰投入した区間で全員を同じ割合で遅くする。I/O やブラウザを待つ batch を、実際より遅く見積もる
- 測定は Linux（`/proc`）だけ

### 12. 調査の提案の段 1〜4（2026-12-10）

[調査レポート](<reports/多言語テスト 依存グラフ solver 調査.md>) の 8 段のうち、既存の記録で確かめられる段 1〜4 を実装した。確かめるのに使ったのは、11 の 3 つのベンチ（interference、self-rate、self-rate-n）の記録だ。どのベンチも、計画した実行は 5 計画 × 3 回ある。最後に、新しい探索の計画をこの機械で走らせた。

**段 1: 汎用のタスクグラフと再生**（`src/graph.ts`、`src/replay.ts`）。グラフは次の 3 つを持つ。

- ノード: action、service、batch、setup、teardown
- 辺: finish-start、ready-start、contains、after、not-before
- 資源: 柔らかい CPU、数える pool、読み書きの mutex、token、colocate、要件と能力、予算、準備完了時刻と単価のある機械

このグラフのイベント駆動のシミュレータを作り、プランナーのシミュレーションはこのグラフを通すようにした。前のシミュレータとの差は 0 ms だった。確かめたのは、テストの乱択 300 例と、3 つのベンチで計画し直した全実行だ。1 回のシミュレーションは 0.062 ms（前は 0.042 ms）で、探索 1 回（1308 回の評価）は 182 ms かかる。

実行器は投入の判断を記録するようにした。記録するのは、いつ何を投入したか、何を待っていたか、何が待ちを解いたかだ。記録した計画は、その batch、順序、投入のコスト、上限のまま再生できる。これで最初のモデルの計画も、今のモデルで評価できるようになった（11 まではできなかった）。再生での開始の順は、記録とすべて同じだった（入れ替わった組は 0）。

| ベンチ | 計画した実行の再生の誤差（平均、絶対値の平均） | 最初のモデルの計画（実際 → 再生） |
|---|---|---|
| interference | +1%、2.2% | 14.1s → 14.5s（+3%） |
| self-rate | −4%、6.9% | 15.8s → 14.1s（−10%） |
| self-rate-n | −4%、4.8% | 13.9s → 13.7s（−1%） |

11 では、探索した計画（14.9s）が最初のモデルの計画（13.9s）より遅かった。原因は探索ではなく、モデルだった。再生すると、探索した計画は 13.2s（−11%）、最初のモデルの計画は 13.7s（−1%）と見積もられる。モデルが 2 つの計画の順位を取り違えていた。

**段 2: 診断**（`src/diagnose.ts`、`src/otlp.ts`）。投入の判断から、クリティカルチェーン、slack、実行ごとの Graham の証明書を出す。判断の記録がない実行は、時刻から判断を推定する。`trace.json` には、待ちの辺の flow と「critical chain」の行を足した。OTLP/JSON も出す。属性は `cicd.*`、`test.*`、`sched.*` で、待ちの辺は span link にして `edge.type` と `edge.wait_ns` を載せる。ランナーには `TRACEPARENT` を渡す。

出力は次のように確かめた。

- OTLP は公式の protobuf（ExportTraceServiceRequest）で読み込めた。span は 100、親のない span は 0、link は 3
- Perfetto の trace_processor で、flow 3 本とチェーン [vitest, playwright, e2e] が読めた

self-rate-n で、モデルの下界（面積で 12.3s）との gap は次のとおり。

| 戦略 | 下界との gap |
|---|---|
| parallel | 8〜16% |
| optimized | 7〜61% |
| sequential | 107〜120% |

optimized では、最後の batch が待っていた間に使われなかったコア時間が、中央値で 1.4〜1.6s あった。Graham の証明書は「実際の時間 ≤ 最後の batch の解放時刻 + ほかの CPU 時間 / C + 本体 + 尾」という不等式だ。sequential、parallel、学習と較正の実行では、いつも成り立った。optimized では、15 回中 5〜9 回しか成り立たなかった。

成り立たなかったのは rigid の計画だ。最後の batch（e2e か go）が 9〜16s 待つ間、機械は 73〜86% しか使われていなかった。投入の上限を計画した需要の和で数えるので、実際にはコアが空いていても待たせてしまう。最初のモデルの計画と、投入の上限を探索した計画では、待つ間の使用率は 97〜100% だった。

**段 3: 探索**（`src/search.ts`）。今の座標降下に、Perotin–Sun の割り当て規則を始点として足した（μ と α の組で 9 通り）。そのうえで、形の良い 3 つについて、順序を次の方法で探す。

- 残りの最長パスの優先度（upward rank）
- serial SGS と forward-backward improvement
- random keys（60 通り）
- 挿入の移動

いちばん良い計画は保持する。モデルの上でのメイクスパンは次のとおり。

| ベンチ | 投入の上限 | 前の探索 | 新しい探索 | 見つけた方法 |
|---|---|---:|---:|---|
| interference | rigid | 15.08s | 14.39s（−4.6%） | Perotin–Sun |
| interference | 探索 | 13.83s | 13.44s（−2.8%） | Perotin–Sun |
| self-rate | rigid | 15.14s | 15.14s | — |
| self-rate | 探索 | 12.96s | 12.96s | — |
| self-rate-n | rigid | 14.30s | 14.25s（−0.3%） | random keys |
| self-rate-n | 探索 | 13.24s | 12.88s（−2.7%） | Perotin–Sun |

改善は 0〜4.6% で、ほとんどが Perotin–Sun の始点から来た。順序の生成（rank、SGS-FBI、random keys、挿入）の効果は、ほぼ 0 だった。面積が支配するこの機械では、順序はほとんど効かない（調査の「どの貪欲法も最適に近い」のとおり）。改善の幅は、モデルの誤差（最大 −11%）より小さい。

**段 4: コストモデル**（`src/costmodel.ts`）。実行器の学習を関数（`learnFromRun`）に切り出した。これで、記録した実行から、ベンチの履歴を同じ順序と同じフラグで学び直せる。学び直した履歴は、保存した履歴と一致した（unit の時間の差の中央値は 0.0% で、f と c も同じ）。そのうえで、変種を同じ観測から学ばせ、計画した実行（3 ベンチ × 5 計画 × 3 回）を再生した。

| モデル | 誤差の平均 | 絶対値の平均 | 最悪 |
|---|---:|---:|---:|
| 学び直した履歴（今のモデル） | −3% | 4.5% | −11% |
| log 空間の EWMA（推定は exp(m + v/2)） | −3% | 4.5% | −11% |
| USL の f(n) | −3% | 4.4% | −11% |
| 干渉を相手のワーカー数で | −4% | 4.5% | −10% |
| 干渉を因子分解（ln ρ = a_S Σ b_T z_T） | −3% | 4.7% | −9% |
| 干渉なし | −1% | 5.3% | −11% |
| log + USL + 相手のワーカー数 | −4% | 4.6% | −10% |
| Monte Carlo の p50 | −3% | 4.4% | −10% |

どの変種も誤差を縮めなかった。log 空間と線形の EWMA の差は最大 0.5% だった。unit のばらつきが小さく、α = 0.5 で数回しか観測しないからだ。Monte Carlo では、unit、実行ごとの suite、起動のばらつきを対数正規分布で 200 回引いた。その [p10, p90] に入った実行は 45 回中 22 回で、期待の 80% に届かない。

残る誤差を batch ごとに分けた（`probes/residuals.ts`、300 batch）。

- 実際 ÷ 再生の時間の比は、混み具合（モデルの需要 ÷ コア数）によらず 1.00〜1.05 だった
- CPU 時間の比は 0.97〜1.00 だった

つまり、誤差は混雑の扱いからは来ていない。誤差は計画ごとにほぼ決まっている。同じ計画の 3 回の差は ±2% だが、計画の間では 0.94〜1.17 倍と開く。1 回の実行の全 batch の平均の比と、メイクスパンの誤差の相関は 0.83 だった。

いちばん大きいのは、e2e を複数の batch に分けたときだ。実際 ÷ 再生の比は中央値 1.14、平均 1.22（39 batch）で、1 つにまとめたときは 1.03 だった。f(n) は、単独の 1×k の較正（1 回の起動で k ワーカー）から学ぶ。k=1 の起動を m 個並べる m×1 の形では、伸び方が違う。

**実機のベンチ**（`node src/cli.ts bench-search --reps 5`、`results/bench-2026-12-10-search.*`）。履歴を事前分布に戻し、較正と学習の 3 回のあと、4 つの計画を交互に 5 回ずつ走らせた。この 4 つの実行は学習しないので、毎回同じ計画が走る。

| 計画 | 実際（中央値） | [最小, 最大] | 計画時の見積もり | 再生 |
|---|---:|---|---:|---:|
| 座標降下（今までの探索）: vitest 1x4, playwright 1x2, e2e 1x1, pytest 1x1, go 1x3; lpt, 1.5C | 14.0s | [13.8s, 14.2s] | 12.9s | 12.9s |
| 新しい探索: 形と上限は同じ、順序 [pytest, go, playwright, e2e, vitest] | 14.8s | [14.6s, 15.1s] | 12.9s | 12.9s |
| 最初のモデル: vitest 2x1, playwright 2x1, e2e 1x1, pytest 1x1, go 1x1; lpt, 2C | 14.3s | [14.0s, 14.7s] | 13.0s | 13.5s |
| parallel | 14.1s | [14.0s, 14.6s] | 14.1s | 14.1s |

調査の段 3 の確かめ方は「探索した計画が、最初のモデルの計画に負けなくなるか」だった。座標降下の計画は 14.0s で、最初のモデルの計画（14.3s）に勝った。ただし parallel（14.1s）との差は 1% しかない。

新しい探索は、座標降下と同じ形を選び、順序だけを変えた。モデルの上では同点（0.4% の差）だったが、実機では 0.8s（6%）遅かった。新しい順序は、vitest（k=4、3.8 コア）を最後に置く。上限 6 コアの中で、vitest は playwright の終わりを待つことになる。その playwright が、再生より 1.27 倍長くかかった（e2e と並んだときの干渉を過小に見積もっている）。そのため、vitest の開始は再生より 2.4s 遅れた。

今までの順序（長いものから、vitest が先頭）は、この誤差に強い。モデルの上で同点の候補から 1 つを選ぶと、モデルの誤差に有利な、つまり誤差に弱い計画を拾いやすい（optimizer's curse）。11 の self-rate-n でも同じことが起きていた。3.6% 良いと見積もった計画（13.2s）が、実際には 7% 遅かった（14.9s と 13.9s）。

そこで新しい探索は、座標降下の計画より 5% 以上良いときだけ、別の計画に替えるようにした（`margin`、既定 0.05、`--search-margin`）。5% は、段 4 で測ったモデルの誤差の絶対値の平均（4.5%）に合わせた値だ。4 つのベンチの履歴では、新しい探索の得はどれも 4.6% 以下だった。この既定だと、どの履歴でも座標降下の計画が残る。

このベンチの計画した実行も再生した（`results/costmodel-2026-12-10-search.md`）。誤差は平均 −9%（11 の 3 つのベンチは −3%）で、段 4 の変種はここでも誤差を縮めなかった。Monte Carlo の [p10, p90] に入った実行は 15 回中 4 回だった。

**わかったこと**

- 段 1 と 2 は、それだけで役に立った。11 の宿題だった「探索した計画が、最初のモデルの計画より遅い理由」は、記録の再生で答えが出た。原因はモデルの順位の取り違えで、探索ではなかった。rigid の計画が遅いのは、上限を計画の需要で数えて、空いたコアを待たせるからだと、Graham の証明書で分かった
- 段 3 の探索の得（モデルの上で 0〜4.6%）は、モデルの誤差より小さい。実機では、新しい探索の計画は遅くなった。調査の結論「スケジューラの価値は、良い計画を探すことから、計画を評価するモデルを正しくすることへ移っている」が、この機械で確かめられた。探索はモデルの誤差の中で計画を替えない方が安全で、既定はそうした
- 段 4 の変種（log 空間、USL、ワーカー数による干渉、因子分解）は、どれも誤差の原因に当たっていなかった。残る誤差は、ばらつきでも混雑でもない。計画の形と順序で決まるずれで、e2e を分けた形と、playwright と e2e が並ぶ時間の長さによる
- 次の一歩は、モデルの側にある。
  - 起動の数と形（m×k）ごとの伸びを学ぶ
  - 干渉を、並んで走る時間の長さとワーカー数の両方で表す
  - 投入の上限を、測った使用率で数える（rigid の待ち）
  - 見積もりを超えた batch に合わせて、残りの計画を直す（予測超過のオンライン補正。段 4 のうち、まだしていない部分）

**12 の限界**

- after と not-before の辺は、検査（`validate`）をするだけで、プランナーはこれらの辺を作らない。pool、mutex、token、複数台、予算はグラフとシミュレータにある。ただし今の構成（1 台、資源なし）では使わず、テストでだけ確かめた
- 予測超過のオンライン補正（段 4 の一部）はしていない
- OTLP は送らずに、ファイルに書く。ランナーが `TRACEPARENT` を読むかはランナー次第で、今の fixture では読まない。環境変数で伝える仕様の状態は、出典によって食い違う（調査を参照）
- pytest は unit の開始時刻を出さない。そのため unit の span は、順に並べた近似にした（`sched.time_approximate`）
- Monte Carlo は、unit、suite、起動のばらつきを独立とみなす。計画ごとに決まるずれは表さないので、[p10, p90] は狭すぎる
- 実機で比べた計画の組は 1 つ（4 計画 × 5 回）だけだ。margin の 5% は 2 つの事例とモデルの誤差から決めた値で、ほかの機械や構成では確かめていない
- 段 5〜8（LP の下界、較正の実験計画、複数台、CP-SAT）はしていない

### 13. 結果を言語から外す: reporter、汎用のアダプター、カバレッジの重なり（2026-12-10）

ここまで、ランナーの結果は unit ごとの時間と成否として読むだけだった。読むのは adapters.ts の各ランナー向けのコードだ。
ここでは、テストケースの結果とカバレッジを 1 つのモデルにまとめた。どのランナーの出力でも、1 つのランナーで並べて読み、書き出し、比べられる。

**テストケースのモデルと形式**（`src/results.ts`、`src/reporters.ts`）。
ケースは suite、file（スケジューラが動かす unit）、名前の列（describe、サブテスト、`t.Run`）、4 つの状態（passed / failed / skipped / todo）、時間、失敗の内容で表す。

| 方向 | 形式 |
|---|---|
| 読む（ストリームで） | TAP 13/14（サブテスト、YAML の診断、SKIP / TODO、Bail out!）、go test2json |
| 読む（終わってから） | JUnit / xUnit XML、CTRF、vitest JSON、Playwright JSON、e2e JSON |
| 書く | TAP 14、JUnit XML、CTRF、dot（`. F s *`）、list |

ストリームの形式では、YAML のブロックが閉じた時点でケースを出す。
そのため reporter は、ランナーがまだ動いている間に表示できる（`test/command.test.ts`: 最初の unit のケースは batch の終わりの 400ms 以上前に届く）。
TAP の親テストは、子の後に名前と場所が来る。そのため、最上位のテストが閉じるまでケースを持っておく。

実際の出力を読んで分かった形式の違いは次のとおり。`test/data/results/` に、実際の出力を、パスを `/repo` に置き換えて置いた。

| ランナー | 違い | どう読むか |
|---|---|---|
| node:test の TAP | `location` は失敗と suite にしか付かない。通ったケースがどのファイルのものか分からない | 最上位のテストが閉じたら、いちばん近い場所を付ける。全部のケースに場所を付ける reporter（`src/node-test-reporter.mjs`）も書いた |
| node:test の JUnit | file がなく、classname は `test` | file なしで読む |
| Playwright の JUnit | パスが testDir からの相対 | unit の末尾と合わせる |
| vitest / Playwright の JUnit | describe の列を name に ` > ` / ` › ` でつないで入れる | classname がパスのときだけ分ける |
| pytest の xunit2 | file がなく、classname はモジュール（`tests.test_mod01`） | ドットをスラッシュにし、拡張子を除いた unit と合わせる |
| go test2json | サブテストを持つ親も 1 件として出す | 子が失敗したなら親は group にし、親だけが失敗したときだけケースにする |

**どのランナーでも使えるアダプター**（`adapter: "command"`）。
ランナーの扱いを、すべてデータで書く。書くのは、コマンドのテンプレート、unit の見つけ方（glob、またはコマンドの出力）、結果の形式とその置き場所（stdout かファイル）だ。
`{units}`、`{workers}`、`{out}`（batch のディレクトリ）、`{root}` を展開する。
ケースは file で unit に結び付け、unit の時間はそのケースの時間の和にする。

```json
{
  "name": "node-test", "adapter": "command", "cwd": "fixtures/shop", "defaultWorkers": 2,
  "command": {
    "run": ["node", "--test", "--test-reporter={root}/src/node-test-reporter.mjs", "--test-concurrency={workers}", "{units}"],
    "discover": { "glob": "unit/*.test.mjs" },
    "format": "tap",
    "env": { "NODE_V8_COVERAGE": "{out}/coverage" }
  },
  "coverage": { "format": "v8", "path": "coverage", "include": ["src/**", "app.mjs"], "role": "unit" }
}
```

`pts.generic.json` では、node:test、Playwright、vitest、pytest、go をすべてこのアダプターだけで動かす。
5 つのランナー、120 件を、計画どおり並べて流れた。
vitest、pytest、go を単独で走らせ、専用のアダプターと比べた（`results/adapters-2026-12-10.md`）。unit の時間の和の比は 1.01、1.03、0.99、unit ごとの中央値は 1.00〜1.01 だった。
ケースの時間の和には、ファイルの読み込みなど、テストの外で使う時間が入らない。
この fixture ではその分は小さく、入らない分もオーバーヘッドのフィット（`a + b·units`）が引き取る。

CLI には次を足した。

- `run --reporter dot --reporter junit=out.xml`: どの suite のケースも、来たそばから書く。reporter が stdout に書くときは、計画とガントチャートを stderr に出す
- `report unit=tap:a.tap e2e=junit:b.xml`: 複数のランナーの結果を 1 つの報告にまとめる
- `exec --format tap -- <コマンド>`: スケジューラを通さず、任意のテストコマンドの出力を読みながら報告する

**カバレッジ**（`src/coverage.ts`、`node src/cli.ts coverage`）。
各テストが実行したコードを、ソースファイルの行と（V8 では）文字の範囲にそろえ、テストどうし、suite どうしで比べる。

- 読む形式:
  - V8（`NODE_V8_COVERAGE` のディレクトリと、Chromium の `page.coverage`）
  - LCOV（c8、nyc、coverage.py の `coverage lcov`、`node --test-reporter=lcov`）
  - go の `-coverprofile`
  - istanbul の `coverage-final.json`
- テストの単位:
  - node:test は、テストファイルごとに別のプロセスで動く。プロセスごとのカバレッジを、その中にあるテストファイル（unit）に結び付ける
  - Playwright は、fixture（`fixtures/shop/e2e/cov.ts`）がテストごとに書く
  - HTTP の URL は、配信しているディレクトリ（`webRoot`）でファイルに戻す
- 行の判定:
  - 行のコード全体を含む、いちばん内側の V8 の範囲が実行されたら、その行は実行されたとする。`if (x) {` は、開いたブロックが実行されなくても、if が評価されれば実行されたことになる
  - 関数を宣言する行は、その関数が呼ばれたときに実行されたとする
  - 空行、コメント、括弧だけの行、import は数えない
  - node 自身の LCOV（`--experimental-test-coverage`）と比べた。コード行の実行・未実行は全部一致した。node は空行や括弧も数えるので、node では 105 行中 103 行、こちらでは 63 行中 62 行になる
- 行より細かい比較: 行では `if (!c) return { error }` の return に入ったかどうかが分からない。そこで V8 では、実行された文字の範囲も持つ。集合被覆と冗長の判定は、全部のカバレッジに範囲があるファイルでは範囲の切れ目で分けた断片で、それ以外のファイルでは行で行う
- 書き出し: `coverage.json`、全部を合わせた LCOV（`coverage.lcov`）、suite ごとの LCOV。genhtml やカバレッジのサービスに渡せる

`fixtures/shop` は、小さな買い物かごのページだ。
`src/` のモジュールを、ページ（`app.mjs`）と node:test のユニットテストの両方が読み込む。
Playwright のテストは、共有ブラウザの Chromium でページを操作する。
ユニットテストは 6 ファイルで 11ms、e2e は 5 件で 1.5s だった（`results/coverage-2026-12-10-shop.txt`）。

| ファイル | コード行 | node:test | Playwright |
|---|---:|---:|---:|
| app.mjs（ページの配線） | 30 | 0 | 30 |
| src/address.mjs（ページが使わない） | 9 | 9 | 0 |
| src/cart.mjs | 24 | 24 | 18 |
| src/coupon.mjs | 15 | 14 | 11 |
| src/format.mjs | 5 | 5 | 5 |
| src/price.mjs | 10 | 10 | 10 |

node:test の行の 71% を Playwright も実行し、Playwright の行の 59% を node:test も実行した。どのテストも実行しない行は coupon.mjs:14（最低金額に届かないクーポン）だった。
判断に使えるのは次の 4 つだ。

| 問い | 答え（shop） | 読み方 |
|---|---|---|
| e2e が全行を実行するユニットテスト | format.test、price.test、smoke.test | 行では 3 つとも e2e に含まれる。ただし文字の範囲では、format.test だけが `? '-'`（負の金額）を、price.test だけが `throw new RangeError(...)` を実行していた。行の包含だけで消すと分岐を失う。消してよいのは smoke.test だけ（ほかのユニットテストとも重なる）。ユニットテストは 2ms なので、消しても時間はほぼ減らない |
| ユニットテストが実行しないロジックに届く e2e | coupon.spec の「unknown coupon」が `return { total, error: 'unknown code' }` に届く | このロジックはユニットテストに寄せる。書けば、この e2e はページの配線の確認だけにできる |
| 1 件ずつ見て、何も足さない e2e | cart.spec の「empty cart」、checkout.spec、coupon.spec の「lowers the total」 | 3 件とも、ほかの e2e とユニットテストが実行するコードしか実行しない |
| コード全体を残す、時間の最も小さいテストの集合 | ユニットテストを全部残すと、e2e 5 件のうち 3 件（840ms、e2e の 56%）を外せる。e2e を全部残すと、外せるのは smoke.test（2ms）だけ | 集合被覆は貪欲法で解く（コスト ÷ 新しく覆う断片が最小のものから選ぶ。最適の H(n) 倍以内）。上の行は 1 件ずつ見たもので、この行は同時に外せる組だ |

まとめると、この例で効くのは、ユニットテストを消すことではなく、e2e をユニットテストに寄せることだ。
e2e が実行するロジックのほとんどは、すでにユニットテストが実行している。
e2e が新しく通るのは、ページの配線（app.mjs）と、ユニットテストのない分岐（unknown code）だけだった。

限界:

- カバレッジは、どのコードが実行されたかを表すだけで、何を確かめたかは表さない。同じ行を実行するテストでも、その行を assert しているのは 1 つだけかもしれない。出すのは候補とその時間で、消すかどうかは人が決める
- node:test のカバレッジはプロセスごと、つまりファイルごとだ。ファイルの中の 1 件ずつには分けられない。ケースの時間はテストの本体だけで、プロセスの起動は入らない（この例では、6 ファイルの batch は 0.5s かかったが、ケースの和は 11ms）。それでも e2e とは 2 桁違うので、この例の判断は変わらない
- Playwright のカバレッジは Chromium だけで、ページ側のコードしか見ない。サーバー側のコードを見るには、サービスのプロセスに `NODE_V8_COVERAGE` を渡す必要がある（していない）
- LCOV、go、istanbul の読み込みは、小さな見本でしか確かめていない（Python と Go の fixture でカバレッジは取っていない）。行より細かい比較は V8 だけだ
- 変わった行に触れるテストだけを流す使い方（test impact analysis）は 14 で試した。失敗を早く見つける順に流す使い方は試していない

### 14. 変わった行に触れるテストだけを流す（2026-12-10）

13 のカバレッジを、プランナーの入力にした。
テストごとに何を実行したかを覚えておき、前回からの変更がそれに触れるテストだけを流す（test impact analysis）。
仕組みは `src/affected.ts` にある。

**記録**: カバレッジのある suite を流すたびに、テストごとの記録を `.pts/<構成>/coverage-map.json` に残す。
記録するのは、実行した行と V8 の文字の範囲、それと各ファイルのその時の中身（スナップショット）だ。
node:test はファイルごと、Playwright はテスト 1 件ごとに記録する。
選んだテストだけを流した実行では、流したテストの記録だけを置き換える。
unit を全部流した実行では、もうないテストの記録も消す。

**判定**: テストごとに、記録したスナップショットと今のファイルを、行の diff（Myers）で比べる。
テストは自分が走ったときの中身と比べるので、何回前の実行の記録でも同じように判定できる。

| 変更 | 流すもの |
|---|---|
| テストが実行した行が変わる、消える | そのテスト |
| 行数の同じ書き換えで、V8 の文字の範囲がある | 変わった文字をそのテストが実行していたときだけ（`? '-'` を実行したのは format.test だけ） |
| コードのなかった所にコードが入る（行の挿入、コメントをコードに） | 上下の最も近いコード行を実行したテスト |
| import、re-export の文（V8 はコードに数えないが、読み込むものが変わる） | そのファイルを読み込んだテスト全部 |
| テストファイルが変わる、新しいテストファイル | そのファイル全体 |
| 前回失敗したテスト | もう一度 |
| suite の `coverage.inputs` のうち、どのテストのカバレッジにも出てこないファイル（HTML、設定、フィクスチャ） | suite 全体 |
| コメント、空行だけ | 何も流さない |

**実行**: 選んだテストを unit の `tests` にして、プランナーに渡す。
unit の見積もりは、選んだテストの前回の時間を unit 全体の時間で割った比で縮める。
batch の unit が全部テストを持つときは、command アダプターが `{grep}` を名前の正規表現にする（Playwright の `--grep`）。
一部のテストだけを流した unit の時間は、unit の時間ではないので学習しない。

```bash
node src/cli.ts affected --config pts.generic.json
node src/cli.ts run --config pts.generic.json --affected
```

**評価**: `probes/affected-mutants.ts` で、fixtures/shop に変異を 1 つずつ入れた。
変異は 21 個で、ロジック、ページ（app.mjs）、HTML、import、コメントだけのものを含む。
変異ごとに、全部を流す実行と、選んだテストだけを流す実行を、どちらも記録せずに比べた。
見るのは 2 つだ。全部を流して失敗するテストが、すべて選ばれているか。選んだ実行が、同じテストで失敗するか。
記録は 11 件（node:test 6 ファイル、Playwright 5 件）で、記録した時間の和は 1.2s、きれいな状態で全部を流すと 1.8s だった。
表の経過と CPU は、全部を流した実行から選んだ実行への変化だ。CPU は batch のプロセスと、サービスの取り分の和。詳しい表と選んだ理由は `results/affected-mutants-2026-12-10.md` にある。

| 変異 | 選んだ（11 件中） | 全部を流して失敗 | 見落とし | 経過 | CPU |
|---|---:|---:|---:|---:|---:|
| price: 数量を見ない | 7 | 3 | 0 | 6.7s → 6.7s | 3.1s → 2.9s |
| price: 税を切り上げる | 8 | 1 | 0 | 1.9s → 1.9s | 3.0s → 2.9s |
| price: 送料無料を 5000 超から | 8 | 1 | 0 | 1.9s → 1.8s | 3.1s → 2.8s |
| price: 負の税率を通す | 1 | 1 | 0 | 1.9s → 0.1s | 2.9s → 0.1s |
| price: tax に 1 行足す | 8 | 1 | 0 | 1.9s → 1.9s | 2.9s → 2.8s |
| price: コメントだけ | 0 | 0 | 0 | 1.8s → 0.0s | 2.8s → 0.0s |
| coupon: 不明なコードの文言 | 1 | 1 | 0 | 6.8s → 6.4s | 3.0s → 1.3s |
| coupon: 最低金額の文言（どのテストも実行しない行） | 0 | 0 | 0 | 2.2s → 0.0s | 3.5s → 0.0s |
| coupon: HALF を 40% に（定数） | 8 | 1 | 0 | 2.1s → 2.2s | 3.3s → 3.4s |
| coupon: 定額引きで負になる | 1 | 1 | 0 | 2.0s → 0.1s | 3.0s → 0.1s |
| format: 負の符号を落とす | 1 | 1 | 0 | 1.7s → 0.1s | 2.7s → 0.1s |
| format: 1 items と書く | 5 | 2 | 0 | 6.5s → 6.6s | 3.4s → 3.1s |
| cart: import の名前を入れ替える | 7 | 1 | 0 | 2.1s → 2.1s | 3.4s → 3.1s |
| cart: add が数量を置き換える | 2 | 2 | 0 | 7.0s → 6.6s | 3.6s → 1.4s |
| cart: ない商品の setQty を無視 | 1 | 1 | 0 | 2.0s → 0.1s | 3.2s → 0.1s |
| cart: count が行数を数える | 6 | 2 | 0 | 6.8s → 6.8s | 3.3s → 3.2s |
| address: メールを小文字にしない | 6（e2e は suite 全体） | 1 | 0 | 2.1s → 2.0s | 3.2s → 3.0s |
| ページ: 空のかごの文言 | 5 | 2 | 0 | 7.3s → 7.2s | 3.9s → 3.6s |
| ページ: クーポンのエラーを出さない | 5 | 1 | 0 | 6.8s → 6.8s | 2.9s → 2.7s |
| ページ: ないモジュールを import | 5 | 5 | 0 | 17.5s → 17.8s | 4.5s → 4.7s |
| HTML: ボタンの文言 | 5（e2e は suite 全体） | 3 | 0 | 62.0s → 62.0s | 5.1s → 4.9s |

結果:

- **21 個のどれでも、見落としは 0 だった**。選んだテストだけの実行は、全部を流した実行と同じテストで失敗した。何も壊さない 2 個（コメントだけ、どのテストも実行しない行）では、何も選ばなかった
- 選んだのは延べ 231 件中 90 件（39%）、そのうち失敗したのは 31 件だった。カバレッジは実行したことしか表さないので、選択は上限になる。`税を切り上げる` では、tax を実行する 8 件を選んだが、失敗したのは price.test だけだった。ほかの 7 件の金額では、切り上げても値が変わらない
- **時間が減るのは、e2e が丸ごと外れるときだ**。e2e を選ばなかった 6 個では、経過は 1.7〜2.2s から 0.0〜0.1s になった。e2e を 1 件でも選ぶと、ブラウザ、ページのサーバー、Playwright の起動が残るので、経過はほとんど変わらない。e2e の一部だけを選ぶと、`--grep` で残りを外せるので CPU は減る（`不明なコードの文言` で 3.0s から 1.3s）。21 個の和は、経過が 150.8s から 139.2s（−8%）、CPU が 69.7s から 46.1s（−34%）
- 失敗した e2e の時間は、Playwright の待ち（expect の 5s、テストの 30s）で決まる。選んでも短くならない。HTML の変異では 3 件、ないモジュールの変異では 5 件の e2e が、待ってから落ちた
- 行より細かい判定（V8 の文字の範囲）が効いた。`負の税率を通す` は、price.mjs の 10 行目（`if (rate < 0) throw ...`）を実行する 8 件のうち、throw まで実行した price.test だけを選んだ。`負の符号を落とす` も、`? '-'` を実行した format.test だけを選んだ（e2e も同じ行を実行するが、負の金額は通らない）。行だけで判定すると、e2e を含む 8 件と 6 件を選ぶ
- import の規則は、この評価で足した。V8 は import の行をコードに数えないので、最初の規則では `ないモジュールを import` で何も選ばず、壊れた e2e 5 件を全部見落とすところだった。いまは、そのファイルを読み込んだテストを全部選ぶ
- `メールを小文字にしない` では、ページが読み込まない address.mjs でも、e2e が suite ごと流れた。shop-e2e の inputs に `src/**` を入れたので、どの e2e のカバレッジにも出ないファイルの変更として扱われる

限界:

- カバレッジは、どのコードを実行したかしか表さない。変更で新しく実行されるコードは、それを選ぶ条件の行（実行した行）で拾う。時刻、乱数、外のサービス、リフレクションで変わるものは拾えない
- 実行せずに読むファイル（HTML、JSON、設定）は、inputs の規則で suite 全体を流す。inputs を広く書くと、余分に流す。shop-e2e は inputs に `src/**` を入れたので、ページが読み込まない address.mjs を変えても e2e が全部流れた。読み込むモジュールが増えれば、増やした側の import の行で拾える。なので、ページのコードを inputs から外しても選択は安全なままのはずだ。それでも、JS を fetch してデータとして読むページでは崩れる。どちらにするかは構成で決める
- モジュールを読み込んだときに実行される行（`CODES` の定数）は、読み込んだテスト全部が実行したことになる。データの変更は、そのデータを使うテストに絞れない
- 選んだテストは、変更を実行しただけで、確かめているとは限らない（21 個の変異で、選んだのは延べ 90 件、失敗したのは 31 件）
- node:test のカバレッジはファイルごとなので、ファイルの中の 1 件ずつには絞れない
- 1 つの batch に、一部だけを流す unit と全部を流す unit が混ざると、grep を付けずに全部を流す。安全側だが、見積もりはその分ずれる
- 前回失敗したテストは、直っていても、次に通るまで毎回流れる
- inputs の在庫（どのファイルがどの中身だったか）は、suite を全部流した実行でしか更新しない

### 15. 失敗しやすい行に触れるテストを先に流す（2026-12-10）

14 の選択に、テストごとの「どれくらい失敗しそうか」を付けた。
プランナーは、それを使って、失敗が分かるまでの時間を短くする順に流す（fail-first）。
仕組みは `src/risk.ts`（履歴と見積もり）と `src/planner.ts`（順序）にある。

**履歴**: カバレッジのある suite を流すたびに、流したテストごとに 1 件の観測を残す。
観測は、テストが流れた理由と、失敗したかどうかだ。
理由は、変わった行を実行した（line）、テストファイルが変わった（unit）、前回失敗した（again）、どのカバレッジにも出ない入力が変わった（input）、何も触れていない（idle）の 5 つ。
理由は、実行の前の coverage-map で選択をやり直して決める。
line の観測は、3 つの粒度で数える。(変わった行, テスト)、(ファイル, テスト)、テストだ。
行は、テストが実行したときの行の中身（前後の空白を除く）で覚える。
履歴は `coverage-map.json` の `history` に入る。

**見積もり**: 狭い粒度から順に、1 つ広い粒度の値を事前分布にして、ベータ分布で平らにする。

```
p(理由)            = (f + A·事前)        / (n + A)    事前: line 0.3, unit 0.3, again 0.5, input 0.2, idle 0.01
p(テスト)          = (f + A·p(理由))     / (n + A)
p(ファイル, テスト) = (f + A·p(テスト))    / (n + A)
p(行, テスト)      = (f + A·p(ファイル, テスト)) / (n + A)    A = 2
```

1 件のテストが変わった行をいくつも実行したときは、いちばん大きいものを取る。
何も触れていないのに落ちるテスト（不安定なテスト、カバレッジに見えない理由で壊れたテスト）は、自分の idle の率を持つ。これは下限として効く。
数は、同じキーを観測するたびに 0.9 倍に減らす。壊れなくなった行は、だんだん冷める。

**行が変わっても履歴を残す**: 行を中身で覚えると、変更をコミットした時点で、その行のキーが変わってしまう。
そこで、実行を記録するときに、テストが前に走ったときの中身と今の中身を diff する。
変わった行の履歴を、同じ hunk の中で最も似た新しい行（文字の bigram の Dice 係数が 0.5 以上）に引き継ぐ。
コメントと空行は、引き継ぎ先にしない。

**順序**: 目的は、判定までの時間の期待値だ。判定は、どれかが落ちればその時点、何も落ちなければ全部が終わった時点に出る。

```
E[V] = Σ_i t_i p_i Π_{j<i} (1 − p_j) + T Π_j (1 − p_j)
```

t_i は unit の結果が分かる時刻。結果を流すランナーなら unit が終わったとき、そうでなければ batch が終わったときだ。
ワーカーが 1 つなら、p/t の大きい順に流すのが最適になる（Simon–Kadane の探索の規則。patterns の O1）。
プランナーでは、次の 3 つを使う。

- batch の中: 危ない unit（p ≥ 0.05）を p/t の順に先に置き、残りは長い順に置く
- probe: suite の中で最も危ない j 個（j = 1〜4、危ないもの全部）を、別の小さな batch にして前に出す形を、探索の候補に足す。Playwright は自分でファイルを名前順に並べるので、引数の順では先に流せない。先に流すには batch を分けるしかない
- 待ち行列: batch を P(落ちる) / 時間 の順にする優先度（risk）を足す

optimized は、E[V] が小さい計画を選ぶ。同じなら、メイクスパン、コア時間の順で比べる。
`--order fail-first` で使う。`--affected` のときは既定で fail-first になる。
`--affected` なしでも、全部の unit に、今の変更から見た危なさを付けて流す。
実行の最後に、最初の失敗が分かった時刻と、計画の E[V] を出す。

```bash
node src/cli.ts run --config pts.generic.json --affected                   # fail-first
node src/cli.ts run --config pts.generic.json --affected --order makespan  # 終わりを早くする（14 まで）
```

**e2e の結果を流す**: 14 までの pts.generic の shop-e2e は、Playwright の JUnit を、実行が終わってから読んでいた。
これでは、e2e の失敗は batch が終わるまで分からない。
`src/playwright-tap-reporter.mjs` は、テストが終わるたびに TAP 14 を書く Playwright の reporter だ。
ワーカーをまたいでテストはどの順でも終わるので、各テストを、describe を subtest にした 1 つのブロックとして書く。
再試行するテストの失敗は書かず、最後の試行だけを書く。
shop-e2e はこれを使うようにした。e2e の失敗も、そのテストが終わった時点で分かる。

**評価**: `probes/fail-first-mutants.ts` で、14 の 21 個の変異に、同じ行への別の編集を足した。
足したのは 2 種類だ。同じ振る舞いを別の書き方にしたもの（`it.qty * it.price`、`"-"`、`||` など、どのテストも落ちない）と、別のバグだ。
まず、きれいな状態で全部を流して coverage-map を記録する。
次に、変異ごとに全部を流して（記録しない）、どのテストが落ちるかを正解として取る。
評価する変異ごとに、ほかの変異の選択と正解から履歴を作る。作り方は 2 つだ。ほかの変異を全部使う（leave-one-out）。ランダムな順に 1 つずつ流し、それより前の変異だけを使う（stream、200 通りの順の平均）。
そのうえで、選んだテストを 1 つのワーカーで順に流したとして、最初に落ちるテストが終わるまでの時間を、選んだテストの時間の和に対する割合で比べた。時間は記録した値で、node:test は 1 ファイル 1〜2ms、e2e は 1 件 220〜350ms だった。起動の固定費は入れていない。
順序は 8 つ比べた。名前順、長い順、短い順、理由の率だけ（kind。p が一定なので、p/t は短い順と同じ）、テストまで（test）、ファイルまで（file）、行まで（line、既定）、正解を知っている順（oracle）だ。
順序が効くのは、選んだテストに、落ちるものと通るものが混ざる変異だけだ。表はその変異の平均で、小さいほどよい。詳しい表は `results/fail-first-mutants-2026-12-10.md` にある。

最初の 37 個（`results/fail-first-mutants-2026-12-10-first37.md`）では、行の履歴は何も足さなかった。

| 順序 | 選んだテスト全部（15 個）、leave-one-out | stream |
|---|---:|---:|
| 名前順 | 0.101 | 0.101 |
| 長い順 | 0.630 | 0.630 |
| 短い順 = kind | 0.052 | 0.052 |
| test | 0.139 | 0.099 |
| file | 0.079 | 0.085 |
| line | 0.079 | 0.085 |
| oracle | 0.032 | 0.032 |

ロジックの変異は、ほとんどがユニットテストで落ちる。ユニットテストは短いので、短い順に流すだけで最初に当たる。
履歴で順序が変わるのは、e2e だけが実行する行（app.mjs）だった。
ところが、その行には、壊す編集が 1 つと無害な編集が 1 つしかなかった。同じ行で同じテストが落ちた記録がないので、行の粒度はファイルの粒度と同じ値になった。
そこで、app.mjs の 2 行に 2 つ目のバグを足し、もう 2 行に、バグ 2 つと無害な編集 1 つを足した（計 44 個）。
**これは最初の結果を見てから足した変異だ**。行の履歴が効く場面を作ったことになるので、上の表と並べて読む必要がある。

| 順序 | 選んだテスト全部（21 個）、leave-one-out | stream | e2e だけ（15 個）、leave-one-out | stream |
|---|---:|---:|---:|---:|
| 名前順 | 0.248 | 0.248 | 0.573 | 0.573 |
| 長い順 | 0.647 | 0.647 | 0.506 | 0.506 |
| 短い順 = kind | 0.184 | 0.184 | 0.530 | 0.530 |
| test | 0.260 | 0.226 | 0.522 | 0.504 |
| file | 0.276 | 0.254 | 0.550 | 0.545 |
| **line** | **0.098** | 0.179 | **0.300** | **0.444** |
| oracle | 0.079 | 0.079 | 0.205 | 0.205 |

「e2e だけ」は、e2e のテストだけを並べたときの値だ。e2e のランナーは、ユニットテストとは別に、並んで走る。対象は、e2e のテストが落ち、選んだほかの e2e のテストが通る変異。

実際の実行でも比べた。落ちるテストのある 28 個の変異で、leave-one-out の履歴を coverage-map に入れた。そのうえで `--affected` を、`--order makespan` と `--order fail-first` で 2 回ずつ流した（optimized。学習も記録もしない）。変異ごとの表は `results/fail-first-mutants-2026-12-10.md`（4 コア）と `results/fail-first-mutants-2026-12-10-cores1.md`（1 コア）にある。

| 計画のコア数 | 変異 | 最初の失敗が分かった時刻の和（makespan → fail-first） | 終わりの和 |
|---|---:|---:|---:|
| 4 | 28 | 101.4s → 101.3s | 165.0s → 165.0s |
| 1（順序が効きうる変異だけ） | 21 | 87.8s → 87.7s | 242.1s → 242.1s |

結果:

- **行の履歴が効くのは、同じ行が前にも同じテストを壊したときだ**。44 個の leave-one-out では、line は短い順の 0.184 を 0.098 にした（oracle は 0.079）。e2e だけでは 0.530 を 0.300 にした（oracle 0.205）。たとえば `ページ: クーポンのエラーを出さない` では、同じ行の別の変異（エラーを大文字にする）が coupon.spec の「不明なコード」を壊した記録があるので、5 件の e2e のうちそれを最初に置いた（0.33 → 0.17）。test と file は、それを最後に置いた（1.00）。ほかの変異では、app.mjs を変えると cart.spec の「商品を消す」と checkout.spec が 4 回ずつ落ち、coupon.spec の「不明なコード」は 2 回だった。ファイルの粒度は、それをそのまま覚える
- **粗い粒度の履歴は、短い順より悪いことが多い**。選んだテスト全部では、test も file も、どちらの変異の組でも短い順に負けた。e2e だけでは、test は短い順とほぼ同じ（0.522 と 0.530）、file は悪かった（0.550）。「どのテストがよく落ちるか」「このファイルを変えるとどのテストが落ちるか」は、ファイルの中のどこを変えたかを見ない。今回の変更とは別のテストを前に出してしまう
- stream（それより前の変異しか知らない）では、差は小さくなった。全部では 0.184 が 0.179、e2e だけでは 0.530 が 0.444 だ。行の履歴は、その行が 1 度壊れてから効き始める。最初の 1 回は、ファイルの粒度に落ちる
- **実際の実行では、どちらの順でも同じだった**。4 コアでは、node:test の 6 ファイルも、e2e の 3 ファイルも、全部が同時に始まる。順序を変える余地がない。プランナーは probe も選ばなかった。1 コアでも同じだった。Playwright はファイルを名前順に流すので、引数の順を変えても、coupon.spec は cart.spec と checkout.spec の後に流れる。前に出すには probe の batch が要るが、Playwright の起動が 1 回増える（e2e を含む実行は、e2e 1 件が 0.2〜0.4s でも 1.7〜2.2s かかる。14）。前に回して稼げるのは、通る e2e 数件の時間（1s 前後）だけだ。プランナーの見積もりでも、probe は E[V] を縮めなかった。node:test は、どの順でも最初の失敗が 0.25s 前後だった（プロセスの起動。記録したテストの時間は 1 ファイル 1〜2ms）
- 計画の E[V] は、最初の失敗の実際の時刻より、ずっと早かった。e2e だけが落ちる変異で、4 コアの計画は 2.3s と見積もったが、実際は 6〜7s だった。落ちる e2e は、expect の待ち（5s）が切れるまで終わらない。見積もりは通るときの時間を使っている
- e2e の結果を流すようにしたので、e2e の失敗は、そのテストが終わった時点で分かる。`ないモジュールを import`（e2e 5 件が全部落ちる）では、最初の失敗が 6.4s、終わりが 12.2s だった。終わってから JUnit を読む構成では、失敗が分かるのは終わりの時点になる

限界:

- 評価の変異は、自分で作った。同じ行への編集の族を作ると、行の履歴に有利になる。最初の 37 個では行の履歴は何も足さず、族を足してから効いた。本物のリポジトリで、同じ行がどれくらいの頻度で、同じテストを壊すかは測っていない
- 正解は決まっている（同じ変異は毎回同じテストを落とす）。不安定なテストは入っていない
- 時間の見積もりは、落ちるテストも通るときの時間で数える。落ちる e2e は待ちが切れるまでかかるので、E[V] は楽観的になる
- 危なさは独立だと仮定している。同じ変更で落ちるテストは、実際には一緒に落ちる
- Playwright はファイルを名前順に並べる。テストを前に出すには、batch を分けるしかなく、起動が 1 回増える
- 行は中身で覚える。同じ中身の行（`}`、`return sum;`）は、同じファイルの中で履歴を共有する。行の引き継ぎは、似ている行への対応付けなので、書き換えが大きいと切れる
- 履歴は、記録する実行（`--no-record` なし）からしか学ばない。選ばずに外したテストは流れないので、外したテストが本当は落ちたかどうかは分からない
- 広い探索（`--search full`）は、まだ E[V] を見ない。fail-first は座標降下だけで効く

### 16. node:test や vitest をそのまま走らせたときと比べる（2026-12-10）

pts はランナーを外から起動するので、ランナーを直接走らせるより遅くなる。どれだけ遅いかを測り、その差を縮めた。

ベンチの fixture は `fixtures/bench/`（`node fixtures/bench/gen.mjs` で作る）。40 ファイルにテストが 10 件ずつある。node:test 用と vitest 用があり、それぞれに 2 種類ある。

- tiny：中身のないテスト。ランナーと pts の固定費だけが見える。
- work：1 件ごとに 40 万回のループを回す。

構成は `pts.bench.json` にある。node は command アダプター、vitest は専用のアダプターで動かす。`node probes/bench-native.ts` で測る。行を交互に 2 回のウォームアップの後 10 回ずつ走らせ、コマンド全体の経過時間の中央値を取った。4 コアで測った。

- `pts parallel`：ランナーの行と同じ 1 回の起動（3 ワーカー）を pts から走らせる。これと直接の実行との差が、pts のオーバーヘッド。
- `pts optimized`：既定の動き。4 コアに合わせて計画し、学習もする。比べる相手は、ランナーを 4 ワーカーで直接走らせた行。

| fixture | 直接（3 ワーカー） | 直接（4 ワーカー） | pts parallel（`src/cli.ts`） | pts parallel | pts optimized |
|---|---:|---:|---:|---:|---:|
| node-tiny | 626ms | 542ms | 714ms（+88） | 668ms（+42、+7%） | 594ms |
| vitest-tiny | 1474ms | 1257ms | 1640ms（+166） | 1541ms（+67、+5%） | 1297ms |
| node-work | 1620ms | 1244ms | 1690ms（+70） | 1661ms（+40、+2%） | 1300ms |
| vitest-work | 2487ms | 1958ms | 2595ms（+108） | 2504ms（+17、+1%） | 2040ms |

`pts parallel` の列は `bin/pts.mjs` から起動したもの、`（src/cli.ts）` の列は TypeScript のまま起動したもの。生データは `results/bench-native-2026-12-10.{json,md}` にある。

手を入れる前の最初の測定では、`pts parallel` の上乗せは +142ms（node-tiny）、+151ms（vitest-tiny）、+210ms（node-work）、+211ms（vitest-work）だった（5 回の中央値）。

`PTS_PROFILE=1` を付けると、pts は段ごとの時刻を stderr に出す（`src/profile.ts`）。node-tiny の 1 回を、手を入れる前と後で分けた。

| 段 | 前 | 後（`bin/pts.mjs`） |
|---|---:|---:|
| node の起動 | 13〜15ms | 12〜15ms |
| モジュールの読み込み（起動からの時刻） | 87〜97ms | 30〜37ms |
| 設定・unit・履歴、計画、plan.json | 6ms | 6ms |
| ランナーの起動から終了まで | 572〜648ms | 578〜609ms |
| 結果の読み取り、cases・result・trace・otlp の書き出し | 5〜15ms | 5〜10ms |

効いたもの:

- **TypeScript を毎回読み込まない**。`node src/cli.ts` では、起動のたびに Node が 21 個のモジュールの型を取り除く。これに約 55ms かかっていた。`bin/pts.mjs` は、`src/` を oxc-transform で JS にした `dist/` を読み込み、Node のコンパイルキャッシュ（`.pts/compile-cache`）も使う。ビルドは `scripts/build.mjs` が受け持ち、起動のたびにソースの更新時刻を見て、変わったファイルだけを変換し直す（21 ファイル全部でも 35ms）。古い `dist/` が走ることはない。素の `node -e 0` は 16ms で、pts の `report` コマンドは 102ms から 37ms になった。`node src/cli.ts` は前のまま使える。Node 22 のコンパイルキャッシュは、型を取り除いた結果をキャッシュしないので、TypeScript のままでは速くならなかった（100ms → 103ms）
- **読み込みのたびに子プロセスを起動しない**。cpu.ts はクロック周波数（CLK_TCK）を、モジュールを読んだ時点で `getconf` を起動して取っていた。約 10ms かかる。いまは、使うときに一度だけ `/proc/self/auxv`（AT_CLKTCK）から読む。services.ts の `node:http` と `node:net` も、サービスを起動するときに読むようにした
- **学習しない実行では CPU を測らない**。CPU を測るには、ランナーを shell の下で起動して終了後に cutime を読み、/proc を 200ms ごとに読む。直接の実行と比べて、shell のぶんが約 20ms、/proc の読み取りが 1 回 1.5〜2.7ms かかる。学習に使わないなら要らない。`--measure-cpu` を付ければ測る。CPU を読む probe（`affected-mutants`、`sweep-k`）には付けた

効かなかったもの:

- run が使わないモジュール（探索、再生、カバレッジ、affected、risk）を遅延読み込みにすること。JS にしてからは、全部読んでも run に要るものだけでも 33〜34ms で、差がなかった
- 結果の書き出しを減らすこと。trace と otlp を含めて 3〜6ms しかない
- pts の node:test reporter（場所を付けた TAP）。既定の reporter より遅くはなかった（−16ms、誤差の内）

残る差は 17〜67ms。そのうち約 20ms は、素の Node より多いモジュールの評価にかかる（JS とコンパイルキャッシュでも 37ms 対 16ms）。残りは計画、結果の読み取りと書き出し、プロセスの終了にかかる。vitest-tiny の +67ms のぶれが大きいのは、vitest 自身が 40 ファイルぶんの fork を立てるからで、直接の実行も p25〜p75 で 60ms 以上ぶれる。

`pts optimized` は、直接の 4 ワーカーより 40〜82ms 遅い。学習するので、CPU を測って履歴を保存する。それでも、ランナーの既定の 3 ワーカーで直接走らせるより 5〜20% 速い。これは pts が速いからではなく、4 コアを使い切る形を選んだからだ。同じワーカー数で直接走らせれば、直接のほうが速い。

開発の道具も oxc 系に寄せた。

| 作業 | 前 | 後 |
|---|---|---|
| 型チェック（`npm run typecheck`） | `tsc -p .`（TypeScript 7.0.2）325ms | `tsrs -p .`（oxc-project の TypeScript 7 の Rust 移植、7.1.0-rc.2）85ms |
| lint（`npm run lint`） | なし | oxlint 45ms（警告だけで、エラーはない） |
| JS への変換 | Node の型の除去（起動のたび） | oxc-transform（変わったファイルだけ） |

いずれも 3 回測った値。対象は src、test、probes、examples の約 1.2 万行。tsrs は、tsc と同じ型エラー（`CLK_TCK` を関数にした直後の test/cpu.test.ts）を同じ位置で出した。`npm run typecheck:tsc` で tsc も使える。

限界:

- 1 台の、空いた 4 コアで測った。ランナーの起動から終了までの時間は、1 回ごとに 50ms ほどぶれる。差の小さい行（vitest-work の +17ms）は誤差に近い
- `bin/pts.mjs` は、ソースの更新時刻で古さを判断する。時計が戻ったり、ファイルの時刻を変えずにソースを書き換えたりすると、古い `dist/` を使う
- 学習する実行（既定）では、CPU の測定のぶんの約 20ms が今も残る

### 17. リトライとシャードを pts が持つ: Playwright、cargo test、pytest（2026-12-10）

Playwright Test は、リトライ（`retries`）とシャード（`--shard i/n`）を自分で持っている。どちらもランナーの中で閉じている。ほかのランナーと一緒に流すと、どのテストが flaky だったかを pts は知らず、どの機械に何を配るかも決められない。そこで、両方を pts に移した。Playwright は `--retries=0` で起動し、シャードも pts が配る。同じ仕組みは node:test、vitest、pytest、cargo test でも使える。

**リトライ**（`src/executor.ts`、`src/verdict.ts`）

- 落ちたテストだけを、新しいプロセスで流し直す。回数は suite の `retries` か `--retries N` で決める（既定は 0）。
- どのテストを流すかの指定は、アダプターが受け持つ。
  - 名前の正規表現（`{grep}`）: node:test の `--test-name-pattern`、Playwright の `--grep`
  - テスト ID の引数（`select`）: pytest の `file::Class::name`
  - cargo の `--exact`
- 落ちたテストがないのに終了コードが 0 でないとき（クラッシュ）は、その batch を丸ごと流し直す。
- 流し直しは、元の batch の枠（コア予算とサービス）の中で走る。学習には使わない。サービスは流し直しが終わってから止める。
- 判定は ResultDB v2 の規則に従う。
  - passed
  - failed: 全部の試行が落ちた
  - flaky: 落ちてから通った
  - skipped
  - exonerated: 隔離中で免除された（18）

  実行が落ちるのは、failed があるときだけ。
- reporter は試行を全部書く。
  - JUnit: `<flakyFailure>` と `<rerunFailure>`（Maven Surefire の形）
  - TAP: YAML に `flaky: true` と `retries`
  - CTRF: `flaky` と `retries`
  - list と dot: `[retry n]`

  ガントチャートと trace にも、流し直しの行が出る。

流し直しの代わりに、起動の固定費がかかる。fixtures/flaky の実行（18）での中央値は次のとおり。

| suite | 1 回目（全件） | 流し直し（落ちた 1〜2 件） |
|---|---:|---:|
| node:test（12 件、2 ワーカー） | 251ms | 100ms |
| pytest（6 件、1 ワーカー） | 277ms | 258ms |
| cargo test（5 件、2 スレッド） | 253ms | 174ms |
| Playwright（4 件、2 ワーカー） | 1543ms | 1226ms |

batch は 100 回ずつ、流し直しは 15〜42 回ある。Playwright を流し直すと、1 件だけでも全件の 8 割の時間がかかる。ランナーの起動が大半だからだ。

Playwright の自前のリトライとも比べた（`probes/pw-retry/run.sh`）。4 件のうち 1 件が 1 回だけ落ちる。5 回の中央値は次のとおり。

- 全部通る: 1.26s
- Playwright の `--retries=1`: 1.73s（+0.46s）
- 落ちた 1 件を別のプロセスで流し直す（pts のやり方）: 2.82s（+1.55s）。うち流し直しのプロセスが 1.04s

生データは `results/pw-retry-2026-12-10.txt`。Playwright の中で流し直すほうが 1 回あたり 1s 安い。それでも pts が持つのは、ランナーをまたいで同じ規則で判定し、記録し、隔離する（18）ためだ。pts から流すときは、ブラウザをサービスとして持つ（`PW_TEST_CONNECT_WS_ENDPOINT`）。そのため、流し直しはブラウザを起動し直さない。

**シャード**（`src/shard.ts`）

- `pts shards N` が分け方を表にする。
- `pts run --shard i/n` は i 番目だけを流す。
  - どの機械も、同じ履歴から同じ分け方を計算し、その digest を出す。
  - `pts shards N --out FILE` で書いた分け方を、`--shard-plan FILE` で読むこともできる。
- `pts merge RUN_DIR...` は、シャードの実行を 1 つにまとめて、判定、reporter、終了コードを出す。結果の DB は `pts db merge` でまとめる（18）。
- 分け方は `--shard-by` で選ぶ。
  - count: suite ごとに件数で等分する（Playwright の `--shard`）。
  - work: 学習した時間で LPT。unit を長い順に、足したときに最も軽くなるシャードへ置く。suite の固定費（ランナーの起動とサービス）は、そのシャードにまだその suite がないときだけ足す。起動の重い suite は少ないシャードにまとまり、unit の長い suite は広がる。`"splittable": false` の suite は丸ごと 1 つのシャードへ置く。
  - bound（既定）: work から始める。下界（プランナーの下界: 面積、サービスを含む最長の suite、資源）が最大のシャードから unit を 1 つ動かし、最大の下界が下がるかぎり繰り返す。仕事の合計は機械の上の時間とは違う。ブラウザを待つ suite があれば、そのシャードは中身が少なくても起動がクリティカルパスに乗る。suite の unit はワーカーに広がる。

`probes/shard-compare.ts` で、pts.generic.json（6 suite、74 unit）を 3 通りに分け、実際に流した。シャードは 1 つずつこの機械（4 コア）で単独に流し、別々の機械に見立てた。シャードに分けた実行の時間は、いちばん遅いシャードの時間。学習も記録もしないので、どの回も同じ分け方になる。3 回の中央値を取った。

先に学習する実行を 3 回流した（1 台で 9.5〜10.5s）。

| n | count（Playwright の `--shard`） | work（LPT） | bound（既定） |
|---:|---:|---:|---:|
| 2 | 6.39s | 5.55s（−13%） | 5.44s（−15%） |
| 3 | 5.42s | 4.49s（−17%） | 4.58s（−15%） |
| 4 | 4.83s | 3.76s（−22%） | 3.86s（−20%） |

生データは `results/shard-compare-2026-12-10.{json,md}` にある。

- **学習した時間で分けると、件数で分けるより 13〜22% 速い**。
  - 件数で分けると、1 台目がいつも遅い。n = 4 のシャードごとの時間は 4.83、2.96、2.56、1.45s だった。
    - どの suite でも、割り切れない余りが 1 台目に行く。
    - 中身がファイルの順に並ぶので、遅い unit の偏りもそのまま残る。
  - ランナーごとに自分の `--shard` で分けても、同じことが起きる。
  - 機械の時間の合計は、どちらもほぼ同じ（n = 4 で 11.8s と 12.0s）。差は配り方だけから来ている。
- **下界での局所探索は、学習した時間では 1 回も動かさなかった**。
  - work と bound は同じ分け方（digest が同じ）で、表の差は回ごとのぶれ。
  - 学習の前、事前分布だけで分けたときは効いた。suite の unit がどれも同じ時間に見えるので、LPT は suite の起動のぶんで偏る。そこを、局所探索が n = 3 と 4 で 5% と 4% 縮めた。
  - 学習の前の結果は `results/shard-compare-2026-12-10-priors.{json,md}` にある。事前分布だけでも、件数より 6〜14% 速かった。
- **シャードの計画は、学習した分け方では 10〜18% 楽観的だった**（計画 4.8s に対して実際 5.55s など）。件数の分け方では 0〜5% だった。理由はまだ調べていない。

**アダプター**

- **cargo test**（`cargoAdapter`）
  - `cargo metadata` で target を見つけ、unit にする。`src/lib.rs` は `--lib`、`tests/x.rs` は `--test x`、bin も入れる。
  - 起動は `cargo test --no-fail-fast <target> -- --test-threads=k`。
  - libtest の出力はストリームで読む: `test x ... ok`、失敗の panic のメッセージ、target の区切りになる `Running` 行。unit の時間は "finished in" から取る。
  - fixtures/cargo の 11 件（1 件は ignored）を読めた。`PTS_FAIL_ONCE` で 1 回だけ落ちるテストは、そのテストだけを `--exact` で流し直し、flaky と判定された。
- **pytest**（`src/pytest_pts.py`）
  - pytest の plugin が、テストが終わるたびに TAP 14 を書く。
    - クラスは `# Subtest:` にする。
    - YAML には、時間、場所、最初の `E ` の行、スタックを入れる。
  - `-p no:terminal -p pytest_pts` で読み込む。
  - 流し直すテストは node ID（`file::Class::name`）で選ぶ。
- **Playwright**: 15 の TAP reporter のまま、`--retries=0 --grep={grep}` を付ける。

限界:

- 流し直しのたびに、ランナーを起動し直す。Playwright の自前のリトライは、ランナーのプロセスを残してワーカーだけを立て直すので、1 回あたりは安い。
- シャードの比較は、1 台で 1 つずつ流して別の機械に見立てたもの。本物の CI では、機械ごとの段取り（checkout、install、キャッシュの復元）が足される。

### 18. flaky なテスト: 結果の DB、検知、隔離（2026-12-10）

Google の取り組みと Chromium の LUCI（ResultDB、LUCI Analysis）をまねた。

- Google（Micco 2016）では、テストの実行の 1.5% が flaky な結果で、テストの 16% に何らかの flaky さがある。通っていたテストが落ちた変化のうち 84% に、flaky なテストが関わる。
- LUCI は、試行ごとの結果を test × variant で溜め、同じコードで通ったか落ちたかで flaky を見分ける。flaky なテストは隔離（exoneration）し、変化点で壊れた変更を探す。

調べたことは、出典つきで [notes/flaky-tests.md](notes/flaky-tests.md) にまとめた。

**結果の DB**（`src/resultdb.ts`、`node:sqlite`）

- テーブルは次のとおり。
  - invocations: 実行
  - tests: test_id（`suite://file#name`）と variant_hash
  - results: 試行ごとの PASSED、FAILED、SKIPPED。失敗の理由とそのクラスタ、sources、batch も持つ
  - verdicts: 実行 × テストの判定と、その順番
  - exonerations
  - quarantine
- variant は ResultDB と同じく key:value の組で、ランナー、OS、CPU を入れる。variant_hash はその sha256 の先頭。
- sources は、suite のディレクトリのファイルの digest。git の blob hash を使い、変更中のファイルと追跡していないファイルは中身の hash を使う。同じコードで通ったか落ちたかを見分けるのに使う。カバレッジのある suite では、21 からテストが触るファイルだけの digest にした。
- 実行のたびに記録する。
  - 置き場所の既定は `.pts/<config>/results.db`。`--db` で変え、`--no-record` で止める。
  - シャードの DB は `pts db merge` でまとめる。
- `pts flaky` が表を出す（`--json` も）。

**検知と隔離**（`src/flaky.ts`）

- **証拠**は 2 種類。
  - flaky の判定: 同じ実行の中で落ちてから通った。
  - failed か exonerated の判定のうち、同じ sources で別の実行が通っているもの: LUCI の flaky な source verdict。リトライが要らない。

  通ったことのないコードでの失敗は、何回続いても証拠にしない。本当に壊れているからだ。
- **隔離**: 直近 30 判定のうちに証拠が 2 つあれば入れる（LUCI が勧める値。Chromium は 3）。
  - 10 回続けて通ったら出す。出たあとは、新しい証拠でだけ入り直す。
  - 隔離中のテストも流す。落ちても免除（exonerated）にし、実行を落とさず、流し直さない（Google: クリティカルパスから外す）。新しいコードや新しい理由で落ちたときは、19 の見張りが流し直す。
  - 隔離の表は、判定の履歴から実行のたびに作り直す。各判定の時点で分かっていたことだけで再生するので、同じ履歴からは同じ表ができる。
- **変化点**: 実行ごとに「期待外れの結果があったか」を並べ、その列を LUCI と同じベータ二項の二分割で見る。
  - 事前分布は Beta(0.3, 0.5)。増分 + ln(1e-4) > 0 なら分ける。
  - 実行が来るたびに、最後の変化点からあとだけを分ける（LUCI は見つけた変化点を残す）。履歴の全体を一度に分けると、真ん中の短い故障を見落とす。どちらの 1 回の分割も、事前のペナルティを払いきれないからだ。
  - 区間の種類:
    - flaky: 証拠がある
    - broken: ほぼ全部の実行が落ちた
    - failing: ときどき落ちるが、証拠がない
  - 変化点には、そこで sources が変わったかを付ける。
- **失敗の理由のクラスタ**（LUCI Analysis）: 数字、16 進、base64 らしい並びを `%` にしてから sha256 を取る。
- **flip rate**（Apple）: 同じ sources の上で、続く 2 回の実行の結果が入れ替わった割合。

**実験**（`probes/flaky-sim.ts`）

fixtures/flaky に、4 つのランナーで 27 件のテストを置いた。

- node:test 12 件、pytest 6 件、cargo test 5 件、Playwright 4 件。
- うち 7 件は、既知の確率で落ちる。正解は `fixtures/flaky/truth.json` に書いた。
  - 並行で更新が失われる: p = 0.15
  - タイミングの競合: 0.3
  - 外部サービスのタイムアウト: 0.1
  - ボタンが出るのが遅いことがある Playwright: 0.25

pts.flaky.json の構成（全 suite でリトライ 2 回）を 50 回流した。途中で fixture を次のように変えた。

- 15 回目から: py の `lookup()` に、30% の確率で古い値を返すキャッシュを入れる。変更で入る flaky で、2 件が落ちるようになる。
- 25 回目から: node のタイミング競合を直す（締め切りを 12ms から 30ms に）。
- 35〜39 回目: rust の `RESTOCK` を変えて本当に壊し、元に戻す。2 件が落ちる。

コードの同じ状態ごとに、2 つの腕を交互に流した。DB は腕ごとに分けた。

- quarantine: pts の既定。
- retries: `--no-quarantine`。リトライだけで、隔離しない。

結果は `results/flaky-sim-2026-12-10.{json,md}` にある。壊した 5 回の外の 45 回で数えた。これは見張り（19）を足す前の probe で取った。

| 腕 | 落ちた実行 | 壊した 5 回のうち落ちた実行 | リトライなしなら落ちた実行 | 流し直しの試行 | 免除した判定 | 合計の時間 |
|---|---:|---:|---:|---:|---:|---:|
| quarantine | 2 | 5 | 40 | 40 | 65 | 110s |
| retries | 4 | 5 | 32 | 97 | 0 | 125s |

- **実行が落ちた回数**
  - リトライがなければ、45 回のうち 32〜40 回が落ちる。7 件のどれかが 1 回目で落ちるからだ（試行の 1 回目から数えた）。
  - リトライを 2 回にすると 4 回に減った。率の高い flaky（0.3〜0.51）は、3 回続けて落ちることがある。
  - 隔離を足すと 2 回になった。残った 2 回は、そのテストを隔離する前の失敗だった。web が 2 回目に、py が古い値を入れてから 5 回目に落ちた。
- **流し直し**: 隔離すると、流し直しは 97 回から 40 回に減り、合計の時間は 12% 減った。Playwright の流し直しが 1 回 1.2s かかる（17）のが効いた。
- **本当の故障**
  - 壊した 5 回は、どちらの腕でも全部落ちた。
  - 壊れたテスト 2 件は、証拠が 0 のまま隔離されなかった。sources が変わったあとの、まだ通ったことのないコードで落ちたからだ。
  - 15 回目の変更で落ちるようになった py の 2 件は、証拠があったので隔離した。こちらは flaky だからだ。

**検知までの回数**。retries の腕の記録を使い、証拠の取り方と入るしきい値を変えて、あとから計算した。表の値は、flaky になってから最初に隔離されるまでの実行の回数（なった回を 1 と数える）。

| 証拠 | 入る数 | cart 0.15 | debounce 0.3 | catalog 0.1 | lookup 0.3 | totals 0.51 | stock 0.15 | menu 0.25 | 再現率 | 適合率 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| リトライだけ | 2 | 16 | 12 | 12 | 11 | 3 | 4 | 7 | 1.00 | 1.00 |
| 同じコードでの 1 回目どうし | 2 | 16 | 12 | 12 | 9 | 3 | 4 | 7 | 1.00 | 1.00 |
| 両方（pts） | 2 | 16 | 12 | 12 | 9 | 3 | 4 | 7 | 1.00 | 1.00 |
| リトライだけ | 3 | 29 | 15 | - | 17 | 4 | 9 | 16 | 0.86 | 1.00 |
| 同じコードでの 1 回目どうし | 3 | 29 | 15 | - | 11 | 4 | 9 | 16 | 0.86 | 1.00 |
| 両方（pts） | 3 | 29 | 15 | - | 11 | 4 | 9 | 16 | 0.86 | 1.00 |

lookup と totals は、15 回目から数えた。

- 7 件を全部見つけ、誤検知はなかった。壊れた rust の 2 件も、落ちない 18 件も、隔離しなかった。
- 見つけるまでの回数は、ほぼ落ちる率で決まる。
  - 率 0.51 のものは 3 回で見つかった。
  - 0.1〜0.15 のものは、4〜16 回かかった。
  - 証拠を 3 つ要るようにすると（Chromium の値）、0.1 のものは 50 回で見つからなかった。
- 「同じコードでの 1 回目どうし」は、リトライの証拠と同じか、それより速かった。これはリトライなしでも取れる証拠だ（Meta の PFS の考え方）。
  - 速かったのは lookup だけ（9 回と 11 回）。1 回目で落ちて流し直しでも落ちたあと、同じコードで後の実行が通ったものが、先に証拠になった。

**隔離の動き**（quarantine の腕）

- 直した debounce は、直した 25 回目から数えて 10 回目（34 回目）に出て、そのあと入り直さなかった。
- 直していない catalog（0.1）も、たまたま 10 回続けて通り、34 回目に出た。44 回目に、新しい証拠で入り直した。
- 最初の版では、出たテストが次の実行で入り直していた。出る前の証拠が窓に残っていたからだ。出たあとは新しい証拠だけを数えるように直した。直す前の結果は `results/flaky-sim-2026-12-10-v1.{json,md}` に残した。

**変化点**

- 壊した 35 回目を、37 回目（3 回目）に見つけた。そこで sources が変わったことも示した。
- 元に戻した 40 回目は、残りの 11 回では見つからなかった。
- 15 回目に py に入れた flaky さ（率 0.3 と 0.51）も、変化点にはならなかった。

LUCI の事前分布は、率が 0 か 1 に近いほうに寄る。そのため、壊れた区間（率 1）の始まりはすぐ見えるが、短い故障の終わりや flaky さの増減は、数十回の実行がないと見えない。flaky さを見つけるのは、変化点ではなく、証拠と隔離の役目になる。

**失敗の理由のクラスタ**は、同じ変更から来た失敗をまとめた。

- py の 2 件は `AssertionError: assert % == %` の 1 つになった。
- 壊した rust の 2 件は `` assertion `left == right` failed `` の 1 つになった。30 回 = 5 回 × 2 件 × 3 試行。

限界:

- fixture の flaky さは乱数で作った。落ちる確率は一定で、実行の間で独立している。本物の flaky さは、負荷や時刻、順序に偏る。
- 隔離中のテストが本当に壊れても免除してしまう。Google も同じ問題を挙げている。見張りを 19 で足した。
- 1 台で 50 回だけ流した。率の低いテスト（p = 0.1〜0.15）を見つけるまでの回数は、乱数で大きくぶれる。

### 19. 隔離中のテストを見張る: 本当に壊れたら落とす（2026-12-10）

18 の隔離には穴がある。隔離中のテストは落ちても免除されるので、本当に壊れても実行は通る。Google も同じ問題を挙げている（[notes/flaky-tests.md](notes/flaky-tests.md)）。そこで、隔離中のテストが落ちたら、免除する前に flake かどうかを確かめる。

**どう見張るか**（`src/flaky.ts` の `watchProfiles` と `triageOf`）

- 隔離中のテストが落ちたら、2 つを見る。
  - コード: その suite の sources（18）が、そのテストが通ったことのある digest か。
  - 理由: 失敗の理由のクラスタが、通ったことのあるコードで落ちたときに出たものか。
- 両方とも知っているものなら、いつもの flake として免除する。流し直さない（18 と同じ）。
- どちらかが新しければ、見張る。suite のリトライの回数を超えても、6 試行まで流し直す。
  - 途中で通れば flake だった。判定は flaky で、証拠になる。
  - 落ち続けたら、「flake がこれだけ続けて落ちる確率」を出す。各試行について flake がそう落ちる確率の上限を掛けて、α = 0.01 を下回れば故障とする。判定は failed のまま、理由を note に書く。実行は落ちる。
  - 6 試行で決まらなければ免除する（not enough to tell）。同じコードの次の実行は、それまでの失敗から数え続ける。
- 確率の上限は、通ったことのあるコードでの試行から取る（Wilson の片側 95%）。
  - 知っている理由で落ちた試行: そのテストの失敗率の上限。直近 30 判定の試行から取る。古いコードでは flaky でなかったかもしれないからだ。
  - 新しい理由で落ちた試行: 新しい理由が出る率の上限。知っているクラスタはどれも一度は新しかったので、履歴の全体の「クラスタの数 ÷ 試行の数」から取る。
- note のある判定は flaky の証拠にしない。壊れたテストを「flaky だから」と隔離し続けないためだ。`pts flaky` は、見張りが見つけた故障を別に並べる。
- `--no-watch` で前の動き（いつも免除）に戻る。

最初は、新しい理由の試行も失敗率の上限で数えていた。pts.flaky.json を 6 回流したら、web の menu（p = 0.25）が隔離に入った。そこで Sencha を Matcha に変えて流すと、6 試行とも落ちた。それでも、9 試行のうち 4 回落ちた履歴からは失敗率の上限が 70% になり、p = 0.11 で判断できなかった。新しい理由を出る率で抑えるように変えて、もう一度流した。前の実行の 6 試行と合わせて 7 試行、うち 4 試行が新しい理由で、p = 6.8e-3 になり故障とした。

**実験**（`probes/flaky-sim.ts --tag watch`）

18 の probe に、隔離中のテストの故障と、関係のない変更を足して、55 回流した。

- 15 回目、25 回目、35〜39 回目: 18 と同じ（py のキャッシュ、debounce の修正、rust の故障）。
- 30〜34 回目: node の cart を本当に壊す。`reserveUnderLoad` が毎回最後の 1 個を失う。flaky（p = 0.15）だったときと同じ `only 2 left` で落ちるので、変わるのは sources だけだ。
- 42 回目から: node の cart.mjs にコメントを 1 行足す。何も壊さない。見張りが誤報を出さないかを見る。
- 46〜50 回目: web のメニューの Sencha を Matcha に変える。flaky（p = 0.25）だった menu のテストが、新しい理由（`toBeVisible` が失敗）で落ちる。

腕は 3 つで、コードの同じ状態ごとに順に流した。

- quarantine: pts の既定（見張りつき）
- quarantine-nowatch: `--no-watch`
- retries: `--no-quarantine`

結果は `results/flaky-sim-2026-12-10-watch.{json,md}` にある。「flake で落ちた実行」は、そのとき壊していないテストの failed で落ちた実行の数（55 回のうち）。

| 腕 | cart を壊した 5 回で落ちた実行 | rust を壊した 5 回 | web を壊した 5 回 | flake で落ちた実行 | 流し直しの試行 | うち隔離中のテスト | 壊した 15 回の外の時間 |
|---|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 5 | 5 | 5 | 0 | 49 | 5 | 85.6s |
| quarantine-nowatch | 0 | 5 | 0 | 1 | 39 | 0 | 86.7s |
| retries | 5 | 5 | 5 | 11 | 142 | （隔離しない） | 104.8s |

- 見張りがないと、隔離中の 2 件を壊した 10 回は、全部免除されて実行が通った。
- 見張りがあると、どちらも壊れた最初の実行で落とした。
  - cart は理由が同じなので、数で見分けた。直近 30 判定では 32 試行のうち 6 回落ちていて、上限は 32%。5 試行続けて落ちたところで p = 3.5e-3 になった（suite のリトライ 2 回を 2 試行超えた）。次の実行からは前の失敗を数え続けるので、1 試行目で落とした。
  - web は理由が新しかった。新しい理由が出る率の上限は 9% で、2 試行で p = 8.1e-3 になった。
- 誤報は 0 だった。見張りが流し直したのは、壊れた最初の実行の 5 試行だけだ。42 回目の無害な変更では、cart は新しいコードの 1 試行目で通ったので、見張りは動かなかった。誤報の側は、下のモンテカルロで見る。
- 壊した 15 回の外では、見張りの有無で時間は変わらなかった。web を壊した最初の実行は 13.2s かかり、見張りなしの 7.3s より長かった。2 試行目の `toBeVisible` が 5s 待つからだ。
- 変化点では、cart の故障は見えなかった。cart の区間は、1〜55 回の flaky（55 回中 15 回）のままだった。もともと 2 割落ちるテストが 5 回続けて落ちても、事前分布のペナルティを越えないからだ。隔離中のテストの故障は、見張りでしか見つからなかった。
- 失敗率を履歴の全体から取っていた版の結果は、`results/flaky-sim-2026-12-10-watch-pooled.{json,md}` に残した。こちらも両方の故障を最初の実行で落とし、誤報は 0 だった。

**誤報と費用**（`probes/watch-mc.ts`）

55 回では、隔離中の flake が新しいコードで落ちることがほとんどなかった。そこで、上のシミュレーションの履歴と truth.json の本当の率を使い、オフラインで 10 万回ずつ繰り返した。

- 1 回は「テストに関係ない変更が入った」ところから始める。新しいコードで一度通るか、見張りが落とすか、20 回の実行までを流す。
- 判断には本物の `triageOf` を使った。
- 比べるために、本当に壊れた（毎回落ちる）場合も流した。

結果は `results/watch-mc-2026-12-10.{json,md}` の 1 の、correction が none の行にある（α を割らない。割るのは 20 で足した）。

| テスト | 本当の p | 直近の失敗 / 試行 | 上限 | 新しい理由の上限 | 誤報（変更 1 回あたり） | 増えた試行（変更 1 回あたり） | 同じ理由の故障を落とすまで | 新しい理由の故障 |
|---|---:|---:|---:|---:|---:|---:|---|---|
| node: cart | 0.15 | 7/30 | 0.38 | 0.08 | 7e-5 | 0.18 | 5 試行（1 回目の実行） | 2 試行 |
| py: catalog | 0.1 | 4/32 | 0.25 | 0.07 | 1.3e-4 | 0.11 | 4 試行（1 回目） | 2 試行 |
| py: lookup | 0.3 | 6/32 | 0.32 | 0.07 | 2.6e-3 | 0.43 | 5 試行（1 回目） | 2 試行 |
| py: totals | 0.51 | 20/30 | 0.79 | 0.08 | 0 | 1.02 | 20 試行（4 回目） | 2 試行 |
| rust: stock | 0.15 | 3/33 | 0.21 | 0.07 | 3.0e-3 | 0.17 | 3 試行（1 回目） | 2 試行 |
| web: menu | 0.25 | 12/30 | 0.55 | 0.08 | 0 | 0.34 | 8 試行（2 回目） | 2 試行 |

- 誤報は、どれも α = 0.01 より少なかった。上限が本当の率より上にあれば、上限で決まる回数だけ flake が続けて落ちる確率は α より小さい。
- 費用は、変更 1 回につき 0.1〜1 試行だった。1 試行目で落ちたときだけ流し直すからだ。
- 率の高い flake（totals、0.51）は、同じ理由の故障を落とすまでに 20 試行、4 回の実行かかる。上限が 0.79 だと、1 試行あたりの証拠が弱い。新しい理由の故障なら、どれも 2 試行で落とした。
- 最初の版は、失敗率を履歴の全体から取っていた。すると、15 回目の変更で入った totals の率（0.51）が、その前の通っていたコード（率 0）に薄められた。上限は 0.45 で本当の率を下回り、誤報が 1.7% と α を超えた（`results/watch-mc-2026-12-10-pooled.{json,md}`）。直近 30 判定から取るように直した。

限界:

- α は 1 回の見張りあたりの値だ。隔離中のテストが多く、変更も多いと、どこかで誤報が出る。テストの数で割るようにした（20）。
- sources は suite のディレクトリ全体の digest だ。テストに関係ない変更でも新しいコードになり、隔離中のテストが落ちるたびに流し直す。テストが触るファイル（14 のカバレッジ）だけの digest にした（21）。
- 試行は独立だと仮定している。本物の flaky さは、同じ実行の中の試行どうしで相関する（負荷、共有の状態）。そうだと、壊れていなくても続けて落ち、誤報が増える。
- 率の高い flake では、同じ理由の故障を見分けるのに何回もかかる。そうしたテストは、隔離しておくより直すべきだ。
- 新しい理由かどうかは、クラスタの粗さに頼る。メッセージに毎回変わる文字列（ランダムな名前など）が入ると、毎回新しい理由に見えて、2 試行で故障としてしまう。

### 20. 見張りの誤報を、隔離中のテストの数で割る（2026-12-10）

19 の α は、見張り 1 回あたりの値だった。隔離中のテストが m 件あり、1 つの変更がその全部に触れると、実行が誤報で落ちる確率は最大で m·α になる。

**どう割るか**（`src/flaky.ts` の `alphaOf`、`triageOf` の `family`）

- α を実行あたりの値にした。実行が、隔離中のどれかのテストの誤報で落ちる確率だ。
- 各テストは α / m で判断する（Bonferroni）。どのテストが落ちても、実行が誤報で落ちる確率は α 以下になる。テストどうしが独立でなくても成り立つ。
- m は、config の suite のうち、この実行の variant で隔離中のテストの数。シャードに分けても全体で数える。シャードを合わせて 1 つの実行だからだ。
- Holm のほうが検出力は高い。ただ、Holm は全部のテストの p 値がそろってから決める。見張りは流し直しの途中で決めるので、ほかのテストの結果を待たない Bonferroni にした。
- `--watch-alpha`（既定 0.01）と `--watch-correction bonferroni|none`（既定 bonferroni。22 で既定を lond に変えた。この節の数は bonferroni で、1 回の実行で 6 試行までのもの）で変えられる。note には、割ったあとの値も書く（例: `under 1.7e-3 (0.01 over 6 quarantined tests)`）。

**m 件の flaky の族**（`probes/watch-mc.ts` の 2）

隔離中の flaky を m 件置き、1 つの変更がその全部に触れる場面を、1 万回ずつ繰り返した。

- 率は 0.1、0.15、0.25、0.3、0.5 を順に当てた。
- 履歴は、隔離中の 30 判定（1 判定 1 試行）を回ごとに引き直した。上限が本当の率を下回る回も入る。
- 本当の故障は、率 0.3 の 1 件が毎回落ちるようになる場面を、履歴を引き直して 2000 回流した。

結果は `results/watch-mc-2026-12-10.{json,md}` の 2 にある。

| m | 割り方 | テストごとの α | 誤報で落ちた実行 | 増えた試行（変更 1 回あたり） | 同じ理由の故障を落とすまでの試行（中央値、p90） | 新しい理由の故障 |
|---:|---|---:|---:|---:|---|---|
| 1 | なし | 1e-2 | 0.09% | 0.11 | 6、8 | 3、3 |
| 10 | なし | 1e-2 | 1.2% | 4.05 | 6、8 | 3、3 |
| 10 | Bonferroni | 1e-3 | 0.14% | 4.05 | 9、12 | 4、4 |
| 50 | なし | 1e-2 | 6.2% | 20.3 | 6、8 | 3、3 |
| 50 | Bonferroni | 2e-4 | 0.05% | 20.3 | 11、15 | 5、5 |
| 200 | なし | 1e-2 | 22% | 80.9 | 6、8 | 3、3 |
| 200 | Bonferroni | 5e-5 | 0.14% | 81.4 | 13、17 | 5、5 |

- 割らないと、誤報で落ちる実行は m にほぼ比例して増えた。200 件なら、関係のない変更の 5 回に 1 回は実行が落ちる。
- 割ると、m によらず 0.14% 以下に収まった。α = 1% よりかなり少ない。上限が本当の率より上にあることが多いからだ。
- 増える試行は、割っても変わらなかった。流し直すのは、通るまでだからだ。
- 代わりに、本当の故障を落とすまでが延びる。
  - 同じ理由の故障は、中央値で 6 試行から 9〜13 試行になった。1 回の実行は 6 試行までなので、2〜3 回目の実行で落とす。それまでの実行は免除で通る。
  - 新しい理由の故障は、3 試行から 4〜5 試行になった。最初の実行で落とす。

**fixtures/flaky の 6 件**（`probes/watch-mc.ts` の 1）

19 と同じ履歴で、6 件で割った（各 1.7e-3）。

- 1 つの変更が 6 件全部に触れたとき、誤報で落ちる確率は 5.8e-3 から 8.3e-4 になった。
- 同じ理由の故障を落とすまでは、3〜20 試行から 5〜28 試行になった。新しい理由の故障は、2 試行から 3 試行になった。

**シミュレーション**（`probes/flaky-sim.ts --tag watch-bonferroni`）

19 と同じ 55 回を、割るのを既定にしてもう一度流した。結果は `results/flaky-sim-2026-12-10-watch-bonferroni.{json,md}` にある。

- web の故障は、最初の実行の 4 試行目で落とした。
  - そのとき隔離中のテストは 5 件で、各テストの α は 2.0e-3。
  - 1 試行目は知っている理由（クリックの待ち切れ）で、残りの 3 試行が新しい理由だった。p = 0.41 × 0.09³ = 3.0e-4。
  - 割らなければ、3 試行目で落としていた（0.41 × 0.09² = 3.3e-3 < 0.01）。
  - 最初の実行は 4 試行で 19.9s かかった。見張りなしでは 6.9s だった。
- cart は、この回の見張りの腕では、壊した 30 回目には隔離から出ていた（17 回目に出て、35 回目に入り直した）。そのため、ふつうの失敗として 5 回とも実行を落とした。割った α で同じ理由の故障を見分ける場面は、この回には出なかった。それは上のモンテカルロで見た。
- 見張りなしの腕では、隔離中だった 2 件の故障の 10 回が、全部免除で通った。
- 誤報は 0 で、flake で落ちた実行も 0 だった。壊した 15 回の外では、見張りは 1 試行も流し直さなかった。時間の差（88.3s と 84.6s）は、19 では逆向き（85.6s と 86.7s）だったので、ゆらぎと見ている。

限界:

- Bonferroni は保守的だ。テストどうしが独立なら、実行の誤報は α よりかなり少なくなり（上の表で 0.14% 以下）、その分だけ故障を見つけるのが遅れる。
- m が大きいと、同じ理由の故障は 2〜3 回目の実行まで落とせない。その間の実行は通る。
- α は 1 回の実行あたりの値だ。実行を重ねると誤報は積もる（N 回で最大 N·α）。抑えるなら、α を実行ごとに使っていく（α の支出）か、誤報の割合で抑える（FDR）。22 で入れた。
- `--only` や `--affected` で一部だけ流しても、config の隔離中のテスト全部で割る。安全側だが、必要以上に保守的になる。

### 21. sources をテストが触るファイルだけの digest にする（2026-12-10）

18〜20 の sources は、suite のディレクトリ全体の digest だった。1 つのファイルを変えると、suite の全部のテストにとって新しいコードになる。そのたびに、次の 2 つが起きる。

- 同じコードで通ったか落ちたかの証拠（18）が途切れる。
- 隔離中のテストが落ちると、見張り（19）が新しいコードとして流し直す。

**どう作るか**（`src/sources.ts` の `testSourcesOf`）

- テストの digest は、次のファイルの git の blob hash から作る。
  - coverage-map（14）が、そのテストについて挙げるファイル。V8 では、そのプロセスが読み込んだスクリプトの全部だ（走ったかどうかによらない）。
  - そのテストのファイル（unit）。
  - 共有のファイル: suite の入力（`coverage.inputs`、既定は cwd の下の全部）のうち、どのテストのカバレッジにも出ず、テストのファイルでもないもの。HTML、JSON の fixture、設定などだ。どのテストが読むか分からないので、全部のテストに入れる。
- map にテストごとの entry があればそれを、なければテストのファイルごと（プロセスごと）の entry を使う。
- map に entry のないテストは、suite の digest のままにする。新しいテストと、カバレッジのない suite（この fixture では py、rust、web）だ。
- digest は実行の始めに、その前の map から作る。
- 変更中のファイルと追跡していないファイルの hash も、git と同じ式（`blob <長さ>\0` と中身の sha1）にした。commit しても digest は変わらない。
- `--sources-by suite` で前の digest に戻る。
- pts.flaky.json の node:test で、カバレッジを取るようにした（`NODE_V8_COVERAGE`）。

**1 つのファイルの変更が、何件のテストにとって新しいコードになるか**（`probes/sources-replay.ts`）

suite の cwd の下のファイルを 1 つずつ変えたことにして（blob hash だけを変える）、digest が変わるテストを数えた。suite の digest なら、どのファイルでも全部のテストが変わる。結果は `results/sources-replay-2026-12-10.{json,md}` にある。

| 構成 | suite | テスト | ファイル（うち入力） | 変わるテストの割合（入力のファイルの平均） | 全部のテストが変わるファイル |
|---|---|---:|---:|---:|---:|
| pts.generic.json | node-test | 12 | 18（11） | 24% | 0 |
| pts.generic.json | shop-e2e | 5 | 18（12） | 83% | 9 |
| pts.flaky.json | flaky-node | 12 | 5（5） | 40% | 0 |

- node-test では、よく効いた。ユニットテストのファイルは、それぞれ一部のモジュールしか読まないからだ。price.mjs の変更は 12 件のうち 7 件、format.mjs の変更は 2 件だけが新しいコードになる。入力の外のファイル（e2e/ と app.mjs）は、どのテストも変えない。14 の選択と同じ扱いだ。
- shop-e2e では、ほとんど効かなかった。どのテストもページ全体（app.mjs と src/ の全部）を読み込むからだ。spec のファイルを変えたときだけ、そのファイルのテストに絞れる。cov.ts、index.html、playwright.config.ts はどのカバレッジにも出ないので、共有のファイルとして全部のテストを変える。
- flaky-node では、cart.mjs の変更は 12 件のうち 10 件（cart と price のテスト）を、debounce.mjs の変更は 2 件だけを変える。

**シミュレーション**（`probes/flaky-sim.ts --arms quarantine,quarantine-suite,retries --tag sources`）

19、20 と同じ 55 回を、2 つの腕で流した。テストごとの digest（quarantine、既定）と、suite の digest（quarantine-suite、`--sources-by suite`）だ。結果は `results/flaky-sim-2026-12-10-sources.{json,md}` にある。

- digest は狙いどおりに分かれた。
  - node の cart と price のテストは、debounce の修正（25 回目）では変わらない。
  - debounce のテストは、cart の故障と戻し（30、35 回目）と、cart.mjs のコメント（42 回目）では変わらない。
  - テスト 1 件あたりの digest の数は、2.89 から 2.37 になった。
- どちらの腕でも、3 つの故障を最初の実行で落とした。誤報は 0 だった。
- flake の出方は腕ごとに乱数で違い、隔離に入る時期もずれる。腕どうしの数はそのままでは比べられない。そこで、retries の腕の同じ結果に 2 通りの digest を当てて比べた。suite の digest には、同じ回の quarantine-suite の腕のものを使った。同じ回のコードは、どの腕でも同じだからだ。

| digest | flaky の証拠 | 隔離中のテストの、新しいコードでの判定 | うち壊した区間の外 | そのうち 1 試行目で落ちたもの |
|---|---:|---:|---:|---:|
| テストごと | 69 | 13 | 3 | 0 |
| suite | 69 | 14 | 4 | 0 |

- 壊した区間の外で見張りの対象になる判定は、4 から 3 に減った。消えたのは、30 回目の debounce のテストだ。cart の故障は、このテストに関係ない。
- 残りの 3 つは、どちらの digest でも新しいコードだった。
  - 25 回目の debounce のテスト: 自分の debounce.mjs が変わった。
  - 42 回目の cart のテスト: 自分の cart.mjs にコメントが入った。
  - 35 回目の rust のテスト: rust にはカバレッジがない。
- 4 つとも 1 試行目で通った。見張りが流し直した試行は、どちらの digest でも 0 だった。
- flaky の証拠と、見つけるまでの回数は変わらなかった。証拠になる失敗は「同じ sources でいつか通った」ものなので、短い間しか続かないコードでも、通った実行が 1 回あれば足りる。この fixture では変更が 5 回しかなく、どの状態でも数回は通っている。
- 効くのは、変更が多く、テストが一部のファイルしか読まない場合だ。リプレイでは、node-test の 1 回の変更で新しいコードになるテストは、平均 24% だった。suite の digest なら 100% だ。


限界:

- ファイルの集合は、前にカバレッジを取った実行のものだ。新しい import を足すと、import した側のファイルが変わるので、その実行はすぐ新しいコードになる。次の実行のカバレッジが新しいファイルを挙げると、コードは変わっていないのに digest がもう一度変わる。
- 落ちた実行のカバレッジも map に入る。flaky なテストが落ちたときだけ別のファイルを読むと（遅延 import のエラー処理など）、同じコードでも digest が入れ替わる。node:test のカバレッジはプロセスごとなので、同じファイルのほかのテストも巻き込む。
- 触るファイルの中なら、コメントの変更も新しいコードになる（42 回目の変更）。28 で、テストが走らせたブロックの粒度にした。
- カバレッジのない suite（py、rust、web）は、suite の digest のままだ。coverage.py、cargo-llvm-cov、ブラウザ側のカバレッジ（14 の shop-e2e）を入れれば、同じように使える。
- カバレッジを入れた直後の実行では、digest が suite のものからテストのものに一度だけ切り替わる。そこでは全部のテストが新しいコードになる。
- ファイルの外の入力は見ていない。環境変数、時刻、ネットワーク、node_modules の中の依存だ。suite の digest も同じだった。

### 22. 見張りの誤報を、実行を重ねても抑える（2026-12-10）

20 の α は、実行 1 回あたりの値だった。実行を重ねると、誤報は積もる。N 回の実行なら、最大で N·α になる。下のモンテカルロでは、隔離中の flaky が 10 件のとき、1000 回の実行で誤報が 0.14〜0.24 回出た。1 回でも誤報が出る割合は 9.5〜13% だった。割らなければ 1.8〜2.0 回で、64〜75% だった。

そこで α を、実行ごとではなく、これまでのすべての見張りの列に配るようにした（オンラインの多重検定）。

**どう配るか**（`src/flaky.ts` の `gammaAt`、`watchAlpha`、`triageOf` の `stream`）

- 見張りは、隔離中のテストが落ちたときに始まる。通ったことのないコードで落ちたか、新しい理由で落ちたときだ（19）。
- 始まった見張りには、全部の実行を通した 1 本の列の、次の番号 t を振る。見張りの水準は、始まったときに決める。
  - `spend`（α の支出）: 水準は α·γ(t)。γ は足して 1 以下になる列だ。だから、いつか 1 回でも誤報を出す確率は、何回実行しても α 以下になる。
  - `lond`（既定）: 水準は α·γ(t)·(D+1)。D は、その見張りより前に出た警報の数だ（26 で、警報の出た故障の数に変えた）。警報のうちの誤報の割合の期待値（FDR）が α 以下になる。e-LOND（Xu と Ramdas、AISTATS 2024。もとは Javanmard と Montanari の LOND）で、見張りどうしが独立でなくても成り立つ。
- γ(t) = C·log(max(t, 2)) / (t·e^√(log t)) にした。
  - onlineFDR の LOND の既定と同じ形だ。C = 0.0791 は、足して 1 になるように数値で求めた。
  - γ(1) = 5.5e-2、γ(10) = 4.0e-3、γ(100) = 4.3e-4。α = 0.01 なら、1 番目の見張りの水準は 5.5e-4 になる。
  - 最初の 1000 の見張りで使うのは α の 31%、1 万で 39% だ。
- 見張りを始めた試行は数えない。その失敗を見て見張りを始めたからだ。選んだ試行を数えると、水準を超える。
  - p は、そのあとの試行の上限（19 の pFlake と pNovel）の積だ。1/p が e 値になる。
- 決着のつかない見張りは、同じコードの次の実行に持ち越す。対象は、通ったことのないコードの見張りだ。
  - 番号、水準、数えない試行の数（skip）はそのまま引き継ぐ。
  - 同じ理由の故障は、1 回の実行の試行に収まらなくても、何回かの実行に分けて落とせる。
- 警報を出した見張りは残す。そのコードでテストがまた落ちたら、新しい見張りを始めずに、すぐ実行を落とす。テストがそのコードで一度通るまでだ。
  - 「flake のせいで落ちているだけ」という仮説は、もう退けた。同じ仮説を確かめ直す理由はない。
  - 新しい発見ではないので、番号も D も増えない。
  - 最初の版にはこれがなく、下のシミュレーションで、壊れた実行のたびに見張りをやり直していた。
- 結果の DB に `watches` の表を足した。番号、テスト、sources、種類、方式、水準、D、skip、始めた実行、最後の実行、結末を持つ。
  - 次の実行は、最後の番号、警報の数、持ち越す見張りを、この表から読む。
- シャードは番号を交互に取る。n 台の i 台目の、k 番目の見張りは last + (k−1)·n + i だ。DB をまとめても（`db merge`）、番号はぶつからない。
- `--watch-correction none|bonferroni|spend|lond`（既定 lond）で方式を選ぶ。
- `--watch-attempts N` で、1 回の実行で見張るテストの試行の上限を決める。既定は 10 で、20 までは 6 だった。理由は下の表にある。
  - 上限は 11 だ。executor が流し直すのは、suite のリトライ + 10 回までだからだ。
- note には、番号と水準を書く。例: `... would fail the 6 after the one that opened the watch with p = 3.5e-4, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 alarms before it)`

**なぜ FDR ≤ α になるか**

- 見張り t が誤り（テストは flake のまま）なら、数える試行は、どれも上限 q 以下の率で落ちる。
  - 1/p は、落ちるたびに 1/q を掛け、通れば 0 になる。1 から始まる非負の優マルチンゲールなので、いつ止めても E[e_t] ≤ 1 だ。持ち越しても変わらない。
- 警報は e_t ≥ 1/α_t のときに出す。そのとき、警報の総数 R は D+1 以上ある。
  - だから、1{t が警報}/R ≤ α_t·e_t/(D+1) = α·γ(t)·e_t が、どの結果でも成り立つ。
- 誤りの見張りについて足して期待値を取ると、FDR ≤ α·Σγ(t)·E[e_t] ≤ α になる。依存の仮定は使っていない。
- spend も同じだ。P(誤報が 1 回でも出る) ≤ Σ α·γ(t)·E[e_t] ≤ α。

**長い実行の列**（`probes/watch-online-mc.ts`）

隔離中の flaky を m 件置き、1000 回の実行を続けた。これを 200 回繰り返した。

- 率は 20 と同じ 0.1〜0.5 で、履歴は 30 判定を回ごとに引き直した。
- 実行ごとに、各テストのコードが 0.1 の確率で変わる。変わったコードは、一度通るまで新しいコードだ。
- 壊れる割合 b で、1 件のテストがコードの変更と一緒に壊れる。
  - 壊れると、試行は全部落ちる。半分は flake と同じ理由で、半分は新しい理由だ。
  - 見張りが落とすと直す（これもコードの変更）。落とせなければ、20 回で戻す。
- どの方式も、同じ変更、同じ故障、同じ試行の結果を見る（共通の乱数）。
- 判定は本物の `triageOf` で、列は結果の DB と同じように実行から実行へ引き継ぐ。

結果は `results/watch-online-mc-2026-12-10.{json,md}`（m = 10、試行の上限 10）にある。

| 壊れる割合 | 方式 | 1000 回の誤報 | 誤報が 1 回でも出た割合 | FDR | 故障を落とすまでの実行（中央値、p90） | 同じ理由の故障（中央値、p90、最初の実行で落とした割合） | 新しい理由の故障を最初の実行で落とした割合 | 増えた試行（実行あたり） |
|---:|---|---:|---:|---:|---|---|---:|---:|
| 0 | なし | 1.83 | 64% | – | – | – | – | 0.41 |
| 0 | bonferroni | 0.155 | 9.5% | – | – | – | – | 0.41 |
| 0 | spend | 0 | 0% | – | – | – | – | 0.41 |
| 0 | lond | 0 | 0% | – | – | – | – | 0.41 |
| 0.02 | なし | 2.03 | 75% | 0.086 | 1、1 | 1、2、88% | 100% | 0.49 |
| 0.02 | bonferroni | 0.24 | 13% | 0.010 | 1、2 | 1、2、75% | 100% | 0.53 |
| 0.02 | spend | 0 | 0% | 0 | 1、3 | 2、4、23% | 100% | 0.66 |
| 0.02 | lond | 0 | 0% | 0 | 1、3 | 2、3、39% | 100% | 0.62 |
| 0.1 | なし | 1.87 | 65% | 0.018 | 1、1 | 1、2、89% | 100% | 0.80 |
| 0.1 | bonferroni | 0.14 | 10% | 0.0014 | 1、2 | 1、2、75% | 100% | 1.00 |
| 0.1 | spend | 0 | 0% | 0 | 1、3 | 2、4、19% | 100% | 1.61 |
| 0.1 | lond | 0 | 0% | 0 | 1、2 | 2、3、47% | 100% | 1.29 |

- 実行あたりで割っても（bonferroni）、誤報は 1000 回で 0.14〜0.24 回出た。1 回でも出る割合は 1 割を超える。spend と lond では、200 回の繰り返しのどれでも誤報は 0 だった。
- 代わりに、flake と同じ理由の故障を落とすまでが延びた。最初の実行で落とせたのは、bonferroni の 75% に対して、lond で 39〜47%、spend で 19〜23% だった。
  - 水準が下がっていくからだ。1000 回のあいだに見張りは 260〜380 始まった。最後の水準は、spend で 1.1〜1.6e-6 だった。lond は、故障がなければ spend と同じで、故障があると 3.1e-5〜1.1e-4 だった。
  - lond は警報のたびに水準が上がる（D+1 倍）。故障が多いほど spend との差が開く。故障がなければ、2 つは同じだ（D = 0）。
  - 故障を落とすまでの実行の p90 は、bonferroni の 2 回に対して、lond で 2〜3 回、spend で 3 回だった。
- 新しい理由の故障は、どの方式でも最初の実行で落とした。新しい理由の上限は小さいので、低い水準でも 10 試行に収まる。
- 増えた試行は、故障がなければ方式で変わらない（0.41）。流し直すのは通るまでだからだ。故障があると、lond は bonferroni より実行あたり 0.09〜0.29 試行多い。決着まで、壊れたテストを 10 試行ずつ流すからだ。

**m = 50**（`--m 50 --reps 100 --tag m50`）

- 割らないと、1000 回の誤報は 8.6〜9.0 回になった。1 回でも出る割合は 97〜100% だった。bonferroni は 0.13〜0.24 回で、1 回でも出る割合は 9〜15% だった。
- spend と lond は、壊れる割合 0 と 0.02 では誤報 0 だった。0.1 では、100 回の繰り返しのうち 1 回だけ、1 回の誤報が出た（1% で、α 以下）。
- 見張りは 1300〜1430 始まり、最後の水準は spend で 2.7〜3.0e-7、lond で 6.3e-6〜2.7e-5 になった。
- それでも lond の故障を落とすまでは、中央値 1 回、p90 3 回で、m = 10 と変わらなかった。同じ理由の故障を最初の実行で落とした割合は 24〜38% だった。

**試行の上限**（`--max-attempts 6 --tag max6`）

20 までの上限の 6 試行のままにすると、lond の水準では足りなかった（壊れる割合 0.02）。

| 試行の上限 | 方式 | 同じ理由の故障（中央値、p90、最初の実行） | 新しい理由の故障を最初の実行で落とした割合 | 落とせた故障 | 1000 回の誤報 |
|---:|---|---|---:|---:|---:|
| 6 | bonferroni | 2、3、39% | 100% | 100% | 0.135 |
| 6 | lond | 3、6、2% | 18% | 99.8% | 0 |
| 10 | bonferroni | 1、2、75% | 100% | 100% | 0.24 |
| 10 | lond | 2、3、39% | 100% | 100% | 0 |

- 6 試行では、新しい理由の故障でさえ、最初の実行で落とせたのは 18% で、残りは 2 回目の実行になった。同じ理由の故障は、持ち越しで落とせるが、p90 で 6 回の実行がかかった。
- 10 試行にすると、lond は 6 試行の bonferroni と同じ速さになった。増える試行は、実行あたり 0.607 から 0.617 にしか増えない。上限まで流すのは、壊れたテストだけだからだ。
- bonferroni は、上限を上げると誤報が増える（0.135 から 0.24）。1 回の実行の中で、誤報まで流し続けられるからだ。

**CLI で確かめる**

下の flaky-sim の lond の腕の DB を写し、`watches` の表を空にした（ここから列を始めたことにする）。cart.mjs を、sim の 30 回目と同じように壊して 2 回流した。

- 1 回目: 7 試行目で落とした。watch #1（LOND: 0.01 × γ(1) × 1）で、p = 3.5e-4 < 5.5e-4 だった。
  - sim の 30〜34 回目と同じコードなので、この前に 12 回の失敗がある。skip は 13（その 12 回と、見張りを始めた 1 試行目）で、残りの 6 試行を数えた。
- 2 回目: 1 試行目で落とした。note は `... and watch #1 raised an alarm on this code: a known break, not watched again` で、番号は増えなかった。
- `watches` の表には、番号 1 が結末 alarm、skip 13 で入った。

**シミュレーション**（`probes/flaky-sim.ts --arms quarantine,quarantine-bonferroni,retries --tag online`）

19〜21 と同じ 55 回を、2 つの見張りの腕で流した。lond の既定（quarantine、10 試行まで）と、20 の割り方（quarantine-bonferroni、6 試行まで）だ。結果は `results/flaky-sim-2026-12-10-online.{json,md}` にある。

- 誤報は、どちらの腕も 0 だった。flake で落ちた実行も、どちらも 0 だった（retries の腕は 7 回）。
- cart の故障（30 回目）は、lond の腕で、最初の実行の 8 試行目で落とした。
  - watch #1 で、1 試行目は見張りを始めた試行だ。残りの 7 試行で p = 4.5e-4 < 5.5e-4 だった（flake の率の上限は 33%）。
  - bonferroni の腕では、この回の cart は壊す前に隔離から出ていた。ふつうの失敗として落ちた。
- web の故障（46 回目）は、lond の腕で、最初の実行の 7 試行目で落とした。
  - watch #2 で、D = 1 なので水準は 2.4e-4 だった。始めた試行のあとの 6 試行のうち、4 試行が新しい理由だった。p = 2.2e-5。
  - bonferroni の腕は 4 試行目で落とした（p = 3.5e-4 < 1.7e-3、6 件で割った値）。
  - 最初の実行は、lond で 29.3s、bonferroni で 20.8s かかった。
- 2 回目からの実行は、どちらの腕も 1 試行目で落とした。lond の note は「watch #1（web では #2） raised an alarm on this code: a known break」になる。
- web の 5 回の合計は、lond で 47.7s、bonferroni で 39.1s だった。壊した 15 回の外は、102.2s と 103.3s で変わらなかった。
- 最初の版では、警報のあとも、実行のたびに新しい見張りを始めていた。2 回目からの実行も 5〜8 試行ずつ流し、web の 5 回に 135.4s かかった（bonferroni の腕は 40.2s）。この回は `results/flaky-sim-2026-12-10-online-rewatch.{json,md}` に残した。

限界:

- 上限 q は 95% の上側の値で、本当の率を下回る回もある。そのとき 1/p は e 値ではない（19、20 と同じ）。
- 新しい理由と知っている理由が混ざると、試行ごとの上限の積は、その並びの確率の上限ではあるが、厳密な e 値ではない。2 つの比を足すと 1 を超えうるからだ。19 と同じ近似にした。
- 故障がないと、水準は下がり続ける。番号は、見張りが始まったとき（1 試行目の失敗）に使い切る。ほとんどの見張りは次の試行で通って終わるが、その番号も戻らない。m = 10 で 1000 回の実行のあいだに、260 の番号を使った。
- γ は、足して 1 になるように無限の先まで配る。最初の 1000 の見張りでは 31% しか使わない。運用の期間が決まっているなら、そこまでで配り切るほうが故障を速く落とせる。23 で入れた（`--watch-period`）。
- lond の D は、誤報も数える。誤報が出ると、次の水準も上がる。FDR は抑えるが、誤報の回数そのものは抑えない。それが要るなら spend にする。
- 1 つの DB を順に使う前提だ。同じ DB の写しから別々に走る実行（並んで走る PR の CI など）は、同じ番号を使ってしまう。まとめると片方の行だけが残り、保証は崩れる。交互に取るのは、1 つの実行のシャードだけだ。→ 24 で、レーンとマージでの修復を入れた。
- 警報のあとは、そのコードでテストが一度通るまで、落ちるたびに実行を落とす。警報が誤報だったときは、flake の失敗でも落とし続ける。20 の割り方でも同じだった（同じコードの失敗を全部数えるので、次の実行の 1 試行目で落とす）。
- 持ち越すのは、通ったことのないコードの見張りだけだ。通ったことのあるコードで新しい理由で落ちた見張りは、その実行で終わる。
- 実行のたびにテストのコードが変わると、見張りを持ち越せない。新しいコードでは、新しい番号で見張りを始め直す。この場面では、1 回の実行の 10 試行で足りる水準でなければ、同じ理由の故障は落とせない。

### 23. 見張りの α を、運用の期間で配り切る（2026-12-10）

22 の γ(t) は、足して 1 になるように、無限の先まで配る列だ。最初の 1000 の見張りで使うのは α の 31% で、残りの 69% はそのあとのために取っておく。その分だけ水準は低く、260 番目の見張りで 1.6e-6 だった。運用の期間（たとえば 1 四半期の実行の回数）が決まっているなら、その中で使い切ればよい。

**どう配るか**（`src/flaky.ts` の `accruedAt`、`triageOf`。`--watch-period N`）

- 期間は、結果の DB の実行の回数で数える。N 回ごとに 1 つの期間だ。シャードに分けた実行は 1 回と数える（各シャードを 1/n 回）。27 で、時間（90 日、3 か月など）でも区切れるようにした。
- 期間の α は、少しずつ貯まる。最初の実行で 10%、そこから実行ごとに 0.9/N ずつで、N 回目で全部になる。
- 見張りは、始まったときに、貯まってまだ使っていない分の半分を取る。
  - 水準は α × その取り分だ。lond なら (D+1) を掛ける。D は、その期間の警報の数だ。
  - 同じ実行で次の見張りが始まると、残りの半分を取る。残りは 0 にならない。
- これで取り分は、期間に実際に来た見張りの数で、ほぼ等分になる。
  - 見張りが λ 回の実行に 1 回来るなら、見張りと見張りのあいだに 0.9/(λN) ずつ貯まる。取り分は、その量で落ち着く。
  - 見張りが来る割合を、前もって知る必要はない。期間の終わりに残るのは、最後の取り分ほどだ。
- シャードは、残っている分の 1/n を、それぞれの持ち分にする。合わせても、残りを超えない。
- 新しい期間は、α を初めから持つ。持ち越した見張りは、始まった期間の取り分と水準のままだ。
- 結果の DB の `watches` の表に、期間と取り分の列を足した。次の実行は、その期間に使った分と警報の数を、ここから読む。古い DB には、列を足して読む。
- note には取り分を書く。例: `under 3.0e-3 (watch #1, LOND: 0.01 × 3.0e-1 of period 1 × 1, 0 alarms before it in its period)`
- 既定は、期間なし（22 の γ）のままにした。期間を決めると、保証が「ずっと」から「期間ごと」に変わるからだ。
  - k 回の期間で、spend の誤報が 1 回でも出る確率は、最大で k·α になる。lond の FDR は、期間ごとに α 以下だ。
  - どこで区切るかは、運用で決めることだ。
- 持ち越した見張りの D は、始まったときの値を引き継ぐようにした。それまでの note は、いまの D を書いていた（水準は始まったときのものだった）。

**なぜ期間ごとに保証が成り立つか**

- 取り分は、その見張りが始まる前に分かっていること（実行の回数、使った分、警報の数）だけで決まる。
- 期間の取り分の合計は、貯まった分を超えないので、1 以下だ。
- 22 の証明は、γ(t) を固定の列から、この取り分に置き換えても同じに進む。
  - 1{t が警報}/R ≤ α·(取り分)·e_t が、どの結果でも成り立つ。R と D は、期間の中で数える。
  - 取り分は e_t より前に決まり、E[e_t | それまで] ≤ 1 なので、E[取り分·e_t] ≤ E[取り分] だ。
  - 足すと、FDR ≤ α·E[Σ 取り分] ≤ α になる。spend も同じだ。

**長い実行の列**（`probes/watch-online-mc.ts --periods 1000,250 --tag period`）

22 と同じ 1000 回の実行を、200 回繰り返した。方式に、期間 1000 回（全体で 1 つの期間）と 250 回（4 つ）を足した。結果は `results/watch-online-mc-2026-12-10-period.{json,md}` にある。

故障がないとき（壊れる割合 0）:

- どの方式も、誤報は 0 だった。
- 期間の α のうち使ったのは、期間 1000 回で 99.4%、250 回で 97.4% だった。
- 見張りの水準の中央値は、22 の 3.2e-6 から、期間 1000 回で 3.1e-5、250 回で 1.3e-4 になった。

故障があるとき:

| 壊れる割合 | 方式 | 1000 回の誤報 | 誤報が 1 回でも出た割合 | FDR | 同じ理由の故障（中央値、p90、最初の実行で落とした割合） | 故障を落とすまでの実行の p90 | 期間の始めの故障を最初の実行で落とした割合 | 増えた試行（実行あたり） | 水準の中央値 |
|---:|---|---:|---:|---:|---|---:|---:|---:|---:|
| 0.02 | bonferroni | 0.24 | 13% | 0.010 | 1、2、75% | 2 | 89% | 0.53 | – |
| 0.02 | spend | 0 | 0% | 0 | 2、4、23% | 3 | 76% | 0.66 | 3.0e-6 |
| 0.02 | spend / 1000 回 | 0 | 0% | 0 | 2、3、36% | 3 | 75% | 0.62 | 2.8e-5 |
| 0.02 | spend / 250 回 | 0 | 0% | 0 | 2、3、48% | 2 | 78% | 0.59 | 1.1e-4 |
| 0.02 | lond | 0 | 0% | 0 | 2、3、39% | 3 | 77% | 0.62 | 3.3e-5 |
| 0.02 | lond / 1000 回 | 0.005 | 0.5% | 0.0002 | 1、3、55% | 2 | 76% | 0.58 | 2.7e-4 |
| 0.02 | lond / 250 回 | 0.005 | 0.5% | 0.0002 | 1、3、58% | 2 | 80% | 0.57 | 3.5e-4 |
| 0.1 | bonferroni | 0.14 | 10% | 0.0014 | 1、2、75% | 2 | 87% | 1.00 | – |
| 0.1 | spend | 0 | 0% | 0 | 2、4、19% | 3 | 70% | 1.61 | 2.2e-6 |
| 0.1 | spend / 1000 回 | 0 | 0% | 0 | 2、3、33% | 3 | 69% | 1.45 | 2.0e-5 |
| 0.1 | spend / 250 回 | 0 | 0% | 0 | 2、3、45% | 2 | 77% | 1.31 | 8.4e-5 |
| 0.1 | lond | 0 | 0% | 0 | 2、3、47% | 2 | 75% | 1.29 | 1.1e-4 |
| 0.1 | lond / 1000 回 | 0.08 | 5.5% | 0.0008 | 1、2、66% | 2 | 74% | 1.11 | 9.1e-4 |
| 0.1 | lond / 250 回 | 0.06 | 4.0% | 0.0006 | 1、2、68% | 2 | 79% | 1.10 | 9.5e-4 |

期間の始めの故障: 期間の最初の 5% の実行で壊れたもの。期間のない方式では、1000 回の最初の 50 回だ（γ が大きいところ）。

- 期間で配ると、flake と同じ理由の故障を、最初の実行で落とせる割合が上がった。
  - lond は、39% から 55%（壊れる割合 0.02）、47% から 66%（0.1）になった。spend は、23% から 36%、19% から 33% だ。
  - lond の故障を落とすまでの p90 は、3 回から 2 回になった（壊れる割合 0.02）。
  - 増える試行は減った（lond で実行あたり 0.62 から 0.58、1.29 から 1.11）。故障を早く落とすので、壊れたテストを 10 試行ずつ流す実行が減るからだ。
- 誤報は、spend では期間で区切っても 0 だった。
- lond では、1000 回に 0.005〜0.08 回の誤報が出た（1 回でも出た割合は 0.5〜5.5%）。
  - FDR は 0.0002〜0.0008 で、α = 0.01 よりずっと少ない。
  - lond は警報のたびに次の水準を上げる（D+1）。水準が高いので、故障の多い期間では誤報も出やすくなる。
  - それでも、20 の割り方（0.14〜0.24 回）より少ない。
- 期間 250 回では、水準がさらに上がり、同じ理由の故障を最初の実行で落とせる割合は 45〜68% になった。代わりに、保証は 250 回ごとになる。1000 回で見ると、4 倍まで緩む。
- 期間の始めの故障は、期間 1000 回で 69〜76% を最初の実行で落とした。22 の列の始め（70〜77%）とほぼ同じだった。
  - 始めの 10% をなくしても（`--upfront 0`、`results/watch-online-mc-2026-12-10-period-upfront0.{json,md}`）、67〜75% で、差は小さかった。

**m = 50**（`--m 50 --reps 100 --periods 1000,250 --tag period-m50`）

- 期間 1000 回で、期間の α の 99.9% を使った。水準の中央値は、6.1e-7 から 6.3e-6 になった。
- lond の、同じ理由の故障を最初の実行で落とせた割合は、24% から 38%（0.02）、38% から 53%（0.1）になった。
- 誤報は、lond の期間 1000 回で 0.04〜0.1 回（1 回でも出た割合は 2〜5%）だった。FDR は 0.001〜0.0019 だ。
- ただし、期間の始めの故障は遅くなった。最初の実行で落とした割合は、63% から 55%（0.02）、71% から 66%（0.1）に下がった。
  - 見張りが実行ごとに 1.3 回来るので、始めの 10% はすぐ使い切る。そのあとは、実行ごとに 0.9/N しか貯まらない。22 の γ は、列の始めの見張りに大きく配る。
  - 期間を 250 回にすると、66%、71% で、22 と同じかそれ以上になった。

**CLI で確かめる**

22 と同じ DB の写し（それまでの実行は 55 回、`watches` は空）で、cart を壊し、`--watch-period 100` で 2 回流した。

- 1 回目は、期間 1 の 56 回目の実行だ。貯まっていたのは 0.1 + 0.9 × 56/100 = 0.604 で、watch #1 がその半分の 0.302 を取った。
  - 水準は 3.0e-3 で、6 試行目に落とした（p = 1.3e-3）。期間なしでは 5.5e-4 で、7 試行目だった（22）。
- 2 回目は、既知の故障として 1 試行目で落とした。
- `watches` の表には、期間 0、取り分 0.302 で入った。

限界:

- 期間の長さ N を途中で変えると、期間の番号（実行の回数 ÷ N）が変わる。使った分は番号ごとに数えるので、新しい番号の期間は α を初めから持つ。変えるなら、期間の区切りで変える。
- 実行の回数は、DB に記録した実行の数だ（`--no-record` の実行は数えない）。見張りの来ない実行も数える。
- シャードの持ち分は 1/n ずつだ。見張りの来ないシャードの持ち分は、その実行では使われない（次の実行に回る）。
- 保証は期間ごとだ。運用を続けると、誤報は期間の数だけ積もりうる。
- α は実行の回数に比例して貯まる。実行の多い日と少ない日で、時間あたりの取り分は偏る（27 で、時間で区切る期間を入れた）。
- 見張りが多いと、期間の始めの故障が遅くなる（m = 50）。期間の始めに渡す 10% は、見張りの数によらず同じだ。

### 24. 並んで走る実行どうしで、見張りの番号を分ける（2026-12-10）

22 と 23 は、1 つの DB を順に使う前提だった。実際の CI では、PR ごとの実行が、同じ DB の写し（キャッシュから戻したものなど）から同時に走り、あとで 1 つにまとめる。すると、3 つのことが起きる。

- 同じ番号: どの実行も「最後の番号の次」を取るので、同じ t を別々の見張りに使う。γ(t) を 2 回使ったことになる。
- 同じ取り分: 期間の残りを、どの実行も自分のものとして半分ずつ取る。
- 同じ見張りを 2 回続ける: 持ち越した見張りを、2 つの実行がそれぞれ続ける。水準を超える機会が 2 回あったことになる。

それまでの `db merge` は、番号ごとに 1 行だけを残した。使った α の一部が帳簿から消え、保証が崩れる。

**レーン**（`--watch-lane i/L`、`src/flaky.ts` の `laneSlot`、`streamOf`、`triageOf`）

並んで走りうる実行に、別のレーンを渡す。同じレーンの実行は、順に走る前提だ。

- 番号: レーン i は、t ≡ i (mod L) の番号だけを取る。
  - 最後の番号は、同じ L のほかのレーンの行を除いて数える。
  - シャードは、レーンの番号を交互に取る。
  - γ はそのままの t で引く。L 本を合わせても Σγ ≤ 1 のままだ。
- 期間: レーン i の残りは「貯まった分 / L − レーンが使った分」。
  - 使った分には、レーンを持たない行（古い行や、別の L の行）の取り分の 1/L も入れる。
  - 期間に 1/L を超えて使った分は、次の期間から引く。
- 持ち越し: 自分のレーンの見張りだけを続ける。
- D と既知の故障: 全部のレーンの警報を数える。D は少なく数えても保守的になるだけだ。
- `watches` の表に `lane`、`lanes`、`moved_from` の列を足した。古い DB の行は、レーン 1/1 として読む。

**マージでの修復**（`src/flaky.ts` の `mergeWatches`、`db merge`）

レーンを使わなくても、使い間違えても、保証が崩れないようにした。まとめるときに、二重に使った分を見つけて返す。

- 見張りの同一性は「始めた実行と、最初の番号」だ。動かした行は、`moved_from` に最初の番号を持つ。
- 同じ番号の別の見張り:
  - 入ってくる行を、そのレーンの空いた番号 t' に移す。
  - 期間なしなら、レーンの次の番号に借りの行（種類 `debt`、取り分は γ(その番号)）を置く。γ(t') と合わせて、元の γ(t) に届くまで置く。
  - 期間ありなら、移した行の取り分がそのまま期間の使った分に入る。超えた分は、次の期間から引く。
- 同時に続けた見張り:
  - 両方とも、相手の最後の実行を知らない（DB の invocations にない）なら、同時に続けた。
  - 強い方の結末（警報 > 通った > 未決）を残し、見張りは続ける。
  - 取り分を 1 つ、同じように借りで返す。
- 片方が相手の最後の実行を知っていれば、前後の関係だ。新しい方を取る。同じ DB を 2 回まとめても、何も変わらない。
- 借りの行は、警報でも未決でもない。D にも持ち越しにも入らず、番号を埋めるだけだ。
- `db merge` は、見つけたものを書き出す。例: `watch #1 (…) of b.db: another run at once took the slot; moved to #2, what it spent twice paid back`

最初は、同時に続けた見張りを打ち切っていた（split: 次の失敗で新しい見張りを始める）。続けても取り分 1 つで足りることが分かった（下）ので、続けるようにした。打ち切ると、次の失敗で始まる見張りが、番号と取り分をもう 1 つ使い、skip からやり直す。

**なぜ取り分 1 つで足りるか**

- DB は試行を順に持ち、マージは相手の試行を自分の試行の後ろに足す。実行が見るのは、写しにあった試行と、自分の試行だ。
- 水準を超えるかどうかは、skip のあとの最初の何試行かで決まる。
  - DB にその数だけ溜まったら、そのあとの実行はどれも同じ最初の試行を見る。順に走る実行と同じで、機会は 1 回だ。
  - 自分の試行で水準を超えうるのは、写しにまだ足りなかった実行だけだ。そういう実行どうしは、互いの試行を見ていない。つまり同時に走っていて、2 つ目から先はマージで見つかる。
- 見つかるたびに取り分を 1 つ返す。だから、使った取り分の合計は、帳簿（番号の γ、または期間の取り分）を超えない。22 の証明の Σγ ≤ 1 が、そのまま使える。

**CLI で確かめる**

22 と同じ DB の写し（それまでの実行は 55 回、`watches` は空）で cart を壊し、写しを 2 つ作って、それぞれで流した。

- レーンなし:
  - どちらの実行も watch #1（水準 5.5e-4）で、7 試行目に落とした。
  - `db merge` で片方を #2 に移した。借りの行を #3〜#9 に 7 行置いた。γ の合計は 0.0466 で、γ(1) − γ(2) = 0.0429 を覆う。
- レーン 1/2 と 2/2:
  - #1（水準 5.5e-4、7 試行目）と #2（1.2e-4、8 試行目）に分かれた。
  - マージで見つかったものは 0 だった。
- 同じ見張りを同時に続ける（`--watch-attempts 3`）:
  - 1 回目は、DB 本体で #1 を始め、決着しなかった。
  - その写し 2 つで、どちらも #1 を続け、決着しなかった。
  - まとめると「went on with it at once」を 1 つ見つけ、#2〜#9 に借り（γ(1) 分）を置いた。#1 は未決のまま続いた。
  - 次の実行は、それまでの 3 つの実行の失敗と合わせて数え、1 試行目に落とした（9 試行、p = 6.7e-6）。

**モンテカルロ**（`probes/watch-online-mc.ts --concurrent 1,2,4 --reps 100 --breaks 0,0.02 --periods 1000 --tag concurrent`）

- 22 と同じ世界で、1000 ラウンドを流し、100 回繰り返した。ラウンドごとに、c 本の実行を同じ写しから同時に流し、終わってからまとめる。
  - c 本は同じコードを流し、試行の乱数だけが違う。故障は、c 本全部に出る。
- まとめ方は 3 つだ。
  - none: それまでのまとめ方（番号ごとに 1 行）
  - repair: `mergeWatches`
  - lanes: k 本目をレーン k/c にして、`mergeWatches`
- 使った α: 見張りが実際に使った取り分の合計。同時に続けた見張りは、続けた実行の数だけ数える。
- 帳簿: 行が持つ分（期間なしは番号の γ の合計、期間ありは期間の取り分の合計）。
- c = 1 は 22、23 と同じ数になった（spend 2、4、23%、lond 2、3、39%、水準の中央値 3.0e-6、3.3e-5）。
- 結果は `results/watch-online-mc-2026-12-10-concurrent.{json,md}` にある。

壊れる割合 0.02、lond、4 本同時:

| 期間 | まとめ方 | 使った α（平均、最大） | 帳簿を超えた分（最大） | 同じ理由の故障（中央値、p90、最初のラウンド） | 20 ラウンドで落とした割合 | 水準の中央値 | 見つかった二重（ラウンドあたり） |
|---|---|---|---:|---|---:|---:|---:|
| なし | 1 本（c = 1） | 0.26、0.26 | 0 | 2、3、39% | 100% | 3.3e-5 | 0 |
| なし | none | 0.56、0.86 | 0.57 | 2、3、32% | 100% | 1.6e-5 | – |
| なし | repair | 0.27、0.42 | 0 | 2、2、31% | 100% | 1.3e-5 | 0.58 |
| なし | lanes | 0.31、0.32 | 0 | 2、2、38% | 100% | 2.9e-5 | 0 |
| 1000 回 | 1 本（c = 1） | 0.99、1.00 | 0 | 1、3、56% | 100% | 2.6e-4 | 0 |
| 1000 回 | none | 1.94、2.36 | 1.36 | 1、2、53% | 100% | 1.8e-4 | – |
| 1000 回 | repair | 0.99、1.06 | 0 | 2、18、39% | 94% | 1.0e-4 | 0.74 |
| 1000 回 | lanes | 0.97、0.99 | 0 | 1、2、58% | 100% | 2.4e-4 | 0 |

期間ありの「使った α」は、期間の α に対する割合だ。期間なしは、列全体（足して 1）に対する割合だ。

- none では、見張りが帳簿より多く使った。
  - 4 本同時、期間なしで、帳簿を最大 0.57 超えた。2 本同時でも 0.20 だ。
  - 期間 1000 回では、期間の α の 1.94 倍（最大 2.36 倍）を使った。帳簿にあるのは、そのうち 1 ほどだ。
  - 続ければ、帳簿が 1 に届く前に、実際には 1 を超える。保証は崩れている。
- repair では、使った分はいつも帳簿の中だった（超えた分は 0 以下）。
  - 期間なしでは、故障の落とし方は none と同じだった（p90 2〜3 ラウンド）。
  - 期間ありでは、4 本同時で、20 ラウンドで落とした割合が 94%（spend は 93%）に下がった。p90 は 18〜19 ラウンドだ。
    - どの実行も、同じ残りを自分のものとして半分ずつ取る。だから期間の使った分が貯まった分を超え、そのあとの見張りの取り分は 0 になる、と考えている。
    - 超えた分が貯まり直すまで、新しい見張りは水準を持てない。打ち切りをやめても、これは変わらなかった。
  - 2 本同時なら、落とした割合は 99.6% で、差は小さかった。
- lanes では、使った分は帳簿と同じで、期間の α も 0.97〜0.99 で 1 を超えなかった。
  - 故障を最初のラウンドで落とした割合は、3 つの中でいちばん高かった（38%、期間 1000 回で 58%）。
  - lond の水準の中央値も、いちばん高かった。D は警報の行の数だ。レーンでは同じ故障を各レーンの見張りが別々に見つけ、警報の行がレーンの数だけ残るからだと考えている（none では、同じ番号の行が 1 つにまとまる）。26 で、D を故障の数にした。
  - spend の水準の中央値は、none（1.4e-6）より低い 7.1e-7 だった。番号が L 個おきになる分だ。repair は 4.3e-7 で、借りが番号を使う分だけ、さらに低い。
- 誤報は、どのまとめ方でもほぼ 0 だった（1000 回の実行に 0〜0.005 回）。
  - none の帳簿の崩れは、この α では誤報の数に出なかった。水準が小さく、誤りの見張りが水準を超えることが稀だからだ。
  - 保証は最悪の場合の話で、MC で見えるのは帳簿の差だ。

**負荷を上げる**（`--concurrent 4 --breaks 0.1 --periods 250 --alpha 0.1 --tag concurrent-stress`）

結果は `results/watch-online-mc-2026-12-10-concurrent-stress.{json,md}` にある。

| 方式 | まとめ方 | 使った α（平均、最大） | 帳簿を超えた分（最大） | 20 ラウンドで落とした割合 | 同じ理由の故障（中央値、p90、最初のラウンド） | 1000 回の実行の誤報 | FDR |
|---|---|---|---:|---:|---|---:|---:|
| lond / 250 回 | none | 2.16、3.00 | 2.03 | 100% | 1、2、84% | 0.33 | 0.0033 |
| lond / 250 回 | repair | 0.98、1.20 | 0 | 92% | 1、17、59% | 0.36 | 0.0041 |
| lond / 250 回 | lanes | 0.92、0.99 | 0 | 100% | 1、2、87% | 0.47 | 0.0047 |

- none は、期間の α を平均 2.2 倍、最大 3.0 倍使った。
- repair と lanes は帳簿の中に収まった。repair の超えた分（最大 1.20）は、次の期間から引かれる。
- lanes の誤報が多いのは、水準が高いからだ（中央値 8.7e-3、none は 7.1e-3）。それでも FDR は 0.005 で、α = 0.1 よりずっと少ない。

限界:

- レーンの数 L は、同時に走りうる実行の数に合わせて決める必要がある（25 で、CI の番号から自動で決めるようにした）。
  - PR の番号から決めると、同じレーンの PR が同時に走ることがある。そのときはマージでの修復に頼るので、借りの分だけ水準が下がる。
  - 期間ありでは、その分だけ故障を落とすのも遅れる。
- lond の D は、警報の行の数だ。同じ故障を L 本のレーンが別々に見つけると、D は L 増える。保証は見張りの単位で成り立つが、故障の単位で数えると緩くなる（26 で、D を故障の数にした）。
- 期間ありのレーンは、レーンごとに 1/L しか持たない。使われないレーンの分は、その期間には使われない。
- マージでの修復は、前後の関係を invocations と行に書いた実行で判定する。invocations を消した DB では「同時」と取り違え、借りを余分に積む（安全側に外れる）。
- MC の c 本は同じコードを流す。PR ごとにコードが違う場合は、見張りの対象がずれるので、同じ番号の取り合いは減り、同時に続けることも減る。

### 25. CI の並びからレーンを自動で割り当てる（2026-12-10）

24 のレーンは、`--watch-lane i/L` で手で渡す必要があった。L を同時に走る実行の数に合わせ、同時に走る実行には別の i を渡す。CI の設定でそれをするのは難しい。PR 番号 mod L で決めると、同じレーンの PR が同時に走ることがある。

**考え方**（`src/flaky.ts` の `ciRunOf`、`laneCountOf`、`ciLaneOf`）

- CI は実行に通し番号をつける（`GITHUB_RUN_NUMBER` など）。同時に走るのは、番号の近い実行だ。
  - 実行 n にレーン (n − 1) mod W + 1 を渡す（ラウンドロビン）。続けて W 本までの実行は、別のレーンになる。
- W を決めるには、どの実行どうしが同時に走ったかを知る必要がある。
  - 各実行は、始めたときの写しになかった、自分より前の実行の番号を記録する（直近 64 本まで。invocations の `unseen`）。
  - そのうち、いま DB にある実行は、同時に走った。写しになかったのに、あとでまとめられたからだ。
  - DB にない実行は、取り消された、記録しなかった、などだ。同時に走ったとは数えない。
- 実行 m と、同時に走った n は、W が m − n を割り切るときに同じレーンになる。
  - 差が 1 だけなら W = 2、差が 1 と 2 なら W = 3 で分かれる。
  - 差が 1 と 3 なら（2 つ前は写しにあった）、W = 2 で足りる。W = 3 では 3 つ前と同じレーンになる。大きい W がいつも安全とは限らない。
- W は、直近 50 本のうち、同時に走った実行と同じレーンになる実行が 5%（2 本）以下になる、最小の数にする。
  - 大きい W には費用がある。同じ故障に、レーンの数だけ見張りが立つ。期間ありでは、レーンごとに期間の α の 1/W しか持たない。順に走るときも、見張りを続けられるのは W 本あとの同じレーンの実行だけだ。
  - だから最小にする。同時に走らない時期は W = 1（レーンなし）になる。
  - 5% を許すのは、外れた写しのためだ。古いキャッシュから戻した写しが 1 本あるだけで、W が 31 に跳ねないようにする。許した分は、24 のマージでの修復が返す。
- 並列のジョブ（同じ実行の中で同時に走る）は、レーンをさらに分ける。J 本のジョブの j 本目は、((n − 1) mod W)·J + j of W·J だ。W はジョブごとに学ぶ。
  - `--shard` を使うなら、ジョブは使わない。シャードは、レーンの番号を交互に取るからだ（24）。

**CLI**

- `--watch-lane auto`: 番号からレーンを決め、W は DB から学ぶ。`--watch-lane auto/W`: W を固定する。
- 番号は、`PTS_RUN_NUMBER`、`GITHUB_RUN_NUMBER`、`CI_PIPELINE_IID`（GitLab）、`BUILDKITE_BUILD_NUMBER`、`CIRCLE_BUILD_NUM`、`BUILD_NUMBER`（Jenkins）の順に探す。
- ジョブは、`PTS_JOB_INDEX`/`PTS_JOB_TOTAL`（0 から）、`CI_NODE_INDEX`/`CI_NODE_TOTAL`（GitLab の parallel、1 から）、`CIRCLE_NODE_INDEX`/`CIRCLE_NODE_TOTAL`、`BUILDKITE_PARALLEL_JOB`/`BUILDKITE_PARALLEL_JOB_COUNT`（0 から）の順に探す。GitHub Actions の matrix には環境変数がないので、`PTS_JOB_INDEX: ${{ strategy.job-index }}` と `PTS_JOB_TOTAL: ${{ strategy.job-total }}` を渡す。
- 番号がなければ（手元の実行）、レーンは 1/1 だ。
- `auto` でなくても、CI の実行は番号、ジョブ、レーン、`unseen` を invocations に記録する。あとで `auto` にしたときに、学ぶ履歴がある。
  - 古い DB は列を足して読む。`db merge` は列を名前で写すので、古い DB もまとめられる。
- 実行の始めに 1 行出す。自分のレーンの前の実行が DB になければ、それも書く（同時に走っているかもしれない）。
  - 例: `watch lane 2/2: run 108 (PTS_RUN_NUMBER), 2 lanes (learned: of the last 5 runs, 2 ran at once with an earlier one, 0 would share a lane with it); run 106 of its lane is not in the database (it may run at once: db merge pays back what both spend)`
- `db lanes`: 直近の実行と、それぞれが同時に走った実行、W ごとの「同時に走った実行とレーンを共有する実行」の数を出す（`--json` も）。

**CLI で確かめる**

24 と同じ DB の写し（それまでの実行は 55 回、`watches` は空）で cart を壊し、`PTS_RUN_NUMBER` をつけて流した。

- 101 と 102 を、同じ写しから同時に流した。
  - DB に CI の実行がまだないので、どちらもレーン 1/1 だ。どちらも watch #1 を取った。
  - `db merge` で、102 の見張りを #2 に移し、借りを #3〜#9 に置いた（24 と同じ）。
  - `db lanes` は「102 は 101 と同時に走った」とし、W = 2 を学んだ。
- 103 と 104 を、まとめた DB の写しから同時に流した。
  - 103 はレーン 1/2、104 は 2/2 になった。cart は既知の故障（#2 の警報）として、どちらも 1 試行で落ちた。
- cart のコードを変えて、105 と 106 を同時に流した。
  - 105 はレーン 1/2 で #11、106 は 2/2 で #10 を取った。どちらも 8 試行目に落とした。
  - マージで見つかった二重は 0 だった。
- 106 を消した写しで 108 を流すと、「run 106 of its lane is not in the database」と出た。

**モンテカルロ**（`probes/watch-online-mc.ts --bursts 4 --breaks 0.02 --periods 1000 --reps 30 --tag bursts`）

- 24 と同じ世界で、1000 ラウンドを 30 回繰り返した。ラウンドの実行は、同じ写しから同時に走り、ラウンドのあとでまとめる。
- 同時に走る数は、ラウンドごとに変える。
  - steady: 毎ラウンド 4 本（24 と同じ）
  - bursty: 1〜4 本
  - phases: 1 本の 200 ラウンドと、1〜4 本の 200 ラウンドを交互に
- 実行には通し番号をつけ、レーンの割り当て方を比べる。どれも、まとめるときは修復する。
  - repair: レーンなし
  - pr: 4 本のレーンから乱数で選ぶ（PR 番号 mod 4 の代わり）
  - lanes: 実行 n をレーン (n − 1) mod 4 + 1 にする（W を 4 に固定）
  - auto: W を学ぶ（`ciLaneOf`）
  - auto0: 同時に走った実行とレーンを共有する実行を、1 本も許さない
- 故障あたりの見張り: 壊れたテストのコードに立った見張りの数を、故障の数で割ったもの。
- 結果は `results/watch-online-mc-2026-12-10-bursts.{json,md}` にある。誤報は、どの組み合わせでも 0 だった。

lond、壊れる割合 0.02:

| 並び | レーン | 見つかった二重（ラウンドあたり） | 期間なし: 同じ理由の故障（中央値、p90、最初のラウンド） | 期間 1000 回: 同じ理由の故障 | 期間 1000 回: 20 ラウンドで落とした割合 | W（auto の平均） | 故障あたりの見張り（期間なし） |
|---|---|---:|---|---|---:|---:|---:|
| steady | repair | 0.59 | 2、2、28% | 2、19、35% | 94% | – | 4.20 |
| steady | pr | 0.20 | 2、3、31% | 1、2、55% | 100% | – | 4.62 |
| steady | lanes | 0 | 2、2、35% | 1、2、56% | 100% | – | 4.18 |
| steady | auto | 0.0005 | 2、2、35% | 1、2、55% | 99.7% | 4 | 4.18 |
| bursty | repair | 0.27 | 2、3、28% | 2、7、42% | 96% | – | 2.62 |
| bursty | pr | 0.09 | 2、3、31% | 1、3、53% | 100% | – | 3.13 |
| bursty | lanes | 0 | 2、4、33% | 1、3、55% | 100% | – | 3.13 |
| bursty | auto | 0.002 | 2、3、32% | 1、3、54% | 99.7% | 3.94 | 3.14 |
| phases | repair | 0.11 | 2、3、31% | 2、4、47% | 98.5% | – | 1.63 |
| phases | pr | 0.03 | 2、5、34% | 2、5、49% | 100% | – | 2.29 |
| phases | lanes | 0 | 3、7、36% | 1、6、52% | 99.8% | – | 2.68 |
| phases | auto | 0.003 | 2、4、34% | 1、4、50% | 100% | 2.37 | 2.06 |

- どの割り当てでも、見張りが使った分は帳簿の中だった（超えた分は最大 0）。期間の α の使用は、repair が 0.99〜1.00（最大 1.06。超えた分は次の期間から引く）、ほかは 0.97〜0.98 だった。
- steady と bursty では、auto は W = 4 を学び、lanes とほぼ同じ数になった。
  - 見つかった二重は、学ぶまでの最初のラウンドの分だけだった（ラウンドあたり 0.0005〜0.002）。pr は 0.09〜0.20 で、同じレーンの PR が同時に走るたびに修復に頼った。
- phases では、W を 4 に固定した lanes が遅かった。
  - 期間なしの p90 は 7 ラウンド（spend は 8）で、auto の 4（spend は 5）より長い。1 本ずつ走る時期にも、見張りを続けられるのは 4 本あとの実行だけだからだ。
  - 同じ故障に立つ見張りも、lanes の 2.68 に対して auto は 2.06 だった。auto の W は、静かな時期に 1 まで下がり、平均 2.37 だった。
  - repair は、期間なしなら故障を最も早く落とした（p90 3）。ただし二重をラウンドあたり 0.11 返し、期間ありでは 20 ラウンドで落とした割合が 98.5% に下がった。
- auto の期間ありで 99.7% にとどまったのは、steady と bursty の最初のラウンドのせいだと考えている。
  - DB に CI の実行がまだないので、最初のラウンドは 4 本ともレーン 1/1 で、期間の残りをそれぞれ半分ずつ取る。
  - 次のラウンドから W = 4 になると、各レーンはその使いすぎの 1/4 を背負う。貯まった分が追いつくまで、新しい見張りの取り分は 0 になる。4 本とも見張りを始めていれば、計算では約 28 ラウンドだ。
  - 最初から並んで走るのが分かっているなら、`--watch-lane auto/4` で W を渡せば避けられる。
- auto0 は auto とほぼ同じだった。見つかった二重は 0.0004〜0.0006 と少なく、W は少し大きい（3.99、2.47）。MC には外れた写しがないので、5% を許す効き目はここでは見えない。

**負荷を上げる**（`--bursts 4 --breaks 0.02 --alpha 0.1 --periods 250 --reps 30 --tag bursts-stress`）

結果は `results/watch-online-mc-2026-12-10-bursts-stress.{json,md}` にある。lond / 250 回:

| 並び | レーン | 使った α（平均、最大） | 帳簿を超えた分（最大） | 見つかった二重（ラウンドあたり） | 20 ラウンドで落とした割合 | 同じ理由の故障（中央値、p90、最初のラウンド） | FDR | W（auto の平均） | 故障あたりの見張り |
|---|---|---|---:|---:|---:|---|---:|---:|---:|
| steady | repair | 0.98、1.12 | 0 | 0.70 | 95% | 1、11、62% | 0.0055 | – | 4.97 |
| steady | pr | 0.90、1.01 | 0 | 0.19 | 100% | 1、2、79% | 0.0052 | – | 4.16 |
| steady | lanes | 0.90、0.98 | 0 | 0 | 100% | 1、2、79% | 0.0053 | – | 4.06 |
| steady | auto | 0.90、0.98 | 0 | 0.0005 | 100% | 1、2、79% | 0.0053 | 4 | 4.06 |
| bursty | repair | 0.98、1.10 | 0 | 0.30 | 98% | 1、4、66% | 0.0082 | – | 2.87 |
| bursty | pr | 0.90、1.01 | 0 | 0.08 | 100% | 1、2、75% | 0.0060 | – | 2.72 |
| bursty | lanes | 0.90、0.97 | 0 | 0 | 100% | 1、2、78% | 0.0054 | – | 2.67 |
| bursty | auto | 0.90、0.97 | 0 | 0.0019 | 100% | 1、2、78% | 0.0055 | 3.94 | 2.68 |
| phases | repair | 0.98、1.05 | 0 | 0.12 | 99% | 1、3、73% | 0.0136 | – | 1.69 |
| phases | pr | 0.90、0.98 | 0 | 0.03 | 100% | 1、3、76% | 0.0141 | – | 1.80 |
| phases | lanes | 0.91、0.97 | 0 | 0 | 100% | 1、5、76% | 0.0141 | – | 1.91 |
| phases | auto | 0.93、0.99 | 0 | 0.0025 | 100% | 1、2、76% | 0.0173 | 2.37 | 1.71 |

- どの割り当てでも、使った分は帳簿の中だった。FDR は 0.017 以下で、α = 0.1 よりずっと少ない。
- 傾向は α = 0.01 と同じだった。auto は steady と bursty で lanes と同じ数になり、phases では故障を落とすまでの p90 が lanes の 5 ラウンドから 2 ラウンドになった。
- auto0（同時に走った実行とレーンを共有する実行を 1 本も許さない）は、見つかった二重が 0.0004〜0.0006 と少なく、ほかはほぼ auto と同じだった。

限界:

- `GITHUB_RUN_NUMBER` はワークフローごとの番号だ。DB を共有するワークフローが複数あると、番号が重なる。`PTS_RUN_NUMBER` で 1 つの列にするか、DB を分ける。
- 再実行（`GITHUB_RUN_ATTEMPT` > 1）は、元の番号のレーンを使う。そのあとの同じレーンの実行と同時に走りうるが、学習には入らない（写しにある元の実行と区別しない）。修復が返す。
- 学ぶのは過去の並び方だ。急に混むと、最初の数ラウンドは W が足りず、修復に頼る。期間ありでは、上のとおり、しばらく取り分が 0 になる。
- 同時に走る写しどうしが、別の W を学ぶことがある（写しの中身が違うため）。W の違うレーンは、同じ番号を取りうる。修復が返す。
- W が変わると、それまでのレーンの未決の見張りは続けられない。次の失敗で、新しい見張りが立つ。
- 一部のシャードだけがまとまった実行も、DB に「ある」とみなす。残りのシャードとは同時に走りうる。
- MC は、同じラウンドの実行が同時に走り、ラウンドどうしは重ならない形だけを見た。実際の CI では、長い実行が次のラウンドとも重なる。そのときも、写しになかった実行として記録され、W に入る。

### 26. 同じ故障をレーンごとに数える D を、故障の単位にまとめる（2026-12-11）

lond の水準は α·γ(t)·(D+1) で、D はそれより前の警報の数だった（22）。24 のレーンでは、同じ故障を各レーンの見張りが別々に見つけ、警報の行がレーンの数だけ残る。L 本のレーンが 1 つの故障を見つけると D は L 増え、以後の見張りの水準も上がる。

- 保証は、見張りの単位（警報の行のうちの誤報の割合）では成り立つ。
- 故障の単位（警報の出た故障のうちの、誤報の故障の割合）では成り立たない。1 つの誤報が、本物の故障の L 本の警報で薄まるからだ。使う人が数えるのは、行ではなく故障だ。

**考え方**（`src/flaky.ts` の `streamOf`、`triageOf`）

- 故障を、テスト、variant、コード（sources の digest。21）の組とする。同じ組の警報は、どのレーンや、同時に走ったどの実行が出しても、1 つの故障だ。
- D は、その見張りより前に警報の出た故障の数にする。
  - 同じ実行の中で先に警報を出したテストも、故障として足す。DB にすでにある故障なら足さない。
  - 期間ありでは、期間の中の故障を数える（23）。
  - sources のない行（カバレッジがない）は、テストと variant だけでまとめる。少なく数えるので、保守的だ。
- なぜ保証が残るか:
  - 見張りの単位: e-LOND の証明が使うのは「見張り t が警報を出すとき、警報の総数 R は D + 1 以上」だけだ。D を少なく数えても、この不等式は崩れない。だから FDR ≤ α は残る。
  - 故障の単位: 誤報の故障ごとに、最初の警報だけを足す。その見張りの D は、それより前の故障の数なので、警報の出た故障の総数は D + 1 以上だ。項は α·γ(t)·e_t 以下で、γ はレーンをまたいでも別の番号に配るので、足して α 以下になる。
  - D を警報の行で数えると、L 本の行が 1 つの故障にしかならないので、故障の総数が D + 1 以上とは言えない。故障の単位の保証はなくなる。
- 費用: D が小さいぶん、水準が下がる。故障を最初のラウンドで落とす割合が下がる。
- 比べるために、`streamOf(..., { count: 'watches' })` で前の数え方に戻せる（CLI にはつけていない）。注は「2 breaks alarmed before it」のように、故障の数を出す。

**CLI で確かめる**

25 で使った DB の写しを使った。警報の行は 4 つあり、cart の 2 つの故障のものだ。

- 101 と 102 が同時に見つけたコード A の故障（#1、#2）
- 105 と 106 が同時に見つけたコード B の故障（#10、#11）

cart のコードを 3 回目に変え、`PTS_RUN_NUMBER=110 --watch-lane auto` で流した（レーン 2/2）。

- 見張りは #12 で、注は「LOND: 0.01 × γ(12) × 3, 2 breaks alarmed before it」だった。水準は 1.0e-4。
- 行で数えると × 5 で、1.7e-4 になる。

**モンテカルロ**（`probes/watch-online-mc.ts --concurrent 4 --breaks 0.02 --periods 1000 --reps 50 --d-by watches,breaks --merges repair,lanes --corrections lond --tag dunits`）

- 24 と同じ世界で、4 本の実行を同じ写しから同時に流し、ラウンドごとにまとめた。1000 ラウンドを 50 回繰り返した。
- `--d-by` で D の数え方を比べる。
  - watches: 警報の行
  - breaks: 故障
- 故障の単位の FDR も出す。誤報の故障（テストと、そのコードの版）を、警報の出た故障で割ったものだ。
- 結果は `results/watch-online-mc-2026-12-11-dunits.{json,md}` にある。誤報は、どの組み合わせでも 0 だった。

lond、壊れる割合 0.02、α = 0.01:

| 期間 | まとめ方 | D の数え方 | 終わりの D: 警報の行、故障 | 同じ理由の故障（中央値、p90、最初のラウンド） | 水準の中央値 | 20 ラウンドで落とした割合 |
|---|---|---|---|---|---:|---:|
| なし | repair | watches | 61.2、20.4 | 2、2、33% | 1.4e-5 | 100% |
| なし | repair | breaks | 58.3、20.3 | 2、2、24% | 4.9e-6 | 100% |
| なし | lanes | watches | 81.2、20.4 | 2、2、40% | 2.9e-5 | 100% |
| なし | lanes | breaks | 81、20.4 | 2、2、31% | 7.9e-6 | 100% |
| 1000 回 | repair | watches | 62.4、18.8 | 2、17、41% | 9.9e-5 | 93% |
| 1000 回 | repair | breaks | 60.6、18.8 | 2、18、36% | 5.4e-5 | 93% |
| 1000 回 | lanes | watches | 79.8、20.4 | 1、2、59% | 2.3e-4 | 100% |
| 1000 回 | lanes | breaks | 80.3、20.4 | 1、2、50% | 8.4e-5 | 100% |

- 行で数えた D は、lanes で故障の 4 倍、repair で 3 倍だった。
  - lanes では、4 本のレーンがそれぞれ同じ故障に警報を出す。
  - repair では、同じ見張りを同時に続けた実行の行が、マージで 1 つにまとまる（24）。
- 故障で数えると、水準の中央値は 1.8〜3.7 倍下がった。
- 故障を最初のラウンドで落とす割合は、5〜9 ポイント下がった（lanes で 40% から 31%、59% から 50%）。中央値と p90 は、ほぼ変わらない。
- 期間ありでは、使った α は変わらない（0.97、0.99）。取り分は bank の半分なので、D の数え方には依らない。D は取り分に掛けるだけだ。

**負荷を上げる**（`--concurrent 4 --breaks 0.1,0.3 --alpha 0.1 --periods 250 --reps 50 --d-by watches,breaks --merges repair,lanes --corrections lond --tag dunits-stress`）

結果は `results/watch-online-mc-2026-12-11-dunits-stress.{json,md}` にある。

| 壊れる割合 | 期間 | まとめ方 | D の数え方 | 誤報（1000 回の実行あたり） | FDR（行） | FDR（故障） | 同じ理由の故障（中央値、p90、最初のラウンド） | 水準の中央値 |
|---:|---|---|---|---:|---:|---:|---|---:|
| 0.1 | なし | repair | watches | 0.005 | 0 | 0.0002 | 1、2、62% | 5.1e-4 |
| 0.1 | なし | repair | breaks | 0 | 0 | 0 | 2、2、49% | 1.5e-4 |
| 0.1 | なし | lanes | watches | 0.025 | 0.0003 | 0.0011 | 1、2、69% | 1.0e-3 |
| 0.1 | なし | lanes | breaks | 0 | 0 | 0 | 1、2、55% | 2.6e-4 |
| 0.1 | 250 回 | repair | watches | 0.37 | 0.0043 | 0.0165 | 1、17、59% | 3.2e-3 |
| 0.1 | 250 回 | repair | breaks | 0.12 | 0.0014 | 0.0054 | 1、18、55% | 1.4e-3 |
| 0.1 | 250 回 | lanes | watches | 0.515 | 0.0053 | 0.0203 | 1、2、88% | 8.6e-3 |
| 0.1 | 250 回 | lanes | breaks | 0.145 | 0.0015 | 0.0058 | 1、2、81% | 2.8e-3 |
| 0.3 | なし | repair | watches | 0.025 | 0.0001 | 0.0003 | 1、2、65% | 8.6e-4 |
| 0.3 | なし | repair | breaks | 0.005 | 0 | 0.0001 | 1、2、54% | 2.4e-4 |
| 0.3 | なし | lanes | watches | 0.075 | 0.0003 | 0.0010 | 1、2、73% | 1.9e-3 |
| 0.3 | なし | lanes | breaks | 0.015 | 0.0001 | 0.0002 | 1、2、64% | 4.7e-4 |
| 0.3 | 250 回 | repair | watches | 0.595 | 0.0026 | 0.0102 | 1、20 で落ちない、53% | 2.8e-3 |
| 0.3 | 250 回 | repair | breaks | 0.12 | 0.0005 | 0.0021 | 2、20 で落ちない、48% | 1.1e-3 |
| 0.3 | 250 回 | lanes | watches | 0.98 | 0.0033 | 0.0130 | 1、2、89% | 1.6e-2 |
| 0.3 | 250 回 | lanes | breaks | 0.23 | 0.0008 | 0.0031 | 1、2、80% | 4.5e-3 |

- 行で数えると、故障の単位の FDR は、行の単位の約 4 倍だった（lanes の 250 回で 0.0053 と 0.0203）。
  - 誤報は 1 本のレーンの 1 行だけだが、本物の故障は 4 本のレーンの 4 行になる。行の単位では、誤報がその分だけ薄まって見える。
  - どれも α = 0.1 よりずっと少ない。故障の単位の保証がなくなるのは最悪の場合の話で、この世界では超えなかった。
- 故障で数えると、期間ありの誤報は 1/3〜1/5 になった（lanes の 250 回で、1000 回の実行あたり 0.515 から 0.145、0.98 から 0.23）。故障の単位の FDR は 0.0058 以下だった。
- 費用は α = 0.01 と同じ形だ。最初のラウンドで落とす割合が 4〜14 ポイント下がり、水準の中央値は 2〜4 倍下がった。中央値は repair の 2 つで 1 から 2 ラウンドになり、p90 はほぼ変わらなかった。repair は、期間ありでは D の数え方によらず遅い（p90 17〜18 ラウンド、または 20 ラウンドで落ちない）。24 の、同じ残りを取り合う問題だ。

限界:

- 故障はコードの版ごとだ。直したつもりで、別のコードでまた壊れたものは、別の故障として数える。故障の単位の FDR も、版ごとに数える。
- sources のない行は、テストと variant だけでまとめる。別のコードの故障も 1 つに数えるので、D は少なめになる（保守的）。
- 順に走る 1 本の列の MC（22、23 の `simulate`）は変えていない。1 本の列では、警報を出したコードは既知の故障として落とし、新しい見張りを立てない（22）。だから行と故障の差は小さいと考えている（測っていない）。
- 誤報の故障を数えるのは MC だけだ。CLI は、どの警報が誤報かを知らない。

### 27. 見張りの期間を、時間で区切る（2026-12-11）

23 の期間は、実行の回数で数えた。運用で決めるのは「1 四半期」のような時間なので、それを実行の回数で近似していた。

- 実行の数は一定ではない。90 日の実行の数を目安に N を決めても、混む四半期では期間が 2 つ終わり、α を 2 回使う。静かな四半期では、期間の半分ほどしか貯まらない。
- 混み具合が一定でも、実行の数は日ごとに揺れる。だから期間の切れ目は、四半期の切れ目から少しずつずれる。

**考え方**（`src/flaky.ts` の `periodAt`、`accruedOf`、`streamOf`）

- `--watch-period` に、時間を渡せるようにした。
  - `24h`、`90d`、`12w`: その長さの期間
  - `3mo`、`1y`: カレンダーの月（UTC）の期間
  - 数だけを渡すと、前と同じく実行の回数だ。
- 起点は `--watch-period-from` で決める。既定は 1970-01-01 で、`3mo` は暦の四半期（1、4、7、10 月から）、`1y` は暦年になる。
- 実行がどの期間にいるかは、実行の時刻で決める。時刻は、実行を始めたときだ。リプレイやテストのために、`PTS_NOW`（ISO の時刻か ms）でも渡せる。
- 期間の α は、経った時間で貯まる。始まりに 10%、残りは終わりまで時間に比例して貯まる。
- 見張りは、貯まってまだ使っていない分の半分を取る（23 と同じ）。
  - レーン（24）はその 1/L、シャードは 1/n を持つ。
  - 前の期間に使いすぎた分は、次の期間から引く。何も使わなかった期間は、1 つ分を返す。
- DB の `period` の列には、起点から数えた期間の番号を書く。表の形は変わらない。
- 実行の始めに 1 行出す。
  - 例: `watch the period from 2026-10-01 to 2027-01-01: 77% gone by, 0.795 of its α accrued, 0.000 spent`
  - note でも、期間を始まりの日で書く。例: `LOND: 0.01 × 4.0e-1 of the period from 2026-10-01 × 1`

**なぜ保証が残るか**

- 取り分は、それより前の行と、実行の時刻だけで決まる。どちらも e_t より前に決まるので、23 の証明がそのまま使える。
- 時計が狂っていても、期間の 1 は超えない。
  - 各実行は、自分の時刻までに貯まった分から、使った分を引いた残りの半分しか取らない。
  - だから使った分の合計は、どれかの実行が見た「貯まった分」以下で、1 以下だ。
  - 時計が進んでいる実行は、先の分を前借りする。あとの実行は、時間が追いつくまで取り分が 0 になる。
  - 時計が遅れている実行は、小さい取り分で見張る。
  - 時計が期間の境目をまたいで外れると、別の期間の取り分を使う。それはその期間の帳簿に入るので、その期間の 1 も超えない。
- 保証は期間ごとだ。何回実行しても、1 四半期に使う α は 1 つになる。

**CLI で確かめる**

25 の DB の写しで、cart のテストを壊したコードを 4 回流した（`--watch-period 3mo`）。毎回コードを変え、`PTS_NOW` で時刻を変えた。

| 回 | `PTS_NOW` | 出た 1 行（期間、経った割合、貯まった分、使った分） | 見張りの水準 | 結果 |
|---|---|---|---|---|
| 1 | 2026-12-11 | 2026-10-01〜2027-01-01、77%、0.795、0 | 0.01 × 0.40 × 1 = 4.0e-3 | 6 試行で落とした |
| 2 | 2026-12-11 01:00 | 同じ期間、77%、0.795、0.397 | 0.01 × 0.20 × 2 = 4.0e-3（D = 1） | 6 試行で落とした |
| 3 | 2027-01-02 | 2027-01-01〜2027-04-01、1%、0.110、0 | 0.01 × 0.055 × 1 = 5.5e-4（D は期間で 0 から） | 7 試行で落とした |
| 4 | 2026-10-02（時計が遅れた） | 2026-10-01〜2027-01-01、1%、0.110、0.596 | 0（貯まった分を、もう使い切っている） | 10 試行とも落ちたが、免除した（実行は通った） |

- 4 回目は、時計が遅れた実行だ。期間の 1 を超えないかわりに、故障を見逃した。
- `--watch-period 90d --watch-period-from 2026-01-01` では、期間は 2026-09-28〜2026-12-27 になった。`1y` をレーン 2/3 で流すと、貯まった分の 1/3（0.316）を持った。
- 長さの書き方の誤り（`2.5mo`、`30m`）、実行の回数の期間と起点の組み合わせ、日付でない起点や `PTS_NOW` は、エラーにした。

**モンテカルロ**（`probes/watch-online-mc.ts --calendar steady,growth,lumpy --breaks 0.02 --reps 200 --tag calendar`）

- 22 と同じ世界で、実行に時刻をつけた。360 日のあいだ、毎日ポアソン分布の数の実行が順に走る。
- 混み方は 3 通りにした。
  - steady: 1 日 5 回
  - growth: 2.5 回から 10 回へ増える
  - lumpy: 四半期ごとに 2、10、5、3 回
- 期間は 3 通りを比べた。
  - なし
  - 450 回（90 日の実行の数の平均。混み具合から N を決めた場合）
  - 90 日
- 四半期は、始めから 90 日ずつの 4 つだ。四半期ごとに、そこで始まった見張りの取り分の合計（使った α）と、誤報を数えた。
- 結果は `results/watch-online-mc-2026-12-11-calendar.{json,md}` にある。

壊れる割合 0.02、α = 0.01:

| 混み方 | 期間 | 四半期の実行 | 四半期に使った α（平均、最大） | 1 を超えた四半期 | spend: 最初の実行で落とした割合（全体、静かな四半期、混んだ四半期） | lond: 同じ | 水準の中央値（spend） |
|---|---|---:|---|---:|---|---|---:|
| steady | 450 回 | 450 | 0.996、1.238 | 41% | 43% | 57% | 6.3e-5 |
| steady | 90 日 | 450 | 0.985、0.999 | 0% | 43% | 56% | 6.1e-5 |
| growth | 450 回 | 562 | 1.240、2.014 | 70% | 43%、41%、43% | 56%、52%、57% | 6.3e-5 |
| growth | 90 日 | 562 | 0.988、0.999 | 0% | 40%、43%、40% | 55%、55%、55% | 4.5e-5 |
| lumpy | 450 回 | 451 | 1.000、2.157 | 34% | 43%、43%、44% | 57%、56%、57% | 6.3e-5 |
| lumpy | 90 日 | 451 | 0.979、0.999 | 0% | 41%、48%、38% | 55%、57%、54% | 4.8e-5 |

- 実行の回数の期間は、四半期の 34〜70% で α を 1 より多く使った。
  - 最大は growth で 2.01、lumpy で 2.16 だった。混んだ四半期に、期間が 2 つ終わったからだ。
  - steady でも 41% の四半期で 1 を超えた（最大 1.24）。実行の数の揺れで、期間の切れ目が四半期の切れ目からずれるからだ。
- 時間の期間は、どの四半期でも 1 以下だった（最大 0.999）。
- 時間の期間は、静かな四半期に α を多く、混んだ四半期に少なく回した。
  - spend の lumpy では、最初の実行で落とした割合が、静かな四半期で 43% から 48% に上がり、混んだ四半期で 44% から 38% に下がった。lond では差は 3 ポイント以内だった。
  - growth では全体が 43% から 40% に下がった。実行の回数の期間は、1 四半期に平均 1.24 の α を使っていたからだ。
  - 故障を落とすまでの中央値と p90 は、どれも同じだった（spend は 2 回、3 回。lond は 1 回、3 回）。
- 誤報は、lond で 800 の四半期に 1〜3 回だった。spend では 0 だった。

**負荷を上げる**（`--calendar steady,growth,lumpy --breaks 0.02,0.1 --alpha 0.1 --reps 200 --tag calendar-stress`）

結果は `results/watch-online-mc-2026-12-11-calendar-stress.{json,md}` にある。spend の保証は「1 つの期間に 1 回でも誤報が出る確率 ≤ α」だ。lond の保証は FDR ≤ α だ。

| 混み方 | 壊れる割合 | 期間 | 四半期に使った α（最大） | spend: 誤報が出た四半期 | lond: FDR | spend: 最初の実行（静か、混む） |
|---|---:|---|---:|---:|---:|---|
| steady | 0.02 | 450 回 | 1.238 | 0.0037 | 0.0125 | 64% |
| steady | 0.02 | 90 日 | 1.000 | 0.0088 | 0.0125 | 64% |
| growth | 0.02 | 450 回 | 2.014 | 0.0050 | 0.0110 | 63%、63% |
| growth | 0.02 | 90 日 | 0.999 | 0.0100 | 0.0087 | 65%、59% |
| lumpy | 0.02 | 450 回 | 2.151 | 0.0037 | 0.0124 | 64%、64% |
| lumpy | 0.02 | 90 日 | 0.999 | 0.0037 | 0.0107 | 70%、56% |
| lumpy | 0.1 | 450 回 | 2.156 | 0.0063 | 0.0078 | 62%、61% |
| lumpy | 0.1 | 90 日 | 0.999 | 0.0075 | 0.0074 | 68%、53% |

- どれも α = 0.1 よりずっと少ない。四半期あたりの α が 2 倍になっても、この世界では誤報の数に差は出なかった（どの行も、800 の四半期で 3〜9 回。揺れの範囲だ）。保証が崩れるのは最悪の場合の話だ。
- 静かな四半期と混んだ四半期の差は、α = 0.01 より大きかった（lumpy の spend で 70% と 56%）。

限界:

- 時計に頼る。時計が遅れた実行は取り分が小さく、遅れが大きいと 0 になって故障を見逃す（CLI の 4 回目）。CI の機械の時計が NTP で合っている前提だ。
- 期間の長さや起点を途中で変えると、期間の番号が変わる。前の番号で使った分は、同じ番号の期間にしか入らない。たまたま番号が重なれば多めに数え、重ならなければ数えない。保証は、1 つの区切り方の期間ごとに成り立つ。
- 実行のない時間にも、α は貯まる。長い休みのあとの最初の見張りは、大きな取り分（残りの半分）を取る。休みが期間の終わりにかかると、その分は使われずに消える。
- 混んだ四半期では、実行の回数の期間より水準が低くなる。実行の回数の期間は、その四半期に α を 2 つ使っていたからだ。
- 月の長さは 28〜31 日なので、`3mo` の期間は 90〜92 日になる。貯まる速さは、期間ごとに少し違う。時刻は UTC で数える。
- MC は、実行が順に走る形だけを見た。並んで走る実行（24〜26）では、レーンが貯まった分の 1/L を持つ。この形は MC では確かめていない（CLI の `1y` とレーン 2/3 で確かめた）。

### 28. sources を行の粒度にする（2026-12-11）

21 の digest は、テストが触るファイルの blob hash から作った。触るファイルの中なら、どんな変更も新しいコードになる。

- コメント、空行、インデント（21 の 42 回目の変更は、cart.mjs のコメントだった）
- そのテストが呼ばない関数の変更、呼ばない関数の追加
- 同じテストのファイルの、ほかのテストの本体

新しいコードになると、同じコードの証拠（18）が途切れ、隔離中のテストが落ちれば見張り（19）が流し直す。

**どう作るか**（`src/blocks.ts`、`src/sources.ts` の `testSourcesOf`、`src/affected.ts` の `recordRun`）

- JS/TS のファイルを、ファイルの先頭の文（ブロック）に分ける。
  - 列 0 から始まるコードの行が、ブロックを始める。閉じ括弧、続きの行（`.then(`、`&&`、`?` など）、コメントは始めない。デコレーター（`@x`）は次のブロックに付く。
  - ブロックの id は、最初の行の `( = { : < ;` の手前までだ（`export function total`、`class Cart extends Base`）。最初の引数が文字列のリテラルの呼び出しは、その文字列も付ける（`test 'reserves stock'`、`app.get '/cart'`）。同じ id の 2 つ目からは `#2` を付ける。
  - ブロックの中身は、コメント、空行、前後の空白を除いた行だ。digest は中身から作り、id は、どのブロックを入れるかを決めるだけだ。
- テストの digest は、触る JS/TS のファイルごとに、次のブロックの中身から作る。
  - そのテストが走らせたブロック: カバレッジが行を 1 つでも走らせたもの。V8 では、呼ばれていない関数の行は走らない（関数を宣言する行も、関数が呼ばれた数で決まる。14）。
  - コードの行のないブロック: import と re-export。何を読み込むかは、どのテストにも効く。
  - 新しいブロック: カバレッジを取ったときのファイル（coverage-map の写し）になかったもの。ファイルを読み込むだけで走る文かもしれないので、新しいコードにする。関数の宣言（`function`、`export function`）だけは除く。呼ぶ側を変えなければ走らないからだ。次の実行のカバレッジが、走ったかどうかを決める。
  - テストのファイル（unit）は、カバレッジが挙げなければ、全部のブロックを使う。ただし、ほかのテストを宣言するブロックは除く（先頭の `test` / `it` / `describe` の呼び出しで、タイトルのリテラルがそのテストの名前のどれでもないもの）。そのテストのブロックが見つからなければ（ループの中で作るタイトルなど）、全部のブロックを使う。
  - 共有のファイル（21）も、JS/TS ならコメントを除いた全部のブロックを使う。
  - JS/TS 以外のファイルは、21 と同じく blob hash を使う。
- 走らせたブロックは、coverage-map の `blocks` に覚える。
  - 同じテストのファイルのあいだは、前の実行のものと合わせる（和）。flaky なテストが一部の実行でだけ別の関数を呼んでも、digest は入れ替わらない。
  - ファイルからなくなったブロックは外す。テストのファイルが変わったら、その実行の分からやり直す。
  - `blocks` のない前の map では、写しと行から求める。
- `--sources-by lines` が既定だ。`files` は 21 のファイル全体の digest で、前の名前の `tests` も受ける。`suite` は suite の digest だ。

**なぜ行ではなくブロックか**

- 走った行の集合は、flaky なテストでは実行ごとに変わる。分岐の片方しか通らない実行があるからだ。行で digest を作ると、同じコードでも digest が入れ替わり、18 の証拠が途切れる。ブロックの集合は、一部の実行でだけ別の関数を呼ぶのでなければ変わらない。それも和で吸収する。
- 走った行の中身だけでは、走ったブロックの中の、まだ走っていない行の変更を見落とす（`if` の片方に足した行など）。ブロックの中身なら、走った関数の中のどこを変えても新しいコードになる。
- 行の対応づけ（diff、14 の `linePairs`）が要らない。ブロックは id で、そのときのファイルから取り出す。

**新しいコードにならない変更**

テストの digest が変わらないのは、次の変更だけだ。

- コメント、空行、インデント、行末の空白
- そのテストが走らせたことのないブロックの中身（呼ばない関数）
- 新しい関数の宣言（呼ぶには、走らせたブロックか、テストのファイルを変える）
- 同じテストのファイルの、ほかのテストのブロック（タイトルのリテラルで見分けられるもの）
- TS の `interface` と `type` の中身（走らないので、走らせたブロックに入らない。限界を参照）

走らせたブロックの中身、import、走らせたブロックを消すこと（中身が digest から抜ける）、宣言でない新しいブロックは、新しいコードになる。

**実際の編集のリプレイ**（`probes/sources-replay.ts --edits`）

suite の入力の中の JS/TS のファイルに、4 種類の編集をした。紙の上の編集で、テキストだけを変える。そのうえで、digest が変わるテストの割合を数えた。結果は `results/sources-replay-2026-12-11-lines.{json,md}` にある。

- コメント: 最初のコードのブロックの中に 1 行足す（1 行のブロックなら、その上に足す）。
- コード: コードのブロックの 1 つに、文を 1 つ足す。ブロックごとに順に試す。
- 関数: どこからも呼ばない関数を、ファイルの最後に足す。
- import: ファイルの先頭に、新しい import を足す。

ファイルは 2 つに分けた。

- カバレッジが挙げるファイル（src/ のモジュール）: 走らせたブロックで読む。
- それ以外: テストのファイルと共有のファイル。全部のブロックで読む。

割合は、ファイル全体 → 行の粒度で書く。

| suite | テスト | ファイル（数） | コメント | コード | 呼ばない関数 | import |
|---|---:|---|---|---|---|---|
| node-test | 12 | カバレッジが挙げる（5） | 33% → 0 | 36% → 35% | 33% → 0 | 33% → 33% |
| node-test | 12 | それ以外（6） | 17% → 0 | 18% → 10% | 17% → 17% | 17% → 17% |
| shop-e2e | 5 | カバレッジが挙げる（5） | 100% → 0 | 100% → 96% | 100% → 0 | 100% → 100% |
| shop-e2e | 5 | それ以外（6） | 67% → 0 | 64% → 56% | 67% → 67% | 67% → 67% |
| flaky-node | 12 | カバレッジが挙げる（2） | 50% → 0 | 57% → 40% | 50% → 0 | 50% → 50% |
| flaky-node | 12 | それ以外（3） | 33% → 0 | 33% → 13% | 33% → 33% | 33% → 33% |

- コメントの編集は 27 個あった。どの suite でも、どのテストにとっても新しいコードにならなくなった。
- 呼ばない関数を足しても、カバレッジが挙げるファイルなら、どのテストも変わらない。テストのファイルと共有のファイルでは、いまも全部のテストが変わる。そこにある関数は、どのテストが呼ぶか分からないからだ。
- カバレッジが挙げるファイルでは、コードの変更で新しいコードになるテストは、ファイル全体のときとほとんど同じだった。
  - node:test のカバレッジは、プロセスごと（テストのファイルごと）に取る。だから同じファイルのテストは、どれかが呼んだ関数を全部走らせたことになる。
  - 割合が分かれたのは、flaky-node の cart.mjs だ。price のテストは total しか呼ばないので、reserve と reserveUnderLoad の変更では変わらない。その変更で新しいコードになるのは、12 件のうち cart の 5 件だけだ。
  - e2e はページ全体を読み込み、ほとんど全部のブロックを走らせる。
- テストのファイルのコードを変えると、新しいコードになるのは、そのテストだけになった。ほかのテストのブロックを外したからだ。flaky-node では 33% から 13%、node-test では 18% から 10% になった。
  - shop の cart.test.mjs のように、テストが `describe` の中にあるファイルでは分かれない。`describe` が 1 つのブロックだからだ。

**シミュレーション**（`probes/flaky-sim.ts --arms quarantine,quarantine-files,retries --tag lines`）

19〜21 と同じ 55 回を、2 つの腕で流した。行の粒度（quarantine、既定）と、ファイル全体（quarantine-files、`--sources-by files`）だ。結果は `results/flaky-sim-2026-12-11-lines.{json,md}` にある。

- どちらの腕でも、3 つの故障を最初の実行で落とした。誤報は 0 だった。
- テスト 1 件あたりの digest の数は、2.37 から 1.81 になった。21 の suite の digest では 2.89 だった。

  | node のテスト | 行の粒度 | ファイル全体 |
  |---|---:|---:|
  | cart（5 件） | 2 | 3 |
  | price（5 件） | 1 | 3 |
  | debounce（2 件） | 2 | 2 |

  - price のテストは、cart の故障と戻し（30、35 回目）で変わらない。どちらも reserveUnderLoad の中の変更だからだ。
  - cart と price のテストは、cart.mjs のコメント（42 回目）で変わらない。
  - debounce のテストは、締め切りの修正（25 回目）で変わる。`DEADLINE_MS` の const は、読み込むだけで走るブロックだからだ。
- flake の出方は、腕ごとに乱数で違う。そこで 21 と同じく、retries の腕の同じ結果に、2 通りの digest を当てて比べた。

| digest | flaky の証拠 | 隔離中のテストの、新しいコードでの判定 | うち壊した区間の外 | そのうち 1 試行目で落ちたもの |
|---|---:|---:|---:|---:|
| 行の粒度 | 83 | 11 | 1 | 0 |
| ファイル全体 | 83 | 12 | 2 | 0 |

- 壊した区間の外で見張りの対象になる判定は、2 から 1 に減った。
  - 消えたのは、42 回目の cart のテストだ（コメント）。
  - 残った 1 つは、35 回目の rust のテストだ。rust にはカバレッジがない。
- flaky の証拠と、見つけるまでの回数は変わらなかった。21 と同じ理由で、どの状態のコードでも、通った実行が数回はあるからだ。
- 新しいブロックを新しいコードにする規則は、このシミュレーションのあとで入れた。シミュレーションの変更は、どれも既にあるブロックの中だ（`DEADLINE_MS`、reserveUnderLoad の本体、total の上のコメント）。だから digest は変わらない。リプレイの表も、入れる前と同じだった。

限界:

- JS/TS だけだ。py、rust などは、カバレッジを入れても（21 の限界）ファイル全体になる。29 で 5 つの言語にした。
- ブロックは、ファイルの先頭の文だ。クラスは 1 つのブロックなので、メソッドを 1 つ変えると、そのクラスを読み込むテストの全部が新しいコードになる（クラスの宣言は、読み込むだけで走る）。`describe` の中のテストも 1 つのブロックだ。
- id は、最初の行から作る見積もりだ。リテラルのない同じ形のブロック（`app.use(x)` が 2 つ）は、順に `#2` が付く。上に 1 つ足すと、下の id がずれ、走らせたブロックの選び方が変わる（digest は変わり、保守的な側に外れる）。
- 書式の整形は、行の分け方を変えると、中身が変わる（インデントは見ないが、1 行を 2 行にすると変わる）。
- ブロックの判定は、列 0 から始まるコードの行に頼る。ファイル全体をインデントしたコード（IIFE の中など）は、1 つのブロックになる。
- TS の `interface` や `type` は、カバレッジがコードに数えるが、走らない。走らせたブロックに入らないので、型の変更は新しいコードにならない。型を消す実行なら、型は動きに効かない。
- 既存の DB では、最初の実行で digest がファイル全体のものから行の粒度のものに一度だけ切り替わる。そこでは全部のテストが新しいコードになる。
- 和は保守的だ。エラーの処理の関数を一度でも呼んだテストは、そのテストのファイルが変わるまで、その関数の変更を新しいコードとして見る。
- ほかのテストのブロックを外すのは、テストどうしが状態を共有しない前提だ。前のテストが残したグローバルな状態に頼るテストは、その前のテストの変更を新しいコードとして見ない。

### 29. py、rust、web、MoonBit、OCaml のカバレッジを sources に使う（2026-12-11）

28 の行の粒度は JS/TS だけだった。flaky の fixture の py、rust、web（Playwright）はカバレッジを取っていなかったので、suite の digest のままだった（21 の限界）。この節では、3 つのランナーでカバレッジを取り、MoonBit と OCaml の suite を足した。5 つの言語のファイルを、それぞれの言語の文の区切りでブロックに分ける。

**カバレッジの取り方**

| suite | ランナー | 単位 | 取り方 | 形式 |
|---|---|---|---|---|
| flaky-py | pytest | テストごと | `src/pytest_pts.py` が coverage.py を、テストごとの context で動かす。LCOV を `TN:<node id>` で書く | lcov |
| flaky-rust | cargo test | テストのバイナリごと | cargo アダプターが `-C instrument-coverage` で `target/llvm-cov` に組む。各バイナリが profile を書く | llvm |
| flaky-web | Playwright | テストごと | ページのスクリプトを `menu.mjs` に出す。Chromium の V8 カバレッジを、テストごとに書く（shop の `e2e/cov.ts` の写し） | v8 |
| flaky-moonbit | moon test | テストごと | `src/moon-tap.mjs` が 1 件ずつ `moon test FILE -i N --enable-coverage` で流し、`moon coverage report -f coveralls` を書く | coveralls |
| flaky-ocaml | dune と自前の TAP | テストごと | bisect_ppx で組み、テストごとに fork した子が数を書く（`test/tap.ml`） | bisect |

- pytest: import のときに走る行（どのテストの context でもない）は、全部のテストに渡す。ただし、ファイルの先頭の関数のヘッダ（デコレーターと `def` の行）は除く。除かないと、どのテストも全部の関数を走らせたことになる。DA の行は、coverage.py がそのファイルに見つけた文だ。
- llvm（`src/coverage.ts` の `readLlvm`）:
  - profile とバイナリは、`llvm-profdata show --binary-ids` の id と、ELF の build id で結ぶ。build id は ELF のノートから直接読む。
  - 道具は rustup の llvm-tools を先に使う。rustc の LLVM（22）と同じだからだ。システムの llvm-profdata（18）は profile を読めなかった。
  - unit は、そのバイナリの source のうちの unit にする。`src/lib.rs` は最後に選ぶ。`tests/stock.rs` のバイナリは、lib.rs も走らせるからだ。
  - 組む先を分けたので、ふつうの `cargo test` の組み直しは起きない。
- bisect: bisect-ppx-report の coveralls は、行の点のどれか 1 つでも走っていないと、その行を 0 にする。`if … then … else …` を 1 行に書いた関数は、走っても 0 になり、走らせなかったブロックに入ってしまう。そこで `.coverage`（BISECT-COVERAGE-4: 点のバイトの位置と数）を直接読み、点のどれかが走った行を走ったとした。moon の coveralls は、点のどれかが走れば 1 以上になる（1 行の `if` で確かめた）。
- MoonBit と OCaml は、1 件ずつ別のプロセスで流す。moon は 1 件 20ms、OCaml の fork は 1ms かからない。ビルドの場所を共有するので、どちらも `splittable: false` でワーカー 1 にした。

**言語ごとのブロック**（`src/blocks.ts` の `LANGS`）

| | コメント | ブロックに付くもの | 前のブロックの続き | テストの宣言 | 関数の宣言 |
|---|---|---|---|---|---|
| JS/TS | `//`、`/* */` | `@x` | `.then(`、`&&`、`?` など | `test('x')`、`it`、`describe` | `function` |
| Python | `#`、docstring | `@x` | `else`、`elif`、`except`、`finally` | `def test_x`、`class TestX` | デコレーターのない `def` |
| Rust | `//`、入れ子の `/* */` | `#[...]` | `where`、`{` | `#[test] fn x`、`#[cfg(test)] mod x` | `fn`（`pub`、`async` など） |
| MoonBit | `//`（`///\|` も） | `#x` | `\|>` | `test "x"` | `fn`、`pub fn` |
| OCaml | 入れ子の `(* *)` | | `and`、`\|`、`in`、`end`、`with` など | `let () = test "x"`（`Tap.test` も） | `let f x =`、`let f = fun` |

- Python は、インデントを中身に残す（コードだから）。docstring は、ヘッダ（`:` で終わる行）の直後か、ファイルの先頭にある文字列だけだ。引数の三重引用符の文字列（SQL など）は、コードとして残す。
- id は、パスの `::` と generic の `<T>` を飛ばして作る（`fn Stock::take`、`impl<T> Foo for Bar<T>` は `impl Foo for Bar`）。`fn Stock` で切ると、同じ型のメソッドが `#2`、`#3` になる。そうすると、1 つ消しただけで id がずれ、ほかのメソッドを走らせなかったものとして外してしまう。
- OCaml の id は `let f` までにした。引数まで入れると、引数の名前を変えただけで id が変わり、新しい関数の宣言として外してしまう。
- テストの名前は、その部分でも探す（`tests::restock_adds` の `tests`、`TestCart`、パラメーターを除いた `test_x[1]`）。

**走らせなかったブロックを覚える**（`src/affected.ts` の `recordRun`、`unrunOf`）

28 は、テストが走らせたブロックを `blocks` に覚え、それ以外のコードのブロックを外した。どれがコードの行かは、JS なら `codeLines` で決まる。ほかの言語では、カバレッジの形式が DA の行で言うだけだ。そこで、覚えるものを逆にした。

- `unrun`: カバレッジが測った（行を持つ）のに、そのテストが走らせなかったブロック。同じテストのファイルのあいだは、どの実行でも走らなかったものだけを残す（積）。28 の和と同じことだ。
- digest は、全部のブロックの中身から、次のものを除いて作る。
  - unrun のブロック
  - ほかのテストのブロック
  - 写しのあとに足された関数の宣言
- カバレッジが測らないブロック（import、`use`、`open`、型など）は入れる。
- 28 の `blocks` を持つ map では、写しのコードのブロックのうち `blocks` と行のどちらにもないものを、unrun とみなす。

**名前で入れるブロック**

Rust の const や struct、MoonBit の const、OCaml の型には、どのカバレッジにも行がない。そのまま入れると、どのテストにとっても新しいコードになる。flaky の fixture の RESTOCK がそうだ。

- こうしたブロックは、名前がそのテストの入れるブロック（そのテストのファイルの全部）に出てくるときだけ入れる。
- 入れたブロックの中の名前も数える（const が別の const を使う）。増えなくなるまで繰り返す。
- 対象:
  - Rust: `const`、`static`、`struct`、`enum`、`union`、`type`、`trait`、`macro_rules!`
  - MoonBit: `const`、`struct`、`enum`、`type`、`trait`、`typealias`、`suberror`
  - OCaml: `type`、`exception`、`external`、値がリテラルの `let`
- テストが走らせたブロックには当てない。カバレッジが走ったと言っているからだ。

**実際の編集のリプレイ**（`probes/sources-replay.ts --config pts.flaky.json --edits --tag langs`）

28 と同じ 4 種類の編集を、各言語の書き方でした。結果は `results/sources-replay-2026-12-11-lines-langs.{json,md}` にある。MoonBit の import は `moon.pkg` に書くので、試していない。割合は、ファイル全体 → 行の粒度で書く。

| suite | テスト | ファイル（数） | コメント | コード | 呼ばない関数 | import |
|---|---:|---|---|---|---|---|
| flaky-py | 6 | カバレッジが挙げる（4） | 100% → 0 | 100% → 62% | 100% → 0 | 100% → 100% |
| flaky-rust | 5 | カバレッジが挙げる（2） | 80% → 0 | 86% → 71% | 80% → 0 | 80% → 80% |
| flaky-web | 4 | カバレッジが挙げる（1） | 100% → 0 | 100% → 75% | 100% → 0 | 100% → 100% |
| flaky-web | 4 | それ以外（4） | 75% → 0 | 67% → 50% | 75% → 75% | 75% → 75% |
| flaky-moonbit | 3 | カバレッジが挙げる（1） | 100% → 0 | 100% → 50% | 100% → 0 | – |
| flaky-moonbit | 3 | それ以外（1） | 100% → 0 | 100% → 33% | 100% → 100% | – |
| flaky-ocaml | 3 | カバレッジが挙げる（1） | 100% → 0 | 100% → 50% | 100% → 0 | 100% → 100% |
| flaky-ocaml | 3 | それ以外（2） | 100% → 0 | 100% → 80% | 100% → 100% | 100% → 100% |

- コメントの編集は、どの言語でも、どのテストにとっても新しいコードにならなくなった（28 の JS と同じ）。カバレッジが挙げるファイルに呼ばない関数を足しても、同じだ。
- pytest のカバレッジは、テストのファイルも挙げる。だから py のファイルは、どれもカバレッジで読む。
- コードの変更で新しいコードになるテストの割合は、テストごとのカバレッジ（py、web、MoonBit、OCaml）で 50〜75% になった。ファイル全体では 100% だった。
- rust はバイナリごとなので、71% までしか減らない。node:test のファイルごとと同じだ（28）。
- MoonBit のテストのファイルは、moon のカバレッジに出ない。そこでテストのファイルは、ほかのテストのブロックを除いた全部のブロックで読む。

**シミュレーション**（`probes/flaky-sim.ts --arms quarantine,quarantine-files,retries --tag langs`）

28 と同じ 55 回を流した。今回は 6 つのランナーの 33 件で、9 件が既知の率で落ちる。35〜39 回目は、rust と同じく MoonBit の RESTOCK と OCaml の `restock_by` も壊す。結果は `results/flaky-sim-2026-12-11-langs.{json,md}` にある。

- どの腕でも、3 つの故障を最初の実行で落とした（35〜39 回目は、rust、MoonBit、OCaml を同時に壊す 1 つ）。見張りの誤報は 0 だった。
- 9 件の flaky を、誤検知なしで全部見つけた。
- テスト 1 件あたりの digest の数は、ファイル全体の 2.3 から 1.7 になった。

  | テスト | 行の粒度 | ファイル全体 |
  |---|---:|---:|
  | MoonBit と OCaml の、RESTOCK を使わない 4 件（flaky な survives concurrent updates を含む） | 1 | 2 |
  | MoonBit と OCaml の restock adds（2 件） | 2 | 2 |
  | py の、lookup を呼ばない 3 件 | 1 | 2 |
  | py の、lookup を呼ぶ 3 件 | 2 | 2 |
  | rust（5 件） | 2 | 2 |
  | web（4 件） | 2〜3 | 2 |
  | node の price（5 件） | 1 | 3 |

  - MoonBit と OCaml の RESTOCK の変更は、走らせなかった restock の中でだけ名前が出る。だから、名前で入れる規則で外れた。
  - rust の stock_survives_concurrent_updates は、同じバイナリの restock_twice が restock を走らせるので、35 回目に新しいコードになる。
  - web の 2 件は、2 回目と 7 回目に、コードの変更なしで digest が変わった。メニューのボタンは 0〜600ms で現れる。この 2 件は、ボタンが現れる前に終わることが多い。ボタンの関数を初めて走らせた実行で、その関数が unrun から抜けたからだ。
- 21、28 と同じく、retries の腕の同じ結果に 2 通りの digest を当てて比べた。

| digest | flaky の証拠 | 隔離中のテストの、新しいコードでの判定 | うち壊した区間の外 | そのうち 1 試行目で落ちたもの |
|---|---:|---:|---:|---:|
| 行の粒度 | 88 | 12 | 2 | 0 |
| ファイル全体 | 88 | 14 | 4 | 0 |

- 壊した区間の外で見張りの対象になる判定は、4 から 2 に減った。
  - 消えたのは、15 回目の py の test_fetches_the_catalog（lookup の中の変更）と、42 回目の node の cart（コメント）だ。
  - 残ったのは、25 回目の node の debounce（`DEADLINE_MS` の const は、読み込むだけで走るブロック）と、35 回目の rust（バイナリごと）だ。
- 腕ごとの失敗は、flake の乱数で変わる。行の粒度の腕では、flake で落ちた実行は 0（ファイル全体の腕は 3）だった。比べるなら上の対の表を見る。

限界:

- rust はバイナリごとだ。テストごとにするなら、MoonBit と同じく、1 件ずつのプロセスが要る（libtest は 1 つのプロセスで全部を流す）。
- `#[cfg(test)] mod tests` は、結合テストのバイナリでは組まれないので測られない。そのため、結合テストの digest にも入る（保守的な側）。
- pytest の import のときの行は、全部のテストに渡す。クラスのヘッダとメソッドの `def` の行も import のときに走るので、クラスは読み込むテストの全部に入る（JS のクラスと同じ）。
- 名前の参照は字面で見る。別の名前空間の同じ名前も参照とみなす（保守的な側）。マクロの中で作る名前は見えない。
- OCaml のリテラルの `let` を名前で入れるのは、効果のある `let` には bisect の点がある、という前提だ。
- 走ったブロックがタイミングで変わるテスト（web の 2 件）は、初めて走った実行で一度だけ digest が変わる。和（28）と同じ代価だ。
- bisect の `.coverage` は bisect_ppx 2.x の中の形式だ。llvm は Linux の ELF（build id）だけだ。
- OCaml の fixture は、opam の switch `default` の bisect_ppx を使う（`run.sh`）。MoonBit は `~/.moon/bin/moon` を使う（`PTS_MOON`）。

### 30. ブロックを、クラスのメソッドや describe の中のテストまで分ける（2026-12-11）

28 と 29 のブロックは、ファイルの先頭の文だけだった。クラスは 1 つのブロックなので、メソッドを 1 つ変えると、クラスを読み込むテストの全部で新しいコードになった。`describe` の中のテストも、`describe` ごと 1 つのブロックだった。

**入れ物とメンバー**（`src/blocks.ts`）

- 次の文を入れ物にした。
  - JS/TS: クラスと、`describe`、`suite`、`context`（`test.describe` も）の呼び出し。行が `{` で終わるもの
  - Python: `class`（`:` で終わる行）
  - Rust: `mod`、`impl`、`trait`
  - OCaml: `module X = struct`
- 入れ物の開きの行より後で、入れ物より深いいちばん浅い列から始まる文を、メンバーのブロックにする。id は `class Cart > total`、`describe 'cart' > test 'adds'`、`impl Stock > pub fn get` のように、入れ物の id に続ける。入れ子も分ける。
- 入れ物のブロックの中身は、ヘッダと閉じ括弧の行だけになる。メソッドを 1 つ変えても、ほかのメソッドのブロックは変わらない。
- 行は、それを含むいちばん内側のブロックのものにする。走ったブロック（`ranBlocks`）も、いちばん内側で数える。
- JS のメソッドは関数の宣言として扱う。足したメソッドは、呼ぶまで何も走らせないからだ。足したフィールドは構築のときに走るので、新しいコードになる。
- ほかのテストのブロックは、タイトルの列で見る。`describe 'cart' > test 'adds'` は、名前が `cart > adds` のテストのものだ。別の `describe` の同じ名前のテストは、ほかのテストになる。ほかのテストのブロックの子も、ほかのテストのものだ。
- Rust の `#[cfg(test)]` のブロック（とその子）は、結合テストのバイナリでは組まれない。そこで、結合テスト（`tests/`、`benches/`、`examples/`）の digest から外す。29 の限界の 1 つだった。
- pytest の import のときの行から、クラスの中のメソッドのヘッダも除く（`src/pytest_pts.py`）。29 では、クラスが読み込むテストの全部に入っていた。

**古い map**

- map の unrun はブロックの id で持つ。id の付け方が変わったので、map のファイルに付け方の版（`bv: 2`）を書く。
- 版のない map の unrun は、新しいブロックのうち、いちばん外側の祖先が古い unrun にあるものに写す。28 の `blocks` を持つ JS の map も同じだ。
- 版が違う map の unrun は、次の記録で積を取らない。その実行の unrun で置き換える。

**実際の編集のリプレイ**（`probes/sources-replay.ts --edits --tag members`、`--config pts.flaky.json --edits --tag members-langs`）

28、29 と同じ 4 種類の編集をした。結果は `results/sources-replay-2026-12-11-lines-members.{json,md}` にある。変わったのはコードの変更だけで、コメント、呼ばない関数、import は 28、29 と同じだった。メンバーがブロックになったので、コードの変更の数（ブロックごとに 1 つ）が増えた。

| suite | ファイル | コードの変更で新しいコードになるテスト（29 → 30） |
|---|---|---|
| flaky-py | カバレッジが挙げる | 62%（15 編集） → 54%（17 編集） |
| flaky-rust | カバレッジが挙げる | 71%（11） → 44%（14） |
| node-test | カバレッジが挙げる | 35%（10） → 34%（16） |
| node-test | それ以外（テストのファイル） | 10%（10） → 10%（13） |
| shop-e2e | カバレッジが挙げる | 96%（14） → 97%（20） |

- py は、テストのファイルのクラス（`TestEmpty`）のメソッドが分かれた。1 つのメソッドの変更は、そのテストにとってだけ新しいコードになる。
- rust は、32 のテストごとのカバレッジと合わせて 71% から 44% になった。`mod tests` の中のテストが、それぞれのブロックになった。
- JS の shop はほとんど変わらなかった。node:test のカバレッジはファイルごとなので、メソッドが分かれても、そのファイルのテストは全部、全部のメソッドを走らせたことになる。e2e はページ全体を読む。

限界:

- 入れ物は、宣言の形で見分ける。JS の `Object.assign(Cart.prototype, {...})` や、Python のメタクラスで作るメソッドは、1 つのブロックのままだ。
- 入れ物のヘッダ（`class Cart extends Base {`）を変えると、メンバーの id は同じでも、入れ物のブロックが変わる。クラスを読み込むテストの全部で新しいコードになる（保守的な側）。

### 31. Go を言語の表に足す（2026-12-11）

flaky の fixture に Go の suite（`fixtures/flaky/go`、flaky-go）を足した。29 の 5 つの言語と同じく、ブロックの表とテストごとのカバレッジを持つ。

**ブロック**（`src/blocks.ts` の `LANGS`）

- コメントは `//` と `/* */`。
- 関数の宣言は `func`（`init` は除く。読み込みで走るからだ）。テストのタイトルは `Test`、`Benchmark`、`Example`、`Fuzz` で始まる関数だ。
- メソッドの id は受け手の型を付ける（`func (s *Stock) Take(` は `func Stock.Take`）。同じ名前のメソッドが型ごとに分かれる。
- 名前で入れるブロック（29）は、`type`、`const`、値がリテラルかゼロ値の `var`。`const (` のまとまりは、中の名前を全部数える。値を計算する `var` は、読み込みで走るコードなので、いつも入れる。

**テストごとのカバレッジ**（`src/go-tap.mjs`、`src/coverage.ts` の `readGoDir`）

- パッケージごとに、テストのバイナリを 1 回だけ組む（`go test -c -cover -covermode=count -coverpkg=./...`）。
- テストのファイルの `func TestX(t *testing.T)` を拾い、1 件ずつ `-test.run '^X$' -test.coverprofile=DIR/NNNN/cover.out` で流す。横に `test.json`（どのテストか）を置く。
- 出力は TAP 14 で、テストの位置と時間と最初の失敗の行を付ける。
- fixture は MoonBit と同じ形にした。`ConcurrentTake` は、時計のマイクロ秒で 20% の確率で更新を 1 つ失う（flaky な TestSurvivesConcurrentUpdates）。`const RestockBy` は、sim の 35〜39 回目に 10 から 11 に変わる（本当の故障: TestRestockAdds）。

**シミュレーション**（`probes/flaky-sim.ts --arms quarantine,quarantine-files,quarantine-norelabel,retries --tag followups`）

29 と同じ 55 回を、4 つの腕で流した。7 つのランナーの 36 件で、10 件が既知の率で落ちる。35〜39 回目は、rust、MoonBit、OCaml と一緒に Go の `RestockBy` も壊す。結果は `results/flaky-sim-2026-12-11-followups.{json,md}` にある。30〜35 の節も、このシミュレーションの数字を使う。

- 10 件の flaky を、誤検知なしで全部見つけた。Go の TestSurvivesConcurrentUpdates は、最初に落ちてから 7 回目で隔離した（隔離の証拠 2 つ。retries の腕のオフラインの検知）。
- 3 つの故障は、どの腕でも最初の実行で落とした。Go の TestRestockAdds も 35 回目に落ちた。見張りの誤報は 0 だった。
- Go の 3 件の digest は、RestockBy を使う TestRestockAdds だけが 2 つ（35〜39 回目の故障）で、ほかの 2 件は 1 つのままだった。

### 32. cargo test でもテストごとにカバレッジを取る（2026-12-11）

29 の rust は、テストのバイナリごとのカバレッジだった。libtest は 1 つのプロセスで全部のテストを流すので、LLVM の profile は 1 つのバイナリに 1 つしかない。そこで、MoonBit と同じく、1 件ずつのプロセスで流す道を足した（suite の `coverage.perTest: true`）。

**流し方**（`src/cargo-each.mjs`）

1. `cargo test --no-run --message-format=json-render-diagnostics` で、テストのバイナリと、その source を知る。
2. バイナリごとに `--list --format terse` でテストを並べる。pts の `--exact` の選び方（17）があれば、そのテストだけにする。
3. 1 件ずつ `<バイナリ> --exact NAME --test-threads=1` で流す。`LLVM_PROFILE_FILE` を `DIR/NNNN/%m-%p.profraw` にし、横に `test.json` を置く。K 件ずつ並べる。
4. 出力は cargo test の形のままにする（バイナリごとの `Running` の行と、各テストの libtest の出力）。cargo アダプターの解析をそのまま使える。

- 組むときと `--list` のときの profile は、別の場所に書かせる。最初は、これがテストのない profile として数えられ、バイナリごとの空の記録ができていた。
- stable の libtest はテストごとの時間を出さない。そこで、各テストのプロセスの時間を、`--report-time` と同じ形（`<0.012s>`）で行に足す。これがないと、テストの時間がどれも 0 になり、計画も fail-first も時間を使えなかった。

**結果**

- rust の 5 件の記録が、テストごとになった。`restock_twice` の lib.rs の unrun は `race` と `concurrent_take` で、`stock_survives_concurrent_updates` の unrun は `restock` だ。
- 実際の編集のリプレイでは、rust のコードの変更で新しいコードになるテストが 71% から 44% になった（30 のメンバーと合わせて）。
- 55 回のシミュレーションで、rust の stock_survives_concurrent_updates の digest は 1 つのままだった。29 では、同じバイナリの restock_twice が restock を走らせるので、35 回目の RESTOCK の変更で新しいコードになっていた。
- retries の腕の同じ結果に 2 通りの digest を当てると（29 と同じ比べ方）、壊した区間の外で見張りの対象になる判定は、テストごとの digest で 1 件（29 では 2 件）、ファイル全体で 3 件だった。残ったのは 25 回目の node の debounce（読み込むだけで走る `DEADLINE_MS` の const）だけだ。消えたのは 35 回目の rust だった。

限界:

- 1 件ずつプロセスを起こす。fixture の 5 件では 1 件 3〜8ms だったが、起動の重いバイナリ（静的な初期化、大きなテスト）では効く。`perTest` は suite ごとに選ぶ。
- テストどうしが同じプロセスの状態を共有する前提のテストは、1 件ずつでは振る舞いが変わる（`--test-threads=1` は同じだが、前のテストの状態は残らない）。

### 33. カバレッジが学ぶと digest が変わる: 過去のラベルを引き継ぐ（2026-12-11）

digest は、コードと、map がそのテストについて知っていること（走らせたブロック、読むファイル）で決まる。29 の web の 2 件は、コードを変えないのに 2 回目と 7 回目に digest が変わった。メニューのボタンの関数を、その実行で初めて走らせ、unrun から抜けたからだ。変わる前の結果は「同じコード」と数えられず、flaky の証拠が分かれる。

**方式**（`src/sources.ts` の `capturedSourcesOf`、`viewSourcesOf`、`relabeled`）

- 実行ごとに、テストが走ったコードを DB に残す（CodeView）。suite ごとの入力のファイルとその blob、ブロックで読むファイルの中身だ（`code_views`、`code_trees`、`code_texts`。木は中身の hash で共有する）。
- テストのラベルは、次のように決める。
  1. 今のコードの digest を、今の map で計算する。
  2. そのテストの過去のラベルを、新しい順に最大 8 つ見る。それぞれ、そのラベルを付けた実行のコードの digest を、今の map で計算し直す。
  3. 今の digest と同じになる、いちばん新しい過去のラベルを使う。なければ今の digest を使う。
- コードが同じなら、map が学んでも、過去のラベルがそのまま残る。ラベルは「テストが届くコードの名前」で、カバレッジが学んだことで付け替えない。
- `--no-relabel` で切れる。DB のマージ（`pts db merge`）は、コードの記録も運ぶ。

**結果**（55 回のシミュレーションの quarantine の腕と quarantine-norelabel の腕）

ラベルが変わった実行（数字はラベルの番号で、初めて出た順）:

| テスト | 引き継ぐ（既定） | `--no-relabel` |
|---|---|---|
| web: shows the opening hours | 1 回目: 1、46 回目: 2、51 回目: 1 | 1 回目: 1、3 回目: 2、46 回目: 3、51 回目: 2 |
| web: has a title | 1 回目: 1、46 回目: 2、51 回目: 1 | 1 回目: 1、2 回目: 2、46 回目: 3、51 回目: 2 |
| web: waits for the menu button | 1 回目: 1、46 回目: 2、51 回目: 1 | 1 回目: 1、46 回目: 2、51 回目: 1 |

- 引き継がないと、2 件のラベルが、コードを変えないのに 2、3 回目に変わった（29 の 2 回目と 7 回目と同じ現象）。引き継ぐと、ラベルが変わるのは、メニューを本当に変えた 46 回目と、戻した 51 回目だけになった。
- テスト 1 件あたりのラベルの数は 1.58 から 1.53 になった。ファイル全体の digest の腕は 2.28 だ。
- 腕ごとの失敗の数は flake の乱数で変わるので、この 2 つの腕の比較には使わない。

限界:

- 過去の実行のコードを残すので、DB が大きくなる。中身はブロックで読むファイルだけで、同じ blob は 1 回だけ持つ。
- 見るのは最大 8 つの過去のラベルだ。それより前のコードに戻ったときは、新しいラベルになる。

### 34. 選択と fail-first を、JS 以外の言語で確かめる（2026-12-11）

14 の選択と 15 の fail-first は、shop の JS の変異でしか確かめていなかった。この節では、flaky の fixture の 7 つの suite で変異を入れた。

**変異**（`probes/affected-langs.ts --reps 2`）

- 7 つの suite を全部流して map を記録する。そのあと、変異ごとに選択を計算し、その suite を 2 回流した。2 回とも全部の試行で落ちたテストを、その変異が壊したテストとした。
- 変異は 23 個: py 4、rust 4、MoonBit 3、OCaml 4、Go 4、web 2、node 2。値の変更、関数の中の変更、コメントを、各言語で入れた。
- 結果は `results/affected-langs-2026-12-11.{json,md}` にある。

**最初の結果: const の変更を見落とした**

rust の `RESTOCK`、MoonBit の `RESTOCK`、OCaml の `restock_by`、Go の `RestockBy` の変更を、選択は見落とした（4 個とも、壊したテストを選ばなかった）。どのカバレッジも、この行を持たないからだ。14 の選択は、テストが走らせた行への変更でしか選ばない。29 の digest は名前で入れるので、同じ変更を新しいコードとみなしていた。選択と digest で、答えが食い違っていた。

**規則を足す**（`src/affected.ts` の `selectAffected`）

- JS/TS 以外のブロックで読むファイルでは、テストが届くブロック（digest に入れるもの、`reachOf`）のうち、カバレッジが測らないブロックへの変更でもテストを選ぶ。
- 測らないブロックは、そのテストが行を走らせず、走らせなかった（unrun）とも言っていないブロックだ。const、型、static がそうだ。
- その中に行を足す変更（フィールド、まとまりの中の項目）でも選ぶ。
- 届くかどうかは、digest と同じ `reachOf` で決める（`src/sources.ts` から移した）。digest と選択が同じ答えを出す。
- JS/TS は 14 の規則のままにした。V8 は import の行以外の全部の行を数えるからだ。

**結果**

| suite | 変異 | テスト（延べ） | 選んだ（延べ） | 規則の前 | 見落とし | 規則の前の見落とし |
|---|---:|---:|---:|---:|---:|---:|
| flaky-py | 4 | 24 | 10（42%） | 10 | 0 | 0 |
| flaky-rust | 4 | 20 | 12（60%） | 11 | 0 | 1 |
| flaky-moonbit | 3 | 9 | 3（33%） | 2 | 0 | 1 |
| flaky-ocaml | 4 | 12 | 4（33%） | 3 | 0 | 1 |
| flaky-go | 4 | 12 | 3（25%） | 2 | 0 | 1 |
| flaky-web | 2 | 8 | 3（38%） | 3 | 0 | 0 |
| flaky-node | 2 | 6 | 3（50%） | 3 | 0 | 0 |
| 計 | 23 | 91 | 38（42%） | 34（37%） | 0 | 4 |

- 規則を足すと、見落としは 0 になった。代わりに選ぶテストは延べ 4 件増えた。どれも const の変更で、その const を使う関数を走らせたテストだ。
- コメントの変更では、rust 以外のどの言語でも 0 件を選んだ。rust の 2 件は、`src/lib.rs` の `mod tests` のテストだ。lib.rs はテストのファイルでもあるので、どの変更でも「テストのファイルが変わった」で選ぶ（下の限界）。
- 選択は、記録した実行のカバレッジで変わる。Go の TestTakesNothing と MoonBit の takes nothing は、`ConcurrentTake` の 2 つの分岐のどちらを通ったかで、`stock - a - b` の変異に選ばれたり選ばれなかったりした。どちらの分岐でも通るテストなので、見落としにはならない。

**fail-first**（オフライン、leave-one-out）

選んだテストに、通るテストと落ちるテストが混ざる 5 個の変異で、1 つのワーカーで流したときの最初の失敗までの時間を比べた（選んだテストの時間に対する割合。小さいほど早い）。履歴は、ほかの変異の結果から学んだ。

| 順序 | 平均 |
|---|---:|
| 長い順 | 0.725 |
| 短い順 | 0.406 |
| 種類（kind） | 0.388 |
| テスト、ファイル、行の履歴 | 0.446 |
| oracle | 0.231 |

- 種類の事前分布は、短い順よりわずかに早かった。テスト、ファイル、行の履歴は、短い順より遅かった。
- この fixture では、変異ごとに壊すテストが違う。ほかの変異で落ちたテストを先に流すことになり、外れる。15 の shop では、同じ行が前に同じテストを壊した変異の族があったので、行の履歴が効いた。ここにはそれがない。
- 最初は、全部の方式が同じ値になった。原因は 2 つあった。
  - pytest のテストは 1 件 1ms かからない。p/t の t を 1ms で切っていたので、p が同じなら全部が同点になり、同点を長い順に並べていた。t を切る下限を 1µs にし、同点は短い順にした（probe の中だけの話。プランナーは unit の時間で並べる）。
  - cargo test のテストの時間が 0 だった。stable の libtest はテストごとの時間を出さないからだ。32 の `cargo-each` で、各テストのプロセスの時間を足した。

限界:

- 変異は 1 つの suite に 2〜4 個しかない。fail-first の履歴を学ぶには少ない。
- 壊したテストは、2 回の実行のどちらでも、リトライまで全部の試行で落ちたものだ。20% で落ちる flaky なテストを、変異が壊したことにしてしまう確率は 0.2 の 2 乗より小さい。
- rust の lib.rs のように、テストを中に持つソースは、テストのファイルとして全体で見る。中のテストのブロックだけを見るなら、テストのファイルにもブロックの規則を使う必要がある。

### 35. 通った試行と落ちた試行のカバレッジから、原因の行を出す（2026-12-11）

flaky なテストを隔離しても、なぜ落ちるのかは分からない。テストごとのカバレッジがあれば、同じテストの落ちた試行と通った試行で、走った行を比べられる。落ちた試行だけが通る分岐（古い値を返すキャッシュ、失われる更新）は、そこで見える。

**方式**（`src/causes.ts`）

- spectrum-based fault localization の Ochiai の式を、多くのテストではなく、1 つのテストの試行に当てる。
  - ochiai(l) = ef / √(F · (ef + ep))
  - ef、ep は行 l を走らせた落ちた試行と通った試行の数、F は落ちた試行の数、P は通った試行の数だ。
- 全部の試行が走らせた行は √(F / (F + P)) になる。落ちた試行と通った試行で同じ割合だけ走った行は、それ以下になる。これを床とし、床より上の行だけを原因の行とする。
- 落ちた試行だけが走らせる行は 1 になる。タイミングの故障（締め切り、遅れて現れる要素）は、どちらでも同じ行を走るので、原因の行が出ない。
- 行は、ファイル、ブロック（`src/blocks.ts`）、中身（前後の空白を除く）で数える。行の番号ではないので、行を動かす編集のあとも同じ行として数え、変わっていくコードの上の試行を足し合わせられる。閉じ括弧だけの行は数えない。
- 使うのはテストごとのカバレッジだけだ。unit ごとのカバレッジ（node --test のファイルごと）は、ほかのテストの行が混ざる。リトライは落ちたテストだけを流すので、1 回目の試行より走る行が少なく、通った試行の側に偏る。

**記録と表示**

- 実行のあと、flaky の証拠があるか隔離中のテストについて、リトライを含む各試行のカバレッジを DB に入れる（`spectra`、`line_keys`。`src/cli.ts` の `recordSpectra`）。その実行で初めて flake したテストも入る。
- `pts flaky` は、各テストの原因の行を、今のファイルの行の番号で出す。行の番号は、ブロックと中身で今のファイルから探す。`--json` でも出す。
- `pts db merge` は、これらの表も運ぶ。

```
cause lines (Ochiai, the lines failing attempts ran more than passing ones):
flaky-go://stock_test.go#TestSurvivesConcurrentUpdates: 1 failing, 3 passing attempts with coverage
  1.00 fixtures/flaky/go/stock.go:23  return stock - a  (failing 1/1, passing 0/3)
```

**シミュレーション**

truth.json に、flaky なテストごとの原因の行（ファイルと中身）を書いた。行で言えない 4 件（タイミングの 2 件と、2 つの分岐が 1 行にある 2 件）は、原因の行なしとした。

retries の腕の DB で、55 回のあとの原因の行を数えた。

| テスト | 試行（落ちた / 通った） | 原因の行（truth） | 順位 | 出た行（Ochiai、落ちた、通った） |
|---|---:|---|---:|---|
| py: test_fetches_the_catalog | 3 / 14 | `raise TimeoutError(...)` | 1 | `raise TimeoutError(...)` 1.00 3/0 |
| py: test_looks_up_a_price | 11 / 39 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 11/0<br>`from shop import fetch_catalog` 0.48 10/30 |
| py: test_totals_items | 43 / 36 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 43/0 |
| rust: stock_survives_concurrent_updates | 10 / 54 | `stock - a` | 1 | `stock - a` 1.00 10/0 |
| MoonBit: survives concurrent updates | 11 / 55 | `stock - a` | 1 | `stock - a` 1.00 11/0 |
| Go: TestSurvivesConcurrentUpdates | 14 / 52 | `return stock - a` | 1 | `return stock - a` 1.00 14/0 |
| web: opens the menu | 33 / 47 | なし（タイミング） | | なし |
| OCaml: survives concurrent updates | 17 / 53 | なし（1 行に 2 つの分岐） | | なし |
| node: reserves the last items under load | 0 / 0 | なし（1 行の `?:`、ファイルごとのカバレッジ） | | なし |
| node: debounces the search input | 0 / 0 | なし（タイミング） | | なし |

- 原因の行がある 6 件は、どれも 1 位で、スコアは 1.00 だった（落ちた試行だけが走らせた）。
- 原因の行がない 4 件では、どの行も出なかった。web の 80 試行と OCaml の 70 試行でも、床より上の行はなかった。node は、カバレッジがファイルごとなので記録しない。
- 2 位に出た行が 1 つあった。py の test_looks_up_a_price の `from shop import fetch_catalog`（0.48、床は 0.47）だ。これは test_net.py の import の行で、import のときの行は同じプロセスの全部のテストに渡す（29）。1 回目の試行は 2 つのテストのファイルを同じプロセスで流すが、リトライは落ちたテストだけを流す。落ちた試行はほとんど 1 回目で、通った試行の多くはリトライなので、この行が落ちた側に偏った。`causes.ts` の頭に書いたリトライの偏りが、import の行で出た形だ。

限界:

- 1 行に 2 つの分岐があると、行のカバレッジでは分けられない。OCaml の `if … then … else …` と、node の `?:` がそうだ。bisect と V8 は行の中の範囲を持つので、範囲で数えれば分けられる（14 の文字の範囲と同じ）。
- 原因の行は、落ちた試行で走った行だ。落ちる理由そのもの（乱数、時計）は、どちらの試行でも走るので出ない。出るのは、その結果として分かれた道だ。
- flaky と分かる前の実行の試行は残さない。最初に flake した実行からの試行で数える。

### 36. テストのファイルも、ブロックで見る（2026-12-11）

34 の限界の 3 つ目。テストのファイルが変わると、そのファイルのテストを全部選んでいた（「テストのファイルが変わった」）。rust の `src/lib.rs` は、ソースでもあり、`mod tests` のテストを持つ。lib.rs のどの変更でも、中の 2 件のテストを選んでいた。コメントの変更でもそうだった。

**規則**（`src/affected.ts` の `selectAffected`、`unitBlocks`）

テストのファイルがブロックで読めて（`src/blocks.ts`）、そのファイルのテストにテストごとのカバレッジがあるときは、テストごとに決める。

- テストが届くブロック（`reachOf`、34 と同じ）を、変更の前と後のファイルで求める。届くブロックの中身の digest（`codeDigest`）が変わらなければ、そのテストは選ばない。
- 変わったら選ぶ。理由は `test file changed: <ファイル>:<行>` で、届くブロックの中の変わった行を出す。
- 次のときは、今までどおりファイルのテストを全部選ぶ:
  - 新しいテスト、または名前を変えたテストがある。新しいファイルのブロックの題（`titledBlocks`）が、記録にない。
  - 記録のテストの中に、ファイルの中で宣言を見つけられないものがある（`declaresTest`）。題を実行時に組み立てるテストや、表で回すテストだ。
  - テストごとのカバレッジがない（unit ごとのカバレッジしかない）。
- `use std::fmt;` のように `mod tests` の頭に足した行は、中のどのテストからも届くので、全部を選ぶ。
- JS/TS のテストのファイルにも同じ規則を使う。`describe` の中のテストは、30 のメンバーのブロックになる。

**変異**（`probes/affected-langs.ts --reps 2`）

34 の 23 個に、テストのファイルの変異を 9 個足した。py 3（テストの期待値、クラスのメソッドの期待値、コメント）、rust 2（lib.rs の `mod tests` の中、`tests/stock.rs`）、MoonBit、OCaml、Go、web が 1 つずつ（テストの期待値）だ。「前」は、34 の規則とこの規則の両方をはずした選択だ。

| 変異 | 変異の数 | テスト（延べ） | 選んだ（延べ） | 前 | 見落とし | 前の見落とし |
|---|---:|---:|---:|---:|---:|---:|
| コード | 23 | 91 | 38（42%） | 40（44%） | 0 | 4 |
| うち rust | 4 | 20 | 6 | 11 | 0 | 1 |
| テストのファイル | 9 | 41 | 10（24%） | 29（71%） | 0 | 0 |

- テストのファイルの変異では、どれも、期待値を変えたテストだけを選び、見落としは 0 だった。py のコメントは 0 件を選んだ。
- 10 件のうち 2 件は、前の実行で落ちた flaky なテストだ（OCaml の survives concurrent updates、web の opens the menu。「failed last time」で選ぶ）。
- rust のコードの変異で選ぶテストは、延べ 11 から 6 になった。lib.rs の変更で、`mod tests` の 2 件を全体で選ばなくなった。コメントの変更は 2 件から 0 件になった。`RESTOCK` の変更は、それを使う `restock_adds` だけを選ぶ（理由は `test file changed: src/lib.rs:7`）。
- コードの変異で、OCaml の選ぶテストが 34 より 3 件多い。この probe の最初の全体の実行で OCaml の flaky なテストが落ち、各変異で「failed last time」で選んだからだ。選択の規則の差ではない。

限界:

- テストを宣言から見つけられないファイル（題を組み立てる、表で回す）では、今までどおり全部を選ぶ。
- 届くかどうかは、記録した実行のカバレッジで決める。テストのファイルの中の補助の関数を、カバレッジが別のテストのものとして測っていれば、そのテストだけを選ぶ。

### 37. 原因の行を、行の中の部分で数える（2026-12-11）

35 の限界の 1 つ目。OCaml の flaky なテストは、`let concurrent_take stock a b = if race () < 2 then stock - a else stock - a - b` の 1 行で 2 つの分岐を選ぶ。行のカバレッジでは、落ちた試行も通った試行もこの行を走らせるので、原因の行が出なかった。

**部分**（`src/coverage.ts` の `Coverage.pieces`、`src/causes.ts`）

- bisect_ppx は、計測した点ごとにバイトの位置と回数を持つ（`if` の本体、`then` の先、`else` の先、関数の呼び出しのあと）。`readBisect` で、点ごとに、文字の位置（UTF-8 のバイトから変換する）と、走ったかどうかを残す。同じテストのプロセスが複数あれば、どれかで走れば走ったとする。
- 部分は、点から、同じ行の次の点まで（なければ行の終わりまで）だ。語を含まない部分（`{` だけ）は数えない。
- 部分が 2 つ以上ある行は、行のキーに加えて、走った部分ごとにキーを持つ（`LineKey.at`: 中身の中の、部分の始まりの位置）。中身と位置で数えるので、行が動いても同じ部分として足し合わせる。
- 数えるのは走った部分だけだ。走らなかった部分を数えると、途中で止まった落ちた試行（例外、締め切り）が飛ばした部分が、落ちた試行だけのものになり、原因に見えてしまう。
- 走った部分が、いつもその行と一緒に走るなら（ef と ep が行と同じ）、行と同じことしか言わないので出さない。
- 表示は、行の中身に部分の始まりを `▸` で示す。DB の `line_keys` に `at` の列を足した（古い DB は開くときに足す。`db merge` は列の名前で運ぶ）。

```
flaky-ocaml://test/test_stock.ml#survives concurrent updates: 4 failing, 3 passing attempts with coverage
  1.00 fixtures/flaky/ocaml/lib/stock.ml:14  let concurrent_take stock a b = if race () < 2 then ▸stock - a else stock - a - b  (failing 4/4, passing 0/3)
```

**ほかの形式**

- V8 は使わなかった。V8 のブロックの範囲は、親と同じ回数だけ走った分岐の範囲を落とす。見えるのは走らなかった分岐だけで、走った分岐を数えられない。走らなかった部分を数えると、上の途中で止まる試行の問題が出る。node の `?:` は、そもそも node --test のカバレッジがファイルごとなので数えない。（39 で、これは誤りだと分かった。落とされた範囲の文字は親の回数を持つので、走った分岐も分かる。足りなかったのは境目だ）
- Go の `go test -cover` のブロックは、列まで持つ。ただ、gofmt は `if` の本体を必ず次の行に置くので、分岐はもともと別の行になる。
- cargo test は、`llvm-cov export` の lcov（行）で読んでいる。rustfmt は短い `if c { a } else { b }` を 1 行に残すので、領域（segments）で読めば同じことができる。まだしていない。

**ほかのテストのファイルの行を除く**

35 の py の 2 位の行（`from shop import fetch_catalog` 0.48）は、この実行でも出た。test_fetches_the_catalog でも、test_shop.py の `from shop import lookup, total` と `class TestEmpty:` が 0.34（床 0.33）で出た。

- 原因は 35 に書いたとおりだ。1 回目の試行は、batch に 2 つのテストのファイルが入ると、同じプロセスで流す。pytest は batch のファイルを全部 import し、import のときの行は同じプロセスの全部のテストに渡る（29）。リトライは落ちたテストのファイルだけを流すので、その行が走らない。通った試行の側だけがその行を欠く。
- そこで、試行の batch のほかの unit（テストのファイル）の行は、spectra に入れない（`recordSpectra`、`lineKeysOf` の `others`）。その行は、テストの中身とは関係なく、import のときに走る。
- この変更はシミュレーションのあとに入れた。シミュレーションの retries の DB の spectra で、ほかのテストのファイルの行を除いて数え直すと、3 つの行は消え、原因の行は 1 位のまま（1.00）だった。

**シミュレーション**（`probes/flaky-sim.ts --arms quarantine,retries --tag pieces`、55 回）

truth.json の OCaml の原因を、行と部分（`from`: 部分の始まりから行の終わりまでの中身）にした。

| テスト | 試行（落ちた / 通った） | 原因（truth） | 順位 | 出た行（Ochiai、落ちた、通った） |
|---|---:|---|---:|---|
| OCaml: survives concurrent updates | 25 / 54 | `… then ▸stock - a else …` | 1 | `… then ▸stock - a else …` 1.00 25/0 |
| py: test_fetches_the_catalog | 6 / 48 | `raise TimeoutError(...)` | 1 | `raise TimeoutError(...)` 1.00 6/0<br>`from shop import lookup, total` 0.34 6/45<br>`class TestEmpty:` 0.34 6/45 |
| py: test_looks_up_a_price | 21 / 38 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 21/0<br>`from shop import fetch_catalog` 0.61 18/23 |
| py: test_totals_items | 30 / 39 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 30/0 |
| rust: stock_survives_concurrent_updates | 14 / 53 | `stock - a` | 1 | `stock - a` 1.00 14/0 |
| MoonBit: survives concurrent updates | 7 / 42 | `stock - a` | 1 | `stock - a` 1.00 7/0 |
| Go: TestSurvivesConcurrentUpdates | 9 / 49 | `return stock - a` | 1 | `return stock - a` 1.00 9/0 |
| web: opens the menu | 33 / 46 | なし（タイミング） | | なし |
| node: 2 件 | 0 / 0 | なし（ファイルごとのカバレッジ） | | なし |

- 原因がある 7 件は、どれも 1 位で、スコアは 1.00 だった。OCaml は、35 では出なかった。
- 原因がない 3 件では、何も出なかった。
- 結果は `results/flaky-sim-2026-12-11-pieces.{json,md}` にある。表の py の 2〜3 位の行は、上の「ほかのテストのファイルの行を除く」の前のものだ。

限界:

- 部分の境目は、bisect が点を置く場所で決まる。`race ()` の呼び出しにも、名前の途中に点がある。部分の中身は式の切れ目と合わない（`stock - a else` のように、次の分岐の手前まで続く）。表示を、部分の中身ではなく `▸` の位置にしたのはこのためだ。
- 行の中の分岐を分けられるのは、OCaml（bisect）だけだ。

### 38. fail-first の事前分布の重みを、オフラインで比べる（2026-12-11）

34 の言語の fixture では、行の履歴（0.437）が短い順（0.417）に負けた。15 の shop では勝っていた。risk.ts の各段（テスト、ファイル、行）の事前分布の重み A を変えれば、両方で勝てるかを調べた。

**方式**（`probes/fail-first-priors.ts`）

- 2 つの probe が保存した、変異ごとの選んだテスト（理由、触れた行、時間）と落ちたテストを読む。`fail-first-mutants.ts` に、これを保存させた（`--no-runs --truth` で、15 の真実を使って選択だけを計算し直した）。
- 設定ごとに、選んだテストを 1 つのワーカーで p/t の順に流したとき、最初の失敗までの時間の割合を求める。履歴は、ほかの全部の変異から（leave-one-out）と、ランダムな順で前の変異だけから（stream、200 通り）学ぶ。
- `riskOf` に段ごとの重みを渡せるようにした（`RiskWeights`。既定は今の A = 2）。Infinity はその段を使わない（上の段の値をそのまま使う）。
- もう 1 つの設定として、重みを履歴から決める経験ベイズを試した。段ごとに、上の段の推定を事前の平均とし、キーの数え（ベータ二項）の周辺尤度がいちばん大きい重みを選ぶ。

**結果**（leave-one-out / stream。小さいほど早い）

| 設定 | shop 全体（21） | shop の e2e だけ（15） | 言語（9） |
|---|---:|---:|---:|
| 短い順 | 0.173 / 0.173 | 0.511 / 0.511 | 0.417 / 0.417 |
| 全部の段で A = 2（今） | 0.087 / 0.166 | 0.282 / 0.419 | 0.437 / 0.435 |
| テストとファイルの A = 10 | 0.088 / 0.159 | 0.264 / 0.416 | 0.437 / 0.435 |
| テストとファイルの A = 50 | 0.077 / 0.139 | 0.318 / 0.429 | 0.417 / 0.425 |
| テストとファイルの段なし | 0.078 / 0.125 | 0.355 / 0.433 | 0.417 / 0.425 |
| テストの段なし | 0.087 / 0.166 | 0.314 / 0.454 | 0.437 / 0.435 |
| ファイルの段なし | 0.087 / 0.150 | 0.280 / 0.392 | 0.437 / 0.435 |
| 経験ベイズ | 0.088 / 0.161 | 0.369 / 0.453 | 0.437 / 0.435 |

- 言語の fixture では、どの設定も短い順より早くならなかった。いちばん良くて同じ（0.417）で、それはテストとファイルの段を使わないときだ。言語の変異は、どれも別の行を変えるので、行の段に履歴がない。テストの段は、ほかの変異で落ちたテスト（py の test_fetches_the_catalog）を先に流させ、外れる。
- 同じ設定は、shop 全体では良くなった（stream 0.166 → 0.125）が、shop の e2e だけでは悪くなった（leave-one-out 0.282 → 0.355）。e2e では、同じページのファイルを変えると同じテストが落ちるので、テストとファイルの段が効く。
- 経験ベイズが選んだ重みは、shop がテストとファイルの段なし（Infinity）、行 5、言語がテスト 5、ファイルの段なし、行 10 だった。重みは全部のテストで 1 つなので、shop では、数の多い node:test の数えが e2e の分を埋もれさせたとみられる。e2e では今より悪かった。
- どこでも今より悪くならなかったのは、ファイルの段なしだけだ。ただ、差は 0.03 以下で、変異 1〜2 個分しかない。9〜21 個の変異で模型を変えるには足りないので、今の重みのままにした。
- stream で見ると、shop 全体でも行の履歴は短い順とほとんど変わらない（0.166 と 0.173）。15 の leave-one-out の差（0.087）は、同じ行を前に変えた兄弟の変異を見ていることに頼っている。

限界:

- どちらの fixture も、変異は人が書いた。実際の変更の列で、同じ行やファイルがどれだけ繰り返し同じテストを壊すかは分からない。それによって、どの段が効くかが変わる。
- 結果は `results/fail-first-priors-2026-12-11.{json,md}` にある。

### 39. node:test でテストごとにカバレッジを取り、V8 の行を構文で部分に分ける（2026-12-12）

次の一歩に残っていた「node:test でテスト 1 件ごとのカバレッジ」と、37 の限界（行の中の分岐を分けられるのは OCaml だけ）。flaky-node の cart のテストは、`const seen = Math.random() < 0.15 ? stock - 1 : stock;` の 1 行で 2 つの分岐を選ぶ。35 と 37 では、原因の行を出せなかった。

**テストごとのプロセス**（`src/node-each.mjs`）

- node --test のカバレッジ（`NODE_V8_COVERAGE`）はプロセスごとで、テストのファイルは 1 つのプロセスで流れる。そのため、同じファイルのテストは、どれも同じ行を走らせたことになる。
- テストを 1 件ずつ、それだけのプロセスで流す。
  - テストはソースのタイトルから見つける（`src/blocks.ts` の `titledBlocks`）。ほかのタイトルの道が先に続かない道を、テストとする（describe の中のテストなど）。
  - `--test-name-pattern` に、道をスペースでつないだ完全一致の正規表現を渡す。
  - `--experimental-test-isolation=none`（node 23 からは `--test-isolation=none`）で、子プロセスをもう 1 つ作らないようにする。
- そのあと、ファイルをもう 1 回流す。見つけたテストは全部 `--test-skip-pattern` で飛ばす。ループで作るタイトルのように、ソースが名前を言わないテストを流すためだ。
- 各プロセスの V8 の JSON に `test: { file, name, ms }` を付ける。`readV8` は、Playwright のテストごとのカバレッジと同じ形として読む。名前は次のように決める。
  - プロセスが報告したケースが 1 つなら、そのケースの名前にする。1 行に書いた describe（ソースからは中のテストが見えない）や、サブテストが 1 つのテストがこれに当たる。
  - サブテストが 2 つ以上あるテストは、1 つのプロセスにまとまる。node は、サブテストを親と一緒にしか流さないからだ。名前はどのケースとも合わないので、カバレッジは使わない。
  - 最後のプロセスも、ケースが 1 つならその名前にする。2 つ以上ならファイルのもの（名前なし）にする。テストが 1 つも走らなければ捨てる。
- TAP は、プロセスごとの出力から、ヘッダーと計画と数えの行を除いてつなぐ。番号は振り直す。
- `NODE_TEST_CONTEXT` は子に渡さない。node --test の中で動かすと、子の出力が親の reporter に取られるからだ。

**V8 の行を、構文で部分に分ける**（`src/coverage.ts` の `jsPieceStarts`、`ReadOptions.pieces`）

- 37 で「V8 は走った分岐の範囲を落とすので、走った分岐を数えられない」と書いたのは誤りだった。
  - V8 が落とすのは、親と同じ回数だけ走った、入れ子の範囲だけだ。落とされた範囲の文字は、親の範囲の回数を持つ。
  - そのため、文字ごとの回数は、その文字を含むいちばん内側の範囲の回数で正しく分かる。`v8Lines` の spans（走った文字）は、もともとこの回数で作っていた。
  - 足りなかったのは、部分の境目だ。範囲の端は、範囲が落とされると消えるので、境目には使えない。
- そこで、境目を構文から取る。oxc-parser で、V8 が別の範囲で数える場所の始まりを集める。
  - `?:` と `if` の then と else。
  - `&&`、`||`、`??` とその代入の右側。
  - case の文、関数の本体、catch、finally、ループの本体、既定値。
  - `if` やループのあとの文（V8 の continuation）。
- 始まりを含む行の、先頭のコードの文字も、部分の始まりにする（そこまでの前置きの部分）。
- 部分が走ったかどうかは、その部分の最初のコードの文字が spans にあるかで決める。
- 部分を数えるのは、spectra を残すとき（`attemptCoverage`）だけだ。oxc-parser も、そのときにだけ読み込む。e2e の依存としてすでに入っていた版（0.161）を、devDependencies に足した。

cart.mjs の 30 回のテストごとのカバレッジ（「under load」のテスト）では、次のようになった。

| 試行 | `if (qty > stock) ▸throw …` | `… ? ▸stock - 1 : …` | `… : ▸stock;` |
|---|---|---|---|
| 落ちた 5 回 | 走った | 走った | 走らなかった |
| 通った 25 回 | 走らなかった | 走らなかった | 走った |

**選択**（`probes/affected-langs.ts --suites flaky-node`）

| 変異 | 選んだテスト（ファイルごと、34） | 選んだテスト（テストごと） | 壊したテスト | 見落とし |
|---|---:|---:|---|---|
| node: reserve takes one more | ファイル 1/3 | 3/8 | cart > reserves stock、reserves the last items under load | 0 |
| node: total ignores qty | ファイル 2/3 | 3/8 | cart > totals the cart、price.test.mjs | 0 |

- cart.test.mjs の 5 件のうち、変えた行に触れるテストだけを選ぶようになった。
- price.test.mjs は、タイトルをループで作るので、ファイルのまま（名前なしの 1 件）で残る。
- 3 件目は、記録の実行で落ちた flaky なテスト（debounce）だ。
- 結果は `results/affected-langs-2026-12-12.{json,md}` にある。
- 下のシミュレーション（2 回目）の quarantine の腕では、node の 12 件のうち、digest が 2 つになったのは 3 件だけだった（cart の under load、debounce の 2 件）。ファイルごとのカバレッジでは、cart の 5 件がどれも reserveUnderLoad のブロックを走らせたことになるので、その故障で 5 件とも digest が変わる（28）。全体のテストあたりの digest は、37 の 1.53 から 1.42 になった。

**シミュレーション**（`probes/flaky-sim.ts --arms quarantine,retries --tag node-each`、`--tag same-code`、55 回ずつ）

1 回目（`--tag node-each`、2f90db9）では、2 つの問題が出た。

| テスト | 試行（落ちた / 通った） | 原因（truth） | 順位 | 出た行（Ochiai、落ちた / 通った） |
|---|---:|---|---:|---|
| node: reserves the last items under load | 27 / 47 | `… ? ▸stock - 1 : stock;` | 3 | `if (qty > stock) ▸throw …` 1.00 27/0<br>`const seen = stock - 1;` 0.74 15/0<br>`… ? ▸stock - 1 : stock;` 0.67 12/0 |
| node: debounces the search input | 2 / 44 | なし（タイミング） | | `export const DEADLINE_MS = 12;` 0.36 2/13 |
| rust: stock_survives_concurrent_updates | 9 / 53 | `stock - a` | - | なし |

- node の cart: 落ちた試行の 27 のうち 15 は、probe が reserveUnderLoad を本当に壊した 5 回（30〜34 回目、`const seen = stock - 1;`）のものだった。壊れたコードの行が、flake の原因の部分より上に出た。
- node の debounce: 修正（25 回目に締め切りを 12ms から 30ms に）のあとは通るだけだ。通った試行の多くは、`DEADLINE_MS = 30` の行を走らせ、`= 12` の行を走らせない。そのため、`= 12` の行が床（0.21）より上に出た。
- rust: 37 で入れた「ほかのテストのファイルの行を除く」が、原因の行を消した。rust の unit は `src/lib.rs`（ライブラリの中のテスト）と `tests/stock.rs` だ。`src/lib.rs` は、tests/stock.rs のテストが走らせるコードのファイルでもある。37 では、この規則を py の DB の上でだけ確かめていた。

**直したこと**（`src/causes.ts`）

- **同じコードで比べる**。原因の行は、試行の sources digest（`results.sources`）が同じで、通った試行と落ちた試行の両方があるものだけで数える。flaky の定義（18）と同じだ。落ちるだけのコードは故障で、通るだけのコードは修正だ。どちらも、そのコードにしかない行が、原因に見えてしまう。外した試行の数は `apart` として出す。
- **ほかのテストのファイルは、テストとして読み込んだときだけ除く**。試行が、そのファイルのテストの宣言（タイトルのあるブロック: テスト、describe、テストのクラス）の行を走らせたときだけ、そのファイルの行を除く。pytest で同じプロセスに入った test_shop.py は、`class TestEmpty:` の行が import のときに走るので除く。tests/stock.rs のバイナリは、`src/lib.rs` の `mod tests` をコンパイルしないので、`src/lib.rs` は残る。宣言を見分けられないファイル（ブロックやタイトルがない）は、これまでどおり除く。
- flaky-sim の順位は、同じスコアの行で順位を分け合うようにした（+n は、同じ順位の行の数）。

2 回目（`--tag same-code`）:

| テスト | 試行（落ちた / 通った、外した） | 原因（truth） | 順位 | 出た行（Ochiai、落ちた / 通った） |
|---|---:|---|---:|---|
| node: reserves the last items under load | 10 / 41（15） | `… ? ▸stock - 1 : stock;` | 1（+1） | `if (qty > stock) ▸throw …` 1.00 10/0<br>`… ? ▸stock - 1 : stock;` 1.00 10/0 |
| node: debounces the search input | 2 / 23（31） | なし（タイミング） | | なし |
| py: test_fetches_the_catalog | 6 / 55 | `raise TimeoutError(...)` | 1 | `raise TimeoutError(...)` 1.00 6/0 |
| py: test_looks_up_a_price | 7 / 34 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 7/0 |
| py: test_totals_items | 25 / 37 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 25/0 |
| rust: stock_survives_concurrent_updates | 9 / 49 | `stock - a` | 1 | `stock - a` 1.00 9/0 |
| MoonBit: survives concurrent updates | 11 / 48 | `stock - a` | 1 | `stock - a` 1.00 11/0 |
| OCaml: survives concurrent updates | 17 / 55 | `… then ▸stock - a else …` | 1 | `… then ▸stock - a else …` 1.00 17/0 |
| Go: TestSurvivesConcurrentUpdates | 9 / 36 | `return stock - a` | 1 | `return stock - a` 1.00 9/0 |
| web: opens the menu | 23 / 41（15） | なし（タイミング） | | なし |

- 原因がある 8 件は、どれも 1 位で、スコアは 1.00 だった。node の cart は、throw の部分と同点の 1 位だ。37 まで出せなかった node の 1 行の分岐が、初めて出た。
- 原因がない 2 件（タイミング）では、何も出なかった。debounce は修正のあとの 31 試行を、web は 46〜50 回目の本当の故障の 15 試行を外した。
- 37 の py の 2〜3 位の行（ほかのテストのファイルの import と class）は、どちらの回でも出なかった。「ほかのテストのファイルの行を除く」を、シミュレーションの中で確かめられた。
- 時間は、1 回目が 207.5s と 238.5s、2 回目が 186.1s と 227.4s（quarantine、retries）で、37 の 199.9s と 232s と同じくらいだった。flaky-node だけを直接流すと、node --test は 1 回 約 150ms、node-each は 約 410ms だった（2 ワーカー、3 ファイル 12 件、10 プロセス）。
- 1 回目の quarantine の腕では、cart の flaky なテストが 29 回続けて通り（最初の試行で 2/50、retries の腕は 8/50。率 0.15 で 2 回以下は 1.4%）、故障の始まりに隔離されていなかった。それでも故障は 5 回とも落とした。2 回目では 9 回目に隔離した。
- 結果は `results/flaky-sim-2026-12-12-node-each.{json,md}` と `results/flaky-sim-2026-12-12-same-code.{json,md}` にある。

限界:

- 落ちた試行は、どれも reserve() の throw を通る。そのため、throw の部分と原因の部分は、同じスコアになる。Ochiai は、原因と、落ちたところ（症状）を区別しない。py の test_fetches_the_catalog の正解は raise の行で、そちらでは落ちたところが原因でもある。
- 同じコードで比べると、使える試行が減る。コードが変わるたびに、通りも落ちもするまで数えられない。test_looks_up_a_price は、1 回目の 19 から 7 に減った（実行ごとのばらつきも混ざる）。
- サブテストが 2 つ以上あるテストと、タイトルを計算するテストは、テストごとにならない。
- テスト 1 件ごとに node を起動する。ソースが名前を言わないテストのための最後の 1 回も、ファイルごとにかかる（cart と debounce では何も流さない）。

### 40. 原因と落ちたところ（症状）が同点のとき、失敗のスタックで分ける（2026-12-13）

39 の限界の 1 つ目。node の cart のテストでは、落ちた試行がどれも reserve() の throw を通る。throw の部分と原因の部分（`… ? ▸stock - 1 : stock;`）は、どちらも落ちた試行だけが走らせるので、同じ 1.00 になる。Ochiai は、原因と、落ちたところ（症状）を区別しない。

**やり方**（`src/causes.ts`）

- 落ちた試行は、どれも落ちたところ（throw、raise、panic）と、そこまでの呼び出しの行を走らせる。カバレッジだけでは、これらの行と、落ちる前に最後まで走ったコード（原因）を区別できない。
- 失敗のスタックは区別できる。スタックが指すのは、落ちたところと、そこへの呼び出しだ。最後まで走り終えたコード（cart の `stock - 1` の読み）は指さない。
- 同じスコアの行では、スタックが指す行を後ろにする（`byRank`）。順は、落ちた試行のうち、スタックがその行を指した割合（stack / ef）で決める。スコアは変えない。
- `stackFrames` は、cases.json の message と details（reporter が出す error と stack）から、プロジェクトのファイルの場所を取る。
  - `File "x", line N`（Python、OCaml）。
  - `x:N` と `x:N:C`（V8、pytest、Go、Rust、MoonBit）。パスでも file:// の URL でもよい。相対のパスは、suite のディレクトリかルートから探す。
  - reporter が全部のケースに付ける `location:`（テスト自身の場所）は除く。`node:internal` のようなランタイムの枠は、プロジェクトのファイルでないので除く。
- `stackKeys` は、枠の行のキーと、その行の部分のうち列を含む部分（列より前で始まる最後の部分）を返す。列がなければ、行の部分を全部返す。
  - cart の `at reserve (…/cart.mjs:6:26)` の列 26 は `new Error` を指す。そのため、`if (qty > stock)` の部分ではなく、`▸throw` の部分になる。
- results DB の spectra に、`stack` の列（落ちた試行のスタックのキー）を足した。古い DB は、開いたときに列を足す。列のない古いシャードを merge すると、NULL になる。
- 原因の行の出力には、`; where k of the failing failed, by their stack` を付ける。
- flaky-sim の順位も、この順で数える。表の −n は、原因と同じスコアのうち、スタックが後ろに回した行の数だ。

flaky-node を直接流して確かめた（落ちた試行 1 回）。スタックが指したキーは、`if (qty > stock) throw …` の行、その `▸throw` の部分、reserveUnderLoad の `return reserve(seen, qty);` の 3 つだった。テストのファイルの枠（`cart.test.mjs:9:63`）は、カバレッジの include（`src/**`）の外なので、キーにならない。

**シミュレーション**（`probes/flaky-sim.ts --arms quarantine,retries --tag stack`、55 回ずつ、2 回）

1 回目（872fd1a）で、スタックとは別の問題が 1 つ出た。py の test_looks_up_a_price の 2 位に、`from shop import fetch_catalog`（tests/test_net.py、0.54、落ちた 11/11、通った 27/36）が出た。

- 35 で 2 位に出たのと同じ行だ。39 の「ほかのテストのファイルは、テストとして読み込んだときだけ除く」が、この行を除いていなかった。
- pytest_pts は、import のときに走った行から def の行（関数の頭）を除いて、全部のテストに渡す（29）。test_net.py は、上の段に関数しかない。そのため、import の行だけが残り、テストの宣言の行は 1 つも残らない。
- 39 の 2 回では、この行は床より下だった。39 で「どちらの回でも出なかった」と書いたのは、規則が効いたからではなかった。
- **直したこと**: ほかのテストの unit の、上の段の import の行（Python の `import`、`from … import`、JS の `import`）が走ったときも、そのプロセスがファイルを読み込んだとみなして除く（`causes.ts` の `IMPORT`）。2d3534b。

2 回目（2d3534b）:

| テスト | 試行（落ちた / 通った、外した） | 原因（truth） | 順位 | 出た行（Ochiai、落ちた / 通った、スタック） |
|---|---:|---|---:|---|
| node: reserves the last items under load | 10 / 44（15） | `… ? ▸stock - 1 : stock;` | 1（−1） | `… ? ▸stock - 1 : stock;` 1.00 10/0<br>`if (qty > stock) ▸throw …` 1.00 10/0（スタック 10） |
| node: debounces the search input | 11 / 21（31） | なし（タイミング） | | なし |
| py: test_fetches_the_catalog | 10 / 44 | `raise TimeoutError(...)` | 1 | `raise TimeoutError(...)` 1.00 10/0（スタック 10） |
| py: test_looks_up_a_price | 11 / 36 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 11/0 |
| py: test_totals_items | 41 / 33 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 41/0 |
| rust: stock_survives_concurrent_updates | 8 / 49 | `stock - a` | 1 | `stock - a` 1.00 8/0 |
| MoonBit: survives concurrent updates | 10 / 55 | `stock - a` | 1 | `stock - a` 1.00 10/0 |
| OCaml: survives concurrent updates | 10 / 53 | `… then ▸stock - a else …` | 1 | `… then ▸stock - a else …` 1.00 10/0 |
| Go: TestSurvivesConcurrentUpdates | 10 / 51 | `return stock - a` | 1 | `return stock - a` 1.00 10/0 |
| web: opens the menu | 21 / 42（15） | なし（タイミング） | | なし |

- node の cart は、原因の部分が 1 位、throw の部分が 2 位になった。39 の「1（+1）」が「1（−1）」になった。1 回目も同じで、落ちた 9 試行のスタックが、どれも throw の部分を指した。
- py の test_fetches_the_catalog の raise の行は、スタックが指す。落ちたところが原因でもある行だ。同じスコアの行がほかにないので、1 位のままだった。
- rust、MoonBit、OCaml、Go の原因の行は、スタックが指さない。落ちるのはテストの assert で、スタックが指すのはテストのファイルの行だからだ。
- 2 回目では、py の import の行は出なかった。原因がある 8 件はどれも 1 位で、2 位の行はなかった。原因がない 2 件（タイミング）では、何も出なかった。
- 時間は、1 回目が 230s と 257s、2 回目が 199.6s と 259.5s（quarantine、retries）で、39 と同じくらいだった。
- 2 回目の quarantine の腕では、flake で落ちた実行が 2 回あった（MoonBit の 10 回目、Go の 26 回目）。どちらも、初めて flake した実行で試行を全部落とし、その実行で隔離した。原因の行は、計画や隔離に使わないので、この節の変更とは関係しない。
- 結果は `results/flaky-sim-2026-12-13-stack.{json,md}`（2 回目）にある。

限界:

- 並べ替えるのは、同じスコアの行だけだ。通った試行も原因の行を走らせることがあると（原因が起きても落ちないことがあると）、原因のスコアは 1 より下がる。throw の部分は 1.00 のままなので、上に出る。
- 落ちたところが原因でもある行（py の raise）は、同じスコアの行があると、後ろに回る。この fixture では、同じスコアの行がなかった。
- 列のない形式（Python、OCaml、Go）では、枠の行の部分を全部後ろにする。
- 再帰や、同じ行の別の部分にある 2 つの枠は、どちらの部分も後ろにする。
- パスの形に頼るので、空白を含むパス、Windows のパス、トランスパイルしたコードの行（ソースマップ）は扱わない。
- import の行の規則は、上の段の import の文だけを見る。`require` や、関数の中の import は見ない。

### 41. node-each を、ファイルごとのプロセスにする（2026-12-14）

39 の限界の 2 つ。node-each はテスト 1 件ごとに node を起動するので、flaky-node で node --test の 約 150ms に対して 約 410ms かかった。また、サブテストが 2 つ以上あるテストと、タイトルを計算するテストは、テストごとにならなかった。

**やり方**（`src/node-each.mjs`、`src/node-each-hook.mjs`）

- テストのファイルごとに、1 つのプロセスで流す（test isolation none）。テストごとのカバレッジは、プロセスの中で、テストの間に取る。
- `--import` で `node-each-hook.mjs` を先に読み込む。inspector のセッションで、`Profiler.startPreciseCoverage` を始める（callCount と detailed。`NODE_V8_COVERAGE` と同じ）。
- node:test の一番上の `beforeEach` と `afterEach` で、`Profiler.takePreciseCoverage` を呼ぶ。取ると V8 の回数が 0 に戻る。そのため、取ったもの（チャンク）は、前に取ってから走った分になる。
  - 一番上のフックは、describe の中のテストにも、サブテストにも走る。
  - テストは `t.fullName` で呼ぶ。タイトルの道を ' > ' でつないだもので、TAP のケースの名前と同じだ。
- チャンクには 4 つの種類がある。
  - import: 最初のテストの前。ファイルの読み込みだ（import、一番上の文、before フック）。
  - test: テストの始まりから終わりまで。サブテストがあれば、最初のサブテストの始まりまでと、サブテストの間。テストが自分で走らせた分だ（そのテストの beforeEach と afterEach も入る）。
  - between: あるテストのあと、次のテストの前。前のテストが残したもの（タイマー）と、次のテストの describe の before フックだ。
  - end: 最後のテストのあと、終了まで。
- TAP のケースごとに、次のチャンクを合わせる。
  - 自分と親のテストの test。サブテストは、親の中で走るからだ。
  - 両隣の between。前のテストのタイマーか、次のテストの準備かは、見分けられないからだ。
  - ファイルの import と end。テストごとのプロセスでも、どのプロセスもファイルを読み込み、終わりまで走ったからだ。
- ファイルの中のテストが同時に走ると（describe の concurrency）、チャンクは 1 つのテストのものでなくなる。
  - フックは、開いているテストの下にないテストが始まったときと、終わったテストが最後に始まったテストでないときに、これに気づく。
  - そのファイルは、ファイルのカバレッジ（名前なし）にする。
- node-each は、ケースを読むのに parseAll（`src/results.ts`）を使う。.ts を読むと、node は型を外す仕組みを読み込むので、約 50ms かかる。
  - `dist/results.js` が `src/results.ts` より新しければ、そちらを使う。`bin/pts.mjs` は、流すたびに dist を作り直す。

**確かめたこと**

- flaky-node の 12 件で、名前のあるテスト 7 件の走った行は、39 のテストごとのプロセスと同じだった。
- price.test.mjs のループで作るタイトルの 5 件は、39 ではファイルの 1 件（名前なし）だった。今回は、テストごとになった。
- テスト（`test/node-each.test.ts`）で、次のことを確かめた。
  - 2 つのサブテストを持つテストでは、どちらのサブテストも、自分の行と、親が自分で走らせた行を持つ。
  - describe の concurrency でテストが同時に走るファイルは、ファイルのカバレッジになる。同じ実行のほかのファイルは、テストごとのままだ。

**時間**（flaky-node の 3 ファイル 12 件、2 ワーカー、10 回の中央値を 2 回）

| 流し方 | プロセス | 時間 |
|---|---:|---:|
| node --test | 3 | 120ms、130ms |
| node --test、`NODE_V8_COVERAGE` | 3 | 144ms、152ms |
| 39 の node-each（テストごと） | 10 | 404ms、407ms |
| node-each（ファイルごと、parseAll は src/ の .ts から） | 3 | 206ms、199ms |
| node-each（ファイルごと、parseAll は dist/ から） | 3 | 162ms、162ms |

- 39 の 約 405ms が 約 162ms になった。`NODE_V8_COVERAGE` を付けた node --test（約 147ms）との差は 約 15ms だ。
- 内訳: node の起動は 約 21ms。cart のファイルだけを流すと 47ms で、フックを付けると 68ms だった（inspector とチャンクの JSON）。

**変異**（`probes/affected-langs.ts --suites flaky-node`）

| 変異 | 選択（39） | 選択（今回） | 見落とし |
|---|---:|---:|---:|
| node: reserve takes one more | 3/8 | 3/12 | 0 |
| node: total ignores qty | 3/8 | 7/12 | 0 |

- テストの数が 8 から 12 になったのは、price.test.mjs の 5 件がテストごとになったからだ。39 では、ファイルの 1 件だった。
- total の変異で流すテストは、39 と同じだ（cart の totals the cart、price の 5 件、前回落ちた debounce）。price の 5 件のうち、壊れたのは 4 件だった（prices 1 items は qty が 1 なので壊れない）。テストごとになったので、変更が触れる price のテストだけを選べるようになった。
- 結果は `results/affected-langs-2026-12-14.{json,md}` にある。

**シミュレーション**（`probes/flaky-sim.ts --arms quarantine,retries --tag each-file`、55 回ずつ）

- 原因の行は、40 と同じだった。原因がある 8 件はどれも 1 位で、node の cart は 1（−1）だった。原因がない 2 件（タイミング）では、何も出なかった。
- テストあたりの sources digest は 1.42 で、39 と同じだった。故障は 3 つとも、5 回とも、最初の回から落とした。
- 時間は 226s と 232.4s（quarantine、retries）だった。flaky-node は全体の一部なので、40 の 199.6s と 259.5s とのばらつきの中に入る。
- quarantine の腕では、py の test_totals_items が 15〜17 回目に 3 回落とした。15 回目から入る flake（stale cache）で、18 回目に隔離した。py の suite は、この節の変更に関係しない。
- 結果は `results/flaky-sim-2026-12-14-each-file.{json,md}` にある。

限界:

- ファイルの中のテストは、1 つのプロセスで状態を共有する。前のテストが残した状態で結果が変わるテストは、39 のテストごとのプロセスとは違う結果になりうる。node --test でふつうに流したときと同じ結果だ。
- between のチャンクは両隣に渡すので、タイマーを残すテストの次のテストに、そのタイマーの行が入ることがある。
- テストが同時に走るファイルは、ファイルのカバレッジに戻る。
- `--test-name-pattern` は、親が合わないサブテストを流さない（39 と同じ）。
- V8 の回数はプロセスで 1 つなので、ほかに precise coverage を取る道具（`NODE_V8_COVERAGE`、inspector のデバッガ）と一緒に使うと、取るたびの 0 戻しがぶつかる。node-each は `NODE_V8_COVERAGE` を使わない。

### 42. 多言語の実際のプロジェクト（本屋）で測る（2026-12-14）

これまでの fixture は、言語ごとに分かれた小さなものだった。実際のプロジェクトに近いものとして、本屋のモノレポ `fixtures/realworld/` を作った。その上で、pts の時間と選択を測った。測ったのは 2 つだ。全部を流す時間と、実際の変更の列を再生したときの選択だ。

**本屋**（162 ファイル、データを含めて約 1.7 万行）

| 部品 | 言語 | 中身 | テスト |
|---|---|---|---:|
| pricing | Rust | 見積もりの CLI（税、クーポン、丸め、配分） | cargo test 55 件（ユニット、golden、CLI、性質） |
| shipping | Go | 配送の HTTP サービス（料金、暦、梱包、rate limit） | go test 51 件 |
| api | TypeScript（node） | API サーバー（カタログ、カート、注文、ログイン、書き出し）。見積もりは pricing の CLI を呼ぶ | node:test 109 件 |
| web | JavaScript | 店の画面（フレームワークなし） | e2e が触る |
| analytics | Python | 注文の集計（売上、コホート、予測、異常） | pytest 72 件 |
| e2e | Playwright | スタック（pricing を組み、shipping と api を起動する `scripts/stack.mjs`）を立て、画面を操作する | 16 件 |
| contracts | JSON、JSONL、Markdown | カタログ、注文のスキーマ、見積もりの例、価格の規則。各言語のテストが読む | – |

- 合わせて 303 件、46 ファイルのテストがある。
- pts を使わない CI の書き方として、`scripts/ci.mjs` を置いた。各部品のテストのコマンドを、順に流すか（native-seq）、全部同時に流す（native-par）。
- pts の構成は `pts.realworld.json` だ。5 つの suite で、テストごとのカバレッジを取る。どの suite もリトライは 2 回。

**1. 全部を流す時間**（`probes/realworld-bench.ts`、4 コア、ウォームアップ 1 回のあと 5 回の中央値）

| 流し方 | 最初 | 直したあと |
|---|---:|---:|
| native-seq（順に） | 9.2s | 8.9s |
| native-par（全部同時） | 6.4s | 6.1s（5 回のうち 1 回、flaky で落ちた） |
| pts-par（parallel、カバレッジなし） | 7.1s | 6.4s |
| pts-opt（optimized、カバレッジなし） | 7.7s | 6.8s |
| pts-opt-cov（optimized、テストごとのカバレッジ） | 11.2s（2 回落ちた） | 9.1s（0 回） |

最初の測定で、遅いところが 2 つ見つかった。

- go-tap が、カバレッジを取らないときもテストを 1 件ずつのプロセスで流していた。
  - 取らないときは、パッケージごとに 1 プロセスにした（`-test.run ^(A|B)$`）。
  - 取るときは、1 件ずつのプロセスを並べて流す（`--concurrency`、`{workers}` から渡す）。
  - shipping の suite は、k=3 で 6.5s から 1.7s になった。テストごとの coverprofile が触るブロックは、前と同じだった。
- pytest のテストごとのカバレッジは、coverage.py の dynamic context を使っていて重かった。
  - Python 3.12 からの `sys.monitoring` の LINE イベントで取るようにした。一度走った行は、そのテストの間は止める。
  - coverage.py と同じ LCOV になることを、テスト（`test/pytest-pts.test.ts`）で確かめた。`PTS_COVERAGE_TRACER=coverage.py` で前の方法に戻せる。

pts-par は native-par より 0.3s 遅いだけだ。カバレッジを取る pts-opt-cov は 9.1s で、native-seq とほぼ同じになった。

pts-opt は pts-par より遅い。原因は分かったが、直していない（限界の 1 つ目）。

- optimized の計画は、api を k=1 の 3 つに、analytics を k=1 の 2 つに分け、e2e に k=4 を渡す。
- CPU が埋まった機械では、スタックの起動（約 1.1s）のあとの e2e がクリティカルパスになる。
- 見積もり 5.8s に対し、実際は 7.2s だった。e2e は 6.38 コア分を求めたが、計画は 3.89 とみていた。

**2. 実際の変更の列を再生する**（`probes/realworld-replay.ts`、`probes/realworld-history.ts`）

- 26 のコミットを用意した。中身は、文書、壊す変更とその修正、機能、テスト、リファクタ、スタイル、データ、契約の変更だ。
  - 壊す変更は、税率、並び順、1 ページの件数、為替、配送料、契約のフィールド名、カタログのタイトルを変える。
  - 壊す変更は、どれも実際にテストを落とす。
- 最初に、カバレッジつきのフルランで map を作る（main の CI にあたる）。そのあと、コミットごとに 2 つを流す。
  - affected: `pts run --affected`（fail-first、カバレッジあり）。map を次のコミットのために更新する。
  - full: 全部のテスト（カバレッジなし、別の状態）。full で全部の試行が落ちたテストを、正解とする。
- コミットごとに、流したテストの数、時間（起動から終了まで。サービスとビルドを含む）、最初の失敗までの時間、見落としを数えた。

| 再生 | 直したもの | affected: テスト | 時間 | 最初の失敗 | full: テスト | 時間 | 最初の失敗 | 見落とし |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | – | 1359 | 391.9s | 1.6s | 7601 | 435.0s | 2.3s | 0 |
| 2 | 下の 1〜4 | 905 | 248.6s | 2.0s | 7904 | 331.8s | 3.1s | 0 |
| 3 | 下の 5 | 800 | 247.0s | 1.7s | 7904 | 482.5s | 3.4s | 0 |

- 最初の失敗は、壊したコミットでの中央値だ。
- 再生 1 は 25 コミットで、c05-tests（下の 4）がない。

再生 1 で見つかったことと、直したことは次のとおり。

1. **コメントだけの変更で、suite を全部流していた**。c02（Rust の doc comment）で e2e 全部、c23（pricing の README）で pricing 全部を流した。
   - e2e のカバレッジはブラウザ側だけだ。そのため、pricing/src は「どのテストのカバレッジにも出ない入力」になる。入力が変わると、suite を全部流す。
   - 拡張子ごとのコメントの書き方で、空行とコメントだけの行を外して比べるようにした（`codeOnly`）。違いがなければ、入力は変わっていないとみる。HTML のように書き方を知らない形式は、これまでどおり変わったとみる。
   - Markdown は、pricing、api、analytics の入力から外した（`"!**/*.md"`）。
2. **30s のタイムアウトで落ちる e2e を、3 回流していた**。c19（契約のフィールド名を変える）は 188s かかった。
   - 流し直す前に、そのテストが flake である確率を出すようにした（`src/retry.ts`）。k 回落ちたあとの確率は (1−b)q^k / ((1−b)q^k + b) だ。
     - q は、良いコードで 1 回の試行が落ちる割合だ。結果の DB で、通った判定と flaky の判定の中の、落ちた試行の割合を取る。suite とテストの事前分布で縮める。
     - b は、変更がテストを壊す確率だ（risk）。
   - 確率 × 赤の費用（既定 600s。赤い CI を人が調べる時間）が、次の試行の時間以上のときだけ流し直す。
   - 流し直さなかった判定には、理由を `stopped` に書く。「flake は 2.3%、次の 30.1s に見合わない」のようにだ。
   - `--red-cost off` で、前のとおり suite のリトライを全部使う。
3. **データの JSON を変えると、テストを多く選んでいた**。c13（catalog.json のタイトル）で 205 件を選んだ。
   - catalog.json はどのテストのカバレッジにも出ないので、それを入力に持つ suite を全部流していた。
   - テストが読んだファイルを記録するようにした。node は fs のフック（`src/node-each-hook.mjs`）で、Python は audit hook の open（`src/pytest_pts.py`）で取る。
   - 読んだファイルはカバレッジの `reads` に入れる（LCOV では pts の拡張の `RD:` の行）。map には、読んだファイルとして入る。
   - そのファイルが変わると、読んだテストだけを流す。書いたファイル、import したコード、site-packages、node_modules は記録しない。
   - c13 は 63 件になった。
4. **fixture の誤り**。c05（クリスマスイブを休みにする機能）で 5 件が落ち、そのあとのコミットでも落ち続けた。
   - テストの更新が抜けていたので、c05-tests を足した。実際の PR なら、機能と一緒に入る更新だ。
   - 再生 1 の「失敗 165 件、22 コミット」は、この 5 件が落ち続けた分を含む。再生 2 からは、66 件、8 コミットになった。
5. **ヘルパー関数を足すだけのリファクタで、123 件を選んでいた**（再生 2 の c25。full は 305 件）。
   - 一番上に足したコードは、両隣のコードの行に触れるとみなしていた。両隣は、ファイルを読み込んだテストが全部走らせた行だ（読み込みのときに走る）。
   - 足したものが、古いコードが使っていない名前の関数だけなら、何にも触れないとみるようにした（`freshFunctions`、`src/blocks.ts`）。
     - 関数を足しても、名前を結ぶだけで何も走らない。古いコードはその名前を使えなかった。変わるのは呼ぶところで、それは別の変更として選ばれる。
     - デコレーター（Python）や、何かを走らせる属性（Rust）のある関数は除く。メソッドも除く。ほかのメソッドを上書きしたり、型をインターフェースに合わせたりする（Go）からだ。
   - JS/TS では、`const f = (x) => …` のように名前に結んだ関数も、関数とみるようにした。sources digest の「呼ばない関数の追加は新しいコードにしない」（28）にも同じ規則が効く。
   - c25 は 25 件、6.2s になった（full は 8.5s）。

**コミットごとの変化**（affected のテスト数と時間）

| コミット | 変更 | 再生 1 | 再生 2 | 再生 3 | full（再生 3） |
|---|---|---:|---:|---:|---:|
| c02 | Rust の doc comment | 16 件、5.9s | 0 件、0.2s | 0 件、0.2s | 9.7s |
| c03 | 税率を変える（壊す） | 31 件、38.7s | 31 件、15.6s | 31 件、16.2s | 57.2s |
| c13 | カタログのタイトル | 205 件、11.1s | 63 件、9.1s | 63 件、8.4s | 9.0s |
| c19 | 契約のフィールド名（壊す） | 78 件、188.8s | 71 件、117.6s | 71 件、118.2s | 187.8s |
| c23 | pricing の README | 62 件、3.0s | 0 件、0.2s | 0 件、0.2s | 8.5s |
| c25 | ヘルパー関数を足す | 130 件、8.3s | 123 件、9.3s | 25 件、6.2s | 8.5s |

- 再生 3 で affected が流したテストは、full の 10% だった。時間は 51% だ。c19 を除くと、128.9s 対 294.7s（44%）になる。
- 最初の失敗までの時間は、full の半分だった（1.7s 対 3.4s）。
- 見落としは、3 回の再生のどれでも 0 だった。full で落ちるのに affected が外したテストも、affected が流して通したテストもなかった。
- full の時間は、再生ごとに大きく変わる（331.8s と 482.5s）。原因は e2e のタイムアウトとリトライだ。
  - c19 の full は、e2e を 1 つのバッチで流した。再生 2 では k=4 で、1 回の試行が 31〜32s、3 回で 94s だった。再生 3 では k=2 で、1 回の試行が 61〜63s、3 回で 185s だった。
- 結果は `results/realworld-bench-2026-12-14{,-after}.{json,md}` と `results/realworld-replay-2026-12-14{,-after,-fresh-fn}.{json,md}` にある。

限界:

- **計画は、通るときの時間で立てる**。c19 の affected は 118s かかった。
  - optimized の計画は、e2e をファイルごとの k=1 のバッチ 4 つに分けた。cart.spec.ts の 5 件は、1 つのワーカーで順に走った。
  - そのうち 3 件が、30s のタイムアウトで落ちた（5.4 + 30.1 × 3 + 5.3 = 101s）。通るときは、ファイル全体で約 2s だ。
  - リトライの規則は、30s の 3 件の流し直しを止めた（full なら 2 回ずつ流す）。それでも、1 回目が直列なので遅い。
  - 落ちるときの時間（タイムアウト）を計画に入れれば直せるかもしれない。ただし、壊す確率 b は e2e で 3% ほどなので、期待値ではほとんど変わらない。
- pts-opt は pts-par より遅い（1 の終わり）。
- e2e のカバレッジはブラウザ側だけだ。サーバー側（api、pricing、shipping）のコードと、そこで読むファイルは、テストごとにならない。そのため、サーバー側の変更で e2e は全部流れる（c03、c05、c19、c21、c25）。
- Go と Rust では、テストが読むファイルを記録していない。golden のファイル（contracts/quotes）は、入力の規則で扱う。
- 1 台の 4 コアの機械で、1 つの履歴を測った。コミットは手で書いたもので、壊す変更の割合は実際の CI より高い。

### 43. 落ちるときの時間を計画に入れる（2026-12-14）

42 の限界の 1 つ目を直す。c19（契約のフィールド名を変える）の affected は 118.2s かかった。

- optimized の計画は、e2e をファイルごとの k=1 のバッチ 4 つに分けた。
- cart.spec.ts の 5 件は、1 つのワーカーで順に走った。そのうち 3 件が 30s のタイムアウトで落ち、このバッチは 103.7s かかった。

**見つかったこと**

1. **落ちた試行の時間を、通るときの時間として覚えていた**。
   - unit の時間は、落ちた試行も含めて EWMA で学んでいた。c19 のあと、e2e の 4 ファイルの見積もりは 53s、28s、20s、12s になった。通るときは、どれも 1〜2s だ。
   - c19 より前の e2e の失敗は、どれも約 5.3s で落ちていた（expect の待ちが切れる）。30s のタイムアウトは、履歴に一度もなかった。
2. **fail-first の目的は、最初の失敗までの時間しか見ていなかった**。
   - E[V]（最初の失敗までの期待時間）は、落ちたあとの時間を見ない。
   - 落ちそうな unit を k=1 のバッチに分けて先に出すと、E[V] は小さくなる。しかし、そのバッチが落ちるときに長く走ることは見えない。

**やり方**

- 通った試行と落ちた試行の時間を、分けて学ぶ（`src/history.ts`）。
  - unit の時間は、通った観測だけで学ぶ。一度も通っていない unit だけは、落ちた時間を使う。
  - 落ちたテストの時間は、unit ごとと suite ごとに、別の EWMA（α 0.5）で学ぶ。
  - テストの一部だけを流す affected の実行でも、全部の試行から学ぶ（`learnFails`）。
  - unit のテストの数は、unit を全部流した実行から数える。
- 落ちるときの unit の時間（`failMs`）は、全部のテストが落ちるとみて、テストの数 × 落ちるテスト 1 件の時間とする。
  - 1 件の時間は、unit の落ちたテストの平均を、suite の `testTimeoutMs` に重み 1 で縮めたものだ。
  - `testTimeoutMs` がなければ、suite の落ちたテストの平均を使う。それもなければ、通るときの 1 件あたりの時間を使う。
  - `parallelTests` の suite（Playwright の fullyParallel）では、1 つのファイルのテストが min(k, テストの数) のワーカーに散る。
- 計画の期待終了時間 E[T] を出す（`expectedEndMs`、`src/planner.ts`）。
  - 通るときの終わり（makespan）に、risk のある unit ごとの p_u × 延びる分を足す。
  - 延びる分は、その unit を落ちるときの時間にしてバッチの LPT を組み直した差だ。バッチの終わりが計画の終わりを超える分だけを数える。
- 計画の比べ方を変えた。
  - fail-first では、E[V] + E[T] で比べ、次に終わり、面積の順に比べる。
  - makespan の順でも、risk のある unit があれば E[T] で比べる。
  - risk のない計画は、これまでと同じだ。
- 構成に `testTimeoutMs` と `parallelTests` を足した。`pts.realworld.json` の rw-e2e は 30000 と true だ。
- 計画の要約に「expected end」を、実行の要約に「end: 実際（expected 期待）」を出す。
- 再生の probe に `--no-full` を足した。affected だけを流すので、確かめるのが速い。

**c19 の計画**

| 再生 | e2e の形 | cart.spec.ts を含むバッチ | affected の時間 |
|---|---|---:|---:|
| 3 | k=1 × 4（ファイルごと） | 103.7s | 118.2s |
| 4 | k=3 × 1 | 39.5s（30s の 3 件が並んで走った）、リトライ 6.2s | 48.8s |

**再生**（42 と同じ 26 コミット）

| 再生 | affected: テスト | 時間 | 最初の失敗 | full: テスト | 時間 | 最初の失敗 | 見落とし |
|---|---:|---:|---:|---:|---:|---:|---:|
| 3 | 800 | 247.0s | 1.7s | 7904 | 482.5s | 3.4s | 0 |
| 4 | 794 | 182.0s | 1.8s | 7904 | 379.7s | 3.0s | 0 |

- affected の時間は 26% 減った。最初の失敗までの時間は、ほぼ同じだった。
- 見落としは 0 のままだ。affected が流して通したテストも、affected だけで落ちたテストもなかった。
- 選んだテストの数も少し変わった（c13 は 63 → 69、c17 は 24 → 15）。
  - 選択は計画より前に決まる。そのため、今回の変更ではなく、map が学ぶカバレッジの揺れとみている（確かめていない）。
- 結果は `results/realworld-replay-2026-12-14-fail-times.{json,md}` にある。

**ほかのコミットの費用**

- c19 を除くと、affected の時間は 128.8s から 133.2s になった（+3%）。
- 壊さないコミット（c25 を除く 17）の合計は、再生 2、3、4 で 58.0s、59.1s、62.0s だった。c19 を除く壊すコミットは、63.8s、63.6s、66.0s だった。
- e2e は、どのコミットでも 1 つのバッチ（k=3 か 4）になった。
  - 前は k=1 のバッチに分け、ほかの suite のバッチと並べて始められた。
  - いまは、ほかの suite のバッチが終わるまで e2e が始まらないことがある（c03-fix、c07-fix、c10 で 0.5〜1.2s）。
- c21（配送料を変える）は 11.7s から 16.3s になった。
  - shipping（k=4）がリトライを 2 回して 2.3s に終わるまで、e2e は待った。
  - 落ちた e2e のバッチが 6.8s、そのリトライが 6.2s かかった。
- base の実行の時間は、再生ごとに 11.5s、12.8s、10.4s と変わった。+3〜5% は、この揺れと同じくらいだ。

**テスト**

- `test/history.test.ts`:
  - 落ちた試行は、通るときの時間を動かさない。
  - 落ちたテストの時間を、unit と suite で学ぶ。
  - failMs の値（`testTimeoutMs` のあるとき、ないとき、ワーカーに散るとき、テストの一部だけのとき）。
- `test/risk.test.ts`:
  - expectedEndMs の値。
  - 落ちる時間を入れた fail-first の計画は、落ちそうな unit を k=1 から k ≥ 4 に移し、期待終了時間が 1s 以上良くなる。
- 188 件が通る。

限界:

- **E[T] は 1 次の近似だ**。
  - unit が 1 つだけ落ちる場合を、それぞれ足すだけだ。2 つ以上が一緒に落ちること（c19 では e2e の 4 ファイルが一緒に落ちた）は数えない。
  - 延びたバッチのあとに始まるバッチへの波及も数えない。
- 落ちるときは、unit の全部のテストが落ちるとみる。cart.spec.ts では 5 件のうち 3 件だった。
- リトライを見ていない。リトライの規則（42）が止めなかった流し直しの時間は、計画に入らない。
- c19 の e2e は k=4 でなく k=3 になった。どちらが速いかは確かめていない。
- e2e を 1 つのバッチにしたので、ほかの suite のバッチを待つことがある（c21）。
- flaky のシミュレーションと bench の probe は、流し直していない。risk のない計画は、通る時間と落ちる時間の学びを分けたこと以外は変わらない。

## 結論と次の一歩

- **1 台の機械で CPU が律速なら、OS に任せるのが強いベースラインになる**。スケジューラの価値は、(1) 分割できないランナーを分ける、(2) クリティカルパス上の rigid なジョブを過剰投入から守る（`test/planner.test.ts` の例）、(3) 下界とのギャップで「スケジューリングの問題なのか、総作業量の問題なのか」を判定する、の 3 点だった
- この OR の枠組みが本当に効くと考える場面は、今回測っていない次のもの:
  - **複数台への分割（CI shard）**: 機械をまたぐと OS の共有が効かない。機械ごとの段取り（checkout、install、キャッシュの復元）が大きい `a` になる。Playwright の `--shard` は件数ベースなので、LPT と履歴で配る余地が大きい（17 で 1 台に見立てて測った: 学習した時間の LPT は、件数の等分より 13〜22% 速い）
  - **容量制約**: メモリ、端末の台数、モデル API のレート制限。OS はこれらを守ってくれない（OOM や 429 になる）。モデルは `resources` で表せるようにしてある
  - **makespan 以外の目的**: 最初の失敗を早く知る（p/t 順）、エージェント型 E2E の $ コスト
- **CPU 重みの学習**: この fixture では w ≈ 1.0〜1.1 だったので、変わったのは主に「batch は k コアを使う」をやめて忙しいワーカーの数で需要を数えたこと（w = 1 で計画した実行は測っていないので、2 つの効果は分けていない）。学習したモデルで計画すると、最初のモデルより 4% 速く（14.1s、14.7s）、見積もりの誤差はほぼ半分（−8%、−14%）。w が大きく効くのは、重いページの E2E（模型 A3: 下界が 87.8s から 111.9s に上がる）や、待つだけのエージェント型 E2E（模型 D4: −7%）
- **学習でいちばん危なかったのはコールドスタート**。再起動直後の 1 回を覚えると w < 1 になり、過剰投入で以後の学習ができなくなって、誤りが残った。I/O の詰まり（PSI）でコールドな実行を見分け、温かい観測を優先するようにした
- **混雑の補正は、モデルの一様な進行率から、batch ごと・unit ごとに測った実行待ちに変えた**。一様な進行率は、ブラウザや I/O を待つスレッドまで遅くなったとみなして補正しすぎ、混んだ batch の w を 1〜2 割高く覚えていた。測った進行率では w の偏りは −1%、unit の偏りは +3%。気をつけるべきだったのは、区間をまたいで足すときの重み（CPU で重み付けすると空いた区間が重くなる）と、単独のときの取り分 `s_alone`。`s_alone` は、混んだ実行の空いた区間からではなく、単独で走った batch から学ぶ必要があった。そうすると sequential と parallel の見積もりは ±2% に入った
- **unit の時間は、同じ suite のワーカーが同時にいくつ走るかで伸びる**（8）。e2e は単独の k=4 で、補正後も 1.5 倍になった。k=1 の起動を 3 つ並べても同じように伸びたので、1 回の起動の k ではなく、suite の同時ワーカー数 n の関数として学ぶ必要があった。k だけで学ぶと、プランナーは「分割すれば伸びが消える」と考えて e2e を 3×1 に分け、18.6s かかった。f(n) で、計画した実行の見積もりの楽観は −8〜−9% から −4〜−5% に、形を固定した悪い計画も ±2% になった。f は混んだ実行から学ぶと崩れやすい（進行率 0.5 未満では使えない。0.5 以上でも最大 0.24 ずれる）。k ごとに単独で走らせる較正から学ぶと、計画した実行の見積もりは ±1% に入り、探索した計画は 13.4s とこれまでで最も速かった（9）
- **混んだ実行での遅れは、基準の時間に入れると打ち消し合いで見積もりを合わせてしまう**（10）。単独の時間（solo）を別に持ち、遅れを分けて測ると、sequential の見積もりは +8% から +2% になった。遅れは CPU の進行率では説明できず、同じブラウザを使う e2e と並んだ playwright に集中していた（1.1〜1.5 倍、ほかの組はほぼ 1）。組ごとの係数を全部持つと、学習の数回では過学習するので、サービスを共有する組だけにした。ただし、膨らんだ基準の時間が隠していたシミュレータの穴（既定より大きい k で単独に走る batch の、自分のスレッドどうしの取り合い）が表に出て、計画した実行の見積もりは −5〜−9% と楽観的になり、探索した計画は 15.2s と遅くなった
- **自分のスレッドどうしの取り合いは、需要がコア数を下回っても起きる**（11）。k=4 の e2e は単独でも進行率 0.82〜0.84 で、需要（忙しいワーカー × w）からは見えない。単独で走った batch の進行率を suite と k ごとに持ち、シミュレータが suite の同時ワーカー数 n で引くと、3 つのベンチの計画した実行 12 個で、見積もりの誤差の平均は −7% から −3% に、絶対値の平均は 7.0% から 4.6% になった。batch の k で引くと、k=2 の batch が 2 つ並んだときに外れる（−12%）。f(n) と同じで、取り合いは 1 回の起動ではなく suite の同時ワーカー数で決まる。残る楽観は、playwright と e2e が並ぶ計画の干渉で、学習の実行でのワーカー数によって c が 1.00〜1.28 と変わる
- **調査の提案の段 1〜4 で、価値があったのは測る側だった**（12）。投入を記録して再生できるようにすると、11 の「探索した計画が最初のモデルの計画より遅い」は、モデルの順位の取り違えだと分かった。広い探索の得（モデルの上で 0〜4.6%）はモデルの誤差（絶対値の平均 4.5%）より小さく、実機では同点の順序が 6% 遅かった。見積もりのモデルの変種（log 空間、USL、ワーカー数による干渉、因子分解）は、どれも誤差を縮めなかった。残る誤差は、計画の形と順序で決まる
- **結果とカバレッジは、形式をそろえれば言語に依らず扱える**（13）。7 つの結果の形式と 4 つのカバレッジの形式を 1 つのモデルで読むと、5 つのランナーを command アダプターだけで動かせた。unit の時間は専用のアダプターと ±3% で合った。node:test と Playwright のカバレッジを比べると、e2e が全行を実行するユニットテストのうち 2 つは、行の中の分岐を自分だけが実行していた。行だけで比べると、消すべきでないテストを消すことになる。この例で時間が減るのは e2e の側だった。ユニットテストを全部残しても、コードを 1 つも失わずに e2e の 56% を外せた
- **変わった行に触れるテストだけを流すと、壊れたテストを見落とさずに、CPU を 3 分の 1 減らせた**（14）。shop の 21 個の変異で、見落としは 0、選んだのは延べ 39% だった。効いたのは、行の中の文字の範囲（負の税率の throw を通る 1 件だけを選ぶ）と、import の行の扱いだ。import の行は V8 がコードに数えないので、最初の規則では、ないモジュールの import で壊れた e2e 5 件を全部見落とすところだった。経過が減るのは e2e が丸ごと外れるときだけで（2s から 0.1s）、1 件でも選ぶと起動の固定費が残る
- **落ちそうなテストを先に並べるには、行の粒度の履歴が要る。ただし、この shop では実際の実行は速くならなかった**（15）。同じ行が前に同じテストを壊していれば、leave-one-out で、最初の失敗までの時間は短い順の 0.184 から 0.098 になった（e2e だけでは 0.530 から 0.300。oracle は 0.079 と 0.205）。テストやファイルの粒度の履歴は、短い順より悪いことが多かった。どこを変えたかを見ないからだ。ただし、行が効く変異の族は最初の結果を見てから足したもので、最初の 37 個では行の履歴は何も足さなかった。実際の実行では、4 コアだと全部が同時に始まり、1 コアだと Playwright がファイルを名前順に並べるので、順序を変える余地がほとんどなかった。前に出すための batch は起動を 1 回増やすので、プランナーは選ばなかった。e2e の失敗を分かった時点で知らせるように、Playwright の結果を TAP で流すようにした
- **ランナーを外から起動しても、上乗せは小さくできる**（16）。node:test と vitest を同じ形で走らせると、pts の上乗せは最初 +140〜210ms あった。いまは +17〜67ms（1〜7%）になった。大半は TypeScript の読み込み（型の除去で約 55ms）と、読み込みのたびに起動していた `getconf` だった。どちらも pts の仕事ではない。計画や結果の書き出しは、合わせても 10ms 前後だった。学習する既定の動きは、4 コアを使い切る形を選ぶので、ランナーを既定の 3 ワーカーで直接走らせるより 5〜20% 速い
- **リトライとシャードは、ランナーの外に出すと、どのランナーでも同じ規則で扱える。ただし、Playwright の流し直しは高くつく**（17）。落ちたテストだけを、アダプターごとの選び方（名前の正規表現、pytest の node ID、cargo の `--exact`）で流し直す。判定は ResultDB v2 の 5 つにした。Playwright を別のプロセスで流し直すと、1 回 1.0〜1.2s かかった。自前のリトライより 1s 高い。学習した時間でシャードに配ると、件数で等分するより 13〜22% 速かった。件数の等分では、どの suite でも余りが 1 台目に行く。下界での局所探索は、学習の前（事前分布だけ）にだけ効いた（4〜5%）
- **flaky なテストは、同じコードで通ったか落ちたかを溜めれば、リトライなしでも見つけられる**（18）。4 つのランナーの 27 件のうち、既知の率で落ちる 7 件を、誤検知なしで全部見つけた。本当に壊した 2 件は隔離しなかった。証拠を 2 つで隔離すると、45 回のうち落ちた実行は、リトライなしの 32〜40 回、リトライ 2 回の 4 回から、2 回になった。流し直しも 97 回から 40 回に減った。見つけるまでの回数は落ちる率でほぼ決まり、率 0.5 で 3 回、0.1〜0.15 で 4〜16 回かかった。同じコードでの 1 回目どうしの証拠は、リトライの証拠と同じか、それより速かった。LUCI の変化点は、壊れた区間の始まりを 3 回目に見つけた。一方、flaky さの増減や短い故障の終わりは、50 回では見えなかった。出たテストが、出る前の証拠ですぐ入り直す誤りは、実験で見つけて直した
- **隔離中のテストも、新しいコードか新しい理由で落ち続けたら落とす**（19）。見張りがないと、隔離中の 2 件を壊した 10 回は全部通った。見張りをつけると、どちらも壊れた最初の実行で落とし、誤報は 0、壊した区間の外の時間は変わらなかった。変化点では、もともと落ちるテストの短い故障は見えなかった。オフラインで 10 万回ずつ繰り返すと、関係のない変更 1 回あたりの誤報は 0〜3.0e-3 で、どれも α = 0.01 より少なかった。新しい理由の故障は 2 試行で、同じ理由の故障は 3〜20 試行で落とした。最初は flaky の率を履歴の全体から取っていて、変更で入った flake の率が薄まり、誤報が α を超えた。直近 30 判定から取るように直した
- **見張りの誤報は、隔離中のテストの数で割って実行あたりに抑える**（20）。割らないと、関係のない変更が m 件の flaky 全部に触れたとき、誤報で落ちる実行は m = 10 で 1.2%、50 で 6.2%、200 で 22% と、m にほぼ比例して増えた。α / m で判断すると、m によらず 0.14% 以下に収まった。増える試行は変わらない。代わりに、flake と同じ理由の故障を落とすまでが 6 試行から 9〜13 試行に延び、2〜3 回目の実行になる。新しい理由の故障は 4〜5 試行で、最初の実行で落とした
- **「同じコード」は、テストが触るファイルで見る**（21）。1 つのファイルの変更で新しいコードになるテストは、node のユニットテストで平均 24%、ページ全体を読む e2e で 83% だった。suite の digest ならどちらも 100% だ。55 回のシミュレーションでは、壊した区間の外で見張りの対象になる判定が 4 から 3 に減っただけで、証拠と検知は変わらなかった。変更が 5 回しかなく、どの状態でも通った実行があったからだ。
- **見張りの誤報は、α を見張りの列に配れば、実行を重ねても積もらない**（22）。実行あたりに割る（20）だけだと、1000 回の実行で誤報が 0.14〜0.24 回出て、1 回でも出る割合は 1 割を超えた。割らなければ 1.8〜9 回だ。見張りごとに α·γ(t)·(D+1) で判断する e-LOND では、200 回の繰り返しで誤報は 0 だった（m = 50 では 100 回に 1 回）。代わりに水準が下がる（260 番目で 1.6e-6）ので、6 試行では flake と同じ理由の故障を最初の実行で落とせなくなった。試行の上限を 10 に上げ、決着しない見張りを同じコードの次の実行に持ち越すと、故障を落とすまでの実行は中央値 1 回、p90 2〜3 回になった。20 の割り方（p90 2 回）より、p90 で最大 1 回遅いだけだ。警報を出したコードでは、次の実行から見張り直さずに落とす。最初の版はこれをせず、壊れた web の実行ごとに 7 試行ほど流し直していた
- **運用の期間が決まっていれば、見張りの α はその中で配り切れる**（23）。期間の α を実行ごとに貯め、見張りが始まるたびに、貯まってまだ使っていない分の半分を渡す。見張りの来る割合を知らなくても取り分はほぼ等分になり、1000 回の期間で α の 99.4% を使った（22 の γ は 31%）。水準は 10 倍ほどになり、flake と同じ理由の故障を最初の実行で落とせる割合は、lond で 39〜47% から 55〜66% になった。誤報は spend で 0、lond で 1000 回に 0.005〜0.08 回（FDR 0.0008 以下）だった。保証は期間ごとになるので、既定は期間なしのままにした。見張りが多いと（50 件）、期間の始めの故障は 22 の γ より遅くなった
- **同じ DB の写しから並んで走る実行には、レーンで番号と期間の α を分け、まとめるときに二重に使った分を返す**（24）。それまでのまとめ方では、4 本同時で、見張りが使った α が帳簿より最大 0.57 多く、期間 1000 回では期間の α の 1.9 倍を使った。保証は崩れていた。マージでの修復（同じ番号の見張りを移し、同時に続けた見張りには取り分を 1 つ足し、借りの行で返す）で、使った分はいつも帳簿の中に入った。ただし期間の方式では、どの実行も同じ残りを取るので取り分が尽き、故障を 20 ラウンドで落とせた割合が 93〜94% に下がった。レーン（レーン i は t ≡ i mod L の番号と、期間の α の 1/L）では、帳簿との差は 0 で、最初のラウンドで故障を落とした割合もいちばん高かった（38%、期間ありで 58%）。修復は、レーンを使い間違えたときの安全網にした
- **レーンは、CI の実行の通し番号から自動で割り当てられる**（25）。実行 n をレーン (n − 1) mod W + 1 にし、W は、各実行が記録した「写しになかった、あとで DB に入った実行」から学ぶ。同時に走る数が一定（4 本）なら W = 4 を学び、手で渡したレーンと同じ数になった。修復で返した二重はラウンドあたり 0.0005 で、PR 番号で決めたとき（0.20）や修復だけ（0.59）よりずっと少ない。1 本ずつ走る時期と混む時期が交互に来ると、W は静かな時期に 1 まで下がった。そのため、W を 4 に固定したレーンより故障を早く落とした（期間なしの p90 で 7 ラウンドから 4 ラウンド）。同じ故障に立つ見張りも 2.68 から 2.06 に減った。最初の混んだラウンドだけは W を知らないので、期間ありでは取り分をしばらく使い切る
- **LOND の D は、レーンごとの警報ではなく、故障（テスト、variant、コード）の数で数える**（26）。行で数えると、4 本のレーンが同じ故障を見つけるたびに D が 4 増え、水準が上がる。見張りの単位の FDR は保たれるが、本物の故障の 4 行が誤報を薄めるので、故障の単位では保証がない。MC（α = 0.1、期間 250 回）では、故障の単位の FDR は行の単位の約 4 倍（0.020）だった。故障で数えると、D を少なく数えるだけなので e-LOND の保証はそのまま残り、故障の単位でも成り立つ。期間ありの誤報は 1/3〜1/5 になり、故障の単位の FDR は 0.0058 以下だった。代わりに水準が 2〜4 倍下がり、故障を最初のラウンドで落とす割合が 4〜14 ポイント下がった（中央値と p90 はほぼ同じ）
- **見張りの期間は、実行の回数ではなく、時間でも区切れる**（27）。`--watch-period 3mo` は暦の四半期で、α は経った時間で貯まる。実行の時刻で期間を決める。90 日の平均の実行の数（450 回）で区切ると、実行の数が変わる世界では、四半期の 34〜70% で α を 1 より多く使った（最大 2.16）。混み具合が一定でも、切れ目がずれて 41% の四半期で 1 を超えた。時間で区切ると、どの四半期でも 1 以下だった。α は静かな四半期に多く、混んだ四半期に少なく回る（spend で、最初の実行で落とす割合が 43% → 48%、44% → 38%）。中央値と p90 は変わらなかった。時計が狂っても期間の 1 は超えないが、遅れた時計の実行は取り分が小さく、故障を見逃しうる
- **「同じコード」は、テストが走らせたコードのブロックで見る**（28）。JS/TS のファイルを先頭の文（ブロック）に分け、digest には次のブロックの中身だけを、コメントを除いて入れる: テストが走らせたブロック、import、カバレッジを取ったあとに足されたブロック（関数の宣言を除く）。実際の編集のリプレイでは、27 個のコメントが、どのテストにとっても新しいコードにならなくなった（ファイル全体の digest では、テストの 17〜100%）。カバレッジが挙げるファイルに、呼ばない関数を足しても同じだった。テストのファイルでは、ほかのテストのブロックを外した。そのため、コードの変更で新しいコードになるテストは、flaky-node で 33% から 13% になった。一方、走らせたブロックの変更では、ほとんど減らなかった。node:test のカバレッジはプロセスごとなので、同じファイルのテストは、どれも同じブロックを走らせたことになるからだ。55 回のシミュレーションでは、テストあたりの digest が 2.37 から 1.81 に減り、42 回目のコメントは見張りの対象から外れた。行ではなくブロックにしたのは、flaky なテストでは、走る行が実行ごとに変わるからだ
- **5 つの言語のカバレッジを、同じブロックの規則で sources に使える**（29）。pytest は coverage.py の context でテストごとに、cargo test は `-C instrument-coverage` でバイナリごとに、Playwright は Chromium の V8 でテストごとに取った。MoonBit と OCaml はテストを 1 件ずつのプロセスで流し、テストごとに取った。言語ごとの違いは、コメント、続きの行、テストと関数の宣言の書き方の表に閉じ込めた。カバレッジが行を持たない const や型は、テストが入れるブロックに名前が出るときだけ入れた。実際の編集のリプレイでは、どの言語でも、コメントと、カバレッジが挙げるファイルへの呼ばない関数の追加が、新しいコードにならなくなった。また、コードの変更で新しいコードになるテストは、テストごとのカバレッジで 100% から 50〜75% になった。55 回のシミュレーションでは、テストあたりの digest が 2.3 から 1.7 に減り、壊した区間の外で見張りの対象になる判定は 4 から 2 になった。MoonBit と OCaml の flaky なテストは、隣のテストを壊した RESTOCK の変更でも、同じコードのままだった。bisect-ppx-report の coveralls は、点のどれかが走らない行を 0 にするので、走った関数を走らせなかったものとして外してしまう。そこで `.coverage` を直接読んだ
- **ブロックは、クラスのメソッド、describe の中のテスト、impl や mod の中の関数まで分けられる**（30）。入れ物の中の、いちばん浅い列の文をメンバーにし、行はいちばん内側のブロックで数える。実際の編集で、py のコードの変更で新しいコードになるテストは 62% から 54%、rust は 32 と合わせて 71% から 44% になった。node:test はカバレッジがファイルごとなので、ほとんど変わらなかった。
- **Go も同じ表に入る**（31）。`func (s *Stock) Take` を `func Stock.Take` とし、テストのバイナリを 1 回組んで 1 件ずつ流す。55 回のシミュレーションで、Go の flaky を見つけ、RestockBy の故障を最初の実行で落とした。
- **cargo test も 1 件ずつのプロセスにすれば、テストごとにカバレッジを取れる**（32）。stable の libtest はテストの時間を出さないので、プロセスの時間を足した。29 で 35 回目に新しいコードになった rust の flaky なテストは、digest が 1 つのままになった。
- **digest は、カバレッジが学ぶと変わる。過去のラベルを、そのコードが今の map で同じ digest になる限り引き継ぐ**（33）。web の 2 件は、コードを変えないのに 2、3 回目にラベルが変わっていた。引き継ぐと、ラベルが変わるのは本当にメニューを変えた実行だけになった。
- **選択と digest は、同じ「届くブロック」で決めないと食い違う**（34）。JS 以外の 23 個の変異で、const の変更を 4 個見落としていた。カバレッジが測らない、テストが届くブロックへの変更でも選ぶようにすると、見落としは 0 になり、選ぶテストは延べ 37% から 42% になった。fail-first の行の履歴は、変異ごとに壊すテストが違うこの fixture では、短い順より遅かった。
- **flaky なテストの原因の行は、同じテストの落ちた試行と通った試行のカバレッジを比べれば出る**（35）。Ochiai の式で、全部の試行が走らせた行のスコアを床にした。正解の行がある 6 件は全部 1 位（スコア 1.00）で、行で言えない 4 件（タイミング、1 行の分岐）では何も出なかった。
- **テストのファイルも、届くブロックで見れば、変わったテストだけを選べる**（36）。テストごとのカバレッジがあり、宣言からテストを見つけられるファイルでは、テストが届くブロックが変わったテストだけを選ぶ。テストのファイルの 9 個の変異で、選ぶテストは延べ 71% から 24% になり、見落としは 0 だった。rust の lib.rs のコメントの変更は、2 件から 0 件になった。
- **1 行の分岐は、走った部分で数えれば分けられる**（37）。bisect の点を、行の中の部分の始まりとして残し、走った部分ごとに数える。OCaml の flaky なテストの原因（`then ▸stock - a`）が 1 位（1.00）で出た。走らなかった部分は数えない。途中で止まった試行が原因に見えるからだ。V8 でも同じことができた（39）。
- **fail-first の段の重みは、fixture によって効き目が逆になる**（38）。言語の fixture で短い順に並ぶには、テストとファイルの段をやめる必要がある。その設定は shop の e2e を遅くした（0.282 → 0.355）。経験ベイズで重みを選んでも良くならず、重みは今のままにした。
- **node:test もテストごとのプロセスにすれば、1 行の分岐まで原因を出せる。ただし、比べるのは同じコードの試行だけにする**（39）。V8 は文字ごとの回数を正しく持つので、構文（oxc-parser）で行を部分に分ければ、走った分岐が分かる（37 の「V8 ではできない」は誤りだった）。node の cart の原因（`? ▸stock - 1`）は、throw の部分と同点の 1 位になった。最初のシミュレーションでは、本当の故障の試行が原因より上に出た。37 のほかのテストのファイルを除く規則は、コードでもある unit（rust の src/lib.rs）の原因を消していた。同じコードで通りも落ちもした試行だけを比べ、ほかのテストのファイルはテストとして読み込んだときだけ除くと、原因のある 8 件は全部 1 位になった。選択は、flaky-node の cart の変異で、ファイルの 1/3 からテストの 3/8 になり、見落としは 0 のままだった。
- **原因と落ちたところが同点なら、失敗のスタックで分けられる**（40）。スタックは、落ちたところとそこへの呼び出しを指し、落ちる前に走り終えた原因のコードは指さない。同じスコアの行では、スタックが指す行を後ろにする。node の cart の原因の部分は、throw の部分と同点の 1 位から、単独の 1 位になった。シミュレーションで、ほかのテストのファイルの import の行が残る穴（39 の規則）も見つけて直した。
- **テストごとのカバレッジは、テストごとのプロセスでなくても取れる**（41）。V8 のカバレッジを、プロセスの中でテストの間に取る（取ると回数が 0 に戻る）。node-each は、ファイルごとのプロセスで、テストごとのプロセスと同じ行を出した。flaky-node で 約 405ms から 約 162ms になり、カバレッジを付けた node --test（約 147ms）に近づいた。タイトルを計算するテストと、サブテストもテストごとになった。
- **多言語の実際のプロジェクトでも、選択は見落としなしで効いた。効かなかった理由の大半は、カバレッジの外にあるもの（コメント、データ、ヘルパーの追加、タイムアウトのリトライ）だった**（42）。Rust、Go、TypeScript、Python、Playwright の本屋で 26 のコミットを再生すると、流したテストは full の 10%、時間は 51%、最初の失敗までは半分（1.7s 対 3.4s）で、見落としは 0 だった。最初の再生では、コメントだけの変更で suite を全部流し、データの JSON で 205 件を選び、30s のタイムアウトを 3 回流していた。拡張子ごとのコメント、テストが読んだファイル、flake の確率と赤の費用で決める流し直し、新しい名前の関数の追加を入れて直した。全部を流す時間は、go-tap のパッケージごとのプロセスと pytest の sys.monitoring で、カバレッジつきで 11.2s から 9.1s になった（native-seq は 8.9s）。残る遅さは、計画が通るときの時間で立てられていることだ。タイムアウトする 3 件が k=1 のバッチで直列に走った。
- **計画は、落ちるときの時間でも見る**（43）。通った試行と落ちた試行の時間を分けて学び、落ちるときの unit の時間（全部のテストが待ちの切れるまで走る）を、壊す確率で重みを付けて期待終了時間に足した。c19 の affected は 118.2s から 48.8s になった。再生の合計は 247.0s から 182.0s（−26%）で、見落としは 0 のままだった。代わりに、ほかのコミットは 3〜5% 遅くなった（機械の揺れと同じくらい）。e2e を 1 つのバッチにしたので、ほかの suite のバッチを待つことがある。
- 次にやるなら: 落ちたところが原因でもある行（py の raise）を、症状の行と見分ける、cargo test の原因の行を LLVM の領域（segments）で行の中まで数える、実際の変更の列で fail-first の段の効き目を確かめる、ランナーのプロセスを残したまま流し直す（Playwright の server モードや、node:test の `--watch` のような常駐）、シャードの計画が楽観的な理由を調べる、本物のリポジトリの CI の履歴で検知を確かめる、期待終了時間に、一緒に落ちる unit、後ろのバッチへの波及、リトライを入れる（43）、本物のリポジトリの履歴で行の粒度の効き目を確かめる、広い探索にも E[V] を入れる、同じ変更で一緒に落ちるテストの相関、一部だけを流す unit と全部を流す unit が混ざった batch でも絞る（Playwright の grep はファイル名も見る）、サーバー側のカバレッジと読んだファイル（サービスのプロセスに `NODE_V8_COVERAGE`、42 の e2e）、Go と Rust のテストが読むファイル（42）、optimized の計画が parallel より遅い理由（42）、起動の数と形（m×k）ごとの伸びを学ぶ（12 の e2e を分けた形）、干渉を並んで走る時間とワーカー数の関数にする（11、12）、投入の上限を測った使用率で数える（12 の rigid の待ち）、予測超過のオンライン補正、サービスを共有しない suite の混んだときの遅れ（k=4 の vitest）、playwright と e2e のワーカーがブラウザの中で何を取り合っているかを確かめる、計画した実行の見積もりが楽観的な残りの理由を調べる、プランナーのシミュレーションでも待ちの種類を区別する、タスクごとの I/O 遅延でコールドを判定する、学習が少ないうちの安全装置、プランナー本体での複数台（`examples/multi-machine.ts` は別の模型）、未知の suite に対する悲観的な見積もり、e2e のリプレイキャッシュに当たるかどうかを unit の属性にすること
