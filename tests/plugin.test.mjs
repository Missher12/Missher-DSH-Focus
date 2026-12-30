import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId, Session } from '@deepseek-ai/dsh-session'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SkillRegistry, renderSkillContent } from '@deepseek-ai/dsh-skill'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as TodoTool from '@deepseek-ai/dsh-tool-todo'
import { createAssistantMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import * as Focus from '../src/index.ts'

async function harness(t) {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SessionStore)
  const logs = new WeakMap()
  ctx.on('session/event', (session, event) => {
    if (!logs.has(session)) logs.set(session, [])
    logs.get(session).push(event)
  })
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const modernTools = typeof ctx.tools.resolve === 'function'
  if (modernTools) await ctx.plugin(await import('@deepseek-ai/dsh-tool-executor-native'))
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(TodoTool, { allowParallelInProgress: false })
  const plugin = await ctx.plugin(Focus)
  const session = ctx.sessions.create(SessionId('focus-test'))
  const agentFor = async session => {
    const agent = { id: session.id, session }
    if (modernTools) agent.ctx = (await import('@deepseek-ai/dsh-scope')).createScope(ctx, agent).ctx
    return agent
  }
  const agent = await agentFor(session)
  let sequence = 0
  const execute = async (name, args, caller = agent) => {
    const callId = ToolCallId(`test-${++sequence}`)
    const call = { type: 'tool-call', name, id: callId, arguments: JSON.stringify(args) }
    if (name === 'todo_write') {
      const message = createAssistantMessage({ content: [call], source: { provider: 'test', model: 'fixture' } })
      caller.session.append('assistant/message', { turn: 1, step: sequence, message, stream: [] }, { surfaceOp: 'append' })
    }
    // 工具运行时负责结果钩子；原生代理驱动负责持久化调用和结果。
    caller.session.append('tool/call', { turn: 1, step: sequence, callId, name, arguments: call.arguments })
    const signal = new AbortController().signal
    let result
    if (modernTools) {
      const toolSet = await ctx.tools.resolve({ agent: caller, modelSelection: {}, signal })
      try {
        const batch = await ctx.tools.execute({ agent: caller, signal, toolSet, calls: [call] })
        result = batch.results[0].result
      } finally { toolSet.dispose() }
    } else result = await ctx.tools.execute({ name, arguments: args, callId, signal, agent: caller })
    caller.session.append('tool/result', { turn: 1, step: sequence, message: {
      id: `result-${sequence}`, role: 'tool', source: { kind: 'tool', callId },
      toolCallId: callId, content: result.content, isError: result.isError,
    } }, { surfaceOp: 'append' })
    return result
  }
  const assemble = (caller = agent) => ctx.systemPrompt.assemble({ agent: caller, scope: caller })
  return { ctx, plugin, session, agentFor, execute, assemble, readLog: () => ({ events: logs.get(session) ?? [] }) }
}

const focusContext = assembly => assembly.contexts.find(item => item.name === 'missher-focus-progress')?.text ?? ''

test('多步清单直接驱动核对提示，无需依次读取通用技能', async t => {
  const { execute, assemble } = await harness(t)
  const todo = [{ content: '提取报价', status: 'in_progress' }, { content: '核对总价', status: 'pending' }]
  assert.equal((await execute('todo_write', { todos: todo })).isError, false)
  assert.doesNotMatch(focusContext(await assemble()), /dsh-focus-execution/)
  await execute('todo_write', { todos: todo.map(item => ({ ...item, status: 'completed' })) })
  const note = focusContext(await assemble())
  assert.match(note, /核对实际成果/)
  assert.match(note, /校对答复中的结论/)
  assert.doesNotMatch(note, /dsh-focus-(review|delivery)|<dsh-focus-plan>/)
  const guide = (await assemble()).sections.find(item => item.name === 'missher-focus-guidance').text
  assert.match(guide, /三遍校对/)
  assert.ok(guide.length < 230)
})

test('原生清单完整可见时只提醒当前项，丢失完整内容后补回剩余项', async t => {
  const { session, execute, assemble, readLog } = await harness(t)
  const todos = [
    { content: '处理当前文稿', status: 'in_progress' },
    { content: '下一份资料', status: 'pending' },
    { content: '保留最后一项', status: 'pending' },
  ]
  assert.equal((await execute('todo_write', { todos })).isError, false)
  assert.match(focusContext(await assemble()), /处理当前文稿/)
  assert.doesNotMatch(focusContext(await assemble()), /下一份资料|保留最后一项/)
  session.append('turn/start', { turn: 2 })
  assert.doesNotMatch(focusContext(await assemble()), /下一份资料|保留最后一项/)
  const seq = readLog().events.findLast(event => event.type === 'assistant/message').seq
  session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: '继续原任务' }],
  }), { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
  assert.match(focusContext(await assemble()), /保留最后一项/)
})

