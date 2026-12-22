import { useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Trash2 } from 'lucide-react';
import type { Parity } from '../../src/schedule/types';
import { Modal } from './components';
import { addDays, calendarNote, mondayOf, schoolWeek, weekdays, type Term } from './schedule';
import {
  dayPreview,
  different,
  empty,
  nextPeriod,
  parityName,
  parities,
  toData,
  type Period,
  type Slot,
  type Sheet,
} from './timetable-data';

type Props = {
  sheet: Sheet;
  edit: (sheet: Sheet) => void;
  editable: boolean;
  date: string;
  terms: Term[];
  openDate: (date: string) => void;
};
type Detail = { day: number; index: number; slot: Slot };

export function WeekGrid({ sheet, edit, editable, date, terms, openDate }: Props) {
  const [monday, setMonday] = useState(mondayOf(date));
  const [parityOverride, setParity] = useState<Parity>();
  const [weekend, showWeekend] = useState(false);
  const [individual, setIndividual] = useState<{ row: number; day: number }>();
  const [detail, setDetail] = useState<Detail>();
  const [deleting, setDeleting] = useState<number>();
  const { rows } = sheet;
  const week = schoolWeek(terms, monday);
  const parity = parityOverride ?? week?.parity ?? 'odd';
  const data = toData(sheet);
  const days = [...weekdays, ...(weekend ? ['周六', '周日'] : [])];
  function moveWeek(delta: number) {
    setMonday(delta ? addDays(monday, delta) : mondayOf(date));
    setParity(undefined);
  }
  function updateRow(index: number, patch: Partial<Period>) {
    edit({ ...sheet, rows: rows.map((row, i) => (i === index ? { ...row, ...patch } : row)) });
  }
  function updateSlot(index: number, d: number, slot: Slot) {
    updateRow(index, { slots: rows[index].slots.map((s, i) => (d === i ? slot : s)) });
  }
  function remove(index: number) {
    edit({ ...sheet, rows: rows.filter((_, i) => i !== index) });
    setDeleting(undefined);
  }
  const extraDays = [5, 6].map((day) => {
    const key = addDays(monday, day);
    return { key, ...dayPreview(data, terms, key) };
  });
  const extras = extraDays.reduce((count, day) => count + day.lessons.length, 0);
  return (
    <>
      <div className="tt-controls">
        <div className="tt-week">
          <button className="icon-btn" aria-label="上一周" onClick={() => moveWeek(-7)}>
            <ChevronLeft size={17} />
          </button>
          <strong>{week ? '第 ' + week.number + ' 周 · ' + parityName[week.parity] : '学期外'}</strong>
          <button className="icon-btn" aria-label="下一周" onClick={() => moveWeek(7)}>
            <ChevronRight size={17} />
          </button>
          <button className="text-btn compact" onClick={() => moveWeek(0)}>
            回本周
          </button>
        </div>
        <div className="tt-toggle" role="group" aria-label="常规周表">
          {parities.map((p) => (
            <button key={p} aria-pressed={parity === p} onClick={() => setParity(p)}>
              {parityName[p]}
            </button>
          ))}
        </div>
        <label className="tt-option">
          <input type="checkbox" checked={weekend} onChange={(e) => showWeekend(e.target.checked)} />
          显示周末{extras > 0 ? '（' + extras + ' 节）' : ''}
        </label>
        {editable && (
          <button
            className="compact tt-end"
            onClick={() => edit({ ...sheet, rows: [...rows, nextPeriod(rows)] })}
          >
            <Plus size={16} />
            添加节次
          </button>
        )}
      </div>
      <div className="tt-scroll">
        <table className="tt-table" aria-label="每周课程" style={{ minWidth: weekend ? 990 : 760 }}>
          <thead>
            <tr>
              <th>节次</th>
              <th>上课</th>
              <th>下课</th>
              {days.map((day, d) => {
                const current = addDays(monday, d);
                const exception = calendarNote(terms, current);
                const adjusted = sheet.exceptions.some((r) => r.date === current);
                return (
                  <th key={day} className={date === current ? 'tt-current' : ''}>
                    <button title="查看当天实际课程" onClick={() => openDate(current)}>
                      {day}
                      <small>{current.slice(5).replace('-', '/')}</small>
                      {(exception || adjusted) && <span>{exception || '已调课'}</span>}
                    </button>
                  </th>
                );
              })}
              {editable && <th aria-label="移除节次" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const prefix = '第 ' + (i + 1) + ' 行';
              return (
                <tr key={i}>
                  {(['id', 'start', 'end'] as const).map((key, j) => (
                    <td key={key}>
                      <input
                        aria-label={prefix + ['节次', '上课', '下课'][j]}
                        maxLength={j ? 5 : 12}
                        placeholder={j ? 'HH:mm' : '节次'}
                        value={row[key]}
                        readOnly={!editable}
                        onChange={(e) => updateRow(i, { [key]: e.target.value })}
                      />
                    </td>
                  ))}
                  {row.slots.map((slot, d) => {
                    const split = different(slot) || (individual?.row === i && individual?.day === d);
                    const cell = slot[parity];
                    const label =
                      weekdays[d] +
                      ' 第 ' +
                      row.id +
                      ' 节' +
                      (rows.some((other, j) => i !== j && other.id === row.id) ? ' ' + row.start : '');
                    return (
                      <td key={d}>
                        <div className={'tt-cell' + (split ? ' tt-split' : '')}>
                          <input
                            aria-label={label + ' 科目'}
                            readOnly={!editable}
                            onFocus={() => {
                              if (different(slot)) setIndividual({ row: i, day: d });
                            }}
                            onBlur={() => setIndividual(undefined)}
                            value={cell.subject}
                            placeholder="—"
                            maxLength={60}
                            title={[cell.subject, cell.note].filter(Boolean).join(' · ')}
                            onChange={(e) => {
                              const value = { ...cell, subject: e.target.value };
                              updateSlot(
                                i,
                                d,
                                split ? { ...slot, [parity]: value } : { odd: value, even: value },
                              );
                            }}
                          />
                          <button
                            className={cell.note ? 'tt-annotated' : ''}
                            aria-label={label + ' 单双周与备注'}
                            title={
                              split
                                ? '单周 ' +
                                  (slot.odd.subject || '无课') +
                                  ' / 双周 ' +
                                  (slot.even.subject || '无课')
                                : '分设单双周或查看备注'
                            }
                            onClick={() => setDetail({ index: i, day: d, slot })}
                          >
                            {split ? parityName[parity].slice(0, 1) : '分'}
                          </button>
                        </div>
                      </td>
                    );
                  })}
                  {weekend &&
                    extraDays.map((day) => {
                      const lesson = day.lessons.find(
                        (l) => l.id === row.id && l.start === row.start && l.end === row.end,
                      );
                      return (
                        <td key={day.key} className="tt-actual">
                          <button title="查看实际课程" onClick={() => openDate(day.key)}>
                            {lesson?.subject ?? '—'}
                          </button>
                        </td>
                      );
                    })}
                  {editable && (
                    <td>
                      <button
                        className="icon-btn"
                        aria-label={'移除' + prefix}
                        onClick={() => (empty(row) ? remove(i) : setDeleting(i))}
                      >
                        <Trash2 size={16} />
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length && (
          <p className="tt-empty">
            {editable ? '添加节次或导入课表 JSON，开始安排每周课程。' : '班主任尚未发布课程表。'}
          </p>
        )}
      </div>
      {weekend &&
        extraDays.map((day) => {
          const unmatched = day.lessons.filter(
            (l) => !rows.some((row) => l.id === row.id && l.start === row.start && l.end === row.end),
          );
          return (
            unmatched.length > 0 && (
              <p key={day.key} className="note">
                {day.key} 另有 {unmatched.map((l) => l.start + ' ' + l.subject).join('、')}
              </p>
            )
          );
        })}
      <p className="note">
        周一至周五为{parityName[parity]}常规课程
        {editable ? '，普通格修改同时应用到两周。点「分」分别设置单双周或备注。' : '。'}
        点日期查看实际课程。{weekend && '周末只显示该日期实际课程。'}
      </p>
      {detail && (
        <Modal
          title={weekdays[detail.day] + ' 第 ' + rows[detail.index].id + ' 节'}
          onClose={() => setDetail(undefined)}
        >
          <p className="note">科目留空表示该周无课。科目和备注相同会自动合并。</p>
          {parities.map((p) => (
            <div key={p} className="tt-detail">
              <b>{parityName[p]}</b>
              {(['subject', 'note'] as const).map((key, j) => (
                <label className="field" key={key}>
                  {j ? '备注' : '科目'}
                  <input
                    autoFocus={!j && p === 'odd'}
                    aria-label={parityName[p] + (j ? '备注' : '科目')}
                    value={detail.slot[p][key] ?? ''}
                    readOnly={!editable}
                    maxLength={j ? 120 : 60}
                    onChange={(e) =>
                      setDetail({
                        ...detail,
                        slot: { ...detail.slot, [p]: { ...detail.slot[p], [key]: e.target.value } },
                      })
                    }
                  />
                </label>
              ))}
            </div>
          ))}
          <div className="modal-actions">
            <button onClick={() => setDetail(undefined)}>{editable ? '取消' : '关闭详情'}</button>
            {editable && (
              <button
                className="primary"
                onClick={() => {
                  updateSlot(detail.index, detail.day, detail.slot);
                  setDetail(undefined);
                }}
              >
                完成
              </button>
            )}
          </div>
        </Modal>
      )}
      {deleting !== undefined && editable && (
        <Modal title="移除整行课程？" onClose={() => setDeleting(undefined)}>
          <p>
            第 {rows[deleting].id} 节（{rows[deleting].start}–{rows[deleting].end}
            ）的单周和双周课程都会移除。
          </p>
          <div className="modal-actions">
            <button autoFocus onClick={() => setDeleting(undefined)}>
              取消
            </button>
            <button className="primary" onClick={() => remove(deleting)}>
              移除整行
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
