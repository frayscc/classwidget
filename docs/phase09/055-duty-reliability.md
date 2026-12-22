# ClassWidget 0.5.5 值日可靠性

Phase 09.1 · Windows x64 · 待产品复审和人工验收

基线是 `7315ca37233f027ffdf97756b4ccbafa1b80734e`（0.5.4）。发布分支是 `feature/duty-reliability`，Vitrine Engine 保持 2.0.4。

## 缺陷、复现与修复

| 任务 | 0.5.4 原因与复现 | 0.5.5 实现 |
| --- | --- | --- |
| 01 轮换基准 | 清空起始日，依次查询两个目标日。目标日各自成为轮换起点，偏移步数一直为零。 | 首次配置有效轮换时采用当日作为起始日。旧空起始日使用固定的 2000-01-03（周一）进行只读推算，保存启用的轮换时写入稳定日期。显式起始日期保留。按上课日计算有效教学日期，按自然日和按周分别计算日差与周差。 |
| 02 清零 | 清零后保存历史仍在、次数表为空的配置，重开时从 service 回填。 | 初始化标记区分旧空数据和主动清零。清零保留历史事实，撤销旧记录不会扣减新累计。绝对次数编辑建立个人的新统计起点，逐次增减保留仍包含于累计值的履职贡献。 |
| 03 代班与确认 | 张三计划值日，依次指定李四、王五，未确认时累计已经发生变化。 | 暂定代班只更新提名。确认保存计划人、实际人、分工和职责模式，增加一次实际履职次数。重复确认被拒绝；撤销只撤回仍计入当前累计的贡献。 |
| 04 代班失效 | 第一组指定代班，再临时指定第三组并确认。日期键取出的仍是第一组提名。 | 使用确认时解析出的当前分组，并校验成员、分工及模式。切组、成员或来源排班变更后清理失效提名。确认后的事实按原快照保留。 |
| 05 逃值日 | 使用名单中的组外成员登记、为已请假学生登记、将记录填至 500 条后继续登记。旧记录只有当日组背景且没有名单身份，缺少请假确认，第 501 条会挤掉最早记录。 | 提交以完整学号核验名单、去重并保存名单身份与当日组背景。组外、未分组与无安排均可登记。卡片和托盘使用同一个原生确认，默认取消；凭据绑定会话、日期、学号、值日和考勤修订号。达到安全字节容量时拒绝新登记并保留原文件。 |
| 06 编辑对象 | 当前编辑第二组，向下移动第一组，编辑下标落在第一组。 | 以分组 ID 保持选中项和成员弹窗目标，列表重排后重新推导界面索引。 |
| 07 分配校验 | 在不同组或固定职责的不同区域输入相同学生，旧校验只检查字段格式。 | 草稿、弹窗、JSON 和最终值日保存调用同一分配校验，提示学生、已有组和区域。重名需带学号，名单尚未分完可以保存。旧违规配置可以查看并逐步纠正。 |
| 08 JSON | 同名组导出后，按名称导入时会选择第一个同名组。修改后直接复制可能得到旧文本。 | 导出保留组 ID、轮换顺序和固定区域；星期计划按 ID 引用。兼容旧 v1 名称写法，遇歧义报错。复制实时序列化有效草稿，导入和导出使用不同文本框，导入失败保留草稿。 |
| 09 草稿保护 | 修改后点重新载入或预览导入，旧草稿直接替换。 | 放弃草稿、覆盖导入、删除有成员或排班的组、批量清零均需再次确认。导入确认绑定待导入文本。修订冲突保留当前草稿。会话失效时拒绝写入，按既有锁定流程关闭管理面板。正式文件由宿主核验后原子写入。 |
| 10 学期回归 | 原测试主要使用小样本和单次操作。 | 日期固定，从 2026-08-31 回放 20 个教学周。49 名虚构学生、7 组，节假日和周末补课合计 100 个值日。逐日核验组和计划组长，每 20 次保存重载，另覆盖单双周来源、临时安排、组间调动、清零及纪律登记。 |

## 业务规则与源码入口

- BR-01、BR-02、BR-04 对应 `data_core.rs` 的 `DutyConfig::validate_assignments`、`swap_duty_leader`、`valid_nomination` 和 `discard_stale_duty_nominations`。固定分工数据在切换灵活模式时保留。
- BR-03、BR-07、BR-09、BR-10 对应 `backfill_leader_counts`、`confirm_duty`、`undo_duty_confirm`、`set_leader_count` 和 `clear_leader_counts`。每天只确认一次实际组长。
- BR-05、BR-06 对应 `roll_call.rs` 的 `Entry::press`、`register_duty_skip`，以及 `security.rs` 的 `Op::RecordDutySkip` 和 `data_core.rs` 的 `prepare_record_duty_skip`。IPC 可以提交普通登记，已请假确认只能由宿主在当前表单操作中产生。
- BR-08 对应 `resolve_duty_for_single_day` 和 `count_school_days_between`。手动指定优先，固定星期值日沿用课程表对应日期的来源星期和明确指定的单双周。
- 管理面板在 `panel/teaching.rs` 的 `DutyDraft`、`duty_action` 与 `ui/panel.slint` 绑定。最终写入由 `security.rs` 的授权分派串行执行。包含新确认的面板草稿还携带学期和课程表修订号。

## TeachingData v1 兼容

