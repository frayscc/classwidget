import { useState, type ReactNode } from 'react';
import { Send } from 'lucide-react';
import { Modal } from './components';
import { useClassWrite, WriteStatus } from './class-settings';
import { UncertainOperation, type ClassApi, type Reload } from './class-api';

export type EditorProps<T> = {
  api: ClassApi;
  draft?: T;
  update: (draft?: T) => void;
  refresh: Reload;
  onBusy: (busy: boolean) => void;
};
type SaveProps = Omit<EditorProps<object>, 'update'> & {
  update: () => void;
  school?: boolean;
  stale: boolean;
  issue?: string | null;
  path: '/calendar' | '/countdowns';
  changes: ReactNode;
};
export function CalendarSave({
  draft,
  api,
  path,
  stale,
  school = false,
  issue,
  refresh,
  update,
  onBusy,
  changes,
}: SaveProps) {
  const writer = useClassWrite(api, refresh);
  const [dialog, show] = useState<'check' | 'discard'>();
  const calendar = path === '/calendar';
  const title = school ? '学校校历' : calendar ? '日历' : '倒计时';
  const uncertain = writer.error instanceof UncertainOperation;
  const blocked = !!issue || stale || !draft || writer.isPending || uncertain;
  async function submit(op?: string) {
    if (!api.editable || writer.isPending || (!op && blocked)) return;
    onBusy(true);
    try {
      await writer.mutateAsync(
        op ?? { path, method: 'PUT', body: { ...draft, operationId: crypto.randomUUID() } },
      );
      update();
    } catch {
      await refresh();
    } finally {
      onBusy(false);
      show(undefined);
    }
  }
  if (!api.editable) return null;
  return (
    <div className="box tt-save">
      <div className="tt-controls">
        <span className={'badge ' + (draft ? 'amber' : '')}>
          <span className="dot" />
          {draft ? '草稿未发布' : '当前已保存'}
        </span>
        {uncertain && school ? (
          <p className="error" role="alert">
            未能确认学校校历是否已发布，请重新读取并核实。
            <button
              className="text-btn"
              onClick={async () => {
                await refresh();
                writer.reset();
              }}
            >
              重新读取
            </button>
          </p>
        ) : uncertain ? (
          <WriteStatus error={writer.error} onCheck={submit} />
        ) : stale ? (
          <span role="alert" className="text-amber">
            其他教师已更新{title}，当前草稿已保留。请核对后放弃草稿并重新加载。
          </span>
        ) : issue ? (
          <span role="alert" className="text-amber">
            {issue}
          </span>
        ) : (
          <WriteStatus error={writer.error} saved={!draft && writer.isSuccess} onCheck={submit} />
        )}
        <div className="tt-actions">
          {draft && (
            <button
              type="button"
              onClick={() => show('discard')}
              disabled={writer.isPending || uncertain}
            >
              放弃{title}草稿
            </button>
          )}
          <button type="button" className="primary" disabled={blocked} onClick={() => show('check')}>
            <Send size={16} />
            {school ? '核对并发布学校校历' : calendar ? '核对并保存日历' : '检查并发布'}
          </button>
        </div>
      </div>
      {dialog === 'check' && (
        <Modal
          title={school ? '发布学校校历' : calendar ? '保存教学日历' : '确认发布倒计时？'}
          onClose={() => {
            if (!writer.isPending) show(undefined);
          }}
        >
          {changes}
          {stale && <p className="tt-warning">当前版本已变化，请返回核对。</p>}
          <div className="modal-actions">
            <button autoFocus disabled={writer.isPending} onClick={() => show(undefined)}>
              取消
            </button>
            <button className="primary" disabled={blocked} onClick={() => submit()}>
              {school ? '确认发布学校校历' : calendar ? '确认保存' : '确认发布'}
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'discard' && (
        <Modal
          title={'放弃' + title + '草稿？'}
          onClose={() => {
            if (!writer.isPending) show(undefined);
          }}
        >
          <p>
            {school ? '' : '本班'}未发布的{title}修改将丢失。
          </p>
          <div className="modal-actions">
            <button autoFocus onClick={() => show(undefined)}>
              继续编辑
            </button>
            <button
              className="primary"
              onClick={() => {
                update();
                writer.reset();
                show(undefined);
                void refresh();
              }}
            >
              放弃并重新读取
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
