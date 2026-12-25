import { createHash } from 'node:crypto'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ToolExecutionSuccess } from '@deepseek-ai/dsh-tools'

const digest = (s: string) => createHash('sha256').update(s, 'utf16le').digest('hex')
const sameRead = '本次完整回读与仍可见的原文相同。'
const sameWrite = 'JSON 回读与本轮写入逐行一致，已解析。按原文核对内容。'
type Reference = { id: string, kind: 'read' | 'write', body?: string }

// 资料与点名单文件的小改共用。仅识别原生、完整、未改写的行窗口。其他版本格式、额外说明和截断结果均原样保留。
export function fullRead(result: ToolExecutionSuccess) {
  return validateRead(result, true)
}

// 缓存上限为 2048 个固定行号，不含文件内容。
const prefixes: string[] = []

// 在宿主原文上逐段核对，不拼装第二份带行号的全文。只有比对写入值时才需要无行号正文。
function validateRead(result: ToolExecutionSuccess, needText: boolean) {
  const { value, content } = result
  const block = content[0]
  if (content.length !== 1 || block?.type !== 'text' || block.text.length > 98_304
    || !value || typeof value !== 'object' || Array.isArray(value)
    || typeof value.path !== 'string' || !value.path || value.path.length > 4096
    || value.offset !== 1 || !Array.isArray(value.lines) || !value.lines.length
    || value.lines.length !== value.totalLines || value.lines.length > 2048) return
  const rendered = block.text
  const header = '<path>' + value.path + '</path>\n<type>file</type>\n<content>\n'
  if (!rendered.startsWith(header)) return
  const rows = value.lines
  let size = 0, cursor = header.length
  const lines: string[] = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!row || typeof row !== 'object' || Array.isArray(row) || row.number !== i + 1 || typeof row.text !== 'string'
      || (size += row.text.length) > 65_536 || /[\r\n]|\(line truncated to \d+ chars\)/.test(row.text)) return
    const prefix = prefixes[i] ??= (i + 1) + ': '
    if (!rendered.startsWith(prefix, cursor)) return
    cursor += prefix.length
    const end = cursor + row.text.length
    if (rendered.slice(cursor, end) !== row.text) return
    cursor = end
    if (rendered.charCodeAt(cursor++) !== 10) return
    if (needText) lines.push(row.text)
  }
  const footer = '\n(End of file - total ' + rows.length + ' lines)\n</content>'
  if (cursor + footer.length === rendered.length && rendered.endsWith(footer)) {
    return { path: value.path, rendered, text: lines.join('\n') }
  }
}

/** 只留本轮调用编号和指纹。不缓存正文，不请求文件系统，不代替工具。 */
export class MaterialReads {
  private refs = new Map<string, Reference>()
  private active = false

  reset(active: boolean): void {
    this.refs.clear()
    this.active = active
  }

  record(name: string, id: string | undefined, value: unknown, written?: string, text?: string): void {
    if (!this.active || name === 'todo_write') return
    if (name !== 'read' && name !== 'write') { this.refs.clear(); return }
    if (!id || !value || typeof value !== 'object' || !('path' in value)
      || typeof value.path !== 'string' || !value.path || value.path.length > 4096) {
      this.refs.clear()
      return
    }
    const key = digest(value.path)
    if (name === 'write') {
      this.refs.delete(key)
      if (written !== undefined) this.refs.set(key, { id, kind: 'write', body: digest(written) })
    } else if (text !== sameRead && text !== sameWrite) {
      // 以最新完整回执为准。文件先变更再恢复时，也要把变化交给模型。
      this.refs.set(key, { id, kind: 'read' })
    }
    if (this.refs.size > 24) this.refs.delete(this.refs.keys().next().value!)
  }

  summarize(session: Session, result: ToolExecutionSuccess): string | undefined {
    if (!this.refs.size) return
    const v = result.value
    if (!v || typeof v !== 'object' || !('path' in v)) return
    const path = v.path
    if (typeof path !== 'string' || path.length > 4096) return
    const ref = this.refs.get(digest(path))
    if (!ref) return
    const read = validateRead(result, ref.kind === 'write')
    if (!read || read.path !== path) return
    const messages = session.deriveMessages()
    let found = false
    for (let i = messages.length - 1; i >= Math.max(0, messages.length - 80); i--) {
      const msg = messages[i]!
      if (msg.role === 'tool' && msg.toolCallId === ref.id) {
        if (msg.isError || found) return
        const first = msg.content[0]
        if (ref.kind === 'read' && (msg.content.length !== 1 || first?.type !== 'text' || first.text !== read.rendered)) return
        found = true
      } else if (found && msg.role === 'assistant') {
        const call = msg.content.find(b => b.type === 'tool-call' && b.id === ref.id)
        if (call?.type !== 'tool-call' || call.name !== ref.kind || call.arguments.length > 262_144) return
        if (ref.kind === 'read') return sameRead
        // 必须能从实际可见的写入参数复原原文。按行比较，不声称字节相等或业务已验收。
        try {
          const body: unknown = JSON.parse(call.arguments)?.content
          if (typeof body === 'string' && digest(body) === ref.body
            && body.replaceAll('\r\n', '\n').replace(/\n$/, '') === read.text) {
            return sameWrite
          }
        } catch { /* 参数已压缩或不完整，保留本次实际读数。 */ }
        return
      }
    }
  }
}
