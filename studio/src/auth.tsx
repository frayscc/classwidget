import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ApiError,
  errorText,
  request,
  schoolDate,
  mockMode,
  type Scenario,
  type Schema,
  type Session,
} from './api';
import { Illustration } from './visuals';
import brand from './assets/classwidget.png';

type Installation = {
  schoolName: string;
  schoolId: string;
  initialized: boolean;
};

const installationPath = '/api/v1/installation';

function checkInstallation(value: Installation): Installation {
  if (
    typeof value?.initialized !== 'boolean' ||
    typeof value.schoolId !== 'string' || !value.schoolId ||
    typeof value.schoolName !== 'string' || !value.schoolName
  ) throw new Error('Invalid installation status');
  return value;
}

export function useInstallation(scenario: Scenario) {
  return useQuery({
    queryKey: ['installation'],
    queryFn: async () => {
      if (mockMode) return null;
      try {
        return checkInstallation(await request<Installation>(scenario, installationPath));
      } catch (err) {
        // Phase 16 has no installation endpoint and requires manual school ID entry.
        if (err instanceof ApiError && (err.status === 404 || err.status === 405)) return null;
        throw err;
      }
    },
    staleTime: Infinity,
  });
}

function AccessPanel({ children }: { children: ReactNode }) {
  return (
    <main className="login-page">
      <section className="box">
        <div className="brand">
          <img src={brand} alt="" />
          ClassWidget <small>Studio</small>
        </div>
        {children}
      </section>
    </main>
  );
}

export function AccessStatus({ retry }: { retry?: () => void }) {
  return (
    <AccessPanel>
      {retry ? (
        <>
          <p className="error" role="alert">暂时无法读取学校信息，请检查服务连接。</p>
          <button className="btn primary" onClick={retry}>重新连接</button>
        </>
      ) : <p className="muted" role="status">正在连接学校工作空间…</p>}
    </AccessPanel>
  );
}

function School({ school, setup = false }: { school: Installation; setup?: boolean }) {
  return (
    <div className="access-school">
      <Illustration page="admin" />
      <div>
        <strong>{school.schoolName}</strong>
        {setup && <p className="muted">学校 ID　{school.schoolId}</p>}
      </div>
    </div>
  );
}

export function Setup({
  scenario,
  school,
  onComplete,
}: {
  scenario: Scenario;
  school: Installation;
  onComplete: (school: Installation, username: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || uncertain) return;
    const form = e.currentTarget;
    const fields = new FormData(form);
    const username = String(fields.get('username')).trim();
    const token = String(fields.get('token')).trim();
    const password = String(fields.get('password'));
    if (token.length < 12) return setError('初始化码至少需要 12 位。');
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(username))
      return setError('管理员账号只能包含英文字母、数字、点、短横线和下划线。');
    if (password.trim().length < 12) return setError('密码至少需要 12 位，不计首尾空格。');
    if (password === token) return setError('管理员密码必须与初始化码不同。');
    if (password !== fields.get('confirm')) {
      setError('两次密码不一致，请重新确认。');
      form.querySelector<HTMLInputElement>('[name=confirm]')?.focus();
      return;
    }
    setBusy(true);
    setError('');
    try {
      // Send the one-time credential directly. Never put it in the query cache.
      const result = checkInstallation(await request<Installation>(
        scenario, installationPath, 'POST', { token, username, password },
      ));
      if (!result.initialized || result.schoolId !== school.schoolId)
        throw new Error('Unexpected installation status');
      form.reset();
      onComplete(result, username);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        form.reset();
        setUncertain(true);
        setError('学校已经完成设置，请转到登录页。');
      } else if (err instanceof ApiError && err.code === 'INVALID_SETUP_TOKEN') {
        setError('初始化码无效，请核对服务器 .env 中的 CW_SETUP_TOKEN。');
        form.querySelector<HTMLInputElement>('[name=token]')?.select();
      } else if (err instanceof ApiError && err.status === 422) {
        setError('请检查管理员账号、密码和初始化码。');
      } else if (err instanceof ApiError && err.status === 429) {
        setError('尝试次数过多，请稍后再试。');
      } else {
        setUncertain(true);
        setError('暂时无法确认设置结果，请重新读取学校状态。');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <AccessPanel>
      <h1>创建学校管理员</h1>
      <School school={school} setup />
      <form onSubmit={submit}>
        {!uncertain && (
          <>
            <label className="field">
              初始化码
              <input
                name="token"
                type="password"
                autoComplete="off"
                aria-describedby="token-note"
                required
                minLength={12}
                maxLength={256}
              />
            </label>
            <p className="muted access-note" id="token-note">请填写服务器 <code>.env</code> 中的 <code>CW_SETUP_TOKEN</code>，仅首次设置时使用。</p>
            <label className="field">
              管理员账号
              <input name="username" autoComplete="username" required maxLength={80} defaultValue="admin" />
            </label>
            <label className="field">
              设置密码
              <input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} placeholder="12 至 128 位" />
            </label>
            <label className="field">
              确认密码
              <input name="confirm" type="password" autoComplete="new-password" required minLength={12} maxLength={128} />
            </label>
          </>
        )}
        {error && <p role="alert" className="error">{error}</p>}
        {uncertain ? (
          <button type="button" className="btn primary" onClick={() => window.location.reload()}>重新读取学校状态</button>
        ) : (
          <button className="btn primary" disabled={busy}>{busy ? '正在创建…' : '创建管理员'}</button>
        )}
      </form>
    </AccessPanel>
  );
}

