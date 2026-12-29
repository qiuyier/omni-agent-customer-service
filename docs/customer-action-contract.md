# 客户业务操作注册（5.1–5.10）

真实业务适配的首个设计样例：[6.1 CRMEB 未支付订单取消](crmeb-unpaid-cancellation-design.md)。仅分析边界，未接入真实执行。

接入方在自己的服务端声明可以提供哪些业务操作。每个宿主独立组装目录，不依赖 CRMEB、数据库或模型。与[只读查询](customer-read-contract.md)分开：查维修进度是查询，预约维修是操作。即使操作已启用，也不表示某位客户有权限办理。

## 示例

以下路径以仓库根目录为起点。两个示例均只读取元数据，不会创建预约。

~~~js
import {registerActions} from './integrations/host-kit/customer-action.mjs';

const actions=registerActions([
  {id:'repair.book',title:'预约维修',description:'为本人设备预约送修时间。',enabled:true},
  {id:'repair.reschedule',title:'修改预约',description:'调整本人的已有预约。'}
]);
actions.list();                            // 两条声明，按注册顺序
actions.findEnabled('repair.book');         // 启用项的描述
actions.findEnabled('repair.reschedule');   // null，默认关闭
~~~

~~~php
require_once 'integrations/host-kit/CustomerAction.php';

$actions=\OmniChat\CustomerAction::register([
    ['id'=>'repair.book','title'=>'预约维修','description'=>'为本人设备预约送修时间。','enabled'=>true],
    ['id'=>'repair.reschedule','title'=>'修改预约','description'=>'调整本人的已有预约。'],
]);
$actions->list();
$actions->findEnabled('repair.book');
$actions->findEnabled('repair.reschedule'); // null
~~~

## 注册契约

| 字段 | 规则 |
| --- | --- |
| id | 必填，同一操作目录内唯一，含关闭项。小写英文字母开头，后续仅限小写字母、数字、点、下划线、短横线，共 1–64 字符。 |
| title | 必填，简短操作名称，最多 128 个 UTF-8 字节。 |
| description | 必填，说明办理对象及业务目的，最多 512 个 UTF-8 字节。 |
| enabled | 可选，必须为布尔值，缺省 false。 |
| parameters | 可选，参数声明列表，见下文。 |

- 输入为列表，允许空列表。文本不能全为空白或包含控制字符。未知字段、非法值、重复 ID 都使整次注册抛错，关闭项同样校验。Node 抛 TypeError，PHP 非法条目抛 InvalidArgumentException。
- list() 仅供宿主检查配置，含停用项。findEnabled(id) 精确匹配，未知、停用或非字符串均返回 null。输出只含上述声明字段和固定的 kind: "action"。不要仅根据 ID 混合查询与操作目录。
- 修改输入或列表不会改变已组装的目录。启停时由宿主重新组装并替换实例。不要把用户输入、模型输出或浏览器 JSON 作为注册来源。名称和描述中不得包含凭据或客户数据。
- 注册表不包含执行函数、自动分发、权限判断、客户确认或写入接口。既有聊天和只读查询行为不变。不得把 findEnabled 的结果当成执行指令。

## 5.2 参数与结果协议

例如场地预订，在服务端声明以下操作（Node 和 PHP 采用相同字段）：

~~~json
{
  "id": "room.reserve", "title": "预订场地", "description": "为本人预约场地", "enabled": true,
  "parameters": [
    {"name": "room", "type": "string"},
    {"name": "slot", "type": "enum", "choices": ["am", "pm"]},
    {"name": "guests", "type": "integer"},
    {"name": "projector", "type": "boolean", "required": false}
  ]
}
~~~

将上述可信声明记为 definition。以下调用只验证数据：

~~~js
const registry=registerActions([definition]);
registry.prepare('room.reserve',{room:'R-101',projector:false});
// {action:'room.reserve',status:'missing_parameters',params:{room:'R-101',projector:false},missing:['slot','guests']}
registry.validateResult('room.reserve',{action:'room.reserve',status:'pending',reference:'P-123'});
~~~

