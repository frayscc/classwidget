# Interactive baseline verification. Private temporary data; requires no active host.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$baselineExe = Join-Path $env:LOCALAPPDATA 'Programs\Vitrine\vitrine.exe'
if (-not (Test-Path -LiteralPath $baselineExe)) { throw 'Original Vitrine is required.' }
if (Get-Process ClassWidget,ClassWidgetDesktop,vitrine -ErrorAction SilentlyContinue) { throw '已有桌面宿主运行，跳过测试。' }
$profile = Join-Path $projectRoot ('.local\desktop\baseline-session-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path (Join-Path $profile 'roaming\Vitrine') -Force | Out-Null
function Invoke-Baseline([string[]]$Arguments) {
    $psi = [System.Diagnostics.ProcessStartInfo]::new($baselineExe)
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.EnvironmentVariables['APPDATA'] = Join-Path $profile 'roaming'
    $psi.EnvironmentVariables['LOCALAPPDATA'] = Join-Path $profile 'local'
    $psi.Arguments = ($Arguments | ForEach-Object { '"' + $_ + '"' }) -join ' '
    return [System.Diagnostics.Process]::Start($psi)
}
$testHost = $null
try {
    foreach ($package in @('teaching-0.10.0.vitrine')) {
        $packagePath = Join-Path $projectRoot $package
        if (-not (Test-Path -LiteralPath $packagePath)) { throw "Missing package: $package. Run npm run pack." }
        $install = Invoke-Baseline -Arguments @('install',$packagePath)
        $install.WaitForExit()
        if ($install.ExitCode -ne 0) { throw "Installation failed: $package" }
    }
    $instances = @(
        @{id='baseline-calendar';package='dev.classwidget.teaching';widget='school-calendar';monitor='primary';x=0;y=0;w=4;h=2;settings=@{}},
        @{id='baseline-countdown';package='dev.classwidget.teaching';widget='countdown';monitor='primary';x=4;y=0;w=4;h=2;settings=@{}},
        @{id='baseline-schedule';package='dev.classwidget.teaching';widget='schedule';monitor='primary';x=8;y=0;w=6;h=14;settings=@{}}
    )
    $y = 2
    foreach ($widget in 'duty','attendance','announcement') {
        $instances += @{id="baseline-$widget";package='dev.classwidget.teaching';widget=$widget;monitor='primary';x=0;y=$y;w=4;h=3;settings=@{}}
        $y += 3
    }
    $json = @{version=1;instances=$instances} | ConvertTo-Json -Depth 8
    [IO.File]::WriteAllText((Join-Path $profile 'roaming\Vitrine\layout.json'),$json,[Text.UTF8Encoding]::new($false))
    $testHost = Invoke-Baseline -Arguments @('--background')
    Write-Host "Private test profile: $profile"
    Write-Host 'Check all six widgets, Win+D, Win+M, desktop icons and normal apps. This is an UNMODIFIED baseline without Classroom Lock.'
    Read-Host 'Press Enter here when finished to stop the test host' | Out-Null
} finally {
    if ($testHost -and -not $testHost.HasExited) {
        $quit = Invoke-Baseline -Arguments @('--quit')
        $quit.WaitForExit()
        if (-not $testHost.WaitForExit(10000)) {
            throw 'Test host did not quit normally. Installed Vitrine was not restarted to avoid competing hosts.'
        }
    }
}
