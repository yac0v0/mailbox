import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, readdirSync, existsSync, utimesSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { encryptDatabase, decryptDatabase, verifyPage1, deriveEncKey } from "../src/channels/sqlcipher.js";
import { LocalDbChannel, locateSnsDb, keyFromKeysFile } from "../src/channels/local-db.js";
import { createChannel } from "../src/channels/index.js";

const KEY_HEX = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const SALT = Buffer.from("0123456789abcdef", "latin1");

const imgXml = `<SnsDataItem><TimelineObject>
<id><![CDATA[14977144238955508407]]></id><username>wxid_friend1</username>
<createTime>1798350000</createTime><contentDesc>周末爬山 &amp; 看海</contentDesc>
<location poiName="白云山" city="广州" latitude="23.18" longitude="113.29"/>
<ContentObject><type>1</type><mediaList>
<media><id>111</id><type>2</type><url key="k1" token="t1" enc_idx="1">http://szmmsns.qpic.cn/a/0</url><thumb>http://szmmsns.qpic.cn/a/1</thumb><url_md5>abc</url_md5><width>1080</width><height>1440</height></media>
<media><id>112</id><type>2</type><url>http://szmmsns.qpic.cn/b/0</url><width>1080</width><height>1080</height></media>
</mediaList></ContentObject>
<LocalExtraInfo><nickname>小明</nickname></LocalExtraInfo>
</TimelineObject></SnsDataItem>`;

const videoXml = `<SnsDataItem><TimelineObject>
<id>222</id><username>wxid_friend2</username><createTime>1798360000</createTime>
<contentDesc>新视频</contentDesc>
<ContentObject><type>6</type><mediaList>
<media><id>221</id><type>6</type><url>http://szmmsns.qpic.cn/v/0</url><thumb>http://szmmsns.qpic.cn/v/1</thumb><videomd5>def</videomd5><videoDuration>15</videoDuration><width>720</width><height>1280</height></media>
</mediaList></ContentObject>
<LocalExtraInfo><nickname>小红</nickname></LocalExtraInfo>
<likeList><like><username>wxid_me</username><nickname>我</nickname><createTime>1798360100</createTime></like></likeList>
</TimelineObject></SnsDataItem>`;

const linkXml = `<SnsDataItem><TimelineObject>
<id>333</id><username>wxid_friend1</username><createTime>1798370000</createTime>
<contentDesc>好文</contentDesc>
<ContentObject><type>3</type><title>标题 & 裸符号</title><description>摘要</description><contentUrl>https://example.com/a</contentUrl><mediaList></mediaList></ContentObject>
<LocalExtraInfo><nickname>小明</nickname></LocalExtraInfo>
</TimelineObject></SnsDataItem>`;

