import assert from "node:assert/strict";
import {once} from "node:events";
import {readFileSync} from "node:fs";
import test from "node:test";
import WebSocket from "ws";
import {createMock,digest} from "./mock.mjs";
import {validateEvent} from "./validation.mjs";

const seed=JSON.parse(readFileSync(new URL("./fixtures/campus.json",import.meta.url)));
const CLASS="/classes/class-a";
const B="/classes/class-b";
const DAY="2026-12-16";
const CLOCK=Date.parse(seed.clock);
const PROOF="fictional-local-secret-for-contract-mock-pairing";
const {schoolId}=seed.school;
let serial=0;
const op=(value={})=>({operationId:"op-"+(++serial),...value});
async function mock(t,options={}) {
  let time=options.time ?? CLOCK;
  const instance=createMock({now:()=>time,snapshot:options.snapshot});
  // Windows can assign low ephemeral ports blocked by fetch (e.g. 6000).
  // Bind directly in the high range and never disturb an occupied listener.
  for (let retry=0;;retry++) {
    instance.server.listen(15001+Math.floor(Math.random()*30000),"127.0.0.1");
    try {
      await once(instance.server,"listening");
      break;
    } catch (error) {
      if (retry>=15 || !["EADDRINUSE","EACCES"].includes(error.code)) throw error;
    }
  }
  t.after(()=>instance.close());
  const origin="http://127.0.0.1:"+instance.server.address().port;
  async function call(method,path,expected,body,identity={}) {
    const headers={Origin:origin,...identity,...body?{"Content-Type":"application/json"}:{}};
    const res=await fetch(origin+"/api/v1"+path,{method,headers,...body?{body:JSON.stringify(body)}:{}});
    const json=res.status===204?null:await res.json();
    assert([expected].flat().includes(res.status),JSON.stringify({method,path,expected,actual:res.status,json}));
    return {json,res};
  }
  async function login(key,path="/auth/login") {
    const {username,password,activationCode}=seed.credentials[key];
    const body={schoolId,username,password,...path.endsWith("activate")?{activationCode}:{}};
    const {json,res}=await call("POST",path,200,body);
    return {Cookie:res.headers.get("set-cookie").split(";")[0],"X-CSRF-Token":json.csrfToken};
  }
  async function pair(teacher,path=CLASS,deviceName="虚构教室机",prior={}) {
    const {json:p}=await call("POST","/device/pairings",201,op({deviceName,initiatorSecret:PROOF}),prior);
    const {json:candidate}=await call("POST",path+"/pairings/lookup",200,{code:p.code},teacher);
    assert.equal(candidate.deviceName,deviceName);
    await call("POST",path+"/pairings/approve",200,op({code:p.code,expectedDeviceName:candidate.deviceName}),teacher);
    const {json:binding}=await call("POST","/device/pairings/exchange",200,op({pairingId:p.pairingId,initiatorSecret:PROOF}));
    const identity={Authorization:"Bearer "+binding.deviceToken};
    return {binding,identity};
  }
  async function socket(identity) {
    const ws=new WebSocket(origin.replace("http:","ws:")+"/api/v1/events","classwidget.v1",{
      headers:identity,origin
    });
    await once(ws,"open");
    const message=async ()=>JSON.parse((await once(ws,"message"))[0]);
    return {ws,message};
  }
  return {call,login,pair,socket,advance:ms=>{time+=ms;}, stamp:()=>new Date(time).toISOString(),
    restart:async()=>{
      const snapshot=instance.checkpoint();
      await instance.close();
      return mock(t,{snapshot,time});
    }};
}
async function published(fixture,teacher,path=CLASS,plan=seed.plans.weekly,extra={}) {
  const {call}=fixture;
  const {json:current}=await call("GET",path+"/duty/plan",200,undefined,teacher);
  const {rosterRevision,calendarRevision,planRevision}=current.revisions;
  const guard={rosterRevision,calendarRevision,planRevision};
  const body=op({guard,plan,effectiveFrom:DAY,...extra});
  const {json:result}=await call("PUT",path+"/duty/plan",200,body,teacher);
  return {result,body};
}

test("activation, school operations, explicit class assignments and direct permission denial",async t=>{
  const {call,login,socket}=await mock(t);
  const admin=await login("schoolAdmin");
  const viewer=await login("crossClass");
  const {json:created}=await call("POST","/admin/teachers",201,op({username:"new-teacher",name:"虚构新教师"}),admin);
  const password="Demo-New-Teacher-101A";
  await call("POST","/auth/login",401,{schoolId,username:"new-teacher",password});
  const {json:activated,res}=await call("POST","/auth/activate",200,{schoolId,username:"new-teacher",password,activationCode:created.activationCode});
  assert.deepEqual(activated.classes,[]);
  const newTeacher={Cookie:res.headers.get("set-cookie").split(";")[0],"X-CSRF-Token":activated.csrfToken};
  const {json:newClass}=await call("POST","/admin/classes",201,op({name:"虚构第三班"}),admin);
  const path="/classes/"+newClass.classId;
  await call("GET",path+"/roster",403,undefined,admin);
  const grantPath="/admin/classes/"+newClass.classId+"/members/"+created.teacherId;
  await call("PUT",grantPath,200,op({role:"homeroom"}),admin);
  const {json:roster}=await call("GET",path+"/roster",200,undefined,newTeacher);
  assert.deepEqual(roster.students,[]);
  const {ws,message}=await socket(newTeacher);
  ws.send(JSON.stringify({type:"subscribe",classIds:[newClass.classId]}));
  assert.equal((await message()).type,"subscribed");
  ws.send(JSON.stringify({type:"subscribe",classIds:["class-b"]}));
  assert.deepEqual(await message(),{type:"subscription.error",code:"FORBIDDEN"});
  const revoked=message();
  await call("DELETE",grantPath,200,op(),admin);
  assert.equal((await revoked).type,"class.accessRevoked");
  await call("GET",path+"/roster",403,undefined,newTeacher);
  for (const [method,resource] of [["PUT","/duty/plan"],["GET","/export"],["POST","/pairings/approve"],["GET","/devices"]]) {
    await call(method,CLASS+resource,403,undefined,viewer);
  }
  const {json:read}=await call("GET",CLASS+"/roster",200,undefined,viewer);
  assert.deepEqual(read.students.filter(row=>row.name==="李明").map(row=>row.number),["01","07"]);
  await call("POST","/admin/teachers/"+created.teacherId+"/disable",200,op(),admin);
  await call("GET","/me",401,undefined,newTeacher);
});

test("publish, WS scoped to device, monotone receipts and stale plan drafts",async t=>{
  const f=await mock(t);
  const {call,login,pair,socket}=f;
  const teacher=await login("homeroom");
  const teacherB=await login("crossClass");
  const {binding,identity}=await pair(teacher);
  const peer=await pair(teacherB,B,"虚构二班教室机");
  const {json:empty}=await call("GET","/device/display",200,undefined,identity);
  assert.equal(empty.days[0].state,"unpublished");
  assert.equal(empty.days.length,15);
  const {ws,message}=await socket(identity);
  ws.send(JSON.stringify({type:"subscribe"}));
  assert(validateEvent("subscribed")(await message()));
  const announced=message();
  const {result,body}=await published(f,teacher);
  const event=await announced;
  assert(validateEvent("displayChanged")(event));
  assert.equal(event.bindingId,binding.bindingId);
  const {json:display}=await call("GET","/device/display",200,undefined,identity);
  assert.equal(display.displayRevision,result.revisions.displayRevision);
  assert.equal(display.days[0].groupName,"第3组");
  assert(!JSON.stringify(display).includes("studentId"));
  assert(display.days[0].members.every(person=>!("number" in person)));
  const {json:other}=await call("GET","/device/display",200,undefined,peer.identity);
  assert.equal(other.displayRevision,0);
  assert.equal(other.days[0].state,"unpublished");
  const receipt={bindingId:binding.bindingId,generation:binding.generation,displayRevision:display.displayRevision};
  await call("POST","/device/applied",200,op({...receipt,status:"failed",errorCode:"RENDER_FAILED"}),identity);
  const failed=await call("GET",CLASS+"/devices",200,undefined,teacher);
  assert.equal(failed.json.devices[0].failure.errorCode,"RENDER_FAILED");
  await call("POST","/device/applied",200,op({...receipt,status:"applied"}),identity);
  await call("POST","/device/applied",200,op({...receipt,displayRevision:0,status:"applied"}),identity);
  await call("POST","/device/applied",200,op({...receipt,displayRevision:0,status:"failed",errorCode:"CACHE_WRITE_FAILED"}),identity);
  const {json:devices}=await call("GET",CLASS+"/devices",200,undefined,teacher);
  assert.equal(devices.devices[0].appliedRevision,1);
  assert.equal(devices.devices[0].failure,null);
  const {json:conflict}=await call("PUT",CLASS+"/duty/plan",409,op({...body,operationId:"other-session-draft"}),await login("homeroom"));
  assert.equal(conflict.code,"REVISION_CONFLICT");
  const {json:retry}=await call("PUT",CLASS+"/duty/plan",200,body,teacher);
  assert.deepEqual(retry,result);
  const mismatch=await call("PUT",CLASS+"/duty/plan",409,{...body,effectiveFrom:"2026-12-17"},teacher);
  assert.equal(mismatch.json.code,"OPERATION_ID_REUSED");
  const {json:lookup}=await call("GET",CLASS+"/operations/"+body.operationId,200,undefined,teacher);
  assert.equal(lookup.state,"completed");
  assert.deepEqual(lookup.result,result);
  await call("GET",CLASS+"/operations/"+body.operationId,404,undefined,teacherB);
});

test("pairing expiry, initiator proof, rebind and older credentials revoked",async t=>{
  const f=await mock(t);
  const {call,login,pair,advance}=f;
  const teacher=await login("homeroom");
  const teacherB=await login("crossClass");
  const name="过期配对虚构设备";
  const {json:p}=await call("POST","/device/pairings",201,op({deviceName:name,initiatorSecret:PROOF}));
  await call("POST","/device/pairings/exchange",404,op({pairingId:p.pairingId,initiatorSecret:"this-is-a-different-fictional-secret"}));
  await call("POST","/device/pairings/exchange",409,op({pairingId:p.pairingId,initiatorSecret:PROOF}));
  advance(300_001);
  const {json:expired}=await call("POST",CLASS+"/pairings/approve",410,op({code:p.code,expectedDeviceName:name}),teacher);
  assert.equal(expired.code,"PAIRING_EXPIRED");
  const temporary=await login("homeroom");
  const {json:pending}=await call("POST","/device/pairings",201,op({deviceName:name,initiatorSecret:PROOF}));
  const approve=()=>call("POST",CLASS+"/pairings/approve",200,op({code:pending.code,expectedDeviceName:name}),teacher);
  await call("POST",CLASS+"/pairings/approve",200,op({code:pending.code,expectedDeviceName:name}),temporary);
  await call("POST","/auth/logout",204,undefined,temporary);
  const exchange=()=>op({pairingId:pending.pairingId,initiatorSecret:PROOF});
  await call("POST","/device/pairings/exchange",409,exchange());
  await approve();
  await call("POST","/device/pairings/exchange",200,exchange());
  await call("POST","/device/pairings/exchange",409,exchange());
  const first=await pair(teacher);
  const next=await pair(teacherB,B,"重绑虚构设备",first.identity);
  assert.equal(next.binding.deviceId,first.binding.deviceId);
  assert.equal(next.binding.generation,first.binding.generation+1);
  assert.notEqual(next.binding.bindingId,first.binding.bindingId);
  await call("GET","/device/display",401,undefined,first.identity);
  await call("POST","/device/applied",409,op({bindingId:first.binding.bindingId,generation:1,displayRevision:0,status:"applied"}),next.identity);
  await call("POST",B+"/devices/"+next.binding.deviceId+"/revoke",200,op(),teacherB);
  await call("GET","/device/display",401,undefined,next.identity);
});

test("leave states, cancellation, changed-context ticket, cross-channel uniqueness and undo",async t=>{
  const f=await mock(t);
  const {call,login,pair,advance}=f;
  const teacher=await login("homeroom");
  const viewer=await login("crossClass");
  const {binding,identity}=await pair(teacher);
  await published(f,teacher);
  const getGuard=async()=> (await call("GET","/device/context",200,undefined,identity)).json.day.guard;
  const request=async (studentId="a-49")=>op({type:"skip",date:DAY,studentId,guard:await getGuard()});
  let body=await request();
  let r=await call("POST",CLASS+"/duty/actions",409,body,teacher);
  assert.equal(r.json.code,"LEAVE_UNKNOWN");
  const ticket=r.json.challengeId;
  const history=CLASS+"/duty/records?termId=term-a";
  assert.deepEqual((await call("GET",history,200,undefined,teacher)).json.items,[]);
  const report=current=>op({bindingId:binding.bindingId,generation:binding.generation,date:DAY,rosterRevision:1,
    attendanceRevision:current,observedAt:new Date(CLOCK).toISOString(),complete:true,leaveStudentIds:current===1?["a-49"]:[]});
  await call("PUT","/device/today-leave",200,report(1),identity);
  await call("POST",CLASS+"/duty/actions",409,op({...body,operationId:"stale-ticket",challengeId:ticket}),teacher);
  body=await request();
  r=await call("POST",CLASS+"/duty/actions",409,body,teacher);
  assert.equal(r.json.code,"LEAVE_PRESENT");
  await call("POST",CLASS+"/duty/actions",409,op({...body,operationId:"other-session-confirm",challengeId:r.json.challengeId}),await login("homeroom"));
  await call("POST",CLASS+"/duty/actions",403,body,viewer);
  await call("PUT","/device/today-leave",200,report(2),identity);
  const fresh=await request();
  const deviceRequest={...fresh,operationId:"device-concurrent"};
  const simultaneous=await Promise.all([
    call("POST",CLASS+"/duty/actions",[200,409],fresh,teacher),
    call("POST","/device/duty/actions",[200,409],deviceRequest,identity)
  ]);
  assert.deepEqual(simultaneous.map(result=>result.res.status).sort(),[200,409]);
  assert.equal(simultaneous.find(result=>result.res.status===409).json.code,"ALREADY_RECORDED");
  // Either requester can arrive first. The stored outcome remains exactly one effective fact.
  const {json:historyAfter}=await call("GET",history,200,undefined,teacher);
  assert.equal(historyAfter.items.length,1,JSON.stringify(simultaneous));
  assert.equal(historyAfter.items[0].fact.studentGroup,null);
  assert.equal(historyAfter.items[0].fact.verification,"clear");
  assert.equal((await call("GET",history+"&ungrouped=true",200,undefined,teacher)).json.items.length,1);
  const e=historyAfter.items[0];
  await call("POST",CLASS+"/duty/actions",200,op({type:"undoSkip",date:DAY,guard:await getGuard(),eventId:e.eventId}),teacher);
  const {json:undone}=await call("GET",history,200,undefined,viewer);
  assert.equal(undone.items[1].reversedBy,undone.items[0].eventId);
  advance(180_001);
  const stale=await call("POST","/device/duty/actions",409,await request(),identity);
  assert.equal(stale.json.reason,"STALE");
  const input=await request();
  const attempt=await call("POST","/device/duty/actions",409,input,identity);
  await call("POST","/device/duty/actions",200,{...input,operationId:"device-verified",challengeId:attempt.json.challengeId},identity);
  const {json:records}=await call("GET",history,200,undefined,teacher);
  assert.equal(records.items[0].actor.kind,"device");
});

