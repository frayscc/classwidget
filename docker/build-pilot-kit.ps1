#requires -Version 7.2
# Offline package and extraction test. No push, no Docker socket mounts.
$ErrorActionPreference = 'Stop'
$base = (Resolve-Path "$PSScriptRoot/..").Path
$ctx = 'desktop-linux'
$endpoint = docker context inspect $ctx --format '{{.Endpoints.docker.Host}}'
if ($LASTEXITCODE -or $endpoint -ne 'npipe:////./pipe/dockerDesktopLinuxEngine') { throw 'Expected local Docker Desktop Linux' }
$root = Join-Path $base ('.local/phase16/kit-' + [guid]::NewGuid().ToString('N'))
$staging = New-Item -ItemType Directory -Path "$root/context/pilot" -Force
$extracted = New-Item -ItemType Directory -Path "$root/check"
$hashes = [ordered]@{}
foreach ($path in 'pilot/compose.yaml','pilot/Caddyfile','pilot/install.sh','init-db.sh','backup.sh') {
    $file = Get-Item -LiteralPath "$base/deploy/$path"
    if ($file.LinkType -or $file.PSIsContainer -or [IO.File]::ReadAllText($file.FullName).Contains([char]13)) {
        throw "Expected regular LF file $path"
    }
    Copy-Item -LiteralPath $file.FullName -Destination $staging.FullName
    $hashes[$file.Name] = (Get-FileHash -LiteralPath $file.FullName).Hash
}
$index = [Text.Encoding]::UTF8.GetBytes(($hashes | ConvertTo-Json -Compress))
$hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($index)).ToLowerInvariant()
$tag = '192.0.2.49:5000/classwidget-pilot:kit-' + $hash.Substring(0,16)
@'
FROM scratch
COPY pilot/ /pilot/
CMD ["/manual-extraction-only"]
'@ | Set-Content "$root/context/Dockerfile" -Encoding utf8NoBOM
docker --context $ctx buildx build --platform linux/amd64 --network none --provenance=false --load -t $tag "$root/context"
if ($LASTEXITCODE) { throw 'Image build failed' }
$id = docker --context $ctx create --network none --pull never $tag
if ($LASTEXITCODE -or $id -notmatch '^[a-f0-9]{64}$') { throw 'Expected an extraction container' }
try {
    docker --context $ctx cp "${id}:/pilot/." $extracted.FullName
    if ($LASTEXITCODE) { throw 'Extraction failed' }
} finally {
    docker --context $ctx rm $id | Out-Null
    if ($LASTEXITCODE) { throw "Check stopped container $id" }
}
$files = @(Get-ChildItem -Force -LiteralPath $extracted.FullName)
if ($files.Count -ne $hashes.Count) { throw 'Unexpected archive contents' }
foreach ($file in $files) {
    if ($file.LinkType -or $file.PSIsContainer -or $hashes[$file.Name] -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
        throw "Unexpected extracted file $($file.Name)"
    }
}
[PSCustomObject]@{ image=$tag; files=$hashes; workdir=$root } | ConvertTo-Json
