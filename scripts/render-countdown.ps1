param([string]$Vitrine = "$env:LOCALAPPDATA/Programs/Vitrine/vitrine.exe")
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
Push-Location $taskRoot
try {
    New-Item -ItemType Directory -Force docs/phase02/screenshots | Out-Null
    $now = Get-Date
    $future = $now.Date.AddDays(198).ToString('yyyy-MM-dd')
    $today = $now.ToString('yyyy-MM-dd')
    $past = $now.Date.AddDays(-1).ToString('yyyy-MM-dd')
    $cases = @(
        @{ name='countdown-light'; cells='4x2'; settings=@{theme='light';eventName='示例 · 期末考试';targetDate=$future} },
        @{ name='countdown-dark'; cells='4x2'; settings=@{theme='dark';eventName='示例 · 期末考试';targetDate=$future} },
        @{ name='countdown-small'; cells='2x2'; settings=@{theme='light';eventName='示例 · 月考';targetDate=$future} },
        @{ name='countdown-large'; cells='4x4'; settings=@{theme='light';eventName='示例 · 期末考试';targetDate=$future} },
        @{ name='countdown-tall'; cells='2x3'; settings=@{theme='dark';eventName='示例 · 运动会';targetDate=$future} },
        @{ name='countdown-today'; cells='4x2'; settings=@{theme='light';eventName='示例 · 教学活动';targetDate=$today} },
        @{ name='countdown-ended'; cells='4x2'; settings=@{theme='dark';eventName='示例 · 教学活动';targetDate=$past} },
        @{ name='countdown-unset'; cells='4x2'; settings=@{theme='light'} },
        @{ name='countdown-invalid'; cells='2x2'; settings=@{theme='light';targetDate='2027-02-29'} },
        @{ name='countdown-timed'; cells='4x2'; settings=@{theme='light';eventName='示例 · 考试';targetDate=$today;targetTime='23:59'} },
        @{ name='countdown-hidden'; cells='4x2'; settings=@{theme='light';eventName='示例 · 考试';targetDate=$future;showDays=$false} },
        @{ name='countdown-extreme'; cells='2x2'; settings=@{theme='dark';eventName='这是一个很长的教学活动事件名称用于检查文字自动省略';targetDate='9999-12-31'} }
    )
    foreach ($case in $cases) {
        $json = ConvertTo-Json -Compress $case.settings
        & $Vitrine render countdown/dist countdown --cells $case.cells --scale 2 --settings $json --out "docs/phase02/screenshots/$($case.name).png" | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "Render failed: $($case.name)" }
    }
    $baselines = @(@{name='light';cells='4x2';theme='light'},@{name='dark';cells='4x2';theme='dark'},@{name='small';cells='2x2';theme='light'},@{name='tall';cells='2x3';theme='light'})
    foreach ($case in $baselines) {
        $json = ConvertTo-Json -Compress @{theme=$case.theme}
        $out = "docs/phase02/screenshots/calendar-$($case.name).png"
        & $Vitrine render dist school-calendar --cells $case.cells --scale 2 --settings $json --out $out | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'Calendar render failed' }
        $before = (Get-FileHash "docs/phase02/baseline/calendar-$($case.name).png").Hash
        $after = (Get-FileHash $out).Hash
        if ($before -ne $after) { throw "Calendar baseline changed: $($case.name) (check date rollover first)" }
        Write-Output "Calendar $($case.name): byte-identical to accepted baseline"
    }
} finally { Pop-Location }
