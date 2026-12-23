import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarDays, Repeat2 } from 'lucide-react';
import { dateLabel, errorText, request, type Day, type Plan, type Schema } from './api';
import { Modal } from './components';
import { studentLabels, type StudentMap } from './identity';
import {
  addDays,
  calendarNote,
  impactText,
  modeNames,
  missingLeaderLabel,
  mondayOf,
  previewPlan,
  resizePlan,
  unassigned,
  weekdays,
  weekLabel,
  type Impact,
  type Mode,
  type ScheduleSource,
  type Term,
} from './schedule';

export function ImpactList({ issues, published }: { issues: Impact[]; published?: Plan | null }) {
  if (!issues.length) return null;
  return (
    <ul className="impact-list">
      {issues.map((issue) => (
        <li key={issue.path}>{impactText(issue, published)}</li>
      ))}
    </ul>
  );
}

export function ModeDialog({
  plan,
  published,
  date,
  source,
  students,
  onApply,
  onClose,
}: {
  plan: Plan;
  published: Plan | null;
  date: string;
  source: ScheduleSource;
  students: StudentMap;
  onApply: (plan: Plan) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<Mode>(plan.mode);
  const [quantity, setQuantity] = useState(String(plan.groups.length));
  const [start, setStart] = useState(plan.rotation?.startDate ?? date);
  const [prefix] = useState(() => 'g-' + crypto.randomUUID());
  const [destinations, setDestinations] = useState<Record<string, string>>({});
  const describe = studentLabels(students);
  const count = mode === 'weekly' ? 5 : mode === 'alternating' ? 10 : Number(quantity);
  const valid =
    Number.isInteger(count) && count >= 1 && count <= 100 && (mode !== 'continuous' || !!start);
  const dropped = valid ? plan.groups.slice(count) : [];
  const choicesComplete = dropped.every(
    (group) => !group.members.length || !!destinations[group.groupId],
  );
  const candidate = valid ? resizePlan(plan, mode, count, start, prefix, destinations) : null;
  if (candidate?.rotation) candidate.rotation = { ...candidate.rotation, startDate: start };
  const changed = !!candidate && JSON.stringify(candidate) !== JSON.stringify(plan);
  const preview = useQuery({
    queryKey: ['mode-impact', source, date, candidate],
    enabled: !!candidate && choicesComplete && changed,
    queryFn: () => previewPlan(source, candidate!, date),
  });

  return (
    <Modal title="更改排班方式" wide onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (candidate && changed && choicesComplete && preview.isSuccess) onApply(candidate);
        }}
      >
        <label className="field">
          排班方式
          <select
            aria-label="排班方式"
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as Mode);
              setDestinations({});
            }}
          >
            {(Object.keys(modeNames) as Mode[]).map((item) => (
              <option key={item} value={item}>
                {modeNames[item]}
              </option>
            ))}
          </select>
        </label>
        {mode === 'continuous' ? (
          <div className="rotation-fields">
            <label className="field">
              小组数量
              <input
                type="number"
                min="1"
                max="100"
                step="1"
                required
                value={quantity}
                onChange={(event) => {
                  setQuantity(event.target.value);
                  setDestinations({});
                }}
              />
            </label>
            <label className="field">
              起始上课日
              <input type="date" required value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
          </div>
        ) : (
          <p>
            {mode === 'weekly'
              ? '每周按周一至周五固定安排，共 5 组。'
              : '单周用前 5 组，双周用后 5 组，共 10 组。'}
          </p>
        )}
        {valid && count > plan.groups.length && (
          <p className="inline-note">
            保留原有 {plan.groups.length} 个组及成员，新增 {count - plan.groups.length}{' '}
            个空组。请在分组排班分配成员。
          </p>
        )}
        {!!dropped.length && (
          <section className="conversion-review" aria-label="受影响的小组">
            <h3>确认退出排班的组及成员去向</h3>
            {dropped.map((group) => (
              <div className="item conversion-group" key={group.groupId}>
                <div>
                  <b>
                    {group.name} · {group.members.length} 人
                  </b>
                  <small>
                    {group.members.map((member) => describe(member.studentId)).join('、') || '空组'}
                  </small>
                </div>
                {!!group.members.length && (
                  <select
                    required
                    aria-label={group.name + '的成员去向'}
                    value={destinations[group.groupId] ?? ''}
                    onChange={(e) =>
                      setDestinations({ ...destinations, [group.groupId]: e.target.value })
                    }
                  >
                    <option value="">请选择去向</option>
                    {plan.groups.slice(0, count).map((target) => (
                      <option key={target.groupId} value={target.groupId}>
                        并入{target.name}
                      </option>
                    ))}
                    <option value={unassigned}>移至未分组</option>
                  </select>
                )}
              </div>
            ))}
          </section>
        )}
        {changed && choicesComplete && preview.isPending && <p role="status">正在核对校历与临时安排…</p>}
        {changed && choicesComplete && preview.isError && (
          <p className="error" role="alert">
            {errorText(preview.error)}
          </p>
        )}
        {changed && choicesComplete && preview.data && (
          <ImpactList
            issues={preview.data.issues.filter((issue) => issue.code !== 'GROUP_REMOVED')}
            published={published}
          />
        )}
        <p>转换先写入草稿。正式保存后才更新排班，已有履职记录继续保留原组和人员快照。</p>
        <div className="modal-actions">
          <button className="btn" type="button" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={!changed || !choicesComplete || !preview.isSuccess}>
            应用到草稿
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function Rules({
  plan,
  published,
  terms,
  date,
  source,
  students,
  draft,
  editable,
  onChange,
  onMode,
  onGroups,
}: {
  plan: Plan;
  published: Plan | null;
  terms: Term[];
  date: string;
  source: ScheduleSource;
  students: StudentMap;
  draft: boolean;
  editable: boolean;
  onChange: (plan: Plan, feedback: string) => void;
  onMode: () => void;
  onGroups: () => void;
}) {
  const describe = studentLabels(students);
  const monday = mondayOf(date);
  const weeks = [monday, addDays(monday, 7), addDays(monday, 14)];
  const [selectedWeek, setWeek] = useState(0);
  const showFrom = weeks[selectedWeek];
  const showTo = addDays(showFrom, 6);
  const preview = useQuery({
    queryKey: ['rule-preview', source, date, selectedWeek, draft ? plan : null],
    queryFn: async () => {
      if (!draft)
        return request<Schema<'Days'>>(
          source.scenario,
          source.basePath + '/duty/days?from=' + showFrom + '&to=' + showTo,
        );
      const future = await previewPlan(source, plan, showFrom < date ? date : showFrom);
      if (showFrom >= date) return { ...future, days: future.days.filter((day) => day.date <= showTo) };
      const history = await request<Schema<'Days'>>(
        source.scenario,
        source.basePath + '/duty/days?from=' + showFrom + '&to=' + addDays(date, -1),
      );
      return { ...future, days: [...history.days, ...future.days.filter((day) => day.date <= showTo)] };
    },
  });
  function reorder(index: number, groupId: string) {
    const target = plan.groups.findIndex((group) => group.groupId === groupId);
    if (target === -1 || target === index) return;
    const groups = [...plan.groups];
    [groups[index], groups[target]] = [groups[target], groups[index]];
    onChange({ ...plan, groups }, '已调整小组排班顺序。');
  }
  const stateText: Record<Day['state'], string> = {
    rest: '休息日',
    scheduled: '已安排',
    unpublished: '尚未发布',
    outsideTerm: '学期外',
    beforeAnchor: '轮换尚未开始',
  };

  return (
    <div className="rules-layout">
      <section className="box rules-settings">
        <div className="section-heading">
          <h2>哪一组值日？</h2>
          {editable && (
            <button className="btn compact" onClick={onMode}>
              更改排班方式
            </button>
          )}
        </div>
        <div className="mode-current">
          <span className="label">
            {plan.mode === 'continuous' ? <Repeat2 size={16} /> : <CalendarDays size={16} />}
            {modeNames[plan.mode]}
          </span>
          <span>{plan.groups.length} 组</span>
        </div>
        {plan.rotation ? (
          <>
            <p className="muted">
              从起始上课日依次轮换，补课日只推进一次，停课和普通周末跳过。新学期从第一组开始。
            </p>
            <div className="rotation-fields">
              <label className="field">
                起始上课日
                <input
                  type="date"
                  value={plan.rotation.startDate}
                  disabled={!editable}
                  onChange={(e) => {
                    if (e.target.value)
                      onChange(
                        { ...plan, rotation: { ...plan.rotation!, startDate: e.target.value } },
                        '已调整轮换起始日期。',
                      );
                  }}
                />
              </label>
              <label className="field">
                起始组
                <select
                  aria-label="起始组"
                  value={plan.rotation.startGroupId}
                  disabled={!editable}
                  onChange={(e) =>
                    onChange(
                      { ...plan, rotation: { ...plan.rotation!, startGroupId: e.target.value } },
                      '已调整轮换起始组。',
                    )
                  }
                >
                  {plan.groups.map((group) => (
                    <option key={group.groupId} value={group.groupId}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <h3>轮换顺序</h3>
            <div className="rotation-sequence">
              {plan.groups.map((group, index) => (
                <label key={index}>
                  <small>{index + 1}</small>
                  <select
                    aria-label={'轮换位置 ' + (index + 1)}
                    disabled={!editable}
                    value={group.groupId}
                    onChange={(e) => reorder(index, e.target.value)}
                  >
                    {plan.groups.map((item) => (
                      <option key={item.groupId} value={item.groupId}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </>
        ) : (
          <div className="weekday-table">
            <span />
            <>
              {weekdays.map((day) => (
                <b key={day}>{day}</b>
              ))}
            </>
            {(plan.mode === 'alternating' ? ['单周', '双周'] : ['每周']).map((parity, row) => (
              <div className="weekday-row" key={parity}>
                <b>{parity}</b>
                {weekdays.map((day, i) => {
                  const index = row * 5 + i;
                  return (
                    <select
                      key={day}
                      aria-label={parity + day}
                      disabled={!editable}
                      value={plan.groups[index]?.groupId}
                      onChange={(e) => reorder(index, e.target.value)}
                    >
                      {plan.groups.map((group) => (
                        <option key={group.groupId} value={group.groupId}>
                          {group.name}
                        </option>
                      ))}
                    </select>
                  );
                })}
              </div>
            ))}
            <p className="muted">
              选择其他组会交换两个位置。周末默认休息，补课按校历指定的来源星期和单双周安排。
            </p>
          </div>
        )}
        <div className="rules-note">
          <span>组长安排在分组内设置。</span>
          <button className="text-btn" onClick={onGroups}>
            编辑分组 <ArrowRight size={14} />
          </button>
        </div>
      </section>
      <section className="box rules-preview">
        <div className="section-heading">
          <h2>排班预览</h2>
          <span>{draft ? '草稿 · 未生效' : '已发布'}</span>
        </div>
        <div className="week-options" aria-label="预览教学周">
          {weeks.map((week, index) => (
            <button key={week} aria-pressed={selectedWeek === index} onClick={() => setWeek(index)}>
              {weekLabel(terms, week)}
              {index === 0 ? '（本周）' : ''}
            </button>
          ))}
        </div>
        {preview.isPending && <p role="status">正在读取校历排班…</p>}
        {preview.isError && (
          <p className="error" role="alert">
            {errorText(preview.error)}
          </p>
        )}
        {preview.data?.days.map((day) => (
          <div
            className={'item rule-day ' + (day.date === date ? 'today' : '')}
            key={day.date}
            data-date={day.date}
          >
            <time dateTime={day.date}>{dateLabel(day.date)}</time>
            <b>{day.group?.name ?? stateText[day.state]}</b>
            <small>
              {day.penalty ? '罚值 · 不计次' : calendarNote(terms, day.date) ||
                (day.source === 'override'
                  ? '临时安排'
                  : day.plannedStudentId
                    ? describe(day.plannedStudentId)
                    : day.group
                      ? missingLeaderLabel(day.members, day.leadership)
                      : '')}
              {(calendarNote(terms, day.date) || day.source === 'override') &&
                day.group &&
                !day.plannedStudentId && (
                  <span> · {missingLeaderLabel(day.members, day.leadership)}</span>
                )}
            </small>
          </div>
        ))}
        {draft && selectedWeek === 0 && (
          <p className="muted">今天以前显示已发布记录，从今天起预览草稿。</p>
        )}
        {preview.data && <ImpactList issues={preview.data.issues} published={published} />}
      </section>
    </div>
  );
}
