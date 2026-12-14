[CmdletBinding()]
param([switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $SkipBuild) { & (Join-Path $PSScriptRoot 'build-desktop.ps1') }
$stage = Join-Path $projectRoot 'desktop\dist\ClassWidget-0.4.2'
$out = Join-Path $projectRoot 'desktop\dist'
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'packs') | Out-Null
Copy-Item -LiteralPath (Join-Path $projectRoot 'desktop\target\release\classwidget.exe') -Destination (Join-Path $stage 'ClassWidget.exe')
Copy-Item -LiteralPath (Join-Path $projectRoot 'desktop\LICENSE') -Destination (Join-Path $stage 'LICENSE-Vitrine.txt')
Copy-Item -LiteralPath (Join-Path $projectRoot 'LICENSE') -Destination (Join-Path $stage 'LICENSE-ClassWidget.txt')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'start-classwidget.ps1') -Destination $stage
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'recover-desktop-password.ps1') -Destination (Join-Path $stage '恢复管理员密码.ps1')
foreach ($file in @('school-calendar-0.2.2.vitrine','countdown\countdown-0.2.2.vitrine','schedule\schedule-0.2.4.vitrine')) {
    Copy-Item -LiteralPath (Join-Path $projectRoot $file) -Destination (Join-Path $stage 'packs')
}
@'
ClassWidget 0.4.2 — A Desktop Widget Platform for Teachers

先正常退出原版 Vitrine 和旧 ClassWidget，再运行 ClassWidget.exe。
已有数据：自动沿用 %APPDATA%\ClassWidgetDesktop 的密码、布局、组件及配置。
每次启动默认锁定，托盘“管理员解锁”验证原密码；没有默认密码。
全新配置首次设置密码，解锁后才安装随包组件并创建演示布局。
锁定时组件持续展示。有效管理操作空闲 5 分钟自动锁定。

管理窗口：桌面组件（我的小组件、添加小组件、组件商店、组件包）；系统设置（常规与安全、关于）。
外观设置只影响管理窗口。教学管理 → 课程表：选择实例，按节次编辑整周课表，设置教学周与日期调休，检查并确认保存。锁定后未保存草稿将丢弃。
日期选择器支持切换年月。倒计时与课程表的可选日期可以清空。
课程表右上角选择桌面实例，在“版本管理”里改名或保存版本。先保存当前草稿再另存版本，载入版本后确认保存才应用到桌面。
版本按桌面实例独立保存在原数据目录的 schedule-versions 内。删除桌面实例前请先备份整个数据目录，重建实例会生成新编号。
Vitrine 社区商店保留原地址、作者及权限标注。ClassWidget is based on Vitrine.

如果旧测试版曾指定其他数据目录，请继续使用同一目录：
powershell -ExecutionPolicy Bypass -File .\start-classwidget.ps1 -DataDirectory "原数据目录绝对路径"
启动器不会复制、重置、覆盖凭证，也不会保存解锁状态；请在本地密码窗口验证。
默认目录升级无需迁移。不要把演示课表当作教师个人课表。

安装包为当前 Windows 用户安装；不接管 .vitrine 文件关联，不覆盖原版 Vitrine 安装或数据。
卸载保留密码、课表、布局及组件数据，只移除本安装的程序和快捷方式。
忘记密码时由受信任的 Windows 账户离线执行“恢复管理员密码.ps1”，先备份并核验后仅重置凭证。
应用锁不限制任务管理器、系统安全快捷键或同一 Windows 账户直接修改数据文件。
Phase 07 完成后等待人工验收，不自动进入下一阶段。
'@ | Set-Content -LiteralPath (Join-Path $stage 'README-使用说明.txt') -Encoding utf8
$zip = Join-Path $out 'ClassWidget-0.4.2-portable.zip'
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force
$nsis = Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe'
if (-not (Test-Path -LiteralPath $nsis)) { throw '请安装 NSIS 3，再生成安装包。便携包已生成。' }
& $nsis '/INPUTCHARSET' 'UTF8' "/DSOURCE_DIR=$stage" "/DOUTPUT_DIR=$out" (Join-Path $projectRoot 'desktop\installer\classwidget.nsi')
if ($LASTEXITCODE -ne 0) { throw 'NSIS 打包失败' }
Get-FileHash -LiteralPath (Join-Path $stage 'ClassWidget.exe'),$zip,(Join-Path $out 'ClassWidget-0.4.2-Setup.exe') -Algorithm SHA256
