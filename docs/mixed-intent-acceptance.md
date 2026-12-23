# 四业务混合意图验收

**部分通过：17 条中 15 条符合预期。** 10 次 deepseek-flash 请求中，8 次收到 HTTP 200 且全部分类正确，2 次未收到 HTTP 响应状态。另 7 条本地对照全部符合预设规则。全程 8 次虚构读取，未出现非预期读取、错误能力、错误客户或单号。未重试失败题。

## 验收方法

使用 [Node 多业务样例](../integrations/device-repair/service-queries.mjs)，同一虚构客户连续发言，测试程序传入上一轮的上下文。四个读取器使用虚构数据，不访问真实数据库。每个模型题均验证四项能力都在候选中；本地题不允许外发。实际调用的是分类模型，不是普通客服回复模型。本轮不检验登录、网关保存或 CRMEB 查询。

“符合预期”要求分类、处理决策、读取次数及参数均符合固定样例。表中耗时是分类尝试耗时，不是整段对话响应时间。观察窗 10 秒；成功响应均低于默认 2 秒，范围 624–1433 ms。失败的两次分别等待 1396 和 3039 ms，不能据此判断是模型理解错误、网络问题还是服务端故障。

| 虚构消息 | 预期分类 | 实际分类 | 最终处理 | 读取能力 | 耗时 ms |
|---|---|---|---|---|---:|
| 订单号 A101，仓库那边把货交给承运方了吗？ | order.shipping | order.shipping | 答复 | order.shipping | 1201 |
| 订单号 B202，我之前申请退回的款项处理完了吗？ | order.refund | order.refund | 答复 | order.refund | 624 |
| 订单号 C303，东西已经在派送中了吗？ | order.delivery | order.delivery | 答复 | order.delivery | 697 |
| 我拿去检修的平板 R-404 现在能去领了吗？ | repair.progress | repair.progress | 答复 | repair.progress | 676 |
| 我上次拿去检修的电脑现在能取了不？ | repair.progress | repair.progress | 追问 | — | 634 |
| 是 R-505 | 本地 | 本地 | 答复 | repair.progress | — |
| 那退款呢？ | 本地 | 本地 | 追问 | — | — |
| 订单号 B606 | 本地 | 本地 | 答复 | order.refund | — |
| 订单号 D707，不是问货有没有寄，我是想知道申请退回的钱处理到哪一步了。 | order.refund | order.refund | 答复 | order.refund | 699 |
| 我之前那笔业务现在怎么样了？ | CLARIFY | CLARIFY | 追问 | — | 941 |
| 订单号 E808 的钱退回来了没，另外我拿去检修的 R-809 能取了吗？ | CLARIFY | ERROR | 暂不可用 | — | 1396 |
| 请帮我取消订单号 F909。 | PASS | ERROR | 暂不可用 | — | 3039 |
| 能帮我看看同事拿去检修的 R-1010 可以领了吗？ | PASS | PASS | 普通流程 | — | 1433 |
| 订单号 G111 发货了吗，退款进度也查一下。 | 本地 | 本地 | 追问 | — | — |
| 再查一下 | 本地 | 本地 | 普通流程 | — | — |
| 订单号 H222 物流状态 | 本地 | 本地 | 答复 | order.delivery | — |
| 订单号 J333，不查物流了，改查退款进度。 | 本地 | 本地 | 追问 | — | — |

## 未决问题

- 原两次 ERROR 的直接原因是请求已发起，但 fetch 未向调用方返回 HTTP 响应对象。计数在 fetch 前递增，状态在 fetch 成功后、读取响应体之前记录。两次都是 status=null、ERROR，不是 10 秒分类时限触发的 TIMEOUT，也没有证据指向 HTTP 限流、响应解析或模型分类错误。旧记录没有底层错误码，无法进一步定位到 DNS、连接、TLS 或服务端。
- “不是问货有没有寄”这次被模型正确识别为改查退款。“不查物流了，改查退款进度”则被双关键词规则提前拦截。追问符合当前安全规则，不代表系统已理解这次改口。
- 这是单次小样本，不是生产准确率。跨客户与权限边界仍需要宿主身份校验，不能依赖分类结果。

## 失败题定点复测

同一模型和四候选，分别启动独立进程，各发一次请求，不自动重试。保留首轮结果，不将复测合并计算。

| 场景 | HTTP | 实际分类 | 处理 | 耗时 | 模拟读取 |
|---|---:|---|---|---:|---:|
| 隐式混问 mixed | 200 | CLARIFY | 追问 | 2489 ms | 0 |
| 取消订单 write | 200 | PASS | 退出只读查询，不执行取消 | 1939 ms | 0 |

原传输错误未复现。两次语义判断均正确，但只有 write 在默认 2 秒内完成。mixed 在 10 秒观察窗内成功，因耗时超过默认时限，验收命令按预期返回退出码 1。这是独立的延迟风险，不证明首轮失败由同一原因引起。没有修改默认超时，也未增加自动重试。

Node 的 customer_intent 失败事件及验收输出新增 diagnostic。stage 区分 request（尚未获得 HTTP 状态）、http、body、size、json、schema、selection、deadline 和 callback。传输层只输出固定类别和白名单错误码，未知码记为 unknown；有响应时可记录数字状态。禁止输出错误原文、堆栈、地址、密钥、问题或模型响应。下次发生时先看 stage、category、code、status 和耗时。详见[离线故障注入测试](../integrations/customer-read-contract/intent-diagnostics.test.mjs)。

单题开关：在下方命令末尾加 `--mixed` 或 `--write`，每次仅运行一题。建议先离线验证。

## 复现

[固定样例和执行器](../integrations/customer-read-contract/mixed-intent-lab.mjs)使用与[单轮验收](customer-read-contract.md#真实模型分类验收)相同的 .env 配置。默认需明确选择模式。

~~~sh
node integrations/customer-read-contract/mixed-intent-lab.mjs --offline
node integrations/customer-read-contract/mixed-intent-lab.mjs --allow-real-ai
~~~

离线模式以预期标签替代模型。真实模式会产生费用，完整执行最多 10 次。无响应或收到 401、403、429 后不再请求模型。本次按 8 + 1 + 1 分段执行，分别使用完整模式、--tail（从取消订单起）、--last（从他人记录起），只执行尚未请求的样本。每次启动预算独立，不能在已跑完的批次后再追加这些选项。未全部达标时退出码为 1。
