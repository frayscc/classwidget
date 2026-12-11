# Phase 05 Desktop 架构与实施状态

## 源码基线

官方来源：https://github.com/vitrine-org/vitrine.git 。Vitrine 2.0.4，固定提交 `58d8b6e54033d32577beeeebf2c59ada5a6dff4c`，与 docs/source-audit.md 一致。

通过 `git subtree add --prefix=desktop ./references/vitrine <commit> --squash` 导入原始 Git 对象，未复制参考目录的未跟踪文件。desktop/ 无嵌套 .git，保留上游 LICENSE（MIT，Emanuele Frascella）、Cargo.lock 和构建方式。完整源码由根仓库跟踪，其他电脑 git pull 无需初始化子模块。

稳定组件归档：`widgets-v0.2-stable` 指向 `d7fdc54`。开发分支 `feature/classroom-lock`；不自动合并或推送。源码导入与后续实现分别提交。

## 当前状态

原始构建已由用户确认三个组件、Win+D、Win+M 和桌面图标正常。Classroom Lock 已接入应用，完成 release 与安装包构建；用户在 Phase 06 附件中确认管理员锁、密码与 5 分钟自动锁定通过人工验收。三个教学组件未修改；完整证据及自动测试的中断情况见验收记录。

## 已实现的结构

### 已实现的独立权限核心

`desktop/crates/classroom-security` 提供可注入单调时钟的 SecurityManager、Argon2id PHC 密码哈希、独立随机 Salt、失败退避、首次设置、改密旧密码复核、300 秒期限及会话代次失效。密码哈希参数固定校验，损坏配置不能被视作未初始化；持久化通过回调事务提交，失败不切换凭证。

权限检查本身不刷新计时，只有调用 activity 的有效管理操作才刷新。authorize 必须在实际写入边界执行，并传入异步任务开始时的会话代次；新会话不会重新授权旧任务。改密成功后撤销现有会话，要求再次解锁。

### 唯一主程序权限服务

`vitrine-app/src/security.rs` 在桌面宿主进程中持有唯一 SecurityManager；各 Slint 辅助进程不持有自己的解锁布尔值。使用 Rust 单调时钟；启动从不恢复 Unlocked。Windows 锁屏、注销、会话断开、挂起和恢复均撤销会话。代次起点每次进程随机生成，避免重启后重复使用旧代次。

独立面板和 CLI 使用仅绑定 127.0.0.1 的内部、长度定界 JSON IPC。它不是 HTTP/Web 管理后台，也不接受远程连接。每次宿主启动生成随机 nonce，保存到当前 Windows 用户私有数据目录的临时 endpoint 描述文件；客户端固定绑定该宿主 epoch 和管理会话。接收体限制 4 MiB、并发连接限制 8、读写有超时；请求内容不记录日志。真正的布局、通用设置、画廊、安装、卸载、自启动和开发目录写入只在主进程完成。未知操作默认拒绝。

安装分两阶段：`prepare_install` 在锁外安全解压到临时目录，主程序在 `commit_install` 再次验证最初的会话，然后在同一权限事务中原子替换。锁定/再解锁也不授权旧下载结果。原生拖拽、删除和快捷键执行与权限撤销使用同一个可重入事务边界，防止入口检查和真正提交之间发生竞态。菜单、快捷键和 CLI 命令也携带会话代次。

宿主每至多 250ms 检查一次期限。锁定转换调用专用 `cancel_admin_edit`，丢弃拖拽预览与编辑覆盖层，恢复 Peek 前的窗口，不走会保存布局的 toggle_edit。失效面板至多 1 秒内退出，异步回调及写入立即拒绝。即使两次 tick 之间发生锁定再解锁，epoch 变化也会取消旧编辑。组件实例、时钟、渲染和必要的自动 storage 写入继续工作，不刷新管理员计时。上游 Runtime.locked 仍仅表示 Windows 会话/渲染暂停，与管理员锁分离。

### 原生界面与测试隔离

`SecurityWindow` / `security_ui.rs` 实现首次设置、两次确认、显示密码、解锁、旧密码复核改密、Enter 提交、Esc 取消及简洁错误提示。常规设置新增安全区域。锁定托盘仅提供状态、解锁和关于；解锁托盘保留全部原功能并增加立即锁定。

默认数据根为 `%APPDATA%/ClassWidgetDesktop`，也接受绝对路径的 `CLASSWIDGET_DATA_DIR` 测试覆盖；缓存同样位于该根内。互斥体、宿主/面板桥窗口类、注册消息和自启动注册表值均与原版隔离。检测到原版桌面宿主时拒绝再启动第二个宿主。安装器使用单独目录及卸载键，不接管 .vitrine 关联，不强制结束原版进程。

首次成功解锁才安装随程序提供的三份已验收包；只有新配置不存在时生成演示布局。已存在的个人课表和实例不会被种子覆盖。没有自动迁移原版配置；教师需要在新配置中显式导入课表。
