export type Day = { date: string; low: number; high: number; code: number };
export type Report = {
  state: "ready" | "cached"; name: string; temperature: number; code: number;
  night: boolean; today: string; days: Day[]; at: string;
};

function numberIn(n: unknown, min: number, max: number): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
}

export function report(raw: unknown): Report | undefined {
  const r = raw as Report;
  if (!r || (r.state !== "ready" && r.state !== "cached") ||
    !numberIn(r.temperature, -100, 75) || !numberIn(r.code, 0, 99) ||
    typeof r.name !== "string" || typeof r.today !== "string" || typeof r.at !== "string") return;
  const days = (Array.isArray(r.days) ? r.days : []).filter(d =>
    d && typeof d.date === "string" && /^\d{4}-\d\d-\d\d$/.test(d.date) && d.date >= r.today &&
    numberIn(d.low, -100, 75) && numberIn(d.high, d.low, 75) && numberIn(d.code, 0, 99));
  return { ...r, days: days.slice(0, 5) };
}

export function condition(code: number) {
  if (code === 0) return "晴";
  if (code < 3) return "多云";
  if (code === 3) return "阴";
  if (code === 45 || code === 48) return "雾";
  if (code >= 95) return "雷雨";
  if (code >= 71 && code <= 77 || code === 85 || code === 86) return "雪";
  if (code >= 80 && code <= 82) return "阵雨";
  if (code === 56 || code === 57 || code === 66 || code === 67) return "冻雨";
  if (code >= 51 && code <= 61) return "小雨";
  if (code === 63) return "中雨";
  if (code === 65) return "大雨";
  return "天气";
}

export const dayName = (date: string, today: string) => {
  const time = Date.parse(date);
  if (time - Date.parse(today) === 86400000) return "明天";
  return "周" + "日一二三四五六"[new Date(time).getUTCDay()];
};

export function placeholder(raw: unknown) {
  switch ((raw as {state?: string})?.state) {
    case "loading": return "正在更新";
    case "unavailable": return "暂不可用";
    default: return "设置城市";
  }
}
