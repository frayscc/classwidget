# ClassWidget 项目入口

教师在 Studio 管理任职班级，可与教室端共同登记[上午和下午考勤](phase14/README.md)，教室电脑接收[班级通知](phase13/README.md)、[校历与倒计时](phase12/README.md)、[班级课表](phase11/README.md)和值日排班，学生在桌面组件查看今日安排。[轻量客户端 0.7.1](phase18/README.md)保留旧文件并移除迁移入口，教学内容由 Studio 统一发布。当前桌面开发线为 [0.10.0 教室外观与天气](phase21/README.md)（`codex/phase21-classroom-visuals`），参见 [单容器试运行](phase17/README.md)，验收状态见 [STATUS](STATUS.md)。不要从旧桌面分支构建平台。

| 需要解决的问题 | 入口 |
|---|---|
| 本轮做到了哪里，接下来做什么 | [状态和证据](STATUS.md) · [路线图](ROADMAP.md) |
| 教师能看什么、如何排班、断网怎么办 | [产品规则](PRODUCT-RULES.md) · [决策记录](decisions/001-platform.md) |
| 三端如何共享数据和版本 | [架构](ARCHITECTURE.md) · [协议](phase10/protocol.md) · [数据模型](phase10/data-model.md) |
| 如何保持原版界面和插画 | [设计规范](DESIGN-SYSTEM.md) |
| 如何分工、构建及验证 | [开发手册](DEVELOPMENT.md) · [项目指令](../AGENTS.md) |
| 如何准备校内服务器和回退 | [部署入口](DEPLOYMENT.md) · [操作手册](../deploy/README.md) |

## 从现有阶段接手

先看状态、当前分支、未提交文件和任务涉及的模块说明。需求按最新用户决定和决策记录执行。代码与产品规则冲突时记录并修复差异。Phase 02–09 是历史交付，Phase 10 早期任务书保留当时分工和停点。它们不决定当前授权。更新业务时同步相关文档及测试，验收记录标明日期、提交、环境、缺口。
