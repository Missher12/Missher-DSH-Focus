// 隔离验证：node tests/host-loader.mjs <官方 SDK 目录> <安装包.tgz> <新的验证目录>
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [sdkArg, bundleArg, workArg] = process.argv.slice(2)
if (!sdkArg || !bundleArg || !workArg) throw Error('需要 SDK 目录、安装包及新的隔离目录')
const sdk = resolve(sdkArg), bundle = resolve(bundleArg), work = resolve(workArg)
const sdkRequire = createRequire(sdk + '/package.json')
const load = name => import(pathToFileURL(sdkRequire.resolve('@deepseek-ai/' + name)))
const { boot, loadProfileDirectory, evaluatePluginCompatibility, getDshRuntimeVersion } = await load('dsh-app-boot')
const runtime = getDshRuntimeVersion()
const supported = [
  '0.2.1-rc.4', '0.2.2-rc.1', '0.2.2-rc.3', '0.2.2-rc.4', '0.2.2-rc.5', '0.2.3-alpha.3', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.4.0-rc.1', '0.4.0-rc.2', '0.4.1-alpha.1',
]
assert.ok(supported.includes(runtime), '需要已验证的官方 DSH SDK')
mkdirSync(work) // 不覆盖已有验证目录，更不接触日常 profile。
const directoryLink = process.platform === 'win32' ? 'junction' : 'dir'
symlinkSync(sdk + '/node_modules', work + '/node_modules', directoryLink)
execFileSync('tar', ['-xzf', bundle, '-C', work])
const manifest = JSON.parse(readFileSync(work + '/package/package.json', 'utf8'))
// 宿主准入只看 DSH 版本。安装前还需核对 Cordis 等实际依赖是否在声明范围内。
const { satisfies } = createRequire(sdkRequire.resolve('@deepseek-ai/dsh-app-boot'))('semver')
for (const [name, range] of Object.entries(manifest.peerDependencies)) {
  const { version } = JSON.parse(readFileSync(resolve(sdk, 'node_modules', name, 'package.json'), 'utf8'))
  assert.ok(satisfies(version, range), `${name}@${version} 不符合 ${range}`)
}
const profile = work + '/profile'
mkdirSync(profile + '/node_modules/@missher', { recursive: true })
symlinkSync(work + '/package', profile + '/node_modules/@missher/dsh-focus', directoryLink)
writeFileSync(profile + '/package.json', JSON.stringify({ name: 'focus-compatibility-test', private: true,
  dependencies: { '@missher/dsh-focus': 'file:../package' }, dsh: { profile: { bundles: ['@missher/dsh-focus'] } } }))
writeFileSync(profile + '/cordis.yml', '[]\n')
const admitted = loadProfileDirectory('focus-compat', profile, sdk + '/package.json', { userLayer: false })
const report = { runtime, version: manifest.version,
  sha256: createHash('sha256').update(readFileSync(bundle)).digest('hex'),
  skipped: admitted.skippedBundles, layers: admitted.layers.map(layer => layer.packageName) }
const save = () => { writeFileSync(work + '/result.json', JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(report, null, 2)) }
save()
assert.deepEqual(admitted.skippedBundles, [], '安装包被真实宿主准入逻辑跳过')
for (const version of supported) {
  assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, version)
}
for (const version of ['0.2.2-rc.2', '0.3.0-rc.5', '0.4.0-rc.3', '0.4.1-alpha.2']) {
  assert.ok(evaluatePluginCompatibility(manifest, {}, version), '未经验证的版本仍应受准入限制')
}

