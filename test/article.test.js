import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateArticleUrl, parseArticleHtml, fetchArticle } from "../src/article.js";
import { MailboxKernel } from "../src/kernel.js";
import { TOOLS, callTool } from "../src/mcp.js";
import { createHttpServer } from "../src/server.js";

const html = readFileSync(new URL("./fixtures/article-sample.html", import.meta.url), "utf8");
const URL_OK = "https://mp.weixin.qq.com/s/abc123XYZ";

test("公众号文章解析：content_noencode 正文+元数据+图片", () => {
  const a = parseArticleHtml(html, URL_OK);
  assert.equal(a.title, "示例文章标题");
  assert.equal(a.account, "示例公众号");
  assert.equal(a.author, "张三");
  assert.equal(a.publishedAt, 1798353700);
  assert.ok(a.publishedAtIso.startsWith("2026-"));
  assert.deepEqual(a.images, ["https://mmbiz.qpic.cn/a.jpg"]);
  assert.ok(a.text.includes("第一段重点文字"));
  assert.ok(a.text.includes("第二段&实体"));
  assert.ok(a.markdown.includes("![图一](https://mmbiz.qpic.cn/a.jpg)"));
  assert.ok(a.markdown.includes("## 小节"));
});

test("公众号文章解析：经典 #js_content 结构", () => {
  const classic = `<html><head><meta property="og:title" content="旧版标题"></head><body>
    <a id="js_name">旧号</a><em id="publish_time">2026-12-30 10:00</em>
    <div id="js_content"><p>正文一</p><p><img data-src="https://mmbiz.qpic.cn/b.png"></p></div>
    <script>var x=1;</script></body></html>`;
  const a = parseArticleHtml(classic, URL_OK);
  assert.equal(a.title, "旧版标题");
  assert.equal(a.account, "旧号");
  assert.ok(a.text.includes("正文一"));
  assert.deepEqual(a.images, ["https://mmbiz.qpic.cn/b.png"]);
});

test("URL 校验：只认 mp.weixin.qq.com 文章路径", () => {
  assert.equal(validateArticleUrl(URL_OK).hostname, "mp.weixin.qq.com");
  assert.ok(validateArticleUrl("https://mp.weixin.qq.com/s?__biz=x&mid=1"));
  for (const bad of [
    "https://evil.example/s/abc",
    "https://mp.weixin.qq.com.evil.example/s/abc",
    "https://mp.weixin.qq.com/cgi-bin/home",
    "javascript:alert(1)",
    "not a url",
  ]) assert.throws(() => validateArticleUrl(bad), (e) => e.code === "bad_url", bad);
});

test("验证页/删除页明说，不冒充正文", () => {
  assert.throws(
    () => parseArticleHtml("<html><body>环境异常，完成验证后即可继续访问</body></html>", URL_OK),
    (e) => e.code === "verify_required",
  );
  assert.throws(
    () => parseArticleHtml("<html><body>该内容已被发布者删除</body></html>", URL_OK),
    (e) => e.code === "deleted",
  );
});

test("fetchArticle：重定向跳出 mp 域被拒", async () => {
  const fakeFetch = async () => new Response(null, {
    status: 302, headers: { location: "https://evil.example/s/abc" },
  });
  await assert.rejects(() => fetchArticle(URL_OK, { fetchImpl: fakeFetch }), (e) => e.code === "bad_url");
});

function articleKernel(filter = {}) {
  return new MailboxKernel({
    channel: { name: "fake" },
    filter,
    articleFetcher: async (url) => parseArticleHtml(html, url),
  });
}

test("内核+MCP+HTTP：read_official_article 三格式与隐私过滤", async () => {
  const k = articleKernel();
  const md = await k.readArticle(URL_OK, { format: "markdown" });
  assert.ok(md.startsWith("# 示例文章标题"));
  assert.ok((await k.readArticle(URL_OK, { format: "text" })).includes("第一段重点文字"));
  assert.equal((await k.readArticle(URL_OK)).account, "示例公众号");

  assert.ok(TOOLS.some((t) => t.name === "read_official_article"));
  const viaMcp = await callTool(k, "read_official_article", { url: URL_OK });
  assert.ok(viaMcp.includes("# 示例文章标题"));

  const srv = createHttpServer(k);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  const res = await fetch(`http://127.0.0.1:${port}/article?url=${encodeURIComponent(URL_OK)}`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).title, "示例文章标题");
  const missing = await fetch(`http://127.0.0.1:${port}/article`);
  assert.equal(missing.status, 400);
  srv.close();

  await assert.rejects(
    () => articleKernel({ denyAuthors: ["示例公众号"] }).readArticle(URL_OK),
    (e) => e.code === "filtered",
  );
  await assert.rejects(
    () => articleKernel({ denyKeywords: ["重点"] }).readArticle(URL_OK),
    (e) => e.code === "filtered",
  );
});
