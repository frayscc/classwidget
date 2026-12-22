import { useState } from 'react';
import { ArrowLeftRight, CalendarDays } from 'lucide-react';
import type { Lesson, Patch } from '../../src/schedule/types';
import { Modal } from './components';
import { addDays, calendarNote, schoolWeek, weekLabel, type Term } from './schedule';
import { checkSheet, dayPreview, toData, type Sheet } from './timetable-data';
import { dateLabel } from './api';

export function DateEditor({
  terms,
  date,
  choose,
  sheet,
  edit,
  editable,
  calendar,
}: {
  terms: Term[];
  date: string;
  choose: (next: string) => void;
  sheet: Sheet;
  edit: (next: Sheet) => void;
  editable: boolean;
  calendar: () => void;
}) {
  const [lesson, open] = useState<{ source: Lesson; value: Lesson }>();
  const [swap, setSwap] = useState<Lesson>();
  const [error, showError] = useState('');
  const data = toData(sheet);
  const day = dayPreview(data, terms, date);
  const rule = sheet.exceptions.find((r) => r.date === date);
  const note = calendarNote(terms, date);
  const canEdit = editable && !!schoolWeek(terms, date) && note !== '停课';
  const actual = day.lessons;
  const patches = rule?.patches ?? [];
  function replace(next: Patch[]) {
    const exceptions = sheet.exceptions.filter((r) => r.date !== date);
    if (next.length) exceptions.push({ date, patches: next });
    exceptions.sort((a, b) => a.date.localeCompare(b.date));
    const changed = { ...sheet, exceptions };
    const problem = checkSheet(changed, terms);
    if (problem && next.length >= patches.length) {
      showError(problem);
      return;
    }
    showError('');
    edit(changed);
    open(undefined);
    setSwap(undefined);
  }
  function setPatches(...changes: Patch[]) {
    replace([...patches.filter((p) => !changes.some((c) => p.id === c.id)), ...changes]);
  }
  // Keep imported time overrides, but ordinary subject changes must follow future bell times.
  function revised(source: Lesson, value: Lesson): Patch {
    const result: Patch = { ...patches.find((p) => p.id === source.id), id: source.id };
    for (const key of ['subject', 'note', 'start', 'end'] as const) {
      if ((source[key] ?? '') !== (value[key] ?? '')) result[key] = value[key] ?? '';
    }
    return result;
  }
  function changeDate(next: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) return;
    setSwap(undefined);
    showError('');
    choose(next);
  }
  return (
    <div className="tt-days">
      <div className="tt-controls">
        <input
          type="date"
          min="1900-01-01"
          max="9999-12-31"
          aria-label="调课日期"
          value={date}
          onChange={(e) => changeDate(e.target.value)}
        />
        <strong>
          {dateLabel(date)} · {weekLabel(terms, date)}
        </strong>
        {(note || rule) && <span className="badge">{note || '临时调课'}</span>}
        <button className="text-btn tt-end" onClick={calendar}>
          <CalendarDays size={17} />
          教学日历
        </button>
      </div>
      <p className="note">
        整天调休、停课和教学周与值日共用教学日历。{editable && '此处调整只影响所选日期的课程。'}
      </p>
      {!lesson && error && (
        <p className="tt-warning" role="alert">
          {error}
        </p>
      )}
      {day.error && <p role="alert">{day.error}</p>}
      {swap && (
        <div className="tt-controls tt-warning">
          请选择与第 {swap.id} 节「{swap.subject}」互换的课程。
          <button onClick={() => setSwap(undefined)}>取消互换</button>
        </div>
      )}
      {!actual.length && !day.error && (
        <p className="tt-empty">
          {note === '停课' ? '教学日历已停课，临时调课暂停生效。' : '当天没有安排课程。'}
        </p>
      )}
      {actual.map((item) => {
        const adjusted = patches.find((p) => p.id === item.id);
        return (
          <div className="tt-day-row" key={item.id}>
            <span>第 {item.id} 节</span>
            <time>
              {item.start} – {item.end}
            </time>
            <strong>{item.subject}</strong>
            <span>{item.note}</span>
            {adjusted && <span className="badge">已调课</span>}
            {canEdit && (
              <div className="tt-actions">
                {swap ? (
                  <button
                    className="compact"
                    disabled={swap.id === item.id}
                    onClick={() =>
                      setPatches(
                        revised(item, { ...item, subject: swap.subject, note: swap.note }),
                        revised(swap, { ...swap, subject: item.subject, note: item.note }),
                      )
                    }
                  >
                    换到第 {item.id} 节
                  </button>
                ) : (
                  <>
                    <button
                      className="compact"
                      onClick={() => {
                        showError('');
                        open({ source: item, value: item });
                      }}
                    >
                      换课
                    </button>
                    <button
                      className="compact"
                      disabled={actual.length < 2}
                      onClick={() => setSwap(item)}
                    >
                      <ArrowLeftRight size={14} />
                      互换
                    </button>
                    <button
                      className="compact"
                      onClick={() => setPatches({ id: item.id, remove: true })}
                    >
                      停课
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
      {patches.length > 0 && (
        <div className="tt-controls">
          {patches.map((p) => (
            <span className="badge" key={p.id}>
              第 {p.id} 节{p.remove ? '停课' : '调整'}
              {editable && (
                <button
                  className="text-btn compact"
                  onClick={() => replace(patches.filter((other) => other.id !== p.id))}
                >
                  撤销
                </button>
              )}
            </span>
          ))}
          {editable && (
            <button className="compact tt-end" onClick={() => replace([])}>
              恢复当天原安排
            </button>
          )}
        </div>
      )}
      {sheet.exceptions.length > 0 && (
        <div className="tt-controls">
          <b>调课记录</b>
          {sheet.exceptions.map((r) => (
            <button
              className="compact"
              key={r.date}
              aria-pressed={r.date === date}
              onClick={() => changeDate(r.date)}
            >
              {r.date}
            </button>
          ))}
        </div>
      )}
      {terms.map((t) => (
        <div key={t.termId} className="tt-term">
          <span>
            {t.name} · {t.firstMonday} 至 {addDays(t.firstMonday, t.weeks * 7 - 1)} · 共 {t.weeks} 周
          </span>
          {[...t.exceptions]
            .sort((a, b) => a.date.localeCompare(b.date))
            .map((entry) => (
              <button className="compact" key={entry.date} onClick={() => changeDate(entry.date)}>
                {entry.date} {calendarNote(terms, entry.date)}
              </button>
            ))}
        </div>
      ))}
      {lesson && canEdit && (
        <Modal
          title={date + ' 换课'}
          onClose={() => {
            open(undefined);
            showError('');
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (JSON.stringify(lesson.source) === JSON.stringify(lesson.value)) {
                open(undefined);
                return;
              }
              setPatches(revised(lesson.source, lesson.value));
            }}
          >
            {(['id', 'subject', 'start', 'end', 'note'] as const).map((k, i) => (
              <label className="field" key={k}>
                {['节次', '科目', '上课', '下课', '备注'][i]}
                <input
                  autoFocus={i === 1}
                  readOnly={k === 'id'}
                  required={k !== 'note'}
                  value={lesson.value[k] ?? ''}
                  maxLength={[12, 60, 5, 5, 120][i]}
                  onChange={(e) => open({ ...lesson, value: { ...lesson.value, [k]: e.target.value } })}
                />
              </label>
            ))}
            {error && (
              <p role="alert" className="tt-warning">
                {error}
              </p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                onClick={() => {
                  open(undefined);
                  showError('');
                }}
              >
                取消
              </button>
              <button className="primary">加入草稿</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
