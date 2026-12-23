import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createHttp } from 'node:http';
import { connect } from 'node:net';
import { loopbackPort } from './loopback-port.mjs';
import { createRequire } from 'node:module';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const sqlite = process.argv.includes('--sqlite');
const serverRoot = process.env.CW_STUDIO_SERVER_ROOT || (sqlite ? resolve('../server') : null);
if (!serverRoot) throw Error('请指定已构建的独立 04 server 目录 CW_STUDIO_SERVER_ROOT。');
const { startCampus } = await import(pathToFileURL(join(serverRoot, 'dist/main.js')).href);

const dbPort = await loopbackPort();
const port = await loopbackPort();
const origin = 'http://127.0.0.1:' + port;
const temp = realpathSync(tmpdir());
const local = await mkdtemp(join(temp, 'studio-campus-smoke-'));
const password = 'Fictional-Studio-Admin-' + crypto.randomUUID();
const token = crypto.randomUUID();
let clock, app, frontend, browser, pool, pg, started, gracefulExit;
try {
  Object.assign(process.env, {
    CW_LISTEN: '127.0.0.1',
    CW_PORT: sqlite ? String(port) : '0',
    CW_ORIGIN: origin,
    CW_ISOLATED_TEST: '1',
    CW_SCHOOL_ID: 'studio-smoke',
    CW_SCHOOL_NAME: '虚构联调学校',
  });
  delete process.env.CW_DATA_DIR;
  delete process.env.CW_PROXY;
  delete process.env.CW_STUDIO_DIR;
  if (sqlite) {
    process.env.CW_DATA_DIR = local;
    process.env.CW_STUDIO_DIR = resolve(process.env.CW_STUDIO_DIST || 'dist');
    process.env.CW_SETUP_TOKEN = token;
  } else {
    const requireServer = createRequire(join(serverRoot, 'package.json'));
    const EmbeddedPostgres = (
      await import(pathToFileURL(requireServer.resolve('embedded-postgres')).href)
    ).default;
    const { Pool } = requireServer('pg');
    ({ gracefulExit } = await import(pathToFileURL(requireServer.resolve('exit-hook')).href));
    const { migrate } = await import(pathToFileURL(join(serverRoot, 'dist/migrate.js')).href);
    const dbPassword = crypto.randomUUID();
    pg = new EmbeddedPostgres({
      databaseDir: join(local, 'db'),
      user: 'postgres',
      password: dbPassword,
      port: dbPort,
      persistent: true,
      authMethod: 'scram-sha-256',
      initdbFlags: ['--locale=C', '--encoding=UTF8'],
      postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
      onLog: () => {},
      onError: () => {},
    });
    await pg.initialise();
    await pg.start();
    started = true;
    await pg.createDatabase('studio_smoke');
    pool = new Pool({
      host: '127.0.0.1',
      port: dbPort,
      user: 'postgres',
      password: dbPassword,
      database: 'studio_smoke',
    });
    await migrate(pool);
    Object.assign(process.env, {
      CW_DB_PORT: String(dbPort),
      CW_DB_HOST: '127.0.0.1',
      CW_DB_NAME: 'studio_smoke',
      CW_DB_USER: 'postgres',
      CW_DB_PASSWORD: dbPassword,
      CW_DB_PASSWORD_FILE: '',
      CW_BOOTSTRAP_USER: 'studio-admin',
      CW_BOOTSTRAP_PASSWORD_FILE: '',
    });
    delete process.env.CW_BOOTSTRAP_PASSWORD_FILE;
    delete process.env.CW_DB_PASSWORD_FILE;
    const bootstrap = spawn(process.execPath, ['dist/cli.js', 'bootstrap'], {
      cwd: serverRoot,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    let bootstrapError = '';
    bootstrap.stderr.on('data', (chunk) => (bootstrapError += chunk));
    bootstrap.stdin.end(password);
    const [exit] = await once(bootstrap, 'close');
    assert.equal(exit, 0, '创建虚构学校和管理员 ' + bootstrapError);
  }
  app = await startCampus();
  clock = Date.now();
  app.runtime.clock = () => clock;
  if (!sqlite) {
    const root = resolve(process.env.CW_STUDIO_DIST || 'dist');
    frontend = createHttp(async (req, res) => {
      try {
        const url = new URL(req.url, origin);
        if (url.pathname.startsWith('/api/v1/')) {
          const { request } = await import('node:http');
          const upstream = request(
            'http://127.0.0.1:' + app.server.address().port + url.pathname + url.search,
            { headers: req.headers, method: req.method },
            (response) => {
              res.writeHead(response.statusCode, response.headers);
              response.pipe(res);
            },
          );
          upstream.on('error', () => res.writeHead(502).end());
          req.pipe(upstream);
          return;
        }
        const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
        if (!file.startsWith(root + sep)) {
          res.writeHead(404).end();
          return;
        }
        const content = file.endsWith('.css')
          ? 'text/css'
          : file.endsWith('.js')
            ? 'text/javascript'
            : 'text/html; charset=utf-8';
        res.writeHead(200, { 'Content-Type': content }).end(await readFile(file));
      } catch {
        if (!res.headersSent) res.writeHead(404);
        res.end();
      }
    });
    frontend.on('upgrade', (req, socket, head) => {
      if (req.url !== '/api/v1/events') {
        socket.destroy();
        return;
      }
      const upstream = connect(app.server.address().port, '127.0.0.1', () => {
        const lines = [];
        for (let index = 0; index < req.rawHeaders.length; index += 2)
          lines.push(req.rawHeaders[index] + ': ' + req.rawHeaders[index + 1]);
        upstream.write(
          req.method + ' ' + req.url + ' HTTP/1.1\r\n' + lines.join('\r\n') + '\r\n\r\n',
        );
        if (head.length) upstream.write(head);
        socket.pipe(upstream).pipe(socket);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
      socket.on('close', () => upstream.destroy());
      upstream.on('close', () => socket.destroy());
    });
    frontend.listen(port, '127.0.0.1');
    await once(frontend, 'listening');
  }
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(10000);
  let subscribed = false;
  page.on('websocket', (link) =>
    link.on('framereceived', ({ payload }) => {
      try {
        if (JSON.parse(String(payload)).type === 'subscribed') subscribed = true;
      } catch {}
    }),
  );
  await page.goto(origin);
  const button = (name) => page.getByRole('button', { name, exact: true });
  if (sqlite) {
    const { verifySetup } = await import('./installation-browser-test.mjs');
    await verifySetup(page, origin, token, password);
  } else {
    await page.getByLabel('学校 ID').fill('studio-smoke');
  }
  await page.getByLabel('教师账号').fill('studio-admin');
  await page.getByLabel('密码', { exact: true }).fill(password);
  await button('登录').click();
  await button('打开学校管理').click();
  if (sqlite) {
    const { verifyScenes } = await import('./scenes-browser-test.mjs');
    await verifyScenes(page, button);
  }
  await button('班级与任职').click();
  await page.getByLabel('新班级名称').fill('真实接口验收班');
  await button('创建班级').click();
  await page.getByLabel('管理班级').selectOption({ label: '真实接口验收班' });
  await page.getByLabel('教师', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('任职', { exact: true }).selectOption('homeroom');
  await button('设置任职').click();
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await button('学生名单').click();
  await button('添加学生').click();
  await page.getByLabel('学号 新学生').fill('0001');
  await page.getByLabel('姓名 0001').fill('虚构联调学生');
  await button('核对并保存名单').click();
  await button('确认保存').click();
  await page.getByText('已保存到服务端。', { exact: true }).waitFor();
  await page.reload();
  await button('学生名单').click();
  assert.equal(await page.getByLabel('姓名 0001').inputValue(), '虚构联调学生');
  await button('学校校历').click();
  await button('添加学期').click();
  await page.getByLabel('学期名称').fill('学校统一学期');
  await button('添加备注').click();
  await page.getByLabel('日期备注').fill('全校运动会');
  await button('加入日历草稿').click();
  await button('核对并发布学校校历').click();
  await button('确认发布学校校历').click();
  await page.getByText('已保存到服务端。', { exact: true }).waitFor();
  await button('教学日历').click();
  await button('预览学校校历').waitFor();
  assert.equal(await page.getByLabel('学期名称').count(), 0);
  await button('预览学校校历').click();
  await button('确认采用学校版').click();
  await page.getByText('已采用学校校历', { exact: true }).waitFor();
  await page.getByLabel('学期', { exact: true }).selectOption({ label: '学校统一学期' });
  assert.equal(await page.getByLabel('学期名称').inputValue(), '学校统一学期');
  await page.getByText('全校运动会', { exact: true }).first().waitFor();
  await button('编辑备注').click();
  await page.getByLabel('日期备注').fill('本班运动会');
  await button('加入日历草稿').click();
  await button('核对并保存日历').click();
  await button('确认保存').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await button('预览学校校历').click();
  await page.getByText(/与班级不同/).waitFor();
  await button('关闭预览').click();
  console.log('PASS 学校发布 → 本班预览确认 → 班级备注独立保留');
  await button('课程表').click();
  await button('添加节次').click();
  const subject = page.getByLabel('周一 第 1 节 科目', { exact: true });
  await subject.fill('联调语文');
  await button('检查并发布').click();
  await button('确认发布').click();
  await page.getByText('课程表已发布。', { exact: false }).waitFor();
  await page.reload();
  await button('课程表').click();
  assert.equal(await subject.inputValue(), '联调语文');
  await button('版本管理').click();
  await button('另存当前版本').click();
  await page.getByLabel('版本名称').fill('联调版');
  await button('保存版本').click();
  await page.getByText('联调版', { exact: true }).waitFor();
  console.log('PASS 正式构建 → 教学日历、课程表首次发布、重载、另存版本');
  await button('倒计时').click();
  await button('添加倒计时').click();
  await page.getByLabel('事件名称').fill('验收模拟考试');
  await page.getByLabel('目标日期', { exact: true }).fill('2027-06-01');
  await page.getByLabel('目标时间（可选）').fill('10:20');
  await page.getByLabel('显示目标日期').uncheck();
  await button('加入草稿').click();
  await button('检查并发布').click();
  await button('确认发布').click();
  await page.getByText('已保存到服务端。', { exact: true }).waitFor();
  await page.reload();
  await button('倒计时').click();
  await button('编辑 验收模拟考试').click();
  assert.equal(await page.getByLabel('目标时间（可选）').inputValue(), '10:20');
  assert(!(await page.getByLabel('显示目标日期').isChecked()));
  await button('取消').click();
  console.log('PASS 正式构建 → 倒计时首次发布及重载');
  // Exercise the production UI and a separate test device. No mock-only HTTP helpers.
  const account = await (await page.request.get(origin + '/api/v1/me')).json();
  const classPath = '/api/v1/classes/' + account.classes[0].classId;
  const deviceRequest = async (path, fields, status, token) => {
    const response = await fetch(origin + '/api/v1/device/' + path, {
      method: fields ? 'POST' : 'GET',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        ...(token && { Authorization: 'Bearer ' + token }),
      },
      body: fields && JSON.stringify({ operationId: crypto.randomUUID(), ...fields }),
    });
    assert.equal(response.status, status, path);
    return response.json();
  };
  const deviceName = '虚构通知验收设备';
  const initiatorSecret = crypto.randomUUID() + crypto.randomUUID();
  const pairing = await deviceRequest('pairings', { deviceName, initiatorSecret }, 201);
  const approval = await page.request.post(origin + classPath + '/pairings/approve', {
    headers: { Origin: origin, 'X-CSRF-Token': account.csrfToken },
    data: { operationId: crypto.randomUUID(), code: pairing.code, expectedDeviceName: deviceName },
  });
  assert.equal(approval.status(), 200);
  const { bindingId, generation, deviceToken } = await deviceRequest(
    'pairings/exchange',
    { pairingId: pairing.pairingId, initiatorSecret },
    200,
  );
  await button('班级通知').click();
  await button('新建通知').click();
  const title = '实验楼集合';
  await page.getByLabel('通知标题', { exact: true }).fill(title);
  await page.getByLabel('通知正文', { exact: true }).fill('请在一楼集合。');
  await button('重要提醒').click();
  await page.getByLabel('播放提示音', { exact:true }).check();
  assert.equal(await page.getByLabel('语音播报', { exact:true }).count(), 0);
  assert.equal(await page.getByText('音色管理', { exact:true }).count(), 0);
  await button('核对并发送').click();
  await button('确认发送').click();
  await button('查看 ' + title).waitFor();
  const feedback = page.locator('.an-device');
  await feedback.getByText('待教室确认', { exact: true }).waitFor();
  const display = () => deviceRequest('display?announcements=1', undefined, 200, deviceToken);
  const state = await display();
  const [notice] = state.announcements.items;
  assert.equal(notice.title, title);
  assert.equal(notice.speak, undefined);
  const legacy = await deviceRequest('display?announcements=1&speech=1&dutyLeaders=1', undefined, 200, deviceToken);
  assert.equal(legacy.announcements.items[0].speak, undefined);
  assert.equal(legacy.days[1]?.groupId, undefined);
  assert.equal(legacy.announcements.items[0].chime, undefined);
  const chiming = await deviceRequest('display?announcements=1&chime=1', undefined, 200, deviceToken);
  assert.equal(chiming.announcements.items[0].chime, true);
  const applied = {
    bindingId,
    generation,
    displayRevision: state.displayRevision,
    status: 'applied',
  };
  await deviceRequest('applied', applied, 200, deviceToken);
  assert.equal(await feedback.getByText('已应用', { exact: true }).count(), 0);
  await deviceRequest(
    'applied',
    { ...applied, announcementRevision: state.announcements.announcementRevision },
    200,
    deviceToken,
  );
  await feedback.getByText('已应用', { exact: true }).waitFor();
  await feedback.getByText('待教室确认', { exact: true }).waitFor();
  const confirmation = { id: notice.id, contentRevision: notice.contentRevision };
  await deviceRequest('announcements/confirm', confirmation, 200, deviceToken);
  await feedback.getByText(/已确认 ·/).waitFor();
  await button('置顶').click();
  await button('取消置顶').waitFor();
  await feedback.getByText(/已确认 ·/).waitFor();
  await button('编辑').click();
  await page.getByLabel('通知正文', { exact: true }).fill('改到二楼集合。');
  await button('核对修改').click();
  await button('确认修改').click();
  await feedback.getByText('待教室确认', { exact: true }).waitFor();
  await deviceRequest('announcements/confirm', confirmation, 409, deviceToken);
  await page.reload();
  await button('班级通知').click();
  await feedback.getByText('待教室确认', { exact: true }).waitFor();
  assert.equal(await page.getByText('模拟教室操作', { exact: true }).count(), 0);
  await button('撤回').click();
  await button('确认撤回').click();
  await button('归档').waitFor();
  const beforeArchive = await display();
  assert.equal(beforeArchive.announcements.items.length, 0);
  await button('归档').click();
  await button('查看 ' + title).waitFor({ state:'hidden' });
  await page.reload();
  await button('班级通知').click();
  await page.getByLabel('通知状态').selectOption('已归档');
  await button('查看 ' + title).waitFor();
  assert.equal((await display()).displayRevision, beforeArchive.displayRevision);
  console.log('PASS 重要通知兼容、设备应用、手动确认、置顶保留确认、编辑后旧确认失效、归档重载');
  const attendance = () =>
    deviceRequest('display?attendance=1', undefined, 200, deviceToken).then((r) => r.attendance);
  assert.equal(await attendance(), undefined);
  await button('考勤管理').click();
  await button('启用平台考勤').click();
  await page.getByLabel('已核对班级名单').check();
  await button('确认启用').click();
  const number = page.getByLabel('学号或姓名', { exact: true });
  await number.waitFor();
  await button('上午').click();
  await button('请假').click();
  await page.getByLabel('备注（选填）').fill('仅管理端核对');
  await number.fill('0001');
  await number.press('Enter');
  await button('修改上午虚构联调学生（0001）').waitFor();
  const half = await attendance();
  assert.equal(half.afternoon.marked, false);
  assert.deepEqual(half.morning.entries, [{ name: '虚构联调学生', status: 'leave' }]);
  assert.doesNotMatch(JSON.stringify(half), /仅管理端核对|studentId|0001/);
  const { date, attendanceRevision, rosterRevision } = half;
  await deviceRequest(
    'attendance',
    {
      bindingId,
      generation,
      date,
      attendanceRevision,
      rosterRevision,
      number: '0001',
      period: 'afternoon',
      status: 'leave',
    },
    200,
    deviceToken,
  );
  await button('修改下午虚构联调学生（0001）').waitFor();
  const full = await attendance();
  assert.deepEqual(full.leaveRanking, [{ name: '虚构联调学生', count: 1 }]);
  assert.equal(full.afternoon.presentCount, 0);
  await button('教室设备').click();
  await page.getByText(/已启用平台考勤，值日请假核验/).waitFor();
  assert.equal(await button('保存来源').count(), 0);
  console.log('PASS 核对启用、上午网页登记、设备下午登记、同日去重、设备投影隐私与来源切换');
  assert.equal(await button('演示场景').count(), 0);
  assert.equal(subscribed, true, '已通过正式 WebSocket 订阅班级');
  if (sqlite) {
    const { verifyActivation } = await import('./installation-browser-test.mjs');
    await button('学校管理').click();
    await verifyActivation(page, origin);
  }
  console.log('PASS 正式静态构建、同源服务、NestJS、真实会话与名单重载', sqlite ? 'SQLite' : 'PostgreSQL');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (frontend?.listening) await new Promise((resolve) => frontend.close(resolve));
  await app?.stop();
  await pool?.end();
  if (started) await pg.stop();
  if (dirname(local) === temp) {
    try {
      await rm(local, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    } catch (error) {
      if (!['EBUSY', 'EPERM'].includes(error.code)) throw error;
      console.log('Windows 暂时保留测试临时目录：' + local);
    }
  }
}

gracefulExit?.(process.exitCode ?? 0);
