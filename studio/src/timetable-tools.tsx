import { useState } from 'react';
import type { ScheduleData } from '../../src/schedule/types';
import { Modal } from './components';
import { weekdays, type Term } from './schedule';
import {
  parities,
  parityName,
  countLessons,
  importSchedule,
  type TimetableState,
} from './timetable-data';

export function Summary({ data }: { data: ScheduleData }) {
  return (
    <span>
      单周 {countLessons(data, 'odd')} 节 · 双周 {countLessons(data, 'even')} 节 · 临时调课{' '}
      {data.exceptions.length} 天
    </span>
  );
}
function collectChanges(data: ScheduleData | null) {
  const items = new Map<string, string>();
  if (!data) return items;
  for (const p of parities)
    for (const [i, day] of weekdays.entries()) {
      for (const lesson of data[p][i + 1]) {
        items.set(
          parityName[p] + ' ' + day + ' 第 ' + lesson.id + ' 节',
          lesson.subject +
            ' ' +
            lesson.start +
            '–' +
            lesson.end +
            (lesson.note ? ' · 备注「' + lesson.note + '」' : ''),
        );
      }
    }
  for (const rule of data.exceptions)
    for (const change of rule.patches ?? []) {
      const value = change.remove
        ? '停课'
        : [
            change.subject,
            change.start && '上课 ' + change.start,
            change.end && '下课 ' + change.end,
            change.note !== undefined && (change.note ? '备注「' + change.note + '」' : '清空备注'),
          ]
            .filter(Boolean)
            .join(' · ');
      items.set(rule.date + ' 临时调课 第 ' + change.id + ' 节', value || '沿用原课');
    }
  return items;
}
export function Changes({ before, after }: { before: ScheduleData | null; after: ScheduleData }) {
  const prior = collectChanges(before),
    next = collectChanges(after);
  const changed = [...new Set([...next.keys(), ...prior.keys()])]
    .filter((k) => prior.get(k) !== next.get(k))
    .map((k) => {
      const fallback = k.includes('临时调课') ? '无调整' : '无课';
      return (
        <li key={k}>
          <strong>{k}</strong>　{prior.get(k) ?? fallback} → {next.get(k) ?? fallback}
        </li>
      );
    });
  return (
    <div className="tt-changes">
      {changed.length ? (
        <>
          <ul>{changed.slice(0, 4)}</ul>
          {changed.length > 4 && (
            <details>
              <summary>另有 {changed.length - 4} 项变化</summary>
              <ul>{changed.slice(4)}</ul>
            </details>
          )}
        </>
      ) : (
        <p>课程内容未变化。</p>
      )}
    </div>
  );
}