function buildPlainDb(dir) {
  const path = join(dir, "sns.db");
  // 真实 SQLCipher 库每页 reserve=80；样例先种一页 reserve=80 的空库头，
  // 之后 SQLite 按 usable=4016 分配，加密截断 reserve 区才不丢数据
  const seed = Buffer.alloc(4096);
  seed.write("SQLite format 3\0", 0, "latin1");
  seed.writeUInt16BE(4096, 16); seed[18] = 1; seed[19] = 1; seed[20] = 80;
  seed[21] = 64; seed[22] = 32; seed[23] = 32;
  seed.writeUInt32BE(1, 28); seed.writeUInt32BE(4, 44);
  seed[100] = 0x0d; seed.writeUInt16BE(4016, 105);
  writeFileSync(path, seed);
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE SnsTimeLine (tid INTEGER PRIMARY KEY, user_name TEXT, content TEXT, pack_info_buf TEXT);
           CREATE TABLE SnsMessage_tmp3 (id INTEGER PRIMARY KEY, feed_id INTEGER, username TEXT, nickname TEXT,
             content TEXT, create_time INTEGER, is_unread INTEGER, del_status INTEGER,
             comment_id INTEGER, ref_comment_id INTEGER);
           CREATE TABLE SnsTopItem_1 (id INTEGER PRIMARY KEY, summary TEXT);`);
  const ins = db.prepare("INSERT INTO SnsTimeLine (tid, user_name, content, pack_info_buf) VALUES (?, ?, ?, '')");
  ins.run(-3469599834754043209n, "wxid_friend1", imgXml);
  ins.run(222n, "wxid_friend2", Buffer.from(videoXml).toString("hex")); // hex 编码形态
  ins.run(333n, "wxid_friend1", zstdCompressSync(Buffer.from(linkXml))); // zstd 形态
  const msg = db.prepare(`INSERT INTO SnsMessage_tmp3
    (id, feed_id, username, nickname, content, create_time, is_unread, del_status, comment_id, ref_comment_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  msg.run(1n, -3469599834754043209n, "wxid_friend2", "小红", null, 1798353600, 1, 0, null, null);
  msg.run(2n, -3469599834754043209n, "wxid_friend2", "小红", "下次带我", 1798353700, 1, 0, 987654321n, null);
  msg.run(3n, -3469599834754043209n, "wxid_ghost", "已撤回", "不该出现", 1798353800, 0, 1, 1n, null);
  db.close();
  return path;
}

function encryptFile(plainPath, outPath, opts) {
  const plain = readFileSync(plainPath);
  const enc = encryptDatabase(plain, { salt: SALT, ivForPage: (p) => Buffer.alloc(16, p), ...opts });
  writeFileSync(outPath, enc);
  return enc;
}

test("SQLCipher 测试向量：加密->HMAC 校验->解密逐字节还原", () => {
  const dir = mkdtempSync(join(tmpdir(), "sns-test-"));
  const plainPath = buildPlainDb(dir);
  const plain = readFileSync(plainPath);
  const enc = encryptDatabase(plain, { keyHex: KEY_HEX, salt: SALT, ivForPage: (p) => Buffer.alloc(16, p) });
  assert.equal(verifyPage1(Buffer.from(KEY_HEX, "hex"), enc.subarray(0, 4096)), true);
  assert.equal(verifyPage1(Buffer.alloc(32, 9), enc.subarray(0, 4096)), false);
  const dec = decryptDatabase(enc, { keyHex: KEY_HEX });
  // reserve 区解密后置零、头部 reserved=80，其余与明文一致
  assert.equal(dec.subarray(0, 16).toString("latin1"), "SQLite format 3\0");
  assert.equal(dec[20], 80);
  assert.throws(() => decryptDatabase(enc, { keyHex: "ff".repeat(32) }), /HMAC/);
  // passphrase 模式：PBKDF2 派生后同向量
  const enc2 = encryptDatabase(plain, { passphrase: "test-pass", salt: SALT, iterations: 1000, ivForPage: (p) => Buffer.alloc(16, p) });
  const dec2 = decryptDatabase(enc2, { passphrase: "test-pass", iterations: 1000 });
  assert.equal(dec2.subarray(0, 16).toString("latin1"), "SQLite format 3\0");
  assert.ok(deriveEncKey("test-pass", SALT, 1000).length === 32);
});

test("local-db 通道：加密库全链路 list/get/notices/status", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sns-test-"));
  const plainPath = buildPlainDb(dir);
  const encPath = join(dir, "sns-enc.db");
  encryptFile(plainPath, encPath, { keyHex: KEY_HEX });

  const ch = new LocalDbChannel({ dbPath: encPath, keyHex: KEY_HEX, ownUsername: "wxid_me" });
  assert.equal(await ch.health(), true);

  const page = await ch.listMoments({ limit: 2 });
  assert.equal(page.items.length, 2);
  assert.equal(page.items[0].kind, "link"); // tid 最大在前
  assert.equal(page.items[0].share.title, "标题 & 裸符号"); // 脏 XML 裸 & 修复
  assert.equal(page.items[1].kind, "video"); // hex 编码 content
  assert.equal(page.items[1].media[0].durationSeconds, 15);
  assert.equal(page.items[1].likedByMe, true);
  assert.ok(page.next);

  const page2 = await ch.listMoments({ limit: 2, before: page.next });
  assert.equal(page2.items.length, 1);
  const img = page2.items[0];
  assert.equal(img.id, "14977144238955508407");
  assert.equal(img.authorName, "小明");
  assert.equal(img.text, "周末爬山 & 看海");
  assert.equal(img.media.length, 2);
  assert.equal(img.location.name, "白云山");
  assert.equal(img.likes[0].name, "小红"); // SnsMessage_tmp3 合并
  assert.equal(img.comments[0].text, "下次带我");
  assert.equal(img.comments.length, 1); // del_status=1 已跳过

  const byAuthor = await ch.listMoments({ author: "wxid_friend2" });
  assert.equal(byAuthor.items.length, 1);
  const searched = await ch.listMoments({ search: "爬山" });
  assert.equal(searched.items.length, 1);

  const got = await ch.getMoment("-3469599834754043209");
  assert.equal(got.author, "wxid_friend1");
  await assert.rejects(() => ch.getMoment("999"), /没有这条动态/);

  const notices = await ch.listNotices({ unread: true });
  assert.equal(notices.items.length, 2);
  assert.equal(notices.items[0].kind, "comment");

  const st = await ch.status();
  assert.equal(st.encrypted, true);
  assert.equal(st.totalMoments, 3);
  assert.equal(st.unreadNoticeCount, 2);
});

