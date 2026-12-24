import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { changes, editedBody, relativePath } from './engineering.ts'
import type { Inputs } from './inputs.ts'
import { fieldEdit, receiptMatch, type FieldProof } from './fields.ts'
import { mapFields } from './replay.ts'
import { sameWorkspace } from './targeted.ts'
import type { Batch, Step } from './verify.ts'

// 先经过 inputPlan 的范围与顺序限制。先复现的任务必须明确要求复跑。
export function eligible(request:string,plan:Inputs|undefined,retry:boolean):boolean {
  if (!plan || plan.files.length!==2 || !['edit','document'].includes(plan.route)
    || !/^[a-z0-9_][\w-]{0,47}\.(?:[cm]?js|md|txt)$/i.test(plan.files[0])
    || !/^[a-z0-9_][\w-]{0,47}\.test\.[cm]?js$/i.test(plan.files[1])
    || /逐|分开|单独|并发|分批|在此之前|读后|等到|检查后|通过后|等结果|收到|确认修改|核实修改|分别|分步|多轮|同轮|合并|先说明|先确认|等我|审批|再问|暂停|停下|额外|补测|另|还要|必须|只读|权限|顺序|原文|不要|禁|\b(?:before|after|approval|wait|stop|separate)\b/i.test(request)
    || (request.match(/node --test /g)??[]).length!==1 || !request.includes('node --test '+plan.files[1])) return false
  if (retry) return /再(?:运行|执行|跑)同一(?:检查|测试)|复跑(?:同一|原)(?:测试|检查)/.test(request)
  return plan.route==='document' || /同键|相同键|重复提交|幂等|重复请求|重放/.test(request)
}

type Event = ToolExecution & {toolStep?:unknown,definition?:unknown,host?:unknown}
type State = 'ready'|'writing'|'written'|'testing'|'off'

// 每次只观察模型自己在当前步发起的本机调用。开始和完成各自核对，不依赖回执排列顺序。
export class OrderedCheck {
  private state:State='ready'
  private token?:symbol
  private readonly step:Step
  private readonly file:string
  private readonly command:string
  private readonly cwd:string
  readonly hint:string
  private constructor(plan:Inputs,step:Step,cwd:string,shell:string){
    this.step=step
    this.cwd=cwd
    this.file=plan.files[0]
    this.command='node --test '+plan.files[1]
    const doc=plan.route==='document'
    this.hint='下一条助手消息内连续发出'+(doc?'3':'2')+'个工具调用，不分轮。DSH 按顺序串行执行，edit 完成后才会启动测试。'
      +'① edit 只替换最短唯一片段 ② '+shell+' 执行 '+this.command+(doc?' ③ skill 调用 dsh-focus-review':'')+'。收到整批回执再核对，失败按实际结果修正。'
  }
  private insertion=false
  private proof?:FieldProof
  matchedFields?:number
  instructions(source:string,request=''):string {
    this.proof=undefined
    if (/\.(md|txt)$/i.test(this.file)) {
      const draft=fieldEdit(source,request,this.file)
      if (!draft) return this.hint
      const {edit,...proof}=draft
      this.proof=proof
      return this.hint.replace('edit 只替换最短唯一片段',
        'edit 核对后用已定位的唯一替换参数 '+JSON.stringify(edit))
    }
    const n=this.insertion && mapFields(source)
    if(!n)return this.hint
    return this.hint.replace('edit 只替换最短唯一片段',
      'apply_patch 在函数开头补同键分支，逐一比较 '+n+' 个字段，保留原创建分支')
  }

  static create(plan:Inputs,step:Step,tools:Batch,agent:Agent,allowInsertion=false):OrderedCheck|undefined {
    const cwd=agent.session.header?.cwd
    if(!cwd || step.agent!==agent || !Array.isArray(step.declarations)
      || !('declares' in step) || typeof step.declares!=='function') return
    const local=(name:string,host='bound')=>{
      const item=step.declarations.find(t=>t.name===name)
      return !!item && item.host===host && !('isConcurrencySafe' in item && item.isConcurrencySafe!==undefined)
        && tools.get(name,agent)===item && (step.declares as (t:object)=>boolean)(item)
    }
    try {
      const shell=local('bash')?'bash':local('pwsh')?'pwsh':''
      if(!shell || !local('edit') || plan.route==='document' && !local('skill','independent'))return
      const check=new OrderedCheck(plan,step,cwd,shell)
      check.insertion=allowInsertion && plan.route==='edit' && local('apply_patch')
      return check
    } catch { return }
  }

  private valid(e:Event) {
    const a=e.agent
    return !!a && e.toolStep===this.step && this.step.agent===a && a.session.header?.cwd===this.cwd
      && !e.signal.aborted && !a.inbox.nextStep.length && !a.inbox.nextTurn.length
      && e.parent===undefined && e.host===undefined && typeof e.token==='symbol'
      && this.step.declarations.some(t=>t===e.definition && t.name===e.name && t.host==='bound'
        && !('isConcurrencySafe' in t && t.isConcurrencySafe!==undefined))
  }

  begin(e:Event):void {
    if (this.state==='off') return
    const prior=this.state
    this.state='off'
    const args=e.arguments
    if (!this.valid(e) || !args || typeof args!=='object' || 'host' in args) return
    if (prior==='ready' && (e.name==='edit'||e.name==='apply_patch')) {
      const {paths}=changes(e.name,args)
      if (paths.length===1 && relativePath(paths[0],this.cwd)===this.file) this.state='writing'
    } else if (prior==='written' && (e.name==='bash'||e.name==='pwsh') && 'command' in args
      && args.command===this.command && sameWorkspace(args,this.cwd)
      && Object.keys(args).every(k=>['command','description','workdir','timeoutMs'].includes(k))) this.state='testing'
    this.token=e.token
  }

  result(e:Event,ok:boolean,value?:unknown):boolean {
    if (this.state==='off') return false
    const prior=this.state
    this.state='off'
    if (!ok || !this.valid(e) || this.token!==e.token || !e.arguments || typeof e.arguments!=='object') return false
    if (prior==='writing' && editedBody(e.name,e.arguments,value,this.file,this.cwd)!==undefined) {
      this.state='written'
      if (this.proof && e.name==='edit') {
        const match=receiptMatch(this.proof,value)
        if (match!==undefined) this.matchedFields=match?this.proof.count:0
      }
      this.proof=undefined
    }
    // 仍由原校验器核对命令、范围、测试数、退出码与跳过项。
    return prior==='testing'
  }
}
