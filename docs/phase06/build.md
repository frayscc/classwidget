# 跨设备构建与验证

目标 Windows 10 22H2 x64 / Windows 11 x64。安装 Git、Node >=22.18、Rust stable MSVC、VS2022 C++ Build Tools + Windows SDK、NSIS 3；图标再生成额外需要 Python/Pillow。参考仓库始终只读，构建在现有仓库 desktop/，不得复制用户配置进入安装包。

```powershell
npm ci
npm run check
npm test
npm run build
npm run pack
./scripts/build-desktop.ps1
./scripts/package-desktop.ps1 -SkipBuild
cd desktop
cargo fmt --all --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

运行 `node scripts/test-desktop-lock.mjs --idle --no-edit` 测试隔离配置的真实300秒超时。运行前退出其他桌面宿主；测试不读取个人密码。UI 夹具 `node scripts/preview-desktop-management.mjs` 使用随机内存密码、真实权限与三个包，数据在被忽略的 .local/desktop 下；它不是产品后门。

产物：desktop/dist/ClassWidget/ClassWidget.exe、ClassWidget-0.3.0-Setup.exe 和 portable.zip。NSIS 启动器本身为32位以启动兼容，内含同一个 x64 Rust 程序；不是两套平台 UI。便携启动和安装版共用既有 ClassWidgetDesktop 配置根。系统实测矩阵见 windows-compatibility.md，不能以此编译流程替代 Windows10 实测。
