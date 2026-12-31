#!/usr/bin/env node
import { loadKernel } from "../src/config.js";
import { createHostServer } from "../src/host.js";

process.on("unhandledRejection", (e) => { console.error(`错误：${e.message}`); process.exit(1); });
const cmd = process.argv[2] ?? "serve";
const kernel = loadKernel();
if (cmd === "serve") {
  const port = Number(process.env.PORT ?? 6180);
  createHostServer(kernel).listen(port, "127.0.0.1", () =>
    console.log(`Mailbox demo: http://127.0.0.1:${port}（前端包+只读API+扫码登录）`));
} else if (cmd === "article") {
  const target = process.argv[3];
  if (!target) { console.error("用法: mailbox article <mp.weixin.qq.com 文章链接> [--format markdown|text|json]"); process.exit(1); }
  const fi = process.argv.indexOf("--format");
  const format = fi >= 0 ? process.argv[fi + 1] : "markdown";
  const r = await kernel.readArticle(target, { format });
  console.log(typeof r === "string" ? r : JSON.stringify(r, null, 2));
} else if (cmd === "status") {
  console.log(JSON.stringify(await kernel.status(), null, 2));
} else if (cmd === "list") {
  const r = await kernel.list({ limit: Number(process.argv[3] ?? 20), format: "text" });
  console.log(r.items.join("\n---\n") || "（无动态或未登录）");
} else if (cmd === "sync") {
  console.log("增量同步监听中（只看不碰）…");
  await kernel.sync((m, ev) => console.log(m ? `[新动态] ${m.author.name || m.author.id}: ${m.text}` : `[通知] ${ev.type}`));
} else {
  console.error("用法: mailbox <serve|status|list [n]|sync|article <url> [--format markdown|text|json]>");
  process.exit(1);
}
