# ClassWidget 校内平台契约与 Mock

Phase 14 契约版本 2.4.0。在值日、课表、校历、倒计时和班级通知基础上扩展上下午考勤，保留 `/api/v1`、规则 duty-2 与展示 schemaVersion 2。

| 文件 | 用途 |
| --- | --- |
| [openapi.json](openapi.json) | OpenAPI 3.1.1，65 个 REST 操作、权限声明、请求及响应 schema |
| [events.schema.json](events.schema.json) | WebSocket 订阅、变更及撤权消息 schema |
| [fixtures/campus.json](fixtures/campus.json) | 一所虚构学校、两班、两个教室设备名、49 人名单及五/十/七组计划 |
| [fixtures/rule-cases.json](fixtures/rule-cases.json) | 排班、组长、同名、补课与迁移累计对照 |
| [fixtures/examples.json](fixtures/examples.json) | 请求、响应、错误、设备投影及事件样例 |
| [data-model.md](../../docs/phase10/data-model.md) | 关系、约束、事务与修订 |
| [protocol.md](../../docs/phase10/protocol.md) | 权限矩阵、同步、冲突、迁移及鉴权 |
| [duty-rules.md](../../docs/phase10/duty-rules.md) | 值日规则与 0.6.0 对照 |
| [handoff.md](../../docs/phase10/handoff.md) | 02、05 接入及 01 待确认事项 |

## 启动和验证

Mock 需要 Node.js 22.18.0 或更高版本，以原生加载仓库中的 Schedule 和 Countdown TypeScript 模型。正式后端因使用内置 Argon2 需要 Node.js 24.8 或更高版本。从仓库根目录进入契约目录。

```powershell
Set-Location contracts/phase10
npm ci
npm run check
npm test
npm start
```

Mock 使用 `http://127.0.0.1:4100/api/v1` 和 `ws://127.0.0.1:4100/api/v1/events`，默认校内测试日期为 2026-12-16（自启动起随时间向前）。可在启动前设置 `$env:CW_MOCK_PORT='4101'`、`$env:CW_MOCK_CLOCK='2026-12-16T02:00:00Z'`。可用 `CW_MOCK_DEFAULTS` 提供 JSON 覆盖 OpenAPI 的 x-campus-defaults，例如 `{"cacheFutureDays":7}`。状态保存在内存，命令行进程重启归零；测试可从内存快照启动新实例，核对班级封存、操作去重和学期计数周期。生产凭据和安全控制须在正式服务实现；Mock 不测 TLS、密码哈希/速率限制、PostgreSQL 事务、操作保留窗口、真实故障恢复或 Windows 本机锁定。

| 校内测试用户 | 登录密码 | 权限 |
| --- | --- | --- |
| admin | Demo-Admin-101A | 学校管理 |
| teacher-a | Demo-Teacher-A-101A | class-a 班主任 |
| teacher-b | Demo-Teacher-B-101A | class-a 任课，class-b 班主任 |
| invited | 首次设置（可用 Demo-Invited-101A） | 激活码 DEMO-INVITE-101A，需管理员安排任职 |

学校 ID 为 `demo-school`，班级初始未发布。激活或登录返回教师 cookie 和 csrfToken。Studio 可将 Vite 的 `/api/v1` 和升级请求代理至本机 Mock，浏览器保留同源访问；若代理改写 Host，将 `CW_MOCK_ORIGIN` 设为 Studio 的准确开发 Origin（如 `http://localhost:5173`）。写入请求携带返回的 `X-CSRF-Token`。设备端仅发送设备凭据，升级声明 `classwidget.v1`。

以下用例验证从空班发布到同班设备回执。

```powershell
node --test --test-name-pattern="publish, WS" mock.test.mjs
```

