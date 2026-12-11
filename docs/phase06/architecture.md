# Phase 06 架构与扩展边界

## 当前实现

`vitrine-app`、`vitrine-desktop`、渲染与 SDK crate 名保留；应用二进制是 `classwidget`，分发名 `ClassWidget.exe`。`brand.rs` 的产品版本 0.3.0 与 Cargo 引擎 2.0.4 分离，保证组件最低引擎版本判断不退化。

Slint PanelWindow 复用原有页面栈：0 我的组件、1 添加、2 组件包、3 常规/安全、4 实例设置、5 预览、6 上游商店、7 商店详情、8 关于。CLI/bridge 支持 general/security/about 等既有字符串路由。页码只用于 UI，不是权限。

导航激活调用 `navigated`，经 `with!` 验证当前客户端并记录有效管理活动；主题使用 `set-theme` → SaveConfig，同样由 Rust authority 在实际提交时验证原会话。主题、布局、包管理都不恢复面板直接写文件。`@poll` 不续期，管理 watch 在会话失效时关闭窗口。只读的公开托盘 About 保留，不提供管理写入。

## 添加未来模块

1. 在 Slint 页面栈添加唯一页码和实际页面，先复用 ManagementTokens、Page 和原生控件。
2. 在 panel.rs 的 navigate 中注册稳定字符串路由，侧栏按“教学管理”分组添加入口；未实现路由不显示入口。
3. 用户回调使用 `with!`；跨进程/异步修改新增明确 Op，在主进程验证会话后提交，禁止文件旁路与前端 bool 权限。
4. 对锁定、撤销后异步提交、原数据兼容做回归；实际可用后再显示导航。

不预先引入插件路由框架、数据库、空业务页面或 Data Core。

## 下一阶段课程表 GUI

桌面组件负责展示，管理端负责业务配置，未来统一数据层负责存储分发。现阶段 Schedule 的 settings JSON 和实例 storage 继续是权威数据；学校校历与课程表教学周模型仍独立，不借 UI 阶段改写单双周、调休和临时调课优先级。

下一阶段先把现有 parseData/验证规则映射为原生编辑表单，读取真实实例设置，提供导入预览、字段错误、未保存提示和差异确认；通过 SaveLayout 或明确业务 Op 原子提交。先为一个 Schedule 实例建立可回滚 GUI，再在明确的数据契约后扩展统一教学层。Web 连接、远程分发、值日和考勤另行授权。
