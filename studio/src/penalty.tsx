import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { ApiError, dateLabel, errorText, type Day, type Schema } from './api';
import { checkOperation, UncertainOperation, useClassQuery, writeClass, type ClassApi, type Reload } from './class-api';
import { Modal } from './components';
import { snapshotLabel, studentLabels, type StudentMap } from './identity';
import { addDays, calendarNote, type Term } from './schedule';

export type PenaltyEntry = NonNullable<Schema<'PlanState'>['penalties']>[number];

function nextSchoolDay(today: string, terms: Term[]) {
  const tomorrow = addDays(today, 1);
  for (const term of [...terms].sort((a, b) => a.firstMonday.localeCompare(b.firstMonday))) {
    const end = addDays(term.firstMonday, term.weeks * 7);
    for (let date = tomorrow > term.firstMonday ? tomorrow : term.firstMonday; date < end; date = addDays(date, 1)) {
      const special = term.exceptions.find((entry) => entry.date === date);
      const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
      if (special ? special.type === 'makeup' : weekday > 0 && weekday < 6) return date;
    }
  }
  return tomorrow;
}

function sourceOf(day?: Day) {
  if (!day) return;
  const group = day.service?.group ?? day.group;
  const leaderId = day.service?.actual.studentId ?? day.actualStudentId;
  if (group && leaderId) return { group, leaderId, date: day.date, actual: day.service?.actual };
}

function days(from: string, to = from) {
  return '/duty/days?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to);
}

