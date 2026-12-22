import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync,readdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {SqliteStore} from "../dist/sqlite.js";

const teacher={teacherId:"t1",username:"admin",name:"示例管理员",active:true,schoolAdmin:true,password:"test-hash"};
const schoolId="pilot-store";
const today="2026-12-21";
const clock=()=>Date.parse(today+"T04:00:00Z");

function fixture(t,initialized=true) {
  const directory=mkdtempSync(join(tmpdir(),"cw-sqlite-test-"));
  const path=join(directory,"school.db");
  const stores=[];
  function open(file=path) {
    const db=new SqliteStore(file,schoolId);
    stores.push(db);
    return db;
  }
  t.after(()=>{
    for (const store of stores) store.close();
    rmSync(directory,{recursive:true,force:true});
  });
  const store=open();
  if (initialized) store.bootstrap("示例学校","Asia/Shanghai",teacher);
  function sql(query) {
    const connection=new DatabaseSync(path);
    try {return query(connection);}
    finally {connection.close();}
  }
  return {directory,path,store,open,sql};
}

function makeClass(id) {
  return {
    classId:id,name:id,
    students:[{studentId:"x",number:"01",active:true},{studentId:"y",number:"02",active:true}],
    terms:[{termId:"term"}], versions:[{planRevision:1}],
    records:[{eventId:"a",date:today,type:"confirm"}],
    calendarSettings:{notes:[]},timetable:{revision:4},countdowns:{events:[]},announcements:{revision:2},
    dayRevisions:new Map([[today,4]]), overrides:new Map([[today,{groupId:"g"}]]),
    sealed:new Map([["2026-09-10",{groupId:"g"}],["2026-09-11",{groupId:"h"}]]),
    nominations:new Map([[today,{studentId:"x"}]]),rotationFacts:[{date:"2026-09-11"}],
    attendanceDays:new Map(["2026-09-22","2026-09-23",today].map(date=>[date,{date}])),
    periodId:"p1",balances:{x:1},periodBalances:new Map([["p0",{x:3}]]),retiredCredits:new Set(["r"])
  };
}

test("new file, one atomic bootstrap, exclusive process lease, school binding and WAL",async t=>{
  const {store,path,open,sql}=fixture(t,false);
  assert.equal(store.ready(),true);
  assert.equal(store.isInitialized(),false);
  assert.equal(sql(db=>db.prepare("PRAGMA journal_mode").get().journal_mode),"wal");
  assert.throws(()=>open(),/already in use/);
  assert.throws(()=>store.bootstrap("示例","Asia/Shanghai",{...teacher,password:1n}));
  assert.equal(store.school(),undefined);
  await assert.rejects(store.transaction(async()=>{}),/bootstrap required/);
  store.bootstrap("示例","Asia/Shanghai",teacher);
  assert.deepEqual(store.school(),{schoolId,name:"示例",timeZone:"Asia/Shanghai"});
  assert.throws(()=>store.bootstrap("另一个","Asia/Shanghai",teacher),/already initialized/);
  store.renameSchool("更名后");
  store.close();
  assert.throws(()=>new SqliteStore(path,"elsewhere"),/School ID differs/);
  assert.equal(open().school().name,"更名后");
});

test("checkpoint round-trip, scoped windows, operation replay and expiry preserve unloaded records",async t=>{
  const {store,open}=fixture(t);
  const op=id=>JSON.stringify(["t1","a",id]);
  await store.transaction(async({snapshot:s,save})=>{
    for (const id of ["a","b","c"]) s.classes.set(id,makeClass(id));
    s.teachers.get("t1").assignments.set("a","homeroom");
    s.teachers.get("t1").assignmentEpoch.set("a",2);
    s.devices.set("b-device",{classId:"b",tokenHash:"token-b"});
    s.importStages.set("migration",{preview:{categories:new Set(["roster","calendar"])}});
    s.schoolCalendars.set("current",{revision:2});
    s.operations.set(op("one"),{expires:1,result:{eventId:"x"}});
    s.operations.set(op("two"),{expires:100});
    await save(s);
  });
  await store.transaction(async({snapshot:s,save})=>{
    assert.equal(s.classes.get("a").students.length,0);
    assert.equal(s.classes.get("b").students.length,2);
    assert.equal(s.classes.get("c").students.length,2);
    assert.deepEqual([...s.classes.get("b").attendanceDays.keys()],["2026-09-23",today]);
    assert.deepEqual([...s.classes.get("b").sealed.keys()],["2026-09-11"]);
    assert.equal(s.operations.size,1);
    assert.equal(s.operations.get(op("one")).result.eventId,"x");
    s.classes.get("b").attendanceDays.get(today).revision=2;
    await save(s);
  },{tokenHash:"token-b",additionalClassIds:["c"],window:{attendance:"ranking"},operationId:"one"},clock);
  await store.transaction(async({snapshot:s,save})=>{
    assert.equal(s.operations.size,1);
    s.operations.clear();
    await save(s);
  },{expireBefore:1});
  await store.transaction(async({snapshot:s,save})=>{
    const row=s.classes.get("b");
    assert.deepEqual([...row.attendanceDays.keys()],[today]);
    [row.students[0].number,row.students[1].number]=["02","01"];
    row.records[0].reversedBy="reversal";
    row.records.push({eventId:"reversal",reverses:"a"},{eventId:"c",date:today,type:"confirm"});
    await save(s);
  },{classId:"b",window:{attendance:"day"}},clock);
  store.close();
  await open().transaction(async({snapshot:s})=>{
    assert.equal(s.classes.get("a").students.length,2);
    const c=s.classes.get("b");
    assert.equal(c.attendanceDays.size,3);
    assert.equal(c.attendanceDays.get(today).revision,2);
    assert.equal(c.sealed.size,2);
    assert.equal(c.records.length,3);
    assert.equal(c.students[0].number,"02");
    assert.equal(c.dayRevisions.get(today),4);
    assert.equal(c.nominations.get(today).studentId,"x");
    assert.equal(c.periodBalances.get("p0").x,3);
    assert.equal(c.balances.x,1);
    assert.equal(c.retiredCredits.has("r"),true);
    assert.deepEqual(c.timetable,{revision:4});
    assert.equal(c.announcements.revision,2);
    assert.equal(c.countdowns.events.length,0);
    assert.equal(c.calendarSettings.notes.length,0);
    assert.equal(s.schoolCalendars.get("current").revision,2);
    assert.equal(s.teachers.get("t1").assignments.get("a"),"homeroom");
    assert.equal(s.teachers.get("t1").assignmentEpoch.get("a"),2);
    assert.equal(s.importStages.get("migration").preview.categories.has("calendar"),true);
    assert.deepEqual([...s.operations.keys()],[op("two")]);
  });
});

