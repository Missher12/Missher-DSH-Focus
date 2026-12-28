import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { replayGuard, type Guard } from './replay.ts'

const digest = (s:string) => createHash('sha256').update(s).digest('hex')
const conflicting = /逐个|逐一|依次|目录|遍历|先读|先阅|先查|先列|先看|先加载|先检查|先确认|先设计|先分析|清单|待办|技能|规划|方案|项目规范|禁止|不要|不必|不准|不得|无需(?:运行|执行|测试|检查)|别(?:跑|执行|测试)|串行|按顺序读取|并行|依赖安装|另改|只读|审计|先构建|先编译|先安装|单步|仅分析|哈希|指定顺序|逐字|逐行|完整输出|\b(?:git|diff|glob|ls|grep|pwd|skills?|plan|skip|never|without|only read|do not|don't|before reading)\b/i
const before = /先(?:直接|单独|立即)?(?:跑|执行|运行|用)|先复现|先确认失败|run .{0,60}first/i

// 只从本次要求识别独立的、点明用例的测试。字符串只做比对，不执行，不发送给模型。
function specified(request:string):string|undefined {
  if (conflicting.test(request) || /[|;&$<>\n*?？]/.test(request)) return
  const commands = [...request.matchAll(/(?:^|[^\w.\\/-])((?:node(?:\.exe)?\s+--test|pytest|python(?:3)?\s+-m\s+pytest|(?:pnpm|yarn|npm)\s+(?:run\s+)?test|vitest\s+run)\s+((?:\.?[\\/])?[\w-][\w.-]*(?:[\\/][\w.-]+)*\.(?:[mc]?[jt]sx?|py)))(?=$|[\s。！,，、）)\x60"'])/gi)]
  if (commands.length !== 1) return
  const [,command,path]=commands[0]!
  if (/^[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path) || /(?:^|[\s、，])[-]{1,2}[a-z]|\.test\.(?:[cm]?[jt]s|py)\s+[\w./-]+\.\w+/i.test(request.replace(command,''))) return
  return command
}

// 只认第一方完整的单条 Node 汇总。退出码、截断、跳过、空套件任一存疑就原样走复核。
export function passedCount(value:unknown):number {
  if (!value || typeof value!=='object' || !('kind' in value) || value.kind!=='foreground'
      || !('exitCode' in value) || value.exitCode!==0 || ('aborted' in value && value.aborted)
      || ('timedOut' in value && value.timedOut)
      || !('stdout' in value) || !('stderr' in value)) return 0
  const lines:string[]=[]
  for (const stream of [value.stdout,value.stderr]) {
    if (!stream || typeof stream!=='object' || !('text' in stream) || typeof stream.text!=='string'
        || stream.text.length>16384 || ('truncated' in stream && stream.truncated)) return 0
    lines.push(stream.text.replace(/\u001b\[[0-9;]*m/g,''))
  }
  if (lines[1]!.trim()) return 0
  const output=lines[0]!
  if ((output.match(/^(?:ℹ|#) tests /gm)??[]).length!==1) return 0
  const report=/(?:^|\n)(ℹ|#) tests ([1-9]\d*)\r?\n\1 suites \d+\r?\n\1 pass \2\r?\n\1 fail 0\r?\n\1 cancelled 0\r?\n\1 skipped 0\r?\n\1 todo 0\r?\n\1 duration_ms \d+(?:\.\d+)?\s*$/
  const count=Number(report.exec(output)?.[2])
  return Number.isSafeInteger(count) && count>0 ? count : 0
}

// 命令必须在同一个工作目录执行。无法识别相对跳转、不同主机或后台进程时保留正常复核。
export function sameWorkspace(args:object,cwd?:string):boolean {
  if ('host' in args || ('background' in args && args.background)) return false
  if (!('workdir' in args) || args.workdir===undefined || args.workdir==='.') return true
  if (!cwd || typeof args.workdir!=='string') return false
  const path=/^[a-z]:[\\/]|^\\\\/i.test(cwd)?win32:posix
  return path.isAbsolute(cwd) && path.isAbsolute(args.workdir) && path.normalize(args.workdir)===path.normalize(cwd)
}

// 用户指定的测试、详细说明和限制高于节省篇幅的偏好。
const briefRequest=/简(?:报|述|短|要|洁)|一句话|只报结果|只说结果|\b(?:briefly|concise)\b/i
const detailRequest=/详细|展开|逐项|逐条|过程|推导|说明原因|分别说明|不要简|不用简|别简|不简|不必简|无需简|不需简|完整|in detail/i
const extraRequest=/另测|补测|补充测试|额外|再测|另行|分别验|另写|实测|全量|覆盖率|所有分支|所有参数|边界测试|additional test|coverage/i
const replayRequest=/重复(?:提交|请求|下单)|同键|相同键|同一.{0,5}(?:键|请求)|幂等|重放|idempoten|same key|duplicate request/i

/** 只保留当前任务的标记、命令指纹和结构核对结果。 */
export class Targeted {
  private expected?:string
  private state:'idle'|'pending'|'edited'='idle'
  private hint=''
  private brief=false
  private extra=false
  private replay=false
  private recovered=false
  private explain=false
  private guard?:Guard
  gap=false

  reset(request=''):void {
    this.clear()
    this.expected=undefined
    this.brief=this.extra=this.replay=false
    const command=request && specified(request)
    if (!command) return
    if (/^node(?:\.exe)?\s+--test\s+/i.test(command)) this.expected=digest(command)
    this.brief=briefRequest.test(request) && !detailRequest.test(request)
    this.extra=extraRequest.test(request)
    this.explain=/说明原因|说明.{0,6}根因|解释原因/.test(request) && !/详细|展开|逐项|逐条|过程|推导|分别说明|完整|不要简|不简|detail/.test(request)
    this.replay=replayRequest.test(request)
    if (this.replay && this.expected && this.brief && !this.extra && !before.test(request)) {
      this.hint='首步同轮用 read 读实现和用例，缺失才定位。按约定一次改全同键判断和字段比较，随即跑指定测试。'
      return
    }
    this.hint=before.test(request)
      ? '第一步只跑指定测试。失败后一起读实现与用例，修后复跑。无需例行查目录、Git 或技能。'
      : '首步同轮用 read 读点名文件和用例，缺失才定位。最小修改后跑指定测试。免扫目录和 Git。'
        + (this.brief?'证据共用，结果简报。':'')
  }

  private clear():void {
    this.hint=''
    this.guard=undefined
    this.gap=false
    this.recovered=false
    this.state='idle'
  }
  assistant():void {
    this.hint=''
    // 同一批的测试和写入可能并发，直到下一条助手消息才可视作改后复验。
    this.afterEdit()
  }
  afterEdit(recovered=false):void {
    if (this.state==='pending') {
      this.state='edited'
      this.recovered=recovered
    }
  }
  get active():boolean { return !!this.expected || !!this.hint }
  note():string { return this.hint }

  edit(matches:boolean,after?:string):void {
    this.clear()
    if (!matches) this.expected=undefined
    if (!this.expected) return
    this.state='pending'
    if (this.replay && after) this.guard=replayGuard(after)
  }

  private receipt(count:number):string {
    const passed='改后指定测试报告全过，'+count+' 项。'
    if (this.guard?.kind==='gap') {
      return passed+'静态核对发现缺口：同键分支在部分参数变化时行为不符。核对要求并修正，再复跑原测试、三遍校对。'
    }
    if (this.guard && this.brief && !this.extra) {
      return passed+'静态核对同键分支：'+this.guard.fields+' 参全同返回原对象，任一不同抛错。非额外实测。'
        +'三遍共用，证据足免重读重测，一句简报结果及例外。'
    }
    const guard=this.guard
      ? '静态核对同键分支：'+this.guard.fields+' 个参数均比较，全同返回原对象，任一不同抛错。非额外实测。'
      : ''
    if (this.recovered && this.explain && !this.extra && !this.replay) {
      return passed+'三遍核对首轮失败、修改及复跑。证据足就简述根因、改动和通过数，免复述错误明细。'
    }
    const check=this.extra?'按要求补验，三遍校对。':'三遍共用证据，只补未覆盖的必要项，证据足直接交付。'
    return passed+guard+check+(this.brief?'一句简报结果与必要例外，不复述需求。':'')
  }

  observe(name:string,args:object,value:unknown,ok:boolean,cwd?:string):void {
    if (!this.expected || name==='todo_write') return
    if (!ok) { this.clear(); return }
    if (['read','skill','write','edit','apply_patch'].includes(name)) return
    let count=0
    if (this.state==='edited' && (name==='bash'||name==='pwsh') && 'command' in args && typeof args.command==='string'
        && digest(args.command.trim())===this.expected && sameWorkspace(args,cwd)) count=passedCount(value)
    const hint=count?this.receipt(count):''
    const gap=!!count && this.guard?.kind==='gap'
    this.clear()
    this.gap=gap
    this.hint=hint
  }
}