~~~php
$registry=\OmniChat\CustomerAction::register([$definition]);
$prepared=$registry->prepare('room.reserve',['room'=>'R-101','slot'=>'am','guests'=>2]);
$result=$registry->validateResult('room.reserve',['action'=>'room.reserve','status'=>'pending','reference'=>'P-123']);
~~~

- parameters 为最多 32 项的列表。name 以小写字母开头，仅限小写字母、数字、下划线，最长 64 字符，不得重复。保留 constructor、prototype、customer_id、user_id、uid、actor_id、confirmed。身份和确认状态不能从客户参数推断。
- required 默认为 true。string 是最多 512 字节的非空白文本，不含控制字符；integer 是 ±9007199254740991 范围内的整数；boolean 只接受布尔值；enum 必须提供 1–32 个不同的 choices，每项为最多 128 字节的文本，精确匹配。其他类型禁止 choices。
- prepare 接收扁平字段，保留 0 和 false，不做类型转换。缺必填项时按声明顺序返回 missing；齐全时 status 为 ready，missing 为空列表。PHP 输入用关联数组，输出 params 用对象以确保空值序列化为 {}。未声明 parameters 的旧操作只接受空参数。ready 只表示格式齐全，不表示符合业务条件。
- 两个方法均拒绝未知或停用操作、非法值和多余字段。非法输入抛错，不自动补值、执行或重试。

### 宿主结果

validateResult 只接受可信宿主提供的结果，action 必须与预期 ID 完全相同。除 action、status 外只允许下表列出的字段：

| status | 额外必填字段 | 含义 |
| --- | --- | --- |
| awaiting_confirmation | 无 | 待确认，未执行 |
| pending | reference | 已受理，尚未完成 |
| succeeded | reference | 宿主报告完成 |
| failed | code | 宿主报告明确失败 |
| unknown | 无 | 结果不确定，须核实，不能直接重试 |

reference 是业务回执号，code 是稳定错误码，均为 1–64 位 ASCII 字母、数字、点、下划线或短横线，首位为字母或数字。不得传原始异常、凭据或客户隐私。此方法只校验形状，不验证回执真实性、具体请求归属或状态流转，不得把客户或模型生成的对象当作办理凭证。

## 5.3 自然语言操作意图识别

这是独立的宿主侧分类入口，不自动拦截现有聊天。首次接入使用上文的维修注册表，按需为操作配置短语。两个实现共用 [中文规则](../integrations/host-kit/action-intent.json)，部署时将该文件与识别器放在同一目录。

~~~js
import {createActionRecognizer} from './integrations/host-kit/action-intent.mjs';
const recognize=createActionRecognizer(actions,{aliases:{'repair.book':['预约修理']}});
await recognize('帮我预约修理'); // {kind:'action',action:'repair.book'}
~~~

~~~php
require_once 'integrations/host-kit/ActionIntent.php';
$recognize=\OmniChat\ActionIntent::create($actions,['repair.book'=>['预约修理']]);
$decision=$recognize('帮我预约修理');
~~~

| 输入示例（假定启用 order.cancel，名称为取消订单） | kind | 含义 |
| --- | --- | --- |
| 取消订单有什么条件？ | consult | 咨询规则 |
| 我的订单取消了吗？ | query | 查看已有状态，不直接查库 |
| 帮我取消这个订单。 | action | 提名操作，附 action ID，不表示执行或授权 |
| 不要取消订单 / 帮我取消他的订单 | clarify | 不选择操作，先澄清 |
| 你好 | pass | 交回宿主，未选择操作 |

- 只处理本条非空文本（最多 4000 个 UTF-8 字节）。按标题和每项最多 32 个别名匹配；别名是字面短语，不是正则。多个命中、疑似否定或混合请求采取保守处理。只有单个启用项和明确请求才可提名。未覆盖的同义表达可能退出或澄清，中文规则不是权限校验。
- 默认不调用模型。已匹配单个操作且有请求前缀、但仍含额外描述时可传入可信 complete 回调：Node 选项 complete(messages,{signal,timeoutMs})，PHP 第三个参数为 callable(messages,timeoutMs)。只发送该候选的 id、title、description 和本条原文，不发送参数定义、客户身份或聊天历史。原文可能含个人数据，启用前由宿主确认外发范围。
- 默认时限 5000 ms（Node timeoutMs，PHP 第四个参数；1–10000）。只接受单个候选 ID、CONSULT、QUERY、PASS 或 CLARIFY。失败、越界 ID、多值或超时返回 clarify，不重试；PHP 同步回调还需自行设置网络时限。
- 识别结果不含操作参数、执行回执或确认状态，不进行历史承接。不能将 action 当作执行指令，也不能将客户说“确认”视为有效授权。

