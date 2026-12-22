# Phase 10.1-A1 数据库逻辑模型

以下为历史基线，契约版本 2.0.0，规则版本 duty-2。数据库为 PostgreSQL。当前数据结构以 [PostgreSQL 迁移](../../server/migrations/) 为准。Phase 13 增加[班级通知及历史](../../server/migrations/005_announcements.sql)。

```mermaid
erDiagram
  SCHOOL ||--o{ SCHOOL_MEMBER : includes
  TEACHER ||--o{ SCHOOL_MEMBER : joins
  SCHOOL_MEMBER ||--o{ ASSIGNMENT : holds
  CLASS ||--o{ ASSIGNMENT : grants
  SCHOOL ||--o{ CLASS : contains
  CLASS ||--o{ ENROLLMENT : contains
  CLASS ||--o{ TERM : owns
  TERM ||--o{ CALENDAR_VERSION : versions
  CLASS ||--o{ PLAN_VERSION : publishes
  PLAN_VERSION ||--o{ PLAN_GROUP : orders
  PLAN_GROUP ||--o{ PLAN_MEMBER : orders
  ENROLLMENT ||--o{ PLAN_MEMBER : refers
  CLASS ||--o{ DUTY_DAY : resolves
  DUTY_DAY ||--o{ DUTY_EVENT : records
  TERM ||--o{ COUNTER_PERIOD : starts
  DUTY_EVENT o|--o{ DUTY_EVENT : amends
  CLASS ||--o{ COUNTER_PERIOD : starts
  COUNTER_PERIOD ||--o{ DUTY_EVENT : credits
  CLASS ||--o{ BINDING : authorizes
  DEVICE ||--o{ BINDING : binds
  BINDING ||--o{ RECEIPT : reports
  BINDING ||--o{ LEAVE_SNAPSHOT : sources
  BINDING ||--o{ IMPORT_STAGE : stages
  CLASS ||--o{ OUTBOX : invalidates
```

| 表 | 主键范围与约束 |
| --- | --- |
| school | school_id，时区默认 Asia/Shanghai。学校边界贯穿授权、查询、唯一键、事务、缓存和订阅。 |
| teacher, school_member | teacher_id 为不透明 ID。成员键 (school_id, teacher_id)，学校内规范化用户名唯一。启用状态、学校管理员能力、密码摘要和凭据代次按学校成员保存。停用不删除审计关联。 |
| activation, teacher_session | 随机凭据仅保存摘要、过期与消耗时间；会话引用成员及凭据代次。每次请求重新读取有效身份及任职。 |
| class, assignment | (school_id,class_id)，任职键再加 teacher_id，角色 homeroom、coHomeroom 或 subject。每班同一时间至多一个有效主班主任，可显式添加共同班主任。两类班主任对同班的权限相同。任职撤销、停用及业务提交串行校验。 |
| enrollment | (school_id,class_id,student_id)，稳定 ID，不以姓名或学号关联。学号字符串保留原样，活跃学号在班内唯一，停用保留档案和历史。学号重新分配需人工核对映射。 |
| term, calendar_version, calendar_exception | 学期 ID 在班内唯一，含首周周一及周数，学期日期区间不重叠。版本项不可变；同一版本内同日最多一条例外。补课带来源星期与单双周。 |
| plan_version, plan_group, plan_member | 班级不可变计划版本，包含有序分组和组内成员、职责、规则版本、连续起点、发布人和发布时间。组 ID 跨版本稳定。一个计划版本中每名学生最多一条成员记录。策略和固定组长以同版成员为引用。 |
| duty_day | 班级日期唯一。记录最近的有效安排、来源日历/计划版本、有效覆盖、候选代班及 dayRevision；学校本地日结束时，以该日最终生效版本保留封存时间、安排、有效成员、在班身份、组别、计数周期和轮流状态。按班级日期幂等封存，缺少可核实版本的日期禁止补录。允许查询历史追加事实；封存安排不可变。 |
| duty_event | 班级事件 ID。追加 confirm、skip、nominate、override、undoService、undoSkip。确认保存组、成员及计划人/实际人身份快照、策略、周期。违纪保存本人所属组与当日计划组，未分组用 null。撤销引用原事件并唯一。历史更正保存其事实日期、教师主体、操作时间、必填原因和可用原事实关联。补录引用同校同班同日封存记录，采用原关联周期或该日封存周期。 |
| active_service, active_skip | 从追加事实事务内维护有效索引表。service 键为 (school_id,class_id,date)，skip 多 student_id。插入冲突拒绝；撤销删除有效索引行并追加撤销事实。原事实仍可查。 |
| counter_period, counter_entry | 保存周期开始和期初余额、显式修正，履职引用当时周期。学期起始周期按班级和学期唯一并可幂等恢复。新学期零余额；首次迁移明确提供的余额在开户后写入。清零开启新周期并保留组内轮流位置。撤销或历史补录只影响归属计数周期及其事实统计。为组内 least 选择维护按原组计数，个人汇总独立。 |
| device, pairing, binding | 稳定设备身份、短期配对意图（码和发起秘密分别保存摘要），有效绑定每设备最多一条。绑定唯一 ID 与设备单调 generation 防止跨班迟到；凭据绑定当前代次，可撤销。 |
| display_projection, receipt | 班级展示修订、日期及规则 schema；取回时套绑定封套。回执键 (binding_id,generation,display_revision,status)，成功高水位和失败诊断分别存储。 |
| leave_source, leave_snapshot, verification_challenge | 班级一个指定来源；快照仅保存日期、绑定、名单修订、考勤修订、完整性、核验时间及请假 ID。绑定在线和快照的新鲜截止时间都须满足，失效屏障阻止旧报告恢复状态。状态内容比较后推进 leaveRevision；挑战保存相关上下文和命令摘要，过期清理。业务事实仅保留核实结论。 |
| import_stage, import_preview, source_verification | 绑定代次、来源摘要和版本、允许导入的类别、人工映射、目标版本及完成状态。短期存放；绑定撤销、取消、提交或到期清理敏感暂存。 |
| operation, audit, outbox | 操作按学校、主体类型与 ID、班级或管理作用域和 operationId 唯一，记录操作与规范请求摘要及原终态；去重记录过期不影响学期事实。审计记录权限、资源 ID、结果和请求追踪。Outbox 加入同一事务，后台推送可重复。 |

