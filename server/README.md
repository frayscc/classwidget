# ClassWidget 校园服务

当前版本见 [Phase 17 单校 SQLite](../docs/phase17/README.md)。设置 CW_DATA_DIR、CW_SCHOOL_ID、CW_SCHOOL_NAME、CW_ORIGIN 和首次 CW_SETUP_TOKEN。CW_STUDIO_DIR 是构建后的静态站点目录。使用 NPM 时 CW_PROXY 指向代理容器。生产单镜像由 deploy/single/Dockerfile 构建。下面的 PostgreSQL 说明供原三容器维护和隔离测试参考。

正式 NestJS 服务实现 Phase 14 契约 2.4.0 / duty-2 / 展示 schema 2。HTTP 和事件仍为 `/api/v1`、`classwidget.v1`。[OpenAPI](../contracts/phase10/openapi.json) · [部署手册](../deploy/README.md) · [04 交接](../docs/phase10/server-handoff.md)

## 运行与测试

从仓库根目录安装独立依赖。需要 Node 24.8+。Windows 集成套件使用本地临时 PostgreSQL 17 进程与随机回环端口。

```powershell
npm ci --prefix contracts/phase10
npm ci --prefix server
npm run check --prefix contracts/phase10
npm test --prefix contracts/phase10
npm run build --prefix server
npm test --prefix server
```

正式运行通过 `deploy/compose.yaml`。独立进程也可使用 `npm run migrate --prefix server`、`npm run bootstrap --prefix server`、`npm start --prefix server`。迁移及初始化连接已存在的 PostgreSQL 数据库；部署脚本负责建立非超级用户及库。初始化按学校 ID 单次，标准输入接收初始管理员密码，或通过 CW_BOOTSTRAP_PASSWORD_FILE 提供。设置 CW_SCHOOL_ID、CW_SCHOOL_NAME、CW_BOOTSTRAP_USER；时区可用 CW_SCHOOL_TZ，默认 Asia/Shanghai。

应用读 CW_DB_HOST、CW_DB_PORT、CW_DB_NAME、CW_DB_USER、CW_DB_PASSWORD_FILE、CW_SCHOOL_ID、CW_ORIGIN、CW_LISTEN 和 CW_PORT。CW_ORIGIN 是浏览器访问的完整 HTTPS 源。正式服务用 HttpOnly、Secure、SameSite=Strict 教师会话，写入另校验同源及 CSRF。在服务端保存 Argon2id 密码摘要、激活码和设备凭据摘要。使用正式域名前，先部署可信证书并限制校园网访问。

## 事务与部署边界

- Nest 控制器接收 HTTP 请求，使用契约验证并调用共享规则。Mock 和正式服务使用同一规则模块。设备和教师认证、业务修订、冲突、事实更正和展示投影使用同一逻辑。
- PostgreSQL 按学校和实体保存教师、任职、名册、学期、学校日历模板、班级日历备注、班级课表、倒计时、排班版本、日期封存、事件、计数、设备、短期请求、结果、审计和事件投递记录。常规班级请求只读取对应班级的历史。应用对同校写入串行化，数据库约束防止两条有效同日履职或同人同日违纪。
- 审计、事件、去重结果与写操作同事务。WebSocket 只在提交后发变更提示，客户端始终为收到的目标版本拉投影。应用回执单独维护，重复或迟到回执不会让进度倒退。
- 当前每个学校一实例、一 HTTPS 域名，数据库租约拒绝同校双服务。跨学校扩展可独立运行同一镜像并隔离域名、凭据及学校 ID。网关必须覆盖 X-CW-Client-IP；应用端口仅在反代网络内使用。
- 首期 PostgreSQL 和服务同机。运维需保留异机备份，不能用单机测试结果推断 J1900 的并发容量或可用性。

## Phase 13 班级通知

迁移 `005_announcements.sql` 新增当前班级快照和只追加的通知历史。旧校历、课表、值日和设备记录不重写。多班发送在同一学校事务内验证所有目标，一班失败整批回滚。通知、设备确认及其历史、幂等结果和事件提交后才通知客户端。独立确认不推进展示修订，也不代表全班已读。

[接口与兼容细节](../contracts/phase10/README.md#phase-13-班级通知)包括设备回执与手动确认的区别、未指定截止日期、旧版设备和通知容量。教师查询返回未过期且未撤回的通知及最近 200 条历史。所有变更和确认保存在 `announcement_history`，按学校、班级和通知 ID 查找。生产备份和恢复应包含该表及 `announcements` 当前快照。

## Phase 14 考勤

迁移 `006_attendance.sql` 新增 `attendance_day`，以学校、班级和日期隔离当天名册及每次上下午登记的操作人、时间、原因和完整快照。原班级保持未启用，旧设备继续使用原请假上报流程。班主任或共同班主任核对当日名册并首次启用后，服务端停用旧请假来源，校内考勤开始生效。登记、值日核验修订、展示修订、操作结果、审计及事件在同一事务提交。跨日更正保留历史快照，设备仅接收当日摘要和近 90 天排行。

[接口说明](../contracts/phase10/README.md#phase-14-考勤)包含启用条件、双修订、登记与更正、历史统计和设备按学号登记。服务端根据绑定鉴别设备，桌面管理密码和会话仍由宿主核验。集成测试覆盖数据库升级、双端并发写入、失败回滚和重启重放，均使用回环临时 PostgreSQL。

## Phase 15 本地多班基线

在仓库根目录先构建服务端，再运行以下脚本。脚本在回环地址启动独立 NestJS 和临时 PostgreSQL，使用随机凭据和虚构数据，结束时删除临时库。

```powershell
npm --prefix server run build
npm --prefix server run test:readiness
```

4 班各 49 人、2 个学期各 20 周。通过 API 建立名单、校历、课表、倒计时、通知、值日、考勤和配对。每班直接写入 200 份模拟考勤快照，推进校内时钟，由服务端封存跨学期值日。4 个班并行请求 5 轮，逐班核对投影、考勤及时段、值日，再抽查首班设备名册、历史记录与未登记日。结果报告 HTTP 耗时（毫秒）和测试进程峰值 RSS（MiB），不含数据库进程。配对交换仅有 4 个样本，其他三项各 20 个。该基线用于同机对比，无法推算 J1900 的现场并发容量或真实教室的应用延迟。

常规投影、回执和单日查询只加载所需的日期、未封存安排和轮换事实。投影保留 90 天考勤排行，封存查询和统计仍可追溯往期。历史更正、统计和大部分写入仍会读取全班历史，同校事务串行，现场需另行验证长期使用后的写入排队和内存占用。
