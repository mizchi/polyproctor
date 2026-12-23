# KPI: どれだけ早く落ちたと知るか、予測はどれだけ当たったか

ppr と ppr 自身の CI の KPI の定義、§85 の時点の値、目標を書く。どれも実行ごとに記録する。§85 で入れた（経緯と測り方は [results.md](results.md) の §85）。再実行を前の試行の続きから流すのは §86 だ。

## 1. 何を測るか

壊れた変更を push してから「落ちた」と知るまでの道のりは、次の鎖になっている。どの輪も KPI として測る。

```
run created ─ queue ─ job starts ─ setup ─ ppr starts ─ startup ─ run starts ─ … first failure ─ retries ─ failure for good ─ status
                                                                                                         (verdict)          (red)
                                                                                          … the last test ─ end ─ status (green)
```

| KPI | 定義 | 記録 |
|---|---|---|
| 赤までの時間 | CI の run ができてから、最初の失敗が確定するまで（commit status の `ppr` が failure になるまで） | `ci.createdAt` から `startedAt + startupMs + verdictMs` まで。`ppr kpi` の `CI: run created → first failure for good`。外からは `scripts/ci-kpi.mjs --runs N` の red |
| 緑までの時間 | CI の run ができてから、ppr が通って終わるまで | `ci.createdAt` から `endedAt` まで。`CI: run created → ppr ends (passing)`。外からは green（ジョブの終わり） |
| 待ち | run ができてから、ジョブが始まるまで | `ci.jobStartedAt − ci.createdAt` |
| 準備 | ジョブが始まってから、ppr が始まるまで（checkout、ツール、パッケージ、状態のキャッシュ） | `startedAt − ci.jobStartedAt` |
| ppr の起動 | ppr のプロセスが始まってから、最初の batch が始まるまで（node、構成、unit、カバレッジの map、予測、計画） | `startupMs` |
| 最初の失敗の確定 | 実行の始まりから、リトライを含めて落ちたと決まった最初のテストまで | `verdictMs`（最初に落ちた試行は `firstFailureMs`） |
| 最初の失敗からリトライまで | 最初に失敗を報告したバッチが最初のリトライを開始するまでの時間。再試行で通った場合も含む。そのバッチが再試行しなかった場合は集計に入れない | `firstRetryWaitMs`。集計は `firstRetryWait` の中央値と p90（§111） |
| 実行の時間 | 実行の始まりから終わりまで（`--bail` で止めた実行は除く） | `wallMs` |
| 見積もりの誤差 | （実測 − 見積もり）/ 見積もり。終わりは通った実行で計画の終わりと、確定は落ちた実行で「落ちたときの確定の期待値」E[V \| 失敗] と比べる。fail-first の E[V] は、落ちない実行の終わりも含むので、落ちた実行とは比べない | `estWallMs`、`estFailingVerdictMs`（E[V] は `estVerdictMs`、期待終了時間は `estEndMs`） |
| 影響範囲の予測: 見落とし | 確定した失敗のうち、予測した unit の外にあったテスト（予測した実行だけで数える） | `escaped`。`impact: recall` |
| 影響範囲の予測: 精度 | 予測した unit のうち、確定した失敗を出した unit の割合（落ちた実行だけで数える） | `predicted.units`、`failedUnits`。`impact: precision` |
| 影響範囲の予測: 大きさ | 予測した unit の、計画した unit に対する割合 | `impact: predicted units / planned` |
| 最初に落ちた unit の順位 | 確定した失敗を出した最初の unit の前に、計画が始める unit の数 + 1。計画が同時に始める unit（同時に始まる batch の、同じ波の unit）は同じ順位（1 が最良） | `firstFailRank` |
| 変異を検出した unit | fail-first で読み込んだ検出履歴に suite とファイルが一致した unit の数。1 ファイルで何個検出しても 1。生成を省いた suite の検出履歴は数えない | `mutation.matchedUnits` |
| 検出履歴の生成 | `--mutator-since` で mutator を呼んだ suite と、`--mutator-cache` で再利用した suite。合計 ms は入力の照合と生成・読み込みを含む。履歴が不要なら 0。`startupMs` に含まれるので合計時間には足さない（§109、§112） | `mutation.generatedSuites`、`mutation.cachedSuites`、`mutation.selectionMs` |
| 検出の有無が分かれた同点 | 同じ batch で、失敗の見込みによる分類と並べ替えの値が同じ unit のうち、検出の有無が混在するグループの数。実際に順番が変わったかは両方の `plan --json` の開始順を比べる（§103） | `mutation.mixedTies` |

- 予測は、変更が触れた unit だ（カバレッジの map から、`--affected` と同じ規則。src/affected.ts）。map がない実行は予測しない（`predicted` がない）。`--affected` でなくても予測して記録するので、全部を流す main への push で、予測の外で落ちたテストが見える。
- 「確定」は、そのテストのリトライが全部落ちたことだ（流れてくる結果なら、その試行で決まったとき）。リトライで通ったテストは flaky で、失敗に数えない。
- 精度は低くて当たり前だ（触れた unit のほとんどは落ちない）。見張るのは見落とし（0 であるべき）で、精度と大きさは予測が広がりすぎていないかを見る。

