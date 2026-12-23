// Real HTTP/WebSocket traffic against a fresh SQLite directory, no external services.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {DatabaseSync} from "node:sqlite";
import WebSocket from "ws";
import {digest} from "../../contracts/phase10/campus.mjs";
import {startCampus} from "../dist/main.js";

const fixture=async name=>JSON.parse(await readFile(new URL(
  "../../contracts/phase10/fixtures/"+name+".json",import.meta.url),"utf8"));
const seed=await fixture("campus");
const examples=await fixture("examples");
const example=schema=>structuredClone(examples.find(row=>row.schema===schema).value);
const {students,terms}=seed.classes[0];
const day=seed.clock.slice(0,10);
const schoolId="single.test_17",schoolName="虚构单校",origin="https://classwidget.test";
const op=(fields={})=>({...fields,operationId:randomUUID()});

async function campus(t) {
  const dir=await mkdtemp(join(tmpdir(),"cw-phase17-"));
  const token=randomUUID();
  const previous=Object.fromEntries(Object.entries(process.env).filter(([k])=>k.startsWith("CW_")));
  for (const key in previous) delete process.env[key];
  Object.assign(process.env,{CW_DATA_DIR:dir,CW_ISOLATED_TEST:"1",CW_LISTEN:"127.0.0.1",CW_PORT:"0",
    CW_SETUP_TOKEN:token,CW_SCHOOL_ID:schoolId,CW_SCHOOL_NAME:schoolName,CW_ORIGIN:origin});
  let app,base;
  let now=Date.parse(seed.clock);
  const sockets=new Set();
  async function stop() {
    for (const ws of sockets) ws.terminate();
    sockets.clear();
    await app?.stop();
    app=undefined;
  }
  t.after(async()=>{
    try {await stop();} finally {
      for (const key in process.env) if (key.startsWith("CW_")) delete process.env[key];
      Object.assign(process.env,previous);
      await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150});
    }
  });
  async function launch() {
    app=await startCampus();
    app.runtime.clock=()=>now;
    assert.equal(app.server.address().address,"127.0.0.1");
    base="http://127.0.0.1:"+app.server.address().port+"/api/v1";
  }
  async function request(method,path,headers={},body,expected=200) {
    const response=await fetch(base+path,{method,redirect:"error",signal:AbortSignal.timeout(30_000),
      headers:{Origin:origin,...headers,...body?{"Content-Type":"application/json"}:{}},
      body:body&&JSON.stringify(body)});
    const data=response.status===204?null:await response.json();
    // No response bodies, setup codes, bearer tokens or cookies in failure output.
    assert([expected].flat().includes(response.status),
      method+" "+path+" expected "+expected+" got "+response.status+" ("+(data?.code??"")+")");
    return {status:response.status,data,headers:response.headers};
  }
  const get=async(path,headers,status)=>(await request("GET",path,headers,undefined,status)).data;
  const post=async(path,auth,body,status)=>(await request("POST",path,auth,body,status)).data;
  const put=async(path,auth,body,status)=>(await request("PUT",path,auth,body,status)).data;
  const password=randomUUID();
  async function login(username="admin") {
    const {data,headers}=await request("POST","/auth/login",{},{schoolId,username,password});
    const cookie=headers.get("set-cookie");
    assert(cookie?.includes("; Secure") && data.csrfToken);
    return {id:data.teacherId,auth:{Cookie:cookie.split(";")[0],"X-CSRF-Token":data.csrfToken}};
  }
  async function socket(headers) {
    const ws=new WebSocket(base.replace("http:","ws:")+"/events","classwidget.v1",{headers});
    sockets.add(ws);
    await once(ws,"open",{signal:AbortSignal.timeout(8000)});
    return ws;
  }
  await launch();
  return {request,get,post,put,login,socket,password,token,dbPath:join(dir,"classwidget.db"),
    sweep:()=>app.runtime.settleDuties(),advance:ms=>{now+=ms;},
    nextDay(){now+=86_400_000;},async restart(){await stop(); await launch();}};
}

async function message(ws,type,filter=()=>true) {
  const signal=AbortSignal.timeout(10_000);
  while (true) {
    const [raw]=await once(ws,"message",{signal});
    const value=JSON.parse(raw);
    if (value.type===type && filter(value)) return value;
  }
}

