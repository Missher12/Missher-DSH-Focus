import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-system-prompt'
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

export async function apply(ctx: Context): Promise<void> {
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
      const plan = planOf(agent.session) ?? []
      const workflow = workflowOf(agent.session)
      const detailsVisible = plan.some(item => item.status !== 'completed')
        && hasVisiblePlan(agent.session, workflow?.planSource)
      const failure = failures.reminder(agent.session)
      const gap = failure ? '' : turns.get(agent.session)?.note()
      return [renderPlan(plan, detailsVisible), failure || renderWorkflow(workflow), gap].filter(Boolean).join('\n')
    },
  })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (exec.name === 'skill' && exec.agent && exec.parent === undefined && !exec.signal.aborted && !result.isError
      && decision.kind === 'accept' && !('value' in decision) && !('content' in decision)
      && hasVisibleSkillBody(exec.agent.session, result)) {
      return { ...decision, content: [{ type: 'text', text: '技能正文仍可见，直接沿用。' }] }
    }
    return decision
  })
  ctx.on('tools/result', (exec, result) => {
    if (!exec.agent) return
    const outcome = failures.observe(exec.agent.session, exec.name, exec.arguments, result, exec.signal.aborted)
    if (exec.parent === undefined) turns.get(exec.agent.session)?.observe(exec.name, exec.arguments, outcome)
    const args = exec.arguments
    if (!exec.signal.aborted && !result.isError && exec.name === 'skill'
      && args !== null && typeof args === 'object' && 'name' in args && args.name === 'dsh-focus-debugging') {
      failures.acknowledge(exec.agent.session)
    }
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