export function PenaltyModal({
  api, terms, students, entry, refresh, onClose, onDone, onBusy,
}: {
  api: ClassApi;
  terms: Term[];
  students: StudentMap;
  entry?: PenaltyEntry;
  refresh: Reload;
  onClose: () => void;
  onDone: (message: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [date, setDate] = useState(() => entry?.date ?? nextSchoolDay(api.date, terms));
  const [selected, setSelected] = useState(entry?.penalty.sourceDate);
  const [removing, setRemoving] = useState<Day>();
  const names = studentLabels(students);
  const start = addDays(api.date, -29);
  const recent = useClassQuery<Schema<'Days'>>(api, days(start, api.date));
  const validTarget = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= api.date;
  const target = useClassQuery<Schema<'Days'>>(api, days(date), validTarget);
  const day = target.data?.days[0];
  const latest = new Map<string, NonNullable<ReturnType<typeof sourceOf>>>();
  for (const row of recent.data?.days ?? []) {
    const source = sourceOf(row);
    if (source && row.date < date) latest.set(source.group.groupId, source);
  }
  const newest = [...latest.values()].map((row) => row.date).sort().at(-1);
  const sourceDate = selected ?? newest ?? api.date;
  const validSource = /^\d{4}-\d{2}-\d{2}$/.test(sourceDate) && sourceDate < date && sourceDate <= api.date;
  const earlier = useClassQuery<Schema<'Days'>>(api, days(sourceDate), validSource && sourceDate < start);
  const source = sourceOf(sourceDate < start ? earlier.data?.days[0]
    : recent.data?.days.find((row) => row.date === sourceDate));
  if (source) latest.set(source.group.groupId, source);
  const active = day?.penalty;
  const current = day?.group?.name ?? '无值日组';
  const unchanged = active && active.sourceDate === sourceDate && active.leaderId === source?.leaderId
    && day?.group?.groupId === source.group.groupId;
  const mutation = useMutation({
    mutationFn: (action: Schema<'Override'> | string) =>
      typeof action === 'string'
        ? checkOperation(api, action)
        : writeClass(api, '/duty/actions', 'POST', action),
    onMutate: () => onBusy(true),
    onSuccess: async () => {
      await refresh();
      onDone(dateLabel(date) + (removing ? ' 已撤销罚值，恢复按规则排班。' : ' 已安排罚值。'));
      onClose();
    },
    onError: (error) => {
      if (!(error instanceof UncertainOperation)) setRemoving(undefined);
      void refresh();
    },
    onSettled: () => onBusy(false),
  });
  const uncertain = mutation.error instanceof UncertainOperation ? mutation.error : null;
  const busy = mutation.isPending || !!uncertain;
  const targetIssue = !validTarget ? '请选择今天或之后的日期。'
    : target.isError ? errorText(target.error)
    : !day ? '正在读取排班…'
    : entry && (entry.penalty.sourceDate !== active?.sourceDate || entry.penalty.leaderId !== active.leaderId || entry.group.groupId !== day.group?.groupId)
      ? '这条罚值已变更。请关闭窗口，重新核对最新安排。'
    : day.service ? '当天已确认履职。如需改动，请先撤销该次履职。'
    : day.state === 'outsideTerm' ? '该日期不在学期内。'
    : day.state === 'unpublished' ? '该日期尚未发布排班。'
    : day.state === 'rest' && day.source !== 'override' ? '该日停课或休息，请改选上课日。'
    : '';
  const sourceIssue = !validSource ? '原值日日期不能晚于今天，且必须早于罚值日期。'
    : recent.isError ? errorText(recent.error)
    : sourceDate < start && earlier.isError ? errorText(earlier.error)
    : recent.isPending || (sourceDate < start && earlier.isPending) ? '正在读取原值日组…'
    : !source ? '该日没有可沿用的值日组和组长，请改选原值日日期。'
    : !students.get(source.leaderId)?.active ? '原组长已不在班级名单内，请核对。'
    : '';
  function submit() {
    if (busy || !api.editable || !day || targetIssue) return;
    const common = { type: 'override', date, guard: day.guard, operationId: crypto.randomUUID() } as const;
    if (removing && active) mutation.mutate({ ...common, guard: removing.guard, target: { kind: 'clear' } });
    else if (!removing && !sourceIssue && source && !unchanged)
      mutation.mutate({ ...common, target: { kind: 'group', groupId: source.group.groupId,
        penalty: { sourceDate, leaderId: source.leaderId } } });
  }
  const reset = () => { mutation.reset(); setRemoving(undefined); };
  return (
    <Modal title={removing ? '撤销罚值' : '安排罚值'} onClose={() => { if (!mutation.isPending) onClose(); }}>
      {removing ? (
        <p>撤销 {dateLabel(date, true)} 的{removing.group?.name}罚值，恢复这一天的常规排班？</p>
      ) : (
        <>
          <label className="field">
            罚值组
            <select disabled={busy} value={source?.group.groupId ?? ''} onChange={(e) => {
              reset();
              setSelected(latest.get(e.target.value)?.date);
            }}>
              <option value="" disabled>请选择原值日日期</option>
              {[...latest.values()].sort((a, b) => b.date.localeCompare(a.date)).map(({ group, date, leaderId, actual }) => (
                <option key={group.groupId} value={group.groupId}>
                  {group.name} · {actual ? snapshotLabel(actual) : names(leaderId)} · {dateLabel(date)}
                </option>
              ))}
            </select>
          </label>
          <small className="muted">列出近 30 天值日过的组。更早的记录可直接选原值日日期。</small>
          <div className="penalty-dates">
            <label className="field">
              原值日日期
              <input type="date" disabled={busy} max={api.date} value={sourceDate}
                onChange={(e) => { reset(); setSelected(e.target.value); }} />
            </label>
            <ArrowRight size={16} />
            <label className="field">
              罚值日期
              <input type="date" disabled={busy || !!entry} min={api.date} value={date}
                onChange={(e) => { reset(); setDate(e.target.value); }} />
            </label>
          </div>
          {validTarget && (
            <div className="penalty-preview" aria-live="polite">
              <strong>{dateLabel(date, true)} {calendarNote(terms, date)}</strong>
              {day && <div>{active ? '已安排罚值' : day.source === 'override' ? '已有临时安排' : '原定'} · {current}</div>}
              {source && !sourceIssue && !targetIssue && (
                <div>{unchanged ? '组长' : '罚值 · ' + source.group.name + ' · 原组长'} {source.actual ? snapshotLabel(source.actual) : names(source.leaderId)}</div>
              )}
            </div>
          )}
          <p className="note">仅替换所选当天，原定组不补排。沿用原值日组长，保留履职记录，不累计次数。</p>
          {day?.source === 'override' && !unchanged && !targetIssue && (
            <p className="inline-note">确认会替换当天已有安排。日后撤销罚值将恢复常规排班。</p>
          )}
        </>
      )}
      {(targetIssue || (!removing && sourceIssue)) && (
        <p className="inline-note" role="status">{targetIssue || sourceIssue}</p>
      )}
      {mutation.error && <p className="error" role="alert">
        {mutation.error instanceof ApiError && mutation.error.code === 'REVISION_CONFLICT'
          ? '排班已变化，请核对最新安排后再提交。' : errorText(mutation.error)}
      </p>}
      <div className="modal-actions">
        {active && !removing && !targetIssue && (
          <button className="text-btn" disabled={busy || target.isFetching} onClick={() => { mutation.reset(); setRemoving(day); }}>撤销罚值</button>
        )}
        <button className="btn" disabled={mutation.isPending} onClick={removing && !uncertain ? reset : onClose}>
          {removing && !uncertain ? '返回' : '关闭'}
        </button>
        {uncertain ? (
          <button className="btn primary" disabled={mutation.isPending} onClick={() => mutation.mutate(uncertain.operationId)}>查询原操作</button>
        ) : (
          <button className="btn primary"
            disabled={busy || !!targetIssue || target.isFetching || (removing ? !active : !!sourceIssue || !!unchanged || recent.isFetching || earlier.isFetching)}
            onClick={submit}>
            {removing ? '确认撤销' : active ? '更新罚值' : '确认罚值'}
          </button>
        )}
      </div>
    </Modal>
  );
}