test("single school: first-run origin, setup token, one winning admin and restart",async t=>{
  const {get,post,request,token,password,login,restart}=await campus(t);
  const setup={token,username:"admin",password};
  const read=()=>get("/installation");
  assert.deepEqual(await read(),{schoolId,schoolName,initialized:false});
  await get("/me",{},503);
  await post("/installation",{},{...setup,password:token},422);
  await post("/installation",{Origin:"https://other.test"},setup,403);
  await post("/installation",{},{...setup,token:randomUUID()},403);
  assert.equal((await read()).initialized,false);
  const attempts=await Promise.all([0,1].map(()=>request("POST","/installation",{},setup,[201,409])));
  assert.deepEqual(attempts.map(r=>r.status).sort(),[201,409]);
  assert.deepEqual(await read(),{schoolId,schoolName,initialized:true});
  delete process.env.CW_SETUP_TOKEN;
  await restart();
  assert.deepEqual(await read(),{schoolId,schoolName,initialized:true});
  await post("/installation",{},setup,409);
  process.env.CW_SETUP_TOKEN=randomUUID();
  await restart();
  await post("/installation",{},{...setup,token:process.env.CW_SETUP_TOKEN},409);
  await post("/auth/login",{},{username:"admin",password,schoolId:"wrong-school"},401);
  const admin=await login();
  const {teachers}=await get("/admin/teachers",admin.auth);
  assert.equal(teachers.length,1);
  assert.equal(teachers[0].teacherId,admin.id);
  assert.equal(teachers[0].schoolAdmin,true);
});

