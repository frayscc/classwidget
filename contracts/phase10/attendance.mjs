import {addDays} from "./rules.mjs";

// Store one immutable change per successful edit. Its two periods are a single
// snapshot, so a failed all-day request can never leave half a day behind.
const periods = ["morning", "afternoon"];
const empty = () => ({marked:false, presentCount:0, lateCount:0, leaveCount:0, entries:[]});
const rev = c => c.attendanceRevision ?? 0;
const last = record => record?.history.at(-1);
const active = c => c.students.filter(student => student.active);

function state(c, date, today) {
  const record = c.attendanceDays?.get(date);
  const snapshot = date === today ? {students:active(c), rosterRevision:c.revisions.rosterRevision}
    : c.attendanceEnabledOn && date >= c.attendanceEnabledOn ? c.sealed.get(date) : undefined;
  // A renamed, retired or reassigned student number must not rewrite history
  // or silently change an already recorded day's expected headcount.
  const students = record?.students ?? snapshot?.students.filter(student => student.active) ?? [];
  const enabled = !!c.attendanceEnabledOn;
  const change = last(record);
  return {
    enabled, ...(enabled ? {enabledOn:c.attendanceEnabledOn} : {}), today, date,
    rosterRevision:snapshot?.rosterRevision ?? c.revisions.rosterRevision,
    attendanceRevision:rev(c), students, expectedCount:students.length,
    canMark:enabled && date >= c.attendanceEnabledOn && date <= today && students.length > 0,
    morning:change?.morning ?? empty(), afternoon:change?.afternoon ?? empty(),
    history:record?.history ?? []
  };
}

export function attendanceLeave(c, date, studentId) {
  const record = c.attendanceDays?.get(date);
  const change = last(record);
  if (!change || !periods.some(key => change[key].marked)) return {state:"unknown", reason:"NO_SNAPSHOT"};
  const leavePeriods = periods.filter(key =>
    change[key].entries.some(entry => entry.studentId === studentId && entry.status === "leave"));
  if (leavePeriods.length) return {state:"present", leavePeriods};
  if (!record.students.some(s => s.studentId === studentId) || !periods.every(key => change[key].marked)) {
    return {state:"unknown", reason:"INCOMPLETE_MAPPING"};
  }
  return {state:"clear"};
}

function range(c, from, to, studentId) {
  const days = [];
  const totals = new Map();
  const dates = [...(c.attendanceDays?.keys() ?? [])].filter(date => date >= from && date <= to).sort();
  for (const date of dates) {
    const record = c.attendanceDays.get(date);
    const change = last(record);
    if (!change.morning.marked && !change.afternoon.marked) continue;
    const seen = {late:new Set(), leave:new Set()};
    const day = {date, expectedCount:record.students.length};
    for (const key of periods) {
      const period = change[key];
      const entries = studentId ? period.entries.filter(entry => entry.studentId === studentId) : period.entries;
      day[key] = {...period, entries};
      for (const {studentId:id, number, name, status} of entries) {
        if (seen[status].has(id)) continue;
        seen[status].add(id);
        const total = totals.get(id) ?? {studentId:id, lateCount:0, leaveCount:0};
        total[status + "Count"]++;
        totals.set(id, {...total, number, name});
      }
    }
    if (!studentId || day.morning.entries.length || day.afternoon.entries.length) days.push(day);
  }
  return {from, to, days:days.reverse(), students:[...totals.values()]};
}

export function attendanceDisplay(c, today) {
  const {date, attendanceRevision, rosterRevision, expectedCount, morning, afternoon} = state(c, today, today);
  const {students} = range(c, addDays(today, -89), today);
  const ranking = key => students.filter(s => s[key] > 0)
    .sort((a,b) => b[key] - a[key] || a.number.localeCompare(b.number, "en", {numeric:true}) || a.studentId.localeCompare(b.studentId))
    .slice(0, 20).map(s => ({name:s.name, count:s[key]}));
  const project = ({entries, ...summary}) => ({...summary, entries:entries.map(({name,status}) => ({name,status}))});
  return {date, attendanceRevision, rosterRevision, expectedCount, morning:project(morning), afternoon:project(afternoon),
    leaveRanking:ranking("leaveCount"), lateRanking:ranking("lateCount")};
}

