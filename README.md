# Mail Hub MCP

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/noaul/Mail-Hub-MCP)

在 Cloudflare Workers 上为自建域名邮箱（[Cloud Mail](https://github.com/maillab/cloud-mail)）和第三方聚合邮箱（[DaMail](https://github.com/gopkg-dev/damail)）提供统一的远程 MCP 网关、管理台与 REST API。管理员可以按客户端精细分配邮箱范围与操作权限；需要脚本自动建箱或提取验证码时，可单独签发隔离的 REST API 密钥。

> **一键部署前提**：需先在同一 Cloudflare 账号内部署带 `MailMcpBridge` 入口与 `/mcp-connect` 交接页的 `cloud-mail` Worker（参见 [`noaul/cloud-mail`](https://github.com/noaul/cloud-mail)）。第三方邮箱聚合（DaMail）与发信中继均为**可选组件**，不配置也可直接部署运行。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/mail-hub-dark.png">
  <img src="docs/mail-hub-light.png" alt="使用示例数据的 Mail Hub 管理台，显示服务地址、草稿、调用统计和配额">
</picture>

## 对接的上游项目与组件

本项目本身不是独立的邮件服务器，而是运行在 Cloudflare Workers 上的统一 MCP 聚合与权限网关，面向以下开源自托管邮箱项目及自建发信组件提供统一接入：

| 项目 / 组件 | 定位与覆盖范围 | 接入方式 | 提供的能力与边界 |
| --- | --- | --- | --- |
| **[Cloud Mail](https://github.com/maillab/cloud-mail)** (`maillab/cloud-mail`，配套扩展见 [`noaul/cloud-mail`](https://github.com/noaul/cloud-mail)) | 基于 Cloudflare Workers、Email Routing、D1/KV/R2 的自建域名邮箱平台 | 通过 Cloudflare Service Binding (`MAIL` → `MailMcpBridge`) 进行 Worker 间 RPC 调用，复用 `/mcp-connect` 主账号登录交接页，无需直连其数据库 | 提供 11 个自建邮箱 MCP 工具及 `/api/v1` REST API，覆盖建箱、分组、收信、附件、草稿、直接发信、软删除与验证码提取 |
| **自建发信服务（Node.js Relay + [Stalwart](https://github.com/stalwartlabs/stalwart)）** | 面向自建域名邮箱的独立纯出站发信服务（HTTPS 中继 + DKIM 签名 + 纯发信 Stalwart MTA） | 由 `cloud-mail` 按发件域名通过 Worker Secret `OUTBOUND_RELAY` 以 HTTPS `POST /v1/send`（禁用重定向，发布前以 `POST /v1/check` 体检）调用 | 仅监听本机回环与容器共享回环提交，关闭公网入站邮件端口，仅通过出站 25 端口配合 SPF / DKIM / DMARC / PTR 直发；失败时不切换其他通道重发 |
| **[DaMail](https://github.com/gopkg-dev/damail)** (`gopkg-dev/damail`) | 自托管多邮箱聚合中心，通过 IMAP IDLE / SMTP、Microsoft Graph 同步主流第三方邮箱 | 通过受限 HTTPS API（`/api/v1/*`，校验证书主机并禁用重定向）同时对接**国内**（`cn`，如 QQ / Foxmail / 163）与**海外**（`global`，如 Gmail / Outlook）两套独立实例 | 按客户端显式授权动态暴露 `external_*` 工具，支持查信、附件、标记及草稿；不提供直接发信或删除，草稿提交后在 DaMail 网页人工审批 |

## 系统架构

```mermaid
flowchart TB
  subgraph Clients["调用方"]
    AI["AI 客户端<br/>ChatGPT · Gemini · Codex · Claude 等"]
    Script["自动化脚本 / 应用"]
    Browser["管理员浏览器"]
  end

  subgraph Gateway["Mail Hub MCP 网关（单一 Cloudflare Worker）"]
    direction TB
    Entry["入口与鉴权<br/>/mcp (OAuth 2.1 / Bearer) · /api/v1 (API Key)<br/>/ 管理台 (内联 Vue 3) · /docs"]
    Core["权限与邮件处理层<br/>邮箱范围隔离 · 验证码遮盖与提取<br/>受限 HTML 排版与签名 · 草稿去重/乐观锁 · 配额与审计"]
    Storage["网关独立存储与定时任务<br/>D1 (策略/分组/草稿/签名/配额/审计) · KV (OAuth 状态)<br/>Workers AI (可选验证码兜底) · Cron (每日 03:15 UTC 清理)"]
    Entry --> Core
    Core --> Storage
  end

  subgraph SelfHosted["自建域名邮箱 · Cloud Mail (maillab/cloud-mail)"]
    CM["cloud-mail Worker<br/>MailMcpBridge + /mcp-connect<br/>(自有 D1 / R2 · 站内本地投递)"]
    Inbound["收信：Cloudflare Email Routing<br/>主域名全收 / 子域名精确规则"]
    FallbackOut["其他发信：Cloudflare Email / Resend<br/>(未走中继的域名)"]
    Inbound --> CM
    CM --> FallbackOut
  end

  subgraph SelfOutbound["自建发信服务 · Node.js Relay + Stalwart"]
    Proxy["TLS 反向代理<br/>smtp.example.org (/v1/send · /v1/check)"]
    Relay["Node.js 发信中继<br/>令牌与发信域名校验 · DKIM 签名"]
    MTA["Stalwart Mail Server (仅发信 MTA)<br/>共享回环提交 · 出站 25 端口直发<br/>(SPF / DKIM / DMARC / PTR)"]
    Proxy --> Relay --> MTA
  end

  subgraph External["第三方聚合邮箱 · DaMail (gopkg-dev/damail)"]
    DMCN["国内 DaMail 实例<br/>damail.example.org (cn:*)"]
    DMGL["海外 DaMail 实例<br/>dmails.example.org (global:*)"]
    ExtCN["QQ / Foxmail / 163<br/>(IMAP / SMTP)"]
    ExtGL["Gmail / Outlook 等<br/>(IMAP / SMTP / Graph)"]
    DMCN <--> ExtCN
    DMGL <--> ExtGL
  end

  AI -->|"Streamable HTTP /mcp"| Entry
  Script -->|"REST /api/v1"| Entry
  Browser -->|"管理台 /api/*"| Entry
  Browser -.->|"主账号登录交接 /mcp-connect"| CM

  Core -->|"Service Binding: MAIL"| CM
  CM -->|"HTTPS POST /v1/send (OUTBOUND_RELAY)"| Proxy
  Core -->|"HTTPS /api/v1/* (DAMAIL_CN_KEY)"| DMCN
  Core -->|"HTTPS /api/v1/* (DAMAIL_GLOBAL_KEY)"| DMGL
```

### 收发邮件与自建邮箱链路

- **自建域名邮箱管理**：管理员、获授权的 MCP 客户端或 REST 密钥均可在 `cloud-mail` 可用域名下创建新地址（指定前缀或按字符规则生成）、改名、分组与受控软删除。网关在自有 D1 中维护托管标记、创建来源、分组及近 30 天调用记录，按客户端策略隔离可见邮箱，并拒绝恢复已删除的旧地址。
- **自建邮箱收信**：公网邮件经 **Cloudflare Email Routing**（主域名全收或子域名精确收件规则）路由到 `cloud-mail` Worker 解析入库（正文存 D1、附件存 R2）。MCP 客户端调用 `email_search` / `email_read` / `email_attachment` 时，网关校验范围并对主题、正文和附件名自动遮盖常见验证码；脚本可使用仅含 `code` 权限的 REST API（`GET /api/v1/inboxes/{id}/code`）提取近期验证码，默认走本地规则，按需调用 Workers AI 兜底。
- **自建邮箱发信（含自建发信中继）**：`email_compose`、草稿 `submit`、管理台发件及 REST `POST /api/v1/messages/send` 均先在网关完成 `parse5` 白名单受限 HTML 重建、排版模板与独立邮箱签名渲染、每日配额扣减及 5 分钟原子去重，再经 `MAIL` Service Binding 交给 `cloud-mail`：
  - **站内投递**：收件人全部为站内地址时直接在 `cloud-mail` 本地投递，不经外部中继。
  - **自建发信服务**：发往站外且发件域名命中 `OUTBOUND_RELAY` 时，`cloud-mail` 将正文（保留富文本 HTML 与纯文本备用版本）及附件通过 HTTPS `POST /v1/send`（严格禁用重定向）提交到自建发信服务；反向代理终止 TLS 后转交只监听本机回环的 Node.js 中继校验令牌、域名与发件地址并签署 DKIM，再通过容器共享回环接口提交给纯出站 **Stalwart Mail Server** 实例，由 Stalwart 队列经出站 25 端口配合 SPF / DKIM / DMARC 与 rDNS PTR 直发公网。
  - **回退与幂等保护**：未配置中继的域名继续使用 Cloudflare Email 或 Resend；中继或出站异常时不自动切换通道重发，草稿更新与提交受 `revision` 乐观锁保护，结果未明时记为 `unknown` 防止重复投递。
- **第三方邮箱收信与审批发信**：国内与海外两套 **DaMail** 实例分别通过 IMAP IDLE / Microsoft Graph 与上游邮箱服务商同步邮件并执行实际发信。网关按 `cn:<id>` / `global:<id>` 命名空间聚合账号，单台离线不影响另一台；读信同样遮盖验证码并限制正文长度与附件大小；写信仅开放 `external_email_draft`，网关完成富文本排版渲染与客户端隔离去重后写入对应 DaMail，提交后进入 DaMail 网页审批队列，人工确认后才由 DaMail 发出。

### 网关核心模块

- **入口与协议层**（`src/index.ts`、`src/oauth.ts`、`src/admin.ts`、`src/rest.ts`）：单一 Cloudflare Worker 承载 Streamable HTTP MCP、OAuth 2.1 动态注册与 PKCE S256、REST API，以及构建时内联打包的 Vue 3 管理台（`web/`）和 `/docs` 文档页。
- **邮箱适配与安全层**（`src/mail.ts`、`src/damail.ts`、`src/external-grants.ts`、`src/mail-body.ts`、`src/codes.ts`、`src/keys.ts`、`src/store.ts`）：封装自建邮箱与双 DaMail 工具集、策略与外部授权校验、受限 HTML 清洗与排版、验证码识别遮盖、密钥限流及 D1 持久化存储。

## 接入已有实例

以下地址使用保留域名。请从自己管理台的「接入说明」复制实际地址。

| 入口 | 路径 | 用途 |
| --- | --- | --- |
| 管理台 | `/#/clients` | 新建客户端、调整授权、吊销令牌 |
| MCP | `/mcp` | Streamable HTTP，支持 OAuth 和独立 Bearer 令牌 |
| REST | `/api/v1` | 每个应用独立密钥，只能访问该密钥创建的邮箱 |
| 接口文档 | `/docs` | 请求参数及 curl、Python 和 Node.js 示例 |

### 用 OAuth 连接

1. 在支持远程 MCP 的客户端添加 `https://mails.example.org/mcp`，选择 OAuth。客户端通过自动发现和 PKCE S256 完成登录。
2. 用主邮箱账号登录，核对回调主机。第一次接入建议只选「查询和阅读邮件」，再选「仅指定范围」。
3. 勾选邮箱、分组或前缀，核对命中数量。第三方邮箱需单独选择账号和权限。确认后用 `inbox_list` 检查可见邮箱。
4. 如需缩小已有授权，请在「客户端授权」中编辑或吊销旧授权。重新连接会新增一条授权，旧令牌仍按原有范围生效。

不支持 OAuth 的客户端可在管理台新建 Bearer 令牌。每个应用单独签发，令牌只显示一次，保存到客户端密钥存储中。

### 如何限定邮箱范围

| 模式 | 可访问的自建邮箱 |
| --- | --- |
| 仅指定范围 `selected` | 勾选的邮箱、分组或前缀命中的邮箱，以及该客户端之后新建的地址 |
| 托管邮箱与额外规则 `managed` | **所有托管邮箱**，包括其他客户端创建的托管地址，再加上明确选择的范围 |
| 全部自建邮箱 `all` | 所有自建地址，包括主账号和 REST API 创建的地址 |

多项条件取并集。例如，选中「项目组」和前缀 `team`，可访问该组所有非主邮箱，也可访问其他组的 `team01@example.org` 和 `TEAM@example.net`。前缀匹配 `@` 前的开头，忽略大小写，跨域名生效。分组和前缀会随新增地址或分组调整动态变化，也可能匹配 API 创建的邮箱。只想开放固定地址时，选择「仅指定范围」并逐个勾选，不授予创建权限。

分组和前缀自动排除主账号。需要主账号时应精确勾选或选择全部。只用第三方邮箱时，先清空自建权限。

## 工具与数据边界

| 权限 | 自建邮箱工具 | 行为 |
| --- | --- | --- |
| `read` | `domain_list`、`inbox_list`、`email_search`、`email_read` | 查看域名、邮箱、未读数与信件 |
| `create` | `inbox_create` | 指定前缀或按规则生成地址 |
| `manage` | `inbox_manage`、`email_organize` | 分组、改名、已读和星标 |
| `read` + `attachment` | `email_attachment` | 下载普通附件，单个上限 1 MiB |
| `send` | `email_draft`、`email_compose`、`email_status` | 草稿、发信及状态查询，引用原信另需读取权限，添加附件另需附件权限 |
| `delete` | `inbox_manage` | 软删除，另需全局开关和完整地址确认，主账号受保护 |

**发信会产生真实投递。** 自建邮箱的 `email_compose` 和 `email_draft` 的 `submit` 会立即发送。需要先检查排版或收件人时，先调用 `email_draft` 的 `create`，按返回的 `revision` 编辑或提交。支持纯文本、受限 HTML、排版模板和独立签名。状态为 `unknown` 时先核对已发送记录，避免重复投递。

第三方邮箱通过 [DaMail](https://github.com/gopkg-dev/damail) 接入，仅在明确授权后动态注册相应的 `external_*` 工具。第三方草稿提交后仅进入对应 DaMail 站点审批，不支持直接发信或删除邮件。

| 权限 | 第三方邮箱工具 | 行为 |
| --- | --- | --- |
| `read` | `external_inbox_list`、`external_email_search`、`external_email_read` | 查看已授权的 `cn:*` / `global:*` 账号、搜索摘要与纯文本正文（自动遮盖验证码） |
| `read` + `attachment` | `external_email_attachment` | 下载非内联附件，单个上限 2 MiB |
| `manage` | `external_email_organize` | 标记已读、未读或星标，不支持删除或移动 |
| `draft` | `external_email_draft`、`external_email_status` | 创建、修改、查询草稿及提交 DaMail 网页审批；回复/转发另需 `read`，附件另需 `attachment` |

### REST 示例

在「API 密钥」中创建密钥并安全注入环境变量。以下命令仅列出该密钥拥有的地址，新密钥返回空列表。

```bash
curl -fsS https://mails.example.org/api/v1/inboxes \
  -H "Authorization: Bearer $MAIL_API_KEY"
```

只需验证码时可单独授予验证码权限。用 `GET /inboxes/{id}/code` 查询，保存返回的 `emailId` 作为下次的 `afterId`。最多回看五分钟内最近 50 封收件。仅在密钥允许、请求指定 `ai=true` 且本地规则未命中时，才会向 Workers AI 提交最多 4000 个字符。REST 密钥、MCP 令牌和管理会话不能互换。

## 开发和验证

使用 Node.js 24 的最新补丁版本或更新版本。以下验证在本地使用 Miniflare、模拟邮箱、D1 和 KV，不会投递真实邮件。

```bash
npm ci
npm --prefix web ci
npm run check
npm test
npm run build
node scripts/verify.mjs
```

可选的 `python scripts/ui_test.py` 使用 Python Playwright 和 Chromium 检查手机与桌面布局、客户端授权及草稿操作。可通过 `MCP_TEST_BROWSER` 指定 Chromium 路径。

## 部署到 Cloudflare Workers

本项目打包为单个 Cloudflare Worker（内置 Vue 3 管理台与 `/docs`），依赖 Cloudflare Workers 原生能力（D1、KV、Workers AI、Cron 与 `MAIL` Service Binding）。

### 前置条件与可选组件

- **必须前置条件**：同一 Cloudflare 账号内需先部署 `cloud-mail` Worker，并提供 `MailMcpBridge` 命名入口和 `/mcp-connect` 登录交接页（参见 [`noaul/cloud-mail`](https://github.com/noaul/cloud-mail)）。网关通过 `MAIL` Service Binding 调用主邮箱，无需直连其数据库。
- **第三方邮箱（DaMail）完全可选**：不使用第三方邮箱聚合时，留空 `DAMAIL_CN_ORIGIN` / `DAMAIL_GLOBAL_ORIGIN` 且不配置 `DAMAIL_CN_KEY` / `DAMAIL_GLOBAL_KEY` 即可正常部署与运行；只接国内或只接海外单台同样支持。
- **发信通道完全可选**：网关本身不依赖任何发信中继、SMTP 或 Resend；仅配置 `cloud-mail` 的 Cloudflare Email Routing 收信即可作为纯建箱、收信与验证码提取平台使用（不对客户端授予 `send` 权限即可）。

### 方式一：一键部署到 Cloudflare（推荐）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/noaul/Mail-Hub-MCP)

1. 确保当前 Cloudflare 账号中已存在名为 `cloud-mail` 且暴露 `MailMcpBridge` 入口的 Worker（若 Worker 名称不同，克隆仓库后修改 `wrangler.jsonc` 中的 `services[0].service`）。
2. 点击上方 **Deploy to Cloudflare** 按钮。Cloudflare 会克隆本仓库到你的 Git 账号，按 [wrangler.jsonc](wrangler.jsonc) 自动创建 D1（`DB`）与 KV（`OAUTH_KV`），并配置 `AI`、`MAIL` Service Binding 与每日 `03:15 UTC` 定时任务。
3. 在部署配置页填写环境变量（均须为不含路径与末尾斜杠的 `https://` Origin）：
   - `GATEWAY_ORIGIN`：本网关的公网访问地址（例如自定义域名 `https://mails.example.org`，或先填 Workers 分配的 `https://<worker>.<subdomain>.workers.dev`）。
   - `MAIL_ORIGIN`：已部署 `cloud-mail` 的公网访问地址（例如 `https://mail.example.org`），用于 `/mcp-connect` 主账号登录交接。
   - `DAMAIL_CN_ORIGIN` / `DAMAIL_GLOBAL_ORIGIN`（可选）：国内/海外 DaMail 实例地址，不接入 DaMail 时保持为空即可。
4. Cloudflare Workers Builds 会自动运行 `npm run build`（自动安装 `web/` 依赖并打包 `dist/worker.mjs`）和 `npm run deploy`（按绑定名执行 `wrangler d1 migrations apply DB --remote` 并上传 Worker）。
5. **部署后建议**：
   - 为网关绑定自定义域名（并在 `GATEWAY_ORIGIN` 中保持一致），关闭 `workers.dev` 公开预览。
   - 若需接入第三方邮箱（DaMail），可直接登录管理台进入「第三方邮箱」页面，使用 **「DaMail 登录授权」**（自动签发全部账户与全部权限密钥，不保存登录密码）或 **「更换密钥」** 手动配置并随时切换，无需重新部署；也支持在 Worker **Settings → Variables and Secrets** 中设置 `DAMAIL_CN_KEY` / `DAMAIL_GLOBAL_KEY` 作为默认环境变量。

### 方式二：本地 Wrangler CLI 部署

```bash
npm ci
npm run build
# 编辑 wrangler.jsonc 中的 vars、D1/KV ID 与 services（如需要）
npm run deploy
# 可选：接入 DaMail 时按需写入密钥
npx wrangler secret put DAMAIL_CN_KEY
npx wrangler secret put DAMAIL_GLOBAL_KEY
```

### 方式三：受控 CI / API 部署脚本（`scripts/deploy.mjs`）

适合在 GitHub Actions 或受控发布环境中直接通过 Cloudflare REST API 完成**首次部署或增量更新**（无需手动维护 `database_id` / `kv` ID），并在发布后自动运行只读冒烟测试（`scripts/smoke.mjs`）。

- 必需环境变量：`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`、`MAIL_MCP_ZONE_ID`。
- 域名与站点配置：默认从指定区域读取唯一匹配的 `mails.<zone>` 域名，也可用 `MAIL_MCP_HOSTNAME` 指定；非 `mails.*` 自定义主机名时需同时提供 `MAIL_ORIGIN`。同样支持通过 `MAIL_ZONE`、`GATEWAY_ORIGIN`、`MAIL_ORIGIN`、`DAMAIL_CN_ORIGIN`、`DAMAIL_GLOBAL_ORIGIN` 覆盖默认子域，以及通过 `MAIL_SERVICE_NAME` 指定主邮箱 Worker 名（默认 `cloud-mail`）。
- DaMail 密钥可选：通过 `DAMAIL_CN_KEY` 和/或 `DAMAIL_GLOBAL_KEY` 注入；增量更新已有 Worker 时若未传入会自动继承现存 Secret，两者均未配置时以纯自建邮箱模式部署。请勿将密钥、真实邮箱、生产截图或配置文件提交到 Git。

通过本地验证后运行 `node scripts/deploy.mjs`。脚本会自动记录回滚版本（更新已有 Worker 时），创建或复用独立 D1 和 OAuth KV，依次执行迁移，绑定 Workers AI 和主邮箱服务，更新定时任务，关闭 `workers.dev` 预览，并在绑定自定义域名后执行只读发布验证（不创建真实邮箱，也不发送或删除邮件）。

### 隐私与恢复

- 邮件内容可能交给获授权的 AI 客户端。将邮件和附件当作不可信输入，验证码遮盖无法覆盖所有敏感信息。
- 网关 D1 保存授权策略、令牌摘要、分组、签名、草稿及附件、配额与审计记录。OAuth 状态保存在 KV。每日 03:15 UTC 执行清理，待处理草稿保留。旧策略缺少 `groups` 或 `prefixes` 时按空数组读取。
- 需要回滚时，在 Cloudflare 的 Worker 部署记录中选择发布前记录的版本。回滚代码不会恢复 D1、KV 或撤回已投递邮件。旧版本无法识别动态分组和前缀规则，回滚后应重新核对受影响的客户端。

## 许可

[MIT](LICENSE)
