#requires -Version 7.2
# Run with pwsh -NoProfile -File deploy/test-npm-pilot.ps1. Requires local images,
# Git for Windows and server/node_modules/ws. No registry access or host listeners.
[CmdletBinding()]
param(
    [ValidatePattern('^[a-z0-9][a-z0-9._-]{0,126}$')]
    [string]$Tag = 'pilot-8b591df710ab'
)
$ErrorActionPreference = 'Stop'
$bash = (Resolve-Path -LiteralPath "$env:ProgramFiles/Git/bin/bash.exe").Path
$ws = (Resolve-Path -LiteralPath "$PSScriptRoot/../server/node_modules/ws/wrapper.mjs").Path
$project = 'cw-npm-test-' + [Guid]::NewGuid().ToString('N')
$network = "$project-npm"
$node = 'node:24-bookworm-slim'
$base = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$root = Join-Path $base $project
$settings = @{
    DOCKER_CONTEXT = 'desktop-linux'
    DOCKER_HOST = $null
    COMPOSE_PROJECT_NAME = $project
    COMPOSE_FILE = (Join-Path $root 'compose.yaml')
    COMPOSE_ENV_FILES = $null
    COMPOSE_DISABLE_ENV_FILE = '1'
    COMPOSE_PROFILES = $null
    CW_HOST = 'classwidget.example.org'
    CW_NPM_NETWORK = $network
    CW_NPM_IP = $null
    CW_SCHOOL_ID = 'pilot-test'
    CW_DB_NAME = 'pilot_test'
    SERVER_IMAGE = "127.0.0.1:50123/classwidget-server:$Tag"
    STUDIO_IMAGE = "127.0.0.1:50123/classwidget-studio:$Tag"
    POSTGRES_IMAGE = 'postgres:17.12-bookworm'
}
function Assert-Exit([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "$Step failed ($LASTEXITCODE)" }
}
function New-Secret {
    [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
}

# A mock NPM on its own private network sends the same upstream headers as NPM.
# Host is a header only. Both HTTP and WS target the local Compose service alias.
$http = @'
import assert from "node:assert/strict";
import http from "node:http";
const headers={Host:"classwidget.example.org",Origin:"https://classwidget.example.org",
  "X-Forwarded-Proto":"https","X-Real-IP":"10.0.0.23"};
const target="cw-pilot-studio";
function request(path, status, extra={}, data) {
  return new Promise((resolve,reject)=>{
    const req=http.request({hostname:target,port:8080,path,headers:{...headers,...extra},
      method:data?"POST":"GET",signal:AbortSignal.timeout(8000)},async res=>{
      try {
        assert.equal(res.statusCode,status,path+" unexpected HTTP "+res.statusCode);
        const chunks=[]; for await (const chunk of res) chunks.push(chunk);
        resolve({body:Buffer.concat(chunks).toString(),headers:res.headers});
      } catch(err) {reject(err);}
    });
    req.on("error",reject);
    req.end(data);
  });
}
'@
$authorized = @'
import WebSocket from "/ws/wrapper.mjs";
import {once} from "node:events";
import {setTimeout as sleep} from "node:timers/promises";
for (let i=0;;i++) {
  try {
    const page=await request("/",200);
    assert.ok(page.body.includes("<title>ClassWidget Studio"));
    const asset=page.body.match(/src="(\/assets\/[\w.-]+\.js)"/);
    assert.ok(asset && (await request(asset[1],200)).headers["content-type"].includes("javascript"));
    break;
  } catch(error) {
    if (i>=20 || !["ECONNREFUSED","EAI_AGAIN","ENOTFOUND"].includes(error.code)) throw error;
    await sleep(500);
  }
}
await request("/",421,{Host:"unexpected.invalid"});
await request("/",403,{"X-Forwarded-Proto":"http"});
const login=await request("/api/v1/auth/login",200,{"Content-Type":"application/json"},
  JSON.stringify({schoolId:"pilot-test",username:"admin",password}));
const cookie=login.headers["set-cookie"]?.[0];
assert.ok(cookie?.includes("; Secure"));
const Cookie=cookie.split(";")[0];
const me=await request("/api/v1/me",200,{Cookie});
assert.equal(JSON.parse(me.body).schoolId,"pilot-test");
const socket=new WebSocket("ws://"+target+":8080/api/v1/events","classwidget.v1",{headers:{...headers,Cookie}});
await once(socket,"open",{signal:AbortSignal.timeout(8000)});
const subscribed=once(socket,"message",{signal:AbortSignal.timeout(8000)});
socket.send(JSON.stringify({type:"subscribe",classIds:[]}));
assert.deepEqual(JSON.parse((await subscribed)[0]),{type:"subscribed",classIds:[]});
socket.close();
console.log("Verified Studio, host and protocol filters, login, /me and WebSocket subscription via mock proxy");
'@
$denied = @'
await request("/",403);
await request("/api/v1/me",403);
console.log("Verified rejection of direct access from another container with matching headers");
'@

$previous = @{}
$netId = $proxyId = $null
$created = $started = $false
try {
    foreach ($key in $settings.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key,$settings[$key])
    }
    $endpoint = docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}'
    Assert-Exit 'Local context'
    if ($endpoint -ne 'npipe:////./pipe/dockerDesktopLinuxEngine') { throw 'Requires local Docker Desktop Linux' }
    foreach ($image in @($node,$env:POSTGRES_IMAGE,$env:SERVER_IMAGE,$env:STUDIO_IMAGE)) {
        $platform = docker image inspect --format '{{.Os}}/{{.Architecture}}' $image
        Assert-Exit "Local image $image"
        if ($platform -ne 'linux/amd64') { throw "Requires linux/amd64 image $image" }
    }
    New-Item -ItemType Directory -Path $root | Out-Null
    $created = $true
    New-Item -ItemType Directory -Path "$root/secrets" | Out-Null
    foreach ($file in 'pilot/compose.yaml','pilot/Caddyfile','init-db.sh','backup.sh') {
        Copy-Item -LiteralPath "$PSScriptRoot/$file" -Destination $root
    }
    [IO.File]::WriteAllText("$root/secrets/db-admin-password",(New-Secret))
    [IO.File]::WriteAllText("$root/secrets/db-app-password",(New-Secret))
    $password = New-Secret

    $netId = docker network create --internal --driver bridge $network
    Assert-Exit 'Isolated network'
    $wsFolder = Split-Path -Parent $ws
    $proxyId = docker run --pull=never --rm -d --name "$project-proxy" --network $network --mount "type=bind,src=$wsFolder,dst=/ws,readonly" $node sleep 600
    Assert-Exit 'Mock NPM'
    $env:CW_NPM_IP = docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' $proxyId
    Assert-Exit 'Mock NPM address'
    if ($env:CW_NPM_IP -notmatch '^\d+(\.\d+){3}$') { throw 'Expected exactly one IPv4 address' }

    $config = docker compose --profile tools config --format json | ConvertFrom-Json -AsHashtable
    Assert-Exit 'Compose configuration'
    if ($config.name -ne $project -or $config.networks.npm.name -ne $network) { throw 'Unexpected project or proxy network' }
    foreach ($pair in $config.networks.GetEnumerator()) {
        if ($pair.Key -ne 'npm' -and (!$pair.Value.internal -or $pair.Value.external)) {
            throw 'All application networks must be private and internal'
        }
    }
    foreach ($service in $config.services.Values) {
        if ($service.ports -or $service.network_mode -or $service.container_name -or $service.build) {
            throw 'Refusing port publishing, network mode overrides, fixed containers or builds'
        }
    }
    foreach ($volume in $config.volumes.Values) {
        if ($volume.external -or !$volume.name.StartsWith($project + '_')) { throw 'Expected private test volumes' }
    }

    $started = $true
    docker compose up -d --wait --pull never --no-build db
    Assert-Exit 'Database startup'
    docker compose --profile tools run --rm -T --no-deps --pull never admin
    Assert-Exit 'Migrations'
    $password | docker compose --profile tools run --rm -T --no-deps --pull never -e CW_SCHOOL_NAME=Pilot -e CW_BOOTSTRAP_USER=admin admin node dist/cli.js bootstrap
    Assert-Exit 'Bootstrap'
    $query = "SELECT (SELECT count(*) FROM school),(SELECT count(*) FROM teacher WHERE data->>'schoolAdmin'='true'),(SELECT count(*) FROM class),(SELECT count(*) FROM enrollment)"
    $counts = docker compose exec -T db psql -U campus_dba -d $env:CW_DB_NAME -Atc $query
    Assert-Exit 'Empty school check'
    if ($counts -ne '1|1|0|0') { throw 'Expected one school, one admin and no classes or students' }
    docker compose up -d --wait --pull never --no-build server cw-pilot-studio
    Assert-Exit 'Server and Studio'
    # Credentials travel over stdin only. The probe never logs cookies, passwords or response bodies.
    ("const password='$password';" + [Environment]::NewLine + $http + [Environment]::NewLine + $authorized) |
        docker exec -i $proxyId node --input-type=module -
    Assert-Exit 'Proxy requests'
    ($http + [Environment]::NewLine + $denied) |
        docker run --pull=never --rm -i --network $network $node node --input-type=module -
    Assert-Exit 'Direct requests'
    & $bash --noprofile --norc "$root/backup.sh" $env:CW_DB_NAME | Out-Null
    Assert-Exit 'Backup and pg_restore --list'
    $archives = @(Get-ChildItem -LiteralPath "$root/backups" -Filter '*.dump')
    if ($archives.Count -ne 1) { throw 'Expected one backup' }
    $checksum = (Get-Content -LiteralPath ($archives[0].FullName + '.sha256') -Raw).Split(' ')[0]
    if ((Get-FileHash -LiteralPath $archives[0].FullName -Algorithm SHA256).Hash -ne $checksum) { throw 'Backup checksum mismatch' }
    Write-Host 'Verified PostgreSQL migration, empty school bootstrap and backup checksum'
} finally {
    $failed = @()
    if ($started) {
        docker compose --profile tools down --volumes --timeout 5
        if ($LASTEXITCODE) { $failed += 'Compose' }
    }
    if ($proxyId -match '^[a-f0-9]{64}$') {
        docker rm -f $proxyId | Out-Null
        if ($LASTEXITCODE) { $failed += 'mock proxy' }
    }
    if ($netId -match '^[a-f0-9]{64}$') {
        docker network rm $netId | Out-Null
        if ($LASTEXITCODE) { $failed += 'proxy network' }
    }
    foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key,$previous[$key]) }
    if ($created) {
        $resolved = (Resolve-Path -LiteralPath $root).Path
        if ($resolved -ne $root -or (Split-Path $resolved -Leaf) -ne $project) { throw 'Unexpected cleanup path' }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
    if ($failed.Count) { throw "Cleanup required for $project ($failed)" }
}
