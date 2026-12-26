import { z } from 'zod/v3'
import { authenticate, reserveCreate, type ApiKey } from './keys'
import { runMail } from './mail'
import { bodyFields } from './mail-body'
import { codeFilters, recentCode } from './codes'
import { ensure, gatewayOrigin, Problem, Store } from './store'

const id=z.coerce.number().int().positive().safe()
const listFilters=z.object({
  query:z.string().trim().min(1).max(256).optional(),
  folder:z.enum(['inbox','sent']).optional(),
  limit:id.max(50).optional(),before:id.optional(),
  unread:z.enum(['true','false']).transform(v=>v==='true').optional()
}).strict()
const send=z.object({
  accountId:z.number().int().positive().safe(),to:z.array(z.string().email()).min(1).max(50),
  subject:z.string().min(1).max(500),...bodyFields
}).strict()

async function jsonBody(req:Request) {
  ensure(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='application/json','请使用 JSON',415)
  const reader=req.body?.getReader()
  ensure(reader,'缺少请求体')
  const decoder=new TextDecoder()
  let text='',size=0
  for(;;){
    const {value,done}=await reader.read()
    if(done)break
    size+=value.length
    if(size>900000){await reader.cancel();throw new Problem('请求体超过限制',413)}
    text+=decoder.decode(value,{stream:true})
  }
  return z.record(z.unknown()).parse(JSON.parse(text+decoder.decode()))
}

export async function rest(req:Request,db:Store) {
  const url=new URL(req.url)
  const expectedOrigin=gatewayOrigin(db.env)
  ensure(!req.headers.has('Origin')||req.headers.get('Origin')===expectedOrigin,'来源不允许',403)
  const key=await authenticate(req,db)
  const settings=await db.settings()
  ensure(settings.enabled,'服务已关闭',403)
  const ctx=await db.context({...key,kind:'api',mode:'selected',accounts:[],groups:[],prefixes:[],suffixes:[],
    permissions:key.permissions.filter(p=>p!=='code')},settings)
  const sharedQuota=ctx.quota
  ctx.quota=async kind=>{
    if(kind==='create')await reserveCreate(db,key)
    await sharedQuota(kind)
  }
  // One audit entry per REST operation, including rejected scope checks.
  const audit=ctx.audit
  ctx.audit=async()=>{}
  const path=url.pathname.slice('/api/v1'.length)
  const method=req.method
  const params=Object.fromEntries(url.searchParams)
  let operation='unknown',accountId:number|undefined,ok=false
  function requireScope(name:string,permission?:ApiKey['permissions'][number]){
    operation=name
    ensure(!permission||key.permissions.includes(permission),'密钥缺少所需权限',403)
  }
  async function own(value:unknown){
    accountId=id.parse(value)
    ensure(await ctx.allowed(accountId),'邮箱不存在或无权访问',404)
    return accountId
  }
  async function invoke(name:string,args:Record<string,unknown>){
    try{return await runMail(ctx,name,args)}
    catch(e){
      if(e instanceof Problem)throw e
      if(e instanceof Error && /^(HTML |不支持此 HTML|邮件链接|链接不能|排版后|参数无效|字段格式无效|域名不可用|指定完整前缀|固定开头|连续部分|请提供正文|确认地址不匹配)/.test(e.message))
        throw new Problem(e.message)
      throw new Problem('邮箱操作未完成，请核对地址、邮件 ID 或原邮箱限制',422)
    }
  }
  async function dispatch(){
    if(method==='GET'&&path==='/domains'){
      requireScope('domains')
      return {domains:await ctx.call('domains',{})}
    }
    if(path==='/inboxes'&&method==='GET'){
      requireScope('inboxes')
      const filters=z.object({domain:z.string().trim().min(1).max(254).regex(/^[^\x00-\x1f\x7f]+$/).optional(),group:z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f\x7f]+$/).optional()}).strict().parse(params)
      // Listing a key's own addresses requires no message access.
      const boxes=await runMail({...ctx,permissions:['read']},'inbox_list',filters) as Record<string,unknown>[]
      return {inboxes:boxes.map(({id,email,name,group,unread})=>({id,email,name,group,
        ...(key.permissions.includes('read')?{unread}:{})}))}
    }
    if(method==='POST'&&path==='/inboxes'){
      requireScope('create','create')
      const body=await jsonBody(req)
      const created=await invoke('inbox_create',{group:'API创建',...body}) as {id:number}
      accountId=created.id
      return {success:true,...created}
    }
    const box=/^\/inboxes\/(\d+)(?:\/(messages|code))?$/.exec(path)
    if(box&&method==='GET'&&box[2]==='messages'){
      requireScope('messages','read')
      return {messages:await invoke('email_search',{accountId:await own(box[1]),...listFilters.parse(params)})}
    }
    const message=/^\/messages\/(\d+)$/.exec(path)
    if(method==='GET'&&message){
      requireScope('message','read')
      const fields=z.object({accountId:id}).strict().parse(params)
      return invoke('email_read',{accountId:await own(fields.accountId),emailId:id.parse(message[1])})
    }
    if(box&&method==='GET'&&box[2]==='code'){
      requireScope('code','code')
      const filters=codeFilters.parse(params)
      ensure(filters.ai!=='true'||key.ai,'此密钥未授权 AI 识别',403)
      if(filters.ai==='true')ensure(db.env.AI,'AI 不可用',503)
      return recentCode(ctx,await own(box[1]),filters,filters.ai==='true'?db.env.AI:undefined)
    }
    if(method==='POST'&&path==='/messages/send'){
      requireScope('send','send')
      const letter=send.parse(await jsonBody(req))
      await own(letter.accountId)
      return invoke('email_compose',letter)
    }
    if(box&&method==='DELETE'&&!box[2]){
      requireScope('delete','delete')
      ensure(settings.allowDelete,'已禁用删除地址',403)
      const body=z.object({confirmEmail:z.string().email()}).strict().parse(await jsonBody(req))
      return invoke('inbox_manage',{accountId:await own(box[1]),action:'delete',...body})
    }
    throw new Problem('接口不存在或方法不支持',404)
  }
  try{
    const result=await dispatch()
    ok=true
    return Response.json(result,{status:operation==='create'?201:200})
  }finally{
    await audit('api.'+operation,ok,accountId)
  }
}
