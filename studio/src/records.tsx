import { useState } from 'react';
import {
  dateLabel,
  errorText,
  historicalCorrections,
  mockMode,
  type Day,
  type Plan,
  type Schema,
} from './api';
import { useClassQuery, type ClassApi, type Reload } from './class-api';
import { DutyActionModal, type DutyDialog } from './duty-actions';
import { snapshotLabel, type StudentMap } from './identity';

export const recordTypes = {
  confirm: '履职',
  skip: '逃值日',
  undoService: '撤销履职',
  undoSkip: '撤销逃值日',
  nominate: '指定带队人',
  override: '调整值日组',
};

export function dutyRecordLabel(row: Schema<'Record'>) {
  if (row.type === 'confirm') {
    if (row.fact.penalty) return '罚值履职 · 不计次';
    if (row.fact.substitute) return '代班';
  }
  if (row.type === 'override' && row.day.penalty) return '安排罚值';
  return recordTypes[row.type];
}

export function Records({
  api,
  today,
  plan,
  terms,
  students,
  refresh,
}: {
  api: ClassApi;
  today: Day;
  plan: Plan | null;
  terms: Schema<'Term'>[];
  students: StudentMap;
  refresh: Reload;
}) {
  const [term, setTerm] = useState(today.termId ?? terms[0]?.termId ?? '');
  const [filter, setFilter] = useState({ from: '', to: '', type: '', group: '', student: '' });
  const [view, setView] = useState<'groups' | 'records'>('groups');
  const [cursors, setCursors] = useState<string[]>([]);
  const [dialog, setDialog] = useState<DutyDialog | null>(null);
  const [feedback, setFeedback] = useState('');
  const params = new URLSearchParams({ termId: term });
  if (filter.from) params.set('from', filter.from);
  if (filter.to) params.set('to', filter.to);
  const valid = !!term && (!filter.from || !filter.to || filter.from <= filter.to);
  const summary = useClassQuery<Schema<'Summary'>>(api, '/duty/summary?' + params, valid);
  if (filter.type) params.set('type', filter.type);
  if (filter.student) params.set('studentId', filter.student);
  if (filter.group === ':unassigned') params.set('ungrouped', 'true');
  else if (filter.group) params.set('groupId', filter.group);
  if (cursors.length) params.set('cursor', cursors.at(-1)!);
  params.set('limit', '20');
  const records = useClassQuery<Schema<'Records'>>(
    api,
    '/duty/records?' + params,
    valid && view === 'records',
  );
  const dates = terms.find((item) => item.termId === term);
  const studentsForFilter = [...students.values()];

  function set(key: keyof typeof filter, value: string) {
    setFilter((previous) => ({ ...previous, [key]: value }));
    setCursors([]);
  }
  return (
    <section className="box management records-page">
      <div className="management-tools">
        <button aria-pressed={view === 'groups'} onClick={() => setView('groups')}>
          分组对比
        </button>
        <button aria-pressed={view === 'records'} onClick={() => setView('records')}>
          记录明细
        </button>
        <label>
          学期
          <select
            value={term}
            onChange={(e) => {
              setTerm(e.target.value);
              setFilter({ from: '', to: '', type: '', group: '', student: '' });
              setCursors([]);
            }}
          >
            {!terms.length && <option value="">暂无学期</option>}
            {terms.map((item) => (
              <option key={item.termId} value={item.termId}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          起始日期
          <input type="date" value={filter.from} onChange={(e) => set('from', e.target.value)} />
        </label>
        <label>
          截止日期
          <input type="date" value={filter.to} onChange={(e) => set('to', e.target.value)} />
        </label>
      </div>
      {view === 'records' && (
        <div className="management-tools">
          <label>
            分组
            <select value={filter.group} onChange={(e) => set('group', e.target.value)}>
              <option value="">全部分组</option>
              <option value=":unassigned">未分组</option>
              {summary.data?.groups
                .filter((row) => row.group)
                .map((row) => (
                  <option key={row.group!.groupId} value={row.group!.groupId}>
                    {row.group!.name}
                  </option>
                ))}
            </select>
          </label>
          <label>
            学生
            <select value={filter.student} onChange={(e) => set('student', e.target.value)}>
              <option value="">全部学生</option>
              {studentsForFilter.map((row) => (
                <option key={row.studentId} value={row.studentId}>
                  {snapshotLabel(row)}
                </option>
              ))}
            </select>
          </label>
          <label>
            记录类型
            <select value={filter.type} onChange={(e) => set('type', e.target.value)}>
              <option value="">全部类型</option>
              {Object.entries(recordTypes).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <button
            className="text-btn"
            onClick={() => {
              setFilter({ from: '', to: '', type: '', group: '', student: '' });
              setCursors([]);
            }}
          >
            清除筛选
          </button>
        </div>
      )}
      {api.editable && historicalCorrections && dates && (
        <form
          className="management-tools"
          onSubmit={(e) => {
            e.preventDefault();
            const chosen = String(new FormData(e.currentTarget).get('day'));
            if (chosen && chosen < api.date) setDialog({ kind: 'history', date: chosen });
          }}
        >
          <label>
            补录日期
            <input
              type="date"
              name="day"
              required
              min={dates.firstMonday}
              max={new Date(Date.parse(api.date) - 86400000).toISOString().slice(0, 10)}
            />
          </label>
          <button>开始历史补录</button>
          {mockMode && <small>历史更正使用 Mock 封存数据，设备历史展示待联调。</small>}
        </form>
      )}
      {!valid && (
        <p className="muted">{term ? '截止日期须在起始日期之后。' : '当前班级暂无可查询学期。'}</p>
      )}
      {(summary.isError || records.isError) && (
        <p className="error" role="alert">
          {errorText(view === 'groups' ? summary.error : records.error)}
        </p>
      )}
      {view === 'groups' && summary.data && (
        <>
          <p className="muted">
            代班计入履职。罚值计入已排天数，不累计组长履职次数。{summary.data.historyFrom && '联网明细起始日 ' + summary.data.historyFrom}
          </p>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  {['分组', '已排天数', '履职', '其中代班', '逃值日'].map((column) => (
                    <th key={column}>{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {summary.data.groups.map((row) => (
                  <tr key={row.group?.groupId ?? ':unassigned'}>
                    <th scope="row">
                      <button
                        className="text-btn"
                        onClick={() => {
                          set('group', row.group?.groupId ?? ':unassigned');
                          setView('records');
                        }}
                      >
                        {row.group?.name ?? '未分组'}
                      </button>
                    </th>
                    <td>{row.scheduledDays}</td>
                    <td>{row.services}</td>
                    <td>{row.substitutes}</td>
                    <td>{row.skips}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {view === 'records' && records.data && (
        <>
          {!records.data.items.length && <p className="note">没有符合条件的记录。</p>}
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  {['校内日期', '类型', '当时分组与人员', '审计', '操作'].map((column) => (
                    <th key={column}>{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {records.data.items.map((row) => {
                  const fact = row.type === 'confirm' || row.type === 'skip' ? row : null;
                  return (
                    <tr key={row.eventId}>
                      <td>{dateLabel(row.date)}</td>
                      <td>
                        {dutyRecordLabel(row)}
                      </td>
                      <td>
                        {row.type === 'confirm'
                          ? row.fact.group.name +
                            ' · ' +
                            snapshotLabel(row.fact.actual) +
                            (row.fact.substitute
                              ? '（计划 ' + snapshotLabel(row.fact.planned) + '）'
                              : '')
                          : row.type === 'skip'
                            ? (row.fact.studentGroup?.name ?? '未分组') +
                              ' · ' +
                              snapshotLabel(row.fact.student)
                            : 'day' in row
                              ? (row.day.group?.name ?? '当天休息')
                              : '原记录 ' + ('reverses' in row ? row.reverses : '')}
                      </td>
                      <td>
                        {row.type === 'confirm' && row.fact.penalty && (
                          <p>原值日日期 {row.fact.penalty.sourceDate}</p>
                        )}
                        {'day' in row && row.day.penalty && (
                          <p>原值日日期 {row.day.penalty.sourceDate}</p>
                        )}
                        {'correction' in row && row.correction && <p>{row.correction.reason}</p>}
                        {fact?.reversedBy && <span className="label">已撤销</span>}
                        <small>
                          {row.actor.kind === 'device'
                            ? row.actor.deviceName
                            : row.actor.kind === 'system' ? '18:00 自动确认' : '教师 ' + row.actor.teacherId}
                        </small>
                        <br />
                        <small>{new Date(row.occurredAt).toLocaleString('zh-CN')}</small>
                      </td>
                      <td>
                        {api.editable &&
                          fact &&
                          (!fact.reversedBy &&
                          (row.date === api.date || (historicalCorrections && row.date < api.date)) ? (
                            <button
                              className="text-btn"
                              onClick={() => setDialog({ kind: 'undo', record: fact })}
                            >
                              {row.date === api.date ? '撤销' : '更正撤销'}
                            </button>
                          ) : (
                            fact.reversedBy &&
                            historicalCorrections &&
                            row.date < api.date && (
                              <button
                                className="text-btn"
                                onClick={() =>
                                  setDialog({ kind: 'history', date: row.date, replaces: fact })
                                }
                              >
                                关联补录
                              </button>
                            )
                          ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="management-tools">
            <button disabled={!cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}>
              上一页
            </button>
            <button
              disabled={!records.data.nextCursor}
              onClick={() => setCursors([...cursors, records.data!.nextCursor!])}
            >
              下一页
            </button>
          </div>
        </>
      )}
      {valid && (view === 'groups' ? summary.isPending : records.isPending) && (
        <p role="status">正在读取记录…</p>
      )}
      <p role="status">{feedback}</p>
      {dialog && api.editable && (
        <DutyActionModal
          api={api}
          action={dialog}
          today={today}
          plan={plan}
          students={students}
          refresh={refresh}
          onClose={() => setDialog(null)}
          onDone={setFeedback}
        />
      )}
    </section>
  );
}
