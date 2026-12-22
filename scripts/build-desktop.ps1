# Build only. Does not start a host, install packages, or access Vitrine user data.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Push-Location $projectRoot
try {
    & node scripts/pack-teaching.mjs
    if ($LASTEXITCODE -ne 0) { throw "Teaching package build failed." }
} finally { Pop-Location }
$cargoCommand = Get-Command cargo -ErrorAction SilentlyContinue
if (-not $cargoCommand) {
    $cargoCandidate = Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe'
    if (Test-Path -LiteralPath $cargoCandidate) { $cargoExecutable = $cargoCandidate }
    else { throw 'Rust stable MSVC is missing. Install Rustup, then retry.' }
} else { $cargoExecutable = $cargoCommand.Source }
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere)) { throw 'Visual Studio C++ Build Tools are missing.' }
$vcInstall = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vcInstall) { throw 'Install the Visual Studio Desktop development with C++ workload and Windows SDK.' }
$sdkRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\Lib'
$sdk = Get-ChildItem -LiteralPath $sdkRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'um\x64\kernel32.lib') }
if (-not $sdk) { throw 'Windows 10/11 SDK x64 libraries are missing.' }
Push-Location (Join-Path $projectRoot 'desktop')
try {
    & $cargoExecutable --version
    if ($LASTEXITCODE -ne 0) { throw 'Cargo toolchain is unavailable.' }
    & $cargoExecutable build --release --locked -p vitrine-app
    if ($LASTEXITCODE -ne 0) { throw "Desktop build failed ($LASTEXITCODE)." }
    Write-Host 'Built desktop/target/release/classwidget.exe. The program has not been started.'
} finally { Pop-Location }
