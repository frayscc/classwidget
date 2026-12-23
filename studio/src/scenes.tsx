import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Box, Check, Download, Trash2, Upload } from 'lucide-react';
import { sceneBytes, validateScene, type Scene, type SceneEntry } from '../../contracts/phase10/scene-model.mjs';
import { errorText, request, type Scenario } from './api';
import { Modal } from './components';
import { drawScene } from './scene-preview';
import './scenes.css';

const path = '/api/v1/scenes';
const effects = { snow: '飘雪', sparkle: '星光', none: '无特效' };
const size = (bytes: number) => (bytes / 1024).toFixed(1) + ' KiB';

function Preview({ scene }: { scene: Scene }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [partial, setPartial] = useState(false);
  useEffect(() => {
    if (ref.current) setPartial(!drawScene(ref.current, scene));
  }, [scene]);
  return (
    <div className={'scene-view ' + scene.effect}>
      <canvas width="600" height="600" role="img" aria-label={scene.name + '静态预览'} ref={ref} />
      <span>{partial ? '场景复杂，仅预览部分物体' : '静态预览'}</span>
    </div>
  );
}

export function SceneLibrary({ scenario, csrf }: { scenario: Scenario; csrf: string }) {
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState('christmas');
  const [draft, setDraft] = useState<Scene>();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [remove, setRemove] = useState<SceneEntry>();
  const [message, setMessage] = useState('');
  const queryKey = ['admin', scenario, csrf, 'scenes'];
  const library = useQuery({
    queryKey,
    queryFn: () => request<{ scenes: SceneEntry[] }>(scenario, path),
    retry: false,
  });
  const list = library.data?.scenes ?? [];
  const chosen = list.find((item) => item.id === selected) ?? list[0];
  const model = useQuery({
    queryKey: [...queryKey, chosen?.id, chosen?.sha256],
    queryFn: async () => validateScene(await request<unknown>(scenario, path + '/' + chosen.id)),
    enabled: !!chosen && !draft,
    retry: false,
  });
  const scene = draft ?? model.data;
  const save = useMutation<SceneEntry | void, Error, Scene | SceneEntry>({
    mutationFn: (action: Scene | SceneEntry) => 'id' in action
      ? request<void>(scenario, path + '/' + action.id, 'DELETE', undefined, csrf)
      : request<SceneEntry>(scenario, path, 'POST', action, csrf),
    onSuccess: async (entry) => {
      await client.invalidateQueries({ queryKey, exact: true });
      setSelected(entry ? entry.id : 'christmas');
      setDraft(undefined);
      setRemove(undefined);
      setMessage(entry ? '已导入，教室端可刷新场景列表。' : '已从场景库删除。');
    },
  });
  const busy = reading || save.isPending;
  function reset() {
    setError('');
    setMessage('');
    setDraft(undefined);
    save.reset();
  }
  async function read(file: File) {
    reset();
    setReading(true);
    try {
      if (!/\.json$/i.test(file.name)) throw Error('请先将场景导出为 .json 文件。');
      if (file.size > sceneBytes) throw Error('文件不能超过 512 KiB，请减少模型细节后重试。');
      let data: unknown;
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        data = JSON.parse(text);
      } catch {
        throw Error('文件无法读取，请检查 JSON 格式和 UTF-8 编码。');
      }
      const candidate = validateScene(data);
      if (list.some((entry) => entry.name === candidate.name))
        throw Error('场景库已有同名场景。请修改文件中的 name 后重试。');
      setDraft(candidate);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  }
  const issue = error || (save.isError && !remove ? errorText(save.error)
    : library.isError ? '场景库暂时不可用，请检查服务端版本或稍后重试。'
    : model.isError && !draft ? '无法预览该场景，请重新加载。' : '');
  return (
    <section className="scene-library" aria-label="动态场景库">
      <div className="scene-detail">
        {scene ? <Preview scene={scene} /> : (
          <div className="scene-view">{issue ? '预览不可用' : '正在加载场景…'}</div>
        )}
        <div className="scene-inspector">
          <div>
            <small>{draft ? '待导入' : chosen?.id === 'christmas' ? '内置场景' : '学校场景'}</small>
            <h2>{scene?.name ?? chosen?.name ?? '动态场景'}</h2>
            {scene && <p>{scene.objects.length} 个物体 · {effects[scene.effect]}</p>}
          </div>
          {draft ? (
            <>
              <p>确认后，能连接校内服务器的人都可下载该文件。请勿包含个人信息。</p>
              <div className="management-tools">
                <button className="btn primary" disabled={busy} onClick={() => save.mutate(draft)}>
                  <Check size={17} />{save.isPending ? '导入中…' : '确认导入'}
                </button>
                <button disabled={busy} onClick={reset}>取消</button>
              </div>
            </>
          ) : (
            <>
              <p>导入后，在教室电脑的动态组件中选择场景。支持 ClassWidget 场景 JSON，最大 512 KiB。</p>
              <div className="management-tools">
                <input hidden ref={input} type="file" accept=".json,application/json" aria-label="场景文件"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void read(file);
                  }}
                />
                <button className="btn primary" disabled={busy || !chosen || list.length >= 64}
                  onClick={() => input.current?.click()}>
                  <Upload size={17} />{reading ? '读取中…' : '导入场景'}
                </button>
                {chosen && <a href={path + '/' + chosen.id} download={chosen.id + '.json'}>
                  <Download size={16} />{chosen.id === 'christmas' ? '下载示例' : '下载文件'}
                </a>}
                {chosen && chosen.id !== 'christmas' && (
                  <button disabled={busy} className="scene-remove" onClick={() => setRemove(chosen)}>
                    <Trash2 size={16} />删除
                  </button>
                )}
              </div>
              {list.length >= 64 && <p>场景库已满，请先删除不再使用的场景。</p>}
            </>
          )}
          {issue && <p role="alert" className="error">{issue}</p>}
          {message && <p role="status" className="ok">{message}</p>}
        </div>
      </div>
      <div className="scene-heading">
        <h3>场景库 · {list.length}</h3>
        <button disabled={busy || !!draft || library.isFetching} onClick={() => {
          reset();
          void client.invalidateQueries({ queryKey });
        }}>刷新</button>
      </div>
      <div className="scene-list">
        {list.map((item) => (
          <button key={item.id} aria-pressed={chosen.id === item.id && !draft}
            disabled={busy || !!draft} onClick={() => { reset(); setSelected(item.id); }}>
            <Box size={21} />
            <span>{item.name}<small>{item.id === 'christmas' ? '内置' : '学校'} · {size(item.size)}</small></span>
            {item.id === chosen.id && !draft && <Check size={17} />}
          </button>
        ))}
      </div>
      {remove && (
        <Modal title="从场景库删除？" onClose={() => { if (!busy) setRemove(undefined); }}>
          <p>删除后，教室电脑将无法再下载「{remove.name}」。如需保留，请先下载文件。</p>
          {save.isError && <p role="alert" className="error">{errorText(save.error)}</p>}
          <div className="modal-actions">
            <button autoFocus disabled={busy} onClick={() => setRemove(undefined)}>取消</button>
            <button className="scene-remove" disabled={busy} onClick={() => save.mutate(remove)}>
              确认删除
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
