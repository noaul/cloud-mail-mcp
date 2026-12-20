# Cloud Mail MCP

[中文管理台](https://mails.uov.me/) · [健康检查](https://mails.uov.me/health) · [原邮箱](https://mail.uov.me/)

这个独立的 Cloudflare Worker 为 Cloud Mail 主账号提供 Streamable HTTP 接口。地址为 `https://mails.uov.me/mcp`。浏览器直接打开接口可能收到 401，请在管理台或支持 MCP 的客户端中使用。

## 首次使用

1. 在同一个浏览器登录原邮箱的主账号。进入管理台，点击主账号登录，核对域名后确认。登录交接票据有效期为两分钟，绑定发起登录的浏览器，管理台会话有效期为八小时。
2. 优先选择 OAuth。在支持远程 MCP 的客户端中添加上面的 URL，完成授权，核对申请方与回调地址。默认只选读取，创建邮箱和提交发信需要另行勾选。OAuth 客户端支持动态注册和 PKCE S256。
3. 使用 Bearer 时，在「客户端授权」新建令牌，每台设备单独签发。令牌只显示一次，放入客户端的安全存储，撤销后即失效。不要将主邮箱登录令牌填入 AI 客户端。
4. 默认范围是 MCP 创建的全部地址。可以额外勾选历史地址，或改成只允许指定地址。指定模式下，客户端自己新创建的地址也会加入授权。全部邮箱模式包含主地址。
5. 先尝试“列出可用域名和当前授权的邮箱”。初次使用没有托管地址时，空列表属于正常结果。创建前检查默认域名、原邮箱的多地址开关及验证规则。地址显示名会用于发件，私有用途请用分组。

## 客户端

- Gemini 账号有 Custom apps 入口时，在 Connected Apps 中添加 URL。使用相同账号的手机端可按产品支持情况调用。
- Codex CLI 可执行 `codex mcp add cloud-mail --url https://mails.uov.me/mcp`，再执行 `codex mcp login cloud-mail`。云端任务与本地配置相互独立。
- ChatGPT 需要允许添加自定义 MCP 的工作区。请在插件设置中使用 OAuth。
- 安卓手机可用支持自定义请求头的 MCP 客户端，例如 RikkaHub。传输选 Streamable HTTP，设置 Authorization 请求头为 Bearer 加空格和令牌。具体界面随客户端变化。

## 工具和权限

|工具|需要的权限|用途|
|---|---|---|
|domain_list、inbox_list|read|域名、地址和未读数|
|inbox_create|create|指定前缀或随机生成，沿用原邮箱限制，拒绝恢复旧地址|
|inbox_manage|manage 或 delete|改名、分组或软删除。删除需独立 delete 权限、全局开关及完整地址确认|
|email_search、email_read|read|分页、搜索、查看正文和附件名称|
|email_attachment|read 和 attachment|下载单个普通附件，最大 1 MiB|
|email_organize|manage|已读状态及星标|
|email_compose、email_draft、email_status|send|提交发件、回复、转发、草稿及查询审批。引用原信另需 read，添加附件另需 attachment|

默认关闭删除。管理员在「设置」开启后可在后台输入完整地址确认软删除。客户端还要单独获得 delete 权限。主地址始终受保护。不能通过 MCP 恢复地址或执行永久删除。原邮箱的清理和保留规则继续生效。

发信固定经过管理台逐封审批。五分钟内同一客户端的同类相同草稿会返回已有记录。审批采用原子状态更新，结果未知时请到原邮箱检查已发送记录，避免重复投递。默认每日 20 次创建、30 次发件申请，按 UTC 重置，重试也可能消耗额度。额度设为 0 会停止相应操作。附件单个上限 1 MiB，整份草稿含 Base64 附件及 JSON 不超过 1,800,000 字节。收件地址的外发能力取决于原邮箱渠道。

## 数据与安全

- 邮件 Worker 仅通过命名服务绑定 MailMcpBridge 提供邮箱操作。网关不绑定原邮件数据库。只有管理员可签发客户端和批准外发。
- 网关使用独立 D1 保存授权、Token 摘要、地址分组、草稿、发件状态和审计记录。OAuth 凭据存于独立 KV。普通收件正文不在网关持久化，草稿及其附件在 D1 保存，终态记录和操作日志每天清理超过 30 天的数据。待处理草稿保留到处理完成。
- 读取的内容会交给所选 AI 客户端。常见数字验证码按规则遮盖，可能误判，无法保证覆盖附件、链接和所有敏感内容。避免将私人邮件地址授予不可信客户端。
- 每日 03:15 UTC 执行清理。管理台显示最近 200 条日志及优先显示待办的 100 条草稿记录。

## 开发与发布

使用 Node.js 24 或更新版本。执行 `npm ci`、`npm --prefix web ci`、`npm run check`、`npm test`、`npm run build`、`node scripts/verify.mjs`。集成测试通过 Miniflare 在本地运行双 Worker、D1 与 KV，不投递真实邮件。安装 Python Playwright 和 Chromium 后还可执行 `python scripts/ui_test.py`，有相邻 cloud-mail 仓库时一并检查登录交接。可用 MCP_TEST_BROWSER 指定 Chromium 路径。

主邮箱依赖 [noaul/cloud-mail](https://github.com/noaul/cloud-mail) 中的命名导出与登录确认页。两个仓库分别提交。私有仓库推送后，在原邮箱仓库运行 Mail MCP maintenance 工作流，release 输入已审核的完整提交 SHA。默认 check 只读预检。工作流使用只读部署密钥获取指定版本，通过原有账户部署凭据及 MAIL_MCP_ZONE_ID 发布，不在仓库内保存密钥。构建时将管理台和 Worker 打包成同一模块。发布脚本使用 Cloudflare API 绑定自定义域名、D1、KV、定时任务和内部服务。线上验证使用无邮箱授权的临时只读客户端，结束时撤销并验证返回 401。

## 停用与回滚

先在管理台关闭 MCP 服务并撤销不再需要的客户端。原邮箱可继续使用。可在 Cloudflare 的 cloud-mail-mcp 部署记录中回滚 Worker 或重新发布已验证的 SHA。D1、KV 和已投递的邮件不随代码回滚。恢复主邮箱历史版本前，先移除网关对 MailMcpBridge 的绑定或停用并移除依赖该绑定的网关，再回滚主邮箱。请保留独立 D1 和 KV 以便恢复，勿删除原邮箱数据。
