param([string]$Vitrine = "$env:LOCALAPPDATA/Programs/Vitrine/vitrine.exe")
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
Push-Location $taskRoot
try {
    $cases = @(
        @{ name='default-light'; cells='4x2'; settings=@{theme='light'} },
        @{ name='default-dark'; cells='4x2'; settings=@{theme='dark'} },
        @{ name='small-light'; cells='2x2'; settings=@{theme='light'} },
        @{ name='small-dark'; cells='2x2'; settings=@{theme='dark'} },
        @{ name='tall-light'; cells='2x3'; settings=@{theme='light'} },
        @{ name='tall-dark'; cells='2x3'; settings=@{theme='dark'} },
        @{ name='compare-b'; cells='4x2'; settings=@{theme='light';layout='vertical'} },
        @{ name='compare-c'; cells='4x2'; settings=@{theme='light';layout='focus'} },
        @{ name='hidden-ring'; cells='4x2'; settings=@{theme='light';showProgress=$false} },
        @{ name='english-year'; cells='2x2'; settings=@{theme='light';dateFormat='en';showYear=$true} },
        @{ name='invalid-weeks'; cells='2x3'; settings=@{theme='light';currentWeek=30;totalWeeks=0} },
        @{ name='complete'; cells='4x2'; settings=@{theme='light';currentWeek=21;totalWeeks=21} },
        @{ name='large-dark'; cells='6x4'; settings=@{theme='dark';showYear=$true} }
    )
    New-Item -ItemType Directory -Force docs/screenshots | Out-Null
    foreach ($case in $cases) {
        $json = ConvertTo-Json -Compress $case.settings
        & $Vitrine render dist school-calendar --cells $case.cells --scale 2 --settings $json --out "docs/screenshots/$($case.name).png" | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "Render failed: $($case.name)" }
    }
} finally { Pop-Location }
