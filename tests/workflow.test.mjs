import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workflowProjection, renderWorkflow } from '../src/workflow.ts'

function scenario() {
  let state = workflowProjection.init(), sequence = 0
  const append = (type, data, surfaceOp = 'append') => { state = workflowProjection.apply(state, { type, data, surfaceOp }) }
  const complete = (callId, isError = false) => append('tool/result', { message: { toolCallId: callId, isError } })
  const call = (name, args = {}, isError = false) => {
    const callId = `call-${++sequence}`
    append('tool/call', { name, arguments: JSON.stringify(args), callId })
    complete(callId, isError)
  }
  return { append, complete, call, note: () => renderWorkflow(state), state: () => state }
}

test('多步清单提醒按需求验收，读取技能不会消除成果核对', () => {
  const flow = scenario()
  flow.append('todo/write', { todos: [{ content: '实现', status: 'in_progress' }, { content: '验证', status: 'pending' }] })
  assert.equal(flow.note(), '')
  flow.call('edit', { file_path: '/sample/app.mjs' })
  const reminder = flow.note()
  assert.match(reminder, /核对实际成果，再用证据复核结论。缺证据先查，不符就修/)
  flow.call('bash', { command: 'node --test' })
  assert.match(flow.note(), /核对实际成果/)
  flow.call('skill', { name: 'dsh-focus-review' }, true)
  assert.match(flow.note(), /核对实际成果/)
  flow.call('skill', { name: 'dsh-focus-review' })
  flow.call('skill', { name: 'dsh-focus-delivery' })
  assert.equal(flow.note(), reminder)
})

test('普通小改不触发阶段流程，失败与取消不假装推进，新轮次和会话互不干扰', () => {
  const flow = scenario(), other = scenario()
  flow.call('edit', { file_path: '/sample/readme.md' })
  assert.equal(flow.note(), '')
  flow.call('skill', { name: 'dsh-focus-debugging' })
  flow.call('edit', {}, true)
  flow.append('tool/call', { callId: 'cancelled', name: 'edit', arguments: '{}' })
  flow.complete('cancelled', true)
  flow.complete('unrelated-success')
  assert.equal(flow.note(), '')
  flow.call('edit')
  assert.match(flow.note(), /核对实际成果/)
  assert.equal(other.note(), '')
  flow.append('turn/start', { turn: 2 })
  flow.complete('cancelled')
  assert.equal(flow.note(), '')
})

test('标完计划后继续修改成果，复验提醒保留到本轮结束', () => {
  const flow = scenario()
  flow.append('todo/write', { todos: [
    { content: '更新配置', status: 'completed' }, { content: '核对实际行为', status: 'completed' },
  ] })
  flow.call('edit')
  assert.match(flow.note(), /再次修改/)
  assert.match(flow.note(), /最新变更/)
  assert.match(flow.note(), /只复查/)
  const reminder = flow.note()
  flow.call('skill', { name: 'dsh-focus-review' })
  flow.call('skill', { name: 'dsh-focus-delivery' })
  assert.equal(flow.note(), reminder)
  flow.append('turn/start', { turn: 2 })
  assert.equal(flow.note(), '')
})

test('收到同轮后续用户消息时提醒沿用有效证据，只回到受影响项', () => {
  const flow = scenario()
  const user = { source: { kind: 'user' } }
  flow.append('turn/start', { turn: 1 })
  flow.append('user/message', user)
  flow.append('todo/write', { todos: [
    { content: '完成甲项', status: 'completed' }, { content: '推进乙项', status: 'in_progress' },
  ] })
  const before = flow.note()
  flow.append('user/message', { source: { kind: 'runtime-context' } })
  assert.equal(flow.note(), before)
  flow.append('user/message', user, { op: 'replace', startSeq: 1, endSeq: 1 })
  assert.equal(flow.note(), before)
  flow.append('user/message', user)
  assert.match(flow.note(), /只重开受影响项。未受影响且已通过的检查直接沿用/)
  flow.call('skill', { name: 'dsh-focus-review' })
  assert.match(flow.note(), /按最新用户要求/)
  flow.append('turn/start', { turn: 2 })
  flow.append('user/message', user)
  assert.equal(flow.note(), '')
})

test('上一轮处理复杂任务后，新的普通小改仍轻量执行', () => {
  const flow = scenario()
  flow.call('skill', { name: 'dsh-focus-debugging' })
  flow.call('edit')
  flow.call('skill', { name: 'dsh-focus-review' })
  flow.call('skill', { name: 'dsh-focus-delivery' })
  flow.append('turn/start', { turn: 2 })
  assert.equal(flow.note(), '')
  flow.call('edit')
  assert.equal(flow.note(), '')
})

test('只保存有界调用标识，不存文件内容，无关事件不制造状态更新', () => {
  const flow = scenario()
  flow.call('skill', { name: 'dsh-focus-debugging' })
  for (let i = 0; i < 40; i++) {
    flow.append('tool/call', { callId: `edit-${i}`, name: 'edit', arguments: 'private-source-content' })
  }
  assert.equal(flow.state().pending.length, 32)
  assert.ok(!JSON.stringify(flow.state()).includes('private-source-content'))
  const before = flow.state()
  flow.append('tool/call', { callId: 'bad-json', name: 'skill', arguments: '{' })
  flow.append('assistant/message', {})
  assert.equal(flow.state(), before)
  flow.complete('edit-0')
  assert.equal(flow.state(), before)
  flow.complete('edit-39')
  assert.match(flow.note(), /核对实际成果/)
})

test('只读资料完成清单后转入答复校对，重复标记完成沿用同样的提示', () => {
  const flow = scenario()
  const todos = [{ content: '提取三份报价', status: 'in_progress' }, { content: '核对条件并给出建议', status: 'pending' }]
  flow.append('todo/write', { todos })
  flow.call('read', { file_path: '/sample/报价.md' })
  assert.equal(flow.note(), '')
  flow.append('todo/write', { todos: [{ ...todos[0], status: 'completed' }, { ...todos[1], status: 'in_progress' }] })
  const note = flow.note()
  assert.match(note, /用证据复核结论/)
  const done = todos.map(item => ({ ...item, status: 'completed' }))
  flow.append('todo/write', { todos: done })
  const delivery = flow.note()
  assert.match(delivery, /核对实际成果，补齐可解决的缺口，再校对答复/)
  assert.notEqual(delivery, note)
  flow.append('todo/write', { todos: done })
  assert.equal(flow.note(), delivery)
  flow.call('apply_patch')
  assert.match(flow.note(), /再次修改/)
  flow.append('turn/start', { turn: 2 })
  assert.equal(flow.note(), '')
})
