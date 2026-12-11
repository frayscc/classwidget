# Windows 10 / 11 兼容性审计

目标：Windows 10 22H2 x64（19045）及 Windows 11 x64，同一套 Rust/Slint 代码与 x64 安装内容。审计日期 2026-12-11；当前机器 Windows 11 专业版 26100 x64。**Windows 10 真机/虚拟机未验证，源码可用性不等于验收通过。**

| 项目 | 实际实现及结论 | 待实际验证 |
|---|---|---|
| 托盘菜单 | flyout.rs 自建顶层窗口，Direct2D/DirectWrite 绘制行、图标、分隔线及开关，DirectComposition 呈现；不是系统 HMENU | 两系统双主题、子菜单、焦点/键盘、高对比度 |
| 权限图标 | 复用 Decor 与既有 16 DIP 字体图标槽；Unlock E785、Lock E72E；Fluent 字体不存在时用 Segoe MDL2 Assets。禁用状态文字/图标共用 0.36 强度，不可选 | Win10 字形、125%/150%/200% 对齐 |
| 圆角 | DWM WINDOW_CORNER_PREFERENCE 属 Win11；现在检查 HRESULT，失败时用按 DPI 缩放的 CreateRoundRectRgn / SetWindowRgn；不回退成旧式系统菜单 | Win10 区域裁剪、边缘抗锯齿、菜单动画 |
| 材质/阴影 | 系统背景材质仅在 build >=22621 请求；其余用不透明中性底色。阴影由 DWM/窗口合成策略决定，没有 Win10 自绘阴影的已验收保证；没有阴影仍保持相同排版、图标、开关 | Win10 DWM 阴影、远程桌面、关闭透明效果；两系统不会承诺像素相同 |
| 管理窗口 | 原生 Slint Fluent；Mica 已检测版本，普通内容为不透明明暗 Palette；标题栏暗色 DWM 请求失败不会影响内容。正文统一使用 Win10/11 都有的 Segoe UI，中文沿用雅黑；图标 MDL2 | Win10 原生渲染后端、标题栏明暗与输入法 |
| 图形栈 | gpu.rs 使用 D3D11 BGRA、D2D Factory1、DWrite Factory5、WIC、DirectComposition；硬件失败尝试 WARP。Factory5 最低 Win10 15063，低于目标19045；DComposition 最低 Win8。未发现必须使用 Win11 的基础渲染接口 | 老 Intel/AMD 驱动、WARP、RDP、设备丢失；无可用图形设备仍可能启动失败 |
| 桌面嵌入 | shell.rs 按窗口拓扑查找，支持现代 Progman 子层和旧式顶层 WorkerW，不单靠系统版本猜测；使用未公开 Progman 0x052C，属于兼容性风险 | Win10 legacy WorkerW、Win11 不同 Explorer 构建、壁纸软件共存 |
| Win+D / Win+M | 组件作为桌面层子窗口，不是普通可最小化应用窗口；两系统 shell 层级不同，不能由结构推断全部行为一致 | Win10/11 反复切换、编辑前后、多个桌面与多屏；Phase05 人工结果不能代替本版本两系统验证 |
| Explorer 重启 | TaskbarCreated 后重新注册托盘，detach 并设置 1500ms 重挂定时器；找不到桌面则3000ms重试 | Win10/11 Explorer 崩溃重启、桌面布局与图标层恢复；本次未主动结束用户 Explorer |
| 管理员锁 | 继续既有 Rust authority、Argon2、单调时钟300秒、会话代次、WTS/电源撤销；本次图标与材质不改变权限策略 | Win10 WTS锁屏/注销/睡眠恢复、超时取消原生文件框；不以UI禁用代替鉴权 |
| DPI | PerMonitorV2 清单、菜单 GetDpiForMonitor/DIP、D2D缩放与显示变更重排 | 100/125/150/200%，跨屏拖移、字体回退、中文长标签和最小窗口 |
| 安装 | NSIS 当前用户安装，载荷为同一 x64 exe，无 Win11-only 限制；运行中拒绝安装。默认目录/配置保留，不接管原版 Vitrine | Win10/11 全新安装/覆盖更新/卸载、自启动、路径带空格和中文 |

## Windows 专属调用的界限

`DwmSetWindowAttribute` 函数本身可用不代表所有属性都支持。圆角和系统背景分别采用返回值降级/版本检测；普通 Fluent 控件与自绘菜单内容继续使用相同实现。没有引入图标库、Emoji 或第二套 Win10 UI。能力不足时允许省略系统阴影和模糊，但不省略可读性、状态图标或功能。

## 官方 API 依据

- [DWM 属性支持版本](https://learn.microsoft.com/windows/win32/api/dwmapi/ne-dwmapi-dwmwindowattribute)
- [桌面圆角限制](https://learn.microsoft.com/en-us/windows/apps/desktop/modernize/ui/apply-rounded-corners)
- [IDWriteFactory5 最低 Windows 10 15063](https://learn.microsoft.com/en-us/windows/win32/api/dwrite_3/nn-dwrite_3-idwritefactory5)
- [DCompositionCreateDevice 最低 Windows 8](https://learn.microsoft.com/en-us/windows/win32/api/dcomp/nf-dcomp-dcompositioncreatedevice)

本表是源码兼容性审计，不是 Windows 10 认证报告。优先补测：19045 x64 虚拟机（双主题、图形加速/WARP、真实托盘、D/M、Explorer恢复、锁定），随后教室实机与多屏 DPI；记录系统构建、驱动、缩放、截图与失败日志后再签署人工验收。