所有跨班级外键携带 (school_id,class_id)，任职必须同时满足学校成员及班级的同校约束。绑定代次关联可单独使用复合唯一键；查找不透明 ID 后仍检查权限。历史保留策略采用停用和追加。业务快照保留展示所需字段，普通日志仅记关联 ID 和错误码。参阅 [PostgreSQL 约束文档](https://www.postgresql.org/docs/18/ddl-constraints.html)。

## 一致性与修订

| 修订 | 初始值与推进 |
| --- | --- |
| rosterRevision | 0，成功修改班内有效名单/身份字段推进；使不匹配的请假来源失效。 |
| calendarRevision | 0，成功修改日历推进；过去日期事实和已封存安排恒定。 |
| planRevision | 0，成功发布计划推进，排班操作不整包写录入事实。 |
| counterRevision | 0，改变累计的确认、撤销、调整、清零、导入及新学期初始化推进。撤销旧周期不影响当前值；该修订仍可推进以标记历史变化。 |
| recordsRevision | 0，追加日常事件推进。 |
| dayRevision | 每班日期初值 0，覆盖、提名、确认及撤销、纪律登记及撤销推进。全局计划、日历、名单变化用对应修订检测。 |
| leaveRevision | 班内单调，日期、源绑定、名单匹配、新鲜/未知或名单内容变化推进。来源断连、超时及报告必须通过同一事务边界核验；只续期且状态和考勤修订相同，无版本变化。 |
| displayRevision | 0，重新生成的最小展示数据语义变化时推进；绑定、空回执、请求重放或纯请假更新不推进。日历滚动导致日期窗口改变时推进。 |

客户端按资源修订对照，不能互相代用。修订最大值为 2^53 − 1，溢出拒绝并报警。写事务先获取学校成员/绑定状态，再获取班级写入锁，最后锁定相关日期、暂存或回执行。锁顺序全局一致，撤权路径共用权限锁；在提交顺序上先完成的写已生效，后到的旧权限写拒绝。事务内校验请求、版本及业务唯一，保存事件、对应有效索引、修订、投影、去重结果、审计与 outbox。失败整体回滚；用于核对的终态错误需要单独由该事务持久化结果但不写业务实体。Redis、消息队列和客户端本地文件均非事实来源。