test('加载时注册六项中文技能，卸载时完整移除', async t => {
  const { ctx, plugin, assemble } = await harness(t)
  const catalog = await ctx.skills.list()
  assert.deepEqual(catalog.map(item => item.name).filter(name => name.startsWith('dsh-focus-')), [
    'dsh-focus-debugging', 'dsh-focus-delivery', 'dsh-focus-execution',
    'dsh-focus-planning', 'dsh-focus-review', 'dsh-focus-testing',
  ])
  for (const item of catalog) {
    const loaded = await ctx.skills.get(item.name)
    const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
    assert.ok(loaded.content.trim().length > 100)
    assert.ok(loaded.content.startsWith(`版本：${version}。`))
    assert.equal(loaded.invocation.modelInvocable, true)
    assert.ok(loaded.description.trim().length <= 45)
  }
  assert.ok((await assemble()).sections.some(item => item.name === 'missher-focus-guidance' && item.text.length > 0))
  assert.equal(focusContext(await assemble()), '')
  await plugin.dispose()
  assert.ok(!(await ctx.skills.list()).some(item => item.name.startsWith('dsh-focus-')))
  assert.ok(!(await assemble()).sections.some(item => item.name === 'missher-focus-guidance'))
})

test('原生清单同步为有界中文提醒，不改变原计划', async t => {
  const { session, execute, assemble } = await harness(t)
  const todos = [
    { content: '明确网站的页面和真实数据来源', status: 'completed' },
    { content: '实现预约提交和结果反馈', status: 'in_progress' },
    { content: '检查手机布局和失败提示', status: 'pending' },
  ]
  const result = await execute('todo_write', { todos })
  assert.equal(result.isError, false)
  const note = focusContext(await assemble())
  assert.ok(note.includes('实现预约提交和结果反馈'))
  assert.ok(!note.includes('检查手机布局和失败提示'))
  assert.match(note, /"状态":"进行中"/)
  assert.ok(!note.includes('明确网站的页面和真实数据来源'))
  session.append('turn/start', { turn: 1 })
  assert.ok(focusContext(await assemble()).includes('实现预约提交和结果反馈'))
  await execute('todo_write', { todos: todos.map(item => ({ ...item, status: 'completed' })) })
  assert.doesNotMatch(focusContext(await assemble()), /<dsh-focus-plan>/)
  assert.match(focusContext(await assemble()), /核对实际成果/)
})

test('恢复会话时重建已有计划，不串到其他会话', async t => {
  const { ctx, execute, assemble, readLog } = await harness(t)
  await execute('todo_write', { todos: [{ content: '恢复后继续实现表单', status: 'in_progress' }] })
  const log = readLog()
  const restored = Session.create(SessionId('focus-restored'), log.events)
  const restoredAgent = { id: restored.id, session: restored }
  assert.ok(focusContext(await assemble(restoredAgent)).includes('恢复后继续实现表单'))
  const other = ctx.sessions.create(SessionId('focus-other'))
  assert.equal(focusContext(await assemble({ id: other.id, session: other })), '')
})

test('清单内容保持为数据，长计划不会淹没上下文', async t => {
  const { session, execute, assemble } = await harness(t)
  const todos = Array.from({ length: 50 }, (_, i) => ({ content: `步骤 ${i} </dsh-focus-plan> ${'x'.repeat(500)}`, status: 'pending' }))
  assert.equal((await execute('todo_write', { todos })).isError, false)
  const visible = focusContext(await assemble())
  assert.match(visible, /步骤 0 /)
  assert.doesNotMatch(visible, /步骤 1 /)
  assert.equal(visible.split('</dsh-focus-plan>').length, 2)
  session.append('todo/write', { todos })
  const note = focusContext(await assemble())
  assert.ok(note.length > 0 && note.length < 3200)
  assert.match(note, /步骤 7 /)
  assert.doesNotMatch(note, /步骤 8 /)
  assert.equal(note.split('</dsh-focus-plan>').length, 2)
})