test("local-db 通道：明文库直读 + 无密钥加密库明确报错", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sns-test-"));
  const plainPath = buildPlainDb(dir);
  const ch = new LocalDbChannel({ dbPath: plainPath });
  assert.equal((await ch.listMoments({ limit: 10 })).items.length, 3);

  const encPath = join(dir, "enc.db");
  encryptFile(plainPath, encPath, { keyHex: KEY_HEX });
  const noKey = new LocalDbChannel({ dbPath: encPath });
  await assert.rejects(() => noKey.listMoments(), /需要密钥/);
  const wrongKey = new LocalDbChannel({ dbPath: encPath, keyHex: "ff".repeat(32) });
  await assert.rejects(() => wrongKey.listMoments(), /HMAC/);
});

test("数据库定位 + keysFile + 通道选择", () => {
  const dir = mkdtempSync(join(tmpdir(), "sns-test-"));
  const account = join(dir, "xwechat_files", "wxid_abc_1234");
  mkdirSync(join(account, "db_storage", "sns"), { recursive: true });
  writeFileSync(join(account, "db_storage", "sns", "sns.db"), "x");
  assert.equal(locateSnsDb({ searchRoots: [dir] }), join(account, "db_storage", "sns", "sns.db"));
  assert.equal(locateSnsDb({ accountDir: account }), join(account, "db_storage", "sns", "sns.db"));

  const keysPath = join(dir, "all_keys.json");
  writeFileSync(keysPath, JSON.stringify({ "sns\\sns.db": KEY_HEX, "message/message_0.db": "aa".repeat(32) }));
  assert.equal(keyFromKeysFile(keysPath), KEY_HEX);

  assert.equal(createChannel({ channel: "local-db", localDb: { dbPath: "/nope/sns.db" } }, {}).name, "local-db");
  assert.equal(createChannel({}, {}).name, "agent-wechat");
  assert.equal(createChannel({ channel: "agent-wechat" }, { MOMENTS_CHANNEL: "local-db", MOMENTS_SNS_DB: "/nope/sns.db" }).name, "local-db");
  assert.throws(() => createChannel({ channel: "bogus" }, {}), /未知通道/);
});

