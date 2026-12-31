// 宿主服务：托管前端包 + 只读 API + 扫码登录（经 agent-wechat daemon）。
// 类音核 host-web：一个进程，前端包与 API 同源，开发者换前端包即换样子。
// 写操作（发消息/点赞/评论/发圈）不存在；POST 仅用于登录流程与隐私过滤配置。
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { readFile, writeFile, existsSync } from "node:fs";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize } from "node:path";
import { requestAllowed } from "./http-guard.js";

const execFileP = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FRONTEND = join(ROOT, "frontend", "default");

export function createHostServer(kernel, opts = {}) {
  const wxBin = opts.wxBin ?? process.env.WX_BIN ?? "wx";
  const dataDir = opts.dataDir ?? process.env.AGENT_WECHAT_DATA_DIR ?? join(ROOT, "data");
  const account = opts.account ?? process.env.AGENT_WECHAT_ACCOUNT ?? "default";
  const configPath = opts.configPath ?? join(ROOT, "mailbox.config.json");
  let loginAttemptId = null;

  const wx = async (...args) => {
    const { stdout } = await execFileP(wxBin, ["--data-dir", dataDir, "--account", account, ...args], { timeout: 60000 });
    return JSON.parse(stdout);
  };

  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (code, obj) => {
      res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(obj));
    };
    if (!requestAllowed(req, opts)) return send(403, { error: "forbidden host/origin" });
    try {
      // ---- 静态前端包 ----
      if (req.method === "GET" && (url.pathname === "/" || url.pathname.startsWith("/frontend/"))) {
        const rel = url.pathname === "/" ? "index.html" : url.pathname.slice("/frontend/".length);
        const file = normalize(join(FRONTEND, rel));
        if (!file.startsWith(FRONTEND)) return send(403, { error: "forbidden" });
        return readFile(file, (e, buf) => {
          if (e) return send(404, { error: "not found" });
          const type = file.endsWith(".html") ? "text/html" : file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "application/octet-stream";
          res.writeHead(200, { "content-type": `${type}; charset=utf-8` });
          res.end(buf);
        });
      }

      // ---- 扫码登录 ----
      if (req.method === "POST" && url.pathname === "/api/login/start") {
        const op = await wx("auth", "login", "--strategy", "qr", "--detach", "--json");
        loginAttemptId = op.id;
        return send(200, { attemptId: op.id, state: op.state });
      }
      if (req.method === "GET" && url.pathname === "/api/login/status") {
        const st = await wx("auth", "status", "--json");
        let attempt = null;
        if (loginAttemptId) attempt = await wx("auth", "operation", loginAttemptId, "--json").catch(() => null);
        return send(200, { account: st, attempt });
      }
      if (req.method === "GET" && url.pathname === "/api/login/qr.png") {
        if (!loginAttemptId) return send(409, { error: "no login attempt; POST /api/login/start first" });
        const { mkdirSync } = await import("node:fs"); mkdirSync(dataDir, { recursive: true });
        const tmp = join(dataDir, "host-qr.png");
        await execFileP(wxBin, ["--data-dir", dataDir, "--account", account, "auth", "qr", loginAttemptId, "--output", tmp], { timeout: 30000 });
        return readFile(tmp, (e, buf) => {
          if (e) return send(502, { error: "qr not ready" });
          res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
          res.end(buf);
        });
      }
      if (req.method === "POST" && url.pathname === "/api/login/cancel") {
        if (loginAttemptId) await wx("auth", "cancel", loginAttemptId, "--json").catch(() => null);
        loginAttemptId = null;
        return send(200, { ok: true });
      }

      // ---- 隐私过滤配置 ----
      if (url.pathname === "/api/filter" && req.method === "GET") return send(200, kernel.filter ?? {});
      if (url.pathname === "/api/filter" && req.method === "PUT") {
        const body = await readBody(req);
        kernel.filter = sanitizeFilter(body);
        const cfg = existsSync(configPath) ? JSON.parse(await readFileP(configPath)) : {};
        cfg.filter = kernel.filter;
        await writeFileP(configPath, JSON.stringify(cfg, null, 2));
        return send(200, kernel.filter);
      }

      // ---- 只读 API（全部 GET）----
      if (req.method !== "GET") return send(405, { error: "read-only: moments write operations do not exist" });
      if (url.pathname === "/api/health") return send(200, { ok: true });
      if (url.pathname === "/api/status") return send(200, await kernel.status());
      if (url.pathname === "/api/moments") {
        return send(200, await kernel.list({
          limit: Number(url.searchParams.get("limit") ?? 20),
          before: url.searchParams.get("before") ?? undefined,
          author: url.searchParams.get("author") ?? undefined,
          search: url.searchParams.get("search") ?? undefined,
        }));
      }
      const m = url.pathname.match(/^\/api\/moments\/(\d+)$/);
      if (m) return send(200, await kernel.get(m[1]));
      if (url.pathname === "/api/article") {
        const target = url.searchParams.get("url");
        if (!target) return send(400, { error: "missing url", code: "bad_url" });
        const format = url.searchParams.get("format") ?? "json";
        const r = await kernel.readArticle(target, { format });
        return send(200, typeof r === "string" ? { format, content: r } : r);
      }
      if (url.pathname === "/api/notices") {
        return send(200, await kernel.notices({ limit: Number(url.searchParams.get("limit") ?? 20) }));
      }
      if (url.pathname === "/api/events") return streamEvents(kernel, req, res);
      return send(404, { error: "not found" });
    } catch (e) {
      return send(e.status ?? 502, { error: e.message, code: e.code ?? null });
    }
  });
}

function sanitizeFilter(b = {}) {
  const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 200) : []);
  return {
    allowAuthors: arr(b.allowAuthors),
    denyAuthors: arr(b.denyAuthors),
    denyKeywords: arr(b.denyKeywords),
    sinceDays: Number(b.sinceDays) > 0 ? Number(b.sinceDays) : 0,
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = "";
    req.on("data", (c) => { s += c; if (s.length > 65536) reject(new Error("body too large")); });
    req.on("end", () => { try { resolve(JSON.parse(s || "{}")); } catch { reject(new Error("bad json")); } });
  });
}
const readFileP = promisify(readFile);
const writeFileP = promisify(writeFile);

// 增量同步 SSE：新动态/通知事件推给前端
async function streamEvents(kernel, req, res) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.write(`data: ${JSON.stringify({ type: "connected" })}\n\n`);
  const ctrl = new AbortController();
  req.on("close", () => ctrl.abort());
  try {
    await kernel.sync((moment, ev) => {
      res.write(`data: ${JSON.stringify({ type: ev.type ?? ev.kind, moment })}\n\n`);
    }, ctrl.signal);
  } catch (e) {
    if (!ctrl.signal.aborted) res.write(`data: ${JSON.stringify({ type: "error", error: e.message })}\n\n`);
  } finally {
    res.end();
  }
}
