import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
const base='https://mails.uov.me'
const mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {name:'gateway',modules:true,scriptPath:'dist/worker.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],d1Databases:['DB'],kvNamespaces:['OAUTH_KV'],serviceBindings:{MAIL:{name:'mail',entrypoint:'Bridge'}}},
  {name:'mail',modules:true,compatibilityDate:'2026-12-01',script:`
  import {WorkerEntrypoint} from 'cloudflare:workers';
  export class Bridge extends WorkerEntrypoint {
    async call(action,args){
      if(action==="verify")return {ok:args.token==="this-is-a-test-token"}
      if(action==="ticket")return {ok:args.ticket===args.state}
      if(action==="domains")return ["example.org"]
      const a={id:2,email:"new@example.org",name:"new",primary:false}
      if(action==="accounts")return [{id:1,email:"root@example.org",primary:true},a]
      if(action==="create")return a
      if(action==="list")return []
      if(action==="send")return {id:88}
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
  assert.equal((await call('/api/state')).status,401)
  assert.equal((await call('/mcp',{})).status,401)
  await json('/health')
  const start=await call('/admin/login')
  const state=new URL(start.headers.get('location')).searchParams.get('state')
  cookie=start.headers.get('set-cookie').split(';')[0]
  const exchange=()=>call('/admin/callback','ticket='+state,{Origin:'https://mail.uov.me','Content-Type':'application/x-www-form-urlencoded'})
  const auth=await exchange()
  assert.equal(auth.status,303)
  assert.equal((await exchange()).status,401)
  cookie=auth.headers.get('set-cookie').split(';')[0]
  const initial=await json('/api/state')
  assert.equal(initial.settings.allowDelete,false)
  assert.equal((await call('/api/settings',initial.settings,{Origin:'https://bad.example'})).status,403)
  const {id,token}=await json('/api/clients',{name:'test',mode:'managed',accounts:[],permissions:['create','send','read','delete','manage','attachment']})
  const tools=await mcp(token,'tools/list')
  assert.equal(tools.result.tools.length,11)
  const tool=async(name,args)=> (await mcp(token,'tools/call',{name,arguments:args})).result
  const ok=async(name,args)=>{const r=await tool(name,args);assert.ok(!r.isError,r.content[0].text);return JSON.parse(r.content[0].text)}
  assert.deepEqual(await ok('inbox_list',{}),[])
  assert.equal((await ok('inbox_create',{prefix:'new'})).id,2)
  assert.equal((await ok('inbox_list',{})).length,1)
  const remove={accountId:2,action:'delete',confirmEmail:'new@example.org'}
  assert.ok((await tool('inbox_manage',remove)).isError)
  const msg={accountId:2,to:['recipient@example.org'],text:'demo',subject:'demo',attachments:[{name:'hello.txt',base64:'YWJj'}]}
  const draft=await ok('email_compose',msg)
  assert.equal((await ok('email_compose',msg)).id,draft.id)
  const snapshot=await json('/api/state')
  assert.equal(snapshot.drafts.length,1)
  assert.deepEqual(snapshot.drafts[0].attachments,[{name:'hello.txt'}])
  const approve=()=>call('/api/decision',{action:'approve',id:draft.id})
  const results=await Promise.all([approve(),approve()])
  assert.deepEqual(results.map(x=>x.status).sort(),[200,409])
  assert.equal((await ok('email_status',{id:draft.id})).status,'sent')
  await json('/api/settings',{...initial.settings,allowDelete:true})
  await ok('inbox_manage',remove)
  await json('/api/revoke',{id})
  assert.equal((await call('/mcp',{},{Authorization:'Bearer '+token})).status,401)
  console.log('PASS login, replay, policy, D1, MCP, approval race, attachments, deletion and revocation')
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
  cookie+='; '+consent.headers.get('set-cookie').split(';')[0]
  const handle=page.match(/name="handle" value="([^"]+)"/)[1]
  const form={'Content-Type':'application/x-www-form-urlencoded'}
  const grant=await call('/oauth/authorize',new URLSearchParams({handle,decision:'approve',grant:'read'}).toString(),form)
  assert.equal(grant.status,303,await grant.text())
  const code=new URL(grant.headers.get('location')).searchParams.get('code')
  cookie=''
  const data=await json('/oauth/token',new URLSearchParams({grant_type:'authorization_code',code,client_id,redirect_uri,code_verifier:verifier,resource:base+'/mcp'}).toString(),form)
  assert.ok(data.access_token && metadata.authorization_endpoint)
  assert.equal((await mcp(data.access_token,'tools/list')).result.tools.length,11)
  console.log('PASS OAuth discovery, DCR, consent, PKCE exchange, MCP authentication')
}finally{await mf.dispose()}
