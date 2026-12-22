import { minutes, parseDay } from "./dates.ts";
import type { Lesson, ScheduleData } from "./types";
import { sampleData } from "./defaults.ts";
const text = (value: unknown, max: number) => typeof value === "string" && value.length <= max && !/[\r\n]/.test(value);
export function validateLessons(value: unknown, context: string): asserts value is Lesson[] {
  if (!Array.isArray(value) || value.length > 40) throw new Error(`${context}：每天最多 40 节`);
  const ids = new Set<string>();
  for (const lesson of value) {
    if (!lesson || !text(lesson.id, 12) || !lesson.id.trim() || ids.has(lesson.id)) throw new Error(`${context}：节次须唯一`);
    ids.add(lesson.id);
    if (!text(lesson.subject, 60) || !lesson.subject.trim() || (lesson.note !== undefined && !text(lesson.note, 120))) throw new Error(`${context}：课程名称或备注无效`);
    const start = minutes(lesson.start), end = minutes(lesson.end);
    if (start === null || end === null || start >= end) throw new Error(`${context}：时间须为同日 HH:mm，结束晚于开始`);
  }
  const sorted = [...value].sort((a, b) => minutes(a.start)! - minutes(b.start)!);
  for (let i = 1; i < sorted.length; i++) if (minutes(sorted[i].start)! < minutes(sorted[i - 1].end)!) throw new Error(`${context}：课程时间重叠`);
}
export function parseData(raw: unknown): { data: ScheduleData; error: string; sample: boolean } {
  try {
    if (raw === "") return { data: sampleData, error: "", sample: true };
    if (typeof raw !== "string" || raw.length > 250000) throw new Error("配置大小或类型无效");
    const data = JSON.parse(raw);
    if (!data || data.version !== 1) throw new Error("配置版本须为 1");
    for (const parity of ["odd", "even"]) {
      if (!data[parity] || typeof data[parity] !== "object" || Array.isArray(data[parity])) throw new Error("缺少单双周课表");
      for (let day = 1; day <= 5; day++) validateLessons(data[parity][day], `${parity} 周${day}`);
    }
    if (!Array.isArray(data.exceptions) || data.exceptions.length > 730) throw new Error("日期例外最多 730 条");
    const dates = new Set<string>();
    for (const rule of data.exceptions) {
      if (!rule || parseDay(rule.date) === null || dates.has(rule.date)) throw new Error("例外日期无效或重复");
      dates.add(rule.date);
      if (rule.holiday !== undefined && typeof rule.holiday !== "boolean") throw new Error("停课须为开关值");
      if (rule.weekday !== undefined && (!Number.isInteger(rule.weekday) || rule.weekday < 1 || rule.weekday > 5)) throw new Error("调休来源须为周一至周五");
      if (rule.parity !== undefined && !["auto", "odd", "even"].includes(rule.parity)) throw new Error("调休单双周无效");
      if (rule.parity && rule.weekday === undefined) throw new Error("指定单双周时须同时指定来源星期");
      if (rule.patches !== undefined) {
        if (!Array.isArray(rule.patches) || rule.patches.length > 40) throw new Error("临时调课最多 40 条");
        const ids = new Set<string>();
        for (const patch of rule.patches) {
          if (!patch || !text(patch.id, 12) || !patch.id.trim() || ids.has(patch.id)) throw new Error("临时调课节次无效或重复");
          ids.add(patch.id);
          if (patch.remove !== undefined && typeof patch.remove !== "boolean") throw new Error("删除节次须为开关值");
          if (patch.subject !== undefined && (!text(patch.subject, 60) || !patch.subject.trim())) throw new Error("临时科目无效");
          if (patch.note !== undefined && !text(patch.note, 120)) throw new Error("临时备注无效");
          for (const key of ["start", "end"]) if (patch[key] !== undefined && minutes(patch[key]) === null) throw new Error("临时时间格式无效");
        }
      }
    }
    return { data, error: "", sample: false };
  } catch (e) { return { data: { version: 1, odd: {}, even: {}, exceptions: [] }, error: e instanceof Error ? e.message : "配置无效", sample: false }; }
}
