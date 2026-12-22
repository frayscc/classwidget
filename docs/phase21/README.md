# ClassWidget 0.10.0 · 教室外观与天气

本次只更新 Windows x64 客户端及内嵌的 dev.classwidget.teaching，沿用 Vitrine 2.0.4。校内服务、配对与数据协议保持原样。安装前先正常退出原客户端，备份原数据目录。自定义目录沿用原启动器。升级后解锁一次，确认系统提示的教学包升级。详见[教师使用说明](client-guide.txt)。

## 桌面设置

- 在每张卡的「设置 → 强调色」查看 9 列 × 4 行的可视色板。每列一个色系，第二行是经典色。悬停或用方向键查看色样，点选或回车应用，Esc 或点空白取消。按主题与材质显示配色样本，玻璃与透明的实际明暗仍受壁纸影响。第三方包继续使用原生选项。
- 九个组件均可独立选择「液态玻璃 · 半透明」或「透明 · 无底色」。玻璃由引擎采样壁纸后模糊、调节饱和度，再绘制渐变和边缘高光。透明模式移除卡片底、边、阴影和模糊，保留必要的文字保护、姓名标签和翻板。已有主题、材质和布局不自动切换。
- 在「快捷方式」添加此电脑、回收站或完整 HTTPS 网址。网页与文件夹均支持 1–4 字标记，可统一隐藏名称。网页图标纯本地绘制，点击才交给系统打开。只有已配置的本地文件夹允许文件拖放，原有复制或移动确认保留。
- 考勤的「显示实到 / 应到人数」可关闭，保留未登记、待同步和离线提示。标题与值日同尺寸同字重，标签用中性的假、迟文字和分隔线区分原因。空公告用大字居中。值日去掉常规已履职条，原组已履职与离线等例外提示保留。课表空间不足时使用短标题「课程结束」。
- 昼夜壁纸提供汐帆、雪峰、风原三景，另保留六款静态壁纸。每套风景固定同一机位、地形和主体。夜景用偏冷的弯月，白天为暖色圆形太阳。弯月用于区分昼夜，不模拟真实月相。主要景物落在约 15%–55% 的横向区域。选中一套昼夜主题即可看到「一日光影」中 12 张示例图，按 00、02、…、22 点取样。实际桌面每分钟后台按需重绘，全屏暂停。手动开启「所在城市」并保存后，按匹配城市的坐标、日期和时间估算日照，坐标可离线复用。没有坐标时暂按本机 06:00 和 18:00 变化。保留自选城市，不启用系统定位。旧壁纸的雨雪及天气效果已移除。
- 天气作为独立组件添加，可与 Windows 原壁纸共用。首版查询中国城市，预报按北京时间。学校网络需要能访问 Open-Meteo 的地名和天气服务。详见[数据来源、缓存与署名](weather.md)。

## 壁纸评审文件

每套风景的 12 张单独图片放在交付目录 daylight 下，sail 为汐帆、peak 为雪峰、wind 为风原。每张图片 1920×1080，时间标注只显示在对照表上。静态示例按 06:00 日出、18:00 日落生成。按城市日照演示可另外运行 `node scripts/preview-daylight21.mjs`，需要本机 ffmpeg 与 ffprobe。视频以杭州 2026 年 12 月 22 日清晨 5 时为示例起点，每秒播放 1 小时，逐分钟调用同一绘制函数，共 1440 帧，不请求定位。客户端运行不依赖这些图、视频或 FFmpeg。

## 复现与验收

在 Windows 开发环境从项目根目录依次执行以下命令。运行原版渲染脚本需要已安装 Vitrine。预览脚本使用虚构学生及模拟天气和单独的渲染配置。

```powershell
npm run check
npm run build
npm run pack
npm test
Push-Location desktop
cargo fmt --all --check
cargo clippy --locked -p vitrine-app --all-targets -- -D warnings
$env:CLASSWIDGET_TEST_SNAPSHOTS = (New-Item -ItemType Directory -Force ../.local/21-native).FullName
cargo test --workspace --locked
Pop-Location
node scripts/preview-fixtures21.mjs
./scripts/daylight-comparison.ps1
node scripts/render-phase21.mjs
node scripts/render-shortcuts21.mjs
node scripts/test-attendance-render.mjs
./scripts/package-desktop.ps1
./scripts/test-desktop-package.ps1
```

- 真实组件包测试覆盖 36 色、9 种组件、两种主题的选色与热更新，保留原始选项，测试常用实色背景和文字对比度。透明或半透明叠加任意图片时没有固定的对比度保证。
- Slint 软件渲染测试打开实际选色控件、点击外部取消、重新打开并点选色块，核对原设置选项序号。管理页截图存于 .local/21-native。按钮调用既有 set-choice、设置规范化及受保护的布局写入路径。
- 原版渲染器输出在 .local/phase21-delivery。preview- 开头的文件是按 1920×1080 参考布局合成的离屏卡片，family- 开头的文件用相同的尺寸及主题比较天气、教学周历、倒计时和课程表。这些图片不代表真实桌面或教室后排验收。
- 实机仍需核对 Windows 10、混合 DPI、投影可读性、系统图标和浏览器实际拉起、拖放及跨日版面变化。正式宿主运行期间跳过会争用桌面的进程测试。不要为自动化验收强行退出用户宿主。

## 验证记录

- TypeScript 检查、构建和教学包打包通过。73 项组件测试通过，包含 36 个色调的热切换、深浅主题及原始键兼容、真实归档内容检查。
- Rust 工作区 358 项通过，0 失败，默认跳过两项人工场景。另单独运行杭州天气实查通过，另一项为历史值日编辑器独立窗口，未启动。格式检查、vitrine-app 所有目标 Clippy 严格检查通过。
- 原版渲染器在三个回归脚本中输出 114 张不同文件名的尺寸、主题和状态预览。名单在 1 人时静止，25 人溢出时横纵两个方向均可观测到滚动。原生色板测试使用 980×680，壁纸画廊另验 760×590 小窗口，未操作用户桌面。
- 三套壁纸均校验 12 张不同的 1920×1080 图像，ZIP 内文件与导出物逐字节一致。三个固定场景的视频各有 1440 帧、1280×720、24 秒，已解码午夜帧确认月牙留空。昼夜风景及静态「月港」使用同一个弯月轮廓函数。
- x64 版本、主程序内嵌教学包、便携包全部 7 个文件及三组隔离安装、升级、卸载验证通过。

~~~text
3fed053a86a7138c3133c28abbb6dcbebf1b82537f72c61babd412f2378ea6fc  ClassWidget-0.10.0/ClassWidget.exe
3ed7d1c8d8ac8714f2c82f1220d987f170e3c70df4d82a9c7ef00bf8331dd729  ClassWidget-0.10.0-portable.zip
de4afb2bd51956a20fcc9baa55aa97fcfa7bb5bd1d90b2f5f02d150e93587b0b  ClassWidget-0.10.0-Setup.exe
a4ae0f9afe24eb161e8560e02a93e75141c15b9f43158cb1a66fac31294237e3  ClassWidget-0.10.0/packs/teaching-0.10.0.vitrine
PASS install, update and uninstall (plain)
PASS install, update and uninstall (background)
PASS install, update and uninstall (other)
~~~
