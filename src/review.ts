import { createHash } from 'node:crypto'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo'
import { callKey, type Outcome } from './runtime.ts'

type Check = { files: Set<string>, status: 'pass' | 'fail' | 'stale' }
const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex')
const fileKey = (path: string) => fingerprint(path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, ''))

// 只识别单条校验命令与明确点名的文件。既不解释脚本依赖，也不执行历史命令。
function checkFiles(command: string): Set<string> | undefined {
  if (command.length > 4096 || /[\n\r;&|`<>]/.test(command)) return
  const tokens = command.match(/"[^"]*"|'[^']*'|[^\s"']+/g)?.map(s => s.replace(/^["']|["']$/g, ''))
  if (!tokens?.length || tokens.length > 64) return
  const [program, ...args] = tokens
  const name = program!.split(/[\\/]/).at(-1)!.replace(/\.(exe|cmd)$/i, '')
  const script = args.find(s => !s.startsWith('-'))
  const isTest = /^(?:pytest|vitest|jest|tsc|eslint|ruff|Invoke-Pester)$/i.test(name)
    || /^(?:npm|pnpm|yarn|bun|cargo|go|deno|dotnet)$/i.test(name)
      && /^(?:run(?:-script)? )?(?:test|check|verify|lint|typecheck)(?:[: ]|$)/i.test(args.join(' '))
    || /^(?:node|python[\d.]*|py|bash|pwsh|powershell)$/i.test(name)
      && (args.includes('--test') || /^(?:pytest|unittest)$/i.test(script ?? '')
        || /(?:^|[-_.\\/])(?:test[s]?|check|verify|audit|validate|lint)(?:[-_.]|$)/i.test(script?.split(/[\\/]/).at(-1) ?? ''))
  if (!isTest) return
  return new Set(args.filter(arg => !arg.startsWith('-') && !/[*?$]/.test(arg)).map(fileKey))
}

const stopRequest = /先停|停下|停手|暂停|算了|取消|先别|别再|别继续|到此为止|(?:不要|不用|不必|无需|禁止)(?:再)?(?:做|查|验|检查|复验|校对|继续|操作|执行|修改|重试)|(?:只(?:要|给|看|做|需)|仅)(?:计划|方案|建议|说明|汇报|分析|进度|检查|评估|草稿|回答)|\b(?:stop|pause|cancel|do not continue|no more)\b/i
const qualified = /[?？]|未能|(?:未|没(?:有)?)(?:全部|完全|都|全)?(?:完成|通过|验证|验收)|尚未|仍需|还需|剩余|进行中|待(?:确认|验收|补|处理|提供)|请(?:你|先|提供|确认)|需要(?:你|授权|确认)|权限|阻塞|受阻|缺少|无法|不能|失败|暂停|已停止|\b(?:not|except|blocked|pending|failed|missing|waiting|partial)\b/i
const completion = /(?:全部已?|均已|都已?|所有.{0,8}已?)(?:完成|通过|达标|做好了|搞定)|(?:^|[。！\n])\s*(?:任务)?(?:已完成(?:全部任务)?|已搞定|完成了)(?:[。！\s，]|$)|(?:检查|测试|验证|验收)(?:均|已)?通过|\b(?:all (?:done|complete|completed|passed|tests passed)|everything passed)\b/i

/** 仅保留本轮的状态和指纹。读技能可消除诊断提示，不能把验证失败改成成功。 */
export class TurnReview {
  readonly turn: number
  interrupted = false
  private claimed = false
  private enabled = false
  private multi = false
  private remaining = 0
  private requested = false
  private checks = new Map<string, Check>()

  constructor(turn: number) { this.turn = turn }

  user(text: string): void {
    // 新要求到达时，旧清单不再是自动续步的依据。等模型更新原生清单。
    this.claimed = false
    this.enabled = !!text.trim() && !stopRequest.test(text)
    this.multi = false
    this.remaining = 0
  }

  plan(todos: readonly TodoItem[]): void {
    this.multi = this.enabled && todos.length > 1
    this.remaining = todos.filter(t => t.status !== 'completed').length
  }

  observe(name: string, args: unknown, outcome: Outcome): void {
    if (!this.enabled || outcome === 'skip' || !args || typeof args !== 'object') return
    if (outcome === 'pass' && this.checks.size) {
      if ((name === 'edit' || name === 'write') && 'file_path' in args && typeof args.file_path === 'string') {
        this.invalidate(args.file_path)
      } else if (name === 'apply_patch' && 'input' in args && typeof args.input === 'string') {
        for (const match of args.input.matchAll(/^\*\*\* (?:(?:Update|Add|Delete) File|Move to): (.+)$/gm)) {
          this.invalidate(match[1]!.trim())
        }
      }
    }
    if (!this.multi && !this.checks.size) return
    if (name !== 'bash' && name !== 'pwsh' || !('command' in args) || typeof args.command !== 'string') return
    const files = checkFiles(args.command)
    if (!files) return
    const key = callKey(name, args)
    if (!key) return
    const id = fingerprint(key)
    this.checks.delete(id)
    this.checks.set(id, { files, status: outcome })
    if (this.checks.size > 24) this.checks.delete(this.checks.keys().next().value!)
  }

  private invalidate(path: string): void {
    const file = fileKey(path)
    for (const check of this.checks.values()) {
      if (check.status === 'pass' && check.files.has(file)) check.status = 'stale'
    }
  }

  note(): string {
    if (!this.multi || !this.checks.size) return ''
    let failed = 0, stale = 0
    for (const c of this.checks.values()) {
      if (c.status === 'fail') failed++
      if (c.status === 'stale') stale++
    }
    return [failed ? `${failed} 项检查未通过` : '', stale ? `${stale} 项涉及改动，待复验` : '']
      .filter(Boolean).join('，')
  }

  assistant(answer: string): void {
    this.claimed = this.multi && !this.requested && answer.length <= 8000
      && completion.test(answer) && !qualified.test(answer)
  }

  finish(): string {
    if (!this.multi || this.interrupted || this.requested || !this.claimed) return ''
    const reason = [this.remaining ? `清单还有 ${this.remaining} 项未完成` : '', this.note()].filter(Boolean).join('，')
    if (!reason) return ''
    this.requested = true
    return `${reason}。核对刚才的完成结论。仅补当前授权内的缺口，复用有效证据，不要原样重试或重复对外操作。若已覆盖、受阻或用户叫停，如实说明即止。`
  }
}
