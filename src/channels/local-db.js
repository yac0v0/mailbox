// 通道二：本地数据库只读（Windows 微信 4.x sns.db）。
// 用户电脑上登录微信，内核读本地已缓存的朋友圈库：不扫码登录新设备、
// 不连微信服务器，只看不碰。代价：只能读客户端已下载缓存的动态，
// 新动态要等客户端同步落库后轮询发现（events 用轮询模拟增量）。
//
// 密钥：每库独立 32 字节 raw key，运行时在微信进程内存
// com.Tencent.WCDB.Config.Cipher 对象里（4.1 还带 XOR 混淆，见报告）。
// 本通道不做进程内存扫描（原生/Windows 专属，版本漂移大）：
// 开发者用现成工具提取后经配置注入 keyHex / passphrase / keysFile。
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { decryptDatabase, decryptWal, verifyPage1 } from "./sqlcipher.js";
import { parseTimelineContent } from "./sns-xml.js";

const SQLITE_MAGIC = "SQLite format 3\0";

// 数据库定位：显式路径 > 账号目录 > xwechat_files 扫描 > 自定义存储路径 ini
export function locateSnsDb({ dbPath, accountDir, searchRoots, home = homedir(), platform = process.platform } = {}) {
  if (dbPath) return existsSync(dbPath) ? dbPath : null;
  if (accountDir) {
    const p = join(accountDir, "db_storage", "sns", "sns.db");
    if (existsSync(p)) return p;
  }
  const roots = searchRoots ?? defaultRoots(home, platform);
  const candidates = [];
  for (const root of roots) {
    const filesDir = join(root, "xwechat_files");
    if (!existsSync(filesDir)) continue;
    for (const entry of readdirSync(filesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const p = join(filesDir, entry.name, "db_storage", "sns", "sns.db");
      if (existsSync(p)) candidates.push({ p, mtime: statSync(p).mtimeMs });
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0]?.p ?? null;
}

function defaultRoots(home, platform) {
  const roots = [];
  if (platform === "win32") {
    roots.push(join(home, "Documents"), home);
    // 微信设置改过存储路径时，自定义父目录明文写在 %APPDATA%\Tencent\xwechat\config\*.ini
    const cfgDir = join(home, "AppData", "Roaming", "Tencent", "xwechat", "config");
    if (existsSync(cfgDir)) {
      for (const f of readdirSync(cfgDir)) {
        if (!f.endsWith(".ini")) continue;
        const custom = readFileSync(join(cfgDir, f), "utf8").trim().split(/\r?\n/)[0]?.trim();
        if (custom) roots.unshift(custom);
      }
    }
  } else if (platform === "darwin") {
    roots.push(join(home, "Library", "Containers", "com.tencent.xinWeChat", "Data", "Documents"));
  }
  return roots;
}

// keysFile: all_keys.json（社区工具格式），按相对路径 sns/sns.db 查密钥
export function keyFromKeysFile(keysFile) {
  const data = JSON.parse(readFileSync(keysFile, "utf8"));
  const entries = Array.isArray(data) ? data : Object.entries(data).map(([k, v]) => ({ path: k, key: v }));
  for (const e of entries) {
    const p = String(e.path ?? e.db_path ?? "").replace(/\\/g, "/");
    if (p.endsWith("sns/sns.db") || p === "sns.db") {
      const key = e.key ?? e.enc_key ?? e.value;
      if (typeof key === "string") return key;
      if (key && typeof key === "object") return key.enc_key ?? key.key ?? null;
    }
  }
  return null;
}

// 临时明文库清理登记：解密后的明文 sns.db 只许活在进程内存期。
// close()、缓存换新、进程 exit、SIGINT/SIGTERM 都必须删掉临时目录，
// 否则明文朋友圈库长期留在系统临时目录。信号处理只做清理后摘掉
// 自己并重发信号，不吞宿主的退出语义。
const liveChannels = new Set();
let exitHooksInstalled = false;
function installExitHooks() {
  if (exitHooksInstalled) return;
  exitHooksInstalled = true;
  const cleanupAll = () => { for (const ch of [...liveChannels]) ch.close(); };
  process.once("exit", cleanupAll);
  for (const sig of ["SIGINT", "SIGTERM"]) {
    const onSignal = () => {
      cleanupAll();
      process.removeListener(sig, onSignal);
      // 宿主另有信号处理时交回宿主决定退出（exit 钩子兜底清理）；
      // 只有我们时重发信号恢复默认终止语义。
      if (process.listenerCount(sig) === 0) process.kill(process.pid, sig);
    };
    process.on(sig, onSignal);
  }
}

export class LocalDbChannel {
  constructor({
    dbPath, accountDir, searchRoots, keyHex, passphrase, keysFile,
    ownUsername = null, pollMs = 15000,
  } = {}) {
    this.name = "local-db";
    this.dbPath = locateSnsDb({ dbPath, accountDir, searchRoots });
    this.keyHex = keyHex ?? (keysFile ? keyFromKeysFile(keysFile) : null);
    this.passphrase = passphrase ?? null;
    this.ownUsername = ownUsername;
    this.pollMs = pollMs;
    this._cache = null; // { stamp, db, encrypted, tmpDir|null }
  }

  #stamp() {
    const st = statSync(this.dbPath);
    let wal = "";
    if (existsSync(`${this.dbPath}-wal`)) {
      const w = statSync(`${this.dbPath}-wal`);
      wal = `:${w.mtimeMs}:${w.size}`;
    }
    return `${st.mtimeMs}:${st.size}${wal}`;
  }

  // 关库并删除临时明文目录（含 -wal/-shm）；幂等
  #disposeCache() {
    const cache = this._cache;
    this._cache = null;
    if (!cache) return;
    try { cache.db.close(); } catch { /* 已关 */ }
    if (cache.tmpDir) {
      try { rmSync(cache.tmpDir, { recursive: true, force: true }); } catch { /* 尽力删 */ }
    }
  }

  close() {
    liveChannels.delete(this);
    this.#disposeCache();
  }

  // 打开只读库：明文库直开；加密库解密到临时文件（0600）再开，原文件不动
  #open() {
    if (!this.dbPath) {
      const err = new Error("找不到 sns.db：请配置 localDb.dbPath 或 accountDir（微信 4.x xwechat_files/<wxid> 目录）");
      err.code = "sns_db_not_found";
      throw err;
    }
    const stamp = this.#stamp();
    if (this._cache?.stamp === stamp) return this._cache;
    this.#disposeCache(); // 换新前先删旧临时明文库

    const buf = readFileSync(this.dbPath);
    const plain = buf.subarray(0, 16).toString("latin1") === SQLITE_MAGIC;
    let db;
    let tmpDir = null;
    if (plain) {
      db = new DatabaseSync(this.dbPath, { readOnly: true });
    } else {
      if (!this.keyHex && !this.passphrase) {
        const err = new Error("sns.db 是 SQLCipher 加密库，需要密钥：配置 localDb.keyHex（raw key 64 位 hex）/ passphrase / keysFile，提取方式见 README");
        err.code = "sns_key_required";
        throw err;
      }
      if (this.keyHex && !verifyPage1(Buffer.from(this.keyHex, "hex"), buf.subarray(0, 4096))) {
        const err = new Error("sns.db 密钥 HMAC 校验不通过：密钥不对或已随账号/版本变化，请重新提取");
        err.code = "sns_key_mismatch";
        throw err;
      }
      const decrypted = decryptDatabase(buf, { keyHex: this.keyHex, passphrase: this.passphrase });
      const dir = mkdtempSync(join(tmpdir(), "moments-sns-"));
      try {
        const tmpPath = join(dir, "sns.db");
        writeFileSync(tmpPath, decrypted, { mode: 0o600 });
        if (existsSync(`${this.dbPath}-wal`)) {
          const wal = decryptWal(readFileSync(`${this.dbPath}-wal`), {
            keyHex: this.keyHex, passphrase: this.passphrase, dbBuf: buf,
          });
          writeFileSync(`${tmpPath}-wal`, wal, { mode: 0o600 });
        }
        db = new DatabaseSync(tmpPath, { readOnly: true });
      } catch (e) {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* 尽力删 */ }
        throw e;
      }
      tmpDir = dir;
    }
    this._cache = { stamp, db, encrypted: !plain, tmpDir };
    if (tmpDir) { liveChannels.add(this); installExitHooks(); }
    return this._cache;
  }

  #columns(db, table) {
    try {
      return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name));
    } catch { return new Set(); }
  }

  // SnsMessage_tmp3 互动（赞/评论）按 feed_id=tid 合并；del_status!=0 跳过
  #interactions(db, tids) {
    const cols = this.#columns(db, "SnsMessage_tmp3");
    if (!cols.has("feed_id") || !tids.length) return new Map();
    const pick = (...names) => names.find((n) => cols.has(n)) ?? null;
    const userCol = pick("username", "user_name", "from_username");
    const nickCol = pick("nickname", "nick_name", "from_nickname");
    const timeCol = pick("create_time", "createTime", "time");
    const rows = db.prepare(
      `SELECT CAST(feed_id AS TEXT) AS feed_id,
              ${userCol ? `${userCol} AS username` : "NULL AS username"},
              ${nickCol ? `${nickCol} AS nickname` : "NULL AS nickname"},
              ${cols.has("content") ? "content" : "NULL AS content"},
              ${timeCol ? `${timeCol} AS create_time` : "NULL AS create_time"},
              ${cols.has("comment_id") ? "comment_id" : "NULL AS comment_id"},
              ${cols.has("ref_comment_id") ? "ref_comment_id" : "NULL AS ref_comment_id"},
              ${cols.has("del_status") ? "del_status" : "0 AS del_status"}
       FROM SnsMessage_tmp3 WHERE CAST(feed_id AS TEXT) IN (${tids.map(() => "?").join(",")})
       ORDER BY create_time ASC`,
    ).all(...tids);
    const byFeed = new Map();
    for (const r of rows) {
      if (r.del_status) continue;
      const list = byFeed.get(r.feed_id) ?? { likes: [], comments: [] };
      if (r.content) {
        list.comments.push({
          id: String(r.comment_id ?? ""), user: r.username, name: r.nickname,
          text: r.content, at: r.create_time ?? null, replyTo: null,
          refCommentId: r.ref_comment_id != null ? String(r.ref_comment_id) : null,
        });
      } else {
        list.likes.push({ user: r.username, name: r.nickname, at: r.create_time ?? null });
      }
      byFeed.set(r.feed_id, list);
    }
    return byFeed;
  }

  #rowToMoment(db, row, interactions) {
    const m = parseTimelineContent(row.content, { tid: row.tid, user_name: row.user_name });
    const extra = interactions?.get(String(row.tid));
    if (extra) {
      if (!m.likes.length) m.likes = extra.likes;
      if (!m.comments.length) m.comments = extra.comments;
    }
    if (this.ownUsername) m.likedByMe = m.likes.some((l) => l.user === this.ownUsername);
    return m;
  }

  async health() {
    try { this.#open(); return true; } catch { return false; }
  }

  async listMoments({ limit = 20, before, author, search } = {}) {
    const { db } = this.#open();
    const cols = this.#columns(db, "SnsTimeLine");
    if (!cols.has("tid") || !cols.has("content")) throw new Error("sns.db 缺少 SnsTimeLine 表或关键列");
    const userCol = cols.has("user_name") ? "user_name" : cols.has("username") ? "username" : null;
    const items = [];
    let cursor = before ?? null;
    let next = null;
    // author/search 在解析后过滤，分批往后翻直到凑满 limit+1
    for (;;) {
      const rows = db.prepare(
        `SELECT CAST(tid AS TEXT) AS tid, ${userCol ? `${userCol} AS user_name` : "NULL AS user_name"}, content
         FROM SnsTimeLine ${cursor ? "WHERE tid < ?" : ""}
         ORDER BY tid DESC LIMIT 200`,
      ).all(...(cursor ? [BigInt(cursor)] : []));
      if (!rows.length) break;
      const interactions = this.#interactions(db, rows.map((r) => r.tid));
      for (const row of rows) {
        cursor = row.tid;
        let m;
        try { m = this.#rowToMoment(db, row, interactions); } catch { continue; }
        if (author && m.author !== author && m.authorName !== author) continue;
        if (search && !`${m.text} ${m.authorName ?? ""}`.includes(search)) continue;
        if (items.length === limit) { next = items[items.length - 1].tid; return { items, next }; }
        items.push(m);
      }
      if (rows.length < 200) break;
    }
    return { items, next };
  }

  async getMoment(id) {
    const { db } = this.#open();
    const cols = this.#columns(db, "SnsTimeLine");
    const userCol = cols.has("user_name") ? "user_name" : cols.has("username") ? "username" : null;
    const row = db.prepare(
      `SELECT CAST(tid AS TEXT) AS tid, ${userCol ? `${userCol} AS user_name` : "NULL AS user_name"}, content
       FROM SnsTimeLine WHERE CAST(tid AS TEXT) = ?`,
    ).get(String(id));
    if (row) return this.#rowToMoment(db, row, this.#interactions(db, [row.tid]));
    // 按 XML 内 timeline object id 找（全表扫描，本地库可接受）
    const { items } = await this.listMoments({ limit: 500 });
    const found = items.find((m) => m.id === String(id));
    if (!found) {
      const err = new Error(`本地库没有这条动态：${id}（可能客户端还没缓存）`);
      err.code = "moment_not_cached";
      throw err;
    }
    return found;
  }

  async listNotices({ limit = 20, before, unread } = {}) {
    const { db } = this.#open();
    const cols = this.#columns(db, "SnsMessage_tmp3");
    if (!cols.has("feed_id")) return { items: [], next: null };
    const pick = (...names) => names.find((n) => cols.has(n)) ?? null;
    const idCol = pick("id", "msg_id", "message_id") ?? "rowid";
    const userCol = pick("username", "user_name", "from_username");
    const nickCol = pick("nickname", "nick_name", "from_nickname");
    const timeCol = pick("create_time", "createTime", "time");
    const where = ["1=1"];
    const params = [];
    if (cols.has("del_status")) where.push("del_status = 0");
    if (unread && cols.has("is_unread")) where.push("is_unread = 1");
    if (before) { where.push(`${idCol} < ?`); params.push(BigInt(before)); }
    const rows = db.prepare(
      `SELECT CAST(${idCol} AS TEXT) AS id, CAST(feed_id AS TEXT) AS feed_id,
              ${userCol ? `${userCol} AS username` : "NULL AS username"},
              ${nickCol ? `${nickCol} AS nickname` : "NULL AS nickname"},
              ${cols.has("content") ? "content" : "NULL AS content"},
              ${timeCol ? `${timeCol} AS create_time` : "NULL AS create_time"}
       FROM SnsMessage_tmp3 WHERE ${where.join(" AND ")}
       ORDER BY ${idCol} DESC LIMIT ?`,
    ).all(...params, limit + 1);
    const items = rows.slice(0, limit).map((r) => ({
      id: r.id,
      kind: r.content ? "comment" : "like",
      momentId: r.feed_id,
      from: r.username,
      fromName: r.nickname,
      text: r.content ?? "",
      at: r.create_time ?? null,
    }));
    return { items, next: rows.length > limit ? items[items.length - 1].id : null };
  }

  async status() {
    const { db, encrypted } = this.#open();
    const total = db.prepare("SELECT COUNT(*) AS n, CAST(MAX(tid) AS TEXT) AS latest FROM SnsTimeLine").get();
    let unreadNoticeCount = 0;
    const cols = this.#columns(db, "SnsMessage_tmp3");
    if (cols.has("is_unread")) {
      unreadNoticeCount = db.prepare("SELECT COUNT(*) AS n FROM SnsMessage_tmp3 WHERE is_unread = 1").get().n;
    }
    return {
      channel: this.name,
      dbPath: this.dbPath,
      encrypted,
      totalMoments: total.n,
      latestTid: total.latest,
      unreadNoticeCount,
      note: "本地缓存只读：新动态等微信客户端同步落库后出现",
    };
  }

  // 增量同步：轮询最新 tid / 通知 id，形状与第一通道事件一致，内核 sync 直接吃
  async *events(signal) {
    let lastTid = null;
    let lastNoticeId = null;
    for (;;) {
      if (signal?.aborted) return;
      try {
        const st = await this.status();
        if (lastTid !== null && st.latestTid && st.latestTid !== lastTid) {
          yield { type: "moment_feed.updated", data: { latestMomentId: st.latestTid } };
        }
        lastTid = st.latestTid;
        const { items } = await this.listNotices({ limit: 1 });
        const nid = items[0]?.id ?? null;
        if (lastNoticeId !== null && nid && nid !== lastNoticeId) {
          yield { type: "moment_notice.committed", data: items[0] };
        }
        lastNoticeId = nid;
      } catch { /* 库被客户端占用/换号时下一轮重试 */ }
      await new Promise((resolve) => {
        const t = setTimeout(resolve, this.pollMs);
        signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
      });
    }
  }
}
