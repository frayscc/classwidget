# Phase 06 产品设计

ClassWidget — A Desktop Widget Platform for Teachers。

Desktop Widgets 持续展示教学信息，遵循 Classroom First 大字号；Desktop Management 在管理员验证后管理布局、组件和配置，使用正常桌面密度。两者共享 Apple Inspired Semantic Colors、品牌与清晰层级。

图标是独立设计的模块化 C：蓝色圆角底，三个相互对齐的白色组件表面；单色清晰轮廓，不使用书本/学士帽/铅笔或上游标志。SVG、PNG 16/20/24/32/40/48/64/128/256 与 ICO 在 `desktop/assets/classwidget`；`scripts/generate-desktop-icons.py` 从同一几何定义确定性生成。

导航仅展示可用功能。桌面组件：我的小组件、添加小组件、组件商店、组件包。系统设置：常规与安全、关于 ClassWidget。教学管理的校历、课程表、倒计时、值日、考勤留在架构规划，不建立无功能页面。安全设置与常规同页，密码、立即锁定、固定 5 分钟策略在同一区域。

保留原版列表、画廊、商店、包管理及实例设置。侧栏 224 DIP、蓝色选中状态、可见键盘焦点；标题降到 22 DIP，密码窗口正文 14 DIP。中性明暗表面避免依赖壁纸色；使用原生 Fluent 输入、按钮、开关和下拉框。

详细长期规范以 [desktop/DESIGN.md](../../desktop/DESIGN.md) 为唯一管理端规范；根 DESIGN 和 shared 是教学展示规范，不重复建立矛盾 Token。浅/深实际运行截图和局限在 acceptance 记录，不以设计图代替运行证据。