test("增量同步轮询：新行落库后事件到达", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sns-test-"));
  const plainPath = buildPlainDb(dir);
  const ch = new LocalDbChannel({ dbPath: plainPath, pollMs: 50 });
  const ctrl = new AbortController();
  const seen = [];
  const loop = (async () => {
    for await (const ev of ch.events(ctrl.signal)) {
      seen.push(ev);
      if (seen.length >= 1) break;
    }
  })();
  await new Promise((r) => setTimeout(r, 150));
  const db = new DatabaseSync(plainPath);
  db.prepare("INSERT INTO SnsTimeLine (tid, user_name, content, pack_info_buf) VALUES (444, 'wxid_friend2', ?, '')")
    .run(videoXml.replace("<id>222</id>", "<id>444</id>"));
  db.close();
  await Promise.race([loop, new Promise((_, rej) => setTimeout(() => rej(new Error("事件超时")), 3000))]);
  ctrl.abort();
  assert.equal(seen[0].type, "moment_feed.updated");
  assert.equal(seen[0].data.latestMomentId, "444");
});

// ---- B-1 临时明文库清理 ----
const tmpSnap = () => new Set(readdirSync(tmpdir()).filter((n) => n.startsWith("moments-sns-")));
const newTmpDirs = (before) => [...tmpSnap()].filter((n) => !before.has(n));

test("B-1 close() 删除临时明文库，缓存换新删旧目录", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sns-test-"));
  const plainPath = buildPlainDb(dir);
  const encPath = join(dir, "sns-enc.db");
  encryptFile(plainPath, encPath, { keyHex: KEY_HEX });

  const before = tmpSnap();
  const ch = new LocalDbChannel({ dbPath: encPath, keyHex: KEY_HEX });
  await ch.listMoments({ limit: 1 });
  const created = newTmpDirs(before);
  assert.equal(created.length, 1, "解密应建一个临时目录");
  assert.ok(existsSync(join(tmpdir(), created[0], "sns.db")));

  // 源库 stamp 变化 -> 换新缓存，旧明文目录必须删掉
  const future = new Date(Date.now() + 5000);
  utimesSync(encPath, future, future);
  await ch.listMoments({ limit: 1 });
  assert.equal(existsSync(join(tmpdir(), created[0])), false, "旧临时明文库应已删除");
  const afterRefresh = newTmpDirs(before);
  assert.equal(afterRefresh.length, 1);

  ch.close();
  assert.equal(newTmpDirs(before).length, 0, "close 后不得留临时明文库");
  ch.close(); // 幂等
  // close 后可重新打开，再 close 仍清理
  await ch.listMoments({ limit: 1 });
  assert.equal(newTmpDirs(before).length, 1);
  ch.close();
  assert.equal(newTmpDirs(before).length, 0);
});

test("B-1 进程 exit / SIGTERM 不留临时明文库", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sns-test-"));
  const plainPath = buildPlainDb(dir);
  const encPath = join(dir, "sns-enc.db");
  encryptFile(plainPath, encPath, { keyHex: KEY_HEX });
  const modUrl = new URL("../src/channels/local-db.js", import.meta.url).href;
  const script = `
    import { LocalDbChannel } from ${JSON.stringify(modUrl)};
    const ch = new LocalDbChannel({ dbPath: process.env.SNS_DB, keyHex: process.env.SNS_KEY });
    await ch.listMoments({ limit: 1 });
    console.log("ready");
    if (process.env.HOLD) setInterval(() => {}, 1000);
  `;
  const env = { ...process.env, SNS_DB: encPath, SNS_KEY: KEY_HEX };

  // 正常 exit（不 close）
  let before = tmpSnap();
  execFileSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" });
  assert.equal(newTmpDirs(before).length, 0, "exit 后不得留临时明文库");

  // SIGTERM
  before = tmpSnap();
  const child = spawn(process.execPath, ["--input-type=module", "-e", script],
    { env: { ...env, HOLD: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("子进程未就绪")), 10000);
    child.stdout.on("data", (d) => { if (String(d).includes("ready")) { clearTimeout(t); resolve(); } });
    child.on("error", reject);
  });
  assert.equal(newTmpDirs(before).length, 1, "运行中应有临时明文库");
  const exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
  child.kill("SIGTERM");
  const { signal } = await exited;
  assert.equal(signal, "SIGTERM");
  assert.equal(newTmpDirs(before).length, 0, "SIGTERM 后不得留临时明文库");
});
