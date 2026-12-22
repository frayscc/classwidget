import { dateLabel, request, type Day, type Plan, type Scenario, type Schema } from './api';

export type Mode = Plan['mode'];
export type Guard = Schema<'Publish'>['guard'];
export type Term = Schema<'Term'>;
export type Impact = Schema<'Days'>['issues'][number];
export const unassigned = ':unassigned';
export const weekdays = ['周一', '周二', '周三', '周四', '周五'];
export const modeNames: Record<Mode, string> = {
  weekly: '每周固定',
  alternating: '单双周轮换',
  continuous: '按教学日顺序轮换',
};

export const addDays = (date: string, n: number) =>
  new Date(Date.parse(date + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

export function mondayOf(date: string) {
  return addDays(date, -((new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7));
}

export function schoolWeek(terms: Term[], date: string) {
  const term = terms.find(
    (item) => item.firstMonday <= date && date < addDays(item.firstMonday, item.weeks * 7),
  );
  if (!term) return null;
  const number = Math.floor((Date.parse(date) - Date.parse(term.firstMonday)) / (7 * 86_400_000)) + 1;
  return { term, number, parity: number % 2 ? ('odd' as const) : ('even' as const) };
}
export function weekLabel(terms: Term[], date: string) {
  const week = schoolWeek(terms, date);
  return week ? '第 ' + week.number + ' 教学周 · ' + (week.parity === 'odd' ? '单周' : '双周') : '学期外';
}

export function calendarNote(terms: Term[], date: string) {
  const exception = schoolWeek(terms, date)?.term.exceptions.find((item) => item.date === date);
  if (exception?.type === 'cancel') return '停课';
  if (exception?.type === 'makeup') {
    return (
      '补' +
      (exception.sourceParity === 'odd' ? '单周' : '双周') +
      weekdays[exception.sourceWeekday - 1]?.slice(1)
    );
  }
  return '';
}

export function missingLeaderLabel(members: Day['members'], policy: Day['leadership']) {
  if (!members.length) return '未分配成员';
  return policy === 'fixed' ? '待指定组长' : '暂无组长';
}

export function resizePlan(
  source: Plan,
  mode: Mode,
  count: number,
  startDate: string,
  prefix: string,
  destinations: Record<string, string>,
) {
  const plan = structuredClone(source);
  const dropped = plan.groups.splice(count);
  for (const group of dropped) {
    const target = plan.groups.find((item) => item.groupId === destinations[group.groupId]);
    if (target) {
      target.members.push(...group.members);
    } else if (plan.duties === 'fixed') {
      for (const member of group.members) {
        if (member.area)
          (plan.unassignedAreas ??= []).push({ studentId: member.studentId, area: member.area });
      }
    }
  }
  while (plan.groups.length < count) {
    const n = plan.groups.length + 1;
    let name = '第' + n + '组';
    while (plan.groups.some((group) => group.name === name)) name += '（新）';
    plan.groups.push({
      groupId: prefix + '-' + n,
      name,
      members: [],
      leadership: plan.duties === 'fixed' ? { policy: 'fixed', captainId: null } : { policy: 'least' },
    });
  }
  plan.mode = mode;
  if (mode === 'continuous') {
    plan.rotation =
      source.rotation && plan.groups.some((group) => group.groupId === source.rotation?.startGroupId)
        ? source.rotation
        : { startDate: source.rotation?.startDate ?? startDate, startGroupId: plan.groups[0].groupId };
  } else {
    delete plan.rotation;
  }
  return plan;
}

export type ScheduleSource = { scenario: Scenario; basePath: string; guard: Guard; csrf?: string };
export function previewPlan(source: ScheduleSource, plan: Plan, from: string) {
  return request<Schema<'Days'>>(
    source.scenario,
    source.basePath + '/duty/preview',
    'POST',
    { plan, guard: source.guard, from } satisfies Schema<'PreviewPlan'>,
    source.csrf,
  );
}

export function impactText(issue: Impact, published?: Plan | null) {
  if (issue.code === 'GROUP_REMOVED') return issue.message + '将退出当前排班';
  if (issue.code === 'OVERRIDE_REMOVED') {
    const date = issue.path.split('/')[1];
    return (
      dateLabel(date) +
      '的临时安排（' +
      (published?.groups.find((group) => group.groupId === issue.message)?.name ?? issue.message) +
      '）将恢复为排班默认安排'
    );
  }
  return issue.message;
}

export function removalAcknowledgements(issues: Impact[]) {
  return {
    acknowledgedRemovedGroups: issues
      .filter((issue) => issue.code === 'GROUP_REMOVED')
      .map((issue) => issue.path.split('/')[1]),
    acknowledgedRemovedOverrides: issues
      .filter((issue) => issue.code === 'OVERRIDE_REMOVED')
      .map((issue) => ({
        date: issue.path.split('/')[1],
        groupId: issue.message,
      })),
  };
}