test("import preview maps names by ID, conflicts preserve target and verified commit is atomic and idempotent",async t=>{
  const f=await mock(t);
  const {call,login,pair}=f;
  const teacher=await login("homeroom");
  const {identity}=await pair(teacher);
  const {json:plan}=await call("GET",CLASS+"/duty/plan",200,undefined,teacher);
  const packageData={schemaVersion:1,students:[{sourceStudentId:"local-01",number:"01",name:"李明"},
    {sourceStudentId:"local-07",number:"07",name:"李明"}],balances:[{sourceStudentId:"local-01",count:4},{sourceStudentId:"local-07",count:0}]};
  const sourceVersion="demo-source";
  const sourceDigest=digest({sourceVersion,package:packageData});
  const {json:stage}=await call("POST","/device/imports/preview",201,op({sourceVersion,sourceDigest,package:packageData}),identity);
  const resumed=await login("homeroom");
  const pending=await call("GET",CLASS+"/imports",200,undefined,resumed);
  assert.equal(pending.json.imports[0].importId,stage.importId);
  assert(!Object.hasOwn(pending.json.imports[0],"package"));
  await call("GET",CLASS+"/imports",403,undefined,await login("crossClass"));
  const guard=plan.revisions;
  const broken=await call("POST",CLASS+"/imports/preview",200,op({importId:stage.importId,guard,mapping:[],categories:["balances"]}),teacher);
  assert.equal(broken.json.canCommit,false);
  const mapping=[{sourceStudentId:"local-01",kind:"existing",studentId:"a-01"},
    {sourceStudentId:"local-07",kind:"existing",studentId:"a-07"}];
  const {json:p}=await call("POST",CLASS+"/imports/preview",200,op({importId:stage.importId,guard,mapping,categories:["balances"]}),teacher);
  assert.equal(p.canCommit,true);
  const path=CLASS+"/imports/"+stage.importId+"/commit";
  await call("POST",path,409,op({previewId:p.previewId,sourceDigest,guard}),teacher);
  const {json:verification}=await call("GET","/device/imports/"+stage.importId+"/verification",200,undefined,identity);
  await call("POST","/device/imports/"+stage.importId+"/verify",200,op({verificationId:verification.verificationId,sourceDigest,sourceVersion}),identity);
  const commit=op({previewId:p.previewId,sourceDigest,guard});
  const first=await call("POST",path,200,commit,teacher);
  const replay=await call("POST",path,200,commit,teacher);
  assert.deepEqual(replay.json,first.json);
  const {json:loaded}=await call("GET",CLASS+"/duty/plan",200,undefined,teacher);
  assert.deepEqual(loaded.counts,[{studentId:"a-01",count:4},{studentId:"a-07",count:0}]);
  const history=CLASS+"/duty/records?termId=term-a";
  assert.deepEqual((await call("GET",history,200,undefined,teacher)).json.items,[]);
  const updated=structuredClone(seed.plans.weekly);
  const member=updated.groups[0].members.shift();
  assert.equal(member.studentId,"a-01");
  updated.groups[0].leadership.captainId=null;
  updated.groups[2].members.push(member);
  updated.groups[2].leadership.captainId=member.studentId;
  await published(f,teacher,CLASS,updated);
  const getDay=async()=> (await call("GET",CLASS+"/duty/days?from="+DAY+"&to="+DAY,200,undefined,teacher)).json.days[0];
  const command=async(type,fields)=> op({type,date:DAY,guard:(await getDay()).guard,...fields});
  const {json:fact}=await call("POST",CLASS+"/duty/actions",200,
    await command("confirm",{groupId:"g3",actualStudentId:"a-01"}),teacher);
  const counts=async()=> (await call("GET",CLASS+"/duty/plan",200,undefined,teacher)).json.counts;
  assert.equal((await counts()).find(row=>row.studentId==="a-01").count,5);
  const moved=structuredClone(updated);
  moved.groups[2].members.pop();
  moved.groups[2].leadership.captainId=null;
  moved.groups[0].members.push(member);
  await published(f,teacher,CLASS,moved);
  const {json:rows}=await call("GET",history,200,undefined,teacher);
  assert.equal(rows.items[0].fact.group.groupId,"g3");
  assert(rows.items[0].fact.members.some(m=>m.student.studentId==="a-01"));
  await call("POST",CLASS+"/duty/actions",200,await command("undoService",{eventId:fact.eventId}),teacher);
  assert.equal((await counts()).find(row=>row.studentId==="a-01").count,4);
  await published(f,teacher,CLASS,updated);
  const {json:oldPeriod}=await call("POST",CLASS+"/duty/actions",200,
    await command("confirm",{groupId:"g3",actualStudentId:"a-01"}),teacher);
  const current=(await call("GET",CLASS+"/duty/plan",200,undefined,teacher)).json;
  await published(f,teacher,CLASS,updated,{counterAdjustment:{type:"clear",counterRevision:current.revisions.counterRevision}});
  assert.deepEqual(await counts(),[]);
  await call("POST",CLASS+"/duty/actions",200,await command("undoService",{eventId:oldPeriod.eventId}),teacher);
  assert.deepEqual(await counts(),[]);
  const {json:reduced}=await call("POST",CLASS+"/duty/actions",200,
    await command("confirm",{groupId:"g3",actualStudentId:"a-01"}),teacher);
  const beforeSet=(await call("GET",CLASS+"/duty/plan",200,undefined,teacher)).json;
  await published(f,teacher,CLASS,updated,{counterAdjustment:{type:"set",counterRevision:beforeSet.revisions.counterRevision,
    entries:[{studentId:"a-01",previous:1,next:0}]}});
  await call("POST",CLASS+"/duty/actions",200,await command("undoService",{eventId:reduced.eventId}),teacher);
  assert.equal((await counts()).find(row=>row.studentId==="a-01").count,0);
  const latest=(await call("GET",CLASS+"/duty/plan",200,undefined,teacher)).json;
  const {json:another}=await call("POST","/device/imports/preview",201,op({sourceVersion,sourceDigest,package:packageData}),identity);
  const conflict=await call("POST",CLASS+"/imports/preview",200,op({
    importId:another.importId,guard:latest.revisions,mapping,categories:["plan"]}),teacher);
  assert.equal(conflict.json.canCommit,false);
  assert(conflict.json.issues.some(issue=>issue.code==="TARGET_PLAN_EXISTS"));
});

const dayPath = date => CLASS+"/duty/days?from="+date+"&to="+date;
const firstDay = async (call,teacher,date=DAY) => (await call("GET",dayPath(date),200,undefined,teacher)).json.days[0];
const putCalendar = async (call,teacher,change) => {
  const path=CLASS+"/calendar";
  const {json:calendar}=await call("GET",path,200,undefined,teacher);
  change(calendar.terms);
  return call("PUT",path,200,op(calendar),teacher);
};

const THURSDAY="2026-12-17";
const FRIDAY="2026-12-18";
const dutyPath=CLASS+"/duty/actions";
const penaltyTarget=(groupId,leaderId,sourceDate=DAY)=>({kind:"group",groupId,penalty:{sourceDate,leaderId}});
const changeDay=async(call,teacher,date,target,expected=200)=>call("POST",dutyPath,expected,
  op({type:"override",date,guard:(await firstDay(call,teacher,date)).guard,target}),teacher);

test("penalty: a confirmed substitute leads again after restart, without a second credit or losing the original captain's next turn",async t=>{
  const f=await mock(t);
  const teacher=await f.login("homeroom");
  const {identity}=await f.pair(teacher);
  const plan=structuredClone(seed.plans.weekly);
  plan.groups[2].leadership={policy:"rotate"};
  await published(f,teacher,CLASS,plan);
  const source=await firstDay(f.call,teacher);
  const leaderId=source.members[1].studentId;
  assert.notEqual(leaderId,source.plannedStudentId);
  await f.call("POST",dutyPath,200,op({date:DAY,type:"nominate",guard:source.guard,
    groupId:"g3",actualStudentId:leaderId}),teacher);
  await f.call("POST",dutyPath,200,op({date:DAY,type:"confirm",guard:(await firstDay(f.call,teacher)).guard,
    groupId:"g3",actualStudentId:leaderId}),teacher);
  const target=penaltyTarget("g3",leaderId);
  await changeDay(f.call,teacher,THURSDAY,penaltyTarget("g3",source.plannedStudentId),422);
  await changeDay(f.call,teacher,THURSDAY,target);
  const g=await f.restart();
  const owner=await g.login("homeroom");
  const day=date=>firstDay(g.call,owner,date);
  const state=async()=>(await g.call("GET",CLASS+"/duty/plan",200,undefined,owner)).json;
  const scheduled=await day(THURSDAY);
  assert.deepEqual((await state()).penalties,[{date:THURSDAY,group:scheduled.group,penalty:target.penalty}]);
  assert.equal(scheduled.actualStudentId,leaderId);
  assert.equal((await day(FRIDAY)).group.groupId,"g5");
  assert.deepEqual((await state()).counts,[{studentId:leaderId,count:1}]);
  g.advance(86400_000+8*3600_000);
  const confirmed=await day(THURSDAY);
  assert(confirmed.serviceConfirmed && confirmed.service.automatic);
  assert.deepEqual(confirmed.penalty,target.penalty);
  assert.deepEqual(confirmed.service.penalty,target.penalty);
  assert.equal(confirmed.service.actual.studentId,leaderId);
  const display=(await g.call("GET","/device/display?dutyLeaders=1",200,undefined,identity)).json;
  const context=(await g.call("GET","/device/context",200,undefined,identity)).json;
  assert.equal(display.days[0].groupId,"g3");
  assert.equal(display.days[0].actualStudentId,leaderId);
  assert.equal(display.days[0].members.find(m=>m.studentId===leaderId).leaderCount,1);
  assert.equal(context.day.actualStudentId,leaderId);
  assert.doesNotMatch(JSON.stringify([display,context]),/"penalty"|"sourceDate"|罚值/);
  assert.deepEqual((await state()).counts,[{studentId:leaderId,count:1}]);
  const events=(await g.call("GET",CLASS+"/duty/records?termId=term-a&type=confirm",200,undefined,owner)).json.items;
  assert.equal(events.length,2);
  assert.deepEqual(events[0].fact.penalty,target.penalty);
  const summary=(await g.call("GET",CLASS+"/duty/summary?termId=term-a",200,undefined,owner)).json;
  const row=summary.groups.find(r=>r.group?.groupId==="g3");
  assert.equal(row.scheduledDays,2);
  assert.equal(row.services,1);
  g.advance(86400_000);
  assert((await day(THURSDAY)).sealed);
  assert.deepEqual((await state()).penalties ?? [],[]);
  assert.equal((await day("2026-12-23")).actualStudentId,source.plannedStudentId);
});

test("penalty: manual service and historical reversal/replacement preserve the original leader and credit",async t=>{
  const f=await mock(t);
  const {call,login,pair,advance}=f;
  const teacher=await login("homeroom");
  const {identity}=await pair(teacher);
  await published(f,teacher);
  advance(86400_000);
  const source=await firstDay(call,teacher);
  const studentId=source.service.actual.studentId;
  const target=penaltyTarget("g3",studentId);
  await changeDay(call,teacher,THURSDAY,target);
  const day=()=>firstDay(call,teacher,THURSDAY);
  const current=await day();
  const other=source.members[1].studentId;
  const fields={date:THURSDAY,guard:current.guard,groupId:"g3",actualStudentId:other};
  await call("POST","/device/duty/actions",422,op({...fields,type:"nominate"}),identity);
  await call("POST",dutyPath,422,op({...fields,type:"nominate"}),teacher);
  await call("POST",dutyPath,422,op({...fields,type:"confirm"}),teacher);
  const confirmation=op({...fields,type:"confirm",actualStudentId:studentId});
  const {json:done}=await call("POST",dutyPath,200,confirmation,teacher);
  assert.deepEqual((await call("POST",dutyPath,200,confirmation,teacher)).json,done);
  await changeDay(call,teacher,THURSDAY,{kind:"clear"},422);
  assert.deepEqual((await day()).service.penalty,target.penalty);
  advance(86400_000);
  const corrections=CLASS+"/duty/corrections";
  await call("POST",corrections,200,op({type:"undoService",date:THURSDAY,guard:(await day()).guard,
    eventId:done.eventId,reason:"核查罚值履职"}),teacher);
  assert.equal((await day()).service,null);
  const edit=op({...fields,type:"confirm",actualStudentId:studentId,guard:(await day()).guard,
    replacesEventId:done.eventId,reason:"复核原罚值记录"});
  const {json:review}=await call("POST",corrections,409,edit,teacher);
  assert.equal(review.code,"LEAVE_UNKNOWN");
  await call("POST",corrections,200,{...edit,operationId:"penalty-reviewed",challengeId:review.challengeId},teacher);
  assert.deepEqual((await day()).service.penalty,target.penalty);
  const state=(await call("GET",CLASS+"/duty/plan",200,undefined,teacher)).json;
  assert.deepEqual(state.counts,[{studentId,count:1}]);
});

