import type { Lesson, Parity, ScheduleData } from '../../src/schedule/types';
import { parseData } from '../../src/schedule/parse.ts';
import { minutes } from '../../src/schedule/dates.ts';
import { resolveDay } from '../../src/schedule/rules.ts';
import { validateTimetable, projectTimetable } from '../../contracts/phase10/timetable-model.mjs';
import { schoolWeek, weekdays, type Term } from './schedule';
import type { Schema } from './api';

export type TimetableState = Schema<'Timetable'>;
export type Cell = Pick<Lesson, 'subject' | 'note'>;
export type Slot = Record<Parity, Cell>;
export type Period = Pick<Lesson, 'id' | 'start' | 'end'> & { slots: Slot[] };
export type Sheet = { rows: Period[]; exceptions: ScheduleData['exceptions'] };
export type TimetableDraft = {
  timetableRevision: number;
  calendarRevision: number;
  sheet: Sheet;
};
export const parities = ['odd', 'even'] as const;
export const parityName = { odd: '单周', even: '双周' };
export const different = (slot: Slot) =>
  slot.odd.subject !== slot.even.subject || (slot.odd.note ?? '') !== (slot.even.note ?? '');
export const empty = (row: Period) =>
  row.slots.every((s) => !s.even.subject.trim() && !s.odd.subject.trim());
function blankPeriod(id: string, start: string, end: string): Period {
  return {
    id,
    start,
    end,
    slots: weekdays.map(() => ({ odd: { subject: '' }, even: { subject: '' } })),
  };
}
export function nextPeriod(rows: Period[]) {
  let id = 1;
  while (rows.some((row) => row.id === String(id))) id++;
  const prior = rows.at(-1);
  const time = (n: number) =>
    n >= 1440 ? '' : String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  const end = prior ? minutes(prior.end) : null;
  const start = prior ? minutes(prior.start) : null;
  const duration = end !== null && start !== null && end > start ? end - start : 40;
  const from = end !== null ? end + 10 : 480;
  return blankPeriod(String(id), time(from), time(from + duration));
}
export function fromData(data: ScheduleData | null): Sheet {
  const map = new Map<string, Period>();
  if (data)
    for (const parity of parities)
      for (let d = 0; d < 5; d++) {
        for (const { id, start, end, subject, note } of data[parity][d + 1]) {
          // The old desktop editor permits the same period ID to have different times on different days.
          const key = JSON.stringify([id, start, end]);
          if (!map.has(key)) map.set(key, blankPeriod(id, start, end));
          map.get(key)!.slots[d][parity] = note === undefined ? { subject } : { subject, note };
        }
      }
  return {
    rows: [...map.values()].sort((a, b) => a.start.localeCompare(b.start)),
    exceptions: data?.exceptions ?? [],
  };
}
export function toData(sheet: Sheet): ScheduleData {
  function week(parity: Parity) {
    return Object.fromEntries(
      weekdays.map((_, d) => [
        String(d + 1),
        sheet.rows.flatMap(({ id, start, end, slots }) => {
          const { subject, note } = slots[d][parity];
          if (!subject.trim()) return [];
          const lesson: Lesson = { id, subject, start, end };
          if (note !== undefined) lesson.note = note;
          return [lesson];
        }),
      ]),
    );
  }
  return { version: 1, odd: week('odd'), even: week('even'), exceptions: sheet.exceptions };
}
export function checkSheet(sheet: Sheet, terms: Term[]) {
  for (const [i, row] of sheet.rows.entries()) {
    if (empty(row)) return '第 ' + (i + 1) + ' 行还没有课程，请填写科目或移除此行。';
    if (row.slots.some((s) => parities.some((p) => s[p].note && !s[p].subject.trim())))
      return '第 ' + (i + 1) + ' 行有备注缺少科目，请补全或清空。';
  }
  return validateTimetable(toData(sheet), terms);
}
export function importSchedule(raw: string, terms: Term[]): ScheduleData {
  if (!raw.trim()) throw Error('请粘贴课表 JSON 或选择文件。');
  const { data, error } = parseData(raw);
  if (error) throw Error(error);
  const exceptions: ScheduleData['exceptions'] = [];
  for (const rule of data.exceptions) {
    if (rule.holiday || rule.weekday) {
      const week = schoolWeek(terms, rule.date);
      const calendar = week?.term.exceptions.find((entry) => entry.date === rule.date);
      const sourceParity = rule.parity && rule.parity !== 'auto' ? rule.parity : week?.parity;
      if (
        rule.holiday
          ? calendar?.type !== 'cancel' || rule.weekday
          : calendar?.type !== 'makeup' ||
            calendar.sourceWeekday !== rule.weekday ||
            calendar.sourceParity !== sourceParity
      )
        throw Error(rule.date + ' 的调休或停课与班级教学日历不一致，请先核对日历。');
    }
    if (rule.patches?.length) exceptions.push({ date: rule.date, patches: rule.patches });
  }
  const normalized = { ...data, exceptions };
  const issue = validateTimetable(normalized, terms);
  if (issue) throw Error(issue);
  return normalized;
}
export function dayPreview(data: ScheduleData, terms: Term[], date: string) {
  const week = schoolWeek(terms, date);
  if (!week) return { lessons: [], source: '学期外', error: '' };
  return resolveDay(projectTimetable(data, terms), new Date(date + 'T12:00:00'), week.parity);
}
export const countLessons = (data: ScheduleData, p: Parity) =>
  Object.values(data[p]).reduce((n, d) => n + d.length, 0);
