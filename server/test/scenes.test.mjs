import {randomUUID,createHash} from "node:crypto";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import {startCampus} from "../dist/main.js";
import {validateScene,sceneBytes} from "../../contracts/phase10/scene-model.mjs";

const mesh={shape:"mesh",center:[0,0,0],size:[1,2,1],color:"#bd5012",
  vertices:[[0,1,0],[-1,-1,0],[1,-1,0]],faces:[[0,1,2]]};
const model={version:1,name:"教室小景",effect:"sparkle",objects:[mesh]};

test("only bounded geometry, no executable or external content",()=>{
  assert.equal(validateScene(model),model);
  for (const item of [{url:"https://example.test"},{shape:"box"},{vertices:[]},{faces:[[0,1,3]]},
    {faces:[[0,1,1]]},{size:[1,0,1]},{yaw:361},{glow:1},{center:[0,null,0]},{color:"#ffa"},
    {shape:"script"},{faces:Array(4097).fill(mesh.faces[0])}]) {
    assert.throws(()=>validateScene({...model,objects:[{...mesh,...item}]}));
  }
  for (const fields of [{version:2},{texture:"file"},{effect:"javascript"},{objects:[]},
    {name:"\u202E"},{name:"a".repeat(41)},{objects:Array(513).fill(mesh)}]) {
    assert.throws(()=>validateScene({...model,...fields}));
  }
});

test("initialized school scenes are readable, admin writes protected, persistent and immutable",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"cw-scenes-"));
  for (const key of Object.keys(process.env)) if(key.startsWith("CW_")) delete process.env[key];
  const token=randomUUID(),password=randomUUID(),schoolId="test-scenes",origin="https://example.test";
  Object.assign(process.env,{CW_DATA_DIR:dir,CW_ISOLATED_TEST:"1",CW_LISTEN:"127.0.0.1",CW_PORT:"0",
    CW_SETUP_TOKEN:token,CW_SCHOOL_ID:schoolId,CW_ORIGIN:origin});
  let app=await startCampus();
  t.after(async()=>{
    await app.stop();
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  async function api(method,path,status=200,headers={},data) {
    const res=await fetch("http://127.0.0.1:"+app.server.address().port+"/api/v1/"+path,
      {method,headers:{Origin:origin,"Content-Type":"application/json",...headers},
        body:typeof data==="string"?data:JSON.stringify(data),signal:AbortSignal.timeout(5000)});
    assert.equal(res.status,status,method+" "+path+" returned "+res.status);
    return res;
  }
  async function login(username) {
    const res=await api("POST","auth/login",200,{},{schoolId,username,password});
    return {Cookie:res.headers.get("set-cookie").split(";")[0],"X-CSRF-Token":(await res.json()).csrfToken};
  }
  const list=async()=>(await (await api("GET","scenes")).json()).scenes;
  async function download({id,sha256,size}) {
    const bytes=Buffer.from(await (await api("GET","scenes/"+id)).arrayBuffer());
    assert.equal(createHash("sha256").update(bytes).digest("hex"),sha256);
    assert.equal(bytes.length,size);
    return bytes;
  }
  await api("GET","scenes",503);
  assert.equal(app.runtime.initialize({username:"admin",token,password}),201);
  const [builtin]=await list();
  assert.equal(builtin.id,"christmas");
  const actual=await download(builtin);
  assert.deepEqual(actual,await readFile(new URL("../../assets/scenes/christmas.json",import.meta.url)));
  assert.equal(validateScene(JSON.parse(actual)).name,builtin.name);
  const auth=await login("admin");
  const {activationCode}=await (await api("POST","admin/teachers",201,auth,
    {username:"viewer",name:"任课教师",operationId:randomUUID()})).json();
  await api("POST","auth/activate",200,{},{schoolId,username:"viewer",activationCode,password});
  const viewer=await login("viewer");
  await api("POST","scenes",401,{},model);
  await api("POST","scenes",403,viewer,model);
  await api("POST","scenes",403,{Cookie:auth.Cookie},model);
  await api("POST","scenes",403,{...auth,Origin:"https://other.test"},model);
  await api("POST","scenes",422,auth," ".repeat(sceneBytes+1));
  await api("POST","scenes",422,auth,"{");
  await api("POST","scenes",422,auth,{...model,url:"https://example.test"});
  await api("DELETE","scenes/christmas",409,auth);
  const entry=await (await api("POST","scenes",201,auth,model)).json();
  assert.match(entry.id,/^[0-9a-f]{64}$/);
  await api("POST","scenes",409,auth,model);
  await api("DELETE","scenes/"+entry.id,403,viewer);
  await app.stop();
  app=await startCampus();
  assert.deepEqual(await list(),[builtin,entry]);
  const bytes=await download(entry);
  assert.deepEqual(JSON.parse(bytes),model);
  assert.deepEqual(await readFile(join(dir,"scenes",entry.id+".json")),bytes);
  await api("DELETE","scenes/"+entry.id,204,await login("admin"));
  await api("GET","scenes/"+entry.id,404);
  assert.deepEqual(await list(),[builtin]);
});
