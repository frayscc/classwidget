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
    await page.screenshot({ path: join(process.env.CW_STUDIO_SHOTS, 'calendar-' + name + '.png') });
  };

  const read = async (name) =>
    (await page.request.get(origin + '/api/v1/classes/class-a/' + name)).json();
  const saved = () => page.getByText('已保存到服务端。', { exact: true }).waitFor();
  const save = async () => {
    await click('检查并发布');
    await click('确认发布');
    await saved();
  };
  const day = (date) => page.locator('.cal-grid').getByRole('button', { name: new RegExp('^' + date) });
  await page.goto(origin);
  await click('教学日历');
  await day('2026-12-25').getByText('冬季运动会').waitFor();
  await day('2026-12-15').click();
  assert.equal(await btn('添加调休').count(), 0);
  await day('2026-12-19').click();
  await click('添加调休');
  await field('安排').selectOption('makeup');
  await field('来源星期').selectOption('1');
  await field('来源单双周').selectOption('even');
  await click('完成');
  await click('添加备注');
  await field('日期备注').fill('家长会');
  await click('加入日历草稿');
  await shot('month');
  await click('核对并保存日历');
  await click('确认保存');
  await saved();
  assert.equal((await read('calendar')).terms[0].exceptions[0].sourceParity, 'even');
  assert.equal((await read('calendar')).notes[0].text, '家长会');
  await day('2026-12-25').click();
  await click('冬季运动会');
  await page.locator('.cd-preview').getByText('冬季运动会').waitFor();
  await click('教学日历');
  await day('2026-12-21').click();
  await click('为当天添加倒计时');
  assert.equal(await field('目标日期').inputValue(), '2026-12-21');
  await field('事件名称').fill('周一测验');
  await field('目标时间（可选）').fill('10:30');
  await field('圆环起始日期（可选）').fill('2026-12-22');
  assert(await btn('加入草稿').isDisabled());
  await field('圆环起始日期（可选）').fill('2026-12-14');
  await field('显示剩余天数').uncheck();
  assert(await field('显示进度环').isDisabled());
  assert.equal(await page.locator('dialog .cd-preview svg').count(), 0);
  await field('显示剩余天数').check();
  await field('显示目标日期').uncheck();
  await shot('edit');
  await click('加入草稿');
  await click('上移 周一测验');
  await field('期末考试 允许教室选用').uncheck();
  await page.getByLabel('当前班级', { exact: true }).selectOption('class-b');
  await click('保留草稿并切换');
  await page.getByText('还没有倒计时').waitFor();
  await field('当前班级').selectOption('class-a');
  await btn('上移 周一测验').waitFor();
  await shot('events');
  await click('切换明暗主题');
  await page.waitForTimeout(220);
  await shot('dark');
  await field('当前班级').evaluate(
    (el) => (el.selectedOptions[0].textContent = '初二年级超长班级名测试'.repeat(6)),
  );
  for (const width of [1920, 1511, 1441, 1366, 1280, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: width >= 1441 ? 900 : 720 });
    if (width >= 1280) await btn('教学日历').waitFor();
    await shot('events-' + width);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await save();
  const all = await read('countdowns');
  assert.equal(all.events[2].eventName, '周一测验');
  assert.equal(all.events[0].enabled, false);
  assert.equal(all.events[2].showTargetDate, false);
  assert.equal(all.events[2].showProgress, true);
  await click('教学日历');
  await day('2026-12-21').getByText('周一测验').waitFor();
  await shot('dark-month');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('mobile');
  await click('展开导航');
  await click('倒计时');
  await click('展开导航');
  await click('教学日历');
  await day('2026-12-16').waitFor();
  await page.setViewportSize({ width: 1366, height: 768 });
  await click('倒计时');
  await click('删除 周一测验');
  await click('确认删除');
  await save();
  assert.equal((await read('countdowns')).events.length, 3);
  await click('编辑 冬季运动会');
  await field('事件名称').fill('草稿测试');
  await click('加入草稿');
  await page.evaluate(
    async (state) => {
      const me = await (await fetch('/api/v1/me')).json();
      const result = await fetch('/api/v1/classes/class-a/countdowns', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken },
        body: JSON.stringify({
          operationId: crypto.randomUUID(),
          countdownRevision: state.countdownRevision,
          events: state.events.slice(0, 1),
        }),
      });
      if (!result.ok) throw Error(await result.text());
    },
    await read('countdowns'),
  );
  await click('检查并发布');
  await click('确认发布');
  await page
    .getByText(/草稿已保留/)
    .first()
    .waitFor();
  await btn('编辑 草稿测试').waitFor();
  await click('放弃倒计时草稿');
  await click('放弃并重新读取');
  await click('演示场景');
  await click('任课教师 · 可发普通通知');
  await click('教学日历');
  await day('2026-12-21').click();
  assert.equal(await btn('添加调休').count(), 0);
  assert.equal(await btn('核对并保存日历').count(), 0);
  await click('倒计时');
  await page.locator('.cd-preview').waitFor();
  assert.equal(await btn('添加倒计时').count(), 0);
  assert.equal(await btn('检查并发布').count(), 0);
  await click('演示场景');
  await click('学校管理员');
  await day('2026-12-19').click();
  await click('添加备注');
  await field('日期备注').fill('全校开放日');
  await click('加入日历草稿');
  await day('2026-12-22').click();
  await click('添加备注');
  await field('日期备注').fill('全校讲座');
  await click('加入日历草稿');
  await shot('school');
  await click('核对并发布学校校历');
  await click('确认发布学校校历');
  await saved();
  await click('演示场景');
  await click('日常值日');
  await click('教学日历');
  await btn('预览学校校历').waitFor();
  assert.equal((await read('calendar')).notes.length, 1);
  await click('预览学校校历');
  await page.getByText(/与班级不同/).waitFor();
  await shot('school-preview');
  await click('确认采用学校版');
  await page.getByText('已采用学校校历', { exact: true }).waitFor();
  assert.deepEqual(
    (await read('calendar')).notes.map((n) => n.text),
    ['家长会', '全校讲座'],
  );
  await click('演示场景');
  await click('学校管理员');
  await day('2026-12-22').click();
  await click('编辑备注');
  await field('日期备注').fill('全校讲座改期');
  await click('加入日历草稿');
  await click('核对并发布学校校历');
  await click('确认发布学校校历');
  await saved();
  await click('演示场景');
  await click('日常值日');
  await click('教学日历');
  await click('预览学校校历');
  await page.getByText(/全校讲座 → 全校讲座改期/).waitFor();
  assert.equal(await page.getByText(/与班级不同/).count(), 1);
  await click('确认采用学校版');
  await page.getByText('已采用学校校历', { exact: true }).waitFor();
  assert.deepEqual(
    (await read('calendar')).notes.map((n) => n.text),
    ['家长会', '全校讲座改期'],
  );
  assert.deepEqual(errors, []);
  console.log('PASS 学校管理员、先预览再采用、继承备注和同日冲突提示');
  console.log('PASS 月历、调休、倒计时、预填、冲突、排序、跨班与只读');
} catch (error) {
  if (page) console.error((await page.locator('body').innerText()).slice(-1000));
  throw error;
} finally {
  await browser?.close();
  child.kill();
}
