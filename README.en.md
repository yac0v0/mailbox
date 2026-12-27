# Mailbox — Read-only WeChat Moments Kernel SDK

[简体中文](README.md) · **English** · [日本語](README.ja.md) · [한국어](README.ko.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-brightgreen.svg)](package.json)
[![MCP](https://img.shields.io/badge/MCP-supported-blue.svg)](#mcp-tools)
[![Read-only](https://img.shields.io/badge/read--only-by%20design-orange.svg)](#read-only-boundary)

Mailbox is an embeddable **read-only WeChat Moments kernel SDK** for AI agents, AI companion / roleplay apps, and personal automation. Embed the kernel and your AI can **read the Moments timeline and sync updates incrementally** over an HTTP API or MCP tools — **look, don't touch**: no sending messages, no likes, no comments, no posting. The kernel handles access and data normalization; developers only write their own frontend.

## Features

| Capability | Description |
|---|---|
| Read-only timeline | Posts, single-post detail, likes/comments (display only), interaction notices, keyword search |
| Incremental sync | New-post events (SSE / callbacks) so the AI always sees the latest |
| Dual-channel layer | Channel 1: QR-code login (agent-wechat); Channel 2: local database (Windows WeChat `sns.db`, read-only); one unified API |
| Privacy filtering | Friend allow/deny lists, keywords, time range — filtered locally, data never leaves the machine |
| Dual interfaces | HTTP API + MCP server (stdio), token-saving text summaries |
| Default frontend | Single-file desktop two-column / mobile single-column UI; swap the package, keep the API |
| Zero dependencies | Pure Node.js ≥ 18, no runtime dependencies |

## Read-only boundary

Write operations are **not wrapped and not exposed**: the channel-1 daemon token is granted the `read` scope only, so writes are rejected at the source; the HTTP layer returns `405` for writes. Users log in with their own account by QR code and read only their own Moments. No multi-account hosting, no data aggregation or resale.

## Risks (read first)

There is **no official route** to read Moments (the official iLink API has no Moments endpoint). Channel 1 uses the unofficial protocol via agent-wechat (MIT-licensed open source), which violates WeChat's terms and carries account-ban risk. Read-only removes the main behavioral triggers such as high-frequency sending, but **does not eliminate** login-fingerprint risk. **Use a secondary account first; use your main account at your own risk.** Channel 2 never logs in a new device and has the smallest trigger surface, but requires extracting your local database key yourself.

## Quick start

```bash
git clone https://github.com/yac0v0/mailbox.git
cd mailbox

# Channel 1: QR login (needs a network that can reach WeChat, plus a second device to show the QR code)
npm i -g --allow-scripts=@agent-wechat/cli @agent-wechat/cli
wx daemon start
wx accounts create --alias default
wx --account default auth login --strategy qr
wx tokens create mailbox-readonly --accounts <account-id> --scopes read
export AGENT_WECHAT_TOKEN=<the read-only token from above>

node bin/mailbox.js serve     # default frontend + read-only API: http://127.0.0.1:6180
node bin/mailbox.js status    # CLI status
node bin/mailbox.js list 20   # CLI timeline
node bin/mailbox.js sync      # incremental sync watcher
node bin/mailbox-mcp.js       # MCP server (stdio)
npm test
```

Channel 2 (local database): set `"channel": "local-db"` in `mailbox.config.json` and inject the key — see [docs/channels.md](docs/channels.md).

## Dual channels

| | Channel 1 `agent-wechat` | Channel 2 `local-db` |
|---|---|---|
| Access | QR-code login as a new device | Reads local Windows WeChat 4.x `sns.db` |
| Network | Connects to WeChat servers, event push | Fully local, no server connection |
| Data scope | Server-synced timeline | Posts already cached by the client |
| New posts | Real-time events | Local polling (15 s default) |
| Risk | Unofficial login fingerprint | No new-device login; local key extraction required |
| Requires | Network reaching WeChat | A Windows PC logged into WeChat |

## HTTP API (read-only)

| Path | Description |
|---|---|
| `GET /api/health` | Health check |
| `GET /api/status` | Login / sync status |
| `GET /api/moments?limit=&before=&author=&search=` | Timeline paging / search |
| `GET /api/moments/:id` | Single post |
| `GET /api/notices` | Interaction notices |
| `GET /api/events` | Incremental sync (SSE) |
| `GET/PUT /api/filter` | Privacy filter config |

## MCP tools

`moments_list` / `moments_get` / `moments_search` / `moments_by_friend` / `moments_notices` / `moments_status` — text summaries by default, images as `moment://` references.

## Privacy filtering

`mailbox.config.json`:

```json
{ "filter": { "denyAuthors": [], "allowAuthors": [], "denyKeywords": [], "sinceDays": 30 } }
```

## Architecture

```
AI / app ── HTTP / MCP ── Mailbox kernel (normalize + filter + sync) ── channels ─┬─ agent-wechat daemon ── WeChat
                                                                                   └─ local sns.db (read-only decrypt + parse)
```

## Status and unverified items

- Prototype and both channels are implemented; automated tests cover normalization, privacy filtering, HTTP read-only behavior, MCP, and the local-database decrypt/parse pipeline (sample database).
- **Pending real-world verification**: channel-1 post-login reading depth / sync latency / session persistence (needs a secondary-account QR login); channel-2 calibration against a real Windows WeChat `sns.db` and key extraction.
- Media is reference-only; no proxy image fetching.

## License

[MIT](LICENSE)
