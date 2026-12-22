[CmdletBinding()]
param([switch]$Idle,[switch]$UiPause,[switch]$NoEdit)
$ErrorActionPreference='Stop'
if (Get-Process ClassWidget,ClassWidgetDesktop,vitrine -ErrorAction SilentlyContinue) { throw '已有桌面宿主运行，跳过争用测试。' }
$nodeArguments=@((Join-Path $PSScriptRoot 'test-desktop-lock.mjs'))
if($Idle){$nodeArguments+='--idle'}
if($UiPause){$nodeArguments+='--ui-pause'}
if($NoEdit){$nodeArguments+='--no-edit'}
& node @nodeArguments
if($LASTEXITCODE -ne 0){throw 'Classroom Lock 集成测试失败；请查看输出的 report.json。'}

if (-not $UiPause) {
    if (Get-Process ClassWidget,ClassWidgetDesktop,vitrine -ErrorAction SilentlyContinue) { throw '宿主仍在运行，跳过迁移测试。' }
    & node (Join-Path $PSScriptRoot 'test-desktop-lock.mjs') --legacy --no-edit
    if($LASTEXITCODE -ne 0){throw '旧三包升级迁移测试失败'}
}
