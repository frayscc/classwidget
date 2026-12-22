#requires -Version 7.2
# Local build by default. -Push publishes only the named, previously tested pilot images.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^pilot-[a-z0-9][a-z0-9.-]{0,90}$')][string]$Tag,
  [switch]$Push
)
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/..").Path
$images=[ordered]@{server='server/Dockerfile';studio='deploy/Dockerfile.studio-source'}
$publish=@()
foreach ($part in $images.Keys) {
  $repo="frayscc/classwidget-$part"
  $ref="$repo`:$Tag"
  if (!$Push) {
    docker --context desktop-linux buildx build --platform linux/amd64 --provenance=false --load -f "$root/$($images[$part])" -t $ref $root
    if ($LASTEXITCODE) {throw "Build failed for $ref"}
    continue
  }
  $meta=docker --context desktop-linux image inspect --format '{{.Os}}/{{.Architecture}} {{.Id}}' $ref
  if ($LASTEXITCODE -or $meta -notmatch '^linux/amd64 (sha256:[a-f0-9]{64})$') {throw "Check local image $ref"}
  $id=$Matches[1]
  $url="https://hub.docker.com/v2/repositories/$repo/tags/$Tag/"
  $r=Invoke-WebRequest -Uri $url -SkipHttpErrorCheck -TimeoutSec 20
  if ($r.StatusCode -eq 200 -and ($r.Content | ConvertFrom-Json).digest -eq $id) {
    Write-Host "Already verified $ref $id"
    continue
  }
  if ($r.StatusCode -ne 404) {throw "Cannot confirm a new public tag $ref"}
  $publish += [pscustomobject]@{Ref=$ref;Id=$id;Url=$url}
}
foreach ($item in $publish) {
  if ((docker --context desktop-linux image inspect --format '{{.Id}}' $item.Ref) -ne $item.Id) {throw 'Local image changed'}
  docker --context desktop-linux push $item.Ref
  if ($LASTEXITCODE) {throw "Docker Hub push failed for $($item.Ref)"}
  for ($i=0;$i -lt 6;$i++) {
    $r=Invoke-WebRequest -Uri $item.Url -SkipHttpErrorCheck -TimeoutSec 20
    if ($r.StatusCode -eq 200 -and ($r.Content | ConvertFrom-Json).digest -eq $item.Id) {break}
    Start-Sleep -Seconds 3
  }
  if ($i -ge 6) {throw "Public digest not verified for $($item.Ref)"}
  Write-Host "Verified $($item.Ref) $($item.Id)"
}
