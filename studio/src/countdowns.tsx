import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Pencil, Trash2, Timer } from 'lucide-react';
import { countdown } from '../../src/countdown/model.ts';
import { countdownProgress } from '../../src/countdown/progress.ts';
import { validateCountdown } from '../../contracts/phase10/countdown-model.mjs';
import { mockMode, errorText, type Schema } from './api';
import { useClassQuery } from './class-api';
import { Modal } from './components';
import { CalendarSave, type EditorProps } from './calendar-save';

type Event = Schema<'CountdownEvent'>;
export type CountdownDraft = Omit<Schema<'Countdowns'>, 'displayRevision'>;
type Props = EditorProps<CountdownDraft> & {
  timeZone: string;
  entry?: { id?: string; date?: string };
  consumed: () => void;
};
function blank(targetDate = ''): Event {
  return {
    id: crypto.randomUUID(),
    eventName: '',
    targetDate,
    startDate: '',
    targetTime: '',
    enabled: true,
    showTargetDate: true,
    showDays: true,
    showProgress: true,
  };
}

function useSchoolClock(date: string, timeZone: string) {
  const [tick, setTick] = useState(() => new Date());
  useEffect(() => {
    if (mockMode) return;
    const handle = window.setInterval(() => setTick(new Date()), 15_000);
    return () => window.clearInterval(handle);
  }, []);
  const clock = mockMode
    ? '10:00'
    : new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hourCycle: 'h23',
        hour: '2-digit',
        minute: '2-digit',
      }).format(tick);
  return new Date(date + 'T' + clock + ':00');
}
function timeLabel(event: Event) {
  return [event.targetDate, event.targetTime].filter(Boolean).join(' ');
}
function remaining(event: Event, now: Date) {
  const state = countdown(now, event.targetDate, event.targetTime);
  return state.kind === 'future' ? state.value + ' 天' : state.value;
}
function Preview({ event, now }: { event: Event; now: Date }) {
  const state = countdown(now, event.targetDate, event.targetTime);
  const { progress } = countdownProgress(now, event.startDate, event.targetDate, event.targetTime);
  return (
    <div className="cd-preview">
      <div>
        <strong>{event.eventName.trim() || '倒计时'}</strong>
        {(event.showDays || state.kind !== 'future') && (
          <div className="cd-remaining">{remaining(event, now)}</div>
        )}
        {event.showTargetDate && <p>{state.targetLabel || '请选择目标日期'}</p>}
        {event.showDays && state.detail && <p>{state.detail}</p>}
      </div>
      {event.showDays && event.showProgress && state.targetLabel && (
        <svg width="76" height="76" viewBox="0 0 76 76" aria-hidden="true">
          <circle
            cx="38"
            cy="38"
            r="32"
            fill="none"
            stroke="currentColor"
            strokeOpacity=".13"
            strokeWidth="7"
          />
          {!!progress && (
            <circle
              cx="38"
              cy="38"
              r="32"
              fill="none"
              stroke="currentColor"
              strokeWidth="7"
              transform="rotate(-90 38 38)"
              pathLength="1"
              strokeDasharray={progress + ' 1'}
              strokeLinecap="round"
            />
          )}
        </svg>
      )}
    </div>
  );
}
function Editor({
  initial,
  now,
  close,
  apply,
}: {
  initial: Event;
  now: Date;
  close: () => void;
  apply: (event: Event) => void;
}) {
  const [event, set] = useState(initial);
  const normalized = { ...event, eventName: event.eventName.trim() };
  const problem = validateCountdown(normalized);
  return (
    <Modal title={initial.eventName ? '编辑倒计时' : '添加倒计时'} onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem) apply(normalized);
        }}
      >
        <label className="field">
          事件名称
          <input
            autoFocus
            required
            maxLength={80}
            value={event.eventName}
            placeholder="例如 期末考试"
            onChange={(e) => set({ ...event, eventName: e.target.value })}
          />
        </label>
        <div className="cd-fields">
          <label className="field">
            目标日期
            <input
              type="date"
              min="1900-01-01"
              max="9999-12-31"
              required
              value={event.targetDate}
              onChange={(e) => set({ ...event, targetDate: e.target.value })}
            />
          </label>
          <label className="field">
            目标时间（可选）
            <input
              type="time"
              step={60}
              value={event.targetTime}
              onChange={(e) => set({ ...event, targetTime: e.target.value })}
            />
          </label>
          <label className="field">
            圆环起始日期（可选）
            <input
              type="date"
              min="1900-01-01"
              max="9999-12-31"
              value={event.startDate}
              onChange={(e) => set({ ...event, startDate: e.target.value })}
            />
          </label>
        </div>
        <p className="note">不填时间时目标日显示「今天」。不填起始日期时仅显示圆环轨道。</p>
        <div className="cd-flags">
          <label className="cd-switch">
            <input
              type="checkbox"
              checked={event.enabled}
              onChange={(e) => set({ ...event, enabled: e.target.checked })}
            />
            允许教室选用
          </label>
          {(
            [
              ['showTargetDate', '显示目标日期'],
              ['showDays', '显示剩余天数'],
              ['showProgress', '显示进度环'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="cd-switch">
              <input
                type="checkbox"
                checked={event[key]}
                disabled={key === 'showProgress' && !event.showDays}
                onChange={(e) => set({ ...event, [key]: e.target.checked })}
              />
              {label}
            </label>
          ))}
        </div>
        {!event.showDays && (
          <p className="note">隐藏天数时不展示进度环和剩余时长，仍会提示「今天」或「已结束」。</p>
        )}
        <Preview event={normalized} now={now} />
        {problem && event.targetDate && event.eventName && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary" disabled={!!problem}>
            加入草稿
          </button>
        </div>
      </form>
    </Modal>
  );
}