test("penalty: reject invalid sources, viewers, obsolete guards and non-school days; cancellation restores the exact rotation",async t=>{
  const f=await mock(t);
  const {call,login}=f;
  const teacher=await login("homeroom");
  const viewer=await login("crossClass");
  await published(f,teacher,CLASS,seed.plans.continuous);
  const day=date=>firstDay(call,teacher,date);
  const source=await day(DAY);
  const before=await day(THURSDAY);
  const next=await day(FRIDAY);
  const penalty=penaltyTarget(source.group.groupId,source.actualStudentId);
  const body=op({type:"override",date:THURSDAY,guard:before.guard,target:penalty});
  await call("POST",dutyPath,403,body,viewer);
  await changeDay(call,teacher,THURSDAY,{...penalty,groupId:before.group.groupId},422);
  await changeDay(call,teacher,DAY,penalty,422);
  await changeDay(call,teacher,FRIDAY,penaltyTarget(before.group.groupId,before.actualStudentId,THURSDAY),422);
  await changeDay(call,teacher,"2026-12-19",penalty,422);
  await call("POST",dutyPath,200,body,teacher);
  const changed=await day(THURSDAY);
  assert.deepEqual(changed.penalty,penalty.penalty);
  assert.deepEqual(changed.group,source.group);
  assert.deepEqual((await day(FRIDAY)).group,next.group);
  await call("POST",dutyPath,409,op({type:"override",date:THURSDAY,guard:before.guard,target:{kind:"clear"}}),teacher);
  await changeDay(call,teacher,THURSDAY,{kind:"clear"});
  const restored=await day(THURSDAY);
  assert.equal(restored.penalty,undefined);
  assert.deepEqual(restored.group,before.group);
  assert.equal(restored.actualStudentId,before.actualStudentId);
  await changeDay(call,teacher,THURSDAY,penalty);
  await putCalendar(call,teacher,terms=>terms[0].exceptions.push({date:THURSDAY,type:"cancel"}));
  assert.equal((await day(THURSDAY)).state,"rest");
  assert.equal((await day(THURSDAY)).penalty,undefined);
  assert.deepEqual((await day(FRIDAY)).group,before.group);
});

test("penalty: moving the leader out requires review in preview and publish, and an already served day is protected",async t=>{
  const f=await mock(t);
  const {call,login,advance}=f;
  const teacher=await login("homeroom");
  const {result}=await published(f,teacher);
  advance(86400_000);
  const previous=await firstDay(call,teacher);
  const today=await firstDay(call,teacher,THURSDAY);
  const target=penaltyTarget("g3",previous.service.actual.studentId);
  await call("POST",dutyPath,200,op({date:THURSDAY,type:"confirm",guard:today.guard,
    groupId:today.group.groupId,actualStudentId:today.actualStudentId}),teacher);
  await changeDay(call,teacher,THURSDAY,target,422);
  await changeDay(call,teacher,FRIDAY,target);
  const {rosterRevision,calendarRevision,planRevision}=result.revisions;
  const guard={rosterRevision,calendarRevision,planRevision};
  const plan=structuredClone(seed.plans.weekly);
  const group=plan.groups[2];
  const leader=group.members.shift();
  assert.equal(leader.studentId,target.penalty.leaderId);
  group.leadership.captainId=group.members[0].studentId;
  plan.groups[0].members.push(leader);
  const {json:preview}=await call("POST",CLASS+"/duty/preview",200,{from:FRIDAY,guard,plan},teacher);
  assert(preview.issues.some(i=>i.code==="OVERRIDE_REMOVED" && i.path==="overrides/"+FRIDAY));
  assert.equal(preview.days[0].group.groupId,"g5");
  const proposal={effectiveFrom:FRIDAY,guard,plan};
  await call("PUT",CLASS+"/duty/plan",422,op(proposal),teacher);
  assert.deepEqual((await firstDay(call,teacher,FRIDAY)).penalty,target.penalty);
  await call("PUT",CLASS+"/duty/plan",200,op({...proposal,
    acknowledgedRemovedOverrides:[{date:FRIDAY,groupId:"g3"}]}),teacher);
  const day=await firstDay(call,teacher,FRIDAY);
  assert.equal(day.penalty,undefined);
  assert.equal(day.group.groupId,"g5");
  await changeDay(call,teacher,FRIDAY,target,422);
});

test("penalty: least-count ties and manual balance adjustments ignore the extra service",async t=>{
  const f=await mock(t);
  const teacher=await f.login("homeroom");
  const plan=structuredClone(seed.plans.weekly);
  plan.groups[2].leadership={policy:"least"};
  await published(f,teacher,CLASS,plan);
  const source=await firstDay(f.call,teacher);
  const leaderId=source.actualStudentId;
  const status=async()=>(await f.call("GET",CLASS+"/duty/plan",200,undefined,teacher)).json;
  const setCounts=async (date,entries)=>published(f,teacher,CLASS,plan,{effectiveFrom:date,
    counterAdjustment:{type:"set",counterRevision:(await status()).revisions.counterRevision,entries}});
  // At the first cutoff all members will be tied at one again.
  await setCounts(DAY,source.members.filter(m=>m.studentId!==leaderId)
    .map(({studentId})=>({studentId,previous:0,next:1})));
  await changeDay(f.call,teacher,THURSDAY,penaltyTarget("g3",leaderId));
  f.advance(2*86400_000);
  assert.deepEqual((await firstDay(f.call,teacher,THURSDAY)).service.penalty,{sourceDate:DAY,leaderId});
  const next=()=>firstDay(f.call,teacher,"2026-12-23");
  assert.equal((await next()).actualStudentId,leaderId);
  await setCounts(FRIDAY,[{studentId:leaderId,previous:1,next:2}]);
  assert.equal((await status()).counts.find(row=>row.studentId===leaderId).count,2);
  assert.notEqual((await next()).actualStudentId,leaderId);
});

test("A1 regression: earlier service cannot confirm the replacement group",async t=>{
  const f=await mock(t);
  const {call,login,pair}=f;
  const teacher=await login("homeroom");
  const {identity}=await pair(teacher);
  await published(f,teacher);
  let day=await firstDay(call,teacher);
  await call("POST",CLASS+"/duty/actions",200,op({
    type:"confirm",date:DAY,guard:day.guard,groupId:"g3",actualStudentId:day.actualStudentId
  }),teacher);
  day=await firstDay(call,teacher);
  await call("POST",CLASS+"/duty/actions",200,op({type:"override",date:DAY,guard:day.guard,target:{kind:"group",groupId:"g1"}}),teacher);
  const {json:display}=await call("GET","/device/display",200,undefined,identity);
  assert.equal(display.days[0].groupName,"第1组");
  assert.equal(display.days[0].serviceConfirmed,false);
  assert.deepEqual(display.days[0].service,{groupName:"第3组",actualName:seed.classes[0].students[2].name});
  day=await firstDay(call,teacher);
  assert.equal(day.service.group.groupId,"g3");
  assert.equal(day.service.actual.studentId,"a-03");
  assert.equal(day.serviceConfirmed,false);
  const rejected=await call("POST",CLASS+"/duty/actions",409,op({
    type:"confirm",date:DAY,guard:day.guard,groupId:"g1",actualStudentId:day.actualStudentId
  }),teacher);
  assert.equal(rejected.json.code,"ALREADY_RECORDED");
  const updated=structuredClone(seed.plans.weekly);
  updated.groups[2].members.shift();
  updated.groups[2].leadership.captainId=updated.groups[2].members[0].studentId;
  await published(f,teacher,CLASS,updated);
  await call("POST",CLASS+"/duty/actions",200,op({type:"override",date:DAY,guard:(await firstDay(call,teacher)).guard,
    target:{kind:"clear"}}),teacher);
  day=await firstDay(call,teacher);
  assert.equal(day.group.groupId,"g3");
  assert.equal(day.serviceConfirmed,false);
  assert.equal(day.service.actual.studentId,"a-03");
  assert.notEqual(day.actualStudentId,day.service.actual.studentId);
  await call("POST",CLASS+"/duty/actions",200,op({type:"undoService",date:DAY,guard:day.guard,eventId:day.service.eventId}),teacher);
  day=await firstDay(call,teacher);
  assert.equal(day.service,null);
  assert.equal(day.serviceConfirmed,false);
  const cleared=(await call("GET","/device/display",200,undefined,identity)).json.days[0];
  assert.equal(cleared.service,null);
  assert.equal(cleared.serviceConfirmed,false);
});

test("A1 regression: offline leave source requires review after a checked empty list",async t=>{
  const f=await mock(t);
  const {call,login,pair,advance,socket,stamp}=f;
  const teacher=await login("homeroom");
  const {identity,binding}=await pair(teacher);
  await published(f,teacher);
  const report=(attendanceRevision,observedAt=stamp())=>op({bindingId:binding.bindingId,generation:binding.generation,
    date:DAY,rosterRevision:1,attendanceRevision,observedAt,complete:true,leaveStudentIds:[]});
  const action=CLASS+"/duty/actions";
  const check=CLASS+"/duty/leave?date="+DAY+"&studentId=a-49";
  const status=async()=> (await call("GET",check,200,undefined,teacher)).json;
  const online=async()=> (await call("GET",CLASS+"/devices",200,undefined,teacher)).json.devices[0].online;
  await call("PUT","/device/today-leave",200,report(1),identity);
  const day=await firstDay(call,teacher);
  advance(119_999);
  assert.equal(await online(),true);
  assert.equal((await status()).state,"clear");
  advance(1);
  assert.equal(await online(),false);
  assert.equal((await status()).reason,"SOURCE_OFFLINE");
  advance(10_000);
  const body=op({type:"skip",date:DAY,studentId:"a-49",guard:day.guard});
  assert.equal((await call("POST",action,409,body,teacher)).json.code,"REVISION_CONFLICT");
  const fresh={...body,operationId:"offline-unknown",guard:(await firstDay(call,teacher)).guard};
  const {json:challenge}=await call("POST",action,409,fresh,teacher);
  assert.equal(challenge.code,"LEAVE_UNKNOWN");
  const {ws,message}=await socket(identity);
  ws.send(JSON.stringify({type:"subscribe"}));
  assert.equal((await message()).type,"subscribed");
  assert.equal(await online(),true);
  assert.equal((await status()).state,"unknown");
  await call("PUT","/device/today-leave",422,report(1,seed.clock),identity);
  await call("PUT","/device/today-leave",200,report(2),identity);
  const stale=await call("POST",action,409,{...fresh,operationId:"offline-confirm-stale",challengeId:challenge.challengeId},teacher);
  assert.equal(stale.json.code,"REVISION_CONFLICT");
  advance(119_999);
  await call("GET","/device/context",200,undefined,identity);
  advance(60_000);
  assert.equal((await status()).state,"clear");
  advance(1);
  assert.equal(await online(),true);
  assert.equal((await status()).reason,"STALE");
  await call("PUT","/device/today-leave",200,report(3),identity);
  const monitor=await socket(teacher);
  monitor.ws.send(JSON.stringify({type:"subscribe",classIds:["class-a"]}));
  assert.equal((await monitor.message()).type,"subscribed");
  const notified=monitor.message();
  ws.close();
  assert.equal((await notified).type,"devices.changed");
  assert.equal(await online(),false);
  assert.equal((await status()).reason,"SOURCE_OFFLINE");
});

test("A1 regression: final same-day calendar survives rollover",async t=>{
  const f=await mock(t);
  const {call,login,advance}=f;
  const teacher=await login("homeroom");
  await published(f,teacher);
  const override=async(date,groupId,expected=200)=>call("POST",CLASS+"/duty/actions",expected,op({type:"override",
    date,guard:(await firstDay(call,teacher,date)).guard,target:{kind:"group",groupId}}),teacher);
  await override(DAY,"g1");
  await override("2026-12-19","g1",422);
  await putCalendar(call,teacher,terms=>terms[0].exceptions.push({date:DAY,type:"cancel"},
    {type:"makeup",date:"2026-12-19",sourceWeekday:1,sourceParity:"even"}));
  assert.equal((await firstDay(call,teacher)).state,"rest");
  await override(DAY,"g1",422);
  assert.equal((await firstDay(call,teacher,"2026-12-19")).group.groupId,"g1");
  const {json:plan}=await call("GET",CLASS+"/duty/plan",200,undefined,teacher);
  const {rosterRevision,calendarRevision,planRevision}=plan.revisions;
  const {json:preview}=await call("POST",CLASS+"/duty/preview",200,
    {from:DAY,plan:seed.plans.weekly,guard:{rosterRevision,calendarRevision,planRevision}},teacher);
  assert.equal(preview.days[0].state,"rest");
  advance(86_400_000);
  const sealed=await firstDay(call,teacher);
  assert.equal(sealed.state,"rest");
  assert.equal(sealed.sealed,true);
  const summary=await call("GET",CLASS+"/duty/summary?termId=term-a&from="+DAY+"&to="+DAY,200,undefined,teacher);
  assert.equal(summary.json.groups.reduce((sum,g)=>sum+g.scheduledDays,0),0);
  const path=CLASS+"/calendar";
  const {json:calendar}=await call("GET",path,200,undefined,teacher);
  calendar.terms[0].exceptions=calendar.terms[0].exceptions.filter(e=>e.date!==DAY);
  assert.equal((await call("PUT",path,422,op(calendar),teacher)).json.reason,"PAST_CALENDAR_FROZEN");
  await override(DAY,"g3",422);
});

