# ClassWidget 0.6.0 值日管理

Phase 09.2 · Windows x64 · 待独立产品复审和人工验收

从 0.5.5 的 `6af62b6fa5d3e2160afe16c3d63310e40480d15c` 开发，分支 `feature/duty-management-ux`。交互依据为 START-02.md 与 Duty-V1.4.html，原型文件 SHA256 为 `533A026225184D2D53F155F729081C8C68D982C876DFF6856277D5A35180BC72`。已完整读取源码，浏览工具的本地协议限制阻止了直接打开原型和操作其弹窗。

## 原生交互

| 工作流 | 实现 |
| --- | --- |
| 今日值日 | 默认进入今日。展示已生效日期、组别、计划与实际组长、选择依据、请假、成员、本周安排和最近记录。今日换组、组长代班、确认履职分开。若当天另有原组履职，注明原组及实际人员。 |
| 分组排班 | 分组并列，每组内显示人数、排班位置、组长策略与成员。点组名编辑名称和顺序，点两人交换，拖向另一位学生交换，拖到组末移动。支持组内排序、批量选入、移回未分组、姓名和学号查找。固定职责交换保留位置的区域，直接移动保留学生原区域。 |
| 排班方式 | 5 组每周固定，10 组单双周固定，N 组按实际上课日连续轮换。固定位置上的选择按组交换。转换先显示建议及受影响的临时调整，再应用到草稿。未来 10 天以草稿和真实课表调休逐日预览。 |
| 履职与违纪 | 默认按组对比，也可点击组名直接查看明细。日期范围可筛选，明细按组、学号或姓名和类型筛选，可按记录撤销。代班包含在履职中，人工累计修改与事实分开。 |
| 草稿与日常操作 | 草稿由保存按钮提交，普通履职用一次确认直接提交。代班、按日临时安排、违纪及撤销各自独立写入。草稿打开时的排班修订号用于最终比较，其他窗口的最新履职或纪律记录不被整份草稿覆盖。 |
| 请假冲突 | 逃值日可面向全班。管理端的请假二次确认使用宿主一次性票据，绑定会话、日期、学生、动作、值日、课表、学期和考勤修订。卡片与托盘保留原入口，共用日期及学号去重。确认弹窗默认取消。 |

分组看板最多五列，窄窗重排，组长和成员操作就近展示，保存及撤销在滚动范围外。保留主程序侧栏和 Slint Fluent 主题。原型的独立品牌栏、演示名单、插画和模拟课表开关只用于设计参考。原型中的草稿障碍按任务书调整，未保存排班时仍可提交基于正式排班的日常操作。

## TeachingData v1

- `duty.planRevision` 缺省为 0，与日常变更使用的 `duty.revision` 并存。普通日常提交不会推进排班修订号。并发修改了同一计数或引用已删除组的临时安排时交给管理员核对，草稿保留。
- `duty.management` 缺省为空，包含选用的标准排班方式、按组长策略、独立成员排序、已核验学号及未分组学生的原区域。旧分组与旧方式继续按既有逻辑解析。只有确认转换并保存才启用新模式约束。
- 新履职快照保存组长策略、计划和实际学号；旧记录缺省为空，沿用原快照。新纪律记录分别保存学生当时组与当天计划组。旧纪律分组归属未知单列，现有分组不能写回历史归属。
- 组长最少次数优先按本组当前周期累计。并列使用 Windows 中文排序，覆盖常见复姓，同姓按学号数值升序并保留前导零。罕见复姓与姓氏专用多音读法取决于系统排序及内置姓氏表。
- 第一次持久化前保留原文件于 `backups/pre-duty-0.6.0/teaching-data.json`。课程表、实例布局、数据根与密码由既有入口管理。完整跨学期归档保留后续实现。

## 可复审的源码入口

- `desktop/crates/vitrine-app/src/panel/duty_board.rs` 连接成员操作、组内设置、转换预览与撤销。Slint 模型、响应式组卡与焦点逻辑在 `ui/panel.slint`。
- `src/panel/duty_daily.rs` 管理已生效今日安排、历史范围、分组统计和确认提示。
- `src/data_core/duty_management.rs` 管理标准排班、组长策略、字段级保存和日常事务。课表调休与桌面展示仍通过共同的 `data_core.rs` 日期解析。
- `src/security.rs` 的 `SaveDutyPlan` 与 `DutyDay` 核对修订号和授权会话，控制一次性确认及原子提交。`roll_call.rs` 的卡片和托盘通道继续走宿主值日登记。

