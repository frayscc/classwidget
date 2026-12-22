import { useState } from 'react';
import { CheckCircle2, Megaphone, Monitor, Pin, Plus, Send } from 'lucide-react';
import { mockMode, request, ApiError, errorText, type Schema } from './api';
import { type EditorProps } from './calendar-save';
import { useClassQuery, UncertainOperation, writeClass, checkOperation } from './class-api';
import { Modal } from './components';
import './announcements.css';

type Item = Schema<'AnnouncementItem'>;
type Feed = Schema<'Announcements'>;
type Command = Schema<'AnnouncementWrite'>;
type Content = Pick<Item, 'title' | 'body' | 'priority' | 'pinned' | 'speak' | 'startDate' | 'endDate'>;
export type AnnouncementDraft = Content & {
  source?: Item;
  additionalClassIds: string[];
  pendingId?: string;
  missingEnd?: boolean;
};
type Props = EditorProps<AnnouncementDraft> & { account: Schema<'Me'>; classId: string };
type Stage = '生效中' | '待生效' | '已结束' | '已撤回' | '已归档';
type Dialog = 'review' | 'discard' | Item;

function stage(item: Item, today: string): Stage {
  if (item.archived) return '已归档';
  if (item.withdrawn) return '已撤回';
  if (item.startDate > today) return '待生效';
  return item.endDate && item.endDate < today ? '已结束' : '生效中';
}
function range(item: Content) {
  if (!item.startDate) return '请选择开始日期';
  if (!item.endDate) return item.startDate + ' 起长期有效';
  return item.startDate === item.endDate ? item.startDate : item.startDate + ' 至 ' + item.endDate;
}
function content({ title, body, startDate, endDate, pinned, priority, speak }: Content): Content {
  return { title: title.trim(), body: body.trim(), startDate, endDate, pinned, priority, ...(priority === 'important' ? { speak: !!speak } : {}) };
}
function previewIssue(draft: AnnouncementDraft, today: string) {
  const { title, body, startDate, endDate } = content(draft);
  if (!title || !body) return '请填写通知标题和正文。';
  if (Array.from(title).length > 40 || Array.from(body).length > 300)
    return '标题最多 40 个字，正文最多 300 个字。';
  if (
    !startDate ||
    startDate.length !== 10 ||
    (startDate < today && startDate !== draft.source?.startDate)
  )
    return '请选择今天或之后的开始日期。';
  if (endDate && (endDate.length !== 10 || endDate < startDate || endDate < today))
    return '截止日期不能早于今天和开始日期。';
  if (draft.source && JSON.stringify(content(draft)) === JSON.stringify(content(draft.source)))
    return '内容尚未修改。';
}

