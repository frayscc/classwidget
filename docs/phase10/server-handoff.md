# Phase 10 · 04 正式后端交接

基线为 A1 契约提交 `c49b022b86ce12f9538091971711651fc1a6fb26`。整体需求来自 [01 后续复审](REVIEW-A1-04.md) 和 [J1900 部署交接](DEPLOY-04-J1900.md)。

## 02 和 05 接入

REST 路径、字段、错误码、WebSocket 消息、展示版本 2 及规则 `duty-2` 沿用 A1。跨日补录或撤销若改变当前有效日期窗口内的展示，服务提交更正时推进 `displayRevision` 并通知本班有效绑定。历史安排保持封存，旧周期更正只更新原周期的统计，同一请求重放不会重复推进。WS 提示只携带版本，收到后拉投影及独立回执。后台设置准备好后，02 和 05 可用同一正式 HTTP 契约，也可继续使用 Mock。

正式服务采用 HTTPS 同源的教师 cookie 与 CSRF，桌面用设备 Bearer。管理侧需要先初始化学校，再用 admin API 邀请并激活教师。Mock 的虚构账号未预装到正式数据库。使用多个学校时部署独立域名和应用实例，数据库按学校 ID 隔离。

## 后端及部署实现

- [服务运行与测试](../../server/README.md) · [迁移](../../server/migrations/001_campus.sql) · [Compose](../../deploy/compose.yaml) · [运维手册](../../deploy/README.md)
- [Windows 镜像脚本](../../docker/build-and-push-lan.ps1)支持 linux/amd64、单独构建 Server 或 Studio、按提交打标、记录推送摘要。Studio 的业务构建由 05 提供。
- 生产数据库一次性初始化、同校事务锁、局部班级读取、有效事实唯一约束、日末封存、可重复初始化及事务内审计/去重/事件投递。敏感入口限频，密码使用 Argon2id，设备只读取当前绑定投影。
- 备份与恢复使用 PostgreSQL custom archive、校验和及新数据库目标。原 Registry 生命周期与应用 Compose 分开。迁移历史由内容校验约束，旧版无法误启动在新版库。

## 已验证与待现场验证

- 原契约检查及历史更正新增回归，验证展示数据、WS 通知、目标与应用版本分开、异班零变化和重放。
- Windows 隔离真实 PostgreSQL 测试覆盖迁移重复执行、初始化、教师与班级授权、两校边界、并发草稿、配对、迁移、事务故障回滚、数据库及服务重启恢复。30 次发布→WebSocket 通知→投影拉取→应用回执中，p50 245 ms、p95 259 ms、失败 0。回执由测试设备客户端发送，延迟仅为本地服务基线。
- J1900 硬件兼容性、真实校内 HTTPS/DNS、集中开机负载、Windows 桌面本机锁定与离线缓存恢复，仍需后续部署及三端联调实测。正式审计留存、密钥轮换周期由学校在上线前确定。
- `npm run check` 验证 52 个 REST 操作、8 种 WS 消息和 15 份样例。`npm test` 的契约、规则及 Mock 共 17 项通过；正式服务的真实 PostgreSQL 集成套件通过。两套生产依赖审计均返回 0 项漏洞。
- Windows 11 回环 Docker 验证 Server 和虚构 Studio 静态产物的 linux/amd64 构建、HTTP Registry:2 推送及 manifest/blob 核对、Compose 启动、Caddy HTTPS/WSS、数据库初始化、备份校验、新库恢复和同版本升级演练。隔离 Compose 从已加载镜像启动，J1900 上的正式镜像拉取与第二个正式版本的跨版本回退尚未实测。
- 隔离镜像验收对应源码 `8c9e9a6aedc6e9fd6df37036363897ee6961ed3e`。其中 Server registry manifest 为 `sha256:51b49300fff40b98c25a919c72e8d19df9c84899c6eb9f00817f35f58fdb39f1`，仅用于回环测试。正式 J1900 和 192.0.2.49:5000 未连接。
