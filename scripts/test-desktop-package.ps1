[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$key='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ClassWidget'
if(Test-Path -LiteralPath $key){throw '已有 ClassWidget 安装，跳过隔离安装回归以保护现有注册信息。'}
if(Get-Process ClassWidget,ClassWidgetDesktop -ErrorAction SilentlyContinue){throw '请先关闭 ClassWidget，再进行安装回归。'}
$target=[IO.Path]::GetFullPath((Join-Path $projectRoot '.local\desktop\phase06-install-fixture'))
$boundary=[IO.Path]::GetFullPath((Join-Path $projectRoot '.local\desktop'))+[IO.Path]::DirectorySeparatorChar
if(-not $target.StartsWith($boundary,[StringComparison]::OrdinalIgnoreCase)){throw '测试目标越界'}
if(Test-Path -LiteralPath $target){throw '安装测试目录已存在，拒绝覆盖。'}
$installer=Join-Path $projectRoot 'desktop\dist\ClassWidget-0.3.0-Setup.exe'
foreach($pass in 1..2){
    $p=Start-Process -FilePath $installer -ArgumentList @('/S',"/D=$target") -WindowStyle Hidden -Wait -PassThru
    if($p.ExitCode -ne 0){throw "安装/更新失败：$($p.ExitCode)"}
    if((Get-ItemProperty -LiteralPath $key).InstallLocation -ne $target){throw '安装路径不匹配'}
    $binary=Join-Path $target 'ClassWidget.exe'
    if((Get-Item -LiteralPath $binary).VersionInfo.ProductName -ne 'ClassWidget'){throw '品牌资源不匹配'}
    if((Get-FileHash -LiteralPath $binary).Hash -ne (Get-FileHash -LiteralPath (Join-Path $projectRoot 'desktop\dist\ClassWidget\ClassWidget.exe')).Hash){throw '安装载荷不匹配'}
}
$p=Start-Process -FilePath (Join-Path $target 'Uninstall.exe') -ArgumentList @('/S',"_?=$target") -WindowStyle Hidden -Wait -PassThru
if($p.ExitCode -ne 0 -or (Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath (Join-Path $target 'ClassWidget.exe'))){throw '卸载回归失败'}
Write-Output 'PASS isolated install, in-place update, payload identity, brand resources and uninstall'