该用例自行启动随机端口，使用两套教室设备绑定，检查 class-a 发布与回执、class-b 仍为空班。手动联调可使用 `fixtures/campus.json` 的 weekly 计划，先读 `GET /classes/class-a/duty/plan` 得到当前守卫，按 OpenAPI 在 `PUT /classes/class-a/duty/plan` 提交。配对从教室端开始，由 teacher-a 用设备展示码查询并核对名称后批准，原设备再交换。返回的设备绑定、展示当前修订与回执由两端分别观测，不复制虚构账号密码到发行产物。

## Phase 11 课程表

- 班主任、共同班主任可写，任课教师只读。调用 `GET /classes/{classId}/timetable` 读取当前课表和命名版本，校历沿用同班 `GET /classes/{classId}/calendar`。从空班试用时可参考 `fixtures/examples.json` 的 `TimetableWrite`。
- 向同一路径发起 PUT 时带上唯一 `operationId`、原 `timetableRevision`、原 `calendarRevision`、`data` 和完整 `versions`。修订不匹配返回 409，保留草稿，重新核对服务器状态。相同请求重试可取回原结果。发布前允许以 `data: null` 管理版本，已发布后不能用空值撤下。发布需要至少一个学期。
- 每班最多 20 份命名版本，编号与名称分别唯一。名称 1 至 32 字符，无控制字符和首尾空格。单份紧凑 JSON 上限为 256000 字节，同时受原组件 250000 个 UTF-16 码元及合并后 730 个例外日期的限制。一次请求最多 1000000 字节。
- 课程表只写具体日期的节次变化，校历负责整天停课、调休来源与单双周。保存校历前会校验新日历与已发布课表的兼容性。停课期间暂时隐藏当天调课，恢复上课后重新应用。命名版本保留旧快照，仅在载入发布时与当前教学日历核对。
- 只改命名版本会增加管理端课表修订并发送 `class.changed`。实际课表变更会推进 `displayRevision` 并通知设备。设备请求 `GET /device/display?timetable=1` 时，已发布的班级附带最近发布修订、当前日历修订、学期起点及周数、合并日历后的课表。未发布或未指定参数时省略 `timetable`。投影不包含命名版本。旧设备仍可回执值日展示，验收课程表时需同时检查升级后客户端的实际显示。
- 正式库通过 `server/migrations/002_timetable.sql` 新增按学校和班级隔离的课表，保留原值日数据。迁移由已有 `npm --prefix server run migrate` 流程执行。服务启动前必须完成迁移。

仅运行课表相关的 Mock 场景可在契约目录执行 `node --test --test-name-pattern=timetable mock.test.mjs`。

## Phase 12 校历和倒计时

### 学校模板与班级确认

- 管理员在 `/admin/calendar` 读取或发布模板。PUT 携带唯一 `operationId`、`schoolCalendarRevision`、`terms` 和 `notes`。初始修订为 0。学校模板可以记录过去的日期。发布只通知教师更新预览，所有班级包括新班均保持原有安排。
- 班级 `GET /classes/{classId}/calendar` 返回自己的学期与修订号。已发布模板时还包含 `schoolCalendar`、`schoolPreview` 和最后一次采用的 `appliedSchoolRevision`。预览中 `conflicts` 非空时不能采用。班主任或共同班主任确认后，向同一班级路径 PUT 提交预览中的 `terms`、`notes` 以及 `calendarRevision`、`adoptSchoolRevision` 和唯一 `operationId`。服务端重新计算预览，冲突时保留原班数据，需刷新后重新核对。
- 学校与班级的同一学期按首周周一匹配，保留已开始的班级学期编号与过去例外。既有学期重叠、会改写已封存日期或破坏值日或已发布课表时禁止采用。采用后仍可独立调整班级日历。
- 备注由 `date` 和 `text` 组成，可记学期外日期，每日一条，单行 1–200 个 UTF-16 码元，无首尾空白，最多 1000 个日期。班级独有备注保留，同日班级已改的内容优先。上次采用后仍未修改的学校备注可在再次确认时更新。旧客户端未传 `notes` 则保留现有备注。备注不改变停课规则，不下发教室设备。
- 迁移 `server/migrations/004_school_calendar.sql` 按学校保存独立模板，另以班级为单位保存备注、继承状态及采用的版本。

