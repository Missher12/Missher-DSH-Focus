import test from 'node:test'
import assert from 'node:assert/strict'
import {Targeted} from '../src/targeted.ts'
const query='只改 create.js，修复重复提交。运行 node --test submit.test.js，简报。'
const t=new Targeted()
const hint=q=>{t.reset(q);return t.note()}
test('一次完成同键判断只适用于指定测试的简报任务，不改变先复现和另行检查的要求',()=>{
 assert.match(hint(query),/一次改全同键/)
 for (const altered of [query.replace('重复提交','折扣错误'),query.replace('简报','详细说明'),query+'另测全部参数',query.replace('运行','先运行'),query.replace('node --test','npm test'),query+'按顺序读取'])assert.doesNotMatch(hint(altered),/一次改全同键/)
 assert.match(hint(query.replace('运行','先运行')),/第一步只跑指定测试/)
})
