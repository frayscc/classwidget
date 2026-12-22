import {randomUUID} from "node:crypto";
import {chmodSync,mkdirSync,renameSync,rmSync} from "node:fs";
import {dirname,join} from "node:path";
import {DatabaseSync, type SQLInputValue,type StatementSync} from "node:sqlite";
import type {CampusState,JsonRow,School,Signal} from "../../contracts/phase10/campus.mjs";
import {isScoped,key,rowsFor,tables,unpack,type Assignment,type Row,type Scope,type Table,type Work} from "./campus-state.js";
import {prepareSchema} from "./sqlite-schema.js";

type RawRow={id:string;classId:string;data:string;table:Table};
type Selected=Map<Table,Map<string,RawRow>>;

export class SqliteStore {
  private readonly db:DatabaseSync;
  private readonly lease?:DatabaseSync;
  private readonly statements=new Map<string,StatementSync>();
  private tail:Promise<void>=Promise.resolve();
  private closing?:Promise<void>;
  private queued=0;

  constructor(readonly path:string,readonly schoolId:string) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9._~-]{0,127}$/.test(schoolId)) throw Error("Invalid school ID");
    const memory=path===":memory:";
    if (!memory) {
      mkdirSync(dirname(path),{recursive:true,mode:0o700});
      // Separate from the WAL database so backup and diagnostic readers are
      // possible. OS locks are automatically released even on a process crash.
      this.lease=new DatabaseSync(path+".lock",{timeout:0});
      try { this.lease.exec("BEGIN EXCLUSIVE"); }
      catch(error) {this.lease.close();throw Error("ClassWidget data directory is already in use",{cause:error});}
    }
    try {
      this.db=new DatabaseSync(path,{timeout:3000});
      try {
        if (!memory) chmodSync(path,0o600);
        prepareSchema(this.db,schoolId,memory,()=>this.snapshot("preupgrade"));
      } catch(error) {this.db.close();throw error;}
    } catch(error) {this.lease?.close();throw error;}
  }

  private statement(sql:string) {
    let stmt=this.statements.get(sql);
    if (!stmt) {stmt=this.db.prepare(sql);this.statements.set(sql,stmt);}
    return stmt;
  }

  school():School|undefined {
    const result=this.statement("SELECT id AS schoolId,name,timezone AS timeZone FROM school WHERE id=?").get(this.schoolId);
    return result?{schoolId:String(result.schoolId),name:String(result.name),timeZone:String(result.timeZone)}:undefined;
  }
  renameSchool(name:string) {
    if (this.closing || this.queued || !name.trim() || name.length>100) throw Error("Invalid school name or busy SQLite store");
    this.statement("UPDATE school SET name=? WHERE id=? AND name<>?").run(name,this.schoolId,name);
  }
  isInitialized() {return !!this.school();}
  ready() {return !this.closing && this.statement("SELECT 1 AS ok").get()?.ok===1;}

  bootstrap(name:string,timezone:string,teacher:JsonRow) {
    if (this.closing || this.queued || this.isInitialized()) throw Error("Campus already initialized or unavailable");
    if (!name.trim() || name.length>100 || !timezone || typeof teacher.teacherId!=="string" || !teacher.teacherId
      || !teacher.username || !teacher.password || teacher.schoolAdmin!==true || !teacher.active)
      throw Error("Invalid initial school or administrator");
    new Intl.DateTimeFormat("sv-SE",{timeZone:timezone});
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.statement("INSERT INTO school(id,name,timezone) VALUES(?,?,?)").run(this.schoolId,name,timezone);
      this.statement("INSERT INTO teacher(school_id,id,data) VALUES(?,?,?)")
        .run(this.schoolId,teacher.teacherId,JSON.stringify({...teacher,assignmentEpoch:[],assignments:undefined}));
      this.db.exec("COMMIT");
    } catch(error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // Never share an open transaction with another async request, including the
  // event poller. A failed request must not poison later requests in the queue.
  private enqueue<T>(action:()=>T|Promise<T>):Promise<T> {
    if (this.closing) return Promise.reject(Error("SQLite store closed"));
    this.queued++;
    const result=this.tail.then(action);
    const finished=()=>{this.queued--;};
    this.tail=result.then(finished,finished);
    return result;
  }

  transaction<T>(run:(work:Work)=>Promise<T>,scope?:Scope,clock:()=>number=Date.now):Promise<T> {
    return this.enqueue(async()=>{
      this.db.exec("BEGIN IMMEDIATE");
      let open=true;
      try {
        const school=this.school();
        if (!school) throw Error("Campus bootstrap required");
        let classId=scope?.classId;
        if (scope?.tokenHash) {
          const binding=this.statement("SELECT json_extract(data,'$.classId') AS classId FROM binding WHERE school_id=? AND json_extract(data,'$.tokenHash')=?")
            .get(this.schoolId,scope.tokenHash);
          classId=binding?String(binding.classId):undefined;
        }
        const only=!scope?null:classId?[classId,...scope.additionalClassIds ?? []]:[];
        const {before,state,assignments}=this.read(school,only,scope,clock);
        const result=await run({school,snapshot:state,save:async(snapshot,events=[],audit=[])=>{
          if (!open) throw Error("Expired SQLite transaction");
          this.write(before,assignments,only,snapshot,events,audit);
        }});
        this.db.exec("COMMIT");
        return result;
      } catch(error) {
        if (this.db.isTransaction) this.db.exec("ROLLBACK");
        throw error;
      } finally {open=false;}
    });
  }

  private read(school:School,only:string[]|null,scope:Scope|undefined,clock:()=>number) {
    const rows:Row[]=[];
    const before:Selected=new Map();
    const window=scope?.window;
    const today=window?new Intl.DateTimeFormat("sv-SE",{timeZone:school.timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).format(clock()):"";
    for (const table of tables) {
      const scoped=isScoped(table);
      if (scoped && only?.length===0) continue;
      let sql=`SELECT id,${scoped?"class_id":"''"} AS classId,data FROM "${table}" WHERE school_id=?`;
      const args:SQLInputValue[]=[this.schoolId];
      if (scoped && only) {
        sql+=" AND class_id IN (SELECT value FROM json_each(?))";
        args.push(JSON.stringify(only));
      }
      if (table==="operation_result" && scope) {
        if (scope.expireBefore!==undefined) {
          sql+=" AND json_extract(data,'$.expires')<=?";
          args.push(scope.expireBefore);
        } else if (scope.operationId) {
          sql+=" AND json_extract(id,'$[2]')=?";
          args.push(scope.operationId);
        } else continue;
      }
      if (window && table==="duty_day") {
        sql+=" AND (id>=? OR json_type(data,'$.sealed') IS NULL OR json_type(data,'$.rotation') IS NOT NULL";
        args.push(today);
        if (window.from && window.to) {sql+=" OR id BETWEEN ? AND ?"; args.push(window.from,window.to);}
        sql+=")";
      }
      if (window && table==="attendance_day") {
        if (window.attendance==="ranking") {
          sql+=" AND id>=?";
          args.push(new Date(Date.parse(today)-89*86400000).toISOString().slice(0,10));
        } else if (window.attendance==="day") {
          sql+=" AND id=?";
          args.push(window.from ?? today);
        } else continue;
      }
      const rawRows=new Map<string,RawRow>();
      before.set(table,rawRows);
      for (const value of this.statement(sql).all(...args)) {
        const raw={id:String(value.id),classId:String(value.classId),data:String(value.data),table};
        const row={...raw,data:JSON.parse(raw.data)};
        rows.push(row);
        rawRows.set(key(row),raw);
      }
    }
    const assignments=this.statement("SELECT teacher_id,class_id,role FROM assignment WHERE school_id=? ORDER BY class_id,teacher_id")
      .all(this.schoolId) as Assignment[];
    return {before,assignments,state:unpack(rows,assignments)};
  }

  private write(before:Selected,assignments:Assignment[],only:string[]|null,state:CampusState,events:Signal[],audit:JsonRow[]) {
    const next=rowsFor(state);
    const changes:RawRow[]=[];
    for (const row of next.rows) {
      if (isScoped(row.table) && only && !only.includes(row.classId)) continue;
      const data=JSON.stringify(row.data);
      const prior=before.get(row.table);
      if (prior?.get(key(row))?.data===data) prior.delete(key(row));
      else changes.push({...row,data});
    }
    // SQLite has no deferred unique indexes. Remove the changed rows first so
    // an atomic roster number swap or reversal+replacement remains possible.
    // Only loaded rows may be removed. Historical pages outside a window stay.
    for (const [table,prior] of before) {
      if (!prior.size) continue;
      const scoped=isScoped(table);
      const remove=this.statement(`DELETE FROM "${table}" WHERE school_id=? AND id=?${scoped?" AND class_id=?":""}`);
      for (const r of prior.values()) remove.run(this.schoolId,r.id,...scoped?[r.classId]:[]);
    }
    for (const r of changes) {
      const scoped=isScoped(r.table);
      this.statement(`INSERT INTO "${r.table}"(school_id,id,data${scoped?",class_id":""}) VALUES(?,?,?${scoped?",?":""})`)
        .run(this.schoolId,r.id,r.data,...scoped?[r.classId]:[]);
    }

    const membership=(a:Assignment)=>JSON.stringify([a.class_id,a.teacher_id]);
    const obsolete=new Map(assignments.map(a=>[membership(a),a]));
    for (const a of next.assignments) {
      if (obsolete.get(membership(a))?.role!==a.role)
        this.statement("INSERT INTO assignment(school_id,class_id,teacher_id,role) VALUES(?,?,?,?) ON CONFLICT(school_id,class_id,teacher_id) DO UPDATE SET role=excluded.role")
          .run(this.schoolId,a.class_id,a.teacher_id,a.role);
      obsolete.delete(membership(a));
    }
    for (const a of obsolete.values()) this.statement("DELETE FROM assignment WHERE school_id=? AND class_id=? AND teacher_id=?")
      .run(this.schoolId,a.class_id,a.teacher_id);
    for (const e of events) this.statement("INSERT INTO outbox(school_id,data) VALUES(?,?)").run(this.schoolId,JSON.stringify(e));
    for (const entry of audit) {
      if (entry.noticeEvent) this.statement("INSERT INTO announcement_history(school_id,class_id,at,data) VALUES(?,?,?,?)")
        .run(this.schoolId,entry.classId as string,entry.at as string,JSON.stringify(entry));
      else this.statement("INSERT INTO audit(school_id,at,data) VALUES(?,?,?)")
        .run(this.schoolId,entry.at as string,JSON.stringify(entry));
    }
  }

  pendingEvents():Promise<{seq:number;data:Signal}[]> {
    return this.enqueue(()=>this.statement("SELECT seq,data FROM outbox WHERE school_id=? AND sent_at IS NULL ORDER BY seq LIMIT 200")
      .all(this.schoolId).map(row=>({seq:Number(row.seq),data:JSON.parse(String(row.data))})));
  }
  markSent(seqs:number[]):Promise<void> {
    return this.enqueue(()=>{
      this.statement("UPDATE outbox SET sent_at=unixepoch() WHERE school_id=? AND seq IN (SELECT value FROM json_each(?))")
        .run(this.schoolId,JSON.stringify(seqs));
    });
  }
  pruneSent():Promise<void> {
    return this.enqueue(()=>{this.statement("DELETE FROM outbox WHERE school_id=? AND sent_at<unixepoch()-86400").run(this.schoolId);});
  }

  private snapshot(prefix:string) {
    if (this.path===":memory:") throw Error("Backups require a database file");
    const directory=join(dirname(this.path),"backups");
    mkdirSync(directory,{recursive:true,mode:0o700});
    const file=join(directory,prefix+"-"+new Date().toISOString().replace(/[-.:]/g,"")+"-"+randomUUID()+".db");
    const tmp=file+".partial";
    try {
      // VACUUM INTO reads a consistent snapshot including committed WAL pages.
      this.db.prepare("VACUUM INTO ?").run(tmp);
      chmodSync(tmp,0o600);
      renameSync(tmp,file);
      return file;
    } catch(error) {rmSync(tmp,{force:true});throw error;}
  }
  backup():Promise<string> {return this.enqueue(()=>this.snapshot("classwidget"));}
  close():Promise<void> {
    if (this.closing) return this.closing;
    const finish=()=>{try {this.db.close();} finally {this.lease?.close();}};
    if (!this.queued) finish();
    this.closing=this.queued?this.tail.then(finish):Promise.resolve();
    return this.closing;
  }
}
