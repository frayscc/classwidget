# Phase 10 接口与数据边界 · v1.0

与 01-architecture.md 配套。04 负责实现并维护可执行契约，变更先同步另两端。API 前缀 /api/v1。C 代表 /classes/{classId}。学校和班级范围按服务端当前任职或有效绑定核验，不能依据客户端自报角色放行。

## 教师侧

| 请求 | 结果与约束 |
|---|---|
| POST /auth/activate、/auth/login、/auth/logout，GET /me | 首次激活、登录、结束会话、当前学校与班级能力列表 |
| POST /admin/teachers、/admin/classes，PUT /admin/classes/{id}/members/{teacherId} | 校内管理。记录任职变更，撤权后拒绝旧请求和订阅 |
| GET C/roster，PUT C/roster | 学生稳定 ID、字符串学号、显示姓名、在班状态。变更引用时先校验影响 |
| GET C/calendar，PUT C/calendar | 班级教学日历。日期例外不可重复，补课必须明确来源。按学校本地日期计算 |
| GET C/duty/plan，POST C/duty/preview，PUT C/duty/plan | 预览无副作用。保存检查 planRevision、rosterRevision、calendarRevision，只更新计划及显式计数调整 |
| GET C/duty/days?from=&to= | 有效排班、今日覆盖、计划与实际人、日期来源、相关修订。与设备使用同一计算结果 |
| POST C/duty/actions | 独立命令 confirm、nominate、override、undoService、skip、undoSkip。按操作验证对象及所见版本，禁止上传整份 TeachingData |
| GET C/duty/records，GET C/duty/summary | 按学期日期、组、学生和类型查询。代班已包含在履职内。统计不混入迁移余额 |
| POST C/pairings/approve，GET C/devices，POST C/devices/{id}/revoke | 班主任核对设备与班级后配对，查看同步回执、撤销授权 |
| POST C/imports/preview，POST C/imports/{id}/commit | 指定导入类别、设备来源摘要、目标版本与映射。只有明确确认后写入，失败整体回滚。清单按白名单检查，拒绝旧历史明细 |

### 迁移验收样例

两位同名学生的学号分别为 01 和 07。01 期初履职 4 次，云端明细为 0。确认一次后，累计 5、云端明细 1；撤销后恢复 4 和 0。导入 0 是有效值。导入过程中学生重名、学号复用或不明归属必须核对，历史人数或排班不能靠名字猜。轮流组需在预览中明确下一位计划人，不上传历史明细推算。云端已有名单时可映射，无有效名单映射不得独立提交排班或累计。

## 教室侧

| 请求 | 结果与约束 |
|---|---|
| POST /device/pairings，POST /device/pairings/exchange | 设备发起，网页确认后由原设备完成一次性交换。配对展示码本身不能读取教学数据 |
| GET /device/display | 由绑定决定班级，返回 bindingId、displayRevision、日期范围和按日最小投影。不得返回整班名册、考勤明细和个人历史 |
| POST /device/applied | 设备成功替换缓存并刷新后回报绑定及版本。过期回执不能倒退版本 |
| PUT /device/today-leave | 只有指定的考勤来源设备可发送当天状态，不能替其他班级提交 |
| POST /device/duty/actions | 仅限当天 confirm 和 skip，设备身份记账，宿主验证解锁代次。与 Studio 共用日常事务和同日去重约束 |

### 当日请假核对

每班指定一台本地考勤来源，默认首台有效绑定设备。多设备时由班主任确认来源。仅发送学校日期、来源绑定、名单版本、考勤版本、截至时间、状态是否完整、已请假学生的稳定 ID。禁止发送病因、备注、其他考勤状态或历史。名单未完整映射、失联超时、换日、来源变更均视为未知。明确核对过的空名单与没有收到记录不同。当天状态到期后失效并清理，不作为历史考勤库。

首次登记时服务端核对有效当日状态。已请假与未知分别返回 LEAVE_PRESENT 和 LEAVE_UNKNOWN，均需明确核实并二次确认，默认取消。确认绑定原操作者、设备或账号会话、班级、学生、日期、考勤及排班上下文。状态变化须重新校验。不得依赖单个 force=true 标志。当天同一学生在网页和桌面同时登记只能成功一次，撤销可追溯。

