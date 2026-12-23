import { loopbackPort } from './loopback-port.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const formal = process.argv.includes('--formal');
const port = await loopbackPort();
const origin = 'http://127.0.0.1:' + port;
const shots = process.env.CW_STUDIO_SHOTS;
const seed = JSON.parse(
  readFileSync(new URL('../../contracts/phase10/fixtures/campus.json', import.meta.url)),
);
const child = spawn(process.execPath, ['scripts/dev.mjs'], {
  env: {
    ...process.env,
    CW_STUDIO_PORT: String(port),
    CW_STUDIO_FORMAL_TEST: formal ? '1' : '0',
    CW_STUDIO_STATIC: '0',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let browser, page;
let diagnostics = '';
child.stderr.on('data', (data) => (diagnostics += data.toString()));
try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('预览启动超时\n' + diagnostics)), 40_000);
    child.stdout.on('data', (data) => {
      if (String(data).includes(origin)) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(Error('预览退出 ' + code + '\n' + diagnostics));
    });
  });
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  if (shots) await mkdir(shots, { recursive: true });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const dialog = () => page.getByRole('dialog');
  const text = (name, scope = page) => scope.getByText(name, { exact: true }).first().waitFor();
  const shot = async (name) => {
    if (shots) await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' });
  };
  async function scenario(name) {
    await button('演示场景').click();
    await button(name).click();
  }
  async function manage(name) {
    if (name === '退出登录') await button('管理').click();
    await button(name).click();
  }
  async function logIn(credential) {
    await page.getByLabel('学校 ID').fill('demo-school');
    await page.getByLabel('教师账号').fill(credential.username);
    await page.getByLabel('密码', { exact: true }).fill(credential.password);
    await button('登录').click();
    await button('管理').waitFor();
  }
  const read = (path) =>
    page.request.get(origin + '/api/v1/classes/class-a' + path).then(async (res) => {
      assert.equal(res.status(), 200, await res.text());
      return res.json();
    });
  await page.goto(origin);
  if (formal) {
    const paths = [];
    page.on('request', (req) => paths.push(new URL(req.url())));
    await logIn(seed.credentials.homeroom);
    await button('确认履职').waitFor();
    assert.equal(await button('演示场景').count(), 0);
    assert(paths.some((url) => url.pathname === '/api/v1/auth/login'));
    assert(
      paths.every(
        (url) => !url.pathname.startsWith('/__demo') && !url.searchParams.has('scenario'),
      ),
    );
    await button('班级通知').click();
    await button('新建通知').waitFor();
    assert(paths.some((url) => url.pathname === '/api/v1/classes/class-a/announcements'));
    assert(paths.every((url) => !url.pathname.startsWith('/__demo')));
    await manage('退出登录');
    await button('登录').waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS 正式构建同源会话、登录、班级权限与退出，契约 Mock 作上游，无演示接口调用');
  } else {
    await button('确认履职').waitFor();
    const nav = page.getByRole('navigation', { name: '教学管理' });
    await button('收起导航').click();
    assert.equal(await button('展开导航').getAttribute('aria-expanded'), 'false');
    await nav.getByRole('button', { name: '倒计时', exact: true }).click();
    await button('展开导航').click();
    await nav.locator('[aria-current=page]').getByText('倒计时').waitFor();
    for (const width of [1920, 1440, 1366, 1280, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 768 });
      if (width < 1100) {
        await button('展开导航').click();
        await nav.waitFor();
        await page.keyboard.press('Escape');
        await nav.waitFor({ state: 'hidden' });
      } else await nav.waitFor();
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        '倒计时页面横向溢出 ' + width,
      );
    }
    await button('展开导航').click();
    await nav.getByRole('button', { name: '今日值日' }).click();
    await nav.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1366, height: 768 });
    await nav.getByRole('button', { name: '今日值日' }).waitFor();
    await button('分组排班').click();
    await button('01 李明').click();
    await button('07 李明').click();
    await text('草稿未保存');
    await button('今日值日').click();
    await button('安排代班').click();
    await dialog().getByLabel('实际带队人').selectOption('a-08');
    await button('更新带队人').click();
    await text('欧阳明', page.locator('.hero-leader'));
    await button('安排代班').click();
    await dialog().getByLabel('实际带队人').selectOption('a-13');
    await button('更新带队人').click();
    await text('重华', page.locator('.hero-leader'));
    assert.equal((await read('/duty/plan')).counts.length, 0);
    await button('确认履职').click();
    await button('确认记录').click();
    await text('本组已确认');
    assert.deepEqual((await read('/duty/plan')).counts, [{ studentId: 'a-13', count: 1 }]);
    // Reuse the actual substitute, including when the next normal day is another group.
    const days = async () => (await read('/duty/days?from=2026-12-16&to=2026-12-18')).days;
    const [, normal, after] = await days();
    await button('安排罚值').click();
    await dialog().getByText(/原组长.*重华/).waitFor();
    assert.equal(await dialog().getByLabel('原值日日期', {exact:true}).inputValue(), '2026-12-16');
    const target = dialog().getByLabel('罚值日期', {exact:true});
    assert.equal(await target.inputValue(), '2026-12-17');
    await target.fill('2026-12-19');
    await dialog().getByText(/停课或休息/).waitFor();
    assert(await button('确认罚值').isDisabled());
    await target.fill('2026-12-17');
    await dialog().getByText(/原组长.*重华/).waitFor();
    await shot('penalty-confirm');
    await button('确认罚值').click();
    await dialog().waitFor({state:'hidden'});
    await button('管理罚值').waitFor();
    const [, penalty, next] = await days();
    assert.deepEqual(penalty.penalty, {sourceDate:'2026-12-16',leaderId:'a-13'});
    assert.equal(penalty.actualStudentId,'a-13');
    assert.deepEqual(next.group,after.group);
    await shot('penalty-saved');
    await button('管理罚值').click();
    await button('撤销罚值').click();
    await button('确认撤销').click();
    await dialog().waitFor({state:'hidden'});
    await button('管理罚值').waitFor({state:'hidden'});
    assert.deepEqual((await days())[1].group, normal.group);
    assert.deepEqual((await read('/duty/plan')).counts, [{ studentId: 'a-13', count: 1 }]);
    console.log('PASS 罚值沿用原实际组长、休息日限制、后续不顺延、撤销恢复');
    await button('换组').click();
    await dialog().getByLabel('今日安排').selectOption('g1');
    await button('确认提交').click();
    await text('本组未确认');
    assert.equal(await button('确认履职').count(), 0);
    await shot('today-original-service');
    await button('分组排班').click();
    await text('草稿未保存');
    await button('放弃草稿').click();
    await dialog().getByRole('button', { name: '放弃草稿', exact: true }).click();
    await button('今日值日').click();

    async function skip() {
      await button('登记逃值日').click();
      await dialog().getByLabel('查姓名或学号').fill('李明');
      assert.equal(await dialog().getByRole('option', { name: /李明/ }).count(), 2);
      await dialog().getByLabel('选择学生').selectOption('a-07');
      await button('确认提交').click();
      await button('已核实，确认提交').waitFor();
    }
    await skip();
    await dialog().getByRole('button', { name: '取消', exact: true }).click();
    await skip();
    const offline = await page.request.post(origin + '/__demo/offline', {
      headers: { Origin: origin },
    });
    assert.equal(offline.status(), 200);
    await button('已核实，确认提交').click();
    await dialog().getByRole('alert').waitFor();
    await dialog().getByRole('button', { name: '取消', exact: true }).click();
    await skip();
    await button('已核实，确认提交').click();
    await dialog().waitFor({ state: 'hidden' });
    await button('履职与违纪').click();
    await page.getByRole('table').getByText('其中代班', { exact: true }).waitFor();
    await shot('records-summary');
    await button('切换明暗主题').click();
    await shot('records-summary-dark');
    await button('切换明暗主题').click();
    await button('记录明细').click();
    await page
      .locator('tbody')
      .getByText(/李明（07）/)
      .waitFor();
    const skipRow = page.getByRole('row').filter({ hasText: '李明（07）' });
    await skipRow.getByRole('button', { name: '撤销', exact: true }).click();
    await button('确认提交').click();
    await skipRow.getByText('已撤销', { exact: true }).waitFor();

    await button('分组排班').click();
    await button('设置职责方式').click();
    await dialog().getByLabel('班级职责').selectOption('flexible');
    await button('应用到草稿').click();
    await button('调整组长次数').click();
    await dialog().getByLabel('重华（13） 次数', { exact: true }).fill('6');
    await button('应用到草稿').click();
    await button('保存排班').click();
    await text('排班已保存到服务端');
    const flexible = await read('/duty/plan');
    assert(
      flexible.plan.groups.every(
        (group) =>
          group.leadership.policy === 'least' && group.members.every((row) => row.area === null),
      ),
    );
    assert.equal(flexible.counts.find((row) => row.studentId === 'a-13')?.count, 6);
    await button('调整组长次数').click();
    await button('清零全部次数').click();
    await button('加入清零草稿').click();
    await button('应用到草稿').click();
    await button('保存排班').click();
    await text('排班已保存到服务端');
    assert.deepEqual((await read('/duty/plan')).counts, []);

    await manage('学生名单');
    await button('导入名单').click();
    await dialog().getByLabel('名单内容').fill('0099\t虚构新生');
    await button('加入名单草稿').click();
    await button('核对并保存名单').click();
    await button('确认保存').click();
    await text('已保存到服务端。');
    assert((await read('/roster')).students.some((row) => row.number === '0099'));
    await manage('教学日历');
    await button('添加调休').click();
    await page.getByLabel('日期', { exact: true }).fill('2026-12-19');
    await page.getByLabel('安排', { exact: true }).selectOption('makeup');
    await page.getByLabel('来源单双周').selectOption('even');
    await button('核对并保存日历').click();
    await button('确认保存').click();
    await text('已保存到服务端。');
    assert(
      (await read('/calendar')).terms[0].exceptions.some(
        (row) => row.type === 'makeup' && row.sourceParity === 'even',
      ),
    );

    await manage('教室设备');
    await page.getByText(/尚未启用平台考勤。请在「考勤管理」/).waitFor();
    assert.equal(await button('保存来源').count(), 0);
    assert.equal(await page.getByLabel('指定请假来源').count(), 0);
    await text('模拟教室端');
    await page.getByText('模拟教室端', { exact: true }).click();
    await button('生成模拟展示码').click();
    await page.waitForFunction(
      () => document.querySelector('input[maxlength="12"]')?.value?.length === 10,
    );
    await button('核对配对设备').click();
    await button('确认批准').click();
    await dialog().waitFor({ state: 'hidden' });
    await button('模拟教室领取绑定').click();
    const deviceRow = page.getByRole('row').filter({ hasText: '模拟第二教室屏幕' });
    await deviceRow.waitFor();
    await deviceRow.getByRole('button', { name: '解除绑定' }).click();
    await button('确认解除').click();
    await deviceRow.waitFor({ state: 'hidden' });

    assert.equal(await page.getByText('本地数据迁移', { exact: true }).count(), 0);

    await scenario('跨日封存与更正');
    await button('履职与违纪').click();
    await button('记录明细').click();
    await button('更正撤销').click();
    await dialog().getByLabel('更正原因').fill('回看值日记录后核对撤销。');
    await button('确认提交').click();
    await text('回看值日记录后核对撤销。');
    await scenario('考勤演示');
    await page.getByLabel('学号或姓名', { exact: true }).waitFor();
    await button('今日值日').click();
    await button('登记逃值日').click();
    await dialog().getByLabel('选择学生').selectOption('a-32');
    await dialog().getByText(/已请假（上午、下午）/).waitFor();
    await button('确认提交').click();
    await dialog().getByText(/有请假记录（上午、下午）/).waitFor();
    await dialog().getByRole('button', { name: '取消', exact: true }).click();

    await scenario('计划组长已请假');
    await button('确认履职').click();
    await button('继续复核').click();
    await button('已核实，确认履职').waitFor();
    await dialog().getByRole('button', { name: '取消', exact: true }).click();
    await button('确认履职').click();
    await button('继续复核').click();
    await button('已核实，确认履职').click();
    await text('本组已确认');
    await scenario('任课教师 · 可发普通通知');
    await button('登记逃值日').waitFor({ state: 'hidden' });
    assert.equal(await button('安排罚值').count(), 0);
    await manage('学生名单');
    assert.equal(await button('添加学生').count(), 0);
    await scenario('日常值日');
    await scenario('登录与激活');
    await logIn(seed.credentials.schoolAdmin);
    await manage('学校管理');
    await page.getByLabel('教师姓名').fill('虚构新教师');
    await page.getByLabel('账号', { exact: true }).fill('studio-review');
    await button('创建并生成激活码').click();
    const code = await dialog().getByLabel('一次性激活码').inputValue();
    await button('完成').click();
    await button('班级与任职').click();
    await page.getByLabel('新班级名称').fill('虚构验收班');
    await button('创建班级').click();
    await page.getByLabel('管理班级').selectOption({ label: '虚构验收班' });
    await page
      .getByLabel('教师', { exact: true })
      .selectOption({ label: '虚构新教师（studio-review）' });
    await page.getByLabel('任职', { exact: true }).selectOption('homeroom');
    await button('设置任职').click();
    await dialog().getByRole('button', { name: '确认', exact: true }).click();
    await dialog().waitFor({ state: 'hidden' });
    await shot('school-admin');
    await manage('退出登录');
    await button('使用激活码').click();
    await page.getByLabel('学校 ID').fill('demo-school');
    await page.getByLabel('教师账号').fill('studio-review');
    await page.getByLabel('激活码', { exact: true }).fill(code);
    await page.getByLabel('设置密码').fill('Studio-Demo-Only-2030');
    await button('激活并登录').click();
    await page
      .getByLabel('当前班级')
      .getByText('虚构验收班', { exact: true })
      .waitFor({ state: 'attached' });
    await button('分组排班').click();
    await button('创建默认五组排班').waitFor();
    assert.deepEqual(errors, []);
    console.log(
      'PASS 今日代班换组、草稿、挑战取消失效、违纪与历史更正、职责次数、名单、调休、配对解除、移除迁移入口、只读、管理员及激活',
    );
  }
} catch (error) {
  if (shots && page) await page.screenshot({ path: join(shots, 'platform-failure.png') });
  throw error;
} finally {
  await browser?.close();
  child.kill();
}
