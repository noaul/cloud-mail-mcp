import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'

// Short-lived read-only probes. Never print mailbox data or change messages.
export async function smoke(query,sites){
  const endpoint=sites.gateway+'/mcp'
  const id=randomUUID(),key='cm_'+randomBytes(32).toString('hex')
  const hash=createHash('sha256').update(key).digest('hex')
  const request=async(method,params={})=>fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{Authorization:'Bearer '+key,Accept:'application/json, text/event-stream','Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})
  const call=async(method,params)=>{
    const r=await request(method,params)
    assert.equal(r.status,200,method+' returned HTTP '+r.status)
    const data=await r.json()
    if(data.error || !data.result || data.result.isError){
      const msg=String(data.error?.message??data.result?.content?.[0]?.text??'')
      const reason=msg.match(/请求失败 \(\d{3}\)|未授权|超时|连接失败|重定向|格式异常|格式无效|参数无效|未配置|Invalid arguments|not found|Too many subrequests|Too many API requests/i)?.[0]??'unknown'
      const region=params?.arguments?.accountId?.split(':')[0]
      throw Error([params?.name??method,region,reason,Number.isInteger(data.error?.code)?data.error.code:''].filter(Boolean).join(' '))
    }
    return data.result
  }
  const policy=JSON.stringify({permissions:['read'],mode:'selected',accounts:[]})
  await query('INSERT INTO clients (id,name,kind,hash,policy,created) VALUES(?,?,?,?,?,?)',[id,'发布验证','token',hash,policy,Date.now()])
  try{
    let ready=false
    for(let i=0;i<6;i++){
      const r=await fetch(sites.gateway+'/health',{signal:AbortSignal.timeout(8000)}).catch(()=>null)
      if(r?.ok){ready=true;break}
      await pause(3000)
    }
    assert(ready,'Health probe failed')
    const initialize=()=>call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'release-check',version:'1'}})
    for(let i=0;i<8;i++){
      const info=(await initialize()).serverInfo
      if(info.name==='mail-hub' && info.title==='Mail Hub MCP' && info.version==='1.4.0')break
      assert(i<7,'Mail Hub MCP version not ready')
      await pause(2500)
    }
    console.log('PASS Mail Hub MCP server name')
    for(let i=0;i<6;i++){
      const tools=(await call('tools/list')).tools
      const create=tools.find(t=>t.name==='inbox_create')?.inputSchema.properties
      const list=tools.find(t=>t.name==='inbox_list')?.inputSchema.properties
      const send=tools.find(t=>t.name==='email_compose')?.description
      // During a rollout consecutive requests may reach different Worker versions.
      const formatted=['email_compose','email_draft'].every(name=>{
        const fields=tools.find(t=>t.name===name)?.inputSchema.properties
        return fields?.html && fields?.heading && fields?.bodyFontSize && fields?.headingFontSize && fields?.template && fields?.lineHeight && fields?.fontFamily && fields?.includeSignature
      })
      if(formatted && tools.length===11 && create?.length.minimum===2 && create?.pattern && create?.startsWith && list?.domain && list?.source && send?.includes('立即发送'))break
      assert(i<5,'Expected formatted mail, mailbox filters, prefix rules and direct sending')
      await pause(2500)
    }
    console.log('PASS live prefix, filter, direct-send and formatted mail schemas')
    const invoke=async (name,args={})=>JSON.parse((await call('tools/call',{name,arguments:args})).content[0].text)
    assert((await invoke('domain_list')).length>0,'No service domains')
    assert((await invoke('inbox_list')).length===0,'Address isolation failure')
    console.log('PASS live initialization, 11 tools, Mail Hub binding, zero-mailbox policy')
    await restSmoke(query,key,sites.gateway)
    // The short-lived probe can enumerate the explicitly scoped connectors.
    // Never write addresses, account names, message data, or errors from upstream to CI.
    const connectorOverrides=new Map()
    try{
      const rows=await query('SELECT instance, origin, api_key FROM external_connectors')
      for(const row of rows?.[0]?.results??[]){
        if(row?.instance)connectorOverrides.set(row.instance,row)
      }
    }catch{}
    const accounts=[]
    for(const region of ['cn','global']){
      const row=connectorOverrides.get(region)
      const secret=row && row.api_key!==null && row.api_key!==undefined
        ? String(row.api_key).trim()
        : process.env['DAMAIL_'+region.toUpperCase()+'_KEY']?.trim()
      const origin=row?.origin?.trim() || sites[region]
      if(!secret)continue
      const response=await fetch(origin+'/api/v1/accounts',{
        redirect:'error',headers:{Authorization:'Bearer '+secret},signal:AbortSignal.timeout(20000)})
      assert(response.ok,'DaMail account preflight failed: '+region)
      const list=await response.json()
      assert(Array.isArray(list)&&list.length>0&&list.every(a=>Number.isSafeInteger(a.id)&&a.id>0))
      for(const account of list)accounts.push(region+':'+account.id)
    }
    if(accounts.length){
      await query('INSERT INTO external_grants VALUES(?,?,?,?)',[id,JSON.stringify(accounts),'["read"]',Date.now()])
      let ready=false
      for(let attempt=0;attempt<6;attempt++){
        const tools=(await call('tools/list')).tools.filter(t=>t.name.startsWith('external_'))
        if(tools.length){
          assert.deepEqual(tools.map(t=>t.name).sort(),['external_email_read','external_email_search','external_inbox_list'])
          const list=await invoke('external_inbox_list')
          if(!list.errors.length&&list.accounts.length===accounts.length){
            assert(list.accounts.every(a=>accounts.includes(a.id)))
            ready=true
            break
          }
        }
        await pause(2500)
      }
      assert(ready,'DaMail gateway verification failed')
      for(const accountId of accounts){
        const result=await invoke('external_email_search',{accountId,query:randomUUID(),limit:1})
        assert(Array.isArray(result.items)&&result.items.every(item=>item.accountId===accountId))
      }
      await query('UPDATE external_grants SET accounts=? WHERE client=?',[JSON.stringify(accounts.slice(0,1)),id])
      const narrowed=await invoke('external_inbox_list')
      assert(narrowed.accounts.length===1 && narrowed.accounts[0].id===accounts[0])
      console.log('PASS live DaMail account visibility and read-only tool scopes')
    }
  }finally{
    await query('DELETE FROM clients WHERE id=? AND hash=?',[id,hash])
    await query('DELETE FROM external_grants WHERE client=?',[id])
    assert.equal((await request('tools/list')).status,401)
    console.log('PASS probe authorization revoked')
  }
}

// Temporary scope-free mailbox list. Never attempt a create, send or delete on production.
async function restSmoke(query,mcpKey,gateway){
  const id='api:'+randomUUID(),key='cma_'+randomBytes(32).toString('hex')
  const hash=createHash('sha256').update(key).digest('hex')
  const policy=JSON.stringify({permissions:['read'],perMinute:30,createLimit:0,ai:false})
  // During rollout successive requests can reach different Worker versions.
  // The old admin router replies 405 to REST GETs. Never retry writes or auth failures.
  const get=async(path,secret=key)=>{
    for(let i=0;;i++){
      const response=await fetch(gateway+'/api/v1/'+path,{
        headers:{Authorization:'Bearer '+secret},signal:AbortSignal.timeout(10000),redirect:'error'})
      if(response.status!==405||i===7)return response
      await response.body?.cancel()
      await pause(3000)
    }
  }
  await query('INSERT INTO api_keys VALUES(?,?,?,?,1,?)',[id,'REST 发布验证',hash,policy,Date.now()])
  try{
    for(let i=0;i<8;i++){
      const docs=await fetch(gateway+'/docs',{signal:AbortSignal.timeout(10000)})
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
