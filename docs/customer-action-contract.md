# 客户业务操作注册（5.1–5.3）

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

## 离线验收

[40 条意图样本](../integrations/customer-action-contract/intent-cases.json)在两端共用，模型部分采用固定返回值，不代表真实模型准确率。

在仓库根目录使用 Node 24+ 和 PHP CLI 7.4+：

~~~sh
node --test integrations/customer-action-contract/*.test.mjs integrations/customer-read-contract/registry.test.mjs
~~~

[共享用例](../integrations/customer-action-contract/registry.test.mjs)对 Node 和 PHP 传入同一批合法与非法声明，核对目录内容、字节边界、默认关闭、宿主隔离和查询边界。[PHP 检查](../integrations/customer-action-contract/registry-test.php)还覆盖非列表、非法 UTF-8 和拒绝执行函数。
