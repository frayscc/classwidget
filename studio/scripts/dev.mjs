import { listenLoopback, loopbackPort } from './loopback-port.mjs';
import { build, preview } from 'vite';
import { sampleData } from '../../src/schedule/defaults.ts';
import { createMock, digest } from '../../contracts/phase10/mock.mjs';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';

const fixture = JSON.parse(
  readFileSync(new URL('../../contracts/phase10/fixtures/campus.json', import.meta.url)),
);
const date = fixture.clock.slice(0, 10);
const classPath = '/classes/class-a';
const operationId = () => crypto.randomUUID();
const names =
  '沈书妍 林浩宇 周若曦 陈子墨 唐语桐 徐嘉禾 许星辰 何沐阳 罗一诺 宋知远 梁芷晴 顾承安 程雨萱 江亦辰 白思齐 叶梓涵 韩之言 苏雨澄 高亦航 蒋诗雅 傅云舒 郑宛宁 彭子睿 蔡清越 马嘉乐 谢闻溪 袁乐言 魏舒然 邵安琪 钱景行 朱可欣 方明轩 赵以宁 孙洛川 钱青禾 吴映雪 周怀瑾 郑宜秋 陆清和 夏乐宁 章芮欣 沈怀序 林向晨 裴梦琪 顾南星'.split(
    ' ',
  );
const areas = [
  '扫地',
  '扫地',
  '拖地',
  '拖地',
  '擦黑板',
  '擦讲台',
  '整理课桌',
  '整理课桌',
  '倒垃圾',
  '检查门窗',
];
const plan = structuredClone(fixture.plans.weekly);
plan.groups[2].members.push({ studentId: 'a-48', area: '检查门窗' });
plan.groups[3].members.push({ studentId: 'a-49', area: '检查门窗' });
for (const group of plan.groups)
  group.members.forEach((member, i) => {
    member.area = areas[i];
  });

