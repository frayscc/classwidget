import {createHash} from "node:crypto";
import {readdir, readFile} from "node:fs/promises";
import type {Pool} from "pg";

const directory = new URL("../migrations/",import.meta.url);
export async function localMigrations() {
  const names=(await readdir(directory)).filter(name=>/^\d{3}_[a-z_]+\.sql$/.test(name)).sort();
  return Promise.all(names.map(async name=>{
    const sql=await readFile(new URL(name,directory),"utf8");
    return {name,sql,hash:createHash("sha256").update(sql).digest("hex")};
  }));
}

export async function migrate(pool:Pool) {
  const files=await localMigrations();
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(7410573200321)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, hash text NOT NULL, installed_at timestamptz NOT NULL DEFAULT now())");
    const {rows}=await client.query<{name:string;hash:string}>("SELECT name,hash FROM schema_migration");
    for (const row of rows) {
      if (files.find(file=>file.name===row.name)?.hash!==row.hash) throw new Error("Migration history incompatible: "+row.name);
    }
    for (const file of files) if (!rows.some(row=>row.name===file.name)) {
      await client.query(file.sql);
      await client.query("INSERT INTO schema_migration(name,hash) VALUES ($1,$2)",[file.name,file.hash]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally {client.release();}
}

export async function requireSchema(pool:Pool) {
  const expected=await localMigrations();
  const {rows}=await pool.query<{name:string;hash:string}>("SELECT name,hash FROM schema_migration");
  if (expected.length!==rows.length || expected.some(file=>!rows.some(row=>row.name===file.name && row.hash===file.hash))) {
    throw new Error("Migration history incompatible");
  }
}
