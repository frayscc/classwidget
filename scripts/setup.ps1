param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# Audit pins: docs/source-audit.md. Never move an existing reference checkout.
$references = @(
    @{ Name = 'vitrine'; Url = 'https://github.com/vitrine-org/vitrine.git'; Commit = '58d8b6e54033d32577beeeebf2c59ada5a6dff4c' },
    @{ Name = 'vitrine-sdk'; Url = 'https://github.com/vitrine-org/sdk.git'; Commit = 'd93af38cfd8e864e497db225b88465da594c3b8a' },
    @{ Name = 'vega'; Url = 'https://github.com/vitrine-org/vega.git'; Commit = '10ccd1815df92c8b09c496d77d9ed66e26c27f63' }
)
function Invoke-Checked {
    param([string]$Command, [string[]]$Arguments)
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command failed (exit $LASTEXITCODE). Fix the error and rerun setup." }
}

$taskRoot = Split-Path -Parent $PSScriptRoot
Push-Location $taskRoot
try {
    foreach ($command in @('node', 'npm', 'git')) {
        if (-not (Get-Command $command -ErrorAction SilentlyContinue)) { throw "Missing $command. Install it and reopen PowerShell." }
        Invoke-Checked $command @('--version')
    }
    $nodeVersion = [version]((& node -p 'process.versions.node').Trim())
    if ($nodeVersion -lt [version]'22.18.0') { throw 'Node.js 22.18.0 or newer is required.' }
    $package = Get-Content package.json -Raw | ConvertFrom-Json
    $sdkResolved = & node -p 'JSON.parse(require("fs").readFileSync("package-lock.json", "utf8")).packages["node_modules/@vitrine/sdk"].resolved'
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read the locked SDK dependency.' }
    $sdkPin = $references[1].Commit
    if (-not $package.dependencies.'@vitrine/sdk'.EndsWith("#$sdkPin") -or
        -not $sdkResolved.EndsWith("#$sdkPin")) {
        throw 'SDK dependency and audit pin differ. Review docs/source-audit.md and setup pins before continuing.'
    }
    Invoke-Checked npm @('ci')
    New-Item -ItemType Directory -Force -Path references | Out-Null
    foreach ($reference in $references) {
        $path = Join-Path $taskRoot "references/$($reference.Name)"
        if (Test-Path -LiteralPath $path) {
            if (-not (Test-Path -LiteralPath (Join-Path $path '.git'))) {
                Write-Warning "$path exists without .git; left untouched."
                continue
            }
            $head = & git -C $path rev-parse HEAD
            if ($LASTEXITCODE -ne 0) { throw "Cannot inspect $path; left untouched." }
            $changes = & git -C $path status --porcelain
            if ($LASTEXITCODE -ne 0) { throw "Cannot inspect changes in $path; left untouched." }
            if ($head -ne $reference.Commit -or $changes) {
                Write-Warning "$($reference.Name): HEAD=$head, expected=$($reference.Commit); local checkout left untouched (including any edits)."
            } else { Write-Host "$($reference.Name): audit commit verified ($head)" }
            continue
        }
        Invoke-Checked git @('clone', '--no-checkout', $reference.Url, $path)
        Invoke-Checked git @('-C', $path, 'checkout', '--detach', $reference.Commit)
    }
    Write-Host 'Setup finished. Review warnings, then run: npm run check; npm run build; npm test; npm run pack'
    Write-Host 'Vitrine must be installed separately for native rendering and desktop acceptance. No runtime configuration was changed.'
} finally { Pop-Location }
