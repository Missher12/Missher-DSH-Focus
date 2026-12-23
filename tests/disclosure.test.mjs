import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bundledSkills, guidance } from '../src/skills.ts'
import { FailureTracker } from '../src/runtime.ts'
import { TurnReview } from '../src/review.ts'
import { workflowProjection } from '../src/workflow.ts'
import { renderProgress } from '../src/index.ts'

const plan = [{content:'计算甲',status:'completed'}, {content:'复验乙',status:'in_progress'}, {content:'交付丙',status:'pending'}]
const source = { role:'assistant',content:[{type:'tool-call',name:'todo_write',id:'list',arguments:JSON.stringify({todos:plan})}] }
const receipt = {role:'tool',toolCallId:'list',isError:false}
function fixture() {
  const session={deriveMessages:()=>[source, receipt]}
  const workflow={...workflowProjection.init(),active:true,progressed:true,planSource:'list'}
  const turn=new TurnReview(1)
  turn.user('核对金额和单位，按清单交付')
  turn.plan(plan)
  return {session,turn,workflow,note:(failure='')=>renderProgress(session,plan,workflow,turn,failure)}
}
test('首条提醒可重复组装，收到回复后静默，清单压缩或缺回执立即恢复',()=>{
  const {session,turn,note}=fixture()
  assert.match(note(),/复验乙/)
  assert.match(note(),/复验乙/)
  turn.assistant('')
  turn.observe('read',{file_path:'b'},'pass')
  assert.equal(note(),'')
  for (const messages of [[receipt],[source],[source,{...receipt,isError:true}],[]]){
    session.deriveMessages=()=>messages
    assert.match(note(),/复验乙.*交付丙/)
  }
})
test('后台保留失败和过期证据，复核最多一次，同项通过后不再打扰',()=>{
  const {turn,note}=fixture(), args={command:'node audit.mjs b.txt'}
  turn.assistant('')
  assert.equal(note('同因失败'),'同因失败')
  turn.observe('bash',args,'fail')
  assert.match(note(),/1 项检查未通过/)
  turn.observe('bash',args,'pass')
  assert.equal(note(),'')
  turn.observe('write',{file_path:'b.txt'},'pass')
  assert.match(note(),/待复验/)
  turn.assistant('全部完成。')
  assert.match(turn.finish(),/2 项未完成.*1 项涉及改动/)
  assert.equal(turn.finish(),'')
})
test('改要求、再次修改、失败和停手的优先级高于静默',()=>{
  const {turn,workflow,note}=fixture()
  turn.assistant('')
  turn.observe('edit',{file_path:'b.txt'},'pass')
  assert.match(note(),/核对实际成果/)
  turn.assistant('')
  workflow.userFollowup=true
  assert.match(note('同因失败'),/只重开受影响项.*\n同因失败/)
  assert.match(note(),/只重开受影响项/)
  turn.user('停手，不要继续。')
  assert.equal(note('同因失败'),'')
  turn.assistant('全部完成。')
  assert.equal(turn.finish(),'')
})
test('常驻指引保留校对和授权边界，六项技能有短正文和可用的专项资料',()=>{
  assert.ok(guidance.length<=130)
  assert.match(guidance,/旧清单不授权/)
  assert.match(guidance,/交付前三遍校对/)
  for(const skill of bundledSkills){
    assert.ok(skill.content.length<=280,skill.name)
    assert.ok(skill.description.length<=32,skill.name)
    assert.equal(skill.resourceBase.kind,'directory')
    assert.match(skill.content,/按需|仅当|仅在|才读/)
    const refs=[...skill.content.matchAll(/引用\/[\u4e00-\u9fa5]+\.md/g)]
    assert.ok(refs.length,skill.name)
    for(const [path] of refs){
      const body=readFileSync(join(skill.resourceBase.path,path),'utf8')
      assert.ok(body.length>80)
      assert.equal(skill.content.includes(body.trim()),false)
    }
  }
})