test("A1 historical correction: sealed identities, two writers, reasons, linked reversal and replay",async t=>{
  const f=await mock(t);
  const {call,login,pair,advance}=f;
  const teacher=await login("homeroom");
  const admin=await login("schoolAdmin");
  const co=await login("crossClass");
  const membership="/admin/classes/class-a/members/crossClass";
  await call("PUT",membership,422,op({role:"homeroom"}),admin);
  await call("PUT",membership,200,op({role:"coHomeroom"}),admin);
  const adminAgain=await login("schoolAdmin");
  const teachers=await call("GET","/admin/teachers",200,undefined,adminAgain);
  assert(teachers.json.teachers.some(row=>row.teacherId==="crossClass" && row.status==="active"));
  assert(teachers.json.teachers.every(row=>!Object.hasOwn(row,"password") && !Object.hasOwn(row,"activationCode")));
  assert((await call("GET","/admin/classes",200,undefined,adminAgain)).json.classes.some(row=>row.classId==="class-a"));
  const members=await call("GET","/admin/classes/class-a/members",200,undefined,adminAgain);
  assert(members.json.members.some(row=>row.teacherId==="crossClass" && row.role==="coHomeroom"));
  await call("GET","/admin/teachers",403,undefined,co);
  const {identity}=await pair(co);
  const base=await published(f,teacher);
  const guard={...base.body.guard,planRevision:base.result.revisions.planRevision};
  const drafts=await Promise.all([teacher,co].map((identity,index)=>{
    const plan=structuredClone(seed.plans.weekly);
    plan.groups[0].name="共同编辑"+index;
    return call("PUT",CLASS+"/duty/plan",[200,409],op({guard,plan,effectiveFrom:DAY}),identity);
  }));
  assert.deepEqual(drafts.map(d=>d.res.status).sort(),[200,409]);
  const publishedPlan=(await call("GET",CLASS+"/duty/plan",200,undefined,co)).json;
  assert.equal(publishedPlan.publishedBy.teacherId,drafts[0].res.status===200?"homeroom":"crossClass");
  const history=CLASS+"/duty/records?termId=term-a";
  const command=async(type,fields={})=>op({date:DAY,guard:(await firstDay(call,teacher)).guard,type,...fields});
  const current=await firstDay(call,teacher);
  const originalBody=await command("confirm",{groupId:"g3",actualStudentId:current.actualStudentId});
  const {json:original}=await call("POST",CLASS+"/duty/actions",200,originalBody,teacher);
  const state=async()=> (await call("GET",CLASS+"/duty/plan",200,undefined,teacher)).json;
  await published(f,teacher,CLASS,seed.plans.weekly,{counterAdjustment:{type:"clear",counterRevision:(await state()).revisions.counterRevision}});
  advance(86_400_000);
  const rp=CLASS+"/roster";
  const {json:roster}=await call("GET",rp,200,undefined,teacher);
  roster.students.find(s=>s.studentId==="a-49").active=false;
  roster.students.find(s=>s.studentId===current.actualStudentId).name="新名单显示名";
  roster.students.push({studentId:"late-enrollment",number:"A50",name:"跨日加入",active:true});
  await call("PUT",rp,200,op(roster),teacher);
  const contextPath=CLASS+"/duty/correction-context?date="+DAY;
  const context=(await call("GET",contextPath,200,undefined,co)).json;
  assert(context.students.some(row=>row.student.studentId==="a-49"));
  assert(!context.students.some(row=>row.student.studentId==="late-enrollment"));
  assert.notEqual(context.students.find(row=>row.student.studentId===current.actualStudentId).student.name,"新名单显示名");
  const corrections=CLASS+"/duty/corrections";
  const reversal=await command("undoService",{eventId:original.eventId,reason:"复核原确认后撤销"});
  await call("POST",corrections,403,reversal,identity);
  await call("POST",CLASS+"/duty/actions",409,{...reversal,reason:undefined},teacher);
  await call("POST",corrections,422,{...reversal,reason:" "},teacher);
  await call("POST",corrections,200,reversal,co);
  const bad=await command("skip",{studentId:"late-enrollment",reason:"应拒绝套用今天名单"});
  assert.equal((await call("POST",corrections,422,bad,co)).json.reason,"STUDENT_NOT_ACTIVE");
  const correct=await command("confirm",{groupId:"g3",actualStudentId:current.actualStudentId,
    reason:"经记录复核，补回原日履职",replacesEventId:original.eventId});
  const {json:ticket}=await call("POST",corrections,409,correct,co);
  assert.equal(ticket.code,"LEAVE_UNKNOWN");
  assert.equal(ticket.reason,"HISTORICAL_UNAVAILABLE");
  const final={...correct,operationId:"correction-confirmed",challengeId:ticket.challengeId};
  const {json:added}=await call("POST",corrections,200,final,co);
  assert.deepEqual((await call("POST",corrections,200,final,co)).json,added);
  assert.deepEqual((await state()).counts,[]);
  const skip=await command("skip",{studentId:"a-49",reason:"经值日记录复核的历史违纪"});
  const review=await Promise.all([call("POST",corrections,409,skip,teacher),
    call("POST",corrections,409,{...skip,operationId:"co-skip-review"},co)]);
  const writes=await Promise.all([
    call("POST",corrections,[200,409],{...skip,operationId:"teacher-skip-confirm",challengeId:review[0].json.challengeId},teacher),
    call("POST",corrections,[200,409],{...skip,operationId:"co-skip-confirm",challengeId:review[1].json.challengeId},co)
  ]);
  assert.deepEqual(writes.map(r=>r.res.status).sort(),[200,409]);
  assert.equal(writes.find(r=>r.res.status===409).json.code,"ALREADY_RECORDED");
  const {json:records}=await call("GET",history,200,undefined,co);
  const addedFact=records.items.find(e=>e.eventId===added.eventId);
  const originalFact=records.items.find(e=>e.eventId===original.eventId);
  assert.equal(addedFact.actor.teacherId,"crossClass");
  assert.equal(originalFact.actor.teacherId,"homeroom");
  assert.equal(addedFact.fact.periodId,originalFact.fact.periodId);
  assert.equal(addedFact.fact.actual.name,originalFact.fact.actual.name);
  assert.equal(addedFact.correction.replacesEventId,original.eventId);
  assert.equal(addedFact.date,DAY);
  assert.equal(addedFact.occurredAt,f.stamp());
  const summary=(await call("GET",CLASS+"/duty/summary?termId=term-a&from="+DAY+"&to="+DAY,200,undefined,co)).json;
  assert.equal(summary.groups.reduce((n,g)=>n+g.services,0),1);
  assert.equal(summary.groups.reduce((n,g)=>n+g.skips,0),1);
  const pending=await command("skip",{studentId:"a-48",reason:"补录核验会话"});
  const originalGrant=await call("POST",corrections,409,pending,co);
  await call("DELETE",membership,200,op(),admin);
  await call("POST",corrections,403,final,co);
  await call("PUT",membership,200,op({role:"coHomeroom"}),admin);
  const staleGrant=await call("POST",corrections,409,{...pending,operationId:"after-regrant",
    challengeId:originalGrant.json.challengeId},co);
  assert.equal(staleGrant.json.code,"CHALLENGE_INVALID");
});

test("A1 leave preflight: confirm may proceed when unknown; nomination only hints; known leave requires ticket",async t=>{
  const f=await mock(t);
  const {call,login,pair}=f;
  const teacher=await login("homeroom");
  const {binding,identity}=await pair(teacher);
  await published(f,teacher);
  let day=await firstDay(call,teacher);
  const statusPath="/duty/leave?date="+DAY+"&studentId=";
  const action=CLASS+"/duty/actions";
  assert.equal((await call("GET",CLASS+statusPath+day.actualStudentId,200,undefined,teacher)).json.state,"unknown");
  assert.equal((await call("GET","/device"+statusPath+day.actualStudentId,200,undefined,identity)).json.state,"unknown");
  const unknown=await call("POST","/device/duty/actions",200,op({
    date:DAY,type:"confirm",guard:day.guard,groupId:"g3",actualStudentId:day.actualStudentId}),identity);
  day=await firstDay(call,teacher);
  await call("POST",action,200,op({date:DAY,type:"undoService",guard:day.guard,eventId:unknown.json.eventId}),teacher);
  const nominated=day.members[1].studentId;
  await call("PUT","/device/today-leave",200,op({bindingId:binding.bindingId,generation:binding.generation,date:DAY,
    rosterRevision:1,attendanceRevision:1,observedAt:seed.clock,complete:true,leaveStudentIds:[nominated]}),identity);
  day=await firstDay(call,teacher);
  assert.equal((await call("GET",CLASS+statusPath+nominated,200,undefined,teacher)).json.state,"present");
  await call("POST",action,200,op({date:DAY,type:"nominate",guard:day.guard,groupId:"g3",actualStudentId:nominated}),teacher);
  const {json:state}=await call("GET",CLASS+"/duty/plan",200,undefined,teacher);
  assert.deepEqual(state.counts,[]);
  day=await firstDay(call,teacher);
  const confirm=op({date:DAY,type:"confirm",guard:day.guard,groupId:"g3",actualStudentId:nominated});
  const {json:warn}=await call("POST",action,409,confirm,teacher);
  assert.equal(warn.code,"LEAVE_PRESENT");
  await call("POST",action,200,{...confirm,operationId:"verified-nominee",challengeId:warn.challengeId},teacher);
  const {json:display}=await call("GET","/device/display",200,undefined,identity);
  assert(!JSON.stringify(display).includes("leave"));
});

test("A1 term rollover: cancelled opener, makeup counts once, restart and old-service reversal",async t=>{
  let f=await mock(t);
  let teacher=await f.login("homeroom");
  await published(f,teacher,CLASS,seed.plans.continuous);
  const state=async()=>(await f.call("GET",CLASS+"/duty/plan",200,undefined,teacher)).json;
  const before=await state();
  const d=await firstDay(f.call,teacher);
  const {json:confirmed}=await f.call("POST",CLASS+"/duty/actions",200,op({date:DAY,type:"confirm",guard:d.guard,
    groupId:d.group.groupId,actualStudentId:d.actualStudentId}),teacher);
  assert.equal((await state()).counts[0].count,1);
  await putCalendar(f.call,teacher,terms=>terms.push({termId:"term-next",name:"虚构新学期",firstMonday:"2027-01-18",weeks:20,
    exceptions:[{date:"2027-01-18",type:"cancel"},{date:"2027-01-23",type:"makeup",sourceWeekday:1,sourceParity:"odd"}]}));
  assert.equal((await firstDay(f.call,teacher,"2027-01-18")).state,"rest");
  assert.equal((await firstDay(f.call,teacher,"2027-01-19")).group.groupId,"g1");
  assert.equal((await firstDay(f.call,teacher,"2027-01-23")).group.groupId,"g5");
  assert.equal((await firstDay(f.call,teacher,"2027-01-25")).group.groupId,"g6");
  const setup=await state();
  const guard=Object.fromEntries(["rosterRevision","calendarRevision","planRevision"].map(k=>[k,setup.revisions[k]]));
  const wrong={...seed.plans.continuous,rotation:{startDate:"2027-01-19",startGroupId:"g2"}};
  const rejected=await f.call("PUT",CLASS+"/duty/plan",422,op({
    guard,plan:wrong,effectiveFrom:"2027-01-18"
  }),teacher);
  assert.equal(rejected.json.reason,"TERM_ROTATION_MUST_START_FIRST_GROUP");
  await published(f,teacher,CLASS,{...wrong,rotation:{...wrong.rotation,startGroupId:"g1"}},{effectiveFrom:"2027-01-18"});
  f.advance(Date.parse("2027-01-19T02:00:00Z")-CLOCK);
  const after=await state();
  assert.equal(after.counterPeriod.termId,"term-next");
  assert.notEqual(after.counterPeriod.periodId,before.counterPeriod.periodId);
  assert.deepEqual(after.counts,[]);
  assert.equal((await firstDay(f.call,teacher,"2027-01-19")).group.groupId,"g1");
  f=await f.restart();
  teacher=await f.login("homeroom");
  const restarted=await state();
  assert.deepEqual(restarted.counterPeriod,after.counterPeriod);
  assert.equal(restarted.revisions.counterRevision,after.revisions.counterRevision);
  assert.deepEqual(restarted.counts,[]);
  await f.call("GET",CLASS+"/operations/"+confirmed.operationId,404,undefined,teacher);
  const old=await firstDay(f.call,teacher);
  assert.equal(old.sealed,true);
  await f.call("POST",CLASS+"/duty/corrections",200,op({type:"undoService",date:DAY,guard:old.guard,
    eventId:confirmed.eventId,reason:"核实旧学期原确认有误"}),teacher);
  assert.deepEqual((await state()).counts,[]);
  assert.deepEqual((await state()).counterPeriod,after.counterPeriod);
});

