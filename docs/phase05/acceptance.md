# Phase 05 验收记录

日期：2026-12-11。状态：**前置构建未通过，功能未实现，不能交付为 Classroom Lock 测试版本。**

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
- 尚未生成原始构建程序。既有原版 2.0.4 的验收不替代此次源码基线构建。

## 待验证

组件保护自动回归已执行：`npm run check`、`npm run build` 及 `npm test` 均通过（32/32，含真实 bundle、单双周、调休、临时调课及动态时钟）。`git diff widgets-v0.2-stable -- src shared countdown schedule package.json package-lock.json scripts tests` 为空。此结果不代表新宿主真机运行通过。

源码导入完整性：根仓库 `HEAD:desktop` 与固定上游 commit 的 tree 均为 `1d8e6c4b337249c3e1e094b240c302ac960aef0e`，原始源码未修改。

以下全部未通过本阶段验证：原始构建与三个包安装运行、Win+D/Win+M、桌面图标操作、Desktop 修改版构建/安装包、密码流程、权限拒绝及绕过测试、299/300 秒注入时钟测试、异步过期提交、编辑取消、重启锁定、Windows 锁屏/休眠恢复、真实截图与人工验收。

尚未新增安全界面，因此没有截图或 UI 设计验收；不以离屏或拼接图充当真实运行证据。组件源码、个人课表及原版运行配置保持未修改。
