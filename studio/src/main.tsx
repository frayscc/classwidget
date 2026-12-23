import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  ArrowLeftRight,
  ArrowRight,
  CalendarDays,
  Check,
  ChevronDown,
  FlaskConical,
  Monitor,
  Save,
  Star,
  UsersRound,
  WifiOff,
} from 'lucide-react';
import {
  ApiError,
  dateLabel,
  errorText,
  mockMode,
  schoolDate,
  planGuard,
  request,
  type Day,
  type Plan,
  type Role,
  type Scenario,
  type Schema,
  type Session,
} from './api';
import { Board } from './board';
import { snapshotLabel, studentLabels, type StudentMap } from './identity';
import { BaselineIcon, Illustration } from './visuals';

import { Modal } from './components';
import { ImpactList, ModeDialog, Rules } from './rules';
import {
  addDays,
  calendarNote,
  impactText,
  modeNames,
  missingLeaderLabel,
  mondayOf,
  previewPlan,
  removalAcknowledgements,
  schoolWeek,
  weekLabel,
  type Impact,
  type Term,
} from './schedule';
import { AccessStatus, Login, Setup, useInstallation } from './auth';
import { SchoolAdmin } from './admin';
import { dutyRecordLabel, Records } from './records';
import { DutyActionModal, type DutyDialog } from './duty-actions';
import { PenaltyModal, type PenaltyEntry } from './penalty';
import { DeviceSettings, RosterSettings } from './class-settings';
import { Counts, DutyMode } from './duty-settings';
import { checkOperation, UncertainOperation, writeClass, type ClassApi } from './class-api';
import { resizePlan } from './schedule';
import { useClassEvents } from './events';
import './v14.css';
import './style.css';
import './management.css';
import { CalendarSettings, SchoolCalendar } from './calendar';
import { Countdowns, type CountdownDraft } from './countdowns';

import { Timetable } from './timetable';
import './calendar.css';
import { Attendance, type AttendanceDraft } from './attendance';
import { leavePeriodLabel } from './api';
import { Announcements, type AnnouncementDraft } from './announcements';
import { Navigation } from './navigation';
import './navigation.css';
import type { TimetableDraft } from './timetable-data';

export type Page =
  | 'attendance'
  | 'announcements'
  | 'schoolCalendar'
  | 'timetable'
  | 'today'
  | 'groups'
  | 'records'
  | 'rules'
  | 'roster'
  | 'calendar'
  | 'countdown'
  | 'devices'
  | 'admin';
const pageNames: Record<Page, string> = {
  attendance: '考勤管理',
  announcements: '班级通知',
  schoolCalendar: '学校校历',
  today: '今日值日',
  timetable: '课程表',
  groups: '分组排班',
  records: '履职与违纪',
  rules: '轮换规则',
  roster: '学生名单',
  calendar: '教学日历',
  countdown: '倒计时',
  devices: '教室设备',
  admin: '学校管理',
};
type Device = Schema<'Devices'>['devices'][number];
type Draft = {
  guard: ReturnType<typeof planGuard>;
  history: { plan: Plan; counterAdjustment?: Schema<'CountAdjust'> }[];
};
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});
const scenarios: Record<Scenario, string> = {
  attendance: '考勤演示',
  normal: '日常值日',
  reassigned: '第3组已履职，现改第1组',
  leave: '计划组长已请假',
  calendar: '周六补双周一 · 周二停课',
  history: '跨日封存与更正',
};
const operationId = () => crypto.randomUUID();
const dayState: Record<Day['state'], string> = {
  scheduled: '已安排',
  unpublished: '尚未发布排班',
  outsideTerm: '学期外',
  rest: '休息日',
  beforeAnchor: '轮换尚未开始',
};
function weekHref(date: string) {
  const monday = mondayOf(date);
  return '/duty/days?from=' + monday + '&to=' + addDays(monday, 6);
}