## 5.3 办理意图定点复测：通过

调整共享分类提示：区分客户指定未来时段、递交新申请与询问已有安排。保留原有请求前缀和唯一候选限制，不因出现日期直接提名。Node 与 PHP 在模型返回候选 ID 时，额外检查询问、撤回、改口和犹豫等线索；命中则返回 clarify。该检查只约束模型提名，不能替代业务预检和确认。

复用首轮 10 条本地对照，真实模型组为上轮失败的 3 条原句和 7 条新问法。deepseek-flash 关闭思考，5 秒预算，10 次请求均 HTTP 200，无重试，响应校验 538–1045 ms，合计 1560 tokens。未接入执行或数据库。

| 组别 | 严格正确 | 明确办理命中 | 非办理误提名 |
| --- | --- | --- | --- |
| 本地 | 10/10 | 2/2 | 0/8 |
| 模型原失败题 | 3/3 | 2/2 | 0/1 |
| 模型新增题 | 7/7 | 2/2 | 0/5 |

同题对比：明早提交场地申请、周五下午预约维修从 0/2 提升至 2/2；“帮我弄下预约维修那件事”由咨询改为澄清。两次真实模型组并非完全同题，旧模型组其余 7 题仅做离线回放。新题也用于设计本地防误判规则，不是盲测。本次模型未误提名，不能据此保证任意新问法的误判风险不变。

额外强制分类器返回候选 ID：7 条非办理被本地拦截，2 条明确办理均保留。Node 与 PHP 7.4 同时通过原 40 条和新增 9 条检查。脚本只记录分类标签类别和最终决策，不回显模型原文。

复现：`node integrations/customer-action-contract/intent-lab.mjs --offline --focused`。省略 `--focused` 为原题集。改为 `--allow-real-ai` 每组最多 10 次付费分类请求。

## 5.3 首轮真实模型验收：部分通过

用[专项脚本](../integrations/customer-action-contract/intent-lab.mjs)固定 20 条与原 40 题不重复的虚构问法及预期，复用既有操作目录、别名和规则。Node 宿主，deepseek-flash 关闭思考，5 秒时限，每题独立。未接入执行、数据库或聊天历史。固定分类预演 20/20 只验证接线；真实轮 **17/20**，脚本按预期返回非零。

| 路径 | 严格符合预期 | 非办理误判为办理 | 明确办理识别正确 |
| --- | --- | --- | --- |
| 本地规则 | 10/10 | 0/8 | 2/2 |
| 模型兜底 | 7/10 | 0/8 | 0/2 |
| 合计 | 17/20 | 0/16 | 2/4 |

咨询和查询各 3 条均正确（其中各 2 条经过模型）。本批否定、改口均未提名操作。10 次真实请求全部 HTTP 200，无重试，响应校验耗时 527–908 ms，合计 940 tokens。未发生误提名不代表模型能可靠识别办理：本次模型组没有提名任何操作。样本少，不能推断线上误判率。

| 未通过的原句 | 预期 | 识别器最终输出 |
| --- | --- | --- |
| 帮我弄下预约维修那件事 | 澄清 | 咨询 |
| 帮我把明早的预订场地申请提交一下 | room.reserve | 澄清 |
| 麻烦给我预约维修就定周五下午 | repair.book | 查询 |

两条明确办理都带时间修饰。此次未保留模型原文，无法仅凭最终澄清区分模型主动澄清与非法输出回退，不能认定时间表达是根因。建议保留这三题作回归，再用新问法交叉验证，同时监控误提名及漏识别。

复现：`node integrations/customer-action-contract/intent-lab.mjs --offline`。显式改用 `--allow-real-ai` 才读取本地配置，最多发送 10 次虚构分类请求，可能产生费用。

## 5.4 多轮参数收集

