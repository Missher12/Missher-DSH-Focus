import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TurnReview } from '../src/review.ts'

const done = [{content: '报价甲', status:'completed'},{content:'报价乙', status:'completed'}]
const open = [done[0], {content:'报价乙', status:'in_progress'}]
const final = '两份报价已全部完成，测试全部通过。'
function review(plan = done) {
  const r = new TurnReview(7)
  r.user('核算两份报价，检查结果')
  r.plan(plan)
  return r
}
function finish(r, text) {
  r.assistant(text)
  return r.finish()
}
const check = (r, command, status = 'pass') => r.observe('bash', {command}, status)
const edit = (r, file_path) => r.observe('edit', {file_path}, 'pass')

test('只纠正本轮明确的过早完成，每轮最多一次，不复述历史内容', () => {
  const r = review(open)
  assert.equal(finish(r, '正在核算第二份。'), '')
  const correction = finish(r, final)
  assert.match(correction, /清单.*未完成/)
  assert.doesNotMatch(correction, /报价乙/)
  assert.equal(finish(r, final), '')
  r.plan(open)
  assert.equal(finish(r, final), '')
  assert.equal(finish(review(done), final), '')
  assert.equal(finish(review(open.slice(1)), final), '')
  assert.equal(finish(new TurnReview(8), final), '')
})
test('停手、预算、卡点、明确未完成和用户改口不追加修正', () => {
  for (const answer of ['第一项已完成，第二项待确认。','没有全部完成。','测试通过，尚未获授权。','测试全部通过？','All done except for missing data.', '已完成。还需要你提供文件。']) {
    assert.equal(finish(review(open), answer), '',answer)
  }
  for (const user of ['先停下','不用再检查','只给方案','仅汇报进度','Stop now','不要继续']) {
    const r = review(open)
    r.user(user)
    r.plan(open)
    assert.equal(finish(r, final), '', user)
  }
  const changed = review(open)
  changed.user('改成只核对甲')
  assert.equal(finish(changed, final), '')
  const interrupted = review(open)
  interrupted.interrupted = true
  assert.equal(finish(interrupted, final), '')
})
test('同项检查须真正成功，无关成功和读取调试技能不能覆盖，遇到阻塞不原样重试', () => {
  const r = review()
  check(r,'node audit.mjs A.txt','fail')
  check(r,'node audit.mjs B.txt')
  r.observe('skill',{name:'dsh-focus-debugging'},'pass')
  assert.match(r.note(), /1 项检查未通过/)
  assert.doesNotMatch(r.note(), /A.txt|audit/)
  assert.match(finish(r, final), /未通过/)
  const fixed = review()
  check(fixed,'node audit.mjs A.txt','fail')
  edit(fixed,'A.txt')
  check(fixed,'node audit.mjs A.txt')
  assert.equal(finish(fixed, final), '')
  const repeat = review()
  check(repeat,'npm test','fail')
  check(repeat,'npm test','fail')
  assert.match(finish(repeat, final),/不要原样重试/)
})
test('按命令实际点名的文件复验，写入失败、读操作和无关文件不影响证据', () => {
  const r = review()
  check(r,'node check.mjs "a 1.txt"')
  check(r,'node check.mjs b.txt')
  r.observe('write',{file_path:'b.txt'},'fail')
  r.observe('read',{file_path:'b.txt'},'pass')
  edit(r,'c.txt')
  assert.equal(r.note(),'')
  edit(r,'./a 1.txt')
  check(r,'node check.mjs b.txt')
  assert.match(r.note(), /1 项.*复验/)
  assert.doesNotMatch(r.note(), /a 1.txt|check.mjs/)
  check(r,'node check.mjs "a 1.txt"')
  assert.equal(r.note(),'')
  assert.equal(finish(r, final),'')
})
test('Windows 路径、测试后改动、重复核对和外部工具均有边界', () => {
  const r = review()
  r.observe('pwsh',{command:'node check.mjs "C:\\docs\\a.txt"'},'pass')
  edit(r,'C:/docs/a.txt')
  assert.match(finish(r, 'All tests passed.'), /复验/)
  const quiet = review()
  check(quiet,'git status','fail')
  check(quiet,'echo test','fail')
  check(quiet,'node --test','skip')
  assert.equal(finish(quiet, final),'')
  for(let i=0;i<100;i++) check(quiet,'node verify.mjs '+i,'fail')
  assert.match(quiet.note(), /24 项检查未通过/)
})

test('区分整体完成、阶段完成和限定请求，改要求之后等待更新计划', () => {
  for (const answer of ['任务已全部完成。', '任务已完成。', '都做好了。', '已完成全部任务。']) {
    assert.match(finish(review(open), answer), /未完成/, answer)
  }
  for (const answer of ['第一项已完成，第二项进行中。', '未全部通过。', '测试通过，剩余一项还在处理。']) {
    assert.equal(finish(review(open), answer), '', answer)
  }
  for (const request of ['先别继续了', '停手', '只要分析', '不用再做', '别继续', '到此为止']) {
    const r = review()
    r.user(request)
    r.plan(open)
    assert.equal(finish(r, final), '', request)
  }
  const r = review()
  r.user('只需要核对两份报价并修正结果')
  r.plan(open)
  assert.match(finish(r, final), /未完成/)
})

test('补丁只影响点名的文件，改口后期间的编辑仍使旧证据失效', () => {
  const r = review()
  check(r,'node audit.mjs A.txt')
  check(r,'node audit.mjs B.txt')
  r.user('保留甲，只修正乙')
  r.observe('apply_patch', {input:'*** Begin Patch\n*** Update File: B.txt\n@@\n-1\n+2\n*** End Patch'},'pass')
  assert.equal(r.note(), '')
  r.plan(done)
  assert.match(r.note(), /1 项.*复验/)
  check(r,'node audit.mjs B.txt')
  assert.equal(finish(r, final), '')
})
