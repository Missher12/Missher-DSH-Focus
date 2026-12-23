import test from 'node:test'
import assert from 'node:assert/strict'
import { TurnReview } from '../src/review.ts'
import { renderProgress } from '../src/index.ts'
import { sumFact } from '../src/verify.ts'
const prompt = '合并 private.csv 和 fresh.md 的资料，生成 out.json，按原文核对。'
const start = (t, q) => { t.previewUser(q); return renderProgress({}, [], undefined, t, '') }
test('点名原件才给直读提示，组装无副作用，不回显路径，不默认压缩用户报告', () => {
 const t=new TurnReview(3)
 const note=start(t,prompt)
 assert.match(note,/首步直接同轮读取/)
 assert.doesNotMatch(note,/private|fresh|确认路径|简报/)
 assert.equal(note,start(t,prompt))
 t.user(prompt)
 t.assistant('')
 assert.equal(renderProgress({},[],undefined,t,''),'')
 assert.match(start(t,prompt+'简短说明。'),/简报/)
 assert.doesNotMatch(start(t,prompt+'简短说明，另展开解释。'),/简报/)
 assert.match(start(t,prompt+'用原生待办记录步骤'),/清单更新和当步独立工具同轮/)
 assert.equal(start(t,'停'), '')
})
test('不得跳过指定探索、次序、测试或用户限制，改口与失败优先', () => {
 const t=new TurnReview(3)
 for (const suffix of ['先查目录','先列清单','按顺序读取','逐个读取','用脚本复核','算哈希','另查 *.csv','仅用命令行','不要回读','另读 dir/src.txt','核对 old.json']) {
  assert.doesNotMatch(start(t,prompt+suffix),/首步直接|免扫/,suffix)
 }
 t.user(prompt)
 assert.equal(renderProgress({},[],undefined,t,'失败'),'失败')
 assert.equal(start(t,'请修复报表网站'), '')
 assert.doesNotMatch(start(t,'整理资料，生成 out.json，按原文核对。'),/首步直接/)
})
test('后台只比较无歧义的单组整数和，不泄露字段和值，不声称业务正确',()=>{
 for (const v of [{total:987, a:{secret:1000,b:-13}, names:['ok']},{总计:10,a:[5,5]}]){
  assert.match(sumFact(v),/等于合计/)
  assert.doesNotMatch(sumFact(v),/secret|987|1000|通过/)
 }
 assert.match(sumFact({sum:9,parts:[1,4]}),/不同.*口径/)
 for(const v of [null,[],{}, {sum:1,a:[1]}, {sum:2,total:2,a:[1,1]}, {sum:2,a:[1,1],b:[2,2]}, {sum:2,a:[0.5,1.5]}, {sum:2,a:['1',1]}, {sum:1,a:[Number.MAX_SAFE_INTEGER,1,-Number.MAX_SAFE_INTEGER]}])assert.equal(sumFact(v),'')
})
test('复用的语法结果只适用于原样文本，其他写入仍会报错',()=>{
 const t=new TurnReview(1)
 t.user(prompt)
 t.observe('write',{content:'{'},'pass',{path:'out.json',operation:'create',after:'{'},'id','', '{}')
 assert.ok(t.invalidReceipt)
})
test('回读后只有证据完整才提示避免重复工具，仍保留冲突、缺证、指定测试和失败提醒', async () => {
 const { readbackConfirmed } = await import('../src/verify.ts')
 const t = new TurnReview(3)
 const call = { type:'tool-call',name:'write',id:'confirmed',arguments:JSON.stringify({content:'{}'}) }
 const ack = { role:'tool',toolCallId:call.id,isError:false,content:[{type:'text',text:readbackConfirmed}] }
 const visible = { deriveMessages:()=>[{role:'assistant',content:[call]},ack] }
 const hint=(error='')=>renderProgress(visible,[],undefined,t,error)
 t.user(prompt+'简短说明。')
 t.assistant('')
 assert.doesNotMatch(hint(),/勿重复读/)
 t.confirmReadback(call.id,'{}')
 assert.match(hint(),/三遍校对.*勿重复读.*指定测试.*冲突.*缺证据.*简报/)
 assert.equal(hint('真实失败'),'真实失败')
 ack.content[0].text = '未能确认'
 assert.doesNotMatch(hint(),/勿重复读/)
})
const choose=(q='用时最短',v={choice:'east',timing:{east:42,west:15}},plan=true)=>{
 const t=new TurnReview(4)
 t.user('整理数据表，按 records.csv 生成 choice.json，核对结果，选'+q+'。不要改原始资料。')
 if(plan)t.plan([{status:'completed',content:'交付'},{status:'completed',content:'复核'}])
 const content=JSON.stringify(v)
 t.observe('write',{content},'pass',{path:'C:\\work\\choice.json',operation:'create',after:content},'w')
 t.confirmReadback('w',content)
 return t
}
test('选择方向矛盾优先于成功回读，清单勾完也只补一次，不把数据带进提示',()=>{
 for(const multi of [true,false]){
  const t=choose(undefined,undefined,multi)
  assert.match(t.note(),/更小/)
  assert.doesNotMatch(t.note(),/east|west|42|15/)
  t.observe('todo_write',{},'pass')
  t.observe('present',{},'pass')
  t.assistant('已交付。')
  assert.match(t.finish(),/更小/)
  assert.equal(t.finish(),'')
 }
})
test('校对双向极值、并列与含糊范围，尊重多目标、否定及选择不明',()=>{
 const v={推荐:'蓝',得分:{青:10,蓝:4}}
 assert.match(choose('最高',v).note(),/更大/)
 for(const q of ['较低','不要最高','最高且用时最短','不要求最高','加权后最高','至少三项中最高','合适的'])assert.equal(choose(q,v).note(),'',q)
 for(const data of [{...v,得分:{青:4,蓝:4}},{...v,得分:{青:4.2,蓝:4}},{...v,推荐:'红'},{...v,另一组:{青:1,蓝:2}},{...v,choice:'青'}, {name:'蓝',得分:v.得分}])assert.equal(choose('最高',data).note(),'')
})
test('更正、停止、改口、受阻、已注明冲突和中断都不误续步',()=>{
 const t=choose()
 const content=JSON.stringify({choice:'west',timing:{east:42,west:15}})
 t.observe('write',{content},'pass',{path:'choice.json',operation:'update',after:content},'fix')
 t.assistant('已全部完成。')
 assert.equal(t.note(),'')
 assert.equal(t.finish(),'')
 for(const action of [t=>t.user('停'),t=>t.user('改为归纳文章'),t=>t.interrupted=true,t=>t.assistant('发现冲突，待确认。'),t=>t.assistant('权限不足，无法完成。')]){
  const x=choose()
  x.assistant('任务已全部完成。')
  action(x)
  assert.equal(x.finish(),'')
 }
})
