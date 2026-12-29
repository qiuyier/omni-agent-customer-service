# 6.2 CRMEB 未支付订单取消：只读接入验收

**隔离 MySQL 样本补验通过；原库实单仍无样本。** 按 [6.1 设计](crmeb-unpaid-cancellation-design.md)核对原 CRMEB 本机测试库。原库未写入或修改表结构。没有调用取消、下单或支付服务，不注册办理能力，不启动原站或后台任务。

## 隔离库补验

[启动脚本](../integrations/crmeb/unpaid_cancellation_fixture_lab.sh)只从本地可信 CRMEB 安装 SQL 提取用户表与订单表的 CREATE 语句，不加载原始行或 .env。专用 MySQL 8.0.34 容器断网、无端口映射、数据目录在 tmpfs。只在此容器写入两名虚构客户和 18 笔虚构订单；[验收程序](../integrations/crmeb/unpaid_cancellation_fixture_test.php)在 PHP 7.4.33 容器中通过共享回环网络、仅 SELECT 账号和只读事务运行。退出时移除临时容器。

- 本人查询 18/18 符合预期：3 笔普通未付款静态候选，13 笔已支付、已取消、存在支付痕迹、线下、代付、退款、活动、优惠券、积分、拆单、零金额或未知渠道等被拦截，2 笔删除记录不可见。
- 16 笔独有订单号由另一客户查询时均不可见。另两笔共享同一订单号，分别返回本人候选与本人已支付拦截，未串单。
- 未开启事务、缺身份、隐式指定最新一单、无记录均不放行。回滚后逐行核对，订单表与预检前一致。
- 以上验证的是实际 MySQL 表上的读取规则，不是 CRMEB 登录验收、真实下单流程或支付渠道安全证明。candidate 不代表可以执行取消。

复跑需本机 PHP、OpenSSL、Docker desktop-linux 上已有 mysql:8.0.34 和 dnmp8-php74:latest 镜像：

~~~sh
bash integrations/crmeb/unpaid_cancellation_fixture_lab.sh --isolated-fixtures /path/to/crmeb/public/install/crmeb.sql
~~~

## 原库实际观测

- MySQL 8.0.34，配置的订单表为 InnoDB 基表。独立 PDO 连接固定回环地址，核对会话只读标识为 1，在可重复读事务中查询，结束回滚。
- 订单表 29 个投影字段通过类型检查，确认存在不带列前缀的唯一索引 (order_id, uid)。其中订单号 varchar(32)，支付流水号 varchar(100)，金额与积分 decimal(12,2)，支付与取消标志为整数类型。
- 单独复核同库用户 4 名、订单 0 条、订单明细 0 条。选择两个不同的已有客户 ID，各用不存在的合规格式单号查一次，均为 not_visible。这是精确查询空结果检查，不是用户登录或跨账号越权实单验收。
- **未验证**：真实订单本人命中、另一客户不可见、实际已付款/已取消/未付款值分布、真实候选数量与支付渠道在途状态。实际订单采样 0，真实跨账号对照 0。不能把无记录解释为所有订单都不可取消，也不能据此开放取消。
- [上一阶段的数据库记录](customer-read.md)同样说明原库为空，历史订单用例来自已清理的临时库。

## 同服务器虚构对照：18/18

使用单条 SELECT 的公共表表达式（CTE）生成虚构行；原表分支 WHERE 1=0 只提供列类型。字符串按对应列的 utf8mb4 排序规则构造，避免连接默认排序规则不同造成 UNION 冲突。复用真实查询投影、归属过滤及 6.1 规则。没有新建表、写入数据或复制真实订单。

| 预期 | 数量 | 条件 |
| --- | ---: | --- |
| candidate | 1 | 本人普通未支付样例，只是静态候选 |
| not_visible | 4 | 他人、单号不符、用户删除、后台删除 |
| blocked | 13 | 已支付、已取消、有交易痕迹、支付时间非零、线下支付、代付、退款、活动、优惠券、积分、拆单、零金额、未知渠道 |

只有渠道与宿主完成并发互斥和业务复核才可能进入实际办理；本轮无 eligible、无确认卡、无业务执行。另有 6.1 离线断言 81 项和第五阶段综合回归 92 项通过。

## 复验

[只读读取器](../integrations/crmeb/UnpaidCancellationReader.php)只做按客户和单号的精确读取，不暴露原始行、支付流水号或异常内容。客户 ID 必须由宿主提供，不能采信聊天文本。当前仅由 [CLI 验收脚本](../integrations/crmeb/unpaid_cancellation_read_lab.php)使用，未接入在线聊天。

仅针对隔离、获授权的本机测试环境，PHP CLI + PDO MySQL，优先使用只有 SELECT 权限的账号。确认本机 3306 对应目标测试 MySQL，配置文件不要放入本仓库。

~~~sh
php integrations/crmeb/unpaid_cancellation_read_lab.php --local-read-only /path/to/CRMEB/crmeb/.env
~~~

固定连接 127.0.0.1:3306；不接受远程配置。按配置前缀核对表结构；每条 SELECT 设置 2 秒执行预算。real 为真实统计及最近最多 100 条记录的投影复核，synthetic 为独立虚构用例。退出成功仅代表检查执行完毕，须核对 coverage、sampled、real_cross_checks 和各分组数量。no_real_orders 表示验收缺样本；review_sample_counts 也不自动代表每类都有覆盖。

**补验条件**：在已有订单的授权测试库复跑，或另行批准隔离副本造单。至少要有两个客户、本人未支付普通单、他人单、已付款及已取消单；按实际覆盖逐项标记，不能用虚构结果替代。仍只读验证，不调用取消。
