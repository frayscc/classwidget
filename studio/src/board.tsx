import { useEffect, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  pointerWithin,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ChevronDown,
  CheckSquare,
  Square,
  CircleHelp,
  GripVertical,
  Repeat2,
  RotateCcw,
  Star,
  X,
} from 'lucide-react';
import type { Group, Plan, Schema } from './api';
import { Modal } from './components';

import { missingLeaderLabel, unassigned } from './schedule';
import { snapshotLabel, studentLabels, type StudentMap } from './identity';
type Member = Group['members'][number];

function StudentRow({
  member,
  multi = false,
  student,
  detail,
  matches,
  leader,
  selected,
  editable,
  onPick,
}: {
  member: Member;
  multi?: boolean;
  detail: string;
  matches: boolean | null;
  student?: StudentMap extends Map<string, infer T> ? T : never;
  leader: boolean;
  selected: boolean;
  editable: boolean;
  onPick: () => void;
}) {
  const drag = useDraggable({ id: member.studentId, disabled: !editable || multi });
  const drop = useDroppable({ id: member.studentId, disabled: !editable });
  const contents = (
    <>
      {multi ? (selected ? <CheckSquare size={15} /> : <Square size={15} />) : <GripVertical size={13} className="grip" />}
      <span className="student-no">{student?.number}</span>
      <span className="student-name" title={student?.name}>
        {student?.name ?? member.studentId}
      </span>
      {leader && <Star size={12} className="star" aria-label="固定组长" />}
      <i title={detail}>{detail}</i>
    </>
  );
  const classes =
    'student-row member ' +
    (matches === null ? '' : matches ? 'found ' : 'dim ') +
    (selected ? 'selected sel ' : '') +
    (drop.isOver && !drag.isDragging ? 'over ' : '') +
    (drag.isDragging ? 'dragging' : '');
  return editable ? (
    <button
      ref={(node) => {
        drag.setNodeRef(node);
        drop.setNodeRef(node);
      }}
      {...drag.listeners}
      onClick={onPick}
      type="button"
      className={classes}
      aria-pressed={selected}
      aria-label={student?.number + ' ' + student?.name}
    >
      {contents}
    </button>
  ) : (
    <div className={classes}>{contents}</div>
  );
}

function GroupColumn({
  group,
  students,
  describe,
  duties,
  counts,
  matches,
  editable,
  selected,
  picked,
  onPick,
  onMove,
  onEdit,
}: {
  group: Group;
  describe: ReturnType<typeof studentLabels>;
  duties: Plan['duties'];
  counts: Map<string, number>;
  matches: (id: string) => boolean | null;
  students: StudentMap;
  editable: boolean;
  selected: string | null;
  picked?: Set<string>;
  onPick: (id: string) => void;
  onMove: () => void;
  onEdit: () => void;
}) {
  const drop = useDroppable({ id: 'tail:' + group.groupId, disabled: !editable });
  return (
    <section className="group-column group">
      <header className="group-heading">
        {editable && !picked ? (
          <button className="group-title" onClick={onEdit} aria-label={'设置' + group.name}>
            {group.name}
            <ChevronDown size={13} />
          </button>
        ) : (
          <strong className="group-title">{group.name}</strong>
        )}
        <small>{group.members.length} 人</small>
        {picked && (
          <button className="text-btn batch-target" onClick={onMove}
            disabled={![...picked].some((id) => !group.members.some((m) => m.studentId === id))}
            aria-label={'移至' + group.name + '组末'}>
            分到本组
          </button>
        )}
      </header>
      <div className="captain">
        {!group.members.length
          ? missingLeaderLabel(group.members, group.leadership.policy)
          : group.leadership.policy === 'fixed'
            ? group.leadership.captainId
              ? '固定 · ' + describe(group.leadership.captainId)
              : missingLeaderLabel(group.members, group.leadership.policy)
            : group.leadership.policy === 'rotate'
              ? '组内轮流'
              : '履职次数最少者优先'}
      </div>
      <div className="student-list">
        {group.members.map((member) => (
          <StudentRow
            key={member.studentId}
            member={member}
            student={students.get(member.studentId)}
            detail={
              duties === 'fixed' && !picked ? (member.area ?? '未分配') : (counts.get(member.studentId) ?? 0) + ' 次'
            }
            matches={matches(member.studentId)}
            leader={
              group.leadership.policy === 'fixed' && group.leadership.captainId === member.studentId
            }
            editable={editable}
            multi={!!picked}
            selected={picked ? picked.has(member.studentId) : selected === member.studentId}
            onPick={() => onPick(member.studentId)}
          />
        ))}
      </div>
      {editable && !picked && (
        <button
          ref={drop.setNodeRef}
          className={'tail target ' + (drop.isOver ? 'over' : '')}
          onClick={onMove}
          disabled={!selected}
          aria-label={'移至' + group.name + '组末'}
        >
          <ArrowDownToLine size={14} /> 移至组末
        </button>
      )}
    </section>
  );
}

