import { createHash } from 'node:crypto'
import type { Session } from '@deepseek-ai/dsh-session'
import { changes, editedBody, relativePath } from './engineering.ts'
import type { Inputs } from './inputs.ts'
import { bundledSkills } from './skills.ts'
import { passedCount, sameWorkspace } from './targeted.ts'

const review = bundledSkills.find(s=>s.name==='dsh-focus-review')!
const digest = (text:string)=>createHash('sha256').update(text).digest('hex')
type Receipt = { id:string, hash:string }

// 当前轮的成功记录和当前上下文中成对的调用、完整正文缺一不可。
function visible(session:Session, receipt:Receipt):boolean {
  let called = false
  for (const m of session.deriveMessages?.() ?? []) {
    if (m.role==='assistant') {
      for (const b of m.content) {
        if (b.type!=='tool-call' || b.id!==receipt.id) continue
        try { called = b.name==='skill' && JSON.parse(b.arguments)?.name===review.name }
        catch { return false }
      }
    }
    if (m.role==='tool' && m.toolCallId===receipt.id) {
      const b=m.content[0]
      return called && !m.isError && m.content.length===1 && b?.type==='text' && digest(b.text)===receipt.hash
    }
  }
  return false
}

// 只认可完整的短闭包。绑定互异，计数器在工厂内，每次 await 之前取号，
// 只保护视图更新，原值无条件返回。其它结构不作肯定判断，不运行文件代码。
function serialGuard(source:string):boolean {
  if (source.length>4096 || /\b(?:return|async)[^\S\n\r\u2028\u2029]*[\n\r\u2028\u2029]/.test(source)) return false
  let pos=0
  const take=(pattern:RegExp)=>{
    pattern.lastIndex=pos
    const match=pattern.exec(source)
    if (match) pos=pattern.lastIndex
    return match
  }
  const end=()=>take(/\s*;|[^\S\n\r\u2028\u2029]*[\n\r\u2028\u2029]/y)
  const factory=take(/\s*export\s+function\s+(\w+)\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*\{\s*let\s+(\w+)\s*=\s*0/y)
  if (!factory || !end()) return false
  const inner=take(/\s*return\s+async\s+function\s+(\w+)\s*\(\s*(\w+)\s*\)\s*\{\s*const\s+(\w+)\s*=\s*\+\+(\w+)/y)
  if (!inner || !end() || inner[4]!==factory[4]) return false
  const fetch=take(/\s*const\s+(\w+)\s*=\s*await\s+(\w+)\s*\(\s*(\w+)\s*\)/y)
  if (!fetch || !end() || fetch[2]!==factory[2] || fetch[3]!==inner[2]) return false
  const names=[...factory.slice(1),...inner.slice(1,4),fetch[1]]
  if (new Set(names).size!==names.length || names.some(id=>!/^[a-zA-Z_]/.test(id))) return false
  const guard=take(/\s*if\s*\(\s*(\w+)\s*===\s*(\w+)\s*\)\s*(\{)?\s*(\w+)\s*\(\s*(\w+)\s*\)/y)
  if (!guard || guard[4]!==factory[3] || guard[5]!==fetch[1]) return false
  if (!(guard[1]===inner[3] && guard[2]===factory[4] || guard[1]===factory[4] && guard[2]===inner[3])) return false
  if (guard[3] ? !take(/\s*;?\s*\}/y) : !end()) return false
  return take(/\s*return\s+(\w+)\s*;?\s*\}\s*;?\s*\}\s*$/y)?.[1]===fetch[1]
}

/** 只保留本轮的文件名、调用指纹、顺序和核验结果。不代执行，也不拦截技能。 */
export class Follow {
  private readonly test:string
  private readonly doc?:string
  private receipt?:Receipt
  private stage:'initial'|'editing'|'edited'|'reported'|'awaitReview' = 'initial'
  private changedLines = 0
  private matchedFields?:number
  private local?:string
  private count = 0
  private guarded = false
  private inactive = false

  constructor(input:Inputs) {
    this.test = input.files.at(-1)!
    if (input.route==='document') this.doc = input.files[0]
  }

  afterEdit(fields?:number):void {
    if (this.stage==='editing') {
      this.stage='edited'
      this.matchedFields=fields
    }
  }

