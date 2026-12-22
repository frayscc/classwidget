#requires -Version 7.2
param([string]$Image='cw-local:phase20', [switch]$UpgradeFrom17, [switch]$UpgradeFrom18, [switch]$UpgradeFrom19)
if(([int]$UpgradeFrom17.IsPresent + [int]$UpgradeFrom18.IsPresent + [int]$UpgradeFrom19.IsPresent) -gt 1){throw 'Choose one upgrade source'}
$upgrade=$UpgradeFrom17 -or $UpgradeFrom18 -or $UpgradeFrom19
$previous=if($UpgradeFrom19){'frayscc/classwidget:0.8.0'}elseif($UpgradeFrom18){'frayscc/classwidget:pilot-18.1'}else{'frayscc/classwidget:pilot-17.1'}
$ErrorActionPreference='Stop'
$env:DOCKER_CONTEXT='desktop-linux'
if ((docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}') -ne 'npipe:////./pipe/dockerDesktopLinuxEngine') {throw 'Local Docker Desktop required'}
$project='cw-sqlite-'+[guid]::NewGuid().ToString('N').Substring(0,12)
$net="$project-npm"
$root=New-Item -ItemType Directory -Path "$PSScriptRoot/../.local/phase17/$project" -Force
$ws=(Resolve-Path "$PSScriptRoot/../server/node_modules/ws").Path
$tests=Get-Content "$PSScriptRoot/test-npm-pilot.ps1" -Raw
$http=$tests.Substring($tests.IndexOf('import assert'),$tests.IndexOf("'@",$tests.IndexOf('import assert'))-$tests.IndexOf('import assert'))
$auth=$tests.Substring($tests.IndexOf('import WebSocket'),$tests.IndexOf("'@",$tests.IndexOf('import WebSocket'))-$tests.IndexOf('import WebSocket'))
$yaml=(Get-Content "$PSScriptRoot/single/docker-compose.yml" -Raw).Replace('frayscc/classwidget:0.9.0',$Image)
[IO.File]::WriteAllText("$root/docker-compose.yml",$yaml)
$pw=[guid]::NewGuid().ToString('N')
$init=[guid]::NewGuid().ToString('N')
function Assert-Success($msg){if($LASTEXITCODE){throw $msg}}
$env:COMPOSE_PROJECT_NAME=$project
$env:COMPOSE_FILE="$root/docker-compose.yml"
$env:NPM_CONTAINER='npm'
$env:NPM_NETWORK=$net
$env:PUBLIC_URL='https://classwidget.example.org'
$env:SCHOOL_ID='pilot-test'
$env:SCHOOL_NAME='测试学校'
$env:CW_SETUP_TOKEN=$init
$probe=@'
const path="/api/v1/installation";
const before=JSON.parse((await request(path,200)).body);
assert.equal(before.initialized,second);
assert.equal(before.schoolId,'pilot-test');
assert.ok(!JSON.stringify(before).includes(token));
const body=JSON.stringify({token,username:"admin",password});
await request(path,second?409:201,{"Content-Type":"application/json"},body);
await request(path,409,{"Content-Type":"application/json"},body);
await request("/data/classwidget.db",404);
'@
$network=docker network create --internal $net
Assert-Success network
$proxy=$null
Push-Location $root
try {
 $proxy=docker run --rm --pull never -d --network $net --network-alias npm --mount "type=bind,src=$ws,dst=/ws,readonly" node:24-bookworm-slim sleep 360
 Assert-Success proxy
 $c=docker compose config --format json | ConvertFrom-Json
 if($c.name -ne $project -or $c.volumes -or $c.services.classwidget.ports -or $c.services.classwidget.image -ne $Image){throw 'unexpected compose project'}
 foreach($second in 'false','true'){
  if($second -eq 'true'){$env:CW_SETUP_TOKEN=''}
  if($upgrade){
   $expectedImage=if($second -eq 'false'){$previous}else{$Image}
   [IO.File]::WriteAllText("$root/docker-compose.yml",$yaml.Replace($Image,$expectedImage))
   $target=docker compose config --format json | ConvertFrom-Json
   if($target.name -ne $project -or $target.services.classwidget.image -ne $expectedImage){throw 'unexpected upgrade target'}
  }
  docker compose up -d --pull never --wait --wait-timeout 50
  Assert-Success startup
  $id=docker compose ps -q classwidget
  $mounts=docker inspect --format '{{json .Mounts}}' $id | ConvertFrom-Json
  if(($mounts|Where-Object Destination -eq '/app/data').Type -ne 'bind'){throw 'not a bind'}
  docker exec $id sh -ec 'test ! -e node_modules/pg && test ! -e dist/cli.js && test ! -e dist/main.js.map'
  Assert-Success 'runtime'
  $extension=''
  if(!$upgrade -or $second -eq 'true'){
   docker exec $id sh -ec 'test ! -e dist/tts.js && test ! -e /app/factory/tts && test ! -e /app/import-distill.sh && ! command -v ffmpeg'
   Assert-Success 'retired assets'
   $extension='await request("/api/v1/tts",404,{Cookie});await request("/api/v1/device/tts",404,{Cookie});'
  }
  ("const password='$pw',token='$init',second=$second;"+[Environment]::NewLine+$http+[Environment]::NewLine+$probe+[Environment]::NewLine+$auth+[Environment]::NewLine+$extension) | docker exec -i $proxy node --input-type=module -
  Assert-Success login
  ($http + [Environment]::NewLine + 'await request("/",403);await request("/api/v1/installation",403);') | docker run --rm --pull never -i --network $net node:24-bookworm-slim node --input-type=module -
  Assert-Success 'non-proxy access'
  docker compose down --timeout 10
  Assert-Success stop
 }
 if(!(Test-Path data/classwidget.db) -or @(Get-ChildItem data/backups/daily-*.db).Count -lt 1){throw 'backup not found'}
 'PASS: setup, login, bind, restart without token, daily backup and WSS upstream'
}catch{
 docker compose logs --tail 12 | Select-String -NotMatch 'token|PASSWORD|secret'
 throw
}finally{
 if($c.name -eq $project){docker compose down --timeout 5}
 Pop-Location
 if($proxy -match '^[0-9a-f]{64}$'){docker stop --timeout 1 $proxy}
 if($network -match '^[0-9a-f]{64}$'){docker network rm $network}
}
