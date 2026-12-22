import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errorText, mockMode, request, type Schema } from './api';
import {
  checkOperation,
  UncertainOperation,
  useClassQuery,
  writeClass,
  type ClassApi,
  type Reload,
} from './class-api';
import { Modal } from './components';

type Write = { path: string; method?: string; body: { operationId: string } };
const id = () => crypto.randomUUID();
export function useClassWrite(api: ClassApi, refresh: Reload) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (command: Write | string) =>
      typeof command === 'string'
        ? checkOperation(api, command)
        : writeClass(api, command.path, command.method ?? 'POST', command.body),
    onSuccess: async () => {
      await refresh();
      await queryClient.invalidateQueries({
        queryKey: ['class-resource', api.scenario, api.basePath],
      });
    },
  });
}

export function WriteStatus({
  error,
  saved,
  onCheck,
}: {
  error: unknown;
  saved?: boolean;
  onCheck?: (id: string) => void;
}) {
  return (
    <>
      {!!error && (
        <p role="alert" className="error">
          {errorText(error)}
          {error instanceof UncertainOperation && onCheck && (
            <button className="text-btn" onClick={() => onCheck(error.operationId)}>
              查询原操作
            </button>
          )}
        </p>
      )}
      {saved && (
        <p role="status" className="ok">
          已保存到服务端。
        </p>
      )}
    </>
  );
}

