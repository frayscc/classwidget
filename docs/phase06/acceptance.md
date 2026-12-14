# Phase 06 验证记录

分支 feature/desktop-management；不合并 main。教师原配置未作为测试夹具，原密码、课表与布局保留。所有自动 UI/IPC 测试使用 .local/desktop 中的隔离配置。

已执行组件 check、32项模型/bundle测试、build、pack；School Calendar 0.2.2、Countdown 0.2.2、Schedule 0.2.4 源码及 shared 与 Phase05 稳定提交无差异。此前 Rust 262项通过；托盘新增图标回归后最终结果随构建更新。

原生基准截图 baseline-phase05.png 已保存。新品牌/导航/常规页在 Windows11 26100 原生窗口实际查看，已确认可访问导航按钮、版本0.3.0、三个已安装组件、管理外观菜单的系统/浅色/深色选项；尚未把未保存的截图或未完成的主题操作记为交付证据。

托盘权限状态使用与普通菜单相同的 Decor、16DIP图标槽及禁用色，权限区有分隔线；新增图标映射测试。兼容性专项结论与仍需实测的 Win10、Win+D/M、Explorer恢复、多屏DPI、旧显卡等见 [兼容性审计](windows-compatibility.md)。Windows10 未实测。

产品边界不变：不开发课程表 GUI，不修改已验收权限核心，不新增教学组件或远程服务。完成后等待人工验收。

最终构建补充：Rust fmt/clippy（-D warnings）和263项测试通过，release构建成功；NSIS构建无警告。最终程序实际进程12项回归通过，报告为 .local/desktop/lock-integration-1bdb3047287274ec/report.json。首次因原版宿主运行被防冲突检查阻止，退出原版后复测通过。教师私有配置23文件哈希保持不变。此次未重复完整300秒实时时长测试，沿用此前单调时钟边界和用户Phase05人工验收；不声称Win10已测试。
程序SHA256：B24D414E6E669B02F456A373E4AF28563716D2463F44F20CB724A32649D7C07A；安装包：BC8A7CB7953866B3B7B93E826D997B8376781BD32C1DBF115FCF79C8D40F52C4。

## 2026-12-14 Windows 11 26100 x64 补测

- 发布版实际进程回归含 12 项权限检查和 2 项真实空闲检查。第 295 秒仍解锁，301.60 秒已经锁定，宿主保持运行，布局字节一致。使用 -NoEdit 隔离配置，未覆盖编辑中撤销。报告位于 .local/desktop/lock-integration-6971518c52d15d8b/report.json。
- [浅色管理窗口](screenshots/management-light.jpg)和[深色管理窗口](screenshots/management-dark.jpg)均来自发布版。通过测试账户 SaveConfig 预设中文和主题后打开，未测试 Windows 主题热切换。
- [锁定浅色菜单](screenshots/tray-locked-light.jpg)和[解锁深色菜单](screenshots/tray-unlocked-dark.jpg)来自临时 Rust 测试窗口。使用实际 flyout、原菜单条目和图标，指定状态与配色，调整窗口枚举标记和展示时长以便截图。未覆盖 Explorer 点击、系统材质自动切换。临时入口未编入交付程序。
- 三个教学包及 Vega 1.1.1 时钟共八次浅深原生离屏渲染成功。Vega 在忽略目录由只读参考源码副本用当前 SDK 打包。输出在 .local/desktop/phase06-render，未作为桌面运行证据。
- 修正卸载器对无 --background 自启动命令的匹配。scripts/test-desktop-package.ps1 以独立注册项、开始菜单和中文空格路径编译同一 NSIS 脚本，三轮安装、同版覆盖和卸载通过。检查两种本安装命令的清理、其他路径命令保留、未知文件保留与载荷一致性。未覆盖实际登录或跨版本升级。未卸载用户现有程序。新安装包 SHA256 为 3C9A2E07BA7EC2635B72242765F3B26513FFA6492962BFA2670A49E0CA98FE4E，取代上文旧安装包。主程序哈希不变。
- 原版 Vitrine 在宿主测试期间正常退出，结束后恢复。Windows 10 22H2、Win+D/M、Explorer 重启、多屏 DPI 及编辑交互仍待实测。当前不创建验收标签，不合并 main。