test("SQLite: classroom publication, device subscriptions, roles, cross-module history and durable replay",
  {timeout:120_000},async t=>{
  const {request,get,post,put,token,password,login,socket,nextDay,restart,dbPath}=await campus(t);
  await post("/installation",{},{token,password,username:"admin"},201);
  const admin=await login();
  let auth=admin.auth;
  async function room(name) {
    const {classId}=await post("/admin/classes",auth,op({name}),201);
    const path="/classes/"+classId;
    await get(path+"/roster",auth,403);
    await put("/admin"+path+"/members/"+admin.id,auth,op({role:"homeroom"}));
    await put(path+"/roster",auth,op({rosterRevision:0,students}));
    await put(path+"/calendar",auth,op({calendarRevision:0,terms}));
    return {classId,path};
  }
  const a=await room("测试甲班"),b=await room("测试乙班");
  const C=a.path,B=b.path;
  const invite=await post("/admin/teachers",auth,op({username:"viewer",name:"任课教师"}),201);
  await put("/admin"+C+"/members/"+invite.teacherId,auth,op({role:"subject"}));
  await post("/auth/activate",{},{schoolId,username:"viewer",activationCode:invite.activationCode,password});
  const viewer=(await login("viewer")).auth;
  await get(C+"/roster",viewer);
  await get(B+"/roster",viewer,403);
  await get(C+"/export",viewer,403);
  await put(C+"/roster",viewer,op({rosterRevision:1,students}),403);
  await post("/admin/classes",{Cookie:auth.Cookie},op({name:"无 CSRF"}),403);

  async function bind({classId,path}) {
    const deviceName="测试教室",initiatorSecret=randomUUID();
    const pairing=await post("/device/pairings",{},op({deviceName,initiatorSecret}),201);
    await post(path+"/pairings/approve",auth,op({code:pairing.code,expectedDeviceName:deviceName}));
    const result=await post("/device/pairings/exchange",{},op({pairingId:pairing.pairingId,initiatorSecret}));
    assert.equal(result.classId,classId);
    return {auth:{Authorization:"Bearer "+result.deviceToken},deviceId:result.deviceId,
      guard:{bindingId:result.bindingId,generation:result.generation}};
  }
  const device=await bind(a),peer=await bind(b);
  const projection=target=>get("/device/display?calendar=1&timetable=1&countdowns=1&announcements=1&attendance=1",target.auth);
  const ws=await socket(device.auth);
  const subscribed=message(ws,"subscribed");
  ws.send(JSON.stringify({type:"subscribe"}));
  assert.equal((await subscribed).bindingId,device.guard.bindingId);
  const readDuty=async()=> (await get(C+"/duty/days?from="+day+"&to="+day,auth)).days[0];
  const plan=structuredClone(seed.plans.weekly);
  plan.groups[2].leadership={policy:"least"};
  const guard={rosterRevision:1,calendarRevision:1,planRevision:0};
  const publish=()=>request("PUT",C+"/duty/plan",auth,op({plan,effectiveFrom:day,guard}),[200,409]);
  const revision=(await projection(device)).displayRevision;
  const sent=message(ws,"display.changed",m=>m.displayRevision>revision);
  const outcomes=await Promise.all([publish(),publish()]);
  assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,409]);
  const published=outcomes.find(r=>r.status===200).data;
  assert.equal((await sent).displayRevision,published.revisions.displayRevision);
  const duty=await readDuty();
  const performed=await post(C+"/duty/actions",auth,op({type:"confirm",date:day,groupId:duty.group.groupId,
    actualStudentId:duty.actualStudentId,guard:duty.guard}));
  nextDay();
  auth=(await login()).auth;
  // Each class advances its display revision on the first read of a new day.
  const peerBefore=await projection(peer);
  const sealed=await readDuty();
  assert(sealed.sealed);
  const correction=op({date:day,type:"undoService",guard:sealed.guard,eventId:performed.eventId,reason:"测试更正"});
  const corrected=await post(C+"/duty/corrections",auth,correction);
  const displayRevision=(await projection(device)).displayRevision;
  assert.deepEqual(await post(C+"/duty/corrections",auth,correction),corrected);
  assert.equal((await projection(device)).displayRevision,displayRevision);
  assert.equal((await get(C+"/duty/records?termId=term-a",auth)).items.length,2);

  // Calendar publication is separate from adoption. Only A adopts the holiday.
  const readOnly=(await login("viewer")).auth;
  const tableBody=example("TimetableWrite");
  const table=await put(C+"/timetable",auth,tableBody);
  const countdowns=await put(C+"/countdowns",auth,example("CountdownsWrite"));
  const beforeCalendar=await projection(device);
  assert.deepEqual(beforeCalendar.timetable.data,tableBody.data);
  assert.deepEqual(beforeCalendar.countdowns.events,countdowns.events.filter(e=>e.enabled));
  const template=example("SchoolCalendarWrite");
  await put("/admin/calendar",readOnly,template,403);
  const calendar=await put("/admin/calendar",auth,template);
  assert.deepEqual(await projection(device),beforeCalendar);
  const preview=await get(C+"/calendar",auth);
  await put(C+"/calendar",auth,op({adoptSchoolRevision:calendar.schoolCalendarRevision,
    calendarRevision:preview.calendarRevision,terms:preview.schoolPreview.terms,notes:preview.schoolPreview.notes}));
  const combined=await projection(device);
  assert.deepEqual(combined.timetable.data.exceptions.at(-1),{date:"2026-12-18",holiday:true});
  assert.equal((await get(B+"/calendar",auth)).appliedSchoolRevision,0);
  assert.equal((await projection(peer)).displayRevision,peerBefore.displayRevision);

  const notices=C+"/announcements";
  const notice=op({...example("AnnouncementWrite"),chime:true,startDate:"2026-12-17",endDate:"",additionalClassIds:[b.classId]});
  await post(notices,readOnly,notice,403);
  // Fail the history append after both classes' boards and queued events were written.
  // A retry with the same operation ID must then commit exactly once.
  const db=new DatabaseSync(dbPath);
  try {
    db.exec("CREATE TRIGGER reject_notice BEFORE INSERT ON announcement_history BEGIN SELECT RAISE(ABORT,'test'); END");
    await post(notices,auth,notice,503);
    db.exec("DROP TRIGGER reject_notice");
  } finally {db.close();}
  assert.equal((await get(notices,auth)).items.length,0);
  assert.equal((await get(B+"/announcements",auth)).items.length,0);
  assert.equal((await projection(device)).displayRevision,combined.displayRevision);
  assert.equal((await projection(peer)).displayRevision,peerBefore.displayRevision);
  const created=await post(notices,auth,notice);
  // Simulate a pre-upgrade notice and durable write response in the isolated database.
  const legacy=new DatabaseSync(dbPath);
  try {
    assert.equal(legacy.prepare("UPDATE announcements SET data=json_set(data,'$.items[0].speak',json('true')) WHERE class_id=?")
      .run(C.split("/").at(-1)).changes,1);
    assert.equal(legacy.prepare("UPDATE operation_result SET data=json_set(data,'$.result.items[0].speak',json('false')) WHERE json_extract(id,'$[2]')=? AND json_extract(data,'$.status')=200")
      .run(notice.operationId).changes,1);
  } finally {legacy.close();}
  assert.deepEqual((await get(notices,auth)).items,created.items);
  assert.deepEqual((await get(C+"/operations/"+notice.operationId,auth)).result,created);
  assert.deepEqual(await post(notices,auth,notice),created);
  const alert=await projection(device);
  assert.deepEqual((await get("/device/display?announcements=1&speech=1",device.auth)).announcements,alert.announcements);
  assert.equal(alert.announcements.items[0].speak,undefined);
  assert.equal(alert.announcements.items[0].chime,undefined);
  const enabled=await get("/device/display?announcements=1&chime=1",device.auth);
  assert.equal(enabled.announcements.items[0].chime,true);
  assert.equal(enabled.announcements.items[0].speak,undefined);
  assert.equal((await projection(peer)).announcements.items[0].title,notice.title);
  const {id,contentRevision}=alert.announcements.items[0];
  const confirm=op({id,contentRevision});
  await post("/device/announcements/confirm",peer.auth,confirm,404);
  await post("/device/applied",device.auth,op({...device.guard,status:"applied",
    displayRevision:alert.displayRevision,announcementRevision:1}));
  const confirmation=await post("/device/announcements/confirm",device.auth,confirm);
  assert.deepEqual((await get(notices,auth)).devices[0].confirmations,[confirmation]);
  assert.equal((await get(C+"/devices",auth)).devices[0].appliedRevision,alert.displayRevision);

  const attendance=C+"/attendance";
  const context=await get("/device/context",device.auth);
  assert.deepEqual(context.students.map(s=>[s.number,s.name]),students.map(s=>[s.number,s.name]));
  const stamp={date:context.today,rosterRevision:context.day.guard.rosterRevision};
  const activate=op({...stamp,type:"enable",attendanceRevision:0});
  await post(attendance,readOnly,activate,403);
  await post(attendance,auth,activate);
  const today=op({...stamp,...device.guard,attendanceRevision:1,period:"allDay",number:"01",status:"leave"});
  const receipt=await post("/device/attendance",device.auth,today);
  const leaveQuery="/duty/leave?date="+stamp.date+"&studentId="+students[0].studentId;
  const leave=await get(C+leaveQuery,auth);
  assert.deepEqual(leave.leavePeriods,["morning","afternoon"]);
  assert.deepEqual(await get("/device"+leaveQuery,device.auth),leave);
  const race=await Promise.all([
    request("POST",attendance,auth,op({...stamp,type:"save",attendanceRevision:2,
      morning:{marked:true,entries:[{studentId:students[0].studentId,status:"leave",note:"测试备注"}]}}),[200,409]),
    request("POST","/device/attendance",device.auth,op({...stamp,...device.guard,attendanceRevision:2,
      period:"morning",number:"02",status:"late"}),[200,409])
  ]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const state=await get(attendance,auth);
  assert.equal(state.attendanceRevision,3);
  const snapshot=await projection(device);
  assert.equal(snapshot.attendance.leaveRanking[0].count,1);
  assert.equal(snapshot.attendance.afternoon.presentCount,students.length-1);
  assert.equal((await projection(peer)).attendance,undefined);

  // An import preview must still require verification from the source device
  // after restart; a second device may not inspect it.
  const sourceVersion="fixture-1";
  const pkg={schemaVersion:1,students:[{sourceStudentId:"s",number:"050",name:"迁移新生"}]};
  const sourceDigest=digest({sourceVersion,package:pkg});
  const {importId}=await post("/device/imports/preview",peer.auth,op({sourceVersion,package:pkg,sourceDigest}),201);
  const importGuard=(await get(B+"/duty/plan",auth)).revisions;
  const staged=await post(B+"/imports/preview",auth,op({importId,guard:importGuard,
    categories:["roster"],mapping:[{sourceStudentId:"s",kind:"new"}]}));
  assert(staged.canCommit);

  await restart();
  auth=(await login()).auth;
  const source="/device/imports/"+importId;
  const commit=B+"/imports/"+importId+"/commit";
  const confirmImport=()=>op({sourceDigest,previewId:staged.previewId,guard:importGuard});
  await post(commit,auth,confirmImport(),409);
  await get(source+"/verification",device.auth,404);
  const {verificationId}=await get(source+"/verification",peer.auth);
  await post(source+"/verify",peer.auth,op({sourceVersion,sourceDigest,verificationId}));
  await post(commit,auth,confirmImport());
  const roster=await get(B+"/roster",auth);
  assert.equal(roster.students.length,students.length+1);
  assert(roster.students.some(s=>s.number==="050" && s.name==="迁移新生"));
  assert.deepEqual(await projection(device),snapshot);
  assert.deepEqual(await post("/device/attendance",device.auth,today),receipt);
  assert.deepEqual(await get(attendance,auth),state);
  assert.deepEqual(await post(notices,auth,notice),created);
  assert.equal((await get(B+"/announcements",auth)).items.length,1);
  assert.deepEqual(await post("/device/announcements/confirm",device.auth,confirm),confirmation);
  assert.deepEqual((await get(C+"/operations/"+tableBody.operationId,auth)).result,table);
  assert.equal((await get(C+"/duty/records?termId=term-a",auth)).items.length,2);
  assert.deepEqual(await get("/admin/calendar",auth),calendar);

  const reconnected=await socket(device.auth);
  const joined=message(reconnected,"subscribed");
  reconnected.send(JSON.stringify({type:"subscribe"}));
  await joined;
  const revoked=message(reconnected,"binding.revoked");
  await post(C+"/devices/"+device.deviceId+"/revoke",auth,op());
  assert.equal((await revoked).bindingId,device.guard.bindingId);
  await get("/device/context",device.auth,401);
  await restart();
  await get("/device/display",device.auth,401);
  assert.equal((await projection(peer)).classId,b.classId);
});

