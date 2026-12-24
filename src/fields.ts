import { createHash } from 'node:crypto'

// 这只是交给模型检查的候选。不代写，不从测试或文件正文提取指令。
export type FieldProof = { count:number, original:string, expected:string }
const stamp=(value:string)=>createHash('sha256').update(value,'utf16le').digest('hex')
const mail=/^[a-z0-9_.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i
const plain=/^[\p{L}\p{N} .@+_():：–—~～-]{1,80}$/u
const key=(name:string)=>/^(?:邮箱|电子邮箱|邮件地址|电子邮件地址|电子邮件)$/.test(name)?'邮箱':name
const qualifier=/^(?:人工|在线|客服|对外)/
const replaceClause=/^(?:把|将)?([\p{Script=Han}]{2,12})(?:改成|换成|换为|改为|替换为)(?:「([^」]+)」|“([^”]+)”|\s*([a-zA-Z0-9_.+@-]+))$/u
const pair=/^([\p{Script=Han}]{2,14})([ \t]*(?:为|：|:)[ \t]*)([^。\t]+?)(。?)$/u

export function fieldEdit(source:string,request:string,file:string) {
  if (!source || source.length>8192 || request.length>900 || /[\r\u2028\u2029\u0000\x60]|~~~|<!--/.test(source)) return
  const prefix=/^(?:请)?(?:更新|编辑|修改)\s*([\w-]+\.(?:md|txt))(?:\s*[\p{Script=Han}]{0,8}(?:信息|资料|说明|文案))?[。，,\s]+/iu.exec(request)
  if (!prefix || prefix[1]!==file) return
  // inputPlan、eligible 已限制单文件、指定测试和指定技能。仅支持单义的标签赋值。
  const end=request.indexOf('交付前运行 node --test ')
  if (end<=prefix[0].length) return
  const parts=request.slice(prefix[0].length,end).split(/[。，,]/).map(p=>p.trim()).filter(Boolean)
  const values=new Map<string,string>()
  let limit=0,retain=false
  for (const part of parts) {
    if (!retain && /^保留[\p{Script=Han}]{1,30}$/u.test(part)) { retain=true; continue }
    const bound=/^(?:只|仅)改这([一二两三四1234])个值$/.exec(part)
    if (bound && !limit) { limit='一二三四'.indexOf(bound[1].replace('两','二'))+1 || Number(bound[1]); continue }
    const m=replaceClause.exec(part)
    if (!m || retain || limit) return
    const name=key(m[1]),next=m[2]??m[3]??m[4]
    if (!plain.test(next) || next!==next.trim() || values.has(name) || values.size>=4
        || (name==='邮箱'?!mail.test(next):!m[2]&&!m[3])) return
    values.set(name,next)
  }
  if (!values.size || limit && limit!==values.size) return
  const lines=source.split('\n'),updated=lines.slice()
  const found=new Set<string>()
  let first=-1,last=-1
  for (let i=0;i<lines.length;i++) {
    const m=pair.exec(lines[i].trim())
    if (!m) continue
    const label=key(m[1])
    const name=values.has(label)?label:label.replace(qualifier,'')
    const value=values.get(name)
    if (!value) continue
    if (found.has(name) || lines[i]!==lines[i].trim() || m[3]===value || m[3]!==m[3].trim()
        || !plain.test(m[3]) || name==='邮箱' && !mail.test(m[3])) return
    found.add(name)
    if (first<0)first=i
    last=i
    updated[i]=m[1]+m[2]+value+m[4]
  }
  if (found.size!==values.size || last-first+1!==found.size) return
  const old_string=lines.slice(first,last+1).join('\n')
  const new_string=updated.slice(first,last+1).join('\n')
  if (old_string.length+new_string.length>300 || source.indexOf(old_string)!==source.lastIndexOf(old_string)) return
  return {edit:{old_string,new_string},count:found.size,original:stamp(source),expected:stamp(updated.join('\n'))}
}

// 原生 read 返回行文本，不能区分末尾换行。用 edit 回执判断真实换行，不能把换行变化当作一致。
export function receiptMatch(proof:FieldProof,value:unknown):boolean|undefined {
  if (!value || typeof value!=='object' || !('before' in value) || !('after' in value))return
  const {before,after}=value
  if (typeof before!=='string'||typeof after!=='string'||before.length>8192||after.length>8192)return
  const eol=before.includes('\r\n')?'\r\n':'\n'
  const orig=before.split(eol).join('\n'),actual=after.split(eol).join('\n')
  if (orig.includes('\r') || eol==='\r\n' && before.replaceAll(eol,'').includes('\n'))return

  const consistent=eol!=='\r\n'||!after.replaceAll(eol,'').includes('\n')
  if (stamp(orig)===proof.original)return consistent && stamp(actual)===proof.expected
  if (orig.endsWith('\n') && stamp(orig.slice(0,-1))===proof.original) {
    return consistent && actual.endsWith('\n') && stamp(actual.slice(0,-1))===proof.expected
  }
}
