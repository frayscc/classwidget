# 教室客户端更新 · Windows x64

> 0.10.3 起使用[镜像内置安装包](bundled-release.md)。下方手动投放步骤仅适用于旧版服务器。

0.10.1 及更早的客户端需要手动安装一次 0.10.2。请从托盘退出旧版，运行同一 Windows 用户下的安装包，沿用安装目录，无需卸载或复制配置。应用程序与个人数据目录独立。

## 教师操作

- 已绑定客户端在启动约 60 秒后向已保存的学校服务地址检查一次。仅获取版本、文件大小和摘要，不打断上课，不在桌面弹窗。打开管理窗口的「常规设置 → 客户端更新」查看结果，或点「检查更新」立即检查。
- 仅显示比本机更新的三段式版本。选择「下载安装包」开始下载。完成后点「打开目录」，从托盘退出客户端，再双击对应版本的 `ClassWidget-X.Y.Z-Setup.exe`。不要使用未经管理员确认来源的安装包。
- 下载最长等待 150 秒。网络失败、文件不完整、校验不符或提交前管理会话失效都会中止。重新解锁后再次检查即可。默认保存位置为 `%APPDATA%\ClassWidgetDesktop\Updates`。没有自动执行、降级或后台替换主程序。
- 旧服务器不提供此功能时仍可照常使用校历、课表等业务和本地安装包。更新检查的错误不会修改班级绑定和同步状态。

## 管理员分发

服务器需要包含本次 `server/src/desktop-update.ts` 及 HTTP 路由的单容器版本。**旧服务端仅复制文件不会增加接口。** 无需变更 SQLite 表、端口、NPM 转发、数据挂载或提供 Web 上传权限。

1. 在 Windows 构建电脑的项目根目录，确认安装包来自本次受信任构建，文件名中的版本与安装包属性一致。使用仓库的 Node 脚本生成待分发文件。

   ```powershell
   node scripts/stage-desktop-update.mjs desktop/dist/ClassWidget-0.10.2-Setup.exe .local/update-stage/data
   ```

2. 将 `.local/update-stage/data/updates/windows-x64/` 中的文件复制到 J1900 的 `~/docker/classwidget/data/updates/windows-x64/`。只复制安装包与清单，勿替换整个 data 目录。目录仅允许管理员写入，容器用户可读。先传安装包，再将清单作为临时文件上传并改名为 `manifest.json`。清单生效无需重启。以后仅更新这两个文件即可，旧包可在确认无人下载后移走。
3. 新版服务端在完成首次初始化后提供以下匿名只读接口，沿用学校已有 HTTPS 入口。任何可访问该入口的人均可下载当前公开安装包。不要放入凭证、学校数据或内部定制配置。

   - `GET /api/v1/desktop-updates/windows-x64/latest` 返回 `{version, size, sha256}`。未投放返回 204，投放不完整返回 503。撤回时移走清单。
   - `GET /api/v1/desktop-updates/windows-x64/<sha256>.exe` 仅允许当前清单匹配的小写 64 位十六进制摘要。最大 256 MiB，按流传输。文件已变更时客户端重新检查。

客户端不发送班级凭据，不接受清单指定的 URL，不跟随重定向。文件先写随机临时文件，经长度、MZ 头、SHA256、原管理员会话与当前服务地址及绑定校验后再改名。SHA256 可发现传输错误，不能替代代码签名。发布信任依赖校内 HTTPS 服务、证书和有权写入发布目录的管理员。

## 隔离回归

```powershell
npm --prefix server run build
node --test server/test/desktop-update.test.mjs
cargo test --manifest-path desktop/Cargo.toml -p vitrine-app --bin classwidget -- campus::desktop_update::tests
```

服务端测试创建独立 SQLite 目录并绑定随机回环端口。客户端测试使用虚构安装包和独立授权进程，覆盖版本、来源、重定向、完整性、锁定和临时文件清理，不启动第二个桌面宿主。
