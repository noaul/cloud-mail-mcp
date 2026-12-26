import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { verifyRest } from './verify-rest.mjs'
const base='https://mails.example.org'
const mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {name:'gateway',modules:true,scriptPath:'dist/worker.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],d1Databases:['DB'],kvNamespaces:['OAUTH_KV'],serviceBindings:{MAIL:{name:'mail',entrypoint:'Bridge'}},
    bindings:{DAMAIL_CN_KEY:'test-cn',DAMAIL_GLOBAL_KEY:'test-global'},
    outboundService:async req=>{
      const url=new URL(req.url)
      const cn=url.hostname==='damail.example.org'
      assert(cn||url.hostname==='dmails.example.org')
      assert.equal(req.headers.get('Authorization'),cn?'Bearer test-cn':'Bearer test-global')
      if(url.pathname==='/api/v1/accounts')return Response.json([{id:1,email:'box@example.org'}])
      assert.equal(url.pathname,'/api/v1/messages')
      assert.equal(url.searchParams.get('account'),'1')
      assert.equal(url.searchParams.get('q'),'integration-check')
      return Response.json({items:[{accountId:1,id:cn?3:7,subject:'Test'}]})
    }},
  {name:'mail',modules:true,compatibilityDate:'2026-12-01',script:`
  import {WorkerEntrypoint} from 'cloudflare:workers';
  const deliveries=new Set()
  export class Bridge extends WorkerEntrypoint {
    async call(action,args){
      if(action==="verify")return {ok:args.token==="this-is-a-test-token"}
      if(action==="ticket")return {ok:args.ticket===args.state}
      if(action==="domains")return ["example.org"]
      const a={id:2,email:"new@example.org",name:"new",primary:false}
      const b={id:3,email:"xy@example.org",name:"xy",primary:false}
      const qa={id:6,email:"qa@example.org",name:"QA",primary:false}
      if(action==="accounts")return [qa,{id:1,email:"root@example.org",primary:true},a,b,{id:4,email:"other@example.net",primary:false},{id:5,email:"old@example.net",primary:false}]
      if(action==="create")return args.email===qa.email?qa:args.email===b.email?b:a
      const item={id:42,subject:'验证码 013513',text:'Your code is 013513',time:new Date().toISOString(),from:'noreply@example.org'}
      if(action==="list"&&args.accountId===6)return [item]
      if(action==="read"&&[2,6].includes(args.accountId)&&args.emailId===42)return item
      if(action==="list")return []
      if(action==="send"){
        if(['saved','REST rich'].includes(args.subject) && (!args.text || !args.html?.includes('font-size:18px') || !args.html.includes('font-size:24px')))throw Error('Lost formatted body')
        if(args.subject==="REST rich" && (!args.html.includes("SimSun") || !args.html.includes("line-height:1.7")))throw Error("lost REST styles")
        if(args.editor)throw Error("private source leaked")
        if(args.subject==="updated" && (!args.html.includes("SimSun") || !args.attachments[0].base64 || args.text!=="revised"))throw Error("lost edits")
        if(deliveries.has(args.subject))throw Error("duplicate send")
        deliveries.add(args.subject)
        if(args.subject==="timeout")throw Error("timeout")
        return {id:88}
      }
      if(action==="delete")return {ok:true}
      throw Error("unexpected action")
    }
  }
  export default {fetch(){return new Response(null,{status:404})}}`}
]}))
let cookie=''
const call=(path,body,headers={})=>mf.dispatchFetch(base+path,{redirect:'manual',method:body?'POST':'GET',
  headers:{Origin:base,...(cookie?{cookie}:{}),...body&&{'Content-Type':'application/json'},...headers},body:body&&(typeof body==='string'?body:JSON.stringify(body))})
