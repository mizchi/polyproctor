# 中規模: 4 言語の製品

[English](README.md) | 日本語

**lunchbox** は弁当の宅配を売る。数チームで開発し、1 チームが API とストアフロントを、1 チームが配達のサービスを、1 チームが厨房の道具を持つ。CI は実行ごとに 1 台（4 コア。大きなランナーなら `cores` を上げる）。

```
contracts/menu.json   メニュー。API、厨房、（API を通して）ストアフロントが読む
api/                  TypeScript の HTTP API（node:test）: メニュー、カート、見積もり。web/ も配る
delivery/             Go のサービス: 郵便番号の区域と昼のピークによる配達料金（go test）
kitchen/              Python: その日の注文から持ち場ごとの仕込み表を作る（pytest）
web/                  ストアフロント
e2e/                  スタック全体に対するブラウザのテスト（Playwright）
scripts/stack.mjs     delivery をビルドして起動し、次に API を起動する（`docker compose up` の代わり）
proctor.config.json
ci/test.yml           pull request、main、週 1 回の flaky の報告
```

## ppr がここですること

各チームのランナーはそのまま使い、ppr が 1 つにまとめて流す。

- **4 つのランナーを 1 台で。** node:test、go test（`{ppr}/src/go-tap.mjs`）、pytest（ppr のプラグイン `-p pytest_proctor`）、Playwright を、1 つの計画の batch にする。ランナーごとに unit の時間、起動のコスト、CPU の使い方を学び、batch がそろって終わる形を選ぶ。
- **スタックは 1 回だけ。** `stack` サービスが `scripts/stack.mjs` を起動し、`stack ready at <url>` の行を待つ。URL は `PROCTOR_BASE_URL` としてブラウザのテストに渡る。ブラウザのテストの batch がいくつあっても、起動は実行ごとに 1 回で、ブラウザのテストを流すときだけだ。
- **どの言語でもカバレッジを取る。** テストごとの行を、TypeScript とストアフロントは V8 で、Go はテストごとの `go test -cover` で、Python は `sys.monitoring` で取る。テストが *読んだ* ファイルもカバレッジに入る。API と厨房のテストなら `contracts/menu.json` だ。
- **カバレッジに見えないもの。** `inputs` に、変わったら suite を丸ごと流すファイルを suite ごとに書く。ブラウザのテストは、別のプロセスで動く API と配達のサービスのソースに依存するので、それを inputs に入れる。
- **実行をまたいだ flaky なテスト。** 結果の DB に判定をすべて残す。同じコードで通ったり落ちたりするテストは隔離する。隔離したテストが落ちても pull request は落ちないが、ppr は見張りを続け、本当に壊れたら実行を落とす。pull request は main の DB のコピーの上で、いくつも同時に走る。`--watch-lane auto` で、見張りの誤報の予算をそれぞれに分ける（`GITHUB_RUN_NUMBER` から）。`--watch-period 90d` で、その予算を 90 日ごとに使う。

## CI

[ci/test.yml](ci/test.yml):

- pull request: `ppr run --affected --watch-lane auto --watch-period 90d`。JUnit と CTRF の報告つき
- main への push: 全部のテスト。main の実行は 1 つずつ流し（concurrency group）、それぞれが次の実行の出発点になる状態を保存する
- 週 1 回: `ppr flaky` を実行の summary に書く。flaky なテストを、その証拠、隔離、変化点、原因の行とともに出す

## 動かし方

Go、pytest を入れた Python 3.12 以上、Playwright 用の Chromium が要る。

```bash
cd examples/medium
```

```bash
node ../../bin/ppr.mjs run
```

```bash
node ../../bin/ppr.mjs affected
```

## 流した結果

初回は、4 言語の 26 件が 4.2 秒（計画は 2.8 秒。スタックが Go のサービスを初めてビルドする時間を含む）。2 回目は 2.4 秒。

2 つの変更と、それぞれで `ppr affected` が選んだもの:

| 変更 | 選んだもの | 理由 |
|---|---|---|
| `contracts/menu.json` の鮭弁当の値段 | テストのファイル 10 のうち 8。API の 3 つ（10 件すべて）、厨房の 3 つ（7 件のうち 5 件）、ブラウザのテストの 2 つ | ファイルを読んだ API と厨房のテスト。ブラウザのテストは、メニューが inputs なので丸ごと。配達のサービスのテストと、メニューを使わずに注文を読む厨房の 2 件は外れた |
| `delivery/fee/fee.go` の昼のピークを 11:00 からに | 10 のうち 3。`fee/fee_test.go`（3 件のうち 2 件）と、ブラウザのテストの 2 つ | 変わった行を走らせた料金のテスト 2 件。区域のテストと、料金の 3 件目は外れた。ブラウザのテストは、配達のサービスのソースが inputs なので丸ごと |
