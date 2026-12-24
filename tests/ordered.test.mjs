import test from 'node:test'
import assert from 'node:assert/strict'
import { OrderedCheck, eligible } from '../src/ordered.ts'
const cwd='/work'
const plan={files:['book.mjs','book.test.mjs'],route:'edit'}
const cmd='node --test book.test.mjs'
const query='修复预约接口，同键同参返回原对象。只改 book.mjs。运行 '+cmd+'，简报结果。'
const args={command:cmd}
const result={value:{path:'/work/book.mjs',before:'old',after:'new'}}
function setup(mutate=()=>{}){
 const agent={session:{header:{cwd}},inbox:{nextStep:[],nextTurn:[]}}
 const edit={name:'edit',host:'bound'},bash={name:'bash',host:'bound'}
 const step={agent,declarations:[edit,bash],declares:t=>step.declarations.includes(t)}
 const tools={get:n=>step.declarations.find(t=>n===t.name)}
 mutate({edit,bash,step,tools})
 const tracker=OrderedCheck.create(plan,step,tools,agent)
 const exec=(definition,params)=>({token:Symbol(),toolStep:step,agent,signal:new AbortController().signal,arguments:params,name:definition.name,definition})
 return {agent,tracker,edit:exec(edit,{file_path:'book.mjs'}),check:exec(bash,args)}
}
test('仅点名的单文件小改、交付复核和复现后重跑采用同轮串行',()=>{
 assert.equal(eligible(query,plan,false),true)
 assert.equal(eligible('修复。先运行 '+cmd+'，确认失败后只改 book.mjs。再运行同一测试。',plan,true),true)
 assert.equal(eligible('复现后停下',plan,true),false)
 assert.equal(eligible('只改文稿。交付前运行 '+cmd+'，并调用 dsh-focus-review 技能核对结果。',{route:'document',files:['book.md',plan.files[1]]},false),true)
 for(const suffix of ['逐步解释','分开调用','先说明','不要合并','改完等我','还要跑第二项测试','要求额外验证','再运行 node --test other.test.mjs','先确认','禁止同轮','only after approval'])assert.equal(eligible(query+suffix,plan,false),false,suffix)
 assert.equal(eligible('普通改文案',plan,false),false)
 assert.equal(eligible(query,{...plan,route:'async'},false),false)
})
test('原生编辑回执先完成，随后同一步指定测试才可共用证据，仅能消费一次',()=>{
 const {tracker:t,edit,check}=setup()
 assert.ok(t)
 t.begin(edit)
 assert.equal(t.result(edit,true,result.value),false)
 t.begin(check)
 assert.equal(t.result(check,true),true)
 assert.equal(t.result(check,true),false)
})
test('乱序、并发、跳过启动回调、不同执行标识、替换工具、拒绝、取消和新指令都不提升证据',()=>{
 for(const fault of ['reverse','overlap','missing','different-id','different-tool','bad-edit','bad-shell','host','cwd','parent','cancel','extra','other','new','different-path','swapped','mixed']){
  const {tracker:t,agent,edit,check}=setup()
  if(fault==='reverse')t.begin(check)
  t.begin(edit)
  if(fault==='overlap')t.begin(check)
  t.result(edit,fault!=='bad-edit',fault==='different-path'?{...result.value,path:'/work/other.mjs'}:result.value)
  if(fault==='host')check.host='remote'
  if(fault==='cwd')agent.session.header.cwd='/other'
  if(fault==='new')agent.inbox.nextStep.push({})
  if(fault==='other')check.arguments={command:'node --test other.test.mjs'}
  if(fault==='extra')t.begin({...check,name:'read'})
  if(fault==='parent')check.parent={}
  if(fault==='mixed')check.arguments={command:cmd+' || true'}
  if(fault==='different-tool')check.definition={...check.definition}
  if(fault==='swapped')check.toolStep={...check.toolStep}
  if(!['missing','overlap','reverse'].includes(fault))t.begin(check)
  if(fault==='different-id')check.token=Symbol()
  if(fault==='cancel')check.signal=AbortSignal.abort()
  assert.equal(t.result(check,fault!=='bad-shell'),false,fault)
 }
})
test('不确定有顺序保证或缺少声明时沿用分轮执行',()=>{
 for(const alter of [({edit})=>edit.isConcurrencySafe=()=>true,({bash})=>bash.host='independent',({tools})=>tools.get=()=>({}),({step})=>delete step.declares,({step})=>step.declarations=[]]){
   assert.equal(setup(alter).tracker,undefined)
 }
})
test('PowerShell 本机串行、路径规范化、宿主未声明文稿技能及用户要求单独执行',()=>{
 const s=setup(({bash})=>{bash.name='pwsh'})
 assert.match(s.tracker.hint,/pwsh/)
 s.tracker.begin(s.edit)
 s.tracker.result(s.edit,true,result.value)
 s.check.arguments={...args,workdir:'.',timeoutMs:120000}
 s.tracker.begin(s.check)
 assert.ok(s.tracker.result(s.check,true))
 const step=s.edit.toolStep
 assert.equal(OrderedCheck.create({...plan,route:'document'},step,{get:n=>step.declarations.find(t=>t.name===n)},s.agent),undefined)
 assert.equal(eligible(query+'单独运行。',plan,false),false)
})
test('只有完整修改回执并且下一项确是同一条命令才放行复用，文件不匹配时回退',()=>{
 for(const mismatch of [undefined,{after:'partial'}, {path:'/work/book.mjs',before:'text'}, {...result.value,path:'/work/not-book.mjs'}]){
   const s=setup()
   s.tracker.begin(s.edit)
   s.tracker.result(s.edit,true,mismatch)
   s.tracker.begin(s.check)
   assert.equal(s.tracker.result(s.check,true),false)
 }
})
