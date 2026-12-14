# flaky テストについて Google（と Chromium の LUCI）がしていること

proctor の結果 DB・flaky の検知・隔離（[docs/results.md](../docs/results.md) の §18、§19）の下調べ。2026-12-10 に一次資料を読んで、要点を書き出した。数字はどれも出典のまま。Google Testing Blog の 2 本は WebFetch で本文が取れなかったため、HTML を落として本文を抜き出して読んだ。

## Google の記事と論文

**Micco, "Flaky Tests at Google and How We Mitigate Them"（2016-05-27）** https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html

- flaky な結果の定義は「同じコードで、成功と失敗の両方が出るテスト」。
- テストの実行のおよそ 1.5% が flaky な結果を返す。何らかの flaky さを持つテストは 16% 近くある。成功から失敗への遷移のおよそ 84% に flaky なテストが関わる。
- presubmit での対策は二つ。失敗したテストだけを再実行する。失敗したら自動で再実行することもできる。flaky と印を付けたテストは 3 回続けて失敗したときだけ失敗を報告する（15 分のテストなら検知が 45 分遅れる）。
- flaky さが高すぎるテストを自動で隔離する道具がある。しきい値の数字は書かれていない。隔離するとテストはクリティカルパスから外れ、バグが起票される。ただし本物の競合状態を隠しうる。
- flaky さの水準の変化を検知し、その変化を起こした変更を特定しようとする道具もある。

**Listfield, "Where do our flaky tests come from?"（2017-04-17）** https://testing.googleblog.com/2017/04/where-do-our-flaky-tests-come-from.html

- CI で走るテストはおよそ 420 万。そのうち 1 週間に一度でも flaky な実行があったのはおよそ 6.3 万（2% 未満）。
- サイズのラベル別では、small の 0.5%、medium の 1.6%、large の 14% が flaky。
- flaky さとの線形の当てはまり（r²）は、バイナリサイズで 0.82、RAM で 0.76。道具別では、全体 1.65%、Java WebDriver 10.45%、Python WebDriver 18.72%、Android エミュレータ 25.46%。道具よりサイズのほうが flaky さをよく予測する。

**Memon ほか, "Taming Google-Scale Continuous Testing"（ICSE-SEIP 2017）** https://research.google/pubs/pub45861/

- CL × テストターゲットごとに結果を持つ。データは 50 万超の CL、550 万超のターゲット、40 億超の結果。
- 結果の種類は PASSED / FAILED / AFFECTED（影響は受けたが走っていない）/ SKIPPED など。
- 遷移（P→F が破壊、F→P が修正）を "edge" と呼ぶ。P と F のあいだに AFFECTED がないときだけ犯人の CL が一意に決まり、それは edge の 77% だった。
- 成功も失敗もしたターゲット 115,160 のうち 46,694 は flake で、本物の edge は 68,466（全体の 1.23%）だった。

**Ziftci & Cavalcanti, "De-Flake Your Tests"（ICSME 2020）** https://storage.googleapis.com/gweb-research2023-media/pubtools/6478.pdf

- 各テストに flaky さのスコアを付ける。最近の実行ほど重くする。スコアが 0.1 未満のテストは扱わない。
- 対象のテストをトレース付きで 50 回走らせる。計装するのはそのテストのチームのコードだけ。
- DIVERGENCE の手順。失敗したトレースそれぞれに、最長の共通接頭辞を持つ成功トレースを組み合わせる。そして、共通の行と最初に分かれた行を出す。
- 報告は HTML で、共通の行が灰色、成功側だけの行が緑、失敗側だけの行が赤になる。対象言語は C++ と Java。
- 83 件のうち 68 件（82%）で、報告が実際の修正箇所を言い当てた。

**Henderson ほか, "Flake Aware Culprit Finding"（ICST 2023）** https://hackthology.com/pdfs/icst-2023.pdf

- 容疑の CL n 個と「犯人なし」の上に確率分布を持つ。テストの過去の失敗率から flake 率 f̂ を見積もる。
- 成功は信じるが、失敗は flake でありうると扱う。成功したら、それ以前の容疑は 0 にし、残りに (1−f̂) を掛ける。失敗したら、それより後の容疑に f̂ を掛ける。次に走らせるのは、累積確率が 0.5 に届く最初の容疑。
- 13,000 件超の破壊のおよそ 40% は犯人がいなかった（flake だった）。

## Chromium の ResultDB（luci-go `resultdb/proto/v1`）

