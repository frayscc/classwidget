// Teaching weeks are deliberately independent of local calendar dates.
export const defaults = {
  currentWeek: 15, totalWeeks: 21, showWeekday: true, showWeek: true,
  showProgress: true, dateFormat: "zh", showYear: false, theme: "auto", layout: "auto",
};

export function teachingProgress(current: unknown, total: unknown) {
  const valid = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 1 && n <= 99;
  const totalWeeks = valid(total) ? total : defaults.totalWeeks;
  const currentWeek = Math.min(valid(current) ? current : defaults.currentWeek, totalWeeks);
  return { currentWeek, totalWeeks, progress: currentWeek / totalWeeks,
    corrected: current !== currentWeek || total !== totalWeeks };
}

export type TeachingTerm = {
  configured?: boolean;
  kind?: "active" | "before" | "after" | "manual" | string;
  currentWeek?: unknown;
  totalWeeks?: unknown;
  parity?: "odd" | "even";
  firstWeekStart?: string;
  lastWeekEnd?: string;
  source?: string;
};

export function resolveTermWeeks(settings: { currentWeek?: unknown; totalWeeks?: unknown; _teaching?: { term?: TeachingTerm } }) {
  const t = settings._teaching?.term;
  return teachingProgress(t?.currentWeek ?? settings.currentWeek, t?.totalWeeks ?? settings.totalWeeks);
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function localDate(date: Date, format: string, year = false): string {
  const text = format === "en" ? `${months[date.getMonth()]} ${date.getDate()}` : `${date.getMonth() + 1}月${date.getDate()}日`;
  return year ? (format === "en" ? `${text}, ${date.getFullYear()}` : `${date.getFullYear()}年${text}`) : text;
}
export function weekday(date: Date): string { return `周${"日一二三四五六"[date.getDay()]}`; }

export function presentation(width: number, height: number, requested: string) {
  const compact = width < 210 && height < 180;
  const layout = compact ? "compact" : requested === "focus" ? "focus"
    : requested === "vertical" || width / height <= 1.1 ? "vertical" : "horizontal";
  return { layout, compact };
}
