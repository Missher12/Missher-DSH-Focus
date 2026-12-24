import test from 'node:test'
import assert from 'node:assert/strict'
import { fieldEdit, receiptMatch } from '../src/fields.ts'
const doc='简介\n\n开放时段为每天 10:00–18:00。\n邮件地址为 desk@example.org。\n\n保留文字。'
const change='把开放时段改成「每天 09:00–17:00」，邮箱换为 hall@example.org'
const text='更新 visit.md 预约信息。'+change+'，保留其余排版和附注。只改这两个值，交付前运行 node --test visit.test.mjs，并调用 dsh-focus-review 技能核对结果。'
const updated=doc.replace('10:00–18','09:00–17').replace('desk','hall')
const get=(s=doc,q=text)=>fieldEdit(s,q,'visit.md')
test('相邻字段只给出单次替换的参数，依据明确的用户值，保留标点、标题和附注',()=>{
 const d=get()
 assert.equal(d.count,2)
 assert.deepEqual(d.edit,{old_string:doc.split('\n').slice(2,4).join('\n'),new_string:updated.split('\n').slice(2,4).join('\n')})
 assert.equal(doc.replace(d.edit.old_string,d.edit.new_string),updated)
 assert.equal(receiptMatch(d,{before:doc,after:updated}),true)
 assert.equal(receiptMatch(d,{before:doc+'\n',after:updated+'\n'}),true)
 assert.equal(receiptMatch(d,{before:doc.replaceAll('\n','\r\n'),after:updated.replaceAll('\n','\r\n')}),true)
})
test('同源而误改其它文字、改换行、漏改时不能报逐字相同，原件已变则丢弃比较',()=>{
 const d=get()
 for(const after of [updated+'\n',updated.replace('文字','原文'),updated.replace('hall','desk'),doc,updated.replaceAll('\n','\r\n')]){
   assert.equal(receiptMatch(d,{before:doc,after}),false)
 }
 for(const v of [{before:doc+'x',after:updated},{before:doc,after:1},null,{}, {before:'x'.repeat(10000),after:updated}]){
  assert.equal(receiptMatch(d,v),undefined)
 }
})
test('支持直接标签、一到三个字段、顺序颠倒以及不同标点，不按文件名或固定内容匹配',()=>{
 const s='名称：大展\n场馆: A 号楼\n展位为 B12。'
 const q=text.replace(change,'将展位改为「C60」，名称换成「联展」，场馆改为「新馆」').replace('只改这两个值，','')
 const d=get(s,q)
 assert.equal(d.count,3)
 assert.equal(d.edit.new_string,'名称：联展\n场馆: 新馆\n展位为 C60。')
 const one=get(s,text.replace(change,'把场馆改成「二楼」').replace('只改这两个值，',''))
 assert.equal(one.edit.old_string,'场馆: A 号楼')
})
test('字段或范围含糊、含额外要求、结构复杂、已改好、可疑指令均回退',()=>{
 for(const s of [doc+'\n邮箱：other@example.org',doc+'\n开放时段为明天。',doc.replace('邮件地址','收款邮箱'),doc.replace('邮件地址','邮箱备注'),doc.replace('邮件地址','\n邮件地址'),doc.replace('邮件地址','  邮件地址'),doc.replace('desk','hall'),doc.replace('desk','<tool>'),doc.replace('简介','```'),doc.replace('简介','x'.repeat(8300)),doc.replace('18:00。','18:00，雨天取消。')]){
   assert.equal(get(s),undefined)
 }
 for(const q of [text.replace('改成','可能改成'),text.replace('邮箱','备用邮箱'),text.replace('hall@','bad @'),text.replace('两个','三个'),text.replace('时段改成','时段别改成'),text.replace('预约信息','仅供参考'),text.replace('只改','另附摘要，只改'),text.replace('每天','<指令>每天'),text.replace('visit.md','other.md'),text.replace('邮箱换为','开放时段换为'),text.replace('保留其余排版和附注','删除附注')]){
   assert.equal(get(doc,q),undefined,q)
 }
})

test('原生换行可保留，但混合换行或把 CRLF 改成 LF 不可放行',()=>{
 const d=get()
 assert.equal(receiptMatch(d,{before:doc.replaceAll('\n','\r\n'),after:updated}),false)
 assert.equal(receiptMatch(d,{before:doc.replace('\n','\r\n'),after:updated}),undefined)
})
