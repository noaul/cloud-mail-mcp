import { z } from 'zod/v3'
import type { MailContext } from './mail'
export const origin = 'https://mails.uov.me'
export const endpoint = origin + '/mcp'
export interface Env {
  DB: D1Database
  OAUTH_KV: KVNamespace
  OAUTH_PROVIDER: import('@cloudflare/workers-oauth-provider').OAuthHelpers
  MAIL: { call(action: string, args: Record<string,unknown>): Promise<any> }
}
export const permissions = ['read','create','send','manage','attachment','delete'] as const
export const policySchema = z.object({
  permissions: z.array(z.enum(permissions)).max(6),
  mode: z.enum(['managed','selected','all']),
  accounts: z.array(z.number().int().positive().safe()).max(2000)
})
export const settingsSchema = z.object({
  enabled:z.boolean(), allowDelete:z.boolean(), defaultDomain:z.string().max(253),
  randomLength:z.number().int().min(4).max(64),
  createLimit:z.number().int().min(0).max(10000), sendLimit:z.number().int().min(0).max(10000)
}).strict()
export type Policy = z.infer<typeof policySchema>
export type Client = Policy & {id:string,name:string,kind:string,created:number}
export type Settings = z.infer<typeof settingsSchema>
export const defaults: Settings = {enabled:true,allowDelete:false,defaultDomain:'',randomLength:10,createLimit:20,sendLimit:30}
export const admin: Client = {id:'admin',name:'管理台',kind:'admin',mode:'all',accounts:[],permissions:[...permissions],created:0}
export const day = 86400000
export const today = () => Math.floor(Date.now()/day)*day
export const random = () => crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','')
export async function digest(s:string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('')
}
export class Problem extends Error { constructor(message:string,public status=400){super(message)} }
export function ensure(ok:unknown,msg='参数错误',status=400):asserts ok { if(!ok) throw new Problem(msg,status) }
type Box={id:number,managed:number,label:string}
type Draft={id:string,accountId:number,client:string,created:number,status:string,payload:string}
type Letter=Parameters<MailContext['draft']>[0]
function unpack(row:Draft) {
  const {payload,...meta}=row
  const letter: Letter=JSON.parse(payload)
  return {...meta,...letter,attachments:letter.attachments?.map(({name})=>({name}))}
}
function client(row:any):Client {
  const {policy,...info}=row
  return {...info,...policySchema.parse(JSON.parse(policy))}
}
export class Store {
  constructor(public env:Env){}
  stmt(sql:string,...args:any[]) {
    const st=this.env.DB.prepare(sql)
    return args.length?st.bind(...args):st
  }
  async settings() {
    const s=await this.stmt('SELECT value FROM settings WHERE id=1').first<string>('value')
    return s?settingsSchema.parse(JSON.parse(s)):defaults
  }
  async getClient(id:string){
    const row=await this.stmt('SELECT id,name,kind,policy,created FROM clients WHERE id=?',id).first()
    ensure(row,'授权已失效',401)
    return client(row)
  }
  async addClient(name:string,policy:Policy,hash:string|null) {
    const id=crypto.randomUUID()
    await this.stmt('INSERT INTO clients VALUES (?,?,?,?,?,?)',id,name,hash?'token':'oauth',hash,JSON.stringify(policy),Date.now()).run()
    return id
  }
  async log(name:string,tool:string,ok:boolean,id?:number){
    await this.stmt('INSERT INTO logs VALUES(?,?,?,?,?)',tool,name,+ok,id??null,Date.now()).run()
  }
  async quota(settings: Settings,kind:'create'|'send') {
    const limit=kind==='create'?settings.createLimit:settings.sendLimit
    ensure(limit>0,'此操作的每日额度为零',429)
    const used=await this.stmt('INSERT INTO quotas VALUES (?,?,1) ON CONFLICT(day,kind) DO UPDATE SET used=used+1 WHERE used<? RETURNING used',today(),kind,limit).first()
    ensure(used,'今日操作额度已用完',429)
  }
  async boxes(){
    return new Map((await this.stmt('SELECT id,managed,label FROM boxes').all<Box>()).results.map(b=>[b.id,b]))
  }
  async context(c:Client,settings:Settings):Promise<MailContext>{
    const boxes=await this.boxes()
    const allowed=async(id:number)=>c.mode==='all'||c.accounts.includes(id)||(c.mode==='managed'&&!!boxes.get(id)?.managed)
    return {
      permissions:c.permissions,settings,allowed,
      call:async(action,args)=>{
        const result=await this.env.MAIL.call(action,args)
        if(action==='delete'){
          await this.stmt('DELETE FROM boxes WHERE id=?',args.accountId).run()
          boxes.delete(Number(args.accountId))
        }
        return result
      },
      created:async({id},label)=>{
        await this.stmt('INSERT INTO boxes VALUES(?,1,?,?)',id,label,Date.now()).run()
        boxes.set(id,{id,managed:1,label})
        if(c.mode==='selected'){
          // Only the new address is added to the current policy.
          await this.stmt("UPDATE clients SET policy=json_insert(policy,'$.accounts[#]',?) WHERE id=? AND json_extract(policy,'$.mode')='selected'",id,c.id).run()
          c.accounts.push(id)
        }
      },
      group:async(id,label)=>{
        if(label===undefined)return boxes.get(id)?.label??''
        await this.stmt('INSERT INTO boxes (id,label) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label',id,label).run()
        return label
      },
      quota:k=>this.quota(settings,k),
      audit:(tool,ok,id)=>this.log(c.name,tool,ok,id),
      draft:async(letter,submit)=>{
        const payload=JSON.stringify(letter)
        ensure(new TextEncoder().encode(payload).length<=1800000,'正文和附件总量超出草稿容量')
        const id=crypto.randomUUID(), now=Date.now(), status=submit?'pending':'draft'
        // Atomically coalesce identical pending submissions from a retrying client.
        const key=c.id+':'+status+':'+await digest(payload)
        const [,inserted]=await this.env.DB.batch([
          this.stmt('INSERT INTO retries VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET id=excluded.id,expires=excluded.expires WHERE expires<=?',key,id,now+300000,now),
          this.stmt("INSERT INTO drafts SELECT ?,?,?,?,?,?,? WHERE (SELECT id FROM retries WHERE key=?)=? AND (SELECT COUNT(*) FROM drafts WHERE client=? AND status IN ('pending','draft'))<100",id,c.id,letter.accountId,status,payload,now,now,key,id,c.id)
        ])
        if(inserted.meta.changes)return {id,status}
        const prior=await this.stmt('SELECT drafts.id,status FROM retries JOIN drafts ON retries.id=drafts.id WHERE retries.key=? AND drafts.client=?',key,c.id).first()
        ensure(prior,'待处理草稿过多')
        return prior
      },
      drafts:async(action,id)=>{
        if(action==='list')return (await this.stmt('SELECT id,accountId,status,created,json_extract(payload,\'$.subject\') subject FROM drafts WHERE client=? ORDER BY created DESC LIMIT 100',c.id).all()).results
        const row=await this.stmt('SELECT * FROM drafts WHERE client=? AND id=?',c.id,id).first<Draft>()
        ensure(row && await allowed(row.accountId),'草稿不可访问')
        if(action==='status')return unpack(row)
        const status=action==='submit'?'pending':'rejected'
        ensure(row.status==='draft'||(action==='cancel'&&row.status==='pending'),'草稿已处理')
        await this.transition(row,status)
        return {id,status}
      }
    }
  }
  async transition(row:Draft,status:string){
    const r=await this.stmt('UPDATE drafts SET status=?,updated=? WHERE id=? AND status=?',status,Date.now(),row.id,row.status).run()
    ensure(r.meta.changes===1,'已处理，请刷新',409)
  }
  async decide(id:string,action:'submit'|'approve'|'reject',s:Settings) {
    const row=await this.stmt('SELECT * FROM drafts WHERE id=?',id).first<Draft>()
    ensure(row && ['pending','draft'].includes(row.status),'邮件已处理',409)
    if(action==='reject')return this.transition(row,'rejected')
    ensure(s.enabled,'服务已关闭')
    const c=await this.getClient(row.client).catch(()=>{throw new Problem('授权已撤销，无法发件',403)})
    const ctx=await this.context(c,s)
    const data:Letter=JSON.parse(row.payload)
    ensure(c.permissions.includes('send') && await ctx.allowed(row.accountId) && row.accountId===data.accountId && (!data.attachments?.length||c.permissions.includes('attachment')),'客户端授权已变更',403)
    if(action==='submit'){
      ensure(row.status==='draft','已经提交')
      await ctx.quota('send')
      return this.transition(row,'pending')
    }
    ensure(row.status==='pending','请先提交审批')
    await this.transition(row,'sending')
    const sending={...row,status:'sending'}
    try {
      const sent=await this.env.MAIL.call('send',data)
      ensure(sent?.id,'未收到发信结果')
      await this.transition(sending,'sent')
    } catch {
      await this.transition(sending,'unknown')
      throw new Problem('发信结果未确认，请查看原邮箱已发送记录，勿重复发送',502)
    }
  }
  async state(s:Settings) {
    const [domains,addresses,boxes,clients,drafts,logs,stats]=await Promise.all([
      this.env.MAIL.call('domains',{}),this.env.MAIL.call('accounts',{}),this.boxes(),
      this.stmt('SELECT id,name,kind,policy,created FROM clients ORDER BY created DESC').all(),
      this.stmt(`SELECT id,accountId,client,created,status,json_set(payload,'$.attachments',
        (SELECT json_group_array(json_object('name',json_extract(value,'$.name'))) FROM json_each(payload,'$.attachments'))) payload
        FROM drafts ORDER BY status IN ('pending','draft') DESC,created DESC LIMIT 100`).all<Draft>(),
      this.stmt('SELECT tool,client,ok,created FROM logs ORDER BY created DESC LIMIT 200').all(),
      this.stmt(`SELECT (SELECT count(*) FROM logs WHERE created>=? AND client<>'管理台') calls,
        (SELECT count(*) FROM boxes WHERE created>=?) created,
        (SELECT count(*) FROM drafts WHERE updated>=? AND status='sent') sent`,today(),today(),today()).first()
    ])
    return {settings:s,endpoint,domains,accounts:addresses.map((a:any)=>({...a,managed:!!boxes.get(a.id)?.managed,group:boxes.get(a.id)?.label??''})),
      clients:clients.results.map(client),drafts:drafts.results.map(unpack),logs:logs.results.map(l=>({...l,ok:!!l.ok})),stats}
  }
  async clean(){
    const cutoff=Date.now()-30*day
    await this.env.DB.batch([
      this.stmt('DELETE FROM logs WHERE created<?',cutoff),
      this.stmt('DELETE FROM sessions WHERE expires<?',Date.now()),
      this.stmt('DELETE FROM retries WHERE expires<?',Date.now()),
      this.stmt('DELETE FROM quotas WHERE day<?',cutoff),
      this.stmt("UPDATE drafts SET status='unknown' WHERE status='sending' AND updated<?",Date.now()-900000),
      this.stmt("DELETE FROM drafts WHERE updated<? AND status NOT IN ('pending','draft')",cutoff)
    ])
  }
}
