# Exercise only the password child. Never attach a second host or read a real session.
[CmdletBinding()]
param([string]$Exe)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
if (!$Exe){ $Exe=Join-Path $projectRoot 'desktop\dist\ClassWidget-0.11.0\ClassWidget.exe' }
$profileDir=Join-Path $projectRoot ('.local\desktop\dialog-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $profileDir | Out-Null
$prior=$env:CLASSWIDGET_DATA_DIR
$listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$child=$null
try {
    $listener.Start()
    $env:CLASSWIDGET_DATA_DIR=$profileDir
    $endpoint=@{port=$listener.LocalEndpoint.Port; nonce=[guid]::NewGuid().ToString('N')}
    [IO.File]::WriteAllText((Join-Path $profileDir 'security-session.json'),($endpoint | ConvertTo-Json -Compress))
    $start=[Diagnostics.Stopwatch]::StartNew()
    $child=Start-Process -FilePath $Exe -ArgumentList '--security' -WindowStyle Hidden -PassThru
    while (!$listener.Pending() -and $start.Elapsed.TotalSeconds -lt 15 -and !$child.HasExited) {
        Start-Sleep -Milliseconds 20
    }
    if (!$listener.Pending()){throw 'Missing status request'}
    # Leave the request unanswered. Only this child uses the disposable endpoint.
    $pending=[Diagnostics.Stopwatch]::StartNew()
    do {
        $child.Refresh()
        if ($child.MainWindowHandle -ne [IntPtr]::Zero -and $child.Responding){break}
        Start-Sleep -Milliseconds 25
    } while ($pending.ElapsedMilliseconds -lt 1900 -and !$child.HasExited)
    if ($pending.ElapsedMilliseconds -ge 1900 -or $child.MainWindowHandle -eq [IntPtr]::Zero){throw 'Window waited on IPC'}
    Write-Output "PASS password window responsive while status stalled, observed after $($pending.ElapsedMilliseconds) ms"
    Start-Sleep -Milliseconds 2500
    $child.Refresh()
    if ($child.HasExited -or !$child.Responding -or $child.MainWindowHandle -eq [IntPtr]::Zero){throw 'Window failed on timeout'}
    if (!(Get-ChildItem (Join-Path $profileDir 'logs') -Filter '*.log' | Select-String 'local security status unavailable')){throw 'Expected timeout not recorded'}
    Write-Output 'PASS password window responsive after IPC timeout'
} finally {
    $listener.Stop()
    if ($child -and !$child.HasExited){
        $null=$child.CloseMainWindow()
        if (!$child.WaitForExit(6000)){throw 'Isolated password window did not close'}
    }
    $env:CLASSWIDGET_DATA_DIR=$prior
}