宿主在 5.3 返回明确的 action 后创建一份服务端草稿。以下使用 5.2 的场地定义和注册表。binding 必须是宿主从已核验身份派生的非空、不透明绑定值，区分宿主、客户、登录会话和咨询轮次；不要使用浏览器传入的 ID 或原始凭据。

~~~js
import {createActionDraft} from './integrations/host-kit/action-draft.mjs';

const draft=createActionDraft(registry,'room.reserve',binding,{
  labels:{room:'场地',slot:'时段',guests:'人数',projector:'投影'},
  initial:{room:'R-101'}
});
draft.view(binding);                            // 请提供时段。
draft.reply(binding,'人数：3，投影：不需要');   // 仍缺 slot；保留 guests=3、projector=false
draft.reply(binding,'pm');                      // ready，尚未执行
draft.reply(binding,'人数改成4');               // 更新现有草稿
draft.reply(binding,'取消办理');                // cancelled，丢弃草稿
~~~

~~~php
require_once 'integrations/host-kit/ActionDraft.php';
$draft=new \OmniChat\ActionDraft($registry,'room.reserve',$binding,[
    'labels'=>['room'=>'场地','slot'=>'时段','guests'=>'人数','projector'=>'投影'],
    'initial'=>['room'=>'R-101']
]);
$first=$draft->view($binding);
$next=$draft->reply($binding,'时段：pm，人数：3');
~~~

- 5.2 的 prepare 校验初始值和每次更新。草稿返回 action、params、missing、status，并增加 next 和 prompt，按声明顺序询问第一项缺失的必填字段。labels 是可选的显示名称，也可作输入字段名，不得与其他名称或字段键冲突。
- 单独的值填写当前追问项；字段名加冒号、等号或“是”可以指定字段，逗号或分号分隔多项。“设备改成冰箱”指定修改目标；“改成冰箱”只指向上次单独填写的字段。重复字段、无效值或无法定位目标时返回 clarify，整句不写入。支持十进制整数，布尔值支持“是/否”“需要/不需要”“要/不要”和 true/false；枚举必须匹配选项。自由文本如“明天下午”保持原文，不解析日期、不核实可用性。
- “取消”“取消办理”“算了”“不办了”等独立表达只终止收集；不调用取消订单等业务接口。ready 后仍可指定字段修改或取消；“确认”不执行操作。取消后、绑定错误或连续 5 分钟未成功更新时只返回 inactive。查看、无效输入不续期。
- 草稿只存在实例中，不会自动接管聊天。由宿主在可信服务端保存、按咨询串行调用、及时销毁，不能用客户端历史恢复。只传入已路由到当前收集流程的回复，尤其是自由文本可能接收无关短句；换业务、转人工、登出、权限变化或重新装配注册表时主动丢弃实例。不要把内部 params 和绑定信息原样写入日志。此步骤不进行权限预检、业务确认、模型调用或写操作。

## 5.5 操作预检与权限校验

收集完成后，由宿主显式调用预检。以下以维修改期为例，草稿已注册必填字符串 ticket：

~~~js
const {status} = await draft.preflight(resolveSession, {
  action: 'repair.reschedule', target: 'ticket', allowedStates: ['scheduled'],
  authorize: canReschedule, lookup: readOwnTicket
});
~~~

~~~php
$result = $draft->preflight($resolveSession, [
    'action'=>'repair.reschedule', 'target'=>'ticket', 'allowedStates'=>['scheduled'],
    'authorize'=>$canReschedule, 'lookup'=>$readOwnTicket
]);
~~~

1. resolveSession(options) 每次从可信登录态读取 {customerID, binding}，登出返回 null。客户标识为非空字符串，binding 必须绑定租户、客户、登录代次和咨询会话，不能取自聊天、客户端参数或模型。授权后、查记录后均复核身份和草稿。
2. authorize(input, options) 按宿主权限判断，只有布尔 true 才查记录。input 为 {action, customerID, reference, params}，reference 取自 target 指定的必填 string 或 enum 字段。策略须与草稿操作匹配，状态白名单不可为空，配置无效抛异常。
3. lookup(input, options) 按可信租户、客户和编号共同限定查询，返回记录实际的 {customerID, reference, state}（均为字符串）或 null。不得把请求字段直接当成记录归属。宿主应使用只读连接，回调本身由宿主负责，不受 SDK 沙箱限制。

