# 実践例

[English](README.md) | 日本語

ppr を使うプロジェクトを、1 パッケージからモノレポまで 3 つの規模で示す。どれもソースとテスト、`proctor.config.json`、使う GitHub Actions のワークフロー（`ci/test.yml`）、ppr が何をするかを書いた README を持つ。3 つともこのリポジトリの機械（4 コア）で実際に流した。README の数字はその実行のもの。

| | [小規模](small/) | [中規模](medium/) | [大規模](large/) |
|---|---|---|---|
| プロジェクト | 1 パッケージの Web アプリ。JavaScript、単体テストとブラウザのテスト | 4 つのサービスからなる製品。TypeScript、Go、Python、ストアフロント | モノレポ。TypeScript 24 パッケージ、Python 6 サービス、Go 1 モジュール、Web アプリ 3 つ（生成） |
| ランナー | node:test、Playwright | node:test、go test、pytest、Playwright | node:test、pytest、go test、Playwright（2 suite） |
| テスト | 13 | 26 | 686 |
| CI | 1 ジョブ | 実行ごとに 1 ジョブ、週 1 回の flaky の報告 | 実行ごとに 4 台（`--shard`）と、まとめるジョブ |
| ppr が足すもの | 2 つのランナーをコアの中で同時に起動する。ブラウザは全ワーカーで 1 つ。flaky と失敗を見分けるリトライ。JUnit の報告は 1 つ。変更が届くテストだけを流す | 同じことを 4 言語で。ブラウザのテスト用のスタック（Go のサービスと API）を 1 回だけ起動する。サービス間で共有するデータ（`inputs`）。同時に走る実行での flaky の見張り（`--watch-lane auto`） | 学んだ時間で機械に分ける。各機械の学習を 1 つに戻す（`ppr state merge`）。容量つきの資源（決済のサンドボックス） |

各例はそのディレクトリで、このリポジトリの CLI で動かす（自分のプロジェクトでは polyproctor を入れて `npx ppr`）。

```bash
cd examples/small && node ../../bin/ppr.mjs run
```

プロジェクトの `ppr` コマンドは polyproctor パッケージの `bin` だ。

```bash
npm install --save-dev github:mizchi/polyproctor
```

## プロジェクトでの使い方

- `proctor.config.json` はプロジェクトの根に置く。中のパス（suite の `cwd`、カバレッジ、`inputs`）はそこからの相対で、ppr は状態をその横の `.proctor/` に置く。状態は unit の時間、カバレッジ map、結果の DB、実行の記録。
- suite にはランナーのコマンドを書く。`{ppr}` は ppr 自身のディレクトリで、補助スクリプトを指す。`src/node-each.mjs`（テストごとのカバレッジつきの node:test）、`src/go-tap.mjs`（go test）、`src/pytest_proctor.py`（pytest）、`src/playwright-tap-reporter.mjs`（Playwright）。ランナーは npm script と同じく探す（suite のディレクトリから上の `node_modules/.bin`）。
- ランナー自身のリトライは切る（`--retries=0`）。リトライは ppr がして、flaky と失敗を見分ける。
- CI では `.proctor/` を実行の間で残す（キャッシュ）。前の実行で学んだことで、次の実行を計画する。

## シミュレーション

ここの `.ts` ファイルはプロジェクトではなくモデルだ。テストランナーは動かさず、プランナーのモデルか、自前の小さなシミュレータだけを使う。

| ファイル | 示すこと |
|---|---|
| [single-machine.ts](single-machine.ts) | 1 台での実践例を、プランナーのモデルで（時間は仮定） |
| [multi-machine.ts](multi-machine.ts) | 1 つの Playwright suite を CI の複数台に分ける: 件数、LPT、動的なキュー |
| [objectives.ts](objectives.ts) | makespan 以外の目的: 早く落とす、二峰の時間 |

```bash
node examples/single-machine.ts
```
