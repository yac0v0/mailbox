// 内核层：通道抽象 + 归一化 + 隐私过滤 + 增量同步。
// 新通道（本地数据库等）只需实现 listMoments/getMoment/listNotices/status/events 同名接口。
import { normalizeMoment, normalizeNotice, summarizeMoment } from "./model.js";
import { applyFilter, applyNoticeFilter } from "./filter.js";
import { fetchArticle, articleToMarkdown, articleToText } from "./article.js";

export class MailboxKernel {
  constructor({ channel, filter = {}, articleFetcher = fetchArticle }) {
    this.channel = channel;
    this.filter = filter;
    this.articleFetcher = articleFetcher;
    this.seen = new Set();
  }

  // 释放通道资源（local-db 通道借此删除临时明文库）
  close() { this.channel.close?.(); }

  async list({ limit = 20, before, author, search, format = "json" } = {}) {
    const page = await this.channel.listMoments({ limit, before, author, search });
    let items = page.items.map((r) => normalizeMoment(r, this.channel.name));
    items = applyFilter(items, this.filter);
    items.forEach((m) => this.seen.add(m.id));
    return {
      items: format === "text" ? items.map(summarizeMoment) : items,
      next: page.next,
    };
  }

  async get(id, { format = "json" } = {}) {
    const raw = normalizeMoment(await this.channel.getMoment(id), this.channel.name);
    const [m] = applyFilter([raw], this.filter);
    if (!m) {
      const e = new Error("moment not found or filtered by privacy settings");
      e.status = 404; e.code = "filtered";
      throw e;
    }
    return format === "text" ? summarizeMoment(m) : m;
  }

  async search(keyword, { limit = 20 } = {}) {
    return this.list({ limit, search: keyword });
  }

  async byFriend(author, { limit = 20, before } = {}) {
    return this.list({ limit, before, author });
  }

  async notices({ limit = 20, before, unread } = {}) {
    const page = await this.channel.listNotices({ limit, before, unread });
    return { items: applyNoticeFilter(page.items.map(normalizeNotice), this.filter), next: page.next };
  }

  // 公众号文章只读阅读：公开页面解析，不点赞/评论/关注，不绕验证与付费墙。
  // 隐私过滤：denyAuthors 命中公众号名/作者、denyKeywords 命中标题/正文时拒绝返回。
  async readArticle(url, { format = "json" } = {}) {
    const a = await this.articleFetcher(url);
    const deny = new Set(this.filter.denyAuthors ?? []);
    const keywords = this.filter.denyKeywords ?? [];
    if (deny.has(a.account) || deny.has(a.author) ||
        keywords.some((k) => (a.title ?? "").includes(k) || a.text.includes(k))) {
      const e = new Error("article filtered by privacy settings");
      e.status = 404; e.code = "filtered";
      throw e;
    }
    if (format === "markdown") return articleToMarkdown(a);
    if (format === "text") return articleToText(a);
    return a;
  }

  async status() {
    const [daemonUp, st] = await Promise.all([
      this.channel.health().catch(() => false),
      this.channel.status().catch((e) => ({ error: e.message, code: e.code ?? null })),
    ]);
    return { daemonUp, channel: this.channel.name, moments: st };
  }

  // 增量同步：新动态事件到达后拉第一页，去重后回调新动态
  async sync(onNew, signal) {
    for await (const ev of this.channel.events(signal)) {
      const type = ev.type ?? ev.kind;
      if (type === "moment_feed.updated" || type === "moment.published") {
        const { items } = await this.list({ limit: 20 });
        const fresh = items.filter((m) => !this.seen.has(m.id) || m.id === String(ev.data?.latestMomentId ?? ev.data?.momentId ?? ""));
        // list 已把本页记入 seen，这里以事件指向的动态为准回调
        const target = items.find((m) => m.id === String(ev.data?.latestMomentId ?? ev.data?.momentId ?? ""));
        if (target) onNew(target, ev);
        else if (fresh.length) fresh.forEach((m) => onNew(m, ev));
      } else if (type?.startsWith("moment_notice")) {
        onNew(null, ev);
      }
    }
  }
}

// 兼容旧名
export { MailboxKernel as MomentsKernel };
