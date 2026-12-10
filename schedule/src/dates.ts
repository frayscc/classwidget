export function dayNumber(date: Date): number { return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000; }
export function monday(date: Date): number { return dayNumber(date) - (date.getDay() + 6) % 7; }
export function isoDay(serial: number): string { return new Date(serial * 86400000).toISOString().slice(0, 10); }
export function parseDay(value: unknown): number | null {
  if (typeof value !== "string" || !/^(19|[2-9]\d)\d{2}-\d{2}-\d{2}$/.test(value)) return null;
  const [y, m, d] = value.split("-").map(Number);
  const n = Date.UTC(y, m - 1, d) / 86400000;
  return isoDay(n) === value ? n : null;
}
export function minutes(value: unknown): number | null {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}
