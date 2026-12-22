[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9.-]+:[0-9]{1,5}$')][string]$Registry,
    [ValidateSet('Server','Studio','All')][string]$Target = 'All',
    [ValidatePattern('^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$')][string]$Tag,
    [string]$StudioDist,
    [ValidatePattern('^[a-fA-F0-9]{40}$')][string]$StudioRevision,
    [string]$OutputDirectory,
    [switch]$NoPush,
    [switch]$RegistryHttp,
    [switch]$Plan
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$port = [int]($Registry.Split(':')[-1])
if ($port -lt 1 -or $port -gt 65535) { throw 'Invalid registry port.' }
$commit = git -C $repo rev-parse HEAD
if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve repository revision.' }
if (!$Tag) { $Tag = $commit.Substring(0,12) }
if (!$OutputDirectory) { $OutputDirectory = Join-Path $repo '.local/campus-images' }
$images = @()
$inputs = @('docker/build-and-push-lan.ps1')
if ($Target -ne 'Studio') {
    $inputs += @('server','contracts/phase10','.dockerignore','src/schedule','src/countdown')
    $images += @{ name = 'classwidget-server'; file = (Join-Path $repo 'server/Dockerfile'); context = $repo; revision = $commit }
}
if ($Target -ne 'Server') {
    if ($StudioDist) {
        $static = (Resolve-Path -LiteralPath $StudioDist).Path
        $index = Join-Path $static 'index.html'
        if (!(Test-Path -LiteralPath $index -PathType Leaf) -or (Test-Path -LiteralPath (Join-Path $static '.git'))) {
            throw 'Supply a built Studio directory containing index.html.'
        }
        if ((Get-Content -LiteralPath $index -Raw -Encoding utf8) -notmatch 'src="/(assets/[A-Za-z0-9_.-]+\.js)"' -or
            !(Test-Path -LiteralPath (Join-Path $static $Matches[1]) -PathType Leaf)) {
            throw 'StudioDist must contain a built Studio bundle, not source files or a static fixture.'
        }
        if (!$StudioRevision -and !$NoPush -and !$Plan) { throw 'Provide the Studio source commit before publishing its build.' }
        $inputs += 'deploy/Dockerfile.studio'
        $images += @{ name = 'classwidget-studio'; file = (Join-Path $repo 'deploy/Dockerfile.studio'); context = $static; revision = $StudioRevision }
    } else {
        if ($StudioRevision) { throw 'Use -StudioRevision only with -StudioDist. The automatic build uses HEAD.' }
        $inputs += @('studio/src','studio/index.html','studio/tsconfig.json','studio/package*.json','deploy/Dockerfile.studio-source*')
        $inputs += @('src/schedule','src/countdown','src/school-calendar/model.ts','contracts/phase10/timetable-model.*','contracts/phase10/countdown-model.*')
        $images += @{ name = 'classwidget-studio'; file = (Join-Path $repo 'deploy/Dockerfile.studio-source'); context = $repo; revision = $commit }
    }
}
foreach ($image in $images) {
    $imageRef = "$Registry/$($image.name):$Tag"
    if ($Plan) {
        [pscustomobject]@{ Image = $imageRef; Platform = 'linux/amd64'; Context = $image.context; Dockerfile = $image.file; Push = !$NoPush; SourceCommit = $image.revision }
    }
}
if ($Plan) { return }
$dirty = @(git -C $repo status --porcelain --untracked-files=all -- @inputs)
if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect build inputs.' }
if ($dirty.Count -gt 0 -and !$NoPush) { throw 'Commit the image build inputs before publishing.' }
$destination = (New-Item -ItemType Directory -Force -Path $OutputDirectory).FullName
foreach ($image in $images) {
    $imageRef = "$Registry/$($image.name):$Tag"
    $metadata = Join-Path $destination "$($image.name)-$Tag.buildx.json"
    $argsForBuild = @('buildx','build','--platform','linux/amd64','--tag',$imageRef,'--file',$image.file,'--metadata-file',$metadata,'--provenance=false')
    if ($RegistryHttp -and !$NoPush) {
        $argsForBuild += @('--output','type=registry,registry.insecure=true')
    } else {
        $argsForBuild += '--load'
    }
    if ($image.revision) { $argsForBuild += @('--label',"org.opencontainers.image.revision=$($image.revision)") }
    $argsForBuild += $image.context
    & docker @argsForBuild
    if ($LASTEXITCODE -ne 0) { throw "Image build failed for $imageRef" }
    $pinned = $null
    if ($NoPush) {
        $result = Get-Content -LiteralPath $metadata -Raw | ConvertFrom-Json -AsHashtable
        $digest = $result['containerimage.digest']
        if (!$digest) { $digest = docker image inspect --format '{{.Id}}' $imageRef }
    } elseif ($RegistryHttp) {
        $result = Get-Content -LiteralPath $metadata -Raw | ConvertFrom-Json -AsHashtable
        $digest = $result['containerimage.digest']
        $pinned = "$imageRef@$digest"
    } else {
        # The Docker daemon applies its configured registry transport and trust policy.
        & docker push $imageRef
        if ($LASTEXITCODE -ne 0) { throw "Image push failed for $imageRef" }
        $references = & docker image inspect --format '{{json .RepoDigests}}' $imageRef | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0) { throw "Cannot inspect pushed image $imageRef" }
        $prefix = "$Registry/$($image.name)@"
        $manifest = @($references | Where-Object { $_.StartsWith($prefix) } | Select-Object -First 1)
        if (!$manifest.Count) { throw "Registry did not return a repository digest for $imageRef" }
        $digest = $manifest[0].Substring($prefix.Length)
        $pinned = "$imageRef@$digest"
    }
    if (!$digest -or $digest -notmatch '^sha256:[a-f0-9]{64}$') { throw "Missing digest for $imageRef" }
    $entry = [ordered]@{ image = $imageRef; pinned = $pinned; digest = $digest; pushed = !$NoPush; platform = 'linux/amd64'; sourceCommit = $image.revision; packagingCommit = $commit }
    $entry | ConvertTo-Json | Set-Content -Encoding utf8 -LiteralPath (Join-Path $destination "$($image.name)-$Tag.json")
    [pscustomobject]$entry
}