test("async writers serialize; failed audit, unique constraint and callback roll back state and outbox",async t=>{
  const {store,open,sql}=fixture(t);
  const signal={kind:"display",classId:"a"};
  const at=new Date().toISOString();
  await store.transaction(async({snapshot:s,save})=>{
    s.classes.set("a",makeClass("a"));
    await save(s,[signal],[{at,status:200},{at,classId:"a",noticeEvent:{id:"event"}}]);
  });
  await Promise.all(Array.from({length:12},()=>store.transaction(async({snapshot:s,save})=>{
    const c=s.classes.get("a");
    const n=c.balances.x;
    await delay(1);
    c.balances.x=n+1;
    await save(s);
  },{classId:"a"})));
  for (const scenario of ["conflict","badHistory","lateError"]) {
    await assert.rejects(store.transaction(async({snapshot:s,save})=>{
      const c=s.classes.get("a");
      c.balances.x=999;
      if (scenario==="conflict") c.students[0].number="02";
      await save(s,[signal],[{at,status:200},...scenario==="badHistory"?[{at,classId:"missing",noticeEvent:{id:"invalid"}}]:[]]);
      if (scenario==="lateError") throw Error("late failure");
    }),scenario==="conflict"?/UNIQUE/:scenario==="badHistory"?/FOREIGN KEY/:/late failure/);
  }
  store.close();
  const restored=open();
  await restored.transaction(async({snapshot:s})=>assert.equal(s.classes.get("a").balances.x,13));
  for (const table of ["audit","announcement_history","outbox"])
    assert.equal(sql(db=>db.prepare("SELECT count(*) AS n FROM "+table).get().n),1);
  assert.deepEqual(await restored.pendingEvents(),[{seq:1,data:signal}]);
  await restored.markSent([1]);
  assert.deepEqual(await restored.pendingEvents(),[]);
  sql(db=>db.exec("UPDATE outbox SET sent_at=0"));
  await restored.pruneSent();
  assert.equal(sql(db=>db.prepare("SELECT count(*) AS n FROM outbox").get().n),0);
});

test("backup is readable without WAL and upgrades create a distinct pre-upgrade snapshot",async t=>{
  const {store,open,sql,directory}=fixture(t);
  const archive=await store.backup();
  assert.match(archive,/classwidget-.*\.db$/);
  assert.equal(open(archive).school().schoolId,schoolId);
  store.close();
  sql(db=>db.exec(`DROP INDEX operation_lookup; DROP INDEX operation_expiry;
    DROP INDEX audit_school_at; DROP INDEX notice_history_lookup; DROP INDEX outbox_pending;
    DROP TABLE tts_voice; DROP TABLE tts_preference; DROP TABLE tts_device;
    DELETE FROM schema_migration WHERE version>=2; PRAGMA user_version=1;`));
  const upgraded=open();
  assert.equal(upgraded.school().schoolId,schoolId);
  const folder=join(directory,"backups");
  const old=readdirSync(folder).find(file=>file.startsWith("preupgrade-"));
  const before=new DatabaseSync(join(folder,old),{readOnly:true});
  try {
    assert.equal(before.prepare("PRAGMA user_version").get().user_version,1);
    assert.equal(before.prepare("SELECT name FROM school").get().name,"示例学校");
  } finally {before.close();}
  upgraded.close();
  sql(db=>db.exec("PRAGMA user_version=99"));
  assert.throws(()=>open(),/Unsupported ClassWidget/);
  sql(db=>db.exec("PRAGMA user_version=2; UPDATE schema_migration SET hash='wrong'"));
  assert.throws(()=>open(),/migration history/);
});
