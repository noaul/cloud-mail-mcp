import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'

// Exercises authentication and RPC only. No mailboxes are authorized or modified.
export async function smoke(query){
  const endpoint='https://mails.uov.me/mcp'
  const id=randomUUID(),key='cm_'+randomBytes(32).toString('hex')
  const hash=createHash('sha256').update(key).digest('hex')
  const request=async(method,params={})=>fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{Authorization:'Bearer '+key,Accept:'application/json, text/event-stream','Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})
  const call=async(method,params)=>{
    const r=await request(method,params)
    assert.equal(r.status,200,method+' returned HTTP '+r.status)
    const data=await r.json()
    assert(!data.error && data.result && !data.result.isError,method+' failed')
    return data.result
  }
  const policy=JSON.stringify({permissions:['read'],mode:'selected',accounts:[]})
  await query('INSERT INTO clients (id,name,kind,hash,policy,created) VALUES(?,?,?,?,?,?)',[id,'发布验证','token',hash,policy,Date.now()])
  try{
    let ready=false
    for(let i=0;i<6;i++){
      const r=await fetch('https://mails.uov.me/health',{signal:AbortSignal.timeout(8000)}).catch(()=>null)
      if(r?.ok){ready=true;break}
      await pause(3000)
    }
    assert(ready,'Health probe failed')
    await call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'release-check',version:'1'}})
    for(let i=0;i<6;i++){
      const tools=(await call('tools/list')).tools
      const create=tools.find(t=>t.name==='inbox_create')?.inputSchema.properties
      const list=tools.find(t=>t.name==='inbox_list')?.inputSchema.properties
      const send=tools.find(t=>t.name==='email_compose')?.description
      if(tools.length===11 && create?.length.minimum===2 && create?.pattern && create?.startsWith && list?.domain && list?.source && send?.includes('立即发送'))break
      assert(i<5,'Expected new mailbox filters, prefix rules and direct sending')
      await pause(2500)
    }
    console.log('PASS live prefix, filter and direct-send schemas')
    const invoke=async name=>JSON.parse((await call('tools/call',{name,arguments:{}})).content[0].text)
    assert((await invoke('domain_list')).length>0,'No service domains')
    assert((await invoke('inbox_list')).length===0,'Address isolation failure')
    console.log('PASS live initialization, 11 tools, Cloud Mail binding, zero-mailbox policy')
    await restSmoke(query,key)
  }finally{
    await query('DELETE FROM clients WHERE id=? AND hash=?',[id,hash])
    assert.equal((await request('tools/list')).status,401)
    console.log('PASS probe authorization revoked')
  }
}

// Temporary scope-free mailbox list. Never attempt a create, send or delete on production.
async function restSmoke(query,mcpKey){
  const id='api:'+randomUUID(),key='cma_'+randomBytes(32).toString('hex')
  const hash=createHash('sha256').update(key).digest('hex')
  const policy=JSON.stringify({permissions:['read'],perMinute:30,createLimit:0,ai:false})
  // During rollout successive requests can reach different Worker versions.
  // The old admin router replies 405 to REST GETs. Never retry writes or auth failures.
  const get=async(path,secret=key)=>{
    for(let i=0;;i++){
      const response=await fetch('https://mails.uov.me/api/v1/'+path,{
        headers:{Authorization:'Bearer '+secret},signal:AbortSignal.timeout(10000),redirect:'error'})
      if(response.status!==405||i===7)return response
      await response.body?.cancel()
      await pause(3000)
    }
  }
  await query('INSERT INTO api_keys VALUES(?,?,?,?,1,?)',[id,'REST 发布验证',hash,policy,Date.now()])
  try{
    for(let i=0;i<8;i++){
      const docs=await fetch('https://mails.uov.me/docs',{signal:AbortSignal.timeout(10000)})
      if(docs.ok && (await docs.text()).includes('/assets/'))break
      assert(i<7,'New public docs not ready')
      await pause(3000)
    }
    assert.equal((await get('domains',mcpKey)).status,401)
    const domains=await get('domains')
    assert.equal(domains.status,200)
    assert((await domains.json()).domains.length>0)
    const boxes=await get('inboxes')
    assert.equal(boxes.status,200)
    assert.deepEqual((await boxes.json()).inboxes,[])
    assert.equal((await get('inboxes/1/code')).status,403)
    console.log('PASS live REST docs, domains, mailbox isolation and code permission')
  }finally{
    await query('DELETE FROM api_keys WHERE id=? AND hash=?',[id,hash])
    await query('DELETE FROM api_rates WHERE id=?',[id])
    assert.equal((await get('domains')).status,401)
    console.log('PASS REST probe authorization revoked')
  }
}
