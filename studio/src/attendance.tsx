import { useEffect, useRef, useState } from 'react';
import { Check, ClipboardCheck, History, Search, Sunset, Sun, Undo2 } from 'lucide-react';
import { dateLabel, errorText, type Schema } from './api';
import type { EditorProps } from './calendar-save';
import { checkOperation, UncertainOperation, useClassQuery, writeClass } from './class-api';
import { Modal } from './components';
import { snapshotLabel } from './identity';
import { AttendanceHistory } from './attendance-history';
import './attendance.css';

type Day = Schema<'Attendance'>;
type Command = Schema<'AttendanceWrite'>;
type Period = Schema<'AttendancePeriod'>;
type Entry = Schema<'AttendanceEntry'>;
type Half = 'morning' | 'afternoon';
type Span = Half | 'both';
type Guard = Pick<Day, 'date' | 'rosterRevision' | 'attendanceRevision'>;
type Mode = { span: Span; status: Entry['status'] };
export type AttendanceDraft = Guard & Mode & { query: string; note: string; pendingId?: string };
type Props = EditorProps<AttendanceDraft> & {
  roster: Schema<'Roster'>;
  terms: Schema<'Term'>[];
  timeZone: string;
};
type Action = {
  command: Command;
  title: string;
  caption: string;
  success: string;
  button: string;
};
const halves = ['morning', 'afternoon'] as const;
const spans = [...halves, 'both'] as const;
const slots = { morning: '上午', afternoon: '下午', both: '全天' };
const labels = { leave: '请假', late: '迟到' };
const guard = ({ date, rosterRevision, attendanceRevision }: Guard): Guard => ({
  date,
  rosterRevision,
  attendanceRevision,
});
const changed = (base: Guard, day: Day) =>
  base.date !== day.date ||
  base.rosterRevision !== day.rosterRevision ||
  base.attendanceRevision !== day.attendanceRevision;
function asEdit({ studentId, status, note }: Entry) {
  return { studentId, status, note };
}
function summary(period: Period) {
  if (!period.marked) return '未登记';
  if (!period.entries.length) return '全勤';
  return period.entries
    .map(
      (entry) =>
        snapshotLabel(entry) + ' ' + labels[entry.status] + (entry.note ? ' · ' + entry.note : ''),
    )
    .join('，');
}
function DayLog({ day, timeZone }: { day: Day; timeZone: string }) {
  if (!day.history.length) return null;
  const stamp = new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  return (
    <details className="box at-log">
      <summary>登记与更正记录（{day.history.length}）</summary>
      {[...day.history]
        .sort((a, b) => b.at.localeCompare(a.at))
        .map((item, index) => (
          <div className="at-audit" key={index}>
            <b>{stamp.format(new Date(item.at))}</b> ·{' '}
            {item.actor.kind === 'device'
              ? '教室设备 · ' + item.actor.deviceName
              : '教师 · ' + item.actor.teacherId}
            {item.reason && <p>原因　{item.reason}</p>}
            {halves.map((key) => (
              <p key={key}>
                {slots[key]}　{summary(item[key])}
              </p>
            ))}
          </div>
        ))}
    </details>
  );
}

