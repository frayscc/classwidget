import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { BookOpen, CalendarDays, Files, FileJson, Undo2, Send } from 'lucide-react';
import { ApiError, errorText, type Schema } from './api';
import {
  checkOperation,
  UncertainOperation,
  useClassQuery,
  writeClass,
  type ClassApi,
  type Reload,
} from './class-api';
import { Modal } from './components';
import { WeekGrid } from './timetable-grid';
import { DateEditor } from './timetable-day';
import { Summary, Transfer, Versions, Changes } from './timetable-tools';
import {
  checkSheet,
  fromData,
  toData,
  type Sheet,
  type TimetableDraft,
  type TimetableState,
} from './timetable-data';
import './timetable.css';

type Props = {
  api: ClassApi;
  calendar: Schema<'Calendar'>;
  refresh: Reload;
  draft?: TimetableDraft;
  update: (draft?: TimetableDraft) => void;
  onCalendar: () => void;
  onBusy: (value: boolean) => void;
};
const tabs = [
  ['week', '每周课程', BookOpen],
  ['day', '日期调课', CalendarDays],
  ['versions', '版本管理', Files],
] as const;
type Save = {
  body: Schema<'TimetableWrite'>;
  publishing: boolean;
  previous: TimetableState;
  check?: boolean;
};
export function Timetable({ api, calendar, refresh, draft, update, onCalendar, onBusy }: Props) {
  const query = useClassQuery<TimetableState>(api, '/timetable', true, 60000);
  const state = query.data;
  const [page, setPage] = useState<(typeof tabs)[number][0]>('week');
  const [date, setDate] = useState(api.date);
  const [dialog, setDialog] = useState<'publish' | 'transfer' | 'discard'>();
  const [notice, notify] = useState('');
  const [undo, setUndo] = useState<{ sheet: Sheet; revision: number; calendarRevision: number }>();
  const writer = useMutation({
    mutationFn: async ({ body, check }: Save) => {
      if (check) return checkOperation<TimetableState>(api, body.operationId);
      if (new TextEncoder().encode(JSON.stringify(body)).length > 1000000)
        throw new ApiError('TIMETABLE_TOO_LARGE');
      return writeClass<TimetableState>(api, '/timetable', 'PUT', body);
    },
    onMutate: () => {
      onBusy(true);
      notify('');
    },
    onSuccess: async (result, { publishing, previous }) => {
      await refresh();
      if (publishing) {
        setUndo(
          previous.data
            ? {
                sheet: fromData(previous.data),
                revision: result.timetableRevision,
                calendarRevision: result.calendarRevision,
              }
            : undefined,
        );
        update();
      }
      notify(publishing ? '课程表已发布。新版教室端联网后会自动接收。' : '版本已保存，已发布课表不变。');
    },
    onError: () => {
      void refresh();
    },
    onSettled: () => onBusy(false),
  });
  if (!state)
    return (
      <div className="box empty">
        {query.isError ? (
          <>
            <p role="alert">{errorText(query.error)}</p>
            <button onClick={() => query.refetch()}>重新读取课表</button>
          </>
        ) : (
          '正在读取课表…'
        )}
      </div>
    );
  const { terms } = calendar;
  const sheet = draft?.sheet ?? fromData(state.data);
  const data = toData(sheet);
  const stale =
    (draft &&
      (draft.timetableRevision !== state.timetableRevision ||
        draft.calendarRevision !== state.calendarRevision)) ||
    calendar.calendarRevision !== state.calendarRevision;
  const unknown = writer.error instanceof UncertainOperation;
  const locked = writer.isPending || unknown;
  const editable = api.editable && !locked;
  const problem = !terms.length ? '请先在教学日历创建学期。' : draft ? checkSheet(sheet, terms) : null;
  const blocked = !!problem || !!stale || query.isError || !editable;
  function edit(next: Sheet) {
    if (!state || !editable) return;
    writer.reset();
    notify('');
    update({
      timetableRevision: draft?.timetableRevision ?? state.timetableRevision,
      calendarRevision: draft?.calendarRevision ?? state.calendarRevision,
      sheet: next,
    });
  }
  function load(value: Schema<'ScheduleData'>) {
    edit(fromData(value));
    setPage('week');
    setDialog(undefined);
  }
  function save(versions?: TimetableState['versions']) {
    if (
      !state ||
      !editable ||
      stale ||
      query.isError ||
      (!versions && (blocked || !draft)) ||
      (versions && draft)
    )
      return;
    const body = {
      operationId: crypto.randomUUID(),
      timetableRevision: state.timetableRevision,
      calendarRevision: state.calendarRevision,
      data: versions ? state.data : data,
      versions: versions ?? state.versions,
    };
    writer.mutate({ body, publishing: !versions, previous: state });
    setDialog(undefined);
  }
  function close() {
    setDialog(undefined);
  }
  const revision = String(draft?.timetableRevision ?? state.timetableRevision);
  const badge = !api.editable
    ? '任课教师 · 只读'
    : draft
      ? '草稿未发布'
      : state.data
        ? '当前已发布'
        : '尚未发布';
  return (
    <section className="tt">
      <div className="box">
        <div className="tt-top">
          {tabs.map(([name, title, Icon]) => (
            <button key={name} aria-pressed={name === page} onClick={() => setPage(name)}>
              <Icon size={17} />
              {title}
            </button>
          ))}
          {api.editable && (
            <button className="text-btn tt-end" disabled={locked} onClick={() => setDialog('transfer')}>
              <FileJson size={17} />
              导入导出
            </button>
          )}
        </div>
        {page === 'week' && (
          <WeekGrid
            key={revision}
            terms={terms}
            date={api.date}
            editable={editable}
            sheet={sheet}
            edit={edit}
            openDate={(d) => {
              setDate(d);
              setPage('day');
            }}
          />
        )}
        {page === 'day' && (
          <DateEditor
            key={revision}
            terms={terms}
            date={date}
            choose={setDate}
            sheet={sheet}
            edit={edit}
            editable={editable}
            calendar={onCalendar}
          />
        )}
        {page === 'versions' && (
          <Versions
            key={revision}
            state={state}
            editable={editable && !stale && !query.isError}
            dirty={!!draft}
            save={save}
            load={load}
          />
        )}
      </div>
      <div className="box tt-save">
        {(query.isError || stale || writer.isError) && (
          <div role="alert" className="tt-warning">
            {stale
              ? '课程表或教学日历已更新，草稿仍保留。请导出备份，再放弃草稿并重新读取。'
              : writer.error instanceof ApiError && writer.error.code === 'TIMETABLE_TOO_LARGE'
                ? '课表和版本合计超过 1 MB，请减少版本。'
                : errorText(writer.error ?? query.error)}
            {unknown && writer.variables ? (
              <button
                className="compact"
                onClick={() => writer.mutate({ ...writer.variables!, check: true })}
              >
                核对原操作
              </button>
            ) : (
              <button
                className="compact"
                onClick={() => {
                  writer.reset();
                  void refresh();
                }}
              >
                重新读取
              </button>
            )}
          </div>
        )}
        <div className="tt-controls">
          <span className={'badge ' + (draft ? 'amber' : '')}>
            <span className="dot" />
            {badge}
          </span>
          <span role="status" className={problem ? 'text-amber' : 'tt-message'}>
            {writer.isPending ? '正在提交…' : (problem ?? (notice || <Summary data={data} />))}
          </span>
          {!terms.length && (
            <button className="text-btn" onClick={onCalendar}>
              教学日历
            </button>
          )}
          {api.editable && (
            <div className="tt-actions">
              {undo &&
                !draft &&
                undo.revision === state.timetableRevision &&
                undo.calendarRevision === state.calendarRevision && (
                  <button
                    disabled={locked}
                    onClick={() => {
                      edit(undo.sheet);
                      setUndo(undefined);
                    }}
                  >
                    <Undo2 size={16} />
                    恢复上次发布前的草稿
                  </button>
                )}
              {draft && (
                <button disabled={locked} onClick={() => setDialog('discard')}>
                  放弃草稿
                </button>
              )}
              <button
                className="primary"
                disabled={!draft || blocked}
                onClick={() => setDialog('publish')}
              >
                <Send size={16} />
                检查并发布
              </button>
            </div>
          )}
        </div>
      </div>
      {editable && dialog === 'transfer' && (
        <Transfer terms={terms} data={data} dirty={!!draft} onClose={close} apply={load} />
      )}
      {editable && dialog === 'discard' && (
        <Modal title="放弃课表草稿？" onClose={close}>
          <p>本班尚未发布的课程修改将丢失。</p>
          <div className="modal-actions">
            <button autoFocus onClick={close}>
              继续编辑
            </button>
            <button
              className="primary"
              onClick={() => {
                update();
                close();
                writer.reset();
                notify('');
                void refresh();
              }}
            >
              放弃并重新读取
            </button>
          </div>
        </Modal>
      )}
      {editable && dialog === 'publish' && (
        <Modal title="确认发布课程表？" onClose={close} wide>
          <p className="note">原课表　{state.data ? <Summary data={state.data} /> : '尚未发布'}</p>
          <p>
            <b>新课表　</b>
            <Summary data={data} />
          </p>
          <Changes before={state.data} after={data} />
          <p className="note">
            本班只有一份生效课表。已绑定的新版教室端联网后会自动接收，请先在教室桌面添加课程表组件。旧版宿主不支持联网课表。
          </p>
          <p className="note">教室回执说明宿主已应用数据，无法确认屏幕上是否有课程表组件。</p>
          {stale && <p role="alert">课表或教学日历有更新，请关闭窗口后核对。</p>}
          <div className="modal-actions">
            <button autoFocus onClick={close}>
              返回核对
            </button>
            <button className="primary" disabled={blocked} onClick={() => save()}>
              确认发布
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
