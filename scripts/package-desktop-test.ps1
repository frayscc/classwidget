# Compatibility entry point. Phase 05 artifacts remain archived under the stable tag.
[CmdletBinding()]
param([switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'package-desktop.ps1') -SkipBuild:$SkipBuild