## 2. 記録と見方

- `ppr run` は、実行ごとに 1 行を `.proctor/<構成>/kpi.jsonl` に足す（新しい 2000 行を残す）。`--no-kpi` で足さない。`PPR_KPI_TAG=名前` で、何のための実行かを記録に書く（`:` より前で表を分ける）。
- 実行の最後に 1 行で出す: `kpi: startup 1.4s; first failure for good 0.9s (expected 6.2s when one fails); bailed 0.9s (estimated 57.1s); predicted 11 of 38 units; 1 failed, 0 outside the prediction, the first failing unit #1 in the plan`
- `ppr kpi [--last N] [--json] [--markdown]` で、どこで（push、pull_request、local）、どう流したか（順序、`--bail`、`--affected`）ごとに、中央値と p90 を出す。
- `--resume` の実行は、前の実行で通ったので流さなかったユニットの数を `carried` に書く。`units` は流したユニットだけだ。表では `+resumed` で分ける（流したものが少ないので、速さを全部の実行と混ぜない。§86）。
- `--scope` の実行は `scoped` を書く。表では `+scoped` で分ける（受け持ちのテストだけなので、速さを全部の実行と混ぜない。§87）。
- `--budget` の実行は `budget` に、その時間（`ms`、ppr の起動から）、外したユニットの数（`left`）、時間が来て止めたか（`cut`）を書く。表では `+budget` で分ける。時間が来て止めた実行は、`--bail` で止めた実行と同じに、終わりの時間と見積もりの誤差に入れない。1 行では `ran` の代わりに `cut at the budget` と書き、後ろに `budget 60.0s: 3 units left out` を足す（§98）。
- CI では、ppr の後の `scripts/ci-kpi.mjs` が、run ができた時刻とジョブの始まった時刻を API から読んでその実行の行に足し、表をジョブの summary に書く。kpi.jsonl は ppr の状態と一緒に actions/cache に載るので、表はそのブランチ（なければ main）の過去の実行も含む。
- `node scripts/ci-kpi.mjs --runs N` で、外から最近の N 回の run の内訳（待ち、準備、ppr、後片付け）と、赤（最初の failure の status、なければジョブの終わり）、緑までの時間を出す。

## 3. 早く落とすための設計

鎖の輪ごとに、何をしたか。数字は §85。

1. 準備: ツール（pytest、Rust の llvm-tools、Go、`npm ci` と dist）を同時に入れる。順に入れると 13.5s（pip 2.6s、setup-go 6.2s のうち 3.9s はツールのキャッシュへの複写、rustup 2.7s、npm ci 2.0s）で、PR の赤までの時間の多くを占めた。Go は go.dev の tarball を直接展開する。ppr の状態のキャッシュは、ツールより前に戻す。
2. 順序: 変更が触れた unit、落ちそうな unit を先に流す（fail-first、§84）。
3. 危ない unit は 1 つずつの batch に分ける（`#probe1`、`#probe2`…）。リトライのある suite では、確定はその batch のリトライの後なので、batch に unit が 4 つあると 4 つとも流し直してから決まる。1 つずつなら、落ちた unit だけを流し直してすぐ決まる。計画は、確定の時刻をリトライ込みで数え（落ちる unit の batch の時間、またはリトライの分）、一緒に流す形と分ける形を比べて選ぶ。
4. 流れてくる結果: TAP の `not ok` は、YAML の詳細が続くかを次の行で見る。次の行が来ないまま 100ms 静かなら、その時点で失敗として出す（後から来た YAML は、出した結果に足す）。
5. 知らせる: `--status github` で、最初の失敗が確定した瞬間に commit status の `ppr` を failure にする。ジョブの終わりを待たない（push では最後まで流し、PR では `--bail` で止める）。
6. 止める: PR では `--bail` で、確定した最初の失敗で実行を止める（§84）。
7. ppr の起動: 変更が触れるテストを求めるとき、同じファイルの同じ変更を、それを走らせたテストごとに字句解析し直していた。ファイルと 2 つのテキストごとに 1 回にし、ファイルごと・記録ごとに求めていたパスも 1 回にした。ppr の自分の状態で、risk と予測が 1.1s から 0.4s になった。
8. 再実行（§86）: 「Re-run failed jobs」の試行は、同じ run の前の試行の状態から、通ったユニットを流さずに続ける（`--resume`）。最後まで流して 1 つ落ちた自分の suite の再実行は、手元で 63.1s から 1.9s になった。`--bail` で止まった実行には、終わったユニットがほとんどない。全部を流し直すには、「Enable debug logging」を付けて再実行する（`PPR_RESUME=off`）。

## 4. §85、§86 の時点の値

CI（`node scripts/ci-kpi.mjs --runs 8`、§85 の前の 5 回）:

