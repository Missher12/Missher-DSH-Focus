import test from 'node:test'
import assert from 'node:assert/strict'
import {TurnReview} from '../src/review.ts'
import {renderProgress} from '../src/index.ts'
import {bundledSkills} from '../src/skills.ts'
const q='修复自动补全的结果乱序。每个实例只能用最新请求的结果更新界面，包括输入相同。保留返回值和错误行为，不改测试。运行 node --test lookup.test.mjs，简报结果。'
const doc='更新 faq.md 时间，交付前运行 node --test faq.test.mjs，并调用 dsh-focus-review 技能核对结果。'
const plan=text=>{const t=new TurnReview(1);t.previewUser(text);return t.inputs}
const user=text=>{const t=new TurnReview(1);t.user(text);return t}
const hint=(t,msg=[],state,issue='')=>renderProgress({deriveMessages:()=>msg},[],state,t,issue)
const reported={kind:'foreground',exitCode:0,stdout:{text:'ℹ tests 2\nℹ suites 0\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 1.34\n'},stderr:{text:''}}
const edit=(t,file,after,actual=file)=>{
 t.assistant('')
 t.observe('edit',{file_path:file,old_string:'old',new_string:after},'pass',{before:'old',after,path:'/repo/'+actual},'e','ok',undefined,'/repo')
}
const run=(t,file='lookup',result=reported,extras={},name='bash')=>{
 t.assistant('')
 t.observe(name,{command:'node --test '+file+'.test.mjs',...extras},'pass',result,'t','ok',undefined,'/repo')
}
const source='export function create(fetchData, render) { let serial=0; return async function fetchResult(input) { const current = ++serial; const data=await fetchData(input); if (current === serial) render(data); return data } }'
test('异步请求只准备用户点名的测试，不追踪文件引用，不猜实现路径',()=>{
 assert.deepEqual(plan(q)?.files,['lookup.test.mjs'])
 assert.equal(plan(q)?.route,'async')
 for(const text of [q.replace('结果乱序','配色问题').replace('只能用最新请求的结果','需要'),q.replace('运行','先运行'),q.replace('lookup','../lookup'),q.replace('lookup','secrets'),q.replace('不改测试','只改测试'),q.replace('lookup','lookup.test'),q+'使用 Git 检查',q+'不要提前读取',q+'仅看进度',q+'多文件重构',q+'另查 extra.txt',q+'等我确认',q+'只用终端',q+'并需要数据库迁移',q+'按顺序执行',q+'不要改代码'])assert.equal(plan(text),undefined,text)
})
test('只对真实单文件回执和匹配的完成报告提示复用，保留额外检查、改口和失败',()=>{
 const t=user(q)
 edit(t,'lookup.mjs',source)
 assert.match(hint(t),/指定测试/)
 assert.doesNotMatch(hint(t),/报告全过/)
 run(t);const note=hint(t)
 assert.match(note,/报告全过.*2 项.*静态.*实例.*三遍/)
 assert.match(hint(t,[],undefined,'失败'),/^失败$/)
 assert.doesNotMatch(note,/lookup|serial|current|fetchData/)
 t.assistant('');assert.equal(hint(t),'')
 const u=user(q);edit(u,'lookup.mjs',source);u.user('改写说明');run(u);assert.doesNotMatch(hint(u),/静态/)
 const a=user(q+'额外实测每条边界');edit(a,'lookup.mjs',source);run(a);assert.doesNotMatch(hint(a),/免重|直接交付/)
 for(const [file,extra,result] of [['other.mjs',{},reported],['lookup.mjs',{host:'other'},reported],['lookup.mjs',{workdir:'/else'},reported],['lookup.mjs',{}, {...reported,exitCode:1}],['lookup.mjs',{}, {...reported,stdout:{...reported.stdout,truncated:true}}]]){
  const v=user(q);edit(v,'lookup.mjs',source,file);run(v,'lookup',result,extra)
  assert.doesNotMatch(hint(v),/报告全过|静态/)
 }
})
test('相同词比较、错位自增、跨实例共享、额外副作用和吞错都不能拿到肯定结论',()=>{
 for(const s of [source.replace('current === serial','input === input'),source.replace('++serial','serial++'),source.replace('let serial=0;','').replace('export','let serial=0; export'),source.replace('render(data)','; render(data)'),source.replace('await fetchData(input)','await fetchData(input).catch(()=>null)'),source.replace('return data','return\ndata'),source.replace('return data','report(data); return data'),source.replace('serial=0','serial=current'),source.replaceAll('serial','current')]){
  const t=user(q);edit(t,'lookup.mjs',s);run(t);assert.doesNotMatch(hint(t),/静态核对.*实例/,s)
 }
})
const review=bundledSkills.find(s=>s.name==='dsh-focus-review')
const text='<skill_content name="dsh-focus-review">\n'+review.content+'</skill_content>'
function skill(t){
 const args={name:review.name}
 t.assistant(''); t.observe('skill',args,'pass',{...args,content:review.content},'skill1',text)
 return [{role:'assistant',content:[{type:'tool-call',id:'skill1',name:'skill',arguments:JSON.stringify(args)}]},{role:'tool',toolCallId:'skill1',content:[{type:'text',text}]}]
}
test('文稿提前调用过复核技能时按仍可见的本版正文继续，改后核对实际差异',()=>{
 const t=user(doc);const messages=skill(t);const state={active:true}
 assert.match(hint(t,messages,state),/已调用.*复核.*免重复/)
 edit(t,'faq.md','new');state.changed=true
 assert.match(hint(t,messages,state),/已调用.*指定测试/)
 run(t,'faq');const done=hint(t,messages,state)
 assert.match(done,/已调用.*报告全过.*三遍.*排版/)
 assert.doesNotMatch(done,/再调用|先按用户要求/)
 for(const msgs of [[],[messages[1]],[messages[0],{...messages[1],isError:true}],[messages[0],{...messages[1],content:[{type:'text',text:'摘要'}]}],[{...messages[0],content:[]},messages[1]]]){
   assert.doesNotMatch(hint(t,msgs,state),/已调用|免重复/)
 }
 assert.doesNotMatch(hint(t,messages,{active:true,userFollowup:true}),/已调用/)
 t.user('暂停');assert.equal(hint(t,messages,state),'')
})
test('未调用技能的文稿仍提示调用，失效、用户指定重复及改口优先',()=>{
 const t=user(doc);edit(t,'faq.md','new')
 assert.match(hint(t),/指定测试.*调用.*复核/)
 run(t,'faq');assert.doesNotMatch(hint(t),/已调用|免重复|直接交付/)
 const u=user(doc+'编辑前后各调用一次。');const visible=skill(u)
 assert.doesNotMatch(hint(u,visible,{active:true}),/免重复|已调用/)
 const v=user(doc);const messages=skill(v);v.user('重来，重新调用技能。')
 assert.doesNotMatch(hint(v,messages,{active:true}),/已调用/)
})
test('编辑同批测、跳项、报告失效与后续再编辑都不能沿用上次通过数',()=>{
 for(const alter of [
   t=>t.observe('bash',{command:'node --test lookup.test.mjs'},'pass',reported,'t','ok',undefined,'/repo'),
   t=>run(t,'lookup',{...reported,stdout:{text:reported.stdout.text.replace('skipped 0','skipped 1')}}),
   t=>{run(t);edit(t,'lookup.mjs','new')},
   t=>{t.assistant('');t.observe('bash',{command:'node --test lookup.test.mjs'},'pass',reported,'t','ok',undefined,'/else')},
   t=>{run(t); t.observe('bash',{command:'false'},'fail')},
 ]){
   const t=user(q);edit(t,'lookup.mjs',source);alter(t);assert.doesNotMatch(hint(t),/报告全过/)
 }
})
test('异步核对要求合法语句边界，不能把变量名片段或注释视为已验证',()=>{
 for(const s of [source.replace('0; return','0 return'),source.replace('serial; const data','serial const data'),source.replace('render(data); return','render(data) return'),source.replace('return data','return /* false */ data')]){
  const t=user(q);edit(t,'lookup.mjs',s);run(t)
  assert.doesNotMatch(hint(t),/静态核对见/,s)
 }
})
test('文稿明确次数、阶段、附加顺序时退出单次复用',()=>{
 for (const suffix of ['每步都要调技能','技能用两遍。','至少用 2 次。','共三次。','再读一遍技能。','各阶段都要用这个技能','修改前后均需执行。','调用第二项完成核查。','改完另跑一组测试。']){
   assert.equal(plan(doc+suffix),undefined,suffix)
 }
 for(const prefix of ['分三次复核，','两遍调用，','每个阶段用技能，','各调一次，']){
   assert.equal(plan(doc.replace('时间，','时间，'+prefix)),undefined,prefix)
 }
})
test('指定复核在测试后单独返回，继续按本轮差异核对一次，其他操作打断即失效',()=>{
 const t=user(doc)
 edit(t,'faq.md','new')
 run(t,'faq')
 assert.doesNotMatch(hint(t),/已调用/)
 const messages=skill(t)
 assert.match(hint(t,messages),/已调用.*报告全过.*1 行.*三遍.*排版.*Git/)
 assert.doesNotMatch(hint(t,[]),/已调用|报告全过/)
 t.assistant('');assert.equal(hint(t,messages),'')
 for(const tool of ['read','bash','write','other']){
   const u=user(doc);edit(u,'faq.md','new');run(u,'faq')
   u.assistant('');u.observe(tool,{},'pass',{})
   const later=skill(u);assert.doesNotMatch(hint(u,later),/报告全过|免重复/)
 }
 const u=user(doc);edit(u,'faq.md','new');run(u,'faq')
 u.assistant('');u.observe('skill',{name:review.name},'fail',undefined)
 assert.doesNotMatch(hint(u,messages),/报告全过|免重复/)
})
test('改前改后行数不等或经历多次编辑时，不能将最后一步行数当成全部变更',()=>{
 for (const multi of [true,false]){
  const t=user(doc)
  if(multi)edit(t,'faq.md','other')
  edit(t,'faq.md',multi?'new':'new\nnew')
  run(t,'faq');const messages=skill(t)
  assert.match(hint(t,messages),/已调用.*报告全过/)
  assert.doesNotMatch(hint(t,messages),/\d+ 行/)
 }
})
test('搜索按当前回执提前核对结构，不引导额外探索，也不冒充已跑指定测试',()=>{
 const t=user(q)
 edit(t,'lookup.mjs',source)
 assert.match(hint(t),/静态.*实例.*指定测试.*Git/)
 assert.doesNotMatch(hint(t),/全过|通过|已验/)
 run(t)
 assert.match(hint(t),/报告全过.*静态.*三遍.*Git/)
 const other=user(q);edit(other,'lookup.mjs',source.replace('++serial','serial++'))
 assert.doesNotMatch(hint(other),/静态|免查|全过/)
 const diff=user(q+'查看 Git 差异。')
 edit(diff,'lookup.mjs',source)
 assert.doesNotMatch(hint(diff),/免查|无需查/)
})

test('只有编辑和测试按序、原件指纹相符、复核技能正文可见才可给出文稿比对摘要',()=>{
 for(const matched of [undefined,0,2]) {
  const t=user(doc)
  edit(t,'faq.md','new')
  t.follow.afterEdit(matched)
  run(t,'faq')
  assert.doesNotMatch(hint(t),/全文比对|差异不一致/)
  const m=skill(t)
  const s=hint(t,m)
  if (matched===2) assert.match(s,/已调用.*报告全过.*全文比对.*2 个.*三遍.*免重读/)
  else if (matched===0) assert.match(s,/差异不一致.*误改.*再验/)
  else assert.doesNotMatch(s,/全文比对|差异不一致/)
  assert.doesNotMatch(hint(t,[]),/全文比对|差异不一致/)
  t.user('暂停并重新确认')
  assert.doesNotMatch(hint(t,m),/全文比对|差异不一致/)
 }
})
