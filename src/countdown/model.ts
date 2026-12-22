export const defaults = {
  eventName: "倒计时", targetDate: "", targetTime: "", showTargetDate: true, showDays: true, theme: "auto",
};

export type Target = { year: number; month: number; day: number; serial: number; timestamp: number; label: string; timed: boolean };
export type CountdownState = { kind: "unset" | "invalid" | "future" | "today" | "ended"; value: string; days: number; detail: string; targetLabel: string; error: string };

export function parseTarget(date: unknown, time: unknown): Target | string {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return "请输入 YYYY-MM-DD";
  const [year, month, day] = date.split("-").map(Number);
  if (year < 1900 || year > 9999) return "年份范围为 1900–9999";
  const serial = Date.UTC(year, month - 1, day) / 86400000;
  const check = new Date(serial * 86400000);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return "目标日期不存在";
  if (typeof time !== "string" || (time !== "" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) return "时间格式为 HH:mm";
  const timed = time !== "";
  const [hour, minute] = timed ? time.split(":").map(Number) : [0, 0];
  // Numeric local constructor: YYYY-MM-DD strings must never be interpreted as UTC.
  const local = new Date(year, month - 1, day, hour, minute);
  if (timed && (local.getFullYear() !== year || local.getMonth() !== month - 1 || local.getDate() !== day || local.getHours() !== hour || local.getMinutes() !== minute)) return "该本地时间不存在";
  return { year, month, day, serial, timestamp: local.getTime(), label: `${year}年${month}月${day}日${timed ? ` ${time}` : ""}`, timed };
}

export function countdown(now: Date, date: unknown, time: unknown = ""): CountdownState {
  const base = { days: 0, detail: "", targetLabel: "", error: "" };
  if (date === "") return { ...base, kind: "unset", value: "设置日期" };
  const target = parseTarget(date, time);
  if (typeof target === "string") return { ...base, kind: "invalid", value: "检查日期", error: target };
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000;
  const days = target.serial - today;
  const common = { ...base, days: Math.max(0, days), targetLabel: target.label };
  if (days < 0 || (target.timed && now.getTime() >= target.timestamp)) return { ...common, kind: "ended", value: "已结束" };
  let detail = "";
  if (target.timed) {
    // The primary value stays civil days. This secondary line is elapsed time to the target.
    const minutes = Math.ceil((target.timestamp - now.getTime()) / 60000);
    const hours = Math.floor(minutes / 60);
    detail = `剩余 ${hours}小时${minutes % 60}分钟`;
  }
  return { ...common, kind: days === 0 ? "today" : "future", value: days === 0 ? "今天" : String(days), detail };
}

export function eventTitle(value: unknown): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : defaults.eventName;
}
export function layoutFor(width: number, height: number) {
  return width >= 260 && height >= 200 ? "large" : width >= 210 ? "medium" : height >= 180 ? "tall" : "small";
}
