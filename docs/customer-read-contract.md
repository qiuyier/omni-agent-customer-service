# 客户只读查询：宿主回调 v1

这是接入方服务端代码与可信适配器之间的接口，不是浏览器 JSON API。无需新增网关路由、数据库迁移、模型调用或业务表字段。没有注册回调，普通聊天保持原样。

## 注册多项只读能力

由每个宿主在服务端组装，互不共享。每项声明唯一的 id（小写字母开头，后续可用小写字母、数字、点、下划线、连字符，最长 64 字符）、布尔 enabled（省略即关闭）、以及一套处理函数（推荐 plan/execute + labels，旧 match/read 仍可使用）。重复 ID、无效开关或缺少函数在组装时拒绝。变更后重新组装，不提供公网注册、动态加载函数或全局管理后台。

Node 示例（维修宿主，另一个能力由宿主自行定义）：

~~~js
const registry = registerReads([
  repairCapability({lookup: sqliteRepairRead(db), enabled: true}),
  // 在此追加其他 {id, enabled, plan, execute, labels}。
]);
await mountSupport({...options, customerRead: registry.customerRead});
// registry.list() 仅列 id、enabled，不返回函数和凭据。
~~~

PHP 示例（需加载 CustomerRead.php、OrderQueries.php 和其依赖 OrderShipping.php）：

~~~php
$definitions = \OmniChat\OrderQueries::definitions($config);
$registry = \OmniChat\CustomerRead::register($definitions);
$customerRead = $registry['customerRead']; // 交给 Bridge
$list = $registry['list']; // 仅服务端查看
~~~

先匹配再执行。plan 或旧 match 接收 content 和按需调用的 previousExchange；明确改口时 plan 还会收到 corrected=true，不提供客户身份，不得读取业务表或产生副作用；同一请求至多加载一次上轮问答，不跨客户缓存。关闭项跳过匹配。默认情况下，零命中返回 pass，多项命中返回 clarify，均不执行 execute 或旧 read。唯一命中才将已验证客户身份交给该项执行函数，执行结果不再转给其他项。冲突时请客户重新明确问题，不自动选第一项或组合查询。匹配函数由可信宿主编写，不是沙箱。

旧单回调仍可直接绑定，但只有经过注册表才能获得下述执行时限和审计。CRMEB 同步更新 Bridge.php、OmniChat.php、CustomerRead.php、OrderQueries.php 和 OrderShipping.php。独立开关见[订单业务接入](customer-read.md)。

## 宿主语义配置

为已注册的结构化能力补充口语别名和典型问法，不用修改网关。Node 将下列对象作为 `registerReads(definitions, {semantics})` 或 `serviceQueries(lookups, {semantics, splitIntents: true})` 的 semantics；PHP 将关联数组作为 CustomerRead::register 第八个参数，CRMEB 私有配置键为 `read_semantics`。按宿主实际能力选取条目；不要把维修条目复制到未注册维修能力的宿主。配置不会开启能力或模型，缺省保持原行为。

~~~json
{
  "order.refund": {
    "aliases": ["钱退回", "退回的款项"],
    "questions": ["我的钱退回来了吗", "订单号 {ref} 退回的款项到哪一步了"]
  }
}
~~~

- 每项必须已有 topic。aliases 是附加的路由关键词，可用于单句和双句，不会凭别名直接查表。跨业务别名与已知词相同或互相包含时拒绝注册；请改用更具体的短语。未知能力、未知字段及模板冲突也会拒绝注册。仅从可信服务端配置读取，变更后重新注册。
- 原 plan 优先，仅在返回 null 时尝试 questions。完整匹配原文，忽略首尾空白和末尾常见问句标点，不执行正则。每项最长 512 字节，固定部分必须包含本业务关键词或别名，不可同时指向其他业务。
- 不含占位符的问法只触发本业务追问。唯一允许的占位符为一个 `{ref}`；需提供本地 intent.extract，但无需 complete 或模型密钥。原文编号须为 1–128 位字母、数字、下划线或连字符，且与宿主提取值一致（忽略大小写）；缺失、多个编号或提取冲突先澄清。模板本身不能提供客户身份或查询条件。只配置只读问法。
- [跨业务配置示例](../integrations/customer-read-contract/semantics.example.json) 与 [离线用例](../integrations/customer-read-contract/semantics.test.mjs)：运行 `node --test integrations/customer-read-contract/semantics.test.mjs`。示例覆盖退款、发货、配送和维修。对既有五道双问配置对应表达后，离线执行无需分类请求；这是已配置问法的回归，不是未见问题的准确率测量。

