# Interactive baseline verification. Private temporary data; restores the installed host.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$baselineExe = Join-Path $projectRoot 'desktop\target\release\vitrine.exe'
$installedExe = Join-Path $env:LOCALAPPDATA 'Programs\Vitrine\vitrine.exe'
if (-not (Test-Path -LiteralPath $baselineExe)) { throw 'Run scripts/build-desktop.ps1 first.' }
$hosts = @(Get-Process vitrine -ErrorAction SilentlyContinue)
foreach ($hostProcess in $hosts) {
    if ($hostProcess.Path -ne $installedExe) { throw 'An unknown Vitrine process is running. Close it before testing.' }
}
$profile = Join-Path $projectRoot ('.local\desktop\baseline-session-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path (Join-Path $profile 'roaming\Vitrine') -Force | Out-Null
function Invoke-Baseline([string[]]$Arguments) {
    $psi = [System.Diagnostics.ProcessStartInfo]::new($baselineExe)
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.Environment['APPDATA'] = Join-Path $profile 'roaming'
    $psi.Environment['LOCALAPPDATA'] = Join-Path $profile 'local'
    foreach ($argument in $Arguments) { $psi.ArgumentList.Add($argument) }
    return [System.Diagnostics.Process]::Start($psi)
}
$testHost = $null
try {
    if ($hosts.Count -gt 0) {
        Write-Host 'Temporarily closing installed Vitrine through its normal quit command.'
        $quit = Invoke-Baseline -Arguments @('--quit')
        $quit.WaitForExit()
        foreach ($hostProcess in $hosts) {
            if (-not $hostProcess.WaitForExit(10000)) { throw 'Installed Vitrine did not exit. No test host was started.' }
        }
    }
    foreach ($package in @('school-calendar-0.2.2.vitrine','countdown\countdown-0.2.2.vitrine','schedule\schedule-0.2.4.vitrine')) {
        $packagePath = Join-Path $projectRoot $package
        if (-not (Test-Path -LiteralPath $packagePath)) { throw "Missing package: $package. Run npm run pack." }
        $install = Invoke-Baseline -Arguments @('install',$packagePath)
        $install.WaitForExit()
        if ($install.ExitCode -ne 0) { throw "Installation failed: $package" }
    }
    $instances = @(
        @{id='baseline-calendar';package='dev.classwidget.school-calendar';widget='school-calendar';monitor='primary';x=0;y=0;w=4;h=2;settings=@{}},
        @{id='baseline-countdown';package='dev.classwidget.countdown';widget='countdown';monitor='primary';x=4;y=0;w=4;h=2;settings=@{}},
        @{id='baseline-schedule';package='dev.classwidget.schedule';widget='schedule';monitor='primary';x=8;y=0;w=6;h=14;settings=@{}}
    )
    @{version=1;instances=$instances} | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $profile 'roaming\Vitrine\layout.json') -Encoding utf8NoBOM
    $testHost = Invoke-Baseline -Arguments @('--background')
    Write-Host "Private test profile: $profile"
    Write-Host 'Check all three widgets, Win+D, Win+M, desktop icons and normal apps. This is an UNMODIFIED baseline without Classroom Lock.'
    Read-Host 'Press Enter here when finished to stop the test host and restore installed Vitrine' | Out-Null
} finally {
    if ($testHost -and -not $testHost.HasExited) {
        $quit = Invoke-Baseline -Arguments @('--quit')
        $quit.WaitForExit()
        if (-not $testHost.WaitForExit(10000)) {
            throw 'Test host did not quit normally. Installed Vitrine was not restarted to avoid competing hosts.'
        }
    }
    # Restart only when an original host existed, and no Vitrine process remains.
    if ($hosts.Count -gt 0 -and -not (Get-Process vitrine -ErrorAction SilentlyContinue)) {
        Start-Process -FilePath $installedExe -WindowStyle Hidden
    }
}
