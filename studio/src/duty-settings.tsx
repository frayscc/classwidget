import { useState } from 'react';
import type { Plan, Schema } from './api';
import { Modal } from './components';
import { snapshotLabel, type StudentMap } from './identity';

export function DutyMode({
  plan,
  previous,
  onClose,
  onApply,
}: {
  plan: Plan;
  previous?: Plan;
  onClose: () => void;
  onApply: (plan: Plan) => void;
}) {
  const [fixed, setFixed] = useState(plan.duties === 'fixed');
  function apply() {
    const next = structuredClone(plan);
    next.duties = fixed ? 'fixed' : 'flexible';
    if (!fixed) delete next.unassignedAreas;
    else if (previous?.unassignedAreas) {
      const assigned = new Set(
        next.groups.flatMap((group) => group.members.map((member) => member.studentId)),
      );
      next.unassignedAreas = previous.unassignedAreas.filter((row) => !assigned.has(row.studentId));
    }
    const areas = new Map(
      previous?.groups.flatMap((group) =>
        group.members.map((member) => [member.studentId, member.area] as const),
      ),
    );
    for (const group of next.groups) {
      const policy = previous?.groups.find((row) => row.groupId === group.groupId)?.leadership;
      group.leadership = !fixed
        ? { policy: 'least' }
        : policy?.policy === 'fixed' &&
            !group.members.some((member) => member.studentId === policy.captainId)
          ? { policy: 'fixed', captainId: null }
          : (policy ?? { policy: 'fixed', captainId: null });
      for (const member of group.members)
        member.area = fixed ? (areas.get(member.studentId) ?? null) : null;
    }
    onApply(next);
  }
  return (
    <Modal title="职责方式" onClose={onClose}>
      <label className="field">
        班级职责
        <select
          value={fixed ? 'fixed' : 'flexible'}
          onChange={(e) => setFixed(e.target.value === 'fixed')}
        >
          <option value="fixed">固定职责 · 按人设置区域</option>
          <option value="flexible">灵活职责 · 由组长现场分配</option>
        </select>
      </label>
      <p>
        {fixed
          ? '可在分组排班为学生设置职责，并为每组选择固定组长、轮流或次数最少者。'
          : '灵活职责按履职次数最少者选组长。原固定职责与各组单独策略在保存后会从当前排班清除，历史履职快照保留。'}
      </p>
      <div className="modal-actions">
        <button autoFocus onClick={onClose}>
          取消
        </button>
        <button className="btn primary" disabled={fixed === (plan.duties === 'fixed')} onClick={apply}>
          应用到草稿
        </button>
      </div>
    </Modal>
  );
}

export function Counts({
  plan,
  students,
  current,
  onClose,
  onApply,
}: {
  plan: Schema<'PlanState'>;
  students: StudentMap;
  current?: Schema<'CountAdjust'>;
  onClose: () => void;
  onApply: (adjustment: Schema<'CountAdjust'> | undefined) => void;
}) {
  const base = new Map(plan.counts.map((row) => [row.studentId, row.count]));
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      current?.type === 'set' ? current.entries.map((row) => [row.studentId, String(row.next)]) : [],
    ),
  );
  const [clear, setClear] = useState(current?.type === 'clear');
  const [confirm, setConfirm] = useState(false);
  const [query, setQuery] = useState('');
  const rows = [...students.values()].filter((row) => row.active);
  const count = (id: string) => base.get(id) ?? 0;
  function apply() {
    const counterRevision = current?.counterRevision ?? plan.revisions.counterRevision;
    const entries = rows
      .filter(
        (row) =>
          values[row.studentId] !== undefined && Number(values[row.studentId]) !== count(row.studentId),
      )
      .map((row) => ({
        studentId: row.studentId,
        previous: count(row.studentId),
        next: Number(values[row.studentId]),
      }));
    onApply(
      clear
        ? { type: 'clear', counterRevision }
        : entries.length
          ? { type: 'set', counterRevision, entries }
          : undefined,
    );
  }
  return (
    <Modal title="调整本轮组长次数" wide onClose={onClose}>
      <p className="muted">
        当前学期计次周期 {plan.counterPeriod.periodId}。调整影响本轮计次和相关选人，历史明细保留。
      </p>
      {!clear && (
        <>
          <input
            type="search"
            aria-label="查找调整次数的学生"
            placeholder="查姓名或学号"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="table-scroll roster-table">
            <table>
              <thead>
                <tr>
                  <th>学生</th>
                  <th>服务端次数</th>
                  <th>草稿次数</th>
                </tr>
              </thead>
              <tbody>
                {rows
                  .filter((row) => row.name.includes(query) || row.number.includes(query))
                  .map((row) => (
                    <tr key={row.studentId}>
                      <td>{snapshotLabel(row)}</td>
                      <td>{count(row.studentId)}</td>
                      <td>
                        <input
                          aria-label={snapshotLabel(row) + ' 次数'}
                          type="number"
                          min={0}
                          max={9999}
                          step={1}
                          value={values[row.studentId] ?? count(row.studentId)}
                          onChange={(e) => setValues({ ...values, [row.studentId]: e.target.value })}
                        />
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {clear ? (
        <p className="inline-note">
          保存排班后开启新计次周期，所有学生本轮次数归零。既往明细和组内轮流顺序保留。
        </p>
      ) : confirm ? (
        <div className="inline-note">
          确定将全班次数清零？{' '}
          <button
            onClick={() => {
              setClear(true);
              setConfirm(false);
            }}
          >
            加入清零草稿
          </button>
          <button onClick={() => setConfirm(false)}>取消清零</button>
        </div>
      ) : (
        <button className="text-btn" onClick={() => setConfirm(true)}>
          清零全部次数
        </button>
      )}
      {clear && (
        <button className="text-btn" onClick={() => setClear(false)}>
          改为逐人调整
        </button>
      )}
      <div className="modal-actions">
        <button onClick={onClose}>取消</button>
        <button
          className="btn primary"
          disabled={!clear && Object.values(values).some((value) => !/^(0|[1-9][0-9]{0,3})$/.test(value))}
          onClick={apply}
        >
          应用到草稿
        </button>
      </div>
    </Modal>
  );
}
