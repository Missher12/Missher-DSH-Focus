import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ToolExecutionSuccess } from '@deepseek-ai/dsh-tools'

export function mayCompact(request:string):boolean {
  return !!request && !/详细|过程|完整|全部|具体|逐|原始|原样|日志|输出|回执|调用栈|堆栈|追踪|明细|列出|展开|列明|打印|贴出|复述|每项|全文|诊断|调试|保留错误|不简|勿简|stack|trace|full|detail|raw|output|debug|log\b/i.test(request)
}

// 仅收起 Node 默认数字严格相等断言的重复说明和运行器内部帧。
// 原回执不动。出现自定义日志、第三方栈、不同格式或实际值不一致时原样返回。
export function compactFailure(result:ToolExecutionSuccess,file:string,cwd:string):string|undefined {
  const v=result.value
  if (!v || typeof v!=='object'||!('kind' in v)||v.kind!=='foreground'||!('exitCode' in v)||v.exitCode!==1
      || ('timedOut' in v && v.timedOut) || ('aborted' in v && v.aborted)
      || !('stderr' in v)||!('stdout' in v)||result.content.length!==1||result.content[0]?.type!=='text')return
  const out=v.stdout,err=v.stderr
  if (!out||typeof out!=='object'||!('text' in out)||typeof out.text!=='string'||out.text.length>16384
      || !err||typeof err!=='object'||!('text' in err)||err.text!==''
      || ('truncated' in out && out.truncated)||('truncated' in err && err.truncated)
      || !out.text.endsWith('\n') || result.content[0].text!==out.text+'[exit code: 1]')return
  const text=out.text.replaceAll('\r\n','\n')
  if (/[\r\x00\x1b]/.test(text))return
  const parts=text.split('\n\n✖ failing tests:\n\n')
  if(parts.length!==2)return
  const lines=parts[0].split('\n'),stats=lines.splice(-8)
  if(!lines.length||lines.length>60||!lines.every(l=>/^[✖✔] .{1,300} \(\d+(?:\.\d+)?ms\)$/.test(l)))return
  const failed=lines.filter(l=>l.startsWith('✖'))
  if(!failed.length||failed.length>12||stats.slice(0,7).join('\n')!==[
    'ℹ tests '+lines.length,'ℹ suites 0','ℹ pass '+(lines.length-failed.length),'ℹ fail '+failed.length,
    'ℹ cancelled 0','ℹ skipped 0','ℹ todo 0'].join('\n')||!/^ℹ duration_ms \d+(?:\.\d+)?$/.test(stats[7]))return
  const details=parts[1].slice(0,-1).split('\n\n')
  if(details.length!==failed.length)return
  const prefix='      at TestContext.<anonymous> ('+pathToFileURL(join(cwd,file)).href
  const summary=[parts[0],'失败断言（省略 Node 内部栈和重复值）']
  for(const [i,d]of details.entries()){
    const [at,title,error,blank,pair,space,frame,...tail]=d.split('\n')
    if (!at.startsWith('test at '+file)||!/^:\d+:\d+$/.test(at.slice(8+file.length))||title!==failed[i]
        ||error!=='  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:'
        ||blank!=='  '||space!=='  '||!frame?.startsWith(prefix)||!/^:\d+:\d+\)$/.test(frame.slice(prefix.length)))return
    const m=/^  (-?\d+(?:\.\d+)?) !== (-?\d+(?:\.\d+)?)$/.exec(pair)
    if(!m || m[1]===m[2] || tail.splice(-7).join('\n')!==[
      '    generatedMessage: true,',"    code: 'ERR_ASSERTION',",'    actual: '+m[1]+',','    expected: '+m[2]+',',
      "    operator: 'strictEqual',","    diff: 'simple'",'  }'].join('\n'))return
    if(tail.length<2||!tail.at(-1)?.endsWith(' {'))return
    tail[tail.length-1]=tail[tail.length-1].slice(0,-2)
    if(!tail.every(l=>/^      at (?:async )?(?:Test\.[a-zA-Z]+|startSubtestAfterBootstrap) \(node:(?:async_hooks|internal\/test_runner\/(?:test|harness)):\d+:\d+\)$/.test(l)))return
    summary.push(at+' → '+file+frame.slice(prefix.length,-1)+' ERR_ASSERTION strictEqual 实际 '+m[1]+'，期望 '+m[2])
  }
  return [...summary,'[exit code: 1]'].join('\n')
}
