import { Targeted } from './targeted.ts'
import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { catalog, type Rule } from './engineering-rules.ts'

const byId = new Map(catalog.map(rule => [rule.id, rule]))
const action = /开发|修复|修正|修改|改写|改造|改进|优化|只改|改一下|改成|调整|实现|编写|重构|替换|集成|测试|排查|检查|审查|设计|编程|新增|添加|增加|支持|接入|搭建|构建|创建|部署|迁移|处理|升级|兼容|做[一个]|写[一个]|给.{0,16}加|加上|接好|完善|配置|改.{0,10}(接口|按钮|颜色)|\b(?:fix|build|change|design|refactor|implement|create|improve|add|debug|test|update|optimi[sz]e|review|deploy|edit|migrate)\b/i
const code = /软件|开发|前端|后端|接口|网站|网页|表单|模块|框架|源码|组件|代码|数据库|缓存|函数|脚本|程序|系统|项目|插件|商城|服务端|客户端|路由|编译|构建|部署|查询|应用|订单|并发|登录|工程|页面|按钮|支付|密码存储|集成测试|依赖|鉴权|服务器|(?<![\w-])[\w-]+\.(?:[cm]?[jt]sx?|html?|css|vue|swift|rs|go|rb|php|py|cs|cpp|java|kt|sql)\b|\b(?:api|ui|app|sql|website|service|code|server|client|backend|frontend|project|component|react|git)\b/i
const prose = /错别字|错字|拼写错误|翻译|润色|会议纪要|会议记录|修改.{0,12}(说明|文案)|写一篇|写文章|撰写|文档排版|更新.{0,6}联系方式|(?:汇总|整理).{0,18}(资料|文档|记录|名单|表格)|(?:^|请)(解释|科普)|是什么[？?。]?$|只(?:要|给|做|需)(?:说明|解释|总结)|\b(?:typo|translate|summarize|explain|copyedit|proofread)\b/i
const documentTarget = /(?:更新|编辑|修改|改写|只改|编写|修订|改动|update|edit|rewrite)\s*["'\x60]?[\w./\\\p{L}-]{1,180}\.(?:md|txt|rst|adoc)\b/iu
const implementation = /(?:修改|更新|开发|实现|重构|修复|edit|implement|fix|change|update)[^。\n,，]{0,64}(?:代码|实现逻辑|(?<!test)\.(?:css|html|vue|[cm]?[jt]sx?|java|rs|go|py|swift|kt)\b)/i
const ui = /前端|按钮|界面|页面|表单|网页|客户端交互|连点|\b(?:ui|frontend|button|form|page)\b/i
const backend = /后端|服务端|接口|服务层|\b(?:api|server|backend)\b/i
const cosmetic = /按钮颜色|改.{0,8}(配色|字号|圆角|间距)|(?:button|text) colou?r/i
const significant = /鉴权|授权|支付|密码|接口|登录|扣款|订单|重构|安全|数据库|权限|并发|迁移|security|authentication/i
const hash = (s:string) => createHash('sha256').update(s,'utf16le').digest('hex')
const limit = 4096

// 只用必要条件排除不可能命中的规则。分支没有可靠的前两个字时始终交给原匹配式。
// 索引不读主题正文，不含任何用户文字。最终判断、优先级和同分顺序均沿用原目录。
const names = catalog.map(rule => rule.name.toLowerCase())
const pair = (a: number, b: number) => (a << 16) | b
function buildIndex() {
  const lookup = new Map<number, number[]>()
  const fallback = new Uint8Array(catalog.length)
  for (const [i, rule] of catalog.entries()) {
    const prefixes = [names[i]!, ...rule.match.source.split('|').map(part => part.replace(/^\\b/, '').toLowerCase())]
    if (rule.match.flags !== 'i' || !prefixes.every(p => /^[a-z0-9\u4e00-\u9fff]{2}(?![?*{])/.test(p))) {
      fallback[i] = 1
      continue
    }
    for (const p of prefixes) {
      const key = pair(p.charCodeAt(0), p.charCodeAt(1))
      const entries = lookup.get(key)
      if (!entries) lookup.set(key, [i])
      else if (entries.at(-1) !== i) entries.push(i)
    }
  }
  return { lookup, fallback }
}
let index: ReturnType<typeof buildIndex> | undefined
function candidates(lower: string) {
  const { lookup, fallback } = index ??= buildIndex()
  const hits = fallback.slice()
  for (let i = 1; i < lower.length; i++) {
    const entries = lookup.get(pair(lower.charCodeAt(i-1), lower.charCodeAt(i)))
    if (entries) for (const id of entries) hits[id] = 1
  }
  return hits
}

// 范围、验收命令均已明确时，普通的小修无需再复述任务。仍检查实际编辑事件。
const testCommand = /\b(?:node\s+--test|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|(?:go|cargo|dotnet|swift|mvn|gradle)\s+test|pytest|unittest|jest|vitest)\b/i
const needsGuidance = /鉴权|授权|支付|密码|扣款|登录|安全|敏感|密钥|数据库|权限|并发|迁移|上线|部署|重构|架构|审查|不(?:要|必|用|能)?(?:跑|执行|运行|测试)|禁止|无需(?:执行|运行|测试)|\b(?:security|auth|password|payment|concurrency|migration|deploy|refactor|review|skip|don't)\b/i
function boundedFix(text:string):boolean {
  if (text.length>1024 || !testCommand.test(text) || needsGuidance.test(text)) return false
  const lower=text.toLowerCase()
  return !names.some(name=>lower.includes(name))
}

function eligible(text: string): boolean {
  return action.test(text) && !prose.test(text) && !(documentTarget.test(text) && !implementation.test(text))
}

/** 匹配只用本轮用户文字。命中多个领域时先保留各自最高优先级的建议。 */
export function selectRules(raw: string): Rule[] {
  const text = raw.slice(0, limit)
  if (!eligible(text)) return []
  return rank(text, cosmetic.test(text) && !significant.test(text))
}

function rank(text: string, small: boolean): Rule[] {
  if (small) return [byId.get('12.03')!]
  const lower = text.toLowerCase()
  const ranked: {rule: Rule, score: number}[] = []
  const hits = candidates(lower)
  for (let i = 0; i < catalog.length; i++) {
    if (!hits[i]) continue
    const rule = catalog[i]!
    const exact = lower.includes(names[i]!)
    if (!exact && !rule.match.test(text)) continue
    // 服务端重放和界面连点是两个边界，除非明确点名，否则不跨界追加设计。
    if (!exact && rule.id === '06.08' && backend.test(text) && !ui.test(text)) continue
    if (!exact && rule.id === '03.01' && ui.test(text) && !backend.test(text) && !/幂等|idempoten/i.test(text)) continue
    ranked.push({rule, score: rule.weight + (exact ? 10 : 0)})
  }
  if (!ranked.some(x => x.score >= 10 || !['12.03','13.02'].includes(x.rule.id)) && !code.test(text)) return []
  ranked.sort((a,b) => b.score-a.score)
  const selectionOrder = ranked.filter(({rule})=>rule.id!=='06.04' || !ranked.some(x=>x.rule.id==='14.01')
    || /防抖|节流|频率|请求太多|debounce|throttl/i.test(text))
  const selected: Rule[] = []
  for (const {rule} of selectionOrder) {
    if (!selected.some(x => x.group === rule.group)) selected.push(rule)
    if (selected.length === 3) break
  }
  for (const {rule} of selectionOrder) {
    if (selected.length === 3) break
    if (!selected.includes(rule)) selected.push(rule)
  }
  return selected
}

// 仅处理明确限定的单个相对文件。限定含多文件、目录或通配符时，不猜测允许集合。
function onlyFile(text:string): string | undefined {
  if (text.length > limit) return
  const match = /(?:只(?:能)?|仅(?:允许)?)(?:修改|改动?|编辑|更新|写入)\s*["'\x60]?((?:\.?[\\/])?[\w-]+(?:[\\/][\w.-]+)*\.[\w.-]+)["'\x60]?(?=\s*(?:的(?:实现|内容|代码))?\s*(?:[。！\n]|$|[，,](?:\s*)(?:不|请|原|使用|用|保留|完成|核对|其他|其余|然后|运行|再复|别)))/i.exec(text)
  if (!match || (text.match(/(?:只(?:能)?|仅(?:允许)?)(?:修改|改动?|编辑|更新|写入)/g)?.length ?? 0) !== 1 || /[\\/]\.\.[\\/]|^(?:[\\/])/.test(match[1]!) || /(?:另|再|还)(?:改|修改|更新|新增)/.test(text)) return
  return match[1]!.replaceAll('\\','/').replace(/^\.\//,'')
}
export function relativePath(raw: string, cwd?:string): string | undefined {
  if (!raw || raw.length>2048 || /[\r\n\0]/.test(raw)) return
  const p = /^[a-z]:[\\/]|^\\\\/i.test(raw) ? win32 : posix
  if (p.isAbsolute(raw)) {
    if (!cwd || !p.isAbsolute(cwd)) return
    raw = p.relative(cwd, raw)
  }
  const file = posix.normalize(raw.replaceAll('\\','/'))
  if (file.startsWith('../') || file.startsWith('/') || file === '..' || file === '.') return
  return file
}
export function changes(name:string, args:object): {paths:string[], added:string} {
  if (name==='apply_patch' && 'input' in args && typeof args.input==='string' && args.input.length<=262144) {
    const paths = Array.from(args.input.matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/gm), m=>m[1]!.trim()).slice(0,32)
    return {paths, added:args.input.split('\n').filter(l=>l.startsWith('+')).join('\n')}
  }
  if ((name==='edit'||name==='write') && 'file_path' in args && typeof args.file_path==='string') {
    const body = 'new_string' in args ? args.new_string : 'content' in args ? args.content : ''
    return {paths:[args.file_path],added:typeof body==='string'?body.slice(0,65536):''}
  }
  return {paths:[],added:''}
}

// 仅消费宿主确认完成的单个文件回执。补丁正文或用户描述不能代替修改后的完整内容。
export function editedBody(name:string,args:object,result:unknown,file:string,cwd?:string):string|undefined {
  if (!cwd || !result || typeof result!=='object' || 'host' in args || !/\.(?:[cm]?js|md|txt)$/i.test(file)) return
  if (name==='apply_patch') {
    if (!('phase' in result) || result.phase!=='commit' || !('cancelled' in result) || result.cancelled!==false
        || !('operations' in result) || !Array.isArray(result.operations) || result.operations.length!==1) return
    const op=result.operations[0]
    if (op?.status!=='completed' || op.kind!=='update' || !Array.isArray(op.changes) || op.changes.length!==1) return
    result=op.changes[0]
  }
  if (!result || typeof result!=='object' || !('path' in result) || typeof result.path!=='string'
      || !('after' in result) || typeof result.after!=='string' || relativePath(result.path,cwd)!==file) return
  if (name==='write' && (!('content' in args) || result.after!==args.content)) return
  if (name==='edit' && (!('before' in result) || typeof result.before!=='string')) return
  return result.after
}

/** 按轮维护有界状态，只消费已成功的原生编辑事件。不读盘、不执行命令、不存正文。 */
export class Engineering {
  private rules: Rule[] = []
  private opening = ''
  private warning = ''
  private checks: string[] = []
  private seen = new Set<string>()
  private allowed?: string
  private recent?: string
  private lines = 0
  private duplicates = new Map<string,string>()
  private active = false
  private small = false
  private bounded = false
  readonly targeted = new Targeted()

  reset(request: string): void {
    this.warning = ''
    this.checks = []
    this.seen.clear()
    this.duplicates.clear()
    this.lines = 0
    const text = request.slice(0,limit)
    // 预览和正式事件可能是同一份长任务。只复用分类，仍重置本轮证据和所有可变状态。
    const id = text.length > 1024 ? hash(text) + (request.length > limit ? '+' : '') : undefined
    const repeated = !!id && id === this.recent
    const isWork = repeated || (!!text && eligible(text))
    this.small = repeated ? this.small : isWork && cosmetic.test(text) && !significant.test(text)
    this.allowed = undefined
    if (isWork) {
      const path = onlyFile(request)
      if (path) this.allowed = hash(path)
    }
    this.bounded = !!this.allowed && boundedFix(text)
    this.targeted.reset(this.bounded ? text : '')
    if (!repeated) {
      const key = isWork && !this.bounded ? id ?? hash(text) : undefined
      if (!key || key !== this.recent) this.rules = key ? rank(text, this.small) : []
      this.recent = key
      this.active = !!this.allowed || !!this.rules.length || (isWork && code.test(text))
    }
    this.opening = this.bounded ? '' : this.small && this.rules.length ? '仅改指定样式，核对实际显示和交互状态。' : this.rules.length ? '按需考虑：' + this.rules.map(r=>r.start).join('。') + '。' : ''
  }

  assistant(): void {
    this.targeted.assistant()
    this.opening = ''
    this.warning = ''
    this.checks = []
  }

  note(): string {
    if (this.warning) return this.warning
    if (this.opening) return this.opening
    return this.checks.length ? '改后复核：' + this.checks.join('。') + '。沿用有效证据。' : ''
  }

  observe(name:string, args:object, cwd?:string, result?:unknown): void {
    if (!this.active || !['write','edit','apply_patch'].includes(name)) return
    const {paths,added}=changes(name,args)
    const files = paths.map(path=>relativePath(path,cwd)).filter((p):p is string=>!!p)
    const inScope=!!this.allowed && paths.length===1 && files.length===1 && hash(files[0]!)===this.allowed
    this.targeted.edit(inScope, inScope ? editedBody(name,args,result,files[0]!,cwd) : undefined)
    if (!files.length) return
    if (this.allowed && files.some(f=>hash(f)!==this.allowed) && !this.seen.has('scope')) {
      this.seen.add('scope')
      this.warning='本批改动包含点名范围外的文件。先核对真实差异和授权，只处理自己的改动，保留用户已有内容。'
    }
    const offer = (rule: Rule) => {
      if (this.checks.length>=2 || this.seen.has(rule.id)) return
      this.seen.add(rule.id)
      this.checks.push(rule.check)
    }
    if (files.some(f=>/(^|\/)(?:package\.json|Cargo\.toml|requirements\.txt|pyproject\.toml|go\.mod|pom\.xml|Podfile|Gemfile|build\.gradle|composer\.json)$/i.test(f))) offer(byId.get('13.01')!)
    if (files.some(f=>/(^|\/)(shared|common|public|contracts?|api|sdk)(\/|\.|$)/i.test(f)) ||
      !this.bounded && /\bexport\s+(?:default\s+)?(?:class|function|interface|type|const)\b/.test(added)) offer(byId.get('13.03')!)
    if (added) {
      this.lines += added.split('\n').length
      if (this.lines>120) offer(byId.get('13.05')!)
      if (files.length===1 && added.length>=160 && added.length<65536) {
        const key=hash(added), file=hash(files[0]!)
        const earlier=this.duplicates.get(key)
        if (earlier && earlier!==file) offer(byId.get('13.05')!)
        if (!earlier && this.duplicates.size<16) this.duplicates.set(key,file)
      }
    }
    if (!this.small && !this.bounded && !this.seen.has('review')) {
      this.seen.add('review')
      for(const rule of this.rules) offer(rule)
    }
  }
}
