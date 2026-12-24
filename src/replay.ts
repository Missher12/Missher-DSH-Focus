/**
 * 只识别一种可穷举的纯键值分支。输入来自本轮编辑回执，不运行源码、不开文件。
 * 结果只说明相等/不等条件的结构，不证明外部状态、异常文案或运行时行为。
 */
export type Guard = {kind:'match'|'gap', fields:number}
type Field = {prop:string, arg:string}
const id = /^[A-Za-z_$][\w$]*$/
const token = /\s+|[A-Za-z_$][\w$]*|'[^'\r\n\\]*'|"[^"\r\n\\]*"|===|!==|&&|\|\||[.!(),{};:=]/gy

function scan(source:string):string[]|undefined {
  if (!source || source.length>8192 || /\b(?:return|throw)[^\S\r\n]*[\r\n\u2028\u2029]/u.test(source)) return
  token.lastIndex=0
  const values:string[]=[]
  while (token.lastIndex<source.length){
    const match=token.exec(source)
    if (!match || values.length>512) return
    if (match[0].trim()) values.push(match[0])
  }
  return values
}

export function replayGuard(source:string):Guard|undefined {
  const tokens=scan(source)
  if (!tokens) return
  let at=0
  const take=(s:string)=>{
    if (tokens[at]!==s) return false
    at++
    return true
  }
  const requireToken=(s:string)=>{ if (!take(s)) throw unknown }
  const unknown=Symbol()
  const variable=():string=>{
    const word=tokens[at++]
    if (!word || !id.test(word) || /^(?:Object|Error|__proto__|undefined|constructor)$/.test(word)) throw unknown
    return word
  }
  const constant=()=>{ if (!take('const') && !take('let')) throw unknown; return variable() }
  try {
    take('export')
    requireToken('function')
    const fn=variable()
    requireToken('(')
    const store=variable()
    requireToken(',')
    const key=variable()
    const fields:string[]=[]
    while (take(',')) fields.push(variable())
    const bound=new Set([fn,store,key,...fields])
    if (!fields.length || fields.length>6 || bound.size!==fields.length+3) return
    requireToken(')');requireToken('{')
    const lookup=(method:string)=>{
      requireToken(store);requireToken('.');requireToken(method);requireToken('(');requireToken(key);requireToken(')')
    }
    const existing=()=>{
      const name=constant()
      if (bound.has(name)) throw unknown
      requireToken('=');lookup('get');take(';')
      return name
    }
    let saved:string
    const has=take('if')
    if (has){
      requireToken('(');lookup('has');requireToken(')');requireToken('{')
      saved=existing()
    } else {
      saved=existing()
      requireToken('if');requireToken('(');requireToken(saved)
      if (take('!==')) requireToken('undefined')
      requireToken(')');requireToken('{')
    }
    requireToken('if');requireToken('(')
    const operand=()=>{
      if (take(saved)){requireToken('.');return {prop:variable()} as const}
      return {arg:variable()} as const
    }
    const terms:Array<Field & {equal:boolean}>=[]
    let join:string|undefined
    do {
      let a,b,equal:boolean
      const neg=take('!')
      if (take('Object')){
        requireToken('.');requireToken('is');requireToken('(')
        a=operand();requireToken(',');b=operand();requireToken(')')
        equal=!neg
      } else {
        if (neg) return
        a=operand()
        equal=take('===')
        if (!equal) requireToken('!==')
        b=operand()
      }
      const prop=a.prop??b.prop, arg=a.arg??b.arg
      if (!prop || !arg || terms.length>=6) return
      terms.push({prop,arg,equal})
      if (take(')')) break
      const op=tokens[at++]
      if ((op!=='&&' && op!=='||') || (join && op!==join)) return
      join=op
    } while (at<tokens.length)
    const branch=():boolean=>{
      const braced=take('{')
      const returns=take('return')
      if (returns) requireToken(saved)
      else {
        requireToken('throw');take('new');requireToken('Error');requireToken('(')
        if (!/^['"]/.test(tokens[at++]??'')) throw unknown
        requireToken(')')
      }
      take(';')
      if (braced) requireToken('}')
      return returns
    }
    const onTrue=branch()
    take('else')
    if (branch()===onTrue) return
    requireToken('}')
    const created=constant()
    if (bound.has(created) || (!has && created===saved)) return
    requireToken('=');requireToken('{')
    const bindings=new Map<string,string>()
    do {
      const prop=variable(), arg=take(':')?variable():prop
      if (!fields.includes(arg) || bindings.has(prop)) return
      bindings.set(prop,arg)
    } while (take(',') && tokens[at]!=='}')
    requireToken('}');take(';')
    requireToken(store);requireToken('.');requireToken('set');requireToken('(');requireToken(key);requireToken(',')
    requireToken(created);requireToken(')');take(';')
    requireToken('return');requireToken(created);take(';');requireToken('}');take(';')
    if (at!==tokens.length || bindings.size!==fields.length || new Set(bindings.values()).size!==fields.length) return
    // 每一位代表一个实参与原对象字段是否相等。最多六个实参、64 种组合。
    if (terms.some(t=>bindings.get(t.prop)!==t.arg)) return
    const all=(1<<fields.length)-1
    for (let mask=0;mask<=all;mask++){
      const comparisons=terms.map(t=>Boolean(mask & (1<<fields.indexOf(t.arg)))===t.equal)
      const condition=join==='||'?comparisons.some(Boolean):comparisons.every(Boolean)
      if ((condition===onTrue)!==(mask===all)) return {kind:'gap',fields:fields.length}
    }
    return {kind:'match',fields:fields.length}
  } catch (e) {
    if (e!==unknown) throw e
    return
  }
}

// 只在单个函数按入参原样构造对象、写入同一个键并返回时给出结构建议。
// 只返回字段数量，不把文件里的标识符或任意文本拼入控制提示。
export function mapFields(source:string):number|undefined {
  const words=scan(source)
  if (!words) return
  let i=0
  const eat=(s:string)=>{ if(words[i]!==s)return false; i++; return true }
  const variable=()=>{
    const v=words[i++]
    return v && id.test(v) && !/^(?:__proto__|constructor|undefined|Error|Object|this|return|function|const|let|var|new)$/.test(v) ? v : undefined
  }
  eat('export')
  if(!eat('function'))return
  const fn=variable()
  if(!fn || !eat('('))return
  const store=variable()
  if(!store || !eat(',')) return
  const key=variable()
  if(!key) return
  const fields:string[]=[]
  while(eat(',')){
    const field=variable()
    if(!field || fields.length>=6)return
    fields.push(field)
  }
  if(!fields.length || !eat(')') || !eat('{') || !eat('const'))return
  const row=variable()
  if(!row || new Set([fn,store,key,row,...fields]).size!==fields.length+4 || !eat('=') || !eat('{'))return
  for(const [k,field] of fields.entries()) if((k>0 && !eat(',')) || !eat(field))return
  if(!eat('}'))return
  eat(';')
  if(!eat(store)||!eat('.')||!eat('set')||!eat('(')||!eat(key)||!eat(',')||!eat(row)||!eat(')'))return
  eat(';')
  if(!eat('return')||!eat(row))return
  eat(';')
  if(!eat('}'))return
  eat(';')
  if(i===words.length)return fields.length
}
