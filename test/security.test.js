import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpServer } from "../src/server.js";
import { createHostServer } from "../src/host.js";
import { parseTimelineContent } from "../src/channels/sns-xml.js";

const fakeKernel = {
  filter: {},
  status: async () => ({ ok: true }),
  list: async () => ({ items: [], next: null }),
  get: async () => ({}),
  search: async () => ({ items: [], next: null }),
  notices: async () => ({ items: [], next: null }),
};

function raw(port, { method = "GET", path = "/moments", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let s = "";
      res.on("data", (c) => { s += c; });
      res.on("end", () => resolve({ status: res.statusCode, body: s }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function listen(srv) {
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return srv.address().port;
}

test("B-2 Host/Origin 校验：只读 API 拒 rebinding 与跨站", async () => {
  const srv = createHttpServer(fakeKernel);
  const port = await listen(srv);
  try {
    assert.equal((await raw(port)).status, 200); // Host: 127.0.0.1
    assert.equal((await raw(port, { headers: { host: "localhost" } })).status, 200);
    assert.equal((await raw(port, { headers: { host: "[::1]:6180" } })).status, 200);
    // DNS rebinding：域名解析到回环，Host 是攻击者域名
    assert.equal((await raw(port, { headers: { host: "evil.example.com" } })).status, 403);
    assert.equal((await raw(port, { headers: { host: "127.0.0.1.evil.example.com" } })).status, 403);
    // 跨站请求：Host 对但 Origin 是攻击者站点
    assert.equal((await raw(port, { headers: { origin: "https://evil.example.com" } })).status, 403);
    assert.equal((await raw(port, { headers: { origin: "null" } })).status, 403);
    assert.equal((await raw(port, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    // 同源前端 Origin 放行
    assert.equal((await raw(port, { headers: { origin: `http://127.0.0.1:${port}` } })).status, 200);
  } finally { srv.close(); }
});

test("B-2 Host/Origin 校验：宿主写入口（登录/过滤配置）拒跨站", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mailbox-host-test-"));
  const kernel = { ...fakeKernel, filter: {} };
  const srv = createHostServer(kernel, { configPath: join(dir, "cfg.json"), dataDir: dir });
  const port = await listen(srv);
  try {
    const put = (headers) => raw(port, {
      method: "PUT", path: "/api/filter",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ denyAuthors: ["x"] }),
    });
    assert.equal((await put({ origin: "https://evil.example.com" })).status, 403);
    assert.equal((await put({ host: "evil.example.com" })).status, 403);
    assert.equal(kernel.filter.denyAuthors, undefined); // 跨站没改成
    assert.equal((await put({ origin: `http://127.0.0.1:${port}` })).status, 200);
    assert.deepEqual(kernel.filter.denyAuthors, ["x"]);
    // 登录启动同样受保护（跨站不得触发扫码登录）
    const login = await raw(port, {
      method: "POST", path: "/api/login/start",
      headers: { origin: "https://evil.example.com" },
    });
    assert.equal(login.status, 403);
  } finally { srv.close(); }
});

test("A9 实体越界不丢动态：换 U+FFFD 保留正文", () => {
  const xml = `<SnsDataItem><TimelineObject><id>9</id><username>wxid_a</username>
    <createTime>1798350000</createTime>
    <contentDesc>前 &#x110000; 中 &#999999999999; 后 &#xD800; 尾 &#0; 好</contentDesc>
    <ContentObject><type>1</type><mediaList></mediaList></ContentObject>
    </TimelineObject></SnsDataItem>`;
  const m = parseTimelineContent(xml, { tid: 9, user_name: "wxid_a" });
  assert.equal(m.id, "9");
  assert.ok(m.text.startsWith("前 � 中 � 后 � 尾 � 好"), m.text);
  // 正常实体不受影响
  const ok = parseTimelineContent(xml.replace(/&#x110000;|&#999999999999;|&#xD800;|&#0;/g, "&#x1F600;"), { tid: 9 });
  assert.ok(ok.text.includes("😀"), ok.text);
});
