[CmdletBinding()]
param([switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $SkipBuild) { & (Join-Path $PSScriptRoot 'build-desktop.ps1') }
$stage = Join-Path $projectRoot 'desktop\dist\ClassWidget-0.7.1'
$out = Join-Path $projectRoot 'desktop\dist'
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'packs') | Out-Null
Copy-Item -LiteralPath (Join-Path $projectRoot 'desktop\target\release\classwidget.exe') -Destination (Join-Path $stage 'ClassWidget.exe')
Copy-Item -LiteralPath (Join-Path $projectRoot 'desktop\LICENSE') -Destination (Join-Path $stage 'LICENSE-Vitrine.txt')
Copy-Item -LiteralPath (Join-Path $projectRoot 'LICENSE') -Destination (Join-Path $stage 'LICENSE-ClassWidget.txt')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'start-classwidget.ps1') -Destination $stage
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'recover-desktop-password.ps1') -Destination (Join-Path $stage '恢复管理员密码.ps1')
Copy-Item -LiteralPath (Join-Path $projectRoot 'teaching-0.7.1.vitrine') -Destination (Join-Path $stage 'packs')
if (@(Get-ChildItem (Join-Path $stage 'packs') -Filter '*.vitrine').Count -ne 1) { throw 'Unexpected staged packages' }
Copy-Item -LiteralPath (Join-Path $projectRoot 'docs\phase18\client-guide.txt') -Destination (Join-Path $stage 'README-使用说明.txt')
$zip = Join-Path $out 'ClassWidget-0.7.1-portable.zip'
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force
$nsis = Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe'
if (-not (Test-Path -LiteralPath $nsis)) { throw '请安装 NSIS 3，再生成安装包。便携包已生成。' }
& $nsis '/INPUTCHARSET' 'UTF8' "/DSOURCE_DIR=$stage" "/DOUTPUT_DIR=$out" (Join-Path $projectRoot 'desktop\installer\classwidget.nsi')
if ($LASTEXITCODE -ne 0) { throw 'NSIS 打包失败' }
Get-FileHash -LiteralPath (Join-Path $stage 'ClassWidget.exe'),$zip,(Join-Path $out 'ClassWidget-0.7.1-Setup.exe') -Algorithm SHA256
