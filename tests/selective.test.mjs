import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { catalog, loadedTopics } from '../src/engineering-rules.ts'
import { Engineering, selectRules } from '../src/engineering.ts'
import { TurnReview } from '../src/review.ts'
import { renderProgress } from '../src/index.ts'

const show=(turn,issue='')=>renderProgress({}, [], undefined, turn,issue)
const small='修改账单格式。只改 lib/export.js。使用 node --test test/export.test.js 检查并简报。'
const first='修复计算问题。先直接运行 node --test x.test.js，看到失败后只改 x.js 的实现，再复跑原测试。'
test('冷启动只加载索引，命中主题才读，反复预览或改口不会拉入其它正文',()=>{
 assert.deepEqual(loadedTopics(),[])
 const t=new TurnReview(1)
 for(const s of ['你好','整理资料，生成 out.json',small,'检查 README.md 的拼写错误']){
  t.previewUser(s);show(t)
 }
 assert.deepEqual(loadedTopics(),[])
 assert.ok(selectRules('修复搜索框的旧响应覆盖问题').some(r=>r.id==='14.01'))
 assert.deepEqual(loadedTopics(),[])
 t.user('修复搜索框的旧响应覆盖问题')
 assert.match(show(t),/最新/)
 assert.deepEqual(loadedTopics(),['14'])
 t.assistant('');t.observe('edit',{file_path:'index.js'},'pass')
 assert.match(show(t),/逆序/)
 t.user('整理项目清单资料');assert.doesNotMatch(show(t),/逆序|搜索框/)
 assert.deepEqual(loadedTopics(),['14'])
})
test('旧版 125 条名称、正文、权重、匹配式逐字相同，新增 20 条可独立调用',()=>{
 const body=JSON.stringify(catalog.slice(0,125).map(r=>[r.id,r.name,r.group,r.match.toString(),r.start,r.check,r.weight]))
 assert.equal(createHash('sha256').update(body).digest('hex'),'319cf70fbd3d13e37976471404414b1f895ee9be4cc6f6c651bbcbffa1a49906')
 assert.equal(catalog.length,145)
 for(const r of catalog.slice(125)){
  const t=new TurnReview(2)
  t.user('请在软件项目中实现'+r.name+'。')
  assert.ok(show(t).includes(r.start),r.name)
  t.assistant('');t.observe('edit',{file_path:'x.js'},'pass')
  assert.ok(show(t).includes(r.check),r.name)
 }
})
test('有单文件和指定用例则同轮读，用户指定先跑时顺序优先，首步不重复',()=>{
 const t=new TurnReview(1)
 t.previewUser(small);const n=show(t)
 assert.match(n,/同轮.*read/); assert.doesNotMatch(n,/export\.js|test\/|检查通过/)
 t.user(small);assert.equal(n,show(t))
 t.assistant('');assert.equal(show(t),'')
 t.user(first);assert.match(show(t),/第一步.*指定测试/)
 assert.doesNotMatch(show(t),/同轮/)
 assert.equal(show(t,'实际失败'),'实际失败')
 t.user('停');assert.equal(show(t),'')
 for(const suffix of ['先查目录','请检查 git diff','逐个读取','不要执行测试','先列清单','先阅读项目规范','只给方案','另改 b.js','禁止并行','要先加载技能']){
  t.user(small+suffix);assert.doesNotMatch(show(t),/同轮.*read|第一步.*指定测试/,suffix)
 }
})
test('新证据与指定命令完全一致才提醒收尾，退出码掩盖、截断、零用例、跳过均不放行',()=>{
 const t=new TurnReview(1)
 const args={command:'node --test test/export.test.js'}
 const value={kind:'foreground',exitCode:0,stdout:{text:'ℹ tests 2\nℹ suites 0\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 8.73\n'},stderr:{text:''}}
 const change=()=>{t.observe('edit',{file_path:'lib/export.js'},'pass');t.assistant('')}
 const run=(v=value,a=args)=>{t.observe('bash',a,'pass',v);return show(t)}
 t.user(small);t.assistant('');assert.equal(run(),'')
 t.observe('edit',{file_path:'lib/export.js'},'pass');assert.equal(run(),'')
 change();assert.match(run(),/指定测试.*三遍/);assert.equal(show(t,'失败'),'失败')
 t.assistant('');assert.equal(show(t),'')
 change();assert.equal(show(t),'')
 for(const v of [{...value,exitCode:2},{...value,stdout:{...value.stdout,truncated:true}},...['pass 0','fail 1','skipped 1','tests 0'].map(a=>({...value,stdout:{text:value.stdout.text.replace(new RegExp(a.split(' ')[0]+' \\d+'),a)}}))]){
  t.user(small);t.assistant('');change();assert.equal(run(v),'')
 }
 t.user(small);t.assistant('');change();assert.equal(run(value,{command:'node --test other.js'}),'')
 t.user(small);t.assistant('');change();assert.equal(run(value,{command:args.command+' || true'}),'')
 t.user(small);t.assistant('');change();t.observe('edit',{file_path:'lib/other.js'},'pass')
 assert.match(show(t),/范围外/)
 t.assistant('');assert.equal(run(),'')
})
test('原生完整读数仍可见才可缩短回执，变化、改口或执行命令后保留实际内容',()=>{
 const t=new TurnReview(1)
 const read=(body)=>({value:{path:'/root/lib/export.js',offset:1,totalLines:1,lines:[{number:1,text:body}]},
  content:[{type:'text',text:'<path>/root/lib/export.js</path>\n<type>file</type>\n<content>\n1: '+body+'\n\n(End of file - total 1 lines)\n</content>'}]})
 const x=read('示例')
 const session={deriveMessages:()=>[{role:'assistant',content:[{type:'tool-call',name:'read',id:'first',arguments:'{}'}]},
   {role:'tool',toolCallId:'first',isError:false,content:x.content}]}
 const remember=()=>t.observe('read',{file_path:'lib/export.js'},'pass',x.value,'first',x.content[0].text)
 t.user(small);t.assistant('');remember()
 assert.match(t.reads.summarize(session,x),/原文相同/)
 assert.equal(t.reads.summarize(session,read('变化')),undefined)
 assert.equal(t.reads.summarize({deriveMessages:()=>[]},x),undefined)
 t.observe('bash',{command:'node test'},'pass')
 assert.equal(t.reads.summarize(session,x),undefined)
 remember();t.user('请停止');assert.equal(t.reads.summarize(session,x),undefined)
 t.user(small+'完整显示');remember();assert.equal(t.reads.summarize(session,x),undefined)
})
