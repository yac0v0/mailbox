// 本地 HTTP 服务的 Host/Origin 校验（防 DNS rebinding 与跨站 CSRF）。
// 服务只绑回环还不够：恶意网站可把域名解析到 127.0.0.1（Host 变成
// 攻击者域名）或直接跨站 POST 到 127.0.0.1（Origin 是攻击者站点，
// 如触发扫码登录、改隐私过滤配置）。故：
// - Host 头必须是回环主机名（127.0.0.1 / localhost / ::1，任意端口），
//   或调用方显式 allowedHosts 里的主机名；缺失/非法一律拒绝。
// - Origin 头若存在，必须是 http(s)://回环主机（或 allowedHosts）；
//   非浏览器客户端不带 Origin，不受影响。
// - Sec-Fetch-Site: cross-site 直接拒绝（浏览器跨站请求标记）。

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

// 从 Host 头提取主机名（去端口、去 IPv6 括号、小写）；非法返回 null
export function hostNameOf(hostHeader) {
  if (typeof hostHeader !== "string") return null;
  const h = hostHeader.trim().toLowerCase();
  if (!h || /[\s/@]/.test(h)) return null;
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    if (end < 0) return null;
    const rest = h.slice(end + 1);
    if (rest && !/^:\d+$/.test(rest)) return null;
    return h.slice(1, end);
  }
  const m = h.match(/^([^:]+)(?::(\d+))?$/);
  if (!m) return null;
  return m[1];
}

function originAllowed(origin, allowed) {
  let u;
  try { u = new URL(origin); } catch { return false; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const name = u.hostname.toLowerCase();
  return LOOPBACK.has(name) || allowed.has(name);
}

// 返回 true 放行；false 拒绝（调用方回 403）
export function requestAllowed(req, { allowedHosts = [] } = {}) {
  const allowed = new Set(allowedHosts.map((h) => String(h).toLowerCase()));
  const host = hostNameOf(req.headers?.host);
  if (!host || (!LOOPBACK.has(host) && !allowed.has(host))) return false;
  const origin = req.headers?.origin;
  if (origin !== undefined && !originAllowed(origin, allowed)) return false;
  if (req.headers?.["sec-fetch-site"] === "cross-site") return false;
  return true;
}
