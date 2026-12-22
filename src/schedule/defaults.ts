import type { ScheduleData } from "./types";
const times = [["07:40", "08:20"], ["08:30", "09:10"], ["09:40", "10:20"], ["10:30", "11:10"], ["14:00", "14:40"], ["14:50", "15:30"]];
const odd = [["语文", "数学", "物理", "英语", "体育", "班会"], ["数学", "英语", "语文", "化学", "历史"], ["英语", "物理", "数学", "语文", "音乐", "自习"], ["语文", "数学", "英语", "道法", "体育", "自习"], ["数学", "语文", "化学", "英语", "劳动"]];
const even = [["英语", "数学", "化学", "语文", "体育", "自习"], ["语文", "物理", "英语", "数学", "美术"], ["数学", "英语", "历史", "物理", "体育"], ["英语", "化学", "语文", "数学", "音乐", "班会"], ["语文", "数学", "英语", "道法", "劳动"]];
const days = (week: string[][]) => Object.fromEntries(week.map((subjects, day) => [String(day + 1), subjects.map((subject, i) => ({ id: String(i + 1), subject, start: times[i][0], end: times[i][1] }))]));
export const sampleData: ScheduleData = { version: 1, odd: days(odd), even: days(even), exceptions: [] };
export const defaults = { currentWeek: 15, firstWeekStart: "", lastWeek: 21, lastWeekEnd: "", dataJson: "", theme: "auto" };

export type TeachingScheduleTerm = {
  firstWeekStart?: string;
  lastWeek?: number;
  lastWeekEnd?: string;
  fallbackCurrentWeek?: number;
};

export type TeachingSchedulePayload = {
  profileId?: string;
  profileName?: string;
  term?: TeachingScheduleTerm;
  data?: unknown;
};

export function resolveScheduleSettings(s: Record<string, unknown>) {
  const teaching = s._teaching as TeachingSchedulePayload | undefined;
  const t = teaching?.term;
  const data = teaching?.data;
  const rawData = typeof s.dataJson === "string" && s.dataJson !== ""
    ? s.dataJson
    : data !== undefined && data !== null
      ? (typeof data === "string" ? data : JSON.stringify(data))
      : "";
  return {
    currentWeek: typeof t?.fallbackCurrentWeek === "number" ? t.fallbackCurrentWeek : (s.currentWeek as number),
    firstWeekStart: typeof t?.firstWeekStart === "string" ? t.firstWeekStart : (s.firstWeekStart as string),
    lastWeek: typeof t?.lastWeek === "number" ? t.lastWeek : (s.lastWeek as number),
    lastWeekEnd: typeof t?.lastWeekEnd === "string" ? t.lastWeekEnd : (s.lastWeekEnd as string),
    dataJson: rawData,
  };
}
