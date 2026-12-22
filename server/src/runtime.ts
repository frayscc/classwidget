import {Injectable} from "@nestjs/common";
import {join} from "node:path";
import {createHash,randomUUID,timingSafeEqual} from "node:crypto";
import {createCampus,type Engine,type Signal,type JsonRow} from "../../contracts/phase10/campus.mjs";
import {passwords} from "./passwords.js";
import {settings} from "./config.js";
import type {Scope} from "./campus-state.js";
import type {PostgresBackend} from "./postgres-backend.js";
import {SqliteStore} from "./sqlite.js";
import {StudioEdge} from "./studio-edge.js";
import {DailyBackups} from "./daily-backups.js";

const tokenHash=(value:string)=>createHash("sha256").update(value).digest();

@Injectable()
export class Runtime {
  readonly config=settings();
  readonly edge=new StudioEdge(this.config.origin);
  store!:SqliteStore|PostgresBackend;
  clock:()=>number=Date.now;
  private setupHash?:Buffer;
  private backups?:DailyBackups;
  private timer?:NodeJS.Timeout;

  async start() {
    const {dataDir,schoolId}=this.config;
    if (!dataDir) {
      const {PostgresBackend}=await import("./postgres-backend.js");
      this.store=new PostgresBackend(schoolId);
      await this.store.start();
    } else {
      this.store=new SqliteStore(join(dataDir,"classwidget.db"),schoolId);
      if (!this.store.isInitialized()) {
        const token=process.env.CW_SETUP_TOKEN?.trim() ?? "";
        if (token.length<12 || token.length>256) throw new Error("Set CW_SETUP_TOKEN (12-256 characters) before first launch");
        this.setupHash=tokenHash(token);
      }
      if (this.store.isInitialized()) this.store.renameSchool(this.config.schoolName);
      this.backups=new DailyBackups(dataDir,this.store);
      this.timer=setInterval(()=>this.runBackup(),60_000).unref();
    }
    if (this.initialized) {
      await this.run(engine=>engine.resetPresence(),{});
      this.runBackup();
    }
  }

  get initialized() { return !(this.store instanceof SqliteStore) || this.store.isInitialized(); }

  installation() {
    const {schoolId,schoolName}=this.config;
    return {schoolId,schoolName,initialized:this.initialized};
  }

  initialize(input:unknown) {
    if (!(this.store instanceof SqliteStore) || this.initialized) return 409;
    if (!input || typeof input!=="object" || Array.isArray(input)) return 422;
    const {token,username,password}=input as Record<string,unknown>;
    if (!this.setupHash || typeof token!=="string" || !timingSafeEqual(this.setupHash,tokenHash(token.trim()))) return 403;
    if (typeof username!=="string" || !/^[a-zA-Z0-9._-]{1,80}$/.test(username) ||
        typeof password!=="string" || password.trim().length<12 || password.length>128 ||
        password.trim()===token.trim()) return 422;
    this.store.bootstrap(this.config.schoolName,"Asia/Shanghai",{
      teacherId:randomUUID(),username,name:username,schoolAdmin:true,active:true,disabled:false,
      password:passwords.hash(password),assignmentEpoch:[]
    });
    this.setupHash=undefined;
    this.runBackup();
    return 201;
  }

  private runBackup() {
    if (!this.initialized || !this.backups) return;
    void this.backups.check(this.clock()).catch(()=>console.error("Daily SQLite backup deferred; check disk space and data directory permissions"));
  }

  async run<T>(execute:(engine:Engine)=>T|Promise<T>,scope?:Scope):Promise<T> {
    return this.store.transaction(async work=>{
      const events:Signal[]=[];
      const audit:JsonRow[]=[];
      const engine=createCampus({school:work.school,snapshot:work.snapshot,now:this.clock,
        defaults:this.config.defaults,allowedOrigin:this.config.origin,passwords,persistent:true,
        notify:event=>events.push(event),audit:entry=>audit.push(entry)});
      const reply=await execute(engine);
      await work.save(engine.checkpoint(),events,audit);
      return reply;
    },scope,this.clock);
  }

  async settleDuties() {
    const due=await this.run(engine=>engine.dueDutyClasses(),{});
    for (const classId of due) {
      await this.run(engine=>engine.settleDuty(classId),{classId,window:{}});
    }
  }

  async deliver(send:(signals:Signal[])=>Promise<void>) {
    const store=this.store;
    if (store instanceof SqliteStore) {
      const rows=await store.pendingEvents();
      if (!rows.length) return;
      await send(rows.map(row=>row.data));
      await store.markSent(rows.map(row=>row.seq));
    } else {
      const rows=await store.pendingEvents();
      if (!rows.length) return;
      await send(rows.map(row=>row.data));
      await store.markSent(rows.map(row=>row.seq));
    }
  }

  async ready() {
    try { return await this.store.ready(); }
    catch { return false; }
  }
  async stop() {
    clearInterval(this.timer);
    await this.backups?.settle();
    await this.store?.close();
  }
}
