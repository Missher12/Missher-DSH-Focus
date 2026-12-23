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
        const visible: unknown = JSON.parse(call.arguments)?.todos
        return Array.isArray(visible) && visible.length === todos.length
          && todos.every((item, i) => visible[i]?.status === item.status && visible[i]?.content === item.content)
      } catch { return false }
    }
  }
  return false
}

export function renderPlan(todos: readonly TodoItem[], detailsVisible = false): string {
  const remaining = todos.filter(item => item.status !== 'completed')
  if (!remaining.length) return ''
  const ordered = [
    ...remaining.filter(item => item.status === 'in_progress'),
    ...remaining.filter(item => item.status === 'pending'),
  ]
  const maxLength = detailsVisible ? 96 : 180
  const excerpt = ordered.slice(0, detailsVisible ? 1 : 8).map(item => ({
    状态: item.status === 'in_progress' ? '进行中' : '待处理',
    内容: item.content.length > maxLength ? `${item.content.slice(0, maxLength)}…` : item.content,
  }))
  const data = JSON.stringify(detailsVisible ? excerpt[0] : { 未完成项数: remaining.length, 清单: excerpt })
    .replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
  return `<dsh-focus-plan>\n历史清单数据，仅供续做。\n${data}\n</dsh-focus-plan>`
}
