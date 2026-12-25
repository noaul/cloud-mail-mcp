<script setup lang="ts">
import {ref} from 'vue'
import BrandMark from '../components/BrandMark.vue'
import {useTheme} from '../composables/useTheme'
import {modes} from '../../../src/prefix'
useTheme()
document.title='REST API 使用指南 · Mail Hub MCP'
const routes=[
  ['GET','/domains','有效密钥','返回 domains 数组，域名不带 @。'],
  ['GET','/inboxes','有效密钥','返回本密钥创建的 inboxes。可按 domain、group 过滤。'],
  ['POST','/inboxes','创建邮箱','传 {} 沿用默认偏好。可指定 domain、name、group、prefix，或用 pattern、length、startsWith 生成。成功返回 201 及 id、email。'],
  ['GET','/inboxes/{id}/messages','读取邮件','返回 messages。可选 query、unread、folder（inbox 或 sent）、limit（1–50）、before（邮件 ID）。'],
  ['GET','/messages/{id}?accountId=…','读取邮件','路径填邮件 ID，accountId 填邮箱 ID。返回主题、正文和附件信息。常见验证码会遮盖，读取正文仍属敏感权限。'],
  ['GET','/inboxes/{id}/code','读取验证码','仅查收件箱。支持 from、since、afterId、ai，详见下方。'],
  ['POST','/messages/send','直接发信','传 accountId、to 字符串数组、subject 和 text 或 html。heading 设置正文标题，bodyFontSize 和 headingFontSize 分别指定正文与标题字号（默认 18、24 px）。template 选 daily、business、academic 或 notice，fontFamily 选 arial、yahei、simsun 或 times，lineHeight 为 1–2.5。includeSignature 设为 false 可关闭签名。立即发送。sent 表示通道已接收，unknown 或超时请先核对已发送记录。'],
  ['DELETE','/inboxes/{id}','删除邮箱','JSON 传 confirmEmail 完整地址。需要全局删除开关和密钥删除权限，仅软删除。']
]
const snippets:Record<string,string>={
  curl:`base=https://mails.uov.me/api/v1
curl -fsS "$base/domains" -H "Authorization: Bearer $MAIL_API_KEY"
curl -fsS "$base/inboxes" -H "Authorization: Bearer $MAIL_API_KEY" \\
  -H 'Content-Type: application/json' \\
  -d '{"pattern":"mixed","startsWith":"au","length":8}'`,
  Python:`import os, requests
api = "https://mails.uov.me/api/v1"
headers = {"Authorization": "Bearer " + os.environ["MAIL_API_KEY"]}
r = requests.post(api + "/inboxes", headers=headers, json={}, timeout=15)
r.raise_for_status()
box = r.json()
print(box["email"])
# 收到测试邮件后再查询
r = requests.get(f"{api}/inboxes/{box['id']}/code", headers=headers, timeout=15)
r.raise_for_status()
result = r.json()
print(result["status"])`,
  JavaScript:`// Node.js
const api = 'https://mails.uov.me/api/v1'
const headers = {
  Authorization: 'Bearer ' + process.env.MAIL_API_KEY,
  'Content-Type': 'application/json'
}
const res = await fetch(api + '/inboxes', { method: 'POST', headers, body: '{}' })
if (!res.ok) throw Error(String(res.status))
const box = await res.json()
console.log(box.email)
// 收到测试邮件后再查询
const reply = await fetch(api + '/inboxes/' + box.id + '/code', { headers })
if (!reply.ok) throw Error(String(reply.status))
const result = await reply.json()
console.log(result.status)`
}
const lang=ref('curl')
</script>
<template>
<main class="docs">
  <header><BrandMark :size="28"/><strong>Mail Hub MCP</strong><a class="btn btn-sm" href="/#/api">管理密钥</a></header>
  <h1>REST API 使用指南</h1>
  <p>在管理台为每个应用单独签发密钥，存入环境变量 <code>MAIL_API_KEY</code>。只可访问该密钥创建的邮箱。请在服务端或本机脚本中调用，避免在网页源码中存放密钥。</p>
  <pre>https://mails.uov.me/api/v1
Authorization: Bearer $MAIL_API_KEY
Content-Type: application/json</pre>
  <h2>快速开始</h2>
  <p>运行示例会创建一个邮箱并消耗额度。创建邮箱后可在收到测试信时单独运行查询部分，不要反复运行创建步骤。</p>
  <nav><button v-for="key in Object.keys(snippets)" :key="key" class="btn btn-sm" :class="{'btn-primary':lang===key}" @click="lang=key">{{key}}</button></nav>
  <pre>{{ snippets[lang] }}</pre>
  <h2>接口与权限</h2>
  <section v-for="[method,path,scope,desc] in routes" :key="method+path">
    <div><b>{{method}}</b> <code>{{path}}</code> <span class="badge">{{scope}}</span></div>
    <p>{{desc}}</p>
  </section>
  <h2>生成规则</h2>
  <p>总长度为 2–64 位，包含固定开头。完整 prefix 和生成规则互斥。连续字符不循环。可用 pattern 如下。</p>
  <div class="patterns"><code v-for="mode in modes" :key="mode">{{mode}}</code></div>
  <h2>查询最近验证码</h2>
  <pre>GET /inboxes/128/code?from=notify%40example.org&amp;afterId=42</pre>
  <p>只检查最新 50 封收件中符合条件的最新一封，最长回看 5 分钟。from 精确匹配发件地址，since 为带时区的 ISO 8601 时间，afterId 排除该 ID 和更早的邮件。首次命中后保存 emailId，下次将其作为 afterId。查询不改变已读状态。</p>
  <p>found 时从 code 读取字符串并保留前导零。pending 表示还没有新信，no_match 表示未识别，ambiguous 表示存在多个候选。请间隔至少 5 秒查询并设置总超时。邮件来源和识别结果都不应作为身份凭证。</p>
  <p>默认只用本地规则。密钥允许且指定 ai=true 时，规则未命中可将最多 4000 字符交由 Workers AI 识别，可能产生费用。ai_unavailable 表示模型未能运行。</p>
  <h2>错误与限额</h2>
  <p>错误返回 JSON 的 error 字段。400 参数错误，401 密钥无效，403 权限或开关限制，404 路由或邮箱不可访问，413 请求过大，415 格式错误，422 邮箱操作未完成，429 额度用尽。请求限额按分钟计算，创建和发信额度按 UTC 日期重置。请勿自动重试状态未知的写操作。</p>
</main>
</template>
<style scoped>
.docs{max-width:900px;margin:auto;padding:24px clamp(16px,5vw,56px) 72px;line-height:1.75;overflow-wrap:anywhere}
header,nav,.patterns,section div{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
header{border-bottom:1px solid var(--border-default);padding-bottom:20px}
header a{margin-left:auto;text-decoration:none}
h1{margin:30px 0 8px;font-size:28px}
h2{margin:26px 0 10px;font-size:19px}
section{padding:14px 0;border-top:1px solid var(--border-subtle)}
p{color:var(--text-secondary);margin:6px 0 12px}
pre{background:#111c32;color:#ecf2ff;font-size:13px;overflow:auto;padding:18px;border-radius:12px}
b,code{color:var(--accent)}
section code{min-width:0}
</style>
