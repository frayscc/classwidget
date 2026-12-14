# ClassWidget Desktop Management

ClassWidget — A Desktop Widget Platform for Teachers。教师近距离使用的原生管理窗口，与学生远距离观看的 Desktop Widgets 共享品牌，不共享信息密度。

## 实现与尺度

复用 Slint 1.18 Fluent 控件、原生窗口与既有 Rust 权限服务，不引入 Web/CSS 框架。`ui/panel.slint` 的 `ManagementTokens` 是管理端语义入口；组件继续使用根 DESIGN.md 与 shared 模块。新增页面复用 NavItem、Page、PageTitle、Caption、Card 与原生 Button/LineEdit/ComboBox/Switch。

| 角色 | 规范 |
|---|---|
| 默认强调色 | 浅 #075BC8 / 深 #91C4FF；选中、焦点和导航图标使用同一蓝色 |
| 错误 | 浅 #B92231 / 深 #FFACB5；同时显示文字，不只用颜色 |
| 其他业务语义 | 沿用根设计系统的红、靛蓝、蓝、橙、绿、紫，不另建品牌色 |
| 背景/文字/边框 | Slint Fluent Palette；不使用固定白底黑字，不依赖壁纸染色 |
| 字体 | 跟随现有语言映射，中文 Microsoft YaHei UI；正文 14 DIP，辅助 12 DIP，分组 16 DIP，标题 22 DIP / 600 |
| 间距 | 4 / 8 / 12 / 16 / 24 / 28 DIP；页面左右 28、顶部 28，列表与表单保持对齐 |
| 圆角 | 管理面板 8 DIP，导航 6 DIP；原生输入和按钮沿用 Fluent 控件 |
| 导航 | 224 DIP，38 DIP 行高；图标＋文字，选中蓝色浅底＋左标记；Tab 聚焦，Enter/空格激活 |
| 控件 | 原生按钮至少 32 DIP 高；原生禁用、悬停、焦点、键盘与输入语义，不用图片模拟控件 |
| 表单 | 一行一个设置，标签/辅助说明在左，输入在右；错误紧邻输入，内容不足时滚动而非缩字 |
| 列表/表格 | 优先复用现有组件列表；未来业务表格使用固定列语义、清晰行分隔及可滚动内容，不嵌套卡片 |
| 弹窗 | 简短标题、单一任务、主次操作；密码输入默认为隐藏，取消/Esc 安全返回；不展示或记录密码 |
| 状态 | 保存结果、离线目录、安装错误沿用实际状态；不创建假统计或装饰性占位标签 |

原生 Fluent 交互控件保留平台提供的控件色与高对比行为；产品导航和自绘强调元素统一 Apple Blue。管理主题保存到 `managementTheme`：0 系统、1 浅色、2 深色。主题写入与其他管理设置经过同一个 Rust 权限提交。密码窗口读取同一配置。组件主题不随管理端更改。

## 布局与权限

默认 980×680 DIP，最小 760×590 DIP，内容区保留滚动，商店/画廊根据可用宽度调整列数。PerMonitorV2 清单保持不变。尺寸以 DIP 表述，不能用屏幕像素代替；高 DPI 多显示器需实际设备验收。图标 ICO 含 16–256 像素多档，SVG 为可编辑源，生成脚本纳入版本管理。

侧栏分“桌面组件”“教学管理”“系统设置”。安全与常规合并。教学管理只显示已实现的课程表。后续页面遵循 docs/phase06/architecture.md 的页面注册步骤。

锁定时桌面继续展示，管理窗口撤销并关闭；托盘仅提供状态、关于和管理员解锁。解锁标识来自真实鉴权后的管理进程生命周期，不是独立权限变量。新按钮和页面必须经过既有 `with!` 回调守卫和 `security::mutate` 最终写入检查。轮询不续期，导航和有效设置操作续期，300 秒策略不变。

## 参考与取舍

[Apple Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars)、[Apple App icons](https://developer.apple.com/design/human-interface-guidelines/app-icons/)、[Windows Navigation basics](https://learn.microsoft.com/windows/apps/design/basics/navigation-basics)、[Windows NavigationView](https://learn.microsoft.com/windows/apps/design/controls/navigationview)。参考分组、浅层层级、选中反馈与小尺寸辨识，不复制 Apple 图标，不把 Slint 宣称为 WinUI。

Impeccable 的一致性/适应性审计、Taste Front 的排版和克制原则、UI/UX Pro Max 的导航/状态规则用于本阶段。网页 Hero/CTA/照片、移动端布局和不支持 Slint 的栈建议不套用。Awesome DESIGN.md 技能未安装，不声称使用。原生实测截图与离屏渲染必须分别记录。


## 课程表管理

复用 Fluent 表单、ManagementTokens 与现有页面栈。顶部按名称选择桌面实例，隐藏内部编号。五个页签分别处理每周课程、教学周、调休、导入导出、版本管理。

每周课程以节次为行，左侧只填一次上下课时间，右侧周一至周五各占一列。普通格编辑两周，点「分」在底部编辑两周科目。不同科目显示本周值与「单」或「双」标记。空格表示无课。长列表垂直滚动，保存操作留在底部。演示课表、未保存、校验错误和提交结果用文字明确提示。

日期输入统一复用 Slint CourseDate、Fluent 按钮和数字框，中文年月与星期，周一为每周第一天。首周只可选择周一，其他日期可选任意有效日，原生设置可清空。教学周只设置首周周一和末周，当前周次只读。调休按日期升序排列，每行选择来源单双周和星期，不提供逐节临时调整。保留旧数据的说明和导出入口。

版本管理将桌面课表名称与另存版本分行处理，已保存版本按新建顺序倒排。载入前保护当前草稿，删除时显示版本名并再次确认。名称不改变实例编号。
