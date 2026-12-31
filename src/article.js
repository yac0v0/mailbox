// 公众号文章只读阅读：输入 mp.weixin.qq.com 文章 URL，解析结构化字段。
// 边界：只抓公开页面，不带登录态、不点赞/评论/关注、不绕验证页与付费墙；
// 被环境验证/删除/违规页拦下时明说错误码，不重试轰炸、不换 UA 绕过。
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 5;

export function validateArticleUrl(input) {
  let url;
  try { url = new URL(String(input ?? "")); } catch { throw articleError("bad_url", "不是合法 URL"); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw articleError("bad_url", "只支持 http/https 文章链接");
  if (url.hostname !== "mp.weixin.qq.com") throw articleError("bad_url", "只支持 mp.weixin.qq.com 公众号文章链接");
  if (url.username || url.password) throw articleError("bad_url", "链接不得携带凭据");
  if (!/^\/s(\/|$)/.test(url.pathname)) throw articleError("bad_url", "不是公众号文章路径（应为 /s/... 或 /s?...）");
  url.protocol = "https:";
  return url;
}

function articleError(code, message, status = 400) {
  const e = new Error(message);
  e.code = code; e.status = status;
  return e;
}

export async function fetchArticle(input, { fetchImpl = fetch, timeoutMs = 60000 } = {}) {
  let url = validateArticleUrl(input);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(url, {
        redirect: "manual",
        signal: ctrl.signal,
        headers: {
          "user-agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
          "accept-language": "zh-CN,zh;q=0.9",
          accept: "text/html,application/xhtml+xml",
        },
      });
    } catch (e) {
      throw articleError("fetch_failed", `抓取失败：${e.name === "AbortError" ? "超时" : e.message}`, 502);
    } finally { clearTimeout(timer); }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location");
      if (!loc) throw articleError("fetch_failed", "重定向无 Location", 502);
      url = validateArticleUrl(new URL(loc, url).href); // 每跳都校验，防跳出 mp 域
      continue;
    }
    if (!res.ok) throw articleError("fetch_failed", `抓取失败：HTTP ${res.status}`, 502);
    const html = await readCapped(res);
    return parseArticleHtml(html, url.href);
  }
  throw articleError("fetch_failed", "重定向次数过多", 502);
}

