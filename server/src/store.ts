import {Pool, type PoolClient} from "pg";
import {isDeepStrictEqual} from "node:util";
import type {CampusState, JsonRow, School, Signal} from "../../contracts/phase10/campus.mjs";

import {isScoped,key,rowsFor,tables,unpack,type Assignment,type Row,type Scope,type Table,type Work} from "./campus-state.js";
export type {Scope} from "./campus-state.js";

export class CampusStore {
  constructor(readonly pool:Pool, readonly schoolId:string) {}

  async transaction<T>(run:(work:Work)=>Promise<T>,scope?:Scope,clock:()=>number=Date.now):Promise<T> {
    const client=await this.pool.connect();
    try {
      await client.query("BEGIN");
      const {rows:[school]}=await client.query<School>(
        'SELECT id AS "schoolId", name, timezone AS "timeZone" FROM school WHERE id=$1 FOR UPDATE',[this.schoolId]);
      if (!school) throw new Error("Campus bootstrap required");
      let classId=scope?.classId;
      if (scope?.tokenHash) {
        const matched=await client.query<{class_id:string}>(
          "SELECT data->>'classId' AS class_id FROM binding WHERE school_id=$1 AND data->>'tokenHash'=$2",
          [this.schoolId,scope.tokenHash]);
        classId=matched.rows[0]?.class_id;
      }
      const only=scope===undefined?null:classId?[classId,...scope.additionalClassIds ?? []]:[];
      // The engine still checks the full actor/class/key and signature. Restrict
      // the materialized records to candidates for this command or expiry sweep.
      const operationScope = scope===undefined?"":scope.expireBefore!==undefined
        ?" AND (data->>'expires')::bigint <= $3::bigint":" AND (id::jsonb ->> 2) = $3::text";
      // Routine reads and receipts do not need past rosters for the entire school year.
      // Keep all outstanding overrides and rotation facts. Daily rollover may still
      // seal open dates. save() only diffs rows actually loaded in this transaction.
      const params:unknown[]=[this.schoolId,only,...scope?[scope.expireBefore ?? scope.operationId ?? null]:[]];
      const filters:Partial<Record<Table,string>>={};
      const window=scope?.window;
      if (window) {
        const bind=(date:string)=>"$"+params.push(date)+"::text";
        const today=new Intl.DateTimeFormat("sv-SE",{timeZone:school.timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).format(clock());
        const present=bind(today);
        const range=window.from && window.to ? " OR id BETWEEN "+bind(window.from)+" AND "+bind(window.to) : "";
        filters.duty_day=" AND (id >= "+present+" OR NOT(data ? 'sealed') OR data ? 'rotation'"+range+")";
        if (window.attendance==="ranking") {
          const cutoff=new Date(Date.parse(today)-89*86400000).toISOString().slice(0,10);
          filters.attendance_day=" AND id >= "+bind(cutoff);
        } else if (window.attendance==="day") {
          filters.attendance_day=" AND id = "+(window.from ? bind(window.from) : present);
        } else filters.attendance_day=" AND FALSE";
      }
      const sources=tables.map(table=>"SELECT '"+table+"' AS \"table\", "+(isScoped(table)?"class_id":"''::text")+
        ' AS "classId", id,data FROM "'+table+'" WHERE school_id=$1'+
         (isScoped(table)?" AND ($2::text[] IS NULL OR class_id=ANY($2::text[]))":table==="operation_result"?operationScope:"")+(filters[table] ?? ""));
      const {rows}=await client.query<Row>(sources.join(" UNION ALL "),params);
      const assignments=await client.query<Assignment>(
        "SELECT teacher_id,class_id,role FROM assignment WHERE school_id=$1 ORDER BY class_id,teacher_id",[this.schoolId]);
      const result=await run({school,snapshot:unpack(rows,assignments.rows),
        save:(snapshot,events=[],audit=[])=>this.save(client,rows,assignments.rows,snapshot,events,audit,only)});
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(()=>{});
      throw error;
    } finally { client.release(); }
  }

  private async save(client:PoolClient,previous:Row[],priorAssignments:Assignment[],snapshot:CampusState,
      events:Signal[],audit:JsonRow[],only:string[]|null) {
    const next=rowsFor(snapshot);
    for (const table of tables) {
      const before=new Map(previous.filter(r=>r.table===table).map(row=>[key(row),row]));
      const changed:Row[]=[];
      for (const row of next.rows.filter(r=>r.table===table && (!isScoped(table) || !only || only.includes(r.classId)))) {
        const old=before.get(key(row));
        if (!old || !isDeepStrictEqual(JSON.parse(JSON.stringify(row.data)),old.data)) changed.push(row);
        before.delete(key(row));
      }
      const scoped=isScoped(table);
      if (before.size) await client.query(
        'DELETE FROM "'+table+'" AS t USING jsonb_to_recordset($2::jsonb) AS r(id text,"classId" text)'+
        ' WHERE t.school_id=$1 AND t.id=r.id'+(scoped?' AND t.class_id=r."classId"':""),
        [this.schoolId,JSON.stringify([...before.values()].map(({id,classId})=>({id,classId})))]);
      if (changed.length) {
        const classColumn=scoped?"class_id,":"";
        await client.query('INSERT INTO "'+table+'"(school_id,'+classColumn+'id,data)'+
          ' SELECT $1,'+(scoped?'r."classId",':"")+'r.id,r.data FROM jsonb_to_recordset($2::jsonb) AS r(id text,"classId" text,data jsonb)'+
          ' ON CONFLICT(school_id,'+classColumn+'id) DO UPDATE SET data=EXCLUDED.data',
          [this.schoolId,JSON.stringify(changed)]);
      }
    }
    // Change only assignments within this campus. All affected rows share the school lock.
    const memberKey=(r:Assignment)=>JSON.stringify([r.class_id,r.teacher_id]);
    const oldRoles=new Map(priorAssignments.map(row=>[memberKey(row),row]));
    const grants=next.assignments.filter(row=>{
      const old=oldRoles.get(memberKey(row));
      oldRoles.delete(memberKey(row));
      return old?.role!==row.role;
    });
    if (oldRoles.size) await client.query(
      "DELETE FROM assignment t USING jsonb_to_recordset($2::jsonb) r(class_id text,teacher_id text)"+
      " WHERE t.school_id=$1 AND t.class_id=r.class_id AND t.teacher_id=r.teacher_id",
      [this.schoolId,JSON.stringify([...oldRoles.values()])]);
    if (grants.length) await client.query(
      "INSERT INTO assignment(school_id,class_id,teacher_id,role) SELECT $1,r.class_id,r.teacher_id,r.role"+
      " FROM jsonb_to_recordset($2::jsonb) r(class_id text,teacher_id text,role text)"+
      " ON CONFLICT(school_id,class_id,teacher_id) DO UPDATE SET role=EXCLUDED.role",
      [this.schoolId,JSON.stringify(grants)]);
    if (events.length) await client.query(
      "INSERT INTO outbox(school_id,data) SELECT $1,value FROM jsonb_array_elements($2::jsonb)",
      [this.schoolId,JSON.stringify(events)]);
    // Append changes and confirmations in the same transaction as the
    // current board, operation result, audit metadata and outbox.
    const history=audit.filter(entry=>entry.noticeEvent);
    if (history.length) await client.query(
      "INSERT INTO announcement_history(school_id,class_id,at,data) SELECT $1,value->>'classId',(value->>'at')::timestamptz,value FROM jsonb_array_elements($2::jsonb)",
      [this.schoolId,JSON.stringify(history)]);
    const requests=audit.filter(entry=>!entry.noticeEvent);
    if (requests.length) await client.query(
      "INSERT INTO audit(school_id,at,data) SELECT $1,(value->>'at')::timestamptz,value FROM jsonb_array_elements($2::jsonb)",
      [this.schoolId,JSON.stringify(requests)]);
  }
}
