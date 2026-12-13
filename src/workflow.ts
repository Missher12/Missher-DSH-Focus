import z from 'zod'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'

const stateSchema = z.object({
  active: z.boolean(), changed: z.boolean(), progressed: z.boolean(), planDone: z.boolean(),
  recheck: z.boolean(), userFollowup: z.boolean(),
  // 最新清单对应的调用编号。是否还可见由当前模型上下文判断。
  planSource: z.string().nullable(),
  pending: z.array(z.object({ callId: z.string(), name: z.string() })).max(32),
})
type WorkflowState = z.infer<typeof stateSchema>

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap { missherFocusWorkflow: WorkflowState }
}

const initial = (): WorkflowState => ({
  active: false, changed: false, progressed: false, planDone: false,
  recheck: false, userFollowup: false, planSource: null, pending: [],
})
const workflowSkills = new Set([
  'dsh-focus-planning', 'dsh-focus-execution', 'dsh-focus-testing',
  'dsh-focus-debugging', 'dsh-focus-review', 'dsh-focus-delivery',
])

/** 复用原生日志恢复阶段，只记录工具名称和调用编号，不保存源码或命令。 */
export const workflowProjection: ProjectionDefinition<'missherFocusWorkflow', WorkflowState> = {
  key: 'missherFocusWorkflow', stateVersion: 6, stateSchema, init: initial,
  apply(state, event) {
    if (event.type === 'turn/start') return { ...initial(), planSource: state.planSource }
    if (event.type === 'user/message' && event.surfaceOp === 'append' && event.data.source.kind === 'user'
      && state.active && (state.changed || state.progressed) && !state.userFollowup) {
      return { ...state, userFollowup: true }
    }
    if (event.type === 'todo/write') {
      const { todos } = event.data
      const multiStep = todos.length > 1
      const progressed = multiStep && todos.some(item => item.status === 'completed')
      const active = state.active || progressed || (multiStep && todos.some(item => item.status === 'in_progress'))
      const planDone = multiStep && todos.every(item => item.status === 'completed')
      const calls = state.pending.filter(item => item.name === 'todo_write')
      return { ...state, active, progressed, planDone, planSource: calls.length === 1 ? calls[0]!.callId : null }
    }
    if (event.type === 'tool/call') {
      let name = event.data.name
      if (name === 'skill') {
        if (event.data.arguments.length > 1024) return state
        try {
          const args: unknown = JSON.parse(event.data.arguments)
          if (!args || typeof args !== 'object' || !('name' in args)
            || typeof args.name !== 'string' || !workflowSkills.has(args.name)) return state
          name = args.name
        } catch { return state }
      } else if (name !== 'todo_write' && (!state.active || !['write', 'edit', 'apply_patch'].includes(name))) return state
      return { ...state, pending: [...state.pending.filter(item => item.callId !== event.data.callId),
        { callId: event.data.callId, name }].slice(-32) }
    }
    if (event.type !== 'tool/result') return state
    const call = state.pending.find(item => item.callId === event.data.message.toolCallId)
    if (!call) return state
    const next = { ...state, pending: state.pending.filter(item => item !== call) }
    if (call.name === 'todo_write') {
      if (state.planSource === call.callId && event.data.message.isError) next.planSource = null
      return next
    }
    // 原生取消与工具失败均以 isError 记录，不能视为已读取或已修改。
    if (event.data.message.isError) return next
    if (workflowSkills.has(call.name)) return { ...next, active: true }
    return { ...next, changed: true, recheck: next.recheck || next.planDone }
  },
}

export function renderWorkflow(state: WorkflowState | undefined): string {
  if (!state?.active) return ''
  const change = state.userFollowup
    ? '按最新用户要求推进。若有变更，只重开受影响项。未受影响且已通过的检查直接沿用，跳过重复执行。'
    : ''
  let review = ''
  if (state.recheck) {
    review = '再次修改了成果，只复查最新变更影响的部分。校对最终答复是否与新结果一致。'
  } else if (state.planDone) {
    review = '清单已标完。用有效证据核对实际成果，补齐可解决的缺口，再校对答复中的结论、检查结果和限制。'
  } else if (state.changed || state.progressed) {
    review = '先按用户要求核对实际成果，再用证据复核结论。缺证据先查，不符就修，只复验受影响项。'
  }
  return [change, review].filter(Boolean).join(' ')
}