test("historical correction updates the affected display and preserves receipt and replay semantics",async t=>{
  const f=await mock(t);
  const {call,login,pair,socket,advance}=f;
  const teacher=await login("homeroom");
  const a=await pair(teacher);
  const peer=await pair(await login("crossClass"),B);
  const plan=structuredClone(seed.plans.weekly);
  plan.groups[2].leadership={policy:"least"};
  await published(f,teacher,CLASS,plan);
  const d=await firstDay(call,teacher);
  const {json:confirmed}=await call("POST",CLASS+"/duty/actions",200,op({date:DAY,guard:d.guard,type:"confirm",
    groupId:d.group.groupId,actualStudentId:d.actualStudentId}),teacher);
  advance(86_400_000);
  const show=async identity=>(await call("GET","/device/display",200,undefined,identity)).json;
  const before=await show(a.identity);
  const other=await show(peer.identity);
  const {bindingId,generation}=a.binding;
  await call("POST","/device/applied",200,op({bindingId,generation,displayRevision:before.displayRevision,status:"applied"}),a.identity);
  const {ws,message}=await socket(a.identity);
  ws.send(JSON.stringify({type:"subscribe"}));
  assert.equal((await message()).type,"subscribed");
  const emitted=message();
  const command=op({date:DAY,guard:(await firstDay(call,teacher)).guard,type:"undoService",eventId:confirmed.eventId,reason:"复审"});
  const {json:changed}=await call("POST",CLASS+"/duty/corrections",200,command,teacher);
  const after=await show(a.identity);
  assert.notEqual(after.days[6].plannedName,before.days[6].plannedName);
  assert.equal(after.displayRevision,before.displayRevision+1);
  assert.deepEqual(await emitted,{type:"display.changed",bindingId,generation,displayRevision:after.displayRevision});
  const {json:status}=await call("GET",CLASS+"/devices",200,undefined,teacher);
  assert.equal(status.devices[0].targetRevision,after.displayRevision);
  assert.equal(status.devices[0].appliedRevision,before.displayRevision);
  assert.deepEqual((await call("POST",CLASS+"/duty/corrections",200,command,teacher)).json,changed);
  assert.equal((await show(a.identity)).displayRevision,after.displayRevision);
  assert.equal((await show(peer.identity)).displayRevision,other.displayRevision);
  assert.equal((await firstDay(call,teacher)).sealed,true);
});

const timetableExample=JSON.parse(readFileSync(new URL("./fixtures/examples.json",import.meta.url)))
  .find(entry=>entry.schema==="TimetableWrite").value;
const TABLE=CLASS+"/timetable";
const DISPLAY="/device/display?timetable=1";

test("timetable: teacher scope, draft snapshots, idempotent publication, device opt-in and independent duty revision",async t=>{
  const fixture=await mock(t);
  const {call,login,pair,restart}=fixture;
  const teacher=await login("homeroom"),viewer=await login("crossClass");
  const {identity}=await pair(teacher);
  const other=await pair(viewer,B);
  await published(fixture,teacher);
  const initial=(await call("GET",TABLE,200,undefined,viewer)).json;
  assert.equal(initial.data,null);
  assert.equal(initial.timetableRevision,0);
  await call("GET",B+"/timetable",403,undefined,teacher);
  await call("GET",TABLE,403,undefined,identity);
  await call("PUT",TABLE,403,timetableExample,viewer);
  await call("PUT",TABLE,403,timetableExample,{Cookie:teacher.Cookie});
  const before=(await call("GET",DISPLAY,200,undefined,identity)).json;
  assert(!("timetable" in before));
  const {data}=timetableExample;
  const versions=[{id:"copy",name:"秋季版",data}];
  const write=(timetableRevision,fields={})=>op({timetableRevision,calendarRevision:1,data,versions,...fields});
  const {json:draft}=await call("PUT",TABLE,200,write(0,{data:null}),teacher);
  assert.equal(draft.displayRevision,before.displayRevision);
  assert.equal(draft.timetableRevision,1);
  assert(!("timetable" in (await call("GET",DISPLAY,200,undefined,identity)).json));
  const request=write(1);
  const {json:saved}=await call("PUT",TABLE,200,request,teacher);
  assert.equal(saved.displayRevision,before.displayRevision+1);
  assert.equal(saved.timetableRevision,2);
  assert.deepEqual((await call("GET",TABLE,200,undefined,viewer)).json,saved);
  await call("PUT",TABLE,409,write(1),teacher);
  await call("PUT",TABLE,409,{...request,versions:[]},teacher);
  await call("PUT",TABLE,422,write(2,{data:null}),teacher);
  await call("GET",CLASS+"/operations/"+request.operationId,404,undefined,viewer);
  const {json:renamed}=await call("PUT",TABLE,200,write(2,{versions:[{...versions[0],name:"新版"}]}),teacher);
  assert.equal(renamed.timetableRevision,3);
  assert.equal(renamed.displayRevision,saved.displayRevision);
  assert.deepEqual((await call("PUT",TABLE,200,request,teacher)).json,saved);
  assert.deepEqual((await call("GET",CLASS+"/operations/"+request.operationId,200,undefined,teacher)).json.result,saved);
  const {json:after}=await call("GET",DISPLAY,200,undefined,identity);
  assert.deepEqual(after.days,before.days);
  assert.deepEqual(after.timetable,{data,timetableRevision:2,calendarRevision:1,terms:[{firstMonday:"2026-08-31",weeks:20}]});
  assert(!("timetable" in (await call("GET","/device/display",200,undefined,identity)).json));
  assert(!("timetable" in (await call("GET",DISPLAY,200,undefined,other.identity)).json));
  const resumed=await restart();
  assert.deepEqual((await resumed.call("GET",TABLE,200,undefined,await resumed.login("homeroom"))).json,renamed);
});

test("timetable: calendar revalidation, makeup source, cancellation and restoring a suppressed lesson",async t=>{
  const {call,login,pair}=await mock(t);
  const teacher=await login("homeroom");
  const {identity}=await pair(teacher);
  const original=structuredClone(timetableExample);
  const historical=structuredClone(original.data);
  historical.exceptions[0].date="2025-01-01";
  original.versions.push({id:"last",name:"上学期",data:historical});
  await call("PUT",TABLE,200,original,teacher);
  const calendar=async(exceptions,expected=200,calendarRevision=1)=>call("PUT",CLASS+"/calendar",expected,
    op({calendarRevision,terms:[{...seed.classes[0].terms[0],exceptions}]}),teacher);
  // A weekday without lesson 1 would orphan Wednesday's subject-only patch.
  await calendar([{type:"makeup",date:DAY,sourceWeekday:2,sourceParity:"even"}],422);
  const makeup={type:"makeup",date:"2026-12-19",sourceWeekday:1,sourceParity:"even"};
  await calendar([makeup,{type:"cancel",date:DAY}]);
  const read=async()=>(await call("GET",DISPLAY,200,undefined,identity)).json.timetable;
  const display=await read();
  assert.deepEqual(display.data.exceptions,[{date:DAY,holiday:true},{date:makeup.date,weekday:1,parity:"even"}]);
  const state=(await call("GET",TABLE,200,undefined,teacher)).json;
  assert.deepEqual(state.data,original.data);
  assert.deepEqual(state.versions,original.versions);
  assert.equal(state.calendarRevision,2);
  assert.equal(state.timetableRevision,1);
  await call("PUT",TABLE,409,op({data:null,versions:[],timetableRevision:1,calendarRevision:1}),teacher);
  await calendar([],200,2);
  assert.deepEqual((await read()).data,original.data);
  await call("PUT",TABLE,422,op({data:historical,versions:[],timetableRevision:1,calendarRevision:3}),teacher);
});

test("timetable: malformed, oversized, duplicate and overlapping schedules never change the class",async t=>{
  const {call,login}=await mock(t);
  const teacher=await login("homeroom");
  const {data}=timetableExample;
  const invalid=async fields=>call("PUT",TABLE,422,op({data,versions:[],calendarRevision:1,timetableRevision:0,...fields}),teacher);
  const copy={name:"秋季版",id:"copy",data};
  await invalid({versions:[copy,{...copy,id:"other"}]});
  await invalid({versions:[copy,{...copy,name:"夏季版"}]});
  await invalid({versions:[{...copy,name:" "}]});
  await invalid({versions:Array.from({length:21},(_,i)=>({...copy,id:"id"+i,name:"版"+i}))});
  await invalid({data:{...data,unknown:true}});
  await invalid({data:{...data,exceptions:[{date:DAY,holiday:true}]}});
  const overlap=structuredClone(data);
  overlap.odd[1].push({...overlap.odd[1][0],id:"2"});
  await invalid({data:overlap});
  await invalid({versions:[{...copy,data:overlap}]});
  const huge=structuredClone(data);
  huge.exceptions=Array.from({length:100},(_,i)=>({date:new Date(CLOCK+i*86400000).toISOString().slice(0,10),
    patches:Array.from({length:10},(_,id)=>({id:String(id),note:"字".repeat(110)}))}));
  await invalid({versions:[{...copy,data:huge}]});
  assert.equal((await call("GET",TABLE,200,undefined,teacher)).json.timetableRevision,0);
});

const countdownExample=JSON.parse(readFileSync(new URL("./fixtures/examples.json",import.meta.url)))
  .find(entry=>entry.schema==="CountdownsWrite").value;
const COUNTDOWNS=CLASS+"/countdowns";
const COMBINED=DISPLAY+"&calendar=1&countdowns=1";

test("countdowns: authorization, visibility, ordering, retries, independent revisions and withdrawal",async t=>{
  const {call,login,pair,restart}=await mock(t);
  const teacher=await login("homeroom"),viewer=await login("crossClass");
  const {identity}=await pair(teacher);
  const other=await pair(viewer,B);
  const screen=async (path=COMBINED,auth=identity)=>(await call("GET",path,200,undefined,auth)).json;
  const read=async auth=>(await call("GET",COUNTDOWNS,200,undefined,auth)).json;
  const publish=async (countdownRevision,events)=>(await call("PUT",COUNTDOWNS,200,op({countdownRevision,events}),teacher)).json;
  const initial=await read(viewer);
  assert.deepEqual(initial.events,[]);
  assert.equal(initial.countdownRevision,0);
  const before=await screen();
  assert.deepEqual(before.calendar,{calendarRevision:1,terms:[{firstMonday:"2026-08-31",weeks:20}]});
  assert.equal(before.timetable,undefined);
  assert.equal(before.countdowns,undefined);
  await call("GET",B+"/countdowns",403,undefined,teacher);
  await call("GET",COUNTDOWNS,403,undefined,identity);
  await call("PUT",COUNTDOWNS,403,countdownExample,identity);
  await call("PUT",COUNTDOWNS,403,countdownExample,viewer);
  await call("PUT",COUNTDOWNS,403,countdownExample,{Cookie:teacher.Cookie});
  const {json:saved}=await call("PUT",COUNTDOWNS,200,countdownExample,teacher);
  assert.equal(saved.displayRevision,before.displayRevision+1);
  assert.deepEqual(await read(viewer),saved);
  const active=saved.events[0],hidden=saved.events[1];
  const first=await screen();
  assert.deepEqual(first,{...before,displayRevision:saved.displayRevision,countdowns:{countdownRevision:1,events:[active]}});
  assert.equal((await screen(DISPLAY)).countdowns,undefined);
  assert.equal((await screen(DISPLAY)).calendar,undefined);
  assert.equal((await screen(COMBINED,other.identity)).countdowns,undefined);
  assert.equal((await screen("/device/display?countdowns=1")).calendar,undefined);
  await call("PUT",COUNTDOWNS,409,op({countdownRevision:0,events:[]}),teacher);
  await call("PUT",COUNTDOWNS,409,{...countdownExample,events:[]},teacher);
  const edited=await publish(1,[active,{...hidden,eventName:"新名称"}]);
  assert.equal(edited.countdownRevision,2);
  assert.equal(edited.displayRevision,saved.displayRevision);
  assert.deepEqual(await screen(),first);
  assert.deepEqual(await publish(2,edited.events),edited);
  assert.deepEqual((await call("PUT",COUNTDOWNS,200,countdownExample,teacher)).json,saved);
  assert.deepEqual(await read(teacher),edited);
  const ended={...hidden,enabled:true,targetDate:"2025-12-15"};
  const both=await publish(2,[active,ended]);
  assert.deepEqual((await screen()).countdowns,{countdownRevision:3,events:both.events});
  const ordered=await publish(3,[ended,active]);
  assert.equal(ordered.displayRevision,both.displayRevision+1);
  assert.deepEqual((await screen()).countdowns,{countdownRevision:4,events:[ended,active]});
  const withdrawn=await publish(4,[]);
  assert.equal(withdrawn.displayRevision,ordered.displayRevision+1);
  assert.deepEqual((await screen()).countdowns,{countdownRevision:5,events:[]});
  const resumed=await restart();
  assert.deepEqual((await resumed.call("GET",COUNTDOWNS,200,undefined,await resumed.login("homeroom"))).json,withdrawn);
});

test("countdowns: reject invalid event data without mutating published state",async t=>{
  const {call,login}=await mock(t);
  const teacher=await login("homeroom");
  const event=countdownExample.events[0];
  const read=async()=>(await call("GET",COUNTDOWNS,200,undefined,teacher)).json;
  const initial=await read();
  const invalid=events=>call("PUT",COUNTDOWNS,422,op({events,countdownRevision:0}),teacher);
  for (const patch of [
    {eventName:" "},{eventName:"未去空格 "},{eventName:"换\n行"},{eventName:"😀".repeat(41)},
    {targetDate:"2026-02-29"},{targetDate:"1899-12-31"},{targetTime:"24:00"},{targetTime:null},
    {startDate:"2027-01-16"},{startDate:event.targetDate,targetTime:"00:00"},
    {showDays:undefined},{showProgress:null},{showTargetDate:0},{enabled:1},{enabled:undefined},{color:"blue"},{id:"a/b"}
  ]) await invalid([{...event,...patch}]);
  await invalid([event,event]);
  const limit=Array.from({length:101},(_,i)=>({...event,id:"a"+i,startDate:event.targetDate,targetTime:"00:01"}));
  await invalid(limit);
  assert.deepEqual(await read(),initial);
  const events=limit.slice(0,100);
  const {json:saved}=await call("PUT",COUNTDOWNS,200,op({events,countdownRevision:0}),teacher);
  assert.deepEqual(saved.events,events);
});

