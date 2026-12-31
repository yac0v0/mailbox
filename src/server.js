// HTTP API（只读）：GET /health /status /moments /moments/:id /notices /search /article?url=
import { createServer } from "node:http";
import { requestAllowed } from "./http-guard.js";

export function createHttpServer(kernel, opts = {}) {
  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (code, obj) => {
      res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(obj));
    };
    if (!requestAllowed(req, opts)) return send(403, { error: "forbidden host/origin" });
    if (req.method !== "GET") return send(405, { error: "read-only: only GET" });
    try {
      if (url.pathname === "/health") return send(200, { ok: true });
      if (url.pathname === "/status") return send(200, await kernel.status());
      if (url.pathname === "/moments") {
        return send(200, await kernel.list({
          limit: Number(url.searchParams.get("limit") ?? 20),
          before: url.searchParams.get("before") ?? undefined,
          author: url.searchParams.get("author") ?? undefined,
          format: url.searchParams.get("format") ?? "json",
        }));
      }
      const m = url.pathname.match(/^\/moments\/(\d+)$/);
      if (m) return send(200, await kernel.get(m[1], { format: url.searchParams.get("format") ?? "json" }));
      if (url.pathname === "/search") {
        return send(200, await kernel.search(url.searchParams.get("q") ?? "", {
          limit: Number(url.searchParams.get("limit") ?? 20),
        }));
      }
      if (url.pathname === "/article") {
        const target = url.searchParams.get("url");
        if (!target) return send(400, { error: "missing url", code: "bad_url" });
        const format = url.searchParams.get("format") ?? "json";
        const r = await kernel.readArticle(target, { format });
        return send(200, typeof r === "string" ? { format, content: r } : r);
      }
      if (url.pathname === "/notices") {
        return send(200, await kernel.notices({ limit: Number(url.searchParams.get("limit") ?? 20) }));
      }
      return send(404, { error: "not found" });
    } catch (e) {
      return send(e.status ?? 502, { error: e.message, code: e.code ?? null });
    }
  });
}
