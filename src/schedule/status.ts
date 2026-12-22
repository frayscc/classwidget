import { minutes } from "./dates.ts";
import type { Lesson } from "./types";
export function lessonStatus(lessons: Lesson[], now: Date) {
  const t = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  const current = lessons.find(l => minutes(l.start)! <= t && t < minutes(l.end)!);
  const next = lessons.find(l => minutes(l.start)! > t);
  const kind = current ? "active" : !lessons.length ? "rest" : !next ? "ended" : t < minutes(lessons[0].start)! ? "before" : "break";
  const remaining = current ? Math.ceil(minutes(current.end)! - t) : next ? Math.ceil(minutes(next.start)! - t) : 0;
  const progress = current ? Math.max(0, Math.min(1, (t - minutes(current.start)!) / (minutes(current.end)! - minutes(current.start)!))) : 0;
  return { kind, current, next, remaining, progress, label: current ? "上课中" : kind === "rest" ? "今日休息" : kind === "ended" ? "今日课程已结束" : kind === "before" ? "上课前" : "课间" };
}
