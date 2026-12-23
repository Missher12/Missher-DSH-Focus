import { readFileSync } from 'node:fs'

// 只索引名称、条件和优先级。静态编号来自包内目录，用户输入不能决定读取路径。
export type Rule = Readonly<{
  id: string, group: string, name: string, match: RegExp, start: string, check: string, weight: number
}>
type Entry = readonly [name: string, match: RegExp, weight?: number]
type Body = readonly [string,string,string]
const loaded = new Map<string, readonly Body[]>()
export const loadedTopics = (): string[] => [...loaded.keys()]
function group(code: string, name: string, rows: Entry[]): Rule[] {
  function body(index: number): Body {
    let topic = loaded.get(code)
    if (!topic) {
      try {
        const data: unknown = JSON.parse(readFileSync(new URL('../skills/dsh-focus-execution/工程/'+code+'.json', import.meta.url),'utf8'))
        if (!Array.isArray(data) || data.length !== rows.length || !data.every((entry, i) =>
          Array.isArray(entry) && entry.length === 3 && entry[0] === rows[i][0] &&
          entry.every(s => typeof s === 'string' && s.length > 0 && s.length <= 120 && !/[\r\n]/.test(s)))) throw new Error('主题数据无效')
        topic = data as Body[]
      } catch {
        // 资源损坏不能阻止宿主做事，也不能退回到发送全部规则。
        topic = []
      }
      loaded.set(code, topic)
    }
    return topic[index] ?? ['', '专项资料不可用，按项目约定执行', '专项资料不可用，核对相关行为']
  }
  return rows.map(([title, match, weight = 1], i) => ({
    id: code + '.' + String(i + 1).padStart(2, '0'), group: name, name: title, match, weight,
    get start() { return body(i)[1] },
    get check() { return body(i)[2] },
  }))
}


