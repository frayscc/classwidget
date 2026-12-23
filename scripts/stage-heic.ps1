[CmdletBinding()]
param([Parameter(Mandatory)][string]$Stage)
$ErrorActionPreference = 'Stop'
$work = Join-Path (Split-Path -Parent $PSScriptRoot) 'desktop\target\heic-src'
$dest = Join-Path $Stage 'heif'
$src = Join-Path $dest 'source'
$licenses = Join-Path $dest 'licenses'
New-Item -ItemType Directory -Force -Path $work,$src,$licenses | Out-Null
$archives = @(
    @('strukturag/libde265','v1.1.1','5B4FAC677018E6074196E8F9889F3E4A5310E46AFBF22A893F620D4E24D3510E'),
    @('strukturag/libheif','v1.23.2','1405ED070421459B569FF49DEAB109B7F1A30A447E72A9B20A4154F774634A44'),
    @('libjpeg-turbo/libjpeg-turbo','3.1.4.1','A7DA42B640377C2A9A9665E2C4B0EA60CD5599AFB48C2521E6DF0C9DC9D15A25')
)
foreach ($entry in $archives) {
    $repo,$tag,$expected = $entry
    $file = Join-Path $work (($repo.Split('/')[1]) + '.tar.gz')
    if (!(Test-Path -LiteralPath $file)) {
        Invoke-WebRequest "https://codeload.github.com/$repo/tar.gz/refs/tags/$tag" -OutFile $file -UseBasicParsing
    }
    if ((Get-FileHash -LiteralPath $file).Hash -ne $expected) { throw "Unexpected archive for $repo" }
    Copy-Item -LiteralPath $file -Destination $src
}
$recipe = Join-Path $PSScriptRoot 'build-heic-codec.cmd'
Copy-Item -LiteralPath $recipe -Destination $src
Copy-Item -LiteralPath $recipe -Destination $work
& (Join-Path $work 'build-heic-codec.cmd')
if ($LASTEXITCODE -ne 0) { throw 'HEIC build failed' }
foreach ($name in 'heif-convert.exe','heif.dll','libde265.dll') {
    Copy-Item -LiteralPath (Join-Path $work "prefix\bin\$name") -Destination $dest
}
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vs = & $vswhere -latest -products '*' -version '[17.0,18.0)' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
$redist = Get-ChildItem "$vs\VC\Redist\MSVC\*\x64\Microsoft.VC143.CRT\vcruntime140.dll" |
    Sort-Object { [version]$_.VersionInfo.FileVersionRaw } -Descending | Select-Object -First 1
if (!$redist) { throw 'Visual Studio 2022 x64 CRT redistributable missing' }
Copy-Item -LiteralPath $redist.FullName -Destination $Stage
Copy-Item "$work\libheif-1.23.2\COPYING" "$licenses\libheif.txt"
Copy-Item "$work\libheif-1.23.2\examples\COPYING" "$licenses\heif-dec.txt"
foreach ($file in 'getopt.c','getopt.h','getopt_long.c') {
    Copy-Item "$work\libheif-1.23.2\extra\$file" "$licenses\$file.txt"
}
Copy-Item "$work\libde265-1.1.1\COPYING" "$licenses\libde265.txt"
Copy-Item "$work\libjpeg-turbo-3.1.4.1\LICENSE.md","$work\libjpeg-turbo-3.1.4.1\README.ijg" $licenses
@'
ClassWidget HEIC / Windows x64
This software is based in part on the work of the Independent JPEG Group.
This product includes software developed by the University of California,
Berkeley and its contributors.

heif-convert.exe is the unmodified heif-dec example from libheif 1.23.2 (MIT).
Copyright (c) 2017-2024 Dirk Farin and 2017 struktur AG, Joachim Bauch.
libheif 1.23.2 (Dirk Farin and contributors) and libde265 1.1.1 (struktur AG,
Dirk Farin and contributors) are dynamically linked LGPL libraries.
libjpeg-turbo 3.1.4.1 supplies the statically linked JPEG library. See licenses for the full
GPL, LGPL, MIT, IJG and BSD terms and source for individual copyright notices.
https://github.com/strukturag/libheif
https://github.com/strukturag/libde265
https://github.com/libjpeg-turbo/libjpeg-turbo

All three original source archives and the build commands are in source.
Copy source to an empty writable folder and run build-heic-codec.cmd with
Visual Studio 2022 C++ Build Tools, CMake, Ninja, Windows SDK and tar.
The results are in prefix\bin. Compatible modified DLLs may replace the
installed libraries. Modifying the LGPL components and reverse engineering
for debugging those modifications are permitted. No warranty is provided.
This notice does not grant a separate HEVC patent license.
VCRUNTIME140.dll is an unmodified Microsoft Visual C++ 2022 x64
redistributable, copyright Microsoft Corporation, under its own terms.
'@ | Set-Content "$dest\NOTICE.txt" -Encoding UTF8
$path = [Environment]::GetEnvironmentVariable('PATH')
try {
    $env:PATH = Join-Path $env:SystemRoot 'System32'
    $codecs = & "$dest\heif-convert.exe" --list-decoders 2>&1
    if ($LASTEXITCODE -ne 0 -or "$codecs" -notmatch 'libde265') { throw 'Bundled HEVC decoder unavailable' }
} finally { $env:PATH = $path }
