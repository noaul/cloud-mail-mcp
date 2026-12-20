import { z } from 'zod/v3'
import { digest, ensure, random, Store, today } from './store'

const policy = z.object({
  permissions: z.array(z.enum(['read','create','send','delete','code'])).min(1).max(5),
  perMinute: z.number().int().min(1).max(600),
  createLimit: z.number().int().min(0).max(10000),
  ai: z.boolean().default(false)
}).strict().refine(p=>!p.ai || p.permissions.includes('code'), 'AI 需要验证码权限')
const name = z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f\x7f]+$/)
const keyId = z.string().regex(/^api:[a-f0-9-]{36}$/)
type KeyRow = { id:string, name:string, policy:string, enabled:number, created:number }
function unpack({policy:json,enabled,...row}:KeyRow) {
  return {...row,enabled:!!enabled,...policy.parse(JSON.parse(json))}
}
export type ApiKey = ReturnType<typeof unpack>
export async function listKeys(db:Store) {
  const {results}=await db.stmt(`SELECT k.id,k.name,k.policy,k.enabled,k.created,coalesce(q.used,0) AS used
    FROM api_keys k LEFT JOIN quotas q ON q.day=? AND q.kind=k.id ORDER BY k.created DESC`,today()).all<KeyRow>()
  return results.map(unpack)
}
export async function keyAdmin(db:Store,path:string,body:Record<string,unknown>) {
  const {id:raw,name:label,enabled,...fields}=body
  if(path==='keys'){
    const id='api:'+crypto.randomUUID(), token='cma_'+random()
    await db.stmt('INSERT INTO api_keys VALUES(?,?,?,?,1,?)',id,name.parse(label),await digest(token),
      JSON.stringify(policy.parse(fields)),Date.now()).run()
    return {id,token}
  }
  const id=keyId.parse(raw)
  const stmt=path==='keys/revoke'
    ? db.stmt('DELETE FROM api_keys WHERE id=?',id)
    : path==='keys/enable'
      ? db.stmt('UPDATE api_keys SET enabled=? WHERE id=?',+z.boolean().parse(enabled),id)
      : db.stmt('UPDATE api_keys SET name=?,policy=? WHERE id=?',name.parse(label),JSON.stringify(policy.parse(fields)),id)
  ensure((await stmt.run()).meta.changes,'API 密钥不存在',404)
  return {id}
}
export async function authenticate(req:Request,db:Store){
  const token=/^Bearer (cma_[a-f0-9]{64})$/i.exec(req.headers.get('Authorization')??'')?.[1]
  ensure(token,'需要 API 密钥',401)
  const row=await db.stmt('SELECT id,name,policy,enabled,created FROM api_keys WHERE hash=? AND enabled=1',await digest(token)).first<KeyRow>()
  ensure(row,'API 密钥无效或已停用',401)
  const key=unpack(row)
  const minute=Math.floor(Date.now()/60000)
  const result=await db.stmt(`INSERT INTO api_rates VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET
    minute=excluded.minute,used=CASE WHEN minute=excluded.minute THEN used+1 ELSE 1 END
    WHERE minute<>excluded.minute OR used<? RETURNING used`,key.id,minute,key.perMinute).first()
  ensure(result,'已达到每分钟请求上限',429)
  return key
}
export async function reserveCreate(db:Store,key:ApiKey){
  ensure(key.createLimit>0,'此密钥创建额度为零',429)
  const used=await db.stmt(`INSERT INTO quotas VALUES(?,?,1) ON CONFLICT(day,kind) DO UPDATE
    SET used=used+1 WHERE used<? RETURNING used`,today(),key.id,key.createLimit).first()
  ensure(used,'已达到此密钥每日创建上限',429)
}