test("calendar display: empty calendar and first explicit empty countdown publication are distinct from absence",async t=>{
  const {call,login,pair}=await mock(t);
  const admin=await login("schoolAdmin");
  const {json:created}=await call("POST","/admin/classes",201,op({name:"虚构空班"}),admin);
  const path="/classes/"+created.classId;
  await call("PUT","/admin"+path+"/members/schoolAdmin",200,op({role:"homeroom"}),admin);
  const {identity}=await pair(admin,path);
  const screen=async()=>(await call("GET",COMBINED,200,undefined,identity)).json;
  const empty=await screen();
  assert.deepEqual(empty.calendar,{calendarRevision:0,terms:[]});
  assert(!("countdowns" in empty));
  const {json:saved}=await call("PUT",path+"/countdowns",200,op({events:[],countdownRevision:0}),admin);
  assert.equal(saved.displayRevision,empty.displayRevision+1);
  assert.deepEqual((await screen()).countdowns,{countdownRevision:1,events:[]});
  const term=seed.classes[0].terms[0];
  await call("PUT",path+"/calendar",200,op({calendarRevision:0,terms:[term]}),admin);
  const updated=await screen();
  assert.equal(updated.displayRevision,saved.displayRevision+1);
  assert.deepEqual(updated.calendar,{calendarRevision:1,terms:[{firstMonday:term.firstMonday,weeks:term.weeks}]});
  assert.deepEqual(updated.countdowns,{countdownRevision:1,events:[]});
  assert(!("timetable" in updated));
  await call("GET","/device/display?countdowns=2",422,undefined,identity);
  await call("GET","/device/display?calendar=2",422,undefined,identity);
});

test("calendar: sorting historical exceptions is a no-op, changing their meaning stays frozen",async t=>{
  const {call,login,advance}=await mock(t);
  const teacher=await login("homeroom");
  const path=CLASS+"/calendar";
  const read=async()=>(await call("GET",path,200,undefined,teacher)).json;
  const save=(calendarRevision,exceptions,status=200)=>call("PUT",path,status,
    op({calendarRevision,terms:[{...seed.classes[0].terms[0],exceptions}]}),teacher);
  const makeup={date:"2026-12-19",type:"makeup",sourceWeekday:1,sourceParity:"even"};
  const cancel={date:"2026-12-17",type:"cancel"};
  const future={date:"2026-12-24",type:"cancel"};
  await save(1,[makeup,cancel]);
  advance(5*86_400_000);
  const original=await read();
  await save(original.calendarRevision,[cancel,makeup]);
  assert.deepEqual(await read(),original);
  await save(original.calendarRevision,[cancel,makeup,future]);
  const latest=await read();
  assert.equal(latest.calendarRevision,original.calendarRevision+1);
  assert.deepEqual(latest.terms[0].exceptions,[cancel,makeup,future]);
  const {json:rejected}=await save(latest.calendarRevision,[cancel,{...makeup,sourceParity:"odd"},future],422);
  assert.equal(rejected.reason,"PAST_CALENDAR_FROZEN");
  assert.deepEqual(await read(),latest);
});

const schoolExample=JSON.parse(readFileSync(new URL("./fixtures/examples.json",import.meta.url)))
  .find(entry=>entry.schema==="SchoolCalendarWrite").value;
const SCHOOL="/admin/calendar";
const adoptionRequest=calendar=>op({
  calendarRevision:calendar.calendarRevision,adoptSchoolRevision:calendar.schoolCalendar.schoolCalendarRevision,
  terms:calendar.schoolPreview.terms,notes:calendar.schoolPreview.notes
});

test("school calendar: publication leaves classrooms unchanged until an authorized, current preview is adopted",async t=>{
  const {call,login,pair,advance}=await mock(t);
  const admin=await login("schoolAdmin"),teacher=await login("homeroom"),subject=await login("crossClass");
  const {identity}=await pair(teacher);
  const path=CLASS+"/calendar";
  const read=async()=>(await call("GET",path,200,undefined,teacher)).json;
  const screen=async()=>(await call("GET",COMBINED,200,undefined,identity)).json;
  await call("GET",SCHOOL,403,undefined,teacher);
  await call("PUT",SCHOOL,403,schoolExample,subject);
  await call("PUT",SCHOOL,403,schoolExample,{Cookie:admin.Cookie});
  const original=await read();
  const classNote={date:"2026-12-18",text:"班会"};
  const historical={date:"2026-12-16",type:"cancel"};
  await call("PUT",path,200,op({calendarRevision:original.calendarRevision,notes:[classNote],
    terms:[{...original.terms[0],exceptions:[historical]}]}),teacher);
  advance(86_400_000);
  const before=await screen();
  const {json:first}=await call("PUT",SCHOOL,200,schoolExample,admin);
  assert.equal(first.schoolCalendarRevision,1);
  assert.deepEqual((await call("PUT",SCHOOL,200,schoolExample,admin)).json,first);
  await call("PUT",SCHOOL,409,{...schoolExample,operationId:"stale"},admin);
  const current=await read();
  assert.deepEqual(await screen(),before);
  assert.deepEqual(current.terms[0].exceptions,[historical]);
  assert.deepEqual(current.schoolPreview.conflicts,[]);
  assert.deepEqual(current.schoolPreview.terms[0].exceptions,[historical,...first.terms[0].exceptions]);
  assert.equal(current.schoolPreview.terms[0].termId,current.terms[0].termId);
  assert.deepEqual(current.schoolPreview.notes,[classNote,first.notes[1]]);
  const adopt=adoptionRequest(current);
  await call("PUT",path,403,adopt,subject);
  await call("PUT",path,409,{...adopt,operationId:"forged-preview",notes:[]},teacher);
  const newer=op({...first,notes:[first.notes[0],{...first.notes[1],text:"学校新备注"}]});
  await call("PUT",SCHOOL,200,newer,admin);
  await call("PUT",path,409,adopt,teacher);
  assert.deepEqual(await screen(),before);
  const approved=adoptionRequest(await read());
  await call("PUT",path,200,approved,teacher);
  const applied=await read();
  assert.equal(applied.appliedSchoolRevision,2);
  assert.deepEqual(applied.notes,[classNote,newer.notes[1]]);
  assert.deepEqual(applied.terms,approved.terms);
  assert.equal((await screen()).displayRevision,before.displayRevision+1);
  assert(!JSON.stringify(await screen()).includes("学校新备注"));
  // Legacy editors omit notes. Existing local and inherited notes must survive.
  await call("PUT",path,200,op({calendarRevision:applied.calendarRevision,terms:applied.terms}),teacher);
  assert.deepEqual(await read(),applied);
  const update=op({terms:first.terms,schoolCalendarRevision:2,notes:first.notes});
  await call("PUT",SCHOOL,200,update,admin);
  assert.deepEqual((await read()).schoolPreview.notes,[classNote,first.notes[1]]);
  const {json:created}=await call("POST","/admin/classes",201,op({name:"虚构新班"}),admin);
  await call("PUT","/admin/classes/"+created.classId+"/members/homeroom",200,op({role:"homeroom"}),admin);
  const newClass=(await call("GET","/classes/"+created.classId+"/calendar",200,undefined,teacher)).json;
  assert.deepEqual(newClass.terms,[]);
  assert.equal(newClass.appliedSchoolRevision,0);
  assert.deepEqual(newClass.schoolPreview.terms,first.terms);
});

test("school calendar: invalid notes and incompatible term changes never alter class history",async t=>{
  const {call,login}=await mock(t);
  const admin=await login("schoolAdmin"),teacher=await login("homeroom");
  const path=CLASS+"/calendar";
  const read=async()=>(await call("GET",path,200,undefined,teacher)).json;
  const before=await read();
  const note=schoolExample.notes[1];
  for (const notes of [[note,note],[{...note,text:" "}],[{...note,text:"注".repeat(201)}],[{...note,date:"2026-02-29"}]]) {
    await call("PUT",SCHOOL,422,op({schoolCalendarRevision:0,terms:[],notes}),admin);
    await call("PUT",path,422,op({...before,notes}),teacher);
  }
  const terms=[{...schoolExample.terms[0],firstMonday:"2026-09-07"}];
  await call("PUT",SCHOOL,200,op({schoolCalendarRevision:0,terms,notes:[note]}),admin);
  const blocked=await read();
  assert.match(blocked.schoolPreview.conflicts.join(""),/学期/);
  await call("PUT",path,422,adoptionRequest(blocked),teacher);
  assert.deepEqual(await read(),blocked);
  assert.equal(blocked.calendarRevision,before.calendarRevision);
  assert.deepEqual(blocked.terms,before.terms);
});

const NOTICES=CLASS+"/announcements";
const CONFIRM="/device/announcements/confirm";
const ALERTS="/device/display?announcements=1";
const fields={title:"家长会安排",body:"下午五点\n到教室集合。",priority:"normal",pinned:false,startDate:DAY,endDate:DAY};
const sendNotice=(values={})=>op({...fields,action:"create",...values});
const changeNotice=(item,values={})=>op({...fields,action:"update",id:item.id,revision:item.revision,...values});

test("announcements: ordinary posts by assigned teachers, atomic batch and per-item edit permissions", async t=>{
  const {call,login}=await mock(t);
  const admin=await login("schoolAdmin"),lead=await login("homeroom"),teacher=await login("crossClass");
  const read=async(path=CLASS)=>(await call("GET",path+"/announcements",200,undefined,teacher)).json;
  const original=await read(),other=await read(B);
  const batch=sendNotice({additionalClassIds:["class-b"]});
  await call("POST",NOTICES,403,batch,admin);
  await call("POST",NOTICES,403,batch,lead);
  await call("POST",B+"/announcements",403,sendNotice({priority:"important",additionalClassIds:["class-a"]}),teacher);
  await call("POST",NOTICES,403,sendNotice({pinned:true}),teacher);
  await call("POST",NOTICES,422,sendNotice({additionalClassIds:["class-a"]}),teacher);
  await call("POST",NOTICES,422,sendNotice({additionalClassIds:["class-b","class-b"]}),teacher);
  for (const invalid of [{priority:"urgent"},{title:"  "},{body:" "},{endDate:"2026-12-15"},
    {startDate:"2026-12-15"},{startDate:"2026-12-17"},{body:"a".repeat(301)},{title:"x\ny"},
    {body:"a\u0000b"},{title:"\ud800"},{authorId:"other"},{action:"withdraw"}])
    await call("POST",NOTICES,422,sendNotice(invalid),teacher);
  assert.deepEqual(await read(),original);
  assert.deepEqual(await read(B),other);
  const {json:first}=await call("POST",NOTICES,200,batch,teacher);
  const [item]=first.items;
  assert.equal(item.authorId,"crossClass");
  assert.equal(item.authorName,seed.credentials.crossClass.username);
  assert.equal(first.announcementRevision,1);
  const copy=await read(B);
  assert.notEqual(copy.items[0].id,item.id);
  assert.deepEqual((await call("POST",NOTICES,200,batch,teacher)).json,first);
  assert.deepEqual((await call("GET",CLASS+"/operations/"+batch.operationId,200,undefined,teacher)).json.result,first);
  await call("POST",NOTICES,409,{...batch,title:"冲突"},teacher);
  await call("POST",NOTICES,403,changeNotice(item,{priority:"important"}),teacher);
  await call("POST",NOTICES,422,changeNotice(item,{additionalClassIds:["class-b"]}),teacher);
  const pin=()=>op({id:item.id,revision:1,action:"pin",pinned:true});
  await call("POST",NOTICES,403,pin(),teacher);
  const {json:pinned}=await call("POST",NOTICES,200,pin(),lead);
  assert.equal(pinned.items[0].revision,2);
  assert.equal(pinned.items[0].contentRevision,1);
  await call("POST",NOTICES,409,changeNotice(item,{pinned:true}),teacher);
  await call("POST",NOTICES,403,changeNotice(pinned.items[0]),teacher);
  const {json:edited}=await call("POST",NOTICES,200,changeNotice(pinned.items[0],{title:"新标题",pinned:true}),teacher);
  assert.equal(edited.items[0].contentRevision,2);
  await call("POST",NOTICES,200,op({id:item.id,revision:3,action:"withdraw"}),teacher);
  assert.equal((await read()).items[0].withdrawn,true);
  await call("POST",NOTICES,409,changeNotice((await read()).items[0]),lead);
  const {json:otherPost}=await call("POST",NOTICES,200,sendNotice(),lead);
  await call("POST",NOTICES,403,changeNotice(otherPost.items[0]),teacher);
  await call("POST",NOTICES,403,op({id:otherPost.items[0].id,revision:1,action:"withdraw"}),teacher);
  assert.deepEqual(copy,await read(B));
  const grant="/admin/classes/class-a/members/crossClass";
  await call("PUT",grant,200,op({role:"coHomeroom"}),admin);
  const upgraded=changeNotice(otherPost.items[0],{priority:"important",pinned:true});
  const {json:important}=await call("POST",NOTICES,200,upgraded,teacher);
  assert.equal(important.items[0].contentRevision,2);
  await call("DELETE",grant,200,op(),admin);
  await call("GET",NOTICES,403,undefined,teacher);
  await call("POST",NOTICES,403,upgraded,teacher);
  await call("POST",B+"/announcements",403,sendNotice({additionalClassIds:["class-a"]}),teacher);
  assert.deepEqual(copy,await read(B));
});

