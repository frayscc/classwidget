import { dayNumber, isoDay, monday, parseDay } from "./dates.ts";
export type WeekSettings = { currentWeek: number; firstWeekStart: string; lastWeek: number; lastWeekEnd: string };
export type WeekAnchor = { currentWeek: number; monday: number };
export function validWeek(value: unknown): value is number { return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 99; }
export function weekState(now: Date, settings: WeekSettings, anchor: WeekAnchor) {
  const error = (message: string) => ({ kind: "invalid" as const, week: 0, parity: "odd" as "odd" | "even", start: "", end: "", message });
  if (!validWeek(settings.currentWeek) || !validWeek(settings.lastWeek)) return error("周数须为 1–99 的整数");
  let start: number;
  if (settings.firstWeekStart) {
    const n = parseDay(settings.firstWeekStart);
    if (n === null || new Date(n * 86400000).getUTCDay() !== 1) return error("第一周须从周一开始");
    start = n;
  } else {
    if (!Number.isInteger(anchor.monday) || !validWeek(anchor.currentWeek)) return error("请重新校准本周周次");
    start = anchor.monday - (anchor.currentWeek - 1) * 7;
  }
  const finalMonday = start + (settings.lastWeek - 1) * 7;
  let end = finalMonday + 6;
  if (settings.lastWeekEnd) {
    const n = parseDay(settings.lastWeekEnd);
    if (n === null || n < finalMonday || n > finalMonday + 6) return error("结束日期须在最后一周内");
    end = n;
  }
  const day = dayNumber(now);
  const week = Math.floor((day - start) / 7) + 1;
  return { kind: day < start ? "before" as const : day > end ? "after" as const : "active" as const,
    week, parity: (week % 2 ? "odd" : "even") as "odd" | "even", start: isoDay(start), end: isoDay(end), message: day < start ? "尚未开学" : day > end ? "学期已结束" : "" };
}
export function newAnchor(now: Date, currentWeek: number): WeekAnchor { return { currentWeek, monday: monday(now) }; }
