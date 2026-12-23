[CmdletBinding()]
param([switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $SkipBuild) { & (Join-Path $PSScriptRoot 'build-desktop.ps1') }
$stage = Join-Path $projectRoot 'desktop\dist\ClassWidget-0.10.4'
$out = Join-Path $projectRoot 'desktop\dist'
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'packs') | Out-Null
$targetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $projectRoot 'desktop\target' }
$release = Get-Item -LiteralPath (Join-Path $targetDir 'release\classwidget.exe')
if ($release.VersionInfo.ProductVersion -ne '0.10.4') { throw 'Wrong desktop version' }
Copy-Item -LiteralPath $release.FullName -Destination (Join-Path $stage 'ClassWidget.exe')
Copy-Item -LiteralPath (Join-Path $projectRoot 'desktop\LICENSE') -Destination (Join-Path $stage 'LICENSE-Vitrine.txt')
Copy-Item -LiteralPath (Join-Path $projectRoot 'LICENSE') -Destination (Join-Path $stage 'LICENSE-ClassWidget.txt')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'start-classwidget.ps1') -Destination $stage
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'recover-desktop-password.ps1') -Destination (Join-Path $stage '恢复管理员密码.ps1')
Copy-Item -LiteralPath (Join-Path $projectRoot 'teaching-0.10.2.vitrine') -Destination (Join-Path $stage 'packs')
if (@(Get-ChildItem (Join-Path $stage 'packs') -Filter '*.vitrine').Count -ne 1) { throw 'Unexpected staged packages' }
$guide = Get-Content -LiteralPath (Join-Path $projectRoot 'docs\phase21\client-guide.txt') -Raw -Encoding utf8
$guide = $guide.Replace('ClassWidget 0.10.0 · 轻量客户端集成测试版', @"
ClassWidget 0.10.4 · 修复隐藏桌面图标时快捷方式无法打开的问题

在常规设置中可以检查校内更新。更新时从托盘退出旧程序，直接安装到原路径。无需卸载、导入旧布局或重新配对。
首次成功解锁会在原数据目录中备份有效布局为 layout.json.before-0.10.4.bak。以后保存时，layout.json.bak 保留上一个有效版本。
只有布局损坏时才需要退出程序并运行 ClassWidget.exe --repair-layout。先核对恢复来源和组件数量，再确认并解锁。
"@)
[IO.File]::WriteAllText((Join-Path $stage 'README-使用说明.txt'),$guide,[Text.UTF8Encoding]::new($true))
$nsis = Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe'
if (-not (Test-Path -LiteralPath $nsis)) { throw '请安装 NSIS 3，再生成安装包。' }
& $nsis '/INPUTCHARSET' 'UTF8' "/DSOURCE_DIR=$stage" "/DOUTPUT_DIR=$out" (Join-Path $projectRoot 'desktop\installer\classwidget.nsi')
if ($LASTEXITCODE -ne 0) { throw 'NSIS 打包失败' }
Get-FileHash -LiteralPath (Join-Path $stage 'ClassWidget.exe'),(Join-Path $out 'ClassWidget-0.10.4-Setup.exe') -Algorithm SHA256
