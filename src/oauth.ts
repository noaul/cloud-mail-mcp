import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import { ensure, permissions, Store } from './store'
import { logged,redirect,sameOrigin } from './admin'
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
const labels={read:'查询和阅读邮件',create:'创建新地址',manage:'分组、改名及标记',send:'直接发送邮件和管理草稿（立即发出）',attachment:'读取和添加附件',delete:'删除地址'}
export async function consent(req:Request,db:Store,oauth:OAuthHelpers){
  const url=new URL(req.url)
  if(!await logged(req,db)){
    ensure(req.method==='GET','请重新发起授权',401)
    return redirect('/admin/login?return='+encodeURIComponent(url.pathname+url.search))
  }
  ensure((await db.settings()).enabled,'服务已关闭',403)
  if(req.method==='GET'){
    const request=await oauth.parseAuthRequest(req)
    ensure(request.codeChallenge && request.codeChallengeMethod==='S256','请使用 PKCE S256')
    ensure(request.scope.every(v=>['mail','offline_access'].includes(v)),'不支持的授权范围')
    if(!request.scope.includes('mail'))request.scope.push('mail')
    const info=await oauth.describeConsent(request)
    const prompt=await oauth.beginConsent(request)
    const nonce=crypto.randomUUID().replaceAll('-','')
    prompt.headers.set('Content-Type','text/html; charset=utf-8')
    prompt.headers.set('Content-Security-Policy',"default-src 'none'; style-src 'nonce-"+nonce+"'; frame-ancestors 'none'; base-uri 'none'")
    const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
    <title>授权 Mail Hub MCP</title><style nonce="${nonce}">
    :root{--accent:#1677ff;--bg:#f0f4fa;--surface:#ffffff;--subtle:#f7f8fa;--border:rgba(5,5,5,.08);--glass-border:rgba(255,255,255,.78);--text:#141414;--sec:rgba(17,24,39,.68);--muted:rgba(17,24,39,.46);--shadow:0 12px 32px rgba(17,24,39,.08),0 2px 6px rgba(17,24,39,.04);--warn-bg:#fffbe6;--warn-border:#ffe58f;--warn-text:#d46b08}
    @media(prefers-color-scheme:dark){:root{--bg:#0b0b0e;--surface:#141519;--subtle:#1b1d23;--border:rgba(255,255,255,.1);--glass-border:rgba(255,255,255,.1);--text:rgba(255,255,255,.92);--sec:rgba(255,255,255,.66);--muted:rgba(255,255,255,.46);--shadow:0 16px 40px rgba(0,0,0,.5);--warn-bg:rgba(250,173,20,.15);--warn-border:rgba(255,197,61,.3);--warn-text:#ffc53d}}
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 16px;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;color:var(--text);background:radial-gradient(45vmax 40vmax at -6% 2%,rgba(22,119,255,.22),transparent 70%),radial-gradient(40vmax 36vmax at 6% 100%,rgba(167,139,250,.2),transparent 70%),radial-gradient(36vmax 32vmax at 100% -4%,rgba(94,234,212,.16),transparent 70%),var(--bg);overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
    .card{width:100%;max-width:440px;padding:28px 26px 24px;border-radius:20px;background:var(--surface);border:1px solid var(--glass-border);box-shadow:var(--shadow);display:flex;flex-direction:column;gap:14px}
    .brand{display:flex;align-items:center;gap:12px}
    .mark{width:38px;height:38px;border-radius:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;color:#fff;background:linear-gradient(135deg,#4d9bff 0%,#1677ff 100%);box-shadow:0 3px 8px rgba(22,119,255,.32),inset 0 1px 0 rgba(255,255,255,.28)}
    .brand-text{display:flex;flex-direction:column;line-height:1.25}
    .brand-text strong{font-size:15px;font-weight:650}
    .brand-text span{font-size:12px;color:var(--muted)}
    h1{margin:2px 0 0;font-size:18.5px;font-weight:650;letter-spacing:-.02em}
    p{margin:0;color:var(--sec);font-size:13.5px}
    .uri{padding:8px 11px;border-radius:10px;background:var(--subtle);border:1px solid var(--border);font:12.5px/1.45 ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--sec)}
    .warn{padding:9px 12px;border-radius:10px;background:var(--warn-bg);border:1px solid var(--warn-border);color:var(--warn-text);font-size:12.5px}
    .grants{display:flex;flex-direction:column;gap:7px;padding:10px 12px;border-radius:12px;background:var(--subtle);border:1px solid var(--border)}
    label{display:flex;align-items:center;gap:9px;margin:0;font-size:13.5px;cursor:pointer}
    input[type="checkbox"]{width:16px;height:16px;accent-color:var(--accent);flex-shrink:0}
    .hint{font-size:12px;color:var(--muted)}
    .actions{display:flex;gap:10px;margin-top:4px}
    button{flex:1;height:40px;font:inherit;font-weight:600;color:#fff;background:var(--accent);padding:0 18px;border:0;border-radius:11px;cursor:pointer;box-shadow:0 8px 18px -8px rgba(22,119,255,.6)}
    button+button{flex:0 0 auto;background:var(--subtle);color:var(--text);border:1px solid var(--border);box-shadow:none;font-weight:500}
    .foot{margin-top:14px;font-size:12px;color:var(--muted)}
    </style>
    <main class="card">
    <div class="brand"><span class="mark" aria-hidden="true"><svg width="21" height="21" viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2m0 4-8 5-8-5V6l8 5 8-5z"/></svg></span><span class="brand-text"><strong>Mail Hub MCP</strong><span>统一邮箱 OAuth 2.1 授权</span></span></div>
    <h1>允许 ${escape(info.clientName)} 访问邮件？</h1>
    <p>客户端名称由申请方提供。请确认回调主机 <b>${escape(info.redirectHost)}</b> 属于你正在连接的应用。</p>
    <div class="uri">${escape(info.redirectUri)}</div>${info.redirectIsLoopback?'<p class="warn">仅当你刚刚在本机启动登录时才允许本地回调。</p>':''}
    <p class="hint">默认范围限定为 MCP 新建自建地址（主邮箱、历史地址与第三方外部账号默认不可见，授权后可在管理台「客户端授权」随时调整或撤销）。协议范围：${escape(request.scope.join(', '))}</p>
    <form method="post" action="/oauth/authorize"><input type="hidden" name="handle" value="${escape(prompt.handle)}">
    <div class="grants">${permissions.filter(p=>p!=='delete').map(p=>'<label><input type="checkbox" name="grant" value="'+p+'" '+(p==='read'?'checked':'')+'> <span>'+labels[p]+'</span></label>').join('')}</div>
    <div class="actions"><button name="decision" value="approve">确认授权</button> <button name="decision" value="deny">拒绝</button></div></form>
    </main><p class="foot">Mail Hub MCP · mails.uov.me</p></html>`
    return new Response(html,{headers:prompt.headers})
  }
  ensure(req.method==='POST','方法错误',405)
  sameOrigin(req)
  const form=await req.formData(),handle=String(form.get('handle'))
  if(form.get('decision')!=='approve'){
    const denied=await oauth.denyConsent(req,handle)
    return new Response(null,{status:303,headers:denied.headers})
  }
  const grants=permissions.filter(p=>p!=='delete'&&form.getAll('grant').includes(p))
  ensure(grants.length,'请至少选择一个权限')
  const approved=await oauth.approveConsent(req,handle)
  const info=await oauth.describeConsent(approved.request)
  const id=await db.addClient((info.clientName+' · '+info.redirectHost).slice(0,160),{mode:'managed',permissions:grants,accounts:[]},null)
  const auth=await oauth.completeAuthorization({request:approved.request,userId:'owner',scope:approved.request.scope,
    metadata:{id},props:{id},revokeExistingGrants:false})
  approved.headers.set('Location',auth.redirectTo)
  await db.log('管理台','oauth.authorize',true)
  return new Response(null,{status:303,headers:approved.headers})
}
