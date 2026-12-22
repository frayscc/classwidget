# 平台架构

```mermaid
flowchart LR
    S[教师浏览器 Studio] <-->|HTTPS 和 WSS| C[既有 NPM]
    D[Windows 宿主] <-->|HTTPS 和 WSS| C
    C <-->|HTTP + WS| N[单容器 NestJS 和 Studio]
    N <--> P[(本地 SQLite WAL)]
    D --> W[教学组件]
    D <--> L[布局、旧记录与受保护缓存]
```

- [Studio](../studio/README.md) 采用 React、TypeScript、Vite。正式构建使用同源 API。班级与用户决定缓存作用域，切班不能用旧响应覆盖新班级。Mock 只用于本机体验。
- [Server](../server/README.md) 负责最终鉴权、学校日期、排班和快照。正式服务与 Mock 共享 [campus.mjs](../contracts/phase10/campus.mjs) 和 [rules.mjs](../contracts/phase10/rules.mjs)。持久化由 [SQLite 迁移](../server/src/sqlite-schema.ts) 和服务事务实现。
- [Desktop](../desktop/docs/phase10.md) 使用 Rust、Slint 和 Vitrine 2.0.4。设备凭据、缓存与本地 TeachingData v1 分离。联网值日、[校历与倒计时](phase12/README.md)和已发布的[班级课表](phase11/README.md)取服务器投影，原件保留供查阅及主动迁移。教学组件只读取必要运行时数据。[轻量化规则](phase15/README.md)覆盖历史文档中的本地回退。
- [REST](../contracts/phase10/openapi.json) 与 [WS](../contracts/phase10/events.schema.json) 是三端契约。接口版本 2.4.0，HTTP 前缀仍为 /api/v1，事件子协议 classwidget.v1，展示版本 2。桌面版本号单独维护。

单校扩展 `GET /api/v1/installation` 只返回 initialized、schoolId、schoolName。首次建校使用带正确 Origin 的同源 JSON POST，提交 token、username、password，事务写入学校和首个管理员后返回 201。已建校返回 409，错误来源或凭据返回 403。单校启动仅允许同一学校 ID，学校名可在环境中更新。旧版 PostgreSQL 代码保留在开发树兼容性测试中，单容器成品不含 PostgreSQL 驱动、服务器或 Caddy。

## 学校与班级

学校校历发布只向教师提供新版本。班级确认采用时服务器校验学校版和班级版，重新生成预览并核对内容，成功后按班级日历同步。教室只接收学期范围。班级倒计时独立发布，桌面以当前绑定、组件实例和事件 ID 维护关联。详见[校历与倒计时](phase12/README.md)。

## 班级通知和确认

[通知模块](../contracts/phase10/announcements.mjs) 在同一事务内检查所有目标班级，按班级生成独立通知。仅订阅班级变化的教师可刷新对应班级数据。设备使用 `announcements=1` 选择扩展，按通知修订上报应用，再按通知 ID 和内容修订提交手动确认。旧设备只报展示修订时，通知页不能标成已应用。更新时只改置顶不会使确认失效。详见[同步与兼容性](phase13/README.md)。

## 保存到教室

1. 发布使用名单、日历、排班修订，日常事实另走命令。服务端原子写入并更新目标版本。并发冲突保留草稿，未知结果先查原操作。
2. WS 通知版本变化。设备在绑定、重连、跨日及周期核对时主动拉取。校验学校、班级、绑定代次、结构及版本后应用，再回执。目标版本与实际应用版本分别展示。历史更正若改变当前或未来投影也须触发更新。
3. 断网可显示今日及后续 14 天有效缓存，过期提示联网。已知撤销后清理，完全离线无法立即感知撤销。锁定、在线和请假信息新鲜度分开校验。详见[同步协议](phase10/protocol.md)。

## 考勤

[班级考勤](phase14/README.md)复用名单、任职、学校时区、展示修订、事件订阅和操作结果查询。[规则](../contracts/phase10/attendance.mjs)按班级启用，按日冻结名册。一次修改在同一事务中保存两段快照、操作者与更正原因，推进考勤修订、请假核验修订与展示修订。[迁移 006](../server/migrations/006_attendance.sql)负责持久化。教室使用独立绑定和本机锁的授权，展示投影不带名册。已启用考勤的在线宿主解锁后通过现有设备上下文核对姓名和学号，名单按会话、设备绑定、学校日期和名册修订短时缓存。提交用原始学号及考勤和名册修订校验。离线沿用受保护的展示缓存。

服务端按请求选择历史范围。今日考勤只取指定日，设备榜单回看 90 天，值日保留未封存日期、轮换事实及请求区间。更正仍可读取完整历史，跨班授权、事务及修订规则继续生效。
