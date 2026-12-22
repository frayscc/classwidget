# 集成开发手册

主窗口负责需求、接口与最终验收。子 Agent 按需要承担桌面、组件、后端部署、Studio 或独立复审。先约定文件所有权，独立任务可用独立工作树。共享目录不切分支，不覆盖他人变更。只提交本次源码及证据摘要。检查依赖锁文件、真实配置、证书和私有测试数据不被意外提交。

## Windows 本机复现

在集成仓库根目录用 PowerShell 执行。Node 24.8+，Rust MSVC 与桌面构建环境见根 README。各模块使用自己的锁文件。以下命令面向虚构学校与临时 PostgreSQL，不需要学校服务器。

```powershell
npm ci --prefix contracts/phase10
npm ci --prefix server
npm ci --prefix studio
npm --prefix contracts/phase10 run check
npm --prefix contracts/phase10 test
npm --prefix server run build
npm --prefix server test
npm --prefix server run test:readiness
$env:VITE_STUDIO_HISTORICAL_CORRECTIONS='1'
npm --prefix studio run build
npm --prefix studio run test:platform
npm --prefix studio run test:formal-transport
npm --prefix studio run test:browser
npm --prefix studio run test:rules
npm --prefix studio run test:captains
npm --prefix studio run test:timetable
npm --prefix studio run test:calendar
npm --prefix studio run test:announcements
npm --prefix studio run test:attendance
$env:CW_STUDIO_SERVER_ROOT=(Resolve-Path server).Path
npm --prefix studio run test:campus
```

只想体验界面时执行 `npm --prefix studio run dev`，使用独立静态预览和 Mock，刷新丢失内存草稿。正式构建启用跨日更正需在构建时设置上述变量。

## 轻量客户端

[Phase 15 验收](phase15/README.md) 记录已跑项目与环境边界。先构建教学包，再编译桌面。旧版三端联调结论不能替代新版现场验收。

~~~powershell
npm ci
npm run check
npm run build
npm run pack
npm test
node scripts/render-phase15.mjs
Push-Location desktop
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
cargo build --locked --release -p vitrine-app
Pop-Location
./scripts/package-desktop.ps1 -SkipBuild
./scripts/test-desktop-package.ps1
~~~

## Windows 三端回归

沿用上一节的 server/dist、studio/dist 和依赖。前置条件为 Windows 11、Edge、Rust MSVC、VS C++ 工具及 SDK。脚本检测到桌面宿主时会退出，不能争用或强停。详见[桌面联调](../desktop/docs/phase10.md)。

```powershell
npm ci
./scripts/build-desktop.ps1
cargo test --locked --manifest-path desktop/Cargo.toml -p vitrine-app campus::
node desktop/test-phase10.mjs desktop/target/release/classwidget.exe --studio --timetable-samples
node scripts/test-desktop-lock.mjs --exe desktop/target/release/classwidget.exe --idle --no-edit
```

使用临时数据目录，教师侧通过 API 发布，桌面实际回执，Edge 读取同一班级。按日志末尾 Evidence 目录查找测试报告和截图，不能将测试账号、设备凭据或个人目录提交仓库。修改组件前按 AGENTS 完整阅读设计与参考实现，按变更范围执行真实 bundle 和渲染验证。部署验证见[部署入口](DEPLOYMENT.md)。

## 班级通知回归

[使用与验收](phase13/README.md)涵盖多班权限、撤回、并发冲突、丢失响应、置顶与内容修订。Studio 的 test:campus 以生产静态文件登录临时 NestJS/PostgreSQL，创建测试设备，验证旧版回执、通知应用与手动确认的区别。运行 [Windows 隔离测试](../desktop/docs/phase13.md) 前确认无宿主争用。Docker 演练在恢复和同版本升级后再读手动确认与内容修订。

## 校历与倒计时回归

[校历与逐卡关联](../desktop/docs/phase12.md)使用 Windows 调试宿主和临时数据库。浏览器校历套件检查学校版发布、班级确认、备注、调休、跨班和只读。平台套件检查导航收起、窄屏抽屉、键盘退出和班级切换。

## 课程表回归

[Windows 宿主复测](../desktop/docs/phase11.md)覆盖两个桌面课表实例、断网恢复与撤权。使用 `--studio --quick --timetable-samples` 运行课表 30 次回执采样。以脚本输出区分值日和课表，不把后台回执作为教室实拍。Studio 本机预览启动时优先使用 5516，系统保留该端口时按终端显示的回环地址打开。

[Docker 隔离演练](DEPLOYMENT.md)会用 HTTPS 核对学校发布后空班仍为空、班级确认采用，再验证班级倒计时、双周课表、周六调休、单节停课和冬季作息副本，恢复到新库后逐字段核对日期、事件顺序与显示状态。两个镜像的源码上下文均以仓库为根。修改 Schedule、Countdown 或 School Calendar 共用算法时须同步检查镜像输入白名单。

## 交付

按完整模块汇报提交、测试环境、模拟范围、未验证项。跨模块改动同时更新契约、文档和回归。活动分支及证据以[状态页](STATUS.md)为准。

## 考勤回归

先在根目录执行 `npm run check`、`npm run build`、`npm run pack`、`npm test`。在有原版 Vitrine CLI 的本机运行 `node scripts/render-phase14.mjs`，离屏输出在 `.local/phase14-widgets`。教学包变更后必须重新构建宿主。Studio 的 test:attendance、test:platform 及 test:campus 分别覆盖编辑和历史、值日复核和临时数据库双向同步。按[教室端说明](../desktop/docs/phase14.md)运行隔离宿主验证。最后可在本机运行 `./scripts/package-desktop.ps1 -SkipBuild` 与 `./scripts/test-desktop-package.ps1` 核对 EXE 与随包内容。
