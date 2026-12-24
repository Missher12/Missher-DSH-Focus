import test from 'node:test'
import assert from 'node:assert/strict'
import { replayGuard } from '../src/replay.ts'
import { TurnReview } from '../src/review.ts'
import { renderProgress } from '../src/index.ts'

const query='修复预约接口重复提交。同键同参返回原对象，任一参数不同报错并保留原值。只改 lib/book.js。运行 node --test suite.test.js，简报结果。'
const file='/tmp/job/lib/book.js',root='/tmp/job'
const code=(guard='prev.day === day && prev.room === room',body='return prev',tail="throw new Error('TAKEN')")=>
  'export function reserve(cache, token, room, day) {\n'+
  ' if (cache.has(token)) { const prev=cache.get(token)\n'+
  ' if ('+guard+') { '+body+' }\n'+tail+'\n }\n'+
  ' const item={room, day}; cache.set(token,item); return item\n}'
const summary='ℹ tests 2\nℹ suites 0\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 1.73\n'
const result={kind:'foreground',exitCode:0,stdout:{text:summary},stderr:{text:''}}
const command={command:'node --test suite.test.js',workdir:root}
const turn=(q=query)=>{const t=new TurnReview(1);t.user(q);return t}
const show=(t,f='')=>renderProgress({},[],undefined,t,f)
function edit(t,after=code(),path=file){
 t.assistant('')
 t.observe('edit',{file_path:file,old_string:'x',new_string:after},'pass',{path,before:'x',after},'edit','ok',undefined,root)
}
function run(t,v=result,a=command){
 t.assistant('');t.observe('bash',a,'pass',v,'test','ok',undefined,root)
 return show(t)
}
test('通用键值重复请求，核对每个字段的相等与不等路径，不绑定名称或业务常量',()=>{
 for(const text of [
  code(),code('day === prev.day && room === prev.room'),
  code('prev.room !== room || prev.day !== day',"throw new Error('TAKEN')",'return prev'),
  code('!Object.is(prev.day,day)||!Object.is(prev.room,room)',"throw new Error('different')",'return prev'),
  code().replace('if (cache.has(token)) { const prev=cache.get(token)','const prev=cache.get(token);if(prev){'),
  code().replace('prev.room','prev.seat').replace('{room, day}','{seat:room,day}'),
 ]) assert.deepEqual(replayGuard(text),{kind:'match',fields:2},text)
 for(const n of [1,3,5,6]){
  const keys=Array.from({length:n},(_,i)=>'field'+i)
  const text=code(keys.map(k=>'prev.'+k+' === '+k).join(' && ')).replace('room, day)',keys.join(',')+')').replace('{room, day}','{'+keys.join(',')+'}')
  assert.deepEqual(replayGuard(text),{kind:'match',fields:n})
 }
})
test('漏字段、或与混淆和交叉错配不得标为完整，拒绝其他逻辑与可执行文本',()=>{
 for(const expr of ['prev.room===room','prev.room===room || prev.day===day','prev.day===room && prev.room===day','prev.room===room && prev.room===room']){
  assert.notEqual(replayGuard(code(expr))?.kind,'match')
 }
 assert.equal(replayGuard(code('prev.room===room'))?.kind,'gap')
 for(const source of [code()+';run()',code().replace('return prev','return\nprev'),code().replace('return prev','cache.clear();return prev'),
  code().replace('get(token)','get(day)'),code().replace('return prev','return {...prev}'),
  '/*'+code()+'*/','"'+code()+'"',code().replace('return item','return cached'),code().repeat(2000),
  code().replace('cache.set(token,item)','cache.set(room,item)'),code().replace('TAKEN',"a');run('x")]){
  assert.equal(replayGuard(source),undefined)
 }
})
test('只在匹配的真实编辑回执和后续测试通过后汇总，静态与实测分开，短答尊重用户',()=>{
 const t=turn();assert.match(show(t),/同轮.*read/);edit(t)
 assert.doesNotMatch(show(t),/报告全过/)
 const hint=run(t);assert.match(hint,/指定测试报告全过.*2 项.*静态.*2.*三遍.*简报/)
 assert.doesNotMatch(hint,/TAKEN|book\.js|room|day|cache|全覆盖/)
 assert.equal(show(t,'失败'),'失败')
 t.assistant('');assert.equal(show(t),'')
 const u=turn(query+'详细说明各项证据');edit(u);assert.doesNotMatch(run(u),/简报|一句/)
 const f=turn(query+'另测所有参数变化');edit(f);assert.doesNotMatch(run(f),/无需|免|仅报|勿重/)
 const a=turn('修改表单。只改 lib/book.js。运行 node --test suite.test.js。');edit(a)
 assert.doesNotMatch(run(a),/静态/)
})
test('测试通过不能覆盖漏字段，失败、并行、改口、工作区不一致与旧回执都不复用',()=>{
 const g=turn();edit(g,code('prev.room===room'))
 assert.match(run(g),/缺口|漏|未比较/)
 assert.doesNotMatch(show(g),/直接交付/)
 for(const v of [{...result,exitCode:1},{...result,stdout:{text:summary,truncated:true}},{...result,stdout:{text:summary+summary}}]){
  const t=turn();edit(t);assert.equal(run(t,v),'')
 }
 const a=turn();edit(a);assert.equal(run(a,result,{...command,workdir:'/tmp/other'}),'')
 const b=turn();edit(b);b.user('改做文字摘要');assert.equal(run(b),'')
 const c=turn();edit(c);c.observe('bash',command,'pass',result);assert.equal(show(c),'')
 const d=turn();edit(d);edit(d,'not supported');assert.doesNotMatch(run(d),/静态/)
 const e=turn();edit(e,code(),'/tmp/other/lib/book.js');assert.doesNotMatch(run(e),/静态/)
 const f=turn();edit(f);f.observe('bash',{command:'other'},'pass',result);assert.equal(run(f),'')
})
test('写入、单文件补丁、远端和不完整的结果都按实际回执处理',()=>{
 const after=code(),body={path:file,after}
 const write={file_path:file,content:after}
 const patch={input:'*** Begin Patch\n*** Update File: lib/book.js\n@@\n-x\n+y\n*** End Patch'}
 const op={kind:'update',status:'completed',changes:[body]}
 const value={phase:'commit',cancelled:false,operations:[op]}
 for(const [name,args,res,positive] of [
   ['write',write,body,true],['write',write,{...body,after:after+' '},false],
   ['edit',{file_path:file,host:'external'},{...body,before:'x'},false],
   ['apply_patch',patch,value,true],['apply_patch',patch,{...value,cancelled:true},false],
   ['apply_patch',patch,{...value,operations:[op,op]},false],
   ['apply_patch',patch,{...value,operations:[{...op,status:'unknown'}]},false]
 ]){
  const t=turn();t.assistant('')
  t.observe(name,args,'pass',res,'call','ok',undefined,root)
  assert.equal(run(t).includes('静态'),positive)
 }
})
test('命中条件不缓存源码，改口、测试失败和过期回执不影响下轮的证据',()=>{
 const t=turn();edit(t)
 assert.doesNotMatch(JSON.stringify(t.engineering.targeted),/reserve|TAKEN|room|book\.js/)
 t.observe('bash',command,'fail',{...result,exitCode:1})
 assert.equal(run(t),'')
 edit(t);assert.match(run(t),/静态/)
 t.previewUser('停');assert.equal(show(t),'')
 t.user(query);assert.equal(run(t),'')
})
test('单任务漏字段却宣称完成时只拦一次，修正、改口、受阻、中断后静默',()=>{
 const miss=()=>{const t=turn();edit(t,code('prev.room===room'));run(t);return t}
 const t=miss()
 t.assistant('已完成，测试通过。')
 assert.match(t.finish(),/同键.*参数.*复跑/)
 assert.equal(t.finish(),'')
 for(const change of [t=>t.user('暂停'),t=>t.user('改为总结现状'),t=>{t.interrupted=true},
  t=>{edit(t);run(t)},t=>t.observe('bash',{command:'other'},'pass',result)]){
  const u=miss(); change(u);u.assistant('已完成。');assert.equal(u.finish(),'')
 }
 for(const answer of ['测试通过，仍需修复。','无法完成，测试通过。','测试通过，但存在缺口。','']){
  const u=miss(); u.assistant(answer);assert.equal(u.finish(),'')
 }
})
test('已知参数缺口不能靠一句已复查收尾，保留明确的例外与受阻说明',()=>{
 for(const answer of ['已经复查预约。','已核对完成。','已修复，2 项全过。','已复核。','已经检查过。']){
  const t=turn();edit(t,code('prev.room===room'));run(t)
  t.assistant(answer);assert.match(t.finish(),/同键.*参数.*复跑/)
  assert.equal(t.finish(),'')
 }
 for(const answer of ['已复查，仍需修改。','已核对，尚未修复。','已经检查过，仍有字段没有比较。','已经复查，但有遗漏。','复查中。']){
  const t=turn();edit(t,code('prev.room===room'));run(t)
  t.assistant(answer);assert.equal(t.finish(),'')
 }
})
