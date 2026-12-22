# Phase 10 桌面端交接

基线 c49b022b86ce12f9538091971711651fc1a6fb26。桌面端使用契约 2.0.0、duty-2、展示 schemaVersion 2 和 WebSocket 子协议 classwidget.v1。

## 教室端使用

1. 解锁后打开「系统设置 → 校内联网」。填入校内 HTTPS 服务地址，测试并保存。
2. 输入这台教室电脑的名称，发起配对。班主任在 Studio 通过一次性配对码批准，桌面获取并核对目标班级后点「确认并接收云端排班」。
3. 首份有效投影应用后，值日卡片切换到云端排班。管理页显示实时或定时连接状态、学校时区下的缓存截止时间、最后应用时间以及服务器回执。断网时卡片显示缓存提示，到期后显示过期提示。跨日只取学校当地日期对应的缓存项。
4. 解锁且在线时，管理页可以确认今日组长履职或按学号登记逃值日。值日卡片和托盘沿用同一学号登记入口。已请假或无法核验时，按界面提示取消或核实后继续。正式排班和云端历史由有权限的教师在 Studio 管理，本机旧记录可在管理页查看。
5. 迁移先选择类别并在本机预览。暂存需要再次确认。分组或期初余额暂存附带来源映射所需的学号及姓名。日历例外取自本地当前课表方案。班主任在 Studio 核对目标映射，请本机重新核验来源，再在 Studio 提交。临时换组、个人考勤记录、履职和违纪明细保留在本机。遇到本地旧排班无法按云端规则无损表达的情况，可分开预览和暂存可用类别。
6. 「解除本机绑定」清除本机凭据和缓存并恢复独立排班。契约 2.0.0 的永久云端撤销由班主任在 Studio 执行。主程序已知授权被撤销后会清理本机绑定。设备完全离线时能展示已下载的有效缓存，直到收到撤销或缓存到期。

## 实现边界

- 联网状态保存在现有宿主数据目录的独立文件 campus-device.bin，用当前 Windows 用户的 DPAPI 保护并原子替换。教学数据 v1、布局、管理员密码和正式教学包沿用现有路径和格式。校内证书由 Windows 信任链验证，REST 禁止自动重定向。连接检测使用契约规定的匿名设备展示端点鉴权响应。
- 后台刷新、回执、当日来源请假核对可在锁定时运行。写操作由主程序核验 Classroom Lock 会话代次、绑定、学校日期和日常守卫。请假复核票据不跨会话；网络结果未知时只保存原操作 ID 供查询。客户端没有离线提交队列。
- 值日展示通过运行时 _teaching 投影和宿主状态提示复用已发布组件。履职历史事实与今日安排分别读取。正式包的 ID、版本、原生设置和安装规则沿用 0.6.0。

## 隔离验证

在仓库根执行以下命令。真实进程测试启动前检查桌面宿主进程，使用虚构名单、新建临时目录和只绑定到回环地址的 Mock。正常退出通过既有权限入口。脚本打印本轮证据路径。

~~~powershell
npm ci
npm run check
npm run pack
npm test
npm ci --prefix contracts/phase10
npm --prefix contracts/phase10 run check
npm --prefix contracts/phase10 test
cargo fmt --check --manifest-path desktop/Cargo.toml --all
cargo clippy --manifest-path desktop/Cargo.toml --locked --workspace --all-targets -- -D warnings
cargo test --manifest-path desktop/Cargo.toml --locked --workspace
.\scripts\package-desktop.ps1
.\scripts\test-desktop-package.ps1
node desktop/test-phase10.mjs desktop/dist/ClassWidget-0.6.0/ClassWidget.exe
~~~

独立启动 Mock 时可先将 $env:CW_MOCK_CLOCK 设为 [DateTime]::UtcNow.ToString("o")，再执行 npm --prefix contracts/phase10 start。仅隔离测试可同时设置 CLASSWIDGET_PHASE10_MOCK=1 和临时 CLASSWIDGET_DATA_DIR 来连接 HTTP 回环地址。

