import { isAbsolute, resolve } from 'node:path'
import { sameWorkspace } from './targeted.ts'
import { compactFailure, mayCompact } from './assertions.ts'
import { OrderedCheck } from './ordered.ts'
import { InputBatch, type Inputs } from './inputs.ts'
import type { Batch, Step } from './verify.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm/message'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { ReceiptVerifier, readbackConfirmed } from './verify.ts'
import { TurnReview } from './review.ts'
import { FailureTracker } from './runtime.ts'
import { focusProjection, hasVisiblePlan, renderPlan } from './plan.ts'
import { workflowProjection, renderWorkflow } from './workflow.ts'
import { bundledSkills, guidance, planningGuidance, hasVisibleSkillBody } from './skills.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'missher-focus-review': { kind: 'missher-focus-review', form: 'notice', summary: string }
  }
}

export const name = 'dsh-focus'
export const inject = ['systemPrompt', 'skills', 'tools', 'sessionProjections']

// 只读宿主当前的规划选择。退出后 entered 仍为真，不能据此继续拦截。
function planning(session: Session): boolean {
  type PlanEntry = {
    meta?: { registered?: boolean, error?: boolean }
    value?: { active?: boolean, wanted?: boolean | null, running?: { wanted?: boolean } | null }
  }
  const host = session as unknown as { readonlyView?(): { getState?(key: string): PlanEntry | undefined } }
  const entry = host.readonlyView?.()?.getState?.('plan')
  if (!entry || entry.meta?.registered === false) return false
  const state = entry.value
  // 已成功的 /plan off 从下一步生效，宿主在组装提示后才写回 active。
  if (entry.meta?.error === true || state?.running?.wanted === true) return true
  return (state?.wanted ?? state?.active) === true
}

// 0.2.2 返回就绪句柄；0.2.1 返回释放函数，仍通过旧注册表读取。
function stateReader<S>(registered: unknown, legacy: (session: Session) => unknown): (session: Session) => S | undefined {
  if (registered !== null && typeof registered === 'object' && 'stateOf' in registered && typeof registered.stateOf === 'function') {
    const stateOf = registered.stateOf
    return session => stateOf.call(registered, session) as S
  }
  return session => legacy(session) as S | undefined
}

// 只根据宿主可见内容和真实事件决定提醒。预览或重复组装提示不消耗提醒。
export function renderProgress(session: Session, plan: ReturnType<typeof focusProjection.init>,
  workflow: ReturnType<typeof workflowProjection.init> | undefined, turn: TurnReview | undefined, failure: string): string {
  if (turn?.stopped) return ''
  const pending = plan.some(t => t.status !== 'completed')
  const visible = !!workflow?.planSource && pending && hasVisiblePlan(session, workflow.planSource, plan)
  const warning = turn?.invalidReceipt ? '写入回执的 JSON 有语法错误，核对实际文件及格式要求。' : ''
  const issue = [failure || turn?.note(), warning].filter(Boolean).join('\n')
  const change = workflow?.userFollowup || workflow?.recheck
  const engineering = !issue ? turn?.engineering.note() : ''
  if (!issue && !change) {
    const follow = !plan.length && turn?.follow?.note(session)
    if (follow) return follow
    const targeted = turn?.engineering.targeted.note()
    if (targeted && !engineering && !plan.length && !workflow?.active) return targeted
    if (turn?.visibleReadback(session) && (visible || !pending)) {
      return '刚写的 JSON 已由宿主回读比对。用可见原文和写入值三遍校对，核算业务、查漏、校准答复。证据足直接交付，勿重复读或另写验证脚本。指定测试、复杂计算、冲突、变更或缺证据时按需补查。'
        + (turn.brief ? '一句简报结果与必要例外，不复述明细。' : '')
    }
    if (turn?.opening && !pending) {
      const planStep = turn.opening === 'plan' ? '清单更新和当步独立工具同轮，通过再勾完。' : ''
      if (turn.direct) {
        return '整理资料时，首步直接同轮读取点名原件（read），缺失才定位。' + planStep
          + '小表按原文算一次直接 write 新文件，无需例行扫目录、算哈希或另写脚本。按回执复核，指定检查照做。'
          + (turn.brief ? '一句简报，不复述文件。' : '')
      }
      return '整理资料时，同轮读取独立来源，按原文核对。三遍共用有效证据，变更、缺证再查，指定检查照做。' + planStep
    }
    if (visible && (turn?.quiet || (turn?.materials && !workflow?.changed))) return engineering || ''
  }
  // 失去清单正文时补发有界摘要。失败、变更和证据缺口不能被普通进度盖住。
  const summary = !pending || (visible && issue) ? '' : renderPlan(plan, visible)
  const stage = !issue || change || workflow?.planDone ? renderWorkflow(workflow) : ''
  return [summary, stage, issue, engineering].filter(Boolean).join('\n')
}

