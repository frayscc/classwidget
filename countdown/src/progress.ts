import { parseTarget } from "./model.ts";

/** Remaining fraction of an explicitly configured interval; never invent a start. */
export function countdownProgress(now: Date, startDate: unknown, targetDate: unknown, targetTime: unknown) {
 if (startDate === "" || startDate === undefined) return { progress: undefined, error: "" };
 const start = parseTarget(startDate, ""), end = parseTarget(targetDate, targetTime);
 if (typeof start === "string" || typeof end === "string") return { progress: undefined, error: "请检查圆环起始日期" };
 if (end.timestamp <= start.timestamp) return { progress: undefined, error: "起始日期须早于目标日期" };
 return { progress: Math.max(0,Math.min(1,(end.timestamp-now.getTime())/(end.timestamp-start.timestamp))), error: "" };
}
