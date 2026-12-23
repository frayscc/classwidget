# Windows 本地动态壁纸 · 0.11.2

安装包只附解码器，不附第三方壁纸。请自行选择有权使用的文件。

在解锁后的桌面壁纸页开启所在城市并保存。首次解析需要联网。等城市名称和区域出现后，选择或拖入一个 HEIC / HEIF 文件。上一套、下一套和一日光影只改变预览。点保存设置才应用，点保存资料会立即更新这套资源的名称和参考时段。删除前先应用其他壁纸。已有系统壁纸和内置样式 0–9 不变，10 表示本地资源。

开启「自定义每帧时间」会以城市当地的 HH:MM 指定每帧开始时刻，不再按季节拉伸。每帧持续到下一次切换，最后一帧跨午夜。时间可以改变顺序，不能重复。编辑时一日光影按草稿预览，点保存资料可更新当前资源，点保存设置可保存并应用。关闭开关并保存会清除自定义时刻，恢复日照模式。

若原始时刻不能一一对应，编辑初值按帧数均分全天，深浅双帧用 06:00 与 18:00。这些是建议值，均可修改。

## 解码器和分发

选择带 Apple 动态元数据的多图 HEIC / HEIF。安装程序已带所需解码工具，不依赖商店 HEVC 扩展、外部 PATH、管理员安装 VC++ 运行库或首次下载解码器。若显示缺少解码器，请确认安装目录的 heif 子目录未被移动或安全软件隔离。原始素材留在本机。不能保证静态照片、其他编码或非 Apple 私有格式兼容。

维护者从项目根目录执行 scripts/package-desktop.ps1。首次构建需要 Visual Studio 2022 或 2026 x64 C++ Build Tools（含 CMake、Ninja、Windows SDK）、tar、NSIS 3 和项目构建依赖。脚本从上游获取三个固定标签的源码并校验 SHA-256，使用 desktop/target/heic-src 作为构建缓存。NSIS 逐项打包，校验脚本拒绝名单之外的文件。未包含第三方壁纸。

