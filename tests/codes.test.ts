import test from 'node:test'
import assert from 'node:assert/strict'
import { recognize, mailTime, recentCode, codeFilters } from '../src/codes.ts'
import type { MailContext } from '../src/mail.ts'

test('code extraction preserves zeros, distinguishes ambiguity and ignores unrelated numbers',()=>{
  assert.deepEqual(recognize('验证码：０２４８','请于 10 分钟内填写'),['0248'])
  assert.deepEqual(recognize('Verification code','Your code is 001 234.'),['001234'])
  assert.deepEqual(recognize('A7Bc19 is your verification code',''),['A7Bc19'])
  assert.deepEqual(recognize('','动态码为：98-20'),[])
  assert.deepEqual(recognize('校验码 123456','code: 345678'),['123456','345678'])
  assert.deepEqual(recognize('订单 123456','2026-12-20'),[])
  assert.deepEqual(recognize('Your code is about to expire',''),[])
  assert.deepEqual(recognize('Your code: 123456789',''),[])
  assert.equal(mailTime('2026-12-20 10:00:00'),Date.parse('2026-12-20T10:00:00Z'))
})

test('latest matching inbox mail only, AI must return a literal candidate',async()=>{
  const newer={id:7,time:Date.now(),from:'user@example.org',subject:'Invoice'}
  const older={...newer,id:6,subject:'验证码 012345',from:'notify@example.org'}
  const messages=[newer,older]
  const ctx={call:async(action:string,args:any)=>{
    if(action==='list'){assert.equal(args.folder,'inbox');return messages}
    return {...messages.find(x=>x.id===args.emailId),text:'Access number 87A998'}
  }} as unknown as MailContext
  const get=(query={},response?:string)=>recentCode(ctx,1,codeFilters.parse(query),response?{run:async()=>({response})} as any:undefined)
  assert.equal((await get()).status,'no_match')
  assert.equal((await get({},'000000')).code,null)
  assert.equal((await get({},'87A998')).code,'87A998')
  assert.equal((await get({from:'NOTIFY@example.org'})).code,'012345')
  assert.equal((await get({afterId:'7'})).status,'pending')
  older.time=Date.now()-310000
  assert.equal((await get({from:older.from})).status,'pending')
})