function Preview({ value }: { value: Content }) {
  return (
    <div className="an-preview">
      <header>
        <span>
          {value.pinned && <Pin size={15} />}{' '}
          {value.priority === 'important' ? '重要提醒' : '班级公告'}
        </span>
        <small>
          {'missingEnd' in value && value.missingEnd
            ? '请选择截止日期'
            : value.endDate
              ? '至 ' + value.endDate
              : '长期有效'}
        </small>
      </header>
      <strong>{value.title.trim() || '通知标题'}</strong>
      {value.speak && value.priority === 'important' && <small>教室语音播报 · 一次</small>}
      <p>{value.body.trim() || '填写正文后在这里查看内容。'}</p>
    </div>
  );
}
function confirmationFor(device: Feed['devices'][number], item: Item) {
  return device.confirmations.find(
    (ack) => ack.id === item.id && ack.contentRevision === item.contentRevision,
  );
}
function deliveryStatus(status: Stage, applied: boolean, online: boolean) {
  // The latest receipt cannot tell us what the device showed before expiry.
  if (status === '已结束') return '已结束';
  if (!applied) return online ? '待应用' : '离线待更新';
  if (status === '已撤回' || status === '已归档') return '已撤下';
  if (status === '待生效') return '已同步 · 待生效';
  return '已应用';
}
function Delivery({
  devices,
  item,
  timeZone,
  today,
}: {
  devices: Feed['devices'];
  item: Item;
  timeZone: string;
  today: string;
}) {
  const stamp = (date: string) =>
    new Intl.DateTimeFormat('zh-CN', {
      timeZone,
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(date));
  const status = stage(item, today);
  return (
    <section className="box">
      <h2>教室回执</h2>
      {!devices.length && <p className="note">本班尚未绑定教室设备。</p>}
      {devices.map((device, index) => {
        const applied = (device.appliedRevision ?? 0) >= item.announcementRevision;
        const confirmation = confirmationFor(device, item);
        const label = deliveryStatus(status, applied, device.online);
        return (
          <div className="an-device" key={index}>
            <span>
              <Monitor size={16} /> {device.deviceName}
              {!device.online && applied && ' · 离线'}
            </span>
            <span className={status === '已结束' ? 'neutral' : applied ? 'ok' : 'text-amber'}>
              {label}
            </span>
            {item.priority === 'important' && (
              <small>
                {confirmation
                  ? '已确认 · ' + stamp(confirmation.confirmedAt)
                  : status === '待生效'
                    ? '生效后可确认'
                    : status === '生效中'
                      ? '待教室确认'
                      : '未确认'}
              </small>
            )}
          </div>
        );
      })}
      {!!devices.length && (
        <p className="note">
          {status === '已结束'
            ? '通知已过期，无法通过当前同步状态推断当时是否展示。'
            : '设备同步不代表学生已读。'}
          {item.priority === 'important' ? '仅统计当前内容的手动确认。' : ''}
        </p>
      )}
    </section>
  );
}
function Editor({
  api,
  draft,
  update,
  account,
  classId,
  review,
  discard,
  blocked,
  issue,
}: Pick<Props, 'api' | 'account' | 'classId' | 'update'> & {
  draft: AnnouncementDraft;
  review: () => void;
  discard: () => void;
  blocked: boolean;
  issue?: string;
}) {
  const set = (change: Partial<AnnouncementDraft>) => update({ ...draft, ...change });
  const extras = draft.additionalClassIds;
  const restricted = draft.priority === 'important' || draft.pinned;
  const canElevate = extras.every((id) =>
    account.classes.some((c) => c.classId === id && c.role !== 'subject'),
  );
  const [attempted, trySubmit] = useState(false);
  const emptyEnd = draft.missingEnd;
  const customEnd = emptyEnd || !!draft.endDate;
  const duplicateNames = new Set(
    account.classes
      .filter((c, i, a) => a.some((other, j) => i !== j && c.name === other.name))
      .map((c) => c.name),
  );
  return (
    <form
      className="box an-edit"
      onSubmit={(e) => {
        e.preventDefault();
        trySubmit(true);
        if (!issue && !emptyEnd && !blocked) review();
      }}
    >
      <div className="an-tools">
        <h2>{draft.source ? '编辑通知' : '新建通知'}</h2>
        <span className="badge amber">草稿未发送</span>
      </div>
      <fieldset disabled={!!draft.pendingId}>
        <legend>接收班级</legend>
        <div className="an-choices an-classes">
          {account.classes
            .filter((c) => !draft.source || c.classId === classId)
            .map((c) => {
              const current = c.classId === classId;
              const selected = extras.includes(c.classId);
              return (
                <label key={c.classId}>
                  <input
                    type="checkbox"
                    checked={current || selected}
                    disabled={
                      current ||
                      (!selected && (extras.length >= 99 || (restricted && c.role === 'subject')))
                    }
                    onChange={(e) =>
                      set({
                        additionalClassIds: e.target.checked
                          ? [...extras, c.classId]
                          : extras.filter((id) => id !== c.classId),
                      })
                    }
                  />
                  {c.name}
                  {duplicateNames.has(c.name) && ' · ' + c.classId}
                  {c.role === 'subject' && '（任课）'}
                </label>
              );
            })}
        </div>
        {draft.source ? (
          <p className="note">修改仅对当前班级生效。</p>
        ) : (
          account.classes.some((c) => c.role === 'subject') && (
            <p className="note">任课班级可直接发送普通通知，不能置顶。</p>
          )
        )}
        <label className="field">
          <span className="an-tools">
            通知标题{' '}
            <span className="an-count" aria-hidden="true">
              {Array.from(draft.title).length} / 40
            </span>
          </span>
          <input
            aria-label="通知标题"
            autoFocus
            value={draft.title}
            placeholder="例如 本周五下午召开家长会"
            onChange={(e) => set({ title: e.target.value })}
          />
        </label>
        <label className="field">
          <span className="an-tools">
            通知正文{' '}
            <span className="an-count" aria-hidden="true">
              {Array.from(draft.body).length} / 300
            </span>
          </span>
          <textarea
            aria-label="通知正文"
            rows={4}
            value={draft.body}
            placeholder="请写清时间、地点和需要同学们做的事"
            onChange={(e) => set({ body: e.target.value })}
          />
        </label>
        {api.editable && (
          <div className="an-choices">
            <div className="tt-toggle" role="group" aria-label="重要程度">
              <button
                type="button"
                aria-pressed={draft.priority === 'normal'}
                onClick={() => set({ priority: 'normal', speak: false })}
              >
                普通通知
              </button>
              <button
                type="button"
                disabled={!canElevate}
                aria-pressed={draft.priority === 'important'}
                onClick={() => set({ priority: 'important' })}
              >
                重要提醒
              </button>
            </div>
            <label>
              <input
                type="checkbox"
                checked={draft.pinned}
                disabled={!canElevate}
                onChange={(e) => set({ pinned: e.target.checked })}
              />
              置顶显示
            </label>
            {draft.priority === 'important' && (
              <label>
                <input
                  type="checkbox"
                  checked={!!draft.speak}
                  disabled={!canElevate}
                  onChange={(e) => set({ speak: e.target.checked })}
                />
                语音播报
              </label>
            )}
          </div>
        )}
        <div className="an-choices">
          <label>
            开始日期
            <input
              type="date"
              aria-label="开始日期"
              value={draft.startDate}
              onChange={(e) => {
                const startDate = e.target.value;
                set({
                  startDate,
                  ...(draft.endDate && draft.endDate < startDate ? { endDate: startDate } : {}),
                });
              }}
            />
          </label>
          <label>
            截止日期
            <input
              type="date"
              aria-label="截止日期"
              disabled={!customEnd}
              value={draft.endDate}
              min={draft.startDate > api.date ? draft.startDate : api.date}
              onChange={(e) => set({ endDate: e.target.value, missingEnd: !e.target.value })}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={!customEnd}
              onChange={(e) => {
                set({
                  missingEnd: false,
                  endDate: e.target.checked
                    ? ''
                    : draft.startDate > api.date
                      ? draft.startDate
                      : api.date,
                });
              }}
            />
            长期有效
          </label>
        </div>
        {attempted && (emptyEnd || issue) && (
          <p role="alert" className="error">
            {emptyEnd ? '请选择截止日期或勾选长期有效。' : issue}
          </p>
        )}
      </fieldset>
      <div className="an-footer">
        <button type="button" disabled={!!draft.pendingId} onClick={discard}>
          放弃草稿
        </button>
        <button type="submit" className="primary" disabled={blocked}>
          <Send size={16} />
          {draft.source ? '核对修改' : '核对并发送'}
        </button>
      </div>
    </form>
  );
}

function DeviceDemo({
  api,
  item,
  refresh,
  device,
}: {
  device: Feed['devices'][number];
  api: Props['api'];
  item: Item;
  refresh: Props['refresh'];
}) {
  const [busy, setBusy] = useState(false);
  const [error, showError] = useState('');
  const ready = device?.online && (device.appliedRevision ?? 0) >= item.announcementRevision;
  const confirmed = device && confirmationFor(device, item);
  async function simulate(confirm: boolean) {
    setBusy(true);
    showError('');
    try {
      await request(
        api.scenario,
        confirm ? '/__demo/confirm-announcement' : '/__demo/apply',
        'POST',
        confirm ? { id: item.id, contentRevision: item.contentRevision } : undefined,
      );
      await refresh();
    } catch (error) {
      showError(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="an-demo">
      <summary>模拟教室操作</summary>
      <div className="an-choices">
        <button disabled={busy || !device?.online} onClick={() => simulate(false)}>
          模拟设备应用
        </button>
        {item.priority === 'important' && stage(item, api.date) === '生效中' && (
          <>
            <button disabled={busy || !!confirmed || !ready} onClick={() => simulate(true)}>
              模拟确认收到
            </button>
            {!confirmed && !ready && <span>请先让模拟设备联网并应用通知。</span>}
          </>
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}

function compose(today: string, item?: Item): AnnouncementDraft {
  return {
    source: item,
    additionalClassIds: [],
    ...(item
      ? content(item)
      : {
          title: '',
          body: '',
          priority: 'normal',
          pinned: false,
          startDate: today,
          endDate: today,
        }),
  };
}

export function Announcements({ api, account, classId, draft, update, refresh, onBusy }: Props) {
  const [selection, choose] = useState<string>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('全部');
  const [archivePage, setArchivePage] = useState(1);
  const archived = filter === '已归档';
  const feed = useClassQuery<Feed>(api,
    archived ? '/announcements?archivePage=' + archivePage : '/announcements', true, 5000);
  const [dialog, show] = useState<Dialog>();
  const [submitting, setSubmitting] = useState(false);
  const [message, notice] = useState('');
  const [error, warn] = useState('');
  const [pending, setPending] = useState<string>();
  const items = feed.data?.items ?? [];
  const active = items.filter((item) => stage(item, api.date) === '生效中');
  const results = items.filter(
    (item) =>
      (filter === '全部' || stage(item, api.date) === filter) &&
      [item.title, item.body, item.authorName].some((text) =>
        text.toLowerCase().includes(query.trim().toLowerCase()),
      ),
  );
  const selected = results.find((item) => item.id === selection) ?? results[0];
  const canEdit = (item: Item) => !item.withdrawn && canManage(item);
  const canManage = (item: Item) =>
    (api.editable || (item.authorId === account.teacherId && item.priority === 'normal'));
  const targets = account.classes.filter(
    (c) => c.classId === classId || draft?.additionalClassIds.includes(c.classId),
  );
  const names = targets
    .map((c) =>
      account.classes.some((other) => other.classId !== c.classId && other.name === c.name)
        ? c.name + ' · ' + c.classId
        : c.name,
    )
    .join('、');
  const owner = draft?.source;
  const stale =
    !draft?.pendingId &&
    owner &&
    feed.data &&
    !items.some((i) => i.id === owner.id && i.revision === owner.revision && canEdit(i));
  const noAccess =
    !!draft &&
    (targets.length !== draft.additionalClassIds.length + 1 ||
      ((draft.priority === 'important' || (draft.pinned && !owner?.pinned)) &&
        targets.some((c) => c.role === 'subject')));
  const pinOnly =
    owner &&
    draft &&
    JSON.stringify({ ...content(draft), pinned: owner.pinned }) === JSON.stringify(content(owner));
  const previous = draft?.pendingId ?? pending;
  const blocked = submitting || !!previous || !feed.data || feed.isError || !!stale || noAccess;
  const issue = draft && previewIssue(draft, api.date);
  function edit(item?: Item) {
    notice('');
    warn('');
    update(compose(api.date, item));
  }
  function reviewCommand(): Command {
    const data = content(draft!);
    const operationId = crypto.randomUUID();
    return owner
      ? { operationId, action: 'update', id: owner.id, revision: owner.revision, ...data }
      : { operationId, action: 'create', ...data, additionalClassIds: draft!.additionalClassIds };
  }
  async function send(command: Command | string) {
    if (submitting || (typeof command !== 'string' && blocked)) return;
    setSubmitting(true);
    onBusy(true);
    notice('');
    warn('');
    try {
      const next =
        typeof command === 'string'
          ? await checkOperation<Feed>(api, command)
          : await writeClass<Feed>(api, '/announcements', 'POST', command);
      const id = next.items.find(
        (item) => item.announcementRevision === next.announcementRevision,
      )?.id;
      if (draft) {
        update();
        setQuery('');
        setFilter('全部');
      }
      setPending(undefined);
      choose(id);
      notice(
        typeof command === 'string'
          ? '已核对，操作成功。'
          : command.action === 'create'
            ? '通知已发送至 ' + names + '。'
            : command.action === 'archive'
              ? '已归档，可在「已归档」中查看。'
            : command.action === 'withdraw'
              ? '已从本班撤回通知。'
              : command.action === 'pin'
                ? command.pinned
                  ? '已置顶。'
                  : '已取消置顶。'
                : '本班通知已更新。',
      );
    } catch (err) {
      const uncertain = err instanceof UncertainOperation ? err.operationId : undefined;
      if (draft) update({ ...draft, pendingId: uncertain });
      else setPending(uncertain);
      warn(
        uncertain
          ? ''
          : err instanceof ApiError && err.reason === 'ANNOUNCEMENT_LIMIT'
            ? '班级已有 100 条生效中或待生效的通知，请先撤下不需要的通知。'
            : errorText(err),
      );
    } finally {
      await refresh();
      show(undefined);
      setSubmitting(false);
      onBusy(false);
    }
  }
  function modify(item: Item, pin: boolean) {
    return send({
      action: pin ? 'pin' : 'withdraw',
      operationId: crypto.randomUUID(),
      id: item.id,
      revision: item.revision,
      ...(pin ? { pinned: !item.pinned } : {}),
    });
  }
  const close = () => {
    if (!submitting) show(undefined);
  };
  return (
    <>
      {feed.isError && (
        <div role="alert" className="an-feedback error">
          {errorText(feed.error)} <button onClick={() => feed.refetch()}>重新读取通知</button>
        </div>
      )}
      {previous && (
        <div className="an-feedback text-amber" role="alert">
          提交结果待核对，请勿重复发送。
          <button className="text-btn" disabled={submitting} onClick={() => send(previous)}>
            查询原操作
          </button>
        </div>
      )}
      {error && (
        <p className="an-feedback error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="an-feedback ok" role="status">
          <CheckCircle2 size={16} /> {message}
        </p>
      )}
      {stale && (
        <p className="an-feedback text-amber" role="alert">
          通知已变更或失去编辑权限。草稿已保留，请复制需要的内容，再放弃草稿查看最新通知。
        </p>
      )}
      {noAccess && (
        <p className="an-feedback text-amber" role="alert">
          接收班级或权限已变更，请先核对草稿并重新选择班级。
          {!owner && !previous && (
            <button
              className="text-btn"
              onClick={() =>
                update({ ...draft!, pinned: false, priority: 'normal', additionalClassIds: [] })
              }
            >
              改为仅发本班普通通知
            </button>
          )}
        </p>
      )}
      <div className="an-layout">
        {draft ? (
          <Editor
            api={api}
            draft={draft}
            update={update}
            classId={classId}
            account={account}
            issue={issue}
            review={() => show('review')}
            discard={() => show('discard')}
            blocked={blocked}
          />
        ) : (
          <section className="box">
            <div className="an-tools">
              <h2>
                通知列表
                {feed.data && (
                  <small>
                    {archived ? '已归档 ' + (feed.data.archiveTotal ?? 0) + ' 条' : '共 ' + items.length + ' 条 · ' + active.length + ' 条生效中'}
                  </small>
                )}
              </h2>
              <button className="primary" disabled={blocked} onClick={() => edit()}>
                <Plus size={17} />
                新建通知
              </button>
            </div>
            {feed.isPending ? (
              <p role="status">正在读取通知…</p>
            ) : (
              feed.data && (
                <>
                  {(!!items.length || archived || !!feed.data.archiveTotal) && (
                    <div className="an-controls">
                      <input
                        aria-label="搜索通知"
                        type="search"
                        placeholder={archived ? '搜索本页归档' : '搜索标题、正文或发送人'}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      />
                      <select
                        aria-label="通知状态"
                        value={filter}
                        onChange={(e) => { setArchivePage(1); setFilter(e.target.value); setQuery(''); }}
                      >
                        {['全部', '生效中', '待生效', '已结束', '已撤回', '已归档'].map((s) => (
                          <option value={s} key={s}>
                            {s === '全部' ? '未归档' : s}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {archived && (feed.data.archiveTotal ?? 0) > 50 && (
                    <div className="an-tools">
                      <button disabled={archivePage <= 1} onClick={() => setArchivePage(archivePage - 1)}>上一页</button>
                      第 {archivePage} 页
                      <button disabled={archivePage * 50 >= (feed.data.archiveTotal ?? 0)} onClick={() => setArchivePage(archivePage + 1)}>下一页</button>
                    </div>
                  )}
                  {!results.length ? (
                    <div className="an-empty">
                      <Megaphone size={34} />
                      <h3>{items.length ? '没有符合条件的通知' : archived ? '还没有归档通知' : '本班还没有通知'}</h3>
                      {items.length || archived ? (
                        <button
                          className="text-btn"
                          onClick={() => {
                            setQuery('');
                            setFilter('全部');
                          }}
                        >
                          清除筛选
                        </button>
                      ) : (
                        <p className="note">点击「新建通知」，在教室的班级公告卡片上发布消息。</p>
                      )}
                    </div>
                  ) : (
                    <div className="an-list">
                      {results.map((item) => {
                        const status = stage(item, api.date);
                        return (
                          <div key={item.id} className="an-row">
                            <button
                              className="an-select"
                              aria-pressed={selected?.id === item.id}
                              aria-label={'查看 ' + item.title}
                              onClick={() => {
                                choose(item.id);
                                if (matchMedia('(max-width:815px)').matches)
                                  document
                                    .querySelector('.an-side')
                                    ?.scrollIntoView({ block: 'start' });
                              }}
                            >
                              <span className="an-meta">
                                {item.pinned && !item.withdrawn && (
                                  <b>
                                    <Pin size={14} /> 置顶
                                  </b>
                                )}
                                {item.priority === 'important' && (
                                  <span className="label warm">重要</span>
                                )}
                                <span className={status === '生效中' ? 'ok' : ''}>{status}</span>
                                <span>{item.authorName}</span>
                                <span>{range(item)}</span>
                              </span>
                              <strong>{item.title}</strong>
                              <span className="an-summary">{item.body}</span>
                            </button>
                            {item.withdrawn && !item.archived && canManage(item) && (
                              <button className="text-btn" disabled={blocked} onClick={() => send({
                                action: 'archive', operationId: crypto.randomUUID(), id: item.id, revision: item.revision,
                              })}>归档</button>
                            )}
                            {canEdit(item) && (
                              <div className="an-actions">
                                {api.editable && (
                                  <button
                                    disabled={blocked}
                                    className="text-btn"
                                    onClick={() => modify(item, true)}
                                  >
                                    {item.pinned ? '取消置顶' : '置顶'}
                                  </button>
                                )}
                                <button
                                  disabled={blocked}
                                  className="text-btn"
                                  onClick={() => edit(item)}
                                >
                                  编辑
                                </button>
                                <button
                                  disabled={blocked}
                                  className="text-btn"
                                  onClick={() => show(item)}
                                >
                                  撤回
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )
            )}
          </section>
        )}
        <div className="an-side">
          <section className="box">
            <h2>{draft ? '内容预览' : '通知详情'}</h2>
            {draft || selected ? (
              <>
                <Preview value={draft ?? selected} />
                <p className="note">
                  {draft?.missingEnd
                    ? '请选择截止日期或勾选长期有效。'
                    : draft
                      ? range(draft)
                      : selected.authorName +
                        ' · ' +
                        stage(selected, api.date) +
                        ' · ' +
                        range(selected)}
                </p>
                {(draft ?? selected).priority === 'important' && (
                  <p className="note">
                    {(draft ?? selected).speak && '支持播报的教室会朗读一次标题和正文。'}
                    重要提醒在教室屏幕顶部显示约 15
                    秒。教室内任何人都可在横幅或托盘点击「确认收到」。关闭横幅不算确认。
                  </p>
                )}
              </>
            ) : (
              <p className="note">新建通知时可以预览标题、正文和截止日期。</p>
            )}
          </section>
          {!draft && selected && feed.data && (
            <>
              <Delivery
                devices={feed.data.devices}
                item={selected}
                timeZone={account.timeZone}
                today={api.date}
              />
              {mockMode && classId === 'class-a' && (
                <DeviceDemo
                  device={feed.data.devices[0]}
                  api={api}
                  item={selected}
                  refresh={refresh}
                />
              )}
            </>
          )}
        </div>
      </div>
      {dialog === 'review' && draft && (
        <Modal title={owner ? '确认修改本班通知？' : '核对通知'} onClose={close}>
          <div className="an-confirm">
            <strong>接收班级 · {targets.length} 个</strong>
            <p>{names}</p>
            <Preview value={content(draft)} />
            <p>显示时间 · {range(draft)}</p>
            {draft.priority === 'important' && (
              <p className="note">
                {pinOnly
                  ? '仅修改置顶状态，保留已有确认。'
                  : owner
                    ? '更新后将再次提醒教室并重新收集确认。'
                    : '生效后会额外提醒教室，请核对接收班级。'}
              </p>
            )}
            {targets.length > 1 && (
              <p className="note">发送后各班独立管理，修改或撤回仅影响操作所在的班级。</p>
            )}
            {(stale || noAccess || issue || feed.isError) && (
              <p role="alert" className="error">
                通知、权限或日期有变化，请返回重新核对。
              </p>
            )}
          </div>
          <div className="modal-actions">
            <button autoFocus disabled={submitting} onClick={close}>
              继续编辑
            </button>
            <button
              className="primary"
              disabled={blocked || !!issue}
              onClick={() => send(reviewCommand())}
            >
              {owner ? '确认修改' : '确认发送'}
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'discard' && (
        <Modal title="放弃通知草稿？" onClose={close}>
          <p>尚未发送的内容将丢失。</p>
          <div className="modal-actions">
            <button autoFocus onClick={close}>
              继续编辑
            </button>
            <button
              className="primary"
              onClick={() => {
                update();
                warn('');
                close();
              }}
            >
              确认放弃
            </button>
          </div>
        </Modal>
      )}
      {typeof dialog === 'object' && (
        <Modal title="从本班撤回通知？" onClose={close}>
          <div className="an-confirm">
            <p>撤回「{dialog.title}」后，本班设备下次同步时会移除这条通知，其他班级不受影响。</p>
          </div>
          <div className="modal-actions">
            <button autoFocus disabled={submitting} onClick={close}>
              取消
            </button>
            <button className="primary" disabled={blocked} onClick={() => modify(dialog, false)}>
              确认撤回
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
