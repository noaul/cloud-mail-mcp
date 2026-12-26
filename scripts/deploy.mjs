import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {bundle} from './build.mjs'
const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token,MAIL_MCP_ZONE_ID:zone}=process.env
assert(account&&token&&zone,'Missing deployment credentials')
const name=process.env.MAIL_MCP_WORKER_NAME?.trim() || 'cloud-mail-mcp'
const mailService=process.env.MAIL_SERVICE_NAME?.trim() || 'cloud-mail'
async function api(path,method='GET',body){
  const form=body instanceof FormData
  const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+'/'+path,{
    method,redirect:'error',headers:{Authorization:'Bearer '+token,...!form&&{'Content-Type':'application/json'}},
    body:form?body:JSON.stringify(body)
  })
  const data=await response.json()
  if(!response.ok||data.success===false){
    const errors=data.errors?.map(e=>String(e.code)+' '+e.message).join(', ').replaceAll(account,'[account]').replaceAll(zone,'[zone]')
    const err=Error(path.split('/').slice(0,2).join('/')+' '+response.status+' '+errors?.slice(0,600))
    err.status=response.status
    throw err
  }
  return data.result??data
}
function normalizeOrigin(raw,label){
  const value=raw?.trim()
  if(!value)return ''
  const parsed=new URL(value)
  assert(parsed.protocol==='https:'&&!parsed.username&&!parsed.password&&parsed.pathname==='/'&&!parsed.search&&!parsed.hash,'Invalid '+label)
  return parsed.origin
}
const domains=await api('workers/domains')
const candidates=domains.filter(d=>d.service===name && d.zone_id===zone.trim() && d.hostname.startsWith('mails.'))
const hostname=(process.env.MAIL_MCP_HOSTNAME?.trim() || (candidates.length===1 && candidates[0].hostname) || '').toLowerCase()
assert(hostname && /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(hostname),'Set MAIL_MCP_HOSTNAME to the gateway host in the configured zone')
const existing=domains.find(d=>d.hostname===hostname)
const defaultZone=hostname.startsWith('mails.') ? hostname.slice('mails.'.length) : hostname.split('.').slice(1).join('.')
const mailZone=process.env.MAIL_ZONE?.trim().toLowerCase() || defaultZone
assert(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(mailZone),'Invalid MAIL_ZONE')
const explicitVars={
  GATEWAY_ORIGIN:normalizeOrigin(process.env.GATEWAY_ORIGIN,'GATEWAY_ORIGIN') || (!hostname.startsWith('mails.') ? `https://${hostname}` : ''),
  MAIL_ORIGIN:normalizeOrigin(process.env.MAIL_ORIGIN,'MAIL_ORIGIN'),
  DAMAIL_CN_ORIGIN:normalizeOrigin(process.env.DAMAIL_CN_ORIGIN,'DAMAIL_CN_ORIGIN'),
  DAMAIL_GLOBAL_ORIGIN:normalizeOrigin(process.env.DAMAIL_GLOBAL_ORIGIN,'DAMAIL_GLOBAL_ORIGIN'),
}
assert(hostname.startsWith('mails.') || explicitVars.MAIL_ORIGIN,'Set MAIL_ORIGIN when MAIL_MCP_HOSTNAME does not start with mails.')
const source=await bundle(mailZone)
assert(!existing||existing.service===name,'Hostname is already in use')
const dbName=name+'-db',kvName=name+'-oauth'
const db=(await api('d1/database?name='+dbName)).find(d=>d.name===dbName)??await api('d1/database','POST',{name:dbName})
const kv=(await api('storage/kv/namespaces?per_page=100')).find(d=>d.title===kvName)??await api('storage/kv/namespaces','POST',{title:kvName})
assert(db.uuid&&kv.id,'Missing storage bindings')
const query=async (sql,params=[])=>api('d1/database/'+db.uuid+'/query','POST',{sql,params})
const connectors=['DAMAIL_CN_KEY','DAMAIL_GLOBAL_KEY']
let bindings=new Map()
try{
  const previous=await api('workers/scripts/'+name+'/deployments')
  const active=previous.deployments?.[0]?.versions??[]
  if(active.length>0){
    assert.equal(active.length,1,'Expected one active Worker version for rollback')
    console.log('Rollback version:',active[0].version_id)
  }else{
    console.log('First-time deployment: no active Worker version yet')
  }
  const current=await api('workers/scripts/'+name+'/settings')
  bindings=new Map((current.bindings??[]).map(b=>[b.name,b]))
}catch(err){
  if(err?.status!==404)throw err
  console.log('First-time deployment: Worker does not exist yet')
}
const secrets=[]
const enabledRegions=[]
for(const key of connectors){
  const value=process.env[key]?.trim()
  if(value){
    assert(/^dm_\S{16,}$/.test(value),'Invalid '+key)
    secrets.push({name:key,type:'secret_text',text:value})
    enabledRegions.push(key==='DAMAIL_CN_KEY'?'cn':'global')
  }else if(bindings.get(key)?.type==='secret_text'){
    secrets.push({name:key,type:'inherit'})
    enabledRegions.push(key==='DAMAIL_CN_KEY'?'cn':'global')
  }
}
console.log('DaMail connectors:',enabledRegions.length?enabledRegions.join(', '):'none (self-hosted only)')
const siteBindings=[]
const resolvedVars={}
for(const [key,value] of Object.entries(explicitVars)){
  const existingBinding=bindings.get(key)
  const finalValue=value || (existingBinding?.type==='plain_text' && typeof existingBinding.text==='string' ? existingBinding.text.trim() : '')
  if(finalValue){
    resolvedVars[key]=finalValue
    siteBindings.push({name:key,type:'plain_text',text:finalValue})
  }
}
const sites={
  gateway:resolvedVars.GATEWAY_ORIGIN || `https://${hostname}`,
  mail:resolvedVars.MAIL_ORIGIN || `https://mail.${mailZone}`,
  cn:resolvedVars.DAMAIL_CN_ORIGIN || `https://damail.${mailZone}`,
  global:resolvedVars.DAMAIL_GLOBAL_ORIGIN || `https://dmails.${mailZone}`,
}
for(const migration of ['001','002','003','004','005','006']){
  const result=await query(readFileSync('migrations/'+migration+'.sql','utf8'))
  assert(result.every(r=>r.success),'Database migration failed')
}
console.log('Gateway D1 and OAuth storage ready')
const metadata={main_module:'worker.mjs',compatibility_date:'2026-12-01',
  compatibility_flags:['nodejs_compat','global_fetch_strictly_public'],
  bindings:[{name:'AI',type:'ai'},{name:'DB',type:'d1',id:db.uuid},{name:'OAUTH_KV',type:'kv_namespace',namespace_id:kv.id},
    {name:'MAIL',type:'service',service:mailService,entrypoint:'MailMcpBridge'},...siteBindings,...secrets]}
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
await smoke(query,sites)
