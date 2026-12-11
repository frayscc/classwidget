# Classroom Lock 权限入口初审

审计基线：Vitrine 2.0.4 / `58d8b6e54033d32577beeeebf2c59ada5a6dff4c`。以下均为实际源码入口；目前均未接入权限核心，审计不代表修复完成。独立 classroom-security crate 已实现权限与密码模型并通过测试；当前应用仍没有锁定能力。

| 入口 | 实际模块 / 函数 | 必须保护的提交边界 |
|---|---|---|
| 托盘、右键菜单、退出 | runtime.rs: tray_menu / widget_menu / command | MenuCommand 各管理分支，不能仅隐藏菜单 |
| CLI 安装、文件关联 | main.rs: install / main / parse_args | package::install 之前；主进程未运行不能绕过初始化/认证 |
| CLI 编辑/退出、快捷键 | runtime.rs: host 消息解码 / handle / command | HostMsg::Command、WM_HOTKEY、注册消息均不可被视为授权 |
| 拖动、缩放、添加和删除 | runtime.rs: edit_input / edit_action / set_entry / add_instance_at / remove_instance / save_layout | Action::Commit、删除实例 storage、布局持久化；锁定时取消 preview |
| 独立管理面板 | main.rs: spawn_panel；panel.rs: run / State::update_layout | 独立进程不能信任自己的 bool；所有写入需主程序统一授权 |
| 实例配置 | panel.rs: apply_setting / State::update_layout | 配置验证通过后、实际写入前再检查 |
| 本地安装/卸载 | panel.rs: on_install_file / on_uninstall | 文件选择返回后重新鉴权，包替换/删除前检查 |
| 商店安装/更新 | panel.rs: install_from_store；store.rs: install_bytes | 下载完成到 package 安装之间再次检查会话代次 |
| 随程序附带包的启动安装 | runtime.rs: install_bundled；package.rs: install_unless_older | 不能借自动启动升级绕过包修改权限；首次引导需明确区分 |
| 通用设置、主题、自启动 | panel.rs: config.save 各回调；shellapi.rs: set_autostart | settings.json、注册表修改均受保护 |
| 收藏、排序、隐藏、画廊 | panel.rs: save_prefs | gallery.json 也属于管理状态 |
| 面板通信 | bridge.rs: claim_or_forward / listen / forward | WM_COPYDATA 的 page/instance 是导航请求，不是认证凭证 |
| Widget 输入、脚本副作用 | runtime.rs: pointer / Effect::StorageSet / Effect::Prompt / Event::Prompt | 禁止锁定时通过输入写业务数据；区分必要自动刷新，不刷新会话 |
| 系统会话/电源事件 | runtime.rs: HostMsg::SessionLocked / DisplayOn、power.rs | 增加注销/挂起/恢复撤销；不能仅暂停绘制 |
| 系统关闭、崩溃 | runtime.rs 主循环与窗口过程 | 区分应用主动退出与系统结束会话，不阻断 Windows 关机 |

表中函数名需要在实施时逐一复核；当前是初审清单，尚未完成调用图及全部异步写入审计。

额外注意：runtime.rs 的 toggle_edit 在关闭编辑模式时会调用 save_layout，自动锁定需要专门取消流程，不能直接复用该保存路径。store.rs 的目录/预览缓存写入、logger.rs 的日志轮转、headless.rs 的临时解包与输出文件应与受保护的业务配置写入分开审计，不得一刀切阻断必要渲染与缓存。

## 密码与恢复设计（待实现）

首次密码两次输入一致后写入随机 Salt 的 Argon2id 哈希。修改密码须在解锁状态重新验证旧密码，失败限速由主程序维护；密码、输入及认证请求不得记录日志。配置损坏应默认拒绝管理，不视为首次运行。

恢复不能提供万能密码。计划采用有 Windows 本地账户文件权限的教师离线维护流程：退出宿主、备份数据、显式重置凭证并重新初始化；必须说明这属于受信任本地账户维护权限。实际恢复工具和流程未实现，不能据此指导教师删除原版数据。

## 边界

应用级权限不防同一 Windows 用户直接改文件、调试进程或任务管理器终止，也不替代 Windows 账户管理。不得拦截系统安全快捷键或系统关机。当前版本未实现任何上述应用级防护。