const rooms=process.env.CW_PHASE17_FULL_LOAD==="1"?60:12;
test("SQLite: simultaneous attendance writes in "+rooms+" classrooms accept one revision per class",
  {timeout:120_000},async t=>{
  const {get,post,put,request,token,password,login}=await campus(t);
  await post("/installation",{},{token,username:"admin",password},201);
  const {id,auth}=await login();
  const paths=await Promise.all(Array.from({length:rooms},async(_,index)=>{
    const room=await post("/admin/classes",auth,op({name:"并发测试班"+index}),201);
    const path="/classes/"+room.classId;
    await put("/admin"+path+"/members/"+id,auth,op({role:"homeroom"}));
    await put(path+"/roster",auth,op({rosterRevision:0,students}));
    await put(path+"/calendar",auth,op({calendarRevision:0,terms}));
    await post(path+"/attendance",auth,op({type:"enable",date:day,rosterRevision:1,attendanceRevision:0}));
    return path+"/attendance";
  }));
  const report=(scenario,values)=>{
    const sorted=values.toSorted((a,b)=>a-b);
    const pct=p=>Math.round(sorted[Math.ceil(p*sorted.length)-1]);
    t.diagnostic(JSON.stringify({scenario,rooms,studentsPerRoom:students.length,requests:sorted.length,
      committed:rooms,expectedConflicts:sorted.length-rooms,p50Ms:pct(0.5),p95Ms:pct(0.95)}));
  };
  const timings=[];
  // Limit each contention wave to 60 simultaneous HTTP requests. The
  // separate all-class wave below never shares a revision across clients.
  const contend=async(path,i)=>{
    const writes=await Promise.all(Array.from({length:5},async(_,j)=>{
      const studentId=students[(i*5+j)%students.length].studentId;
      const body=op({type:"save",date:day,rosterRevision:1,attendanceRevision:1,
        morning:{marked:true,entries:[{studentId,status:"late"}]}});
      const started=performance.now();
      const {status}=await request("POST",path,auth,body,[200,409]);
      timings.push(performance.now()-started);
      return {status,studentId};
    }));
    assert.deepEqual(writes.map(w=>w.status).sort(),[200,409,409,409,409]);
    const current=await get(path,auth);
    assert.equal(current.attendanceRevision,2);
    assert.equal(current.morning.entries[0].studentId,writes.find(w=>w.status===200).studentId);
  };
  for (let i=0;i<paths.length;i+=12) await Promise.all(paths.slice(i,i+12).map(contend));
  report("same revision, five attempts per class",timings);
  const independent=await Promise.all(paths.map(async path=>{
    const started=performance.now();
    const result=await post(path,auth,op({type:"save",date:day,rosterRevision:1,attendanceRevision:2,
      afternoon:{marked:true,entries:[]}}));
    assert.equal(result.attendanceRevision,3);
    assert.equal(result.morning.lateCount,1);
    assert.equal(result.afternoon.presentCount,students.length);
    return performance.now()-started;
  }));
  report("one successful write per class",independent);
});

