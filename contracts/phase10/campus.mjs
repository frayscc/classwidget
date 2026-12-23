import {createServer} from "node:http";
import {randomUUID, randomBytes, createHash} from "node:crypto";
import {WebSocketServer} from "ws";
import {openapi, routes, validateEvent, validator} from "./validation.mjs";
import {addDays, assign, leader, countsForLeadership, findTerm, sourceDay, calendarIssue, planIssue} from "./rules.mjs";
import {projectTimetable, validateTimetable, validateTimetableVersion} from "./timetable-model.mjs";
import {attendanceDisplay, attendanceHandlers, attendanceLeave} from "./attendance.mjs";
import {announcementDisplay, announcementHandlers, publicAnnouncement} from "./announcements.mjs";
import {validateCountdown} from "./countdown-model.mjs";
import {createImportHandlers} from "./mock-import.mjs";

const COPY = structuredClone;
const token = () => randomBytes(24).toString("base64url");
const id = () => randomUUID();
export function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
export const digest = value => createHash("sha256").update(canonical(value)).digest("hex");
class ApiError extends Error {
  constructor(status, code, reason, details) {
    super(reason);
    this.status = status;
    this.body = {code,reason,...details};
  }
}
const fail = (...args) => {throw new ApiError(...args);};
const rule = reason => fail(422,"BUSINESS_RULE",reason);
const missing = () => fail(404,"NOT_FOUND","RESOURCE_UNAVAILABLE");
const forbidden = () => fail(403,"FORBIDDEN","CAPABILITY_REQUIRED");
const same = (a,b) => canonical(a) === canonical(b);
const homeroomRole=role=>role==="homeroom" || role==="coHomeroom";
const groupRef = group => group ? {groupId:group.groupId,name:group.name} : null;
const match = (a,b,keys=Object.keys(a)) => keys.every(key => a[key] === b[key]);
const revisions = () => ({
  rosterRevision:0,calendarRevision:0,planRevision:0,counterRevision:0,recordsRevision:0,displayRevision:0
});
function makeClass(data) {
  return {...COPY(data),revisions:{...revisions(),rosterRevision:Number(data.students.length>0),calendarRevision:Number(data.terms.length>0)},
    versions:[], leaves:null, leaveRevision:0, source:null, dayRevisions:new Map(), overrides:new Map(),
    nominations:new Map(), records:[], periodId:id(), balances:{}, retiredCredits:new Set(), rotationNext:{}, historyFrom:null,
    openDate:null, counterTerm:null, sealed:new Map(), periodBalances:new Map(), rotationFacts:[]};
}
export function createCampus({school, seed, now = Date.now, allowedOrigin, defaults = {}, snapshot, passwords,
  notify = () => {}, audit = () => {}, persistent = false, log = console.error} = {}) {
  const policy={...openapi["x-campus-defaults"],...defaults};
  for (const [key,value] of Object.entries(policy)) {
    const minimum=key==="cacheFutureDays"?0:1;
    const limit=key==="cacheFutureDays"?30:key==="challengeSeconds"?3600:365*86_400;
    if(!Number.isSafeInteger(value) || value<minimum || value>limit) throw Error("Invalid mock default: "+key);
  }
  const carried=snapshot?COPY(snapshot):null;
  const classes = carried?.classes ?? new Map((seed?.classes ?? []).map(data => [data.classId,makeClass(data)]));
  // Early Phase 12 snapshots used widget defaults for these switches.
  const withSwitches=event=>({showTargetDate:true,showDays:true,showProgress:true,...event});
  for (const c of classes.values()) if (c.countdowns) c.countdowns.events=c.countdowns.events.map(withSwitches);
  const teachers = carried?.teachers ?? new Map(Object.entries(seed?.credentials ?? {}).map(([teacherId, data]) => [teacherId,{
    teacherId,...data,active:!data.activationCode,disabled:false,schoolAdmin:teacherId==="schoolAdmin",
    assignments:new Map(teacherId==="homeroom"?[["class-a","homeroom"]]:
      teacherId==="crossClass"?[["class-a","subject"],["class-b","homeroom"]]:[])
  }]));
  const sessions = carried?.sessions ?? new Map();
  const devices = carried?.devices ?? new Map();
  if (!persistent) for (const device of devices.values()) device.disconnected=true;
  const pairings = carried?.pairings ?? new Map();
  const operations = carried?.operations ?? new Map();
  for (const {result} of operations.values()) {
    if (result?.countdownRevision!==undefined && Array.isArray(result.events)) result.events=result.events.map(withSwitches);
  }
  const challenges = carried?.challenges ?? new Map();
  const importStages = carried?.importStages ?? new Map();
  for (const session of sessions.values()) session.teacher=teachers.get(session.teacherId);
  for (const p of pairings.values()) {
    if (p.priorRef) p.prior=[...devices.values()].find(b=>b.bindingId===p.priorRef) ?? {revoked:true};
    if (p.approval?.sessionRef) p.approval.session=sessions.get(p.approval.sessionRef);
  }
  const streams = new Map();
  const wss = new WebSocketServer({noServer:true,maxPayload:8192,
    handleProtocols:protocols => protocols.has("classwidget.v1") ? "classwidget.v1" : false});
  const utc = (ms=now()) => new Date(ms).toISOString();
  const localDate = new Intl.DateTimeFormat("sv-SE",{timeZone:school.timeZone,year:"numeric",month:"2-digit",day:"2-digit"});
  const dayAt = () => localDate.format(now());
  function midnight(date) {
    const target=Date.parse(date+"T00:00:00Z");
    const offsetAt=new Intl.DateTimeFormat("en-GB",{timeZone:school.timeZone,timeZoneName:"longOffset"});
    const offset=ms=>{
      const value=offsetAt.formatToParts(ms).find(p=>p.type==="timeZoneName").value;
      const match=value.match(/GMT([+-])(\d{2}):(\d{2})/);
      if (!match) return 0;
      return (match[1]==="-"?-1:1)*(Number(match[2])*60+Number(match[3]))*60_000;
    };
    const candidate=target-offset(target);
    return utc(target-offset(candidate));
  }
  const currentPlan = (c,date=dayAt()) => c.versions
    .filter(v => v.effectiveFrom <= date).at(-1);
  const teacherSession = req => {
    const value=req.headers.cookie?.match(/(?:^|;\s*)cw_session=([^;]+)/)?.[1];
    if (!value) return;
    const session=sessions.get(digest(value));
    if (session?.expires>now()) return session;
  };
  const bearer = req => req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
  const deviceSession = req => {
    const value=bearer(req);
    if (!value) return;
    const hash=digest(value);
    return [...devices.values()].find(device=>device.tokenHash===hash);
  };
  const auth = req => {
    if (bearer(req)) {
      const binding = deviceSession(req);
      if (!binding || binding.revoked) fail(401,"BINDING_REVOKED","BINDING_NOT_ACTIVE");
      return {binding};
    }
    const session = teacherSession(req);
    if (!session?.teacher?.active) fail(401,"SESSION_EXPIRED","TEACHER_SESSION_REQUIRED");
    return {session};
  };
  const originOk = req => req.headers.origin === (allowedOrigin ?? "http://" + req.headers.host);
  // School-level file mutations use the same live teacher session as Studio.
  function authorizeSchoolAdmin(req) {
    const session=teacherSession(req);
    if (bearer(req) || !session?.teacher?.active || session.teacher.disabled) return 401;
    return session.teacher.schoolAdmin && originOk(req) && req.headers["x-csrf-token"]===session.csrf ? 200 : 403;
  }
  const roleFor = (session,c) => session?.teacher.assignments.get(c?.classId);
  const grantEpoch=(session,c)=>session?.teacher.assignmentEpoch?.get(c?.classId) ?? 0;
  const roleAllows = (session,c,cap) => {
    const role = roleFor(session,c);
    return homeroomRole(role) || (role === "subject" && (cap === "read" || cap === "announce"));
  };
  function broadcast(c,kind) {
    notify({kind,classId:c.classId});
    for (const [ws,sub] of streams) {
      if (ws.readyState !== 1) continue;
      if (sub.binding?.classId === c.classId && !sub.binding.revoked && sub.subscribed && kind === "display") {
        ws.send(JSON.stringify({type:"display.changed",bindingId:sub.binding.bindingId,
          generation:sub.binding.generation,displayRevision:c.revisions.displayRevision}));
      }
      if (!sub.session?.teacher.active || !sessions.has(sub.session.token) ||
        !sub.classes.has(c.classId) || !roleAllows(sub.session,c,kind==="devices"?"manageDevices":"read")) continue;
      ws.send(JSON.stringify(kind==="devices"
        ? {type:"devices.changed",classId:c.classId,displayRevision:c.revisions.displayRevision}
        : {type:"class.changed",classId:c.classId,revisions:c.revisions}));
    }
  }
  function displayBump(c) {
    c.revisions.displayRevision++;
    broadcast(c,"display");
  }
  function activateTerm(c,date) {
    const term=findTerm(c.terms,date);
    if (!term || c.counterTerm===term.termId) return;
    if (c.counterTerm) {
      c.periodId=id();
      c.balances={};
      c.rotationNext={};
      c.revisions.counterRevision++;
    }
    c.counterTerm=term.termId;
    c.periodBalances.set(c.periodId,c.balances);
  }

  const localHour = new Intl.DateTimeFormat("en-GB",{timeZone:school.timeZone,hour:"2-digit",hourCycle:"h23"});
  function dutyCutoff(ms) {
    const date=localDate.format(ms);
    return Number(localHour.format(ms))>=18 ? date : addDays(date,-1);
  }
  // The minute sweep first loads only class headers. Never resolve an allocation
  // until the class-specific transaction has loaded its roster and duty history.
  function dueDutyClasses() {
    const cutoff=dutyCutoff(now());
    return [...classes.values()].filter(c=>c.openDate && (!c.autoThrough || c.autoThrough<cutoff)).map(c=>c.classId);
  }
  function settleDuty(classId) {
    const c=classes.get(classId);
    if (c) touchDay(c);
  }
  function studentSnapshot(roster,studentId) {
    const row=roster.find(s=>s.studentId===studentId && s.active);
    if (!row) rule("STUDENT_NOT_ACTIVE");
    return {studentId,number:row.number,name:row.name};
  }
  function serviceFact(d,student,actualId,periodId,verification) {
    return {termId:d.termId,group:d.group,members:d.members.map(m=>({student:student(m.studentId),area:m.area})),
      planned:student(d.plannedStudentId),actual:student(actualId),policy:d.leadership,verification,
      periodId,substitute:d.plannedStudentId!==actualId,...d.penalty?{penalty:d.penalty}:{}};
  }
  function settleDate(c,d) {
    const {date,actualStudentId}=d;
    if (date<=c.autoThrough) return false;
    c.autoThrough=date;
    // An explicit reversal is final for automation, even before 18:00.
    if (!d.group || !d.plannedStudentId || !actualStudentId ||
        c.records.some(e=>e.type==="confirm" && e.date===date)) return false;
    const eventId=id(),occurredAt=utc();
    const entry={requestId:eventId,operation:"automaticDuty",actor:"system",classId:c.classId,at:occurredAt,date};
    if (!d.penalty && (periodCounts(c,c.periodId).get(actualStudentId) ?? 0)>=9999) {
      audit({...entry,status:422,error:"COUNTER_LIMIT"});
      return false;
    }
    const fact=serviceFact(d,key=>studentSnapshot(c.students,key),actualStudentId,c.periodId,"automatic");
    const {planRevision,calendarRevision,rosterRevision}=c.revisions;
    c.records.push({eventId,date,type:"confirm",occurredAt,actor:{kind:"system"},
      planRevision,calendarRevision,rosterRevision,fact,reversedBy:null});
    if (!c.nominations.get(date)?.temporary) c.nominations.delete(date);
    c.dayRevisions.set(date,(c.dayRevisions.get(date) ?? 0)+1);
    if (!d.penalty) c.revisions.counterRevision++;
    c.revisions.recordsRevision++;
    audit({...entry,status:200});
    return true;
  }
  function touchDay(c) {
    const stamp=now(),today=localDate.format(stamp);
    // An upgrade must not create confirmations for pre-upgrade dates.
    c.autoThrough ??= addDays(today,-1);
    const rollover=c.openDate && c.openDate<today;
    for (let date=c.openDate;date && date<today;date=addDays(date,1)) {
      activateTerm(c,date);
      const plan=currentPlan(c,date)?.plan;
      const allocation=resolveDay(c,date);
      settleDate(c,allocation);
      const service=activeService(c,date);
      if (matchesService(allocation,service?.fact)) allocation.actualStudentId=service.fact.actual.studentId;
      c.sealed.set(date,COPY({allocation,students:c.students,groups:plan?.groups ?? [],
        periodId:c.periodId,rosterRevision:c.revisions.rosterRevision,planRevision:c.revisions.planRevision,
        calendarRevision:c.revisions.calendarRevision}));
      if (service && countsForLeadership(service)) c.rotationFacts.push(COPY(service));
    }
    c.openDate=today;
    activateTerm(c,today);
    const credited=c.autoThrough<today && dutyCutoff(stamp)===today && settleDate(c,resolveDay(c,today));
    if (rollover || credited) displayBump(c);
  }

  const isOnline=binding=>!!binding && !binding.revoked && !binding.disconnected &&
    now()-Date.parse(binding.lastSeenAt)<policy.presenceSeconds*1000;
  const sourceBinding=c=>[...devices.values()].find(d=>d.bindingId===c.source);
  function expireLeave(c) {
    const snapshot=c.leaves;
    if (!snapshot) return;
    if (snapshot.date!==dayAt()) invalidateLeave(c,"DATE_CHANGED");
    else if (snapshot.validUntil<=now()) invalidateLeave(c,"STALE");
    else if (!isOnline(sourceBinding(c))) invalidateLeave(c,"SOURCE_OFFLINE");
  }
  function touchBinding(binding) {
    expireLeave(classes.get(binding.classId));
    binding.lastSeenAt=utc();
    binding.disconnected=false;
  }
  function guardFor(c,date) {
    expireLeave(c);
    const {rosterRevision,calendarRevision,planRevision} = c.revisions;
    return {rosterRevision,calendarRevision,planRevision,dayRevision:c.dayRevisions.get(date) ?? 0,leaveRevision:c.leaveRevision};
  }
  const versionConflict = c => fail(409,"REVISION_CONFLICT","REVIEW_CURRENT_STATE",{current:c.revisions});
  const selectionFor=(group,plan)=>digest([group.members,group.leadership,plan.duties]);
  const activeService=(c,date)=>c.records.find(event=>event.type==="confirm" && event.date===date && !event.reversedBy);
  function earlierContinuous(c,term) {
    return term && c.versions.find(v=>v.plan.rotation && v.effectiveFrom<term.firstMonday &&
      v.plan.rotation.startDate<term.firstMonday);
  }

  function rolloverAnchorIssue(c,plan) {
    if (!plan.rotation) return;
    const term=findTerm(c.terms,plan.rotation.startDate);
    if (!earlierContinuous(c,term)) return;
    let first=term.firstMonday;
    while (first<plan.rotation.startDate && !sourceDay(term,first)) first=addDays(first,1);
    if (first!==plan.rotation.startDate || plan.rotation.startGroupId!==plan.groups[0].groupId) {
      return "TERM_ROTATION_MUST_START_FIRST_GROUP";
    }
  }

  // A new plan may keep a group but move its original leader. Preview and
  // publication must agree on which one-day assignments require review.
  function retainsOverride(plan,target) {
    if (target?.kind!=="group") return true;
    const group=plan?.groups.find(g=>g.groupId===target.groupId);
    return !!group && (!target.penalty || group.members.some(m=>m.studentId===target.penalty.leaderId));
  }
  function resolveDay(c,date,proposed) {
    const plan=proposed ?? currentPlan(c,date)?.plan;
    const previous=plan?.rotation && earlierContinuous(c,findTerm(c.terms,date));
    const allocationPlan=previous?{...plan,rotation:previous.plan.rotation}:plan;
    const target=c.overrides.get(date);
    const override=retainsOverride(plan,target)?target:undefined;
    const {state,source,group,term}=assign(allocationPlan,c.terms,date,override);
    if (group && source==="override" && override.penalty) {
      const {penalty}=override;
      return {date,termId:term.termId,state,source,group:groupRef(group),members:group.members,
        plannedStudentId:penalty.leaderId,actualStudentId:penalty.leaderId,leadership:"fixed",penalty};
    }
    const forecastPeriod=term?.termId===c.counterTerm;
    const plannedStudentId=group ? leader(group,plan.duties,c.students,c.records,forecastPeriod?c.balances:{},
      forecastPeriod?c.periodId:null,date,forecastPeriod?c.rotationNext:{},c.retiredCredits,
      c.rotationFacts.filter(e=>e.fact.termId===term.termId)) : null;
    const picked=c.nominations.get(date);
    const nominated=!!group && picked?.groupId===group.groupId &&
      group.members.some(member=>member.studentId===picked.actualStudentId) && picked.selection===selectionFor(group,plan);
    return {date,termId:term?.termId ?? null,state,source,group:groupRef(group),members:group?.members ?? [],
      plannedStudentId:plannedStudentId ?? (nominated && picked.temporary?picked.actualStudentId:null),
      actualStudentId:nominated?picked.actualStudentId:plannedStudentId,
      leadership:group ? (plan.duties==="flexible"?"least":group.leadership.policy) : null};
  }

  function matchesService(allocation,fact) {
    const memberKeys=members=>members.map(({studentId,area})=>canonical([studentId,area])).sort();
    return !!fact && fact.group.groupId===allocation.group?.groupId && same(fact.penalty,allocation.penalty) &&
      fact.planned.studentId===allocation.plannedStudentId && fact.policy===allocation.leadership &&
      same(memberKeys(allocation.members),memberKeys(fact.members.map(m=>({studentId:m.student.studentId,area:m.area}))));
  }

  function getDays(c,date,proposed) {
    const sealed=c.sealed.get(date);
    const allocation=sealed?.allocation ?? (date<dayAt()
      ? {...resolveDay(c,date),state:"unpublished",source:"none",group:null,members:[],
        plannedStudentId:null,actualStudentId:null,leadership:null}
      : resolveDay(c,date,proposed));
    const event=!proposed && activeService(c,date);
    const fact=event?.fact;
    const confirmed=matchesService(allocation,fact) && (!sealed || fact.actual.studentId===allocation.actualStudentId);
    return {...allocation,sealed:!!sealed,
      actualStudentId:confirmed?fact.actual.studentId:allocation.actualStudentId,
      service:fact?{eventId:event.eventId,group:fact.group,planned:fact.planned,actual:fact.actual,
        ...fact.penalty?{penalty:fact.penalty}:{},
        ...event.actor.kind==="system"?{automatic:true}:{}}:null,
      ...date===dayAt() && allocation.actualStudentId && date>c.autoThrough &&
        !c.records.some(e=>e.type==="confirm" && e.date===date) ? {autoConfirmPending:true}:{},
      serviceConfirmed:confirmed,guard:guardFor(c,date)};
  }
  function range(from,to,max=366) {
    if (from>to || to>addDays(from,max-1)) rule("INVALID_DATE_RANGE");
    const dates = [];
    for (let day=from;day<=to;day=addDays(day,1)) dates.push(day);
    return dates;
  }
  const currentMutation = (c,body) => ({operationId:body.operationId,revisions:c.revisions});
  function me(session) {
    const {teacher} = session;
    return {schoolId:school.schoolId,teacherId:teacher.teacherId,username:teacher.username,
      timeZone:school.timeZone,schoolAdmin:teacher.schoolAdmin,csrfToken:session.csrf,
      classes:[...teacher.assignments.entries()].map(([classId,role]) => ({classId,name:classes.get(classId).name,role,
        capabilities:homeroomRole(role)?["read","edit","export","manageDevices","import"]:["read"]}))};
  }
  function login(body,response,activate=false) {
    const teacher = body.schoolId===school.schoolId &&
      [...teachers.values()].find(t => t.username.toLowerCase()===body.username.toLowerCase() && !t.disabled);
    if (activate) {
      if (!teacher?.activationCode || teacher.activationCode!==(persistent?digest(body.activationCode):body.activationCode) ||
        (teacher.activationExpiry && teacher.activationExpiry<=now())) fail(422,"ACTIVATION_INVALID","INVALID_OR_EXPIRED_CODE");
      teacher.password=passwords?passwords.hash(body.password):body.password;
      teacher.activationCode=null;
      teacher.active=true;
    } else {
      const valid=passwords?passwords.verify(body.password,teacher?.password):teacher?.password===body.password;
      if (!teacher?.active || !valid) fail(401,"UNAUTHENTICATED","INVALID_CREDENTIALS");
    }
    const raw=token();
    const session={teacher,teacherId:teacher.teacherId,csrf:token(),token:digest(raw),expires:persistent?now()+43_200_000:Infinity};
    sessions.set(session.token,session);
    response.setHeader("Set-Cookie","cw_session="+raw+"; HttpOnly; SameSite=Strict; Path=/"+(persistent?"; Secure":""));
    return me(session);
  }

  function revokeDevice(binding) {
    binding.revoked=true;
    notify({kind:"revoked",classId:binding.classId,bindingId:binding.bindingId,generation:binding.generation});
    const c=classes.get(binding.classId);
    if (c.source===binding.bindingId) changeLeaveSource(c,null);
    for (const [ws,sub] of streams) if (sub.binding===binding) {
      ws.send(JSON.stringify({type:"binding.revoked",bindingId:binding.bindingId,generation:binding.generation}));
      ws.close(4403);
    }
    broadcast(c,"devices");
  }
  function changeLeaveSource(c,source) {
    if (c.source===source) return;
    c.source=source;
    c.leaves=null;
    c.leaveUnknown="SOURCE_CHANGED";
    c.leaveInvalidatedAt=now();
    c.leaveRevision++;
  }
  function bindingGuard(binding,body) {
    if (binding.bindingId!==body.bindingId || binding.generation!==body.generation) {
      fail(409,"REVISION_CONFLICT","BINDING_GENERATION_CHANGED");
    }
  }
  function liveApproval(p) {
    if (!p.approval) return false;
    const {classId,session}=p.approval;
    return !!session && sessions.has(session.token) && session.expires>now() && session.teacher.active &&
      homeroomRole(session.teacher.assignments.get(classId));
  }
  function pairing(body,code=false) {
    const p = code ? [...pairings.values()].find(p => p.code===digest(body.code)) : pairings.get(body.pairingId);
    if (!p || (!code && p.secret!==digest(body.initiatorSecret))) missing();
    if (p.cancelled) fail(410,"PAIRING_CANCELLED","PAIRING_CANCELLED");
    if (p.exchanged) fail(409,"PAIRING_USED","PAIRING_ALREADY_EXCHANGED");
    if (p.expires<=now()) fail(410,"PAIRING_EXPIRED","PAIRING_EXPIRED");
    return p;
  }
  const actor = ({session,binding}) => session ? {kind:"teacher",teacherId:session.teacher.teacherId} :
    {kind:"device",deviceId:binding.deviceId,bindingId:binding.bindingId,deviceName:binding.deviceName};
  const subjectSession = ({session,binding}) => session?.token ?? binding?.bindingId;
  function statusFor(c,date,studentId) {
    expireLeave(c);
    const leaveRevision=c.leaveRevision;
    const roster=date<dayAt()?c.sealed.get(date)?.students:c.students;
    if (!roster?.some(row=>row.studentId===studentId && row.active)) rule("STUDENT_NOT_VERIFIED");
    const result={date,studentId,leaveRevision};
    if (c.attendanceEnabledOn && date>=c.attendanceEnabledOn && date<=dayAt()) {
      return {...result,...attendanceLeave(c,date,studentId)};
    }
    if (date<dayAt()) return {...result,state:"unknown",reason:"HISTORICAL_UNAVAILABLE"};
    if (date!==dayAt()) rule("FUTURE_LEAVE_UNAVAILABLE");
    if (c.leaves?.complete) return {...result,state:c.leaves.students.includes(studentId)?"present":"clear"};
    return {...result,state:"unknown",reason:c.leaves?"INCOMPLETE_MAPPING":
      c.leaveUnknown ?? (!c.source?"NO_SOURCE":isOnline(sourceBinding(c))?"NO_SNAPSHOT":"SOURCE_OFFLINE")};
  }

  function leaveCheck(ctx,studentId) {
    const {body,c,correction}=ctx;
    const status=statusFor(c,body.date,studentId);
    const required=status.state==="present" || (status.state==="unknown" && (body.type==="skip" || correction));
    const content=digest({...body,operationId:null,challengeId:null});
    if (body.challengeId) {
      const ch=challenges.get(body.challengeId);
      if (!ch || ch.session!==subjectSession(ctx) || ch.classId!==c.classId || ch.content!==content ||
          ch.epoch!==grantEpoch(ctx.session,c) || ch.expires<=now() || !required ||
          ch.state!==status.state || ch.reason!==status.reason) fail(409,"CHALLENGE_INVALID","RECHECK_LEAVE_STATUS");
      challenges.delete(body.challengeId);
      return status.state==="present"?"present_verified":"unknown_verified";
    }
    if (required) {
      const challengeId=id();
      challenges.set(challengeId,{classId:c.classId,session:subjectSession(ctx),content,state:status.state,
        reason:status.reason,epoch:grantEpoch(ctx.session,c),expires:now()+policy.challengeSeconds*1000});
      const present=status.state==="present";
      fail(409,present?"LEAVE_PRESENT":"LEAVE_UNKNOWN",present?"ON_LEAVE":status.reason,
        {challengeId,expiresIn:policy.challengeSeconds,...status.leavePeriods ? {leavePeriods:status.leavePeriods} : {}});
    }
    return status.state==="clear"?"clear":"unknown_unverified";
  }

  function checkPenalty(c,date,group,target) {
    const {sourceDate,leaderId}=target.penalty;
    if (sourceDate>=date || sourceDate>dayAt()) rule("PENALTY_SOURCE_DATE_INVALID");
    // Match the actual service, even if a later same-day override changed
    // the displayed group. An unconfirmed day uses its current duty leader.
    const source=getDays(c,sourceDate);
    const previousGroup=source.service?.group ?? source.group;
    const previousLeader=source.service?.actual.studentId ?? source.actualStudentId;
    if (previousGroup?.groupId!==group.groupId || previousLeader!==leaderId) rule("PENALTY_SOURCE_CHANGED");
    if (!group.members.some(m=>m.studentId===leaderId)) rule("PENALTY_LEADER_NOT_IN_GROUP");
    studentSnapshot(c.students,leaderId);
  }

  function action(ctx) {
    const {c,body,correction}=ctx;
    const {date,type}=body;
    const d=getDays(c,date);
    const historical=c.sealed.get(date);
    if (correction) {
      if (date>=dayAt() || !historical) rule("SEALED_DAY_REQUIRED");
    } else if (type!=="override" && date!==dayAt()) fail(409,"DATE_CHANGED","REFRESH_SCHOOL_DATE");
    if (!d.termId) rule("TERM_REQUIRED");
    const active=(kind,test) => c.records.find(e => e.type===kind && !e.reversedBy && e.date===date && test(e));
    if (type==="confirm" && active("confirm",()=>true) ||
        type==="skip" && active("skip",e=>e.fact.student.studentId===body.studentId)) {
      fail(409,"ALREADY_RECORDED","ACTIVE_FACT_EXISTS");
    }
    if (!match(body.guard,d.guard)) versionConflict(c);
    const before=correction && (type==="confirm" || type==="undoService") ? displayDays(c,true) : null;
    const record={eventId:id(),date,type,occurredAt:utc(),actor:actor(ctx),
      planRevision:historical?.planRevision ?? c.revisions.planRevision,
      calendarRevision:historical?.calendarRevision ?? c.revisions.calendarRevision,
      rosterRevision:historical?.rosterRevision ?? c.revisions.rosterRevision};
    const replaced=body.replacesEventId && c.records.find(event=>event.eventId===body.replacesEventId &&
      event.date===date && event.type===type && event.reversedBy &&
      (type!=="skip" || event.fact.student.studentId===body.studentId));
    if (body.replacesEventId && !replaced) rule("CORRECTION_LINK_INVALID");
    if (correction) record.correction={reason:body.reason.trim(),replacesEventId:replaced?.eventId ?? null};
    const student=studentId=>studentSnapshot(historical?.students ?? c.students,studentId);
    if (type==="confirm" || type==="nominate") {
      if (d.penalty && (type==="nominate" || body.actualStudentId!==d.penalty.leaderId)) {
        rule(ctx.binding?"INVALID_LEADER_ACTION":"PENALTY_LEADER_FIXED");
      }
      if (!d.group || body.groupId!==d.group.groupId || (type==="confirm" && !d.plannedStudentId) ||
        !d.members.some(m=>m.studentId===body.actualStudentId)) rule("INVALID_LEADER_ACTION");
      if (type==="nominate") {
        if (d.service) rule("SERVICE_ALREADY_CONFIRMED");
        const plan=currentPlan(c,date).plan;
        const group=plan.groups.find(entry=>entry.groupId===body.groupId);
        student(body.actualStudentId);
        // A fixed group with no captain may still have a one-day leader. This
        // establishes today's plan only, without writing the permanent policy.
        const temporary=plan.duties==="fixed" && group.leadership.policy==="fixed" && !group.leadership.captainId;
        if (!temporary && body.actualStudentId===d.plannedStudentId) c.nominations.delete(date);
        else c.nominations.set(date,{groupId:body.groupId,actualStudentId:body.actualStudentId,
          temporary,selection:selectionFor(group,plan)});
      } else {
        if (!correction && d.actualStudentId!==body.actualStudentId) rule("ACTUAL_LEADER_CHANGED");
        const periodId=replaced?.fact.periodId ?? historical?.periodId ?? c.periodId;
        const actualCount=periodCounts(c,periodId).get(body.actualStudentId) ?? 0;
        if (!d.penalty && actualCount>=9999) rule("COUNTER_LIMIT");
        const verification=leaveCheck(ctx,body.actualStudentId);
        if (!c.nominations.get(date)?.temporary) c.nominations.delete(date);
        record.fact=serviceFact(d,student,body.actualStudentId,periodId,verification);
        record.reversedBy=null;
        if (!d.penalty) c.revisions.counterRevision++;
      }
    } else if (type==="skip") {
      const who=student(body.studentId);
      const g=(historical?.groups ?? currentPlan(c,date)?.plan.groups)?.find(group=>group.members.some(m=>m.studentId===body.studentId));
      const verification=leaveCheck(ctx,body.studentId);
      record.fact={termId:d.termId,student:who,studentGroup:groupRef(g),scheduledGroup:d.group,verification};
      record.reversedBy=null;
    } else if (type==="override") {
      if (date<dayAt() || !currentPlan(c,date)) rule("OVERRIDE_DATE_OR_PLAN_INVALID");
      if (d.service && (d.penalty || d.service.penalty || body.target.penalty)) rule("SERVICE_ALREADY_CONFIRMED");
      if (body.target.kind==="group") {
        if (!sourceDay(findTerm(c.terms,date),date)) rule("OVERRIDE_REQUIRES_SCHOOL_DAY");
        const group=currentPlan(c,date).plan.groups.find(g=>g.groupId===body.target.groupId);
        if (!group) rule("GROUP_UNKNOWN");
        if (body.target.penalty) checkPenalty(c,date,group,body.target);
      }
      c.nominations.delete(date);
      if (body.target.kind==="clear") c.overrides.delete(date);
      else c.overrides.set(date,body.target);
    } else {
      const event=active(type==="undoService"?"confirm":"skip",e=>e.eventId===body.eventId);
      if (!event) rule("FACT_NOT_ACTIVE");
      event.reversedBy=record.eventId;
      record.reverses=event.eventId;
      if (correction) record.correction.replacesEventId=event.eventId;
      if (type==="undoService" && !event.fact.penalty) c.revisions.counterRevision++;
    }
    const dayRevision=d.guard.dayRevision+1;
    c.dayRevisions.set(date,dayRevision);
    if (type==="nominate" || type==="override") record.day=getDays(c,date);
    c.records.push(record);
    c.revisions.recordsRevision++;
    if ((before && !same(before,displayDays(c,true))) ||
      (!correction && (type==="confirm" || type==="undoService" || type==="override" || type==="nominate"))) displayBump(c);
    else broadcast(c,"class");
    return {...currentMutation(c,body),dayRevision,eventId:record.eventId};
  }

  function periodCounts(c,periodId) {
    const balances=periodId===c.periodId?c.balances:c.periodBalances.get(periodId) ?? {};
    const counts=new Map(Object.entries(balances));
    for (const e of c.records) if (countsForLeadership(e) && e.fact.periodId===periodId && !c.retiredCredits.has(e.eventId)) {
      const studentId=e.fact.actual.studentId;
      counts.set(studentId,(counts.get(studentId) ?? 0)+1);
    }
    return counts;
  }

  function state(c) {
    const v=c.versions.at(-1);
    const today=dayAt();
    const penalties=[...c.overrides].filter(([date,target])=>date>=today && target.penalty)
      .sort(([a],[b])=>a.localeCompare(b)).flatMap(([date,target])=>{
        const plan=currentPlan(c,date)?.plan;
        const group=plan?.groups.find(g=>g.groupId===target.groupId);
        return group && retainsOverride(plan,target)?[{date,group:groupRef(group),penalty:target.penalty}]:[];
      });
    return {revisions:c.revisions,plan:v?.plan ?? null,effectiveFrom:v?.effectiveFrom ?? null,
      penalties,
      publishedBy:v?.publishedBy ?? null,publishedAt:v?.publishedAt ?? null,
      rulesVersion:"duty-2",counterPeriod:{periodId:c.periodId,termId:c.counterTerm},
      counts:[...periodCounts(c,c.periodId)].map(([studentId,count])=>({studentId,count}))};
  }

  function publish(ctx) {
    const {c,body}=ctx;
    if (!match(body.guard,c.revisions)) versionConflict(c);
    const reason=planIssue(body.plan,c.students,c.terms) ?? rolloverAnchorIssue(c,body.plan);
    if (reason) rule(reason);
    if (body.effectiveFrom<dayAt() || !findTerm(c.terms,body.effectiveFrom) ||
        (c.versions.at(-1)?.effectiveFrom > body.effectiveFrom)) rule("INVALID_EFFECTIVE_DATE");
    const retained=new Set(body.plan.groups.map(g=>g.groupId));
    for (const group of c.versions.at(-1)?.plan.groups ?? []) {
      if (!retained.has(group.groupId) && !body.acknowledgedRemovedGroups?.includes(group.groupId)) rule("REMOVED_GROUP_REQUIRES_REVIEW");
    }
    const invalid=[...c.overrides].filter(([date,o])=>date>=body.effectiveFrom && !retainsOverride(body.plan,o));
    if (invalid.some(([date,o])=>!body.acknowledgedRemovedOverrides?.some(x=>x.date===date && x.groupId===o.groupId))) {
      rule("REMOVED_OVERRIDE_REQUIRES_REVIEW");
    }
    const adjustment=body.counterAdjustment;
    if (adjustment) {
      if (c.revisions.counterRevision!==adjustment.counterRevision) versionConflict(c);
      if (adjustment.type==="clear") {
        c.periodId=id();
        c.balances={};
        c.periodBalances.set(c.periodId,c.balances);
      } else {
        const counts=Object.fromEntries(state(c).counts.map(x=>[x.studentId,x.count]));
        const active=new Set(c.students.filter(s=>s.active).map(s=>s.studentId));
        if (adjustment.entries.some(x=>!active.has(x.studentId)) ||
          new Set(adjustment.entries.map(x=>x.studentId)).size!==adjustment.entries.length) rule("INVALID_COUNT_STUDENT");
        if (adjustment.entries.some(x=>(counts[x.studentId] ?? 0)!==x.previous)) versionConflict(c);
        for (const x of adjustment.entries) {
          const credited=c.records.filter(event=>countsForLeadership(event) &&
            event.fact.periodId===c.periodId && event.fact.actual.studentId===x.studentId && !c.retiredCredits.has(event.eventId));
          const retire=Math.max(0,credited.length-x.next);
          for (const event of credited.slice(0,retire)) c.retiredCredits.add(event.eventId);
          c.balances[x.studentId]=x.next-(credited.length-retire);
        }
      }
      c.revisions.counterRevision++;
    }
    for (const [date] of invalid) c.overrides.delete(date);
    c.versions.push({effectiveFrom:body.effectiveFrom,plan:body.plan,publishedBy:actor(ctx),publishedAt:utc()});
    c.revisions.planRevision++;
    displayBump(c);
    return currentMutation(c,body);
  }
  const schoolCalendars=carried?.schoolCalendars ?? new Map();
  const schoolTemplate=()=>schoolCalendars.get("current") ?? {schoolCalendarRevision:0,terms:[],notes:[]};
  const dateOrder=(a,b)=>a.date.localeCompare(b.date);
  const byDate=terms=>terms.map(t=>({...t,exceptions:t.exceptions.toSorted(dateOrder)}));
  function checkNotes(notes) {
    if (notes.length>1000 || new Set(notes.map(n=>n.date)).size!==notes.length) rule("每天只能有一条备注，最多 1000 个日期");
    if (notes.some(n=>!n.text.trim() || n.text!==n.text.trim() || n.text.length>200)) rule("备注应为不超过 200 字的单行文字，首尾不能留空");
  }
  function checkClassCalendar(c,terms) {
    if (terms.length>100) rule("合并后的学期超过 100 个");
    const issue=calendarIssue(terms);
    if (issue) rule(issue);
    const previous=byDate(c.terms), requested=byDate(terms), today=dayAt();
    const frozen=term=>term.exceptions.filter(e=>e.date<today);
    for (const term of previous) {
      if (term.firstMonday>=today) continue;
      const next=requested.find(t=>t.termId===term.termId);
      if (!next || next.firstMonday!==term.firstMonday || (next.weeks<term.weeks &&
          addDays(next.firstMonday,next.weeks*7-1)<today) ||
          !same(frozen(term),frozen(next))) rule("PAST_CALENDAR_FROZEN");
    }
    if (c.versions.filter(v=>v===currentPlan(c) || v.effectiveFrom>dayAt())
      .some(v=>planIssue(v.plan,c.students,terms,{allowCancelledAnchor:true}))) rule("CALENDAR_PLAN_REFERENCE");
    if (c.timetable?.data) requireTimetable(c.timetable.data,terms);
  }
  function adoption(c,school) {
    const today=dayAt();
    // Never change a started term's identity or its sealed dates. Match
    // independently created class and school terms by first Monday.
    const retained=c.terms.filter(t=>t.firstMonday<today);
    const terms=[...retained];
    for (const term of school.terms) {
      if (addDays(term.firstMonday,term.weeks*7-1)<today) continue;
      const index=terms.findIndex(t=>t.firstMonday===term.firstMonday);
      if (index===-1) terms.push(term);
      else {
        const old=terms[index];
        terms[index]={...term,termId:old.termId,exceptions:[
          ...old.exceptions.filter(e=>e.date<today),...term.exceptions.filter(e=>e.date>=today)
        ].sort(dateOrder)};
      }
    }
    terms.sort((a,b)=>a.firstMonday.localeCompare(b.firstMonday));
    // Inherited notes can follow later edits. A teacher's own note wins
    // regardless of whether its date is in a term.
    const local=c.calendarSettings ?? {};
    const inherited=new Map((local.inherited ?? []).map(n=>[n.date,n.text]));
    const own=(local.notes ?? []).filter(n=>n.date<today || inherited.get(n.date)!==n.text);
    const taken=new Set(own.map(n=>n.date));
    const incoming=school.notes.filter(n=>!taken.has(n.date));
    const notes=[...own,...incoming].sort(dateOrder);
    const conflicts=[];
    try {
      checkNotes(notes);
      checkClassCalendar(c,terms);
      if (Buffer.byteLength(JSON.stringify({terms,notes}))>999000) rule("合并后日历过大，请精简备注或学期");
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const explanations={
        INVALID_TERM:"学校学期与已有学期重叠或编号重复，请先核对双方的首周日期。",
        INVALID_EXCEPTION:"学校学期范围与班级已有调休不一致。",
        PAST_CALENDAR_FROZEN:"学校日历与已封存的班级日期冲突。",
        CALENDAR_PLAN_REFERENCE:"当前值日排班仍引用待替换的上课日期。"
      };
      conflicts.push(explanations[error.body.reason] ?? error.body.reason);
    }
    return {preview:{terms,notes,conflicts},inherited:incoming};
  }
  function classCalendar(c) {
    const schoolCalendar=schoolTemplate();
    const result={calendarRevision:c.revisions.calendarRevision,terms:c.terms};
    if (c.calendarSettings || schoolCalendar.schoolCalendarRevision) result.notes=c.calendarSettings?.notes ?? [];
    if (schoolCalendar.schoolCalendarRevision) {
      result.schoolCalendar=schoolCalendar;
      result.schoolPreview=adoption(c,schoolCalendar).preview;
      result.appliedSchoolRevision=c.calendarSettings?.appliedSchoolRevision ?? 0;
    }
    return result;
  }
  function countdownState(c) {
    return {countdownRevision:c.countdowns?.revision ?? 0,displayRevision:c.revisions.displayRevision,
      events:c.countdowns?.events ?? []};
  }
  // Keep ended events available for offline transitions. Only the teacher's
  // enabled set and ordering affect what the device may receive.
  const visibleEvents=events=>events.filter(event=>event.enabled);
  function replaceCountdowns({c,body}) {
    const current=countdownState(c);
    if (body.countdownRevision!==current.countdownRevision) versionConflict(c);
    const {events}=body;
    const ids=new Set();
    for (const event of events) {
      if (ids.has(event.id)) rule("倒计时编号不能重复");
      ids.add(event.id);
      const issue=validateCountdown(event);
      if (issue) rule(issue);
    }
    if (!c.countdowns || !same(current.events,events)) {
      const revision=current.countdownRevision+1;
      const publish=!c.countdowns || !same(visibleEvents(current.events),visibleEvents(events));
      c.countdowns={revision,events,publishedRevision:publish?revision:c.countdowns.publishedRevision};
      if (publish) displayBump(c);
      else broadcast(c,"class");
    }
    return countdownState(c);
  }
  function timetableState(c) {
    return {calendarRevision:c.revisions.calendarRevision,displayRevision:c.revisions.displayRevision,
      timetableRevision:c.timetable?.revision ?? 0,data:c.timetable?.data ?? null,versions:c.timetable?.versions ?? []};
  }
  function requireTimetable(data,terms) {
    if (Buffer.byteLength(JSON.stringify(data))>256_000) rule("单份课程表不能超过 256000 字节");
    const issue=terms?validateTimetable(data,terms):validateTimetableVersion(data);
    if (issue) rule(issue);
  }
  function replaceTimetable({c,body}) {
    const current=timetableState(c);
    if (!match(body,current,["timetableRevision","calendarRevision"])) versionConflict(c);
    const {data,versions}=body;
    if (current.data && !data) rule("已发布的课程表不能撤下");
    if (data) requireTimetable(data,c.terms);
    const names=new Set(), ids=new Set();
    for (const version of versions) {
      if (!version.name.trim() || version.name.trim()!==version.name || names.has(version.name) || ids.has(version.id)) {
        rule("版本名称和编号不能重复，名称首尾不能留空");
      }
      names.add(version.name);
      ids.add(version.id);
      // Saved copies are snapshots. Only a published schedule depends on today's calendar.
      requireTimetable(version.data);
    }
    const publish=!same(current.data,data);
    if (publish || !same(current.versions,versions)) {
      const revision=current.timetableRevision+1;
      c.timetable={revision,data,versions,publishedRevision:publish?revision:c.timetable?.publishedRevision ?? 0};
      if (publish) displayBump(c);
      else broadcast(c,"class");
    }
    return timetableState(c);
  }
  function displayDays(c,dutyLeaders=false) {
    const counts=dutyLeaders?periodCounts(c,c.periodId):null;
    const from=dayAt(),to=addDays(from,policy.cacheFutureDays);
      const name=studentId=>c.students.find(s=>s.studentId===studentId)?.name ?? null;
      return range(from,to).map(date=>{
        const d=getDays(c,date);
        return {date,state:d.state,groupName:d.group?.name ?? null,
          ...dutyLeaders && date===from ? {groupId:d.group?.groupId ?? null,actualStudentId:d.actualStudentId}:{},
          members:d.members.map(m=>({name:name(m.studentId),area:m.area,
            ...counts && date===from ? {studentId:m.studentId,leaderCount:counts.get(m.studentId) ?? 0}:{}})),
          plannedName:name(d.plannedStudentId),actualName:name(d.actualStudentId),serviceConfirmed:d.serviceConfirmed,
          service:d.service?{groupName:d.service.group.name,actualName:d.service.actual.name}:null};
      });
  }
  const handles = {
    ...attendanceHandlers({dayAt, utc, actor, bindingGuard, displayBump, broadcast, rule, fail, versionConflict}),
    ...announcementHandlers({classes, devices, roleFor, homeroomRole, id, utc, dayAt, isOnline, broadcast,
      audit, displayBump, rule, forbidden, missing, versionConflict}),
    listTeachers:()=>({teachers:[...teachers.values()].map(t=>({teacherId:t.teacherId,username:t.username,
      name:t.name ?? t.username,status:t.disabled?"disabled":t.active?"active":"invited",schoolAdmin:t.schoolAdmin}))}),
    listClasses:()=>({classes:[...classes.values()].map(c=>({classId:c.classId,name:c.name}))}),
    listAssignments:({c})=>({classId:c.classId,members:[...teachers.values()].flatMap(t=>{
      const role=t.assignments.get(c.classId);
      return role?[{teacherId:t.teacherId,role}]:[];
    })}),
    getTeacherLeaveStatus:({c,query})=>statusFor(c,query.date,query.studentId),
    getDeviceLeaveStatus:({c,query})=>{
      if (query.date!==dayAt()) fail(409,"DATE_CHANGED","REFRESH_SCHOOL_DATE");
      return statusFor(c,query.date,query.studentId);
    },
    correctDuty:ctx=>action({...ctx,correction:true}),
    getCorrectionContext:({c,query})=>{
      const snapshot=c.sealed.get(query.date);
      if (!snapshot?.allocation.termId) rule("SEALED_DAY_REQUIRED");
      const groups=new Map(snapshot.groups.flatMap(g=>g.members.map(m=>[m.studentId,groupRef(g)])));
      return {day:getDays(c,query.date),students:snapshot.students.filter(s=>s.active).map(({studentId,number,name})=>({
        student:{studentId,number,name},group:groups.get(studentId) ?? null
      }))};
    },
    lookupPairing:({body})=>{
      const p=pairing(body,true);
      if (liveApproval(p)) fail(409,"PAIRING_USED","PAIRING_ALREADY_APPROVED");
      return {pairingId:p.pairingId,deviceName:p.deviceName,expiresAt:utc(p.expires)};
    },
    login:ctx=>login(ctx.body,ctx.res),
    activate:ctx=>login(ctx.body,ctx.res,true),
    getMe:({session})=>me(session),
    logout:({session,res})=>{
      sessions.delete(session.token);
      notify({kind:"auth",classId:""});
      for (const [ws,sub] of streams) if (sub.session===session) ws.close(4401);
      res.setHeader("Set-Cookie","cw_session=; Max-Age=0; HttpOnly; SameSite=Strict; Path=/"+(persistent?"; Secure":""));
    },
    createTeacher:({body})=>{
      if ([...teachers.values()].some(t=>t.username.toLowerCase()===body.username.toLowerCase())) rule("USERNAME_EXISTS");
      const teacherId=id();
      const activationCode=token();
      const activationExpiry=now()+86_400_000;
      teachers.set(teacherId,{teacherId,username:body.username,name:body.name,active:false,schoolAdmin:false,assignments:new Map(),activationCode:persistent?digest(activationCode):activationCode,activationExpiry});
      return {operationId:body.operationId,teacherId,activationCode,expiresAt:utc(activationExpiry)};
    },
    reissueActivation:({body,params})=>{
      const t=teachers.get(params.teacherId);
      if (!t || t.disabled || t.active) rule("TEACHER_NOT_PENDING");
      const code=token();
      t.activationCode=persistent?digest(code):code;
      t.activationExpiry=now()+86_400_000;
      return {operationId:body.operationId,teacherId:t.teacherId,activationCode:code,expiresAt:utc(t.activationExpiry)};
    },
    disableTeacher:({body,params,session})=>{
      const t=teachers.get(params.teacherId);
      if (!t) missing();
      if (t===session.teacher) rule("CANNOT_DISABLE_SELF");
      notify({kind:"auth",classId:""});
      t.active=false;
      t.disabled=true;
      t.activationCode=null;
      for (const [key,value] of sessions) if (value.teacher===t) sessions.delete(key);
      for (const [ws,sub] of streams) if (sub.session?.teacher===t) ws.close(4401);
      return {operationId:body.operationId};
    },
    createClass:({body})=>{
      const classId=id();
      classes.set(classId,makeClass({classId,name:body.name,students:[],terms:[]}));
      return {operationId:body.operationId,classId};
    },
    setAssignment:({body,c,params})=>setAssignment(c,params.teacherId,body),
    removeAssignment:({body,c,params})=>setAssignment(c,params.teacherId,body),
    getRoster:({c})=>({rosterRevision:c.revisions.rosterRevision,students:c.students}),
    replaceRoster:({c,body})=>{
      if (body.rosterRevision!==c.revisions.rosterRevision) versionConflict(c);
      if (new Set(body.students.map(s=>s.studentId)).size!==body.students.length ||
        new Set(body.students.filter(s=>s.active).map(s=>s.number)).size!==body.students.filter(s=>s.active).length) rule("DUPLICATE_STUDENT");
      if (c.students.some(s=>!body.students.some(row=>row.studentId===s.studentId))) rule("PRESERVE_STABLE_ENROLLMENT");
      if (c.versions.filter(v=>v===currentPlan(c) || v.effectiveFrom>dayAt())
        .some(v=>planIssue(v.plan,body.students,c.terms))) rule("ROSTER_PLAN_REFERENCE");
      if (!same(c.students,body.students)) {
        c.students=body.students;
        c.revisions.rosterRevision++;
        invalidateLeave(c,"INCOMPLETE_MAPPING");
        displayBump(c);
      }
      return currentMutation(c,body);
    },
    getCountdowns:({c})=>countdownState(c),
    replaceCountdowns,
    getTimetable:({c})=>timetableState(c),
    replaceTimetable,
    getSchoolCalendar:schoolTemplate,
    replaceSchoolCalendar:({body})=>{
      const old=schoolTemplate();
      if (old.schoolCalendarRevision!==body.schoolCalendarRevision) fail(409,"REVISION_CONFLICT","REVIEW_SCHOOL_CALENDAR");
      const issue=calendarIssue(body.terms);
      if (issue) rule(issue);
      checkNotes(body.notes);
      const notes=body.notes.toSorted(dateOrder);
      if (!old.schoolCalendarRevision || !same(byDate(old.terms),byDate(body.terms)) || !same(old.notes,notes)) {
        schoolCalendars.set("current",{schoolCalendarRevision:old.schoolCalendarRevision+1,terms:body.terms,notes});
        for (const target of classes.values()) broadcast(target,"class");
      }
      return schoolTemplate();
    },
    getCalendar:({c})=>classCalendar(c),
    replaceCalendar:({c,body})=>{
      if (body.calendarRevision!==c.revisions.calendarRevision) versionConflict(c);
      const current=c.calendarSettings ?? {notes:[],appliedSchoolRevision:0,inherited:[]};
      let {terms,notes=current.notes}=body;
      let {appliedSchoolRevision,inherited}=current;
      if (body.adoptSchoolRevision!==undefined) {
        const school=schoolTemplate();
        if (body.adoptSchoolRevision!==school.schoolCalendarRevision) versionConflict(c);
        const merge=adoption(c,school);
        if (merge.preview.conflicts.length) rule(merge.preview.conflicts[0]);
        if (!same(terms,merge.preview.terms) || !same(notes,merge.preview.notes)) versionConflict(c);
        ({terms,notes}=merge.preview);
        appliedSchoolRevision=school.schoolCalendarRevision;
        inherited=merge.inherited;
      } else {
        checkNotes(notes);
        notes=notes.toSorted(dateOrder);
        const retained=new Map(notes.map(n=>[n.date,n.text]));
        inherited=inherited.filter(n=>retained.get(n.date)===n.text);
        checkClassCalendar(c,terms);
      }
      if (!same(byDate(c.terms),byDate(terms)) || !same(current.notes,notes) ||
          current.appliedSchoolRevision!==appliedSchoolRevision) {
        c.terms=terms;
        c.calendarSettings={notes,appliedSchoolRevision,inherited};
        c.revisions.calendarRevision++;
        for (const [date,override] of c.overrides) {
          const term=findTerm(c.terms,date);
          if (date>=dayAt() && override.kind==="group" && (!term || !sourceDay(term,date))) {
            c.overrides.delete(date);
            c.nominations.delete(date);
            c.dayRevisions.set(date,(c.dayRevisions.get(date) ?? 0)+1);
          }
        }
        activateTerm(c,dayAt());
        displayBump(c);
      }
      return currentMutation(c,body);
    },
    getPlan:({c})=>state(c),
    previewPlan:({c,body})=>{
      if (!match(body.guard,c.revisions)) versionConflict(c);
      if (body.from<dayAt()) rule("PAST_CALENDAR_FROZEN");
      const issue=planIssue(body.plan,c.students,c.terms) ?? rolloverAnchorIssue(c,body.plan);
      if (issue) rule(issue);
      const groupIds=new Set(body.plan.groups.map(g=>g.groupId));
      const issues=(c.versions.at(-1)?.plan.groups ?? []).filter(g=>!groupIds.has(g.groupId))
        .map(g=>({path:"groups/"+g.groupId,code:"GROUP_REMOVED",message:g.name}));
      for (const [date,o] of c.overrides) if (date>=body.from && !retainsOverride(body.plan,o)) {
        issues.push({path:"overrides/"+date,code:"OVERRIDE_REMOVED",message:o.groupId});
      }
      return {days:range(body.from,addDays(body.from,9)).map(date=>getDays(c,date,body.plan)),issues};
    },
    publishPlan:publish,
    getDays:({c,query})=>({days:range(query.from,query.to).map(date=>getDays(c,date)),issues:[]}),
    dutyAction:action,
    deviceDutyAction:action,
    getRecords:({c,query})=>{
      const {termId,from,to,groupId,ungrouped,studentId,type,cursor,limit=50}=query;
      if (groupId && ungrouped) rule("INCOMPATIBLE_GROUP_FILTERS");
      const term=c.terms.find(t=>t.termId===termId);
      if (!term) missing();
      const rows=c.records.filter(e=>{
        const original=e.reverses ? c.records.find(x=>x.eventId===e.reverses) : e;
        const data=original.fact;
        const eventTerm=data?.termId ?? findTerm(c.terms,e.date)?.termId;
        return eventTerm===termId && (!from || e.date>=from) && (!to || e.date<=to) && (!type || type===e.type)
          && (!groupId || (data?.group ?? data?.studentGroup ?? e.day?.group)?.groupId===groupId)
          && (!ungrouped || (original.type==="skip" && data.studentGroup===null))
          && (!studentId || [data?.student?.studentId,data?.planned?.studentId,data?.actual?.studentId,
            e.day?.actualStudentId].includes(studentId));
      }).toReversed();
      const at=cursor?rows.findIndex(row=>row.eventId===cursor)+1:0;
      if (cursor && !at) rule("INVALID_CURSOR");
      const items=rows.slice(at,at+limit);
      return {items,nextCursor:rows.length>at+limit?items.at(-1).eventId:null,recordsRevision:c.revisions.recordsRevision,historyFrom:c.historyFrom};
    },
    getSummary:({c,query})=>{
      const term=c.terms.find(t=>t.termId===query.termId);
      if (!term) missing();
      const groups=new Map();
      function row(group) {
        const key=group?.groupId ?? "";
        if (!groups.has(key)) groups.set(key,{group,scheduledDays:0,services:0,substitutes:0,skips:0});
        return groups.get(key);
      }
      const from=[term.firstMonday,query.from ?? term.firstMonday].sort().at(-1);
      const to=[dayAt(),addDays(term.firstMonday,term.weeks*7-1),query.to ?? dayAt()].sort()[0];
      if (from<=to) for (const date of range(from,to,693)) {
        const d=getDays(c,date);
        if (d.group) row(d.group).scheduledDays++;
      }
      for (const e of c.records) {
        if (e.reversedBy || e.fact?.termId!==query.termId || e.date<from || e.date>to) continue;
        if (countsForLeadership(e)) {
          const r=row(e.fact.group);
          r.services++;
          r.substitutes+=Number(e.fact.substitute);
        }
        if (e.type==="skip") row(e.fact.studentGroup).skips++;
      }
      return {termId:query.termId,historyFrom:c.historyFrom,groups:[...groups.values()]};
    },
    exportClass:({c})=>({schemaVersion:1,classId:c.classId,roster:handles.getRoster({c}),calendar:handles.getCalendar({c}),plan:state(c)}),
    startPairing:({body,req})=>{
      const prior=bearer(req)?deviceSession(req):null;
      if (bearer(req) && (!prior || prior.revoked)) fail(401,"BINDING_REVOKED","REPAIR_REQUIRES_ACTIVE_DEVICE");
      if (body.initiatorSecret.length<32) rule("PAIRING_SECRET_TOO_SHORT");
      const pairingId=id();
      const expires=now()+policy.pairingSeconds*1000;
      const code=randomBytes(5).toString("hex").toUpperCase();
      pairings.set(pairingId,{pairingId,expires,code:digest(code),secret:digest(body.initiatorSecret),deviceName:body.deviceName,prior,priorRef:prior?.bindingId});
      return {operationId:body.operationId,pairingId,code,expiresAt:utc(expires)};
    },
    approvePairing:({c,body,session})=>{
      const p=pairing(body,true);
      if (liveApproval(p)) fail(409,"PAIRING_USED","PAIRING_ALREADY_APPROVED");
      if (body.expectedDeviceName!==p.deviceName) rule("DEVICE_NAME_CHANGED");
      p.approval={classId:c.classId,session,sessionRef:session.token};
      return {operationId:body.operationId,pairingId:p.pairingId,deviceName:p.deviceName,classId:c.classId};
    },
    exchangePairing:({body})=>{
      const p=pairing(body);
      if (!liveApproval(p)) fail(409,"PAIRING_NOT_APPROVED","AWAITING_STUDIO");
      const {classId}=p.approval;
      if (p.prior?.revoked) fail(409,"REVISION_CONFLICT","OLD_BINDING_REVOKED");
      const c=classes.get(classId);
      if (p.prior) revokeDevice(p.prior);
      const result={operationId:body.operationId,schoolId:school.schoolId,classId,className:c.name,
        timeZone:school.timeZone,deviceId:p.prior?.deviceId ?? id(),bindingId:id(),
        generation:(p.prior?.generation ?? 0)+1,deviceToken:token()};
      const first=![...devices.values()].some(d=>d.classId===classId && !d.revoked);
      const {deviceToken:raw,...identity}=result;
      devices.set(result.deviceId,{...identity,tokenHash:digest(raw),deviceName:p.deviceName,lastSeenAt:utc(),
        appliedRevision:null,appliedAt:null,failure:null,revoked:false});
      if (first && !c.leaveSourceChosen && !c.attendanceEnabledOn) { changeLeaveSource(c,result.bindingId); c.leaveSourceChosen=true; }
      p.exchanged=true;
      broadcast(c,"devices");
      return result;
    },
    cancelPairing:({body})=>{
      pairing(body).cancelled=true;
      return {operationId:body.operationId};
    },
    listDevices:({c})=>({attendanceEnabled:!!c.attendanceEnabledOn,devices:[...devices.values()].filter(d=>d.classId===c.classId && !d.revoked).map(d=>({
      deviceId:d.deviceId,bindingId:d.bindingId,generation:d.generation,deviceName:d.deviceName,
      lastSeenAt:d.lastSeenAt,targetRevision:c.revisions.displayRevision,appliedRevision:d.appliedRevision,appliedAt:d.appliedAt,
      failure:d.failure,online:isOnline(d),leaveSource:d.bindingId===c.source
    }))}),
    revokeDevice:({c,body,params})=>{
      const b=devices.get(params.deviceId);
      if (!b || b.classId!==c.classId || b.revoked) missing();
      revokeDevice(b);
      return currentMutation(c,body);
    },
    setLeaveSource:({c,body})=>{
      if (c.attendanceEnabledOn) rule("ATTENDANCE_IS_LEAVE_SOURCE");
      if (body.bindingId && ![...devices.values()].some(d=>d.classId===c.classId && !d.revoked && d.bindingId===body.bindingId)) missing();
      c.leaveSourceChosen=true;
      changeLeaveSource(c,body.bindingId);
      broadcast(c,"devices");
      return currentMutation(c,body);
    },
    getDeviceContext:({c,binding})=>{
      const day=getDays(c,dayAt());
      delete day.autoConfirmPending;
      delete day.penalty;
      if (day.service) {
        delete day.service.automatic;
        delete day.service.penalty;
      }
      return {schoolId:binding.schoolId,classId:c.classId,bindingId:binding.bindingId,
        generation:binding.generation,today:dayAt(),isLeaveSource:c.source===binding.bindingId,
        students:c.students.filter(s=>s.active),day};
    },
    getDisplay:({c,binding,query})=>{
      const from=dayAt(), to=addDays(from,policy.cacheFutureDays);
      const termRanges=()=>c.terms.map(({firstMonday,weeks})=>({firstMonday,weeks}));
      return {schemaVersion:2,schoolId:binding.schoolId,classId:c.classId,bindingId:binding.bindingId,
        generation:binding.generation,displayRevision:c.revisions.displayRevision,timeZone:binding.timeZone,
        from,to,validUntil:midnight(addDays(to,1)),days:displayDays(c,query.dutyLeaders===1),
        ...query.attendance===1 && c.attendanceEnabledOn ? {attendance:attendanceDisplay(c,from)} : {},
        ...query.announcements===1 && c.announcements ? {announcements:announcementDisplay(c.announcements, query.chime === 1)} : {},
        ...query.calendar===1 ? {calendar:{
          calendarRevision:c.revisions.calendarRevision,terms:termRanges()
        }} : {},
        ...query.countdowns===1 && c.countdowns ? {countdowns:{
          countdownRevision:c.countdowns.publishedRevision,events:visibleEvents(c.countdowns.events)
        }} : {},
        ...query.timetable===1 && c.timetable?.data ? {timetable:{
          timetableRevision:c.timetable.publishedRevision,calendarRevision:c.revisions.calendarRevision,
          terms:termRanges(),
          data:projectTimetable(c.timetable.data,c.terms)
        }} : {}};
    },
    postApplied:({c,binding,body})=>{
      bindingGuard(binding,body);
      if (body.displayRevision>c.revisions.displayRevision) versionConflict(c);
      // Legacy clients acknowledge the outer revision without knowing about
      // notices. Only a dedicated, matching projection receipt counts here.
      if (body.announcementRevision!==undefined) {
        const revision=c.announcements?.revision ?? 0;
        if (body.announcementRevision>revision) versionConflict(c);
        if (revision && body.announcementRevision===revision && body.status==="applied") {
          if (body.displayRevision<c.announcements.displayRevision) versionConflict(c);
          if (revision>(binding.noticeReceipt?.revision ?? 0)) binding.noticeReceipt={revision,at:utc()};
        }
      }
      if (body.status==="applied" && (binding.appliedRevision===null || body.displayRevision>binding.appliedRevision)) {
        binding.appliedRevision=body.displayRevision;
        binding.appliedAt=utc();
        if (binding.failure?.displayRevision<=body.displayRevision) binding.failure=null;
      }
      if (body.status==="failed" && body.displayRevision>(binding.appliedRevision ?? -1) &&
          body.displayRevision>=(binding.failure?.displayRevision ?? -1)) {
        binding.failure={displayRevision:body.displayRevision,at:utc(),errorCode:body.errorCode};
      }
      broadcast(c,"devices");
      return {operationId:body.operationId};
    },
    reportLeave:({c,binding,body})=>{
      bindingGuard(binding,body);
      expireLeave(c);
      if (body.date!==dayAt()) fail(409,"DATE_CHANGED","REFRESH_SCHOOL_DATE");
      if (body.rosterRevision!==c.revisions.rosterRevision) versionConflict(c);
      const observed=Date.parse(body.observedAt);
      if (observed>now() || observed<(c.leaveInvalidatedAt ?? 0) ||
        observed+policy.leaveProofSeconds*1000<=now()) rule("LEAVE_OBSERVATION_STALE");
      const incoming={date:body.date,complete:body.complete,students:[...body.leaveStudentIds].sort()};
      if ((!incoming.complete && incoming.students.length) ||
          incoming.students.some(studentId=>!c.students.some(s=>s.studentId===studentId && s.active))) rule("LEAVE_MAPPING_INCOMPLETE");
      const previous=c.leaves;
      const contentChanged=!previous || !match(incoming,previous,["date","complete"]) || !same(previous.students,incoming.students);
      const changed=contentChanged || body.attendanceRevision!==previous?.attendanceRevision;
      if (previous && (observed<previous.observed || body.attendanceRevision<previous.attendanceRevision ||
        (contentChanged && body.attendanceRevision===previous.attendanceRevision))) versionConflict(c);
      if (changed) c.leaveRevision++;
      c.leaves={...incoming,observed,attendanceRevision:body.attendanceRevision,validUntil:observed+policy.leaveProofSeconds*1000};
      return currentMutation(c,body);
    },
    getTeacherOperation:getOperation,
    getDeviceOperation:getOperation,
    ...createImportHandlers({stages:importStages,now,utc,dayAt,fail,rule,missing,versionConflict,currentMutation,displayBump,activateTerm,invalidateLeave,
      stageMs:policy.importStageSeconds*1000,verifyMs:policy.challengeSeconds*1000,activeBinding:
      bindingId=>[...devices.values()].find(d=>!d.revoked && d.bindingId===bindingId),isOnline})
  };

  function invalidateLeave(c,reason) {
    c.leaves=null;
    c.leaveUnknown=reason;
    c.leaveInvalidatedAt=now();
    c.leaveRevision++;
  }
  function setAssignment(c,teacherId,body) {
    const teacher=teachers.get(teacherId);
    if (!teacher || teacher.disabled) missing();
    const primary=[...teachers.values()].find(t=>!t.disabled && t.assignments.get(c.classId)==="homeroom");
    if (body.role==="homeroom" && primary && primary!==teacher) rule("PRIMARY_HOMEROOM_EXISTS");
    if (body.role==="coHomeroom" && (!primary || primary===teacher)) rule("PRIMARY_HOMEROOM_REQUIRED");
    if (!homeroomRole(body.role)) for (const p of pairings.values()) {
      if (p.approval?.session.teacher===teacher && p.approval.classId===c.classId) p.approval=null;
    }
    if (teacher.assignments.get(c.classId)!==body.role) {
      teacher.assignmentEpoch ??= new Map();
      teacher.assignmentEpoch.set(c.classId,(teacher.assignmentEpoch.get(c.classId) ?? 0)+1);
    }
    if (body.role) teacher.assignments.set(c.classId,body.role);
    else teacher.assignments.delete(c.classId);
    broadcast(c,"class");
    for (const [ws,sub] of streams) if (sub.session?.teacher===teacher && sub.classes.has(c.classId)) {
      ws.send(JSON.stringify({type:"class.accessRevoked",classId:c.classId}));
      sub.classes.delete(c.classId);
    }
    return {operationId:body.operationId};
  }
  const keyFor = (ctx,operationId) => canonical([ctx.session?.teacher.teacherId ?? ctx.binding?.bindingId,
    ctx.c?.classId ?? "@school",operationId]);
  function getOperation(ctx) {
    const entry=operationEntry(keyFor(ctx,ctx.params.operationId));
    if (!entry || !entry.publicResult || !canReadOperation(ctx,entry)) missing();
    return {operationId:ctx.params.operationId,state:"completed",status:entry.status,result:entry.result};
  }
  function operationEntry(key) {
    const entry=operations.get(key);
    if (entry?.expires<=now()) {operations.delete(key); return undefined;}
    // Both operation lookup and idempotent replay may read an older notice result.
    if (entry?.capability==="announce" && Array.isArray(entry.result?.items))
      return {...entry,result:{...entry.result,items:entry.result.items.map(publicAnnouncement)}};
    return entry;
  }
  const operationExpiry=()=>now()+policy.operationRetentionDays*86_400_000;
  function canReadOperation(ctx,entry) {
    return ctx.binding || roleAllows(ctx.session,ctx.c,entry.capability);
  }

  async function dispatch(req,res) {
    const requestId=id();
    const url=new URL(req.url,"http://localhost");
    const route=routes.find(r=>r.method===req.method && r.pattern.test(url.pathname));
    let ctx, opKey, signature, out, status;
    try {
      if (!route) missing();
      const {operation}=route;
      const params=Object.fromEntries(route.pattern.exec(url.pathname).slice(1).map((v,i)=>[route.keys[i],decodeURIComponent(v)]));
      const publicRoute=!operation.security.length || operation["x-optional-auth"];
      const {session,binding}=publicRoute?{}:auth(req);
      const withSession=operation.security.some(spec=>spec.TeacherSession);
      if (!publicRoute && withSession!==!!session) forbidden();
      if (withSession && operation.security.some(spec=>spec.Csrf) &&
        (!originOk(req) || req.headers["x-csrf-token"]!==session.csrf)) forbidden();
      if (publicRoute && req.headers.origin && !originOk(req)) forbidden();
      const c=classes.get(binding?.classId ?? params.classId);
      const cap=operation["x-capability"];
      if (cap==="schoolAdmin" && !session.teacher.schoolAdmin) forbidden();
      if (params.classId && !c) missing();
      if (session && params.classId && cap!=="schoolAdmin" && !roleAllows(session,c,cap)) forbidden();
      if (binding && cap==="leaveSource" && c.source!==binding.bindingId) forbidden();
      if (c) { touchDay(c); expireLeave(c); }
      const epoch=grantEpoch(session,c);
      const query={};
      for (const p of operation.parameters ?? []) {
        let value=p.in==="path"?params[p.name]:url.searchParams.get(p.name);
        if (value===null && !p.required) continue;
        if (p.schema.type==="integer" && /^\d+$/.test(value)) value=Number(value);
        if (p.schema.type==="boolean" && ["true","false"].includes(value)) value=value==="true";
        if (!validator(p.schema)(value)) fail(422,"INVALID_INPUT","INVALID_PARAMETER");
        if (p.in==="query") query[p.name]=value;
      }
      let body;
      if (route.request) {
        let length=0;
        const chunks=[];
        for await (const chunk of req) {
          length+=chunk.length;
          if (length>1_000_000) fail(422,"INVALID_INPUT","BODY_TOO_LARGE");
          chunks.push(chunk);
        }
        try {body=JSON.parse(Buffer.concat(chunks).toString("utf8"));}
        catch {fail(400,"INVALID_INPUT","INVALID_JSON");}
        if (!validator(route.request)(body)) fail(422,"INVALID_INPUT","INVALID_BODY");
      }
      ctx={req,res,session,binding,c,params,query,body,cap};
      // Revalidate after async body read. Authorization changes cannot interleave with synchronous commit.
      if (!publicRoute) {
        const fresh=auth(req);
        if (fresh.session!==session || fresh.binding!==binding) forbidden();
        if (session && params.classId && cap!=="schoolAdmin" &&
          (!roleAllows(session,c,cap) || grantEpoch(session,c)!==epoch)) forbidden();
        if (binding && cap==="leaveSource" && c.source!==binding.bindingId) forbidden();
        if (c) touchDay(c);
        if (binding) touchBinding(binding);
      }
      const privateResult=["createTeacher","reissueActivation"].includes(operation.operationId);
      if (body?.operationId && !publicRoute) {
        opKey=keyFor(ctx,body.operationId);
        signature=digest([operation.operationId,params,query,body]);
        const stored=operationEntry(opKey);
        if (stored) {
          if (signature!==stored.signature) {
            opKey=null;
            fail(409,"OPERATION_ID_REUSED","REQUEST_CONTENT_CHANGED");
          }
          if (!stored.publicResult) {
            opKey=null;
            fail(409,"ALREADY_RECORDED","SECRET_RESPONSE_NOT_REPLAYABLE");
          }
          status=stored.status;
          out=stored.result;
        }
      }
      if (status===undefined) {
        if (!handles[operation.operationId]) throw Error("Missing handler: "+operation.operationId);
        out=handles[operation.operationId](ctx);
        status=Number(Object.keys(operation.responses).find(code=>code.startsWith("2")));
        if (opKey && privateResult) {
          operations.set(opKey,{signature,status,publicResult:false,capability:cap,expires:operationExpiry()});
          opKey=null;
        }
      }
    } catch(error) {
      if (!(error instanceof ApiError)) log("Campus operation failed",route?.operation.operationId);
      status=error.status ?? 503;
      out={...(error.body ?? {code:"TEMPORARY_FAILURE",reason:"INTERNAL_ERROR"}),requestId};
    }
    const schema=route?.operation.responses[status]?.content?.["application/json"].schema;
    if (schema && !validator(schema)(out)) {
      log(route.operation.operationId,validator(schema).errors?.map(e=>[e.instancePath,e.keyword]));
      status=503;
      out={code:"TEMPORARY_FAILURE",reason:"RESPONSE_SCHEMA",requestId};
      opKey=null;
    }
    if (opKey && !operations.has(opKey) && status<500) operations.set(opKey,{
      signature,status,result:COPY(out),publicResult:true,capability:ctx.cap,expires:operationExpiry()
    });
    if (route && (req.method!=="GET" || status===401 || status===403)) {
      audit({requestId,operation:route.operation.operationId,status,actor:ctx?.session?.teacherId ?? ctx?.binding?.bindingId,
        classId:ctx?.c?.classId,at:utc(),error:out?.code});
    }
    res.writeHead(status,{"Cache-Control":"no-store","X-Request-Id":requestId,
      ...(status===429?{"Retry-After":"1"}:{}),...(out?{"Content-Type":"application/json; charset=utf-8"}:{})});
    res.end(out?JSON.stringify(out):undefined);
  }

  const server=createServer((req,res)=>{dispatch(req,res).catch(()=>res.destroy());});
  server.on("upgrade",(req,socket,head)=>{
    try {
      if (req.url!=="/api/v1/events" || !req.headers["sec-websocket-protocol"]?.split(/,\s*/).includes("classwidget.v1")) {
        throw new Error("Invalid upgrade");
      }
      const {session,binding}=auth(req);
      if (binding) touchBinding(binding);
      if (session && !originOk(req)) throw new Error("Invalid origin");
      wss.handleUpgrade(req,socket,head,ws=>{
        const sub={session,binding,classes:new Set(),subscribed:false};
        streams.set(ws,sub);
        ws.on("error",()=>{});
        ws.on("close",()=>{
          streams.delete(ws);
          if (binding && ![...streams.values()].some(sub=>sub.binding===binding)) {
            binding.disconnected=true;
            const c=classes.get(binding.classId);
            expireLeave(c);
            if (binding.bindingId===c.source && c.leaveUnknown!=="SOURCE_OFFLINE") invalidateLeave(c,"SOURCE_OFFLINE");
            broadcast(c,"devices");
          }
        });
        ws.on("message",message=>{
          let command;
          try {command=JSON.parse(message);} catch {}
          if (!validateEvent("subscribe")(command)) {
            ws.send(JSON.stringify({type:"subscription.error",code:"INVALID_INPUT"}));
            return;
          }
          if (binding?command.classIds!==undefined:
              !command.classIds || command.classIds.some(key=>!roleAllows(session,classes.get(key),"read"))) {
            ws.send(JSON.stringify({type:"subscription.error",code:"FORBIDDEN"}));
            return;
          }
          sub.classes=new Set(command.classIds);
          if (binding) touchBinding(binding);
          sub.subscribed=true;
          const ack=binding?{bindingId:binding.bindingId,generation:binding.generation}:{classIds:[...sub.classes]};
          ws.send(JSON.stringify({type:"subscribed",...ack}));
        });
      });
    } catch {socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");}
  });
  function socketIdentity(req,heartbeat=false) {
    const {session,binding}=auth(req);
    if (session && !originOk(req)) forbidden();
    if (binding && heartbeat) touchBinding(binding);
    return binding ? {kind:"device",classId:binding.classId,bindingId:binding.bindingId,generation:binding.generation}
      : {kind:"teacher",teacherId:session.teacherId,classes:[...session.teacher.assignments.entries()]};
  }
  function disconnect(bindingId) {
    const b=[...devices.values()].find(device=>device.bindingId===bindingId && !device.revoked);
    if (!b) return;
    b.disconnected=true;
    const c=classes.get(b.classId);
    expireLeave(c);
    if (c.source===bindingId && c.leaveUnknown!=="SOURCE_OFFLINE") invalidateLeave(c,"SOURCE_OFFLINE");
    broadcast(c,"devices");
  }
  function prune() {
    for (const map of [operations,sessions,pairings,challenges,importStages]) {
      for (const [key,entry] of map) if (entry.expires<=now()) map.delete(key);
    }
    for (const c of classes.values()) expireLeave(c);
  }
  function checkpoint() {
    const basic={classes,teachers,devices,operations,schoolCalendars};
    if (!persistent) return COPY(basic);
    return COPY({...basic,
      sessions:new Map([...sessions].map(([key,{teacher,...session}])=>[key,session])),
      pairings:new Map([...pairings].map(([key,{prior,approval,...p}])=>[key,
        {...p,approval:approval?{classId:approval.classId,sessionRef:approval.sessionRef}:undefined}])),
      challenges,importStages});
  }
  const resetPresence=()=>{for (const binding of devices.values()) disconnect(binding.bindingId);};
  return {server,dispatch,authorizeSchoolAdmin,socketIdentity,disconnect,resetPresence,prune,dueDutyClasses,settleDuty,checkpoint,close:async()=>{
    for (const ws of wss.clients) ws.terminate();
    await new Promise(resolve=>server.close(resolve));
  }};
}
