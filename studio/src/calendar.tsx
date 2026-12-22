import { useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, CalendarDays, Timer } from 'lucide-react';
import { dateLabel, errorText, type Schema } from './api';
import { teachingProgress } from '../../src/school-calendar/model.ts';
import { useClassQuery } from './class-api';
import { CalendarSave, type EditorProps } from './calendar-save';
import {
  addDays,
  calendarNote,
  mondayOf,
  schoolWeek,
  weekdays,
  weekLabel,
  type Term,
} from './schedule';
import { Modal } from './components';
import { useClassWrite, WriteStatus } from './class-settings';
import type { CountdownDraft } from './countdowns';

type Exception = Schema<'CalendarException'>;
type Props = EditorProps<Schema<'Calendar'>> & {
  calendar: Schema<'Calendar'>;
  school?: boolean;
  countdownDraft?: CountdownDraft;
  openCountdown: (entry: { date?: string; id?: string }) => void;
};
const end = (t: Term) => addDays(t.firstMonday, 7 * t.weeks - 1);
const valid = (t: Term) =>
  !!t.firstMonday &&
  Number.isInteger(t.weeks) &&
  t.weeks > 0 &&
  t.weeks <= 99 &&
  t.firstMonday >= '1900-01-01' &&
  t.firstMonday <= '9999-12-31';