export function attendanceHandlers({dayAt, utc, actor, bindingGuard, displayBump, broadcast, rule, fail, versionConflict}) {
  function check(c, body, today) {
    const previous = state(c, body.date, today);
    if (body.rosterRevision !== previous.rosterRevision || body.attendanceRevision !== rev(c)) versionConflict(c);
    return previous;
  }

  function period(edit, students) {
    if (!edit.marked && edit.entries.length) rule("UNMARKED_WITH_ENTRIES");
    const roster = new Map(students.map(s => [s.studentId, s]));
    const entries = edit.entries.map(({studentId, status, note}) => {
      const person = roster.get(studentId);
      if (!person || !person.name.trim() || /\p{Cc}/u.test(person.name)) rule("STUDENT_NOT_VERIFIED");
      roster.delete(studentId); // each student can appear once per half day
      return {studentId, number:person.number, name:person.name, status, note:note?.trim() ?? ""};
    });
    const leaveCount = entries.filter(e => e.status === "leave").length;
    return {marked:edit.marked, presentCount:edit.marked ? students.length - leaveCount : 0,
      lateCount:entries.length - leaveCount, leaveCount, entries};
  }

  function save(ctx, previous, edits, reason) {
    const {c} = ctx;
    if (!previous.enabled) rule("ATTENDANCE_NOT_ENABLED");
    if (!previous.canMark) rule("ATTENDANCE_DAY_UNAVAILABLE");
    if (!edits.morning && !edits.afternoon) rule("ATTENDANCE_PERIOD_REQUIRED");
    if (previous.date < previous.today && !reason) rule("ATTENDANCE_CORRECTION_REASON_REQUIRED");
    const change = {actor:actor(ctx), at:utc(), ...(reason ? {reason} : {})};
    for (const key of periods) {
      change[key] = edits[key] ? period(edits[key], previous.students) : previous[key];
    }
    c.attendanceDays.set(previous.date, {students:previous.students, history:[...previous.history, change]});
    c.attendanceRevision++;
    c.leaveRevision++;
    displayBump(c);
  }

  function writeAttendance(ctx) {
    const {c, body} = ctx;
    const today = dayAt();
    const previous = check(c, body, today);
    if (body.type === "enable") {
      if (body.date !== today) fail(409, "DATE_CHANGED", "REFRESH_SCHOOL_DATE");
      if (previous.enabled || !previous.students.length || body.morning || body.afternoon || body.reason !== undefined) {
        rule("INVALID_ATTENDANCE_ENABLE");
      }
      c.attendanceEnabledOn = today;
      c.attendanceDays = new Map();
      c.attendanceRevision = 1;
      c.source = null;
      c.leaveSourceChosen = true;
      c.leaves = null;
      c.leaveRevision++;
      displayBump(c);
      broadcast(c, "devices");
    } else {
      save(ctx, previous, body, body.reason?.trim());
    }
    return state(c, body.date, today);
  }

  function postDeviceAttendance(ctx) {
    const {c, body, binding} = ctx;
    bindingGuard(binding, body);
    const today = dayAt();
    if (body.date !== today) fail(409, "DATE_CHANGED", "REFRESH_SCHOOL_DATE");
    const previous = check(c, body, today);
    if (!previous.enabled) rule("ATTENDANCE_NOT_ENABLED");
    const {operationId, number, status, period} = body;
    if (period === "allDay" && status !== "leave") rule("ATTENDANCE_ALL_DAY_LEAVE_ONLY");
    const person = c.students.find(s => s.active && s.number === number);
    if (!person || !previous.students.some(s => s.studentId === person.studentId && s.number === number)) {
      rule("STUDENT_NOT_VERIFIED");
    }
    const edits = {};
    for (const key of period === "allDay" ? periods : [period]) {
      const entries = previous[key].entries;
      if (entries.some(e => e.studentId === person.studentId)) rule("ATTENDANCE_ALREADY_MARKED");
      edits[key] = {marked:true, entries:[...entries, {studentId:person.studentId, status}]};
    }
    save(ctx, previous, edits);
    return {operationId, date:today, number, name:person.name, status, period,
      attendanceRevision:rev(c), displayRevision:c.revisions.displayRevision};
  }

  function getAttendanceHistory({c, query}) {
    const to = query.to ?? dayAt();
    const from = query.from ?? addDays(to, -89);
    if (from > to || Date.parse(to) - Date.parse(from) >= 366 * 86_400_000) rule("ATTENDANCE_RANGE_INVALID");
    return range(c, from, to, query.studentId);
  }

  return {
    getAttendance:({c, query}) => {
      const today = dayAt();
      return state(c, query.date ?? today, today);
    },
    writeAttendance, postDeviceAttendance, getAttendanceHistory
  };
}
