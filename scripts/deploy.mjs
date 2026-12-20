import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token,MAIL_MCP_ZONE_ID:zone}=process.env
assert(account&&token&&zone,'Missing deployment credentials')
const name='cloud-mail-mcp', hostname='mails.uov.me'
const source=readFileSync('dist/worker.mjs')
async function api(path,method='GET',body){
  const form=body instanceof FormData
  const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+'/'+path,{
    method,redirect:'error',headers:{Authorization:'Bearer '+token,...!form&&{'Content-Type':'application/json'}},
    body:form?body:JSON.stringify(body)
  })
  const data=await response.json()
  if(!response.ok||data.success===false){
    const errors=data.errors?.map(e=>String(e.code)+' '+e.message).join(', ').replaceAll(account,'[account]').replaceAll(zone,'[zone]')
    throw Error(path.split('/').slice(0,2).join('/')+' '+response.status+' '+errors?.slice(0,600))
  }
  return data.result??data
}
const domains=await api('workers/domains')
const existing=domains.find(d=>d.hostname===hostname)
assert(!existing||existing.service===name,'Hostname is already in use')
const dbName=name+'-db',kvName=name+'-oauth'
const db=(await api('d1/database?name='+dbName)).find(d=>d.name===dbName)??await api('d1/database','POST',{name:dbName})
const kv=(await api('storage/kv/namespaces?per_page=100')).find(d=>d.title===kvName)??await api('storage/kv/namespaces','POST',{title:kvName})
assert(db.uuid&&kv.id,'Missing storage bindings')
const query=async (sql,params=[])=>api('d1/database/'+db.uuid+'/query','POST',{sql,params})
for(const migration of ['001','002','003']){
  const result=await query(readFileSync('migrations/'+migration+'.sql','utf8'))
  assert(result.every(r=>r.success),'Database migration failed')
}
console.log('Gateway D1 and OAuth storage ready')
const metadata={main_module:'worker.mjs',compatibility_date:'2026-12-01',
  compatibility_flags:['nodejs_compat','global_fetch_strictly_public'],
  bindings:[{name:'AI',type:'ai'},{name:'DB',type:'d1',id:db.uuid},{name:'OAUTH_KV',type:'kv_namespace',namespace_id:kv.id},
    {name:'MAIL',type:'service',service:'cloud-mail',entrypoint:'MailMcpBridge'}]}
const upload=new FormData()
upload.set('metadata',new Blob([JSON.stringify(metadata)],{type:'application/json'}),'metadata.json')
upload.set('worker.mjs',new Blob([source],{type:'application/javascript+module'}),'worker.mjs')
const deployed=await api('workers/scripts/'+name,'PUT',upload)
console.log('Gateway deployed',deployed.deployment_id||deployed.id)
await api('workers/scripts/'+name+'/subdomain','POST',{enabled:false,previews_enabled:false})
await api('workers/scripts/'+name+'/schedules','PUT',[{cron:'15 3 * * *'}])
if(!existing)await api('workers/domains','PUT',{hostname,zone_id:zone.trim(),service:name,environment:'production',enabled:true})
console.log('Custom domain connected')
const {smoke}=await import('./smoke.mjs')
await smoke(query)