## 回归入口

- `native_duty_board_49_students` 测试 49 人板面、重名、前导零、46 人已分组、两次点选、组末移动、撤销、改名、取消转换以及四种窗口尺寸。
- `duty_native_today_history_rules_and_dialogs` 用 100 个教学日事实核对 7 天安排、10 天预览、组间统计和姓名查询。
- `fixed_conversion_and_continuous_makeup_preserve_people_and_history` 验证 5、10、7 组模式、补双周周一、休息日、跨周连续推进和转换成员集合。
- `rotation_after_substitute_repeats_planned_student_then_advances` 验证代班计次、原组长补任、随后轮转和清零重载。
- `plan_transaction_preserves_concurrent_skip_and_confirmation` 验证日常记录独立落盘、提交排班时保留两条事实及旧修订拒绝。
- `duty_day_confirmation_is_bound_to_session_and_current_attendance` 验证更换学号、考勤变更、锁定重解锁和重复提交。实际桌面宿主脚本会检测正在运行的正式进程并跳过，独立 IPC 子进程可继续运行。

截图使用虚构班级，在仓库 `.local/phase092-native/`，文件名包括 `group-narrow`、`group-default`、`group-wide`、`group-dark`、`group-selected`、`group-convert`、`today`、`statistics`、`rules`、`leave-confirmation`、`draft-conflict`。前述 PNG 为 Slint 原生离屏。请假与冲突截图是已受独立事务测试覆盖的状态示例。

## 最终验证

- `cargo fmt --all --check`、`cargo clippy --locked --all-targets -- -D warnings` 与 `cargo test --workspace --locked` 通过。Rust 自动回归 315 项通过、0 项失败。独立 Windows 原生窗口用例在常规套件中标为忽略，另行启动并正常结束。
- Windows 隔离窗口实际操作验证了同屏两次点选交换及一次跨组拖动交换。原生指针自动化验证了斜向拖到组末和一次点击组名打开编辑。一次桌面组末操作尝试受窗口失去前景影响，组末证据采用随后的原生指针回归。正式保存和日常提交通过隔离事务验证。
- `npm ci`、`npm run check`、`npm run build`、`npm run pack` 和打包后的 `npm test` 已执行，教学组件 44 项通过、0 项失败。教学包与 0.5.5 内容逐文件比对，差异仅在版本清单和 README。原版 Vitrine 双主题离屏输出 66 张图。
- `./scripts/build-desktop.ps1`、`./scripts/package-desktop.ps1 -SkipBuild`、`./scripts/test-desktop-package.ps1` 通过。隔离安装回归发现旧 0.5.5 随附包缺少清理项，补齐后 plain、background、other 三组安装、更新、卸载均通过。已核对 PE x64、Vitrine Engine 2.0.4、教学包内嵌及便携包内容。
- 正式宿主正在运行，`./scripts/test-desktop-lock.ps1 -NoEdit` 按保护逻辑退出。生产桌面的卡片、托盘、管理窗口联动，以及触控、混合 DPI、Windows 10 22H2 x64、实等 300 秒锁定等待人工验收。

## 发布产物

| 产物 | 路径 | SHA256 |
| --- | --- | --- |
| Windows x64 | `desktop/dist/ClassWidget-0.6.0/ClassWidget.exe` | `BA73D5F5A0C7B39F15A7F9721FDB1F82A6AD877C2E721F99895618C8D5D4E61D` |
| 便携包 | `desktop/dist/ClassWidget-0.6.0-portable.zip` | `229BA929655AD9DFB16E552ED5727491BF54F2C37B067204BC699A8EF67642F3` |
| NSIS 安装包 | `desktop/dist/ClassWidget-0.6.0-Setup.exe` | `C4855717819ADDC47C10033ACCB6CF54F17C45B353B07194D730DA1699A8DF94` |
| 教学包 | `teaching-0.6.0.vitrine` | `2865AD8D2DADEF6D38F2E9BB165D250CE63814AB0757FA05784B9DDEAD792CC4` |
