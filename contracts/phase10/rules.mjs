// Executable contract examples for the mock. Production owns the rule table and durable history.
export const addDays = (date, days) =>
  new Date(Date.parse(date + "T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);
const offset = (from, to) => (Date.parse(to) - Date.parse(from)) / 86_400_000;
export const weekday = date => new Date(date).getUTCDay() || 7;
export const termEnd = term => addDays(term.firstMonday, term.weeks * 7 - 1);
export const findTerm = (terms, date) =>
  terms.find(term => term.firstMonday <= date && date <= termEnd(term));
const textOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const surnameKeys = {
  "陈": "chen", "单": "shan", "李": "li", "欧": "ou", "欧阳": "ouyang",
  "区": "ou", "解": "xie", "曾": "zeng", "赵": "zhao", "重": "chong",
  "王": "wang", "司马": "sima", "诸葛": "zhuge"
};
function surname(name) {
  const pair = [...name].slice(0, 2).join("");
  const key = surnameKeys[pair] ?? surnameKeys[[...name][0]];
  return key === undefined ? "1" + [...name][0] : "0" + key;
}
export function compareStudents(a, b) {
  const numericA = /^\d+$/.test(a.number);
  const numericB = /^\d+$/.test(b.number);
  const nA = a.number.replace(/^0+/, "");
  const nB = b.number.replace(/^0+/, "");
  return textOrder(surname(a.name), surname(b.name))
    || Number(numericB) - Number(numericA)
    || (numericA && numericB ? nA.length - nB.length || textOrder(nA, nB) : 0)
    || textOrder(a.number, b.number) || textOrder(a.studentId, b.studentId);
}
export function sourceDay(term, date) {
  const exception = term.exceptions.find(entry => entry.date === date);
  if (exception?.type === "cancel") return null;
  if (exception?.type === "makeup") return {weekday:exception.sourceWeekday, parity:exception.sourceParity, source:"makeup"};
  const day = weekday(date);
  if (day > 5) return null;
  const week = Math.floor(offset(term.firstMonday, date) / 7) + 1;
  return {weekday:day, parity:week % 2 ? "odd" : "even", source:"calendar"};
}

export function assign(plan, terms, date, override) {
  const term = findTerm(terms, date);
  if (!plan) return {state:"unpublished", source:"none", term};
  if (!term) return {state:"outsideTerm", source:"none"};
  const day = sourceDay(term, date);
  if (!day) return {state:"rest", source:"calendar", term};
  if (override?.kind === "rest") return {state:"rest", source:"override", term};
  if (override?.kind === "group") {
    const group = plan.groups.find(entry => entry.groupId === override.groupId);
    if (group) return {state:"scheduled", source:"override", group, term};
  }
  if (plan.mode === "weekly" || plan.mode === "alternating") {
    const index = day.weekday - 1 + (plan.mode === "alternating" && day.parity === "even" ? 5 : 0);
    return {state:"scheduled", source:day.source, group:plan.groups[index], term};
  }
  const {startDate,startGroupId} = plan.rotation;
  if (date < startDate) return {state:"beforeAnchor", source:day.source, term};
  const newTerm=term.firstMonday>startDate;
  let step=newTerm?0:plan.groups.findIndex(group=>group.groupId===startGroupId);
  for (let cursor=newTerm?term.firstMonday:startDate;cursor<date;cursor=addDays(cursor,1)) {
    if (sourceDay(term,cursor)) step++;
  }
  return {state:"scheduled", source:day.source, group:plan.groups[step % plan.groups.length], term};
}

// A penalty is a real assignment and an auditable service, but never a turn
// in either leadership algorithm, even after reversal or historical correction.
export function countsForLeadership(event) {
  return event.type==="confirm" && !event.reversedBy && !event.fact.penalty;
}

export function leader(group, dutyMode, students, records, balances, periodId, date, rotationNext = {}, retiredCredits = new Set(), rotationRecords = records) {
  const members = group.members.map(member => students.find(student => student.studentId === member.studentId))
    .filter(student => student?.active);
  const strategy = dutyMode === "flexible" ? "least" : group.leadership.policy;
  if (!members.length) return null;
  const previous = records.filter(event => event.date < date && countsForLeadership(event)
    && event.fact.group.groupId === group.groupId);
  const byId = id => members.find(member => member.studentId === id);
  if (strategy === "fixed") return byId(group.leadership.captainId)?.studentId ?? null;
  if (strategy === "rotate") {
    const last=rotationRecords.filter(event=>event.date<date && countsForLeadership(event) &&
      event.fact.group.groupId===group.groupId && event.fact.policy==="rotate").toSorted((a,b)=>textOrder(a.date,b.date)).at(-1);
    if (!last) return byId(rotationNext[group.groupId])?.studentId ?? members[0].studentId;
    const at = members.findIndex(member => member.studentId === last.fact.planned.studentId);
    const next = at < 0 ? 0 : (at + Number(!last.fact.substitute)) % members.length;
    return members[next].studentId;
  }
  function count(student) {
    return (balances[student.studentId] ?? 0) + previous.filter(event =>
      event.fact.periodId === periodId && !retiredCredits.has(event.eventId) && event.fact.actual.studentId === student.studentId).length;
  }
  return members.toSorted((a,b) => count(a) - count(b) || compareStudents(a,b))[0].studentId;
}

export function calendarIssue(terms) {
  const ordered = terms.toSorted((a,b) => textOrder(a.firstMonday,b.firstMonday));
  const issued = new Set();
  for (const [i,term] of ordered.entries()) {
    if (issued.has(term.termId) || weekday(term.firstMonday) !== 1 ||
      (i && termEnd(ordered[i - 1]) >= term.firstMonday)) return "INVALID_TERM";
    issued.add(term.termId);
    if (new Set(term.exceptions.map(e => e.date)).size !== term.exceptions.length
      || term.exceptions.some(e => !findTerm([term],e.date))) return "INVALID_EXCEPTION";
  }
}

export function planIssue(plan, students, terms, {allowCancelledAnchor=false}={}) {
  const seen = new Set();
  if (new Set(plan.groups.map(g => g.groupId)).size !== plan.groups.length) return "DUPLICATE_GROUP";
  const active = new Set(students.filter(row => row.active).map(row => row.studentId));
  for (const group of plan.groups) {
    if (plan.duties === "flexible" && group.leadership.policy !== "least") return "FLEXIBLE_REQUIRES_LEAST";
    for (const {studentId,area} of group.members) {
      if (!active.has(studentId) || seen.has(studentId)) return "INVALID_MEMBERSHIP";
      if (plan.duties === "flexible" && area !== null) return "FLEXIBLE_AREA";
      seen.add(studentId);
    }
    const captain = group.leadership.captainId;
    if (captain && !group.members.some(member => member.studentId === captain)) return "INVALID_CAPTAIN";
  }
  for (const {studentId} of plan.unassignedAreas ?? []) {
    if (plan.duties !== "fixed" || seen.has(studentId) || !active.has(studentId)) return "INVALID_UNASSIGNED_AREA";
    seen.add(studentId);
  }
  if (plan.rotation) {
    const term = findTerm(terms,plan.rotation.startDate);
    if (!term || (!allowCancelledAnchor && !sourceDay(term,plan.rotation.startDate)) ||
      !plan.groups.some(group => group.groupId === plan.rotation.startGroupId)) return "INVALID_ROTATION_START";
  }
}
