import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { ReceiptVerifier, requestedFile } from '../src/verify.ts'
import { TurnReview } from '../src/review.ts'

const prompt='整理资料，生成一份 data.json，按原文核对结果。'
function sample(){
 const verifier=new ReceiptVerifier()
 const cwd=resolve('夹具'), path=join(cwd,'data.json'), body='{"a":1}'
 const declared={name:'read',host:'bound'}
 const controller=new AbortController()
 const message={role:'assistant',content:[{id:'w',type:'tool-call',name:'write'}]}
 const agent={session:{header:{cwd},deriveMessages:()=>[message]}}
 const exec={agent,callId:'w',signal:controller.signal,toolStep:{agent,declarations:[declared]},name:'write',arguments:{file_path:'data.json',content:body}}
 const result={value:{operation:'create',path,after:body}}
 const read=(text=body)=>({isError:false,value:{path,offset:1,totalLines:1,lines:[{number:1,text}]},content:[{type:'text',text:'<path>'+path+'</path>\n<type>file</type>\n<content>\n1: '+text+'\n\n(End of file - total 1 lines)\n</content>'}]})
 const calls=[]
 const tools={get:()=>declared,execute:async ({calls:[call],signal,toolStep,agent:owner})=>{
  calls.push({call,signal,toolStep,owner,tracked:verifier.owns(call.id)})
  const result=await example.response()
  return {results:[{callId:call.id,result}],additionalContexts:[],concluded:false}
 }}
 const example={controller,read,exec,agent,result,verifier,tools,calls,message,response:read,
  run:()=>verifier.verify(tools,exec,result,requestedFile(prompt))}
 return example
}
test('仅明确要求核对、点名的一个 JSON 成果可尝试后台核对',()=>{
 assert.equal(requestedFile(prompt),'data.json')
 for(const s of ['整理 data.json','核对 a.json 与 b.json','核对 ../x.json','核对目录 sub/x.json','核对 A.json.bak','核对 .private.json',...['不再读','别读','不要回读','禁止自动访问文件','用脚本核对','只允许 write','do not read again','only write'].map(t=>prompt+t)])assert.equal(requestedFile(s),undefined,s)
 const turn=new TurnReview(1)
 turn.user(prompt)
 assert.equal(turn.verifyFile,'data.json')
 turn.observe('read',{},'fail')
 assert.equal(turn.verifyFile,undefined)
 turn.user('停')
 assert.equal(turn.verifyFile,undefined)
})
test('核验继承同代理和步骤，只调用一次宿主 read，完成后释放关联',async()=>{
 const t=sample()
 assert.match(await t.run(),/逐行一致/)
 assert.equal(t.calls.length,1)
 const [{call,tracked,owner,signal,toolStep}]=t.calls
 assert.ok(tracked && !t.verifier.owns(call.id))
 assert.equal(signal,t.controller.signal)
 assert.equal(toolStep,t.exec.toolStep)
 assert.equal(owner,t.agent)
 assert.equal(call.name,'read')
 assert.deepEqual(JSON.parse(call.arguments),{file_path:t.result.value.path})
})
test('取消、旧接口、远程、越界、同批已查、覆盖、权限变更、超长与无效写入都不触发',async()=>{
 for(const change of [t=>t.controller.abort(),t=>delete t.exec.toolStep,t=>t.exec.host={},t=>t.exec.parent={},
  t=>t.exec.toolStep.declarations=[],t=>t.tools.get=()=>({}),t=>t.result.value.operation='update',t=>t.result.value.path=resolve('other','data.json'),
  t=>t.message.content.push({id:'r',type:'tool-call',name:'read'}),t=>t.result.value.after='{}',
  t=>t.exec.arguments.content=t.result.value.after='{',t=>t.exec.arguments.content=t.result.value.after=' '.repeat(16384)+'{}']){
  const t=sample();change(t)
  assert.equal(await t.run(),undefined)
  assert.equal(t.calls.length,0)
 }
})
test('拒绝、回读不完整、差异和异常均不得给出验证成功，不自行重试',async()=>{
 for(const response of [t=>({isError:true}),t=>t.read('{"a":5}'),t=>{const r=t.read();r.value.totalLines=3;return r},()=>{throw new Error('隐私')}]) {
  const t=sample();t.response=()=>response(t)
  const note=await t.run()
  assert.match(note,/未能|不一致|未成功/)
  assert.doesNotMatch(note,/逐行一致|隐私|data.json/)
  assert.equal(t.calls.length,1)
  assert.ok(!t.verifier.owns(t.calls[0].call.id))
 }
})
test('成功回执只有紧邻下一步且写入值仍在上下文才可复用',async()=>{
 const {readbackConfirmed}=await import('../src/verify.ts')
 const turn=new TurnReview(3)
 const original=JSON.stringify({content:'{"ok":1}'})
 const call={type:'tool-call',id:'w',name:'write',arguments:original}
 const msg={role:'tool',isError:false,toolCallId:'w',content:[{type:'text',text:readbackConfirmed}]}
 const session={deriveMessages:()=>[{role:'assistant',content:[call]},msg]}
 const start=()=>{turn.user(prompt);turn.assistant('');turn.confirmReadback('w','{"ok":1}')}
 start()
 assert.ok(turn.visibleReadback(session))
 turn.observe('todo_write',{},'pass')
 assert.ok(turn.visibleReadback(session))
 call.arguments='{}'
 assert.ok(!turn.visibleReadback(session))
 call.arguments=original
 msg.isError=true
 assert.ok(!turn.visibleReadback(session))
 msg.isError=false
 assert.ok(!turn.visibleReadback({deriveMessages:()=>[msg]}))
 for(const reset of [()=>turn.assistant(''),()=>turn.user(prompt),()=>turn.observe('edit',{},'pass'),()=>turn.observe('todo_write',{},'fail')]){
  start();reset();assert.ok(!turn.visibleReadback(session))
 }
 assert.equal(requestedFile('整理资料，生成 data.json，不改原件，按原文核对。'),'data.json')
})