export function Transfer({
  terms,
  data,
  dirty,
  onClose,
  apply,
}: {
  terms: Term[];
  data: ScheduleData;
  dirty: boolean;
  onClose: () => void;
  apply: (data: ScheduleData) => void;
}) {
  const [raw, setRaw] = useState(JSON.stringify(data, null, 2));
  const [review, setReview] = useState<ScheduleData>();
  const [error, setError] = useState('');
  function change(value: string) {
    setRaw(value);
    setReview(undefined);
    setError('');
  }
  function preview() {
    try {
      setReview(importSchedule(raw, terms));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function download() {
    const href = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    const link = document.createElement('a');
    link.href = href;
    link.download = 'classwidget-schedule.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
  return (
    <Modal title="导入导出课表" onClose={onClose} wide>
      <p className="note">导出每周课程和临时调课。教学周、整天调休与停课由班级教学日历管理。</p>
      <div className="tt-controls">
        <button className="compact" onClick={download}>
          下载当前课表 JSON
        </button>
        <input
          aria-label="选择课表文件"
          type="file"
          accept=".json,application/json"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            setReview(undefined);
            if (file.size > 1000000) {
              setError('课表文件过大。');
              return;
            }
            try {
              change(await file.text());
            } catch {
              setError('无法读取文件。');
            }
          }}
        />
      </div>
      <textarea
        aria-label="课表 JSON"
        className="tt-json"
        value={raw}
        onChange={(e) => change(e.target.value)}
        spellCheck={false}
      />
      {error && (
        <p role="alert" className="tt-warning">
          {error}
        </p>
      )}
      {review && (
        <div className="tt-warning">
          <Summary data={review} />
          <p>{dirty ? '将替换未保存的草稿。' : ''}发布前可在周表核对或放弃修改。</p>
        </div>
      )}
      <div className="modal-actions">
        <button onClick={onClose}>取消</button>
        {review ? (
          <button className="primary" onClick={() => apply(review)}>
            导入到草稿
          </button>
        ) : (
          <button className="primary" onClick={preview}>
            预览导入
          </button>
        )}
      </div>
    </Modal>
  );
}

type Version = TimetableState['versions'][number];
export function Versions({
  state,
  editable,
  dirty,
  save,
  load,
}: {
  state: TimetableState;
  editable: boolean;
  dirty: boolean;
  save: (versions: Version[]) => void;
  load: (data: ScheduleData) => void;
}) {
  const [active, setActive] = useState<{
    type: 'create' | 'rename' | 'remove' | 'load';
    item?: Version;
  }>();
  const [name, setName] = useState('');
  const { versions, data } = state;
  const invalid =
    !name.trim() || versions.some((v) => v.id !== active?.item?.id && v.name === name.trim());
  const naming = active?.type === 'rename' || active?.type === 'create';
  const close = () => setActive(undefined);
  function confirm() {
    if (!active) return;
    const { type, item } = active;
    const label = name.trim();
    if (type === 'load' && item) load(item.data);
    if (type === 'remove' && item) save(versions.filter((v) => v.id !== item.id));
    if (type === 'create' && data && !invalid)
      save([...versions, { id: crypto.randomUUID(), name: label, data }]);
    if (type === 'rename' && item && !invalid)
      save(versions.map((v) => (v.id === item.id ? { ...v, name: label } : v)));
    close();
  }
  return (
    <>
      <div className="tt-controls">
        <h2>命名版本</h2>
        <span>{versions.length} / 20</span>
        {editable && (
          <button
            className="tt-end"
            disabled={dirty || !data || versions.length >= 20}
            onClick={() => {
              setName('');
              setActive({ type: 'create' });
            }}
          >
            另存当前版本
          </button>
        )}
      </div>
      <p className="note">
        版本保留单双周课程和临时调课，沿用班级当前教学日历。
        {editable &&
          (dirty ? '请先发布或放弃当前草稿，再操作版本。' : '载入只替换草稿，确认发布后才会生效。')}
      </p>
      {!versions.length && <p className="tt-empty">还没有保存版本。</p>}
      {versions.map((v) => (
        <div key={v.id} className="tt-version">
          <strong>{v.name}</strong>
          <Summary data={v.data} />
          {editable && (
            <div className="tt-actions">
              <button disabled={dirty} onClick={() => setActive({ type: 'load', item: v })}>
                载入
              </button>
              <button
                disabled={dirty}
                onClick={() => {
                  setName(v.name);
                  setActive({ type: 'rename', item: v });
                }}
              >
                重命名
              </button>
              <button disabled={dirty} onClick={() => setActive({ type: 'remove', item: v })}>
                删除
              </button>
            </div>
          )}
        </div>
      ))}
      {active && editable && !dirty && (
        <Modal
          title={
            {
              create: '另存当前版本',
              rename: '重命名版本',
              remove: '删除版本？',
              load: '将版本载入草稿？',
            }[active.type]
          }
          onClose={close}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              confirm();
            }}
          >
            {naming ? (
              <label className="field">
                版本名称
                <input
                  value={name}
                  required
                  autoFocus
                  maxLength={32}
                  placeholder="例如 冬季作息"
                  onChange={(e) => setName(e.target.value)}
                />
                {name && invalid && '请使用不重复的名称。'}
              </label>
            ) : (
              <p>
                「{active.item?.name}」
                {active.type === 'remove'
                  ? '将被删除，当前已发布课表不受影响。'
                  : '将作为可编辑草稿载入。'}
              </p>
            )}
            <div className="modal-actions">
              <button type="button" onClick={close}>
                取消
              </button>
              <button disabled={naming && invalid} className="primary">
                {
                  { create: '保存版本', rename: '确认重命名', remove: '确认删除', load: '载入草稿' }[
                    active.type
                  ]
                }
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
