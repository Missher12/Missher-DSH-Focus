import test from 'node:test'
import assert from 'node:assert/strict'
import { TurnReview } from '../src/review.ts'

const task='汇总资料并写入清单文件。'
const path='C:\\项目\\清单.json'
const json='{"title":"示例","notes":"'+ '短句'.repeat(45) +'"}'
const input={file_path:'清单.json'}
const rev=(text=task)=>{const r=new TurnReview(1);r.user(text);return r}
function pair(name,args,text='ok'){
 return [{role:'assistant',content:[{type:'tool-call',name,id:'1',arguments:JSON.stringify(args)}]},
 {role:'tool',toolCallId:'1',isError:false,content:[{type:'text',text}]}]
}
function readback(text=json,file=path){
 const lines=text.split('\n').map((text,i)=>({number:i+1,text}))
 return {value:{path:file,lines,totalLines:lines.length,offset:1},content:[{type:'text',text:'<path>'+file+'</path>\n<type>file</type>\n<content>\n'+lines.map(e=>e.number+': '+e.text).join('\n')+'\n\n(End of file - total '+lines.length+' lines)\n</content>'}]}
}
const session=messages=>({deriveMessages:()=>messages})
function setup(text=json,request=task,after=text){
 const r=rev(request),args={...input,content:text}
 r.observe('write',args,'pass',{operation:'create',path,after},'1')
 return {r,msg:pair('write',args)}
}
test('完整回读逐行匹配本轮有效写入，保留业务复核，不回显私密内容',()=>{
 const {r,msg}=setup(json+'\r\n')
 const note=r.reads.summarize(session(msg),readback())
 assert.match(note,/JSON.*一致/)
 assert.doesNotMatch(note,/示例|项目|已通过|验收完成/)
 for(const text of [json.replace('示例','另一份'),json+' ',json+'\n',json.toUpperCase()])assert.equal(r.reads.summarize(session(msg),readback(text)),undefined)
 assert.equal(r.reads.summarize(session(msg),readback(json,'D:\\清单.json')),undefined)
})
test('无回执、压缩、错误、参数变化或其他插件修改了回读时，交还原文',()=>{
 const {r,msg}=setup()
 for(const rows of [[],msg.slice(1),msg.slice(0,1),[msg[0],{...msg[1],isError:true}],pair('write',{...input,content:'{}'}),pair('edit',input)])assert.equal(r.reads.summarize(session(rows),readback()),undefined)
 for(const mutate of [v=>v.content[0].text+='额外说明',v=>v.value.offset=2,v=>v.value.totalLines=8,v=>v.value.lines[0].number=8,v=>v.content.push({type:'text',text:'说明'}),v=>v.value.lines[0].text='{}']){
  const v=readback();mutate(v);assert.equal(r.reads.summarize(session(msg),v),undefined)
 }
 for(const v of [setup('{'),setup(json,task,'{}'),setup(json,'帮我开发网站'),setup(json,task+'完整显示原文')])assert.equal(v.r.reads.summarize(session(v.msg),readback()),undefined)
})
test('重复读取须有原始工具调用和完整可见正文，短回执不能顶替原文',()=>{
 const r=rev(),read=readback('资料'.repeat(300),'a.txt'),msg=pair('read',{file_path:'a.txt'},read.content[0].text)
 const args={file_path:'a.txt'}
 r.observe('read',args,'pass',read.value,'1')
 assert.match(r.reads.summarize(session(msg),read),/相同/)
 assert.equal(r.reads.summarize(session(msg),readback('新资料'.repeat(300),'a.txt')),undefined)
 assert.equal(r.reads.summarize(session(pair('read',args,'与前文相同')),read),undefined)
 const truncated=readback('资料'.repeat(200)+'... (line truncated to 400 chars)','a.txt')
 assert.equal(r.reads.summarize(session(pair('read',args,truncated.content[0].text)),truncated),undefined)
 r.user('整理新的资料')
 assert.equal(r.reads.summarize(session(msg),read),undefined)
})
test('跨工具、改口、失败、停止都不能用旧写入代替当前内容',()=>{
 for(const name of ['bash','edit','apply_patch','pwsh','未知工具']){
  const {r,msg}=setup()
  r.observe(name,{},'pass')
  assert.equal(r.reads.summarize(session(msg),readback()),undefined)
 }
 for(const fail of ['fail','skip']){
  const {r,msg}=setup()
  r.observe('read',input,fail)
  assert.equal(r.reads.summarize(session(msg),readback()),undefined)
 }
 for(const next of ['停','汇总其他资料']){
  const {r,msg}=setup()
  r.previewUser(next)
  assert.equal(r.reads.summarize(session(msg),readback()),undefined)
 }
})
test('原文变化后恢复，也要显示与最近一次的差异',()=>{
 const r=rev(), a=readback('甲'), b=readback('乙')
 const messages=pair('read',input,a.content[0].text)
 r.observe('read',input,'pass',a.value,'1',a.content[0].text)
 assert.equal(r.reads.summarize(session(messages),b),undefined)
 const next=pair('read',input,b.content[0].text)
 next[0].content[0].id=next[1].toolCallId='2'
 r.observe('read',input,'pass',b.value,'2',b.content[0].text)
 assert.equal(r.reads.summarize(session([...messages,...next]),a),undefined)
})
