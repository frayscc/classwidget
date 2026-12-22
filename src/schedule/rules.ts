import { isoDay, dayNumber, minutes } from "./dates.ts";
import { validateLessons } from "./parse.ts";
import type { Lesson, Parity, ScheduleData } from "./types";
export function resolveDay(data: ScheduleData, date: Date, parity: Parity) {
  const rule = data.exceptions.find(e => e.date === isoDay(dayNumber(date)));
  const sourceDay = rule?.weekday ?? date.getDay();
  const sourceParity = rule?.parity === "odd" || rule?.parity === "even" ? rule.parity : parity;
  let lessons: Lesson[] = rule?.holiday ? [] : (data[sourceParity][sourceDay] ?? []).map(l => ({ ...l }));
  try {
    // Patches are applied to the lower-priority result: holiday remains empty except explicit additions.
    for (const patch of rule?.patches ?? []) {
      const index = lessons.findIndex(l => l.id === patch.id);
      if (patch.remove) { if (index >= 0) lessons.splice(index, 1); continue; }
      const { remove: _, ...changes } = patch;
      if (index >= 0) lessons[index] = { ...lessons[index], ...changes };
      else {
        const template = data[sourceParity][sourceDay]?.find(l => l.id === patch.id);
        lessons.push({ ...template, ...changes } as Lesson);
      }
    }
    validateLessons(lessons, "当日课程");
    lessons.sort((a, b) => minutes(a.start)! - minutes(b.start)!);
    return { lessons, error: "", source: rule?.patches?.length ? "临时调课" : rule?.holiday ? "停课" : rule?.weekday ? `调休 · ${sourceParity === "odd" ? "单" : "双"}周周${"一二三四五"[sourceDay - 1]}` : "" };
  } catch (e) { return { lessons: [], error: e instanceof Error ? e.message : "当日课程无效", source: "" }; }
}