export function RosterSettings({
  api,
  roster,
  plan,
  refresh,
}: {
  api: ClassApi;
  roster: Schema<'Roster'>;
  plan: Schema<'PlanState'>;
  refresh: Reload;
}) {
  const [draft, setDraft] = useState<Schema<'Roster'> | null>(null);
  const [query, setQuery] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [input, setInput] = useState('');
  const [importError, setImportError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const rows = draft?.students ?? roster.students;
  const exportPlan = useMutation({
    mutationFn: () => request<Schema<'Export'>>(api.scenario, api.basePath + '/export'),
    onSuccess: (data) => {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = 'classwidget-' + data.classId + '.json';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  });
  const writer = useClassWrite(api, refresh);
  function update(students: Schema<'Student'>[]) {
    writer.reset();
    setDraft({ rosterRevision: draft?.rosterRevision ?? roster.rosterRevision, students });
  }
  function change(studentId: string, values: Partial<Schema<'Student'>>) {
    update(rows.map((row) => (row.studentId === studentId ? { ...row, ...values } : row)));
  }
  function stageImport() {
    try {
      const raw: unknown = input.trim().startsWith('[')
        ? JSON.parse(input)
        : input
            .trim()
            .split(/\r?\n/)
            .map((line) => {
              const [number, name, ...extra] = line.split('\t');
              if (extra.length) throw Error('每行仅填写学号和姓名两列。');
              return { number, name };
            });
      if (!Array.isArray(raw) || !raw.length) throw Error('请提供至少一名学生。');
      const seen = new Set(rows.map((row) => row.number));
      const incoming = raw.map((row: { number?: unknown; name?: unknown }, i) => {
        if (
          !row ||
          typeof row.number !== 'string' ||
          typeof row.name !== 'string' ||
          !row.number.trim() ||
          !row.name.trim() ||
          row.number.trim().length > 48 ||
          row.name.trim().length > 100
        )
          throw Error('第 ' + (i + 1) + ' 行的学号和姓名需为有效文本。');
        const number = row.number.trim();
        if (seen.has(number)) throw Error('学号 ' + number + ' 已存在。请先核对原名单中的身份。');
        seen.add(number);
        return { studentId: id(), number, name: row.name.trim(), active: true };
      });
      update([...rows, ...incoming]);
      setShowImport(false);
      setInput('');
    } catch (error) {
      setImportError(error instanceof Error ? error.message : '名单格式无效。');
    }
  }
  const assigned = new Set(
    plan.plan?.groups.flatMap((group) => group.members.map((member) => member.studentId)),
  );
  return (
    <section className="box management">
      <div className="section-heading">
        <h2>学生名单</h2>
        <span>{rows.filter((row) => row.active).length} 人在班</span>
      </div>
      <div className="management-tools">
        {api.editable && (
          <button disabled={exportPlan.isPending} onClick={() => exportPlan.mutate()}>
            导出班级资料
          </button>
        )}
        {exportPlan.isError && (
          <span className="error" role="alert">
            {errorText(exportPlan.error)}
          </span>
        )}
        <input
          aria-label="查找名单学生"
          placeholder="查学号或姓名"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {api.editable && (
          <>
            <button
              onClick={() =>
                update([...rows, { studentId: id(), number: '', name: '', active: true }])
              }
            >
              添加学生
            </button>
            <button
              onClick={() => {
                setImportError('');
                setShowImport(true);
              }}
            >
              导入名单
            </button>
            {draft && (
              <button
                className="text-btn"
                disabled={writer.isPending}
                onClick={() => {
                  setDraft(null);
                  writer.reset();
                }}
              >
                放弃名单草稿
              </button>
            )}
          </>
        )}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setConfirm(true);
        }}
      >
        <div className="table-scroll roster-table">
          <table>
            <thead>
              <tr>
                <th>学号</th>
                <th>姓名</th>
                <th>在班状态</th>
              </tr>
            </thead>
            <tbody>
              {rows
                .filter(
                  (row) => !row.number || row.number.includes(query) || row.name.includes(query),
                )
                .map((row) => (
                  <tr key={row.studentId}>
                    <td>
                      {api.editable ? (
                        <input
                          aria-label={'学号 ' + (row.number || '新学生')}
                          value={row.number}
                          maxLength={48}
                          required
                          onChange={(e) => change(row.studentId, { number: e.target.value })}
                        />
                      ) : (
                        row.number
                      )}
                    </td>
                    <td>
                      {api.editable ? (
                        <input
                          aria-label={'姓名 ' + (row.number || '新学生')}
                          value={row.name}
                          maxLength={100}
                          required
                          onChange={(e) => change(row.studentId, { name: e.target.value })}
                        />
                      ) : (
                        row.name
                      )}
                    </td>
                    <td>
                      {api.editable ? (
                        <label>
                          <input
                            aria-label={'在班 ' + (row.number || '新学生')}
                            type="checkbox"
                            checked={row.active}
                            disabled={assigned.has(row.studentId)}
                            onChange={(e) => change(row.studentId, { active: e.target.checked })}
                          />
                          在班
                          {assigned.has(row.studentId) && (
                            <small> · 停用前需在排班中移出并清除未分组职责</small>
                          )}
                        </label>
                      ) : row.active ? (
                        '在班'
                      ) : (
                        '已离班'
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        {api.editable && (
          <div className="modal-actions">
            <button
              className="btn primary"
              disabled={
                !draft ||
                writer.isPending ||
                rows.some((row) => !row.name.trim() || !row.number.trim()) ||
                new Set(rows.filter((row) => row.active).map((row) => row.number.trim())).size !==
                  rows.filter((row) => row.active).length
              }
            >
              核对并保存名单
            </button>
          </div>
        )}
      </form>
      <WriteStatus
        error={writer.error}
        saved={writer.isSuccess}
        onCheck={(operation) => writer.mutate(operation, { onSuccess: () => setDraft(null) })}
      />
      {showImport && (
        <Modal title="导入学生名单" wide onClose={() => setShowImport(false)}>
          <p>
            本次仅新增身份。可粘贴制表符分隔的学号与姓名，或导入包含 number、name 的 JSON
            数组。学号使用字符串保留前导零。
          </p>
          <label className="field">
            名单内容
            <textarea rows={8} value={input} onChange={(e) => setInput(e.target.value)} />
          </label>
          <input
            type="file"
            aria-label="选择名单文件"
            accept=".json,.tsv,.txt"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (file) {
                try {
                  setInput(await file.text());
                } catch {
                  setImportError('无法读取名单文件。');
                }
              }
            }}
          />
          {importError && (
            <p className="error" role="alert">
              {importError}
            </p>
          )}
          <div className="modal-actions">
            <button onClick={() => setShowImport(false)}>取消</button>
            <button className="btn primary" onClick={stageImport}>
              加入名单草稿
            </button>
          </div>
        </Modal>
      )}
      {confirm && draft && (
        <Modal title="保存班级名单" onClose={() => setConfirm(false)}>
          <p>
            将保存 {rows.length} 个学生身份，其中 {rows.filter((row) => row.active).length}{' '}
            人在班。现有身份沿用原学生 ID。
          </p>
          <div className="modal-actions">
            <button autoFocus onClick={() => setConfirm(false)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={writer.isPending}
              onClick={() => {
                const body: Schema<'RosterWrite'> = {
                  operationId: id(),
                  rosterRevision: draft.rosterRevision,
                  students: rows.map((row) => ({
                    ...row,
                    number: row.number.trim(),
                    name: row.name.trim(),
                  })),
                };
                writer.mutate(
                  { path: '/roster', method: 'PUT', body },
                  {
                    onSuccess: () => {
                      setDraft(null);
                      setConfirm(false);
                    },
                    onError: () => setConfirm(false),
                  },
                );
              }}
            >
              确认保存
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

export function DeviceSettings({ api, refresh }: { api: ClassApi; refresh: Reload }) {
  const devices = useClassQuery<Schema<'Devices'>>(api, '/devices', api.editable, 5000);
  const [code, setCode] = useState('');
  const [pending, setPending] = useState<{ code: string; device: Schema<'PairingCandidate'> }>();
  const [revoke, setRevoke] = useState<Schema<'DeviceState'>>();
  const mutation = useClassWrite(api, refresh);
  const lookup = useMutation({
    mutationFn: (code: string) =>
      request<Schema<'PairingCandidate'>>(
        api.scenario,
        api.basePath + '/pairings/lookup',
        'POST',
        { code },
        api.csrf,
      ),
    onSuccess: (device, code) => setPending({ device, code }),
  });
  const demoPair = useMutation({
    mutationFn: (action: 'start-pairing' | 'finish-pairing') =>
      request<{ code?: string }>(api.scenario, '/__demo/' + action, 'POST'),
    onSuccess: (result) => {
      if (result.code) setCode(result.code);
      void devices.refetch();
    },
  });
  const rows = devices.data?.devices ?? [];
  return (
    <section className="box management">
      <h2>教室设备</h2>
      <form
        className="management-tools"
        onSubmit={(e) => {
          e.preventDefault();
          lookup.mutate(code.trim().toUpperCase());
        }}
      >
        <label>
          设备展示码
          <input value={code} maxLength={12} required onChange={(e) => setCode(e.target.value)} />
        </label>
        <button disabled={lookup.isPending}>核对配对设备</button>
      </form>
      <p className="muted">在教室设备上发起配对，再核对屏幕展示码和设备名称。</p>
      {mockMode && (
        <details>
          <summary>模拟教室端</summary>
          <div className="management-tools">
            <button onClick={() => demoPair.mutate('start-pairing')} disabled={demoPair.isPending}>
              生成模拟展示码
            </button>
            <button onClick={() => demoPair.mutate('finish-pairing')} disabled={demoPair.isPending}>
              模拟教室领取绑定
            </button>
          </div>
        </details>
      )}
      <WriteStatus error={lookup.error ?? devices.error ?? demoPair.error} />
      {!rows.length && devices.isSuccess && <p>当前没有已绑定设备。</p>}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>设备</th>
              <th>状态</th>
              <th>已应用 / 目标版本</th>
              <th>最近回执</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.deviceId}>
                <td>{row.deviceName}</td>
                <td>
                  {!row.online
                    ? '离线'
                    : row.failure
                      ? '应用失败'
                      : row.appliedRevision === row.targetRevision
                        ? '已应用'
                        : '待应用'}
                  {row.failure && <small>{row.failure.errorCode}</small>}
                </td>
                <td>
                  {row.appliedRevision ?? '—'} / {row.targetRevision}
                </td>
                <td>{row.appliedAt ? new Date(row.appliedAt).toLocaleString('zh-CN') : '暂无'}</td>
                <td>
                  <button className="text-btn" onClick={() => setRevoke(row)}>
                    解除绑定
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {devices.data && (
        <p className="inline-note">
          {devices.data.attendanceEnabled
            ? '已启用平台考勤，值日请假核验使用「考勤管理」中的上午、下午记录。'
            : '尚未启用平台考勤。请在「考勤管理」核对班级名单并启用，教室端联网解锁后即可登记。'}
        </p>
      )}
      <WriteStatus
        error={mutation.error}
        saved={mutation.isSuccess}
        onCheck={(operation) => mutation.mutate(operation)}
      />
      {pending && (
        <Modal title="确认绑定教室设备" onClose={() => setPending(undefined)}>
          <p>
            设备 <strong>{pending.device.deviceName}</strong>
            <br />
            展示码 {pending.code} · 有效至{' '}
            {new Date(pending.device.expiresAt).toLocaleTimeString('zh-CN')}
          </p>
          <WriteStatus error={mutation.error} />
          <div className="modal-actions">
            <button autoFocus onClick={() => setPending(undefined)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={mutation.isPending}
              onClick={() =>
                mutation.mutate(
                  {
                    path: '/pairings/approve',
                    body: {
                      operationId: id(),
                      code: pending.code,
                      expectedDeviceName: pending.device.deviceName,
                    } as Schema<'PairingApproval'>,
                  },
                  {
                    onSuccess: () => {
                      setPending(undefined);
                      setCode('');
                    },
                  },
                )
              }
            >
              确认批准
            </button>
          </div>
        </Modal>
      )}
      {revoke && (
        <Modal title="解除教室绑定" onClose={() => setRevoke(undefined)}>
          <p>{revoke.deviceName} 将无法取得本班的新安排。已有教室缓存按宿主策略处理。</p>
          <WriteStatus error={mutation.error} />
          <div className="modal-actions">
            <button autoFocus onClick={() => setRevoke(undefined)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={mutation.isPending}
              onClick={() =>
                mutation.mutate(
                  {
                    path: '/devices/' + encodeURIComponent(revoke.deviceId) + '/revoke',
                    body: { operationId: id() },
                  },
                  { onSuccess: () => setRevoke(undefined) },
                )
              }
            >
              确认解除
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
