// The same v1 parser and day resolver run in the Windows teaching package,
// Studio (Vite) and the API (Node with native TypeScript stripping).
import {parseData} from "../../src/schedule/parse.ts";
import {resolveDay} from "../../src/schedule/rules.ts";
import {parseDay} from "../../src/schedule/dates.ts";
import {weekState} from "../../src/schedule/weeks.ts";

function calendarRules(terms) {
  const rules = new Map();
  for (const term of terms) {
    for (const entry of term.exceptions) {
      const {date} = entry;
      rules.set(date, entry.type === "cancel" ? {date, holiday:true}
        : {date, weekday:entry.sourceWeekday, parity:entry.sourceParity});
    }
  }
  return rules;
}

// Keep the teacher's original patches in storage. A cancelled school day
// suppresses patches even when they include enough fields to add a lesson.
export function projectTimetable(data, terms) {
  const rules = calendarRules(terms);
  for (const {date, patches} of data.exceptions) {
    const rule = rules.get(date);
    if (!rule?.holiday && patches?.length) {
      rules.set(date, {...rule, date, patches});
    }
  }
  const exceptions = [...rules.values()].sort((a,b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  return {...data, exceptions};
}

export function validateTimetableVersion(data) {
  const parsed = parseData(JSON.stringify(data));
  if (parsed.error) return parsed.error;
  for (const parity of ["odd", "even"]) {
    if (Object.keys(data[parity]).some(key => !/^[1-5]$/.test(key))) return "常规课表仅支持周一至周五，周末补课请使用教学日历";
  }
  for (const rule of data.exceptions) {
    if (Object.keys(rule).some(k => k !== "date" && k !== "patches")) return "整天调休和停课请在教学日历中维护";
  }
  return null;
}

export function validateTimetable(data, terms) {
  const error = validateTimetableVersion(data);
  if (error) return error;
  if (!terms.length) return "请先在教学日历中设置学期";
  const projected = projectTimetable(data, terms);
  const merged = parseData(JSON.stringify(projected));
  if (merged.error) return "合并教学日历后，" + merged.error;
  // A patch that parses on its own may overlap or refer to a lesson that
  // no longer exists following a change to the week or makeup schedule.
  for (const {date, patches} of projected.exceptions) {
    if (!patches?.length) continue;
    const day = parseDay(date);
    const term = terms.find(t => {
      const offset = day - parseDay(t.firstMonday);
      return offset >= 0 && offset < t.weeks * 7;
    });
    if (!term) return date + " 不在教学日历的学期内";
    const local = new Date(date + "T12:00:00");
    const week = weekState(local, {firstWeekStart:term.firstMonday, lastWeek:term.weeks,
      currentWeek:1, lastWeekEnd:""}, {currentWeek:1, monday:0});
    if (week.kind !== "active") return date + " " + week.message;
    const result = resolveDay(projected, local, week.parity);
    if (result.error) return date + " " + result.error;
  }
  return null;
}
