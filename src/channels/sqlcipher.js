// SQLCipher 4 逐页解密（纯 Node crypto，零依赖）。
// 微信 4.x Windows 本地库参数（社区实测，见 docs/CHANNEL2-REPORT.md）：
//   page_size=4096，reserve=80（IV 16 + HMAC-SHA512 64），AES-256-CBC，
//   salt = 第 1 页前 16 字节明文；4.1 取到的 32 字节是 raw key，直接当 AES 密钥，
//   不要再跑 PBKDF2；passphrase 模式才跑 PBKDF2-HMAC-SHA512 256000 次。
//   mac_key = PBKDF2-HMAC-SHA512(enc_key, salt XOR 0x3A, 2 次, 32 字节)
//   每页 HMAC = HMAC-SHA512(mac_key, 密文+IV + LE32(页号))
import { createDecipheriv, createCipheriv, createHmac, pbkdf2Sync, timingSafeEqual } from "node:crypto";

export const PAGE_SIZE = 4096;
export const RESERVE = 80;
const IV_SIZE = 16;
const HMAC_SIZE = 64;
const SQLITE_MAGIC = Buffer.from("SQLite format 3\0", "latin1");

export function deriveEncKey(passphrase, salt, iterations = 256000) {
  return pbkdf2Sync(passphrase, salt, iterations, 32, "sha512");
}

export function macKey(encKey, salt) {
  const macSalt = Buffer.from(salt.map((b) => b ^ 0x3a));
  return pbkdf2Sync(encKey, macSalt, 2, 32, "sha512");
}

function pageHmac(mk, page, pgno) {
  const start = pgno === 1 ? 16 : 0;
  const le = Buffer.alloc(4);
  le.writeUInt32LE(pgno);
  return createHmac("sha512", mk)
    .update(page.subarray(start, PAGE_SIZE - HMAC_SIZE))
    .update(le)
    .digest();
}

export function verifyPage1(encKey, page1) {
  if (!Buffer.isBuffer(page1) || page1.length < PAGE_SIZE) return false;
  const salt = page1.subarray(0, 16);
  const expect = pageHmac(macKey(encKey, salt), page1, 1);
  const stored = page1.subarray(PAGE_SIZE - HMAC_SIZE, PAGE_SIZE);
  return timingSafeEqual(expect, stored);
}

function resolveEncKey(buf, { keyHex, passphrase, iterations } = {}) {
  const salt = buf.subarray(0, 16);
  if (keyHex) {
    const key = Buffer.from(String(keyHex).replace(/^x'|'$/g, ""), "hex");
    if (key.length !== 32) throw new Error("sns.db 密钥必须是 32 字节（64 位 hex）");
    return key;
  }
  if (passphrase) return deriveEncKey(passphrase, salt, iterations);
  throw new Error("local-db 通道需要密钥：配置 keyHex（raw key）或 passphrase，见 README 双通道说明");
}

function decryptPage(page, pgno, encKey, mk, { verify = true } = {}) {
  const iv = page.subarray(PAGE_SIZE - RESERVE, PAGE_SIZE - HMAC_SIZE);
  if (verify) {
    const expect = pageHmac(mk, page, pgno);
    const stored = page.subarray(PAGE_SIZE - HMAC_SIZE, PAGE_SIZE);
    if (!timingSafeEqual(expect, stored)) {
      const err = new Error(`sns.db 第 ${pgno} 页 HMAC 校验失败（密钥不对或文件损坏）`);
      err.code = "sns_key_mismatch";
      throw err;
    }
  }
  const start = pgno === 1 ? 16 : 0;
  const ct = page.subarray(start, PAGE_SIZE - RESERVE);
  const decipher = createDecipheriv("aes-256-cbc", encKey, iv);
  decipher.setAutoPadding(false);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  const out = Buffer.alloc(PAGE_SIZE);
  if (pgno === 1) {
    SQLITE_MAGIC.copy(out, 0);
    pt.copy(out, 16);
    out[20] = RESERVE; // 头部保留区大小回填，否则 SQLite 把 reserve 当数据
  } else {
    pt.copy(out, 0);
  }
  return out;
}

// 整库解密：加密 Buffer -> 明文 SQLite Buffer。只读，不回写原文件。
export function decryptDatabase(buf, opts = {}) {
  if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length % PAGE_SIZE !== 0) {
    throw new Error(`sns.db 大小异常（${buf?.length ?? 0} 字节，不是 ${PAGE_SIZE} 的倍数）`);
  }
  const encKey = resolveEncKey(buf, opts);
  const mk = macKey(encKey, buf.subarray(0, 16));
  const pages = [];
  for (let i = 0; i < buf.length / PAGE_SIZE; i++) {
    pages.push(decryptPage(buf.subarray(i * PAGE_SIZE, (i + 1) * PAGE_SIZE), i + 1, encKey, mk, opts));
  }
  return Buffer.concat(pages);
}

// WAL 解密：32 字节 WAL 头与每帧 24 字节帧头是明文，帧内页同库页格式。
// 注：真实微信 WAL 未实测（见报告未验证项），页号取帧头大端 uint32。
export function decryptWal(buf, opts = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 32) return buf;
  const encKey = opts.encKey ?? resolveEncKey(opts.dbBuf ?? buf, opts);
  const salt = (opts.dbBuf ?? buf).subarray(0, 16);
  const mk = macKey(encKey, salt);
  const out = [Buffer.from(buf.subarray(0, 32))];
  let off = 32;
  while (off + 24 + PAGE_SIZE <= buf.length) {
    const header = buf.subarray(off, off + 24);
    const pgno = header.readUInt32BE(0);
    out.push(Buffer.from(header));
    out.push(decryptPage(buf.subarray(off + 24, off + 24 + PAGE_SIZE), pgno, encKey, mk, opts));
    off += 24 + PAGE_SIZE;
  }
  return Buffer.concat(out);
}

// 加密（仅供测试向量/样例库构造，生产路径不用）。
// ivForPage(pgno) 必须返回 16 字节；测试用确定性 IV 保证向量可复现。
export function encryptDatabase(plain, { keyHex, passphrase, salt, iterations, ivForPage } = {}) {
  if (plain.length % PAGE_SIZE !== 0) throw new Error("明文库大小不是页大小倍数");
  const theSalt = salt ?? Buffer.alloc(16, 0x5a);
  const encKey = keyHex
    ? Buffer.from(keyHex, "hex")
    : deriveEncKey(passphrase, theSalt, iterations);
  const mk = macKey(encKey, theSalt);
  const pages = [];
  for (let i = 0; i < plain.length / PAGE_SIZE; i++) {
    const pgno = i + 1;
    const src = Buffer.from(plain.subarray(i * PAGE_SIZE, (i + 1) * PAGE_SIZE));
    const iv = ivForPage ? ivForPage(pgno) : Buffer.alloc(IV_SIZE, pgno & 0xff);
    const start = pgno === 1 ? 16 : 0;
    const pt = src.subarray(start, PAGE_SIZE - RESERVE);
    const cipher = createCipheriv("aes-256-cbc", encKey, iv);
    cipher.setAutoPadding(false);
    const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
    const page = Buffer.alloc(PAGE_SIZE);
    if (pgno === 1) theSalt.copy(page, 0);
    ct.copy(page, start);
    iv.copy(page, PAGE_SIZE - RESERVE);
    pageHmac(mk, page, pgno).copy(page, PAGE_SIZE - HMAC_SIZE);
    pages.push(page);
  }
  return Buffer.concat(pages);
}
