// Only used by existing PostgreSQL deployments and legacy regression tests.
import {Pool, type PoolClient} from "pg";
import type {Signal} from "../../contracts/phase10/campus.mjs";
import {database} from "./config.js";
import {requireSchema} from "./migrate.js";
import {CampusStore} from "./store.js";

export class PostgresBackend extends CampusStore {
  private lease?:PoolClient;
  constructor(id:string) { super(new Pool(database()),id); }
  async start() {
    this.pool.on("error",()=>console.error("Idle PostgreSQL connection disconnected"));
    await requireSchema(this.pool);
    const lease=await this.pool.connect();
    try {
      const {rows}=await lease.query<{locked:boolean}>(
        "SELECT pg_try_advisory_lock(hashtextextended('classwidget-http:' || $1,0)) AS locked",[this.schoolId]);
      if (!rows[0].locked) throw new Error("Campus already served by another process");
      this.lease=lease;
      lease.on("error",()=>{console.error("Campus process lease lost"); process.exit(1);});
    } catch (error) {lease.release(true);throw error;}
  }
  async ready() { if (!this.lease) return false; await this.lease.query("SELECT 1"); return true; }
  async pendingEvents() {
    const {rows}=await this.pool.query<{seq:string;data:Signal}>(
      "SELECT seq,data FROM outbox WHERE school_id=$1 AND sent_at IS NULL ORDER BY seq LIMIT 200",[this.schoolId]);
    return rows;
  }
  async markSent(seqs:string[]) {
    await this.pool.query("UPDATE outbox SET sent_at=now() WHERE school_id=$1 AND seq=ANY($2::bigint[])",[this.schoolId,seqs]);
  }
  async pruneSent() {
    await this.pool.query("DELETE FROM outbox WHERE school_id=$1 AND sent_at<now()-interval '1 day'",[this.schoolId]);
  }
  async close() {this.lease?.release(true); this.lease=undefined; await this.pool.end();}
}
