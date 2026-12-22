import type { ScheduleData, Parity } from "../../src/schedule/types";
type CalendarTerm = {
  firstMonday: string;
  weeks: number;
  exceptions: Array<{ date: string; type: "cancel" } |
    { date: string; type: "makeup"; sourceWeekday: number; sourceParity: Parity }>;
};
export function projectTimetable(data: ScheduleData, terms: CalendarTerm[]): ScheduleData;
export function validateTimetableVersion(data: unknown): string | null;
export function validateTimetable(data: unknown, terms: CalendarTerm[]): string | null;
