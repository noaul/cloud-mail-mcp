# Mail Hub MCP

在 Cloudflare Workers 上为自建邮箱和第三方邮箱提供统一的 MCP 接口。管理员可以给每个客户端分配不同的邮箱和操作权限。需要脚本自动建箱或提取验证码时，可单独签发 REST API 密钥。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/mail-hub-dark.png">
  <img src="docs/mail-hub-light.png" alt="使用示例数据的 Mail Hub 管理台，显示服务地址、草稿、调用统计和配额">
</picture>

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

第三方邮箱通过 DaMail 接入。只有明确授权后才会出现相应的 `external_*` 工具。第三方草稿提交后仍需在对应站点审批。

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

## 更新已部署的 Worker

本仓库包含网关和管理台。部署脚本用于更新**已有单一活动版本**的 `cloud-mail-mcp`，首次部署需先准备基础设施。

- 主邮箱 Worker `cloud-mail` 需要提供 `MailMcpBridge` 命名入口和 `/mcp-connect` 登录交接页。网关通过 `MAIL` 服务绑定调用它，无需直连主邮箱数据库。
- 网关、主邮箱和两个 DaMail 站点在同一域名下分别使用 `mails`、`mail`、`damail` 和 `dmails` 子域名。核对回调地址及上游归属后再部署。
- 在受保护的发布环境中设置 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN` 和 `MAIL_MCP_ZONE_ID`。脚本从指定区域读取唯一匹配的网关域名，也可以用 `MAIL_MCP_HOSTNAME` 指定。普通本地构建使用 `example.org`。
- 当前发布脚本要求两套 DaMail 密钥，可继承现有 Worker Secrets 或通过 `DAMAIL_CN_KEY` 和 `DAMAIL_GLOBAL_KEY` 注入。请勿将密钥、真实邮箱、生产截图或配置文件提交到 Git。

通过上述验证后，在发布环境运行 `node scripts/deploy.mjs`。脚本记录原版本，创建或复用独立 D1 和 OAuth KV，依次执行迁移，绑定 Workers AI 和主邮箱服务，更新定时任务并关闭公开预览。发布验证会临时创建授权，检查工具、地址隔离和撤销结果。提供第三方密钥时还会按账号执行随机查询。验证不创建真实邮箱，也不发送或删除邮件。

### 隐私与恢复

- 邮件内容可能交给获授权的 AI 客户端。将邮件和附件当作不可信输入，验证码遮盖无法覆盖所有敏感信息。
- 网关 D1 保存授权策略、令牌摘要、分组、签名、草稿及附件、配额与审计记录。OAuth 状态保存在 KV。每日 03:15 UTC 执行清理，待处理草稿保留。旧策略缺少 `groups` 或 `prefixes` 时按空数组读取。
- 需要回滚时，在 Cloudflare 的 Worker 部署记录中选择发布前记录的版本。回滚代码不会恢复 D1、KV 或撤回已投递邮件。旧版本无法识别动态分组和前缀规则，回滚后应重新核对受影响的客户端。

## 许可

[MIT](LICENSE)
