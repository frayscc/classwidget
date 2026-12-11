# Phase 05 Desktop 架构与实施状态

## 源码基线

官方来源：https://github.com/vitrine-org/vitrine.git 。Vitrine 2.0.4，固定提交 `58d8b6e54033d32577beeeebf2c59ada5a6dff4c`，与 docs/source-audit.md 一致。

通过 `git subtree add --prefix=desktop ./references/vitrine <commit> --squash` 导入原始 Git 对象，未复制参考目录的未跟踪文件。desktop/ 无嵌套 .git，保留上游 LICENSE（MIT，Emanuele Frascella）、Cargo.lock 和构建方式。完整源码由根仓库跟踪，其他电脑 git pull 无需初始化子模块。

稳定组件归档：`widgets-v0.2-stable` 指向 `d7fdc54`。开发分支 `feature/classroom-lock`；不自动合并或推送。源码导入与后续实现分别提交。

## 当前状态

已完成原始源码导入、工具链安装、原始 release 构建、六张双主题原生离屏渲染及初步权限审计。**尚未实现 Classroom Lock，不得把当前 desktop 可执行文件视为安全版本。** 原始桌面运行验证为业务代码修改的前置条件，仍待人工检查。已验收的三个组件未修改。

## 后续设计（尚未实现）

Runtime 持有唯一 SecurityManager，单调时钟维护默认 Locked、会话代次和 300 秒管理操作期限。认证在 Rust 中完成，使用成熟 Argon2id、随机 Salt 和有界失败退避；仅保存密码哈希，启动不恢复 Unlocked。Windows 锁屏、注销和休眠恢复撤销代次。

原生 Slint 面板是独立进程，不能各建一份安全状态。需要受限的本地 IPC 将真正的管理写入提交到 Runtime；不能仅在面板检查后仍直接写文件。请求只承载明确允许的操作，管理授权由主进程验证；异步下载与文件选择结束后，在提交边界再次验证同一会话代次和期限。失败默认拒绝。

锁定转换应取消编辑、恢复未提交的拖拽预览、关闭或冻结管理窗口、更新托盘，保留已保存配置，不重启组件。组件时钟、渲染、后台数据刷新不算管理员活动。不得直接复用上游 Runtime.locked：它表示 Windows 会话锁定和暂停渲染，并非管理员权限。

开发数据目录、单实例互斥体与 IPC 名称都必须与原版隔离。原版 paths.rs 没有自定义数据根参数；在完成隔离实现和验证前，不启动二次开发宿主。即使数据目录隔离，也不得并行运行争用同一桌面的宿主。
