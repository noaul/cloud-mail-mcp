# Mail Hub MCP

[中文管理台](https://mails.uov.me/) · [健康检查](https://mails.uov.me/health) · [原邮箱](https://mail.uov.me/)

这个独立的 Cloudflare Worker 为 Cloud Mail 和两台 DaMail 提供统一的 Streamable HTTP 接口。地址为 `https://mails.uov.me/mcp`。浏览器直接打开接口可能收到 401，请在管理台或支持 MCP 的客户端中使用。

## 首次使用

1. 在同一个浏览器登录原邮箱的主账号。进入管理台，点击主账号登录，核对域名后确认。登录交接票据有效期为两分钟，绑定发起登录的浏览器，管理台会话有效期为八小时。
2. 优先选择 OAuth。在支持远程 MCP 的客户端中添加上面的 URL，完成授权，核对申请方与回调地址。默认只选读取，创建邮箱和直接发信需要另行勾选。OAuth 客户端支持动态注册和 PKCE S256。
3. 使用 Bearer 时，在「客户端授权」新建令牌，每台设备单独签发。令牌只显示一次，放入客户端的安全存储，撤销后即失效。不要将主邮箱登录令牌填入 AI 客户端。
4. 默认范围是 MCP 创建的全部地址。可以额外勾选历史地址，或改成只允许指定地址。指定模式下，客户端自己新创建的地址也会加入授权。全部邮箱模式包含主地址。
5. 先尝试“列出可用域名和当前授权的邮箱”。初次使用没有托管地址时，空列表属于正常结果。创建前检查默认域名、原邮箱的多地址开关及验证规则。地址显示名会用于发件，私有用途请用分组。

## 第三方邮箱

在[客户端授权](https://mails.uov.me/#/clients)中选择 MCP 客户端，统一管理自建邮箱与第三方外部账号权限（支持分开授予读取、附件、整理和草稿权限），在[第三方邮箱](https://mails.uov.me/#/external)查看各站点账号与未读状态。原有客户端默认没有第三方权限，Cloud Mail 的「全部自建邮箱」和 REST API 密钥均不包含外部账号。旧客户端可保留原连接名称、地址和令牌。

- 先用 `external_inbox_list` 查看获授权的账号。国内与海外账号分别使用 `cn:` 和 `global:` 前缀。用 `external_email_search` 搜索，`external_email_read` 读取，`external_email_attachment` 获取附件。
- `external_email_organize` 支持已读和星标操作。`external_email_draft` 可起草、回复、转发或提交网页审批，`external_email_status` 查询状态。第三方工具不能直接发信或删除邮件。
- 部署时将分别限定账号的 `DAMAIL_CN_KEY` 和 `DAMAIL_GLOBAL_KEY` 配置为发布工作流密钥。上游仅需 `read`、`organize`、`draft`。新增邮箱时还需更新所属 DaMail 实例的密钥授权范围。

## 客户端

- Gemini 账号有 Custom apps 入口时，在 Connected Apps 中添加 URL。使用相同账号的手机端可按产品支持情况调用。
- Codex CLI 可执行 `codex mcp add mail-hub --url https://mails.uov.me/mcp`，再执行 `codex mcp login mail-hub`。云端任务与本地配置相互独立。
- ChatGPT 需要允许添加自定义 MCP 的工作区。请在插件设置中使用 OAuth。
- 安卓手机可用支持自定义请求头的 MCP 客户端，例如 RikkaHub。传输选 Streamable HTTP，设置 Authorization 请求头为 Bearer 加空格和令牌。具体界面随客户端变化。

## 分组、筛选和前缀

- [邮箱管理](https://mails.uov.me/#inboxes) 中，手动创建的地址默认归入「手动创建」，可另选分组。原邮箱里未托管的非主地址也默认归入此组。自定义分组和授权范围保持独立。管理台新建的地址仍属 MCP 托管。
- 创建来源记录客户端 ID 和创建时名称。近 30 天的调用筛选统计成功且指向具体邮箱的操作，不包括单纯列出全部地址。两项都可与分组、完整域名同时筛选。同名客户端按 ID 区分。升级前只有名称的记录标为历史，托管地址缺少可靠创建记录则标为来源未知。
- [设置](https://mails.uov.me/#settings) 可保存管理台和 MCP 共用的默认偏好。创建时可临时修改、预览和换一个，也可手动输入。前缀总长 2–64 位，包含固定开头。开头可指定英文字母和数字，统一小写。连续数字最多 10 位，连续字母最多 26 位，均不循环。
- `inbox_create` 可传 `{"pattern":"repeatDigits","startsWith":"vip","length":5}` 生成类似 `vip88` 的前缀，也可传 `{"prefix":"xy"}` 精确指定，二者互斥。传空字符串可取消默认开头。可用规则为 `mixed`、`letters`、`digits`、`repeatLetters`、`repeatDigits`、`sequenceLetters`、`sequenceDigits`、`reverseLetters`、`reverseDigits`。生成后仍需通过原邮箱的可用性校验。
- `inbox_list` 支持 `domain`、`group`、`source`，从已授权列表返回值中选用来源 ID。历史客户端统一显示为 `legacy`。例如 `{"domain":"uov.me","group":"手动创建"}`。

## 工具和权限

|工具|需要的权限|用途|
|---|---|---|
|domain_list、inbox_list|read|域名、地址和未读数|
|inbox_create|create|指定前缀或随机生成，沿用原邮箱限制，拒绝恢复旧地址|
|inbox_manage|manage 或 delete|改名、分组或软删除。删除需独立 delete 权限、全局开关及完整地址确认|
|email_search、email_read|read|分页、搜索、查看正文和附件名称|
|email_attachment|read 和 attachment|下载单个普通附件，最大 1 MiB|
|email_organize|manage|已读状态及星标|
|email_compose、email_draft、email_status|send|直接发送、回复、转发、管理草稿及查询状态。引用原信另需 read，添加附件另需 attachment|

默认关闭删除。管理员在「设置」开启后可在后台输入完整地址确认软删除。客户端还要单独获得 delete 权限。主地址始终受保护。不能通过 MCP 恢复地址或执行永久删除。原邮箱的清理和保留规则继续生效。

拥有 send 权限的客户端（包括升级前已获授权的客户端）调用 `email_compose` 立即发件。`email_draft` 的 create 仅保存草稿，submit 立即发送指定草稿。旧的待发邮件保留为历史草稿，不会自动发送。仅向可信客户端授予发信权限。五分钟内同一客户端对同一内容重复调用相同创建工具会返回原有记录。发送后查询 `email_status`，sent 表示发信通道已接收，无法保证进入收件箱。结果为 unknown 时请先核对原邮箱已发送记录，避免重复投递。默认每日 20 次创建、30 次发件请求，按 UTC 重置，重试也可能消耗额度。额度设为 0 会停止相应操作。附件单个上限 1 MiB，整份草稿含 Base64 附件及 JSON 不超过 1,800,000 字节。收件地址的外发能力取决于原邮箱渠道。

## 数据与安全

- 邮件 Worker 仅通过命名服务绑定 MailMcpBridge 提供邮箱操作。网关不绑定原邮件数据库。只有管理员可授权客户端，发信受授权范围和配额限制。
- 网关使用独立 D1 保存授权、Token 摘要、地址分组、来源、前缀偏好、草稿、发件状态和审计记录。OAuth 凭据存于独立 KV。普通收件正文不在网关持久化，草稿及其附件在 D1 保存，终态记录和操作日志每天清理超过 30 天的数据。待处理草稿保留到处理完成。
- 读取的内容会交给所选 AI 客户端。常见数字验证码按规则遮盖，可能误判，无法保证覆盖附件、链接和所有敏感内容。避免将私人邮件地址授予不可信客户端。
- 每日 03:15 UTC 执行清理。管理台显示最近 200 条日志及优先显示待办的 100 条草稿记录。

## 开发与发布

使用 Node.js 24 或更新版本。执行 `npm ci`、`npm --prefix web ci`、`npm run check`、`npm test`、`npm run build`、`node scripts/verify.mjs`。集成测试通过 Miniflare 在本地运行双 Worker、D1 与 KV，不投递真实邮件。安装 Python Playwright 和 Chromium 后还可执行 `python scripts/ui_test.py`，有相邻 cloud-mail 仓库时一并检查登录交接。可用 MCP_TEST_BROWSER 指定 Chromium 路径。

主邮箱依赖 [noaul/cloud-mail](https://github.com/noaul/cloud-mail) 中的命名导出与登录确认页。两个仓库分别提交。推送网关代码后，在原邮箱仓库运行 Mail MCP maintenance 工作流，release 输入已审核的完整提交 SHA。默认 check 只读预检。工作流使用只读部署密钥获取指定版本，通过原有账户部署凭据及 MAIL_MCP_ZONE_ID 发布，不在仓库内保存密钥。构建时将管理台和 Worker 打包成同一模块。发布脚本使用 Cloudflare API 绑定自定义域名、D1、KV、定时任务和内部服务。线上验证先检查临时客户端没有邮箱权限，再临时授予第三方只读权限，按账号用随机字符串验证搜索与授权隔离。结束时撤销并验证返回 401。

## 停用与回滚

先在管理台关闭 MCP 服务并撤销不再需要的客户端。原邮箱可继续使用。可在 Cloudflare 的 cloud-mail-mcp 部署记录中回滚 Worker 或重新发布已验证的 SHA。D1、KV 和已投递的邮件不随代码回滚。迁移 004 仅增加第三方授权表、草稿映射表和索引，旧版设置保留至少 4 位的兼容值。回滚无需删表。恢复主邮箱历史版本前，先移除网关对 MailMcpBridge 的绑定或停用并移除依赖该绑定的网关，再回滚主邮箱。请保留独立 D1 和 KV 以便恢复，勿删除原邮箱数据。

## REST API

[API 管理](https://mails.uov.me/#/api) · [在线文档和 curl、Python、Node.js 示例](https://mails.uov.me/docs)

在管理台按应用签发独立的 API 密钥，只显示一次，服务端只存摘要。使用请求头 `Authorization: Bearer $MAIL_API_KEY`。仅允许使用对应密钥访问其自行创建的地址。密钥与 MCP OAuth、Bearer、管理会话不能互换。停用后可重新启用，撤销会永久失效，已建邮箱仍归主账号管理。MCP 默认托管范围排除 API 地址，管理员显式授予全部或指定邮箱的策略仍然有效。

- 在 `https://mails.uov.me/api/v1` 下使用 `GET /domains` 和 `GET /inboxes` 查看后缀和地址。用 `POST /inboxes` 提交 JSON，默认分组为 API创建，使用已有前缀偏好，成功返回 201。可指定 domain、prefix 或生成规则。创建与发信同时受共享额度限制，失败的尝试也可能消耗额度。
- 仅需提取验证码时建议只授予创建和验证码权限。使用 `GET /inboxes/{id}/code`，可按 from、since 和 afterId 筛选。最多回看五分钟内最近 50 封收件，仅读取最新匹配的一封，不修改已读状态。保存命中结果的 emailId 作为下一次 afterId，避免重复消费。规则提取含数字的 4–8 位验证码，保留前导零。仅当密钥允许且请求包含 ai=true 时，规则未命中才会把至多 4000 字符的邮件内容交给 Workers AI。默认关闭。不要将识别结果、密钥和邮件正文写入日志。
- 读取权限允许访问邮件内容，包括未能被规则遮盖的敏感信息。直接发信与删除均为独立权限。删除仍需全局开关和完整地址确认。API 密钥默认每分钟 30 次请求，每日 10 次创建，均可编辑。请求次数按自然分钟统计，操作额度按 UTC 日重置。
- 迁移 003 仅新增 api_keys、api_rates。发布前运行类型检查、测试、构建及 scripts/verify.mjs。线上验证临时签发无邮箱的只读密钥，核对 API 权限后撤销。恢复时可回滚至上一 Worker 版本并保留新增表。回滚前先停用需要暂停的密钥，避免再次升级时自动恢复访问。

## 未来计划

### 二级域名与邮箱后缀管理（已选方案，暂未排期）

在现有 Mail Hub MCP 管理台内增加自用的域名管理模块，复用 Cloudflare Workers 和 D1，沿用现有 SMTP 发信服务，无需新增 VPS。借鉴 [WR.DO](https://github.com/oiov/wr.do) 的多域名 DNS 与邮箱管理界面，以及 [LinuxDoSpace](https://github.com/MoYeRanqianzhi/LinuxDoSpace) 的子域名归属、配额和审计机制。两个参考项目均无需单独部署。

1. **域名管理**。在获授权的主域名下创建子域名，支持「仅域名」「仅邮箱」「域名与邮箱」三种用途。写入前预览 DNS 变更，检查记录冲突、保留名称和 Cloudflare 配额。
2. **邮箱联动**。让 Cloud Mail 动态加载已启用的邮箱后缀。按需配置并验证收件路由和发信认证，目标是新增 `abc.uov.me` 后无需重新部署即可创建 `admin@abc.uov.me`，同时保留原有邮箱和收发配置。
3. **自动化与回收**。通过 MCP 和 REST API 提供域名操作，DNS 写权限独立授权，现有邮箱密钥不自动获得该权限。支持永久或限期使用，回收前检查关联邮箱及 DNS 记录，避免误删或将旧地址重新分配给其他客户端。

## 相关项目

本项目是 **[MCP Suite](https://github.com/noaul/mcp-suite)** 自托管远程 MCP 网关合集的一部分：

- **[weknora-mcp](https://github.com/noaul/weknora-mcp)** — WeKnora 知识库 MCP 网关
- **[wps-mcp](https://github.com/noaul/wps-mcp)** — 个人 WPS / 金山文档远程 MCP 网关
- **[cloud-mail-mcp](https://github.com/noaul/cloud-mail-mcp)**（本仓库）— Cloudflare Workers 邮箱 MCP + REST API 网关

## License

[MIT](LICENSE)
