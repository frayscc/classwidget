# Phase 19 · 音色管理与教室授权

## 教师使用

登录 Studio，在「个人 → 音色管理」中试听预置录音或添加自己的音色。桌面端「语音播报 → 管理音色」会打开同源的 `/?page=voices`，仍需教师会话。网页播放参考录音，实际语音合成在教室电脑完成。

- 录约 3 秒清晰的单人语音，避开音乐、其他说话人和背景噪声。支持 WAV、MP3、M4A、AAC、FLAC、OGG、WebM，1 至 12 秒，最大 5 MiB。浏览器无法直接预览的格式可由服务端转换。
- 填写音色名称和录音原文，逐字核对并确认具有录音与合成音色的使用授权。每个教师账号最多保存 12 个个人音色。编辑时可只改名称或原文，也可替换录音。删除需再次确认。
- 「选用」保存教师偏好。「授权」指定可以获取个人音色的教室电脑。系统预置无需教师授权。
- 班主任或共同班主任授权设备之前应核对班级与设备名。同一设备同时关联一名教师，重新授权将替换原关联。授权范围包含此教师现在和以后添加的个人音色。具有设备管理权的人能在该设备上使用这些音色。
- 教师可撤销自己的授权。设备离线时仍能使用已缓存的录音，只有下一次成功同步后才能清除。移交设备前应联网完成撤销，并在该设备上确认音色已移除。

## 开发与验证

正式构建复用 Studio 的登录、同源 cookie、CSRF、会话失效和权限更新机制。音色查询按学校和教师隔离，离开页面清除查询缓存并停止播放。本地演示 Mock 不提供真实音色库，入口只在正式构建中出现。安装和升级前请确保校内服务、Studio 和客户端均已支持 Phase 19，校内服务具备 FFmpeg。上传走 JSON，5 MiB 原始音频经 Base64 编码后约 6.7 MiB，若反向代理拒绝请求应由部署者核对请求体上限。

在项目根目录使用独立构建和临时 SQLite、虚构班级与测试设备。需要 Node、Edge 和 PATH 中的 FFmpeg。

```powershell
$env:VITE_STUDIO_MODE='production'
$env:VITE_STUDIO_HISTORICAL_CORRECTIONS='1'
npm.cmd --prefix server run build
npm.cmd --prefix studio run build -- --outDir ../.local/voice-studio
$env:CW_STUDIO_DIST=(Resolve-Path .local/voice-studio).Path
npm.cmd --prefix studio run test:voices
```

已用上述正式构建与 Edge 无头浏览器通过。测试从本地合成纯音生成临时 FLAC，经服务端导入测试预置、鉴权试听 WAV、拒绝过短音频、个人音色上传与改名、选择、指定设备授权与撤销、删除后重载。另检查深链接、1366 × 768 页面、390 × 844 横向溢出，并回归原有学校、课程表、倒计时、通知、考勤与配对流程。校验音仅用于文件转换、传输和播放控制，不评价语音自然度、真实扬声器效果或克隆相似性。

## 桌面与打包

管理窗口的「语音播报」页复用宿主权限检查和每秒状态轮询，文字试听、选音色、手动播报、启停下载等均由宿主执行。校验界面时需分别检查未配对、未启用、下载中、已暂停、断网可用、移除模型及锁定后的状态。

`scripts/build-desktop.ps1` 调用 `tools/zipvoice/build.ps1`，在本机构建离线 worker。便携包与 NSIS 只携带 `speech/` 中的 worker、三个运行库和四个许可与声明文件（含 ZIPVOICE-NOTICE.txt），拒绝在打包目录夹带其他文件。模型、音频缓存和教学资料不随包分发。若使用 `scripts/package-desktop.ps1 -SkipBuild`，需事先更新教学包、EXE 与 `.local/zipvoice/bin`。以 `scripts/test-desktop-package.ps1` 检查便携包文件、x64 架构、安装与升级一致性、卸载清理和原有启动设置。