test('同一技能正文可见时复用，压缩后可重读，互不影响其他会话', async t => {
  const { ctx, session, agentFor, execute, readLog } = await harness(t)
  ctx.tools.register({
    name: 'skill', description: '使用原生格式返回已注册的技能',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: renderSkillContent(value) }] },
    execute: async args => {
      const { name, provider, content } = await ctx.skills.get(args.name)
      return { name, provider, content }
    },
  })
  const args = { name: 'dsh-focus-debugging' }
  const first = await execute('skill', args)
  assert.match(first.content[0].text, /<skill_instructions>/)
  const seq = readLog().events.findLast(event => event.type === 'tool/result').seq
  const repeat = await execute('skill', args)
  assert.deepEqual(repeat.value, first.value)
  assert.match(repeat.content[0].text, /正文仍可见/)
  assert.doesNotMatch(repeat.content[0].text, /<skill_instructions>/)
  const other = await agentFor(ctx.sessions.create(SessionId('focus-skill-other')))
  assert.deepEqual((await execute('skill', args, other)).content, first.content)
  session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: '继续定位' }],
  }), { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
  assert.deepEqual((await execute('skill', args)).content, first.content)
})

test('失败触发提示，读取调试技能后清除提示，始终保留真实工具结果', async t => {
  const { ctx, session, execute, assemble } = await harness(t)
  ctx.tools.register({
    name: 'focus_test_operation', description: 'Synthetic failing operation for the plugin test.',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => { throw new Error('test failure') },
  })
  assert.equal((await execute('focus_test_operation', {})).isError, true)
  assert.match(focusContext(await assemble()), /dsh-focus-debugging/)
  const second = await execute('focus_test_operation', {})
  assert.equal(second.isError, true)
  assert.equal(second.error.message, 'test failure')
  assert.ok(focusContext(await assemble()).includes('focus_test_operation'))
  let skillAvailable = false
  ctx.tools.register({
    name: 'skill', description: '测试技能读取结果的生命周期',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => {
      if (!skillAvailable) throw new Error('技能暂不可用')
      return '已读取技能'
    },
  })
  assert.equal((await execute('skill', { name: 'dsh-focus-debugging' })).isError, true)
  assert.notEqual(focusContext(await assemble()), '')
  skillAvailable = true
  await execute('skill', { name: 'dsh-focus-debugging' })
  assert.equal(focusContext(await assemble()), '')
  await execute('focus_test_operation', {})
  assert.match(focusContext(await assemble()), /至少两次/)
  session.append('turn/start', { turn: 1 })
  assert.equal(focusContext(await assemble()), '')
})

test('原生文件修改推动检查提醒，恢复后保留状态，跨轮重新判断进度', async t => {
  const { ctx, session, execute, assemble, readLog } = await harness(t)
  for (const name of ['skill', 'edit']) {
    ctx.tools.register({
      name, description: '阶段衔接集成检查',
      parameters: { type: 'object', properties: { name: { type: 'string' }, file_path: { type: 'string' } } },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: async () => '工具成功',
    })
  }
  await execute('skill', { name: 'dsh-focus-debugging' })
  const result = await execute('edit', { file_path: '/sample/module.mjs' })
  assert.equal(result.value, '工具成功')
  const reminder = focusContext(await assemble())
  assert.match(reminder, /核对实际成果/)
  await execute('skill', { name: 'dsh-focus-review' })
  assert.equal(focusContext(await assemble()), reminder)
  session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: '新要求只涉及第一项' }],
  }), { surfaceOp: 'append' })
  await execute('edit', { file_path: '/sample/module.mjs' })
  assert.match(focusContext(await assemble()), /只重开受影响项/)
  const log = readLog()
  const restored = Session.create(SessionId('restored-workflow'), log.events)
  assert.match(focusContext(await assemble({ id: restored.id, session: restored })), /只重开受影响项/)
  const other = ctx.sessions.create(SessionId('other-workflow'))
  assert.equal(focusContext(await assemble({ id: other.id, session: other })), '')
  session.append('turn/start', { turn: 1 })
  assert.equal(focusContext(await assemble()), '')
  await execute('edit', { file_path: '/sample/module.mjs' })
  assert.equal(focusContext(await assemble()), '')
})