### 教室与倒计时

- 学期、整日停课与调休继续由 `/classes/{classId}/calendar` 统一管理。设备通过 `GET /device/display?calendar=1` 单独获取日历修订及各学期首周周一和周数。未发布课表也能获取校历。班级没有学期时返回空数组。
- 班主任和共同班主任在 `/classes/{classId}/countdowns` 用 GET 读取倒计时，用 PUT 一次提交 `operationId`、当前 `countdownRevision` 及整份 `events`。任课教师只读。并发变更返回 409，重新读取后核对草稿。请求结果不明时沿用原操作 ID 查询或重试，不能拿新操作 ID 覆盖。
- 一个班最多 100 个事件，使用稳定且不重复的 ID，数组顺序代表教师指定顺序。名称非空，最多 80 个 UTF-16 码元，不含首尾空白、换行或控制字符。目标日期必填。目标时间 `HH:mm` 和圆环起始日期留空使用空字符串。沿用原倒计时的校验规则，起始日零点须早于目标时刻。未设起始日不推算进度。事件与学期无绑定关系。布尔字段 `showTargetDate`、`showDays` 和 `showProgress` 必传，旧记录缺失的开关读取时默认开启。
- `GET /device/display?timetable=1&calendar=1&countdowns=1` 同步三项扩展。省略对应参数时省略响应字段，兼容旧设备。倒计时首次发布之前不返回 `countdowns`，主动发布空列表或取消所有启用项则返回 `events: []`。只发启用项，已结束事件保留，设备可在离线状态下自行按当前日期计算。
- 管理端每次有效修改推进倒计时修订。仅修改未启用项且展示顺序不变时，通知教师重新读取，设备修订和投影不变。首次发布、实际展示内容或顺序变化时推进 `displayRevision` 并通知设备，此时设备端 `countdownRevision` 记录最近一次影响展示的管理端修订。设备回执证明客户端应用了目标修订，实际组件显示需单独核对。
- 正式服务使用 `server/migrations/003_countdowns.sql` 以学校与班级隔离倒计时，升级时保留旧名单、值日与课表。在契约目录执行 `node --test --test-name-pattern="school calendar|calendar display|countdowns" mock.test.mjs` 可单独复验。

## Phase 13 班级通知

- 班级任职教师使用 `GET /classes/{classId}/announcements` 读取通知。相同路径 POST 带 CSRF 和唯一 `operationId`。卡片内容使用原有标题、正文、置顶、级别与起止日期。标题 1 至 40 字，正文 1 至 300 字，可用 LF 换行。校内日期按学校时区计算，起止均含当天。新发开始日期不得早于今天，截止留空串代表长期。编辑时可以保留原开始日期。
- `create` 可带 `additionalClassIds`，加上当前班最多 100 个班，整批校验并提交。任课教师可直接发布普通通知，修改或撤回本人普通通知。若班主任已为该通知置顶，任课教师编辑时须保留置顶状态。重要通知和置顶仅班主任、共同班主任可操作，他们也可管理全班通知。多班消息各自获得独立 ID，后续修改只影响选中班级。
- `update`、`withdraw`、`pin` 指定 `id` 和当前条目的 `revision`。已撤回不能修改。调整标题、正文、日期或级别会改变 `contentRevision`，原确认不再适用于新内容。只修改置顶不影响确认。有效与待生效通知合计最多 100 条，超限返回 422。教师列表另含最近修改的 200 条历史。正式服务在 `announcement_history` 保留每次实际变更和教室确认。
- `GET /device/display?announcements=1` 首次发布前省略通知。每次通知变更生成新投影，含当时未过期且未撤回的通知，含未来通知。设备自行判断展示日期，不在服务器随跨日改写同一修订。无通知时返回空列表。旧设备不带参数继续按原协议读取。
- 设备在 `POST /device/applied` 提交 `announcementRevision` 后，Studio 才能看到该设备应用通知的修订与时间。全局应用回执和通知应用回执都不代表学生已读。教室点击确认时，当前设备通过 `POST /device/announcements/confirm` 提交 `operationId`、`id` 和 `contentRevision`。仅允许当前班、当天生效且未撤回的重要内容。每个绑定、每个版本保留首次确认时间，重复确认不会再次推送或更改全局展示版本。无需教师会话，不记录个人身份。
- 见 `fixtures/examples.json` 的三个通知样例。在契约目录执行 `node --test --test-name-pattern="announcements:" mock.test.mjs` 复验。

