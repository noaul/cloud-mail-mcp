import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import { z } from 'zod/v3'
import {
  emailPrefix,
  ensure,
  gatewayOrigin,
  groupRuleSchema,
  permissions,
  policySchema,
  prefixRuleSchema,
  suffixRuleSchema,
  Store,
} from './store'
import { logged, redirect, sameOrigin } from './admin'
import { listExternalAccounts } from './damail'
import {
  externalGrant,
  externalPermissions,
  isExternalConfigured,
} from './external-grants'

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')

const labels: Record<(typeof permissions)[number], string> = {
  read: '查询和阅读邮件',
  create: '创建新地址',
  manage: '分组、改名及标记',
  send: '直接发送邮件和管理草稿（立即发出）',
  attachment: '读取和添加附件',
  delete: '删除地址',
}

const extLabels: Record<(typeof externalPermissions)[number], string> = {
  read: '读取邮件',
  attachment: '附件访问',
  manage: '已读 / 星标',
  draft: '草稿与审批',
}

const modeSchema = z.enum(['managed', 'selected', 'all'])

function regionLabel(id: string) {
  if (id.startsWith('cn:')) return '国内'
  if (id.startsWith('global:')) return '国外'
  return '外部'
}

export async function consent(req: Request, db: Store, oauth: OAuthHelpers) {
  const url = new URL(req.url)
  if (!(await logged(req, db))) {
    ensure(req.method === 'GET', '请重新发起授权', 401)
    return redirect(
      '/admin/login?return=' + encodeURIComponent(url.pathname + url.search),
    )
  }
  ensure((await db.settings()).enabled, '服务已关闭', 403)

  if (req.method === 'GET') {
    const request = await oauth.parseAuthRequest(req)
    ensure(
      request.codeChallenge && request.codeChallengeMethod === 'S256',
      '请使用 PKCE S256',
    )
    ensure(
      request.scope.every((v) => ['mail', 'offline_access'].includes(v)),
      '不支持的授权范围',
    )
    if (!request.scope.includes('mail')) request.scope.push('mail')

    const extDb = await db.externalStore()
    const extConfigured = isExternalConfigured(extDb.env)
    const [info, prompt, loadedAccounts, extList] = await Promise.all([
      oauth.describeConsent(request),
      oauth.beginConsent(request),
      db.listAccounts().catch(() => null),
      extConfigured
        ? listExternalAccounts(extDb.env).catch(() => ({
            accounts: [],
            errors: ['外部邮箱服务暂时不可用'],
          }))
        : Promise.resolve({ accounts: [], errors: [] }),
    ])

    const accounts = loadedAccounts ?? []
    const nonPrimary = accounts.filter((a) => !a.primary)

    const groupCounts = new Map<string, number>()
    for (const acc of nonPrimary) {
      if (acc.group) {
        groupCounts.set(acc.group, (groupCounts.get(acc.group) ?? 0) + 1)
      }
    }
    const groupOptions = [...groupCounts.entries()].sort((a, b) =>
      a[0].localeCompare(b[0], 'zh-CN'),
    )

    const prefixSet = new Set<string>()
    for (const acc of nonPrimary) {
      const p = emailPrefix(acc.email)
      if (p) prefixSet.add(p)
    }
    const prefixOptions = [...prefixSet]
      .map((prefix) => ({
        prefix,
        count: nonPrimary.filter((a) =>
          emailPrefix(a.email).startsWith(prefix),
        ).length,
      }))
      .sort((a, b) => b.count - a.count || a.prefix.localeCompare(b.prefix))

    const suffixSet = new Set<string>()
    for (const acc of nonPrimary) {
      const at = acc.email.indexOf('@')
      if (at > 0) suffixSet.add(acc.email.slice(at + 1).toLowerCase())
    }
    const suffixOptions = [...suffixSet].map((suffix) => ({
      suffix,
      count: nonPrimary.filter((a) => a.email.toLowerCase().endsWith('@' + suffix)).length,
    })).sort((a, b) => b.count - a.count || a.suffix.localeCompare(b.suffix))

    const nonce = crypto.randomUUID().replaceAll('-', '')
    prompt.headers.set('Content-Type', 'text/html; charset=utf-8')
    prompt.headers.set(
      'Content-Security-Policy',
      `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
    )

    const groupChipsHtml = groupOptions.length
      ? groupOptions
          .map(
            ([g, count]) =>
              `<label class="chip"><input type="checkbox" name="group" value="${escape(g)}"><span>${escape(g)}</span><small>${count}</small></label>`,
          )
          .join('')
      : '<span class="empty-note">暂无可用分组</span>'

    const prefixChipsHtml = prefixOptions.length
      ? prefixOptions
          .map(
            ({ prefix, count }) =>
              `<label class="chip mono"><input type="checkbox" name="prefix" value="${escape(prefix)}"><span>${escape(prefix)}*</span><small>${count}</small></label>`,
          )
          .join('')
      : '<span class="empty-note">暂无非主自建邮箱前缀</span>'

    const suffixChipsHtml = suffixOptions.length
      ? suffixOptions.map(({ suffix, count }) =>
          `<label class="chip mono"><input type="checkbox" name="suffix" value="${escape(suffix)}"><span>@${escape(suffix)}</span><small>${count}</small></label>`,
        ).join('')
      : '<span class="empty-note">暂无可选邮箱后缀</span>'

    const accountRowsHtml = accounts.length
      ? accounts
          .map((acc) => {
            const local = emailPrefix(acc.email)
            const tags: string[] = []
            if (acc.primary) tags.push('<span class="tag tag-accent">主账号</span>')
            else if (acc.managed) tags.push('<span class="tag tag-ok">托管</span>')
            if (acc.group) tags.push(`<span class="tag">${escape(acc.group)}</span>`)
            return `<label class="acc-row" data-acc-row data-id="${acc.id}" data-email="${escape(acc.email.toLowerCase())}" data-prefix="${escape(local)}" data-name="${escape((acc.name || '').toLowerCase())}" data-group="${escape(acc.group)}" data-primary="${acc.primary ? '1' : '0'}" data-managed="${acc.managed ? '1' : '0'}"><input type="checkbox" name="account" value="${acc.id}"><span class="acc-email mono">${escape(acc.email)}</span><span class="acc-tags">${tags.join('')}<span class="tag tag-hit" data-hit-badge hidden>已命中</span></span></label>`
          })
          .join('')
      : '<div class="empty-note">暂无自建邮箱</div>'

    const extSectionHtml =
      extConfigured && (extList.accounts.length > 0 || extList.errors.length > 0)
        ? `<details class="ext-box"><summary><span>第三方外部邮箱（可选）</span><small>${extList.accounts.length ? `可选 ${extList.accounts.length} 个` : '站点暂不可达'}</small></summary>
        <div class="ext-body">
          ${extList.errors.length ? `<div class="warn">${escape(extList.errors.join('；'))}</div>` : ''}
          ${
            extList.accounts.length
              ? `<div class="sub-label">勾选外部邮箱</div>
          <div class="acc-list">${extList.accounts
            .map(
              (acc) =>
                `<label class="acc-row"><input type="checkbox" name="extAccount" value="${escape(acc.id)}"><span class="tag tag-info">${escape(regionLabel(acc.id))}</span><span class="acc-email mono">${escape(acc.email)}</span>${acc.name ? `<span class="acc-name">${escape(acc.name)}</span>` : ''}</label>`,
            )
            .join('')}</div>
          <div class="sub-label">第三方邮箱权限（仅勾选外部邮箱后生效）</div>
          <div class="chip-grid">${externalPermissions
            .map(
              (p) =>
                `<label class="chip"><input type="checkbox" name="extGrant" value="${p}" ${p === 'read' ? 'checked' : ''}><span>${extLabels[p]}</span></label>`,
            )
            .join('')}</div>`
              : ''
          }
        </div></details>`
        : ''

    const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
    <title>授权 Mail Hub MCP</title><style nonce="${nonce}">
    :root{--accent:#1677ff;--accent-soft:rgba(22,119,255,.1);--accent-border:rgba(22,119,255,.35);--bg:#f0f4fa;--surface:#ffffff;--subtle:#f7f8fa;--border:rgba(5,5,5,.1);--glass-border:rgba(255,255,255,.78);--text:#141414;--sec:rgba(17,24,39,.68);--muted:rgba(17,24,39,.48);--shadow:0 12px 32px rgba(17,24,39,.08),0 2px 6px rgba(17,24,39,.04);--warn-bg:#fffbe6;--warn-border:#ffe58f;--warn-text:#d46b08;--ok-bg:rgba(22,163,74,.12);--ok-text:#15803d;--info-bg:rgba(2,132,199,.12);--info-text:#0369a1}
    @media(prefers-color-scheme:dark){:root{--accent-soft:rgba(22,119,255,.18);--accent-border:rgba(77,155,255,.45);--bg:#0b0b0e;--surface:#141519;--subtle:#1b1d23;--border:rgba(255,255,255,.12);--glass-border:rgba(255,255,255,.1);--text:rgba(255,255,255,.92);--sec:rgba(255,255,255,.68);--muted:rgba(255,255,255,.48);--shadow:0 16px 40px rgba(0,0,0,.5);--warn-bg:rgba(250,173,20,.15);--warn-border:rgba(255,197,61,.3);--warn-text:#ffc53d;--ok-bg:rgba(34,197,94,.18);--ok-text:#4ade80;--info-bg:rgba(56,189,248,.18);--info-text:#38bdf8}}
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 14px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;color:var(--text);background:radial-gradient(45vmax 40vmax at -6% 2%,rgba(22,119,255,.22),transparent 70%),radial-gradient(40vmax 36vmax at 6% 100%,rgba(167,139,250,.2),transparent 70%),radial-gradient(36vmax 32vmax at 100% -4%,rgba(94,234,212,.16),transparent 70%),var(--bg);overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
    .card{width:100%;max-width:760px;padding:22px 22px 18px;border-radius:20px;background:var(--surface);border:1px solid var(--glass-border);box-shadow:var(--shadow);display:flex;flex-direction:column;gap:10px}
    .brand{display:flex;align-items:center;gap:12px}
    .mark{width:38px;height:38px;border-radius:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;color:#fff;background:linear-gradient(135deg,#4d9bff 0%,#1677ff 100%);box-shadow:0 3px 8px rgba(22,119,255,.32),inset 0 1px 0 rgba(255,255,255,.28)}
    .brand-text{display:flex;flex-direction:column;line-height:1.25}
    .brand-text strong{font-size:15px;font-weight:650}
    .brand-text span{font-size:12px;color:var(--muted)}
    h1{margin:2px 0 0;font-size:18.5px;font-weight:650;letter-spacing:-.02em}
    p{margin:0;color:var(--sec);font-size:13.5px}
    form{display:flex;flex-direction:column;gap:10px}
    .uri{padding:8px 11px;border-radius:10px;background:var(--subtle);border:1px solid var(--border);font:12.5px/1.45 ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--sec)}
    .warn{padding:9px 12px;border-radius:10px;background:var(--warn-bg);border:1px solid var(--warn-border);color:var(--warn-text);font-size:12.5px}
    .section{display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:12px;background:var(--subtle);border:1px solid var(--border)}
    .sec-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
    .sec-title{font-size:13px;font-weight:650;color:var(--text)}
    .sec-meta{font-size:12px;color:var(--muted)}
    .sub-label{font-size:12px;font-weight:600;color:var(--sec);margin-top:4px}
    .grants{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:7px 12px}
    label{display:flex;align-items:center;gap:8px;margin:0;font-size:13px;cursor:pointer}
    input[type="checkbox"],input[type="radio"]{width:15px;height:15px;accent-color:var(--accent);flex-shrink:0;margin:0}
    .modes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
    .mode-item{display:flex;align-items:flex-start;gap:9px;padding:8px 10px;border-radius:9px;border:1px solid var(--border);background:var(--surface)}
    .mode-item input{margin-top:3px}
    .mode-item strong{display:block;font-size:13px;font-weight:600}
    .mode-item span{display:block;font-size:12px;color:var(--muted)}
    .scope-panel{display:flex;flex-direction:column;gap:8px;padding:9px;border-radius:10px;background:var(--surface);border:1px solid var(--border)}
    .scope-panel[hidden]{display:none}
    .rule-bar{display:flex;flex-wrap:wrap;align-items:center;gap:5px;padding:8px 10px;border-radius:8px;background:var(--subtle);border:1px solid var(--border);font-size:12px;color:var(--sec)}
    .rule-toggle{display:flex;align-items:flex-start;gap:9px;padding:8px 10px;border-radius:9px;border:1px solid var(--border);background:var(--subtle)}
    .rule-toggle:has(input:checked){border-color:var(--accent-border);background:var(--accent-soft)}
    .rule-toggle input{margin-top:3px}
    .rule-toggle strong{display:block;font-size:12.5px;font-weight:600}
    .rule-toggle span{display:block;font-size:11.5px;color:var(--muted)}
    .rule-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
    .rule-block{min-width:0;padding:8px;border:1px solid var(--border);border-radius:9px;background:var(--subtle)}
    .chip-grid{display:flex;flex-wrap:wrap;gap:5px;max-height:58px;overflow-y:auto}
    .chip{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:999px;background:var(--surface);border:1px solid var(--border);font-size:12.5px}
    .chip:has(input:checked){border-color:var(--accent-border);background:var(--accent-soft)}
    .chip small{font-size:11px;color:var(--muted)}
    .text-input{width:100%;height:34px;padding:0 10px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);font:12.5px/1.4 inherit}
    .text-input:focus{outline:2px solid var(--accent-border);border-color:var(--accent)}
    .acc-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .acc-toolbar .text-input{flex:1;min-width:150px;height:30px}
    .mini-btn{height:30px;padding:0 10px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--sec);font:12px inherit;cursor:pointer}
    .mini-btn:hover{border-color:var(--accent-border);color:var(--text)}
    .acc-list{max-height:120px;overflow-y:auto;border:1px solid var(--border);border-radius:9px;background:var(--surface);padding:4px;display:flex;flex-direction:column;gap:2px}
    .acc-row{padding:6px 8px;border-radius:7px;font-size:12.5px;min-width:0}
    .acc-row:hover{background:var(--subtle)}
    .acc-row[hidden]{display:none}
    .acc-email{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .acc-name{font-size:11.5px;color:var(--muted);max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .acc-tags{display:inline-flex;align-items:center;gap:4px;flex-shrink:0}
    .tag{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;font-size:11px;background:var(--subtle);border:1px solid var(--border);color:var(--sec)}
    .tag-accent{background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent)}
    .tag-ok{background:var(--ok-bg);border-color:transparent;color:var(--ok-text)}
    .tag-info{background:var(--info-bg);border-color:transparent;color:var(--info-text)}
    .tag-hit{background:var(--accent-soft);border-color:transparent;color:var(--accent)}
    .tag-hit[hidden]{display:none}
    .mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
    .empty-note{font-size:12px;color:var(--muted);padding:4px 2px}
    .ext-box{border-radius:12px;background:var(--subtle);border:1px solid var(--border);padding:10px 12px}
    .ext-box summary{display:flex;align-items:center;justify-content:space-between;cursor:pointer;font-size:13px;font-weight:650;list-style:none}
    .ext-box summary small{font-weight:400;color:var(--muted);font-size:12px}
    .ext-body{margin-top:10px;display:flex;flex-direction:column;gap:8px}
    .hint{font-size:12px;color:var(--muted)}
    .actions{display:flex;gap:10px;margin-top:2px}
    .actions button{flex:1;height:40px;font:inherit;font-weight:600;color:#fff;background:var(--accent);padding:0 18px;border:0;border-radius:11px;cursor:pointer;box-shadow:0 8px 18px -8px rgba(22,119,255,.6)}
    .actions button+button{flex:0 0 auto;background:var(--subtle);color:var(--text);border:1px solid var(--border);box-shadow:none;font-weight:500}
    .foot{margin-top:14px;font-size:12px;color:var(--muted)}
    </style>
    <main class="card">
    <div class="brand"><span class="mark" aria-hidden="true"><svg width="21" height="21" viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2m0 4-8 5-8-5V6l8 5 8-5z"/></svg></span><span class="brand-text"><strong>Mail Hub MCP</strong><span>统一邮箱 OAuth 2.1 授权</span></span></div>
    <h1>允许 ${escape(info.clientName)} 访问邮件？</h1>
    <p>客户端名称由申请方提供。请确认回调主机 <b>${escape(info.redirectHost)}</b> 属于你正在连接的应用。</p>
    <div class="uri">${escape(info.redirectUri)}</div>${info.redirectIsLoopback ? '<p class="warn">仅当你刚刚在本机启动登录时才允许本地回调。</p>' : ''}
    <form method="post" action="/oauth/authorize"><input type="hidden" name="handle" value="${escape(prompt.handle)}">
    ${loadedAccounts === null ? '<p class="warn">自建邮箱列表加载失败，请刷新重试。本次只能授权第三方邮箱。</p>' : `
    <div class="section">
      <div class="sec-head"><span class="sec-title">自建邮箱功能权限</span><span class="sec-meta">协议范围：${escape(request.scope.join(', '))}</span></div>
      <div class="grants">${permissions
        .filter((p) => p !== 'delete')
        .map(
          (p) =>
            `<label><input type="checkbox" name="grant" value="${p}" ${p === 'read' ? 'checked' : ''}><span>${labels[p]}</span></label>`,
        )
        .join('')}</div>
    </div>
    <div class="section">
      <div class="sec-head"><span class="sec-title">自建邮箱授权范围</span><span class="sec-meta" data-scope-summary></span></div>
      <div class="modes">
        <label class="mode-item"><input type="radio" name="mode" value="selected" checked><div><strong>按筛选规则指定范围（推荐）</strong><span>自由组合下方规则（满足任一条件即可访问），精准隔离可见邮箱</span></div></label>
        <label class="mode-item"><input type="radio" name="mode" value="all"><div><strong>全部自建邮箱</strong><span>包含主账号在内的所有自建邮箱（不含第三方外部邮箱）</span></div></label>
      </div>
      <div class="scope-panel" data-scope-panel>
        <div class="rule-bar" data-rule-bar>尚未选择规则</div>
        <div class="rule-grid">
          <div class="rule-block"><div class="sub-label">规则 2：按分组</div><div class="chip-grid">${groupChipsHtml}</div></div>
          <div class="rule-block"><div class="sub-label">规则 3：按前缀（开头）</div><div class="chip-grid">${prefixChipsHtml}</div><input class="text-input mono" type="text" name="customPrefixes" data-custom-prefixes placeholder="自定义前缀，如 vip_" autocomplete="off"></div>
          <div class="rule-block"><div class="sub-label">规则 4：按后缀（结尾）</div><div class="chip-grid">${suffixChipsHtml}</div><input class="text-input mono" type="text" name="customSuffixes" data-custom-suffixes placeholder="自定义后缀，如 example.org" autocomplete="off"></div>
        </div>
        <details class="optional-box"><summary>高级：精确指定邮箱（可选）</summary>
        <div class="acc-toolbar">
          <input class="text-input" type="search" data-acc-search placeholder="搜索邮箱、名称或分组...">
          <button type="button" class="mini-btn" data-select-visible>全选可见</button>
          <button type="button" class="mini-btn" data-clear-accounts>清空勾选</button>
        </div>
        <div class="acc-list">${accountRowsHtml}</div></details>
      </div>
    </div>
    <p class="hint">分组、前缀和后缀是并集关系，均自动排除主账号。选择“全部自建邮箱”后无需再勾选规则。</p>`}
    ${extSectionHtml}
    <p class="hint">本次授权不会替换旧授权。请在管理台「客户端授权」中调整或吊销旧授权。</p>
    <div class="actions"><button name="decision" value="approve" ${loadedAccounts === null && !extList.accounts.length ? 'disabled' : ''}>确认授权</button> <button name="decision" value="deny">拒绝</button></div></form>
    </main><p class="foot">Mail Hub MCP · ${escape(url.host)}</p>
    <script nonce="${nonce}">
    (()=>{
      const form=document.querySelector('form');if(!form)return;
      const panel=form.querySelector('[data-scope-panel]');
      const summary=form.querySelector('[data-scope-summary]');
      const ruleBar=form.querySelector('[data-rule-bar]');
      const search=form.querySelector('[data-acc-search]');
      const customPrefixInput=form.querySelector('[data-custom-prefixes]');
      const customSuffixInput=form.querySelector('[data-custom-suffixes]');
      const rows=[...form.querySelectorAll('[data-acc-row]')];
      const getMode=()=>form.querySelector('input[name="mode"]:checked')?.value||'selected';
      const parseCustomPrefixes=()=>(customPrefixInput?.value||'').split(/[\\s,，;；]+/).map(s=>s.trim().toLowerCase()).filter(Boolean);
      const parseCustomSuffixes=()=>(customSuffixInput?.value||'').split(/[\\s,，;；]+/).map(s=>s.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
      function update(){
        const mode=getMode();
        if(panel)panel.hidden=mode==='all';
        const groups=new Set([...form.querySelectorAll('input[name="group"]:checked')].map(el=>el.value));
        const prefixes=[...new Set([...[...form.querySelectorAll('input[name="prefix"]:checked')].map(el=>el.value.toLowerCase()),...parseCustomPrefixes()])];
        const suffixes=[...new Set([...[...form.querySelectorAll('input[name="suffix"]:checked')].map(el=>el.value.toLowerCase()),...parseCustomSuffixes()])];
        const checkedAccounts=new Set([...form.querySelectorAll('input[name="account"]:checked')].map(el=>el.value));
        if(ruleBar){
          const parts=[];
          for(const g of groups)parts.push('分组:'+g);
          for(const p of prefixes)parts.push('前缀:'+p+'*');
          for(const s of suffixes)parts.push('后缀:@'+s);
          if(checkedAccounts.size)parts.push('指定 '+checkedAccounts.size+' 个邮箱');
          ruleBar.textContent=parts.length ? '生效规则（满足任一）：'+parts.join(' 或 ') : '尚未选择规则：请勾选上方托管开关或任一分组 / 前缀 / 邮箱';
        }
        let matched=0;
        for(const row of rows){
          const primary=row.dataset.primary==='1';
          const grp=row.dataset.group||'';
          const pre=row.dataset.prefix||'';
          const direct=checkedAccounts.has(row.dataset.id||'');
          const hitGroup=!primary && !!grp && groups.has(grp);
          const hitPrefix=!primary && prefixes.some(p=>pre.startsWith(p));
          const hitSuffix=!primary && suffixes.some(s=>(row.dataset.email||'').endsWith('@'+s));
          const hit=mode==='all' || hitGroup || hitPrefix || hitSuffix || direct;
          if(hit)matched++;
          const badge=row.querySelector('[data-hit-badge]');
          if(badge){
            const reasons=[];
            if(hitGroup)reasons.push('分组命中');
            if(hitPrefix)reasons.push('前缀命中');
            if(hitSuffix)reasons.push('后缀命中');
            badge.textContent=reasons.join('·')||'规则命中';
            badge.hidden=direct || reasons.length===0;
          }
        }
        if(summary){
          summary.textContent=rows.length ? '当前命中 '+matched+' / '+rows.length+' 个自建邮箱' : '';
        }
      }
      function filterRows(){
        const q=(search?.value||'').trim().toLowerCase();
        for(const row of rows){
          const text=(row.dataset.email||'')+' '+(row.dataset.name||'')+' '+(row.dataset.group||'').toLowerCase();
          row.hidden=!!q && !text.includes(q);
        }
      }
      form.addEventListener('keydown',e=>{
        if(e.key==='Enter' && e.target.matches('input'))e.preventDefault();
      });
      form.addEventListener('change',update);
      customPrefixInput?.addEventListener('input',update);
      customSuffixInput?.addEventListener('input',update);
      search?.addEventListener('input',filterRows);
      form.querySelector('[data-select-visible]')?.addEventListener('click',()=>{
        for(const row of rows){if(!row.hidden){const cb=row.querySelector('input[name="account"]');if(cb)cb.checked=true;}}
        update();
      });
      form.querySelector('[data-clear-accounts]')?.addEventListener('click',()=>{
        for(const row of rows){const cb=row.querySelector('input[name="account"]');if(cb)cb.checked=false;}
        update();
      });
      update();
    })();
    </script></html>`
    return new Response(html, { headers: prompt.headers })
  }

  ensure(req.method === 'POST', '方法错误', 405)
  sameOrigin(req, gatewayOrigin(db.env))
  const form = await req.formData()
  const handle = String(form.get('handle') ?? '')
  if (form.get('decision') !== 'approve') {
    const denied = await oauth.denyConsent(req, handle)
    return new Response(null, { status: 303, headers: denied.headers })
  }

  const grants = permissions.filter(
    (p) => p !== 'delete' && form.getAll('grant').includes(p),
  )
  const rawExtAccounts = [
    ...new Set(
      form
        .getAll('extAccount')
        .map((v) => String(v).trim())
        .filter(Boolean),
    ),
  ]
  const rawExtGrants = externalPermissions.filter((p) =>
    form.getAll('extGrant').includes(p),
  )

  ensure(
    grants.length > 0 || rawExtAccounts.length > 0,
    '请至少选择一项自建或第三方邮箱权限',
  )
  const extDb = rawExtAccounts.length > 0 ? await db.externalStore() : db
  if (rawExtAccounts.length > 0) {
    ensure(
      rawExtGrants.length > 0,
      '已勾选第三方邮箱，请至少选择一项第三方权限',
    )
    ensure(!rawExtGrants.includes('attachment') || rawExtGrants.includes('read') || rawExtGrants.includes('draft'),
      '第三方附件下载需读取权限，添加附件需草稿权限')
    ensure(isExternalConfigured(extDb.env), '未配置外部邮箱服务')
  }

  const rawMode = String(form.get('mode') || 'managed')
  const parsedMode = modeSchema.parse(rawMode)
  const includeManaged = form.get('includeManaged') === '1'
  const mode = parsedMode === 'selected' && includeManaged ? 'managed' : parsedMode

  const effectiveMode = grants.length === 0 ? 'selected' : mode
  const scoped = grants.length > 0 && effectiveMode !== 'all'

  const accounts = scoped
    ? [
        ...new Set(
          form
            .getAll('account')
            .map((v) => Number(String(v).trim()))
            .filter((n) => Number.isSafeInteger(n) && n > 0),
        ),
      ]
    : []
  const groups = scoped
    ? [
        ...new Set(
          form
            .getAll('group')
            .map((v) => groupRuleSchema.parse(String(v))),
        ),
      ]
    : []
  const rawCustomPrefixes = scoped
    ? String(form.get('customPrefixes') ?? '')
        .split(/[\s,，;；]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : []
  const prefixes = scoped
    ? [
        ...new Set(
          [
            ...form.getAll('prefix').map((v) => String(v)),
            ...rawCustomPrefixes,
          ].map((v) => prefixRuleSchema.parse(v)),
        ),
      ]
    : []

  const rawCustomSuffixes = scoped
    ? String(form.get('customSuffixes') ?? '')
        .split(/[\s,，;；]+/)
        .map((s) => s.trim().replace(/^@/, ''))
        .filter(Boolean)
    : []
  const suffixes = scoped
    ? [
        ...new Set(
          [...form.getAll('suffix').map((v) => String(v)), ...rawCustomSuffixes].map((v) =>
            suffixRuleSchema.parse(v),
          ),
        ),
      ]
    : []

  if (grants.length > 0 && effectiveMode === 'selected') {
    ensure(
      accounts.length > 0 || groups.length > 0 || prefixes.length > 0 || suffixes.length > 0,
      '仅指定范围模式下请至少勾选一个自建邮箱、分组或前缀',
    )
  }

  if (accounts.length > 0) {
    const existing = await db.env.MAIL.call('accounts', {})
    const validIds = new Set(
      (Array.isArray(existing) ? existing : []).map((a: { id: number }) => a.id),
    )
    for (const accId of accounts) {
      ensure(validIds.has(accId), '包含不存在的自建邮箱')
    }
  }

  let validatedExtAccounts: string[] = []
  if (rawExtAccounts.length > 0) {
    const remote = await listExternalAccounts(extDb.env).catch(() => null)
    ensure(remote, '无法获取外部邮箱账号列表，请稍后重试', 502)
    const validExtIds = new Set(
      (Array.isArray(remote.accounts) ? remote.accounts : []).map((a) =>
        String(a.id),
      ),
    )
    for (const extId of rawExtAccounts) {
      ensure(validExtIds.has(extId), '包含不存在或当前不可用的外部邮箱账号')
    }
    validatedExtAccounts = rawExtAccounts
  }

  const policy = policySchema.parse({
    mode: effectiveMode,
    permissions: grants,
    accounts,
    groups,
    prefixes,
    suffixes,
  })

  const approved = await oauth.approveConsent(req, handle)
  const info = await oauth.describeConsent(approved.request)
  const id = await db.addClient(
    (info.clientName + ' · ' + info.redirectHost).slice(0, 160),
    policy,
    null,
  )

  if (validatedExtAccounts.length > 0) {
    try {
      await externalGrant(
        extDb,
        {
          clientId: id,
          accounts: validatedExtAccounts,
          permissions: rawExtGrants,
        },
        async () => ({
          accounts: validatedExtAccounts.map((extId) => ({
            id: extId,
            email: '',
            name: '',
            unread: 0,
          })),
          errors: [],
        }),
      )
    } catch (err) {
      await db.revokeClient(id)
      throw err
    }
  }

  const auth = await oauth.completeAuthorization({
    request: approved.request,
    userId: 'owner',
    scope: approved.request.scope,
    metadata: { id },
    props: { id },
    revokeExistingGrants: false,
  })
  approved.headers.set('Location', auth.redirectTo)
  await db.log('管理台', 'oauth.authorize', true)
  return new Response(null, { status: 303, headers: approved.headers })
}