function PeriodCard({
  day,
  half,
  editable,
  locked,
  change,
  edit,
}: {
  day: Day;
  half: Half;
  editable: boolean;
  locked: boolean;
  change: (half: Half, entry?: Entry) => void;
  edit: (half: Half, entry: Entry) => void;
}) {
  const period = day[half];
  const name = slots[half];
  return (
    <section className="box at-half" aria-label={name + '考勤'}>
      <header className="at-bar">
        <h2>
          {half === 'morning' ? <Sun size={19} /> : <Sunset size={19} />} {name}
        </h2>
        {period.marked ? (
          <span className="badge green">{period.entries.length ? '已登记' : '全勤'}</span>
        ) : (
          <span className="badge amber">未登记</span>
        )}
      </header>
      <div className="at-total">
        <span>实到</span>
        <strong>{period.marked ? period.presentCount : '—'}</strong>
        <span> / 应到 {day.expectedCount}</span>
      </div>
      <div className="at-metrics">
        <span>
          请假 <b>{period.marked ? period.leaveCount : '—'}</b>
        </span>
        <span>
          迟到 <b>{period.marked ? period.lateCount : '—'}</b>
        </span>
      </div>
      {period.entries.length ? (
        <ul>
          {period.entries.map((entry) => (
            <li key={entry.studentId}>
              <div className="at-bar">
                <strong>{snapshotLabel(entry)}</strong>
                <span className={'badge ' + (entry.status === 'late' ? 'amber' : '')}>
                  {labels[entry.status]}
                </span>
              </div>
              {entry.note && <p>{entry.note}</p>}
              {editable && (
                <div className="at-buttons">
                  <button
                    className="text-btn compact"
                    disabled={locked}
                    aria-label={'修改' + name + snapshotLabel(entry)}
                    onClick={() => edit(half, entry)}
                  >
                    修改
                  </button>
                  <button
                    className="text-btn compact"
                    disabled={locked}
                    aria-label={'撤销' + name + snapshotLabel(entry)}
                    onClick={() => change(half, entry)}
                  >
                    撤销
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="at-empty">{period.marked ? '本时段全勤' : '尚未登记本时段考勤'}</p>
      )}
      {editable && (!period.marked || !period.entries.length) && (
        <button
          className={period.marked ? 'text-btn' : ''}
          disabled={locked}
          aria-label={name + (period.marked ? '撤销全勤' : '确认全勤')}
          onClick={() => change(half)}
        >
          {period.marked ? (
            <>
              <Undo2 size={15} />
              撤销全勤
            </>
          ) : (
            <>
              <Check size={16} />
              确认全勤
            </>
          )}
        </button>
      )}
    </section>
  );
}

function currentHalf(timeZone: string): Half {
  const hour = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(new Date());
  return Number(hour) < 12 ? 'morning' : 'afternoon';
}
export function Attendance({
  api,
  roster,
  terms,
  timeZone,
  draft,
  update,
  refresh,
  onBusy,
}: Props) {
  const [past, setPast] = useState<string | undefined>(
    draft && draft.date !== api.date ? draft.date : undefined,
  );
  const [history, setHistory] = useState(!!past);
  const [manualSpan, setManualSpan] = useState<Span | undefined>(draft?.span);
  const [status, setStatus] = useState<Entry['status']>(draft?.status ?? 'leave');
  const [automatic, setAutomatic] = useState(() => currentHalf(timeZone));
  useEffect(() => {
    const timer = setInterval(() => setAutomatic(currentHalf(timeZone)), 15000);
    return () => clearInterval(timer);
  }, [timeZone]);
  const [dialog, show] = useState<Action>();
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState('');
  const [error, setError] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const query = useClassQuery<Day>(api, '/attendance?date=' + (past ?? api.date), true, 10000);
  const day = query.data;
  const pending = draft?.pendingId;
  const old = day && draft && changed(draft, day);
  const blocked = !!pending || busy || !!old || !api.editable || !!query.error;
  const form: Mode & { query: string; note: string } = draft ?? {
    span: manualSpan ?? automatic,
    status,
    note: '',
    query: '',
  };
  const selected = form.query.trim();
  const students = day?.students.filter((s) => s.active) ?? [];
  const matches = students.filter((s) => s.number.includes(selected) || s.name.includes(selected));
  const byNumber = students.find((s) => s.number === selected);
  const sameName = students.filter((s) => s.name === selected);
  const student = byNumber ?? (sameName.length === 1 ? sameName[0] : undefined);
  const activeRoster = roster.students.filter((s) => s.active);
  const enabled = day?.enabled;
  const editingPast = !!day && day.date !== day.today;
  const canEdit = api.editable && !!day?.canMark;
  const numbers = new Map(activeRoster.map((s) => [s.number, s]));
  const frozen =
    !!day &&
    !editingPast &&
    !!day.history.length &&
    (students.length !== activeRoster.length ||
      students.some((s) => {
        const current = numbers.get(s.number);
        return !current || current.studentId !== s.studentId || current.name !== s.name;
      }));
  function clearFeedback() {
    setError('');
    setSuccess('');
  }
  function setInput(patch: Partial<Mode & { query: string; note: string }>) {
    if (!day || blocked) return;
    const next = { ...guard(day), ...form, ...patch };
    clearFeedback();
    if (patch.span) setManualSpan(patch.span);
    setStatus(next.status);
    update(next.note || next.query ? next : undefined);
  }
  function navigate(historical: boolean, date?: string) {
    clearFeedback();
    setHistory(historical);
    setManualSpan(undefined);
    setStatus('leave');
    setPast(date);
  }
  function close() {
    if (busy) return;
    setReason('');
    setChecked(false);
    show(undefined);
  }
  async function submit(action?: Action) {
    if (
      !day ||
      busy ||
      !api.editable ||
      (!pending && (!action || blocked || changed(action.command, day)))
    )
      return;
    clearFeedback();
    setBusy(true);
    onBusy(true);
    try {
      if (pending) await checkOperation(api, pending);
      else if (action)
        await writeClass<Day>(api, '/attendance', 'POST', {
          ...action.command,
          ...(editingPast && reason.trim() ? { reason: reason.trim() } : {}),
        });
      update();
      setSuccess(pending ? '已核实，原操作已完成。' : action!.success);
    } catch (err) {
      setError(errorText(err));
      if (err instanceof UncertainOperation)
        update({ ...guard(day), ...form, pendingId: err.operationId });
      else if (pending)
        update(draft?.query || draft?.note ? { ...draft, pendingId: undefined } : undefined);
    } finally {
      close();
      try {
        await refresh();
      } finally {
        onBusy(false);
        setBusy(false);
        requestAnimationFrame(() => field.current?.focus());
      }
    }
  }
  function activate() {
    if (!day || enabled || blocked) return;
    show({
      command: { operationId: crypto.randomUUID(), type: 'enable', ...guard(day) },
      title: '启用平台考勤',
      caption:
        '核对本班名单后，教室端与 Studio 将共用考勤记录。值日将改用平台考勤核对请假。原电脑保留本地历史。',
      button: '确认启用',
      success: '平台考勤已启用。',
    });
  }
  function changePeriod(half: Half, entry?: Entry) {
    if (!day || blocked || !canEdit || draft) return;
    const current = day[half];
    const entries = current.entries.filter((e) => e.studentId !== entry?.studentId).map(asEdit);
    const marked = !!entry || !current.marked;
    const button = entry ? '确认撤销' : marked ? '确认全勤' : '撤销全勤';
    const result = !marked ? '恢复为未登记' : !entries.length ? '记为全勤' : '保留其余记录';
    show({
      command: {
        operationId: crypto.randomUUID(),
        type: 'save',
        ...guard(day),
        [half]: { marked, entries },
      },
      button,
      title: entry ? '撤销' + labels[entry.status] : button,
      caption:
        (entry ? '撤销 ' + snapshotLabel(entry) + ' 的' + labels[entry.status] + '后，' : '') +
        slots[half] +
        '将' +
        result +
        '。',
      success: slots[half] + '已' + result + '。',
    });
  }
  function record() {
    if (!day || !student || blocked || !canEdit) return;
    const command: Command = { operationId: crypto.randomUUID(), type: 'save', ...guard(day) };
    // An all-day leave is a single revision-guarded write. Keep existing entries in both halves.
    const affected = form.span === 'both' ? halves : [form.span];
    const replacements: string[] = [];
    for (const half of affected) {
      const entries = day[half].entries;
      const existing = entries.find((e) => e.studentId === student.studentId);
      if (existing?.status === form.status && (existing.note ?? '') === form.note.trim()) continue;
      if (existing)
        replacements.push(
          slots[half] +
            labels[existing.status] +
            (existing.note ? '（' + existing.note + '）' : ''),
        );
      command[half] = {
        marked: true,
        entries: [
          ...entries.filter((e) => e !== existing).map(asEdit),
          { studentId: student.studentId, status: form.status, note: form.note.trim() },
        ],
      };
    }
    if (!command.morning && !command.afternoon) {
      setError('该学生的记录没有变化，无需重复登记。');
      return;
    }
    const caption = snapshotLabel(student) + ' · ' + slots[form.span] + labels[form.status];
    const action = {
      command,
      button: '确认保存',
      title: editingPast ? '核对历史考勤' : replacements.length ? '修改已有记录' : '核对学生身份',
      caption:
        caption +
        (form.note.trim() ? ' · ' + form.note.trim() : '') +
        (replacements.length ? '。将替换原记录 ' + replacements.join('、') : ''),
      success: '已登记 ' + caption,
    };
    if (editingPast || frozen || replacements.length) show(action);
    else void submit(action);
  }

  const rosterChanged = day && day.rosterRevision !== roster.rosterRevision;
  const invalidAction =
    !!dialog &&
    !!day &&
    (changed(dialog.command, day) || (dialog.command.type === 'enable' && !!rosterChanged));
  if (!day)
    return query.error ? (
      <div className="box empty" role="alert">
        {errorText(query.error)}
        <button onClick={() => query.refetch()}>重新加载</button>
      </div>
    ) : (
      <p role="status">正在读取考勤…</p>
    );
  return (
    <div className="at-page">
      {enabled && (
        <div className="at-toolbar">
          <div className="at-toggle">
            <button
              aria-pressed={!history}
              disabled={busy || !!draft}
              onClick={() => navigate(false)}
            >
              <ClipboardCheck size={17} />
              今日登记
            </button>
            <button
              aria-pressed={history}
              disabled={busy || !!draft}
              onClick={() => navigate(true)}
            >
              <History size={17} />
              历史记录
            </button>
          </div>
          {past && (
            <button disabled={busy || !!draft} onClick={() => navigate(true)}>
              返回列表
            </button>
          )}
          {past && <span className="badge amber">正在查看 {dateLabel(day.date, true)}</span>}
          {!api.editable && <span className="badge">仅查看</span>}
        </div>
      )}
      {query.error && (
        <p className="error" role="alert">
          {errorText(query.error)} 暂停登记。
          <button onClick={() => query.refetch()}>重新加载</button>
        </p>
      )}
      {pending ? (
        <p role="alert" className="inline-note">
          提交结果待核对。
          <button disabled={busy} onClick={() => submit()}>
            查询原操作
          </button>
        </p>
      ) : old ? (
        <p role="alert" className="inline-note">
          名单或考勤已更新，输入已保留。请核对后重新登记。
          <button
            disabled={busy}
            onClick={() => {
              update();
              clearFeedback();
              void refresh();
            }}
          >
            放弃输入并刷新
          </button>
        </p>
      ) : (
        error && (
          <p role="alert" className="error">
            {error}
          </p>
        )
      )}
      {!enabled ? (
        <section className="box at-enable">
          <h2>本班尚未启用平台考勤</h2>
          <p className="note">
            启用后可在 Studio 和已绑定的教室电脑分别登记上午、下午考勤。平台记录从启用当天开始。
          </p>
          {api.editable ? (
            <>
              <p>
                当前名单共 {activeRoster.length} 人。
                {!activeRoster.length ? '请先添加学生。' : '启用前，请核对学生姓名和学号。'}
              </p>
              <button
                className="primary"
                disabled={blocked || !activeRoster.length || rosterChanged}
                onClick={activate}
              >
                启用平台考勤
              </button>
              {rosterChanged && <button onClick={() => refresh()}>名单已更新，重新读取</button>}
            </>
          ) : (
            <p>请联系班主任启用。</p>
          )}
        </section>
      ) : (
        <>
          {history && (
            <div hidden={!!past}>
              <AttendanceHistory
                api={api}
                terms={terms}
                roster={roster}
                today={day.today}
                start={day.enabledOn ?? day.today}
                open={(date) => navigate(true, date)}
              />
            </div>
          )}
          {(!history || past) && (
            <>
              {frozen && (
                <p className="inline-note">
                  本班名单已有调整。今天仍按首次登记时的名单考勤，请核对学号和姓名。
                </p>
              )}
              <div className={'at-grid' + (!canEdit ? ' at-read' : '')}>
                {halves.map((half) => (
                  <PeriodCard
                    key={half}
                    day={day}
                    half={half}
                    editable={canEdit}
                    locked={blocked || !!draft}
                    edit={(span, entry) => {
                      setInput({
                        span,
                        query: entry.number,
                        status: entry.status,
                        note: entry.note,
                      });
                      field.current?.focus();
                    }}
                    change={changePeriod}
                  />
                ))}
                {canEdit && (
                  <form
                    className="box at-entry"
                    onSubmit={(event) => {
                      event.preventDefault();
                      record();
                    }}
                  >
                    <div className="at-bar">
                      <h2>{editingPast ? '补录与更正' : '快速登记'}</h2>
                      {draft && !pending && !old && (
                        <button
                          type="button"
                          className="text-btn compact"
                          disabled={busy}
                          onClick={() => {
                            update();
                            clearFeedback();
                            field.current?.focus();
                          }}
                        >
                          清空输入
                        </button>
                      )}
                    </div>
                    <fieldset disabled={blocked}>
                      <legend>登记时段</legend>
                      <div className="at-toggle">
                        {spans.map((span) => (
                          <button
                            type="button"
                            key={span}
                            aria-pressed={span === form.span}
                            onClick={() => {
                              setInput({ span, ...(span === 'both' ? { status: 'leave' } : {}) });
                              field.current?.focus();
                            }}
                          >
                            {slots[span]}
                          </button>
                        ))}
                      </div>
                      <div className="at-toggle">
                        {(['leave', 'late'] as const).map((status) => (
                          <button
                            key={status}
                            type="button"
                            disabled={form.span === 'both' && status === 'late'}
                            aria-pressed={form.status === status}
                            onClick={() => {
                              setInput({ status });
                              field.current?.focus();
                            }}
                          >
                            {labels[status]}
                          </button>
                        ))}
                      </div>
                      <label>
                        学号或姓名
                        <span className="at-search">
                          <Search size={16} />
                          <input
                            ref={field}
                            aria-label="学号或姓名"
                            placeholder="输入完整学号，回车登记"
                            autoComplete="off"
                            value={form.query}
                            onChange={(e) => setInput({ query: e.target.value })}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && event.nativeEvent.isComposing)
                                event.preventDefault();
                            }}
                          />
                        </span>
                      </label>
                      {selected &&
                        (student ? (
                          <strong className="at-match">{snapshotLabel(student)}</strong>
                        ) : !matches.length ? (
                          <p className="error">名单中没有匹配的学生。</p>
                        ) : (
                          <>
                            {sameName.length > 1 && (
                              <p className="text-amber">同名学生，请按学号选择。</p>
                            )}
                            <div className="at-matches">
                              {matches.slice(0, 8).map((s) => (
                                <button
                                  key={s.studentId}
                                  type="button"
                                  onClick={() => {
                                    setInput({ query: s.number });
                                    field.current?.focus();
                                  }}
                                >
                                  {snapshotLabel(s)}
                                </button>
                              ))}
                            </div>
                            {matches.length > 8 && (
                              <p className="neutral">还有 {matches.length - 8} 人，请继续输入。</p>
                            )}
                          </>
                        ))}
                      <label>
                        备注（选填）
                        <input
                          value={form.note}
                          maxLength={200}
                          placeholder="可填写原因"
                          onChange={(event) => setInput({ note: event.target.value })}
                        />
                      </label>
                      <button className="primary" type="submit" disabled={!student || blocked}>
                        {busy ? '正在保存…' : '登记' + slots[form.span] + labels[form.status]}
                      </button>
                    </fieldset>
                    {success ? (
                      <p className="ok" role="status">
                        {success}
                      </p>
                    ) : (
                      <p className="neutral">
                        每人每半天登记一种情况。迟到计入实到，全天请假同时登记两个时段。
                      </p>
                    )}
                  </form>
                )}
              </div>
              {!canEdit && api.editable && (
                <p className="inline-note">该日期无法登记，请核对启用日期和当天有效的学生名单。</p>
              )}
              <DayLog day={day} timeZone={timeZone} />
            </>
          )}
        </>
      )}
      {dialog && (
        <Modal title={dialog.title} onClose={close} wide={dialog.command.type === 'enable'}>
          <div className="at-confirm">
            <strong>{dateLabel(dialog.command.date, true)}</strong>
            <p>{dialog.caption}</p>
            {frozen && <p className="text-amber">请按今日首次登记时的名单核对学生。</p>}
            {dialog.command.type === 'enable' ? (
              <>
                <b>在班学生 · {activeRoster.length} 人</b>
                <div className="at-roster">
                  {activeRoster.map((student) => (
                    <span key={student.studentId}>{snapshotLabel(student)}</span>
                  ))}
                </div>
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={(e) => setChecked(e.target.checked)}
                  />
                  已核对班级名单
                </label>
              </>
            ) : (
              editingPast && (
                <label>
                  更正原因（必填）
                  <textarea
                    aria-label="更正原因"
                    disabled={busy}
                    maxLength={300}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
              )
            )}
            {invalidAction && (
              <p className="error" role="alert">
                数据已更新，请关闭后重新核对。
              </p>
            )}
          </div>
          <div className="modal-actions">
            <button disabled={busy} onClick={close}>
              取消
            </button>
            <button
              className="primary"
              disabled={
                blocked ||
                invalidAction ||
                (dialog.command.type === 'enable' ? !checked : editingPast && !reason.trim())
              }
              onClick={() => submit(dialog)}
            >
              {dialog.button}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
