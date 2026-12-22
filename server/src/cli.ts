import {Pool} from "pg";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {database} from "./config.js";
import {migrate,requireSchema} from "./migrate.js";
import {passwords} from "./passwords.js";

const pool=new Pool(database());
try {
  if (process.argv[2]==="migrate") {
    await migrate(pool);
    console.log("ClassWidget schema ready");
  } else if (process.argv[2]==="bootstrap") {
    await requireSchema(pool);
    const id=process.env.CW_SCHOOL_ID ?? "";
    const name=process.env.CW_SCHOOL_NAME ?? "";
    const timezone=process.env.CW_SCHOOL_TZ ?? "Asia/Shanghai";
    new Intl.DateTimeFormat("sv-SE",{timeZone:timezone});
    const username=process.env.CW_BOOTSTRAP_USER ?? "";
    const userFile=process.env.CW_BOOTSTRAP_PASSWORD_FILE;
    const password=readFileSync(userFile ?? 0,"utf8").replace(/\r?\n$/,"");
    if (!/^[\w][\w.~-]{0,127}$/.test(id) || !name || name.length>100 ||
        !/^[a-zA-Z0-9._-]{1,80}$/.test(username) || password.length<12 || password.length>128) {
      throw new Error("Invalid campus, username or password");
    }
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      const insert=await client.query("INSERT INTO school(id,name,timezone) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[id,name,timezone]);
      if (insert.rowCount!==1) throw new Error("Campus already initialized");
      const teacherId=randomUUID();
      const teacher={teacherId,username,name:username,schoolAdmin:true,active:true,disabled:false,password:passwords.hash(password),assignmentEpoch:[]};
      await client.query("INSERT INTO teacher(school_id,id,data) VALUES($1,$2,$3)",[id,teacherId,teacher]);
      await client.query("COMMIT");
      console.log("Campus initialized");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {client.release();}
  } else throw new Error("Use migrate or bootstrap");
} finally {await pool.end();}
