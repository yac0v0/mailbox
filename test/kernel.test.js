import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeMoment, summarizeMoment } from "../src/model.js";
import { applyFilter } from "../src/filter.js";
import { MailboxKernel } from "../src/kernel.js";
import { TOOLS, callTool } from "../src/mcp.js";
import { createHttpServer } from "../src/server.js";

const sample = JSON.parse(readFileSync(new URL("./fixtures/moment-sample.json", import.meta.url)));

test("数据模型归一化（agent-wechat 文档字段样例）", () => {
  const m = normalizeMoment(sample);
  assert.equal(m.id, "12345678901234567890");
  assert.equal(m.author.name, "小明");
  assert.equal(m.media.length, 2);
  assert.equal(m.media[0].ref, "moment://12345678901234567890/media/0");
  assert.equal(m.likes[0].name, "小红");
  assert.equal(m.comments[0].text, "下次带我");
  assert.ok(summarizeMoment(m).includes("周末爬山"));
});

test("隐私过滤：好友黑名单+关键词", () => {
  const m = normalizeMoment(sample);
  assert.equal(applyFilter([m], { denyAuthors: ["wxid_friend1"] }).length, 0);
  assert.equal(applyFilter([m], { denyKeywords: ["爬山"] }).length, 0);
  assert.equal(applyFilter([m], { allowAuthors: ["wxid_friend1"] }).length, 1);
});

function fakeChannel() {
  return {
    name: "fake",
    health: async () => true,
    listMoments: async () => ({ items: [sample], next: null }),
    getMoment: async () => sample,
    listNotices: async () => ({ items: [], next: null }),
    status: async () => ({ feed: null, unreadNoticeCount: 0 }),
  };
}

test("内核 list/get + MCP 工具", async () => {
  const k = new MailboxKernel({ channel: fakeChannel() });
  const page = await k.list({ format: "text" });
  assert.ok(page.items[0].includes("小明"));
  assert.equal(TOOLS.length, 7);
  assert.ok(TOOLS.every((t) => !/like|comment|post|send/.test(t.name) || t.name === "moments_notices"));
  const r = await callTool(k, "moments_status");
  assert.equal(r.daemonUp, true);
});

test("HTTP API 只读：POST 被拒", async () => {
  const k = new MailboxKernel({ channel: fakeChannel() });
  const srv = createHttpServer(k);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  const ok = await fetch(`http://127.0.0.1:${port}/moments`);
  assert.equal(ok.status, 200);
  const post = await fetch(`http://127.0.0.1:${port}/moments`, { method: "POST" });
  assert.equal(post.status, 405);
  srv.close();
});

test("隐私过滤不可绕过：get/notices/private", async () => {
  const notice = { id: "1", kind: "like", momentId: "123", from: "wxid_friend1", fromName: "小明", text: "爬山", at: 9999999999 };
  const ch = { ...fakeChannel(), listNotices: async () => ({ items: [notice], next: null }) };
  const k = new MailboxKernel({ channel: ch, filter: { denyAuthors: ["wxid_friend1"] } });
  await assert.rejects(() => k.get("12345678901234567890"), /filtered/);
  assert.equal((await k.notices()).items.length, 0);
  const priv = normalizeMoment({ ...sample, private: true });
  assert.equal(applyFilter([priv], {}).length, 0);
  assert.equal(applyFilter([priv], { includePrivate: true }).length, 1);
});

test("内嵌过滤：黑名单好友的点赞/评论不随公开动态泄漏", async () => {
  // sample 作者是 wxid_friend1（小明），点赞+评论者是 wxid_friend2（小红）
  const k = new MailboxKernel({
    channel: fakeChannel(),
    filter: { denyAuthors: ["wxid_friend2"] },
  });
  const page = await k.list();
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].likes.length, 0);
  assert.equal(page.items[0].comments.length, 0);
  const detail = await k.get("12345678901234567890");
  assert.equal(detail.likes.length, 0);
  assert.equal(detail.comments.length, 0);
  const text = await k.get("12345678901234567890", { format: "text" });
  assert.ok(!text.includes("小红"));
  // 关键词命中的评论同样剔除，动态本身保留
  const k2 = new MailboxKernel({
    channel: fakeChannel(),
    filter: { denyKeywords: ["带我"] },
  });
  assert.equal((await k2.get("12345678901234567890")).comments.length, 0);
  // 回复黑名单好友的评论保留，但对方身份不暴露
  const replied = {
    ...sample,
    comments: [{ id: "1", user: "wxid_friend3", name: "阿强", text: "同意", at: 1798353700, replyTo: { user: "wxid_friend2", name: "小红" } }],
  };
  const ch = { ...fakeChannel(), getMoment: async () => replied };
  const k3 = new MailboxKernel({ channel: ch, filter: { denyAuthors: ["wxid_friend2"] } });
  const d3 = await k3.get("12345678901234567890");
  assert.equal(d3.comments.length, 1);
  assert.equal(d3.comments[0].replyTo, null);
});
