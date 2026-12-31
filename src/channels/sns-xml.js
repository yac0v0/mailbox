// SnsTimeLine.content 解析：SnsDataItem/TimelineObject XML -> 通道原始动态形态
// （与 agent-wechat 通道同形，内核 model.normalizeMoment 直接吃）。
// content 依微信版本可能是明文 XML / hex / base64 / zstd 压缩字节，四种都识别。
// XML 是不可信输入：拒 DOCTYPE/ENTITY（XXE），老动态脏 XML（裸 & 等）做最小修复。
import { zstdDecompressSync } from "node:zlib";

export function decodeContent(content) {
  if (content == null) return "";
  let buf = content instanceof Uint8Array ? Buffer.from(content) : null;
  let text = buf ? null : String(content);
  if (buf) {
    if (buf.length >= 4 && buf[0] === 0x28 && buf[1] === 0xb5 && buf[2] === 0x2f && buf[3] === 0xfd) {
      return zstdDecompressSync(buf).toString("utf8");
    }
    text = buf.toString("utf8");
  }
  const trimmed = text.trim();
  if (trimmed.startsWith("<")) return text;
  if (/^[0-9a-fA-F\s]+$/.test(trimmed) && trimmed.replace(/\s/g, "").length % 2 === 0) {
    const decoded = Buffer.from(trimmed.replace(/\s/g, ""), "hex").toString("utf8");
    if (decoded.trimStart().startsWith("<")) return decoded;
  }
  if (/^[A-Za-z0-9+/=\s]+$/.test(trimmed)) {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8");
    if (decoded.trimStart().startsWith("<")) return decoded;
  }
  return text;
}

// ---- 极小 XML 解析（元素/属性/CDATA/实体），够 TimelineObject 用，零依赖 ----
// 越界/代理区/空码点实体（如 &#x110000;）换成 U+FFFD，绝不抛错丢整条动态
function safeCodePoint(n) {
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
    ? String.fromCodePoint(n)
    : "\uFFFD";
}
function unescapeXml(s) {
  return s
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, "&");
}

export function parseXml(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("拒绝含 DOCTYPE/ENTITY 的朋友圈 XML");
  // 脏 XML 修复：CDATA 外的裸 & 转义
  const repaired = xml.split(/(<!\[CDATA\[[\s\S]*?\]\]>)/g)
    .map((part, i) => (i % 2 ? part : part.replace(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;")))
    .join("");
  const root = { tag: "#root", attrs: {}, children: [], text: "" };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([A-Za-z0-9_.-]+)((?:\s+[A-Za-z0-9_.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(repaired))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) { top.text += m[1]; continue; }
    if (m[6] !== undefined) { top.text += unescapeXml(m[6]); continue; }
    if (m[3] === undefined) continue;
    const [, , closing, tag, attrStr, selfClose] = m;
    if (closing) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === tag) { stack.length = i; break; }
      }
      continue;
    }
    const node = { tag, attrs: {}, children: [], text: "" };
    for (const a of (attrStr ?? "").matchAll(/([A-Za-z0-9_.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) {
      node.attrs[a[1]] = unescapeXml(a[2] ?? a[3] ?? "");
    }
    top.children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root.children[0] ?? root;
}

const child = (node, tag) => node?.children.find((c) => c.tag === tag) ?? null;
const children = (node, tag) => node?.children.filter((c) => c.tag === tag) ?? [];
const textOf = (node, tag) => {
  const n = child(node, tag);
  return n ? n.text.trim() : null;
};
const intOrNull = (v) => {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) ? n : null;
};

function parseMedia(mediaNode, index) {
  const urlNode = child(mediaNode, "url");
  const thumbNode = child(mediaNode, "thumb");
  const type = textOf(mediaNode, "type");
  const videoDuration = intOrNull(textOf(mediaNode, "videoDuration"));
  const isVideo = type === "6" || videoDuration != null || Boolean(textOf(mediaNode, "videomd5"));
  return {
    index,
    kind: isVideo ? "video" : "image",
    width: intOrNull(textOf(mediaNode, "width") ?? urlNode?.attrs.width),
    height: intOrNull(textOf(mediaNode, "height") ?? urlNode?.attrs.height),
    durationSeconds: videoDuration,
    // 原始引用保留在通道层；内核 model 只暴露 moment:// 引用，不外泄上游地址
    url: urlNode?.text.trim() || null,
    thumbUrl: thumbNode?.text.trim() || null,
    md5: textOf(mediaNode, "url_md5") ?? textOf(mediaNode, "md5"),
  };
}

function parseInteractions(timeline) {
  const likes = [];
  const comments = [];
  for (const like of children(child(timeline, "likeList"), "like")) {
    likes.push({
      user: textOf(like, "username"),
      name: textOf(like, "nickname"),
      at: intOrNull(textOf(like, "createTime")),
    });
  }
  for (const c of children(child(timeline, "commentList"), "comment")) {
    const refUser = textOf(c, "refUsername");
    comments.push({
      id: textOf(c, "commentId") ?? textOf(c, "id") ?? "",
      user: textOf(c, "username"),
      name: textOf(c, "nickname"),
      text: textOf(c, "content") ?? "",
      at: intOrNull(textOf(c, "createTime")),
      replyTo: refUser ? { user: refUser, name: textOf(c, "refNickname") } : null,
    });
  }
  return { likes, comments };
}

// row: { tid, user_name } 数据库行；返回与第一通道同形的原始动态
export function parseTimelineContent(content, row = {}) {
  const xml = decodeContent(content);
  const root = parseXml(xml);
  const timeline = root.tag === "TimelineObject" ? root : child(root, "TimelineObject") ?? root;
  const contentObject = child(timeline, "ContentObject");
  const contentType = intOrNull(textOf(contentObject, "type"));
  const media = children(child(contentObject, "mediaList"), "media").map(parseMedia);
  const locNode = child(timeline, "location");
  const nickname = textOf(child(timeline, "LocalExtraInfo"), "nickname");
  const { likes, comments } = parseInteractions(timeline);

  let kind = "text";
  let share = null;
  if (contentType === 6 || media.some((x) => x.kind === "video")) kind = "video";
  else if (media.length) kind = "images";
  if ([3, 5, 28, 42].includes(contentType)) {
    kind = "link";
    share = {
      kind: contentType === 28 ? "channels" : contentType === 3 ? "article" : "link",
      title: textOf(contentObject, "title"),
      description: textOf(contentObject, "description"),
      url: textOf(contentObject, "contentUrl"),
    };
  }

  return {
    id: textOf(timeline, "id") ?? String(row.tid ?? ""),
    tid: row.tid != null ? String(row.tid) : null,
    author: textOf(timeline, "username") ?? row.user_name ?? null,
    authorName: nickname,
    createdAt: intOrNull(textOf(timeline, "createTime")),
    kind,
    contentType,
    text: textOf(timeline, "contentDesc") ?? "",
    media,
    share,
    location: locNode
      ? {
          name: locNode.attrs.poiName ?? textOf(locNode, "poiName"),
          city: locNode.attrs.city ?? textOf(locNode, "city"),
          latitude: intOrNull(locNode.attrs.latitude),
          longitude: intOrNull(locNode.attrs.longitude),
        }
      : null,
    likes,
    comments,
    likedByMe: false,
    pinned: textOf(timeline, "isPinned") === "1" || textOf(timeline, "pinned") === "1",
    deleted: false,
    private: textOf(timeline, "private") === "1",
  };
}