| 字段 | 缺省与迁移 |
| --- | --- |
| `duty.leaderCountsInitialized` | 缺省表示旧数据。旧明细尚未初始化时从已确认履职回填。0.5.4 已计数事实和空累计表并存时保留空累计。新清零写入初始化标记。 |
| `service[*].slots`、`service[*].flexible` | 新确认保存当日分工和模式。旧记录可缺省，沿用其原计划组长、实际人、组 ID 和组名。历史快照按当时已有的信息保留。 |
| `leaderChanges[*].legacyPrecredited` | 缺省为 false。0.5.4 暂定代班的可对账预扣从累计中撤销。累计与旧账不一致时保留人工开账值，同一暂定人最终确认时避免二次记账。此类旧贡献无法安全归因，撤销也不会扣减该人工开账值。 |
| `skippedRecords[*].studentId`、`skippedRecords[*].scheduledMember` | 缺省为空与未知。新记录保存带前导零的学号和当日是否为组员。原有 `groupId`、`groupName` 保留为当日安排背景。旧记录如只剩姓名，按同日姓名保守去重。 |
| 排班 JSON `plansUseIds`、`rotation.groupOrder`、`groups[*].id` | 继续使用格式版本 1。旧文件可按唯一组名引用。新文件导出组身份和明确的轮换顺序，排班导入不替换已有履职或逃值日记录。 |

旧教学数据只读加载时进行内存兼容。第一次持久化升级前保留原始字节于 `backups/pre-duty-0.5.5/teaching-data.json`。备份失败会阻止该次写入。读取旧分组不执行新增的分配完整性约束，只有保存值日配置时要求修正。回退使用升级前完整数据目录与旧版程序。

学期归档管理留待后续授权。当前容量按序列化后的值日数据保护，约 3 MiB 时停止新增逃值日，避免超出既有 IPC 载荷容量；超过 500 条的既有记录继续保留。

## 可复查回归

完整周期分组轮次为 15、15、14、14、14、14、14。49 人都有计次，合计 100，第一组两名同名学生使用不同学号签名，分别累计 2 和 3 次。第一天代班只有代班人的实际履职增加。每 20 次落盘读取后再次核对。最后一天追加请假冲突登记，调整一个成员后分组人数为 6 和 8，清零并重载后保留 100 份履职事实和纪律记录。测试使用虚构数据及固定日期。

## 实际验证

| 检查 | 命令与结果 |
| --- | --- |
| 教学包 | 根目录运行 `npm ci`、`npm run check`、`npm run build`、`npm run pack`、`npm test`。构建和打包后 44 项通过，0 项失败。0.5.4 与 0.5.5 的组件归档逐文件比较只有 `vitrine.json` 和 `README.md` 不同，组件代码、设置与资源字节一致。 |
| Rust | 在 `desktop` 运行 `cargo fmt --all --check`、`cargo clippy --locked --all-targets -- -D warnings`、`cargo test --workspace --locked`。最终 308 项通过，0 项失败。包含 Slint 离屏管理页、安装/更新教学包和隔离 IPC 子进程。 |
| 原版离屏 | `node scripts/render-phase08.mjs` 和 `node scripts/render-phase08-054.mjs` 使用本机原版 Vitrine 及假数据，分别生成 44 与 22 张 PNG，双主题共 66 张。输出指定到 `.local/phase09-055-render-all` 与 `.local/phase09-055-render`。 |
| 完整桌面流程 | `./scripts/test-desktop-lock.ps1 -NoEdit` 检测到正式 ClassWidget 宿主后按保护逻辑退出。项目的隔离 IPC 测试通过，真实桌面卡片、托盘、系统弹窗、实体键盘和 300 秒实际等待仍待验收。 |

验证在 Windows 11 26100 x64 运行。Windows 10 22H2 x64、混合 DPI 真屏、Explorer 重启及教室观看原位效果待人工验收。

## 独立复审入口

1. 从 `DutyConfig::backfill_leader_counts`、`confirm_duty`、`undo_duty_confirm` 检查 0.5.4 迁移与计次归属。对照 `duty_anchors_and_legacy_counts_survive_roundtrips` 和 49 人完整学期测试。
2. 从 `duty_action` 检查分组 ID、确认过的删除目标及有冲突的草稿。对照 `duty_selection_draft_guards_and_override_keep_the_right_group` 和现有 Slint 离屏回归。
3. 从 `register_duty_skip` 跟踪 `Op::RecordDutySkip` 到 `prepare_record_duty_skip`。检查请假取消、考勤修订变化、会话撤销、跨日和 500 条边界。隔离子进程入口为 `datacore_ipc_in_private_process`。

## 发布产物

运行 `./scripts/build-desktop.ps1`、`./scripts/package-desktop.ps1 -SkipBuild`、`./scripts/test-desktop-package.ps1`。隔离 NSIS 的 plain、background、other 三组安装、覆盖更新和卸载均通过，包括中文安装路径、旧 0.5.4 包清理和独立注册表项。

EXE 的 PE 架构为 x64，产品版本为 0.5.5。`ClassWidget.exe --version` 输出 `ClassWidget 0.5.5 (Vitrine engine 2.0.4)`。Release、发布目录及便携 ZIP 内的 EXE SHA256 一致，内嵌教学包、发布目录及 ZIP 内教学包字节一致。

| 产物 | 路径 | SHA256 |
| --- | --- | --- |
| 程序 | `desktop/dist/ClassWidget-0.5.5/ClassWidget.exe` | `A07350BF39BEDD58E16B789163B106F76E5F4EC3CA2499332EB018FB762C8B9B` |
| 便携包 | `desktop/dist/ClassWidget-0.5.5-portable.zip` | `04386B541C5B94C8769EC5E0AE3426CA6FF378CF21B55E7B6EE8821EF4DAEA6C` |
| 安装包 | `desktop/dist/ClassWidget-0.5.5-Setup.exe` | `186D5E144414068C009CF01F18558D3C52208EFED8A0A7678CA6FE0F7A001A16` |
| 教学包 | `teaching-0.5.5.vitrine` | `9DB04B46C19C7F9FA26A2B5DA1D2FDD897CE4E5430F5284EAAD36935E45BABA1` |
