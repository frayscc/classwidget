# Phase 11 教室端课程表

## 如何使用

班主任在 Studio 建立班级学期、编辑并发布课程表。新版教室端沿用「系统设置 → 校内联网」中的班级绑定。第一次有效发布后，所有现有课程表实例同步展示本班课程，保留各自的主题、尺寸和位置。若没有课程表实例，解锁后在「我的小组件」添加课程表。设备不会自行调整桌面布局。

未发布时继续显示本地课表。发布后，「教学管理 → 本地课程表」保存的修改仅用于本机，班级课表在 Studio 编辑。解除本机绑定或收到撤权后，各实例恢复本地课表与学期。旧版宿主只能显示本地课表。

教学周历同步已发布班级课表的学期进度。课表组件继续使用 Windows 本地日期及时间判断当前课，教室电脑应与学校使用相同的时区并校准时间。断网时在有效期内使用缓存，到期清空课程并提示联网。完全离线的设备只能在恢复连接后得知撤权。

## 实现与兼容

- 设备通过 `GET /api/v1/device/display?timetable=1` 请求可选课表，协议保持 schemaVersion 2。合并后的校历例外、临时调课与单双周数据使用原版 Schedule v1 解析和逐日校验。跨学期时按对应学期重新判断单双周。
- 宿主复用 TeachingData 的运行时设置注入和课堂锁鉴权。云端课表不写入本地 TeachingData、布局、命名版本或实例校准锚点。缓存与设备身份沿用 DPAPI 保护的独立文件。已接收课表后，若服务遗漏课表、回退版本或投影无效，设备保留最后成功版本。
- 回执表示宿主已应用并缓存整份班级数据。它不证明桌面存在课程表实例。管理页根据本机已应用课表的实例数提示缺少组件。多个实例、旧版 dataJson、命名版本和跨学期切换由 Rust 回归验证。

## 本机复测

按[开发手册](../../docs/DEVELOPMENT.md)准备根目录、Server、Studio 和契约依赖，构建教学包及正式前后端。在仓库根执行以下命令。在已有桌面宿主运行时，脚本会退出。

```powershell
cargo build --locked --manifest-path desktop/Cargo.toml -p vitrine-app
cargo test --locked --manifest-path desktop/Cargo.toml --workspace
node desktop/test-phase10.mjs desktop/target/debug/classwidget.exe
node desktop/test-phase10.mjs desktop/target/debug/classwidget.exe --studio --quick --timetable-samples
```

第一条 Node 命令连接回环 Mock。第二条命令创建隔离 PostgreSQL 和虚构班级，启动 NestJS、Edge 与真实 Windows 宿主。脚本验证首次 API 发布、Edge 编辑与发布、两个已有课程表实例应用、回执、断网重启和撤权换班。`--timetable-samples` 增加 30 次课表发布到回执的计时，`--quick` 将值日发布回归从 30 次减至 1 次。输出目录仅供本机检查，请勿提交凭据或原始测试目录。未验证校园网、Windows 10、混合 DPI 或真实教室观看效果。
