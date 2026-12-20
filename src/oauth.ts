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
    const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>授权 Cloud Mail MCP</title><style nonce="${nonce}">body{max-width:460px;margin:6vh auto;padding:24px;font:16px/1.6 system-ui;color:#1d3157;overflow-wrap:anywhere}label{display:block;margin:10px 0}button{font:inherit;color:#fff;background:#245ce4;padding:10px 22px;border:0;border-radius:10px;cursor:pointer}button+button{background:#edf2ff;color:#1d3157}</style>
    <strong>Cloud Mail MCP</strong><h1>允许 ${escape(info.clientName)} 访问邮件？</h1>
    <p>客户端名称由申请方提供。请确认回调主机 <b>${escape(info.redirectHost)}</b> 属于你正在连接的应用。</p>
    <p>${escape(info.redirectUri)}</p>${info.redirectIsLoopback?'<p>仅当你刚刚在本机启动登录时才允许本地回调。</p>':''}
    <p>授权范围限定为 MCP 新建地址，主邮箱和其他历史地址默认不可见。可在管理台调整权限或撤销。协议范围 ${escape(request.scope.join(', '))}</p>
    <form method="post" action="/oauth/authorize"><input type="hidden" name="handle" value="${escape(prompt.handle)}">
    ${permissions.filter(p=>p!=='delete').map(p=>'<label><input type="checkbox" name="grant" value="'+p+'" '+(p==='read'?'checked':'')+'> '+labels[p]+'</label>').join('')}
    <button name="decision" value="approve">确认授权</button> <button name="decision" value="deny">拒绝</button></form></html>`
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