test('正常重复读取交给宿主提示，Focus 只负责缺口和失败',()=>{
  const {turn,note}=fixture()
  for(let i=0;i<5;i++){
    turn.assistant('')
    turn.observe('read',{file_path:'私密路径'},'pass')
    assert.equal(note(),'')
  }
  turn.assistant('全部完成。')
  assert.match(turn.finish(),/2 项未完成/)
})
test('清单编号仍在但正文被截断、替换或只剩部分条目时不静默',()=>{
  const {turn,session,note}=fixture()
  turn.assistant('')
  for(const args of ['{}','{"todos":','null',JSON.stringify({todos:plan.slice(1)}),
    JSON.stringify({todos:plan.map(t=>({...t,content:'被替换'}))}),
    JSON.stringify({todos:plan.map(t=>({...t,status:'completed'}))})]){
    session.deriveMessages=()=>[{...source,content:[{...source.content[0],arguments:args}]},receipt]
    assert.match(note(),/复验乙.*交付丙/)
  }
})
test('业务描述里的取消按钮不是停手要求，失败提示仍在',()=>{
  const {turn,note}=fixture()
  turn.user('给网站添加取消按钮')
  assert.match(note('工具曾失败'),/工具曾失败/)
})

test('叫停后有迟到的清单或完成消息，也不能再追加复核',()=>{
  for(const text of ['停','请先停一下。','请先暂停','取消','不要继续。','Stop now']){
    const {turn,note}=fixture()
    turn.user(text)
    turn.plan(plan)
    turn.assistant('全部完成。')
    assert.equal(note('工具曾失败'),'',text)
    assert.equal(turn.finish(),'',text)
  }
})

test('控件名称不会误关收尾复核，真正的停手要求仍然优先',()=>{
  for(const text of ['给网站添加取消按钮','调整「暂停」图标','检查“取消”按钮的文字']){
    const {turn}=fixture()
    turn.user(text)
    turn.plan(plan)
    turn.assistant('全部完成。')
    assert.match(turn.finish(),/未完成/,text)
  }
  const {turn}=fixture()
  turn.user('先停下，别继续做取消按钮了。')
  turn.plan(plan)
  turn.assistant('全部完成。')
  assert.equal(turn.finish(),'')
})

test('宿主先取出叫停消息时立即静默，预览不会清空未通过的检查',()=>{
  const {turn,note}=fixture()
  turn.observe('bash',{command:'node audit.mjs b.txt'},'fail')
  assert.match(note(),/检查未通过/)
  turn.previewUser('停')
  assert.equal(note(),'')
  turn.previewUser('继续处理')
  assert.match(note(),/检查未通过/)
  turn.user('停')
  turn.plan(plan)
  turn.assistant('全部完成。')
  assert.equal(turn.finish(),'')
})


test('前台测试已明确失败，首次保留短提醒，同因重复失败升级，复验通过才清除',()=>{
  const report=['# tests 2','# suites 0','# pass 1','# fail 1','# cancelled 0','# skipped 0','# todo 0','# duration_ms 8.2'].join('\r\n')
  for(const tool of ['bash','pwsh']){
    const tracker=new FailureTracker(), session={}
    const args={command: tool==='pwsh'?'node.exe --test foo.test.js':'node --test foo.test.js'}
    const result={isError:false,value:{kind:'foreground',exitCode:1,stdout:{text:report},stderr:{text:''}},content:[]}
    const backup=structuredClone(result)
    assert.equal(tracker.observe(session,tool,args,result),'fail')
    const note=tracker.reminder(session)
    assert.ok(note.includes(tool))
    assert.match(note,/测试未通过.*原检查/)
    assert.doesNotMatch(note,/dsh-focus-debugging/)
    assert.deepEqual(result,backup)
    tracker.observe(session,tool,args,result)
    assert.match(tracker.reminder(session),/至少两次.*换方法.*dsh-focus-debugging/)
    const success={...result,value:{...result.value,exitCode:0,stdout:{text:report.replace('pass 1','pass 2').replace('fail 1','fail 0')}}}
    assert.equal(tracker.observe(session,tool,args,success),'pass')
    assert.equal(tracker.reminder(session),'')
  }
})

test('截断、退出码掩盖及其他工具错误均保留常规诊断',()=>{
  const text=['ℹ tests 2','ℹ suites 0','ℹ pass 1','ℹ fail 1','ℹ cancelled 0','ℹ skipped 0','ℹ todo 0','ℹ duration_ms 1.8'].join('\n')
  for(const [exitCode,truncated,command] of [[1,true,'node --test'],[0,false,'node --test'],[1,false,'ls']]){
    const tracker=new FailureTracker(),session={}
    const result={isError:false,value:{kind:'foreground',exitCode,stdout:{text,truncated},stderr:{text:''}},content:[]}
    assert.equal(tracker.observe(session,'bash',{command},result),'fail')
    assert.match(tracker.reminder(session),/dsh-focus-debugging/)
    if(!exitCode)assert.match(tracker.reminder(session),/退出码为 0/)
  }
})
