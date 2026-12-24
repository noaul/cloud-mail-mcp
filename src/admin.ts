import { z } from 'zod/v3'
import { admin, day, digest, ensure, origin, policySchema, Problem, random, settingsSchema, Store } from './store'
import { runMail } from './mail'
import { keyAdmin, listKeys } from './keys'
import { listExternalAccounts } from './damail'
import { externalGrant, externalList } from './external-grants'

const mailOrigin='https://mail.uov.me'
export function redirect(location:string,cookie?:string) {
  const headers=new Headers({location})
  if(cookie)headers.set('Set-Cookie',cookie)
  return new Response(null,{status:303,headers})
}
function cookie(name:string,value:string,age:number) {
  return '__Host-'+name+'='+value+'; Path=/; Max-Age='+age+'; HttpOnly; Secure; SameSite=Lax'
}
function getCookie(req:Request,name:string) {
  return req.headers.get('Cookie')?.split(';').map(p=>p.trim()).find(p=>p.startsWith('__Host-'+name+'='))?.split('=')[1]??''
}
export function sameOrigin(req:Request){
  ensure(req.headers.get('Origin')===origin,'来源不允许',403)
}
export async function logged(req:Request,db:Store) {
  const token=getCookie(req,'session')
  return !!token && !!await db.stmt("SELECT 1 FROM sessions WHERE hash=? AND kind='admin' AND expires>?",await digest(token),Date.now()).first()
}
async function session(db:Store,dest?:string){
  const secret=random()
  await db.stmt("INSERT INTO sessions VALUES(?,'admin',NULL,?)",await digest(secret),Date.now()+day/3).run()
  const auth=cookie('session',secret,28800)
  if(dest)return redirect(dest,auth)
  return Response.json({ok:true},{headers:{'Set-Cookie':auth}})
}
export async function login(req:Request,db:Store){
  const url=new URL(req.url)
  if(url.pathname==='/admin/login'&&req.method==='GET'){
    const target=new URL(url.searchParams.get('return')||'/',origin)
    const dest=target.href===origin+'/#/api' ? '/#/api' :
      target.origin===origin&&target.pathname==='/oauth/authorize'?target.pathname+target.search:'/'
    const secret=random(),state=await digest(secret)
    await db.stmt("INSERT INTO sessions VALUES(?,'state',?,?)",state,dest,Date.now()+300000).run()
    return redirect(mailOrigin+'/mcp-connect?state='+state,cookie('login',secret,300))
  }
  if(url.pathname==='/admin/callback'&&req.method==='POST'){
    ensure(req.headers.get('Origin')===mailOrigin,'请重新登录',403)
    const key=getCookie(req,'login')
    ensure(key,'登录已过期',401)
    const state=await digest(key),ticket=String((await req.formData()).get('ticket')||'')
    ensure(ticket && ticket.length<4096,'凭证不正确')
    const result=await db.env.MAIL.call('ticket',{state,ticket}).catch(()=>null)
    ensure(result?.ok,'主账号登录验证失败',401)
    const dest=await db.stmt("DELETE FROM sessions WHERE kind='state' AND hash=? AND expires>? RETURNING destination",state,Date.now()).first<string>('destination')
    ensure(dest,'登录已过期，请重试',401)
    return session(db,dest)
  }
  throw new Problem('页面不存在',404)
}

export async function api(req:Request,db:Store){
  const path=new URL(req.url).pathname.slice(5)
  if(req.method==='GET'&&path==='state'){
    ensure(await logged(req,db),'请先登录',401)
    return Response.json({...await db.state(await db.settings()),keys:await listKeys(db)})
  }
  if(req.method==='GET'&&path==='externalList'){
    ensure(await logged(req,db),'请先登录',401)
    return Response.json(await externalList(db,listExternalAccounts))
  }
  ensure(req.method==='POST','不支持的操作',405)
  sameOrigin(req)
  ensure(req.headers.get('Content-Type')?.split(';')[0]==='application/json','请使用 JSON',415)
  const body=z.record(z.unknown()).parse(await req.json())
  if(path==='login'){
    const token=z.string().min(10).max(4096).parse(body.token)
    const result=await db.env.MAIL.call('verify',{token}).catch(()=>null)
    ensure(result?.ok,'仅允许有效的主账号登录',401)
    return session(db)
  }
  ensure(await logged(req,db),'请重新登录',401)
  if(path==='logout'){
    await db.stmt("DELETE FROM sessions WHERE hash=?",await digest(getCookie(req,'session'))).run()
    return Response.json({ok:true},{headers:{'Set-Cookie':cookie('session','',0)}})
  }
  const s=await db.settings()
  const good=(fields={})=>Response.json({ok:true,...fields})
  const id=()=>z.string().uuid().parse(body.id)
  const policy=()=>{const p=policySchema.parse(body)

    return p
  }
  let ok=false, result:Response
  try{
    switch(path){
      case 'keys': case 'keys/update': case 'keys/enable': case 'keys/revoke':{
        result=good(await keyAdmin(db,path,body));break
      }
      case 'settings':{
        const data=settingsSchema.parse(body)
        if(data.defaultDomain)ensure((await db.env.MAIL.call('domains',{})).includes(data.defaultDomain),'默认域名不可用')
        await db.saveSettings(data)
        result=good();break
      }
      case 'clients':{
        const name=z.string().trim().min(1).max(80).parse(body.name)
        const token='cm_'+random()
        result=good({id:await db.addClient(name,policy(),await digest(token)),token});break
      }
      case 'clients/update':{
        const r=await db.stmt('UPDATE clients SET policy=? WHERE id=?',JSON.stringify(policy()),id()).run()
        ensure(r.meta.changes,'授权不存在');result=good();break
      }
      case 'revoke':{
        await db.revokeClient(id())
        result=good();break
      }
      case 'externalList':{
        result=good(await externalList(db,listExternalAccounts));break
      }
      case 'externalGrant':{
        result=good(await externalGrant(db,body,listExternalAccounts));break
      }
      case 'drafts':{
        const action=z.enum(['send','cancel']).parse(body.action)
        await db.handleDraft(id(),action,s)
        result=good();break
      }
      case 'inboxes': case 'manage': {
        if(path==='inboxes' && body.group===undefined)body.group='手动创建'
        const ctx=await db.context(admin,s)
        try{ result=good(await runMail(ctx,path==='inboxes'?'inbox_create':'inbox_manage',body) as object) }
        catch(e){throw new Problem(e instanceof Error?e.message:'邮箱操作失败')}
        break
      }
      case 'test':{
        ensure(s.enabled,'服务未开启')
        ensure((await db.env.MAIL.call('domains',{})).length,'暂无可用域名')
        result=good({message:'邮件服务连接正常'});break
      }
      default: throw new Problem('接口不存在',404)
    }
    ok=true
    return result
  }finally{
    if(['keys','keys/update','keys/enable','keys/revoke','clients','clients/update','revoke','externalGrant','settings','drafts','test'].includes(path))
      await db.log(admin.name,path==='drafts'?'drafts.'+String(body.action).slice(0,12):path,ok)
  }
}