预检只返回 status，不回传记录或异常详情：

| status | 处理 |
| --- | --- |
| missing_parameters | 继续收集，不授权、不查记录 |
| inactive | 草稿过期、取消、预检中修改或身份不匹配，丢弃本次结果 |
| forbidden | 无办理权限，不查记录 |
| not_visible | 不存在、不属于本人或编号不匹配，统一提示“未找到可办理的记录” |
| blocked | 当前状态不在允许列表，包括未知状态 |
| unavailable | 超时、回调异常或返回格式无效，停止办理 |
| eligible | 当前符合条件，可进入后续确认；不代表已办理或已获得执行凭证 |

第三个参数为总预算（默认 2000 毫秒，范围 1–10000）。Node 的 options 为 {signal, timeoutMs}，PHP 用关联数组表示输入和结果，options 直接传剩余毫秒数。宿主需配置下游超时并响应取消，尤其 PHP 同步调用不能强制中断，超时返回的结果会被丢弃。预检不续期、不缓存、不写业务数据。将来执行时仍须在业务侧原子复核权限、归属和最新状态。

## 5.6 客户二次确认

需要让客户核对时，直接调用 requestConfirmation，内部会重新执行 5.5，不接受客户端传入的 eligible。只有通过预检才返回 awaiting_confirmation、prompt、confirmationID 和 expiresAt（毫秒时间戳）；其他状态沿用 5.5。普通 preflight 不生成卡。

~~~js
const card = await draft.requestConfirmation(resolveSession, policy);
if (card.status === 'awaiting_confirmation') {
  // 宿主向本人展示 prompt 和截止时间，将消息与 confirmationID 关联。
  await showCard(card);
}
// 后续收到对应回复时，currentActor 来自服务端实时登录态：
const result = draft.respond(currentActor, repliedCardID, message);
~~~

~~~php
$card = $draft->requestConfirmation($resolveSession, $policy);
if ($card['status']==='awaiting_confirmation') {
    $showCard($card);
}
// 后续处理回复，登出时 currentActor 为 null：
$result = $draft->respond($currentActor, $repliedCardID, $message);
~~~

- 卡片按声明展示操作标题及已填写的参数。宿主应按纯文本渲染，仅展示给本人，避免记录原文或收集凭证。有效期为 2 分钟，最多到草稿过期时间，不延长草稿寿命。
- 宿主将按钮或引用回复绑定到**实际展示的卡片**，不能用最新卡号替代旧回复的卡号。无法可靠关联时请客户重新核对。当前 actor 必须包含与预检一致的 customerID、binding，不能由客户提供。
- 只有独立的“确认”或“确认办理”（可带一个句号或感叹号）返回 confirmed 并关闭草稿；“取消”等返回 cancelled 并关闭草稿。两者均不写入业务系统，也不持久化确认。
- “编号改成T2”等修改沿用 5.4，返回 ready 后需重新调用 requestConfirmation 并展示新内容。含糊、否定或无效回复返回 clarify，不算同意。只要匹配卡号，该卡就会被消耗，不能再次确认。
- 到期返回 expired；卡号错误、重复确认或身份不符返回 inactive。过期但草稿仍有效时可以重新预检。直接调用 reply 或开始新预检也会作废旧卡。身份变化时宿主应销毁草稿。
- 这里只提供服务端接入方法，不自动接管聊天。confirmed 不是授权凭证，更不是办理成功；未来执行前仍须重新验证权限和业务状态。

## 5.7 模拟执行与幂等控制

只供虚构数据离线演练。默认未开启，不能传入任意业务写函数。示例沿用 5.5 的策略和 5.6 的消息关联，resolveSession、authorize、lookup 必须读取**当前**身份、权限和记录，不能固定返回出卡时的快照。模拟测试用内存数据提供这些读取。

