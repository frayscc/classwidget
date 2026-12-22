import { useState } from 'react';
import { dateLabel, errorText, type Schema } from './api';
import { useClassQuery, type ClassApi } from './class-api';
import { snapshotLabel } from './identity';
import { addDays, schoolWeek, type Term } from './schedule';

type History = Schema<'AttendanceHistory'>;
type Props = {
  api: ClassApi;
  terms: Term[];
  roster: Schema<'Roster'>;
  today: string;
  start: string;
  open: (date: string) => void;
};
function details(period: Schema<'AttendancePeriod'>, id: string) {
  if (!period.marked) return '未登记';
  if (!id)
    return period.entries.length
      ? '请假\u00a0' + period.leaveCount + ' · 迟到\u00a0' + period.lateCount
      : '全勤';
  const entry = period.entries.find((item) => item.studentId === id);
  if (!entry) return '—';
  return (entry.status === 'leave' ? '请假' : '迟到') + (entry.note ? ' · ' + entry.note : '');
}

function Rankings({
  students,
  mode,
  choose,
}: {
  students: History['students'];
  mode: 'leaveCount' | 'lateCount';
  choose: (id: string) => void;
}) {
  const list = students
    .filter((s) => s[mode] > 0)
    .sort(
      (a, b) =>
        b[mode] - a[mode] ||
        a.number.localeCompare(b.number, 'en', { numeric: true }) ||
        a.studentId.localeCompare(b.studentId),
    );
  return (
    <section className="box at-ranking">
      <h2>{mode === 'leaveCount' ? '请假榜' : '迟到榜'}</h2>
      {!list.length ? (
        <p className="note">暂无记录</p>
      ) : (
        <ol>
          {list.map((s, index) => (
            <li key={s.studentId}>
              <button className="text-btn" onClick={() => choose(s.studentId)}>
                <span>{index + 1}</span>
                <strong>{snapshotLabel(s)}</strong>
                <b>{s[mode]} 次</b>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
export function AttendanceHistory({ api, terms, roster, today, start, open }: Props) {
  const current = schoolWeek(terms, today)?.term;
  const firstDate = () =>
    [start, current?.firstMonday ?? addDays(today, -89), addDays(today, -365)].sort().at(-1)!;
  const [from, setFrom] = useState(firstDate);
  const [to, setTo] = useState(today);
  const [id, choose] = useState('');
  const [date, pick] = useState(today);
  const valid =
    from.length === 10 &&
    to.length === 10 &&
    from >= start &&
    from <= to &&
    to <= today &&
    to <= addDays(from, 365);
  const query = useClassQuery<History>(
    api,
    '/attendance/history?' + new URLSearchParams({ from, to }),
    valid,
    15000,
  );
  const data = valid ? query.data : undefined;
  const options = new Map(
    roster.students.map((student) => [student.studentId, snapshotLabel(student)]),
  );
  for (const s of data?.students ?? []) options.set(s.studentId, snapshotLabel(s));
  // Retain whole-class counts and historical student identities while filtering the result in memory.
  const days = (data?.days ?? [])
    .filter(
      (day) =>
        !id ||
        [...day.morning.entries, ...day.afternoon.entries].some((entry) => entry.studentId === id),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  const students = data?.students.filter((s) => !id || s.studentId === id) ?? [];
  return (
    <div className="at-history">
      <section className="panel">
        <div className="at-filters">
          <button
            onClick={() => {
              setFrom(firstDate());
              setTo(today);
              choose('');
            }}
          >
            {current ? '本学期' : '近 90 天'}
          </button>
          <label>
            从
            <input
              type="date"
              aria-label="开始日期"
              min={start}
              max={today}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            至
            <input
              type="date"
              aria-label="结束日期"
              min={from || start}
              max={today}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <label>
            学生
            <select aria-label="筛选学生" value={id} onChange={(e) => choose(e.target.value)}>
              <option value="">全部学生</option>
              {id && !options.has(id) && <option value={id}>已选历史学生</option>}
              {[...options].map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {id && (
            <button className="text-btn" onClick={() => choose('')}>
              清除筛选
            </button>
          )}
        </div>
        <p className="note">
          本班自 {start} 起启用平台考勤。同一天同一状态计一次，全天请假计一次。
          {id ? '仅显示该生有请假或迟到的日期。' : ''}
        </p>
      </section>
      {!valid ? (
        <p role="alert" className="error">
          请选择启用日至今天之间的日期，起止日期最多相隔 365 天。
        </p>
      ) : query.error ? (
        <p role="alert" className="error">
          {errorText(query.error)}
          <button onClick={() => query.refetch()}>重新加载</button>
        </p>
      ) : !data ? (
        <p role="status">正在读取历史考勤…</p>
      ) : (
        <div className="at-history-grid">
          <section className="box">
            <div className="at-bar">
              <h2>考勤明细　{days.length} 天</h2>
              <div className="at-filters">
                <input
                  aria-label="查看日期"
                  type="date"
                  value={date}
                  min={start}
                  max={today}
                  onChange={(e) => pick(e.target.value)}
                />
                <button disabled={!date || date < start || date > today} onClick={() => open(date)}>
                  {api.editable ? '查看或补录' : '查看'}
                </button>
              </div>
            </div>
            {!days.length ? (
              <p className="note">该范围内暂无匹配记录。</p>
            ) : (
              <div className="table-scroll at-days">
                <table>
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>上午</th>
                      <th>下午</th>
                    </tr>
                  </thead>
                  <tbody>
                    {days.map((day) => (
                      <tr key={day.date}>
                        <td>
                          <button
                            className="text-btn"
                            aria-label={'查看 ' + day.date}
                            onClick={() => open(day.date)}
                          >
                            {dateLabel(day.date, from.slice(0, 4) !== to.slice(0, 4))}
                          </button>
                        </td>
                        <td>{details(day.morning, id)}</td>
                        <td>{details(day.afternoon, id)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <aside className="stack">
            <Rankings students={students} mode="leaveCount" choose={choose} />
            <Rankings students={students} mode="lateCount" choose={choose} />
          </aside>
        </div>
      )}
    </div>
  );
}
