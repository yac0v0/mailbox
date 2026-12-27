// 配置加载：mailbox.config.json（或旧名 moments.config.json）+ 环境变量。
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createChannel } from "./channels/index.js";
import { MailboxKernel } from "./kernel.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export function loadKernel() {
  const configPath = [join(ROOT, "mailbox.config.json"), join(ROOT, "moments.config.json")].find((p) => existsSync(p));
  let cfg = {};
  if (configPath) cfg = JSON.parse(readFileSync(configPath, "utf8"));
  // 通道一 token 只从环境变量 AGENT_WECHAT_TOKEN 或本地配置文件注入，勿提交仓库。
  // channel: "agent-wechat"（扫码登录）| "local-db"（本地 sns.db 只读）
  const channel = createChannel(cfg);
  return new MailboxKernel({ channel, filter: cfg.filter ?? {} });
}
