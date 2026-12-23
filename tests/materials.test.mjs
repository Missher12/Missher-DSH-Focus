import test from 'node:test'
import assert from 'node:assert/strict'
import { TurnReview } from '../src/review.ts'
import { renderProgress } from '../src/index.ts'
import { workflowProjection } from '../src/workflow.ts'
const ask='汇总部门预算表与附件中的数字，整理成一份清单。'
const items=[{content:'读取表格',status:'completed'},{content:'合并小计',status:'in_progress'},{content:'核对',status:'pending'}]
function sessionTask(task=ask){
 const turn=new TurnReview(9)
 turn.previewUser(task)
 const state=workflowProjection.init()
 const call={role:'assistant',content:[{type:'tool-call',id:'p',name:'todo_write',arguments:JSON.stringify({todos:items})}]}
 const ack={role:'tool',toolCallId:'p',isError:false}
 const session={deriveMessages:()=>[call,ack]}
 let plan=[]
 const start=()=>{
   turn.user(task)
   turn.assistant('')
   turn.plan(items)
   plan=items
   Object.assign(state,{active:true,progressed:true,planSource:'p'})
 }
 return {turn,state,session,start,note:(failure='')=>renderProgress(session,plan,state,turn,failure)}
}
test('材料任务在首个请求提示合并独立操作，组装可重复，后续不重复抄写清单',()=>{
 for(const prompt of [ask,'整理会议记录，生成交付文件。','把两个 CSV 合并后去重，输出缺失项。','Summarize the attached documents and export the table.']){
  const {turn,note,start}=sessionTask(prompt)
  assert.match(note(),/同轮/,prompt)
  turn.user(prompt)
  assert.match(note(),/同轮/)
  start()
  assert.equal(note(),'')
  turn.observe('read',{file_path:'input.md'},'pass')
  assert.equal(note(),'')
 }
})
test('计划丢失、失败、写入、改口和收尾优先级高于静默',()=>{
 const {turn,note,session,state,start}=sessionTask()
 start()
 assert.match(note('曾失败'),/曾失败/)
 const args={command:'node --test a.mjs'}
 turn.observe('bash',args,'fail')
 assert.match(note(),/检查未通过/)
 turn.observe('bash',args,'pass')
 assert.equal(note(),'')
 const visible=session.deriveMessages
 session.deriveMessages=()=>[]
 assert.match(note(),/合并小计.*核对/)
 session.deriveMessages=visible
 state.changed=true
 turn.observe('write',{file_path:'a.md'},'pass')
 assert.match(note(),/核对/)
 state.userFollowup=true
 assert.match(note(),/只重开受影响项/)
 turn.assistant('全部完成。')
 assert.match(turn.finish(),/2 项未完成/)
 assert.equal(turn.finish(),'')
 turn.user('停')
 assert.equal(note('曾失败'),'')
})
test('单纯咨询、网站改动和失败恢复不走资料流程，任务更换后清空',()=>{
 for(const text of ['只给方案，整理两张表','请修复网站的导出按钮','整理代码并修复缺陷','帮我解释一下如何整理资料','2+2','停','']){
  assert.equal(sessionTask(text).note(),'',text)
 }
 const {turn,note}=sessionTask()
 assert.ok(note())
 turn.user('现在改做网站')
 assert.equal(note(),'')
})
test('只对成功的结构化写入回执做语法检查，不把成功写入当成内容通过',()=>{
 const {turn,note,start,state}=sessionTask()
 start()
 state.changed=true
 const write=(text,path='C:\\本地\\清单.JSON',status='pass',value={path,after:text,operation:'create'})=>
   turn.observe('write',{file_path:path,content:text},status,value)
 write('{"私密字段":}')
 assert.match(note(),/JSON.*语法/)
 assert.doesNotMatch(note(),/私密字段|本地|清单.JSON/)
 write('{"total":1}')
 assert.doesNotMatch(note(),/语法|已通过/)
 assert.match(note(),/核对/)
 for(const [text,path,status,value] of [['{','notes.md'],['{','a.json','fail'],['{','a.json','skip'],['{','a.json','pass',{}],['{','a.json','pass',{path:'a.json',operation:'create',after:'{}'}],['['.repeat(300000),'a.json']]){
  write(text,path,status,value)
  assert.doesNotMatch(note(),/语法/)
 }
})

test('同批写入两个文件，第二份成功不会覆盖第一份的语法问题，提醒只针对该批',()=>{
 const {turn,note,start}=sessionTask()
 start()
 for(const [path,content] of [['a.json','{'],['b.json','{}']]){
   turn.observe('write',{file_path:path,content},'pass',{path,operation:'update',after:content})
 }
 assert.match(note('曾失败'),/曾失败.*\n.*语法/)
 assert.match(note(),/语法/)
 turn.assistant('')
 assert.equal(note(),'')
})

test('资料清单是成果，不是要求另列工作清单，只有明确要求进度时才提示待办合并',()=>{
 for(const prompt of [ask,'请整理一份采购清单，保留附表行号。','整理两份材料，不要列待办。','汇总附件，不用跟踪进度。','Summarize the files without a checklist.']){
   const {note}=sessionTask(prompt)
   assert.match(note(),/同轮读取/)
   assert.doesNotMatch(note(),/清单|待办|勾完/)
 }
 for(const extra of ['用原生待办记录各步','按计划更新进度','列出任务清单并逐项完成','Track progress in a checklist.']){
   const {note}=sessionTask(ask+extra)
   assert.match(note(),/清单更新和当步独立工具同轮/)
 }
})
