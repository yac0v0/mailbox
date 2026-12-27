# Channels

Mailbox has two read-only channels behind one unified API. Developers pick one;
the kernel, HTTP API, MCP tools, privacy filter, and default frontend stay the same.

## Channel 1: `agent-wechat` (QR login)

- The user logs in with their own account by QR code (a second device shows the
  code; the phone camera scans it — album recognition does not work for login codes).
- The daemon token **must** be created with the `read` scope only, so write
  operations are rejected at the source.
- Incremental sync arrives as real-time events.
- Risk: unofficial protocol, login-fingerprint / account-ban risk. Use a
  secondary account first. See the risk notice in the README.

```bash
export AGENT_WECHAT_TOKEN=<read-only token>
node bin/mailbox.js serve
```

## Channel 2: `local-db` (Windows `sns.db`, read-only)

Reads the local Moments database of the Windows WeChat 4.x client. No new-device
login, no server connection; data is limited to posts the client has already cached.

- `src/channels/sqlcipher.js` — SQLCipher 4 page-by-page decryption in pure
  Node.js (zero dependencies): 4096-byte pages, AES-256-CBC, per-page
  HMAC-SHA512 verification, raw-key and passphrase modes, WAL frame decryption.
- `src/channels/sns-xml.js` — parses `SnsTimeLine.content` (plain XML / hex /
  base64 / zstd), rejects XXE, normalizes posts (images, video, links, channels
  shares, location, media, embedded likes/comments).
- `src/channels/local-db.js` — same interface as channel 1
  (`health/listMoments/getMoment/listNotices/status/events`). Locates the
  database (explicit path / account directory / `xwechat_files` scan), decrypts
  to a `0600` temp file opened read-only (original file untouched), merges
  likes/comments from `SnsMessage_tmp3`, polls for incremental updates.

```jsonc
// mailbox.config.json
{
  "channel": "local-db",
  "localDb": {
    "accountDir": "D:/WeChat Files/xwechat_files/wxid_xxxx", // or dbPath pointing at sns.db; omit both to auto-scan
    "keysFile": "./all_keys.json"                            // or env MOMENTS_SNS_KEY=<64 hex chars>
  },
  "filter": { "denyAuthors": [], "denyKeywords": [] }
}
```

### Database key

`sns.db` is SQLCipher 4 encrypted with a per-database 32-byte raw key held in the
WeChat process memory at runtime. Mailbox does **not** scan process memory:
extract the key once with a community tool while WeChat is logged in (the key
survives restarts), then inject it via `MOMENTS_SNS_KEY` or a keys file.
**The key is the key to your Moments data — never commit it or share it.**

### Verification status

- Verified against a synthetic `sns.db` built to the real schema (encrypted in
  SQLCipher form with a known key): decryption vectors, wrong-key HMAC
  rejection, paging/author/search, notices, incremental polling events.
- **Not yet verified** against a real Windows WeChat `sns.db` (column names and
  content shapes follow community documentation plus schema introspection
  fallbacks), real WAL files, or key extraction.
- Media is reference-only; local cached images and CDN media are not fetched.