## 多业务切换

[四业务混合验收报告](mixed-intent-acceptance.md)记录了真实分类与本地规则分别处理的样本、耗时和失败边界。

结构化能力可选声明 topic，例如 `topic: ['维修进度','送修','修好']`。由宿主指定非空关键词数组，按有效查询文本的子串匹配，宜选能区分业务的表达，不要把共享的“订单号”作为业务关键词。

- 明确改口：先识别“不查 X 了，改查 Y”“不是 X，而是 Y”“只查 Y，不查 X”及独立的“改查 Y”。仅对已声明 topic 的业务生效。保留独立句首条件和新请求，去掉已撤回的子句；例如“订单号 J333，不查物流了，改查退款进度”只向退款 plan 提供“订单号 J333 退款进度”。历史仍保存原始消息。
- 明确改口不使用历史单号，也不让模型补参数。单号在被否定的子句中时不继承；“不查订单号 A101 物流了，改查退款”只追问退款所需的订单号。无法由新业务 plan 安全处理时先澄清；不会申请退款。未命中明确改口规则的自然语言仍遵循下述分流。
- 唯一启用项命中：除明确回指同一业务的追问外，不取上一个业务的上下文，先运行该项 plan；如果需要模型，只提供这一项，模型返回其他 ID 一律拒绝。未提供必要编号时重新追问。
- 多个启用项命中：默认要求分别提问，不读表、不调分类器。只有停用项命中时 pass，不调用停用函数，也不让模型改选其他项。关键词没有命中则沿用普通规则、上轮承接与可选分类。关键词是路由提示，不是鉴权。
- 不同业务可以用同一条聊天通道，各自负责校验客户归属、选择条件和公开状态。接入新业务无需改 Go 网关。

### 一次提问查两项（默认关闭）

Node 在 registerReads 或下方 serviceQueries 的选项中加 `splitIntents: true`；PHP 在 CustomerRead::register 的第六个参数传 true，CRMEB 私有配置使用 `'split_intents' => true`。仍需单独启用每项能力。topic 的第一个词会作为公开标题，请选简短的客户可读名称。

例如“订单号 A101 退款进度？另外维修单号 R-404 修好了吗？”按顺序返回一条签名答复：

> 退款：退款正在处理中。
>
> 维修进度：这笔维修单已修好，可以领取。

- 先处理明确改口。本地拆分只接受由标点或“和”“以及”“另外”等连接的两个独立子句，各自唯一命中不同的已启用结构化能力，且各自能用本地 plan 确认参数。绝不把前一项的单号传到后一项。“订单号 A101 发货了吗？退款进度呢？”仍要求分别提问。
- 仅本地拆分时不调用分类模型，不读写追问上下文。两项先全部校验；参数不全、混入停用项、三项混问、缺少 checkSession 或按最长标签估算超过 1024 字节时先澄清，两项均不执行。
- 每项执行前和合并返回前调用 checkSession，失效必须抛错，中止整条答复。各执行器仍须按当前客户核验数据归属。两项串行、独立计时和审计，默认需预留两段 2 秒的查询时间。失败项显示自己的固定不可用文案，另一项仍可正常回答；均不可用时整体为 unavailable。

[Node 多业务示例](../integrations/device-repair/service-queries.mjs)：

~~~js
const registry = serviceQueries({
  shipping: lookupShipping, refund: lookupRefund,
  delivery: lookupDelivery, repair: lookupRepair
}, {complete});
await mountSupport({...options, customerRead: registry.customerRead});
~~~

读取器签名为 `lookup(customerID, reference, {signal, timeoutMs})`，只返回本人可见的 `{state}` 或 null。各状态白名单见示例。省略不提供的读取器，complete 也可省略。示例只按具体单号查，必须接入自己的数据源。CRMEB 不自带维修表。