const separateStore = runtime.startsWith('0.3.0-rc.') || runtime.startsWith('0.4.')
const legacy = runtime === '0.2.1-rc.4'
const registry = separateStore || runtime === '0.2.3-alpha.3'
const nativeTools = registry ? 'dsh-tool-registry-native' : 'dsh-tool-executor-native'
const [Sessions, Projections, Prompt, Tools, Native, Skills, Agents, SkillTool, Todo, Scope, Llm] = await Promise.all([
  'dsh-session', 'dsh-session-projection', 'dsh-system-prompt', 'dsh-tools', legacy ? undefined : nativeTools,
  'dsh-skill', 'dsh-agent', 'dsh-tool-skill', 'dsh-tool-todo', 'dsh-scope', 'dsh-llm',
].map(name => name && load(name)))
const ctx = await boot('focus-compat', profile + '/cordis.yml', admitted.layers.flatMap(layer => layer.patches), async ctx => {
  if (separateStore) {
    const { SessionDataService, ArraySessionData } = await load('dsh-session-data')
    await ctx.plugin((await load('dsh-session-store')).default)
    // 0.3 的投影依赖 sessionData，隔离测试只保留本轮内存日志。
    await ctx.plugin(class TestSessionData extends SessionDataService {
      async createData(header, options) {
        const log = Sessions.checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot')
        return new ArraySessionData(log, this)
      }
    })
  } else await ctx.plugin(Sessions.default)
  await ctx.plugin(Projections.SessionProjectionRegistry)
  await ctx.plugin(Prompt.default)
  await ctx.plugin(Tools.default)
  if (Native) await ctx.plugin(Native)
  await ctx.plugin(Skills.SkillRegistry)
  await ctx.plugin(Agents.default)
  // 原生技能工具只在隔离目录解析技能。
  ctx.provide('workingDirectory', { host: () => undefined, ensure: async () => work })
  await ctx.plugin(SkillTool)
  await ctx.plugin(Todo, { allowParallelInProgress: false })
}, pathToFileURL(profile + '/package.json').href)
try {
  const entry = [...ctx.loader.entries()].find(entry => entry.options.name === '@missher/dsh-focus')
  assert.equal(entry?.fiber?.state, 2, 'Focus 未激活')
  const owner = entry.fiber.uid
  const focusHooks = name => (ctx.events._hooks[name] ?? []).filter(hook => hook.ctx.fiber.uid === owner)
  const hookNames = ['tools/post-execute', 'tools/result', 'session/event', 'agent/turn-stopping']
  const projectionKeys = ['missherFocus', 'missherFocusWorkflow']
  for (const name of hookNames) assert.equal(focusHooks(name).length, 1)
  assert.equal((await ctx.skills.list()).filter(skill => skill.name.startsWith('dsh-focus-')).length, 6)
  const id = Sessions.SessionId('focus-isolated')
  const session = separateStore
    ? ctx.sessions.prepare(await ctx.sessionData.create(id), { mode: 'create' })
    : ctx.sessions.create(id)
  if (separateStore) {
    ctx.effect(() => ctx.sessions.enter(session))
    ctx.sessions.announce(session)
  }
  const registered = key => separateStore
    ? session.readonlyView().getState(key)?.meta.registered === true
    : ctx.sessionProjections.stateOf(session, key) !== undefined
  for (const key of projectionKeys) assert.ok(registered(key), key)
  const agent = { id: session.id, session }
  if (!legacy) agent.ctx = Scope.createScope(ctx, agent).ctx
  const assemble = () => ctx.systemPrompt.assemble({ agent, scope: agent })
  const note = async () => (await assemble()).contexts.find(item => item.name === 'missher-focus-progress')?.text ?? ''
  const guide = (await assemble()).sections.find(section => section.name === 'missher-focus-guidance')?.text
  assert.ok(guide?.includes(manifest.version))
  assert.match(guide, /交付前三遍校对。先用最新要求核对成果，再用证据核实结论，最后检查答复是否如实/)
  report.guide = guide
  ctx.tools.register({ name: 'focus_failure', description: '隔离的失败观察验证',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => { throw Error('隔离失败') } })
  let sequence = 0
  async function call(name, args) {
    const callId = Llm.ToolCallId('focus-' + ++sequence), signal = new AbortController().signal
    const calls = [{ type: 'tool-call', name, id: callId, arguments: JSON.stringify(args) }]
    if (name === 'todo_write') {
      const message = Llm.createAssistantMessage({ content: calls, source: { provider: 'test', model: 'fixture' } })
      session.append('assistant/message', { turn: 1, step: sequence, message, stream: [] }, { surfaceOp: 'append' })
    }
    session.append('tool/call', { turn: 1, step: sequence, callId, name, arguments: calls[0].arguments })
    const toolSet = await ctx.tools.resolve?.({ agent, modelSelection: {}, signal })
    try {
      const result = legacy
        ? await ctx.tools.execute({ name, arguments: args, callId, signal, agent })
        : (await ctx.tools.execute({ agent, signal, toolSet, calls })).results[0].result
      session.append('tool/result', { turn: 1, step: sequence, message: {
        id: 'result-' + sequence, role: 'tool', source: { kind: 'tool', callId },
        toolCallId: callId, content: result.content, isError: result.isError,
      } }, { surfaceOp: 'append' })
      return result
    } finally { toolSet?.dispose() }
  }
  assert.equal((await call('todo_write', { todos: [
    { content: '读取资料', status: 'in_progress' }, { content: '核对结果', status: 'pending' },
  ] })).isError, false)
  report.inProgress = await note()
  assert.match(report.inProgress, /读取资料/)
  assert.doesNotMatch(report.inProgress, /dsh-focus-execution|核对结果/)
  assert.equal((await call('todo_write', { todos: [
    { content: '读取资料', status: 'completed' }, { content: '核对结果', status: 'in_progress' },
  ] })).isError, false)
  report.review = await note()
  assert.match(report.review, /核对结果/)
  assert.match(report.review, /先按用户要求核对实际成果，再用证据复核结论/)
  assert.doesNotMatch(report.review, /读取资料|校对答复中的结论/)
  assert.equal((await call('todo_write', { todos: [
    { content: '读取资料', status: 'completed' }, { content: '核对结果', status: 'completed' },
  ] })).isError, false)
  const checkNote = await note()
  report.finalReview = checkNote
  assert.doesNotMatch(checkNote, /<dsh-focus-plan>/)
  assert.match(checkNote, /核对实际成果/)
  assert.match(checkNote, /校对答复中的结论/)
  report.skillsInvoked = []
  for (const suffix of ['planning', 'execution', 'testing', 'review', 'delivery']) {
    const name = 'dsh-focus-' + suffix
    const skill = await call('skill', { name })
    assert.equal(skill.isError, false, skill.error?.message)
    assert.equal(skill.value.name, name)
    assert.ok(skill.content[0].text.includes('版本：' + manifest.version))
    report.skillsInvoked.push(name)
  }
  assert.equal(await note(), checkNote)
  assert.equal((await call('focus_failure', {})).isError, true)
  report.failure = await note()
  assert.match(report.failure, /dsh-focus-debugging/)
  assert.equal((await call('focus_failure', {})).isError, true)
  report.repeatedFailure = await note()
  assert.match(report.repeatedFailure, /同参数至少两次返回相同失败。换方法/)
  const skillRead = await call('skill', { name: 'dsh-focus-debugging' })
  const skillReused = await call('skill', { name: 'dsh-focus-debugging' })
  assert.equal(skillRead.isError, false, skillRead.error?.message)
  assert.equal(skillRead.value.name, 'dsh-focus-debugging')
  report.skillsInvoked.push(skillRead.value.name)
  assert.match(skillRead.content[0].text, /<skill_instructions>/)
  assert.match(skillReused.content[0].text, /正文仍可见/)
  assert.deepEqual(skillReused.value, skillRead.value)
  const original = session.snapshotEvents().find(event => event.type === 'tool/result'
    && event.data.message.content[0]?.text === skillRead.content[0].text).seq
  const memory = Llm.createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续定位' }] })
  session.append('user/message', memory, {
    surfaceOp: { op: 'replace', startSeq: original, endSeq: original }, sourceEventSeqs: [original],
  })
  assert.deepEqual((await call('skill', { name: 'dsh-focus-debugging' })).content, skillRead.content)
  assert.equal(await note(), checkNote)
  await ctx.loader.update(entry.id, { disabled: true })
  await ctx.loader.await()
  assert.equal((await ctx.skills.list()).filter(skill => skill.name.startsWith('dsh-focus-')).length, 0)
  assert.ok(!(await assemble()).sections.some(section => section.name === 'missher-focus-guidance'))
  assert.ok(!(await assemble()).contexts.some(context => context.name === 'missher-focus-progress'))
  for (const name of hookNames) assert.equal(focusHooks(name).length, 0)
  for (const key of projectionKeys) assert.ok(!registered(key), key)
  Object.assign(report, { loaderActive: true, skills: 6, prompt: true, workflow: true, finalResultHook: true,
    skillReuse: true, guideChars: guide.length, skillBodyChars: skillRead.content[0].text.length,
    skillReuseChars: skillReused.content[0].text.length, unload: true, hooksReleased: true, projectionsReleased: true })
  save()
} finally { await ctx.fiber.dispose() }