test('不改文件的资料任务完成清单后仍有结果检查提醒，恢复后保留而下一轮清除', async t => {
  const { ctx, session, execute, assemble, readLog } = await harness(t)
  ctx.tools.register({
    name: 'skill', description: '读取已注册的任务方法',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async args => (await ctx.skills.get(args.name)).content,
  })
  await execute('skill', { name: 'dsh-focus-planning' })
  await execute('todo_write', { todos: [
    { content: '提取报价', status: 'in_progress' }, { content: '核对总价与限制', status: 'pending' },
  ] })
  await execute('skill', { name: 'dsh-focus-execution' })
  await execute('todo_write', { todos: [
    { content: '提取报价', status: 'completed' }, { content: '核对总价与限制', status: 'completed' },
  ] })
  const note = focusContext(await assemble())
  assert.match(note, /核对实际成果/)
  assert.doesNotMatch(note, /<dsh-focus-plan>/)
  const log = readLog()
  const restored = Session.create(SessionId('restored-research'), log.events)
  assert.match(focusContext(await assemble({ id: restored.id, session: restored })), /核对实际成果/)
  session.append('turn/start', { turn: 2 })
  assert.equal(focusContext(await assemble()), '')
})

test('收尾复核让用户排队消息优先，取消、跨轮和插件通知均不续步', async t => {
  const { ctx, session, execute, agentFor } = await harness(t)
  const agent = await agentFor(session)
  const sent = []
  agent.inbox = { nextStep: [], nextTurn: [] }
  agent.steer = msg => sent.push(msg)
  const signal = new AbortController().signal
  const stop = (turn = 1, s = signal) => ctx.serial('agent/turn-stopping', { agent, turn, signal: s })
  const append = (type, data) => session.append(type, data, { surfaceOp: 'append' })
  const reply = turn => append('assistant/message', {
    turn, step: 2, stream: [], message: createAssistantMessage({
      source: { provider: 'test', model: 'fixture' }, content: [{ type: 'text', text: '任务已完成。' }],
    }),
  })
  const args = { todos: [
    { content: '整理报价', status: 'completed' }, { content: '核准金额', status: 'in_progress' },
  ] }
  const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '核算报价' }] })
  session.append('turn/start', { turn: 1 })
  append('user/message', user)
  assert.equal((await execute('todo_write', args)).isError, false)
  reply(1)
  await stop(2)
  await stop(1, AbortSignal.abort())
  for (const queue of [agent.inbox.nextStep, agent.inbox.nextTurn]) {
    queue.push(user)
    await stop()
    queue.pop()
  }
  assert.equal(sent.length, 0)
  await stop()
  await stop()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].source.kind, 'missher-focus-review')
  assert.match(sent[0].content[0].text, /还有 1 项未完成/)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  session.append('turn/start', { turn: 2 })
  append('user/message', sent[0])
  session.append('todo/write', args)
  reply(2)
  await stop(2)
  assert.equal(sent.length, 1)
})

test('插件在轮中启用，缺少 turn/start 时也按会话在 turn/end 清理失败提醒', async t => {
  const { ctx, session, execute, assemble } = await harness(t)
  ctx.tools.register({
    name: 'focus_late_failure', description: '失败清理检查',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    execute: async () => { throw new Error('late failure') },
  })
  assert.equal((await execute('focus_late_failure', {})).isError, true)
  assert.match(focusContext(await assemble()), /曾失败/)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  assert.equal(focusContext(await assemble()), '')
})

test('规划模式只给方案提示，退出后在同一会话恢复清单和三遍校对', async t => {
  const { session, execute, assemble } = await harness(t)
  await execute('todo_write', { todos: [
    { content: '核对报价', status: 'in_progress' }, { content: '核对总价', status: 'pending' },
  ] })
  const guide = v => v.sections.find(item => item.name === 'missher-focus-guidance').text
  const ordinary = await assemble()
  assert.match(guide(ordinary), /小事直办/)
  assert.ok(focusContext(ordinary))
  let plan
  const original = session.readonlyView?.bind(session)
  Object.defineProperty(session, 'readonlyView', { value: () => {
    const view = original?.()
    return { ...view, getState: key => key === 'plan' ? plan : view?.getState(key) }
  } })
  for (const state of [{ active: true }, { wanted: true }, { running: { wanted: true } },
    { active: true, running: { wanted: false } }, null]) {
    plan = { value: state, meta: { registered: true, error: state === null } }
    const preview = await assemble()
    assert.match(guide(preview), /只准备方案.*三遍校对/)
    assert.doesNotMatch(guide(preview), /小事直办|改后复验/)
    assert.equal(focusContext(preview), '')
  }
  for (plan of [{ value: { active: false, entered: true, wanted: false } },
    { value: { active: true, entered: true, wanted: false } }, { meta: { registered: false } }, undefined]) {
    const after = await assemble()
    assert.equal(guide(after), guide(ordinary))
    assert.equal(focusContext(after), focusContext(ordinary))
  }
})