参考 [timewall](https://github.com/bcyran/timewall/tree/master/src) 的 XMP 和 plist 字段及索引语义。timewall 和 [libheif-rs](https://github.com/Cykooz/libheif-rs) 均为 MIT。后者在 Windows 可通过 vcpkg 查找原生依赖。这里通过独立进程使用相同的 libheif 解码能力，避免在管理进程加载第三方编解码 DLL。Rust 使用 roxmltree、base64、plist 和 image。按 [libheif 许可](https://github.com/strukturag/libheif/blob/master/COPYING) 和 [libde265 许可](https://github.com/strukturag/libde265/blob/master/COPYING)，两库属于 LGPL，示例工具属于 MIT。
安装包使用 libheif 1.23.2 和 libde265 1.1.1（LGPL 3.0 或更新版本，可替换 DLL），heif-dec 示例程序改名为 heif-convert.exe，关闭外部插件加载。JPEG 使用 [libjpeg-turbo 3.1.4.1](https://github.com/libjpeg-turbo/libjpeg-turbo/blob/3.1.4.1/LICENSE.md)。第三方声明、getopt 版权、完整许可、对应源码及重建脚本位于 heif/NOTICE.txt、licenses 和 source。This software is based in part on the work of the Independent JPEG Group. This product includes software developed by the University of California, Berkeley and its contributors.

主程序使用 [Visual Studio 可再分发目录](https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution) 的原版 x64 VCRUNTIME140.dll，按微软许可在应用本地部署。开源许可不等于取得 [HEVC 专利授权](https://www.via-la.com/licensing-programs/hevc-vvc/)。未独立确认各地区的专利授权范围，部署和再分发时需另行核实。

## 数据路径与调度

- `paper/imported/heic.rs` 在后台提取全部顶层图。libheif 输出从 1 开始，Apple 的 i、l、d 从 0 开始，仅读取文件时加一。资源目录含 JPEG（质量 94）、每帧最大 640 像素缩略图和 asset.json，不保留原 HEIC。JPEG 为有损 SDR 缓存，未做 HDR 保真承诺。
- `paper/imported.rs` 定义与格式无关的资源。新格式可输出相同的暂存目录和清单。宿主通过 security::mutate 按原会话校验，成功后在数据根的 wallpapers 下重命名目录。输入上限 256 MiB，最多 64 帧、单帧 3400 万像素、总计 6.4 亿像素。外部进程由 Windows Job Object 限制到 768 MiB，180 秒超时，监测输出体积。此限制不等于安全沙箱。异常退出可能遗留隐藏暂存目录。
- 复用天气缓存，地理查询放开原中国区筛选并存储 IANA 时区。历史中国城市缓存沿用上海时区。桌面用 UTC 和坐标计算，时间轴用城市当地日期换算 UTC。夏令时重复小时预览取较早一次，缺失分钟顺延至有效时间。无坐标时提示设置，第三方资源不走内置壁纸的估计时间。
- 复用 daylight 中 NOAA 年角近似、均时差、赤纬与 90.833° 天顶角。solar 以太阳方向向量点积最大选帧，apr 按真实白昼切换。h24 按 t 排序并保留原 i，白天和跨午夜的夜间分别线性映射到参考区间，循环选最近已开始的记录。默认 06:00–18:00 是可编辑的参考值。极昼仅映射白天，极夜仅映射夜间。
- 桌面每次唤醒按 UTC 分钟和坐标核对，跳时无须补帧。复用原后台 Job、Direct2D 表面和玻璃纹理。换帧期间保留旧画面，不持续重绘，不做额外混合动画。每屏缓存上限 2560×1600。时间轴仅后台加载缩略图，播放每步 10 分钟。

## 验证边界

Windows 11 x64 build 26100，独立 CLASSWIDGET_DATA_DIR。未停止在用宿主。测试用 [timewall 示例](https://github.com/bcyran/timewall/tree/master/tests/examples) sun.heic 和 time.heic 各两帧，另构造反向索引 apr、八帧 h24、十二帧汐帆 h24 和损坏文件。[Dynamic Wallpaper Club](https://dynamicwallpaper.club/gallery) 受网站验证限制，没有取得摄影、插画和风景原件。未使用非官方接口。

| 地点与日期 | 日出 | 日落 |
| --- | --- | --- |
| 深圳 2026-06-21 | 05:39 | 19:11 |
| 深圳 2026-12-21 | 06:59 | 17:44 |
| 纽约 2026-12-21 | 07:16 | 16:32 |
| 悉尼 2026-12-21 | 05:40 | 20:05 |

以上为模型输出。原生 Slint 测试窗口按整点驱动实际预览，取 24 张窗口快照。1440×1400 调试测试进程峰值工作集约 222 MiB（包含截图）。十二帧 960×540 缓存 1,167,412 字节。两张 sun 帧分别进入 Direct2D BackdropCache，模糊半径 16，饱和度 1.4，单次缓存 230,400 字节。该值不代表整机显存。

在 desktop 下运行 `cargo test -p vitrine-app -- paper:: solar_clock actual_management_operations native_wallpaper_gallery --test-threads=1`。仅在隔离数据目录设置 CW_HEIC 为专用样本目录后运行 `cargo test -p vitrine-app real_files -- --ignored --nocapture`。后续 imported_glass 需要 sun 样本，native_import_preview 需要深圳城市缓存、CLASSWIDGET_TEST_SNAPSHOTS 输出目录和可选 CW_SCENE 名称。

额外构造 3840×2160 和 5120×2880 两帧纯色 apr。调试构建中两次提取和缩略图生成分别约 0.38 秒和 0.62 秒，测试进程峰值工作集约 59.5 MiB，独立解码器约 60.2 MiB。以 40 ms 间隔采集进程峰值，两者未相加。汐帆十二帧提取约 1.08 秒。纯色样本不代表复杂摄影素材。

未做真实宿主拖放及权限全流程、断网拔线、休眠恢复、系统改时、Windows 重启、真实 4K/5K 摄影素材峰值、Windows 10 或安装升级验收。截图使用隔离窗口，玻璃验证为离屏，均不能替代教室现场验收。

常规壁纸和权限筛选通过 8 项，安全、快捷方式及玻璃筛选通过 23 项（含一项重复）。另行运行文件提取、原生预览和玻璃缓存测试。将新进程的 PATH 限为 System32 后，仅凭城市缓存和本地资源重新生成的 24 张窗口快照与首次逐张哈希相同。未改变系统 PATH 或网络设置。cargo fmt 检查及 vitrine-app 测试目标 Clippy（--no-deps）通过。

## 开发阶段隔离测试包记录

从 18,363,797 字节的 NSIS 包解出压缩数据，按暂存目录文件名重组。24 个载荷文件的 SHA-256 与打包输入一致。检查 PE 导入表，主程序的 VCRUNTIME140.dll 随包提供。解码器只需 heif.dll、libde265.dll 和 Windows 系统组件。JPEG 使用静态库以避免跨运行库传递文件句柄。新进程 PATH 仅含 System32，隔离测试使用安装包中提取的解码器，7 套有效文件全部通过，损坏文件正常拒绝。未运行安装向导、覆盖现有宿主或测试卸载。安装包 SHA-256 为 4B98431D9C44AEAF6BA83C98D980AF91F1EA593A4EE5548BDCFA78FE1F3FCE77。
