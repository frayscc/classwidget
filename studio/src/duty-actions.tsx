import { leavePeriodLabel } from './api';
import { useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ApiError, dateLabel, errorText, request, type Day, type Plan, type Schema } from './api';
import {
  type ClassApi,
  type Reload,
  checkOperation,
  UncertainOperation,
  writeClass,
} from './class-api';
import { Modal } from './components';
import { snapshotLabel, studentLabels, type StudentMap } from './identity';

export type DutyDialog =
  | { kind: 'nominate' | 'override' | 'skip' }
  | { kind: 'undo'; record: Schema<'ServiceEvent'> | Schema<'SkipEvent'> }
  | { kind: 'history'; date: string; replaces?: Schema<'ServiceEvent'> | Schema<'SkipEvent'> };

export function DutyActionModal({
  api,
  action,
  today,
  plan,
  students,
  refresh,
  onClose,
  onDone,
}: {
  api: ClassApi;
  action: DutyDialog;
  today: Day;
  plan: Plan | null;
  students: StudentMap;
  refresh: Reload;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const history =
    action.kind === 'history' || (action.kind === 'undo' && action.record.date < api.date);
  const date =
    action.kind === 'history'
      ? action.date
      : action.kind === 'undo'
        ? action.record.date
        : today.date;
  const [recordType, setRecordType] = useState<'confirm' | 'skip'>(
    action.kind === 'history' && action.replaces?.type === 'confirm' ? 'confirm' : 'skip',
  );
  const [studentId, setStudent] = useState(
    action.kind === 'nominate'
      ? (today.actualStudentId ?? '')
      : action.kind === 'history' && action.replaces
        ? action.replaces.type === 'confirm'
          ? action.replaces.fact.actual.studentId
          : action.replaces.fact.student.studentId
        : '',
  );
  const [groupId, setGroup] = useState(':clear');
  const [search, setSearch] = useState('');
  const [reason, setReason] = useState('');
  const [challenge, setChallenge] = useState<{
    id: string;
    code: string;
    leavePeriods?: string[];
    body: Schema<'DutyAction'> | Schema<'CorrectionAction'>;
  }>();
  const labels = studentLabels(students);
  const context = useQuery({
    queryKey: ['correction-context', api.scenario, api.basePath, api.csrf, date],
    enabled: history,
    queryFn: () =>
      request<Schema<'CorrectionContext'>>(
        api.scenario,
        api.basePath + '/duty/correction-context?date=' + encodeURIComponent(date),
      ),
  });
  const day = history ? context.data?.day : today;
  const roster = history
    ? (context.data?.students.map((row) => row.student) ?? [])
    : [...students.values()].filter((row) => row.active);
  const forGroup =
    action.kind === 'nominate' || (action.kind === 'history' && recordType === 'confirm');
  const available = forGroup
    ? roster.filter((row) => (!day?.penalty || day.penalty.leaderId === row.studentId) &&
        day?.members.some((person) => person.studentId === row.studentId))
    : roster;
  const filtered = available.filter(
    (row) =>
      row.number.includes(search.trim()) ||
      row.name.includes(search.trim()) ||
      row.studentId === studentId,
  );
  const path = history ? '/duty/corrections' : '/duty/actions';
  const leave = useQuery({
    queryKey: [
      'action-leave',
      api.scenario,
      api.basePath,
      api.csrf,
      date,
      studentId,
      day?.guard.leaveRevision,
    ],
    enabled: !history && !!studentId && (action.kind === 'nominate' || action.kind === 'skip'),
    queryFn: () =>
      request<Schema<'LeaveStatus'>>(
        api.scenario,
        api.basePath + '/duty/leave?date=' + date + '&studentId=' + encodeURIComponent(studentId),
      ),
  });
  const pendingAction = useRef<Schema<'DutyAction'> | Schema<'CorrectionAction'> | undefined>(
    undefined,
  );
  const mutation = useMutation({
    mutationFn: (body: Schema<'DutyAction'> | Schema<'CorrectionAction'> | string) =>
      typeof body === 'string'
        ? checkOperation<Schema<'ActionResult'>>(api, body)
        : writeClass<Schema<'ActionResult'>>(api, path, 'POST', body),
    onMutate: (body) => {
      if (typeof body !== 'string') pendingAction.current = body;
    },
    onError: (error, body) => {
      const original = typeof body === 'string' ? pendingAction.current : body;
      if (error instanceof ApiError && error.challengeId && original)
        setChallenge({
          id: error.challengeId,
          code: error.code,
          body: original,
          leavePeriods: error.leavePeriods,
        });
      else if (
        error instanceof ApiError &&
        (error.code === 'REVISION_CONFLICT' ||
          error.code === 'CHALLENGE_INVALID' ||
          error.code === 'DATE_CHANGED')
      ) {
        setChallenge(undefined);
        void refresh();
        if (history) void context.refetch();
      }
    },
    onSuccess: async () => {
      await refresh();
      onDone(
        action.kind === 'nominate'
          ? '带队人选已更新，履职次数尚未变动。'
          : action.kind === 'override'
            ? '今日值日安排已更新。'
            : action.kind === 'undo'
              ? '记录已撤销，审计轨迹已保留。'
              : '记录已保存。',
      );
      onClose();
    },
  });
  const needsStudent =
    action.kind === 'nominate' || action.kind === 'skip' || action.kind === 'history';
  const changedToPenalty = day?.penalty && (action.kind === 'override' || action.kind === 'nominate');
  const allowed =
    !!day &&
    !changedToPenalty &&
    (!history || !!reason.trim()) &&
    (!needsStudent || available.some((row) => row.studentId === studentId));
  const title = {
    nominate: '安排代班',
    override: '调整今日值日组',
    skip: '登记逃值日',
    undo: history ? '更正历史记录 · 撤销' : '撤销今日记录',
    history: '历史补录',
  }[action.kind];

  function submit() {
    if (!day || !allowed) return;
    if (challenge) {
      mutation.mutate({
        ...challenge.body,
        operationId: crypto.randomUUID(),
        challengeId: challenge.id,
      } as Schema<'CorrectionAction'>);
      return;
    }
    const common = { operationId: crypto.randomUUID(), date, guard: day.guard };
    if (action.kind === 'nominate' && day.group)
      mutation.mutate({
        ...common,
        type: 'nominate',
        groupId: day.group.groupId,
        actualStudentId: studentId,
      });
    if (action.kind === 'override')
      mutation.mutate({
        ...common,
        type: 'override',
        target:
          groupId === ':clear'
            ? { kind: 'clear' }
            : groupId === ':rest'
              ? { kind: 'rest' }
              : { kind: 'group', groupId },
      });
    if (action.kind === 'skip') mutation.mutate({ ...common, type: 'skip', studentId });
    if (action.kind === 'undo') {
      const undo = { ...common, eventId: action.record.eventId };
      if (action.record.type === 'confirm')
        mutation.mutate({
          ...undo,
          type: 'undoService',
          ...(history ? { reason: reason.trim() } : {}),
        });
      else
        mutation.mutate({
          ...undo,
          type: 'undoSkip',
          ...(history ? { reason: reason.trim() } : {}),
        });
    }
    if (action.kind === 'history') {
      const correction = {
        ...common,
        reason: reason.trim(),
        ...(action.replaces ? { replacesEventId: action.replaces.eventId } : {}),
      };
      if (recordType === 'skip') mutation.mutate({ ...correction, type: 'skip', studentId });
      if (recordType === 'confirm' && day.group)
        mutation.mutate({
          ...correction,
          type: 'confirm',
          groupId: day.group.groupId,
          actualStudentId: studentId,
        });
    }
  }

  return (
    <Modal
      title={challenge ? '复核请假状态' : title}
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
    >
      <p className="note">
        {dateLabel(date, true)}
        {day?.group ? ' · ' + day.group.name : ''}
      </p>
      {changedToPenalty && <p className="inline-note">今日已变更为罚值，请关闭窗口，前往「管理罚值」核对。</p>}
      {day?.penalty && forGroup && <p className="note">罚值由原组长带队，只记录履职，不累计组长次数。</p>}
      {history && context.isError && (
        <p className="error" role="alert">
          {errorText(context.error)}
        </p>
      )}
      {history && context.isPending && <p role="status">正在读取封存身份和组别…</p>}
      {challenge ? (
        <p className="inline-note">
          {challenge.code === 'LEAVE_PRESENT'
            ? '该学生有请假记录' + leavePeriodLabel(challenge) + '。'
            : '该日期的请假状态无法可靠核实。'}
          请核对事实后再提交。
        </p>
      ) : (
        <>
          {action.kind === 'history' && !action.replaces && (
            <label className="field">
              补录类型
              <select
                value={recordType}
                onChange={(e) => {
                  setRecordType(e.target.value as typeof recordType);
                  setStudent('');
                }}
              >
                <option value="skip">逃值日</option>
                <option value="confirm" disabled={!day?.plannedStudentId}>
                  履职
                </option>
              </select>
            </label>
          )}
          {needsStudent && (
            <>
              {!forGroup && (
                <label className="field">
                  查姓名或学号
                  <input value={search} onChange={(e) => setSearch(e.target.value)} />
                </label>
              )}
              <label className="field">
                {forGroup ? '实际带队人' : '选择学生'}
                <select value={studentId} onChange={(e) => setStudent(e.target.value)}>
                  <option value="">请选择</option>
                  {filtered.map((row) => (
                    <option key={row.studentId} value={row.studentId}>
                      {snapshotLabel(row)}
                      {row.studentId === day?.plannedStudentId ? ' · 恢复计划组长' : ''}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {leave.data && leave.data.state !== 'clear' && (
            <p className="inline-note">
              {leave.data.state === 'present'
                ? '该学生已请假' + leavePeriodLabel(leave.data) + '。'
                : '未取得可靠请假状态。'}
              {action.kind === 'skip'
                ? '提交前需要二次核实。'
                : '提名仅更新人选，确认履职时再复核。'}
            </p>
          )}
          {action.kind === 'override' && (
            <>
              <label className="field">
                今日安排
                <select value={groupId} onChange={(e) => setGroup(e.target.value)}>
                  <option value=":clear">恢复按规则排班</option>
                  <option value=":rest">当天休息</option>
                  {plan?.groups.map((group) => (
                    <option key={group.groupId} value={group.groupId}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                仅影响今天，后续轮位保持原顺序。
                {today.service && '原组履职记录会保留，同日不得重复确认。'}
              </p>
            </>
          )}
          {action.kind === 'undo' && (
            <p>
              将撤销{' '}
              {snapshotLabel(
                action.record.type === 'confirm'
                  ? action.record.fact.actual
                  : action.record.fact.student,
              )}{' '}
              的{action.record.type === 'confirm' ? '履职' : '逃值日'}记录，原记录与审计轨迹会保留。
            </p>
          )}
          {history && (
            <label className="field">
              更正原因
              <textarea
                required
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          )}
        </>
      )}
      {mutation.error && !challenge && (
        <p className="error" role="alert">
          {errorText(mutation.error)}
        </p>
      )}
      <div className="modal-actions">
        <button
          className="btn"
          key={challenge ? 'review-cancel' : 'cancel'}
          autoFocus
          onClick={onClose}
          disabled={mutation.isPending}
        >
          取消
        </button>
        {mutation.error instanceof UncertainOperation ? (
          <button
            className="btn primary"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate((mutation.error as UncertainOperation).operationId)}
          >
            查询原操作
          </button>
        ) : (
          <button
            className="btn primary"
            disabled={!allowed || mutation.isPending}
            onClick={submit}
          >
            {challenge
              ? '已核实，确认提交'
              : action.kind === 'nominate'
                ? '更新带队人'
                : '确认提交'}
          </button>
        )}
      </div>
    </Modal>
  );
}
