# 客户业务操作注册（5.1）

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

- 输入为列表，允许空列表。文本不能全为空白或包含控制字符。未知字段、非法值、重复 ID 都使整次注册抛错，关闭项同样校验。Node 抛 TypeError，PHP 非法条目抛 InvalidArgumentException。
- list() 仅供宿主检查配置，含停用项。findEnabled(id) 精确匹配，未知、停用或非字符串均返回 null。输出只含上述四个字段和固定的 kind: "action"。不要仅根据 ID 混合查询与操作目录。
- 修改输入或列表不会改变已组装的目录。启停时由宿主重新组装并替换实例。不要把用户输入、模型输出或浏览器 JSON 作为注册来源。名称和描述中不得包含凭据或客户数据。
- 本阶段没有注册执行函数、参数协议、模型路由、权限判断、客户确认或写入接口。既有聊天和只读查询行为不变。不得把 findEnabled 的结果当成执行指令。

## 离线验收

在仓库根目录使用 Node 24+ 和 PHP CLI 7.4+：

~~~sh
node --test integrations/customer-action-contract/registry.test.mjs integrations/customer-read-contract/registry.test.mjs
~~~

[共享用例](../integrations/customer-action-contract/registry.test.mjs)对 Node 和 PHP 传入同一批合法与非法声明，核对目录内容、字节边界、默认关闭、宿主隔离和查询边界。[PHP 检查](../integrations/customer-action-contract/registry-test.php)还覆盖非列表、非法 UTF-8 和拒绝执行函数。