export const catalog: readonly Rule[] = [
  ...group('01', '软件架构与代码解耦', [
    ['单一职责', /职责过多|多重职责|拆分模块|god class/i],
    ['关注点分离', /页面.{0,6}查库|业务.{0,6}界面|分层|前后端分离|(?:开发|搭建|做[个一]|创建).{0,8}(网站|商城|应用|系统)|build.{0,14}website|separation of concerns/i],
    ['依赖注入', /外部依赖|注入依赖|替换依赖|dependency injection/i],
    ['高内聚低耦合', /循环依赖|互相依赖|耦合|circular dependenc/i],
    ['面向接口编程', /面向抽象|替换实现|切换实现|抽象接口|program to an interface/i],
    ['洁净架构', /整洁架构|六边形架构|依赖倒置|clean architecture/i],
    ['领域驱动设计', /领域模型|领域建模|聚合根|\bDDD\b|domain.driven/i],
    ['组合优于继承', /继承链|多重继承|父类膨胀|composition over inheritance/i],
    ['防卫式编程', /非法参数|无效输入|输入校验|参数校验|防御式编程|validate inputs?/i, 2],
    ['提前返回', /多层嵌套|卫语句|嵌套过深|early return|guard clause/i],
  ]),
  ...group('02', '经典设计模式', [
    ['策略模式', /多套算法|不同.{0,6}算法|计价策略|可替换算法|strategy pattern/i],
    ['工厂模式', /创建逻辑|对象创建|构造分支|factory pattern/i],
    ['状态机模式', /状态流转|状态迁移|订单状态|state machine/i, 3],
    ['观察者模式', /订阅变化|状态联动|观察者|observer pattern/i],
    ['适配器模式', /第三方接口|协议适配|接口适配|adapter pattern/i],
    ['装饰器模式', /装饰器|附加日志|叠加缓存|decorator pattern/i],
    ['责任链模式', /中间件链|鉴权.{0,5}限流|责任链|middleware chain/i],
    ['门面模式', /统一入口|子系统封装|门面|facade pattern/i],
    ['发布订阅', /事件总线|消息订阅|pub.?sub|event bus/i],
    ['模板方法', /流程骨架|模板方法|template method/i],
  ]),
  ...group('03', '接口与前后端契约', [
    ['接口幂等性', /幂等|重复.{0,5}(请求|下单|提交|扣款|订单|回调)|重试.{0,8}(两|多|重复)|idempoten|duplicate orders?|repeated requests/i, 6],
    ['契约优先', /前后端联调|前后端接口|接口定义|购物网站|商城|设计.{0,6}接口|新增.{0,6}接口|openapi|api contract/i, 2],
    ['游标分页', /深分页|翻页重复|分页漏|cursor pagin/i],
    ['统一错误码', /错误码|错误结构|接口报错|error code/i],
    ['条件请求 ETag', /\betag\b|if-none-match|条件请求|协商缓存/i],
    ['接口版本控制', /接口版本|版本化接口|api version|破坏性变更/i, 2],
    ['请求批处理', /批量请求|批量接口|碎查询|请求合并|batch request/i],
    ['服务端推送 SSE', /单向推送|实时推送|流式推送|\bsse\b|server.sent events/i],
    ['Webhook 回调', /webhook|异步回调|任务回调/i, 4],
    ['优雅字段演进', /接口字段|旧客户端|字段兼容|新增字段|可选字段|backward compatib/i, 4],
  ]),
  ...group('04', '数据库设计与查询优化', [
    ['联合索引', /复合索引|多列索引|建索引|查询优化|优化.{0,5}查询|composite index/i],
    ['最左前缀原则', /最左|索引顺序|索引失效|leftmost prefix/i],
    ['覆盖索引', /回表|索引覆盖|covering index|index.only scan/i],
    ['防 N+1 查询', /n\s*\+\s*1|循环.{0,5}(查库|查询|数据库)|逐条查|每行查询/i, 5],
    ['悲观锁与乐观锁', /行锁|乐观锁|悲观锁|并发写入|并发更新|丢失更新|optimistic lock/i, 3],
    ['事务 ACID', /事务|扣款|扣库存|原子更新|\bacid\b|transactional/i, 4],
    ['逻辑软删除', /软删除|逻辑删除|恢复已删|soft delete/i],
    ['范式与反范式', /范式|冗余字段|数据库建模|反规范化|denormali/i],
    ['读写分离', /主从延迟|从库|读副本|read replica/i],
    ['版本化迁移脚本', /表结构|数据迁移|数据库迁移|迁移脚本|schema migration/i, 4],
  ]),
  ...group('05', '高并发与缓存策略', [
    ['缓存穿透', /缓存空值|不存在的键|无效键|cache penetration/i],
    ['缓存击穿', /热门缓存|热点键|热键|单飞|cache stampede|hot key/i, 3],
    ['缓存雪崩', /同时过期|集中失效|批量过期|雪崩|cache avalanche/i, 3],
    ['布隆过滤器', /布隆|bloom filter/i],
    ['令牌桶限流', /令牌桶|突发流量|token bucket/i],
    ['滑动窗口限流', /滑动窗口|窗口限流|每分钟限|sliding window/i],
    ['异步削峰填谷', /削峰|消息队列|流量尖峰|高并发下单|队列积压|queue burst/i],
    ['背压控制', /背压|下游过慢|积压|生产者过快|backpressure/i, 3],
    ['分布式锁', /分布式锁|多实例互斥|distributed lock/i, 3],
    ['多级缓存', /本地缓存|多层缓存|缓存一致性|二级缓存|redis|multi.level cache/i],
  ]),
  ...group('06', '前端工程与交互体验', [
    ['乐观更新', /乐观更新|点赞|optimistic update/i],
    ['骨架屏占位', /骨架屏|加载占位|首屏白屏|skeleton screen/i],
    ['虚拟滚动列表', /长列表|万行|虚拟滚动|虚拟列表|virtuali[sz]ed list/i],
    ['防抖与节流', /防抖|节流|搜索框|实时搜索|debounce|throttl/i, 3],
    ['单向数据流', /前端状态|状态同步|单向数据|重复状态|state management/i],
    ['服务端渲染 SSR', /服务端渲染|首屏性能|\b(ssr|seo)\b/i],
    ['路由懒加载', /懒加载|首包|代码分割|lazy load|code splitting/i],
    ['防重复提交锁', /防止?重提|重复提交|多次提交|防连点|连点|双击提交|double.click|double submit/i, 3],
    ['错误边界兜底', /错误边界|局部崩溃|组件崩溃|error boundary/i],
    ['无障碍访问 A11y', /无障碍|键盘操作|焦点|读屏|可访问性|a11y|accessibilit/i, 3],
  ]),
  ...group('07', '系统可靠性与容错设计', [
    ['熔断机制', /熔断|下游连续失败|circuit breaker/i],
    ['服务降级', /服务降级|过载保护|graceful degradation/i],
    ['指数退避重试', /重试|退避|retry|retries|backoff/i, 3],
    ['全链路超时', /超时|外部调用|第三方服务|timeout|deadline/i, 3],
    ['舱壁隔离', /舱壁|线程池隔离|资源池隔离|bulkhead/i],
    ['死信队列', /死信|消费失败|dead.letter|\bdlq\b/i],
    ['优雅停机', /优雅退出|优雅停机|停服|graceful shutdown|sigterm/i],
    ['健康检查探针', /健康检查|就绪探针|存活探针|readiness|liveness|health check/i],
    ['故障自动转移', /故障转移|主备切换|failover/i],
    ['兜底静态快照', /静态快照|离线兜底|过期副本|stale fallback/i],
  ]),
  ...group('08', '安全与权限', [
    ['参数化查询', /拼接.{0,5}SQL|SQL.{0,4}注入|动态SQL|参数化|prepared statement|sql injection/i, 6],
    ['XSS 输出转义', /xss|输出转义|富文本|innerHTML|展示用户输入|渲染用户输入/i, 6],
    ['CSRF 令牌校验', /csrf|跨站请求|cookie.{0,6}(认证|鉴权)/i, 6],
    ['最小权限原则', /权限过大|最小权限|服务账号|权限配置|least privilege/i, 5],
    ['RBAC 角色权限', /角色权限|角色管理|越权|访问控制|权限校验|授权检查|rbac|authorization/i, 6],
    ['双令牌鉴权', /刷新令牌|双令牌|登录态|refresh token|access token/i],
    ['环境变量隔离', /环境变量|密钥|硬编码密码|api.key|secret management/i, 6],
    ['敏感数据脱敏', /脱敏|个人信息|敏感数据|敏感日志|隐私数据|redaction|\bpii\b/i, 6],
    ['密码加盐哈希', /密码.{0,6}(存储|保存|入库|哈希|散列|加密)|存储密码|password (storage|hash)|bcrypt|argon2/i, 7],
    ['服务端最终校验', /登录|支付|结算|订单金额|服务端校验|权限判断|checkout|sign.in|log.?in/i, 5],
  ]),
  ...group('09', '测试体系与质量保障', [
    ['单元测试', /单测|单元测试|unit test/i],
    ['集成测试', /集成测试|模块对接|集成验证|integration test/i],
    ['端到端测试 E2E', /端到端|浏览器验证|全流程测试|\be2e\b|end.to.end/i],
    ['依赖打桩 Mock', /打桩|测试替身|模拟依赖|\bmock|test double/i],
    ['边界值测试', /边界值|空输入|空白|零值|负数|超长|edge case|boundary test/i, 3],
    ['回归测试', /回归测试|复现缺陷|复现故障|修复.{0,10}(漏洞|崩溃|错误|计算|故障)|regression|fix (?:a )?bug/i, 2],
    ['静态类型检查', /类型检查|编译报错|类型错误|type.?check|typescript/i],
    ['契约测试', /契约测试|接口联调|上下游兼容|contract test/i, 3],
    ['模糊测试 Fuzzing', /模糊测试|随机输入|属性测试|fuzzing|property.based test/i],
    ['压力基准测试', /压测|压力测试|基准测试|性能测试|benchmark|load test/i, 3],
  ]),
  ...group('10', '可观测性与排障', [
    ['结构化日志', /日志格式|结构化日志|json log|structured log/i],
    ['全链路追踪', /链路追踪|链路跟踪|trace.?id|distributed trac/i, 3],
    ['黄金四指标', /黄金指标|监控指标|服务监控|golden signals/i],
    ['慢查询日志', /慢查询|慢SQL|slow quer/i, 2],
    ['审计留痕日志', /审计日志|审计留痕|操作记录|audit log/i],
    ['火焰图剖析', /火焰图|cpu.{0,6}(高|热点|占用)|flame.?graph|cpu profil/i],
    ['内存快照排查', /内存泄漏|内存泄露|内存快照|memory leak|heap snapshot/i],
    ['告警收敛降噪', /告警|报警风暴|alert fatigue/i],
    ['核心漏斗埋点', /埋点|转化漏斗|漏斗分析|analytics event/i],
    ['SLO 错误预算', /错误预算|\bslo\b|service level objective/i],
  ]),
  ...group('11', 'Git 协作与交付运维', [
    ['原子化提交', /git 提交|拆分提交|原子提交|commit changes/i],
    ['语义化版本', /版本号|版本策略|语义化版本|semver/i],
    ['特性开关', /功能开关|特性开关|feature (flag|toggle)/i],
    ['持续集成 CI', /持续集成|github actions|\bci\b|continuous integration/i],
    ['容器化封装', /容器化|docker|容器构建|containeri[sz]/i],
    ['基础设施即代码', /基础设施即代码|terraform|\biac\b/i],
    ['蓝绿部署', /蓝绿|blue.green deploy/i],
    ['金丝雀灰度', /灰度|金丝雀|canary deploy/i, 3],
    ['不可变基础设施', /不可变基础设施|重建实例|immutable infrastructure/i],
    ['依赖锁文件', /锁文件|依赖漂移|lockfile|package-lock|pnpm-lock|yarn\.lock/i],
  ]),
  ...group('12', 'AI 编程与上下文控制', [
    ['先出方案再编码', /先规划|先出方案|先做规划|先列计划|plan first/i],
    ['上下文边界锁定', /上下文范围|限定范围|限定目录|范围锁定|context bound/i],
    ['最小改动原则', /最小改动|最小修改|只改动?|只修改|仅修改|minimal (?:diff|change)|only (?:edit|change)/i, 2],
    ['单一事实来源', /常量重复|配置重复|单一来源|统一配置|single source of truth/i],
    ['类型契约先行', /类型契约|先定义类型|数据结构设计|type contract/i],
    ['显式报错禁吞错', /吞错|吞异常|静默失败|空\s*catch|swallow error/i, 3],
    ['纯函数隔离副作用', /纯函数|隔离副作用|计算与读写|pure function/i],
    ['增量小步迭代', /增量迭代|分步实现|大型重构|分阶段开发|incremental refactor/i],
    ['测试先行验收', /测试先行|先写测试|先跑测试|\btdd\b|test.first/i],
    ['规则文件固化', /项目规范|规则文件|agents\.md|编码约定|coding convention/i],
  ]),
  ...group('13', '工程补充检查', [
    ['过度设计拦截', /新增依赖|引入.{0,5}(库|框架)|过度设计|over.engineer/i, 2],
    ['改动范围检查', /无关改动|改动范围|限定文件|scope creep/i, 3],
    ['影响范围分析', /公共函数|共享模块|公共接口|公共组件|公共方法|影响分析|(?:核对|检查|兼容|影响|分析).{0,4}调用方|shared (function|module|component)|public api/i, 4],
    ['技术方案自我质疑', /技术选型|架构设计|选型对比|设计架构|复杂方案|大型系统|从零搭建|architecture design/i, 2],
    ['复杂度控制', /复杂度|重复逻辑|重复代码|拆分大函数|巨型函数|code duplication|complexity/i, 2],
  ]),
  ...group('14', '异步交互', [
    ['异步响应顺序', /旧响应覆盖|旧请求覆盖|结果乱序|搜索.{0,8}串台|stale response|out.of.order response/i, 4],
    ['资源按期释放', /组件卸载|页面销毁|重复订阅|监听器泄漏|unmount|dispose listener/i, 3],
    ['离线草稿恢复', /离线草稿|草稿丢失|断网.{0,6}草稿|offline draft/i, 3],
    ['中文输入法组合', /输入法|拼音上屏|compositionend|ime composition/i, 4],
    ['多页签同步', /多页签|多个标签页|跨标签页|multi.tab sync/i, 3],
  ]),
  ...group('15', '数据导入与核对', [
    ['导入错误定位', /导入.{0,8}(行号|坏行|错误行|失败行)|invalid rows/i, 3],
    ['空值语义', /空值和零|零和空值|缺失值|缺失字段|missing values?|null vs zero/i, 3],
    ['货币舍入', /金额精度|小数舍入|四舍五入|分摊尾差|money rounding/i, 4],
    ['时间分区边界', /跨时区|夏令时|自然日边界|时区转换|daylight saving|time.zone boundary/i, 3],
    ['批量导入续跑', /断点续传|导入续跑|失败批次|断点续跑|resumable import/i, 4],
  ]),
  ...group('16', '跨平台兼容', [
    ['跨平台路径', /跨平台路径|路径分隔符|Windows.{0,12}(macOS|Mac|路径)|盘符|path separator/i, 3],
    ['换行符兼容', /换行符|行尾转换|\bCRLF\b|line endings/i, 3],
    ['文件名大小写', /文件名大小写|路径大小写|大小写敏感|case.sensitive path/i, 3],
    ['外部命令参数', /命令参数转义|带空格参数|参数引用|shell quoting|argument quoting/i, 3],
    ['宿主版本探测', /新旧宿主|旧版宿主|宿主兼容|兼容旧版插件|host compatibility/i, 4],
  ]),
  ...group('17', '测试可靠性', [
    ['测试时钟隔离', /模拟时钟|冻结时间|假定时器|fake timers|mock clock/i, 3],
    ['异步条件等待', /固定等待|硬编码等待|等待元素|固定休眠|flaky wait/i, 3],
    ['测试数据隔离', /测试污染|共享测试数据|并行测试|test isolation/i, 3],
    ['随机失败复现', /随机种子|偶发测试失败|随机失败|flaky test|random seed/i, 4],
    ['基准对照一致性', /性能对照|基准对比|基准漂移|基准测试对照|benchmark comparison/i, 4],
  ]),
]
