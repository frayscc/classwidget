import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { loopbackPort } from './loopback-port.mjs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

import { sampleData } from '../../src/schedule/defaults.ts';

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
    await page.screenshot({ path: join(process.env.CW_STUDIO_SHOTS, 'timetable-' + name + '.png') });
  };
  const table = '/api/v1/classes/class-a/timetable';
  const read = async () => await (await page.request.get(origin + table)).json();
  const save = async () => {
    await click('检查并发布');
    await click('确认发布');
    await page.getByText('课程表已发布。', { exact: false }).waitFor();
    return read();
  };
  const lesson = field('周一 第 1 节 科目');
  await page.goto(origin);
  await click('课程表');
  assert.equal(await lesson.inputValue(), '英语');
  await shot('week');
  await click('切换明暗主题');
  await shot('dark');
  await click('切换明暗主题');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('mobile');
  await page.setViewportSize({ width: 1366, height: 768 });
  await lesson.fill('语文');
  await page.keyboard.insertText('阅读');
  await click('单周');
  assert.equal(await lesson.inputValue(), '语文');
  await click('双周');
  assert.equal(await lesson.inputValue(), '语文阅读');
  await click('检查并发布');
  const diff = await page.locator('.tt-changes').innerText();
  assert(diff.includes('双周 周一 第 1 节') && diff.includes('英语') && diff.includes('语文阅读'));
  await shot('review');
  await click('返回核对');
  await click('周一 第 1 节 单双周与备注');
  await field('单周科目').fill('单周测试');
  await field('双周科目').fill('双周测试');
  await field('双周备注').fill('保留的备注');
  await shot('split');
  await click('完成');
  await click('单周');
  assert.equal(await lesson.inputValue(), '单周测试');
  await click('双周');
  assert.equal(await lesson.inputValue(), '双周测试');
  await click('管理');
  await click('退出登录');
  await btn('放弃草稿并继续').waitFor();
  await click('继续编辑');
  await click('管理');
  await field('当前班级').selectOption('class-b');
  await click('保留草稿并切换');
  await page.getByText('班主任尚未发布课程表。').waitFor();
  await field('当前班级').selectOption('class-a');
  assert.equal(await lesson.inputValue(), '双周测试');
  await field('第 1 行下课').fill('09:00');
  assert(await btn('检查并发布').isDisabled());
  await field('第 1 行下课').fill('08:20');
  const first = await save();
  assert.equal(first.data.even[1][0].note, '保留的备注');
  await click('版本管理');
  await click('另存当前版本');
  await field('版本名称').fill('秋季');
  await click('保存版本');
  await click('重命名');
  await field('版本名称').fill('冬季');
  await click('确认重命名');
  await page.getByText('冬季', { exact: true }).waitFor();
  assert.equal((await read()).displayRevision, first.displayRevision);
  await click('日期调课');
  const row = (n) => page.locator('.tt-day-row').nth(n - 1);
  await row(1).getByText('换课', { exact: true }).click();
  await field('科目').fill('临时课程');
  await click('加入草稿');
  await row(2).getByText('互换', { exact: true }).click();
  await click('换到第 3 节');
  await row(4).getByText('停课', { exact: true }).click();
  await shot('date');
  const timed = await save();
  const patches = timed.data.exceptions[0].patches.sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(patches[0], { id: '1', subject: '临时课程' });
  assert.equal(patches[1].subject, sampleData.even[3][2].subject);
  assert.equal(patches[2].subject, sampleData.even[3][1].subject);
  assert.equal(patches[3].remove, true);
  await click('版本管理');
  await click('载入');
  await click('载入草稿');
  assert.equal((await read()).data.exceptions.length, 1);
  assert.equal((await save()).data.exceptions.length, 0);
  await click('版本管理');
  await click('删除');
  await click('确认删除');
  await page.getByText('还没有保存版本。').waitFor();
  await click('导入导出');
  const legacy = structuredClone(sampleData);
  legacy.even[1][0].start = '07:30';
  legacy.exceptions = [{ date: '2026-12-16', holiday: true }];
  await field('课表 JSON').fill(JSON.stringify(legacy));
  await click('预览导入');
  await page.getByText(/请先核对日历/).waitFor();
  legacy.exceptions = [];
  await field('课表 JSON').fill(JSON.stringify(legacy));
  await click('预览导入');
  await click('导入到草稿');
  assert.equal(await page.locator('.tt-table tbody tr').count(), 7);
  const imported = await save();
  assert.equal(imported.data.even[1][0].start, '07:30');
  assert.equal(imported.data.odd[1][0].start, '07:40');
  await field('第 1 行上课').fill('07:35');
  await page.evaluate(
    async ({ table, imported }) => {
      const me = await (await fetch('/api/v1/me')).json();
      const { timetableRevision, calendarRevision, data } = imported;
      const result = await fetch(table, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken },
        body: JSON.stringify({
          operationId: crypto.randomUUID(),
          timetableRevision,
          calendarRevision,
          data,
          versions: [{ id: 'outside', name: '另一位教师', data }],
        }),
      });
      if (!result.ok) throw Error(await result.text());
    },
    { table, imported },
  );
  await click('检查并发布');
  await click('确认发布');
  await page.getByText(/草稿仍保留/).waitFor();
  assert.equal(await field('第 1 行上课').inputValue(), '07:35');
  await click('放弃草稿');
  await click('放弃并重新读取');
  await click('演示场景');
  await click('周六补双周一 · 周二停课');
  await click('课程表');
  await page.getByRole('checkbox', { name: /显示周末/ }).check();
  await page.locator('.tt-actual').first().getByText('英语').waitFor();
  await shot('weekend');
  await click('演示场景');
  await click('任课教师 · 可发普通通知');
  await click('课程表');
  await page.locator('#workspace').getByText('任课教师 · 只读', { exact: true }).waitFor();
  assert.equal(await field('周一 第 1 节 07:30 科目').isEditable(), false);
  assert.equal(await btn('导入导出').count(), 0);
  assert.equal(await btn('检查并发布').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS 周表、单双周、分行、教学日历、临时调课、版本、切班、冲突、只读');
} catch (err) {
  if (page) console.error((await page.locator('body').innerText()).slice(-1000));
  throw err;
} finally {
  await browser?.close();
  child.kill();
}
