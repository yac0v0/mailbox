// 通道一：agent-wechat daemon HTTP API（只读子集）。
// 只调用 read scope 的 GET 接口；发送/点赞/评论/发圈一律不封装、不暴露。
// token 必须只给 read scope（wx tokens create --scopes read），从源头掐掉写能力。

export class AgentWechatChannel {
  constructor({ baseUrl = "http://127.0.0.1:6174", token = "", account = "default", timeoutMs = 15000 } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.token = token;
    this.account = account;
    this.timeoutMs = timeoutMs;
    this.name = "agent-wechat";
  }

  async #get(path, params = {}) {
    const url = new URL(`${this.baseUrl}/v1/accounts/${encodeURIComponent(this.account)}${path}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        headers: this.token ? { authorization: `Bearer ${this.token}` } : {},
        signal: ctrl.signal,
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const err = new Error(body?.error?.message || body?.message || `daemon HTTP ${res.status}`);
        err.status = res.status;
        err.code = body?.error?.code || null;
        throw err;
      }
      return body;
    } catch (e) {
      if (e.name === "AbortError") {
        const err = new Error("daemon 超时无响应（多半未登录或掉线，请扫码登录后重试）");
        err.code = "daemon_timeout";
        throw err;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async health() {
    const res = await fetch(`${this.baseUrl}/health`).catch(() => null);
    return Boolean(res?.ok);
  }

  // 时间线分页：before 为上一页 next
  async listMoments({ limit = 20, before, author, search } = {}) {
    const page = await this.#get("/moments", { limit, before, author, search });
    return { items: page.items ?? page.moments ?? [], next: page.next ?? page.nextCursor ?? null };
  }

  async getMoment(id) {
    return this.#get(`/moments/${encodeURIComponent(id)}`);
  }

  async listNotices({ limit = 20, before, unread } = {}) {
    const page = await this.#get("/moment-notices", { limit, before, unread });
    return { items: page.items ?? [], next: page.next ?? page.nextCursor ?? null };
  }

  async status() {
    return this.#get("/moments/status");
  }

  // 增量同步事件流（SSE）：只转发朋友圈相关事件
  async *events(signal) {
    const res = await fetch(`${this.baseUrl}/v1/events`, {
      headers: {
        accept: "text/event-stream",
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      },
      signal,
    });
    if (!res.ok || !res.body) throw new Error(`events HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const chunks = buf.split("\n\n");
      buf = chunks.pop();
      for (const chunk of chunks) {
        const dataLine = chunk.split("\n").find((l) => l.startsWith("data:"));
        if (!dataLine) continue;
        try {
          const ev = JSON.parse(dataLine.slice(5).trim());
          if (String(ev.type ?? ev.kind ?? "").startsWith("moment")) yield ev;
        } catch { /* 跳过坏帧 */ }
      }
    }
  }
}
