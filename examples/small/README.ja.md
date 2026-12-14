# 小規模: 1 パッケージ、2 つのランナー

[English](README.md) | 日本語

**tipjar** は、チップを含めて飲食の会計を割り勘する。3 つのモジュール（`src/`）の上に Web ページ（`web/`）が乗る。開発は 1 人か少人数で、CI は GitHub のホストランナー（4 コア）での 1 ジョブ。

```
src/            money.js, tip.js, split.js
test/           単体テスト（node:test）: 3 ファイルで 9 件
web/            index.html, app.js（src/ をそのまま import する。バンドラーなし）
e2e/            ブラウザのテスト（Playwright）: 2 ファイルで 4 件。cov.js がテストごとのカバレッジを取る
proctor.config.json
playwright.config.js
ci/test.yml     GitHub Actions のワークフロー
```

## ppr がここですること

ppr がなければ、CI は `node --test && npx playwright test` を流す。順番に 1 つずつ流し、リトライも報告もそれぞれ別になる。

- **2 つのランナーを、コアの中で同時に起動する。** 単体テストとブラウザのテストを 4 コアの上の batch として計画し、一緒に起動する。Playwright が待つのはブラウザだけになる。
- **ブラウザもサーバーも 1 つ。** `browser` サービスが Chromium を 1 回だけ起動し、Playwright のワーカーは全部そこにつなぐ。`site` サービスはこのディレクトリをページとして配る。
- **flaky と失敗を見分けるリトライ。** ランナーのリトライは切る。ppr は落ちたテストだけを新しいプロセスで流し直す。落ちてから通ったテストは *flaky* で、実行を落とさない。また落ちたテストは *failed* になる。判定はすべて結果の DB（`.proctor/results.db`）に入り、`ppr flaky` が実行をまたいで flaky なテストを見つける。
- **報告は 1 つ。** `--reporter junit=junit.xml` で、2 つのランナーのケースを 1 つの JUnit ファイルに書く。
- **変更が届くテストだけを流す。** 実行のたびに、各テストが `src/` と `web/` のどの行を走らせたかを記録する。単体テストは `node-each.mjs` で、ブラウザのテストは `e2e/cov.js`（Chromium のカバレッジ）で取る。`ppr run --affected` は、変わった行を走らせたテストだけを、落ちそうな順に流す。

## 構成

`proctor.config.json` には suite が 2 つある。単体テストは次のとおり。

```json
"command": {
  "run": ["node", "{ppr}/src/node-each.mjs", "--concurrency={workers}", "--coverage={out}/coverage", "--grep={grep}", "--", "{units}"],
  "discover": { "glob": "test/**/*.test.js" },
  "format": "tap"
},
"coverage": { "format": "v8", "path": "coverage", "include": ["src/**"], "role": "unit", "inputs": ["src/**", "test/**", "package.json"] }
```

`{ppr}/src/node-each.mjs` は node:test を、テストのファイルごとに 1 プロセスで、テストごとのカバレッジつきで流す。`inputs` は、カバレッジには出ない変更を拾うファイル（ここでは `package.json`）。そこが変わると suite を丸ごと流す。

ブラウザのテストは `playwright`（`node_modules/.bin` から見つかる）を、ppr の TAP reporter と `--retries=0` で起動し、2 つのサービスを待つ。カバレッジを取るのは `e2e/cov.js` だ。自分のプロジェクトの e2e のディレクトリにコピーし、`test` と `expect` をそこから import する。

## CI

[ci/test.yml](ci/test.yml) は 1 ジョブ。`.proctor/` を復元し（このブランチの最新、なければ main の最新）、ppr を流し、`.proctor/` をまた保存する。テストが落ちたときも保存する。flaky なテストは、その失敗から見つけるからだ。

- main への push: `npx ppr run --reporter junit=junit.xml`。全部のテスト
- pull request: `npx ppr run --affected --reporter junit=junit.xml`。変更が届くテストだけ

## 動かし方

```bash
cd examples/small
```

```bash
node ../../bin/ppr.mjs run                # 全部のテスト。時間とカバレッジを学ぶ
```

```bash
node ../../bin/ppr.mjs affected           # 前の実行からの変更が届くテストと、その理由
```

```bash
node ../../bin/ppr.mjs run --affected     # それだけを、落ちそうな順に流す
```

## 流した結果

初回（コールド）は、2 つの suite を同時に起動し、13 件が 3.0 秒で終わった（ブラウザの起動 1.0 秒を含む）。polyproctor を tarball から入れた別のプロジェクトでの 2 回目は 2.0 秒。

次に、`src/tip.js` の丸めを壊す変更を入れた。

```diff
-  return Math.ceil(raw / step) * step;
+  return Math.round(raw / step) * step;
```

`ppr run --affected` は、テストのファイル 5 つのうち 3 つ、テスト 13 件のうち 6 件を選んだ。`test/tip.test.js` のうち変わった行を走らせた 2 件（3 件目はその手前で例外を投げる）と、どれもチップを計算するブラウザのテスト 4 件だ。`money` と `split` のテストは外れた。単体テストが先に流れ（fail-first）、0.3 秒で落ちた。それぞれ 1 回ずつ流し直したあと、2 件が *failed*（`rounded up to a step`、`rounding the tip up`）になり、終了コードは 1 だった。ブラウザのテストは 3 回目を流さなかった。この変更で 2 回落ちたあとでは、flaky である見込みは 0.05% で、もう 5 秒かける価値がないと ppr が判断したからだ。