正式后端、Studio 浏览器和校园可信证书需要在后续同一隔离环境联调。Windows 10 22H2、混合 DPI、系统锁屏或睡眠恢复、30 次正式环境发布到应用测量和界面人工验收需另行记录。

## 本轮结果

- 契约检查通过 OpenAPI 3.1.1 的 52 个接口、8 种 WebSocket 消息和 15 份样例。Mock 测试 16 项通过。
- 官方教学包重新构建并归档六个组件。TypeScript 检查和 44 项测试通过。ClassWidget 与原版 Vitrine 分别完成 44 份双主题、多尺寸原生离屏渲染，这些图像为组件渲染证据。
- Rust fmt、全 workspace Clippy 和 319 项测试通过。原有交互式值日管理窗口测试保持忽略。
- Windows 11 24H2 隔离宿主连接 Mock，验证初始锁定、配对取消和批准、首次应用回执、WebSocket 更新、丢失操作回执核对、已请假与未知状态复核、锁定使旧票据失效、来源变更使迁移预览作废、Studio 提交、离线重启、撤销与换班。本轮调试宿主的发布到回执单样本为 1.930 秒。
- 真实宿主回归确认了旧三教学包的布局、画廊、备份及课表绑定升级。独立计时测试中，状态轮询下 295 秒时仍解锁，300 秒到期后自动锁定，桌面组件与布局保持。
- 最终 x64 发布 EXE 也通过完整 Mock 隔离流程，发布到应用回执单样本为 1.914 秒。NSIS 编译、随包教学归档与 EXE 内嵌内容比对、隔离目录安装升级与卸载三个场景通过。

| 发布验证产物 | SHA-256 |
| --- | --- |
| ClassWidget-0.6.0-Setup.exe | 38358D4C263938E67A82021826DA1C2D80B40F03F0FBF0DB98715A1877679259 |
| ClassWidget-0.6.0-portable.zip | 9510A706CE240712052FE518C0C585449EF83802203A7749993AE0B747021DB4 |
| ClassWidget.exe | 788E677C116F7497E1C9AF17949E8E1EA86739CD87227815803C3B6D9E916B77 |

## 集成分支 · 真实桌面进程连接临时数据库

在 Windows 11、Node 24.8+ 和已安装 Edge 的独立工作树中，先按各工程 README 完成 contracts/phase10、server、studio 的 npm ci，构建 server/dist 与 Studio 生产版 studio/dist。指定已核对来源的 Windows EXE。以下两种命令选一。无参数的旧流程仍可使用契约 Mock。

~~~powershell
node desktop/test-phase10.mjs desktop/dist/ClassWidget-0.6.0/ClassWidget.exe --postgres
node desktop/test-phase10.mjs desktop/dist/ClassWidget-0.6.0/ClassWidget.exe --studio
~~~

两者均用临时目录、独立端口和随机数据库密码启动真实 PostgreSQL 与 NestJS。教师端脚本登录正式 API 并连续发布 30 次，检测 Windows 宿主应用回执、另一班计划不变、离线缓存重启、撤销和重绑。加 --studio 会在同一环境额外启动 Edge，登录同班、核对订阅和刚刚写入的实际履职及设备状态。进程退出前删除临时数据库，测试目录保留虚构数据、phase10-report.json 和可选 studio.png。测试仅允许 127.0.0.1 HTTP/WS，不安装系统根证书。延迟包含教师 API 发布起到轮询观察到应用回执的全过程，不包含浏览器点击渲染。

2026-12-21，使用上述 f4ea149 交付 EXE 连接本机真实 NestJS 和 PostgreSQL，30 次回执 p50 2013 ms、p95 2179 ms，失败 0，异班计划未变。另一次单样本通过同班 Edge 读取验证。该组数据不代表校园 HTTPS、J1900 或后续重编译 EXE 的现场性能。
