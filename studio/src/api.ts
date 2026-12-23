/// <reference types="vite/client" />
import type { components } from './contract';

export type Schema<K extends keyof components['schemas']> = components['schemas'][K];
export type Plan = Schema<'PlanDraft'>;
export type Group = Schema<'Group'>;
export type Day = Schema<'Day'>;
export type Session = { account: Schema<'Me'>; date: string };
export type Scenario = 'normal' | 'reassigned' | 'leave' | 'calendar' | 'history' | 'attendance';
export const mockMode = import.meta.env.VITE_STUDIO_MODE === 'mock';
export const historicalCorrections =
  mockMode || import.meta.env.VITE_STUDIO_HISTORICAL_CORRECTIONS === '1';
export function schoolDate(timeZone: string) {
  const fields = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts();
  return ['year', 'month', 'day']
    .map((type) => fields.find((field) => field.type === type)?.value)
    .join('-');
}
export type Role = 'homeroom' | 'subject';

export class ApiError extends Error {
  constructor(
    public code: string,
    public challengeId?: string,
    public reason?: string,
    public status?: number,
    public leavePeriods?: Schema<'Challenge'>['leavePeriods'],
  ) {
    super(code);
  }
}

export async function request<T>(
  scenario: Scenario,
  path: string,
  method = 'GET',
  body?: unknown,
  csrf?: string,
): Promise<T> {
  const url = new URL(path, location.origin);
  if (mockMode) url.searchParams.set('scenario', scenario);
  const res = await fetch(url, {
    method,
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(csrf && { 'X-CSRF-Token': csrf }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    ...(path === '/api/v1/installation' && { redirect: 'error' as const }),
    credentials: 'same-origin',
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 204) return undefined as T;
  const result = await res.json().catch(() => null);
  if (path !== '/api/v1/installation') {
    if (res.status === 401 && !path.includes('/auth/') && path !== '/api/v1/me')
      window.dispatchEvent(new Event('studio-session-expired'));
    if (res.status === 403) window.dispatchEvent(new Event('studio-capability-changed'));
  }
  if (!res.ok)
    throw new ApiError(
      result?.code ?? 'REQUEST_FAILED',
      result?.challengeId,
      result?.reason,
      res.status,
      result?.leavePeriods,
    );
  if (result === null) throw new ApiError('INVALID_RESPONSE', undefined, undefined, 502);
  return result;
}

const dutyErrors: Record<string, string> = {
  PENALTY_SOURCE_DATE_INVALID: '请选择今天或以前的原值日日期，且必须早于罚值日期。',
  PENALTY_SOURCE_CHANGED: '原值日安排已变化，请核对组别和实际带队人。',
  PENALTY_LEADER_NOT_IN_GROUP: '原组长已不在罚值组，请先核对该组成员。',
  PENALTY_LEADER_FIXED: '罚值须由原值日组长带队，不能指定其他人。',
  SERVICE_ALREADY_CONFIRMED: '当天已确认履职。如需改动，请先撤销该次履职。',
  OVERRIDE_REQUIRES_SCHOOL_DAY: '当天停课或休息，请改选上课日。',
  OVERRIDE_DATE_OR_PLAN_INVALID: '请确认日期为今天或以后，并已发布排班。',
  GROUP_UNKNOWN: '组别已变化，请核对当前排班。',
};

export function errorText(error: unknown) {
  if (error instanceof Error && error.message === 'UNKNOWN_OPERATION')
    return '提交结果待核对。请查询原操作，避免重复提交。';
  if (error instanceof ApiError && error.status === 401) return '登录信息无效或会话已过期。';
  if (error instanceof ApiError && error.status === 403) return '当前账号没有这项操作权限。';
  if (error instanceof ApiError && error.reason && Object.hasOwn(dutyErrors, error.reason))
    return dutyErrors[error.reason];
  if (
    error instanceof ApiError &&
    error.code === 'BUSINESS_RULE' &&
    error.reason &&
    /[\u4e00-\u9fff]/.test(error.reason)
  )
    return error.reason;
  if (error instanceof ApiError && error.code === 'REVISION_CONFLICT')
    return '服务端版本已变化。草稿已保留，请核对后再编辑。';
  if (error instanceof ApiError && error.code === 'CHALLENGE_INVALID')
    return '复核已失效。请关闭窗口，重新检查请假状态。';
  if (error instanceof ApiError && error.reason === 'INVALID_ROTATION_START')
    return '请指定学期内的上课日和有效起始组。普通周末及停课日不能作为起点。';
  if (error instanceof ApiError && error.reason === 'TERM_ROTATION_MUST_START_FIRST_GROUP')
    return '新学期须从第一个实际上课日和第 1 组开始。';
  return error instanceof ApiError
    ? '操作未完成（' + error.code + '）'
    : '无法连接服务，请检查网络后重试。';
}

export const dateLabel = (date: string, full = false) =>
  new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'UTC',
    ...(full && { year: 'numeric' }),
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date(date + 'T00:00:00Z'));

export function planGuard({ rosterRevision, calendarRevision, planRevision }: Schema<'Revisions'>) {
  return { rosterRevision, calendarRevision, planRevision };
}

export function leavePeriodLabel(status: { leavePeriods?: string[] }) {
  const periods = status.leavePeriods;
  if (!periods?.length) return '';
  return '（' + periods.map((period) => (period === 'morning' ? '上午' : '下午')).join('、') + '）';
}
