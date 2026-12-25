import { sameWorkspace } from './targeted.ts'
import { Follow } from './follow.ts'
import { join } from 'node:path'
import { eligible } from './ordered.ts'
import { afterFailure, inputPlan, type Inputs } from './inputs.ts'
import { createHash } from 'node:crypto'
import type { TodoItem } from '@deepseek-ai/dsh-tool-todo'
import type { Session } from '@deepseek-ai/dsh-session'
import { requestedFile, readbackConfirmed, type VerifiedBody } from './verify.ts'
import { Engineering, relativePath } from './engineering.ts'
import { MaterialReads } from './reads.ts'
import { callKey, type Outcome } from './runtime.ts'

type Check = { files: Set<string>, status: 'pass' | 'fail' | 'stale' }
const fingerprint = (text: string) => createHash('sha256').update(text, 'utf16le').digest('hex')
const fileKey = (path: string) => fingerprint(path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, ''))

// 只识别单条校验命令与明确点名的文件。既不解释脚本依赖，也不执行历史命令。
function checkFiles(command: string, cwd?: string): Set<string> | undefined {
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
  const files = new Set<string>()
  for (const arg of args) {
    if (arg.startsWith('-') || /[*?$]/.test(arg)) continue
    files.add(fileKey(arg))
    const file = cwd && relativePath(arg,cwd)
    if (file && file !== arg) files.add(fileKey(file))
  }
  return files
}

