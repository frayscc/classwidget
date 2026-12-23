[CmdletBinding()]
param([switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $SkipBuild) { & (Join-Path $PSScriptRoot 'build-desktop.ps1') }
$stage = Join-Path $projectRoot 'desktop\dist\ClassWidget-0.11.2'
$out = Join-Path $projectRoot 'desktop\dist'
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'packs') | Out-Null
$targetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $projectRoot 'desktop\target' }
$release = Get-Item -LiteralPath (Join-Path $targetDir 'release\classwidget.exe')
if ($release.VersionInfo.ProductVersion -ne '0.11.2') { throw 'Wrong desktop version' }
Copy-Item -LiteralPath $release.FullName -Destination (Join-Path $stage 'ClassWidget.exe')
Copy-Item -LiteralPath (Join-Path $projectRoot 'desktop\LICENSE') -Destination (Join-Path $stage 'LICENSE-Vitrine.txt')
Copy-Item -LiteralPath (Join-Path $projectRoot 'LICENSE') -Destination (Join-Path $stage 'LICENSE-ClassWidget.txt')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'start-classwidget.ps1') -Destination $stage
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'recover-desktop-password.ps1') -Destination (Join-Path $stage '恢复管理员密码.ps1')
Copy-Item -LiteralPath (Join-Path $projectRoot 'teaching-0.11.2.vitrine') -Destination (Join-Path $stage 'packs')
if (@(Get-ChildItem (Join-Path $stage 'packs') -Filter '*.vitrine').Count -ne 1) { throw 'Unexpected staged packages' }
& (Join-Path $PSScriptRoot 'stage-heic.ps1') -Stage $stage
$guide = Get-Content -LiteralPath (Join-Path $projectRoot 'docs\phase21\client-guide.txt') -Raw -Encoding utf8
$guide = $guide.Replace('ClassWidget 0.10.0 · 轻量客户端集成测试版', @"
ClassWidget 0.11.2 · 本地动态壁纸与公告滚动播放

解锁后在桌面壁纸页设置所在城市，选择或拖入有授权的 HEIC / HEIF 动态壁纸。支持自定义每帧时间。多条班级公告显示不全时自动缓慢滚动。

管理员解锁后，在「常规设置」检查校内更新。下载完成后点「立即更新」，程序会退出、安装到原位置并自动重启。旧版若没有此按钮，请从托盘退出后手动安装。无需卸载或重新配对。
首次成功解锁会在原数据目录中备份有效布局为 layout.json.before-0.11.2.bak。以后保存时，layout.json.bak 保留上一个有效版本。
只有布局损坏时才需要退出程序并运行 ClassWidget.exe --repair-layout。先核对恢复来源和组件数量，再确认并解锁。
"@)
[IO.File]::WriteAllText((Join-Path $stage 'README-使用说明.txt'),$guide,[Text.UTF8Encoding]::new($true))
$nsis = Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe'
if (-not (Test-Path -LiteralPath $nsis)) { throw '请安装 NSIS 3，再生成安装包。' }
& $nsis '/INPUTCHARSET' 'UTF8' "/DSOURCE_DIR=$stage" "/DOUTPUT_DIR=$out" (Join-Path $projectRoot 'desktop\installer\classwidget.nsi')
if ($LASTEXITCODE -ne 0) { throw 'NSIS 打包失败' }
Get-FileHash -LiteralPath (Join-Path $stage 'ClassWidget.exe'),(Join-Path $out 'ClassWidget-0.11.2-Setup.exe') -Algorithm SHA256
