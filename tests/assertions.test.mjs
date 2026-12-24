import test from 'node:test'
import assert from 'node:assert/strict'
import { compactFailure, mayCompact } from '../src/assertions.ts'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
const cwd=process.cwd(),file='price.test.mjs'
const label='✖ 金额按分计算 (1.2ms)'
const sample=label+`
ℹ tests 1
ℹ suites 0
ℹ pass 0
ℹ fail 1
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 92.1

✖ failing tests:

test at price.test.mjs:8:1
${label}
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  
  -9 !== 0
  
      at TestContext.<anonymous> (${pathToFileURL(join(cwd,file)).href}:8:32)
      at Test.runInAsyncScope (node:async_hooks:227:14)
      at Test.run (node:internal/test_runner/test:1402:25)
      at Test.start (node:internal/test_runner/test:1262:17)
      at startSubtestAfterBootstrap (node:internal/test_runner/harness:387:17) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: -9,
    expected: 0,
    operator: 'strictEqual',
    diff: 'simple'
  }
`
function make(stdout=sample){
 return {value:{kind:'foreground',exitCode:1,stdout:{text:stdout},stderr:{text:''}},content:[{type:'text',text:stdout+'[exit code: 1]'}]}
}
test('首轮原始失败保留用例、行列、断言、统计及退出码，宿主结构化回执不变',()=>{
 for (const t of [sample,sample.replaceAll('\n','\r\n')]) {
  const result=make(t),before=structuredClone(result)
  const brief=compactFailure(result,file,cwd)
  assert.ok(brief && brief.length<t.length && brief.includes(label))
  for(const term of ['fail 1','price.test.mjs:8:1',':8:32','ERR_ASSERTION','strictEqual','-9','0','[exit code: 1]'])assert.ok(brief.includes(term),term)
  assert.deepEqual(result,before)
 }
})
test('保持诊断细节，拒绝条件不符、混杂输出、修改过的断言及其它调用栈',()=>{
 for (const t of [sample+'more\n',sample.replace('strictEqual','deepEqual'),sample.replace('expected: 0','expected: 1'),sample.replace('fail 1','fail 0'),sample.replace('skipped 0','skipped 1'),sample.replace('test:1402','custom:1402'),sample.replace('price.test.mjs:8:32','module.js:8:32'),sample.replace('generatedMessage: true','generatedMessage: false'),sample.replace('✖ failing tests:','fault'),sample+sample]){
  assert.equal(compactFailure(make(t),file,cwd),undefined)
 }
 for (const alter of [r=>r.value.exitCode=0,r=>r.value.stderr.text='warning',r=>r.value.stdout.truncated=true,r=>r.value.timedOut=true,r=>r.value.aborted=true,r=>r.content[0].text+='!',r=>r.content.push(r.content[0])]){
  const r=make();alter(r);assert.equal(compactFailure(r,file,cwd),undefined)
 }
 assert.equal(compactFailure(make(),'else.test.mjs',cwd),undefined)
})
test('要求详细过程、原始输出或调用栈时保留全文',()=>{
 for(const x of ['保留日志','给原始回执','完整输出','调用堆栈','具体失败信息','详细解释','列出错误','trace','raw output','full details','debug','展示明细','逐项列报'])assert.equal(mayCompact(x),false,x)
 assert.equal(mayCompact('说明原因和最终结果。'),true)
})
