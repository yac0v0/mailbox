# Mailbox — WeChat モーメンツ読み取り専用カーネル SDK

[简体中文](README.md) · [English](README.en.md) · **日本語** · [한국어](README.ko.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-brightgreen.svg)](package.json)
[![MCP](https://img.shields.io/badge/MCP-supported-blue.svg)](#mcp-ツール)
[![Read-only](https://img.shields.io/badge/read--only-by%20design-orange.svg)](#読み取り専用の境界)

Mailbox は、AI エージェント、AI コンパニオン／ロールプレイアプリ、個人向け自動化のための、組み込み可能な **WeChat モーメンツ（朋友圈）読み取り専用カーネル SDK** です。カーネルを組み込むだけで、AI が HTTP API または MCP ツール経由で**モーメンツのタイムラインを読み、更新を増分同期**できます。**見るだけ、触らない**——メッセージ送信・いいね・コメント・投稿は一切しません。接続とデータ正規化はカーネルが担当し、開発者はフロントエンドだけを書きます。

## 特長

| 機能 | 説明 |
|---|---|
| 読み取り専用タイムライン | 投稿一覧・詳細、いいね／コメント（表示のみ）、通知、キーワード検索 |
| 増分同期 | 新着投稿イベント（SSE／コールバック）で常に最新を把握 |
| デュアルチャネル | チャネル1：QR ログイン（agent-wechat）；チャネル2：ローカル DB（Windows 版 WeChat の `sns.db` 読み取り専用）；統一 API |
| プライバシーフィルタ | 友達の許可／拒否リスト、キーワード、期間。ローカルでフィルタし、データは端末外に出ません |
| 2つのインターフェース | HTTP API + MCP サーバー（stdio）、トークン節約のテキスト要約 |
| デフォルトフロントエンド | デスクトップ2カラム／モバイル1カラムの単一ファイル UI。パッケージ交換で見た目変更、API は不変 |
| 依存ゼロ | 純 Node.js ≥ 18、ランタイム依存なし |

## 読み取り専用の境界

書き込み操作は**ラップも公開もされません**。チャネル1の daemon トークンは `read` スコープのみで、書き込みは発生源で拒否されます。HTTP 層も書き込みに `405` を返します。ユーザーは自分のアカウントで QR ログインし、自分のモーメンツだけを読みます。複数アカウントのホスティングやデータの集約・販売はしません。

## リスク（最初にお読みください）

モーメンツを読む**公式ルートはありません**（公式 iLink にモーメンツ API はありません）。チャネル1は agent-wechat（MIT オープンソース）経由の非公式プロトコルで、WeChat の利用規約に違反し、アカウント停止のリスクがあります。読み取り専用により高頻度送信などの主なトリガーは除去されますが、ログイン指紋のリスクは**消えません**。**まずサブアカウントで。メインアカウントは自己責任です。** チャネル2は新規デバイスとしてログインせずトリガー面は最小ですが、ローカル DB キーの抽出を自分で行う必要があります。

## クイックスタート

```bash
git clone https://github.com/yac0v0/mailbox.git
cd mailbox

# チャネル1：QR ログイン（WeChat に到達できるネットワークと、QR 表示用の別デバイスが必要）
npm i -g --allow-scripts=@agent-wechat/cli @agent-wechat/cli
wx daemon start
wx accounts create --alias default
wx --account default auth login --strategy qr
wx tokens create mailbox-readonly --accounts <account-id> --scopes read
export AGENT_WECHAT_TOKEN=<上記の読み取り専用トークン>

node bin/mailbox.js serve     # デフォルトフロントエンド + 読み取り専用 API: http://127.0.0.1:6180
node bin/mailbox.js status
node bin/mailbox.js list 20
node bin/mailbox.js sync
node bin/mailbox-mcp.js       # MCP サーバー (stdio)
npm test
```

チャネル2（ローカル DB）：`mailbox.config.json` で `"channel": "local-db"` を設定しキーを注入します。[docs/channels.md](docs/channels.md) を参照。

## デュアルチャネル

| | チャネル1 `agent-wechat` | チャネル2 `local-db` |
|---|---|---|
| 接続 | 新規デバイスとして QR ログイン | Windows 版 WeChat 4.x のローカル `sns.db` を読む |
| ネットワーク | WeChat サーバーへ接続、イベント push | 完全ローカル、サーバー接続なし |
| データ範囲 | サーバー同期済みタイムライン | クライアントがキャッシュ済みの投稿 |
| 新着 | リアルタイムイベント | ローカルポーリング（既定15秒） |
| リスク | 非公式ログイン指紋 | 新規ログインなし。ローカルキー抽出が必要 |
| 前提 | WeChat に到達できるネットワーク | WeChat ログイン済みの Windows PC |

## HTTP API（読み取り専用）

| パス | 説明 |
|---|---|
| `GET /api/health` | ヘルスチェック |
| `GET /api/status` | ログイン／同期状態 |
| `GET /api/moments?limit=&before=&author=&search=` | タイムラインのページング／検索 |
| `GET /api/moments/:id` | 投稿詳細 |
| `GET /api/notices` | 通知 |
| `GET /api/events` | 増分同期（SSE） |
| `GET/PUT /api/filter` | プライバシーフィルタ設定 |

## MCP ツール

`moments_list` / `moments_get` / `moments_search` / `moments_by_friend` / `moments_notices` / `moments_status`。既定はテキスト要約、画像は `moment://` 参照。

## プライバシーフィルタ

`mailbox.config.json`：

```json
{ "filter": { "denyAuthors": [], "allowAuthors": [], "denyKeywords": [], "sinceDays": 30 } }
```

## アーキテクチャ

```
AI / アプリ ── HTTP / MCP ── Mailbox カーネル（正規化 + フィルタ + 同期）── チャネル ─┬─ agent-wechat daemon ── WeChat
                                                                                        └─ ローカル sns.db（読み取り専用復号・解析）
```

## 状態と未検証項目

- プロトタイプと両チャネルは実装済み。自動テストは正規化、プライバシーフィルタ、HTTP 読み取り専用、MCP、ローカル DB 復号・解析（サンプル DB）をカバーします。
- **実機検証待ち**：チャネル1のログイン後読み取り深度／同期遅延／セッション保持（サブアカウントの QR ログインが必要）；チャネル2の実 Windows 版 WeChat `sns.db` での校正とキー抽出。
- メディアは参照のみで、プロキシ経由の画像取得はしません。

## ライセンス

[MIT](LICENSE)