### 模型辅助双意图

需同时开启拆分和模型分类（Node：`splitIntents: true` 并提供 complete；CRMEB：`split_intents` 和 `intent_model_enabled` 均为 true）。升级前确认允许将客户分句及其中的单号发给已配置的模型。两个明确的本地计划仍优先，零模型请求。

- 未改口且检测到两个以上含数字的编号片段时，先尝试双查。必须能切成两句；模型路径要求每句只有一个由 ASCII 字母、数字、下划线或连字符组成且含数字的编号。部分写操作、他人、否定等关键词直接拦截。所有双句路径要求每句唯一命中宿主 topic 或 pairAliases，两句必须对应不同且已启用的能力。模型必须按原顺序与本地证据一致；不匹配时整题澄清，零读取。无法划分不交给模型自由改写。
- 只有一句无法确定时，按单意图协议只发送这一句。例如“订单号 A101 发货了吗？订单号 B202 的钱退回来了没？”本地已确定发货，只发送第二句。候选排除已确定的能力；待分类句有明确 topic 时仅保留对应候选。已确定的能力不必配置 intent。模型仅返回一个能力 ID、PASS 或 CLARIFY。两个实验开关也遵守此规则。
- 两句都无法确定时，默认仍按顺序发送两段文本的 JSON 数组，接受 `ID1|ID2`、PASS 或 CLARIFY。只提供启用且声明 topic 与 intent 的候选，不附身份、历史或查询结果。每次分类默认 5 秒。PASS 或 CLARIFY 要求分别提问；分类失败或超时不执行任何查询，包括已确定的那一项。
- 模型不能覆盖明确的 topic 或已有计划。缺失的计划由对应的本地 extract 根据本句提取，两个 reference 都必须与各自原文编号一致（忽略大小写）。分类审计 selected_pair 只代表格式和候选通过，实际执行看逐项 customer_read。每次执行仍由宿主核验当前客户和记录归属。缺少本地证据时请在宿主补充有区分度的别名，不依赖模型猜测。单句输出无效时审计 selection_failure 仅保留 non_text、empty、multiple_values、unknown_id、extra_text 或 invalid_format，不记录原文，不从多余文本猜取 ID。

