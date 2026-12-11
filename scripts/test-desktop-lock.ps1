[CmdletBinding()]
param([switch]$Idle,[switch]$UiPause,[switch]$NoEdit)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$original=Join-Path $env:LOCALAPPDATA 'Programs\Vitrine\vitrine.exe'
if (Get-Process ClassWidget,ClassWidgetDesktop -ErrorAction SilentlyContinue) { throw '请先正常退出现有 ClassWidget 测试程序。' }
$hosts=@(Get-Process vitrine -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -eq $original -and ([string]::IsNullOrEmpty($_.MainWindowTitle) -or $_.MainWindowTitle -like '*edit layout*')
})
$resume=$hosts.Count -gt 0
try {
    if ($resume) {
        Start-Process -FilePath $original -ArgumentList '--quit' -WindowStyle Hidden -Wait
        foreach($originalHost in $hosts) { if(-not $originalHost.WaitForExit(10000)) { throw '原版宿主未退出，不启动测试。' } }
    }
    $nodeArguments=@((Join-Path $PSScriptRoot 'test-desktop-lock.mjs'))
    if($Idle){$nodeArguments+='--idle'}
    if($UiPause){$nodeArguments+='--ui-pause'}
    if($NoEdit){$nodeArguments+='--no-edit'}
    & node @nodeArguments
    if($LASTEXITCODE -ne 0){throw 'Classroom Lock 集成测试失败；请查看输出的 report.json。'}
}finally{
    if($resume -and -not (Get-Process ClassWidget,ClassWidgetDesktop -ErrorAction SilentlyContinue)){
        Start-Process -FilePath $original -WindowStyle Hidden
    }
}
