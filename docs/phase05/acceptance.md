# Phase 05 验收记录

日期：2026-12-11。状态：带锁程序、便携包及独立安装包已生成；用户在 Phase 06 请求中明确确认 Classroom Lock、管理员密码及 5 分钟自动锁定已通过人工验收，并授权进入 Phase 06。

## Git 开发安全

- 基线 main 与 origin/main 同为 d7fdc54；已 fetch 验证 0/0，无未提交用户改动。
- widgets-v0.2-stable 归档纯组件版本；所有开发位于 feature/classroom-lock，未推送、未合并 main。
- 原始 Vitrine 2.0.4 / 58d8b6e54033d32577beeeebf2c59ada5a6dff4c 通过 subtree 单独提交 cd1d855；树与固定上游一致，无嵌套 .git，保留 MIT 和版权声明。
- references/ 保持只读；node_modules、target、dist、安装产物和私有运行数据不提交。

## 原始程序与桌面前置检查

- 使用官方 Cargo workspace 和原始 release 命令构建成功，原始产物 SHA-256：A3B0164D11555C6100CF8B4638550A66CA3CFA18B7E656DEA37FF71F4E0B2439。
- 用户已在本聊天确认原始程序实际运行：三个组件、Win+D、Win+M、桌面图标均正常；完成业务改造前的门槛。
- 工具链：Rust/Cargo 1.100.1，Visual Studio 2022 Build Tools 17.14.45，Windows SDK 10.0.26100.0；NSIS 3.13 用于独立测试安装包。

## 功能及入口检查

- 唯一 Rust 权限服务；首次初始化、随机 Salt 的 Argon2id、二次确认、显示密码、解锁、旧密码复核改密、全局失败限速。
- 每次启动锁定；Unlocked 不持久化。固定 300 秒单调时钟管理空闲计时，立即锁定和系统会话/电源撤销。
- 锁定时取消编辑预览、退出失效管理窗口、拒绝设置与包修改、拒绝托盘/CLI/快捷键编辑及应用主动退出；不重启组件。
- 面板、设置、画廊、本地/商店安装卸载、自启动、开发目录、原生添加删除/拖拽/缩放都在实际 Rust 执行边界检查。异步解压提交和排队命令绑定原 epoch。
- 本机 IPC 仅回环，nonce 每次启动随机；长度/并发/读写超时有界，内容不写日志。损坏凭证保持只读，不变为首次初始化。
- 原生文件选择框有独立会话撤销观察器，模态菜单在 epoch 变化时取消；旧编辑不因快速锁定再解锁而保留。

## 自动化测试

- `cargo fmt --all --check`、`cargo clippy --all-targets --locked -- -D warnings` 以及 `cargo test --workspace --locked` 已通过，262 项 Rust 测试。
- 包括 9 项权限核心测试：299/300 秒边界、有效管理续期、轮询不续期、随机 Salt、失败限速、启动/初始化/重启锁定、旧密码验证、持久化失败及损坏哈希拒绝。
- 包括真实 Rust 命令写入边界测试：管理操作默认拒绝且无文件写入、保存布局跨锁保留、旧会话不能提交、安装包已解压但锁定后无法替换、损坏权限服务不重新初始化。窗口消息解析回归覆盖会话代次。
- `npm run check`、现有实际 bundle 测试 32/32 通过；此前 build/pack 已通过。组件源码、shared、配置键、版本及既有构建测试脚本与稳定标签无差异。

## 实际进程集成测试

脚本：`scripts/test-desktop-lock.ps1 -Idle`，使用随机的内存测试密码和全新 `.local/desktop/lock-integration-*` 配置；不读取或迁移教师课表。报告仅记录检查结果，不保存明文密码或 nonce。

实际进程已通过十项检查：启动锁定、无效 IPC、确认不一致、错误密码限速、三个包初始化、解锁设置/画廊提交、锁定写入/CLI 绕过拒绝、旧会话拒绝、改密、重启锁定并保留布局。原始报告在 `.local/desktop/lock-integration-d099274eb8d2634d/report.json`，未提交私人运行数据。

连续空闲实测运行到 240 秒仍解锁，随后用户解锁 Windows，管理员会话被撤销，导致“继续保持解锁”的自动断言中断；不能把该次运行记为完整 300 秒自动测试通过。299/300 秒边界由注入时钟单元测试通过。用户随后停止 Computer Use，自动驱动结束，手动测试配置保留。最终人工验收以用户 Phase 06 附件中明确确认的结果为准。

## 原生渲染与截图

- 原始构建完成三个组件各两主题的原生离屏渲染，六张图已检查；属于离屏证据，不是实际桌面截图。
- 带锁产物再次完成三个组件双主题原生离屏渲染，六次退出 0，抽检日历浅色、课表深色。结果在 `.local/desktop/phase05-renders/`。
- 原生密码设置窗口的可访问控件已检查。Windows 锁屏期间截屏返回黑屏，随后用户按 Esc 停止 Computer Use，未生成可用的实际界面截图；不以黑图、拼图或离屏渲染冒充桌面操作。

## 构建和安装包

构建脚本 `scripts/build-desktop.ps1`；打包脚本 `scripts/package-desktop-test.ps1`。已交付 `desktop/dist/ClassWidgetDesktop-Test/ClassWidgetDesktop.exe`、便携 ZIP 与独立 NSIS 测试安装包。release 构建成功；NSIS 编译无警告，静默安装、卸载以及测试快捷方式/卸载注册项清理检查通过，未覆盖原版。

SHA-256：

- 程序：`DD253761ED88655B69693F39BA1C5E18F59F91423D7A939381DECC787A96036C`
- 安装包：`7B8A1B3BCD9447F821D8AECDDB04EFB6DB9CFBCFBE9C3E448B7B09338F737847`
- 便携 ZIP：`79D8D002915566250CBA0D5A54627A3D770FEBAD3E91B81E43EA9E7019F49B99`

用户最后手动测试的数据位于 `.local/desktop/lock-integration-adb7ac58f1351492`；`continue-manual-test.ps1` 保留该配置的启动入口。数据及已建立的密码不得清空、覆盖或重新初始化；后续阶段若需迁移，必须备份、鉴权和校验。

## 尚需人工确认及安全边界

- 原版基线的桌面验证已经通过；带锁版本的教室现场 DPI/投影、Win+D/Win+M、拖拽手感、实体锁屏、注销、休眠及恢复仍需教师验收。不会把未执行的物理操作记为通过。
- 应用级锁不防同一 Windows 账户改文件、读私有 IPC 信息、调试或任务管理器结束进程；不拦截 Windows 安全快捷键或关机。
- 默认数据根 `%APPDATA%/ClassWidgetDesktop`，与原版完全分离；演示课表不是教师个人课表的自动迁移。
- 离线恢复脚本先确认、备份并校验凭证，仅重置 security.phc，不提供万能密码，不删除课程与布局。脚本语法检查通过，教师个人凭证恢复不代为执行。
