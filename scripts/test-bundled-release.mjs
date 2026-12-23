// Pipe into node inside the throwaway CI container only.
import assert from "node:assert/strict";
import {request} from "node:http";
import {createHash, randomUUID} from "node:crypto";
import {mkdir, readFile, writeFile} from "node:fs/promises";

const env=process.env;
assert.equal(env.CW_SCHOOL_ID,"ci-release");
assert.equal(env.CW_PROXY,"127.0.0.1");
assert.equal(env.CW_ORIGIN,"https://studio.example.invalid");
assert.equal(env.CW_RELEASES_DIR,"/app/releases");
assert.match(env.EXPECTED_SHA256,/^[a-f0-9]{64}$/);
const api="/api/v1/desktop-updates/windows-x64/";
function fetchLocal(path, status, input) {
  return new Promise((resolve,reject)=>{
    const req=request({hostname:"127.0.0.1",port:8080,path,method:input?"POST":"GET",
      headers:{host:new URL(env.CW_ORIGIN).host,origin:env.CW_ORIGIN,"x-forwarded-proto":"https",
        "content-type":"application/json"},signal:AbortSignal.timeout(20000)},res=>{
      const chunks=[];
      res.on("data",chunk=>chunks.push(chunk));
      res.on("error",reject);
      res.on("end",()=>{
        if (res.statusCode!==status) reject(new Error(path+" returned "+res.statusCode));
        else resolve(Buffer.concat(chunks));
      });
    });
    req.on("error",reject);
    req.end(input && JSON.stringify(input));
  });
}
await fetchLocal(api+"latest",503);
await fetchLocal("/api/v1/installation",201,{username:"ci",token:env.CW_SETUP_TOKEN,password:randomUUID()});
const legacy="/app/data/updates/windows-x64";
await mkdir(legacy,{recursive:true});
await writeFile(legacy+"/manifest.json","legacy fixture",{flag:"wx"});
const [tree]=JSON.parse(await fetchLocal("/api/v1/scenes",200)).scenes;
assert.equal(tree.id,"christmas");
assert.equal(createHash("sha256").update(await fetchLocal("/api/v1/scenes/christmas",200)).digest("hex"),tree.sha256);
const manifest=JSON.parse(await fetchLocal(api+"latest",200));
assert.equal(manifest.version,env.EXPECTED_VERSION);
assert.equal(manifest.sha256,env.EXPECTED_SHA256);
const installer=await fetchLocal(api+manifest.sha256+".exe",200);
assert.equal(installer.length,manifest.size);
assert.equal(createHash("sha256").update(installer).digest("hex"),env.EXPECTED_SHA256);
assert.equal(await readFile(legacy+"/manifest.json","utf8"),"legacy fixture");
console.log("Verified Windows download",manifest.version,installer.length,manifest.sha256);
