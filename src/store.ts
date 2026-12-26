import { z } from 'zod/v3'
import type { MailContext, DraftPatch } from './mail'
import { bodySchema, editBody, loadSignature, mailBody, type Editor } from './mail-body'
import { modes, problem } from './prefix'
import { resolveSites, sites, type SiteEnv } from './sites'
import { resolveExternalConnectors } from './external-connectors'
export const origin = sites.gateway
export const endpoint = origin + '/mcp'
export function gatewayOrigin(env?: SiteEnv) { return resolveSites(env).gateway }
export function gatewayEndpoint(env?: SiteEnv) { return gatewayOrigin(env) + '/mcp' }
export interface Env extends SiteEnv {
  AI?: Ai
  DB: D1Database
  OAUTH_KV: KVNamespace
  OAUTH_PROVIDER: import('@cloudflare/workers-oauth-provider').OAuthHelpers
  MAIL: { call(action: string, args: Record<string,unknown>): Promise<any> }
  DAMAIL_CN_KEY?: string
  DAMAIL_GLOBAL_KEY?: string
  MCP_ALLOWED_ORIGINS?: string
}
export const permissions = ['read','create','send','manage','attachment','delete'] as const
export const prefixRuleSchema = z.string().trim().toLowerCase().min(1).max(64).regex(/^[a-z0-9_.-]+$/)
export const suffixRuleSchema = prefixRuleSchema
export const groupRuleSchema = z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f\x7f]+$/)
export const policySchema = z.object({
  permissions: z.array(z.enum(permissions)).max(6).transform(items=>[...new Set(items)]),
  mode: z.enum(['managed','selected','all']),
  accounts: z.array(z.number().int().positive().safe()).max(2000).transform(items=>[...new Set(items)]),
  groups: z.array(groupRuleSchema).max(200).optional().default([]).transform(items=>[...new Set(items)]),
  prefixes: z.array(prefixRuleSchema).max(200).optional().default([]).transform(items=>[...new Set(items)]),
  suffixes: z.array(suffixRuleSchema).max(200).optional().default([]).transform(items=>[...new Set(items)])
})
export const settingsSchema = z.object({
  enabled:z.boolean(), allowDelete:z.boolean(), defaultDomain:z.string().max(253),
  randomLength:z.number().int().min(2).max(64),
  pattern:z.enum(modes).default('mixed'), startsWith:z.string().trim().toLowerCase().max(63).default(''),
  createLimit:z.number().int().min(0).max(10000), sendLimit:z.number().int().min(0).max(10000)
}).strict().superRefine((data,ctx)=>{
  const message=problem(data)
  if(message)ctx.addIssue({code:'custom',message})
})
export type Policy = z.infer<typeof policySchema>
export type Client = Policy & {id:string,name:string,kind:string,created:number}
export type Settings = z.infer<typeof settingsSchema>
export const defaults: Settings = {enabled:true,allowDelete:false,defaultDomain:'',randomLength:10,pattern:'mixed',startsWith:'',createLimit:20,sendLimit:30}
export const admin: Client = {id:'admin',name:'管理台',kind:'admin',mode:'all',accounts:[],groups:[],prefixes:[],suffixes:[],permissions:[...permissions],created:0}
export const day = 86400000
export const today = () => Math.floor(Date.now()/day)*day
export const random = () => crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','')
export async function digest(s:string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('')
}
export class Problem extends Error { constructor(message:string,public status=400){super(message)} }
export function ensure(ok:unknown,msg='参数错误',status=400):asserts ok { if(!ok) throw new Problem(msg,status) }
type Box={id:number,managed:number,label:string,source:string|null,display:string|null,default_manual?:number}
export function describeBox(box:Box|undefined, primary:boolean) {
  const source=box?.source??(primary?'primary':box?.managed?'unknown':'manual')
  const sourceName=source==='admin'?'管理台手动创建':box?.display??(primary?'主账号':box?.managed?'来源未知':'原邮箱手动创建')
  const group=box?.default_manual&&!box.label?'手动创建':box?.label??(source==='manual'?'手动创建':'')
  return {source,sourceName,group,managed:!!box?.managed}
}
export function emailPrefix(email:string) {
  const at=email.indexOf('@')
  return (at>0?email.slice(0,at):email).toLowerCase()
}
export function emailSuffix(email:string) {
  const at=email.indexOf('@')
  return (at>0?email.slice(at+1):'').toLowerCase()
}
export function matchesPolicyRules(account:{email:string,primary?:boolean},group:string,policy:Pick<Policy,'groups'|'prefixes'|'suffixes'>) {
  if(account.primary)return false
  if(policy.groups.length && group && policy.groups.includes(group))return true
  if(policy.prefixes.length){
    const local=emailPrefix(account.email)
    if(policy.prefixes.some(p=>local.startsWith(p)))return true
  }
  if(policy.suffixes.length){
    const domain=emailSuffix(account.email)
    if(policy.suffixes.some(s=>domain.endsWith(s)))return true
  }
  return false
}
type Draft={id:string,accountId:number,client:string,created:number,updated:number,status:string,payload:string}
type Letter=Parameters<MailContext['draft']>[0]
function unpack(row:Draft) {
  const {payload,updated,...meta}=row
  const {editor,...letter}: Letter & {editor?:Editor}=JSON.parse(payload)
  return {...meta,revision:updated,...letter,...(editor?{editor:{input:editor.input}}:{}),attachments:letter.attachments?.map(({name})=>({name}))}
}
function client(row:any):Client {
  const {policy,...info}=row
  return {...info,...policySchema.parse(JSON.parse(policy))}
}
export class Store {
  constructor(public env:Env){}
  async externalEnv():Promise<Env>{
    return (await resolveExternalConnectors(this.env)).env
  }
  async externalStore():Promise<Store>{
    return new Store(await this.externalEnv())
  }
  stmt(sql:string,...args:any[]) {
    const st=this.env.DB.prepare(sql)
    return args.length?st.bind(...args):st
  }
  async settings() {
    const row=await this.stmt('SELECT s.value,p.pattern,p.fixed,p.size FROM settings s LEFT JOIN prefix_options p ON p.id=s.id WHERE s.id=1').first<{value:string,pattern:string|null,fixed:string|null,size:number|null}>()
    if(!row)return defaults
    const base=JSON.parse(row.value)
    return settingsSchema.parse({...base,pattern:row.pattern??'mixed',startsWith:row.fixed??'',randomLength:row.size??base.randomLength})
  }
  async saveSettings({pattern,startsWith,...base}:Settings) {
    // Older Worker versions validate the original settings JSON strictly.
    await this.env.DB.batch([
      this.stmt('INSERT OR REPLACE INTO settings VALUES(1,?)',JSON.stringify({...base,randomLength:Math.max(4,base.randomLength)})),
      this.stmt('INSERT OR REPLACE INTO prefix_options VALUES(1,?,?,?)',pattern,startsWith,base.randomLength)
    ])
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
  async revokeClient(id:string) {
    try {
      await this.env.DB.batch([
        this.stmt('DELETE FROM clients WHERE id=?',id),
        this.stmt('DELETE FROM external_grants WHERE client=?',id)
      ])
    } catch(e) {
      if(!(e instanceof Error) || !/no such table:\s*external_grants/i.test(e.message)) throw e
      await this.stmt('DELETE FROM clients WHERE id=?',id).run()
    }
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
    return new Map((await this.stmt('SELECT b.id,b.managed,b.label,o.source,o.display,o.default_manual FROM boxes b LEFT JOIN box_origins o ON o.id=b.id').all<Box>()).results.map(b=>[b.id,b]))
  }
  async listAccounts(){
    const [addresses,boxes]=await Promise.all([this.env.MAIL.call('accounts',{}),this.boxes()])
    ensure(Array.isArray(addresses),'自建邮箱列表不可用',502)
    return addresses.map((a:any)=>({...a,...describeBox(boxes.get(a.id),!!a.primary)})) as {
      id:number,email:string,name?:string,primary:boolean,unread?:number,source:string,sourceName:string,group:string,managed:boolean
    }[]
  }
  async context(c:Client,settings:Settings):Promise<MailContext>{
    const boxes=await this.boxes()
    type AccountInfo={id:number,email:string,primary:boolean}
    let accountMap:Map<number,AccountInfo>|null=null
    let accountsPromise:Promise<any>|null=null
    const indexAccounts=(rows:unknown)=>{
      if(!Array.isArray(rows))return new Map<number,AccountInfo>()
      const map=new Map<number,AccountInfo>()
      for(const row of rows){
        if(row && typeof row==='object' && typeof (row as any).id==='number' && typeof (row as any).email==='string'){
          map.set((row as any).id,{id:(row as any).id,email:(row as any).email,primary:!!(row as any).primary})
        }
      }
      accountMap=map
      return map
    }
    const ensureAccounts=async()=>{
      if(accountMap)return accountMap
      accountsPromise??=this.env.MAIL.call('accounts',{})
      try{
        return indexAccounts(await accountsPromise)
      }finally{
        accountsPromise=null
      }
    }
    const allowed=async(id:number)=>{
      if(c.kind==='api')return boxes.get(id)?.source===c.id
      if(c.mode==='all')return true
      if(c.accounts.includes(id))return true
      if(c.mode==='managed' && !!boxes.get(id)?.managed)return true
      if(!c.groups.length && !c.prefixes.length && !c.suffixes.length)return false
      const acc=(await ensureAccounts()).get(id)
      if(!acc)return false
      const {group}=describeBox(boxes.get(id),acc.primary)
      return matchesPolicyRules(acc,group,c)
    }
    return {
      permissions:c.permissions,settings,allowed,
      call:async(action,args)=>{
        const result=await this.env.MAIL.call(action,args)
        if(action==='accounts')indexAccounts(result)
        if(action==='delete'){
          await this.env.DB.batch([this.stmt('DELETE FROM boxes WHERE id=?',args.accountId),this.stmt('DELETE FROM mail_signatures WHERE account=?',String(args.accountId)),
            this.stmt('DELETE FROM box_origins WHERE id=?',args.accountId),this.stmt('DELETE FROM box_usage WHERE accountId=?',args.accountId)])
          boxes.delete(Number(args.accountId))
          accountMap?.delete(Number(args.accountId))
        }
        return result
      },
      created:async({id,email},label)=>{
        await this.env.DB.batch([
          this.stmt('INSERT INTO boxes VALUES(?,?,?,?)',id,+(c.kind!=='api'),label,Date.now()),
          this.stmt('INSERT OR REPLACE INTO box_origins (id,source,display) VALUES(?,?,?)',id,c.id,c.name)
        ])
        boxes.set(id,{id,managed:+(c.kind!=='api'),label,source:c.id,display:c.name})
        if(accountMap)accountMap.set(id,{id,email,primary:false})
        if(c.kind!=='api' && c.mode==='selected' && !c.accounts.includes(id)){
          // Only the new address is added to the current policy.
          await this.stmt("UPDATE clients SET policy=json_insert(policy,'$.accounts[#]',?) WHERE id=? AND json_extract(policy,'$.mode')='selected'",id,c.id).run()
          c.accounts.push(id)
        }
      },
      source:(id,primary)=>{
        const source=describeBox(boxes.get(id),primary).source
        return source.startsWith('legacy:')?'legacy':source
      },
      group:async(id,label,primary=false)=>{
        if(label===undefined)return describeBox(boxes.get(id),primary).group
        await this.env.DB.batch([
          this.stmt('INSERT INTO boxes (id,label) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label',id,label),
          this.stmt('UPDATE box_origins SET default_manual=0 WHERE id=?',id)
        ])
        const prev=boxes.get(id)
        boxes.set(id,prev?{...prev,label,default_manual:0}:{id,managed:0,label,source:null,display:null,default_manual:0})
        return label
      },
      quota:k=>this.quota(settings,k),
      audit:async(tool,ok,id)=>{
        if(!ok||!id||c.id==='admin')return this.log(c.name,tool,ok,id)
        const now=Date.now()
        await this.env.DB.batch([
          this.stmt('INSERT INTO logs VALUES(?,?,?,?,?)',tool,c.name,1,id,now),
          this.stmt('INSERT INTO box_usage (accountId,source,display,lastUsed) VALUES(?,?,?,?) ON CONFLICT(accountId,source) DO UPDATE SET lastUsed=max(lastUsed,excluded.lastUsed)',id,c.id,c.name,now)
        ])
      },
      signature:id=>loadSignature(this.env.DB,String(id)),
      updateDraft:async(id,patch,revision)=>{
        const row=await this.stmt('SELECT * FROM drafts WHERE client=? AND id=?',c.id,id).first<Draft>()
        ensure(row && await allowed(row.accountId),'草稿不可访问')
        return this.editDraft(row,patch,revision)
      },
      draft:async(letter,submit,editor)=>{
        const payload=JSON.stringify(editor?{...letter,editor}:letter)
        ensure(new TextEncoder().encode(payload).length<=1800000,'正文和附件总量超出草稿容量')
        const id=crypto.randomUUID(), now=Date.now(), status=submit?'sending':'draft'
        // Atomically coalesce identical submissions from a retrying client.
        const key=c.id+':'+status+':'+await digest(payload)
        const [,inserted]=await this.env.DB.batch([
          this.stmt('INSERT INTO retries VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET id=excluded.id,expires=excluded.expires WHERE expires<=?',key,id,now+300000,now),
          this.stmt("INSERT INTO drafts SELECT ?,?,?,?,?,?,? WHERE (SELECT id FROM retries WHERE key=?)=? AND (?='sending' OR (SELECT COUNT(*) FROM drafts WHERE client=? AND status IN ('pending','draft'))<100)",id,c.id,letter.accountId,status,payload,now,now,key,id,status,c.id)
        ])
        if(inserted.meta.changes){
          if(!submit)return {id,status,revision:now}
          return this.deliver({id,accountId:letter.accountId,client:c.id,status,created:now,updated:now,payload})
        }
        const prior=await this.stmt(`SELECT drafts.id,status,updated revision FROM retries JOIN drafts ON retries.id=drafts.id WHERE retries.key=? AND drafts.client=?`,key,c.id).first()
        ensure(prior,'待处理草稿过多')
        return prior.status==='draft' ? prior : {id:prior.id,status:prior.status}
      },
      drafts:async(action,id,revision)=>{
        if(action==='list')return (await this.stmt('SELECT id,accountId,status,created,updated revision,json_extract(payload,\'$.subject\') subject FROM drafts WHERE client=? ORDER BY created DESC LIMIT 100',c.id).all()).results
        const row=await this.stmt('SELECT * FROM drafts WHERE client=? AND id=?',c.id,id).first<Draft>()
        ensure(row && await allowed(row.accountId),'草稿不可访问')
        if(action==='status')return unpack(row)
        ensure(revision===undefined || row.updated===revision,'草稿已变更，请重新确认',409)
        ensure(row.status==='draft'||row.status==='pending','草稿已处理')
        if(action==='cancel'){
          await this.transition(row,'rejected')
          return {id,status:'rejected'}
        }
        await this.transition(row,'sending')
        return this.deliver({...row,status:'sending'})
      }
    }
  }
  async editDraft(row:Draft,patch:DraftPatch,revision?:number) {
    ensure(['draft','pending'].includes(row.status),'草稿已处理',409)
    ensure(revision===undefined || row.updated===revision,'草稿已变更，请重新确认',409)
    const letter:Letter & {editor?:Editor}=JSON.parse(row.payload)
    const {to,subject,...change}=patch
    if(to)letter.to=to
    if(subject)letter.subject=subject
    if(Object.keys(change).length){
      const previous=letter.editor
      ensure(previous || !letter.html || change.html!==undefined || change.text!==undefined,'旧版富文本草稿请同时提供新正文')
      const input=editBody(previous?.input ?? {text:letter.text},change)
      if(!input.heading)delete input.heading
      if(!change.template && change.fontFamily && change.bodyFontSize && change.headingFontSize && change.lineHeight)
        delete input.template
      const quote=previous?.quote ?? ''
      const signature=input.includeSignature===false ? '' : previous && change.includeSignature===undefined
        ? previous.signature : await loadSignature(this.env.DB,String(row.accountId))
      ensure(input.html || input.text?.trim() || quote || letter.attachments?.length,'请提供正文或附件')
      const body=mailBody(bodySchema.parse(input),quote,signature)
      ensure(body.text.length<=200000 && (body.text.trim() || (!body.html && letter.attachments?.length)),'请检查正文长度或附件')
      Object.assign(letter,{text:body.text,html:body.html,editor:{input,quote,signature}})
    }
    const payload=JSON.stringify(letter)
    ensure(new TextEncoder().encode(payload).length<=1800000,'正文和附件总量超出草稿容量')
    const next=Math.max(Date.now(),row.updated+1)
    const [,result]=await this.env.DB.batch([
      this.stmt('DELETE FROM retries WHERE id=? AND EXISTS (SELECT 1 FROM drafts WHERE id=? AND status=? AND updated=?)',row.id,row.id,row.status,row.updated),
      this.stmt('UPDATE drafts SET payload=?,updated=? WHERE id=? AND status=? AND updated=?',payload,next,row.id,row.status,row.updated)
    ])
    ensure(result.meta.changes===1,'草稿已变更，请刷新',409)
    return {id:row.id,status:row.status,revision:next}
  }
  async transition(row:Draft,status:string){
    const updated=Math.max(Date.now(),row.updated+1)
    const r=await this.stmt('UPDATE drafts SET status=?,updated=? WHERE id=? AND status=? AND updated=?',status,updated,row.id,row.status,row.updated).run()
    ensure(r.meta.changes===1,'草稿已变更，请刷新',409)
    row.updated=updated
  }
  async deliver(row:Draft){
    // Only the caller that acquired the sending state may contact the provider.
    try {
      const {editor:_,...letter}=JSON.parse(row.payload)
      const sent=await this.env.MAIL.call('send',letter)
      ensure(sent?.id,'未收到发信结果')
      await this.transition(row,'sent')
      return {id:row.id,status:'sent'}
    } catch {
      await this.transition(row,'unknown')
      return {id:row.id,status:'unknown'}
    }
  }
  async handleDraft(id:string,action:'send'|'cancel'|'update',s:Settings,revision?:number,patch?:DraftPatch) {
    const row=await this.stmt('SELECT * FROM drafts WHERE id=?',id).first<Draft>()
    ensure(row && ['pending','draft'].includes(row.status),'邮件已处理',409)
    ensure(revision===undefined || row.updated===revision,'草稿已变更，请重新确认',409)
    if(action==='cancel')return this.transition(row,'rejected')
    ensure(s.enabled,'服务已关闭')
    const c=row.client==='admin'?admin:await this.getClient(row.client).catch(()=>{throw new Problem('授权已撤销，无法发件',403)})
    const ctx=await this.context(c,s)
    const data:Letter=JSON.parse(row.payload)
    ensure(c.permissions.includes('send') && await ctx.allowed(row.accountId) && row.accountId===data.accountId && (!data.attachments?.length||c.permissions.includes('attachment')),'客户端授权已变更',403)
    if(action==='update' && patch)return this.editDraft(row,patch,revision)
    ensure(action==='send')
    await this.quota(s,'send')
    await this.transition(row,'sending')
    const result=await this.deliver({...row,status:'sending'})
    ensure(result.status==='sent','发信结果未确认，请查看原邮箱已发送记录，勿重复发送',502)
  }
  async state(s:Settings) {
    const [domains,addresses,boxes,clients,drafts,logs,stats,usage]=await Promise.all([
      this.env.MAIL.call('domains',{}),this.env.MAIL.call('accounts',{}),this.boxes(),
      this.stmt('SELECT id,name,kind,policy,created FROM clients ORDER BY created DESC').all(),
      this.stmt(`SELECT id,accountId,client,created,updated,status,json_set(payload,'$.attachments',
        (SELECT json_group_array(json_object('name',json_extract(value,'$.name'))) FROM json_each(payload,'$.attachments'))) payload
        FROM drafts ORDER BY status IN ('pending','draft') DESC,created DESC LIMIT 100`).all<Draft>(),
      this.stmt('SELECT tool,client,ok,created FROM logs ORDER BY created DESC LIMIT 200').all(),
      this.stmt(`SELECT (SELECT count(*) FROM logs WHERE created>=? AND client<>'管理台') calls,
        (SELECT count(*) FROM boxes WHERE created>=?) created,
        (SELECT count(*) FROM drafts WHERE updated>=? AND status='sent') sent`,today(),today(),today()).first(),
      this.stmt('SELECT accountId,source,display FROM box_usage WHERE lastUsed>=?',Date.now()-30*day).all<{accountId:number,source:string,display:string}>()
    ])
    const callers=new Map<number,{id:string,name:string}[]>()
    for(const row of usage.results){
      const entries=callers.get(row.accountId)??[]
      entries.push({id:row.source,name:row.display})
      callers.set(row.accountId,entries)
    }
    const envSites=resolveSites(this.env)
    const {connectors}=await resolveExternalConnectors(this.env)
    return {settings:s,endpoint:envSites.gateway+'/mcp',portals:{cn:connectors.cn.origin,global:connectors.global.origin},domains,accounts:addresses.map((a:any)=>({...a,...describeBox(boxes.get(a.id),a.primary),callers:callers.get(a.id)??[]})),
      clients:clients.results.map(client),drafts:drafts.results.map(unpack),logs:logs.results.map(l=>({...l,ok:!!l.ok})),stats}
  }
  async clean(){
    const cutoff=Date.now()-30*day
    await this.env.DB.batch([
      this.stmt('DELETE FROM logs WHERE created<?',cutoff),
      this.stmt('DELETE FROM box_usage WHERE lastUsed<?',cutoff),
      this.stmt('DELETE FROM sessions WHERE expires<?',Date.now()),
      this.stmt('DELETE FROM retries WHERE expires<?',Date.now()),
      this.stmt('DELETE FROM quotas WHERE day<?',cutoff),
      this.stmt('DELETE FROM api_rates WHERE id NOT IN (SELECT id FROM api_keys)'),
      this.stmt("UPDATE drafts SET status='unknown' WHERE status='sending' AND updated<?",Date.now()-900000),
      this.stmt("DELETE FROM drafts WHERE updated<? AND status NOT IN ('pending','draft')",cutoff)
    ])
    try {
      await this.stmt('DELETE FROM external_grants WHERE client NOT IN (SELECT id FROM clients)').run()
    } catch(e) {
      if(!(e instanceof Error) || !/no such table:\s*external_grants/i.test(e.message)) throw e
    }
  }
}
