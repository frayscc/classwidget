import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer} from "node:net";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import test from "node:test";
import EmbeddedPostgres from "embedded-postgres";
import {Pool} from "pg";
import WebSocket from "ws";
import {localMigrations, migrate, requireSchema} from "../dist/migrate.js";
import {startCampus} from "../dist/main.js";
import {digest} from "../../contracts/phase10/campus.mjs";

const seed=JSON.parse(await readFile(new URL("../../contracts/phase10/fixtures/campus.json",import.meta.url),"utf8"));
const examples=JSON.parse(await readFile(new URL("../../contracts/phase10/fixtures/examples.json",import.meta.url),"utf8"));
const day="2026-12-16";
const startClock=Date.parse(seed.clock);
const op=(fields={})=>({operationId:randomUUID(),...fields});
const origin="https://classwidget.test";
const password="Fictional-Campus-Admin-01";
const dateRange="/duty/days?from="+day+"&to="+day;
const planGuard=({rosterRevision,calendarRevision,planRevision})=>({rosterRevision,calendarRevision,planRevision});

async function freePort() {
  const server=createServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const {port}=server.address();
  await new Promise(resolve=>server.close(resolve));
  return port;
}

async function cli(env,args,input) {
  const child=spawn(process.execPath,["dist/cli.js",...args],{
    cwd:new URL("../",import.meta.url),env:{...process.env,...env},stdio:["pipe","pipe","pipe"]
  });
  let output="";
  child.stdout.on("data",chunk=>{output+=chunk;});
  child.stderr.on("data",chunk=>{output+=chunk;});
  child.stdin.end(input);
  const [code]=await once(child,"close");
  return {code,output};
}

async function checkUpgrade(pg, port, dbPassword) {
  // Reproduce the previous release's schema and a live duty record in a
  // separate database. A clean install alone would not exercise index creation
  // over existing operation IDs or migration-history checks.
  await pg.createDatabase("previous_campus");
  const previous=new Pool({host:"127.0.0.1",port,user:"postgres",password:dbPassword,database:"previous_campus"});
  try {
    const [first,second]=await localMigrations();
    assert.equal(first.name,"001_campus.sql");
    assert.equal(second.name,"002_timetable.sql");
    await previous.query("CREATE TABLE schema_migration (name text PRIMARY KEY, hash text NOT NULL, installed_at timestamptz NOT NULL DEFAULT now())");
    await previous.query(first.sql);
    await previous.query("INSERT INTO schema_migration(name,hash) VALUES($1,$2)",[first.name,first.hash]);
    await previous.query("INSERT INTO school VALUES ('s','Test School','Asia/Shanghai')");
    await previous.query("INSERT INTO class VALUES ('s','c','{}')");
    const fact={date:day,groupId:"g1",studentId:"a-01"};
    const id=JSON.stringify(["t","c",randomUUID()]);
    await previous.query("INSERT INTO duty_event VALUES ('s','c','event-1',$1)",[fact]);
    await previous.query("INSERT INTO operation_result VALUES ('s',$1,$2)",[id,{expires:startClock+60000,result:fact}]);
    // Advance to Phase 11, then upgrade with an existing published timetable.
    await previous.query(second.sql);
    await previous.query("INSERT INTO schema_migration(name,hash) VALUES($1,$2)",[second.name,second.hash]);
    const timetable={revision:1,publishedRevision:1,versions:[],data:examples.find(e=>e.schema==="TimetableWrite").value.data};
    await previous.query("INSERT INTO timetable VALUES ('s','c','current',$1)",[timetable]);
    await migrate(previous);
    await requireSchema(previous);
    assert.deepEqual((await previous.query("SELECT data FROM duty_event")).rows,[{data:fact}]);
    assert.deepEqual((await previous.query("SELECT data->'result' AS fact FROM operation_result WHERE id=$1",[id])).rows,[{fact}]);
    assert.deepEqual((await previous.query("SELECT data FROM timetable")).rows,[{data:timetable}]);
    assert.equal((await previous.query("SELECT * FROM countdowns")).rowCount,0);
    assert.equal((await previous.query("SELECT * FROM announcements")).rowCount,0);
    assert.equal((await previous.query("SELECT * FROM announcement_history")).rowCount,0);
    assert.equal((await previous.query("SELECT * FROM attendance_day")).rowCount,0);
  } finally {
    await previous.end();
  }
}

