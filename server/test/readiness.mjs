// Dedicated local fixture. Never use a configured campus or an existing database.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import {Pool} from "pg";
import {migrate} from "../dist/migrate.js";
import {startCampus} from "../dist/main.js";
import {passwords} from "../dist/passwords.js";
import {addDays} from "../../contracts/phase10/rules.mjs";

const fixtures = async name => JSON.parse(await readFile(new URL(
  "../../contracts/phase10/fixtures/" + name + ".json",import.meta.url),"utf8"));
const {classes:[{students}],plans} = await fixtures("campus");
const examples = await fixtures("examples");
const example = schema => examples.find(e=>e.schema===schema).value;
const first="2026-03-02", second="2026-08-31", today=addDays(second,137);
const terms=[first,second].map((firstMonday,i)=>({
  termId:"t"+i,name:"虚构学期"+i,firstMonday,weeks:20,exceptions:[]
}));
const school="local-fixture", teacherId=randomUUID(), password=randomUUID();
const origin="https://readiness.test";
const probe=createServer();
probe.listen(0,"127.0.0.1");
await once(probe,"listening");
const {port}=probe.address();
await new Promise(resolve=>probe.close(resolve));
const dir=await mkdtemp(join(tmpdir(),"cw-readiness-"));
const key=randomUUID();
const pg=new EmbeddedPostgres({databaseDir:dir,user:"postgres",password:key,port,persistent:true,
  authMethod:"scram-sha-256",initdbFlags:["--locale=C","--encoding=UTF8"],
  postgresFlags:["-c","listen_addresses=127.0.0.1"],onLog:()=>{},onError:()=>{}});
