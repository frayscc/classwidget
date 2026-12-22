[CmdletBinding()]
param([switch]$PushToLoopback, [string]$BashPath = "C:/Program Files/Git/bin/bash.exe")
$ErrorActionPreference='Stop'
Set-Location (Resolve-Path "$PSScriptRoot/..")
$env:DOCKER_CONTEXT='desktop-linux'
$run=[Guid]::NewGuid().ToString('N').Substring(0,8)
$env:COMPOSE_PROJECT_NAME="cw-phase10-test-$run"
$env:COMPOSE_FILE=(Resolve-Path 'deploy/compose.yaml').Path
$env:CW_SCHOOL_ID='isolated-test'
$env:CW_HOST='campus.test'
$env:CW_EDGE_BIND='127.0.0.1'
$env:CW_LAN_CIDRS='0.0.0.0/0 ::/0'
$env:CW_DB_NAME='classwidget'
$listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
$env:CW_HTTPS_PORT=[string]$listener.LocalEndpoint.Port
$listener.Stop()
$artifacts=(New-Item -ItemType Directory -Force ".local/$env:COMPOSE_PROJECT_NAME").FullName
$env:CW_DB_ADMIN_PASSWORD_PATH="$artifacts/db-admin"
$env:CW_APP_DB_PASSWORD_PATH="$artifacts/db-app"
$env:CW_TLS_CERT_PATH="$artifacts/cert.pem"
$env:CW_TLS_KEY_PATH="$artifacts/key.pem"
[IO.File]::WriteAllText($env:CW_DB_ADMIN_PASSWORD_PATH,[Guid]::NewGuid().ToString('N'))
[IO.File]::WriteAllText($env:CW_APP_DB_PASSWORD_PATH,[Guid]::NewGuid().ToString('N'))
$rsa=[Security.Cryptography.RSA]::Create(2048)
$certificate=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=campus.test',$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
$san=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
$san.AddDnsName('campus.test')
$certificate.CertificateExtensions.Add($san.Build())
$cert=$certificate.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5),[DateTimeOffset]::UtcNow.AddDays(1))
[IO.File]::WriteAllText($env:CW_TLS_CERT_PATH,$cert.ExportCertificatePem())
[IO.File]::WriteAllText($env:CW_TLS_KEY_PATH,$rsa.ExportPkcs8PrivateKeyPem())
$cert.Dispose()
$rsa.Dispose()
$loopbackRegistry='127.0.0.1:50123'
$registryContainer="$env:COMPOSE_PROJECT_NAME-registry"
$registryStarted=$false
function Check([string]$step) { if ($LASTEXITCODE -ne 0) { throw "$step failed with code $LASTEXITCODE" } }
function Probe {
@'
import https from "node:https";
import fs from "node:fs";
import assert from "node:assert/strict";
import {once} from "node:events";
import WebSocket from "./server/node_modules/ws/wrapper.mjs";
const options={host:"127.0.0.1",port:process.env.CW_HTTPS_PORT,servername:"campus.test",ca:fs.readFileSync(process.env.CW_TLS_CERT_PATH),
  headers:{Host:"campus.test",Origin:"https://campus.test"}};
async function req(path,method,body,headers={}) {
  return new Promise((resolve,reject)=>{
    const request=https.request({...options,path,method,headers:{...options.headers,...headers}},async r=>{
      try {const chunks=[];for await(const chunk of r) chunks.push(chunk);resolve([r,Buffer.concat(chunks).toString()]);}
      catch(error){reject(error);}
    });
    request.on("error",reject);
    request.end(body);
  });
}
const [res,body]=await req("/","GET");
assert.equal(res.statusCode,200,body);
assert.match(body,/<title>ClassWidget Studio/);
for(const [pattern, mime] of [[/src="(\/assets\/[\w.-]+\.js)"/,/javascript/],[/href="(\/assets\/[\w.-]+\.css)"/,/css/]]){
  const bundle=body.match(pattern);
  assert.ok(bundle,"Missing production Studio asset");
  const [asset,content]=await req(bundle[1],"GET");
  assert.equal(asset.statusCode,200);
  assert.match(asset.headers["content-type"],mime);
  assert.ok(content.length>0);
}
const [login,payload]=await req("/api/v1/auth/login","POST",JSON.stringify({
  schoolId:"isolated-test",username:"admin",password:"Isolated-Container-Password!"
}),{"Content-Type":"application/json"});
assert.equal(login.statusCode,200,payload);
assert.match(login.headers["set-cookie"][0],/; Secure/);
const [me,profile]=await req("/api/v1/me","GET",undefined,{Cookie:login.headers["set-cookie"][0].split(";")[0]});
assert.equal(me.statusCode,200,profile);
assert.equal(JSON.parse(profile).schoolId,"isolated-test");
const {probeTimetable} = await import("./deploy/probe-timetable.mjs");
const marker = process.env.CW_TLS_CERT_PATH + ".fixture";
const existing = fs.existsSync(marker) ? fs.readFileSync(marker,"utf8") : null;
const classId = await probeTimetable(req,login.headers["set-cookie"][0].split(";")[0],JSON.parse(profile),existing);
if (!existing) fs.writeFileSync(marker,classId,{flag:"wx"});
console.log(existing ? "Verified restored calendar, timetable, snapshot, countdowns and manual announcement confirmations" : "Published calendar, timetable, snapshot, countdowns and manual announcement confirmations through HTTPS");
const socket=new WebSocket("wss://127.0.0.1:"+options.port+"/api/v1/events","classwidget.v1",{
  servername:options.servername,ca:options.ca,headers:{...options.headers,Cookie:login.headers["set-cookie"][0].split(";")[0]}
});
await once(socket,"open",{signal:AbortSignal.timeout(8000)});
const subscribed=once(socket,"message",{signal:AbortSignal.timeout(8000)});
socket.send(JSON.stringify({type:"subscribe",classIds:[]}));
assert.deepEqual(JSON.parse((await subscribed)[0]),{type:"subscribed",classIds:[]});
socket.close();
console.log("Verified TLS, Studio JS and CSS, secure login, /me and WSS");
'@ | node --input-type=module -
Check 'TLS probe'
}
try {
    if ($PushToLoopback) {
        # The registry binds only the Docker engine VM's loopback via its host network.
        $registryPort=Get-Random -Minimum 44000 -Maximum 55000
        $loopbackRegistry="127.0.0.1:$registryPort"
        docker run -d --rm --name $registryContainer --network host -e "REGISTRY_HTTP_ADDR=$loopbackRegistry" registry:2 | Out-Null
        Check 'Local registry start'
        $registryStarted=$true
        docker run --rm --network host node:24-bookworm-slim node -e "fetch('http://$loopbackRegistry/v2/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
        Check 'Loopback registry readiness'
    }
    $env:SERVER_IMAGE="$loopbackRegistry/classwidget-server:$run"
    $env:STUDIO_IMAGE="$loopbackRegistry/classwidget-studio:$run"
    .\docker\build-and-push-lan.ps1 -Registry $loopbackRegistry -Tag $run -NoPush:(-not $PushToLoopback) -RegistryHttp:$PushToLoopback -OutputDirectory "$artifacts/images" | Out-Host
    if ($PushToLoopback) {
        foreach ($image in @('classwidget-server','classwidget-studio')) {
            $metadata=Get-Content "$artifacts/images/$image-$run.json" -Raw | ConvertFrom-Json
            $manifestProbe=@'
const [registry,image,tag,digest]=process.argv.slice(1);
const base="http://"+registry+"/v2/"+image;
const res=await fetch(base+"/manifests/"+tag,{headers:{Accept:"application/vnd.oci.image.manifest.v1+json"}});
if (!res.ok || res.headers.get("docker-content-digest")!==digest) throw Error("Registry manifest digest mismatch");
const manifest=await res.json();
for (const layer of [manifest.config,...manifest.layers]) {
  const probe=await fetch(base+"/blobs/"+layer.digest,{method:"HEAD"});
  if (!probe.ok || Number(probe.headers.get("content-length"))!==layer.size) throw Error("Registry blob missing");
}
console.log("Registry manifest and blobs verified for "+image);
'@
            docker run --rm --network host node:24-bookworm-slim node --input-type=module -e $manifestProbe $loopbackRegistry $image $run $metadata.digest
            Check 'Registry manifest and blob availability'
        }
        # Use the same two builds already loaded into the local engine for Compose.
        .\docker\build-and-push-lan.ps1 -Registry $loopbackRegistry -Tag $run -NoPush -OutputDirectory "$artifacts/local-images" | Out-Host
        foreach ($image in @('classwidget-server','classwidget-studio')) {
            $published = Get-Content -LiteralPath "$artifacts/images/$image-$run.json" -Raw | ConvertFrom-Json
            $local = Get-Content -LiteralPath "$artifacts/local-images/$image-$run.json" -Raw | ConvertFrom-Json
            if (!$published.sourceCommit -or $published.sourceCommit -ne $local.sourceCommit) {
                throw "Source changed between the registry and Compose builds for $image. Rerun from one revision."
            }
        }
    }
    docker compose config --quiet
    Check 'Compose configuration'
    docker compose up -d --wait --pull never db
    Check 'PostgreSQL'
    docker compose --profile tools run --rm --no-deps -T --pull never admin
    Check 'Migration'
    'Isolated-Container-Password!' | docker compose --profile tools run --rm --no-deps -T --pull never -e CW_SCHOOL_NAME='Isolated Campus' -e CW_BOOTSTRAP_USER=admin admin node dist/cli.js bootstrap
    Check 'Bootstrap'
    docker compose up -d --wait --pull never server caddy
    Check 'Compose services'
    docker compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
    Check 'Caddy syntax'
    Probe
    $bash=(Resolve-Path -LiteralPath $BashPath).Path
    $backupDirectory="$($artifacts.Replace('\','/'))/backups"
    & $bash './deploy/backup.sh' classwidget $backupDirectory
    Check 'Backup'
    $archive=Get-ChildItem -LiteralPath "$artifacts/backups" -Filter '*.dump' | Select-Object -First 1
    & $bash './deploy/restore-new.sh' $archive.FullName.Replace('\','/') classwidget_restore_isolated
    Check 'Restore'
    docker compose stop caddy server
    Check 'Stop before restore switch'
    $env:CW_DB_NAME='classwidget_restore_isolated'
    docker compose up -d --no-deps --wait --pull never server caddy
    Check 'Restored services'
    Probe
    if ($PushToLoopback) {
        $env:CW_BACKUP_DIR="$backupDirectory/upgrade"
        $env:CW_UPGRADE_USE_LOCAL_IMAGES='1'
        & $bash './deploy/upgrade.sh' classwidget_restore_isolated
        Check 'Upgrade from loopback registry'
        Probe
    }
    Write-Host "Isolated Compose, Windows image build, Caddy and restore passed ($env:COMPOSE_PROJECT_NAME)"
} finally {
    if ($env:COMPOSE_PROJECT_NAME -match '^cw-phase10-test-[a-f0-9]{8}$') {
        docker compose down --volumes --remove-orphans
    }
    if ($registryStarted) { docker stop $registryContainer | Out-Null }
}
