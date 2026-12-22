import type {CampusState, JsonRow, School, Signal} from "../../contracts/phase10/campus.mjs";

export const roots = {
  teachers:"teacher", classes:"class", devices:"binding", sessions:"auth_session",
  pairings:"pairing", challenges:"challenge", importStages:"import_stage", operations:"operation_result", schoolCalendars:"school_calendar"
} as const;
export const scoped = ["enrollment","term","calendar_settings","plan_version","timetable","countdowns","announcements","attendance_day","duty_day","duty_event","counter_period"] as const;
export type Table = (typeof roots)[keyof typeof roots] | (typeof scoped)[number];
export type Row = {table:Table; classId:string; id:string; data:JsonRow};
export type Assignment = {teacher_id:string; class_id:string; role:string};
type DayRow = {revision?:number; override?:unknown; nomination?:unknown; sealed?:unknown; rotation?:unknown};
export const tables: Table[] = [...Object.values(roots),...scoped];
export const isScoped = (table:Table) => (scoped as readonly string[]).includes(table);
const map = (value:unknown) => value as Map<string, JsonRow>;
const list = (value:unknown) => value as JsonRow[];

export function rowsFor(state:CampusState): {rows:Row[]; assignments:Assignment[]} {
  const rows: Row[] = [];
  const assignments: Assignment[] = [];
  const add = (table:Table, id:string, data:JsonRow, classId="") => rows.push({table,id,data,classId});
  for (const [domain,table] of Object.entries(roots)) {
    for (const [id,row] of state[domain] ?? []) {
      if (domain === "teachers") {
        const {assignments:memberships, assignmentEpoch, ...data} = row;
        for (const [class_id,role] of memberships as Map<string,string>) assignments.push({teacher_id:id,class_id,role});
        add(table,id,{...data, assignmentEpoch:[...(assignmentEpoch as Map<string,number> ?? [])]});
      } else if (domain === "classes") {
        const {students,terms,calendarSettings,timetable,countdowns,announcements,attendanceDays,versions,records,dayRevisions,overrides,nominations,sealed,rotationFacts,
          periodBalances,balances,retiredCredits,...data}=row;
        add(table,id,{...data,retiredCredits:[...(retiredCredits as Set<string>)]});
        if (calendarSettings) add("calendar_settings","current",calendarSettings as JsonRow,id);
        for (const [date,entry] of map(attendanceDays ?? new Map())) add("attendance_day",date,entry,id);
        if (announcements) add("announcements","current",announcements as JsonRow,id);
        if (countdowns) add("countdowns","current",countdowns as JsonRow,id);
        if (timetable) add("timetable","current",timetable as JsonRow,id);
        for (const [index,student] of list(students).entries()) add("enrollment",String(student.studentId),{...student,index},id);
        for (const [index,term] of list(terms).entries()) add("term",String(term.termId),{...term,index},id);
        for (const [index,plan] of list(versions).entries()) add("plan_version",String(index),{...plan,index},id);
        for (const [index,event] of list(records).entries()) add("duty_event",String(event.eventId),{...event,index},id);
        const days = new Map<string,DayRow>();
        const put = (date:string, part:DayRow) => days.set(date,{...days.get(date),...part});
        for (const [date,revision] of dayRevisions as Map<string,number>) put(date,{revision});
        for (const [date,override] of map(overrides)) put(date,{override});
        for (const [date,nomination] of map(nominations)) put(date,{nomination});
        for (const [date,entry] of map(sealed)) put(date,{sealed:entry});
        for (const entry of list(rotationFacts)) put(String(entry.date),{rotation:entry});
        for (const [date,entry] of days) add("duty_day",date,entry,id);
        const periods = new Map(map(periodBalances));
        periods.set(String(row.periodId),balances as JsonRow);
        for (const [periodId,counts] of periods) add("counter_period",periodId,counts,id);
      } else if (domain === "importStages" && row.preview) {
        const preview=row.preview as JsonRow;
        add(table,id,{...row,preview:{...preview,categories:[...(preview.categories as Set<string>)]}});
      } else {
        add(table,id,row);
      }
    }
  }
  return {rows,assignments};
}

export function unpack(dbRows:Row[], assignments:Assignment[]):CampusState {
  const state:CampusState = Object.fromEntries(Object.keys(roots).map(k=>[k,new Map()]));
  for (const [domain,table] of Object.entries(roots)) {
    state[domain]=new Map(dbRows.filter(row=>row.table===table).map(({id,data})=>[id,data]));
  }
  for (const stage of state.importStages.values()) if (stage.preview) {
    const preview=stage.preview as JsonRow;
    preview.categories=new Set(preview.categories as string[]);
  }
  for (const teacher of state.teachers.values()) {
    teacher.assignments=new Map();
    teacher.assignmentEpoch=new Map(teacher.assignmentEpoch as [string,number][]);
  }
  for (const row of assignments) {
    (state.teachers.get(row.teacher_id)!.assignments as Map<string,string>).set(row.class_id,row.role);
  }
  for (const [id,c] of state.classes) {
    const owned=dbRows.filter(r=>r.classId===id);
    const ordered = (table:Table) => owned.filter(row=>row.table===table)
      .map(row=>row.data).sort((a,b)=>Number(a.index)-Number(b.index))
      .map(({index,...data})=>data);
    const days=owned.filter(row=>row.table==="duty_day").sort((a,b)=>a.id.localeCompare(b.id));
    const field=(key:keyof DayRow) => new Map(days.filter(row=>Object.hasOwn(row.data,key)).map(row=>[row.id,row.data[key]]));
    c.students=ordered("enrollment");
    c.terms=ordered("term");
    c.calendarSettings=owned.find(row=>row.table==="calendar_settings")?.data;
    c.attendanceDays=new Map(owned.filter(row=>row.table==="attendance_day").map(row=>[row.id,row.data]));
    c.announcements=owned.find(row=>row.table==="announcements")?.data;
    c.countdowns=owned.find(row=>row.table==="countdowns")?.data;
    c.timetable=owned.find(row=>row.table==="timetable")?.data;
    c.versions=ordered("plan_version");
    c.records=ordered("duty_event");
    c.dayRevisions=field("revision");
    c.overrides=field("override");
    c.nominations=field("nomination");
    c.sealed=field("sealed");
    c.rotationFacts=days.flatMap(row=>row.data.rotation?[row.data.rotation]:[]);
    c.periodBalances=new Map(owned.filter(row=>row.table==="counter_period").map(row=>[row.id,row.data]));
    c.balances=map(c.periodBalances).get(String(c.periodId)) ?? {};
    c.retiredCredits=new Set(c.retiredCredits as string[]);
  }
  return state;
}

export const key = (r:Row) => JSON.stringify([r.classId,r.id]);

type SnapshotWindow = {from?:string; to?:string; attendance?:"ranking"|"day"};
export interface Scope { window?:SnapshotWindow; classId?:string; additionalClassIds?:string[]; tokenHash?:string; operationId?:string; expireBefore?:number }
export interface Work {
  school:School;
  snapshot:CampusState;
  save(snapshot:CampusState, events?:Signal[], audit?:JsonRow[]):Promise<void>;
}