async function setup(scenario) {
  const clock = Date.parse(fixture.clock);
  let offset = 0;
  let online = true;
  const mock = createMock({ now: () => clock + offset });
  await listenLoopback(mock.server);
  const origin = 'http://127.0.0.1:' + mock.server.address().port;

  async function send(path, body, identity = {}, method = body ? 'POST' : 'GET') {
    const res = await fetch(origin + '/api/v1' + path, {
      method,
      headers: { Origin: origin, ...identity, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw Error(path + ' ' + JSON.stringify(data));
    return { data, cookie: res.headers.get('Set-Cookie') };
  }
  async function login(role) {
    const { username, password } = fixture.credentials[role];
    return send('/auth/login', { schoolId: fixture.school.schoolId, username, password });
  }
  const identity = ({ data, cookie }) => ({
    Cookie: cookie.split(';')[0],
    'X-CSRF-Token': data.csrfToken,
  });
  const teacherSession = await login('homeroom');
  const teacher = identity(teacherSession);
  const admin = identity(await login('schoolAdmin'));
  await send(
    '/admin/classes/class-b/members/' + teacherSession.data.teacherId,
    { operationId: operationId(), role: 'subject' },
    admin,
    'PUT',
  );

  const { data: roster } = await send(classPath + '/roster', undefined, teacher);
  let nextName = 0;
  const students = roster.students.map((student) => ({
    ...student,
    name: student.name.startsWith('虚构学生') ? (names[nextName++] ?? student.name) : student.name,
  }));
  await send(
    classPath + '/roster',
    { operationId: operationId(), rosterRevision: roster.rosterRevision, students },
    teacher,
    'PUT',
  );
  if (scenario === 'calendar') {
    const { data: calendar } = await send(classPath + '/calendar', undefined, teacher);
    const terms = structuredClone(calendar.terms);
    terms[0].exceptions.push(
      { date: '2026-12-19', type: 'makeup', sourceWeekday: 1, sourceParity: 'even' },
      { date: '2026-12-22', type: 'cancel' },
    );
    await send(
      classPath + '/calendar',
      { operationId: operationId(), calendarRevision: calendar.calendarRevision, terms },
      teacher,
      'PUT',
    );
  }

  const {
    data: {
      revisions: { rosterRevision, calendarRevision, planRevision },
    },
  } = await send(classPath + '/duty/plan', undefined, teacher);
  await send(
    classPath + '/duty/plan',
    {
      operationId: operationId(),
      guard: { rosterRevision, calendarRevision, planRevision },
      plan,
      effectiveFrom: date,
    },
    teacher,
    'PUT',
  );

  const { data: timetable } = await send(classPath + '/timetable', undefined, teacher);
  await send(
    classPath + '/timetable',
    {
      operationId: operationId(),
      timetableRevision: timetable.timetableRevision,
      calendarRevision,
      data: sampleData,
      versions: [],
    },
    teacher,
    'PUT',
  );

  await send(
    classPath + '/countdowns',
    {
      operationId: operationId(),
      countdownRevision: 0,
      events: [
        {
          id: 'winter-exam',
          eventName: '期末考试',
          showTargetDate: true,
          showDays: true,
          showProgress: true,
          targetDate: '2027-01-11',
          targetTime: '08:30',
          startDate: '2026-09-01',
          enabled: true,
        },
        {
          id: 'sports',
          eventName: '冬季运动会',
          showTargetDate: true,
          showDays: true,
          showProgress: true,
          targetDate: '2026-12-25',
          targetTime: '',
          startDate: '2026-12-01',
          enabled: true,
        },
        {
          id: 'concert',
          eventName: '元旦晚会',
          showTargetDate: true,
          showDays: true,
          showProgress: false,
          targetDate: '2026-12-31',
          targetTime: '18:00',
          startDate: '',
          enabled: false,
        },
      ],
    },
    teacher,
    'PUT',
  );
  if (scenario === 'normal') {
    const subject = identity(await login('crossClass'));
    const publish = (sender, fields) =>
      send(
        classPath + '/announcements',
        {
          operationId: operationId(),
          action: 'create',
          priority: 'normal',
          pinned: false,
          startDate: date,
          endDate: date,
          ...fields,
        },
        sender,
      );
    await publish(teacher, {
      title: '冬季运动会集合安排',
      body: '周五上午 8 点在操场东侧集合。请穿校服和运动鞋，带好水杯。',
      startDate: '2026-12-24',
      endDate: '2026-12-25',
    });
    await publish(subject, {
      title: '明天的科学课请带一片树叶',
      body: '选择一片叶脉清晰的落叶，夹在书里带到教室。我们将分组观察叶片结构。',
    });
    await publish(teacher, {
      title: '下午班会改在报告厅举行',
      body: '请在 14:20 前按座位顺序到一楼报告厅集合，带上笔记本和笔。各组组长到场后清点人数。',
      priority: 'important',
      pinned: true,
    });
  }
  const deviceName = fixture.classes[0].deviceName;
  const initiatorSecret = 'studio-demo-device-proof-for-loopback-only';
  const { data: pairing } = await send('/device/pairings', {
    operationId: operationId(),
    deviceName,
    initiatorSecret,
  });
  await send(
    classPath + '/pairings/approve',
    { operationId: operationId(), code: pairing.code, expectedDeviceName: deviceName },
    teacher,
  );
  const { data: binding } = await send('/device/pairings/exchange', {
    operationId: operationId(),
    pairingId: pairing.pairingId,
    initiatorSecret,
  });
  const { bindingId, generation } = binding;
  const device = { Authorization: 'Bearer ' + binding.deviceToken };

  const readDay = async () =>
    (await send(classPath + '/duty/days?from=' + date + '&to=' + date, undefined, teacher)).data
      .days[0];
  if (scenario === 'reassigned') {
    const day = await readDay();
    await send(
      classPath + '/duty/actions',
      {
        operationId: operationId(),
        type: 'confirm',
        date,
        guard: day.guard,
        groupId: day.group.groupId,
        actualStudentId: day.actualStudentId,
      },
      teacher,
    );
    await send(
      classPath + '/duty/actions',
      {
        operationId: operationId(),
        type: 'override',
        date,
        guard: (await readDay()).guard,
        target: { kind: 'group', groupId: 'g1' },
      },
      teacher,
    );
  }
  if (scenario === 'history') {
    const day = await readDay();
    await send(
      classPath + '/duty/actions',
      {
        operationId: operationId(),
        type: 'confirm',
        date,
        guard: day.guard,
        groupId: day.group.groupId,
        actualStudentId: day.actualStudentId,
      },
      teacher,
    );
    offset += 86_400_000;
    await send(classPath + '/duty/days?from=' + date + '&to=' + date, undefined, teacher);
  }
  const localPackage = {
    schemaVersion: 1,
    students: [
      { sourceStudentId: 'b-demo-001', number: '050', name: '沈语桐' },
      { sourceStudentId: 'b-demo-002', number: '051', name: '许晨曦' },
    ],
  };
  const sourceVersion = 'demo-teaching-v1';
  const sourceDigest = digest({ sourceVersion, package: localPackage });
  let staged;
  let pairingFixture;
  const currentDate = () =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: fixture.school.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(clock + offset));
  if (scenario === 'attendance') {
    const path = classPath + '/attendance';
    const mark = async (type, edits = {}) => {
      const user = identity(await login('homeroom'));
      const { data: day } = await send(path + '?date=' + currentDate(), undefined, user);
      await send(
        path,
        {
          operationId: operationId(),
          type,
          date: day.date,
          rosterRevision: day.rosterRevision,
          attendanceRevision: day.attendanceRevision,
          ...edits,
        },
        user,
      );
    };
    const entry = (i, status) => ({ studentId: students[i - 1].studentId, status });
    await mark('enable');
    await mark('save', {
      morning: { marked: true, entries: [entry(12, 'leave')] },
      afternoon: { marked: true, entries: [entry(12, 'leave'), entry(23, 'late')] },
    });
    offset += 86_400_000;
    await mark('save', {
      morning: { marked: true, entries: [entry(23, 'late'), entry(32, 'leave')] },
      afternoon: { marked: true, entries: [entry(32, 'leave')] },
    });
  }
  let leaveStudentId;
  if (scenario === 'leave') leaveStudentId = (await readDay()).actualStudentId;
  async function reportLeave() {
    if (!leaveStudentId) return;
    await send(
      '/device/today-leave',
      {
        operationId: operationId(),
        bindingId,
        generation,
        date,
        rosterRevision,
        observedAt: new Date(clock + offset).toISOString(),
        attendanceRevision: 1,
        complete: true,
        leaveStudentIds: [leaveStudentId],
      },
      device,
      'PUT',
    );
  }
  let appliedItems = [];
  async function apply() {
    if (!online) throw Error('模拟设备离线');
    const { data: display } = await send(
      '/device/display?announcements=1&attendance=1',
      undefined,
      device,
    );
    if (display.schemaVersion !== 2) throw Error('需要设备展示 schemaVersion 2');
    await send(
      '/device/applied',
      {
        operationId: operationId(),
        bindingId,
        generation,
        displayRevision: display.displayRevision,
        announcementRevision: display.announcements?.announcementRevision,
        status: 'applied',
      },
      device,
    );
    appliedItems = display.announcements?.items ?? [];
  }
  await reportLeave();
  await apply();
  return {
    origin,
    login,
    currentDate,
    async stageLocal() {
      const { data } = await send(
        '/device/imports/preview',
        { operationId: operationId(), sourceVersion, sourceDigest, package: localPackage },
        device,
      );
      staged = data.importId;
      return data;
    },
    async verifyLocal(importId) {
      if (!staged || importId !== staged) throw Error('仅能核实本次模拟教室暂存');
      const path = '/device/imports/' + staged;
      const { data } = await send(path + '/verification', undefined, device);
      return (
        await send(
          path + '/verify',
          {
            operationId: operationId(),
            verificationId: data.verificationId,
            sourceDigest,
            sourceVersion,
          },
          device,
        )
      ).data;
    },
    async startFixturePairing() {
      const initiatorSecret = crypto.randomUUID() + crypto.randomUUID();
      const { data } = await send('/device/pairings', {
        operationId: operationId(),
        deviceName: '模拟第二教室屏幕',
        initiatorSecret,
      });
      pairingFixture = { pairingId: data.pairingId, initiatorSecret };
      return { code: data.code };
    },
    async finishFixturePairing() {
      if (!pairingFixture) throw Error('先生成模拟设备展示码');
      await send('/device/pairings/exchange', { operationId: operationId(), ...pairingFixture });
      pairingFixture = undefined;
    },
    apply,
    async confirmAnnouncement({ id, contentRevision }) {
      if (
        !online ||
        !appliedItems.some(
          (item) =>
            item.id === id &&
            item.contentRevision === contentRevision &&
            item.priority === 'important',
        )
      )
        throw Error('请先让模拟教室应用重要通知');
      return (
        await send(
          '/device/announcements/confirm',
          { operationId: operationId(), id, contentRevision },
          device,
        )
      ).data;
    },
    async connection(value) {
      online = value;
      if (value) {
        await send('/device/display', undefined, device);
        await reportLeave();
      } else {
        offset += 121_000;
      }
    },
  };
}

const scenarios = Object.fromEntries(
  await Promise.all(
    ['normal', 'reassigned', 'leave', 'calendar', 'history', 'attendance'].map(async (key) => [
      key,
      await setup(key),
    ]),
  ),
);
const port =
  process.env.CW_STUDIO_PORT === undefined
    ? await loopbackPort(5516)
    : Number(process.env.CW_STUDIO_PORT);
const studioRoot = fileURLToPath(new URL('..', import.meta.url));
const tempRoot = realpathSync(tmpdir());
const previewRoot = mkdtempSync(join(tempRoot, 'classwidget-studio-preview-'));
const outDir = join(previewRoot, 'site');
process.once('exit', () => {
  if (dirname(previewRoot) === tempRoot) rmSync(previewRoot, { recursive: true, force: true });
});
if (process.env.CW_STUDIO_STATIC === '1') {
  cpSync(join(studioRoot, 'dist'), outDir, { recursive: true });
} else {
  await build({
    define: {
      'import.meta.env.VITE_STUDIO_MODE': JSON.stringify(
        process.env.CW_STUDIO_FORMAL_TEST === '1' ? 'production' : 'mock',
      ),
    },
    configFile: false,
    root: studioRoot,
    build: { outDir, emptyOutDir: false },
  });
}

// The running preview serves only its own bundle and starts no source watcher.
const vite = await preview({
  root: previewRoot,
  configFile: false,
  build: { outDir },
  preview: { host: '127.0.0.1', port, strictPort: true },
  plugins: [
    {
      name: 'studio-loopback-demo',
      configurePreviewServer(server) {
        server.middlewares.use(async (req, res, next) => {
          const url = new URL(req.url, 'http://localhost');
          const scenario = scenarios[url.searchParams.get('scenario') ?? 'normal'];
          if (url.pathname.startsWith('/api/v1/')) {
            if (!scenario?.origin) {
              res.writeHead(400).end();
              return;
            }
            url.searchParams.delete('scenario');
            const proxy = request(
              scenario.origin + url.pathname + url.search,
              { method: req.method, headers: req.headers },
              (upstream) => {
                res.writeHead(upstream.statusCode, upstream.headers);
                upstream.pipe(res);
              },
            );
            proxy.on('error', () => res.writeHead(502).end());
            req.pipe(proxy);
            return;
          }
          if (url.pathname === '/__demo/clock' && req.method === 'GET') {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ date: scenario?.currentDate() ?? date }));
            return;
          }
          if (!url.pathname.startsWith('/__demo/')) {
            next();
            return;
          }
          if (
            req.method !== 'POST' ||
            req.headers.origin !== 'http://' + req.headers.host ||
            !scenario?.origin
          ) {
            res.writeHead(403).end();
            return;
          }
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          try {
            switch (url.pathname) {
              case '/__demo/session': {
                const role = url.searchParams.get('role');
                const { data, cookie } = await scenario.login(
                  role === 'admin' ? 'schoolAdmin' : role === 'subject' ? 'crossClass' : 'homeroom',
                );
                res.setHeader('Set-Cookie', cookie);
                res.end(JSON.stringify({ account: data, date: scenario.currentDate() }));
                break;
              }
              case '/__demo/stage-local':
                res.end(JSON.stringify(await scenario.stageLocal()));
                break;
              case '/__demo/verify-local':
                res.end(
                  JSON.stringify(await scenario.verifyLocal(url.searchParams.get('importId'))),
                );
                break;
              case '/__demo/start-pairing':
                res.end(JSON.stringify(await scenario.startFixturePairing()));
                break;
              case '/__demo/finish-pairing':
                await scenario.finishFixturePairing();
                res.end('{}');
                break;
              case '/__demo/confirm-announcement': {
                let body = '';
                for await (const chunk of req) {
                  body += chunk;
                  if (body.length > 1024) throw Error('演示请求过长');
                }
                res.end(JSON.stringify(await scenario.confirmAnnouncement(JSON.parse(body))));
                break;
              }
              case '/__demo/apply':
                await scenario.apply();
                res.end('{}');
                break;
              case '/__demo/offline':
                await scenario.connection(false);
                res.end('{}');
                break;
              case '/__demo/online':
                await scenario.connection(true);
                res.end('{}');
                break;
              default:
                res.writeHead(404).end('{}');
            }
          } catch (error) {
            console.error(error);
            res.writeHead(500).end(JSON.stringify({ code: 'DEMO_FAILED' }));
          }
        });
      },
    },
  ],
});
vite.printUrls();