  assistant():void {
    this.afterEdit()
    // 允许指定复核紧接着测试另起一次调用。不得把报告带到之后的其它操作。
    if (this.stage==='reported' && this.doc && !this.receipt) this.stage='awaitReview'
    else if (this.stage==='reported' || this.stage==='awaitReview') this.inactive=true
  }

  observe(name:string, raw:unknown, ok:boolean, value:unknown, id?:string, text?:string, cwd?:string):void {
    if (this.inactive) return
    if (!ok || !raw || typeof raw!=='object' || 'host' in raw) { this.inactive=true; return }
    if (name==='skill' && this.doc && 'name' in raw && raw.name===review.name) {
      if (id && text?.includes(review.content) && value && typeof value==='object'
        && 'name' in value && value.name===review.name && 'content' in value && value.content===review.content) {
        this.receipt={id,hash:digest(text)}
        if (this.stage==='awaitReview') this.stage='reported'
      } else this.inactive=true
      return
    }
    if (this.stage==='awaitReview') { this.inactive=true; return }
    if (name==='read' || name==='todo_write') return
    if (name==='bash' || name==='pwsh') {
      if (this.stage==='edited' && cwd && cwd===this.local && sameWorkspace(raw,cwd)
          && 'command' in raw && raw.command==='node --test '+this.test) {
        this.count=passedCount(value)
        if (this.count) { this.stage='reported'; return }
      }
      this.inactive=true
      return
    }
    const {paths}=changes(name,raw)
    const file=this.doc ?? this.test.replace(/\.test\./,'.')
    const body=paths.length===1 && relativePath(paths[0],cwd)===file && editedBody(name,raw,value,file,cwd)
    if (!body || !cwd || (this.local && this.local!==cwd)) { this.inactive=true; return }
    this.changedLines=0
    this.matchedFields=undefined
    if (this.doc && name==='edit' && this.stage==='initial' && body.length<=8192
        && value && typeof value==='object' && 'before' in value
        && typeof value.before==='string' && value.before.length<=8192) {
      const before=value.before.split('\n')
      const after=body.split('\n')
      if (before.length===after.length) this.changedLines=after.filter((line,i)=>line!==before[i]).length
    }
    this.local=cwd
    this.stage='editing'
    this.guarded=!this.doc && serialGuard(body)
  }

  note(session:Session):string {
    if (this.inactive || this.stage==='awaitReview') return ''
    const report = this.stage==='reported' ? '改后指定测试报告全过，'+this.count+' 项。' : ''
    if (this.doc) {
      if (this.receipt && !visible(session,this.receipt)) return ''
      const loaded = this.receipt ? '本轮已调用复核技能，正文可见，免重复调用。' : ''
      if (this.stage==='initial') return loaded
      if (report) {
        if (!loaded) return report+'只需调用指定复核技能，按正文核对现有差异。'
        if (this.matchedFields===0) return loaded+report+'编辑回执与候选差异不一致，按用户原话和原文三遍核对，漏改或误改须修复再验。'
        if (this.matchedFields) return '已调用复核技能。'+report+'编辑回执全文比对，仅替换 '+this.matchedFields+' 个候选值。按原要求三遍复核，证据足就一句报修改与验证，免重读、查 Git 或另写脚本。'
        const diff=this.changedLines ? '编辑回执有 '+this.changedLines+' 行变化。' : ''
        return loaded+report+diff+'用原文和差异三遍核对修改值、排版及保留项。证据足就简报，免查 Git、重读或另写脚本。'
      }
      return loaded+'改后单跑指定测试。'+(loaded?'按正文复核改动。':'同轮调用指定复核技能一次。')
    }
    if (this.stage==='editing') return this.guarded
      ? '静态检查见实例内按次取号、最新才更新，仍需验证。只跑指定测试，复用编辑差异，免查 Git 或目录。'
      : '单跑指定测试，按差异核对同词、实例隔离、返回和异常。'
    if (!report) return ''
    const shape=this.guarded?'静态核对见每实例单独取号，仅最新调用更新，同词也分次，直接返回、未捕获异常。':'核对同词、实例隔离、返回和异常。'
    return report+shape+'三遍共用证据，缺口才补验，区分静态与实测。'+(this.guarded?'证据足就简报，免查 Git 或重读。':'按要求简报。')
  }
}