function findGroup(plan: Plan, id: string) {
  return plan.groups.find((group) => group.members.some((member) => member.studentId === id));
}

function clearDepartedCaptain(group: Group) {
  const { leadership } = group;
  if (
    leadership.policy === 'fixed' &&
    leadership.captainId &&
    !group.members.some((member) => member.studentId === leadership.captainId)
  ) {
    group.leadership = { policy: 'fixed', captainId: null };
  }
}

function transfer(plan: Plan, id: string, groupId: string) {
  const source = findGroup(plan, id);
  const target = plan.groups.find((group) => group.groupId === groupId);
  if ((!target && groupId !== unassigned) || (!source && !target)) return false;
  const position = source?.members.findIndex((member) => member.studentId === id) ?? -1;
  if (source && source === target && position === source.members.length - 1) return false;
  const member = source
    ? source.members.splice(position, 1)[0]
    : { studentId: id, area: plan.unassignedAreas?.find((row) => row.studentId === id)?.area ?? null };
  if (source && source !== target) clearDepartedCaptain(source);
  if (target) {
    target.members.push(member);
    if (plan.unassignedAreas)
      plan.unassignedAreas = plan.unassignedAreas.filter((row) => row.studentId !== id);
  } else if (member.area) {
    (plan.unassignedAreas ??= []).push({ studentId: id, area: member.area });
  }
  return true;
}

