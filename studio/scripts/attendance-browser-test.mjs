import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { loopbackPort } from './loopback-port.mjs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const port = await loopbackPort();
const origin = 'http://127.0.0.1:' + port;
const child = spawn(process.execPath, ['scripts/dev.mjs'], {
  env: {
    ...process.env,
    CW_STUDIO_PORT: String(port),
    CW_STUDIO_STATIC: '0',
    CW_STUDIO_FORMAL_TEST: '0',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let browser, page;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('预览启动超时')), 90000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes(origin)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(Error('预览退出 ' + code));
    });
  });
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const click = (name) => btn(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const shot = async (name) => {
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
      '页面不应横向溢出',
    );
    if (!process.env.CW_STUDIO_SHOTS) return;
    await mkdir(process.env.CW_STUDIO_SHOTS, { recursive: true });
    await page.screenshot({
      path: join(process.env.CW_STUDIO_SHOTS, 'attendance-' + name + '.png'),
    });
  };

  const endpoint = '/api/v1/classes/class-a/attendance';
  const read = async (scenario = 'normal') => {
    const result = await page.request.get(origin + endpoint + '?scenario=' + scenario);
    assert.equal(result.status(), 200, await result.text());
    return result.json();
  };
  const input = field('学号或姓名');
  const note = field('备注（选填）');
  const outcome = async (message) =>
    page.locator('.at-entry [role="status"]').filter({ hasText: message }).waitFor();
  const enter = async (number) => {
    await input.fill(number);
    await input.press('Enter');
  };
  const byText = async (text) => page.getByText(text, { exact: true }).first().waitFor();

  await page.clock.install({ time: new Date('2026-12-16T03:58:00Z') });
  await page.goto(origin);
  await click('考勤管理');
  await click('启用平台考勤');
  assert(await btn('确认启用').isDisabled());
  await shot('enable');
  await click('取消');
  assert.equal((await read()).enabled, false);
  await click('启用平台考勤');
  await field('已核对班级名单').check();
  await click('确认启用');
  await input.waitFor();
  assert.equal(await page.getByText('未登记', { exact: true }).count(), 2);
  assert.equal(await page.getByText('全勤', { exact: true }).count(), 0);
  assert.equal(await page.locator('.at-total strong').first().innerText(), '—');
  assert.equal(await btn('上午').getAttribute('aria-pressed'), 'true');
  await page.clock.fastForward(180000);
  await page.locator('.at-toggle button[aria-pressed=true]').filter({ hasText: '下午' }).waitFor();
  await click('上午确认全勤');
  await click('确认全勤');
  await outcome('上午已记为全勤');
  assert.equal((await read()).morning.presentCount, 49);
  await click('上午撤销全勤');
  await click('撤销全勤');
  await outcome('上午已恢复为未登记');
  await click('全天');
  assert(await btn('迟到').isDisabled());
  await enter('李明');
  await byText('同名学生，请按学号选择。');
  assert(await btn('登记全天请假').isDisabled());
  await click('李明（01）');
  await note.fill('校队集训');
  await input.press('Enter');
  await outcome('已登记 李明（01） · 全天请假');
  let state = await read();
  for (const half of ['morning', 'afternoon']) {
    assert.equal(state[half].entries[0].number, '01');
    assert.equal(state[half].entries[0].note, '校队集训');
    assert.equal(state[half].presentCount, 48);
  }
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === '学号或姓名',
  );
  await click('修改上午李明（01）');
  await click('迟到');
  await input.press('Enter');
  await click('取消');
  assert.equal((await read()).morning.entries[0].status, 'leave');
  await input.press('Enter');
  await click('确认保存');
  await outcome('上午迟到');
  state = await read();
  assert.equal(state.morning.presentCount, 49);
  assert.equal(state.afternoon.entries[0].status, 'leave');
  await click('撤销上午李明（01）');
  await click('确认撤销');
  await outcome('上午已记为全勤');
  assert.equal((await read()).morning.entries.length, 0);

  await click('下午');
  await click('迟到');
  await input.fill('02');
  await field('当前班级').selectOption('class-b');
  await click('保留草稿并切换');
  await byText('本班尚未启用平台考勤');
  assert.equal(await btn('启用平台考勤').count(), 0);
  await field('当前班级').selectOption('class-a');
  assert.equal(await input.inputValue(), '02');

  // An HTTP response dropped after commit must not register twice.
  let lost = false;
  await page.route('**/attendance?**', async (route) => {
    if (route.request().method() === 'POST' && !lost) {
      lost = true;
      const saved = await route.fetch();
      assert.equal(saved.status(), 200, await saved.text());
      await route.abort('failed');
    } else await route.continue();
  });
  await page.route('**/operations/**', (route) => route.abort('failed'), { times: 1 });
  await input.press('Enter');
  await btn('查询原操作').waitFor();
  assert(await btn('登记下午迟到').isDisabled());
  await click('查询原操作');
  await outcome('已核实');
  assert(lost);
  assert.equal((await read()).afternoon.entries.length, 2);

  // A concurrent edit cannot overwrite either user's input.
  await input.fill('03');
  const me = await (await page.request.get(origin + '/api/v1/me')).json();
  state = await read();
  const concurrent = await page.request.post(origin + endpoint, {
    headers: { 'X-CSRF-Token': me.csrfToken, Origin: origin },
    data: {
      operationId: crypto.randomUUID(),
      type: 'save',
      date: state.today,
      attendanceRevision: state.attendanceRevision,
      rosterRevision: state.rosterRevision,
      morning: { marked: true, entries: [{ studentId: 'a-04', status: 'leave' }] },
    },
  });
  assert.equal(concurrent.status(), 200, await concurrent.text());
  await page.clock.fastForward(16000);
  await btn('放弃输入并刷新').waitFor();
  assert.equal(await input.inputValue(), '03');
  assert(await btn('登记下午迟到').isDisabled());
  assert.equal((await read()).afternoon.entries.length, 2);
  await click('放弃输入并刷新');

  await click('演示场景');
  await click('任课教师 · 可发普通通知');
  await click('考勤管理');
  await byText('仅查看');
  assert.equal(await input.count(), 0);
  assert.equal(await page.locator('.at-half button').count(), 0);
  await click('历史记录');
  await btn('查看 2026-12-16').waitFor();
  assert.equal(await btn('查看或补录').count(), 0);
  await click('演示场景');
  await click('考勤演示');
  await input.waitFor();
  await click('上午');
  await page.locator('.cw-title img.art').waitFor();
  await shot('today-light');
  await click('切换明暗主题');
  await shot('today-dark');
  await click('历史记录');
  await btn('查看 2026-12-16').waitFor();
  await shot('history-dark');
  const ranking = page.locator('.at-ranking').first();
  assert.equal(await ranking.getByText('1 次', { exact: true }).count(), 2);
  await field('筛选学生').selectOption('a-12');
  assert.equal(await page.locator('.at-days tbody tr').count(), 1);
  await click('清除筛选');
  await click('切换明暗主题');
  await shot('history-light');
  await click('查看 2026-12-16');
  await click('下午');
  await click('迟到');
  await enter('01');
  assert(await btn('确认保存').isDisabled());
  await field('更正原因').fill('核对班级登记表后补录');
  await shot('correction');
  await click('确认保存');
  await outcome('下午迟到');
  await page.locator('.at-log summary').click();
  await page.getByText(/核对班级登记表后补录/).waitFor();
  await click('返回列表');
  await field('筛选学生').selectOption('a-01');
  await btn('查看 2026-12-16').waitFor();
  await click('今日登记');
  assert.equal((await read('attendance')).afternoon.entries.length, 1);
  for (const [width, height] of [
    [1280, 720],
    [1920, 1080],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await shot('today-' + width);
    await click('历史记录');
    await btn('查看 2026-12-16').waitFor();
    await shot('history-' + width);
    await click('今日登记');
  }
  assert.deepEqual(errors, []);
  console.log(
    'PASS 名单核对、全勤与未登记、同名选择、前导零、全天请假、单段修改与撤销、切班、响应丢失、并发冲突、任课只读、历史更正、按日统计和深浅主题',
  );
} catch (error) {
  if (page) console.error((await page.locator('body').innerText()).slice(-1400));
  throw error;
} finally {
  await browser?.close();
  child.kill();
}