## Phase 14 考勤

- 当前班任职教师通过 `GET /classes/{classId}/attendance?date=YYYY-MM-DD` 读取指定校内日期，省略日期默认今天。班主任、共同班主任核对在读名单后才可在同一路径 POST 启用。所有写入携带唯一 `operationId`、日期、读取时的 `rosterRevision` 和 `attendanceRevision`。启用用 `type=enable`，只允许今天、有在读学生且尚未启用的班级。原本机记录留在本机。
- `type=save` 一次替换 `morning`、`afternoon` 或两段。未传的半天保留原样。同一学生每半天最多一条 `leave` 或 `late`，备注最多 200 字。全勤传 `{"marked":true,"entries":[]}`，撤销整段传 `{"marked":false,"entries":[]}`。实到为应到减请假，未登记的实到显示为未知。学校日期从启用日到今天可登记，往日补录和更正必须附 1 至 300 字原因。首次登记冻结当天在读名单，未登记的往日采用当日封存名册。每次保存保留操作人、时间和两段快照。
- `GET /classes/{classId}/attendance/history?from=...&to=...&studentId=...` 起止日期均含，最长 366 天，默认最近 90 天。只列有登记的日期，指定学生时仅保留该生有迟到或请假的日期及明细，人数仍为班级汇总。按稳定学生 ID 汇总，同一天同一状态计一次。全天请假计一次，上午迟到、下午请假各计一次。
- 设备通过 `GET /device/display?attendance=1` 取当日两段、异常姓名与近 90 个自然日两榜各前 20，省略学号、学生 ID、完整名册、备注和更正历史。未启用或未带参数时省略此投影。设备写入须在宿主确认管理员解锁后使用绑定凭据 POST `/device/attendance`。携带绑定 ID、代次、当日日期、双修订、操作 ID、保留前导零的学号、状态与时段。时段可选 `morning`、`afternoon`，仅请假可用 `allDay`。设备不能覆盖同一人已有的同段记录，任一时段冲突则整单拒绝。设备日志只标记教室设备身份。断网期间只读，结果不明时查询 `/device/operations/{operationId}` 或重试原请求。
- 班级启用后 `GET /classes/{classId}/devices` 返回 `attendanceEnabled=true`，原设备请假来源停用。值日核验和二次确认使用服务器登记，任一段请假即 `present`，附 `leavePeriods`。两段均登记、学生在当日名册中且未请假才为 `clear`，其余为 `unknown`。考勤修改同时更新请假核验和展示修订，使旧确认失效。

## Phase 15 轻量客户端

- 配对继续沿用一次性配对码和原有绑定凭据。新版客户端不再上报本机请假来源。Studio 的设备页引导班主任从考勤页启用平台考勤，旧版设备上报接口保留兼容。
- 教室宿主在管理员解锁后可通过现有 `GET /device/context` 的 `students` 和 `day.guard.rosterRevision` 核对学号和姓名。完整名单不得下发给教学卡片。启用状态由 `GET /device/display?attendance=1` 是否返回考勤投影决定。仅在已启用、联网且原解锁会话仍有效时提交，服务端重新验证班级、学号及修订号。