- TestResult は `test_id`、`result_id`、`variant`、`status_v2`、`failure_reason`、`duration`、`tags`、`start_time` を持つ。`result_id` は 1 回の invocation の中でテストごとに一意なので、リトライは別の行になる。`variant_hash` は sorted な "k:v\n" の sha256。 https://chromium.googlesource.com/infra/luci/luci-go/+/refs/heads/main/resultdb/proto/v1/test_result.proto
- `status_v2` は PASSED / FAILED / SKIPPED / EXECUTION_ERRORED / PRECLUDED。EXECUTION_ERRORED と PRECLUDED は flake 率や失敗率の計算から外す。
- FailureReason の kind は ORDINARY / CRASH / TIMEOUT。エラーのメッセージ（クラスタリングに使う）は 1024 バイトまで。 https://chromium.googlesource.com/infra/luci/luci-go/+/refs/heads/main/resultdb/proto/v1/failure_reason.proto
- variant は `map<string,string>`。キーを変えると結果の履歴は実質リセットされる。
- TestExoneration（免除）は理由を持つ。OCCURS_ON_MAINLINE、OCCURS_ON_OTHER_CLS、NOT_CRITICAL、UNEXPECTED_PASS。 https://chromium.googlesource.com/infra/luci/luci-go/+/refs/heads/main/resultdb/proto/v1/test_exoneration.proto
- v2 の verdict（テスト × variant ごとに、その invocation の結果をまとめたもの）は次のとおり。exoneration があれば EXONERATED で上書きされる。 https://chromium.googlesource.com/infra/luci/luci-go/+/refs/heads/main/resultdb/proto/v1/test_verdict.proto
  - FAILED：失敗があり、成功がない
  - FLAKY：成功と失敗の両方がある
  - PASSED：成功があり、失敗がない
  - SKIPPED：skip だけ
  - EXECUTION_ERRORED：実行エラーだけ

## LUCI Analysis

- **flaky の判定。** 「flaky な source verdict」は、同じソースで期待どおりの実行と期待外れの実行の両方を持つ verdict のこと。判定には次の三つすべてが要る。 https://chromium.googlesource.com/infra/luci/luci-go/+/refs/heads/main/analysis/proto/v1/test_variants.proto
  - `flake_threshold`（例 2）
  - `flake_rate_threshold`（例 0.01、±7 日、最小 100 件）
  - `flake_threshold_1wd`（±1 平日）
- **Chromium での実際の値。** `flake_threshold` 3、rate はオフ、`flake_threshold_1wd` 1。リトライが 1 回だと、50% の確率で落ちるテストでも flake 率は 25% 前後にしかならない。 https://chromium.googlesource.com/chromium/src/+/refs/heads/main/infra/config/luci-analysis.cfg
- **失敗理由のクラスタリング。** 数字・16 進・base64 らしい並びを `%` に置き換え、さらにマスク用の正規表現を当てる。その SHA-256 の先頭 16 バイトをクラスタの ID にする。ルールは BigQuery SQL のサブセットで書く（`reason LIKE "% exited with code 5 %"`）。 https://chromium.googlesource.com/infra/luci/luci-go/+/refs/heads/main/analysis/internal/clustering/algorithms/failurereason/failurereason.go
- **変化点の分析。** テスト × variant × ブランチごとに行う。 https://chromium.googlesource.com/infra/luci/luci-go/+/refs/heads/main/analysis/internal/changepoints/bayesian/bayesian.go
  - 期待外れの結果を返した実行の率に Beta(0.3, 0.5) の事前分布を置く。
  - 尤度（ベータ二項）を最大にする分け目を探し、増分 + ln(0.0001) > 0 なら採る。左右それぞれに同じことを繰り返す（二分割の再帰）。
- **バグの自動起票。** 指標のどれか一つがしきい値を超えたら起票し、全部が下側のしきい値を下回ったら閉じる（ヒステリシス）。

## Apple と Meta（参考）

- Apple（ICSE-SEIP 2020）は flaky さを順位付けできる値として扱う。
  - entropy でランダムさを、flipRate で時間方向の揺れを見る。flaky さを 44% 減らし、障害検出の損失は 1% 未満だった。 https://2020.icse-conferences.org/details/icse-2020-Software-Engineering-in-Practice/2/Modeling-and-Ranking-Flaky-Tests-at-Apple
  - 式は元の論文で確かめていない（ACM の PDF が 403 だった）。二次資料によれば、flipRate = 連続する結果が入れ替わった回数 / (n−1) で、同じ版の実行ごとに出して指数移動平均でならす。 https://arxiv.org/pdf/2302.09330
- Meta の PFS（2020）は Stan のベイズモデルで「同じ版で成功しえたのに失敗する確率」を見積もる。ふだんの CI の結果だけを使い、再実行を足さない。 https://engineering.fb.com/2020/12/10/developer-tools/probabilistic-flakiness/

## proctor に持ち込むもの（ここからは推測と設計）

1. 試行ごとに 1 行持つ（invocation、テスト、variant、試行番号、状態、時間、失敗理由）。verdict は v2 の規則で導く。
2. 「同じコード」はテストごとに決める。テストが触った行の中身とテストファイル自身のハッシュを使う（カバレッジの地図がある suite）。地図がない suite は、追跡されたファイル全体のハッシュを使う。Google の「同じ CL」より細かい。
3. 隔離は免除（exoneration）の一種として実装する。テストは走らせ続けるが、失敗しても止めない。入るしきい値と出るしきい値を分ける。
4. 失敗理由は、数字と 16 進を `%` にしてからハッシュし、クラスタにする。
5. 変化点は、テストごとの「期待外れ」の列をベータ二項の二分割で見る。
6. リトライで「失敗した試行」と「成功した試行」の両方のカバレッジが取れたら、成功側だけ・失敗側だけの行を原因の手がかりとして出す（De-Flake の簡易版）。
