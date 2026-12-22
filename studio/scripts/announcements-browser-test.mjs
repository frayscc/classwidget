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
      path: join(process.env.CW_STUDIO_SHOTS, 'announcements-' + name + '.png'),
    });
  };

  const read = async (classId = 'class-a') => {
    const response = await page.request.get(
      origin + '/api/v1/classes/' + classId + '/announcements',
    );
    assert.equal(response.status(), 200);
    return response.json();
  };
  const row = (title) => page.locator('.an-row').filter({ has: btn('查看 ' + title) });
  const act = (title, name) => row(title).getByRole('button', { name, exact: true }).click();
  const text = (name) => page.getByText(name, { exact: true }).first().waitFor();
  const header = field('通知标题');
  const body = field('通知正文');
  const setFields = async (title, content) => {
    await header.fill(title);
    await body.fill(content);
  };
  const review = async (edit = false) => {
    await click(edit ? '核对修改' : '核对并发送');
    await click(edit ? '确认修改' : '确认发送');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
  };
  const title = '下午班会改在报告厅举行';
  await page.goto(origin);
  await click('班级通知');
  await btn('查看 ' + title).waitFor();
  await shot('list');
  await click('查看 ' + title);
  await page.getByText('模拟教室操作').click();
  await click('模拟设备应用');
  await page.locator('.an-device').getByText('已应用', { exact: true }).waitFor();
  await text('待教室确认');
  await click('模拟确认收到');
  await page
    .locator('.an-device')
    .getByText(/已确认 ·/)
    .waitFor();
  await shot('confirmed');
  assert(await btn('模拟确认收到').isDisabled());
  await act(title, '取消置顶');
  await row(title).getByRole('button', { name: '置顶', exact: true }).waitFor();
  await page
    .locator('.an-device')
    .getByText(/已确认 ·/)
    .waitFor();
  await act(title, '编辑');
  await body.fill('请同学们提前五分钟到报告厅集合。');
  await review(true);
  await text('待教室确认');
  assert.equal(
    await page
      .locator('.an-device')
      .getByText(/已确认 ·/)
      .count(),
    0,
  );
  await page.getByText('模拟教室操作').click();
  assert(await btn('模拟确认收到').isDisabled());
  await shot('changed');
  assert.equal((await read()).items.find((i) => i.title === title).contentRevision, 2);
  await click('新建通知');
  assert.equal(await field('开始日期').inputValue(), '2026-12-16');
  assert.equal(await field('截止日期').inputValue(), '2026-12-16');
  await click('核对并发送');
  await text('请填写通知标题和正文。');
  const other = page.getByRole('checkbox', { name: /虚构二班/ });
  await other.check();
  assert(await btn('重要提醒').isDisabled());
  assert(await field('置顶显示').isDisabled());
  assert.equal(await field('播放提示音').isChecked(), false);
  await field('播放提示音').check();
  const broadcast = '全班阅读分享';
  await setFields(broadcast, '请准备一本喜欢的书。\n分享时间为两分钟。');
  await field('长期有效').check();
  await shot('compose');
  await field('当前班级').selectOption('class-b');
  await click('保留草稿并切换');
  await text('本班还没有通知');
  await shot('empty');
  await field('当前班级').selectOption('class-a');
  assert.equal(await header.inputValue(), broadcast);
  await click('核对并发送');
  await page
    .getByRole('dialog')
    .getByText(/虚构一班、虚构二班/)
    .waitFor();
  await click('继续编辑');
  assert.equal((await read('class-b')).items.length, 0);
  // A request whose response disappears must be reconciled, never sent twice.
  let dropped = 0;
  await page.route('**/classes/class-a/announcements*', async (route) => {
    if (route.request().method() === 'POST' && dropped === 0) {
      dropped++;
      await route.fetch();
      return route.abort();
    }
    await route.continue();
  });
  await review();
  assert.equal(dropped, 1);
  await btn('查看 ' + broadcast).waitFor();
  assert.equal((await read()).items.filter((i) => i.title === broadcast).length, 1);
  assert.equal((await read('class-b')).items[0].endDate, '');
  assert.equal((await read('class-b')).items[0].chime, true);
  await act(broadcast, '撤回');
  await click('确认撤回');
  await row(broadcast).getByText('已撤回').waitFor();
  await page.getByText('模拟教室操作').click();
  await click('模拟设备应用');
  await text('已撤下');
  assert(!(await read('class-b')).items[0].withdrawn);
  await field('通知状态').selectOption('已撤回');
  assert.equal(await page.locator('.an-row').count(), 1);
  await act(broadcast, '归档');
  await row(broadcast).waitFor({ state: 'hidden' });
  await field('通知状态').selectOption('已归档');
  await row(broadcast).getByText('已归档', { exact: true }).waitFor();
  await field('通知状态').selectOption('全部');
  await field('搜索通知').fill('找不到这条通知');
  await click('清除筛选');
  await click('新建通知');
  await click('重要提醒');
  assert(await other.isDisabled());
  await field('置顶显示').check();
  assert.equal(await field('语音播报').count(), 0);
  assert.equal(await field('播放提示音').isChecked(), false);
  await field('播放提示音').check();
  await field('开始日期').fill('2026-12-18');
  assert.equal(await field('截止日期').inputValue(), '2026-12-18');
  await setFields('ABC'.repeat(14), '中'.repeat(300));
  await click('核对并发送');
  await text('标题最多 40 个字，正文最多 300 个字。');
  await setFields('冬季跑操安排', '请全班同学在第二节课后前往操场，按小组集合。');
  await click('切换明暗主题');
  await shot('important-dark');
  for (const width of [1920, 1280, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await shot('compose-' + width);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await review();
  await row('冬季跑操安排').getByText('待生效').waitFor();
  assert.equal((await read()).items.find((i) => i.title === '冬季跑操安排').speak, undefined);
  await shot('list-dark');
  await page.getByText('模拟教室操作').click();
  await click('模拟设备应用');
  await text('已同步 · 待生效');
  await click('切换明暗主题');
  // Hold a stale edit while a different teacher changes the same item.
  await act(title, '编辑');
  await body.fill('这份草稿应当保留');
  const me = await (await page.request.get(origin + '/api/v1/me')).json();
  const item = (await read()).items.find((i) => i.title === title);
  const result = await page.request.post(origin + '/api/v1/classes/class-a/announcements', {
    headers: { 'X-CSRF-Token': me.csrfToken, Origin: origin },
    data: {
      operationId: crypto.randomUUID(),
      action: 'pin',
      id: item.id,
      revision: item.revision,
      pinned: !item.pinned,
    },
  });
  assert.equal(result.status(), 200, await result.text());
  await page.getByText(/通知已变更或失去编辑权限/).waitFor();
  assert.equal(await body.inputValue(), '这份草稿应当保留');
  assert(await btn('核对修改').isDisabled());
  await click('放弃草稿');
  await click('确认放弃');
  await click('演示场景');
  await click('任课教师 · 可发普通通知');
  await click('班级通知');
  await row(title).waitFor();
  assert.equal(await row(title).getByRole('button', { name: '编辑' }).count(), 0);
  assert.equal(await btn('置顶').count(), 0);
  await click('新建通知');
  assert.equal(await btn('重要提醒').count(), 0);
  assert.equal(await field('置顶显示').count(), 0);
  await field('播放提示音').check();
  await setFields('任课教师测试', '次日带数学练习册。');
  await review();
  await act('任课教师测试', '编辑');
  assert.equal(await field('播放提示音').isChecked(), true);
  await header.fill('数学作业');
  await review(true);
  await act('数学作业', '撤回');
  await click('确认撤回');
  await row('数学作业').getByText('已撤回').waitFor();
  await shot('subject');
  assert.deepEqual(errors, []);
  console.log(
    'PASS 多班发送、草稿保护、身份权限、逐班修改撤回、置顶、确认失效、回执、响应丢失、版本冲突及多宽度深浅主题',
  );
} catch (error) {
  if (page) console.error((await page.locator('body').innerText()).slice(-1000));
  throw error;
} finally {
  await browser?.close();
  child.kill();
}
