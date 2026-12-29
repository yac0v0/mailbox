// 统一数据模型：把各通道的原始朋友圈动态归一成同一 JSON 形态。
// 通道只负责取原始数据，归一化在这里，保证换通道接口不变。

export function normalizeMoment(raw, channel = "agent-wechat") {
  if (!raw || typeof raw !== "object") throw new TypeError("moment must be object");
  const media = (raw.media ?? []).map((m, i) => ({
    index: m.index ?? i,
    kind: m.kind === "video" ? "video" : "image",
    width: m.width ?? null,
    height: m.height ?? null,
    durationSeconds: m.durationSeconds ?? null,
    // 媒体内容走内核代理引用，不暴露上游地址
    ref: `moment://${raw.id}/media/${m.index ?? i}`,
  }));
  return {
    id: String(raw.id),
    channel,
    author: { id: raw.author ?? null, name: raw.authorName ?? null },
    createdAt: raw.createdAt ?? null,
    createdAtIso: raw.createdAt ? new Date(raw.createdAt * 1000).toISOString() : null,
    kind: raw.kind ?? (media.length ? "images" : "text"),
    text: raw.text ?? "",
    media,
    share: raw.share ? normalizeShare(raw.share) : null,
    location: raw.location
      ? { name: raw.location.name ?? null, city: raw.location.city ?? null }
      : null,
    likes: (raw.likes ?? []).map((l) => ({
      user: l.user, name: l.name ?? null, at: l.at ?? null,
    })),
    comments: (raw.comments ?? []).map((c) => ({
      id: String(c.id), user: c.user, name: c.name ?? null,
      text: c.text ?? "", at: c.at ?? null,
      replyTo: c.replyTo ? { user: c.replyTo.user ?? null, name: c.replyTo.name ?? null } : null,
    })),
    likedByMe: Boolean(raw.likedByMe),
    pinned: Boolean(raw.pinned),
    private: Boolean(raw.private),
    deleted: Boolean(raw.deleted),
  };
}

function normalizeShare(s) {
  return {
    kind: s.kind ?? "link",
    title: s.title ?? null,
    description: s.description ?? null,
    url: s.url ?? null,
  };
}

export function normalizeNotice(raw) {
  return {
    id: String(raw.id),
    kind: raw.kind,
    momentId: String(raw.momentId),
    from: { id: raw.from, name: raw.fromName ?? null },
    text: raw.text ?? "",
    at: raw.at ?? null,
    atIso: raw.at ? new Date(raw.at * 1000).toISOString() : null,
  };
}

// 给 AI 的文本摘要形态：省 token，图片只给引用
export function summarizeMoment(m) {
  const when = m.createdAtIso ? m.createdAtIso.slice(0, 16).replace("T", " ") : "未知时间";
  const who = m.author.name || m.author.id || "未知";
  const parts = [`[${when}] ${who}：${m.text || "（无文字）"}`];
  if (m.media.length) parts.push(`媒体 ${m.media.length} 个（${m.media.map((x) => x.ref).join(", ")}）`);
  if (m.share) parts.push(`分享：${m.share.title ?? m.share.kind} ${m.share.url ?? ""}`.trim());
  if (m.likes.length) parts.push(`赞：${m.likes.map((l) => l.name || l.user).join("、")}`);
  for (const c of m.comments) parts.push(`评论 ${c.name || c.user}：${c.text}`);
  return parts.join("\n");
}
