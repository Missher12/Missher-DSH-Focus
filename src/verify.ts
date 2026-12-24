import { randomUUID } from 'node:crypto'
import { basename, isAbsolute, join } from 'node:path'
import type { ToolExecution, ToolExecutionSuccess, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { fullRead } from './reads.ts'

export const readbackConfirmed = 'Focus 已用 read 完整回读，JSON 可解析、逐行一致。'

// 只比较解析后的安全整数。单个数值明细与一项合计的关系仍由原文决定。
export function sumFact(data: unknown): string {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return ''
  const entries = Object.entries(data)
  const totals = entries.filter(([k]) => /^(?:total|sum|grandTotal|合计|总数|总计|总额)$/i.test(k))
  if (totals.length !== 1 || !Number.isSafeInteger(totals[0]![1])) return ''
  const groups = entries.filter(([, v]) => v && typeof v === 'object')
    .map(([, v]) => Object.values(v))
    .filter(rows => rows.length > 1 && rows.every(Number.isSafeInteger))
  if (groups.length !== 1) return ''
  let sum = 0
  for (const n of groups[0]!) {
    sum += n as number
    if (!Number.isSafeInteger(sum)) return ''
  }
  return sum === totals[0]![1] ? '整数明细之和等于合计，仍核对口径。' : '整数明细之和与合计不同，核对是否同口径。'
}

// 旧版只有单次调用接口。没有当前步的工具声明时不调用批处理接口。
export type Step = { agent: unknown, declarations: readonly { name: string, host?: unknown }[] }
export type Batch = {
  get(name: string, scope: unknown): unknown
  execute(options: { calls: { id: string, type: 'tool-call', name: 'read', arguments: string }[],
    agent: unknown, signal: AbortSignal, toolStep: Step }): Promise<{
    results: { callId: string, result: ToolExecutionResult }[], additionalContexts: unknown[], concluded: boolean
  }>
}

// 仅允许用户明确要求核对、且点名单个工作区根目录 JSON 交付件的整理任务。
export function requestedFile(prompt: string): string | undefined {
  if (prompt.length > 2048 || !/核对|核验|核算|核实|复核|校对|\bverify\b/i.test(prompt)
    || /(?:不|别|禁|无需|免|拒绝|禁止|停止)[^。！？\n]{0,24}(?:查|读|访问|工具)|(?:不|别|禁|无需|免|拒绝|停止)[^，。！？,\n]{0,16}(?:核|验)|只写入不检查|不得打开|不允许打开|勿读|不要打开|不打开|禁止打开|只写不读|只用|仅用|仅可|只允许|只准|别动|暂停|脚本|测试命令|原始回执|\b(?:read|node|bash|pwsh|pytest)\b|\b(?:without|never|no|skip|only|don't|do not)\b/i.test(prompt)) return
  const names = [...prompt.matchAll(/(?:^|[^\w./\\-])([\p{L}\d_-][\p{L}\d_.-]{0,99}\.json)(?![\w./\\-])/giu)]
  // 中文动词可能与文件名相连。只取独立的名称。
  if (names.length !== 1 || !/^[a-z0-9_-][a-z0-9_.-]*\.json$/i.test(names[0]![1]!)) return
  return names[0]![1]
}

export type VerifiedBody = { text: string, parsed: unknown }

export class ReceiptVerifier {
  private receipts = new WeakMap<object, VerifiedBody>()
  take(exec: object): VerifiedBody | undefined {
    const body = this.receipts.get(exec)
    this.receipts.delete(exec)
    return body
  }

  private pending = new Set<string>()
  owns(id: string): boolean { return this.pending.has(id) }

  async verify(tools: unknown, exec: ToolExecution, result: ToolExecutionSuccess, filename: string | undefined): Promise<string | undefined> {
    if (!filename || !exec.agent || exec.parent !== undefined || exec.signal.aborted || exec.name !== 'write'
      || ('host' in exec && exec.host !== undefined) || !('toolStep' in exec)) return
    const step = exec.toolStep as Step | undefined
    const { agent, signal, arguments: args } = exec
    const cwd = agent.session.header?.cwd
    const value = result.value
    if (!step || step.agent !== agent || !Array.isArray(step.declarations) || !cwd || !isAbsolute(cwd)
      || !value || typeof value !== 'object' || Array.isArray(value) || value.operation !== 'create'
      || typeof value.path !== 'string' || basename(value.path) !== filename || value.path !== join(cwd, filename)
      || typeof value.after !== 'string' || value.after.length > 16_384 || /[\uD800-\uDFFF]/u.test(value.after)
      || !args || typeof args !== 'object' || !('content' in args) || args.content !== value.after
      || !('file_path' in args) || ![filename, './'+filename, value.path].includes(String(args.file_path))) return
    const read = step.declarations.find(tool => tool?.name === 'read')
    if (read?.host !== 'bound') return
    const batch = tools as Batch
    const id = 'focus-check-' + randomUUID()
    const unclear = 'Focus 未能确认落盘内容，保留原核验要求。'
    try {
      const parsed: unknown = JSON.parse(value.after)
      if (batch.get('read', agent) !== read) return
      // 已有并列读取或其他工具可能改动目标，交还原流程。
      const message = agent.session.deriveMessages().findLast(m => m.role === 'assistant')
      if (message?.role !== 'assistant'
        || !message.content.some(c => c.type === 'tool-call' && c.name === 'write' && c.id === exec.callId)
        || message.content.some(c => c.type === 'tool-call' && c.id !== exec.callId && c.name !== 'todo_write')) return
      this.pending.add(id)
      // 与原步共用代理、声明、审批、守卫和取消信号。只读一次，不发起新模型请求。
      const reply = await batch.execute({ agent, signal, toolStep: step,
        calls: [{ id, type: 'tool-call', name: 'read', arguments: JSON.stringify({ file_path: value.path }) }] })
      if (signal.aborted) return
      const row = reply.results[0]
      if (!row || reply.results.length !== 1 || row.callId !== id
        || reply.concluded || reply.additionalContexts.length) return unclear
      if (row.result.isError) return 'Focus 回读未成功，不能确认落盘内容。遵守权限，不绕过限制或重复尝试。'
      const current = fullRead(row.result)
      if (!current || current.path !== value.path) return unclear
      if (current.text !== value.after.replaceAll('\r\n', '\n').replace(/\n$/, '')) {
        return 'Focus 回读与写入不一致。先核对实际文件和外部变化，不要直接覆盖。'
      }
      this.receipts.set(exec, { text: value.after, parsed })
      return sumFact(parsed) + readbackConfirmed
    } catch {
      return this.pending.has(id) && !signal.aborted ? unclear : undefined
    } finally {
      this.pending.delete(id)
    }
  }
}
