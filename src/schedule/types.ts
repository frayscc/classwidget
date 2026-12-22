export type Parity = "odd" | "even";
export type Lesson = { id: string; subject: string; start: string; end: string; note?: string };
export type Patch = { id: string; remove?: boolean; subject?: string; start?: string; end?: string; note?: string };
export type Exception = { date: string; holiday?: boolean; weekday?: number; parity?: "auto" | Parity; patches?: Patch[] };
export type ScheduleData = { version: 1; odd: Record<string, Lesson[]>; even: Record<string, Lesson[]>; exceptions: Exception[] };
