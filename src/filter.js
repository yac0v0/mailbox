// 本地隐私过滤：数据不出本机，过滤在内核层完成。
// 配置示例：{ allowAuthors: ["wxid_a"], denyAuthors: [], denyKeywords: ["广告"], sinceDays: 30 }
export function makeFilter(cfg = {}) {
  const allow = new Set(cfg.allowAuthors ?? []);
  const deny = new Set(cfg.denyAuthors ?? []);
  const keywords = cfg.denyKeywords ?? [];
  const since = cfg.sinceDays ? Date.now() / 1000 - cfg.sinceDays * 86400 : null;
  return (m) => {
    if (m.private && !cfg.includePrivate) return false;
    if (allow.size && !allow.has(m.author.id)) return false;
    if (deny.has(m.author.id)) return false;
    if (since && m.createdAt && m.createdAt < since) return false;
    if (keywords.some((k) => m.text.includes(k))) return false;
    return true;
  };
}
export function applyFilter(moments, cfg) {
  const f = makeFilter(cfg);
  return moments.filter(f).map((m) => sanitizeEmbedded(m, cfg));
}

// 内嵌过滤：公开动态里黑名单好友的点赞/评论、命中关键词的评论、
// 以及回复黑名单好友时暴露的对方身份，一并剔除，避免绕过作者过滤。
export function sanitizeEmbedded(m, cfg = {}) {
  const deny = new Set(cfg.denyAuthors ?? []);
  const keywords = cfg.denyKeywords ?? [];
  const since = cfg.sinceDays ? Date.now() / 1000 - cfg.sinceDays * 86400 : null;
  if (!deny.size && !keywords.length && !since) return m;
  const fresh = (at) => !since || !at || at >= since;
  return {
    ...m,
    likes: (m.likes ?? []).filter((l) => !deny.has(l.user) && fresh(l.at)),
    comments: (m.comments ?? [])
      .filter((c) => !deny.has(c.user) && fresh(c.at))
      .filter((c) => !keywords.some((k) => (c.text ?? "").includes(k)))
      .map((c) =>
        c.replyTo && deny.has(c.replyTo.user) ? { ...c, replyTo: null } : c,
      ),
  };
}

export function applyNoticeFilter(notices, cfg = {}) {
  const allow = new Set(cfg.allowAuthors ?? []);
  const deny = new Set(cfg.denyAuthors ?? []);
  const keywords = cfg.denyKeywords ?? [];
  const since = cfg.sinceDays ? Date.now() / 1000 - cfg.sinceDays * 86400 : null;
  return notices.filter((n) => {
    const id = n.from?.id;
    if (allow.size && !allow.has(id)) return false;
    if (deny.has(id)) return false;
    if (since && n.at && n.at < since) return false;
    if (keywords.some((k) => (n.text ?? "").includes(k))) return false;
    return true;
  });
}
