import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { ReceiptVerifier, readbackConfirmed } from './verify.ts'
import { TurnReview } from './review.ts'
import { FailureTracker } from './runtime.ts'
import { focusProjection, hasVisiblePlan, renderPlan } from './plan.ts'
import { workflowProjection, renderWorkflow } from './workflow.ts'
import { bundledSkills, guidance, hasVisibleSkillBody } from './skills.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'missher-focus-review': { kind: 'missher-focus-review', form: 'notice', summary: string }
  }
}

export const name = 'dsh-focus'
export const inject = ['systemPrompt', 'skills', 'tools', 'sessionProjections']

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
  const visible = !!workflow?.planSource && plan.some(t => t.status !== 'completed')
    && hasVisiblePlan(session, workflow.planSource, plan)
  const warning = turn?.invalidReceipt ? '写入回执的 JSON 有语法错误，核对实际文件及格式要求。' : ''
  const issue = [failure || turn?.note(), warning].filter(Boolean).join('\n')
  const change = workflow?.userFollowup || workflow?.recheck
  const engineering = !issue ? turn?.engineering.note() : ''
  if (!issue && !change) {
    const targeted = turn?.engineering.targeted.note()
    if (targeted && !engineering && !plan.length && !workflow?.active) return targeted
    if (turn?.visibleReadback(session) && (visible || !plan.some(t => t.status !== 'completed'))) {
      return '刚写的 JSON 已由宿主回读比对。用可见原文和写入值三遍校对，核算业务、查漏、校准答复。证据足直接交付，勿重复读或另写验证脚本。指定测试、复杂计算、冲突、变更或缺证据时按需补查。'
        + (turn.brief ? '一句简报结果与必要例外，不复述明细。' : '')
    }
    if (turn?.opening && !plan.some(t => t.status !== 'completed')) {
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
  const summary = visible && issue ? '' : renderPlan(plan, visible)
  const stage = !issue || change || workflow?.planDone ? renderWorkflow(workflow) : ''
  return [summary, stage, issue, engineering].filter(Boolean).join('\n')
}

export async function apply(ctx: Context): Promise<void> {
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
    text: ({ agent }) => agent ? guidance : '',
  })
  ctx.systemPrompt.context({
    name: 'missher-focus-progress', order: 6500, interpolate: false,
    text: ({ agent }) => {
      if (!agent) return ''
      const { session } = agent
      return renderProgress(session, planOf(session) ?? [], workflowOf(session), turns.get(session), failures.reminder(session))
    },
  })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (verifier.owns(exec.callId) || !exec.agent || exec.parent !== undefined || exec.signal.aborted || result.isError
      || decision.kind !== 'accept' || 'value' in decision || 'content' in decision) return decision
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
    if (!exec.agent || verifier.owns(exec.callId)) return
    const checked = verifier.take(exec)
    const outcome = failures.observe(exec.agent.session, exec.name, exec.arguments, result, exec.signal.aborted)
    if (exec.parent === undefined) {
      const block = result.content[0]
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
    if (message.source.kind !== 'user') return
    const current = turns.get(agent.session)
    if (current?.turn === turn) current.previewUser(message.content.map(b => b.type === 'text' ? b.text : '').join('\n'))
  })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') {
      failures.clear(session)
      turns.set(session, new TurnReview(event.data.turn))
      return
    }
    const current = turns.get(session)
    if (!current) return
    if (event.type === 'turn/end') {
      turns.delete(session)
      failures.clear(session)
    } else if (event.type === 'user/message' && event.surfaceOp === 'append' && event.data.source.kind === 'user') {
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
    if (!current || current.turn !== turn || signal.aborted || agent.inbox.nextStep.length || agent.inbox.nextTurn.length) return
    const text = current.finish()
    if (!text) return
    // 使用独立的通知来源，不能冒充用户提出新要求，也不能在轮次结束后唤醒会话。
    agent.steer(createUserMessage({
      source: { kind: 'missher-focus-review', form: 'notice', summary: '完成结论与当前记录不一致' },
      content: [{ type: 'text', text }],
    }))
  })
}
