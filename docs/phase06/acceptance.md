# Phase 06 验证记录

分支 feature/desktop-management；不合并 main。教师原配置未作为测试夹具，原密码、课表与布局保留。所有自动 UI/IPC 测试使用 .local/desktop 中的隔离配置。

已执行组件 check、32项模型/bundle测试、build、pack；School Calendar 0.2.2、Countdown 0.2.2、Schedule 0.2.4 源码及 shared 与 Phase05 稳定提交无差异。此前 Rust 262项通过；托盘新增图标回归后最终结果随构建更新。

原生基准截图 baseline-phase05.png 已保存。新品牌/导航/常规页在 Windows11 26100 原生窗口实际查看，已确认可访问导航按钮、版本0.3.0、三个已安装组件、管理外观菜单的系统/浅色/深色选项；尚未把未保存的截图或未完成的主题操作记为交付证据。

托盘权限状态使用与普通菜单相同的 Decor、16DIP图标槽及禁用色，权限区有分隔线；新增图标映射测试。兼容性专项结论与仍需实测的 Win10、Win+D/M、Explorer恢复、多屏DPI、旧显卡等见 [兼容性审计](windows-compatibility.md)。Windows10 未实测。

产品边界不变：不开发课程表 GUI，不修改已验收权限核心，不新增教学组件或远程服务。完成后等待人工验收。
