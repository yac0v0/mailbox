// 通道选择：开发者配置 channel: "agent-wechat" | "local-db"，统一 API 不变。
import { AgentWechatChannel } from "./agent-wechat.js";
import { LocalDbChannel } from "./local-db.js";

export function createChannel(cfg = {}, env = process.env) {
  const name = env.MOMENTS_CHANNEL ?? cfg.channel ?? "agent-wechat";
  if (name === "local-db") {
    const local = cfg.localDb ?? {};
    return new LocalDbChannel({
      dbPath: env.MOMENTS_SNS_DB ?? local.dbPath,
      accountDir: env.MOMENTS_ACCOUNT_DIR ?? local.accountDir,
      // 密钥优先环境变量，别把 raw key 写进配置文件提交仓库
      keyHex: env.MOMENTS_SNS_KEY ?? local.keyHex,
      passphrase: env.MOMENTS_SNS_PASSPHRASE ?? local.passphrase,
      keysFile: env.MOMENTS_SNS_KEYS_FILE ?? local.keysFile,
      ownUsername: local.ownUsername ?? null,
      pollMs: local.pollMs ?? 15000,
    });
  }
  if (name === "agent-wechat") {
    return new AgentWechatChannel({
      baseUrl: env.AGENT_WECHAT_URL ?? cfg.baseUrl ?? "http://127.0.0.1:6174",
      token: env.AGENT_WECHAT_TOKEN ?? cfg.token ?? "",
      account: env.AGENT_WECHAT_ACCOUNT ?? cfg.account ?? "default",
    });
  }
  throw new Error(`未知通道 channel=${name}（可选 agent-wechat / local-db）`);
}
