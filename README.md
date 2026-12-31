# Mailbox — 朋友圈只读内核 SDK

**简体中文** · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-brightgreen.svg)](package.json)
[![MCP](https://img.shields.io/badge/MCP-supported-blue.svg)](#mcp-工具)
[![Read-only](https://img.shields.io/badge/read--only-by%20design-orange.svg)](#只读边界)

Mailbox 是一个可嵌入的 **微信朋友圈（WeChat Moments）只读内核 SDK**，面向 AI agent、AI 陪伴 / 酒馆类应用和个人自动化工具：开发者嵌入内核，AI 就能**读取朋友圈时间线并增量同步更新**，通过 HTTP API 或 MCP 工具调用——**只看不碰**，不发消息、不点赞、不评论、不发圈。内核管接入与数据归一化，开发者只写自己的前端。

## 特性

| 能力 | 说明 |
|---|---|
| 只读时间线 | 动态列表、单条详情、点赞 / 评论只读展示、互动通知、关键词搜索 |
| 增量同步 | 新动态事件推送（SSE / 回调），AI 随时看到最新 |
| 双通道兼容层 | 通道一扫码登录（agent-wechat）；通道二本地数据库（Windows 微信 `sns.db` 只读）；统一 API，开发者选一 |
| 隐私过滤 | 好友白 / 黑名单、关键词、时间范围，本地过滤，数据不出本机 |
| 双出接口 | HTTP API + MCP server（stdio），文本摘要输出省 token |
| 默认前端包 | 桌面双栏 / 移动单栏单文件前端，换包换样子，接口不变 |
| 零依赖 | 纯 Node.js ≥18，无运行时依赖 |

## 只读边界

写接口**不封装、不暴露**：通道一的 daemon token 只给 `read` scope，写能力在源头被拒绝；HTTP 层写操作返回 `405`。用户扫码登录自己的账号，只读自己号的朋友圈；不托管多号、不聚合出售数据。

## 风险明示（先读）

读朋友圈**没有官方路线**（官方 iLink 没有朋友圈接口）。通道一基于 agent-wechat（MIT 开源）的非官方协议接入，违反微信用户协议，存在封号风险。只读砍掉高频发送等主要行为触发，**降低风险但不消除**登录指纹风险。**小号先行，主号自担。** 通道二不登录新设备、触发面最小，但需自行提取本地库密钥。

## 快速开始

```bash
git clone https://github.com/yac0v0/mailbox.git
cd mailbox

# 通道一：扫码登录（需国内网络环境与另一台设备显示二维码）
npm i -g --allow-scripts=@agent-wechat/cli @agent-wechat/cli
wx daemon start
wx accounts create --alias default
wx --account default auth login --strategy qr
wx tokens create mailbox-readonly --accounts <account-id> --scopes read
export AGENT_WECHAT_TOKEN=<上一步的只读 token>

node bin/mailbox.js serve     # 默认前端 + 只读 API: http://127.0.0.1:6180
node bin/mailbox.js status    # CLI 状态
node bin/mailbox.js list 20   # CLI 时间线
node bin/mailbox.js sync      # 增量同步监听
node bin/mailbox.js article <mp.weixin.qq.com 文章链接>  # 只读阅读公众号文章（Markdown）
node bin/mailbox-mcp.js       # MCP server (stdio)
npm test                      # 测试
```

通道二（本地数据库）：在 `mailbox.config.json` 设置 `"channel": "local-db"` 并注入密钥，见 [docs/channels.md](docs/channels.md)。

## 双通道

| | 通道一 `agent-wechat` | 通道二 `local-db` |
|---|---|---|
| 接入 | 用户扫码登录新设备 | 读 Windows 微信 4.x 本地 `sns.db` |
| 网络 | 连微信服务器，事件推送 | 纯本地，不连服务器 |
| 数据范围 | 服务器同步的时间线 | 客户端已缓存落库的动态 |
| 新动态 | 事件实时 | 轮询本地库（默认 15 秒） |
| 风险 | 非官方登录指纹 | 不登录新设备；需提取本地库密钥 |
| 前提 | 国内网络环境 | 一台登录微信的 Windows 电脑 |

## HTTP API（只读）

| 路径 | 说明 |
|---|---|
| `GET /api/health` | 健康检查 |
| `GET /api/status` | 登录 / 同步状态 |
| `GET /api/moments?limit=&before=&author=&search=` | 时间线分页 / 搜索 |
| `GET /api/moments/:id` | 单条详情 |
| `GET /api/notices` | 互动通知 |
| `GET /api/article?url=&format=json\|text\|markdown` | 只读阅读公众号文章（标题/公众号/作者/发布时间/正文/图片） |
| `GET /api/events` | 增量同步 SSE |
| `GET/PUT /api/filter` | 隐私过滤配置 |

## MCP 工具

`moments_list` / `moments_get` / `moments_search` / `moments_by_friend` / `moments_notices` / `moments_status` / `read_official_article`，默认文本摘要，图片给 `moment://` 引用。

`read_official_article` 输入 `mp.weixin.qq.com` 文章链接，返回标题、公众号名、作者、发布时间、正文（干净文本/Markdown）与图片链接。只抓公开页面：不带登录态、不点赞/评论/关注、不绕环境验证与付费墙，被拦时明说错误码（`verify_required` / `deleted` / `paywalled` 等）。隐私过滤同样生效：`denyAuthors` 命中公众号名/作者、`denyKeywords` 命中标题/正文时拒绝返回。

## 隐私过滤

`mailbox.config.json`：

```json
{ "filter": { "denyAuthors": [], "allowAuthors": [], "denyKeywords": [], "sinceDays": 30 } }
```

过滤在内核层对所有入口生效（list / get / search / notices / 同步）：黑名单好友的动态整条不返回；其在别人公开动态里的点赞、评论、以及被回复时暴露的身份也一并剔除，命中关键词的评论同样不返回。私密动态默认不返回（`includePrivate: true` 才放行）。

## 架构

```
AI / 应用 ── HTTP / MCP ── Mailbox 内核（归一化 + 过滤 + 同步）── 通道层 ─┬─ agent-wechat daemon ── 微信
                                                                          └─ 本地 sns.db（只读解密解析）
```

## 状态与未验证项

- 原型与双通道已实现，自动化测试覆盖模型归一化、隐私过滤、HTTP 只读、MCP、本地库解密解析全链路（样例库）。
- **待实测**：通道一登录后真实朋友圈读取深度 / 同步延迟 / 会话保持（需小号扫码）；通道二真实 Windows 微信 `sns.db` 校准与密钥提取。
- 媒体只给引用，未做代理取图。

## 许可证

[MIT](LICENSE)