// 部分旧版类型没有文件写入意图事件。宿主未发送该事件时不模拟文件服务。
type Intent = { kind:string } | undefined
type WriteIntentEvents = {
  on(name:'fs/write-intent', listener:(target:{displayPath:string}, actor:undefined | {
    agent?:{session:Session}, host?:unknown
  }, next:()=>Intent|Promise<Intent>)=>Promise<Intent>, options:{prepend:boolean}):unknown
}

export async function apply(ctx: Context): Promise<void> {
  const inputs = new InputBatch()
  const ordered = new WeakMap<Step, OrderedCheck>()
  const preparedPlan = new WeakMap<TurnReview, Inputs>()
  const steps = new WeakMap<object, { step: Step, turn: TurnReview }>()
  const delayed = new WeakMap<TurnReview, { plan: Inputs, ready: boolean, initial?:Step, summarized?:boolean }>()
  const repaired = new WeakSet<Step>()
  const verifier = new ReceiptVerifier()
  const failures = new FailureTracker()
  const turns = new WeakMap<Session, TurnReview>()
  for (const skill of bundledSkills) ctx.skills.register(skill)
  const planRegistration = await ctx.sessionProjections.register(focusProjection)
  const workflowRegistration = await ctx.sessionProjections.register(workflowProjection)
  const planOf = stateReader<ReturnType<typeof focusProjection.init>>(planRegistration,
    session => ctx.sessionProjections.stateOf(session, 'missherFocus'))
  const workflowOf = stateReader<ReturnType<typeof workflowProjection.init>>(workflowRegistration,
    session => ctx.sessionProjections.stateOf(session, 'missherFocusWorkflow'))
  ctx.systemPrompt.section({
    name: 'missher-focus-guidance', order: 6500, interpolate: false,
    text: ({ agent }) => !agent ? '' : planning(agent.session) ? planningGuidance : guidance,
  })
  ctx.systemPrompt.context({
    name: 'missher-focus-progress', order: 6500, interpolate: false,
    text: assembly => {
      const { agent } = assembly
      if (!agent) return ''
      const { session } = agent
      if (planning(session)) {
        steps.delete(agent)
        return ''
      }
      const turn = turns.get(session)
      const plan = planOf(session) ?? []
      const flow = workflowOf(session)
      const failure = failures.reminder(session)
      // 已知同键分支有缺口时，允许本轮补改产生全新的顺序证据，不复用旧的通过记录。
      if (turn?.engineering.targeted.gap && !failure && !turn.interrupted && !turn.stopped
          && !plan.length && !flow?.active && 'toolStep' in assembly && assembly.toolStep) {
        const prepared=preparedPlan.get(turn)
        const step=assembly.toolStep as Step
        if (prepared && !ordered.has(step)) {
          const watcher=OrderedCheck.create(prepared,step,ctx.tools as unknown as Batch,agent)
          if (watcher) ordered.set(step,watcher)
        }
      }
      if (turn?.supplied && !failure && !plan.length && !flow?.active) return ''
      if (turn && !plan.length && !flow?.active && 'toolStep' in assembly && assembly.toolStep
        && ((!failure && (turn.inputs || turn.deferred)) || delayed.get(turn)?.ready)) {
        steps.set(agent, { step: assembly.toolStep as Step, turn })
      }
      return renderProgress(session, plan, flow, turn, failure)
    },
  })
  function creating(session: Session, path: string): boolean {
    const name = turns.get(session)?.createOnly
    const cwd = session.header?.cwd
    return !!name && !!cwd && isAbsolute(cwd) && typeof path === 'string'
      && resolve(cwd, path) === resolve(cwd, name)
  }
  // 仅加强用户明确限定的新文件创建。保留宿主拒绝及版本限制，绝不把覆盖要求转为新建。
  const events = ctx as unknown as WriteIntentEvents
  events.on('fs/write-intent', async (target, actor, next) => {
    const protect = actor?.agent && actor.host === undefined && creating(actor.agent.session, target.displayPath)
    const prior = await next()
    if (!protect) return prior
    if (prior && prior.kind !== 'createIfAbsent') throw new Error('仅新增的目标存在写入冲突，请保留原文件。')
    return prior ?? { kind: 'createIfAbsent' }
  }, { prepend: true })
  ctx.tools.guard(exec => {
    if ('host' in exec && exec.host !== undefined) {
      return inputs.owns(exec.callId) ? 'Focus 仅为本机任务准备文件。' : undefined
    }
    const args = exec.arguments
    if (exec.name === 'edit' && exec.agent && args && typeof args === 'object'
      && 'file_path' in args && typeof args.file_path === 'string' && creating(exec.agent.session, args.file_path)) {
      return '仅新增的目标不能通过编辑旧文件创建。'
    }
  })
  ctx.on('agent/pre-step', async ({ agent, turn, step, messages, signal }, next) => {
    const captured = steps.get(agent)
    steps.delete(agent)
    const decision = await next()
    if (!captured || decision.kind !== 'enter' || turn !== 1 || signal.aborted
      || planning(agent.session) || captured.turn !== turns.get(agent.session) || captured.turn.interrupted) return decision
    const current = captured.turn
    const waiting = delayed.get(current)
    delayed.delete(current)
    const accepted = decision.messages.filter(m => m.source.kind === 'user')
    if (decision.messages.some(m => !['user','runtime-context','skill-catalog'].includes(m.source.kind))) return decision
    let plan: Inputs | undefined
    if (step === 1) {
      if (messages.length !== 1 || accepted.length !== 1 || messages[0] !== accepted[0]
        || accepted[0]!.content.length !== 1 || accepted[0]!.content[0]?.type !== 'text') return decision
      if (current.deferred) delayed.set(current, {plan:current.deferred, ready:false,
        initial:current.ordered && mayCompact(accepted[0]!.content[0].text) ? captured.step : undefined})
      plan = current.inputs
    } else if (step === 2 && waiting?.ready && !messages.length && !accepted.length) {
      plan = waiting.plan
    }
    if (!plan) return decision
    const batch = current.ordered ? OrderedCheck.create(plan,captured.step,ctx.tools as unknown as Batch,agent,current.replayInsert) : undefined
    const first=accepted[0]?.content[0]
    const extra = await inputs.prepare(ctx.tools, captured.step, agent, signal, plan, batch && {
      instructions: source => batch.instructions(source,first?.type==='text'?first.text:''), ready: () => {
        ordered.set(captured.step,batch)
        if (waiting?.ready && waiting.summarized) repaired.add(captured.step)
        preparedPlan.set(current,plan)
      },
    })
    if (!extra.length || signal.aborted) return decision
    current.supplied = true
    return { ...decision, messages: [...decision.messages, ...extra] }
  }, { prepend: true })
  ctx.on('tools/execute', async (exec,next) => {
    if ('toolStep' in exec && exec.toolStep) ordered.get(exec.toolStep as Step)?.begin(exec)
    return next()
  })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (verifier.owns(exec.callId) || inputs.owns(exec.callId) || !exec.agent || exec.parent !== undefined || exec.signal.aborted || result.isError
      || decision.kind !== 'accept' || 'value' in decision || 'content' in decision) return decision
    if ((exec.name==='bash'||exec.name==='pwsh') && 'toolStep' in exec && 'definition' in exec
        && !('host' in exec && exec.host!==undefined)) {
      const agent=exec.agent, current=turns.get(agent.session)
      const pending=current && delayed.get(current), args=exec.arguments
      const step=pending?.initial, cwd=agent.session.header?.cwd
      if (pending && !pending.ready && step && step===exec.toolStep && step.agent===agent && cwd
          && !current?.interrupted && !current?.stopped && !agent.inbox.nextStep.length && !agent.inbox.nextTurn.length
          && step.declarations.some(t=>t===exec.definition && t.name===exec.name && t.host==='bound')
          && args && typeof args==='object' && 'command' in args && args.command==='node --test '+pending.plan.files[1]
          && sameWorkspace(args,cwd) && Object.keys(args).every(k=>['command','description','workdir','timeoutMs'].includes(k))) {
        const text=compactFailure(result,pending.plan.files[1],cwd)
        if (text) {
          pending.summarized=true
          return {...decision,content:[{type:'text',text}]}
        }
      }
    }
    if (exec.name === 'write') {
      const turn = turns.get(exec.agent.session)
      const text = await verifier.verify(ctx.tools, exec, result, turn?.verifyFile)
      if (text && !exec.signal.aborted) return { ...decision, content: [...result.content, { type: 'text', text }] }
    }
    if (exec.name === 'read') {
      const text = turns.get(exec.agent.session)?.reads.summarize(exec.agent.session, result)
      if (text) return { ...decision, content: [{ type: 'text', text }] }
    }
    if (exec.name === 'skill' && hasVisibleSkillBody(exec.agent.session, result)) {
      return { ...decision, content: [{ type: 'text', text: '技能正文仍可见，直接沿用。' }] }
    }
    return decision
  })
  ctx.on('tools/result', (exec, result) => {
    if (!exec.agent || verifier.owns(exec.callId) || inputs.owns(exec.callId)) return
    const checked = verifier.take(exec)
    const outcome = failures.observe(exec.agent.session, exec.name, exec.arguments, result, exec.signal.aborted)
    const current = turns.get(exec.agent.session)
    const stepCheck='toolStep' in exec && exec.toolStep ? ordered.get(exec.toolStep as Step) : undefined
    if (current && !current.interrupted && !current.stopped
      && stepCheck?.result(exec,outcome==='pass',result.isError ? undefined : result.value)) {
      current.follow?.afterEdit(stepCheck.matchedFields)
      current.engineering.targeted.afterEdit('toolStep' in exec && repaired.has(exec.toolStep as Step))
    }
    const waiting = current && delayed.get(current)
    if (current && waiting) {
      const args = exec.arguments
      if (!waiting.ready && exec.parent === undefined && !('host' in exec && exec.host !== undefined)
        && outcome === 'fail' && (exec.name === 'bash' || exec.name === 'pwsh')
        && args && typeof args === 'object' && 'command' in args && args.command === 'node --test ' + waiting.plan.files[1]
        && sameWorkspace(args, exec.agent.session.header?.cwd) && failures.failedTest(exec.agent.session, exec.name, args)) {
        waiting.ready = true
      } else delayed.delete(current)
    }
    if (exec.parent === undefined) {
      const block = result.content[0]
      if ('host' in exec && exec.host !== undefined && current) current.follow = undefined
      turns.get(exec.agent.session)?.observe(exec.name, exec.arguments, outcome,
        result.isError ? undefined : result.value, exec.callId, block?.type === 'text' ? block.text : undefined, checked, exec.agent.session.header?.cwd)
    }
    const args = exec.arguments
    if (outcome === 'pass' && exec.name === 'write'
      && args && typeof args === 'object' && 'content' in args && typeof args.content === 'string'
      && checked?.text === args.content && result.content.some(b => b.type === 'text' && b.text.endsWith(readbackConfirmed))) {
      turns.get(exec.agent.session)?.confirmReadback(exec.callId, args.content)
    }
    if (!exec.signal.aborted && !result.isError && exec.name === 'skill'
      && args !== null && typeof args === 'object' && 'name' in args && args.name === 'dsh-focus-debugging') {
      failures.acknowledge(exec.agent.session)
    }
  })
  // DSH 在写入 user/message 之前组装上下文。这里只提前静默，正式事件再更新清单和证据状态。
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    const current = turns.get(agent.session)
    if (current) delayed.delete(current)
    if (message.source.kind !== 'user') return
    if (current) preparedPlan.delete(current)
    if (current?.turn === turn) current.previewUser(message.content.map(b => b.type === 'text' ? b.text : '').join('\n'))
  })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') {
      failures.clear(session)
      turns.set(session, new TurnReview(event.data.turn))
      return
    }
    // 中途启用插件可能未收到 turn/start，仍需清除此会话的失败记录。
    if (event.type === 'turn/end') {
      turns.delete(session)
      failures.clear(session)
      return
    }
    const current = turns.get(session)
    if (!current) return
    if (event.type === 'user/message' && event.surfaceOp === 'append' && event.data.source.kind === 'user') {
      current.user(event.data.content.map(b => b.type === 'text' ? b.text : '').join('\n'))
    } else if (event.type === 'todo/write') {
      current.plan(event.data.todos)
    } else if (event.type === 'assistant/message' && event.data.turn === current.turn) {
      const { interrupted, stream, message } = event.data
      if (interrupted || stream.some(f => f.type === 'chunk' && f.chunk.type === 'finish'
        && f.chunk.reason.kind === 'max-tokens')) current.interrupted = true
      current.assistant(message.content.some(b => b.type === 'tool-call') ? ''
        : message.content.map(b => b.type === 'text' ? b.text : '').join('\n'))
    }
  })
  ctx.on('agent/turn-stopping', ({ agent, turn, signal }) => {
    const current = turns.get(agent.session)
    if (!current || current.turn !== turn || signal.aborted || agent.inbox.nextStep.length || agent.inbox.nextTurn.length
      || planning(agent.session)) return
    const text = current.finish()
    if (!text) return
    // 使用独立的通知来源，不能冒充用户提出新要求，也不能在轮次结束后唤醒会话。
    agent.steer(createUserMessage({
      source: { kind: 'missher-focus-review', form: 'notice', summary: '完成结论与当前记录不一致' },
      content: [{ type: 'text', text }],
    }))
  })
}