test("announcements: separate legacy, projection and manual receipts, stale content and scope", async t=>{
  const {call,login,pair,advance,socket}=await mock(t);
  const lead=await login("homeroom"),teacher=await login("crossClass");
  const {identity,binding}=await pair(lead),second=await pair(lead,CLASS,"另一台"),other=await pair(teacher,B);
  const read=async()=>(await call("GET",NOTICES,200,undefined,teacher)).json;
  const screen=async(device=identity,path=ALERTS)=>(await call("GET",path,200,undefined,device)).json;
  const {bindingId,generation}=binding;
  const ack=(displayRevision,announcementRevision)=>op({bindingId,generation,displayRevision,status:"applied",announcementRevision});
  assert.equal((await screen()).announcements,undefined);
  const {json:board}=await call("POST",NOTICES,200,sendNotice({priority:"important",endDate:""}),lead);
  const [{id,contentRevision}]=board.items;
  const confirmation=()=>op({id,contentRevision});
  assert.equal((await screen(identity,"/device/display")).announcements,undefined);
  assert.equal((await screen(other.identity)).announcements,undefined);
  await call("GET","/device/display?announcements=2",422,undefined,identity);
  const {announcements,displayRevision}=await screen();
  assert.deepEqual(announcements,{announcementRevision:1,items:[{...fields,priority:"important",id,contentRevision,
    endDate:"",updatedAt:board.items[0].updatedAt}]});
  await call("POST","/device/applied",200,ack(displayRevision),identity);
  assert.equal((await read()).devices[0].appliedRevision,null);
  await call("POST","/device/applied",409,ack(displayRevision-1,1),identity);
  await call("POST","/device/applied",409,ack(displayRevision,2),identity);
  await call("POST","/device/applied",200,ack(displayRevision,1),identity);
  const delivered=await read();
  assert.equal(delivered.devices[0].appliedRevision,1);
  assert.equal(delivered.devices[1].appliedRevision,null);
  assert.deepEqual(delivered.devices[0].confirmations,[]);
  await call("POST",CONFIRM,403,confirmation(),lead);
  await call("POST",CONFIRM,404,confirmation(),other.identity);
  const {ws,message}=await socket(lead);
  ws.send(JSON.stringify({type:"subscribe",classIds:["class-a"]}));
  assert.equal((await message()).type,"subscribed");
  const notification=message();
  const request=confirmation();
  const {json:seen}=await call("POST",CONFIRM,200,request,identity);
  assert.equal((await notification).type,"devices.changed");
  ws.terminate();
  advance(3000);
  assert.deepEqual((await call("POST",CONFIRM,200,request,identity)).json,seen);
  assert.deepEqual((await call("POST",CONFIRM,200,confirmation(),identity)).json,seen);
  assert.deepEqual((await read()).devices[0].confirmations,[seen]);
  assert.deepEqual((await read()).devices[1].confirmations,[]);
  assert.equal((await screen()).displayRevision,displayRevision);
  await call("POST",CONFIRM,200,confirmation(),second.identity);
  const {json:pinned}=await call("POST",NOTICES,200,op({action:"pin",id,revision:1,pinned:true}),lead);
  assert.equal(pinned.items[0].contentRevision,1);
  assert.deepEqual(pinned.devices[0].confirmations,[seen]);
  const change=changeNotice(pinned.items[0],{priority:"important",pinned:true,endDate:"2026-12-17"});
  const {json:changed}=await call("POST",NOTICES,200,change,lead);
  assert.equal(changed.items[0].contentRevision,2);
  assert(changed.devices.every(device=>!device.confirmations.length));
  await call("POST",CONFIRM,409,confirmation(),identity);
  await call("POST",CONFIRM,200,op({id,contentRevision:2}),identity);
  await call("POST",NOTICES,200,op({action:"withdraw",id,revision:3}),lead);
  assert.deepEqual((await screen()).announcements,{announcementRevision:4,items:[]});
  await call("POST",CONFIRM,409,op({id,contentRevision:2}),identity);
});

test("announcements: future and expired alerts, stable projections across midnight, capacity recovery",async t=>{
  const {call,login,pair,advance}=await mock(t);
  const lead=await login("homeroom");
  const {identity}=await pair(lead);
  const screen=async()=>(await call("GET",ALERTS,200,undefined,identity)).json.announcements;
  const {json:first}=await call("POST",NOTICES,200,sendNotice({priority:"important",startDate:"2026-12-17",endDate:"2026-12-17"}),lead);
  const confirm=()=>op({id:first.items[0].id,contentRevision:1});
  await call("POST",CONFIRM,422,confirm(),identity);
  const {json:normal}=await call("POST",NOTICES,200,sendNotice(),lead);
  await call("POST",CONFIRM,422,op({id:normal.items[0].id,contentRevision:1}),identity);
  for (let i=2;i<100;i++) await call("POST",NOTICES,200,sendNotice(),lead);
  await call("POST",NOTICES,422,sendNotice(),lead);
  const before=await screen();
  assert.equal(before.items.length,100);
  advance(86_400_000);
  assert.deepEqual(await screen(),before);
  await call("POST",CONFIRM,200,confirm(),identity);
  const {json:next}=await call("POST",NOTICES,200,sendNotice({startDate:"2026-12-17",endDate:""}),lead);
  assert.equal(next.items.length,101);
  assert.equal((await screen()).items.length,2);
  advance(86_400_000);
  await call("POST",CONFIRM,422,confirm(),identity);
});

const attendancePath=CLASS+"/attendance";
const enableAttendance=()=>op({type:"enable",rosterRevision:1,attendanceRevision:0,date:DAY});
const periodEdit=(...entries)=>({marked:true,entries});
const attendanceEdit=(attendanceRevision,edits)=>op({type:"save",rosterRevision:1,date:DAY,attendanceRevision,...edits});

test("attendance activation is explicit, guarded and retires legacy sources without changing old display requests",async t=>{
  const {call,login,pair}=await mock(t);
  const teacher=await login("homeroom");
  const viewer=await login("crossClass");
  const {binding,identity}=await pair(teacher);
  const show=async(suffix="?attendance=1")=>(await call("GET","/device/display"+suffix,200,undefined,identity)).json;
  const devices=async()=>(await call("GET",CLASS+"/devices",200,undefined,teacher)).json;
  const report=()=>op({bindingId:binding.bindingId,generation:binding.generation,date:DAY,rosterRevision:1,
    attendanceRevision:1,observedAt:seed.clock,complete:true,leaveStudentIds:["a-01"]});
  await call("PUT","/device/today-leave",200,report(),identity);
  assert.equal((await show()).attendance,undefined);
  assert.equal((await devices()).devices[0].leaveSource,true);
  await call("POST",attendancePath,403,enableAttendance(),viewer);
  await call("POST",attendancePath,409,{...enableAttendance(),rosterRevision:0},teacher);
  await call("POST",attendancePath,409,{...enableAttendance(),date:"2026-12-15"},teacher);
  await call("POST",attendancePath,422,attendanceEdit(0,{morning:periodEdit()}),teacher);
  const enable=enableAttendance();
  const {json:active}=await call("POST",attendancePath,200,enable,teacher);
  assert.equal(active.enabledOn,DAY);
  assert.equal(active.expectedCount,49);
  assert.equal(active.morning.marked,false);
  assert.equal(active.morning.presentCount,0);
  assert.deepEqual((await call("GET",attendancePath+"?date=2026-12-15",200,undefined,teacher)).json.students,[]);
  assert.deepEqual((await call("POST",attendancePath,200,enable,teacher)).json,active);
  assert.deepEqual((await call("GET",attendancePath,200,undefined,viewer)).json,active);
  assert.equal((await call("GET",B+"/attendance",200,undefined,viewer)).json.enabled,false);
  assert.equal((await devices()).attendanceEnabled,true);
  assert.equal((await devices()).devices[0].leaveSource,false);
  await call("PUT",CLASS+"/devices/leave-source",422,op({bindingId:binding.bindingId}),teacher);
  await call("PUT","/device/today-leave",403,report(),identity);
  assert.equal((await show("")).attendance,undefined);
  assert.deepEqual((await show()).attendance.leaveRanking,[]);
  assert.equal((await call("GET","/device/context",200,undefined,identity)).json.isLeaveSource,false);
  const leave=(await call("GET",CLASS+"/duty/leave?date="+DAY+"&studentId=a-01",200,undefined,teacher)).json;
  assert.equal(leave.state,"unknown");
});

test("device exact-number registration is atomic, private, revision guarded and replayable",async t=>{
  const f=await mock(t);
  const {call,login,pair}=f;
  const teacher=await login("homeroom");
  const {binding,identity}=await pair(teacher);
  const {bindingId,generation}=binding;
  await call("POST",attendancePath,200,enableAttendance(),teacher);
  const device=(extra={})=>op({date:DAY,bindingId,generation,rosterRevision:1,attendanceRevision:1,
    number:"01",period:"afternoon",status:"late",...extra});
  const post=async(body,expected)=>(await call("POST","/device/attendance",expected,body,identity)).json;
  const read=async()=>(await call("GET",attendancePath,200,undefined,teacher)).json;
  const show=async()=>(await call("GET","/device/display?attendance=1",200,undefined,identity)).json.attendance;
  await post(device({number:"1"}),422);
  await post(device({period:"allDay"}),422);
  await post(device({generation:2}),409);
  await post(device({rosterRevision:0}),409);
  await post(device({date:"2026-12-15"}),409);
  await call("POST","/device/attendance",403,device(),teacher);
  const body=device();
  const saved=await post(body,200);
  assert.equal(saved.name,"李明");
  assert.equal(saved.attendanceRevision,2);
  assert.deepEqual(await post(body,200),saved);
  assert.deepEqual((await call("GET","/device/operations/"+body.operationId,200,undefined,identity)).json.result,saved);
  await post({...body,status:"leave"},409);
  await post(device(),409);
  const allDay={attendanceRevision:2,status:"leave",period:"allDay"};
  await post(device(allDay),422);
  assert.equal((await read()).morning.marked,false);
  await post(device({...allDay,number:"02"}),200);
  const result=await read();
  assert.equal(result.history.length,2);
  assert.equal(result.history[0].actor.bindingId,bindingId);
  assert.equal(result.morning.presentCount,48);
  assert.equal(result.afternoon.presentCount,48);
  assert.equal(result.afternoon.lateCount,1);
  assert.equal(result.afternoon.leaveCount,1);
  const display=await show();
  assert.deepEqual(display.leaveRanking,[{name:"虚构学生02",count:1}]);
  assert.deepEqual(display.lateRanking,[{name:"李明",count:1}]);
  assert.deepEqual(Object.keys(display.afternoon.entries[0]).sort(),["name","status"]);
  assert(!/studentId|number|note|students|history/.test(JSON.stringify(display)));
  const restarted=await f.restart();
  assert.deepEqual((await restarted.call("GET",attendancePath,200,undefined,await restarted.login("homeroom"))).json,result);
});

test("duty verifies both periods, invalidates a stale challenge and retains the recorded half day",async t=>{
  const f=await mock(t);
  const {call,login,pair}=f;
  const teacher=await login("homeroom");
  const {identity}=await pair(teacher);
  await published(f,teacher);
  const studentId="a-01";
  const leave=async()=>(await call("GET","/device/duty/leave?date="+DAY+"&studentId="+studentId,200,undefined,identity)).json;
  const skip=async()=>op({type:"skip",date:DAY,studentId,guard:(await call("GET","/device/context",200,undefined,identity)).json.day.guard});
  await call("POST",attendancePath,200,enableAttendance(),teacher);
  const write=async(rev,edits)=>call("POST",attendancePath,200,attendanceEdit(rev,edits),teacher);
  const entry={studentId,status:"leave",note:"虚构备注"};
  await write(1,{morning:periodEdit()});
  assert.equal((await leave()).state,"unknown");
  await write(2,{afternoon:periodEdit(entry)});
  assert.deepEqual((await leave()).leavePeriods,["afternoon"]);
  const body=await skip();
  const {json:challenge}=await call("POST",CLASS+"/duty/actions",409,body,teacher);
  assert.equal(challenge.code,"LEAVE_PRESENT");
  assert.deepEqual(challenge.leavePeriods,["afternoon"]);
  await write(3,{morning:periodEdit(entry)});
  assert.deepEqual((await leave()).leavePeriods,["morning","afternoon"]);
  await call("POST",CLASS+"/duty/actions",409,{...body,...op(),challengeId:challenge.challengeId},teacher);
  await write(4,{morning:periodEdit({...entry,status:"late"}),afternoon:periodEdit()});
  assert.equal((await leave()).state,"clear");
  await call("POST",CLASS+"/duty/actions",200,await skip(),teacher);
  await write(5,{morning:{marked:false,entries:[]}});
  assert.equal((await leave()).state,"unknown");
});