test("SQLite: background duty cutoff works with no connected devices or sessions and survives restart",async t=>{
  const {get,post,put,token,password,login,restart,sweep,advance,dbPath}=await campus(t);
  await post("/installation",{},{token,username:"admin",password},201);
  const {id,auth}=await login();
  const room=await post("/admin/classes",auth,op({name:"离线班级"}),201);
  const path="/classes/"+room.classId;
  await put("/admin"+path+"/members/"+id,auth,op({role:"homeroom"}));
  await put(path+"/roster",auth,op({rosterRevision:0,students}));
  await put(path+"/calendar",auth,op({calendarRevision:0,terms}));
  await put(path+"/duty/plan",auth,op({plan:seed.plans.weekly,effectiveFrom:day,
    guard:{rosterRevision:1,calendarRevision:1,planRevision:0}}));
  advance(8*3600_000-1);
  await sweep();
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try {
    const read=()=>db.prepare("SELECT data FROM duty_event").all();
    assert.equal(read().length,0);
    advance(1);
    await Promise.all([sweep(),sweep()]);
    const confirmed=read();
    assert.equal(confirmed.length,1);
    assert.equal(JSON.parse(confirmed[0].data).actor.kind,"system");
  } finally {db.close();}
  await restart();
  await sweep();
  const events=(await get(path+"/duty/records?termId=term-a",(await login()).auth)).items;
  assert.equal(events.length,1);
  assert.equal(events[0].date,day);
  assert.equal(events[0].actor.kind,"system");
});

