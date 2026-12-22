import {createHash} from "node:crypto";
import {type DatabaseSync} from "node:sqlite";
import {isScoped,tables} from "./campus-state.js";

// Files for other applications, later schemas, or another school are never
// initialized over. Each version records its exact schema migration checksum.
const applicationId=0x43573137; // CW17
const currentOnly=new Set(["calendar_settings","school_calendar","timetable","countdowns","announcements"]);
const domains=tables.map(table=>{
  const scoped=isScoped(table);
  return `CREATE TABLE "${table}" (
    school_id TEXT NOT NULL REFERENCES school(id),
    ${scoped?"class_id TEXT NOT NULL,":""}
    id TEXT NOT NULL ${currentOnly.has(table)?"CHECK(id='current')":""},
    data TEXT NOT NULL CHECK(json_type(data)='object'),
    PRIMARY KEY(school_id,${scoped?"class_id,":""}id)
    ${scoped?', FOREIGN KEY(school_id,class_id) REFERENCES "class"(school_id,id) DEFERRABLE INITIALLY DEFERRED':""}
  ) STRICT;`;
}).join("\n");

const migrations=[
  `CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, hash TEXT NOT NULL) STRICT;
   CREATE TABLE school (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, timezone TEXT NOT NULL,
     singleton INTEGER NOT NULL DEFAULT 1 CHECK(singleton=1) UNIQUE
   ) STRICT;
   ${domains}
   CREATE TABLE assignment (
     school_id TEXT NOT NULL, class_id TEXT NOT NULL, teacher_id TEXT NOT NULL,
     role TEXT NOT NULL CHECK(role IN ('homeroom','coHomeroom','subject')),
     PRIMARY KEY(school_id,class_id,teacher_id),
     FOREIGN KEY(school_id,class_id) REFERENCES "class"(school_id,id) DEFERRABLE INITIALLY DEFERRED,
     FOREIGN KEY(school_id,teacher_id) REFERENCES teacher(school_id,id) DEFERRABLE INITIALLY DEFERRED
   ) STRICT;
   CREATE UNIQUE INDEX binding_token_hash ON binding(school_id,json_extract(data,'$.tokenHash'));
   CREATE UNIQUE INDEX teacher_username ON teacher(school_id,lower(json_extract(data,'$.username')));
   CREATE UNIQUE INDEX enrollment_active_number ON enrollment(school_id,class_id,json_extract(data,'$.number'))
     WHERE json_extract(data,'$.active')=1;
   CREATE UNIQUE INDEX duty_effective_confirmation ON duty_event(school_id,class_id,json_extract(data,'$.date'))
     WHERE json_extract(data,'$.type')='confirm' AND json_extract(data,'$.reversedBy') IS NULL;
   CREATE UNIQUE INDEX duty_effective_skip ON duty_event(school_id,class_id,json_extract(data,'$.date'),json_extract(data,'$.fact.student.studentId'))
     WHERE json_extract(data,'$.type')='skip' AND json_extract(data,'$.reversedBy') IS NULL;
   CREATE UNIQUE INDEX duty_single_reversal ON duty_event(school_id,class_id,json_extract(data,'$.reverses'))
     WHERE json_type(data,'$.reverses') IS NOT NULL;
   CREATE TABLE audit (
     seq INTEGER PRIMARY KEY, school_id TEXT NOT NULL REFERENCES school(id),
     at TEXT NOT NULL, data TEXT NOT NULL CHECK(json_type(data)='object')
   ) STRICT;
   CREATE TABLE announcement_history (
     seq INTEGER PRIMARY KEY, school_id TEXT NOT NULL, class_id TEXT NOT NULL,
     at TEXT NOT NULL, data TEXT NOT NULL CHECK(json_type(data)='object'),
     FOREIGN KEY(school_id,class_id) REFERENCES "class"(school_id,id) DEFERRABLE INITIALLY DEFERRED
   ) STRICT;
   CREATE TABLE outbox (
     seq INTEGER PRIMARY KEY AUTOINCREMENT, school_id TEXT NOT NULL REFERENCES school(id),
     at INTEGER NOT NULL DEFAULT (unixepoch()), sent_at INTEGER, data TEXT NOT NULL CHECK(json_type(data)='object')
   ) STRICT;`,
  `CREATE INDEX operation_lookup ON operation_result(school_id,json_extract(id,'$[2]'));
   CREATE INDEX operation_expiry ON operation_result(school_id,json_extract(data,'$.expires'));
   CREATE INDEX audit_school_at ON audit(school_id,at);
   CREATE INDEX notice_history_lookup ON announcement_history(school_id,class_id,json_extract(data,'$.noticeEvent.id'),seq);
   CREATE INDEX outbox_pending ON outbox(school_id,seq) WHERE sent_at IS NULL;`,
  // Frozen v3 migration. Its checksum must match existing 0.8.0 databases.
  // Legacy recordings remain untouched and are never served or loaded.
  `CREATE TABLE tts_voice (
     id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, transcript TEXT NOT NULL,
     version TEXT NOT NULL, sha256 TEXT NOT NULL, audio BLOB NOT NULL, consent_at INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX tts_voice_owner ON tts_voice(owner);
   CREATE TABLE tts_preference (owner TEXT PRIMARY KEY, voice_id TEXT NOT NULL) STRICT;
   CREATE TABLE tts_device (binding TEXT PRIMARY KEY, owner TEXT NOT NULL, epoch INTEGER NOT NULL) STRICT;`
].map(sql=>({sql,hash:createHash("sha256").update(sql).digest("hex")}));

export function prepareSchema(db:DatabaseSync,schoolId:string,memory:boolean,beforeUpgrade:()=>void) {
  const version=Number(db.prepare("PRAGMA user_version").get()!.user_version);
  const id=db.prepare("PRAGMA application_id").get()!.application_id;
  if (version===0) {
    if (id!==0 || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) throw Error("Unrecognized SQLite database");
  } else {
    if (id!==applicationId || version<0 || version>migrations.length) throw Error("Unsupported ClassWidget database version");
    const applied=db.prepare("SELECT version,hash FROM schema_migration ORDER BY version").all();
    if (applied.length!==version || applied.some((row,i)=>row.version!==i+1 || row.hash!==migrations[i].hash))
      throw Error("SQLite migration history incompatible");
    const school=db.prepare("SELECT id FROM school").get();
    if (school && school.id!==schoolId) throw Error("School ID differs from existing ClassWidget database");
    if (version<migrations.length) beforeUpgrade();
  }
  if (!memory && db.prepare("PRAGMA journal_mode=WAL").get()?.journal_mode!=="wal")
    throw Error("ClassWidget requires local storage with WAL support");
  db.exec("PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;");
  if (version===migrations.length) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (let i=version;i<migrations.length;i++) {
      db.exec(migrations[i].sql);
      db.prepare("INSERT INTO schema_migration(version,hash) VALUES(?,?)").run(i+1,migrations[i].hash);
    }
    db.exec(`PRAGMA application_id=${applicationId}; PRAGMA user_version=${migrations.length}; COMMIT`);
  } catch(error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
