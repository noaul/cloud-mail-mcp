import { z } from 'zod/v3'
import { admin, day, digest, ensure, origin, policySchema, Problem, random, settingsSchema, Store } from './store'
import { bodySchema, loadSignature, mailBody } from './mail-body'
import { draftPatch, runMail } from './mail'
import { keyAdmin, listKeys } from './keys'
import { listExternalAccounts } from './damail'
import { externalGrant, externalList } from './external-grants'
import {
  connectDaMailWithLogin,
  getExternalConnectorStatuses,
  handleExternalConfig,
} from './external-connectors'
import { cleanupUnapprovedOAuthClients } from './oauth-compat'

import { resolveSites } from './sites'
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
export function sameOrigin(req:Request,expectedOrigin=origin){
  ensure(req.headers.get('Origin')===expectedOrigin,'来源不允许',403)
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
  const { gateway: currentOrigin, mail: mailOrigin }=resolveSites(db.env)
  const url=new URL(req.url)
  if(url.pathname==='/admin/login'&&req.method==='GET'){
    const target=new URL(url.searchParams.get('return')||'/',currentOrigin)
    const dest=target.href===currentOrigin+'/#/api' ? '/#/api' :
      target.origin===currentOrigin&&target.pathname==='/oauth/authorize'?target.pathname+target.search:'/'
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
    return Response.json(await externalList(await db.externalStore(),listExternalAccounts))
  }
  if(req.method==='GET'&&path==='externalConfig'){
    ensure(await logged(req,db),'请先登录',401)
    return Response.json({connectors:await getExternalConnectorStatuses(db.env)})
  }
  ensure(req.method==='POST','不支持的操作',405)
  sameOrigin(req,resolveSites(db.env).gateway)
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
  const policy=()=>{
    const p=policySchema.parse(body)
    if(p.mode==='all' || !p.permissions.length)return {...p,accounts:[],groups:[],prefixes:[],suffixes:[]}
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
      case 'oauth/cleanup':{
        const summary=await cleanupUnapprovedOAuthClients(db.env,{minAgeSeconds:0})
        result=good(summary);break
      }
      case 'externalList':{
        result=good(await externalList(await db.externalStore(),listExternalAccounts));break
      }
      case 'externalConfig':{
        result=good(await handleExternalConfig(db.env,body));break
      }
      case 'externalConnect':{
        result=good(await connectDaMailWithLogin(db.env,body));break
      }
      case 'externalGrant':{
        result=good(await externalGrant(await db.externalStore(),body,listExternalAccounts));break
      }
      case 'drafts':{
        const action=z.enum(['create','update','send','cancel','preview']).parse(body.action)
        const revision=z.number().int().positive().optional().parse(body.revision)
        try{
          if(action==='preview'){
            const input=bodySchema.strict().parse(body.input)
            const account=z.number().int().positive().parse(body.accountId)
            const signature=await loadSignature(db.env.DB,String(account))
            let quote=''
            if(body.id){
              const row=await db.stmt('SELECT accountId,updated,payload FROM drafts WHERE id=?',id()).first<{accountId:number,updated:number,payload:string}>()
              ensure(row && row.accountId===account && row.updated===revision,'草稿已变更，请刷新',409)
              quote=JSON.parse(row.payload).editor?.quote ?? ''
            }
            result=good(mailBody(input,quote,signature))
          }else if(action==='create'){
            const ctx=await db.context(admin,s)
            const fields=z.record(z.unknown()).parse(body.fields)
            ensure((await db.env.MAIL.call('accounts',{})).some((a:{id:number})=>a.id===fields.accountId),'发件邮箱不存在')
            result=good(await runMail(ctx,'email_draft',{...fields,action:'create'}) as object)
          }else{
            ensure(revision,'请刷新后确认草稿版本')
            result=good(await db.handleDraft(id(),action,s,revision,action==='update'?draftPatch.parse(body.fields):undefined) ?? {})
          }
        }catch(e){
          if(e instanceof Problem || e instanceof z.ZodError)throw e
          throw new Problem(e instanceof Error ? e.message : '草稿处理失败')
        }
        break
      }
      case 'signatures':{
        const account=z.string().regex(/^(?:(?:cn|global):)?[1-9]\d*$/).parse(body.account)
        const value=z.string().trim().max(2000).optional().parse(body.signature)
        if(value!==undefined){
          const accounts=account.includes(':')?(await listExternalAccounts(await db.externalEnv())).accounts:await db.env.MAIL.call('accounts',{})
          ensure(accounts.some((a:{id:number|string})=>String(a.id)===account),'邮箱不存在')
          if(value)await db.stmt('INSERT OR REPLACE INTO mail_signatures VALUES(?,?)',account,value).run()
          else await db.stmt('DELETE FROM mail_signatures WHERE account=?',account).run()
        }
        result=good({signature:await loadSignature(db.env.DB,account)});break
      }
      case 'inboxes': case 'manage': {
        if(path==='inboxes' && body.group===undefined)body.group='手动创建'
        const ctx=await db.context(admin,s)
        try{ result=good(await runMail(ctx,path==='inboxes'?'inbox_create':'inbox_manage',body) as object) }
        catch(e){throw new Problem(e instanceof Error?e.message:'邮箱操作失败')}
        break
      }
      case 'inboxes/batch':{
        const parsed=z.object({
          items:z.array(z.object({
            prefix:z.string().trim().min(2).max(64),
            domain:z.string().trim().min(1).max(253).optional()
          }).strict()).min(1).max(25),
          name:z.string().trim().max(30).optional(),
          group:z.string().trim().max(64).optional()
        }).strict().parse(body)
        const group=parsed.group!==undefined?parsed.group:'手动创建'
        const name=parsed.name||undefined
        const baseCtx=await db.context(admin,s)
        let cachedDomains:Promise<any>|undefined
        const ctx={...baseCtx,call:(action:string,args:Record<string,unknown>)=>{
          if(action==='domains')return cachedDomains??=baseCtx.call(action,args)
          return baseCtx.call(action,args)
        }}
        const seen=new Set<string>()
        const created:{id:number,email:string,name:string,group:string}[]=[]
        const failed:{prefix:string,domain:string,error:string}[]=[]
        for(const item of parsed.items){
          const dom=(item.domain??s.defaultDomain).toLowerCase()
          const key=item.prefix.toLowerCase()+'@'+dom
          if(seen.has(key))continue
          seen.add(key)
          try{
            const row=await runMail(ctx,'inbox_create',{
              prefix:item.prefix,
              ...(item.domain?{domain:item.domain}:{}),
              ...(name?{name}:{}),
              group
            }) as {id:number,email:string,name:string,group:string}
            created.push(row)
          }catch(e){
            const msg=e instanceof Error?e.message:'创建失败'
            failed.push({prefix:item.prefix,domain:dom,error:msg})
            if(/禁用|额度/.test(msg))break
          }
        }
        if(!created.length&&failed.length)throw new Problem(failed[0]!.error)
        result=good({created,failed});break
      }
      case 'manage/batch':{
        const parsed=z.discriminatedUnion('action',[
          z.object({
            action:z.literal('group'),
            accountIds:z.array(z.number().int().positive().safe()).min(1).max(50),
            group:z.string().trim().max(64)
          }).strict(),
          z.object({
            action:z.literal('rename'),
            accountIds:z.array(z.number().int().positive().safe()).min(1).max(50),
            name:z.string().trim().min(1).max(30)
          }).strict(),
          z.object({
            action:z.literal('delete'),
            items:z.array(z.object({
              accountId:z.number().int().positive().safe(),
              confirmEmail:z.string().max(254).email()
            }).strict()).min(1).max(25)
          }).strict()
        ]).parse(body)
        const baseCtx=await db.context(admin,s)
        let cachedAccounts:Promise<any>|undefined
        const ctx={...baseCtx,call:(action:string,args:Record<string,unknown>)=>{
          if(action==='accounts')return cachedAccounts??=baseCtx.call(action,args)
          return baseCtx.call(action,args)
        }}
        const succeeded:number[]=[]
        const failed:{accountId:number,error:string}[]=[]
        const entries=parsed.action==='delete'
          ? parsed.items.map(it=>({accountId:it.accountId,payload:{action:'delete' as const,accountId:it.accountId,confirmEmail:it.confirmEmail}}))
          : parsed.accountIds.map(accountId=>({
              accountId,
              payload:parsed.action==='group'
                ? {action:'group' as const,accountId,group:parsed.group}
                : {action:'rename' as const,accountId,name:parsed.name}
            }))
        const seen=new Set<number>()
        for(const entry of entries){
          if(seen.has(entry.accountId))continue
          seen.add(entry.accountId)
          try{
            await runMail(ctx,'inbox_manage',entry.payload)
            succeeded.push(entry.accountId)
          }catch(e){
            const msg=e instanceof Error?e.message:'操作失败'
            failed.push({accountId:entry.accountId,error:msg})
            if(/禁用/.test(msg))break
          }
        }
        if(!succeeded.length&&failed.length)throw new Problem(failed[0]!.error)
        result=good({succeeded,failed});break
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
    if(['keys','keys/update','keys/enable','keys/revoke','clients','clients/update','revoke','oauth/cleanup','externalGrant','externalConfig','externalConnect','settings','signatures','drafts','test'].includes(path))
      await db.log(admin.name,path==='drafts'?'drafts.'+String(body.action).slice(0,12):path==='externalConfig'?'externalConfig.'+String(body.action).slice(0,12):path,ok)
  }
}