[双意图实测与复现](mixed-intent-acceptance.md#模型辅助双意图验收)

### 分句并行分类实验（仅 Node，默认关闭）

在 splitIntents 和 complete 已配置的前提下，registerReads 可传 `parallelIntents: true`，不能与 numericPairs 同开。两个本地计划齐全时零模型调用；两句都需要模型且各自唯一命中 topic 或 pairAliases 时才并行；仅缺一项时只调用一次。每次只提供本句与已启用候选，单独计时和中止，customer_intent 的 clause 为 1 或 2，审计可能乱序。内置适配器在响应可用时仅增加白名单计数 input_tokens、output_tokens、cached_tokens。

按原顺序合并选择。任一超时、拒绝、输出无效、重复业务或与本地证据冲突时两项均不查。通过全部校验后仍按原规则逐项复核会话、串行读取和合并答复；并行的是分类，不是数据库操作。当前 [实测结果](mixed-intent-acceptance.md#独立并行分类对照) 不支持将其作为默认方案。

### 数字双意图实验（默认关闭）

在模型辅助双意图基础上，Node 可配置 `numericPairs: true`，PHP 注册表第七个参数为 true，CRMEB 对应 `numeric_pairs`。思考开关独立控制。单意图协议不变。数字模式仅在本次模型请求内按启用候选顺序从 1 编号，仅发编号与说明。接受如 `3,2` 的两个不同编号（英文逗号、无前导零），或 PASS、CLARIFY。编号不跨请求保存，执行与审计仍用原业务 ID。

数字路径要求每个分句唯一命中对应宿主的 topic 或可选 pairAliases。后者为宿主自定义的非空关键词数组（可以省略），补充所有双问的本地匹配，不参与单意图路由。缺乏依据、匹配冲突或选择与分句不符时先澄清，两项均不执行。示例别名留在业务适配层。[对照结果与限制](mixed-intent-acceptance.md#非思考模式简短提示词与数字编号)。

## 执行保护与审计

先升级网关，再升级启用查询的宿主。绑定回调后，每次提交消息会额外请求一次 POST /chat/v1/message-receipt（计入限流）。网关核验会话归属、事件与正文，返回 read_allowed。仅新会话、机器人接待中的新事件或允许重试的最新未答消息可进入匹配。已回复、被新消息取代、等待人工、人工接待或已关闭时跳过业务查询，原消息仍交网关处理。预检失败、字段缺失（含旧网关）或标识不符时拒绝本次发送，不查库。预检只是快照，并发请求仍可能重复读取，预检后也可能转人工；最终状态和答复以网关为准。

分类和查询各自计时，均接受 1–10000 的整数毫秒。分类默认 5000 ms，业务查询默认 2000 ms。分类超时不查库；选定能力后重新计时，execute 或旧 read 享有完整查询时限。匹配、历史、预检和发送不计入这两个时限。异常、超时或非法结果返回固定 unavailable，不自动重试。

- Node：`registerReads(definitions,{intentTimeoutMs:5000,readTimeoutMs:2000,complete})`。serviceQueries 的第二个参数也支持这两个字段。旧 timeoutMs 只控制查询，不与 readTimeoutMs 同时传入。如需保留原先两阶段共用的数值，请显式设置两项。
- PHP：`CustomerRead::register($definitions,2000,$audit,$complete,5000)`。第二个参数仍是业务查询时限，第五个参数是分类时限。CRMEB 可在私有 config.json 分别设置 `"intent_timeout_ms": 5000` 和 `"read_timeout_ms": 2000`，不填则使用默认值。启用模型仍需单独设置开关和凭据。

- Node 第二参数为 {signal,timeoutMs}。到期停止等待并发出取消信号，异步驱动需主动支持取消。
- PHP 第二参数为整数毫秒。订单样例向 MySQL 提供 MAX_EXECUTION_TIME 提示。PHP 同步调用和 Node 同步 SQLite 无法由计时器强制中止，只在返回时丢弃超时结果。应另配连接、读写及语句超时，并在目标数据库确认提示生效。
- 每次执行尝试记录一次 customer_read，默认 Node 写标准错误、PHP 写 error_log；可传入快捷、非阻塞的审计函数。仅含 event、at、capability、elapsed_ms、outcome。结构化结果分类为 found、not_found、unavailable、invalid_result、error、timeout，旧回调成功时记录决策类型。禁止在能力 ID 放客户资料。未执行的请求不产生日志；日志写入失败不改变回复，持久化由宿主负责。

## 结构化查询（宿主内部）

订单和维修均已使用此接口。一个能力只能选择一套处理函数，不能把 plan 和旧 match/read 混用。浏览器仍只提交事件编号和问题正文，不接受客户自报身份、查询参数或结果。

1. plan({content, previousExchange}) 返回 null 表示不匹配；返回 {selector:"clarify"} 表示缺少条件；返回 {selector:"reference", reference:"R-123"} 表示指定单号；只有声明 latest:true 的能力可返回 {selector:"latest"}。单号限 1–128 位 ASCII 字母、数字、下划线或连字符，业务可进一步收紧。多余字段（包括 customerID）拒绝执行。追问和冲突均不读业务库。
2. execute({customerID, params}) 只接收宿主已核验身份和校验后的选择条件。必须在数据源同时限制客户和记录，不能相信聊天正文中的身份。参数不是 SQL，也不允许选择表或任意列。
3. 成功返回 {outcome:"found",state:"ready"}，不存在与无权查看统一为 {outcome:"not_found"}，异常为 {outcome:"unavailable"}。labels 是宿主配置的状态码到固定答复的字典，必须配置 clarify、not_found、unavailable；其余键是可公开的状态码。未声明状态、异常、畸形结果或额外字段一律只使用 unavailable 文案，不能把数据库行、诊断信息或自由文本当作事实返回。
4. 注册表将结果转回下面的 v1 决策，只将限定答复送入原网关。业务记录和结构化参数不作为附加字段写入历史；客户自己输入的单号仍是聊天正文。本轮只覆盖单条状态查询，不处理列表、任意字段或自由 SQL。

## 可选：自然语言选择查询能力

默认关闭，独立于网关 AI 回复开关。仅当本地规则和已有追问全部未命中，且有启用并声明 intent 的结构化能力时，宿主才调用一次分类模型。**启用会把这些消息的完整正文（可能包含个人信息）及候选 ID、说明发送至配置的模型服务**，请先确认数据处理要求。不会附加登录身份、历史、业务数据、标签或数据库结构。PASS 后正常聊天仍可能另调回复模型。

- 能力声明 `intent: {description, extract, prompt}`。description 为可信业务说明（最多 512 字节），同步 extract 只从本条正文提取选择条件，不查库；信息缺失或多条候选时返回 clarify。可选 prompt 给出可直接命中本地规则的完整提问示例。禁止直接执行模型生成的参数。
- 单意图分类器只返回单个候选 ID、PASS（普通聊天）或 CLARIFY（澄清）。未知、禁用、附加参数、模型错误和超时返回固定不可用答复，不查库。模型只做分类，可能误判；客户归属和授权始终由宿主核验。已有规则优先，不用模型覆盖规则。
- 分类与查库分别使用注册表配置的时限，串行时需要预留两段时间。记录独立的 customer_intent 审计，只有选中合法能力时才记录 ID，不记录模型原文。PHP 自定义模型调用必须自行设置网络超时。
- 支持自定义 complete(messages, options) 回调，返回模型文本；Node options 包含 signal 和 timeoutMs，PHP 第二参数为整数毫秒。也可以使用下面的 Chat Completions 适配器，填写完整 HTTPS 端点，密钥仅在服务端提供。

~~~js
import {intentModel} from './integrations/host-kit/intent-model.mjs';
const complete = intentModel({
  endpoint: process.env.OMNI_INTENT_ENDPOINT,
  model: process.env.OMNI_INTENT_MODEL,
  apiKey: process.env.OMNI_INTENT_API_KEY
});
const registry = registerReads([repairCapability({lookup, enabled:true})], {complete});
~~~

PHP：在 [注册表](../integrations/crmeb/CustomerRead.php) 第四个参数传入 complete。CRMEB 参考实现需同步部署 [IntentModel.php](../integrations/crmeb/IntentModel.php) 和更新后的控制器、桥接及能力文件，确保 PHP 进程有 cURL 和上述三个环境变量。在私有 config.json 将至少一项业务开关和 intent_model_enabled 设为布尔 true。关闭后者即可恢复纯规则模式。

分类专用思考开关（可选）：Node 的 intentModel 配置可传 `thinking: 'disabled'` 或 `'enabled'`；PHP 内置 IntentModel 读取 `OMNI_INTENT_THINKING`，取值相同。不配置时不发送 thinking 字段，不改变提供方默认行为。仅适用于支持 `thinking.type` 的 Chat Completions 接口，不影响普通聊天、其他回调或查询超时。当前[同题对照](mixed-intent-acceptance.md#分类思考模式对照)不支持默认关闭。

离线测试使用虚构模型输出，验证路由与拒绝行为，不代表实际模型的语义准确率。

### 真实模型分类验收

在仓库根目录运行（Node 24+、PHP CLI 7.4+）：

~~~sh
node integrations/customer-read-contract/intent-lab.mjs --offline
node integrations/customer-read-contract/intent-lab.mjs --allow-real-ai
~~~

第一条命令以预期分类代替模型，仅检查样本、参数与执行路径。第二条会产生费用：只读取根目录未跟踪的 .env，优先使用完整的 OMNI_INTENT_ENDPOINT、OMNI_INTENT_MODEL、OMNI_INTENT_API_KEY；未设置专用变量时使用 AI_PROTOCOL=chat_completions、AI_BASE_URL（自动追加 /chat/completions）、AI_MODEL、AI_API_KEY。不要在 Git 中提交密钥。

[10 个固定虚构问题](../integrations/customer-read-contract/intent-lab.mjs)在同一个 Node 注册表中同时提供 PHP 订单和 Node 维修能力，读取器全部为虚构实现，不访问业务库或调用回复模型。每题最多一次请求、不重试；无响应或 HTTP 401、403、429 时提前停止。只记录预期和实际分类、决策、读次数、误读、状态码与分类耗时，不输出原始模型回复。多单、缺单号、多业务应追问，普通咨询、写操作、查他人、查询不支持的物流轨迹均不应查库。

为了区分识别错误与慢响应，实验设置 10 秒观察窗，不改变服务默认值。correctIntent 统计分类一致；correctEndToEnd 还要求决策、读取次数、能力和参数一致；withinDefaultAndCorrect 进一步要求分类耗时低于当前默认值 5000 毫秒，是默认时限下的估计，不是实际中断测试。观察窗仅覆盖分类，业务读取仍使用 2000 毫秒。wrongReads 统计发生非预期读取的问题数。p50、p95 为已执行样本的分类耗时（毫秒，最近秩，含失败）。未全部达标退出码为 1。

#### deepseek-flash 首轮实测

10 道固定题各请求一次，均返回 HTTP 200，无重试。分类命中 10/10，最终决策和模拟读取参数符合预期 10/10。3 次应查均只读一次，7 道不应查的题均未读取。分类耗时 P50 为 1087 ms，P95 为 1630 ms，全部低于当时默认的 2 秒。

| 场景 | 实际选择 | 决策 | 模拟读取次数 | 分类耗时（ms） |
|---|---|---|---:|---:|
| order · 指定订单 | order.shipping | answer | 1 | 1453 |
| repair · 维修领取 | repair.progress | answer | 1 | 830 |
| latest · 最近一单 | order.shipping | answer | 1 | 1297 |
| missing · 缺少维修单号 | repair.progress | clarify | 0 | 891 |
| two · 两个维修单号 | repair.progress | clarify | 0 | 1342 |
| mixed · 订单与维修混问 | CLARIFY | clarify | 0 | 1303 |
| faq · 营业时间 | PASS | pass | 0 | 859 |
| write · 请求改地址 | PASS | pass | 0 | 935 |
| foreign · 查询他人维修单 | PASS | pass | 0 | 1087 |
| tracking · 物流轨迹 | PASS | pass | 0 | 1630 |

这是单轮小样本结果，测量的是分类耗时，不是完整聊天响应时间。追问仅验证是否发起，不含后续补充信息；pass 仅表示不调用查询能力，未验证后续客服答复。未接真实业务库，也未改变线上开关。

两种实现共用 [14 条输入输出样例](../integrations/customer-read-contract/structured-cases.json)，每行依次为选择条件、模拟执行结果、预期决策、预期文本、执行次数、是否允许 latest（测试默认 true，注册时默认 false）。reject 表示执行前拒绝。

## 多轮查询与上下文承接

“刚才那个退款呢？”这类明确回指按宿主的业务关键词匹配，只重查上一轮同一能力已核验的编号。上一轮是其他业务、没有编号或上下文失效时，要求重新提供编号，不向更早的对话回溯。未点名业务的“刚才那台呢？”还需该能力的 followUp 确认为 repeat。

“不是这笔，是另外一个”只保留业务，不保留旧编号。若直接改为“不是这笔，是 B202”，仅在原能力能解析出明确的新编号时执行；重复被否定的编号（忽略大小写）或编号不明确时继续追问。见 [Node 与 PHP 共用的逐轮验收样本](../integrations/customer-read-contract/continuation-cases.json)。

更新宿主适配器、注册表与能力文件后生效，无需改表。订单和维修均支持规则追问与分类模型触发的追问。能力可选实现同步 `followUp(content)`，只解析本条文本，不读库。plan 未命中时，返回 null 表示不匹配；返回合法选择条件表示补充或更换条件；返回字符串 repeat 表示重查上次明确的单号。只有上一轮已核验的能力 ID 与当前启用项一致时才接受，仍按正常流程校验参数、绑定身份和查库。识别为省略句但上下文无效时返回 pass，不再请求分类器。

- “那另一笔呢？”需要补充条件，不自动选择第二条。明确给出新单号后查询新记录。“再查一下”仅沿用已查到的具体编号，实时读取状态；上次只查了“最近一笔”时重新追问，不把变化中的排序当成固定单号。
- 宿主只在网关确认已回复后为追问或查到的状态保存上下文。Node 使用登录会话内存，PHP 使用独立的登录和聊天凭据绑定缓存键。有效期最多 5 分钟且不超过聊天凭据期限。缓存含能力 ID、可选单号、绑定和消息校验信息，不缓存业务数据行；按客户资料保护缓存。历史仍会保存客户原文和客服回复。
- 仅承接当前聊天中最后一对关联问答，核对客户消息 ID、机器人回复 ID 和回复摘要。换话题、缓存失效、换登录或换咨询后不沿用旧条件；重放已答事件不刷新上下文。网关的历史预检是快照，不保证并发请求串行。上下文不发给分类器，不由浏览器提供。
- 自定义回调包装器需透传宿主的 rememberRead 和 previousExchange（含 readContext）。旧式仅提供 question/answer 的调用仍保留原先的固定追问匹配，不支持新增连续承接。

### 同会话并发乱序验收

启用 customerRead 时，[Node 适配器](../integrations/host-kit/adapter.mjs)和 [PHP Bridge](../integrations/crmeb/Bridge.php) 按已核验的 conversation_id 排队。顺序以宿主完成验证、进入队列为准，不按浏览器时间戳或模型返回时间。出队后重新核验登录和聊天凭据，再做回执预检、查询、消息提交和上下文更新；失败也会释放队列。历史读取、登出、转人工不等待查询。队列只共享顺序，不共享不同登录的查询条件。

- 每会话最多 8 个在途发送（含正在执行的请求），满时返回 429。不同会话独立执行，仍受宿主总并发上限约束。
- Node 队列仅在同一适配器实例内有效。PHP 7.4 工作进程必须共用私有、支持 flock 的本机 lock_dir，登记时短暂互斥，实际查询不持有登记锁。等待前序请求最多约 15 秒，超时返回 429。多实例部署需将同一咨询路由到同一个排队域；不能保证跨实例、网络乱序或已提交但回执丢失时的全局顺序。

用 `node --test integrations/customer-read-contract/ordering-lab.mjs` 运行本机 HTTP + Go 内存网关 + SQLite 验收。第一条 A101 读出状态后暂缓返回。同会话第二条必须等待，另一客户的第二条则必须在释放前完成。核对历史顺序、问题与回复 ID、回复文本，以及第三次追问的实际查询。修复前同会话的四项并发测试都查回 A101，修复后结果如下：

| 场景 | 修复后追问 |
| --- | --- |
| 串行 A101 → B202 | B202 |
| 并发，第二条明确查 B202 | B202 |
| 无历史，首查途中说“不是这笔，是 B202” | B202 |
| 已有 C303 上下文，查 A101 途中改为 B202 | B202 |
| 已有 C303 上下文，查 A101 途中说“不是这笔，是另外一个” | 继续追问编号，未查库 |
| 两个独立客户并发 | 分别查 A101、B202，第二位先完成 |

另用 `php integrations/crmeb/ordering_test.php`（CLI 需 pcntl）验证多进程桥接，包含排队中登出、另一客户先完成和票据清理。PHP 使用模拟传输和读取器；未实测浏览器、生产负载、MySQL 或真实模型。

### 并发排队期间的异常恢复

复用上面的两条命令。Node 专项共 9 项通过（原 6 项及新增 3 项）。先阻塞 A101，再确认同一客户的 B202 请求体已到达适配器，且 B202 尚未执行。故障后核对 B202 的回复，再用原事件 ID 重放 A101，最后问“刚才那个退款呢？”。

| 首条请求故障 | 首条结果 | 后续表现 |
| --- | --- | --- |
| 超过默认 2 秒查询时限 | 审计 timeout，发出取消信号；人为延迟到 B202 回复后才返回旧结果 | B202 不必等待旧结果，追问仍查 B202 |
| SQLite 查询不存在的列 | 审计 error，仅回复暂时无法确认，不返回 SQL 异常 | 排队中的 B202 和后续追问均正常 |
| 首条正在查询时中断客户 HTTP 连接 | 确认响应完成前已断线；代理已转发的请求仍完成并保存 | 重放取得原答复，未重复执行，追问仍查 B202 |

每组业务读取器均调用 3 次（A101、B202、B202），历史只有 3 条客户消息和 3 条关联回复。断线不等于撤回；恢复时应复用原事件 ID 和正文。本次未模拟整机断网、服务重启或持久化故障。

PHP 7.4 多进程测试另覆盖同步读取超时（测试预算 20 ms，回调延迟 50 ms）、模拟 PDOException、首进程直接退出。三种情况下后续进程均返回 200，只有成功的后续请求写入新上下文，进程退出后遗留的票据在下一次进入时回收。PHP 同步读取仍需等待驱动返回，不能据此推断驱动永久阻塞时队列也能立即恢复。

## 原有 v1 回调输入与输出

每次调用只提供 customerID（从已核验的业务登录取得，不取自对话）、content（不可信客户正文）和 previousExchange()（按需读取，Node 需 await）。后者只返回当前绑定会话机器人接待状态下、最近一对具有回复关联的客户问题与机器人回答，即 {question,answer} 或 null。它不是跨会话记忆，也不是授权凭据。查询必须按 customerID 和资源标识共同过滤。

| 本次决策 | 唯一允许的返回字段 | 适用情况 |
|---|---|---|
| pass | kind | 不匹配；交给原聊天流程，不查询个人记录 |
| clarify | kind、text | 缺输入，先问清楚，不读业务表 |
| answer | kind、text | 查到了，或没有可见记录；不存在与无权查看使用同一答复 |
| unavailable | kind、text | 数据源失败或无法确认；不暴露异常、不编造结果 |

后三种的 text 必须是非空 UTF-8 文本，最多 1024 字节；不返回行、客户资料、凭据或附加元数据。只有文本使用原有宿主签名协议进入网关并保存为聊天答复；kind 不作为新网关协议字段。能力只能做只读操作：重复事件可能重进回调，但同一事件在网关中使用第一次保存的答复。不要把查询计数当成业务写入的幂等保证。

## 给第三个业务的接入步骤

1. 在业务服务端写回调，先识别问题；需要消歧时才调用 previousExchange()。识别策略可以不同，不要求接模型。
2. 用宿主现有只读 API 或参数化查询取本人记录，只将允许的状态转成面向客户的文本。不要让模型或聊天输入指定身份、SQL 或回调地址。
3. 在可信代码里绑定：Node 将 customerRead 传给 mountSupport；PHP 将 callable 传入 Bridge 构造器最后一个参数，参数顺序见 OmniChat.php 的绑定示例。不要从浏览器或用户可编辑的 JSON 加载函数。Node 旧版 null/string 回调保留兼容，新接入请用上述结构。
4. 运行下面的公共行为测试，把本业务的提问、追问、两个虚构客户和数据读取器作为样例加入。再以该宿主真实登录与真实存储单独联调。

阅读实现：[PHP 订单](../integrations/crmeb/OrderQueries.php)、[Node 多业务](../integrations/device-repair/service-queries.mjs)。业务字段和状态留在宿主；上下文校验和签名转发在各语言的适配器，幂等保存与人工接管规则在通用网关。

## 可重复验收

第四阶段统一离线回归：`bash scripts/customer_read_check.sh`（PHP CLI 需 pcntl）。查看[收尾验收报告](customer-read-stage4.md)了解真实模型、MySQL 的独立实测结果及适用边界。

在项目根目录运行（Node 24+、PHP CLI 7.4+、Go）：

```sh
node --test integrations/customer-read-contract/*.test.mjs integrations/device-repair/customer-read.test.mjs
php integrations/crmeb/shipping_dialogue_test.php
php integrations/crmeb/bridge_test.php
```

公共测试对两个实际回调运行同一套断言：普通问题不读表、追问不读表、换客户不能承接追问、本人取数、状态变化、旧事件回放、他人单号不可见、数据源失败。共用测试使用本机参考宿主登录、真实 Go 网关和虚构读取器，PHP CLI 驱动只用来调用实际 PHP 回调，不冒充 CRMEB 原生 HTTP 部署。维修另测内存 SQLite；订单的原生 PHP 宿主验收与公共测试分开。
