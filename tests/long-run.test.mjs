import assert from 'node:assert/strict'
import test from 'node:test'
import { TurnReview } from '../src/review.ts'
import { FailureTracker } from '../src/runtime.ts'
import { hasVisiblePlan } from '../src/plan.ts'
import { fullRead } from '../src/reads.ts'
import { hasVisibleSkillBody, bundledSkills } from '../src/skills.ts'

const task = () => {
  const r=new TurnReview(1)
  r.user('修复接口，核验结果')
  r.plan(['修改','测试'].map(content=>({content,status:'completed'})))
  return r
}
test('同一工作区内相对和绝对路径交替使用，编辑后必须重新取得证据',()=>{
  for (const [cwd,check,edit] of [['/app','./src/test.mjs','/app/src/test.mjs'],['/app','/app/src/test.mjs','src/test.mjs'],['C:\\app','src/test.mjs','C:\\app\\src\\test.mjs']]) {
    const r=task()
    const inspect=status=>r.observe('bash',{command:'node --test '+check},status,undefined,'c',undefined,undefined,cwd)
    inspect('pass')
    r.observe('edit',{file_path:edit+'.tmp'},'pass',undefined,'e',undefined,undefined,cwd)
    assert.equal(r.note(),'')
    r.observe('edit',{file_path:edit},'pass',undefined,'e',undefined,undefined,cwd)
    assert.match(r.note(),/待复验/)
    inspect('skip');assert.match(r.note(),/待复验/)
    inspect('fail');assert.match(r.note(),/未通过/)
    inspect('pass');assert.equal(r.note(),'')
  }
})
test('改动多个文件、重跑同一命令、换目录和完整回执互不顶替',()=>{
  const r=task()
  const run=(dir,status)=>r.observe('pwsh',{command:'node --test a.mjs b.mjs',workdir:dir},status,undefined,'c',undefined,undefined,'/project')
  run('/project','pass');run('/other','fail')
  r.observe('apply_patch',{input:'*** Update File: /project/b.mjs\n'},'pass',undefined,'e',undefined,undefined,'/project')
  assert.match(r.note(),/1 项检查未通过，1 项涉及改动/)
  run('/other','pass')
  assert.match(r.note(),/1 项涉及改动/)
  run('/project','pass'); assert.equal(r.note(),'')
})
test('本次日志太长时不能据上次失败预读文件或断言两次同因',()=>{
  const t=new FailureTracker(),session={},args={command:'node --test x.test.mjs'}
  const report=['tests 1','suites 0','pass 0','fail 1','cancelled 0','skipped 0','todo 0','duration_ms 5.0'].map(s=>'# '+s).join('\n')
  const fail=text=>t.observe(session,'bash',args,{isError:false,content:[],value:{kind:'foreground',exitCode:1,stdout:{text},stderr:{text:''}}})
  fail(report);assert.equal(t.failedTest(session,'bash',args),true)
  assert.equal(fail('E'.repeat(20000)),'fail')
  assert.equal(t.failedTest(session,'bash',args),false)
  assert.match(t.reminder(session),/失败/)
  fail(report);assert.doesNotMatch(t.reminder(session),/至少两次/)
})
test('同源失败长日志末位、代理项和新会话独立，退出码掩盖的失败不丢提醒',()=>{
  const t=new FailureTracker(),s={},a={command:'node --test b.mjs'}
  const fail=message=>t.observe(s,'bash',a,{isError:true,error:{message:'x'.repeat(3000)+message}})
  fail('\ud800');fail('\ud801');assert.doesNotMatch(t.reminder(s),/至少两次/)
  fail('\ud801');assert.match(t.reminder(s),/至少两次/)
  assert.equal(t.reminder({}),'')
  t.clear(s);assert.equal(t.reminder(s),'')
  const summary=['tests 1','suites 0','pass 0','fail 1','cancelled 0','skipped 0','todo 0','duration_ms 3'].map(x=>'# '+x).join('\n')
  const result={isError:false,content:[],value:{kind:'foreground',exitCode:0,stdout:{text:'x'.repeat(10000)+'\n'+summary},stderr:{text:'x'.repeat(8000)}}}
  assert.equal(t.observe(s,'bash',a,result),'fail')
  assert.match(t.reminder(s),/退出码/)
})
test('清单复用时每次确认调用与回执仍可见、逐项匹配，参数可变或截断时保留提示',()=>{
  const todos=[{content:'核对',status:'in_progress'}]
  const call={type:'tool-call',name:'todo_write',id:'a',arguments:JSON.stringify({todos})}
  const item={role:'assistant',content:[Object.freeze({...call})]}, receipt={role:'tool',toolCallId:'a'}
  let history=[item,receipt]
  const session={deriveMessages:()=>history.slice()}, check=()=>hasVisiblePlan(session,'a',todos)
  assert(check());assert(check())
  todos[0].content='另一件事';assert(!check());todos[0].content='核对'
  todos[0].status='completed';assert(!check());todos[0].status='in_progress'
  history=[receipt];assert(!check())
  history=[item,{...receipt,isError:true}];assert(!check())
  history=[item,receipt];item.content=[call];assert(check())
  call.arguments='{';assert(!check())
  let args=JSON.stringify({todos})
  item.content=[Object.freeze({...call,get arguments(){return args}})]
  assert(check());args='{}';assert(!check())
})
test('重复技能只在原文完整可见时省略，最近的回执失败会向前查找',()=>{
 const skill=bundledSkills[1],content=[{type:'text',text:skill.content}]
 const history=[{role:'tool',content},{role:'tool',isError:true,content}]
 const visible=()=>hasVisibleSkillBody({deriveMessages:()=>history},{content,value:{name:skill.name,content:skill.content}})
 assert(visible());history.shift();assert(!visible())
})
test('严格逐行校验，包括空行、末行、截断、路径、额外文字和伪造行号',()=>{
 const lines=Array.from({length:2048},(_,i)=>({number:i+1,text:i%2?'𠮷':' '}))
 lines[0].text=''
 const text='<path>a</path>\n<type>file</type>\n<content>\n'+lines.map(x=>x.number+': '+x.text).join('\n')+'\n\n(End of file - total 2048 lines)\n</content>'
 const result={value:{lines,offset:1,totalLines:2048,path:'a'},content:[{type:'text',text}]}
 assert.equal(fullRead(result).text,lines.map(x=>x.text).join('\n'))
 for(const value of [text+' ',text.replace('2048:','2047:'),text.replace('>a<','>b<'),text.replace('𠮷','𠮸'),text.slice(0,-1)]){
   assert.equal(fullRead({...result,content:[{type:'text',text:value}]}),undefined)
 }
})
test('缺少命令状态的对象不能抹掉失败提示，旧版明确成功的字符串仍兼容',()=>{
  const tracker=new FailureTracker(), s={}, args={command:'node --test x.mjs'}
  tracker.observe(s,'bash',args,{isError:true,error:{message:'failed'}})
  for(const value of [{},{kind:'background'},{kind:'foreground',exitCode:null},null]) {
    assert.equal(tracker.observe(s,'bash',args,{isError:false,value}),'skip')
    assert.match(tracker.reminder(s),/失败/)
  }
  tracker.observe(s,'bash',args,{isError:false,value:'ok'})
  assert.equal(tracker.reminder(s),'')
})
test('长任务预览与变更分开核对，超过边界和停止操作不继承旧的范围或证据',()=>{
  const t=new TurnReview(1)
  const inside='修复接口。只改 src/app.js。'.padEnd(4096,'字')
  t.previewUser(inside);t.user(inside)
  t.assistant('');t.observe('edit',{file_path:'other.js'},'pass')
  assert.match(t.engineering.note(),/范围外/)
  t.user(inside+'和其他文件。')
  t.assistant('');t.observe('edit',{file_path:'other.js'},'pass')
  assert.doesNotMatch(t.engineering.note(),/范围外/)
  t.user(inside+'先别动')
  assert.equal(t.engineering.note(),'')
})