~~~js
import {MockActionAdapter} from './integrations/host-kit/mock-action-adapter.mjs';
const simulation = new MockActionAdapter();
const draft = createActionDraft(registry, 'repair.reschedule', binding, {
  initial: {ticket:'T1'}, simulation
});
const card = await draft.requestConfirmation(resolveSession, policy);
// 展示卡片，收到客户回复后：
const answer = draft.respond(currentActor, repliedCardID, message);
if (answer.status === 'confirmed') {
  const result = await draft.executeSimulation(currentActor, repliedCardID);
}
~~~

~~~php
$simulation = new \OmniChat\MockActionAdapter();
$draft = new \OmniChat\ActionDraft($registry, 'repair.reschedule', $binding, [
    'initial'=>['ticket'=>'T1'], 'simulation'=>$simulation
]);
$card = $draft->requestConfirmation($resolveSession, $policy);
// 展示卡片，收到客户回复后：
$answer = $draft->respond($currentActor, $repliedCardID, $message);
if ($answer['status']==='confirmed') {
    $result = $draft->executeSimulation($currentActor, $repliedCardID);
}
~~~

- 确认不自动提交。宿主须保留同一草稿实例并传入实时可信 actor。只有匹配本人、会话及已确认卡号才能进入模拟执行；参数取自已确认的服务端草稿，不接受额外参数。卡片到期后不得首次提交。
- 首次提交前按原策略重新运行 5.5。权限撤销、记录不可见、状态不允许或身份失效会终止该次办理，不能在条件恢复后复用旧同意。提交前 unavailable 可以在有效期内再次调用，仍须重做校验。
- 同一卡号正在处理时重复调用返回 in_progress。模拟适配器以卡号为幂等键，核对操作、身份、绑定及参数，同键不同内容拒绝复用。成功和明确失败按 5.2 返回，重复请求只取原结果。
- 构造参数 success（默认）模拟成功，reject 模拟明确拒绝，lost_response 模拟已生效但响应丢失，unresolved 模拟一直无法核实。提交后异常返回 unknown；再次调用同一 executeSimulation **只查原回执**，即使过期也不重新提交。无法核实时保持 unknown，不应提示客户重新办理。
- 仅在当前内存实例内去重，不跨新确认卡、进程或重启；宿主结束演练时释放草稿和模拟适配器。模拟回执不表示真实业务成功。接入真实业务前，还需要业务侧持久化去重、原子权限与状态校验、可核对的回执和故障恢复。

## 5.8 操作记录持久化与故障恢复

本地模拟可选 [SQLite 表结构](../integrations/host-kit/simulation-journal.sql)。仅在新建的独立空库执行一次，每个实例使用自己的专用连接，指向同一台机器上的同一文件，不嵌套事务。确认号、客户标识、绑定、参数及结果以明文保留，**仅用虚构资料**。不要使用真实登录令牌、业务库或网络共享文件。默认不启用，不修改客服主库。

把 5.7 示例的 simulation 替换成下列实例。首次确认后照常调用 executeSimulation；宿主重启后可按原卡号调用恢复入口，无需重建确认卡。两者使用同一套处理逻辑。

~~~js
import {DatabaseSync} from 'node:sqlite';
import {SimulationJournal} from './integrations/host-kit/simulation-journal.mjs';
import {recoverSimulation} from './integrations/host-kit/action-draft.mjs';

const simulation = new SimulationJournal(new DatabaseSync(labFile));
// 重启后，由宿主提供当前登录身份、原卡号和可信策略：
const result = await recoverSimulation(registry, simulation, currentActor,
  repliedCardID, resolveSession, policy);
~~~

~~~php
require_once 'integrations/host-kit/ActionDraft.php';
$simulation = new \OmniChat\SimulationJournal(new PDO('sqlite:'.$labFile));
$result = \OmniChat\ActionDraft::recoverSimulation($registry, $simulation,
    $currentActor, $repliedCardID, $resolveSession, $policy);
~~~

