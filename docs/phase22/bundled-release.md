# 0.10.4 · 随镜像分发 Windows 客户端

## 教室与校内服务器

已有单容器 SQLite 学校只需把 `~/docker/classwidget/docker-compose.yml` 中 classwidget 服务的镜像改为 `image: frayscc/classwidget:stable`，其余设置原样保留。以后在该目录执行

```bash
docker compose pull && docker compose up -d
docker compose ps
```

服务会短暂重启。保留现有 `./data`、`.env` 和 NPM 配置。无需上传安装包，无需清理旧安装文件。可通过学校原网址的 `/api/v1/desktop-updates/windows-x64/latest` 核对版本。需要锁定版本时改用 `frayscc/classwidget:0.10.4`。固定标签不跟随 stable。旧服务端回退前先核对数据库兼容性及备份。

0.10.2 或 0.10.3 客户端解锁后选「常规设置 → 客户端更新 → 检查更新」。下载完成后打开目录，从托盘正常退出，用原 Windows 用户覆盖安装。0.10.1 或更早版本仍需手动安装一次，可直接安装 0.10.4。更新服务端本身不会触发教室电脑静默安装。0.10.4 客户端保留教学包 0.10.2，首次解锁会尝试另存有效布局副本 `layout.json.before-0.10.4.bak`。

## 快捷方式复测

在 Windows 隐藏桌面图标时，试点原位置的文件夹和「此电脑」。开启桌面图标显示时，组件应避让可见的系统图标。文件拖入也遵守相同规则。切换图标显示无需重启。

本地隔离验证覆盖两张卡的命中范围、测试窗口显隐切换、三组 0.10.3 覆盖安装和卸载、只读容器下载。使用 0.10.3 提交的客户端更新模块，在测试会话中通过本机 HTTP 服务检查、下载并校验 0.10.4。未替换正在运行的宿主。实际校内 HTTPS、桌面点击和 Windows 10 仍需现场验证。

## 维护者

1. 主程序版本取自 `desktop/crates/vitrine-app/src/brand.rs` 的 VERSION。版本变更合入 main 触发 `.github/workflows/classwidget-single-pilot.yml`，也可在 main 手动运行。发布需仓库的 DOCKERHUB_TOKEN。每次发布使用新版本号，旧版本号禁止覆盖。
2. Windows 作业构建 NSIS 安装版。校验 x64、产品版本、内嵌教学包及兼容性，输出安装包和 manifest.json。Linux 作业仅消费本次运行的这两个文件。构建前核对原始 SHA256，构建后用无外网、只读文件系统、临时 SQLite、模拟反代请求完成初始化与安装包下载，比对版本、长度和 SHA256。
3. 固定版本和 stable 来自同一个镜像。先推版本号再推 stable，最后核对摘要。版本号已存在会停止。若仅固定标签推送成功，先核实远端镜像的提交、摘要及下载结果，再由发布负责人处理 stable。禁止用新构建覆盖历史版本。
4. 容器直接读取 `/app/releases/windows-x64`。只有未设置 CW_RELEASES_DIR 的本地旧式服务使用数据目录下的 updates。生产镜像缺少安装包时不回退读取校内旧文件。更新接口与学校 HTTPS 同源，学校初始化后无需设备密码即可下载公开安装包。SHA256 用于完整性校验，不代替发布者签名。
5. 在 Windows 本地复现时，执行 `./scripts/package-desktop.ps1` 和 `node scripts/verify-desktop-package.mjs`。可用 `./scripts/test-desktop-package.ps1 -From0103` 在独立路径演练覆盖安装，要求本机保留 0.10.3 暂存目录。运行 `node scripts/stage-desktop-update.mjs desktop/dist/ClassWidget-0.10.4-Setup.exe .local/build` 后，将生成的 `.local/build/updates/windows-x64` 复制到空白的 `release/windows-x64`，再从根目录使用 `deploy/single/Dockerfile` 构建。禁止提交安装包和测试数据。