test("SQLite: penalty retains the previous captain across a restart and the 18:00 cutoff never adds credit",async t=>{
  const {get,post,put,token,password,login,restart,sweep,advance,nextDay}=await campus(t);
  await post("/installation",{},{token,username:"admin",password},201);
  const admin=await login();
  let auth=admin.auth;
  const room=await post("/admin/classes",auth,op({name:"罚值测试班"}),201);
  const path="/classes/"+room.classId;
  await put("/admin"+path+"/members/"+admin.id,auth,op({role:"homeroom"}));
  await put(path+"/roster",auth,op({rosterRevision:0,students}));
  await put(path+"/calendar",auth,op({calendarRevision:0,terms}));
  await put(path+"/duty/plan",auth,op({plan:seed.plans.weekly,effectiveFrom:day,
    guard:{rosterRevision:1,calendarRevision:1,planRevision:0}}));
  const days=async()=> (await get(path+"/duty/days?from="+day+"&to=2026-12-18",auth)).days;
  const plan=()=>get(path+"/duty/plan",auth);
  const [today,target,next]=await days();
  const penalty={sourceDate:day,leaderId:today.actualStudentId};
  const action=op({type:"override",date:target.date,guard:target.guard,
    target:{kind:"group",groupId:today.group.groupId,penalty}});
  const result=await post(path+"/duty/actions",auth,action);
  await restart();
  auth=(await login()).auth;
  assert.deepEqual(await post(path+"/duty/actions",auth,action),result);
  assert.deepEqual((await plan()).penalties,[{date:target.date,group:today.group,penalty}]);
  nextDay();
  auth=(await login()).auth;
  const [original,replacement,after]=await days();
  assert.deepEqual(original.service.group,today.group);
  assert.deepEqual(replacement.penalty,penalty);
  assert.equal(replacement.actualStudentId,today.actualStudentId);
  assert.deepEqual(after.group,next.group);
  const before=await plan();
  assert.equal(before.counts.find(s=>s.studentId===penalty.leaderId).count,1);
  advance(8*3600_000);
  await sweep();
  await restart();
  auth=(await login()).auth;
  assert.deepEqual((await plan()).counts,before.counts);
  const confirmed=(await days())[1].service;
  assert.equal(confirmed.automatic,true);
  assert.deepEqual(confirmed.penalty,penalty);
  assert.equal(confirmed.actual.studentId,penalty.leaderId);
  assert.equal((await get(path+"/duty/records?termId=term-a",auth)).items.filter(
    r=>r.type==="confirm" && r.fact.penalty).length,1);
});