- respond 先保存已确认快照，成功后才返回 confirmed。写入失败返回 unavailable，不派发。仅已确认记录可恢复；不保存聊天、未确认草稿或回调。宿主负责保存卡号关联、恢复时重新装配可信策略并主动调用，不自动扫描重放。
- 读取要求卡号、客户、会话绑定、操作及目标字段匹配。未提交的记录按保存参数重新预检，并在取得写锁后检查期限。预检暂时不可用允许重查；明确拒绝、过期和未知结果不会重新执行。已完成记录只返回原结果。
- 写事务使用 BEGIN IMMEDIATE，竞争者取得锁后重读结果。模拟生效记录与回执同事务提交；提交前崩溃会一起回滚，提交后丢失回复只需取回原回执。第二个构造参数可指定 5.7 的模拟模式，确认后以库内模式为准。
- 边界：只对同一确认号、同一 SQLite 文件内的模拟操作防重。预检在写锁外，不代表外部业务状态已锁定。不同卡号、跨机器服务以及真实外部 API 的副作用不在本轮保证范围内。

### 5.8 独立库验收

[进程级测试](../integrations/customer-action-contract/journal.test.mjs)使用 Node 24+、PHP CLI 和 PDO SQLite。每个用例新建临时目录与数据库，结束后清理，不读取业务数据库配置。

~~~sh
node --test integrations/customer-action-contract/journal.test.mjs
~~~

本轮 4 个 Node 和 4 个 PHP 子进程同时竞争，8 个结果的回执一致，模拟生效 1 次。分别在写入效果但未提交、已提交但未返回时强制终止子进程，恢复前后生效数分别为 0→1、1→1。另验证只读库确认失败、身份隔离、过期、权限撤销、明确失败和未知结果。

## 5.9 办理结果反馈与进度查询

接入点位于宿主服务端。执行返回时使用 feedback 生成客户提示；后续消息在 5.3 办理意图识别**之前**先交给进度查询。只有 kind=pass 才继续其他路由；kind=progress 时回复 prompt 并结束本轮，不能再转给模型、创建草稿或调用执行/恢复入口。确认卡按钮仍按 5.6 关联处理。

~~~js
import {actionFeedback,createActionProgress} from './integrations/host-kit/action-progress.mjs';
// readDB 是 5.8 同一模拟文件的独立只读连接，aliases 与 5.3 共用。
const progress = createActionProgress(registry, readDB, {aliases});
const feedback = actionFeedback(registry, expectedAction, executionResult);
// 后续客户消息：
const answer = progress(currentActor, message);
if (answer.kind === 'progress') return answer.prompt;
~~~

~~~php
require_once 'integrations/host-kit/ActionProgress.php';
$progress = \OmniChat\ActionProgress::create($registry, $readDB, $aliases);
$feedback = \OmniChat\ActionProgress::feedback($registry, $expectedAction, $executionResult);
$answer = $progress($currentActor, $message);
if ($answer['kind']==='progress') return $answer['prompt'];
~~~

- expectedAction 来自宿主确认上下文，currentActor 必须是服务端实时验证的 customerID 和 binding。使用支持 json_extract 的 SQLite，建议专用只读连接（PHP 可设置 PRAGMA query_only=ON）。仅查询当前客户、当前绑定下已确认的模拟记录，不接管聊天入口、不接真实业务库。
- “刚才办好了吗”“最近那笔办理成功了吗”按匹配范围内的最新确认记录回答；“现在处理到哪了”若有多笔则追问。支持操作标题、宿主别名及“编号 T1 的办理结果”等说法。编号取自预检目标字段，支持 1–64 位 ASCII 字母、数字及点、下划线、连字符，以字母或数字开头，不是内部卡号。多项目、混合重办请求需澄清，不猜测、不自动重办。
- succeeded、failed、pending、unknown 分别表示成功、失败、处理中、待核实。确认已保存但尚未执行时说明正在等待处理，不承诺已受理；未执行且确认过期时说明未办理。异常、无效回执和结果不确定时不建议重新提交。回执丢失后若库内已有成功结果，只读查询可返回该结果。
- clarify、not_found、inactive 分别提示补充条件、未找到记录、需要登录。客户提示不包含参数、内部编号、回执、错误码或原始异常。查询不会改变记录状态，无法单靠查询解决持续未知的结果。

## 5.10 全链路联合验收

**结论：第五阶段的宿主侧模拟办理链路通过离线验收。** 使用 Node 26.7.0、PHP CLI 8.5.10、PDO SQLite 与独立临时库。13 组对话各从 Node 和 PHP 启动一次，比较两端每轮的状态、提示、权限校验与读取次数、已确认笔数和模拟生效次数。含查询注册边界的综合离线回归共 92 项通过（含上述 13 项）。

