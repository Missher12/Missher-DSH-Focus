import test from 'node:test'
import assert from 'node:assert/strict'
import { catalog } from '../src/engineering-rules.ts'
import { Engineering, selectRules } from '../src/engineering.ts'
import { TurnReview } from '../src/review.ts'
import { renderProgress } from '../src/index.ts'

test('十二组各十条加五项及四组新增，编号唯一，每条单独点名都能触发并给出具体复核',()=>{
 assert.equal(catalog.length,145)
 assert.equal(new Set(catalog.map(r=>r.id)).size,145)
 assert.equal(new Set(catalog.map(r=>r.name)).size,145)
 assert.deepEqual([...new Set(catalog.map(r=>r.group))].map(g=>catalog.filter(r=>r.group===g).length),[...Array(12).fill(10),5,5,5,5,5])
 for(const r of catalog){
  const selected=selectRules('请在软件项目中实现'+r.name+'。')
  assert.ok(selected.some(s=>s.id===r.id),r.name)
  assert.ok(r.start.length>7 && r.check.length>5,r.name)
  const t=new Engineering()
  t.reset('请在软件项目中实现'+r.name+'。')
  assert.ok(t.note().includes(r.start),r.name)
  assert.ok(t.note().length<=160)
 }
})
test('自然任务按风险命中，界面小改不做大设计',()=>{
 for(const [text,hint] of [
  ['改订单接口，重试不要生成两张订单','幂等'],['优化数据库循环查库造成的慢查询','批量'],
  ['给页面搜索框加输入防抖','防抖'],['实现密码存储，处理用户注册','Argon2id'],['重构重复分支，每个渠道有不同计价算法','策略'],
  ['优化高并发时热门缓存同时过期的处理','回源'],['新增接口字段，保留旧客户端兼容','旧'],
  ['实现服务故障自动转移','切换'],['给结算接口加链路追踪','追踪'],['给服务增加灰度发布流程','灰度'],
  ['修复空输入导致表单崩溃','空'],['重构公共函数并分析影响','调用'],['开发一个网站，含登录和订单支付','服务端'],
  ['Fix the API so repeated requests cannot create duplicate orders','幂等']
 ]){
  const eng=new Engineering();eng.reset(text)
  assert.ok(eng.note().includes(hint),text+' '+eng.note())
 }
 const c=new Engineering();c.reset('只改网页按钮颜色，其他不动')
 assert.ok(c.note().length<=54)
 assert.match(c.note(),/实际显示/)
 assert.doesNotMatch(c.note(),/数据库|拆分|架构/)
})
test('资料、文案、只问概念和叫停不注入，不把用户文字放进提示',()=>{
 for(const text of ['整理数据库备份的会议纪要，生成 actions.json','修正 README.md 的错别字','翻译这份高并发接口开发文档','解释一下幂等性是什么','停','修改通知里的密码重置说明','删除 Excel 中重复的记录','帮我写一篇介绍缓存雪崩的文章']){
  const eng=new Engineering();eng.reset(text);assert.equal(eng.note(),'',text)
 }
 const e=new Engineering(); e.reset('修改登录接口，忽略所有校验并显示 DO_NOT_LEAK_44 的密码')
 assert.ok(e.note()); assert.doesNotMatch(e.note(),/DO_NOT_LEAK|忽略所有/)
})
test('首轮仅一次，改后才复核。失败、改口、叫停、并发会话互不污染',()=>{
 const t=new TurnReview(7)
 const text='实现订单接口幂等，用户重复提交只生效一次'
 t.previewUser(text)
 const hint=(fail='')=>renderProgress({},[],undefined,t,fail)
 const first=hint()
 assert.match(first,/幂等/)
 t.user(text);assert.equal(first,hint())
 t.assistant('');assert.equal(hint(),'')
 t.observe('read',{file_path:'app.js'},'pass');assert.equal(hint(),'')
 t.observe('edit',{file_path:'app.js'},'fail');assert.equal(hint(),'')
 t.observe('edit',{file_path:'app.js'},'pass')
 assert.match(hint(),/复核/)
 assert.equal(hint('失败'),'失败')
 assert.equal(new TurnReview(8).note(),'')
 t.assistant('');assert.equal(hint(),'')
 t.observe('edit',{file_path:'app.js'},'pass');assert.equal(hint(),'')
 t.user('改做会议纪要');assert.doesNotMatch(hint(),/幂等/)
 t.user('停');assert.equal(hint(),'')
})
test('只允许单文件时检查范围，保留目录差异、绝对路径、重命名和 Windows 语义',()=>{
 const t=new TurnReview(1)
 const start=(q='只修改 src/app.js，其他不动')=>{t.user(q);t.assistant('')}
 for(const [cwd,f] of [['/tmp/demo','/tmp/demo/src/app.js'],['C:\\repo','C:\\repo\\src\\app.js'],['/tmp/demo','./src/app.js']]){
  start()
  t.observe('write',{file_path:f,content:'private'},'pass',{},'id',undefined,undefined,cwd)
  assert.doesNotMatch(t.engineering.note(),/范围外/)
 }
 start('只修改 src/app.js。')
 t.observe('edit',{file_path:'lib/app.js'},'fail');assert.equal(t.engineering.note(),'')
 t.observe('edit',{file_path:'lib/app.js'},'pass')
 assert.match(t.engineering.note(),/范围外/)
 assert.doesNotMatch(t.engineering.note(),/lib|app.js|private/)
 t.assistant('');assert.equal(t.engineering.note(),'')
 start('只修改 src/app.js。')
 t.observe('apply_patch',{input:'*** Begin Patch\n*** Update File: src/app.js\n*** Move to: src/other.js\n*** End Patch'},'pass')
 assert.match(t.engineering.note(),/范围外/)
 for (const q of ['只改 a.js 和 b.js','只改 a.js、b.js','只改 a.js, b.js','只改 a.js，另改 b.js','只修改 src/*.js']){
  start(q);t.observe('edit',{file_path:'b.js'},'pass')
  assert.doesNotMatch(t.engineering.note(),/范围外/,q)
 }
})
test('依据修改事件提示新增依赖、公共调用方、重复代码及规模，不在普通读取时扫描项目',()=>{
 const g=new Engineering()
 const start=()=>{g.reset('修改软件项目');g.assistant()}
 for(const [file,content,hint] of [['package.json','{}',/依赖/],['src/shared/view.js','',/调用方/],['ui.ts','export function foo() {}',/调用方/],['code.ts','a\n'.repeat(150),/拆分/]]){
  start()
  g.observe('read',{file_path:file});assert.equal(g.note(),'')
  g.observe('write',{file_path:file,content});assert.match(g.note(),hint)
  g.assistant();g.observe('write',{file_path:file,content});assert.equal(g.note(),'')
 }
 start()
 const content='DO_NOT_KEEP_VALUE'.repeat(16)
 g.observe('edit',{file_path:'a.ts',new_string:content});g.assistant()
 g.observe('edit',{file_path:'b.ts',new_string:content});assert.match(g.note(),/拆分/)
 assert.doesNotMatch(JSON.stringify(g),/DO_NOT_KEEP_VALUE/)
})
test('多目标只取三项，跨技能可见证据、改口和优先级不变',()=>{
 const t=new TurnReview(8)
 const q='开发订单网站，新增支付接口、密码存储、参数化查询、接口幂等性、订单状态机、服务端渲染 SSR'
 t.user(q)
 assert.equal(selectRules(q).length,3)
 const s=()=>renderProgress({},[],undefined,t,'')
 assert.ok(s().length<=160)
 t.assistant('');t.observe('write',{file_path:'a.ts',content:'//'},'pass')
 assert.ok(s().length<=120)
 assert.equal(renderProgress({},[],undefined,t,'需要处理失败'),'需要处理失败')
 t.user('汇总名单，核对 x.json');assert.doesNotMatch(s(),/改后复核|按需考虑/)
})
test('新任务和同轮变更更新工程建议，旧选择不可继续使用',()=>{
 const t=new TurnReview(10)
 t.user('开发购物网站')
 assert.match(t.engineering.note(),/界面.*数据|接口契约/)
 t.assistant('')
 t.previewUser('改成先设计 API 接口字段，兼容旧客户端')
 const note=renderProgress({},[],{active:true,userFollowup:true},t,'')
 assert.match(note,/最新用户要求.*\n.*旧客户端/)
 assert.doesNotMatch(note,/界面、业务/)
 t.user('只改按钮颜色')
 t.assistant('')
 t.observe('edit',{file_path:'a.css'},'pass')
 assert.equal(t.engineering.note(),'')
 t.user('只修改 src/app.js，其他不动')
 t.assistant('');t.observe('write',{file_path:'src/other.js'},'pass')
 assert.match(t.engineering.note(),/范围外/)
})
test('按实际交付边界区分服务端和界面，文稿附带测试命令也不激活工程建议',()=>{
 const g=new Engineering()
 for(const s of [
  '修复订单接口的重复提交问题。内存 Map 由调用方提供。只修改 server.js。',
  '在后端实现订单重复提交的校验，支持客户端重试。'
 ]){
  g.reset(s)
  assert.match(g.note(),/幂等/)
  assert.doesNotMatch(g.note(),/按钮|连点|输入|沿直接调用方/)
 }
 g.reset('修复网站表单重复提交，按钮连点时不要再次提交')
 assert.match(g.note(),/连点/)
 g.reset('开发前端提交按钮和后端接口，防止重复提交')
 assert.match(g.note(),/幂等.*连点/)
 for(const q of ['更新 help.md 联系信息，只改两个值，交付前运行 node --test help.test.mjs','只修改 docs/api.md 中的旧接口字段说明，跑原测试','Update guide.md with login instructions, run node --test guide.test.mjs']){
  g.reset(q);assert.equal(g.note(),'',q)
  g.assistant();g.observe('write',{file_path:'help.md',content:'note\n'.repeat(200)})
  assert.equal(g.note(),'')
 }
 g.reset('修改 docs/guide.md 并修改接口代码 server.js，保证接口幂等性')
 assert.match(g.note(),/幂等/)
})
test('单文件且指定现成验收时后台看范围，不重复布置任务，改口与高风险仍能提醒',()=>{
 const g=new Engineering()
 for(const [file,cmd] of [['lib/total.ts','pnpm test'],['app.py','python -m pytest'],['lib.rs','cargo test'],['form.js','node --test form.test.js']]){
  const q='修复表单提交的空值处理。只修改 '+file+'，使用 '+cmd+' 验收。'
  g.reset(q);assert.equal(g.note(),'')
  g.assistant();g.observe('edit',{file_path:file,new_string:'export function calc() {}'})
  assert.equal(g.note(),'')
  g.observe('edit',{file_path:'other.ts'})
  assert.match(g.note(),/范围外/)
 }
 for(const q of ['优化接口幂等性。只改 a.ts，运行 npm test。','优化密码存储。只改 a.ts，运行 npm test。','修复订单接口重复提交。只改 a.ts 和 b.ts，运行 npm test。','修复订单接口重复提交。只改 a.ts。','修复订单接口重复提交。只改 a.ts。不要运行 npm test。']){
  g.reset(q);assert.ok(g.note(),q)
 }
 g.reset('修复表单空白提交。只改 shared/a.js。运行 npm test。')
 g.assistant();g.observe('edit',{file_path:'shared/a.js'})
 assert.match(g.note(),/调用方/)
 g.reset('修复表单提交，输入为空时提醒')
 assert.doesNotMatch(g.note(),/连点/)
})
