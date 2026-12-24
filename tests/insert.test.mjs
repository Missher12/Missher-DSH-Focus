import test from 'node:test'
import assert from 'node:assert/strict'
import {mapFields} from '../src/replay.ts'
const code='export function book(rows, ref, name, count) { const entry = {name,count}; rows.set(ref,entry); return entry; }'
test('识别单函数入库分支，只返回字段数，兼容换行和分号',()=>{
 assert.equal(mapFields(code),2)
 assert.equal(mapFields(code.replaceAll(';','\r\n').replace('export ','')),2)
 assert.equal(mapFields(code.replaceAll('name,','')),1)
 assert.equal(mapFields(code.replaceAll('count','count,total')),3)
})
test('遇到外部操作、字段变换、已有条件判断和不安全名称时不提插入建议',()=>{
 for(const x of [code.replace('const','if (ref) return name; const'),code.replace('name,count','name,other'),code.replace('.set(ref','.set(name'),code.replace('return entry','return count'),code+'extra()',code.replaceAll('name','__proto__'),code.replace('name,count','name,name'),code.replace('name,count','count,name'),code.replace('const','// ignore\nconst'),code.replace('const','constx'),code.replace('const','call(); const'),code.replace('return entry','return\nentry'),code.repeat(100)])assert.equal(mapFields(x),undefined)
})
import {TurnReview} from '../src/review.ts'
import {OrderedCheck} from '../src/ordered.ts'
test('受限于明确的 Map 契约与可用工具，提示不带原件内容',()=>{
 const prompt='修复重复提交。只改 booking.mjs。参数包含 Map，同键同参返回原记录，任一字段不同抛错。运行 node --test booking.test.mjs，简报结果。'
 const init=q=>{const t=new TurnReview(1);t.previewUser(q);return t}
 const t=init(prompt)
 assert.ok(t.replayInsert)
 for(const q of [prompt.replace('Map','数组'),prompt.replace('返回原记录','返回副本'),prompt.replace('抛错','追加'),prompt+'使用 edit。'])assert.equal(init(q).replayInsert,false)
 const agent={session:{header:{cwd:'/work'}}}
 const step={agent,declarations:['edit','bash','apply_patch'].map(name=>({name,host:'bound'})),declares:()=>true}
 const tools={get:name=>step.declarations.find(t=>t.name===name)}
 const make=()=>OrderedCheck.create(t.inputs,step,tools,agent,t.replayInsert)
 const hint=make().instructions(code)
 assert.match(hint,/apply_patch.*2 个字段/);assert.doesNotMatch(hint,/rows|name|count|entry/)
 assert.doesNotMatch(make().instructions(code+'more()'),/apply_patch/)
 step.declarations.pop()
 assert.doesNotMatch(make().instructions(code),/apply_patch/)
})
