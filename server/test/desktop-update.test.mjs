import {randomUUID,createHash} from "node:crypto";
import {mkdtemp,writeFile,rm,readFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import {startCampus} from "../dist/main.js";
import {stage} from "../../scripts/stage-desktop-update.mjs";

test("anonymous Windows installer delivery on isolated SQLite, no uploads, no other local files",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"cw-update-"));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  for (const key of Object.keys(process.env)) if(key.startsWith("CW_")) delete process.env[key];
  const token=randomUUID();
  Object.assign(process.env,{CW_DATA_DIR:dir,CW_ISOLATED_TEST:"1",CW_LISTEN:"127.0.0.1",CW_PORT:"0",
    CW_SETUP_TOKEN:token,CW_SCHOOL_ID:"test-update",CW_ORIGIN:"https://example.test"});
  const app=await startCampus();

  try {
    const prefix="http://127.0.0.1:"+app.server.address().port+"/api/v1/desktop-updates/windows-x64/";
    const get=async part=>fetch(prefix+part,{redirect:"error",signal:AbortSignal.timeout(5000)});
    assert.equal((await get("latest")).status,503);
    assert.equal(app.runtime.initialize({username:"teacher",token,password:randomUUID()}),201);
    assert.equal((await get("latest")).status,204);
    // Optionally verify the actual installer against the packaged HTTP route.
    if (process.env.CLASSWIDGET_TEST_INSTALLER) {
      const file=process.env.CLASSWIDGET_TEST_INSTALLER;
      const release=await stage(file,dir);
      assert.deepEqual(await (await get("latest")).json(),release);
      const download=await get(release.sha256+".exe");
      assert.equal(download.status,200);
      assert.ok(Buffer.from(await download.arrayBuffer()).equals(await readFile(file)));
      console.log("Verified installer over isolated HTTP",release.version,release.size,release.sha256);
    }
    const setup=join(dir,"ClassWidget-0.11.0-Setup.exe");
    const bytes=Buffer.alloc(4096);
    bytes.write("MZ");bytes.writeUInt32LE(64,60);bytes.write("PE",64);
    await writeFile(setup,bytes);
    const manifest=await stage(setup,dir);
    assert.deepEqual(await (await get("latest")).json(),{version:"0.11.0",size:4096,sha256:createHash("sha256").update(bytes).digest("hex")});
    const exe=await get(manifest.sha256+".exe");
    assert.equal(exe.status,200);
    assert.equal(exe.headers.get("cache-control"),"no-store");
    assert.deepEqual(Buffer.from(await exe.arrayBuffer()),bytes);
    for (const path of ["classwidget.db","manifest.json","a".repeat(64)+".exe","latest?x=1","%2e%2e%2fclasswidget.db"]){
      assert.equal((await get(path)).status,404);
    }
    assert.equal((await fetch(prefix+"latest",{method:"POST"})).status,405);
    const dest=join(dir,"updates","windows-x64");
    await writeFile(join(dest,"ClassWidget-0.11.0-Setup.exe"),"incomplete");
    assert.equal((await get("latest")).status,503);
    await writeFile(join(dest,"manifest.json"),JSON.stringify({...manifest,version:"../classwidget.db"}));
    assert.equal((await get("latest")).status,503);
    await assert.rejects(stage(join(dest,"manifest.json"),dir));
  } finally { await app.stop(); }
});
