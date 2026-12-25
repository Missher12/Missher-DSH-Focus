import z from 'zod'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap { missherFocus: TodoItem[] }
}

/** 从原生清单事件恢复状态，不另建任务数据库或修改原生清单。 */
export const focusProjection: ProjectionDefinition<'missherFocus', TodoItem[]> = {
  key: 'missherFocus', stateVersion: 1,
  stateSchema: z.array(z.object({ content: z.string(), status: z.enum(['pending', 'in_progress', 'completed']) })),
  init: () => [],
  apply: (state, event) => event.type === 'todo/write' ? event.data.todos : state,
}

// 每个会话仅弱引用最近一次解析结果。只复用宿主不可变的参数，压缩、替换、回收后重新解析。
// 仍从实时上下文查找调用与回执，每次与当前投影逐项核对。
const parsed = new WeakMap<Session, { call: WeakRef<object>, list: WeakRef<unknown[]> }>()
function visibleTodos(session: Session, call: { arguments: string }) {
  const last = parsed.get(session)
  if (last?.call.deref() === call) {
    const list = last.list.deref()
    if (list) return list
  }
  const list: unknown = JSON.parse(call.arguments)?.todos
  if (!Array.isArray(list)) return
  const desc = Object.getOwnPropertyDescriptor(call, 'arguments')
  if (desc && 'value' in desc && !desc.configurable && !desc.writable && call.arguments.length <= 65536) {
    parsed.set(session, { call: new WeakRef(call), list: new WeakRef(list) })
  }
  return list
}

export function hasVisiblePlan(session: Session, callId: string | null | undefined, todos: readonly TodoItem[]): boolean {
  if (!callId) return false
  // 原生回执只有计数，完整条目来自与回执配对的模型调用。
  const messages = session.deriveMessages()
  let resultVisible = false
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role === 'tool' && message.toolCallId === callId && !message.isError) resultVisible = true
    if (resultVisible && message.role === 'assistant') {
      const call = message.content.find(block => block.type === 'tool-call' && block.name === 'todo_write' && block.id === callId)
      if (call?.type !== 'tool-call') return false
      // 压缩后可能只剩编号或残缺参数，只有与当前投影逐项相符才省略清单。
      try {
        const visible = visibleTodos(session, call)
        return Array.isArray(visible) && visible.length === todos.length
          && todos.every((item, i) => visible[i]?.status === item.status && visible[i]?.content === item.content)
      } catch { return false }
    }
  }
  return false
}

export function renderPlan(todos: readonly TodoItem[], detailsVisible = false): string {
  const limit = detailsVisible ? 1 : 8
  const running: TodoItem[] = [], pending: TodoItem[] = []
  let count = 0
  for (const item of todos) {
    if (item.status === 'completed') continue
    count++
    if (item.status === 'in_progress' && running.length < limit) running.push(item)
    else if (item.status === 'pending' && pending.length < limit) pending.push(item)
    if (detailsVisible && running.length) break
  }
  if (!count) return ''
  const maxLength = detailsVisible ? 96 : 180
  const excerpt = running.concat(pending).slice(0, limit).map(item => ({
    状态: item.status === 'in_progress' ? '进行中' : '待处理',
    内容: item.content.length > maxLength ? `${item.content.slice(0, maxLength)}…` : item.content,
  }))
  const data = JSON.stringify(detailsVisible ? excerpt[0] : { 未完成项数: count, 清单: excerpt })
    .replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
  return `<dsh-focus-plan>\n历史清单数据，仅供续做。\n${data}\n</dsh-focus-plan>`
}
