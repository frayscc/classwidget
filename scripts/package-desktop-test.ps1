[CmdletBinding()]
param([switch]$SkipBuild)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
if (-not $SkipBuild) { & (Join-Path $PSScriptRoot 'build-desktop.ps1') }
$stage=Join-Path $projectRoot 'desktop\dist\ClassWidgetDesktop-Test'
$out=Join-Path $projectRoot 'desktop\dist'
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'packs') | Out-Null
Copy-Item -LiteralPath (Join-Path $projectRoot 'desktop\target\release\vitrine.exe') -Destination (Join-Path $stage 'ClassWidgetDesktop.exe')
Copy-Item -LiteralPath (Join-Path $projectRoot 'desktop\LICENSE') -Destination (Join-Path $stage 'LICENSE-Vitrine.txt')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'recover-desktop-password.ps1') -Destination (Join-Path $stage '恢复管理员密码.ps1')
foreach ($file in @('school-calendar-0.2.2.vitrine','countdown\countdown-0.2.2.vitrine','schedule\schedule-0.2.4.vitrine')) {
    Copy-Item -LiteralPath (Join-Path $projectRoot $file) -Destination (Join-Path $stage 'packs')
}
@'
ClassWidget Desktop · Classroom Lock 测试版

1. 先正常退出原版 Vitrine，避免两个宿主争用桌面。运行 ClassWidgetDesktop.exe。
2. 首次设置并确认管理员密码，再输入密码解锁。没有默认密码。
3. 第一次解锁后安装随包提供的三个官方教学组件，并在新配置中显示默认演示内容。
4. 托盘“立即锁定”进入只读展示；“管理员解锁”恢复管理功能。
5. 管理操作空闲 5 分钟自动锁定；其他软件操作、组件时钟和普通鼠标经过不会续期。
6. 常规设置 → 安全：修改管理员密码、立即锁定。改密需验证旧密码，成功后重新解锁。
7. 每次启动默认锁定；Windows 锁屏、注销、挂起或恢复会撤销管理会话。

数据保存在 %APPDATA%\ClassWidgetDesktop，与原版 Vitrine 分离；课表不自动迁移。默认课程是演示数据。
请在新程序中导入教师课表，不要将演示课表当作已迁移的个人配置。原版数据从未由此测试版改写。
忘记密码：退出应用后，用 PowerShell 7 执行“恢复管理员密码.ps1”，阅读提示并输入 RESET。
该脚本先校验凭证备份再重新初始化密码，保留课程、布局及设置。

应用级锁定不限制任务管理器、Windows 安全快捷键、关机或同一 Windows 账户直接编辑数据文件。
本包使用原版图标、原生渲染及 Slint 管理界面，保留 Vitrine MIT 许可证。
本安装包不接管 .vitrine 文件关联、不覆盖原版安装、自启动键或个人课表。
退出测试版后可以重新启动原版 Vitrine。完成教室真机验收后再决定是否部署。
'@ | Set-Content -LiteralPath (Join-Path $stage 'README-测试说明.txt') -Encoding utf8
$zip=Join-Path $out 'ClassWidgetDesktop-ClassroomLock-Test-portable.zip'
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force
$nsis=Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe'
if (Test-Path -LiteralPath $nsis) {
    & $nsis '/INPUTCHARSET' 'UTF8' "/DSOURCE_DIR=$stage" "/DOUTPUT_DIR=$out" (Join-Path $projectRoot 'desktop\installer\classwidget-test.nsi')
    if ($LASTEXITCODE -ne 0) { throw 'NSIS 打包失败' }
} else { Write-Warning 'NSIS 未安装，已提供便携测试包。' }
Get-FileHash -LiteralPath (Join-Path $stage 'ClassWidgetDesktop.exe') -Algorithm SHA256