test("real PostgreSQL: migrations, tenant isolation, contract, concurrent writes, outbox, restart and rollback", {timeout:120_000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),"cw-campus-test-"));
  const port=await freePort();
  const dbPassword=randomUUID();
  const pg=new EmbeddedPostgres({databaseDir:dir,user:"postgres",password:dbPassword,port,persistent:true,
    authMethod:"scram-sha-256",initdbFlags:["--locale=C","--encoding=UTF8"],postgresFlags:["-c","listen_addresses=127.0.0.1"],
    onLog:()=>{},onError:message=>console.error(String(message))});
  let started=false;
  let app;
  let pool;
  t.after(async()=>{
    if (app) await app.stop();
    if (pool) await pool.end();
    if (started) await pg.stop();
    await rm(dir,{recursive:true,force:true});
  });
  await pg.initialise();
  await pg.start();
  started=true;
  await checkUpgrade(pg,port,dbPassword);
  await pg.createDatabase("campus");
  pool=new Pool({host:"127.0.0.1",port,user:"postgres",password:dbPassword,database:"campus"});
  await migrate(pool);
  await migrate(pool);
  const env={CW_DB_PORT:String(port),CW_DB_HOST:"127.0.0.1",CW_DB_NAME:"campus",CW_DB_USER:"postgres",
    CW_DB_PASSWORD:dbPassword,CW_LISTEN:"127.0.0.1",CW_PORT:"0",CW_ORIGIN:origin,
    CW_SCHOOL_ID:"test-school",CW_SCHOOL_NAME:"虚构测试学校",CW_BOOTSTRAP_USER:"admin"};
  const created=await cli(env,["bootstrap"],password);
  assert.equal(created.code,0,created.output);
  assert.notEqual((await cli(env,["bootstrap"],password)).code,0);
  assert.equal((await cli({...env,CW_SCHOOL_ID:"other-school"},["bootstrap"],password)).code,0);
  const prior=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
  Object.assign(process.env,env);
  t.after(()=>{for (const [key,value] of Object.entries(prior)) {
    if (value===undefined) delete process.env[key]; else process.env[key]=value;
  }});
  let time=startClock;
  async function launch() {
    const runtime=await startCampus();
    runtime.runtime.clock=()=>time;
    return runtime;
  }
  app=await launch();
  async function call(method,path,status,body,headers={}) {
    const url="http://127.0.0.1:"+app.server.address().port+"/api/v1"+path;
    const response=await fetch(url,{method,signal:AbortSignal.timeout(8000),
      headers:{Origin:origin,...headers,...body?{"Content-Type":"application/json"}:{}},
      ...body?{body:JSON.stringify(body)}:{}});
    const payload=response.status===204?null:await response.json();
    assert([status].flat().includes(response.status),JSON.stringify({method,path,expected:status,status:response.status,payload}));
    return {payload,response};
  }
  async function login(username="admin",schoolId=env.CW_SCHOOL_ID) {
    const {payload,response}=await call("POST","/auth/login",200,{schoolId,username,password});
    assert.match(response.headers.get("set-cookie"),/; Secure/);
    return {id:payload.teacherId, headers:{Cookie:response.headers.get("set-cookie").split(";")[0],"X-CSRF-Token":payload.csrfToken}};
  }
  await call("POST","/auth/login",401,{schoolId:"other-school",username:"admin",password});
  let admin=await login();
  const a=(await call("POST","/admin/classes",201,op({name:"虚构甲班"}),admin.headers)).payload.classId;
  const b=(await call("POST","/admin/classes",201,op({name:"虚构乙班"}),admin.headers)).payload.classId;
  const C="/classes/"+a, B="/classes/"+b;
  await call("GET",C+"/roster",403,undefined,admin.headers);
  await call("PUT","/admin/classes/"+a+"/members/"+admin.id,200,op({role:"homeroom"}),admin.headers);
  await call("PUT","/admin/classes/"+b+"/members/"+admin.id,200,op({role:"homeroom"}),admin.headers);
  const invited=(await call("POST","/admin/teachers",201,op({username:"viewer",name:"虚构任课教师"}),admin.headers)).payload;
  await call("PUT","/admin/classes/"+a+"/members/"+invited.teacherId,200,op({role:"subject"}),admin.headers);
  await call("POST","/auth/activate",200,{schoolId:env.CW_SCHOOL_ID,username:"viewer",password,activationCode:invited.activationCode});
  const viewer=await login("viewer");
  await call("GET",C+"/roster",200,undefined,viewer.headers);
  await call("GET",B+"/roster",403,undefined,viewer.headers);
  await call("GET",C+"/export",403,undefined,viewer.headers);
  const credentials=(await pool.query("SELECT data FROM teacher WHERE school_id=$1",[env.CW_SCHOOL_ID])).rows;
  assert(credentials.every(row=>row.data.password.startsWith("argon2id-v1$")&&!row.data.activationCode));
  const roster=seed.classes[0].students;
  const terms=seed.classes[0].terms;
  await call("PUT",C+"/roster",200,op({rosterRevision:0,students:roster}),admin.headers);
  await call("PUT",C+"/calendar",200,op({calendarRevision:0,terms}),admin.headers);
  const plan=structuredClone(seed.plans.weekly);
  plan.groups[2].leadership={policy:"least"};
  const readPlan=async()=> (await call("GET",C+"/duty/plan",200,undefined,admin.headers)).payload;
  const publish=async(guard=undefined,expected=200)=>call("PUT",C+"/duty/plan",expected,op({
    plan,effectiveFrom:day,guard:guard??planGuard((await readPlan()).revisions)
  }),admin.headers);
  await publish();
  const guard=planGuard((await readPlan()).revisions);
  const conflict=await Promise.all([publish(guard,[200,409]),publish(guard,[200,409])]);
  assert.deepEqual(conflict.map(r=>r.response.status).sort(),[200,409]);

  async function bind(path) {
    const deviceName=path===C?"虚构甲班设备":"虚构乙班设备";
    const secret=randomUUID()+randomUUID();
    const {payload:start}=await call("POST","/device/pairings",201,op({deviceName,initiatorSecret:secret}));
    const candidate=await call("POST",path+"/pairings/lookup",200,{code:start.code},admin.headers);
    await call("POST",path+"/pairings/approve",200,op({code:start.code,expectedDeviceName:candidate.payload.deviceName}),admin.headers);
    const {payload:device}=await call("POST","/device/pairings/exchange",200,op({pairingId:start.pairingId,initiatorSecret:secret}));
    return {device,headers:{Authorization:"Bearer "+device.deviceToken}};
  }
  const aDevice=await bind(C);
  const bDevice=await bind(B);
  const display=async device=>(await call("GET","/device/display",200,undefined,device.headers)).payload;
  const dayView=async()=> (await call("GET",C+dateRange,200,undefined,admin.headers)).payload.days[0];
  const firstDay=await dayView();
  const {payload:performed}=await call("POST",C+"/duty/actions",200,op({
    type:"confirm",date:day,groupId:firstDay.group.groupId,actualStudentId:firstDay.actualStudentId,guard:firstDay.guard
  }),admin.headers);
  time+=86400_000;
  admin=await login();
  const before=await display(aDevice);
  const peer=await display(bDevice);
  const ws=new WebSocket("ws://127.0.0.1:"+app.server.address().port+"/api/v1/events","classwidget.v1",{headers:aDevice.headers});
  t.after(()=>ws.terminate());
  await once(ws,"open");
  const expectMessage=async(type,min=0)=>{
    for (;;) {
      const [event]=await once(ws,"message",{signal:AbortSignal.timeout(8000)});
      const payload=JSON.parse(event);
      if (payload.type===type && (payload.displayRevision??0)>=min) return payload;
    }
  };
  const subscribed=expectMessage("subscribed");
  ws.send(JSON.stringify({type:"subscribe"}));
  await subscribed;
  const correction=op({date:day,type:"undoService",guard:(await dayView()).guard,eventId:performed.eventId,reason:"复审回归"});
  const event=expectMessage("display.changed",before.displayRevision+1);
  const fixed=await call("POST",C+"/duty/corrections",200,correction,admin.headers);
  const after=await display(aDevice);
  assert.notEqual(before.days[6].plannedName,after.days[6].plannedName);
  assert(after.displayRevision>before.displayRevision);
  assert.equal((await event).displayRevision,after.displayRevision);
  assert.equal((await display(bDevice)).displayRevision,peer.displayRevision);
  assert.deepEqual((await call("POST",C+"/duty/corrections",200,correction,admin.headers)).payload,fixed.payload);
  assert.equal((await display(aDevice)).displayRevision,after.displayRevision);
  const {bindingId,generation}=aDevice.device;
  await call("POST","/device/applied",200,op({bindingId,generation,displayRevision:after.displayRevision,status:"applied"}),aDevice.headers);
  assert.equal((await call("GET",C+"/devices",200,undefined,admin.headers)).payload.devices[0].appliedRevision,after.displayRevision);

  const sourceVersion="isolated-1", pkg={schemaVersion:1,students:[{sourceStudentId:"local-01",number:"01",name:"李明"}]};
  const sourceDigest=digest({sourceVersion,package:pkg});
  const {payload:stage}=await call("POST","/device/imports/preview",201,op({sourceVersion,sourceDigest,package:pkg}),bDevice.headers);
  const version=(await call("GET",B+"/duty/plan",200,undefined,admin.headers)).payload.revisions;
  const {payload:preview}=await call("POST",B+"/imports/preview",200,op({
    importId:stage.importId,guard:version,categories:["roster"],mapping:[{sourceStudentId:"local-01",kind:"new"}]
  }),admin.headers);
  assert.equal(preview.canCommit,true);
  const {payload:verify}=await call("GET","/device/imports/"+stage.importId+"/verification",200,undefined,bDevice.headers);
  await call("POST","/device/imports/"+stage.importId+"/verify",200,op({sourceDigest,sourceVersion,verificationId:verify.verificationId}),bDevice.headers);
  await call("POST",B+"/imports/"+stage.importId+"/commit",200,op({sourceDigest,previewId:preview.previewId,guard:version}),admin.headers);
  assert.equal((await call("GET",B+"/roster",200,undefined,admin.headers)).payload.students[0].number,"01");

  const previous=await readPlan();
  const write=op({plan,effectiveFrom:"2026-12-17",guard:planGuard(previous.revisions)});
  await pool.query("ALTER TABLE outbox ADD CONSTRAINT fixture_reject_outbox CHECK (false) NOT VALID");
  await call("PUT",C+"/duty/plan",503,write,admin.headers);
  await pool.query("ALTER TABLE outbox DROP CONSTRAINT fixture_reject_outbox");
  assert.equal((await readPlan()).revisions.planRevision,previous.revisions.planRevision);
  await call("PUT",C+"/duty/plan",200,write,admin.headers);

  const latency=[];
  const untouched=await display(bDevice);
  for(let i=0;i<30;i++) {
    const snapshot=await readPlan();
    plan.groups[0].name="虚构第一组 "+i;
    const hinted=expectMessage("display.changed",snapshot.revisions.displayRevision+1);
    const sent=performance.now();
    const {payload:saved}=await call("PUT",C+"/duty/plan",200,op({
      plan,effectiveFrom:"2026-12-17",guard:planGuard(snapshot.revisions)
    }),admin.headers);
    await hinted;
    const projection=await display(aDevice);
    assert.equal(projection.displayRevision,saved.revisions.displayRevision);
    await call("POST","/device/applied",200,op({bindingId,generation,displayRevision:projection.displayRevision,status:"applied"}),aDevice.headers);
    latency.push(performance.now()-sent);
  }
  latency.sort((a,b)=>a-b);
  t.diagnostic(JSON.stringify({publicationSamples:latency.length,failures:0,p50Ms:Math.round(latency[14]),p95Ms:Math.round(latency[28])}));
  assert.equal((await display(bDevice)).displayRevision,untouched.displayRevision);

  const template=examples.find(entry=>entry.schema==="TimetableWrite").value;
  const table=C+"/timetable";
  const readTable=async()=>(await call("GET",table,200,undefined,admin.headers)).payload;
  const displayTable=async device=>(await call("GET","/device/display?timetable=1",200,undefined,device.headers)).payload;
  const initial=await readTable();
  const data=template.data;
  const request=op({data,calendarRevision:initial.calendarRevision,timetableRevision:initial.timetableRevision,
    versions:[{id:"term-a",name:"第一版",data}]});
  const raced=[request,{...request,operationId:randomUUID()}];
  const changed=expectMessage("display.changed",initial.displayRevision+1);
  const results=await Promise.all(raced.map(body=>call("PUT",table,[200,409],body,admin.headers)));
  assert.deepEqual(results.map(r=>r.response.status).sort(),[200,409]);
  const winner=results.findIndex(r=>r.response.status===200);
  const tableState=results[winner].payload;
  assert.equal((await changed).displayRevision,tableState.displayRevision);
  assert.deepEqual((await displayTable(aDevice)).timetable.data,data);
  assert.deepEqual((await displayTable(bDevice)),untouched);
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM timetable")).rows[0].count,1);
  assert.deepEqual((await call("PUT",table,200,raced[winner],admin.headers)).payload,tableState);
  assert.deepEqual(await readTable(),tableState);
  const nextData=structuredClone(data);
  nextData.odd["1"][0].subject="音乐";
  const update={...request,operationId:randomUUID(),data:nextData,timetableRevision:tableState.timetableRevision};
  await pool.query("ALTER TABLE outbox ADD CONSTRAINT fixture_reject_outbox CHECK (false) NOT VALID");
  await call("PUT",table,503,update,admin.headers);
  await pool.query("ALTER TABLE outbox DROP CONSTRAINT fixture_reject_outbox");
  assert.deepEqual(await readTable(),tableState);
  const finalTable=(await call("PUT",table,200,update,admin.headers)).payload;
  const onScreen=await displayTable(aDevice);
  assert.equal(onScreen.displayRevision,tableState.displayRevision+1);
  assert.deepEqual(onScreen.timetable.data,nextData);
  assert.equal(onScreen.timetable.versions,undefined);
  await call("POST","/device/applied",200,op({bindingId,generation,displayRevision:onScreen.displayRevision,status:"applied"}),aDevice.headers);
  assert.equal((await call("GET",C+"/devices",200,undefined,admin.headers)).payload.devices[0].appliedRevision,onScreen.displayRevision);

  const countdowns=C+"/countdowns";
  const countdownEvents=examples.find(entry=>entry.schema==="CountdownsWrite").value.events;
  const projection=async device=>(await call("GET","/device/display?timetable=1&calendar=1&countdowns=1",200,undefined,device.headers)).payload;
  const readCountdowns=async()=>(await call("GET",countdowns,200,undefined,admin.headers)).payload;
  const priorCountdowns=await readCountdowns();
  assert.equal(priorCountdowns.countdownRevision,0);
  assert.equal((await projection(aDevice)).countdowns,undefined);
  const submit=()=>op({countdownRevision:0,events:countdownEvents});
  await call("PUT",countdowns,403,submit(),(await login("viewer")).headers);
  await pool.query("ALTER TABLE outbox ADD CONSTRAINT fixture_reject_outbox CHECK (false) NOT VALID");
  await call("PUT",countdowns,503,submit(),admin.headers);
  await pool.query("ALTER TABLE outbox DROP CONSTRAINT fixture_reject_outbox");
  assert.deepEqual(await readCountdowns(),priorCountdowns);
  const notified=expectMessage("display.changed",priorCountdowns.displayRevision+1);
  const submissions=[submit(),submit()];
  const responses=await Promise.all(submissions.map(body=>call("PUT",countdowns,[200,409],body,admin.headers)));
  assert.deepEqual(responses.map(r=>r.response.status).sort(),[200,409]);
  const won=responses.findIndex(r=>r.response.status===200);
  const stored=responses[won].payload;
  assert.equal((await notified).displayRevision,stored.displayRevision);
  assert.deepEqual(stored.events,countdownEvents);
  const combined=await projection(aDevice);
  assert.equal(combined.displayRevision,stored.displayRevision);
  assert.deepEqual(combined.timetable,onScreen.timetable);
  assert.deepEqual(combined.calendar,{calendarRevision:initial.calendarRevision,terms:onScreen.timetable.terms});
  assert.deepEqual(combined.countdowns,{countdownRevision:1,events:[countdownEvents[0]]});
  assert.equal((await projection(bDevice)).countdowns,undefined);
  assert.equal((await display(bDevice)).displayRevision,untouched.displayRevision);
  await call("POST","/device/applied",200,op({bindingId,generation,displayRevision:combined.displayRevision,status:"applied"}),aDevice.headers);
  assert.equal((await call("GET",C+"/devices",200,undefined,admin.headers)).payload.devices[0].appliedRevision,combined.displayRevision);

  // Template publication is separate from adoption. Both share transactions
  // with their respective events, and no class is changed implicitly.
  const publishSchool=examples.find(entry=>entry.schema==="SchoolCalendarWrite").value;
  const readSchool=async()=>(await call("GET","/admin/calendar",200,undefined,admin.headers)).payload;
  const readCalendar=async path=>(await call("GET",path+"/calendar",200,undefined,admin.headers)).payload;
  const originalCalendar=await readCalendar(C);
  const readOnly=await login("viewer");
  await call("PUT","/admin/calendar",403,publishSchool,readOnly.headers);
  await pool.query("ALTER TABLE outbox ADD CONSTRAINT fixture_reject_outbox CHECK (false) NOT VALID");
  await call("PUT","/admin/calendar",503,publishSchool,admin.headers);
  await pool.query("ALTER TABLE outbox DROP CONSTRAINT fixture_reject_outbox");
  assert.equal((await readSchool()).schoolCalendarRevision,0);
  const schoolCalendar=(await call("PUT","/admin/calendar",200,publishSchool,admin.headers)).payload;
  const schoolView=await readCalendar(C);
  assert.deepEqual(schoolView.terms,originalCalendar.terms);
  assert.deepEqual(schoolView.schoolCalendar,schoolCalendar);
  assert.deepEqual(schoolView.schoolPreview.conflicts,[]);
  assert.deepEqual(await projection(aDevice),combined);
  const adopt=op({calendarRevision:schoolView.calendarRevision,adoptSchoolRevision:schoolCalendar.schoolCalendarRevision,
    terms:schoolView.schoolPreview.terms,notes:schoolView.schoolPreview.notes});
  await call("PUT",C+"/calendar",403,adopt,readOnly.headers);
  const calendarSignal=expectMessage("display.changed",combined.displayRevision+1);
  await call("PUT",C+"/calendar",200,adopt,admin.headers);
  await calendarSignal;
  const adopted=await readCalendar(C);
  assert.equal(adopted.appliedSchoolRevision,1);
  assert.deepEqual(adopted.notes,schoolCalendar.notes);
  assert.equal((await readCalendar(B)).appliedSchoolRevision,0);
  const afterAdoption=await projection(aDevice);
  assert.deepEqual(afterAdoption.calendar,{...combined.calendar,calendarRevision:adopted.calendarRevision});
  assert.deepEqual(afterAdoption.timetable.data.exceptions,[...onScreen.timetable.data.exceptions,{date:"2026-12-18",holiday:true}]);
  assert.equal((await display(bDevice)).displayRevision,untouched.displayRevision);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM school_calendar WHERE school_id='other-school'")).rows[0].n,0);

  const notices=C+"/announcements";
  const readNotices=async(path=C)=>(await call("GET",path+"/announcements",200,undefined,admin.headers)).payload;
  const noticeProjection=async device=>(await call("GET","/device/display?announcements=1",200,undefined,device.headers)).payload;
  const content={title:"家长会",body:"请在教室集合。",priority:"important",pinned:false,startDate:"2026-12-17",endDate:""};
  const batch=op({...content,action:"create",additionalClassIds:[b]});
  await call("POST",notices,403,op({...batch,priority:"normal"}),readOnly.headers);
  const preexisting=op({...content,action:"create",title:"乙班独有"});
  await call("POST",B+"/announcements",200,preexisting,admin.headers);
  // Failure while appending the final durable record must roll both classes back.
  await pool.query("ALTER TABLE announcement_history ADD CONSTRAINT fixture_rollback CHECK (false) NOT VALID");
  await call("POST",notices,503,batch,admin.headers);
  await pool.query("ALTER TABLE announcement_history DROP CONSTRAINT fixture_rollback");
  assert.equal((await readNotices()).items.length,0);
  assert.equal((await readNotices(B)).items.length,1);
  const noticeSignal=expectMessage("display.changed",afterAdoption.displayRevision+1);
  const createdNotices=(await call("POST",notices,200,batch,admin.headers)).payload;
  await noticeSignal;
  assert.deepEqual((await readNotices(B)).items.map(row=>row.title),["家长会","乙班独有"]);
  assert.deepEqual((await call("POST",notices,200,batch,admin.headers)).payload,createdNotices);
  assert.equal((await readNotices(B)).announcementRevision,2);
  assert.equal((await display(aDevice)).announcements,undefined);
  const alert=(await noticeProjection(aDevice)).announcements;
  assert.equal(alert.items.length,1);
  assert.equal((await noticeProjection(bDevice)).announcements.items.length,2);
  const noticeId=alert.items[0].id;
  const competitors=await Promise.all(["A","B"].map(title=>call("POST",notices,[200,409],
    op({...content,action:"update",id:noticeId,revision:1,title}),admin.headers)));
  assert.deepEqual(competitors.map(r=>r.response.status).sort(),[200,409]);
  const updatedNotices=await noticeProjection(aDevice);
  assert.equal(updatedNotices.announcements.items[0].contentRevision,2);
  const confirmation=op({id:noticeId,contentRevision:2});
  await call("POST","/device/announcements/confirm",404,confirmation,bDevice.headers);
  await call("POST","/device/applied",200,op({bindingId,generation,displayRevision:updatedNotices.displayRevision,
    announcementRevision:2,status:"applied"}),aDevice.headers);
  const confirmedAtDevice=(await call("POST","/device/announcements/confirm",200,confirmation,aDevice.headers)).payload;
  assert.deepEqual((await readNotices()).devices[0].confirmations,[confirmedAtDevice]);
  assert.equal((await readNotices()).devices[0].appliedRevision,2);
  assert.equal((await pool.query("SELECT * FROM announcement_history WHERE school_id='other-school'")).rowCount,0);
  assert.equal((await pool.query("SELECT * FROM announcement_history")).rowCount,5);

  // Studio and a real device transaction contend for exactly one revision.
  const attendancePath=C+"/attendance";
  const attendanceRead=async()=> (await call("GET",attendancePath,200,undefined,admin.headers)).payload;
  const attendanceView=async device=>(await call("GET","/device/display?attendance=1",200,undefined,device.headers)).payload.attendance;
  const initialAttendance=await attendanceRead();
  const stamp={date:initialAttendance.today,rosterRevision:initialAttendance.rosterRevision};
  const activation=op({...stamp,type:"enable",attendanceRevision:0});
  await call("POST",attendancePath,403,activation,readOnly.headers);
  const enabled=(await call("POST",attendancePath,200,activation,admin.headers)).payload;
  assert.equal(enabled.attendanceRevision,1);
  assert.equal(await attendanceView(bDevice),undefined);
  const attend=op({...stamp,bindingId,generation,attendanceRevision:1,period:"allDay",number:"01",status:"leave"});
  await pool.query("ALTER TABLE attendance_day ADD CONSTRAINT fixture_rollback CHECK (false) NOT VALID");
  await call("POST","/device/attendance",503,attend,aDevice.headers);
  await pool.query("ALTER TABLE attendance_day DROP CONSTRAINT fixture_rollback");
  assert.deepEqual(await attendanceRead(),enabled);
  const marked=(await call("POST","/device/attendance",200,attend,aDevice.headers)).payload;
  assert.equal(marked.attendanceRevision,2);
  const concurrent=await Promise.all([
    call("POST",attendancePath,[200,409],op({...stamp,type:"save",attendanceRevision:2,
      morning:{marked:true,entries:[{studentId:"a-01",status:"leave",note:"虚构备注"}]}}),admin.headers),
    call("POST","/device/attendance",[200,409],op({...stamp,bindingId,generation,attendanceRevision:2,
      period:"morning",number:"02",status:"late"}),aDevice.headers)
  ]);
  assert.deepEqual(concurrent.map(r=>r.response.status).sort(),[200,409]);
  const recordedAttendance=await attendanceRead();
  assert.equal(recordedAttendance.history.length,2);
  assert.equal(recordedAttendance.attendanceRevision,3);
  const displayedAttendance=await attendanceView(aDevice);
  assert.equal(displayedAttendance.leaveRanking[0].count,1);
  assert.equal(displayedAttendance.afternoon.presentCount,48);
  assert.equal((await pool.query("SELECT * FROM attendance_day WHERE school_id='other-school' OR class_id=$1",[b])).rowCount,0);
  assert.equal((await pool.query("SELECT * FROM attendance_day")).rowCount,1);

  ws.terminate();
  const saved=await display(aDevice);
  await app.stop();
  app=undefined;
  // Simulate a Phase 12 prototype deployment, before display switches were
  // included in stored countdowns and operation results.
  await pool.query("UPDATE countdowns SET data = data #- '{events,0,showTargetDate}' #- '{events,0,showDays}' #- '{events,0,showProgress}' WHERE school_id=$1 AND class_id=$2",
    [env.CW_SCHOOL_ID,a]);
  await pool.query("UPDATE operation_result SET data = data #- '{result,events,0,showTargetDate}' #- '{result,events,0,showDays}' #- '{result,events,0,showProgress}' WHERE school_id=$1 AND (id::jsonb ->> 2)=$2",
    [env.CW_SCHOOL_ID,submissions[won].operationId]);
  await pool.end();
  pool=undefined;
  await pg.stop();
  started=false;
  await pg.start();
  started=true;
  pool=new Pool({host:"127.0.0.1",port,user:"postgres",password:dbPassword,database:"campus"});
  app=await launch();
  admin=await login();
  assert.equal((await display(aDevice)).displayRevision,saved.displayRevision);
  assert.deepEqual(await attendanceRead(),recordedAttendance);
  assert.deepEqual(await attendanceView(aDevice),displayedAttendance);
  assert.deepEqual((await call("POST","/device/attendance",200,attend,aDevice.headers)).payload,marked);
  assert.deepEqual((await call("GET","/device/operations/"+attend.operationId,200,undefined,aDevice.headers)).payload.result,marked);
  assert.deepEqual(await attendanceRead(),recordedAttendance);
  assert.deepEqual((await noticeProjection(aDevice)).announcements,updatedNotices.announcements);
  assert.deepEqual((await call("POST","/device/announcements/confirm",200,confirmation,aDevice.headers)).payload,confirmedAtDevice);
  assert.deepEqual((await readNotices()).devices[0].confirmations,[confirmedAtDevice]);
  assert.deepEqual((await call("POST",notices,200,batch,admin.headers)).payload,createdNotices);
  assert.equal((await readNotices(B)).announcementRevision,2);
  assert.equal((await pool.query("SELECT * FROM announcement_history")).rowCount,5);
  assert.deepEqual(await readSchool(),schoolCalendar);
  assert.deepEqual(await readCalendar(C),adopted);
  assert.deepEqual(await readCountdowns(),{...stored,displayRevision:saved.displayRevision});
  assert.deepEqual((await projection(aDevice)).countdowns,combined.countdowns);
  assert.deepEqual((await call("PUT",countdowns,200,submissions[won],admin.headers)).payload,stored);
  assert.deepEqual((await call("GET",C+"/operations/"+submissions[won].operationId,200,undefined,admin.headers)).payload.result,stored);
  const currentTable={...finalTable,displayRevision:saved.displayRevision,calendarRevision:adopted.calendarRevision};
  assert.deepEqual(await readTable(),currentTable);
  assert.deepEqual((await displayTable(aDevice)).timetable,afterAdoption.timetable);
  const replay=await call("GET",C+"/operations/"+raced[winner].operationId,200,undefined,admin.headers);
  assert.deepEqual(replay.payload.result,tableState);
  assert.deepEqual((await call("PUT",table,200,raced[winner],admin.headers)).payload,tableState);
  assert.deepEqual(await readTable(),currentTable);
  // Only expired replay entries should be materialized and removed by the sweep.
  await pool.query("UPDATE operation_result SET data=jsonb_set(data,'{expires}','0') WHERE school_id=$1 AND (id::jsonb ->> 2)=$2",
    [env.CW_SCHOOL_ID,raced[winner].operationId]);
  await app.runtime.run(engine=>engine.prune(),{expireBefore:time});
  const lookup=await pool.query("SELECT id::jsonb ->> 2 AS op FROM operation_result WHERE school_id=$1 AND (id::jsonb ->> 2)=ANY($2::text[])",
    [env.CW_SCHOOL_ID,[raced[winner].operationId,update.operationId]]);
  assert.deepEqual(lookup.rows,[{op:update.operationId}]);
  const {payload:records}=await call("GET",C+"/duty/records?termId=term-a",200,undefined,admin.headers);
  assert.equal(records.items.length,2);
  assert.equal((await call("GET",C+"/operations/"+write.operationId,200,undefined,admin.headers)).payload.status,200);
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM duty_event WHERE school_id='other-school'")).rows[0].count,0);
});
