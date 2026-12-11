# Phase 06 审计

## 基线与范围

2026-12-11。用户在 Phase 06 请求中明确确认 Phase 05 人工验收通过。`8ee43ec` 为完整 Phase 05 提交，标签 `classroom-lock-phase05-stable`；`widgets-v0.2-stable` 保留纯组件阶段。main 未合并 Phase 05；本阶段从该稳定提交建立 `feature/desktop-management`，不合并 main。

已阅读 AGENTS、PRODUCT、根 DESIGN、README、source-audit、Phase 05 架构/安全/验收、shared 设计模块以及三个组件的模型、设置与源码。Vitrine 引擎固定 2.0.4 / `58d8b6e`，SDK `d93af38`、Vega `10ccd18`；references 始终只读。

## 实际架构

Rust 主进程负责 Win32 桌面嵌入、QuickJS、原生绘制与权限 authority；Slint 管理窗口是独立进程，经带随机 nonce 和会话代次的本地 IPC 提交。面板 bridge 只负责导航请求。Classroom Lock 单一 SecurityManager 已验收，本阶段不重新实现。三个教学包及 .vitrine 协议继续兼容；商店仍使用上游地址和原作者信息。

旧侧栏为五个同级入口，没有产品名称、关于页和管理主题入口。密码区域把教学展示的大字号带入教师设置。旧标题、托盘提示、资源信息和安装图标仍有原品牌。基准截图：[Phase 05 原生管理面板](screenshots/baseline-phase05.png)，以隔离的新测试配置运行，未打开教师密码或课表。

## 身份决策

用户可见品牌 ClassWidget，产品版本 0.3.0；引擎版本仍 2.0.4。应用 exe、窗口、图标、资源清单、托盘、日志、CLI 提示和新安装品牌替换。crate、组件 ID、SDK、.vitrine、商店地址和历史资料保留原名。完整 MIT 版权保留，About 明示基于 Vitrine。

Phase 05 的 `ClassWidgetDesktop` 数据根、Run 值、单实例与 IPC 名已经独立，继续保留以确保升级兼容。没有必要再次改名搬动密码、存储和布局。用户最后的自定义测试配置在 `.local/desktop/lock-integration-adb7ac58f1351492`，只作为原有私有数据保护，未导入演示测试。

## 设计技能

实际读取 Impeccable、design-taste-frontend、UI/UX Pro Max 指导与适用参考。UI/UX 通用设计搜索曾返回网页营销布局，已拒绝套用；改用导航/交互规则。Taste Front 的网页实现、Impeccable 的移动平台专属审计不适用于 Slint。Awesome DESIGN.md 不存在，记录为未使用。Impeccable 发现项目旧 PRODUCT schema / setup 漂移，不擅自执行 doctor 修改已有工具配置。

更改范围和最终实测结果分别见 design、architecture、migration、acceptance。原版参考仓库、教学组件视觉与业务模型不在本次更改范围内。