async function readCapped(res) {
  if (!res.body?.getReader) {
    const t = await res.text();
    if (t.length > MAX_BYTES) throw articleError("too_large", "文章页过大", 502);
    return t;
  }
  const reader = res.body.getReader();
  const chunks = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) { await reader.cancel().catch(() => {}); throw articleError("too_large", "文章页过大", 502); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// ---- 解析 ----
const BLOCKED = [
  [/环境异常|完成验证后即可继续|请在微信客户端打开|操作频繁|访问过于频繁/, "verify_required", "被微信环境验证拦下（需在微信客户端打开），不绕过"],
  [/该内容已被发布者删除|此内容已被删除|该文章已被删除/, "deleted", "文章已被发布者删除"],
  [/此内容因违规无法查看|涉嫌违规|已被屏蔽/, "blocked", "文章因违规无法查看"],
  [/付费阅读|付费后可|购买后阅读/, "paywalled", "付费文章，不绕付费墙"],
  [/参数错误|链接已过期|页面不存在/, "not_found", "链接无效或已过期"],
];

export function parseArticleHtml(html, url) {
  const contentHtml = extractContentHtml(html);
  if (!contentHtml) {
    for (const [re, code, msg] of BLOCKED) if (re.test(html)) throw articleError(code, msg, 502);
    throw articleError("parse_failed", "未找到正文（页面结构变化或被验证页拦截）", 502);
  }
  const title = cleanText(
    pickVar(html, "msg_title") || metaContent(html, "og:title") ||
    innerTextById(html, "activity-name") || tagText(html, "title"),
  );
  const account = cleanText(
    pickVar(html, "nickname") || innerTextById(html, "js_name") || metaContent(html, "og:article:author"),
  );
  const author = cleanText(
    pickVar(html, "author") || innerTextById(html, "js_author_name") || metaContent(html, "author"),
  );
  const publishedAt = parsePublishTime(html);
  const images = extractImages(contentHtml);
  const markdown = htmlToMarkdown(contentHtml);
  const text = markdownToText(markdown);
  if (!text && !images.length) throw articleError("parse_failed", "正文为空（可能为视频/图片消息或被拦截）", 502);
  return {
    kind: "official_article",
    url,
    title: title || null,
    account: account || null,
    author: author || null,
    publishedAt,
    publishedAtIso: publishedAt ? new Date(publishedAt * 1000).toISOString() : null,
    description: cleanText(metaContent(html, "og:description") || pickVar(html, "msg_desc")) || null,
    cover: metaContent(html, "og:image") || pickVar(html, "msg_cdn_url") || null,
    images,
    text,
    markdown,
  };
}

function extractContentHtml(html) {
  // 新版页面正文在 JS 变量 content_noencode（\xNN 转义的 HTML）
  const encoded = pickVarRaw(html, "content_noencode");
  if (encoded && encoded.length > 20) return decodeJsString(encoded);
  // 经典结构 #js_content
  const m = html.match(/<div[^>]+id=["']js_content["'][^>]*>([\s\S]*?)<\/div>\s*(?:<script|<div[^>]+id=["']js_tags|<div[^>]+class=["'][^"']*rich_media_tool)/i)
    || html.match(/<div[^>]+id=["']js_content["'][^>]*>([\s\S]+)$/i);
  if (m && stripTags(m[1]).trim().length > 0) return m[1];
  return null;
}

function parsePublishTime(html) {
  const fromText = innerTextById(html, "publish_time");
  if (fromText) {
    const t = Date.parse(fromText.replace(/-/g, "/"));
    if (!Number.isNaN(t)) return Math.floor(t / 1000);
  }
  for (const name of ["publish_time", "ct", "create_time", "msg_publish_time"]) {
    const v = pickVar(html, name);
    const n = Number(v);
    if (Number.isFinite(n) && n > 1e9 && n < 4e9) return Math.floor(n);
  }
  const m = html.match(/var\s+ct\s*=\s*["']?(\d{10})/);
  return m ? Number(m[1]) : null;
}

function extractImages(contentHtml) {
  const out = [];
  for (const m of contentHtml.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = attr(tag, "data-src") || attr(tag, "src");
    if (src && /^https?:\/\//.test(src) && !out.includes(src)) out.push(decodeEntities(src));
  }
  return out;
}

// ---- HTML -> Markdown / 文本（零依赖，够用即可）----
export function htmlToMarkdown(html) {
  let s = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  s = s.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = attr(tag, "data-src") || attr(tag, "src");
    const alt = attr(tag, "alt") || "";
    return src ? `\n\n![${alt}](${decodeEntities(src)})\n\n` : "";
  });
  s = s.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_, href, inner) => `[${stripTags(inner).trim()}](${decodeEntities(href)})`);
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, inner) => `\n\n${"#".repeat(Number(n))} ${stripTags(inner).trim()}\n\n`);
  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => `\n\n> ${stripTags(inner).trim()}\n\n`);
  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `\n- ${stripTags(inner).trim()}`);
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, inner) => `**${stripTags(inner)}**`);
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, inner) => `*${stripTags(inner)}*`);
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(p|section|div|figure|figcaption|tr|ul|ol|table)>/gi, "\n\n");
  s = stripTags(s);
  return decodeEntities(s)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function markdownToText(md) {
  return md
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]*)\*\*/g, "$1")
    .replace(/\*([^*]*)\*/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function articleToMarkdown(a) {
  const meta = [a.account, a.author, a.publishedAtIso?.slice(0, 16).replace("T", " ")].filter(Boolean).join(" · ");
  return [`# ${a.title ?? "（无标题）"}`, meta, a.markdown, `原文：${a.url}`].filter(Boolean).join("\n\n");
}
export function articleToText(a) {
  const meta = [a.account, a.author, a.publishedAtIso?.slice(0, 16).replace("T", " ")].filter(Boolean).join(" · ");
  return [a.title ?? "（无标题）", meta, a.text, `原文：${a.url}`].filter(Boolean).join("\n\n");
}

// ---- 小工具 ----
function attr(tag, name) {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, "i"));
  return m ? m[1] : null;
}
function metaContent(html, prop) {
  const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop.replace(/[:]/g, "\\:")}["'][^>]*>`, "i"));
  return m ? attr(m[0], "content") : null;
}
function innerTextById(html, id) {
  const m = html.match(new RegExp(`<[^>]+id=["']${id}["'][^>]*>([\\s\\S]*?)</`, "i"));
  return m ? stripTags(m[1]) : null;
}
function tagText(html, tag) {
  const m = html.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? stripTags(m[1]) : null;
}
function pickVarRaw(html, name) {
  const m = html.match(new RegExp(`var\\s+${name}\\s*=\\s*(["'])((?:\\\\.|(?!\\1)[\\s\\S])*)\\1`));
  return m ? m[2] : null;
}
function pickVar(html, name) {
  const raw = pickVarRaw(html, name);
  if (raw != null) return decodeJsString(raw);
  const m = html.match(new RegExp(`var\\s+${name}\\s*=\\s*([0-9]+)`));
  return m ? m[1] : null;
}
function decodeJsString(s) {
  // \xNN 可能是 UTF-8 字节序列，按字节收集后统一解码，避免中文乱码
  const bytes = [];
  const enc = new TextEncoder();
  const str = String(s);
  for (let i = 0; i < str.length;) {
    const rest = str.slice(i);
    let m;
    if ((m = rest.match(/^\\x([0-9a-fA-F]{2})/))) { bytes.push(parseInt(m[1], 16)); i += 4; }
    else if ((m = rest.match(/^\\u([0-9a-fA-F]{4})/))) { bytes.push(...enc.encode(String.fromCharCode(parseInt(m[1], 16)))); i += 6; }
    else if (rest.startsWith("\\n")) { bytes.push(10); i += 2; }
    else if (rest.startsWith("\\r")) { i += 2; }
    else if (rest.startsWith("\\t")) { bytes.push(9); i += 2; }
    else if ((m = rest.match(/^\\(["'\\/])/))) { bytes.push(...enc.encode(m[1])); i += 2; }
    else { const ch = String.fromCodePoint(str.codePointAt(i)); bytes.push(...enc.encode(ch)); i += ch.length; }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
}
function stripTags(s) { return String(s).replace(/<[^>]+>/g, ""); }
function cleanText(s) { return s ? decodeEntities(stripTags(String(s))).replace(/\s+/g, " ").trim() : ""; }
// 越界/代理区实体换 U+FFFD，不抛错丢整篇文章
function safeCodePoint(n) {
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
    ? String.fromCodePoint(n)
    : "\uFFFD";
}
function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => safeCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCodePoint(parseInt(h, 16)));
}