export function Login({
  scenario,
  school,
  firstAccount,
  onLogin,
  onDemo,
}: {
  scenario: Scenario;
  school: Installation | null;
  firstAccount: string;
  onLogin: (session: Session) => void;
  onDemo: () => void;
}) {
  const [activation, setActivation] = useState(false);
  const login = useMutation({
    gcTime: 0,
    mutationFn: async (fields: FormData) => {
      const body = {
        schoolId: school?.schoolId ?? String(fields.get('school')).trim(),
        username: String(fields.get('username')).trim(),
        password: String(fields.get('password')),
        ...(activation ? { activationCode: String(fields.get('code')).trim() } : {}),
      };
      const account = await request<Schema<'Me'>>(
        scenario,
        '/api/v1/auth/' + (activation ? 'activate' : 'login'),
        'POST',
        body,
      );
      const date = mockMode
        ? await request<{ date: string }>(scenario, '/__demo/clock').then((value) => value.date)
        : schoolDate(account.timeZone);
      return { account, date };
    },
    onSuccess: onLogin,
  });
  return (
    <AccessPanel>
      <h1>{activation ? '首次激活' : '登录学校工作空间'}</h1>
      {school && <School school={school} />}
      {firstAccount && !activation && (
        <p role="status" className="access-success">管理员已创建，请使用刚设置的密码登录。</p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          login.mutate(new FormData(e.currentTarget));
        }}
      >
        {!school && (
          <label className="field">
            学校 ID
            <input name="school" required maxLength={128} defaultValue={mockMode ? 'demo-school' : ''} />
          </label>
        )}
        <label className="field">
          教师账号
          <input name="username" autoComplete="username" required maxLength={128} defaultValue={firstAccount} />
        </label>
        {activation && (
          <label className="field">
            激活码
            <input name="code" autoComplete="one-time-code" required maxLength={512} />
          </label>
        )}
        <label className="field">
          {activation ? '设置密码' : '密码'}
          <input
            key={activation ? 'new' : 'existing'}
            name="password"
            type="password"
            minLength={12}
            maxLength={128}
            required
            autoComplete={activation ? 'new-password' : 'current-password'}
          />
        </label>
        {login.isError && (
          <p className="error" role="alert">
            {errorText(login.error)}
          </p>
        )}
        <button className="btn primary" disabled={login.isPending}>
          {activation ? '激活并登录' : '登录'}
        </button>
      </form>
      <div className="modal-actions">
        {mockMode && (
          <button className="text-btn" onClick={onDemo} disabled={login.isPending}>
            返回演示
          </button>
        )}
        <button
          className="text-btn"
          onClick={() => {
            setActivation(!activation);
            login.reset();
          }}
          disabled={login.isPending}
        >
          {activation ? '已有账号' : '使用激活码'}
        </button>
      </div>
    </AccessPanel>
  );
}