// 明确叫停时直接静默。保守限制自动续步，同时区分界面里的控件名称。
const stopSignal = /^\s*(?:请)?(?:先)?(?:停下?|停手|暂停|算了|取消|别继续|不要继续|到此为止|stop|pause|cancel|do not continue)(?:一下)?(?:[。！!，,\s]|$)/i
const stopRequest = /先停|停下|停手|(?:暂停|取消)(?![”」"’']?\s*(?:按钮|按键|控件|菜单项|图标|链接))|算了|先别|别再|别继续|到此为止|(?:不要|不用|不必|无需|禁止)(?:再)?(?:做|查|验|检查|复验|校对|继续|操作|执行|修改|重试)|(?:只(?:要|给|看|做|需)|仅)(?:计划|方案|建议|说明|汇报|分析|进度|检查|评估|草稿|回答)|\b(?:stop|pause|cancel|do not continue|no more)\b/i
const qualified = /[?？]|未能|(?:未|没(?:有)?)(?:全部|完全|都|全)?(?:完成|通过|验证|验收)|尚未|仍需|还需|剩余|进行中|待(?:确认|验收|补|处理|提供)|请(?:你|先|提供|确认)|需要(?:你|授权|确认)|权限|阻塞|受阻|缺少|无法|不能|失败|暂停|已停止|\b(?:not|except|blocked|pending|failed|missing|waiting|partial)\b/i
const completion = /(?:全部已?|均已|都已?|所有.{0,8}已?)(?:完成|通过|达标|做好了|搞定)|(?:^|[。！\n])\s*(?:任务)?(?:已完成(?:全部任务)?|已搞定|完成了)(?:[。！\s，]|$)|(?:检查|测试|验证|验收)(?:均|已)?通过|\b(?:all (?:done|complete|completed|passed|tests passed)|everything passed)\b/i

// 只读本轮用户的任务描述，不从文件或工具返回值中推断意图。
function materialTask(text: string, blocked: boolean): boolean {
  const request = text.slice(0, 2048)
  return !(text.length <= 2048 ? blocked : stopRequest.test(request))
    && !/如何|怎么|解释|修复|调试|开发|重构|代码|按钮|\b(?:refactor|debug|implement|fix)\b/i.test(request)
    && /整理|汇总|归纳|合并|提取|汇编|归档|去重|汇集|\b(?:summari[sz]e|extract|consolidate|deduplicate|merge)\b/i.test(request)
    && /资料|文档|文件|附件|报表|清单|数据|表格|记录|材料|明细|台账|表单|笔记|表|名单|报告|\.(?:md|txt|json)\b|\b(?:csv|tsv|xlsx?|pdf|documents?|files?|tables?|records?|notes?)\b/i.test(request)
}

// 输出物可能就叫“清单”。仅在用户要求跟踪工作步骤时提示合并更新。
function wantsProgress(request: string): boolean {
  if (/(?:不要|不用|无需|不必|别|禁止).{0,12}(?:待办|清单|进度)|\b(?:no|without|skip)\b.{0,15}\b(?:todos?|checklist|progress)\b/i.test(request)) return false
  return /(?:用|列|写|更新|记录|维护|跟踪|标记|建|勾选).{0,8}(?:待办|任务清单|进度)|(?:待办|任务清单).{0,8}(?:记录|更新|完成)|\b(?:track|update|maintain|use)\b.{0,20}\b(?:checklist|todos?|progress)\b/i.test(request)
}

// 只影响本轮提示，不打开路径，也不把文件名拼进系统上下文。
function namedSources(request: string): boolean {
  if (request.length > 2048 || /[\\/*?]|目录|文件夹|通配|搜索|遍历|列出文件|先查|查找|哈希|校验和|校验码|逐步|逐个|按顺序读|依次读|详细过程|先确认|先验证|先运行|先执行|先列|不要并行|禁止并行|脚本|命令行|\b(?:glob|grep|hash|checksum|sha\d+|md5|scan|search|directory|sequentially)\b/i.test(request)) return false
  return /(?:^|[\s，、：「（"'(])[\w-][\w.-]{0,98}\.(?:csv|tsv|md|txt|jsonl)(?=$|[\s，。、）」"',);；])/i.test(request)
}

// 只在用户指定单一极值方向时比对。提示不回显任何材料值，也不自行改写。
type Direction = 'min' | 'max'
function selectionDirection(text: string): Direction | undefined {
  if (/(?:不要|不用|不选|排除|并非|不是|不以|非|无需|禁止|避免|忽略|除外|不得|别选|不按|不可|并不|不一定|不要求)[^，。！？,;\n]{0,12}(?:最|较)|优先考虑|加权|综合评分|约束|门槛|限额|至少|至多|\b(?:avoid|not|except|exclude|unless|weighted)\b/i.test(text)) return
  const low = /最低|最小|最少|最便宜|最短|较低|较小|较少|\b(?:lowest|minimum|smallest|cheapest|shortest)\b/i.test(text)
  const high = /最高|最大|最多|最长|较高|较大|较多|\b(?:highest|maximum|largest|longest)\b/i.test(text)
  if (low !== high) return low ? 'min' : 'max'
}

function contradictsChoice(data: unknown, direction: Direction): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  const entries = Object.entries(data)
  const choices = entries.filter(([k,v]) => typeof v === 'string'
    && /^(?:推荐|建议|推荐项|选择|所选|首选|优选|获胜者|推荐方案|recommendation|recommended|selected|selection|choice|winner|pick|best)$/i.test(k))
  if (choices.length !== 1) return false
  const choice: string = choices[0]![1]
  const groups = entries.filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v))
  if (!choice || groups.length !== 1) return false
  const map = groups[0]![1]
  if (!Object.hasOwn(map, choice)) return false
  const values = Object.values(map) as unknown[]
  if (values.length < 2 || !values.every(Number.isSafeInteger)) return false
  return values.some(v => direction === 'min' ? Number(v) < map[choice] : Number(v) > map[choice])
}

// 写入回执仅用于发现语法问题，不另开文件，不证明磁盘现状、字段或金额正确。
function jsonReceipt(args: object, value: unknown, verified?: VerifiedBody): {id: string, valid: boolean, parsed?: unknown} | undefined {
  if (!value || typeof value !== 'object' || !('operation' in value)
    || (value.operation !== 'create' && value.operation !== 'update')
    || !('path' in value) || typeof value.path !== 'string' || !/\.json$/i.test(value.path)
    || !('after' in value) || typeof value.after !== 'string' || value.after.length > 262144
    || !('content' in args) || args.content !== value.after) return
  const id = fingerprint(value.path)
  if (verified?.text === value.after) return { id, valid: true, parsed: verified.parsed }
  try { return { id, valid: true, parsed: JSON.parse(value.after) } } catch { return { id, valid: false } }
}

/** 仅保留本轮的状态和指纹。读技能可消除诊断提示，不能把验证失败改成成功。 */
export class TurnReview {
  follow?: Follow
  private started = false
  inputs?: Inputs
  deferred?: Inputs
  supplied = false
  ordered = false
  replayInsert = false
  createOnly?: string
  verifyFile?: string
  private direction?: Direction
  private mismatch = ''
  private verified?: { call: string, hash: string }

  confirmReadback(call: string, content: string): void {
    if (this.verifyFile && this.enabled) this.verified = { call, hash: fingerprint(content) }
  }

  // 只用紧随成功回执的一步。写入正文和核验说明必须都还在实际上下文中。
  visibleReadback(session: Session): boolean {
    const receipt = this.verified
    if (!receipt) return false
    const messages = session.deriveMessages()
    let confirmed = false
    for (let i = messages.length - 1; i >= Math.max(0, messages.length - 16); i--) {
      const m = messages[i]!
      if (m.role === 'tool' && m.toolCallId === receipt.call) {
        confirmed = !m.isError && m.content.some(b => b.type === 'text' && b.text.endsWith(readbackConfirmed))
      } else if (m.role === 'assistant') {
        const block = m.content.find(b => b.type === 'tool-call' && b.id === receipt.call && b.name === 'write')
        if (!confirmed || block?.type !== 'tool-call' || block.arguments.length > 131072) return false
        try {
          const body: unknown = JSON.parse(block.arguments)?.content
          return typeof body === 'string' && fingerprint(body) === receipt.hash
        } catch { return false }
      }
    }
    return false
  }
  readonly engineering = new Engineering()
  readonly reads = new MaterialReads()
  direct = false
  brief = false
  materials = false
  opening: false | 'sources' | 'plan' = false
  private badReceipts = new Set<string>()
  get invalidReceipt(): boolean { return this.badReceipts.size > 0 }
  readonly turn: number
  interrupted = false
  stopped = false
  quiet = false
  private claimed = false
  private enabled = false
  private blocked = false
  private multi = false
  private remaining = 0
  private requested = false
  private checks = new Map<string, Check>()

  constructor(turn: number) { this.turn = turn }

  previewUser(text: string): void {
    this.verified = undefined
    this.follow = undefined
    this.stopped = stopSignal.test(text)
    this.blocked = this.stopped || stopRequest.test(text)
    this.materials = !this.stopped && materialTask(text, this.blocked)
    this.engineering.reset(this.blocked || this.materials ? '' : text)
    this.verifyFile = this.materials ? requestedFile(text) : undefined
    this.mismatch = ''
    this.direction = this.verifyFile ? selectionDirection(text) : undefined
    this.direct = !!this.verifyFile && namedSources(text)
    this.brief = this.materials && /简短|简要|一句话|简报|\bbriefly\b/i.test(text)
      && !/详细|展开|列明|逐项说明|逐条说明|不要简|不必简|不需简|无需简|别简|不简|过程|推导/i.test(text)
    this.reads.reset((this.materials || this.engineering.targeted.active) && !/逐字|字节|换行符|原样显示|完整显示|全文输出|原始回执|verbatim|byte.for.byte/i.test(text))
    this.opening = this.materials && (wantsProgress(text.slice(0, 2048)) ? 'plan' : 'sources')
    this.inputs = this.deferred = undefined
    this.ordered = false
    this.replayInsert = false
    this.supplied = false
    this.createOnly = undefined
    if (this.turn === 1 && !this.blocked) {
      const targeted = this.engineering.targeted.active
      this.inputs = inputPlan(text, this.direct && this.opening === 'sources', targeted)
      if (!this.inputs && targeted) this.deferred = afterFailure(text)
      this.ordered = eligible(text,this.inputs ?? this.deferred,!!this.deferred)
      this.replayInsert = this.ordered && this.inputs?.route==='edit' && /\bMap\b/.test(text)
        && /同键同参.{0,12}返回原(?:记录|对象)/.test(text) && /不同.{0,12}抛/.test(text)
        && !/改签名|改名|重构|改字段|新增字段|修改新键|增删|替换原|指定工具|\b(?:edit|apply_patch)\b/.test(text)
    }
    this.badReceipts.clear()
  }

  user(text: string): void {
    // 新要求到达时，旧清单不再是自动续步的依据。等模型更新原生清单。
    this.claimed = false
    this.quiet = false
    this.previewUser(text)
    if (!this.started && (this.inputs?.route==='async' || this.inputs?.route==='document')) {
      this.follow = new Follow(this.inputs)
    }
    this.started = true
    this.createOnly = this.inputs?.create
    this.inputs = this.deferred = undefined
    this.enabled = !!text.trim() && !this.blocked
    this.multi = false
    this.remaining = 0
  }

  plan(todos: readonly TodoItem[]): void {
    this.quiet = false
    this.multi = this.enabled && todos.length > 1
    this.remaining = todos.filter(t => t.status !== 'completed').length
  }

  observe(name: string, args: unknown, outcome: Outcome, value?: unknown, callId?: string, text?: string, verified?: VerifiedBody, cwd?: string): void {
    if (name !== 'todo_write' || outcome !== 'pass') this.verified = undefined
    if (outcome !== 'pass' || !['read','todo_write','skill','present'].includes(name)) this.mismatch = ''
    if (outcome !== 'pass') { this.reads.reset(false); this.verifyFile = undefined }
    if (this.enabled) this.follow?.observe(name, args, outcome==='pass', value, callId, text, cwd)
    if (this.enabled) this.engineering.targeted.observe(name,args && typeof args==='object'?args:{},value,outcome==='pass',cwd)
    if (!this.enabled || outcome === 'skip' || !args || typeof args !== 'object') return
    if (outcome === 'pass') this.engineering.observe(name, args, cwd,value)
    if (outcome === 'pass' && (name === 'write' || name === 'edit' || name === 'apply_patch')) this.quiet = false
    if (outcome === 'pass' && (!this.materials || name !== 'write')) this.reads.record(name, callId, value, undefined, text)
    if (this.materials && name === 'write' && outcome === 'pass') {
      if (this.createOnly && cwd && value && typeof value === 'object' && 'operation' in value
        && value.operation === 'create' && 'path' in value && value.path === join(cwd, this.createOnly)) {
        this.createOnly = undefined
      }
      const receipt = jsonReceipt(args, value, verified)
      if (this.direction && this.verifyFile && receipt?.valid && value && typeof value === 'object'
        && 'path' in value && typeof value.path === 'string' && value.path.split(/[\\/]/).at(-1) === this.verifyFile
        && contradictsChoice(receipt.parsed, this.direction)) {
        this.mismatch = this.direction === 'min' ? '写入值中有比所选项更小的数' : '写入值中有比所选项更大的数'
      }
      this.reads.record(name, callId, value, receipt?.valid && 'content' in args && typeof args.content === 'string' ? args.content : undefined)
      if (receipt?.valid) this.badReceipts.delete(receipt.id)
      else if (receipt && this.badReceipts.size < 24) this.badReceipts.add(receipt.id)
    }
    if (outcome === 'pass' && this.checks.size) {
      if ((name === 'edit' || name === 'write') && 'file_path' in args && typeof args.file_path === 'string') {
        this.invalidate(args.file_path, cwd)
      } else if (name === 'apply_patch' && 'input' in args && typeof args.input === 'string') {
        for (const match of args.input.matchAll(/^\*\*\* (?:(?:Update|Add|Delete) File|Move to): (.+)$/gm)) {
          this.invalidate(match[1]!.trim(), cwd)
        }
      }
    }
    if (!this.multi && !this.checks.size) return
    if (name !== 'bash' && name !== 'pwsh' || !('command' in args) || typeof args.command !== 'string') return
    if (args.command.length > 4096) return
    const key = callKey(name, args)
    if (!key) return
    const base = cwd && sameWorkspace(args, cwd) ? cwd : undefined
    const id = fingerprint((base ?? '') + '\0' + key)
    // 只复用解析出的点名文件，当前结果始终覆盖旧状态。
    const files = this.checks.get(id)?.files ?? checkFiles(args.command, base)
    if (!files) return
    this.checks.delete(id)
    this.checks.set(id, { files, status: outcome })
    if (this.checks.size > 24) this.checks.delete(this.checks.keys().next().value!)
  }

  private invalidate(path: string, cwd?: string): void {
    const file = fileKey(path)
    const local = cwd && relativePath(path, cwd)
    const alias = local && local !== path ? fileKey(local) : undefined
    for (const check of this.checks.values()) {
      if (check.status === 'pass' && (check.files.has(file) || (alias && check.files.has(alias)))) check.status = 'stale'
    }
  }

  note(): string {
    const conflict = this.mismatch && this.mismatch + '，先按原文核对选择方向，有误只修相关项并复验'
    if (!this.multi || !this.checks.size) return conflict
    let failed = 0, stale = 0
    for (const c of this.checks.values()) {
      if (c.status === 'fail') failed++
      if (c.status === 'stale') stale++
    }
    return [conflict, failed ? `${failed} 项检查未通过` : '', stale ? `${stale} 项涉及改动，待复验` : '']
      .filter(Boolean).join('，')
  }

  assistant(answer: string): void {
    this.supplied = false
    this.follow?.assistant()
    this.engineering.assistant()
    this.verified = undefined
    this.opening = false
    this.badReceipts.clear()
    this.quiet = this.multi && this.remaining > 0
    const gap = this.engineering.targeted.gap && !/缺口|遗漏|漏掉|漏比|有误|仍有|未覆盖|不符/.test(answer)
    // 只在静态比对已确认有遗漏时，识别简短的“已复查”式收尾。额外说明和受阻仍优先。
    const reviewed = gap && /(?:^|[。！\n])\s*已(?:经)?(?:复查|复核|核对|检查过|修复|修正)/.test(answer)
      && !/但|不过|问题|未改|待改|未修|暂不|不全|没改|有误|还[要有]|尚需|只读|建议|可能|尚有/.test(answer)
    this.claimed = !this.requested && answer.length <= 8000 && !qualified.test(answer)
      && (reviewed || ((this.multi || gap) && completion.test(answer)) || (!!this.mismatch && !!answer.trim()
        && !/冲突|不一致|矛盾|有误|有疑|另有依据|不适用/.test(answer)))
  }

  finish(): string {
    const gap = this.engineering.targeted.gap ? '同键分支仍有参数未正确比较，先核对范围，修正后复跑指定测试' : ''
    if ((!this.multi && !this.mismatch && !gap) || this.interrupted || this.requested || !this.claimed) return ''
    const reason = [this.remaining ? `清单还有 ${this.remaining} 项未完成` : '', this.note(), gap].filter(Boolean).join('，')
    if (!reason) return ''
    this.requested = true
    return `${reason}。核对刚才的完成结论。仅补当前授权内的缺口，复用有效证据，不要原样重试或重复对外操作。若已覆盖、受阻或用户叫停，如实说明即止。`
  }
}