function changes(before: Event[], after: Event[]) {
  const edits = after.flatMap((event, index) => {
    const pos = before.findIndex((e) => e.id === event.id);
    const prior = before[pos];
    const detail = (ev: Event) =>
      [
        ev.eventName,
        timeLabel(ev),
        ev.startDate ? '起始 ' + ev.startDate : '',
        ev.enabled ? '可选用' : '未启用',
        ev.showDays ? '显示天数' : '隐藏天数',
        ev.showTargetDate ? '显示目标日期' : '隐藏目标日期',
        ev.showProgress ? '开启圆环' : '关闭圆环',
      ]
        .filter(Boolean)
        .join(' · ');
    if (!prior) return ['新增 ' + detail(event)];
    if (detail(prior) !== detail(event)) return [detail(prior) + ' → ' + detail(event)];
    return pos !== index ? [event.eventName + ' 移到第 ' + (index + 1) + ' 位'] : [];
  });
  return [
    ...edits,
    ...before
      .filter((prev) => !after.some((e) => e.id === prev.id))
      .map((e) => '删除 ' + e.eventName + ' · ' + timeLabel(e)),
  ];
}

export function Countdowns(props: Props) {
  const { api, draft, update, timeZone } = props;
  const query = useClassQuery<Schema<'Countdowns'>>(api, '/countdowns', true, 60000);
  const [editing, edit] = useState<{ event: Event; revision: number }>();
  const [deleting, remove] = useState<Event>();
  const [picked, pick] = useState('');
  const now = useSchoolClock(api.date, timeZone);
  const state = query.data;
  const { entry, consumed } = props;
  useEffect(() => {
    if (!state || !entry) return;
    if (entry.id) pick(entry.id);
    if (entry.date && api.editable && (draft ?? state).events.length < 100)
      edit({ event: blank(entry.date), revision: (draft ?? state).countdownRevision });
    consumed();
  }, [entry, state, draft, api.editable, consumed]);
  if (!state)
    return (
      <div className="box empty">
        {query.isError ? (
          <>
            <p>{errorText(query.error)}</p>
            <button onClick={() => query.refetch()}>重新加载</button>
          </>
        ) : (
          '正在读取倒计时…'
        )}
      </div>
    );
  const { events, countdownRevision } = draft ?? state;
  const stale = countdownRevision !== state.countdownRevision;
  const preview = events.find((e) => e.id === picked) ?? events.find((e) => e.enabled) ?? events[0];
  const visible = events.filter((e) => e.enabled);
  const diff = changes(state.events, events);
  function updateEvents(next: Event[]) {
    update({ events: next, countdownRevision });
  }
  function move(index: number, delta: number) {
    const copy = events.slice();
    copy.splice(index + delta, 0, ...copy.splice(index, 1));
    pick(events[index].id);
    updateEvents(copy);
  }
  return (
    <section className="tt">
      <div className="cd-layout">
        <div className="box">
          <div className="cd-head">
            <h2>班级事件</h2>
            <span className="note">
              {events.length} 项 · {visible.length} 项可选用
            </span>
            {api.editable && (
              <button
                className="primary tt-end"
                disabled={events.length >= 100}
                onClick={() => edit({ revision: countdownRevision, event: blank() })}
              >
                <Plus size={17} />
                添加倒计时
              </button>
            )}
          </div>
          {!events.length && (
            <div className="cd-empty">
              <Timer size={42} />
              <h3>还没有倒计时</h3>
              <p>可用于考试、开学或运动会等重要日期。</p>
            </div>
          )}
          {events.map((item, i) => (
            <div className={'cd-row' + (preview === item ? ' chosen' : '')} key={item.id}>
              <button
                className="cd-choice"
                aria-pressed={preview === item}
                onClick={() => pick(item.id)}
              >
                <span className="cd-index">{i + 1}</span>
                <span>
                  <strong>{item.eventName}</strong>
                  <small>{timeLabel(item)}</small>
                </span>
              </button>
              <b>{remaining(item, now)}</b>
              {api.editable ? (
                <div className="cd-actions">
                  <label className="cd-switch">
                    <input
                      type="checkbox"
                      aria-label={item.eventName + ' 允许教室选用'}
                      checked={item.enabled}
                      onChange={() =>
                        updateEvents(
                          events.map((e) => (e === item ? { ...e, enabled: !e.enabled } : e)),
                        )
                      }
                    />
                    启用
                  </label>
                  <button
                    className="icon-btn"
                    title="上移"
                    aria-label={'上移 ' + item.eventName}
                    disabled={!i}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUp size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    title="下移"
                    aria-label={'下移 ' + item.eventName}
                    disabled={i === events.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDown size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    title="编辑"
                    aria-label={'编辑 ' + item.eventName}
                    onClick={() => edit({ event: item, revision: countdownRevision })}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    className="icon-btn"
                    title="删除"
                    aria-label={'删除 ' + item.eventName}
                    onClick={() => remove(item)}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ) : (
                <span>{item.enabled ? '可选用' : '未启用'}</span>
              )}
            </div>
          ))}
        </div>
        <aside className="box">
          <h2>内容预览</h2>
          {preview ? (
            <>
              <Preview event={preview} now={now} />
              <p className="note">
                {!preview.showProgress || !preview.showDays
                  ? '预览已隐藏进度环'
                  : preview.startDate
                    ? '圆环起始日 ' + preview.startDate
                    : '未设起始日期，仅显示圆环轨道。'}
              </p>
            </>
          ) : (
            <p className="note">添加事件后可预览剩余时间。</p>
          )}
          <p className="note">
            在教室端为每张倒计时卡片选择事件。未指定时沿用本地设置。排序仅用于管理，事件到期后保留「已结束」，不会自动切换。
          </p>
        </aside>
      </div>
      <CalendarSave
        {...props}
        path="/countdowns"
        issue={query.isError ? errorText(query.error) : draft && !diff.length ? '内容未变化。' : null}
        stale={stale}
        changes={
          <>
            <p>
              将保存 {events.length} 项，允许教室选用 {visible.length}{' '}
              项。各张卡片需在教室端指定事件，列表顺序不影响已选择的卡片。
            </p>
            <div className="tt-changes">
              <ul>
                {diff.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            </div>
          </>
        }
      />
      {editing &&
        api.editable &&
        (editing.revision === countdownRevision ? (
          <Editor
            initial={editing.event}
            now={now}
            close={() => edit(undefined)}
            apply={(event) => {
              updateEvents(
                events.some((e) => e.id === event.id)
                  ? events.map((e) => (e.id === event.id ? event : e))
                  : [...events, event],
              );
              pick(event.id);
              edit(undefined);
            }}
          />
        ) : (
          <Modal title="倒计时已更新" onClose={() => edit(undefined)}>
            <p>请关闭后重新编辑。</p>
          </Modal>
        ))}
      {deleting && api.editable && (
        <Modal title="删除倒计时？" onClose={() => remove(undefined)}>
          <p>「{deleting.eventName}」将在确认发布后删除。</p>
          <div className="modal-actions">
            <button autoFocus onClick={() => remove(undefined)}>
              取消
            </button>
            <button
              className="primary"
              disabled={!events.includes(deleting)}
              onClick={() => {
                updateEvents(events.filter((e) => e !== deleting));
                remove(undefined);
              }}
            >
              确认删除
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
