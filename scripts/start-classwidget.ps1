# Select an existing profile without copying, resetting, or changing credentials.
[CmdletBinding()]
param([string]$DataDirectory, [string]$Executable = (Join-Path $PSScriptRoot 'ClassWidget.exe'))
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) { throw '找不到 ClassWidget.exe，请指定 -Executable。' }
if ($DataDirectory) {
    $profilePath = [IO.Path]::GetFullPath($DataDirectory)
    if (-not (Test-Path -LiteralPath $profilePath -PathType Container)) { throw '指定的数据目录不存在；为保护已有数据，此启动器不会创建替代目录。' }
    $env:CLASSWIDGET_DATA_DIR = $profilePath
}
# The program always starts locked and validates the original administrator password.
Start-Process -FilePath ([IO.Path]::GetFullPath($Executable)) -WindowStyle Hidden
