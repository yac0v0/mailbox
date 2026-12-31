// MCP server（stdio JSON-RPC，零依赖）：给 AI agent 的只读工具集。
export const TOOLS = [
  { name: "moments_list", description: "读取朋友圈时间线（最新在前），只读", inputSchema: { type: "object", properties: { limit: { type: "integer", default: 20 }, before: { type: "string" }, format: { type: "string", enum: ["json", "text"], default: "text" } } } },
  { name: "moments_get", description: "读取单条朋友圈详情（含点赞评论，只读展示）", inputSchema: { type: "object", required: ["id"], properties: { id: { type: "string" }, format: { type: "string", enum: ["json", "text"], default: "text" } } } },
  { name: "moments_search", description: "在已同步的朋友圈里按关键词搜索", inputSchema: { type: "object", required: ["keyword"], properties: { keyword: { type: "string" }, limit: { type: "integer", default: 20 } } } },
  { name: "moments_by_friend", description: "读取某个好友的朋友圈相册", inputSchema: { type: "object", required: ["author"], properties: { author: { type: "string" }, limit: { type: "integer", default: 20 } } } },
  { name: "moments_notices", description: "读取朋友圈互动通知（谁赞了/评论了你）", inputSchema: { type: "object", properties: { limit: { type: "integer", default: 20 } } } },
  { name: "read_official_article", description: "只读阅读公众号文章：输入 mp.weixin.qq.com 链接，返回标题/公众号/作者/发布时间/正文/图片；不点赞评论关注，不绕验证与付费墙", inputSchema: { type: "object", required: ["url"], properties: { url: { type: "string" }, format: { type: "string", enum: ["json", "text", "markdown"], default: "markdown" } } } },
  { name: "moments_status", description: "查看登录/同步状态与未读通知数", inputSchema: { type: "object", properties: {} } },
];

export async function callTool(kernel, name, args = {}) {
  switch (name) {
    case "moments_list": return kernel.list({ limit: args.limit ?? 20, before: args.before, format: args.format ?? "text" });
    case "moments_get": return kernel.get(args.id, { format: args.format ?? "text" });
    case "moments_search": return kernel.search(args.keyword, { limit: args.limit ?? 20 });
    case "moments_by_friend": return kernel.byFriend(args.author, { limit: args.limit ?? 20 });
    case "moments_notices": return kernel.notices({ limit: args.limit ?? 20 });
    case "read_official_article": return kernel.readArticle(args.url, { format: args.format ?? "markdown" });
    case "moments_status": return kernel.status();
    default: throw new Error(`unknown tool ${name}`);
  }
}

export function runMcpStdio(kernel, input = process.stdin, output = process.stdout) {
  let buf = "";
  input.setEncoding("utf8");
  input.on("end", () => kernel.close?.());
  input.on("data", async (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const reply = (result) => output.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
      try {
        if (msg.method === "initialize") {
          reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mailbox", version: "0.1.0" } });
        } else if (msg.method === "tools/list") {
          reply({ tools: TOOLS });
        } else if (msg.method === "tools/call") {
          const result = await callTool(kernel, msg.params.name, msg.params.arguments ?? {});
          reply({ content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result, null, 2) }] });
        } else if (msg.id !== undefined) {
          output.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } }) + "\n");
        }
      } catch (e) {
        reply({ content: [{ type: "text", text: `错误：${e.message}` }], isError: true });
      }
    }
  });
}
