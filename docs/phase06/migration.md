# 数据兼容、启动与回滚

## 本阶段不搬动默认数据

Phase 05 已使用 `%APPDATA%\ClassWidgetDesktop`，与原版 `%APPDATA%\Vitrine` 隔离。Phase 06 继续此路径，保留 `security.phc`、layout.json、settings.json、gallery.json、packages 与实例 storage。新产品名称不是更改数据根的理由。凭证格式与 SecurityManager 不变，不清空目录、不重新设置密码、不持久化解锁状态。

旧 settings 缺少 managementTheme 时 serde 默认为 0（跟随系统）；保存其他字段保持原结构。新增字段不改任何组件设置键。启动时仅在真正全新布局中解锁后安装演示包；已有布局不被覆盖。

## 先前使用自定义目录

旧测试程序允许 `CLASSWIDGET_DATA_DIR`。使用分发包内的启动器直接选择原目录：

```powershell
./start-classwidget.ps1 -DataDirectory '原数据目录绝对路径'
```

启动器只设置当前启动进程环境，不复制、不修改全局环境，不存在的源目录直接报错；程序仍默认锁定并验证原密码。默认图标/开始菜单启动读取默认目录，不能误把一个全新空目录当作密码丢失。自定义目录应持续用该启动器启动。

本机最后人工配置位于 `.local/desktop/lock-integration-adb7ac58f1351492`，保留不动。开发验证使用随机隔离配置，绝不向其中导入演示布局。私有备份/校验清单不提交。真实个人凭证只由用户在本地密码窗口输入。

## 如果以后确需改路径

这次没有目录迁移，因此不增加自动复制凭证的迁移入口。将来必须先停止对应宿主、在原密码 authority 验证后备份、拒绝已存在目标、复制已知数据而非活跃 IPC nonce、核对完整文件清单与哈希，再原子切换；原目录保留供回滚。不能以忽略损坏 PHC 或重建凭证恢复可用。

## 安装与回滚

新安装目录 `%LOCALAPPDATA%\Programs\ClassWidget`、开始菜单 ClassWidget、卸载项 ClassWidget。旧 Phase 05 测试目录与原版 Vitrine 安装不被删除，不接管 .vitrine 文件关联。安装/更新前要求正常退出宿主。已有 ClassWidget 自启动值才更新为新路径；未开启者不启用。卸载只在自启动仍指向本安装时移除此值，保留所有数据目录。

回滚到 `classroom-lock-phase05-stable` 的程序，继续同一配置；新增管理主题字段被旧版本忽略。不要同时运行两个桌面宿主。安装程序与卸载程序不读取或重置密码；应用级锁不是同一 Windows 账户离线操作的安全边界。恢复凭证仅走既有明确确认、备份校验的离线恢复脚本。