async function json(path,body,headers){
  const r=await call(path,body,headers),text=await r.text()
  assert.equal(r.status,200,path+' '+r.status+' '+text.slice(0,180))
  return JSON.parse(text)
}
const mcp=async(token,method,params={})=>json('/mcp',{jsonrpc:'2.0',id:1,method,params},{Authorization:'Bearer '+token,Accept:'application/json, text/event-stream'})
try{
  const db=await mf.getD1Database('DB','gateway')
  await db.exec(readFileSync('migrations/001.sql','utf8'))
  await db.exec(readFileSync('migrations/003.sql','utf8'))
  for(let i=0;i<2;i++)await db.exec(readFileSync('migrations/004.sql','utf8'))
  await db.exec(readFileSync('migrations/005.sql','utf8'))
  await db.exec(readFileSync('migrations/006.sql','utf8'))
  const migrate=()=>db.exec(readFileSync('migrations/002.sql','utf8'))
  await db.exec("INSERT INTO boxes VALUES(5,1,'',42);")
  await db.exec("INSERT INTO logs VALUES('inbox_create','管理台',1,5,43);")
  await migrate()
  await migrate()
  assert.equal((await call('/api/state')).status,401)
  assert.equal((await call('/mcp',{})).status,401)
  await json('/health')
  const start=await call('/admin/login?return=%2F%23%2Fapi')
  const state=new URL(start.headers.get('location')).searchParams.get('state')
  cookie=start.headers.get('set-cookie').split(';')[0]
  const exchange=()=>call('/admin/callback','ticket='+state,{Origin:'https://mail.example.org','Content-Type':'application/x-www-form-urlencoded'})
  const auth=await exchange()
  assert.equal(auth.status,303)
  assert.equal(auth.headers.get('location'),'/#/api')
  assert.equal((await exchange()).status,401)
  cookie=auth.headers.get('set-cookie').split(';')[0]
  const initial=await json('/api/state')
  assert.equal(initial.settings.allowDelete,false)
  const account=(state,id)=>state.accounts.find(a=>a.id===id)
  assert.equal(account(initial,1).group,'')
  assert.equal(account(initial,4).group,'手动创建')
  assert.equal(account(initial,4).managed,false)
  assert.equal(account(initial,5).group,'手动创建')
  await json('/api/manage',{accountId:5,action:'group',group:''})
  await migrate()
  assert.equal(account(await json('/api/state'),5).group,'')
  const prefs={...initial.settings,pattern:'repeatDigits',randomLength:2,startsWith:''}
  await json('/api/settings',prefs)
  assert.deepEqual((await json('/api/state')).settings,prefs)
  const legacy=JSON.parse((await db.prepare('SELECT value FROM settings').first()).value)
  assert.equal(legacy.randomLength,4)
  assert(!('pattern' in legacy||'startsWith' in legacy))
  assert.equal((await call('/api/settings',{...prefs,startsWith:'ab'})).status,400)
  assert.equal((await call('/api/inboxes',{prefix:'x'})).status,400)
  assert.equal((await call('/api/settings',initial.settings,{Origin:'https://bad.example'})).status,403)
  const {id,token}=await json('/api/clients',{name:'test',mode:'managed',accounts:[],permissions:['create','send','read','delete','manage','attachment']})
  const tools=await mcp(token,'tools/list')
  assert.equal(tools.result.tools.length,11)
  for (const name of ['email_compose','email_draft']){
    const fields=tools.result.tools.find(t=>t.name===name)?.inputSchema.properties
    assert(fields?.html && fields?.heading && fields?.bodyFontSize && fields?.headingFontSize && fields?.template && fields?.lineHeight && fields?.fontFamily && fields?.includeSignature,'Missing formatted mail schema: '+name+' '+Object.keys(fields))
  }
  const createProps=tools.result.tools.find(t=>t.name==='inbox_create').inputSchema.properties
  assert.equal(createProps.length.minimum,2)
  assert(createProps.pattern && createProps.startsWith)
  const tool=async(name,args)=> (await mcp(token,'tools/call',{name,arguments:args})).result
  const ok=async(name,args)=>{const r=await tool(name,args);assert.ok(!r.isError,r.content[0].text);return JSON.parse(r.content[0].text)}
  const grantExternal=accounts=>json('/api/externalGrant',{clientId:id,accounts,permissions:['read']})
  await grantExternal(['cn:1','global:1'])
  assert.equal((await ok('external_inbox_list',{})).accounts.length,2)
  const search=accountId=>ok('external_email_search',{accountId,query:'integration-check',limit:1})
  assert.equal((await search('cn:1')).items[0].id,3)
  assert.equal((await search('global:1')).items[0].id,7)
  await grantExternal(['cn:1'])
  assert.equal((await tool('external_email_search',{accountId:'global:1'})).isError,true)
  await grantExternal([])
  assert.equal((await mcp(token,'tools/list')).result.tools.length,11)
  console.log('PASS scoped regional DaMail search, account isolation and revocation')
  assert.deepEqual((await ok('inbox_list',{})).map(a=>a.id),[5])
  assert.equal((await ok('inbox_create',{prefix:'new'})).id,2)
  assert.equal((await ok('inbox_list',{})).length,2)
  assert.equal((await ok('inbox_list',{domain:'@EXAMPLE.org',source:id}))[0].id,2)
  assert.deepEqual(await ok('inbox_list',{domain:'net'}),[])
  assert.equal((await json('/api/inboxes',{prefix:'XY'})).group,'手动创建')
  await json('/api/manage',{accountId:3,action:'group',group:'work'})
  await migrate()
  const second=await json('/api/clients',{name:'test',mode:'managed',accounts:[],permissions:['read']})
  await mcp(second.token,'tools/call',{name:'email_search',arguments:{accountId:2}})
  const state2=await json('/api/state')
  assert.equal(account(state2,2).source,id)
  assert.deepEqual(account(state2,2).callers.map(c=>c.id).sort(),[id,second.id].sort())
  assert.equal(account(state2,3).source,'admin')
  assert.equal(account(state2,3).group,'work')
  assert.equal(account(state2,3).callers.length,0)
  assert.deepEqual((await ok('inbox_list',{source:'admin',group:'work'})).map(a=>a.id),[3])
  assert.deepEqual(await ok('inbox_list',{domain:'example.net',source:'manual'}),[])
  console.log('PASS origin migration, default group, usage IDs, domain filters, two-character settings and rollback compatibility')
  const remove={accountId:2,action:'delete',confirmEmail:'new@example.org'}
  assert.ok((await tool('inbox_manage',remove)).isError)
  const msg={accountId:2,to:['recipient@example.org'],text:'demo',subject:'demo',attachments:[{name:'hello.txt',base64:'YWJj'}]}
  const [draft,retry]=await Promise.all([ok('email_compose',msg),ok('email_compose',msg)])
  assert.equal(draft.id,retry.id)
  assert([draft.status,retry.status].includes('sent'))
  assert.equal((await ok('email_compose',msg)).id,draft.id)
  const snapshot=await json('/api/state')
  assert.equal(snapshot.drafts.length,1)
  assert.deepEqual(snapshot.drafts[0].attachments,[{name:'hello.txt'}])
  assert.equal((await call('/api/decision',{action:'approve',id:draft.id})).status,404)
  assert.equal((await ok('email_status',{id:draft.id})).status,'sent')
  const saved=await ok('email_draft',{...msg,subject:'saved',heading:'Agenda',bodyFontSize:18,headingFontSize:24})
  assert.equal(saved.status,'draft')
  const send=()=>call('/api/drafts',{action:'send',id:saved.id,revision:saved.revision})
  assert.equal((await call('/api/drafts',{action:'send',id:saved.id})).status,400)
  const results=await Promise.all([send(),send()])
  assert.deepEqual(results.map(x=>x.status).sort(),[200,409])
  assert.equal((await ok('email_status',{id:saved.id})).status,'sent')
  const signature=async(account,signature)=>json('/api/signatures',{account,signature})
  await signature('2','Team <QA>')
  assert.equal((await signature('1')).signature,'')
  assert.equal((await signature('2')).signature,'Team <QA>')
  assert((await tool('email_draft',{...msg,text:'',attachments:[]})).isError)
  await signature('global:1','Overseas')
  assert.equal((await signature('cn:1')).signature,'')
  assert.equal((await signature('global:1')).signature,'Overseas')
  await signature('global:1','')
  const modified=await ok('email_draft',{...msg,subject:'initial',template:'business',heading:'Title'})
  const current=async key=>(await json('/api/state')).drafts.find(x=>x.id===key)
  const original=await current(modified.id)
  assert.match(original.html,/Microsoft YaHei/)
  assert.match(original.html,/Team &lt;QA&gt;/)
  assert.equal(original.revision,modified.revision)
  const change={id:modified.id,action:'update',revision:modified.revision,template:'academic'}
  const attempts=await Promise.all([tool('email_draft',change),tool('email_draft',change)])
  assert.equal(attempts.filter(r=>r.isError).length,1)
  const edited=await current(modified.id)
  assert.match(edited.html,/Times New Roman/)
  assert.equal(edited.text.split('Team').length,2)
  assert.deepEqual(edited.attachments,[{name:'hello.txt'}])
  assert.equal((await call('/api/drafts',{action:'send',id:modified.id,revision:modified.revision})).status,409)
  const updated=await json('/api/drafts',{action:'update',id:modified.id,revision:edited.revision,fields:{subject:'updated',text:'revised',heading:'',fontFamily:'simsun',includeSignature:false}})
  assert.equal((await ok('email_draft',{action:'submit',id:updated.id,revision:updated.revision})).status,'sent')
  assert.equal((await tool('email_draft',{...change,revision:updated.revision})).isError,true)
  const created=await json('/api/drafts',{action:'create',fields:{...msg,subject:'Web draft',template:'notice'}})
  const preview=await json('/api/drafts',{action:'preview',accountId:2,input:{text:'demo',template:'notice'}})
  assert.equal(preview.html,(await current(created.id)).html)
  assert.equal((await tool('email_draft',{action:'update',id:created.id,text:'forbidden'})).isError,true)
  await json('/api/drafts',{action:'cancel',id:created.id,revision:created.revision})
  const forwarded=await ok('email_draft',{...msg,accountId:2,forwardId:42,template:'daily'})
  await ok('email_draft',{action:'update',id:forwarded.id,text:'new text'})
  assert.match((await current(forwarded.id)).text,/new text.*转发邮件/s)
  await signature('2','')
  console.log('PASS signatures, templates, conflict checks, draft updates, attachments, forwarding and site preview')
  const old=await ok('email_draft',{...msg,subject:'legacy'})
  await db.prepare("UPDATE drafts SET payload=json_remove(payload,'$.editor') WHERE id=?").bind(old.id).run()
  await ok('email_draft',{action:'update',id:old.id,template:'notice'})
  assert.match((await current(old.id)).html,/font-size:18px/)
  await db.prepare("UPDATE drafts SET status='pending' WHERE id=?").bind(old.id).run()
  await migrate()
  assert.equal((await ok('email_status',{id:old.id})).status,'pending')
  assert.equal((await ok('email_draft',{id:old.id,action:'submit'})).status,'sent')
  const unknown=await ok('email_compose',{...msg,subject:'timeout'})
  assert.equal(unknown.status,'unknown')
  assert.deepEqual(await ok('email_compose',{...msg,subject:'timeout'}),unknown)
  const cancelled=await ok('email_draft',{...msg,subject:'cancel'})
  assert.equal((await ok('email_draft',{id:cancelled.id,action:'cancel'})).status,'rejected')
  assert((await tool('email_draft',{id:cancelled.id,action:'submit'})).isError)
  await verifyRest({db,call,json,mf,base,mcp,token})
  await json('/api/settings',{...initial.settings,allowDelete:true})
  await ok('inbox_manage',remove)
  await json('/api/revoke',{id})
  assert.equal((await call('/mcp',{},{Authorization:'Bearer '+token})).status,401)
  console.log('PASS login, replay, policy, D1, MCP, immediate sending, concurrent retries, drafts, unknown status, attachments, deletion and revocation')
  const resource=await json('/.well-known/oauth-protected-resource/mcp')
  assert.equal(resource.resource,base+'/mcp')
  assert.deepEqual(await json('/.well-known/oauth-protected-resource'),resource)
  const metadata=await json('/.well-known/oauth-authorization-server')
  const redirect_uri='https://client.example.org/callback'
  const reg=await call('/oauth/register',{client_name:'Local smoke',redirect_uris:[redirect_uri],token_endpoint_auth_method:'none'})
  assert.ok(reg.ok,await reg.clone().text())
  const {client_id}=await reg.json()
  const verifier='abc123xyz'.repeat(7)
  const query=new URLSearchParams({client_id,redirect_uri,response_type:'code',scope:'mail offline_access',state:'test',resource:base+'/mcp',
    code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')})
  const consent=await call('/oauth/authorize?'+query)
  const page=await consent.text()
  assert.equal(consent.status,200,page.slice(0,200))
  assert.match(page,/name="mode" value="selected"/)
  assert.match(page,/name="group" value="work"/)
  assert.match(page,/name="prefix" value="xy"/)
  assert.match(page,/name="extAccount" value="cn:1"/)
  cookie+='; '+consent.headers.get('set-cookie').split(';')[0]
  const handle=page.match(/name="handle" value="([^"]+)"/)[1]
  const form={'Content-Type':'application/x-www-form-urlencoded'}
  const consentParams=new URLSearchParams({handle,decision:'approve',grant:'read',mode:'selected',group:'work',customPrefixes:'other',extAccount:'cn:1',extGrant:'read'})
  const grant=await call('/oauth/authorize',consentParams.toString(),form)
  assert.equal(grant.status,303,await grant.text())
  const code=new URL(grant.headers.get('location')).searchParams.get('code')
  cookie=''
  const data=await json('/oauth/token',new URLSearchParams({grant_type:'authorization_code',code,client_id,redirect_uri,code_verifier:verifier,resource:base+'/mcp'}).toString(),form)
  assert.ok(data.access_token && metadata.authorization_endpoint)
  const oauthTools=(await mcp(data.access_token,'tools/list')).result.tools
  assert.ok(oauthTools.length>11,'Expected scoped external tools from OAuth consent')
  const oauthInboxes=JSON.parse((await mcp(data.access_token,'tools/call',{name:'inbox_list',arguments:{}})).result.content[0].text)
  assert.deepEqual(oauthInboxes.map(a=>a.id).sort(),[3,4])
  const oauthExt=JSON.parse((await mcp(data.access_token,'tools/call',{name:'external_inbox_list',arguments:{}})).result.content[0].text)
  assert.deepEqual(oauthExt.accounts.map(a=>a.id),['cn:1'])
  // Verify tolerant DCR (null/empty optional fields + extra response_types), expanded /mcp Origin allowlist, failure logging, and unapproved DCR cleanup
  const quirkyReg=await call('/oauth/register',{client_name:'Muse',redirect_uris:['https://agent.meta.ai/api/hatch/oauth/callback'],grant_types:['authorization_code','refresh_token'],response_types:['code','token'],token_endpoint_auth_method:'none',logo_uri:null,client_uri:'',contacts:['']})
  assert.equal(quirkyReg.status,201,await quirkyReg.clone().text())
  const badReg=await call('/oauth/register',{client_name:'BadClient'})
  assert.equal(badReg.status,400)
  const metaMcp=await call('/mcp',{jsonrpc:'2.0',id:1,method:'tools/list',params:{}},{Origin:'https://agent.meta.ai',Authorization:'Bearer '+data.access_token,Accept:'application/json, text/event-stream'})
  assert.equal(metaMcp.status,200)
  const badOriginMcp=await call('/mcp',{jsonrpc:'2.0',id:1,method:'tools/list',params:{}},{Origin:'https://evil.example',Authorization:'Bearer '+data.access_token,Accept:'application/json, text/event-stream'})
  assert.equal(badOriginMcp.status,403)
  const auth2=await call('/admin/login')
  const stAuth2=new URL(auth2.headers.get('location')).searchParams.get('state')
  cookie=auth2.headers.get('set-cookie').split(';')[0]
  const cb2=await call('/admin/callback','ticket='+stAuth2,{Origin:'https://mail.example.org','Content-Type':'application/x-www-form-urlencoded'})
  cookie=cb2.headers.get('set-cookie').split(';')[0]
  const cleanupRes=await json('/api/oauth/cleanup',{})
  assert.equal(cleanupRes.removedClients,1)
  assert.equal(cleanupRes.keptClients,1)
  const logsAfter=(await json('/api/state')).logs
  assert.ok(logsAfter.some(l=>l.client==='OAuth' && l.tool.startsWith('oauth.register:400:') && !l.ok),'Expected OAuth registration failure diagnostic log')
  console.log('PASS OAuth discovery, DCR normalization, agent Origins, error diagnostics, unapproved DCR cleanup, consent & PKCE')
}finally{await mf.dispose()}

// Verify runtime origin overrides (Deploy to Cloudflare / Wrangler mode) without DaMail keys
const customBase='https://mcp.custom.test'
const customMail='https://webmail.custom.test'
const mf2=new Miniflare(convertV4MiniflareOptions({workers:[
  {name:'gateway',modules:true,scriptPath:'dist/worker.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],d1Databases:['DB'],kvNamespaces:['OAUTH_KV'],serviceBindings:{MAIL:{name:'mail',entrypoint:'Bridge'}},
    bindings:{GATEWAY_ORIGIN:customBase,MAIL_ORIGIN:customMail,DAMAIL_CN_ORIGIN:'',DAMAIL_GLOBAL_ORIGIN:''},
    outboundService:async req=>{throw Error('Unexpected outbound call without DaMail keys: '+req.url)}},
  {name:'mail',modules:true,compatibilityDate:'2026-12-01',script:`
  import {WorkerEntrypoint} from 'cloudflare:workers';
  export class Bridge extends WorkerEntrypoint {
    async call(action,args){
      if(action==="ticket")return {ok:args.ticket===args.state}
      if(action==="domains")return ["custom.test"]
      if(action==="accounts")return [{id:1,email:"root@custom.test",primary:true}]
      throw Error("unexpected action "+action)
    }
  }
  export default {fetch(){return new Response(null,{status:404})}}`}
]}))
try{
  const db2=await mf2.getD1Database('DB','gateway')
  for(const m of ['001','002','003','004','005','006'])await db2.exec(readFileSync('migrations/'+m+'.sql','utf8'))
  assert.equal((await mf2.dispatchFetch(base+'/health')).status,404)
  assert.equal((await mf2.dispatchFetch(customBase+'/health')).status,200)
  const loginRes=await mf2.dispatchFetch(customBase+'/admin/login',{redirect:'manual'})
  assert.equal(loginRes.status,303)
  const loginLoc=new URL(loginRes.headers.get('location'))
  assert.equal(loginLoc.origin,customMail)
  assert.equal(loginLoc.pathname,'/mcp-connect')
  const state2=loginLoc.searchParams.get('state')
  const loginCookie=loginRes.headers.get('set-cookie').split(';')[0]
  assert.equal((await mf2.dispatchFetch(customBase+'/admin/callback',{method:'POST',redirect:'manual',headers:{Origin:'https://mail.example.org',cookie:loginCookie,'Content-Type':'application/x-www-form-urlencoded'},body:'ticket='+state2})).status,403)
  const cbRes=await mf2.dispatchFetch(customBase+'/admin/callback',{method:'POST',redirect:'manual',headers:{Origin:customMail,cookie:loginCookie,'Content-Type':'application/x-www-form-urlencoded'},body:'ticket='+state2})
  assert.equal(cbRes.status,303)
  const adminCookie=cbRes.headers.get('set-cookie').split(';')[0]
  const stRes=await mf2.dispatchFetch(customBase+'/api/state',{headers:{cookie:adminCookie}})
  assert.equal(stRes.status,200)
  const stData=await stRes.json()
  assert.equal(stData.endpoint,customBase+'/mcp')
  const extRes=await mf2.dispatchFetch(customBase+'/api/externalList',{headers:{cookie:adminCookie}})
  assert.equal(extRes.status,200)
  assert.deepEqual(await extRes.json(),{configured:false,accounts:[],grants:[],errors:[]})
  const prmRes=await mf2.dispatchFetch(customBase+'/.well-known/oauth-protected-resource')
  assert.equal(prmRes.status,200)
  const prm=await prmRes.json()
  assert.equal(prm.resource,customBase+'/mcp')
  assert.deepEqual(prm.authorization_servers,[customBase])
  const cliRes=await mf2.dispatchFetch(customBase+'/api/clients',{method:'POST',headers:{Origin:customBase,cookie:adminCookie,'Content-Type':'application/json'},body:JSON.stringify({name:'self-hosted-only',mode:'all',accounts:[],permissions:['read']})})
  const {token:tok2}=await cliRes.json()
  const mcpRes=await mf2.dispatchFetch(customBase+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+tok2,Accept:'application/json, text/event-stream','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})})
  assert.equal(mcpRes.status,200)
  const mcpTools=(await mcpRes.json()).result.tools
  assert.equal(mcpTools.length,11)
  assert.ok(!mcpTools.some(t=>t.name.startsWith('external_')))
  console.log('PASS runtime GATEWAY_ORIGIN/MAIL_ORIGIN overrides and zero-DaMail standalone mode')
}finally{await mf2.dispose()}