let running=false,app,pool;
try {
  await pg.initialise();
  await pg.start();
  running=true;
  await pg.createDatabase("readiness");
  pool=new Pool({host:"127.0.0.1",port,user:"postgres",password:key,database:"readiness"});
  await migrate(pool);
  await pool.query("INSERT INTO school VALUES ($1,'Fixture','Asia/Shanghai')",[school]);
  await pool.query("INSERT INTO teacher VALUES ($1,$2,$3)",[school,teacherId,{
    teacherId,name:"Fixture",username:"fixture",schoolAdmin:true,active:true,disabled:false,
    password:passwords.hash(password),assignmentEpoch:[]
  }]);
  delete process.env.CW_DB_PASSWORD_FILE;
  Object.assign(process.env,{CW_DB_HOST:"127.0.0.1",CW_DB_USER:"postgres",CW_DB_PASSWORD:key,
    CW_DB_PORT:String(port),CW_DB_NAME:"readiness",CW_SCHOOL_ID:school,CW_ORIGIN:origin,
    CW_PORT:"0",CW_LISTEN:"127.0.0.1",CW_DEFAULTS:"{}"});
  app=await startCampus();
  let now=Date.parse(first+"T01:00Z");
  app.runtime.clock=()=>now;
  const root="http://127.0.0.1:"+app.server.address().port+"/api/v1";
  let user={};
  const request=async(path,body,method=body?"POST":"GET",auth=user)=>{
    const response=await fetch(root+path,{method,headers:{Origin:origin,...auth,
      ...body?{"Content-Type":"application/json"}:{}},signal:AbortSignal.timeout(30000),
      body:body && JSON.stringify({...body,operationId:randomUUID()})});
    const data=await response.json();
    assert(response.ok,path+" "+response.status+" "+data.reason);
    return data;
  };
  const login=async()=>{
    const response=await fetch(root+"/auth/login",{method:"POST",
      headers:{Origin:origin,"Content-Type":"application/json"},
      body:JSON.stringify({schoolId:school,username:"fixture",password})});
    assert.equal(response.status,200);
    user={Cookie:response.headers.get("set-cookie").split(";")[0],"X-CSRF-Token":(await response.json()).csrfToken};
  };
  await login();
  const rooms=[];
  for(let i=0;i<4;i++){
    const {classId}=await request("/admin/classes",{name:"虚构班"+i});
    const path="/classes/"+classId;
    await request("/admin"+path+"/members/"+teacherId,{role:"homeroom"},"PUT");
    await request(path+"/roster",{rosterRevision:0,students},"PUT");
    await request(path+"/calendar",{calendarRevision:0,terms},"PUT");
    await request(path+"/duty/plan",{plan:plans.weekly,effectiveFrom:first,
      guard:{rosterRevision:1,calendarRevision:1,planRevision:0}},"PUT");
    await request(path+"/attendance",{type:"enable",date:first,rosterRevision:1,attendanceRevision:0});
    await request(path+"/timetable",example("TimetableWrite"),"PUT");
    await request(path+"/countdowns",example("CountdownsWrite"),"PUT");
    await request(path+"/announcements",{...example("AnnouncementWrite"),startDate:first,endDate:"",title:"虚构通知"+i});
    rooms.push({classId,path});
  }
  // Fill two terms with synthetic exceptions. The service itself seals all intervening duty dates.
  const empty={marked:true,presentCount:students.length,leaveCount:0,lateCount:0,entries:[]};
  const rows=[];
  for(const term of terms) for(let day=0;day<140;day++){
    if(day%7>=5) continue;
    const date=addDays(term.firstMonday,day);
    const {studentId,number,name}=students[day%students.length];
    const half={...empty,presentCount:students.length-1,leaveCount:1,entries:[{
      studentId,number,name,status:"leave",note:"模拟请假"
    }]};
    rows.push({date,data:{students,history:[{actor:{kind:"teacher",teacherId},
      at:date+"T01:00:00.000Z",morning:half,afternoon:half}]}});
  }
  await pool.query("INSERT INTO attendance_day SELECT $1,c.id,r.date,r.data FROM class c CROSS JOIN jsonb_to_recordset($2) r(date text,data jsonb) WHERE c.school_id=$1",
    [school,JSON.stringify(rows)]);
  now=Date.parse(today+"T09:00Z");
  await login();
  const timings={};
  const measure=async(label,run)=>{
    const begin=performance.now();
    const result=await run();
    (timings[label]??=[]).push(performance.now()-begin);
    return result;
  };
  for(const room of rooms){
    const {path}=room;
    await request(path+"/roster");
    const deviceName="虚构教室",initiatorSecret=randomUUID();
    const pair=await request("/device/pairings",{deviceName,initiatorSecret},"POST",{});
    await request(path+"/pairings/approve",{code:pair.code,expectedDeviceName:deviceName});
    const device=await measure("exchange",()=>request("/device/pairings/exchange",
      {pairingId:pair.pairingId,initiatorSecret},"POST",{}));
    assert.equal(device.classId,room.classId);
    room.auth={Authorization:"Bearer "+device.deviceToken};
  }
  const display="/device/display?calendar=1&timetable=1&countdowns=1&announcements=1&attendance=1";
  for(let i=0;i<5;i++) {
    await Promise.all(rooms.map(async({path,auth,classId},index)=>{
      const check=await measure("display",()=>request(display,undefined,"GET",auth));
      assert.equal(check.classId,classId);
      assert.equal(check.announcements.items[0].title,"虚构通知"+index);
      assert(check.timetable.data && check.countdowns.events.length && check.days[0].groupName);
      assert.equal(check.calendar.terms.length,2);
      assert.equal(check.attendance.morning.leaveCount,1);
      assert(check.attendance.leaveRanking.length);
      const att=await measure("attendance",()=>request(path+"/attendance?date="+today));
      assert.equal(att.morning.presentCount,48);
      const duty=await measure("duty",()=>request(path+"/duty/days?from="+addDays(today,-4)+"&to="+today));
      assert(duty.days[0].sealed && !duty.days.at(-1).sealed);
    }));
  }
  const {path,auth}=rooms[0];
  const ctx=await request("/device/context",undefined,"GET",auth);
  assert.equal(ctx.classId,rooms[0].classId);
  assert.equal(ctx.day.guard.rosterRevision,1);
  assert.deepEqual(ctx.students.map(s=>[s.number,s.name]),students.map(s=>[s.number,s.name]));
  const initial=await request(path+"/duty/days?from="+first+"&to="+first);
  assert(initial.days[0].sealed && initial.days[0].group);
  const initialAtt=await request(path+"/attendance?date="+first);
  assert.equal(initialAtt.morning.leaveCount,1);
  const weekend=await request(path+"/attendance?date="+addDays(first,5));
  assert.equal(weekend.students.length,students.length);
  assert.equal(weekend.morning.marked,false);
  const history=await request(path+"/attendance/history?from="+first+"&to="+today);
  assert.equal(history.days.length,200);
  assert.equal(history.students.reduce((s,r)=>s+r.leaveCount,0),200);
  const stats=Object.fromEntries(Object.entries(timings).map(([label,values])=>{
    const sorted=values.toSorted((a,b)=>a-b);
    const pct=p=>Math.round(sorted[Math.ceil(p*sorted.length)-1]);
    return [label,{n:sorted.length,p50:pct(0.5),p95:pct(0.95),max:pct(1)}];
  }));
  console.log(JSON.stringify({classes:rooms.length,studentsPerClass:students.length,terms:terms.length,
    schoolDays:rows.length,requestMs:stats,nodeMaxRssMiB:Math.round(process.resourceUsage().maxRSS/1024)}));
} finally {
  await app?.stop();
  await pool?.end();
  if(running) await pg.stop();
  await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});
}
