import {resolve} from "node:path";
import {readFileSync} from "node:fs";
import type {PoolConfig} from "pg";

const safeId = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/;
function integer(input: string | undefined, fallback: number, min: number, max: number) {
  const n = input === undefined ? fallback : Number(input);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error("Invalid numeric configuration");
  return n;
}
export function database(env = process.env): PoolConfig {
  if (!env.CW_DB_PASSWORD_FILE && !env.CW_DB_PASSWORD) throw new Error("Set CW_DB_PASSWORD_FILE");
  return {host: env.CW_DB_HOST ?? "127.0.0.1", port: integer(env.CW_DB_PORT, 5432, 1, 65535),
    database: env.CW_DB_NAME ?? "classwidget", user: env.CW_DB_USER ?? "classwidget_app",
    password: env.CW_DB_PASSWORD_FILE ? readFileSync(env.CW_DB_PASSWORD_FILE, "utf8").trimEnd() : env.CW_DB_PASSWORD,
    max: 8, connectionTimeoutMillis: 3000, statement_timeout: 12_000, application_name: "classwidget-campus"};
}
export function settings(env = process.env) {
  const schoolId = env.CW_SCHOOL_ID ?? "";
  if (!safeId.test(schoolId)) throw new Error("Set a valid CW_SCHOOL_ID");
  const url = new URL(env.CW_ORIGIN ?? "");
  if (url.origin !== env.CW_ORIGIN || (url.protocol !== "https:" && env.CW_ISOLATED_TEST !== "1")) {
    throw new Error("CW_ORIGIN must be an HTTPS origin without path");
  }
  const defaults: Record<string, number> = {};
  const limits: Record<string, [number, number]> = {
    pairingSeconds:[1,3600], importStageSeconds:[1,86400], challengeSeconds:[1,3600], operationRetentionDays:[1,365],
    cacheFutureDays:[0,30], presenceSeconds:[1,3600], leaveProofSeconds:[1,3600]
  };
  const configuration: unknown = JSON.parse(env.CW_DEFAULTS ?? "{}");
  if (!configuration || typeof configuration !== "object" || Array.isArray(configuration)) throw new Error("Invalid CW_DEFAULTS");
  for (const [key,value] of Object.entries(configuration)) {
    const range = limits[key];
    if (!range || typeof value !== "number") throw new Error("Unknown or invalid CW_DEFAULTS field");
    defaults[key]=integer(String(value),0,...range);
  }
  const postgres=!env.CW_DATA_DIR && (env.CW_DB_PASSWORD || env.CW_DB_PASSWORD_FILE);
  const dataDir=postgres ? undefined : resolve(env.CW_DATA_DIR || "./data");
  // Packaged servers always select their own read-only release. Never fall back
  // to a stale (or partially copied) installer in the persistent volume.
  const releases=env.CW_RELEASES_DIR ? resolve(env.CW_RELEASES_DIR) : dataDir && resolve(dataDir,"updates");
  const schoolName=env.CW_SCHOOL_NAME?.trim() || schoolId;
  if (schoolName.length>100 || /[\x00-\x1f]/.test(schoolName)) throw new Error("Invalid CW_SCHOOL_NAME");
  return {dataDir,releases,schoolName,schoolId, origin:url.origin, host:env.CW_LISTEN ?? "127.0.0.1", port:integer(env.CW_PORT, 4100, 0, 65535), defaults};
}
export type Settings = ReturnType<typeof settings>;