function App() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState<Page>('today');
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem('studio-sidebar') === 'compact',
  );
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [page]);
  const [scenario, setScenario] = useState<Scenario>(() => {
    const stored = sessionStorage.getItem('studio-scenario');
    return stored && Object.hasOwn(scenarios, stored) ? (stored as Scenario) : 'normal';
  });
  type DemoRole = Role | 'admin';
  const [role, setRole] = useState<DemoRole>(() => {
    const saved = sessionStorage.getItem('studio-role');
    return saved === 'subject' || saved === 'admin' ? saved : 'homeroom';
  });
  const [classId, setClassId] = useState(() => localStorage.getItem('studio-class') ?? 'class-a');
  const [dark, setDark] = useState(() => localStorage.getItem('studio-theme') === 'dark');
  useEffect(() => {
    document.body.classList.toggle('dark', dark);
    localStorage.setItem('studio-theme', dark ? 'dark' : 'light');
  }, [dark]);
  const [countdownEntry, enterCountdown] = useState<{ key: string; id?: string; date?: string }>();
  const [schoolDraft, setSchoolDraft] = useState<Schema<'SchoolCalendar'>>();
  const [calendars, setCalendars] = useState<Record<string, Schema<'Calendar'>>>({});
  const [attendances, setAttendances] = useState<Record<string, AttendanceDraft>>({});
  const [announcements, setAnnouncements] = useState<Record<string, AnnouncementDraft>>({});
  const [countdowns, setCountdowns] = useState<Record<string, CountdownDraft>>({});
  const [timetables, setTimetables] = useState<Record<string, TimetableDraft>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [notice, setNotice] = useState('');
  const [workspaceChange, setWorkspaceChange] = useState<{
    next: () => void;
    signOut: boolean;
  } | null>(null);
  const [demoOpen, setDemoOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => {
    if (!settingsOpen && !demoOpen) return;
    function close(e: KeyboardEvent | PointerEvent) {
      if (
        e instanceof KeyboardEvent
          ? e.key !== 'Escape'
          : (e.target as Element)?.closest?.('.demo-control')
      )
        return;
      setDemoOpen(false);
      setSettingsOpen(false);
    }
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', close);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', close);
    };
  }, [settingsOpen, demoOpen]);
  const installation = useInstallation(scenario);
  const [firstAccount, setFirstAccount] = useState('');
  const [loginOpen, setLoginOpen] = useState(false);
  const [explicit, setExplicit] = useState(
    () => sessionStorage.getItem('studio-explicit-login') === '1',
  );
  const [dutySettings, setDutySettings] = useState<'mode' | 'counts'>();
  const [focusGroup, setFocusGroup] = useState<string>();
  const [captainNotice, setCaptainNotice] = useState<{ groupId: string; removed: boolean }>();
  const [modeDialog, setModeDialog] = useState(false);
  const [publishReview, setPublishReview] = useState<Impact[] | null>(null);
  const [busy, setBusy] = useState(false);
  const sessionKey = ['session', scenario, role, explicit];
  const session = useQuery({
    queryKey: sessionKey,
    enabled: installation.isSuccess && installation.data?.initialized !== false && !loginOpen,
    queryFn: async () => {
      if (mockMode && !explicit)
        return request<Session>(scenario, '/__demo/session?role=' + role, 'POST');
      const account = await request<Schema<'Me'>>(scenario, '/api/v1/me');
      const date = mockMode
        ? (await request<{ date: string }>(scenario, '/__demo/clock')).date
        : schoolDate(account.timeZone);
      return { account, date };
    },
    staleTime: mockMode && !explicit ? Infinity : 0,
    refetchInterval: mockMode && !explicit ? false : 30_000,
    gcTime: 0,
  });
  const account = session.isError ? undefined : session.data?.account;
  const currentClass = account?.classes.find((item) => item.classId === classId);
  useEffect(() => {
    const expired = () => {
      setModeDialog(false);
      setPublishReview(null);
      setDutySettings(undefined);
      setWorkspaceChange(null);
      if (!mockMode || explicit) setLoginOpen(true);
      void queryClient.invalidateQueries({ queryKey: ['session'] });
    };
    window.addEventListener('studio-session-expired', expired);
    const changed = () => {
      if (!mockMode || explicit) void queryClient.invalidateQueries({ queryKey: ['session'] });
    };
    window.addEventListener('studio-capability-changed', changed);
    return () => {
      window.removeEventListener('studio-session-expired', expired);
      window.removeEventListener('studio-capability-changed', changed);
    };
  }, [queryClient, explicit]);
  useEffect(() => {
    const first = account?.classes[0];
    if (first && !currentClass) setClassId(first.classId);
  }, [account, currentClass]);
  const editable = currentClass?.capabilities.includes('edit') ?? false;
  const date = session.data?.date ?? '';
  const key = [scenario, role, classId, account?.teacherId, date] as const;
  const draftKey = [scenario, account?.teacherId, classId].join('/');
  const draft = drafts[draftKey];
  const calendarDraft = editable ? calendars[draftKey] : undefined;
  const announcementPage = page === 'announcements';
  const attendanceDraft = editable ? attendances[draftKey] : undefined;
  const announcementDraft = announcements[draftKey];
  const countdownDraft = editable ? countdowns[draftKey] : undefined;
  const schoolPage = page === 'admin' || page === 'schoolCalendar';
  const calendarPage = page === 'calendar' || page === 'countdown';
  function scopedDraft<T>(set: React.Dispatch<React.SetStateAction<Record<string, T>>>) {
    return (value?: T) =>
      set((prev) => {
        const copy = { ...prev };
        if (value) copy[draftKey] = value;
        else delete copy[draftKey];
        return copy;
      });
  }
  const timetable = editable ? timetables[draftKey] : undefined;
  const currentDraft = draft?.history.at(-1);
  const draftPlan = currentDraft?.plan;
  const counterAdjustment = currentDraft?.counterAdjustment;
  const basePath = '/api/v1/classes/' + classId;
  const record = useQuery({
    queryKey: ['class', ...key],
    enabled: !!currentClass && !announcementPage,
    refetchInterval: mockMode ? false : 60_000,
    queryFn: async () => {
      const [roster, plan, week, calendar] = await Promise.all([
        request<Schema<'Roster'>>(scenario, basePath + '/roster'),
        request<Schema<'PlanState'>>(scenario, basePath + '/duty/plan'),
        request<Schema<'Days'>>(scenario, basePath + weekHref(date)),
        request<Schema<'Calendar'>>(scenario, basePath + '/calendar'),
      ]);
      return {
        roster,
        plan,
        calendar,
        week: week.days,
        today: week.days.find((day) => day.date === date)!,
      };
    },
  });
  const devices = useQuery({
    queryKey: ['devices', ...key],
    enabled: !!currentClass && editable && !announcementPage,
    refetchInterval: 5000,
    queryFn: () => request<Schema<'Devices'>>(scenario, basePath + '/devices'),
  });
  const students = useMemo(
    () => new Map(record.data?.roster.students.map((student) => [student.studentId, student])),
    [record.data],
  );
  const activeCount = record.data?.roster.students.filter((student) => student.active).length ?? 0;
  const csrf = account?.csrfToken;
  const api: ClassApi = { scenario, basePath, csrf, editable, date };
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['class', ...key] }),
      queryClient.invalidateQueries({ queryKey: ['devices', ...key] }),
      queryClient.invalidateQueries({ queryKey: ['records', scenario, basePath] }),
      queryClient.invalidateQueries({ queryKey: ['class-resource', scenario, basePath] }),
    ]);
  useClassEvents(
    currentClass?.classId,
    () => {
      void refresh();
    },
    () => {
      void queryClient.invalidateQueries({ queryKey: ['session'] });
    },
  );
  const source = {
    scenario,
    basePath,
    csrf,
    guard:
      draft?.guard ??
      (record.data
        ? planGuard(record.data.plan.revisions)
        : { rosterRevision: 0, calendarRevision: 0, planRevision: 0 }),
  };
  const save = useMutation({
    mutationFn: async (confirmed: Impact[] | null | string) => {
      if (typeof confirmed === 'string') {
        await checkOperation(api, confirmed);
        return null;
      }
      if (!draft || !draftPlan) return null;
      const preflight = await previewPlan(source, draftPlan, date);
      const issues = preflight.issues.filter(
        (issue) => issue.code === 'GROUP_REMOVED' || issue.code === 'OVERRIDE_REMOVED',
      );
      const fingerprint = (items: Impact[]) =>
        JSON.stringify(items.map((item) => [item.code, item.path, item.message]).sort());
      if (issues.length && (!confirmed || fingerprint(confirmed) !== fingerprint(issues)))
        return issues;
      const body: Schema<'Publish'> = {
        operationId: operationId(),
        guard: draft.guard,
        plan: draftPlan,
        effectiveFrom: date,
        ...removalAcknowledgements(issues),
        ...(counterAdjustment ? { counterAdjustment } : {}),
      };
      await writeClass(api, '/duty/plan', 'PUT', body);
      return null;
    },
    onSuccess: async (issues) => {
      setPublishReview(issues);
      if (issues) return;
      await refresh();
      updateDraft(undefined);
      setNotice('排班已保存，可在今日值日核对教室回执。');
    },
  });
  const sync = useMutation({
    mutationFn: (action: string) => request(scenario, '/__demo/' + action, 'POST'),
    onSettled: refresh,
  });
  const suspended = busy || save.isPending || sync.isPending;
  const hasDraft =
    !!schoolDraft ||
    [drafts, timetables, calendars, countdowns, announcements, attendances].some(
      (map) => Object.keys(map).length > 0,
    );
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 3500);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  useEffect(() => {
    if (!hasDraft) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasDraft]);

  function updateDraft(value: Draft | undefined) {
    setDrafts((prev) => {
      const next = { ...prev };
      if (value) next[draftKey] = value;
      else delete next[draftKey];
      return next;
    });
  }
  function changePlan(plan: Plan, message: string) {
    if (!record.data || JSON.stringify(plan) === JSON.stringify(draftPlan ?? record.data.plan.plan))
      return;
    save.reset();
    updateDraft({
      guard: draft?.guard ?? planGuard(record.data.plan.revisions),
      history: [...(draft?.history ?? []), { plan, counterAdjustment }],
    });
    setNotice(message);
  }
  function incrementLeaders(ids: string[]) {
    if (!record.data || !plan || !editable || suspended || counterAdjustment?.type === 'clear') return;
    const { counts, revisions } = record.data.plan;
    const saved = new Map(counts.map((row) => [row.studentId, row.count]));
    const entries = new Map(counterAdjustment?.entries.map((row) => [row.studentId, row]));
    for (const studentId of new Set(ids)) {
      const previous = entries.get(studentId)?.previous ?? saved.get(studentId) ?? 0;
      const next = (entries.get(studentId)?.next ?? previous) + 1;
      if (!students.get(studentId)?.active || next > 9999) return;
      entries.set(studentId, { studentId, previous, next });
    }
    const adjustment: Schema<'CountAdjust'> = {
      type: 'set',
      counterRevision: counterAdjustment?.counterRevision ?? revisions.counterRevision,
      entries: [...entries.values()],
    };
    save.reset();
    updateDraft({
      guard: source.guard,
      history: [...(draft?.history ?? []), { plan, counterAdjustment: adjustment }],
    });
    setNotice('已为 ' + ids.length + ' 人各增加 1 次，保存排班后生效。');
  }
  function undo() {
    if (!draft) return;
    save.reset();
    updateDraft(
      draft.history.length < 2 ? undefined : { ...draft, history: draft.history.slice(0, -1) },
    );
    setNotice('已撤销上一步。');
  }
  function switchContext(next: () => void, signOut = false) {
    if (
      signOut
        ? hasDraft
        : draft ||
          timetable ||
          calendarDraft ||
          countdownDraft ||
          announcementDraft ||
          attendanceDraft
    )
      setWorkspaceChange({ next, signOut });
    else next();
  }
  function switchDemo(nextScenario: Scenario, nextRole: DemoRole) {
    if (scenario === nextScenario && role === nextRole) return;
    switchContext(() => {
      setNotice('');
      setClassId('class-a');
      setExplicit(false);
      sessionStorage.removeItem('studio-explicit-login');
      setFocusGroup(undefined);
      setPage(
        nextRole === 'admin'
          ? 'schoolCalendar'
          : nextScenario === 'attendance'
            ? 'attendance'
            : 'today',
      );
      setScenario(nextScenario);
      setRole(nextRole);
      sessionStorage.setItem('studio-scenario', nextScenario);
      sessionStorage.setItem('studio-role', nextRole);
      setDemoOpen(false);
      sync.reset();
      save.reset();
    });
  }

  const plan = draftPlan ?? record.data?.plan.plan;
  const device = devices.data?.devices[0];
  const shownCounts = new Map(record.data?.plan.counts.map((row) => [row.studentId, row.count]));
  if (counterAdjustment?.type === 'clear') shownCounts.clear();
  if (counterAdjustment?.type === 'set')
    for (const row of counterAdjustment.entries) shownCounts.set(row.studentId, row.next);
  const countRows = [...shownCounts].map(([studentId, count]) => ({ studentId, count }));
  const readOnly = !!currentClass && !editable;
  const label = pageNames[page];
  const terms = record.data?.calendar.terms ?? [];
  const teachingWeek = date ? schoolWeek(terms, date) : null;
  const schedulePage = page === 'groups' || page === 'rules';
  const logout = useMutation({
    mutationFn: () => request(scenario, '/api/v1/auth/logout', 'POST', undefined, csrf),
    onSuccess: () => {
      setLoginOpen(true);
      setPage('today');
      setDrafts({});
      setTimetables({});
      setSchoolDraft(undefined);
      setCalendars({});
      setCountdowns({});
      setAnnouncements({});
      setAttendances({});
      setExplicit(true);
      sessionStorage.setItem('studio-explicit-login', '1');
      queryClient.removeQueries({ predicate: (item) => item.queryKey[0] !== 'installation' });
    },
  });
  function openLogin() {
    switchContext(() => {
      setLoginOpen(true);
      setExplicit(true);
      sessionStorage.setItem('studio-explicit-login', '1');
      setDemoOpen(false);
    }, true);
  }
  if (installation.isError) {
    return <AccessStatus retry={() => void installation.refetch()} />;
  }
  if (installation.isPending) return <AccessStatus />;
  if (installation.data && !installation.data.initialized) {
    return (
      <Setup
        school={installation.data}
        scenario={scenario}
        onComplete={(school, username) => {
          setFirstAccount(username);
          setLoginOpen(true);
          queryClient.setQueryData(['installation'], school);
        }}
      />
    );
  }
  if (!mockMode && session.isPending && !loginOpen) return <AccessStatus />;
  if (loginOpen || (session.error instanceof ApiError && session.error.status === 401)) {
    return (
      <Login
        scenario={scenario}
        school={installation.data}
        firstAccount={firstAccount}
        onLogin={(value) => {
          setFirstAccount('');
          queryClient.removeQueries({
            predicate: (item) => item.queryKey[0] !== 'session' && item.queryKey[0] !== 'installation',
          });
          queryClient.setQueryData(sessionKey, value);
          setLoginOpen(false);
          setDrafts({});
          setTimetables({});
          setSchoolDraft(undefined);
          setCalendars({});
          setCountdowns({});
          setAnnouncements({});
          setAttendances({});
          setPage('today');
        }}
        onDemo={() => {
          setExplicit(false);
          sessionStorage.removeItem('studio-explicit-login');
          setLoginOpen(false);
        }}
      />
    );
  }
  const initialize = () =>
    changePlan(
      resizePlan(
        { mode: 'weekly', duties: 'fixed', groups: [] },
        'weekly',
        5,
        date,
        'g-' + crypto.randomUUID(),
        {},
      ),
      '已创建五组草稿。',
    );
  function directCaptain(groupId: string) {
    if (draft) {
      setCaptainNotice({
        groupId,
        removed: !plan?.groups.some((group) => group.groupId === groupId),
      });
      return;
    }
    setFocusGroup(groupId);
    setPage('groups');
  }

  return (
    <div className={'shell cw-shell' + (collapsed ? ' cw-compact' : '')}>
      <a href="#workspace" className="skip">
        跳到工作区
      </a>
      <Navigation
        page={page}
        names={pageNames}
        collapsed={collapsed}
        toggle={() => {
          localStorage.setItem('studio-sidebar', collapsed ? 'full' : 'compact');
          setCollapsed(!collapsed);
        }}
        hasClass={!!currentClass}
        admin={!!account?.schoolAdmin}
        editable={editable}
        disabled={suspended}
        user={account?.username}
        role={
          schoolPage && account?.schoolAdmin
            ? '学校管理员'
            : currentClass
              ? readOnly
                ? announcementPage
                  ? '任课教师 · 可发普通通知'
                  : '任课教师 · 只读'
                : currentClass.role === 'coHomeroom'
                  ? '共同班主任'
                  : '班主任'
              : account?.schoolAdmin
                ? '学校管理员'
                : ''
        }
        drafts={{
          groups: !!draft,
          timetable: !!timetable,
          calendar: !!calendarDraft,
          countdown: !!countdownDraft,
          attendance: !!attendanceDraft,
          announcements: !!announcementDraft,
          schoolCalendar: !!schoolDraft,
        }}
        select={(item) => {
          setPage(item);
          setSettingsOpen(false);
          setDemoOpen(false);
          setFocusGroup(undefined);
          setNotice('');
        }}
      />
      <header className="topbar">
        <div className="top">
          <div className="cw-title">
            <div>
              <h1>{label}</h1>
              {!schoolPage && (
                <p>
                  {announcementPage && date
                    ? dateLabel(date, true)
                    : (page === 'timetable' || calendarPage || page === 'attendance') && date
                      ? dateLabel(date, true) + ' · ' + weekLabel(terms, date)
                      : page === 'today'
                        ? date
                          ? dateLabel(date, true) +
                            (record.data ? ' · ' + weekLabel(terms, date) : '')
                          : '正在读取校内日期'
                        : record.data
                          ? currentClass?.name +
                            ' · ' +
                            activeCount +
                            ' 名学生' +
                            (plan
                              ? ' · ' +
                                modeNames[plan.mode] +
                                ' · ' +
                                plan.groups.length +
                                ' 个值日组'
                              : '')
                          : '班级值日安排'}
                </p>
              )}
            </div>
            {page !== 'today' && <Illustration page={page} />}
          </div>
          <div className="top-actions">
            {currentClass && (
              <label className="class-picker">
                <UsersRound size={16} />
                <select
                  aria-label="当前班级"
                  value={classId}
                  disabled={suspended || !session.data}
                  onChange={(e) => {
                    const next = e.target.value;
                    switchContext(() => {
                      setClassId(next);
                      setFocusGroup(undefined);
                      setModeDialog(false);
                      setDutySettings(undefined);
                      setPublishReview(null);
                      localStorage.setItem('studio-class', next);
                      setNotice('');
                      save.reset();
                      sync.reset();
                    });
                  }}
                >
                  {session.data?.account.classes.map((item) => (
                    <option key={item.classId} value={item.classId}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </label>
            )}
            {currentClass && !announcementPage && (
              <span className="top-sync" title={mockMode ? '本地模拟设备回执' : '教室设备回执'}>
                {readOnly
                  ? '回执仅班主任可见'
                  : devices.isError
                    ? '回执读取失败'
                    : devices.isPending
                      ? '读取回执中'
                      : deviceState(device)[1]}
              </span>
            )}
            {mockMode && (
              <div className="demo-control">
                <button
                  className="demo-button"
                  aria-expanded={demoOpen}
                  disabled={suspended}
                  onClick={() => {
                    setDemoOpen(!demoOpen);
                    setSettingsOpen(false);
                  }}
                >
                  <FlaskConical size={17} />
                  演示场景
                  <ChevronDown size={14} />
                </button>
                {demoOpen && (
                  <div className="demo-menu">
                    {(Object.keys(scenarios) as Scenario[]).map((item) => (
                      <button
                        key={item}
                        aria-pressed={scenario === item && role === 'homeroom'}
                        onClick={() => switchDemo(item, 'homeroom')}
                      >
                        {scenarios[item]}
                      </button>
                    ))}
                    <button
                      aria-pressed={role === 'subject'}
                      onClick={() => switchDemo('normal', 'subject')}
                    >
                      任课教师 · 可发普通通知
                    </button>
                    <button
                      aria-pressed={role === 'admin'}
                      onClick={() => switchDemo('normal', 'admin')}
                    >
                      学校管理员
                    </button>
                    <button onClick={openLogin}>登录与激活</button>
                  </div>
                )}
              </div>
            )}
            {!!account && (
              <div className="demo-control">
                <button
                  className="demo-button"
                  disabled={suspended}
                  aria-expanded={settingsOpen}
                  onClick={() => {
                    setSettingsOpen(!settingsOpen);
                    setDemoOpen(false);
                  }}
                >
                  管理
                  <ChevronDown size={14} />
                </button>
                {settingsOpen && (
                  <div className="demo-menu">
                    <span className="cw-session">{account.username}</span>
                    <button
                      disabled={logout.isPending}
                      onClick={() => switchContext(() => logout.mutate(), true)}
                    >
                      退出登录
                    </button>
                  </div>
                )}
              </div>
            )}
            <button className="icon-btn" aria-label="切换明暗主题" onClick={() => setDark(!dark)}>
              <BaselineIcon name={dark ? 'sun' : 'moon'} />
            </button>
          </div>
        </div>
      </header>
      <div className="main-shell">
        <main id="workspace" className="workspace" tabIndex={-1}>
          {schedulePage && (
            <header className="page-heading">
              {page === 'groups' && plan && editable && (
                <button
                  className="btn compact"
                  disabled={suspended}
                  onClick={() => setModeDialog(true)}
                >
                  更改排班方式
                </button>
              )}
              {schedulePage && (
                <span className={'badge ' + (draft ? 'amber' : 'green')}>
                  <span className="dot" />
                  {draft ? '草稿未保存' : record.data?.plan.plan ? '当前已发布' : '尚未发布'}
                </span>
              )}
            </header>
          )}
          {(session.isError || (!announcementPage && record.isError) || logout.isError) && (
            <div className="panel empty" role="alert">
              {errorText(logout.error ?? session.error ?? record.error)}
              <button
                className="btn"
                onClick={() => (session.isError ? session.refetch() : record.refetch())}
              >
                重新加载
              </button>
            </div>
          )}
          {!schoolPage &&
            !announcementPage &&
            !record.data &&
            (session.isPending || (!!currentClass && record.isPending)) &&
            !session.isError &&
            !record.isError && (
              <div className="panel empty" role="status">
                正在加载班级数据…
              </div>
            )}
          {page === 'schoolCalendar' && account?.schoolAdmin && (
            <SchoolCalendar
              key={[scenario, account.teacherId].join('/')}
              api={{ ...api, basePath: '/api/v1/admin', editable: true }}
              draft={schoolDraft}
              update={setSchoolDraft}
              refresh={refresh}
              onBusy={setBusy}
            />
          )}
          {page === 'admin' && account?.schoolAdmin && (
            <SchoolAdmin
              scenario={scenario}
              csrf={account.csrfToken}
              refresh={() => queryClient.invalidateQueries({ queryKey: sessionKey })}
            />
          )}
          {!schoolPage && account && !currentClass && (
            <div className="box empty">
              当前账号没有可访问的班级。
              {account.schoolAdmin && (
                <button onClick={() => setPage('admin')}>打开学校管理</button>
              )}
            </div>
          )}
          {announcementPage && account && currentClass && (
            <Announcements
              key={draftKey}
              api={api}
              account={account}
              classId={classId}
              draft={announcementDraft}
              update={scopedDraft(setAnnouncements)}
              refresh={refresh}
              onBusy={setBusy}
            />
          )}
          {record.data && currentClass && !announcementPage && (
            <>
              {page === 'attendance' && (
                <Attendance
                  key={draftKey}
                  api={api}
                  roster={record.data.roster}
                  terms={terms}
                  timeZone={account!.timeZone}
                  draft={attendanceDraft}
                  update={scopedDraft(setAttendances)}
                  refresh={refresh}
                  onBusy={setBusy}
                />
              )}
              {page === 'timetable' && (
                <Timetable
                  key={draftKey}
                  api={api}
                  calendar={record.data.calendar}
                  refresh={refresh}
                  draft={timetable}
                  update={(next) =>
                    setTimetables((prev) => {
                      const copy = { ...prev };
                      if (next) copy[draftKey] = next;
                      else delete copy[draftKey];
                      return copy;
                    })
                  }
                  onCalendar={() => setPage('calendar')}
                  onBusy={setBusy}
                />
              )}
              {page === 'records' && (
                <Records
                  key={draftKey}
                  api={api}
                  today={record.data.today}
                  plan={record.data.plan.plan}
                  terms={terms}
                  students={students}
                  refresh={refresh}
                />
              )}
              {page === 'roster' && (
                <RosterSettings
                  key={draftKey}
                  api={api}
                  roster={record.data.roster}
                  plan={record.data.plan}
                  refresh={refresh}
                />
              )}
              {page === 'calendar' && (
                <CalendarSettings
                  key={draftKey}
                  api={api}
                  calendar={record.data.calendar}
                  draft={calendarDraft}
                  update={scopedDraft(setCalendars)}
                  refresh={refresh}
                  onBusy={setBusy}
                  countdownDraft={countdownDraft}
                  openCountdown={(entry) => {
                    enterCountdown({ ...entry, key: draftKey });
                    setPage('countdown');
                  }}
                />
              )}
              {page === 'countdown' && (
                <Countdowns
                  key={draftKey}
                  api={api}
                  draft={countdownDraft}
                  update={scopedDraft(setCountdowns)}
                  refresh={refresh}
                  timeZone={account!.timeZone}
                  onBusy={setBusy}
                  entry={countdownEntry?.key === draftKey ? countdownEntry : undefined}
                  consumed={() => enterCountdown(undefined)}
                />
              )}
              {page === 'devices' && editable && (
                <DeviceSettings key={draftKey} api={api} refresh={refresh} />
              )}
            </>
          )}
          {record.data &&
            currentClass &&
            (page === 'today' || schedulePage) &&
            (page === 'today' ? (
              <Today
                key={draftKey}
                today={record.data.today}
                published={record.data.plan.plan}
                penalties={record.data.plan.penalties ?? []}
                goCaptain={directCaptain}
                onRecords={() => setPage('records')}
                week={record.data.week}
                terms={terms}
                onRules={() => {
                  setPage('rules');
                  setNotice('');
                }}
                counts={record.data.plan.counts}
                onGroups={() => {
                  setPage('groups');
                  setNotice('');
                }}
                students={students}
                editable={editable}
                device={device}
                deviceError={devices.isError}
                deviceLoading={editable && devices.isPending}
                simulate={(action) => {
                  sync.mutate(action);
                }}
                syncError={sync.error}
                syncing={sync.isPending}
                scenario={scenario}
                basePath={basePath}
                csrf={csrf}
                refresh={refresh}
                onNotice={setNotice}
                onBusy={setBusy}
              />
            ) : plan ? (
              <>
                {page === 'groups' ? (
                  <>
                    <div className="published-strip">
                      <CalendarDays size={18} />
                      <span>
                        今日已发布{' '}
                        <strong>
                          {record.data.today.group?.name ?? dayState[record.data.today.state]}
                        </strong>
                      </span>
                      <button onClick={() => setPage('today')}>
                        查看今日安排
                        <ArrowRight size={14} />
                      </button>
                    </div>
                    <Board
                      key={draftKey}
                      plan={plan}
                      focusGroup={focusGroup}
                      onFocusHandled={() => setFocusGroup(undefined)}
                      currentWeek={weekLabel(terms, date)}
                      initialParity={teachingWeek?.parity ?? 'odd'}
                      counts={countRows}
                      clearPending={counterAdjustment?.type === 'clear'}
                      onIncrement={incrementLeaders}
                      notice={notice}
                      students={students}
                      editable={editable && !suspended}
                      canUndo={!!draft}
                      onChange={changePlan}
                      onUndo={undo}
                    />
                  </>
                ) : (
                  <>
                    <Rules
                      key={draftKey}
                      plan={plan}
                      published={record.data.plan.plan}
                      terms={terms}
                      date={date}
                      source={source}
                      students={students}
                      draft={!!draft}
                      editable={editable && !suspended}
                      onChange={changePlan}
                      onMode={() => setModeDialog(true)}
                      onGroups={() => setPage('groups')}
                    />
                    <div className="rules-feedback" role="status">
                      {notice}
                    </div>
                    {editable && draft && (
                      <button className="btn text-btn" disabled={suspended} onClick={undo}>
                        撤销一步
                      </button>
                    )}
                  </>
                )}
                {editable && (
                  <div className="management-tools duty-options">
                    <button
                      className="text-btn"
                      disabled={suspended}
                      onClick={() => setDutySettings('mode')}
                    >
                      设置职责方式
                    </button>
                    <button
                      className="text-btn"
                      disabled={suspended}
                      onClick={() => setDutySettings('counts')}
                    >
                      调整组长次数
                    </button>
                    {counterAdjustment && (
                      <span className="label">
                        {counterAdjustment.type === 'clear' ? '清零待保存' : '次数调整待保存'}
                      </span>
                    )}
                  </div>
                )}
                <ScheduleFooter
                  key={draftKey}
                  plan={plan}
                  draft={draft}
                  record={record.data.plan}
                  scenario={scenario}
                  date={date}
                  students={students}
                  basePath={basePath}
                  csrf={csrf}
                  device={device}
                  editable={editable}
                  saving={save.isPending}
                  saveError={save.error}
                  onSave={() =>
                    save.mutate(
                      typeof save.error === 'object' && save.error instanceof UncertainOperation
                        ? save.error.operationId
                        : null,
                    )
                  }
                  discard={() => {
                    updateDraft(undefined);
                    save.reset();
                    setNotice('已放弃草稿。');
                  }}
                />
              </>
            ) : (
              <div className="panel empty">
                <CalendarDays size={25} />
                <strong>这个班级尚未发布排班</strong>
                {editable && <button onClick={initialize}>创建默认五组排班</button>}
              </div>
            ))}
          {page === 'today' && (
            <div className="daily-feedback" role="status">
              {notice}
            </div>
          )}
          <footer className="studio-footer">
            <span>ClassWidget Studio{mockMode ? ' · 本地演示' : ''}</span>
          </footer>
        </main>
      </div>
      {captainNotice && (
        <Modal title="核对组长编辑与草稿" onClose={() => setCaptainNotice(undefined)}>
          <p>
            {captainNotice.removed
              ? '今日值日组已从草稿移除。请核对、撤销或放弃这项草稿修改，再指定正式安排的组长。'
              : '此班已有排班草稿。组长设置将加入现有草稿，发布后才更新今日安排。'}
          </p>
          <div className="modal-actions">
            <button autoFocus onClick={() => setCaptainNotice(undefined)}>
              取消
            </button>
            <button
              className="btn primary"
              onClick={() => {
                if (!captainNotice.removed) setFocusGroup(captainNotice.groupId);
                setPage('groups');
                setCaptainNotice(undefined);
              }}
            >
              查看分组草稿
            </button>
          </div>
        </Modal>
      )}
      {dutySettings === 'mode' && plan && editable && (
        <DutyMode
          plan={plan}
          previous={
            draft?.history
              .map((step) => step.plan)
              .filter((item) => item.duties === 'fixed')
              .at(-1) ??
            (record.data?.plan.plan?.duties === 'fixed' ? record.data.plan.plan : undefined)
          }
          onClose={() => setDutySettings(undefined)}
          onApply={(next) => {
            changePlan(next, '职责方式已加入草稿。');
            setDutySettings(undefined);
          }}
        />
      )}
      {dutySettings === 'counts' && plan && record.data && editable && (
        <Counts
          plan={record.data.plan}
          students={students}
          current={counterAdjustment}
          onClose={() => setDutySettings(undefined)}
          onApply={(adjustment) => {
            const changedPlan = JSON.stringify(plan) !== JSON.stringify(record.data.plan.plan);
            if (JSON.stringify(adjustment) !== JSON.stringify(counterAdjustment)) {
              updateDraft(
                adjustment || changedPlan
                  ? {
                      guard: source.guard,
                      history: [...(draft?.history ?? []), { plan, counterAdjustment: adjustment }],
                    }
                  : undefined,
              );
            }
            save.reset();
            setDutySettings(undefined);
            setNotice('本轮组长次数草稿已更新。');
          }}
        />
      )}
      {modeDialog && plan && record.data && editable && (
        <ModeDialog
          plan={plan}
          published={record.data.plan.plan}
          date={date}
          source={source}
          students={students}
          onClose={() => setModeDialog(false)}
          onApply={(candidate) => {
            changePlan(candidate, '排班方式已应用到草稿。');
            setModeDialog(false);
          }}
        />
      )}
      {publishReview && record.data && (
        <Modal
          title="确认发布影响"
          onClose={() => {
            if (!save.isPending) setPublishReview(null);
          }}
        >
          <p>保存会更新以下安排。历史履职按原记录保留。</p>
          <ImpactList issues={publishReview} published={record.data.plan.plan} />
          {save.isError && (
            <p className="error" role="alert">
              {errorText(save.error)}
            </p>
          )}
          <div className="modal-actions">
            <button
              className="btn"
              autoFocus
              disabled={save.isPending}
              onClick={() => setPublishReview(null)}
            >
              返回草稿
            </button>
            <button
              className="btn primary"
              disabled={save.isPending}
              onClick={() => save.mutate(publishReview)}
            >
              确认影响并保存
            </button>
          </div>
        </Modal>
      )}
      {workspaceChange && (
        <Modal
          title={workspaceChange.signOut ? '放弃所有未保存的草稿？' : '保留当前班级的草稿？'}
          onClose={() => setWorkspaceChange(null)}
        >
          <p>
            {workspaceChange.signOut
              ? '退出或重新登录会清除所有班级的未保存草稿。'
              : '此草稿尚未保存。切换后可以返回原班级继续编辑。'}
          </p>
          <div className="modal-actions">
            <button className="btn" autoFocus onClick={() => setWorkspaceChange(null)}>
              继续编辑
            </button>
            <button
              className="btn primary"
              onClick={() => {
                workspaceChange.next();
                setWorkspaceChange(null);
              }}
            >
              {workspaceChange.signOut ? '放弃草稿并继续' : '保留草稿并切换'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function deviceState(device?: Device) {
  if (!device) return ['neutral', '未绑定教室设备'];
  if (!device.online) return ['amber', '设备离线'];
  if (device.failure) return ['amber', '设备应用失败'];
  if (device.appliedRevision == null) return ['amber', '设备尚未应用'];
  return device.appliedRevision === device.targetRevision
    ? ['green', '设备已应用']
    : ['amber', '设备待应用'];
}

function Today({
  today,
  published,
  penalties,
  goCaptain,
  onRecords,
  week,
  terms,
  onRules,
  counts,
  onGroups,
  students,
  editable,
  device,
  deviceError,
  deviceLoading,
  simulate,
  syncError,
  syncing,
  scenario,
  basePath,
  csrf,
  refresh,
  onNotice,
  onBusy,
}: {
  today: Day;
  published: Plan | null;
  penalties: PenaltyEntry[];
  goCaptain: (groupId: string) => void;
  onRecords: () => void;
  week: Day[];
  terms: Term[];
  onRules: () => void;
  counts: Schema<'PlanState'>['counts'];
  onGroups: () => void;
  students: StudentMap;
  editable: boolean;
  device?: Device;
  deviceError: boolean;
  deviceLoading: boolean;
  simulate: (action: string) => void;
  syncError: unknown;
  syncing: boolean;
  scenario: Scenario;
  basePath: string;
  csrf?: string;
  refresh: () => Promise<unknown>;
  onNotice: (message: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [review, setReview] = useState(false);
  const [daily, setDaily] = useState<DutyDialog | null>(null);
  const [penalty, setPenalty] = useState<PenaltyEntry | 'new' | null>(null);
  const api: ClassApi = { scenario, basePath, csrf, editable, date: today.date };
  const [challenge, setChallenge] = useState<{
    id: string;
    body: Schema<'Confirm'>;
    leavePeriods?: string[];
  }>();
  useEffect(() => {
    if (!editable) {
      setPenalty(null);
      setDaily(null);
      setReview(false);
      setChallenge(undefined);
    }
  }, [editable]);
  const incident = today.service && !today.serviceConfirmed;
  const name = studentLabels(students);
  const leader = today.serviceConfirmed
    ? today.service?.actual
    : today.actualStudentId
      ? students.get(today.actualStudentId)
      : undefined;
  const records = useQuery({
    queryKey: ['records', scenario, basePath, today.termId],
    enabled: !!today.termId,
    queryFn: () =>
      request<Schema<'Records'>>(
        scenario,
        basePath + '/duty/records?termId=' + encodeURIComponent(today.termId!) + '&limit=3',
      ),
  });
  const leave = useQuery({
    queryKey: [
      'leave',
      scenario,
      basePath,
      today.date,
      today.actualStudentId,
      today.guard.leaveRevision,
    ],
    enabled: editable && !!today.actualStudentId && !today.service,
    queryFn: () =>
      request<Schema<'LeaveStatus'>>(
        scenario,
        basePath + '/duty/leave?date=' + today.date + '&studentId=' + today.actualStudentId,
      ),
  });
  const pendingConfirm = useRef<Schema<'Confirm'> | undefined>(undefined);
  const confirm = useMutation({
    mutationFn: (body: Schema<'Confirm'> | string) =>
      typeof body === 'string'
        ? checkOperation(api, body)
        : writeClass(api, '/duty/actions', 'POST', body),
    onMutate: (body) => {
      if (typeof body !== 'string') pendingConfirm.current = body;
      onBusy(true);
    },
    onSuccess: async () => {
      setReview(false);
      setChallenge(undefined);
      onNotice('履职已确认。');
      await refresh();
    },
    onError: (error, body) => {
      const original = typeof body === 'string' ? pendingConfirm.current : body;
      if (error instanceof ApiError && error.challengeId && original)
        setChallenge({ id: error.challengeId, body: original, leavePeriods: error.leavePeriods });
      else {
        setChallenge(undefined);
        void refresh();
      }
    },
    onSettled: () => onBusy(false),
  });
  function submit() {
    if (challenge) {
      confirm.mutate({ ...challenge.body, operationId: operationId(), challengeId: challenge.id });
    } else if (today.group && today.actualStudentId) {
      confirm.mutate({
        type: 'confirm',
        operationId: operationId(),
        date: today.date,
        guard: today.guard,
        groupId: today.group.groupId,
        actualStudentId: today.actualStudentId,
      });
    }
  }
  let status = today.actualStudentId
    ? '待确认履职'
    : missingLeaderLabel(today.members, today.leadership);
  if (today.serviceConfirmed) status = today.service?.automatic ? '已自动确认' : '本组已确认';
  if (incident) status = '本组未确认';
  if (!today.group) status = dayState[today.state];
  const [tone, syncLabel] = deviceState(device);

  return (
    <>
      <div className="today-grid">
        <div className="today-main">
          <section className="box hero today-hero" aria-label="今日已发布安排">
            <Illustration page="today" />
            <div className="hero-copy">
              <div className="hero-top">
                <h2>{today.group?.name ?? dayState[today.state]}</h2>
                {today.group && (
                  <span className={'label ' + (today.serviceConfirmed ? 'ok' : 'warm')}>
                    {status}
                  </span>
                )}
                {today.penalty ? <span className="label warm">罚值 · 不计次</span>
                  : today.source === 'override' && <span className="label">临时换组</span>}
              </div>
              {leader && (
                <div className="hero-leader">
                  <strong>
                    {today.serviceConfirmed ? snapshotLabel(leader) : name(leader.studentId)}
                  </strong>
                  <span>{today.serviceConfirmed ? '实际组长' : '今日带队人选'}</span>
                </div>
              )}
              {leader && (
                <p className="muted">
                  学号 {leader.number} · 本轮已履职{' '}
                  {counts.find((row) => row.studentId === leader.studentId)?.count ?? 0} 次
                </p>
              )}
              {today.penalty ? (
                <p className="muted">沿用 {dateLabel(today.penalty.sourceDate)} 的组长</p>
              ) : today.plannedStudentId && (
                <p className="muted">
                  计划组长{' '}
                  {today.serviceConfirmed && today.service
                    ? snapshotLabel(today.service.planned)
                    : name(today.plannedStudentId)}
                </p>
              )}
              <p className="leave-note">
                {incident
                  ? '今日已有原组履职记录。'
                  : today.serviceConfirmed
                    ? today.service?.automatic ? '18:00 自动确认，可在履职与违纪中更正。' : '履职记录已保存。'
                    : !today.group
                      ? '今日没有可确认的值日安排。'
                      : !today.actualStudentId
                        ? today.members.length
                          ? '请由班主任在分组排班核对组长。'
                          : '请先为值日组分配成员。'
                        : !editable
                          ? '请由班主任核对并确认。'
                          : leave.data?.state === 'present'
                            ? '带队人选已请假' + leavePeriodLabel(leave.data) + '，确认前需要复核。'
                            : leave.data?.state === 'unknown'
                              ? '暂未取得请假信息，请核对实际到岗情况。'
                              : leave.isError
                                ? '请假状态读取失败，请重新加载。'
                                : leave.data
                                  ? '请核对实际到岗情况。'
                                  : '正在核对带队人选请假状态。'}
              </p>
              {today.autoConfirmPending && <p className="muted">{today.penalty ? '18:00 自动确认罚值，不累计组长次数。' : '18:00 按届时带队人自动计次，请假也计入。'}</p>}
              {editable && today.group && !today.service && (
                <button
                  className="btn p"
                  disabled={!today.actualStudentId || !leave.data}
                  onClick={() => {
                    confirm.reset();
                    setReview(true);
                  }}
                >
                  <Check size={17} />
                  确认履职
                </button>
              )}
              {editable && (
                <div className="today-actions">
                  {today.group &&
                    !today.service &&
                    !today.plannedStudentId &&
                    today.leadership === 'fixed' && (
                      <button className="btn" onClick={() => goCaptain(today.group!.groupId)}>
                        去指定组长
                      </button>
                    )}
                  {today.group && today.plannedStudentId && !today.service && !today.penalty && (
                    <button className="btn" onClick={() => setDaily({ kind: 'nominate' })}>
                      安排代班
                    </button>
                  )}
                  {published && !today.penalty && (today.group || today.source === 'override') && (
                    <button className="text-btn" onClick={() => setDaily({ kind: 'override' })}>
                      换组
                    </button>
                  )}
                  {today.termId && (
                    <button className="text-btn" onClick={() => setDaily({ kind: 'skip' })}>
                      登记逃值日
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>
          {incident && (
            <div className="incident">
              <ArrowLeftRight size={19} />
              <div>
                <strong>
                  {today.service?.group.name}已履职 · 实际带队{' '}
                  {today.service && snapshotLabel(today.service.actual)}
                </strong>
                <p>
                  记录保留原组和实际带队人。{today.group?.name}是当前安排，同日无需再次确认履职。
                </p>
              </div>
            </div>
          )}
          <section className="panel roster">
            <div className="section-heading">
              <h2>当日成员</h2>
              <span>{today.members.length} 人</span>
              <button className="text-btn" onClick={onGroups}>
                查看分组 <ArrowRight size={14} />
              </button>
            </div>
            {today.members.length ? (
              <div className="roster-grid people">
                {today.members.map((member) => {
                  const student = students.get(member.studentId);
                  return (
                    <div className="roster-row person" key={member.studentId}>
                      <span className="roster-no">{student?.number}</span>
                      <div>
                        <b title={student?.name}>{student?.name ?? '待安排'}</b>
                        <small className="area">{member.area ?? '待分配'}</small>
                      </div>
                      {member.studentId === today.actualStudentId && (
                        <Star size={13} className="star" aria-label="带队人选" />
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="muted">今日没有值日成员。</p>
            )}
          </section>
        </div>
        <aside className="today-rail" aria-label="本周安排及教室更新">
          <section className="box week-card">
            <div className="section-heading">
              <h2>本周安排</h2>
              {editable && published && (
                <button className="btn compact" onClick={() => setPenalty('new')}>安排罚值</button>
              )}
              <button className="text-btn compact" onClick={onRules}>
                调整规则 <ArrowRight size={14} />
              </button>
            </div>
            {week.map((day) => (
              <div key={day.date} className={'item ' + (day.date === today.date ? 'today' : '')}>
                <span className="roster-no">
                  {'日一二三四五六'[new Date(day.date + 'T00:00:00Z').getUTCDay()]}
                </span>
                <time dateTime={day.date}>{day.date.slice(5).replace('-', '/')}</time>
                <b>{day.group?.name ?? dayState[day.state]}</b>
                <small>
                  {day.penalty
                    ? day.date === today.date ? '今日罚值' : '罚值'
                    : day.date === today.date
                    ? '今天'
                    : day.serviceConfirmed
                      ? '已履职'
                      : calendarNote(terms, day.date)
                        ? calendarNote(terms, day.date)
                        : ''}
                </small>
              </div>
            ))}
            {penalties.map((entry) => (
              <div className="penalty-entry" key={entry.date}>
                <span>{dateLabel(entry.date)} · {entry.group.name}罚值 · {name(entry.penalty.leaderId)}</span>
                {editable && !(entry.date === today.date && today.service) && (
                  <button className="text-btn compact" onClick={() => setPenalty(entry)}>管理罚值</button>
                )}
              </div>
            ))}
          </section>
        </aside>
      </div>
      <div className="today-grid today-bottom">
        <section className="box recent">
          <div className="section-heading">
            <h2>最近记录</h2>
            <button className="text-btn" onClick={onRecords}>
              查看全部 <ArrowRight size={14} />
            </button>
          </div>
          {records.isPending && today.termId ? (
            <p className="muted">正在读取记录…</p>
          ) : records.isError ? (
            <p className="error" role="alert">
              {errorText(records.error)}
            </p>
          ) : !records.data?.items.length ? (
            <p className="muted">本学期暂无记录。</p>
          ) : (
            records.data.items.map((row) => (
              <div className="item" key={row.eventId}>
                <time dateTime={row.date}>{dateLabel(row.date)}</time>
                <span className="label">
                  {dutyRecordLabel(row)}
                </span>
                {row.type === 'confirm' && (
                  <>
                    <b>{snapshotLabel(row.fact.actual)}</b>
                    <span>{row.fact.group.name}</span>
                    {row.reversedBy && <small>已撤销</small>}
                  </>
                )}
                {row.type === 'skip' && (
                  <>
                    <b>{snapshotLabel(row.fact.student)}</b>
                    <span>{row.fact.studentGroup?.name ?? '未分组'}</span>
                    {row.reversedBy && <small>已撤销</small>}
                  </>
                )}
                {'day' in row && <span>{row.day.group?.name ?? dayState[row.day.state]}</span>}
              </div>
            ))
          )}
          {editable &&
            records.data?.items
              .filter(
                (row): row is Schema<'ServiceEvent'> | Schema<'SkipEvent'> =>
                  (row.type === 'confirm' || row.type === 'skip') &&
                  row.date === today.date &&
                  !row.reversedBy,
              )
              .map((row) => (
                <button
                  key={row.eventId}
                  className="text-btn"
                  onClick={() => setDaily({ kind: 'undo', record: row })}
                >
                  撤销{row.type === 'confirm' ? '履职' : '逃值日'} ·{' '}
                  {snapshotLabel(row.type === 'confirm' ? row.fact.actual : row.fact.student)}
                </button>
              ))}
        </section>
        <section className="panel status-card">
          <div className="section-heading">
            <h2>
              <Monitor size={19} /> 教室更新
            </h2>
          </div>
          <span className={'badge ' + tone}>
            <span className="dot" />
            {!editable
              ? '需班主任查看'
              : deviceError
                ? '回执读取失败'
                : deviceLoading
                  ? '正在读取设备回执'
                  : syncLabel}
          </span>
          {device && (
            <>
              <p className="device-name">{device.deviceName}</p>
              <p className="applied-at">
                最近成功应用{' '}
                <time dateTime={device.appliedAt ?? undefined}>
                  {device.appliedAt
                    ? new Intl.DateTimeFormat('zh-CN', {
                        dateStyle: 'short',
                        timeStyle: 'medium',
                        timeZone: 'Asia/Shanghai',
                      }).format(new Date(device.appliedAt))
                    : '暂无成功回执'}
                </time>
              </p>
              <details className="technical">
                <summary>技术详情</summary>
                <div className="revision-row">
                  <span>目标版本</span>
                  <strong>{device.targetRevision}</strong>
                </div>
                <div className="revision-row">
                  <span>已应用版本</span>
                  <strong>{device.appliedRevision ?? '暂无'}</strong>
                </div>
                {device.failure && <small>{device.failure.errorCode}</small>}
              </details>
              {mockMode && (
                <details className="simulator">
                  <summary>模拟设备控制</summary>
                  <div>
                    <button
                      className="btn compact"
                      disabled={
                        !device.online ||
                        syncing ||
                        device.appliedRevision === device.targetRevision
                      }
                      onClick={() => simulate('apply')}
                    >
                      发送应用回执
                    </button>
                    <button
                      className="btn compact"
                      disabled={syncing}
                      onClick={() => simulate(device.online ? 'offline' : 'online')}
                    >
                      <WifiOff size={14} />
                      {device.online ? '设为离线' : '恢复在线'}
                    </button>
                  </div>
                </details>
              )}
            </>
          )}
          {!!syncError && (
            <p className="error" role="alert">
              {errorText(syncError)}
            </p>
          )}
          <small className="simulation-note">
            {editable
              ? mockMode
                ? '教室回执由本地 Mock 设备模拟。'
                : '服务端保存与教室应用分别确认。'
              : '任课账号可查阅值日安排与履职状态。'}
          </small>
        </section>
      </div>
      {penalty && editable && (
        <PenaltyModal
          api={api}
          terms={terms}
          students={students}
          entry={penalty === 'new' ? undefined : penalty}
          refresh={refresh}
          onDone={onNotice}
          onBusy={onBusy}
          onClose={() => setPenalty(null)}
        />
      )}
      {daily && editable && (
        <DutyActionModal
          api={api}
          action={daily}
          today={today}
          plan={published}
          students={students}
          refresh={refresh}
          onClose={() => setDaily(null)}
          onDone={onNotice}
        />
      )}
      {review && editable && (
        <Modal
          title={
            challenge || leave.data?.state === 'present' ? '复核请假后确认履职' : '确认今日履职'
          }
          onClose={() => {
            if (!confirm.isPending) {
              setReview(false);
              setChallenge(undefined);
            }
          }}
        >
          <p>
            {today.group?.name} · 实际带队人 <strong>{name(today.actualStudentId)}</strong>
          </p>
          {today.penalty && <p className="note">本次为罚值，只记录履职，不累计组长次数。</p>}
          {!challenge && leave.data?.state === 'unknown' && (
            <p className="inline-note">请假信息未知。确认前请核对学生实际到岗情况。</p>
          )}
          {(challenge || leave.data?.state === 'present') && (
            <p className="inline-note">
              {leavePeriodLabel(challenge ?? leave.data!)}
              {challenge
                ? '请核实该生确实到岗，再提交履职记录。'
                : '请假记录显示该生已请假。继续后将获取本次复核凭证。'}
            </p>
          )}
          {confirm.error && !(confirm.error instanceof ApiError && confirm.error.challengeId) && (
            <p className="error" role="alert">
              {errorText(confirm.error)}
            </p>
          )}
          <div className="modal-actions">
            <button
              className="btn"
              autoFocus
              disabled={confirm.isPending}
              onClick={() => {
                setReview(false);
                setChallenge(undefined);
              }}
            >
              取消
            </button>
            {confirm.error instanceof UncertainOperation ? (
              <button
                className="btn primary"
                disabled={confirm.isPending}
                onClick={() => confirm.mutate((confirm.error as UncertainOperation).operationId)}
              >
                查询原操作
              </button>
            ) : (
              <button className="btn primary" disabled={confirm.isPending} onClick={submit}>
                {challenge
                  ? '已核实，确认履职'
                  : leave.data?.state === 'present'
                    ? '继续复核'
                    : '确认记录'}
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

function ScheduleFooter({
  plan,
  draft,
  record,
  scenario,
  date,
  students,
  basePath,
  csrf,
  device,
  editable,
  saving,
  saveError,
  onSave,
  discard,
}: {
  plan: Plan;
  draft?: Draft;
  record: Schema<'PlanState'>;
  scenario: Scenario;
  date: string;
  students: StudentMap;
  basePath: string;
  csrf?: string;
  device?: Device;
  editable: boolean;
  saving: boolean;
  saveError: unknown;
  onSave: () => void;
  discard: () => void;
}) {
  const name = studentLabels(students);
  const [modal, setModal] = useState<'preview' | 'discard' | null>(null);
  const preview = useMutation({
    mutationFn: () => {
      if (editable)
        return request<Schema<'Days'>>(
          scenario,
          basePath + '/duty/preview',
          'POST',
          {
            plan,
            guard: draft?.guard ?? planGuard(record.revisions),
            from: date,
          },
          csrf,
        );
      const end = new Date(Date.parse(date) + 9 * 86_400_000).toISOString().slice(0, 10);
      return request<Schema<'Days'>>(scenario, basePath + '/duty/days?from=' + date + '&to=' + end);
    },
  });
  const [tone, status] = deviceState(device);
  return (
    <>
      <div className="schedule-footer">
        <div className="save-state">
          <span className={'save-icon ' + (draft ? 'unsaved' : '')}>
            {draft ? <Save size={18} /> : <Check size={19} />}
          </span>
          <div>
            <strong>{draft ? '草稿尚未保存' : '排班已保存到服务端'}</strong>
            <small>
              {draft ? (
                '保存后更新今日与后续安排'
              ) : editable ? (
                <span className={'text-' + tone}>
                  {status}
                  {mockMode ? ' · 模拟回执' : ''}
                </span>
              ) : (
                '任课教师只读'
              )}
            </small>
          </div>
        </div>
        <div className="footer-actions">
          <button
            className="btn"
            disabled={saving}
            onClick={() => {
              setModal('preview');
              preview.mutate();
            }}
          >
            <CalendarDays size={16} />
            预览未来 10 天
          </button>
          {editable && draft && (
            <button className="btn text-btn" disabled={saving} onClick={() => setModal('discard')}>
              放弃草稿
            </button>
          )}
          {editable && (
            <button className="btn primary" disabled={!draft || saving} onClick={onSave}>
              <Save size={16} />
              {saving
                ? '正在保存'
                : saveError instanceof UncertainOperation
                  ? '查询保存结果'
                  : '保存排班'}
            </button>
          )}
        </div>
      </div>
      {saveError && (
        <p className="error save-error" role="alert">
          {errorText(saveError)}
        </p>
      )}
      {modal === 'preview' && (
        <Modal title="未来 10 天排班" wide onClose={() => setModal(null)}>
          <p className="muted">
            {draft ? '按当前草稿计算，供核对后保存。' : '按已发布排班查看，从校内今天开始。'}
          </p>
          {preview.isPending && <p role="status">正在生成预览…</p>}
          {preview.isError && (
            <p className="error" role="alert">
              {errorText(preview.error)}
            </p>
          )}
          {preview.data && (
            <>
              {!!preview.data.issues.length && (
                <p className="inline-note">
                  请核对影响：
                  {preview.data.issues.map((issue) => impactText(issue, record.plan)).join('、')}
                </p>
              )}
              <div className="preview-grid">
                {preview.data.days.map((day, index) => (
                  <div
                    key={day.date}
                    className={'preview-day ' + (index === 0 ? 'preview-today' : '')}
                  >
                    <span>{dateLabel(day.date)}</span>
                    <strong>{day.group?.name ?? dayState[day.state]}</strong>
                    {day.group && (
                      <span title="计划组长">
                        {day.plannedStudentId
                          ? name(day.plannedStudentId)
                          : missingLeaderLabel(day.members, day.leadership)}
                      </span>
                    )}
                    <small>
                      {day.penalty
                        ? '罚值 · 不计次'
                        : index === 0
                        ? '今天'
                        : day.source === 'makeup'
                          ? '补课日'
                          : day.source === 'override'
                            ? '临时调整'
                            : day.group
                              ? day.members.length + ' 人'
                              : '—'}
                    </small>
                  </div>
                ))}
              </div>
            </>
          )}
          <div className="modal-actions">
            <button className="btn" onClick={() => setModal(null)}>
              关闭预览
            </button>
          </div>
        </Modal>
      )}
      {modal === 'discard' && (
        <Modal title="放弃本班排班草稿？" onClose={() => setModal(null)}>
          <p>草稿内的更改将被清除，页面会恢复到已发布安排。</p>
          <div className="modal-actions">
            <button className="btn" autoFocus onClick={() => setModal(null)}>
              继续编辑
            </button>
            <button
              className="btn primary"
              onClick={() => {
                discard();
                setModal(null);
              }}
            >
              放弃草稿
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <App />
  </QueryClientProvider>,
);