### 并发、重试与连接恢复

- 写请求有唯一操作 ID。相同人、班级、命令和相同内容的网络重试返回原结果，相同 ID 不同内容拒绝。确认挑战与最终提交区分。
- 成功回传资源修订与目标展示版本。冲突返回 409 和可核对原因，保留草稿。422 为字段或业务校验，401 为会话失效，403 为无权操作。客户端不得自动替换版本再次覆盖。
- 事件仅带类型、绑定和版本，设备收到后取最新投影。应用级通知与技术刷新事件分离。重连主动核对；断网不缓存待写操作。请求已发出但回执丢失时，先查询原操作结果，不能把未知结果当成失败重复登记。
- 所有样例、截图、日志用虚构数据。正式账号、设备凭据、配对码、名单和请假状态不进入普通运行日志。

## 实施补充

- 学校和班级由服务端授权，学校时区默认 Asia/Shanghai。日期 YYYY-MM-DD，时间戳 UTC，ID 不透明字符串，修订为单调非负安全整数。任职变更与设备撤销立即限制后续访问。教师使用同源受保护会话、写请求校验来源与防伪令牌。设备使用独立可撤销凭据，Windows 受保护存储。激活和配对限时单次、限制尝试，设备交换还须持原发起秘密。凭据不进 URL。管理端提供教师停用、激活重发及移除任职。
- 表结构按 school、teacher、class、assignment、term、enrollment、calendar、plan_version、duty_event、counter_period、binding、leave_snapshot、operation、audit 分域。跨表引用校验同校同班。有效履职按班级日期唯一，有效逃值日按班级日期学生唯一。撤销追加事件。写入、去重结果和目标版本同事务提交。无需变更展示的动作不强制推进 displayRevision。
- POST /device/imports/preview 只接受本机解锁后主动选择的白名单包，产生短时暂存和摘要，班主任在 Studio 通过 GET C/imports/{id} 核对，POST C/imports/preview 校验映射，commit 仅班主任可做。取消、过期、撤绑清理暂存。来源版本改变后须重新预览，提交前由原设备在线复核摘要。设备端 GET /device/context 仅供受保护宿主做在班身份映射及当日校验，最小字段，绝不转发整表给组件。未映射不按姓名猜测。
- PUT C/devices/leave-source 指定来源。考勤变更立即更新，联网来源每 60 秒重新核验当日数据，超过 180 秒未核验视为未知，已知断连立即未知。新鲜度续期不推进内容版本。未知转已知、来源或状态改变均使旧票据失效。恢复联网只同步当前必要状态，无离线登记补发。
- WebSocket /api/v1/events 按授权订阅，只发失效提示。在线每 60 秒核对版本，重连立即拉取。缓存今日及后续 14 天，超期显示“排班已过期，请联网更新”。已知撤销清理投影和凭据。POST /device/applied 区分 applied 和 failed，失败附错误码。Studio 区分最后在线、目标版本、已应用版本和时间。
- GET C/operations/{operationId} 和 GET /device/operations/{operationId} 仅查本主体原操作。网络结果未知显示核对中，不暗示成功。服务端接受后才发生的本机锁定无法撤回已提交事实，按原操作核对。锁定前尚未提交的弹窗、排队动作一律失效。
- 04 首批交付 OpenAPI、事件 schema、成功与错误 JSON、可运行 mock、权限用例和规则样本。示例为字段约定，正式 schema 按动作区分必填项。首次 skip 若需确认返回 409 和下列挑战，二次提交另用新 operationId 并携带一次性 challengeId，绑定原内容和版本，默认 60 秒过期。冲突使用独立错误码 REVISION_CONFLICT。

```json
{"operationId":"op1","type":"skip","date":"2026-12-16","studentId":"s01","guard":{"rosterRevision":2,"calendarRevision":3,"planRevision":5,"dayRevision":7,"leaveRevision":9}}
```
```json
{"code":"LEAVE_UNKNOWN","reason":"SOURCE_OFFLINE","challengeId":"c1","expiresIn":60}
```
```json
{"type":"display.changed","bindingId":"b1","displayRevision":18}
```