| run | イベント | 結果 | 待ち | 準備 | ppr | 後片付け | 赤 | 緑 |
|---|---|---|---|---|---|---|---|---|
| 50504964970 | push | success | 15s | 31s | 78s | 6s | – | 130s |
| 50504536546 | PR | success | 7s | 21s | 81s | 6s | – | 115s |
| 50504414732 | PR | failure | 8s | 26s | 9s | 5s | 48s（ジョブの終わり） | – |
| 50503818970 | push | success | 8s | 24s | 106s | 5s | – | 143s |
| 50502575385 | push | failure | 7s | 23s | 107s | 3s | 140s | – |

- 壊れた PR の赤（48s）のうち、ppr は 9s で、残りは待ちと準備と後片付けだった。準備が赤の半分を占める。
- §85 を push した run（50511977696、push、success）は、待ち 7s、準備 14s、ppr 101s、後片付け 7s、緑 129s だった。準備は 21〜31s から 14s になった（`toolchains` の段は 6s）。ppr の実行は 94.4s（見積もり 71.6s）で、§84 の push（78〜107s）の振れの中にある。
- 手元（4 コア）の ppr の自分の suite: 58.0s（見積もり 57.2s）。

変異（src/retry.ts の flaky の率を 2 倍にする。`--order fail-first --bail`、3 回）:

| ppr | 止まるまで | プロセス全体 | 最初の probe |
|---|---|---|---|
| §84 | 6.5〜7.9s | 8.3〜10.1s | 4 unit の batch 1 つ。確定は batch のリトライの後 |
| §85 | 0.9〜1.0s | 2.4〜2.5s | 1 unit ずつの batch 6 つ。確定は落ちた unit のリトライの後 |

§86 の draft PR（run 50519130662。足したテスト 1 つが、CI の 1 回目の試行でだけ落ちる）と、§86 を push した run:

| run | イベント | 結果 | 待ち | 準備 | ppr の起動 | ppr | 赤 | 緑 |
|---|---|---|---|---|---|---|---|---|
| 50519130662（1 回目） | PR | failure | 7.0s | 11.8s | 2.2s | 確定 2.3s（`--bail`） | 23.2s（status） | – |
| 50519130662（2 回目、「Re-run failed jobs」） | PR | success | 8.0s | 10.9s | 1.4s | 87.7s（3 unit を引き継ぐ） | – | 119s |
| 50519072334 | push | success | 6s | 11s | – | 65.6s | – | 94s |

- 壊れた PR の赤は、§84 の 48s から 23.2s になった。準備は 26s から 11.8s に、ppr の分（起動と確定）は 4.5s だった。
- 2 回目は、1 回目の状態（`ppr-self-refs/pull/14/merge-50519130662-1`）から、1 回目に通った 3 unit を流さなかった。`--bail` が 2.3s で止めたので、終わっていたのは最初の probe の batch だけで、残りの 35 unit の batch（止めるまでに 42 テストを報告した）は殺した。commit status は `pending: running the tests (3 units passed in attempt 1, not run again)`、`success: 359 passed, 0 failed in 87.7s; 3 units passed in attempt 1` だった。
- 1 回目の「落ちたときの確定の期待値」は 92.0s で、実際は 2.3s だった。map が古く（main の 1 つ前の run のもの）、予測が 39 unit の全部になって、どれも危ないとみたからだ。
- 手元の、最後まで流した実行の再実行（1 つだけ落ちた後）: 63.1s から 1.9s（§86）。

## 5. 目標

| KPI | 目標 | §86 の時点 |
|---|---|---|
| PR の赤までの時間（触れたテストが落ちる変更） | 中央値 40s 以下 | 23.2s（§86 の draft PR、1 回）。§84 は 48s |
| PR の緑までの時間 | 中央値 100s 以下 | 119s（§86 の再実行、1 回）。§84 は 115s |
| 準備（ジョブの始まり → ppr） | 中央値 15s 以下 | 11〜12s（§86 の 3 回）。§85 は 14s、§84 は 21〜31s |
| 再実行の時間（最後まで流して 1 つ落ちた実行の後） | 落ちた unit と起動だけ | 1.9s（手元。全部なら 63.1s）。`--bail` の後は、止める前に終わった unit だけを引き継ぐ |
| 最初の失敗の確定（ppr の中、落ちた実行） | 中央値 5s 以下 | 0.9〜1.0s（変異） |
| ppr の起動（ppr の状態で） | 2s 以下 | 1.4〜1.5s（§84 は、最初の batch まで 1.7〜1.9s） |
| 見落とし（予測の外で確定した失敗） | 0 | 0（変異とデモ） |
| 最初に落ちた unit の順位 | 中央値 1 | 1（変異とデモ） |
| 見積もりの誤差（終わり） | 絶対値の中央値 10% 以下 | +1%、+14%（手元の 2 回） |
| 見積もりの誤差（落ちたときの確定） | 絶対値の中央値 50% 以下 | −85%（変異。見積もり 6.2s に対して 0.9〜1.0s）。CI の draft PR では −97%（92.0s に対して 2.3s） |

- 目標は、§85 の時点の値から決めた。CI の値は回数が少ないので、PR を重ねて見直す。
- KPI を落とすのは、CI の失敗にしない（`scripts/ci-kpi.mjs` は、読めないものを stderr に書いて 0 で終わる）。
