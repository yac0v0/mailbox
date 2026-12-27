# Mailbox — WeChat 모멘트 읽기 전용 커널 SDK

[简体中文](README.md) · [English](README.en.md) · [日本語](README.ja.md) · **한국어**

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-brightgreen.svg)](package.json)
[![MCP](https://img.shields.io/badge/MCP-supported-blue.svg)](#mcp-도구)
[![Read-only](https://img.shields.io/badge/read--only-by%20design-orange.svg)](#읽기-전용-경계)

Mailbox는 AI 에이전트, AI 컴패니언/롤플레이 앱, 개인 자동화를 위한 임베디드형 **WeChat 모멘트(朋友圈) 읽기 전용 커널 SDK**입니다. 커널을 임베드하면 AI가 HTTP API 또는 MCP 도구로 **모멘트 타임라인을 읽고 업데이트를 증분 동기화**할 수 있습니다. **보기만 하고 건드리지 않습니다** — 메시지 전송, 좋아요, 댓글, 게시를 하지 않습니다. 연결과 데이터 정규화는 커널이 맡고, 개발자는 프런트엔드만 작성합니다.

## 특징

| 기능 | 설명 |
|---|---|
| 읽기 전용 타임라인 | 게시물 목록·상세, 좋아요/댓글(표시만), 상호작용 알림, 키워드 검색 |
| 증분 동기화 | 새 게시물 이벤트(SSE/콜백)로 항상 최신 상태 유지 |
| 듀얼 채널 | 채널 1: QR 로그인(agent-wechat); 채널 2: 로컬 데이터베이스(Windows WeChat `sns.db` 읽기 전용); 통합 API |
| 개인정보 필터 | 친구 허용/차단 목록, 키워드, 기간 — 로컬 필터링, 데이터가 기기를 떠나지 않음 |
| 이중 인터페이스 | HTTP API + MCP 서버(stdio), 토큰 절약 텍스트 요약 |
| 기본 프런트엔드 | 데스크톱 2열 / 모바일 1열 단일 파일 UI; 패키지 교체로 외형 변경, API 불변 |
| 의존성 없음 | 순수 Node.js ≥ 18, 런타임 의존성 없음 |

## 읽기 전용 경계

쓰기 작업은 **래핑도 노출도 되지 않습니다**. 채널 1 daemon 토큰은 `read` 스코프만 부여되어 쓰기가 원천 차단되고, HTTP 계층도 쓰기에 `405`를 반환합니다. 사용자는 자기 계정으로 QR 로그인해 자기 모멘트만 읽습니다. 다중 계정 호스팅이나 데이터 집계·판매는 하지 않습니다.

## 위험 고지 (먼저 읽으세요)

모멘트를 읽는 **공식 경로는 없습니다**(공식 iLink에는 모멘트 API가 없습니다). 채널 1은 agent-wechat(MIT 오픈소스)를 통한 비공식 프로토콜로, WeChat 약관을 위반하며 계정 정지 위험이 있습니다. 읽기 전용으로 고빈도 전송 같은 주요 트리거는 제거되지만 로그인 지문 위험이 **사라지지는 않습니다**. **보조 계정부터 사용하세요. 메인 계정은 본인 책임입니다.** 채널 2는 새 기기로 로그인하지 않아 트리거 면이 가장 작지만, 로컬 DB 키를 직접 추출해야 합니다.

## 빠른 시작

```bash
git clone https://github.com/yac0v0/mailbox.git
cd mailbox

# 채널 1: QR 로그인(WeChat에 닿는 네트워크와 QR 표시용 별도 기기 필요)
npm i -g --allow-scripts=@agent-wechat/cli @agent-wechat/cli
wx daemon start
wx accounts create --alias default
wx --account default auth login --strategy qr
wx tokens create mailbox-readonly --accounts <account-id> --scopes read
export AGENT_WECHAT_TOKEN=<위 읽기 전용 토큰>

node bin/mailbox.js serve     # 기본 프런트엔드 + 읽기 전용 API: http://127.0.0.1:6180
node bin/mailbox.js status
node bin/mailbox.js list 20
node bin/mailbox.js sync
node bin/mailbox-mcp.js       # MCP 서버 (stdio)
npm test
```

채널 2(로컬 DB): `mailbox.config.json`에서 `"channel": "local-db"`를 설정하고 키를 주입하세요. [docs/channels.md](docs/channels.md) 참조.

## 듀얼 채널

| | 채널 1 `agent-wechat` | 채널 2 `local-db` |
|---|---|---|
| 연결 | 새 기기로 QR 로그인 | Windows WeChat 4.x 로컬 `sns.db` 읽기 |
| 네트워크 | WeChat 서버 연결, 이벤트 푸시 | 완전 로컬, 서버 연결 없음 |
| 데이터 범위 | 서버 동기화 타임라인 | 클라이언트가 캐시한 게시물 |
| 새 게시물 | 실시간 이벤트 | 로컬 폴링(기본 15초) |
| 위험 | 비공식 로그인 지문 | 새 로그인 없음; 로컬 키 추출 필요 |
| 전제 | WeChat에 닿는 네트워크 | WeChat 로그인된 Windows PC |

## HTTP API (읽기 전용)

| 경로 | 설명 |
|---|---|
| `GET /api/health` | 헬스 체크 |
| `GET /api/status` | 로그인/동기화 상태 |
| `GET /api/moments?limit=&before=&author=&search=` | 타임라인 페이징/검색 |
| `GET /api/moments/:id` | 게시물 상세 |
| `GET /api/notices` | 상호작용 알림 |
| `GET /api/events` | 증분 동기화(SSE) |
| `GET/PUT /api/filter` | 개인정보 필터 설정 |

## MCP 도구

`moments_list` / `moments_get` / `moments_search` / `moments_by_friend` / `moments_notices` / `moments_status` — 기본 텍스트 요약, 이미지는 `moment://` 참조.

## 개인정보 필터

`mailbox.config.json`:

```json
{ "filter": { "denyAuthors": [], "allowAuthors": [], "denyKeywords": [], "sinceDays": 30 } }
```

## 아키텍처

```
AI / 앱 ── HTTP / MCP ── Mailbox 커널(정규화 + 필터 + 동기화) ── 채널 ─┬─ agent-wechat daemon ── WeChat
                                                                        └─ 로컬 sns.db(읽기 전용 복호·파싱)
```

## 상태와 미검증 항목

- 프로토타입과 두 채널 모두 구현됨. 자동 테스트는 정규화, 개인정보 필터, HTTP 읽기 전용, MCP, 로컬 DB 복호·파싱(샘플 DB)을 커버합니다.
- **실기기 검증 대기**: 채널 1 로그인 후 읽기 깊이/동기화 지연/세션 유지(보조 계정 QR 로그인 필요); 채널 2 실제 Windows WeChat `sns.db` 보정과 키 추출.
- 미디어는 참조만 제공하며 프록시 이미지 가져오기는 하지 않습니다.

## 라이선스

[MIT](LICENSE)