export function Board({
  plan,
  currentWeek,
  initialParity,
  focusGroup,
  onFocusHandled,
  counts,
  clearPending,
  onIncrement,
  notice,
  students,
  editable,
  canUndo,
  onChange,
  onUndo,
}: {
  plan: Plan;
  currentWeek: string;
  focusGroup?: string;
  onFocusHandled: () => void;
  initialParity: 'odd' | 'even';
  counts: Schema<'PlanState'>['counts'];
  clearPending: boolean;
  onIncrement: (ids: string[]) => void;
  notice: string;
  students: StudentMap;
  editable: boolean;
  canUndo: boolean;
  onChange: (plan: Plan, message: string) => void;
  onUndo: () => void;
}) {
  const [parity, setParity] = useState(initialParity);
  const [selected, select] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [editing, setEditing] = useState<Group | null>(null);
  useEffect(() => {
    if (!focusGroup || !editable) return;
    const index = plan.groups.findIndex((group) => group.groupId === focusGroup);
    if (index < 0) return;
    if (plan.mode === 'alternating') setParity(index >= 5 ? 'even' : 'odd');
    setEditing(structuredClone(plan.groups[index]));
    onFocusHandled();
  }, [focusGroup, plan, editable, onFocusHandled]);
  const [duty, setDuty] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 7 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
  );
  const describe = studentLabels(students);
  const [search, setSearch] = useState('');
  const query = search.trim().toLocaleLowerCase('zh-CN');
  function matches(id: string) {
    if (!query) return null;
    const student = students.get(id);
    return (
      !!student &&
      (student.number.toLocaleLowerCase('zh-CN').includes(query) || student.name.includes(query))
    );
  }
  const assignedIds = new Set(
    plan.groups.flatMap((group) => group.members.map((member) => member.studentId)),
  );
  const available = [...students.values()].filter((student) => student.active);
  const free = available.filter((student) => !assignedIds.has(student.studentId));
  const hits = query ? available.filter((student) => matches(student.studentId)).length : 0;
  const shown =
    plan.mode === 'alternating'
      ? plan.groups.slice(parity === 'odd' ? 0 : 5, parity === 'odd' ? 5 : 10)
      : plan.groups;
  const countById = new Map(counts.map((row) => [row.studentId, row.count]));

  const sourceGroup = selected && findGroup(plan, selected);
  const index =
    sourceGroup && selected
      ? sourceGroup.members.findIndex((member) => member.studentId === selected)
      : -1;

  function swap(a: string, b: string) {
    if (a === b) return;
    const next = structuredClone(plan);
    const source = findGroup(next, a);
    const target = findGroup(next, b);
    if (!source || !target) {
      const assigned = source ?? target;
      if (!assigned) {
        select(b);
        return;
      }
      const assignedId = source ? a : b;
      const freeId = source ? b : a;
      const position = assigned.members.findIndex((member) => member.studentId === assignedId);
      const member = assigned.members[position];
      const area = next.unassignedAreas?.find((row) => row.studentId === freeId)?.area ?? null;
      next.unassignedAreas = (next.unassignedAreas ?? []).filter((row) => row.studentId !== freeId);
      if (member.area) next.unassignedAreas.push({ studentId: assignedId, area: member.area });
      if (next.duties === 'flexible') delete next.unassignedAreas;
      assigned.members[position] = { studentId: freeId, area };
      clearDepartedCaptain(assigned);
      onChange(next, describe(a) + ' 与 ' + describe(b) + ' 已交换。');
      select(null);
      return;
    }
    const ai = source.members.findIndex((member) => member.studentId === a);
    const bi = target.members.findIndex((member) => member.studentId === b);
    const am = source.members[ai],
      bm = target.members[bi];
    source.members[ai] = { ...am, studentId: b };
    target.members[bi] = { ...bm, studentId: a };
    if (source !== target) {
      clearDepartedCaptain(source);
      clearDepartedCaptain(target);
    }
    onChange(next, describe(a) + ' 与 ' + describe(b) + ' 已交换。');
    select(null);
  }

  const [multi, setMulti] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [bulkTarget, setBulkTarget] = useState('');
  const [bulkMembers, setBulkMembers] = useState<string[]>([]);
  const picked = multi && editable ? new Set(bulkMembers) : undefined;
  const invalid = bulkMembers.some((id) => !students.get(id)?.active);
  const limited = bulkMembers.some((id) => (countById.get(id) ?? 0) >= 9999);
  function cancel() {
    select(null);
    setMulti(false);
    setBulk(false);
    setBulkMembers([]);
  }
  function moveBatch(target: string) {
    if (!editable || !bulkMembers.length || invalid) return;
    const next = structuredClone(plan);
    const count = bulkMembers.filter((id) => findGroup(next, id)?.groupId !== target && transfer(next, id, target)).length;
    if (count) {
      onChange(next, '已将 ' + count + ' 人移至' + (next.groups.find((g) => g.groupId === target)?.name ?? '未分组') + '。');
      cancel();
    }
  }
  function move(id: string, groupId: string) {
    const next = structuredClone(plan);
    const target = next.groups.find((group) => group.groupId === groupId);
    if (transfer(next, id, groupId))
      onChange(next, describe(id) + (target ? ' 已移至' + target.name + '组末。' : ' 已移至未分组。'));
    select(null);
  }

  function reorder(step: number) {
    if (!selected || !sourceGroup) return;
    const next = structuredClone(plan);
    const group = findGroup(next, selected)!;
    const [member] = group.members.splice(index, 1);
    group.members.splice(index + step, 0, member);
    onChange(next, describe(selected) + ' 已' + (step < 0 ? '上移' : '下移') + '一位。');
  }
  function pick(id: string) {
    if (picked) {
      setBulkMembers((prev) => prev.includes(id) ? prev.filter((entry) => entry !== id) : [...prev, id]);
    } else if (!selected || selected === id) select(selected === id ? null : id);
    else swap(selected, id);
  }
  function drop({ active, over }: DragEndEvent) {
    setDragging(null);
    if (!over) return;
    const target = String(over.id);
    if (target.startsWith('tail:')) move(String(active.id), target.slice(5));
    else swap(String(active.id), target);
  }

  return (
    <>
      {plan.mode === 'alternating' && (
        <div className="board-parity">
          <span>{currentWeek}</span>
          <div className="week-options" aria-label="正在编辑的周次">
            <button aria-pressed={parity === 'odd'} onClick={() => setParity('odd')}>
              单周分组
            </button>
            <button aria-pressed={parity === 'even'} onClick={() => setParity('even')}>
              双周分组
            </button>
          </div>
          <small>
            {editable ? '编辑' : '查看'}
            {parity === 'odd' ? '单周（位置 1–5）' : '双周（位置 6–10）'}
            {selected && editable ? ' · 已选学生可跨周交换或移动' : ''}
          </small>
        </div>
      )}
      <div className="board-tools">
        <input
          type="search"
          aria-label="查找学生"
          placeholder="查姓名或学号"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <span className="muted">
          {plan.duties === 'fixed' ? '固定职责' : '灵活职责'}
          {query && ' · 找到 ' + hits + ' 人'}
        </span>
        <div className="board-feedback" role="status">
          {notice}
        </div>
      </div>
      <div
        className="board-toolbar"
        onKeyDown={(e) => {
          if (e.key === 'Escape') cancel();
        }}
      >
        {picked ? (
          <div className="selection">
            <strong role="status">已选 {picked.size} 人</strong>
            <span>点选学生，再点目标组的「分到本组」</span>
            <button className="btn compact" onClick={() => setBulkMembers([])} disabled={!picked.size}>清空选择</button>
            <button
              className="btn primary compact"
              disabled={!picked.size || clearPending || limited || invalid}
              onClick={() => {
                onIncrement(bulkMembers);
                cancel();
              }}
            >
              组长次数 +1
            </button>
            {invalid ? '名单有变，请重新选择' : limited ? '有人已达 9999 次' : clearPending ? '请先保存或撤销清零草稿' : ''}
          </div>
        ) : selected && editable ? (
          <div className="selection">
            <Repeat2 size={17} />
            <strong>{describe(selected)}</strong>
            <span>选择另一人交换，或移至组末</span>
            <button
              className="icon-btn"
              aria-label="上移一位"
              disabled={index <= 0}
              onClick={() => reorder(-1)}
            >
              <ArrowUp size={16} />
            </button>
            <button
              className="icon-btn"
              aria-label="下移一位"
              disabled={!sourceGroup || index >= sourceGroup.members.length - 1}
              onClick={() => reorder(1)}
            >
              <ArrowDown size={16} />
            </button>
            {plan.duties === 'fixed' && (
              <button
                className="btn compact"
                onClick={() =>
                  setDuty(
                    (sourceGroup && sourceGroup.members[index]?.area) ??
                      plan.unassignedAreas?.find((row) => row.studentId === selected)?.area ??
                      '',
                  )
                }
              >
                改职责
              </button>
            )}
            <button className="icon-btn" aria-label="取消选中" onClick={() => select(null)}>
              <X size={16} />
            </button>
          </div>
        ) : (
          <div className="toolbar-hint">
            <CircleHelp size={16} />
            {editable ? '点选两人交换 · 拖到人名交换 · 拖到组末移动' : '当前显示班主任发布的分组'}
          </div>
        )}
        {editable && (
          <button
            className="btn compact"
            aria-pressed={multi}
            onClick={() => {
              if (multi) return cancel();
              setBulkMembers(selected ? [selected] : []);
              select(null);
              setMulti(true);
            }}
          >
            {multi ? '退出多选' : '多选学生'}
          </button>
        )}
        {editable && !multi && (
          <button
            className="text-btn compact"
            onClick={() => {
              setBulkMembers(selected ? [selected] : []);
              setBulkTarget('');
              setBulk(true);
            }}
          >
            批量移动
          </button>
        )}
        {editable && (
          <button
            className="btn text-btn"
            onClick={() => {
              cancel();
              onUndo();
            }}
            disabled={!canUndo}
          >
            <RotateCcw size={16} />
            撤销一步
          </button>
        )}
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={(e) => setDragging(String(e.active.id))}
        onDragCancel={() => setDragging(null)}
        onDragEnd={drop}
      >
        <div
          className="group-board"
          onKeyDown={(e) => {
            if (e.key === 'Escape') cancel();
          }}
        >
          {shown.map((group) => (
            <GroupColumn
              key={group.groupId}
              group={group}
              duties={plan.duties}
              describe={describe}
              counts={countById}
              matches={matches}
              students={students}
              editable={editable}
              selected={selected}
              picked={picked}
              onPick={pick}
              onMove={() => picked ? moveBatch(group.groupId) : selected && move(selected, group.groupId)}
              onEdit={() => setEditing(structuredClone(group))}
            />
          ))}
        </div>
        {(plan.mode !== 'weekly' || free.length > 0 || selected || dragging || picked) && (
          <UnassignedTray
            count={free.length}
            editable={editable}
            canMove={picked ? !!picked.size : editable && !!sourceGroup}
            onMove={() => picked ? moveBatch(unassigned) : selected && move(selected, unassigned)}
          >
            {free.map((student) => (
              <StudentRow
                key={student.studentId}
                student={student}
                member={{ studentId: student.studentId, area: null }}
                leader={false}
                detail={
                  plan.duties === 'fixed' && !picked
                    ? (plan.unassignedAreas?.find((row) => row.studentId === student.studentId)?.area ??
                      '未分配')
                    : (countById.get(student.studentId) ?? 0) + ' 次'
                }
                matches={matches(student.studentId)}
                editable={editable}
                multi={!!picked}
                selected={picked ? picked.has(student.studentId) : student.studentId === selected}
                onPick={() => pick(student.studentId)}
              />
            ))}
          </UnassignedTray>
        )}
        <DragOverlay dropAnimation={null}>
          {dragging && (
            <div className="drag-card">
              <GripVertical size={16} />
              {describe(dragging)}
            </div>
          )}
        </DragOverlay>
      </DndContext>
      {bulk && editable && (
        <Modal title="批量移动学生" wide onClose={() => setBulk(false)}>
          <label className="field">
            移至
            <select value={bulkTarget} onChange={(e) => setBulkTarget(e.target.value)}>
              <option value="">选择目标组</option>
              <option value={unassigned}>未分组</option>
              {plan.groups.map((group) => (
                <option key={group.groupId} value={group.groupId}>
                  {group.name}组末
                </option>
              ))}
            </select>
          </label>
          <input type="search" aria-label="搜索待移动学生" placeholder="查姓名或学号" value={search} onChange={(e) => setSearch(e.target.value)} />
          <span>已选 {bulkMembers.length} 人</span>
          <div className="bulk-roster">
            {available.filter((student) => matches(student.studentId) !== false).map((student) => (
              <label key={student.studentId}>
                <input
                  type="checkbox"
                  checked={bulkMembers.includes(student.studentId)}
                  onChange={(e) =>
                    setBulkMembers((previous) =>
                      e.target.checked
                        ? [...previous, student.studentId]
                        : previous.filter((id) => id !== student.studentId),
                    )
                  }
                />
                {snapshotLabel(student)} · {findGroup(plan, student.studentId)?.name ?? '未分组'}
              </label>
            ))}
          </div>
          <div className="modal-actions">
            <button onClick={() => setBulk(false)}>取消</button>
            <button
              className="btn primary"
              disabled={!bulkTarget || invalid || !bulkMembers.some((id) => (findGroup(plan, id)?.groupId ?? unassigned) !== bulkTarget)}
              onClick={() => moveBatch(bulkTarget)}
            >
              移动到草稿
            </button>
          </div>
        </Modal>
      )}
      {duty !== null && selected && (
        <Modal title={'修改职责 · ' + describe(selected)} onClose={() => setDuty(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const next = structuredClone(plan);
              const member = findGroup(next, selected)?.members[index];
              const area = duty.trim() || null;
              if (member) member.area = area;
              else {
                next.unassignedAreas = (next.unassignedAreas ?? []).filter(
                  (row) => row.studentId !== selected,
                );
                if (area) next.unassignedAreas.push({ studentId: selected, area });
              }
              onChange(next, describe(selected) + ' 的职责已更新。');
              setDuty(null);
            }}
          >
            <label className="field">
              值日职责
              <input value={duty} maxLength={80} onChange={(e) => setDuty(e.target.value)} />
            </label>
            <div className="modal-actions">
              <button className="btn" type="button" onClick={() => setDuty(null)}>
                取消
              </button>
              <button className="btn primary">应用到草稿</button>
            </div>
          </form>
        </Modal>
      )}
      {editing && (
        <Modal title={'设置' + editing.name} onClose={() => setEditing(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onChange(
                {
                  ...plan,
                  groups: plan.groups.map((group) =>
                    group.groupId === editing.groupId ? editing : group,
                  ),
                },
                '组内设置已更新。',
              );
              setEditing(null);
            }}
          >
            <label className="field">
              组名
              <input
                required
                maxLength={24}
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              />
            </label>
            <label className="field">
              组长安排
              <select
                value={
                  editing.leadership.policy === 'fixed'
                    ? (editing.leadership.captainId ?? ':fixed')
                    : editing.leadership.policy
                }
                onChange={(e) => {
                  const value = e.target.value;
                  setEditing({
                    ...editing,
                    leadership:
                      value === 'rotate' || value === 'least'
                        ? { policy: value }
                        : { policy: 'fixed', captainId: value === ':fixed' ? null : value },
                  });
                }}
              >
                {plan.duties === 'fixed' && <option value=":fixed">固定组长 · 待指定</option>}
                {plan.duties === 'fixed' && <option value="rotate">组内轮流</option>}
                <option value="least">优先安排履职次数最少者</option>
                {plan.duties === 'fixed' &&
                  editing.members.map((member) => (
                    <option key={member.studentId} value={member.studentId}>
                      固定 · {describe(member.studentId)}
                    </option>
                  ))}
              </select>
            </label>
            <p className="muted">固定组长离组后，组内仍采用固定组长策略。请在此指定接任者。</p>
            <div className="modal-actions">
              <button className="btn" type="button" onClick={() => setEditing(null)}>
                取消
              </button>
              <button className="btn primary">应用到草稿</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

function UnassignedTray({
  count,
  editable,
  canMove,
  onMove,
  children,
}: {
  count: number;
  editable: boolean;
  canMove: boolean;
  onMove: () => void;
  children: import('react').ReactNode;
}) {
  const drop = useDroppable({ id: 'tail:' + unassigned, disabled: !editable });
  return (
    <section className="box unassigned" aria-label="未分组学生">
      <header>
        <strong>未分组 · {count} 人</strong>
        {editable && (
          <button
            className={'target ' + (drop.isOver ? 'over' : '')}
            ref={drop.setNodeRef}
            disabled={!canMove}
            onClick={onMove}
          >
            移至未分组
          </button>
        )}
      </header>
      {!!count && <div className="unassigned-list">{children}</div>}
    </section>
  );
}
