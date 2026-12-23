import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorText, mockMode, request, type Scenario, type Schema } from './api';
import { SceneLibrary } from './scenes';
import { Modal } from './components';

type Command = { path: string; method?: string; body: unknown };
const roleText = { homeroom: '班主任', coHomeroom: '共同班主任', subject: '任课教师（可发普通通知）' };
const teacherStatus = { active: '已激活', invited: '待激活', disabled: '已停用' };

export function SchoolAdmin({
  scenario,
  csrf,
  refresh,
}: {
  scenario: Scenario;
  csrf: string;
  refresh: () => Promise<unknown>;
}) {
  const client = useQueryClient();
  const [view, setView] = useState<'teachers' | 'classes' | 'scenes'>('teachers');
  const [selected, setSelected] = useState('');
  const [teacher, setTeacher] = useState('');
  const [role, setRole] = useState<Schema<'Assignment'>['role']>('subject');
  const [activation, setActivation] = useState<Schema<'Activation'>>();
  const [confirm, setConfirm] = useState<{ title: string; text: string; command: Command }>();
  const teachers = useQuery({
    queryKey: ['admin', scenario, csrf, 'teachers'],
    queryFn: () => request<Schema<'AdminTeachers'>>(scenario, '/api/v1/admin/teachers'),
  });
  const classes = useQuery({
    queryKey: ['admin', scenario, csrf, 'classes'],
    queryFn: () => request<Schema<'AdminClasses'>>(scenario, '/api/v1/admin/classes'),
  });
  const memberships = useQuery({
    queryKey: ['admin', scenario, csrf, 'members', selected],
    enabled: !!selected,
    queryFn: () =>
      request<Schema<'AdminAssignments'>>(
        scenario,
        '/api/v1/admin/classes/' + encodeURIComponent(selected) + '/members',
      ),
  });
  const mutation = useMutation({
    mutationFn: (command: Command) =>
      request<Schema<'Activation'> | Schema<'Ack'>>(
        scenario,
        command.path,
        command.method ?? 'POST',
        command.body,
        csrf,
      ),
    onSuccess: async (result) => {
      setConfirm(undefined);
      if (result && 'activationCode' in result) setActivation(result);
      await client.invalidateQueries({ queryKey: ['admin', scenario, csrf] });
      await refresh();
    },
  });
  const teacherList = teachers.data?.teachers ?? [];
  const names = new Map(teacherList.map((row) => [row.teacherId, row.name]));
  const id = () => crypto.randomUUID();
  function memberPath(teacherId: string) {
    return (
      '/api/v1/admin/classes/' +
      encodeURIComponent(selected) +
      '/members/' +
      encodeURIComponent(teacherId)
    );
  }
  return (
    <section className="box management">
      <div className="management-tools">
        <button aria-pressed={view === 'teachers'} onClick={() => setView('teachers')}>
          教师账号
        </button>
        <button aria-pressed={view === 'classes'} onClick={() => setView('classes')}>
          班级与任职
        </button>
        {!mockMode && (
          <button aria-pressed={view === 'scenes'} onClick={() => setView('scenes')}>
            动态场景
          </button>
        )}
      </div>
      {(teachers.isError || classes.isError || memberships.isError || mutation.isError) && (
        <p role="alert" className="error">
          {errorText(mutation.error ?? teachers.error ?? classes.error ?? memberships.error)}
        </p>
      )}
      {mutation.isSuccess && !activation && (
        <p role="status" className="ok">
          学校设置已保存。
        </p>
      )}
      {view === 'scenes' ? <SceneLibrary scenario={scenario} csrf={csrf} /> : view === 'teachers' ? (
        <>
          <form
            className="management-tools"
            onSubmit={(e) => {
              e.preventDefault();
              const fields = new FormData(e.currentTarget);
              const form = e.currentTarget;
              mutation.mutate(
                {
                  path: '/api/v1/admin/teachers',
                  body: {
                    operationId: id(),
                    name: String(fields.get('name')).trim(),
                    username: String(fields.get('username')).trim(),
                  },
                },
                { onSuccess: () => form.reset() },
              );
            }}
          >
            <label>
              教师姓名
              <input name="name" required maxLength={100} />
            </label>
            <label>
              账号
              <input name="username" required maxLength={80} />
            </label>
            <button disabled={mutation.isPending}>创建并生成激活码</button>
          </form>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>教师</th>
                  <th>账号</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {teacherList.map((row) => (
                  <tr key={row.teacherId}>
                    <td>{row.name}</td>
                    <td>{row.username}</td>
                    <td>
                      {teacherStatus[row.status]}
                      {row.schoolAdmin ? ' · 学校管理员' : ''}
                    </td>
                    <td>
                      {row.status === 'invited' && (
                        <button
                          className="text-btn"
                          onClick={() =>
                            setConfirm({
                              title: '重发教师激活码',
                              text: '原激活码将立即失效。',
                              command: {
                                path:
                                  '/api/v1/admin/teachers/' +
                                  encodeURIComponent(row.teacherId) +
                                  '/activation',
                                body: { operationId: id() },
                              },
                            })
                          }
                        >
                          重发激活码
                        </button>
                      )}
                      {row.status !== 'disabled' && !row.schoolAdmin && (
                        <button
                          className="text-btn"
                          onClick={() =>
                            setConfirm({
                              title: '停用教师账号',
                              text: '停用 ' + row.name + ' 后，现有会话和班级授权将撤销。',
                              command: {
                                path:
                                  '/api/v1/admin/teachers/' +
                                  encodeURIComponent(row.teacherId) +
                                  '/disable',
                                body: { operationId: id() },
                              },
                            })
                          }
                        >
                          停用
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <>
          <form
            className="management-tools"
            onSubmit={(e) => {
              e.preventDefault();
              const fields = new FormData(e.currentTarget);
              const form = e.currentTarget;
              mutation.mutate(
                {
                  path: '/api/v1/admin/classes',
                  body: { operationId: id(), name: String(fields.get('name')).trim() },
                },
                { onSuccess: () => form.reset() },
              );
            }}
          >
            <label>
              新班级名称
              <input name="name" required maxLength={100} />
            </label>
            <button disabled={mutation.isPending}>创建班级</button>
          </form>
          <form
            className="management-tools"
            onSubmit={(e) => {
              e.preventDefault();
              setConfirm({
                title: '确认班级任职',
                text: (names.get(teacher) ?? '教师') + ' · ' + roleText[role],
                command: {
                  path: memberPath(teacher),
                  method: 'PUT',
                  body: { operationId: id(), role },
                },
              });
            }}
          >
            <label>
              管理班级
              <select
                value={selected}
                required
                onChange={(e) => {
                  setSelected(e.target.value);
                  setTeacher('');
                }}
              >
                <option value="">选择班级</option>
                {classes.data?.classes.map((row) => (
                  <option key={row.classId} value={row.classId}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              教师
              <select
                aria-label="教师"
                value={teacher}
                required
                onChange={(e) => setTeacher(e.target.value)}
              >
                <option value="">选择教师</option>
                {teacherList
                  .filter((row) => row.status !== 'disabled')
                  .map((row) => (
                    <option key={row.teacherId} value={row.teacherId}>
                      {row.name}（{row.username}）
                    </option>
                  ))}
              </select>
            </label>
            <label>
              任职
              <select
                aria-label="任职"
                value={role}
                onChange={(e) => setRole(e.target.value as typeof role)}
              >
                {Object.entries(roleText).map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={!selected || !teacher || mutation.isPending}>设置任职</button>
          </form>
          {!!selected && (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>教师</th>
                    <th>当前任职</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {memberships.data?.members.map((row) => (
                    <tr key={row.teacherId}>
                      <td>{names.get(row.teacherId) ?? row.teacherId}</td>
                      <td>{roleText[row.role]}</td>
                      <td>
                        <button
                          className="text-btn"
                          onClick={() =>
                            setConfirm({
                              title: '移除班级任职',
                              text:
                                '将撤销 ' + (names.get(row.teacherId) ?? '该教师') + ' 对本班的访问。',
                              command: {
                                path: memberPath(row.teacherId),
                                method: 'DELETE',
                                body: { operationId: id() },
                              },
                            })
                          }
                        >
                          移除任职
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {confirm && (
        <Modal title={confirm.title} onClose={() => setConfirm(undefined)}>
          <p>{confirm.text}</p>
          {mutation.isError && (
            <p className="error" role="alert">
              {errorText(mutation.error)}
            </p>
          )}
          <div className="modal-actions">
            <button autoFocus disabled={mutation.isPending} onClick={() => setConfirm(undefined)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate(confirm.command)}
            >
              确认
            </button>
          </div>
        </Modal>
      )}
      {activation && (
        <Modal title="教师激活码" onClose={() => setActivation(undefined)}>
          <p>
            请通过校内安全渠道交给教师。有效至 {new Date(activation.expiresAt).toLocaleString('zh-CN')}。
          </p>
          <label className="field">
            一次性激活码
            <input readOnly value={activation.activationCode} onFocus={(e) => e.target.select()} />
          </label>
          <div className="modal-actions">
            <button onClick={() => setActivation(undefined)}>完成</button>
          </div>
        </Modal>
      )}
    </section>
  );
}