const sort = (terms: Term[]) => [...terms].sort((a, b) => a.firstMonday.localeCompare(b.firstMonday));
function validate(terms: Term[]) {
  const ordered = sort(terms);
  for (const [index, term] of ordered.entries()) {
    if (!term.name.trim()) return '请填写学期名称。';
    if (!valid(term) || end(term).startsWith('+')) return '请检查首周日期和教学周数。';
    if (mondayOf(term.firstMonday) !== term.firstMonday) return term.name + ' 须从周一开始。';
    if (index && end(ordered[index - 1]) >= term.firstMonday) return term.name + ' 与前一学期重叠。';
    if (term.exceptions.some((e) => !e.date || e.date < term.firstMonday || e.date > end(term)))
      return term.name + ' 有调休日期不在学期内。';
    if (new Set(term.exceptions.map((e) => e.date)).size !== term.exceptions.length)
      return term.name + ' 有重复的调休日期。';
  }
  return null;
}
function summary(rule: Exception) {
  return rule.type === 'cancel'
    ? '停课'
    : '补' +
        (rule.sourceParity === 'odd' ? '单周' : '双周') +
        weekdays[rule.sourceWeekday - 1].slice(1);
}
function changes(before: Term[], after: Term[]) {
  const items: string[] = [];
  for (const row of sort(after)) {
    const prev = before.find((t) => t.termId === row.termId);
    if (
      !prev ||
      row.name !== prev.name ||
      row.firstMonday !== prev.firstMonday ||
      row.weeks !== prev.weeks
    )
      items.push(
        (prev ? '调整' : '新增') +
          '「' +
          row.name +
          '」 ' +
          row.firstMonday +
          ' 起，共 ' +
          row.weeks +
          ' 周',
      );
    for (const rule of row.exceptions) {
      const prior = prev?.exceptions.find((e) => e.date === rule.date);
      if (!prior || summary(prior) !== summary(rule))
        items.push(rule.date + ' · ' + (prior ? summary(prior) + ' → ' : '') + summary(rule));
    }
    for (const rule of prev?.exceptions ?? [])
      if (!row.exceptions.some((e) => e.date === rule.date))
        items.push(rule.date + ' · 取消' + summary(rule));
  }
  for (const prior of before)
    if (!after.some((t) => t.termId === prior.termId)) items.push('移除「' + prior.name + '」');
  return items;
}
function adjacent(date: string, step: number) {
  const d = new Date(date.slice(0, 7) + '-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + step);
  const first = d.toISOString().slice(0, 10);
  if (first < '1900-01-01' || first > '9999-12-31') return date;
  return first;
}
export function CalendarSettings(props: Props) {
  const { api, calendar, draft, update, openCountdown, countdownDraft, school = false } = props;
  const query = useClassQuery<Schema<'Countdowns'>>(api, '/countdowns', !school, 60000);
  const events = school ? [] : (countdownDraft?.events ?? query.data?.events ?? []);
  const [selected, select] = useState(api.date);
  const [selectedId, selectTerm] = useState('');
  const [index, setIndex] = useState<number>();
  const [annotating, annotate] = useState<string>();
  const [noteRevision, setNoteRevision] = useState<number>();
  const notes = draft?.notes ?? calendar.notes ?? [];
  const selectedNote = notes.find((n) => n.date === selected)?.text;
  const minimum = school ? '1900-01-01' : api.date;
  const terms = draft?.terms ?? calendar.terms;
  const safeTerms = terms.filter(valid);
  const week = schoolWeek(safeTerms, selected);
  const term = selectedId ? terms.find((t) => t.termId === selectedId) : week?.term;
  const old = calendar.terms.find((t) => t.termId === term?.termId);
  const locked = !api.editable || !!(old && old.firstMonday < minimum);
  const adjustable =
    api.editable && !!term && valid(term) && selected >= minimum && end(term) >= minimum;
  const current = term?.exceptions.findIndex((e) => e.date === selected) ?? -1;
  const editing = index !== undefined ? term?.exceptions[index] : undefined;
  const scheduled = events.filter((e) => e.targetDate === selected);
  const start = selected.slice(0, 7) + '-01';
  const last = start === '9999-12-01' ? '9999-12-31' : addDays(adjacent(start, 1), -1);
  const monday = mondayOf(start);
  const weeks = Math.ceil(((Date.parse(last) - Date.parse(monday)) / 86400000 + 1) / 7);
  const issue =
    validate(terms) ??
    (terms.some((t) =>
      t.exceptions.some(
        (e) =>
          e.date < minimum &&
          !calendar.terms
            .find((r) => r.termId === t.termId)
            ?.exceptions.some((x) => x.date === e.date && summary(x) === summary(e)),
      ),
    )
      ? '过去的日期已封存，请核对调休。'
      : null);
  const diff = [...changes(calendar.terms, terms), ...noteChanges(calendar.notes ?? [], notes)];
  function choose(date: string) {
    select(date);
    selectTerm('');
    setIndex(undefined);
  }
  function focus(row: Term) {
    selectTerm(row.termId);
    setIndex(undefined);
    if (valid(row))
      select(row.firstMonday <= api.date && end(row) >= api.date ? api.date : row.firstMonday);
  }
  function replace(rows: Term[], nextNotes = notes) {
    update({
      calendarRevision: draft?.calendarRevision ?? calendar.calendarRevision,
      terms: rows,
      notes: nextNotes,
    });
  }
  function edit(changes: Partial<Term>) {
    if (!term) return;
    selectTerm(term.termId);
    replace(terms.map((t) => (t === term ? { ...t, ...changes } : t)));
  }
  function addTerm() {
    const prior = sort(safeTerms).at(-1);
    const firstMonday =
      prior && end(prior) >= api.date ? addDays(end(prior), 1) : addDays(mondayOf(api.date), 7);
    const next = {
      termId: crypto.randomUUID(),
      firstMonday,
      weeks: 20,
      name: '新学期',
      exceptions: [],
    };
    replace([...terms, next]);
    focus(next);
  }
  function addRule() {
    if (!term || selected < minimum) return;
    if (current !== -1 && selected >= minimum) {
      setIndex(current);
      return;
    }
    let date = [selected, minimum, term.firstMonday].sort().at(-1)!;
    while (date <= end(term) && term.exceptions.some((e) => e.date === date)) date = addDays(date, 1);
    if (date > end(term)) return;
    const weekend = [0, 6].includes(new Date(date).getUTCDay());
    edit({
      exceptions: [
        ...term.exceptions,
        weekend
          ? {
              type: 'makeup',
              date,
              sourceWeekday: 1,
              sourceParity: schoolWeek(safeTerms, date)?.parity ?? 'odd',
            }
          : { type: 'cancel', date },
      ],
    });
    select(date);
    setIndex(term.exceptions.length);
  }
  function changeRule(next: Exception) {
    if (!term) return;
    edit({ exceptions: term.exceptions.map((e, i) => (i === index ? next : e)) });
    if (next.date && next.date >= '1900-01-01' && next.date <= '9999-12-31') select(next.date);
  }
  return (
    <section className="tt">
      {school ? (
        <p className="note">
          学校校历发布后，各班班主任可预览并确认采用。不会直接修改班级的课表或值日安排。
        </p>
      ) : calendar.schoolCalendar && calendar.schoolPreview ? (
        <SchoolPreview {...props} />
      ) : null}
      <div className="cd-layout">
        <div className="box">
          <div className="cd-head">
            <button
              className="icon-btn"
              aria-label="上个月"
              onClick={() => choose(adjacent(selected, -1))}
            >
              <ChevronLeft size={18} />
            </button>
            <h2>
              {start.slice(0, 4)} 年 {Number(start.slice(5, 7))} 月
            </h2>
            <button
              className="icon-btn"
              aria-label="下个月"
              onClick={() => choose(adjacent(selected, 1))}
            >
              <ChevronRight size={18} />
            </button>
            <button className="compact" onClick={() => choose(api.date)}>
              回到今天
            </button>
            <label className="cal-term-select">
              学期
              <select
                aria-label="学期"
                value={term?.termId ?? ''}
                onChange={(e) => {
                  const row = terms.find((t) => t.termId === e.target.value);
                  if (row) focus(row);
                }}
              >
                <option disabled value="">
                  选择学期
                </option>
                {sort(terms).map((t) => (
                  <option key={t.termId} value={t.termId}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            {api.editable && (
              <button className="compact" disabled={terms.length >= 100} onClick={addTerm}>
                <Plus size={16} />
                添加学期
              </button>
            )}
          </div>
          <div className="cal-grid">
            {['教学周', ...weekdays, '周六', '周日'].map((day) => (
              <span className="cal-heading" key={day}>
                {day}
              </span>
            ))}
            {Array.from({ length: weeks }, (_, w) => {
              const date = addDays(monday, w * 7);
              const school = schoolWeek(safeTerms, date);
              return (
                <div key={w} className="cal-week">
                  <span className="cal-week-num">
                    {school ? (
                      <>
                        <strong>第 {school.number} 周</strong>
                        {school.parity === 'odd' ? '单周' : '双周'}
                      </>
                    ) : (
                      '学期外'
                    )}
                  </span>
                  {Array.from({ length: 7 }, (_, d) => {
                    const key = addDays(date, d);
                    const note = calendarNote(safeTerms, key);
                    const goals = events.filter((ev) => ev.targetDate === key);
                    const annotation = notes.find((n) => n.date === key)?.text;
                    const desc = note || (school && d >= 5 ? '休息' : '');
                    const label = [key, desc, annotation, ...goals.map((e) => e.eventName)]
                      .filter(Boolean)
                      .join(' ');
                    return (
                      <button
                        key={key}
                        disabled={key < '1900-01-01' || key > '9999-12-31'}
                        aria-label={label}
                        aria-pressed={selected === key}
                        aria-current={api.date === key ? 'date' : undefined}
                        title={label}
                        className={
                          'cal-date' + (key.slice(0, 7) !== start.slice(0, 7) ? ' outside' : '')
                        }
                        onClick={() => choose(key)}
                      >
                        <strong>{Number(key.slice(8))}</strong>
                        {desc && (
                          <small className={note === '停课' ? 'cancel' : note ? 'makeup' : ''}>
                            {desc}
                          </small>
                        )}
                        {annotation && <span className="cal-annotation">{annotation}</span>}
                        {!!goals.length && (
                          <span>
                            {goals.length === 1 ? goals[0].eventName : goals.length + ' 项倒计时'}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
          {query.isError && <p role="alert">{errorText(query.error)}</p>}
        </div>
        <aside className="box">
          <h2>{dateLabel(selected)}</h2>
          <p className="note">
            {weekLabel(safeTerms, selected)}
            {calendarNote(safeTerms, selected) && ' · ' + calendarNote(safeTerms, selected)}
          </p>
          {selectedNote && <p className="cal-note">{selectedNote}</p>}
          {api.editable && (
            <button
              className="text-btn cal-goal"
              disabled={!selectedNote && notes.length >= 1000}
              title={!selectedNote && notes.length >= 1000 ? '备注已达 1000 条上限' : undefined}
              onClick={() => {
                setNoteRevision(calendar.calendarRevision);
                annotate(selectedNote ?? '');
              }}
            >
              {selectedNote ? '编辑备注' : '添加备注'}
            </button>
          )}
          {annotating !== undefined && api.editable && (
            <Modal
              title={dateLabel(selected, true) + ' · 校历备注'}
              onClose={() => annotate(undefined)}
            >
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (noteRevision !== calendar.calendarRevision) return;
                  const text = annotating.trim();
                  const next = notes.filter((n) => n.date !== selected);
                  if (text) next.push({ date: selected, text });
                  replace(
                    terms,
                    next.sort((a, b) => a.date.localeCompare(b.date)),
                  );
                  annotate(undefined);
                }}
              >
                <label className="field">
                  日期备注
                  <input
                    type="text"
                    autoFocus
                    maxLength={200}
                    value={annotating}
                    onChange={(e) => annotate(e.target.value)}
                    placeholder="运动会、家长会等"
                  />
                </label>
                <p className="note">只在校历标记，不会更改教学安排、课表或值日。</p>
                <div className="modal-actions">
                  <button type="button" onClick={() => annotate(undefined)}>
                    取消
                  </button>
                  {noteRevision !== calendar.calendarRevision && (
                    <p className="tt-warning">日历已更新，请关闭后重新核对。</p>
                  )}
                  <button
                    className="primary"
                    disabled={
                      noteRevision !== calendar.calendarRevision ||
                      (!selectedNote && !annotating.trim())
                    }
                  >
                    {selectedNote && !annotating.trim() ? '移除备注' : '加入日历草稿'}
                  </button>
                </div>
              </form>
            </Modal>
          )}
          {scheduled.map((event) => (
            <button
              key={event.id}
              className="text-btn cal-goal"
              onClick={() => openCountdown({ id: event.id })}
            >
              <Timer size={17} />
              {event.eventName}
              {countdownDraft ? '（草稿）' : ''}
            </button>
          ))}
          {selected < minimum ? (
            <p className="note">过去的教学安排已封存</p>
          ) : (
            !school &&
            api.editable &&
            events.length < 100 && (
              <button className="text-btn cal-goal" onClick={() => openCountdown({ date: selected })}>
                <Plus size={17} />
                为当天添加倒计时
              </button>
            )
          )}
          {term ? (
            <>
              <div className="cal-settings">
                <label className="field">
                  学期名称
                  <input
                    required
                    maxLength={100}
                    value={term.name}
                    disabled={!api.editable}
                    onChange={(e) => edit({ name: e.target.value })}
                  />
                </label>
                <div className="cal-fields">
                  <label className="field">
                    首周周一
                    <input
                      type="date"
                      min="1900-01-01"
                      max="9999-12-31"
                      disabled={locked}
                      value={term.firstMonday}
                      onChange={(e) => {
                        const firstMonday = e.target.value;
                        edit({ firstMonday });
                        if (firstMonday && firstMonday >= '1900-01-01' && firstMonday <= '9999-12-31')
                          select(firstMonday);
                      }}
                    />
                  </label>
                  <label className="field">
                    教学周数
                    <input
                      type="number"
                      min={1}
                      max={99}
                      disabled={!api.editable}
                      value={term.weeks || ''}
                      onChange={(e) => edit({ weeks: Number(e.target.value) })}
                    />
                  </label>
                </div>
                {valid(term) && (
                  <p className="note">
                    至 {end(term)}
                    {week?.term === term
                      ? ' · 教学周进度 ' +
                        Math.round(teachingProgress(week.number, term.weeks).progress * 100) +
                        '%'
                      : ''}
                  </p>
                )}
                {!locked && (
                  <button
                    className="text-btn compact"
                    onClick={() => {
                      replace(terms.filter((t) => t !== term));
                      choose(api.date);
                    }}
                  >
                    {school ? '移除学期' : '移除未来学期'}
                  </button>
                )}
              </div>
              <div className="cd-head">
                <h3>停课与补课</h3>
                {adjustable && (
                  <button className="compact tt-end" onClick={addRule}>
                    {current >= 0 && selected >= minimum ? '编辑调休' : '添加调休'}
                  </button>
                )}
              </div>
              {editing && api.editable && (
                <div className="cal-edit">
                  <div className="cal-fields">
                    <label className="field">
                      日期
                      <input
                        type="date"
                        min={term.firstMonday > minimum ? term.firstMonday : minimum}
                        max={end(term)}
                        value={editing.date}
                        onChange={(e) => changeRule({ ...editing, date: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      安排
                      <select
                        aria-label="安排"
                        value={editing.type}
                        onChange={(e) =>
                          changeRule(
                            e.target.value === 'cancel'
                              ? { date: editing.date, type: 'cancel' }
                              : {
                                  date: editing.date,
                                  type: 'makeup',
                                  sourceParity: 'odd',
                                  sourceWeekday: 1,
                                },
                          )
                        }
                      >
                        <option value="cancel">停课</option>
                        <option value="makeup">补课</option>
                      </select>
                    </label>
                  </div>
                  {editing.type === 'makeup' && (
                    <div className="cal-fields">
                      <label className="field">
                        来源星期
                        <select
                          aria-label="来源星期"
                          value={editing.sourceWeekday}
                          onChange={(e) =>
                            changeRule({ ...editing, sourceWeekday: Number(e.target.value) })
                          }
                        >
                          {weekdays.map((day, i) => (
                            <option key={day} value={i + 1}>
                              {day}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        来源单双周
                        <select
                          aria-label="来源单双周"
                          value={editing.sourceParity}
                          onChange={(e) =>
                            changeRule({ ...editing, sourceParity: e.target.value as 'odd' | 'even' })
                          }
                        >
                          <option value="odd">单周</option>
                          <option value="even">双周</option>
                        </select>
                      </label>
                    </div>
                  )}
                  <div className="cd-head">
                    <button
                      className="text-btn"
                      onClick={() => {
                        edit({ exceptions: term.exceptions.filter((_, i) => i !== index) });
                        setIndex(undefined);
                      }}
                    >
                      移除调休
                    </button>
                    <button className="compact tt-end" onClick={() => setIndex(undefined)}>
                      完成
                    </button>
                  </div>
                </div>
              )}
              {!term.exceptions.length && (
                <p className="note">选择左侧日期后可查看当天安排。整天调休会同步影响值日和课程表。</p>
              )}
              <div className="cal-list">
                {term.exceptions
                  .map((e, i) => ({ e, i }))
                  .sort((a, b) => a.e.date.localeCompare(b.e.date))
                  .map(({ e, i }) => (
                    <button
                      type="button"
                      className="text-btn"
                      key={i}
                      onClick={() => {
                        if (e.date) select(e.date);
                        setIndex(api.editable && (!e.date || e.date >= minimum) ? i : undefined);
                      }}
                    >
                      {e.date || '日期待填写'} · {summary(e)}
                    </button>
                  ))}
              </div>
            </>
          ) : (
            <p className="note">
              <CalendarDays size={17} /> 当天不在学期内。请选择已有学期
              {api.editable ? '或添加学期' : ''}。
            </p>
          )}
        </aside>
      </div>
      <CalendarSave
        {...props}
        path="/calendar"
        update={() => {
          choose(selected);
          update();
        }}
        school={school}
        draft={
          draft && {
            ...(school
              ? { schoolCalendarRevision: draft.calendarRevision }
              : { calendarRevision: draft.calendarRevision }),
            notes,
            terms: sort(terms).map((t) => ({
              ...t,
              exceptions: [...t.exceptions].sort((a, b) => a.date.localeCompare(b.date)),
            })),
          }
        }
        stale={!!draft && calendar.calendarRevision !== draft.calendarRevision}
        issue={issue ?? (draft && !diff.length ? '日历内容未变化。' : null)}
        changes={
          <>
            <p>
              {school
                ? '班主任确认采用后才会在该班生效。'
                : '停课与补课会同步调整课程表和未封存日期的值日安排。'}
            </p>
            <div className="tt-changes">
              <ul>
                {diff.map((change, i) => (
                  <li key={i}>{change}</li>
                ))}
              </ul>
            </div>
          </>
        }
      />
    </section>
  );
}

type School = Schema<'SchoolCalendar'>;
type Note = Schema<'CalendarNote'>;
function noteChanges(before: Note[], after: Note[]) {
  return [...new Set([...before, ...after].map((n) => n.date))].sort().flatMap((date) => {
    const prev = before.find((n) => n.date === date)?.text;
    const next = after.find((n) => n.date === date)?.text;
    return prev === next ? [] : [date + ' 备注 · ' + (prev ?? '无') + ' → ' + (next ?? '无')];
  });
}
export function SchoolCalendar(props: EditorProps<School>) {
  const { api, refresh, draft, update } = props;
  const query = useClassQuery<School>(api, '/calendar', true, 60000);
  const shared = query.data;
  if (!shared)
    return (
      <div className="box empty">
        {query.isError ? (
          <>
            <p>{errorText(query.error)}</p>
            <button onClick={() => query.refetch()}>重新读取</button>
          </>
        ) : (
          '正在读取学校校历…'
        )}
      </div>
    );
  function adapt(source: School) {
    return {
      terms: source.terms,
      notes: source.notes,
      calendarRevision: source.schoolCalendarRevision,
    };
  }
  return (
    <CalendarSettings
      {...props}
      school
      calendar={adapt(shared)}
      draft={draft && adapt(draft)}
      update={(next) =>
        update(
          next && {
            terms: next.terms,
            notes: next.notes ?? [],
            schoolCalendarRevision: next.calendarRevision,
          },
        )
      }
      refresh={() => Promise.all([query.refetch(), refresh()])}
      openCountdown={() => {}}
    />
  );
}

function SchoolPreview({ api, calendar, draft, refresh, onBusy }: Props) {
  const latest = calendar.schoolCalendar!;
  const [snapshot, review] = useState<Schema<'Calendar'>>();
  const current = snapshot ?? calendar;
  const school = current.schoolCalendar!;
  const preview = current.schoolPreview!;
  const changed =
    current.calendarRevision !== calendar.calendarRevision ||
    school.schoolCalendarRevision !== latest.schoolCalendarRevision;
  const changeset = [
    ...changes(current.terms, preview.terms),
    ...noteChanges(current.notes ?? [], preview.notes),
  ];
  const duplicates = school.notes.filter((n) =>
    current.notes?.some(
      (other) =>
        other.date === n.date &&
        other.text !== n.text &&
        preview.notes.some((next) => next.date === n.date && next.text === other.text),
    ),
  );
  const writer = useClassWrite(api, refresh);
  async function adopt(check?: string) {
    if (!api.editable || writer.isPending || (!check && (draft || changed || preview.conflicts.length)))
      return;
    const body: Schema<'CalendarWrite'> = {
      terms: preview.terms,
      notes: preview.notes,
      calendarRevision: current.calendarRevision,
      adoptSchoolRevision: school.schoolCalendarRevision,
      operationId: crypto.randomUUID(),
    };
    onBusy(true);
    try {
      await writer.mutateAsync(check ?? { path: '/calendar', method: 'PUT', body });
      review(undefined);
    } catch {
      await refresh();
    } finally {
      onBusy(false);
    }
  }
  return (
    <div className="box cd-head">
      <strong>学校校历 · 第 {latest.schoolCalendarRevision} 版</strong>
      <span className="note">
        {calendar.appliedSchoolRevision
          ? '本班曾采用第 ' + calendar.appliedSchoolRevision + ' 版'
          : '本班尚未采用学校版'}
      </span>
      {writer.isSuccess && (
        <span role="status" className="ok">
          已采用学校校历
        </span>
      )}
      <button
        className="compact tt-end"
        onClick={() => {
          writer.reset();
          review(calendar);
        }}
      >
        预览学校校历
      </button>
      {snapshot && (
        <Modal
          title="核对学校校历"
          wide
          onClose={() => {
            if (!writer.isPending) review(undefined);
          }}
        >
          <p>
            第 {school.schoolCalendarRevision} 版 ·
            采用前请核对班级差异。过去的教学安排保留，采用后本班仍可单独调整。
          </p>
          <h3>学校安排</h3>
          <div className="tt-changes">
            {school.terms.map((t) => (
              <p key={t.termId}>
                <b>{t.name}</b> · {t.firstMonday} 至 {end(t)} · {t.weeks} 周
                {t.exceptions.map((e) => (
                  <span key={e.date}>
                    　{e.date} {summary(e)}
                  </span>
                ))}
              </p>
            ))}
            {school.notes.map((n) => (
              <p key={n.date}>
                {n.date} · {n.text}
              </p>
            ))}
          </div>
          <h3>采用后本班的变化</h3>
          <div className="tt-changes">
            {changeset.length ? (
              <ul>
                {changeset.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            ) : (
              <p>本班安排无变化。</p>
            )}
            {duplicates.map((n) => (
              <p key={n.date}>
                {n.date} 学校备注「{n.text}」与班级不同，保留本班「
                {current.notes?.find((other) => other.date === n.date)?.text}」。
              </p>
            ))}
          </div>
          {preview.conflicts.map((conflict, i) => (
            <p key={i} className="tt-warning" role="alert">
              {conflict}
            </p>
          ))}
          {draft && <p className="tt-warning">请先保存或放弃本班日历草稿。</p>}
          {changed && <p className="tt-warning">校历已更新，请关闭后重新核对。</p>}
          <WriteStatus error={writer.error} onCheck={adopt} />
          <div className="modal-actions">
            <button disabled={writer.isPending} onClick={() => review(undefined)}>
              关闭预览
            </button>
            {api.editable && (
              <button
                className="primary"
                disabled={
                  !!draft || changed || !!preview.conflicts.length || writer.isPending || !!writer.error
                }
                onClick={() => adopt()}
              >
                确认采用学校版
              </button>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
