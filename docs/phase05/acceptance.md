# Phase 05 验收记录

日期：2026-12-11。状态：**原始构建及桌面运行前置检查通过；Classroom Lock 开发中，尚未交付功能测试版本。**

用户于本聊天确认：原始构建已运行，三个组件、Win+D、Win+M 和桌面图标均正常。该确认完成业务修改前的桌面运行门槛；当时运行的程序是未修改的 Vitrine，因此不包含锁定功能。

## Git 开发安全

- 初始工作区干净；main、origin/main、feature/classroom-lock 均为 d7fdc54。
- 首次 fetch 因现有代理地址带异常末尾引号失败；单次命令 `git -c http.proxy=http://127.0.0.1:7897 fetch origin` 成功，不修改全局代理。fetch 后 main 与 origin/main ahead/behind 为 0/0。
- 创建稳定标签 widgets-v0.2-stable；继续使用已有 feature/classroom-lock。
- 原版源码以 subtree 独立提交；未推送、未合并 main。

## 原始构建

- 已阅读上游 README、Cargo workspace、应用 Cargo.toml、build.rs、release.yml 和 HANDOFF。
- 官方命令：desktop/ 下 `cargo build --release -p vitrine-app`。
- 实际尝试失败：当前 PowerShell 找不到 cargo。常见安装位置未发现 Rust、MSVC / vswhere 或 Windows 10/11 SDK；仅发现 Windows Kits 8.1。
- 已尝试使用 winget 补齐 Rustup 与 Visual Studio 2022 Build Tools C++ 工作负载；结果以本节后续记录为准，不视为安装成功。
- 随后 Visual Studio 2022 Build Tools 17.14.45 安装成功，vswhere 能找到 C++ 工具链；Windows SDK 10.0.26100.0 安装日志返回 0。Rust 初次下载停滞，终止本次 Rustup 子进程后以仅作用于安装进程的合法代理重试，成功安装 rustc 1.100.1 / cargo 1.100.1；未修改全局代理。
- 已用 scripts/build-desktop.ps1 完成原始 release 构建（--locked），退出码 0，用时 10 分 26 秒。脚本通过 PowerShell 语法解析检查。
- 产物：desktop/target/release/vitrine.exe；版本输出 vitrine 2.0.4；SHA-256 `A3B0164D11555C6100CF8B4638550A66CA3CFA18B7E656DEA37FF71F4E0B2439`。
- 构建后 desktop/ 与导入基线无差异；既有原版 2.0.4 的验收不替代此次源码基线桌面测试。
- 本次可执行文件在独立 APPDATA/LOCALAPPDATA 环境下成功完成 Calendar、Countdown、Schedule 的双主题原生离屏渲染，六次均退出 0，已查看六张图。图片在 .local/desktop/baseline/renders/，属于离屏证据，非桌面截图。Countdown 使用缺省未配置日期状态，Schedule 使用默认演示课表。
- 当前 CUA 窗口清单没有暴露实际桌面组件窗口，尚不能观察 Win+D/Win+M 后的组件驻留。因此保留业务代码原样，等待原始桌面运行前置检查。scripts/test-desktop-baseline.ps1 已准备独立数据测试流程并通过语法检查，但尚未执行；脚本会正常退出原版，安装三个包到临时目录，启动原始构建，人工测试后回车恢复原版，不迁移个人数据。

## 待验证

新增权限核心自动测试：`cargo test -p classroom-security --locked` 9/9 通过；`cargo clippy -p classroom-security --all-targets -- -D warnings` 通过；`cargo fmt -p classroom-security` 完成。覆盖启动/初始化/重启锁定、299/300 秒期限、有效管理操作续期、旧异步会话失效、失败限速、持久化失败不替换凭证、损坏哈希拒绝、旧密码复核及随机 Salt。测试使用可注入时钟，无需真实等待 5 分钟。此模块尚未接入主程序，不能替代关键命令权限检查和端到端锁定验证。

组件保护自动回归已执行：`npm run check`、`npm run build` 及 `npm test` 均通过（32/32，含真实 bundle、单双周、调休、临时调课及动态时钟）。`git diff widgets-v0.2-stable -- src shared countdown schedule package.json package-lock.json scripts tests` 为空。此结果不代表新宿主真机运行通过。

之后 `npm run pack` 也成功，产出仍为 School Calendar 0.2.2、Countdown 0.2.2、Schedule 0.2.4；仅新增独立 Desktop 构建脚本，未修改既有组件构建和测试脚本。

源码导入完整性：根仓库 `HEAD:desktop` 与固定上游 commit 的 tree 均为 `1d8e6c4b337249c3e1e094b240c302ac960aef0e`，原始源码未修改。

以下全部未通过本阶段验证：三个包在新构建中的安装与桌面运行、Win+D/Win+M、桌面图标操作、Desktop 修改版构建/安装包、密码流程、权限拒绝及绕过测试、299/300 秒注入时钟测试、异步过期提交、编辑取消、重启锁定、Windows 锁屏/休眠恢复、真实桌面截图与人工验收。Rust cargo test/clippy/fmt 尚未执行，不能标为通过。

尚未新增安全界面，因此没有截图或 UI 设计验收；不以离屏或拼接图充当真实运行证据。组件源码、个人课表及原版运行配置保持未修改。