[验收入口](../integrations/customer-action-contract/chain.test.mjs)驱动 [Node 测试宿主](../integrations/customer-action-contract/chain-worker.mjs) 和 [PHP 测试宿主](../integrations/customer-action-contract/chain-worker.php)。普通消息先查进度，未命中才交给正在收集的草稿或意图识别。卡片回复绑定实际卡号。测试中的 @execute、@recover 等是测试宿主控制事件，不是客户命令，不应暴露给聊天入口。

| 对话或故障 | 核验结果 |
| --- | --- |
| 维修改期 → 提供编号和时段 → 改为下午 → 回复旧卡 → 确认新卡 → 重启 | 旧卡与重复确认无效；只保存修改后的下午，跨进程恢复生效一次 |
| 咨询、否定、他人记录、记录缺失、无权、取消、疑问、过期、换账号 | 不产生已确认记录；权限拒绝时不再读取目标 |
| 确认后撤权或业务状态改变 | 执行前复检拦截，重启后不重提 |
| 模拟效果写入后、回执落库前强制结束测试子进程 | 事务回滚，进度查询不执行；恢复后生效一次，再恢复只读原结果 |
| 回执丢失、明确失败、持续未知 | 查回已成功的结果，或保持失败、待核实；复查不触发提交 |
| 取消场地预约后办理维修改期，填写中途查询前一笔 | 不串参数；多笔不明确时追问，按编号或项目查询正确 |
| 更换客户或登录绑定 | 无法查阅原记录；其他客户不能恢复原办理 |

首轮 12 组中 3 组因“再帮我查一下”被当成重复办理而误澄清。已限定放行明确的复查措辞，并保留“再帮我查一下，没成功就重新办理”的拦截。修正后补入事务中断对话，13 组均通过。

~~~sh
node --test integrations/customer-action-contract/chain.test.mjs
~~~

边界：本次验收的是测试宿主组合调用 SDK 的行为，使用本地意图规则和模拟适配器。未连接真实模型、真实业务接口或客户聊天页面，不证明外部业务系统可以原子防重。相同确认号的幂等保证不覆盖不同确认号。

## 离线验收

[进度与反馈测试](../integrations/customer-action-contract/progress.test.mjs)使用 5.8 临时库，核对 Node/PHP 共享问句、返回文案、身份隔离和重问行为，在只读模式下比对查询前后的操作记录及模拟生效记录。

[模拟执行测试](../integrations/customer-action-contract/execution.test.mjs)与 [PHP 验收](../integrations/customer-action-contract/execution-test.php)共享 [16 个场景](../integrations/customer-action-contract/execution.json)，核对提交与模拟生效次数，另测同键参数冲突。

[二次确认测试](../integrations/customer-action-contract/confirmation.test.mjs)覆盖两端共享的 16 个场景，另测 Node 预检乱序返回。

[预检共享用例](../integrations/customer-action-contract/preflight.json)用虚构订单和维修记录验证两端的状态及授权、读取次数；[测试入口](../integrations/customer-action-contract/preflight.test.mjs)还检查迟到的授权结果和重复预检。

[多轮收集用例](../integrations/customer-action-contract/draft.test.mjs)覆盖维修和场地两个宿主场景，共 23 个共享步骤，另测会话绑定、过期与快照隔离。

[40 条意图样本](../integrations/customer-action-contract/intent-cases.json)在两端共用，模型部分采用固定返回值，不代表真实模型准确率。

在仓库根目录使用 Node 24+ 和 PHP CLI 7.4+（含 PDO SQLite）：

~~~sh
node --test integrations/customer-action-contract/*.test.mjs integrations/customer-read-contract/registry.test.mjs
~~~

[共享用例](../integrations/customer-action-contract/registry.test.mjs)对 Node 和 PHP 传入同一批合法与非法声明，核对目录内容、字节边界、默认关闭、宿主隔离和查询边界。[PHP 检查](../integrations/customer-action-contract/registry-test.php)还覆盖非列表、非法 UTF-8 和拒绝执行函数。
