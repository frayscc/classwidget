import type { Schema } from './api';

type Identity = Schema<'StudentSnapshot'>;
export type StudentMap = Map<string, Schema<'Roster'>['students'][number]>;

export function studentLabels(students: StudentMap) {
  const counts = new Map<string, number>();
  for (const student of students.values()) counts.set(student.name, (counts.get(student.name) ?? 0) + 1);
  return (id: string | null) => {
    const student = id && students.get(id);
    if (!student) return '待安排';
    return (counts.get(student.name) ?? 0) > 1 ? snapshotLabel(student) : student.name;
  };
}

export const snapshotLabel = (student: Identity) => student.name + '（' + student.number + '）';
