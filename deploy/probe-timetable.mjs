import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {sampleData} from "../src/schedule/defaults.ts";

const terms = [{termId:"winter",name:"秋季",firstMonday:"2030-09-02",weeks:20,
  exceptions:[{date:"2030-12-21",type:"makeup",sourceWeekday:1,sourceParity:"even"}]}];
const notice = {
  title: "实验课集合地点变更", body: "请在实验楼一楼大厅集合。",
  priority: "important", pinned: false, endDate: ""
};
const events = [
  {id:"trip", eventName:"春游", targetDate:"2028-02-29", targetTime:"", startDate:"", enabled:true,
    showDays:true,showTargetDate:false,showProgress:false},
  {id:"exam", eventName:"期末考试", targetDate:"2027-01-15", targetTime:"09:30", startDate:"2026-12-01", enabled:true,
    showDays:true,showTargetDate:true,showProgress:true},
  {id:"reserve", eventName:"待定活动", targetDate:"2027-05-01", targetTime:"", startDate:"", enabled:false,
    showDays:false,showTargetDate:true,showProgress:false}
];

// Only used against the disposable Docker project in test-isolated.ps1.
// On subsequent runs the restored class must exist before the first write.
export async function probeTimetable(req, cookie, teacher, expectedId) {
  const user = {Cookie:cookie, "X-CSRF-Token":teacher.csrfToken};
  const issue = async (method, path, fields, status = 200, identity = user) => {
    const [res, text] = await req("/api/v1" + path, method,
      fields && JSON.stringify({operationId:randomUUID(), ...fields}),
      {...identity,"Content-Type":"application/json"});
    assert.equal(res.statusCode, status, method + " " + path + " failed: " + text.slice(0,250));
    return JSON.parse(text);
  };
  const data = {...sampleData, exceptions:[{date:"2030-12-21", patches:[{id:"2",remove:true}]}]};
  const versions = [{id:"winter",name:"冬季作息",data:sampleData}];
  if (!expectedId) {
    assert.equal(teacher.classes.length,0);
    const {classId} = await issue("POST","/admin/classes",{name:"课表恢复演练"},201);
    await issue("PUT","/admin/classes/" + classId + "/members/" + teacher.teacherId,{role:"homeroom"});
    const base = "/classes/" + classId;
    const initial = await issue("GET",base + "/countdowns");
    assert.equal(initial.countdownRevision,0);
    assert.deepEqual(initial.events,[]);
    await issue("PUT",base + "/countdowns",{countdownRevision:0,events});
    const notes = [{date:"2031-01-06",text:"家长会"}];
    await issue("PUT","/admin/calendar",{schoolCalendarRevision:0,terms,notes});
    const waiting = await issue("GET",base + "/calendar");
    assert.equal(waiting.calendarRevision,0);
    assert.deepEqual(waiting.terms,[]);
    assert.deepEqual(waiting.schoolPreview.conflicts,[]);
    assert.deepEqual(waiting.schoolPreview.terms,terms);
    assert.deepEqual(waiting.schoolPreview.notes,notes);
    await issue("PUT",base + "/calendar",{calendarRevision:0,terms,notes,
      adoptSchoolRevision:waiting.schoolCalendar.schoolCalendarRevision});
    const {calendarRevision,timetableRevision} = await issue("GET",base + "/timetable");
    assert.equal(calendarRevision,1);
    assert.equal(timetableRevision,0);
    // Test a classroom projection before and after the first timetable.
    const deviceName = "隔离校历设备", initiatorSecret = randomUUID()+randomUUID();
    const request = await issue("POST","/device/pairings",{deviceName,initiatorSecret},201,{});
    await issue("POST",base + "/pairings/approve",{code:request.code,expectedDeviceName:deviceName});
    const binding = await issue("POST","/device/pairings/exchange",{pairingId:request.pairingId,initiatorSecret},200,{});
    const device = {Authorization:"Bearer " + binding.deviceToken};
    const display = () => issue("GET","/device/display?calendar=1&countdowns=1&timetable=1",undefined,200,device);
    const before = await display();
    assert.deepEqual(before.calendar,{calendarRevision,terms:terms.map(({firstMonday,weeks})=>({firstMonday,weeks}))});
    assert.deepEqual(before.countdowns,{countdownRevision:1,events:events.filter(e=>e.enabled)});
    assert.equal(before.timetable,undefined);
    await issue("PUT",base + "/timetable",{calendarRevision,timetableRevision,data,versions});
    const after = await display();
    assert.deepEqual(after.countdowns,before.countdowns);
    assert.deepEqual(after.calendar,before.calendar);
    assert.equal(after.timetable.calendarRevision,calendarRevision);
    assert.ok(after.displayRevision>before.displayRevision);
    const startDate = new Intl.DateTimeFormat('sv-SE', {
      timeZone:teacher.timeZone,year:'numeric',month:'2-digit',day:'2-digit'
    }).format(new Date());
    const board = await issue("POST",base+"/announcements",{action:"create",...notice,startDate});
    const [posted] = board.items;
    assert.equal(board.announcementRevision,1);
    assert.equal(board.devices[0].appliedRevision,null);
    const oldClient = await display();
    assert.equal(oldClient.announcements,undefined);
    const projected = await issue("GET","/device/display?announcements=1",undefined,200,device);
    assert.equal(projected.announcements.items[0].id,posted.id);
    assert.equal(projected.announcements.items[0].body,notice.body);
    const applied = {bindingId:binding.bindingId,generation:binding.generation,
      displayRevision:projected.displayRevision,status:"applied"};
    await issue("POST","/device/applied",applied,200,device);
    const legacy = await issue("GET",base+"/announcements");
    assert.equal(legacy.devices[0].appliedRevision,null);
    await issue("POST","/device/applied",{...applied,announcementRevision:board.announcementRevision},200,device);
    const synced = await issue("GET",base+"/announcements");
    assert.equal(synced.devices[0].appliedRevision,1);
    assert.deepEqual(synced.devices[0].confirmations,[]);
    const confirm = {id:posted.id,contentRevision:posted.contentRevision};
    const record = await issue("POST","/device/announcements/confirm",confirm,200,device);
    assert.deepEqual(await issue("POST","/device/announcements/confirm",confirm,200,device),record);
    const pinned = await issue("POST",base+"/announcements",{
      action:"pin",id:posted.id,revision:posted.revision,pinned:true
    });
    assert.deepEqual(pinned.devices[0].confirmations,[record]);
    assert.equal(pinned.items[0].contentRevision,posted.contentRevision);
    await issue("PUT",base+"/roster",{rosterRevision:0,students:[
      {studentId:"student-01",number:"01",name:"虚构演练学生",active:true}
    ]});
    const initialDay = await issue("GET",base+"/attendance");
    assert.equal(initialDay.enabled,false);
    const stamp = {date:initialDay.today,rosterRevision:initialDay.rosterRevision};
    const enabled = await issue("POST",base+"/attendance",{...stamp,type:"enable",attendanceRevision:0});
    await issue("POST","/device/attendance",{...stamp,bindingId:applied.bindingId,generation:applied.generation,
      attendanceRevision:enabled.attendanceRevision,number:"01",period:"allDay",status:"leave"},200,device);
    const boardAttendance = await issue("GET","/device/display?attendance=1",undefined,200,device);
    assert.deepEqual(boardAttendance.attendance.leaveRanking,[{name:"虚构演练学生",count:1}]);
    assert.deepEqual(boardAttendance.attendance.morning.entries,[{name:"虚构演练学生",status:"leave"}]);
    assert.equal((await display()).attendance,undefined);
    expectedId = classId;
  } else {
    assert.deepEqual(teacher.classes.map(c => c.classId), [expectedId]);
  }
  const path = "/classes/" + expectedId;
  const attendance = await issue("GET",path+"/attendance");
  assert.equal(attendance.enabled,true);
  const first = await issue("GET",path+"/attendance?date="+attendance.enabledOn);
  assert.equal(first.history.length,1);
  for (const slot of [first.morning,first.afternoon]) {
    assert.equal(slot.leaveCount,1);
    assert.equal(slot.entries[0].number,"01");
  }
  const restored = await issue("GET",path+"/announcements");
  assert.equal(restored.items.length,1);
  assert.equal(restored.items[0].pinned,true);
  assert.equal(restored.items[0].title,notice.title);
  assert.equal(restored.items[0].body,notice.body);
  assert.equal(restored.devices[0].appliedRevision,1);
  assert.equal(restored.devices[0].confirmations.length,1);
  const [confirmation] = restored.devices[0].confirmations;
  assert.equal(confirmation.id,restored.items[0].id);
  assert.equal(confirmation.contentRevision,restored.items[0].contentRevision);
  assert.ok(Number.isFinite(Date.parse(confirmation.confirmedAt)));
  const countdowns = await issue("GET",path + "/countdowns");
  assert.equal(countdowns.countdownRevision,1);
  assert.deepEqual(countdowns.events,events);
  const calendar = await issue("GET",path + "/calendar");
  assert.deepEqual(calendar.terms,terms);
  assert.equal(calendar.appliedSchoolRevision,1);
  assert.deepEqual(calendar.notes,[{date:"2031-01-06",text:"家长会"}]);
  assert.deepEqual(calendar.schoolCalendar.notes,calendar.notes);
  const state = await issue("GET",path + "/timetable");
  assert.equal(countdowns.displayRevision,state.displayRevision);
  assert.equal(state.timetableRevision,1);
  assert.equal(state.calendarRevision,1);
  assert.deepEqual(state.data,data);
  assert.deepEqual(state.versions,versions);
  return expectedId;
}