test("attendance history snapshots survive corrections, number reuse and ranking-window expiry",async t=>{
  const {call,login,pair,advance}=await mock(t);
  let teacher=await login("homeroom");
  const {identity,binding}=await pair(teacher);
  const read=async(path="")=>(await call("GET",attendancePath+path,200,undefined,teacher)).json;
  const save=async(rev,edits,expected=200)=>(await call("POST",attendancePath,expected,attendanceEdit(rev,edits),teacher)).json;
  const display=async()=>(await call("GET","/device/display?attendance=1",200,undefined,identity)).json.attendance;
  const roster=structuredClone(seed.classes[0].students);
  roster[1].name=roster[0].name;
  await call("PUT",CLASS+"/roster",200,op({rosterRevision:1,students:roster}),teacher);
  await call("POST",attendancePath,200,{...enableAttendance(),rosterRevision:2},teacher);
  const leave={studentId:"a-01",status:"leave"};
  const late={studentId:"a-02",status:"late"};
  await save(1,{rosterRevision:2,date:"2026-12-15",morning:periodEdit(),reason:"补录"},422);
  await save(1,{rosterRevision:2,date:"2026-12-17",morning:periodEdit()},422);
  await save(1,{rosterRevision:2,morning:periodEdit(leave,leave)},422);
  await save(1,{rosterRevision:2,morning:{marked:false,entries:[leave]}},422);
  await save(1,{rosterRevision:2,afternoon:periodEdit({studentId:"b-01",status:"leave"})},422);
  const morning=periodEdit(leave,late);
  const recorded=await save(1,{rosterRevision:2,morning,afternoon:morning});
  assert.equal(recorded.history.length,1);
  roster[0].number="100";
  roster[0].name="虚构新姓名";
  roster[2].number="01";
  await call("PUT",CLASS+"/roster",200,op({rosterRevision:2,students:roster}),teacher);
  assert.equal((await read()).students[0].number,"01");
  const {bindingId,generation}=binding;
  await call("POST","/device/attendance",422,op({date:DAY,bindingId,generation,rosterRevision:3,
    attendanceRevision:2,number:"01",period:"morning",status:"late"}),identity);
  advance(86_400_000);
  teacher=await login("homeroom");
  assert.equal((await read()).morning.marked,false);
  assert.equal((await read()).students[0].number,"100");
  const historical=await read("?date="+DAY);
  assert.equal(historical.students[0].number,"01");
  assert.equal(historical.rosterRevision,3);
  await save(2,{rosterRevision:3,morning:periodEdit(),reason:"   "},422);
  const correction=await save(2,{rosterRevision:3,morning:periodEdit({...leave,status:"late"},late),reason:"核实上午为迟到"});
  assert.equal(correction.history.length,2);
  assert.equal(correction.history[0].morning.leaveCount,1);
  assert.equal(correction.history[1].reason,"核实上午为迟到");
  assert.equal(correction.history[1].actor.teacherId,"homeroom");
  assert.equal(correction.morning.entries[0].name,"李明");
  assert.equal(correction.afternoon.leaveCount,1);
  const totals=await read("/history?from="+DAY+"&to="+DAY);
  assert.equal(totals.days.length,1);
  assert.equal(totals.students.length,2);
  assert.deepEqual(totals.students.map(s=>[s.studentId,s.lateCount,s.leaveCount]),[["a-01",1,1],["a-02",1,0]]);
  const filtered=await read("/history?studentId=a-02");
  assert.equal(filtered.students.length,1);
  assert.equal(filtered.days[0].afternoon.entries.length,1);
  await call("GET",attendancePath+"/history?from=2024-01-01&to="+DAY,422,undefined,teacher);
  advance(88*86_400_000);
  assert.equal((await display()).lateRanking.length,2);
  advance(86_400_000);
  assert.equal((await display()).lateRanking.length,0);
  teacher=await login("homeroom");
  assert.deepEqual(await read("/history?from="+DAY+"&to="+DAY),totals);
});

test("attendance co-homeroom authority is rechecked on replay and both device rankings are capped",async t=>{
  const {call,login,pair}=await mock(t);
  const admin=await login("schoolAdmin");
  const teacher=await login("homeroom");
  const other=await login("crossClass");
  const membership="/admin/classes/class-a/members/crossClass";
  await call("PUT",membership,200,op({role:"coHomeroom"}),admin);
  await call("POST",attendancePath,200,enableAttendance(),other);
  const {identity}=await pair(teacher);
  assert.equal((await call("GET","/device/context",200,undefined,identity)).json.isLeaveSource,false);
  const edit=status=>periodEdit(...seed.classes[0].students.map(({studentId})=>({studentId,status})));
  const body=attendanceEdit(1,{morning:edit("late"),afternoon:edit("leave")});
  await call("POST",attendancePath,200,body,other);
  const {attendance}= (await call("GET","/device/display?attendance=1",200,undefined,identity)).json;
  assert.equal(attendance.lateRanking.length,20);
  assert.equal(attendance.leaveRanking.length,20);
  assert.equal(attendance.morning.presentCount,49);
  assert.equal(attendance.afternoon.presentCount,0);
  await call("PUT",membership,200,op({role:"subject"}),admin);
  await call("POST",attendancePath,403,body,other);
  await call("GET",CLASS+"/operations/"+body.operationId,404,undefined,other);
  await call("GET",attendancePath+"/history",200,undefined,other);
});

test("chime opt-in for normal and important posts, compatibility and receipt stability", async t=>{
  const {call,login,pair}=await mock(t);
  const lead=await login("homeroom"),teacher=await login("crossClass");
  const {identity}=await pair(lead);
  const post=async (data,user=lead)=>(await call("POST",NOTICES,200,data,user)).json;
  const screen=async (suffix="&chime=1")=>(await call("GET",ALERTS+suffix,200,undefined,identity)).json.announcements.items;
  await post(sendNotice(),teacher);
  assert.equal((await screen())[0].chime,undefined);
  const normal=await post(sendNotice({chime:true}),teacher);
  assert.equal((await screen())[0].chime,true);
  assert.equal((await screen(""))[0].chime,undefined);
  assert.equal((await screen("&speech=1"))[0].chime,undefined);
  await call("GET",ALERTS+"&chime=2",422,undefined,identity);
  await call("POST",NOTICES,422,sendNotice({chime:"true"}),teacher);
  await call("POST",NOTICES,422,op({action:"pin",id:normal.items[0].id,revision:1,pinned:true,chime:true}),lead);
  const important=await post(sendNotice({priority:"important",chime:true}));
  const [item]=important.items;
  assert.equal((await screen())[0].chime,true);
  const receipt=(await call("POST",CONFIRM,200,op({id:item.id,contentRevision:item.contentRevision}),identity)).json;
  const muted=await post(changeNotice(item,{priority:"important",chime:false}));
  assert.equal(muted.items[0].contentRevision,item.contentRevision);
  assert.equal(muted.items[0].revision,item.revision+1);
  assert.deepEqual(muted.devices[0].confirmations,[receipt]);
  assert.equal((await screen())[0].chime,undefined);
});

test("legacy clients cannot opt into speech and withdrawn notices can be archived without republishing", async t=>{
  const {call,login,pair}=await mock(t);
  const lead=await login("homeroom"),teacher=await login("crossClass");
  const {identity}=await pair(lead);
  const post=async(data,status=200,user=lead)=>(await call("POST",NOTICES,status,data,user)).json;
  await post(sendNotice({speak:true}),422);
  await post(sendNotice({priority:"important",speak:true}),422);
  const created=await post(sendNotice({priority:"important",speak:false}));
  assert.equal(created.items[0].speak,undefined);
  const item=created.items[0];
  const screen=async suffix=>(await call("GET",ALERTS+suffix,200,undefined,identity)).json.announcements.items;
  assert.equal((await screen(""))[0].speak,undefined);
  assert.equal((await screen("&speech=1"))[0].speak,undefined);
  const change=(action,revision)=>op({action,id:item.id,revision});
  await post(change("archive",1),409);
  const removed=await post(change("withdraw",1));
  await post(change("archive",2),403,teacher);
  const archive=change("archive",2),result=await post(archive);
  assert.equal(result.items.length,0);
  assert.equal(result.displayRevision, removed.displayRevision);
  assert.deepEqual(await post(archive),result);
  await post(sendNotice());
  const page=(await call("GET",NOTICES+"?archivePage=1",200,undefined,teacher)).json;
  assert.equal(page.archiveTotal,1);
  assert.equal(page.items[0].archived,true);
  assert.equal(page.items[0].id,item.id);
  assert.equal((await screen("&speech=1")).length,1);
});

test("18:00 campus duty credits only the displayed substitute, even on leave, and never replays a reversal",async t=>{
  const f=await mock(t);
  const {call,login,pair,advance}=f;
  const teacher=await login("homeroom");
  const {binding,identity}=await pair(teacher);
  const plan=structuredClone(seed.plans.weekly);
  plan.groups[2].leadership={policy:"rotate"};
  await published(f,teacher,CLASS,plan);
  const display=async(query="")=>(await call("GET","/device/display"+query,200,undefined,identity)).json.days;
  const projected=async()=>(await display("?dutyLeaders=1"))[0];
  assert.equal((await display())[0].members[0].studentId,undefined);
  assert.equal((await display("?dutyLeaders=1"))[1].members[0].leaderCount,undefined);
  const d=await projected();
  const nominated=d.members[1].studentId;
  assert(d.actualStudentId && d.actualStudentId!==nominated);
  assert.equal(d.members[1].leaderCount,0);
  advance(8*3600_000-1);
  await call("PUT","/device/today-leave",200,op({bindingId:binding.bindingId,generation:binding.generation,date:DAY,
    rosterRevision:1,attendanceRevision:1,observedAt:f.stamp(),complete:true,leaveStudentIds:[nominated]}),identity);
  const day=await firstDay(call,teacher);
  assert(day.autoConfirmPending);
  const request=op({date:DAY,type:"nominate",guard:day.guard,groupId:d.groupId,actualStudentId:nominated});
  const path="/device/duty/actions";
  await call("POST",path,422,{...request,operationId:"foreign",actualStudentId:"outside"},identity);
  const result=await call("POST",path,200,request,identity);
  assert.deepEqual((await call("POST",path,200,request,identity)).json,result.json);
  await call("POST",path,409,{...request,operationId:"stale"},identity);
  assert.equal((await projected()).actualStudentId,nominated);
  assert.equal((await projected()).members[1].leaderCount,0);
  advance(1);
  const [auto,ctx]=await Promise.all([firstDay(call,teacher),projected()]);
  assert(auto.service.automatic && auto.serviceConfirmed && !auto.autoConfirmPending);
  assert.equal(ctx.members[1].leaderCount,1);
  assert.equal(ctx.members[0].leaderCount,0);
  assert.equal(ctx.actualStudentId,nominated);
  await call("POST",path,422,{...request,operationId:"done",guard:auto.guard},identity);
  const events=(await call("GET",CLASS+"/duty/records?termId=term-a&type=confirm",200,undefined,teacher)).json.items;
  assert.equal(events.length,1);
  assert.equal(events[0].actor.kind,"system");
  assert.equal(events[0].fact.verification,"automatic");
  assert(events[0].fact.substitute);
  assert.equal(events[0].fact.actual.studentId,nominated);
  await call("POST",CLASS+"/duty/actions",200,op({type:"undoService",date:DAY,guard:auto.guard,eventId:auto.service.eventId}),teacher);
  assert.equal((await projected()).members[1].leaderCount,0);
  const reloaded=await f.restart();
  const owner=await reloaded.login("homeroom");
  assert.equal((await firstDay(reloaded.call,owner)).service,null);
  reloaded.advance(86400_000);
  assert.equal((await firstDay(reloaded.call,owner)).service,null);
});

test("missed school cutoffs are applied chronologically and skip closures, unassigned leaders and weekends",async t=>{
  const f=await mock(t);
  const owner=await f.login("homeroom");
  const plan=structuredClone(seed.plans.weekly);
  plan.groups[2].leadership={policy:"rotate"};
  plan.groups[3].leadership={policy:"fixed",captainId:null};
  await published(f,owner,CLASS,plan);
  await putCalendar(f.call,owner,terms=>terms[0].exceptions.push({date:"2026-12-18",type:"cancel"}));
  const previous=await firstDay(f.call,owner);
  f.advance(7*86400_000);
  const next=await firstDay(f.call,owner,"2026-12-23");
  assert.equal(next.actualStudentId,previous.members[1].studentId);
  const events=(await f.call("GET",CLASS+"/duty/records?termId=term-a&type=confirm",200,undefined,owner)).json.items;
  assert.deepEqual(events.map(e=>e.date),["2026-12-22","2026-12-21",DAY]);
  assert((await firstDay(f.call,owner)).service.automatic);
});

test("batch increases are atomic across students, idempotent, and reject a stale previous count",async t=>{
  const f=await mock(t);
  const owner=await f.login("homeroom");
  const state=async()=>(await f.call("GET",CLASS+"/duty/plan",200,undefined,owner)).json;
  const counterRevision=(await state()).revisions.counterRevision;
  const entries=["a-01","a-02","a-03"].map(studentId=>({studentId,previous:0,next:1}));
  const {body,result}=await published(f,owner,CLASS,seed.plans.weekly,{counterAdjustment:{type:"set",counterRevision,entries}});
  assert.deepEqual((await f.call("PUT",CLASS+"/duty/plan",200,body,owner)).json,result);
  const current=await state();
  assert.deepEqual(current.counts.map(row=>row.count),[1,1,1]);
  const guard={...body.guard,planRevision:current.revisions.planRevision};
  await f.call("PUT",CLASS+"/duty/plan",409,op({guard,plan:body.plan,effectiveFrom:DAY,
    counterAdjustment:{type:"set",counterRevision:current.revisions.counterRevision,
      entries:[{studentId:"a-01",previous:1,next:2},entries[1]]}}),owner);
  assert.deepEqual((await state()).counts,current.counts);
});

test("device nomination fills a missing fixed captain only today and keeps old projections unchanged",async t=>{
  const f=await mock(t);
  const owner=await f.login("homeroom");
  const {identity}=await f.pair(owner);
  const plan=structuredClone(seed.plans.weekly);
  plan.groups[2].leadership={policy:"fixed",captainId:null};
  await published(f,owner,CLASS,plan);
  const context=async()=>(await f.call("GET","/device/context",200,undefined,identity)).json.day;
  const pending=await context();
  assert.equal(pending.actualStudentId,null);
  const actualStudentId=pending.members[1].studentId;
  await f.call("POST","/device/duty/actions",200,op({type:"nominate",date:DAY,
    guard:pending.guard,groupId:pending.group.groupId,actualStudentId}),identity);
  assert.equal((await context()).actualStudentId,actualStudentId);
  assert.equal((await context()).autoConfirmPending,undefined);
  f.advance(8*3600_000);
  const confirmed=await context();
  assert.equal(confirmed.actualStudentId,actualStudentId);
  assert.equal(confirmed.serviceConfirmed,true);
  assert.equal(confirmed.service.automatic,undefined);
  assert.equal((await firstDay(f.call,owner)).service.automatic,true);
  assert.equal((await firstDay(f.call,owner,"2026-12-23")).actualStudentId,null);
  const state=(await f.call("GET",CLASS+"/duty/plan",200,undefined,owner)).json;
  assert.deepEqual(state.plan,plan);
  assert.deepEqual(state.counts,[{studentId:actualStudentId,count:1}]);
});
