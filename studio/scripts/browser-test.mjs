import { loopbackPort } from './loopback-port.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const port = await loopbackPort();
const origin = 'http://127.0.0.1:' + port;
const previews = process.env.CW_STUDIO_SHOTS;
let server;
function startMock() {
  server = spawn(process.execPath, ['scripts/dev.mjs'], {
    env: { ...process.env, CW_STUDIO_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.pipe(process.stderr);

  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(Error('Mock 启动超时')), 25_000);
    server.stdout.on('data', (data) => {
      if (String(data).includes(origin)) {
        clearTimeout(deadline);
        resolve();
      }
    });
    server.once('exit', (code) => {
      clearTimeout(deadline);
      reject(Error('Mock 已退出 ' + code));
    });
  });
}
let browser, page;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  if (previews) await mkdir(previews, { recursive: true });
  if (previews && process.env.CW_STUDIO_BASELINE) {
    const original = await browser.newPage({
      viewport: { width: 1366, height: 768 },
      deviceScaleFactor: 1,
    });
    await original.goto(pathToFileURL(process.env.CW_STUDIO_BASELINE).href);
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await original.getByRole('button', { name: '切换明暗主题' }).click();
      await original.getByRole('button', { name: '今日值日', exact: true }).click();
      await original.screenshot({ path: join(previews, 'v14-today-' + theme + '-1366x768.png') });
      await original.getByRole('button', { name: '分组排班', exact: true }).first().click();
      await original.mouse.move(2, 2);
      await original.screenshot({ path: join(previews, 'v14-groups-' + theme + '-1366x768.png') });
    }
    await original.close();
  }
  for (const [width, height] of [
    [1280, 720],
    [1366, 768],
    [1920, 1080],
  ]) {
    await startMock();
    page = await browser.newPage({
      reducedMotion: 'reduce',
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error));
    await page.goto(origin);
    const button = (name) => page.getByRole('button', { name, exact: true });
    const state = (text) => page.getByText(text, { exact: true }).first().waitFor();
    const visible = async (locator) => {
      await locator.waitFor();
      const rect = await locator.boundingBox();
      assert(rect.y >= 0 && rect.y + rect.height <= height, '核心操作位于首屏');
    };
    const screenshot = async (name) => {
      if (previews)
        await page.screenshot({
          path: join(previews, name + '-' + width + 'x' + height + '.png'),
          animations: 'disabled',
        });
    };
    const group = (n) => page.locator('.group-column').nth(n - 1);
    async function drag(from, to) {
      const a = await from.boundingBox(),
        b = await to.boundingBox();
      assert(a && b);
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 16 });
      await page.mouse.up();
      // dnd-kit suppresses the next click briefly after a pointer drop.
      await page.waitForTimeout(80);
    }

    await state('设备已应用');
    await visible(button('确认履职'));
    await visible(page.locator('.roster-row').last());
    assert.equal(await page.locator('.week-card .item').count(), 7);
    assert(await page.locator('.recent').isVisible());
    await page.getByText('最近成功应用', { exact: false }).first().waitFor();
    assert.equal(await page.getByText('目标版本', { exact: true }).isVisible(), false);
    await page.getByText('技术详情', { exact: true }).click();
    assert(await page.getByText('目标版本', { exact: true }).isVisible());
    await page.getByText('技术详情', { exact: true }).click();
    await screenshot('today');
    await button('切换明暗主题').click();
    assert.equal(
      await page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgb(17, 24, 32)',
    );
    await screenshot('today-dark');
    await button('分组排班').click();
    await visible(button('保存排班'));
    assert.equal(await page.locator('.student-row').count(), 49);
    assert.equal(await page.locator('.group-column').count(), 5);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await screenshot('groups-dark');
    await button('切换明暗主题').click();
    assert.equal(
      await page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgb(244, 246, 250)',
    );
    await screenshot('groups');

    const search = page.getByRole('searchbox', { name: '查找学生' });
    await search.fill('07');
    assert.equal(await page.locator('.student-row.found').count(), 1);
    await search.fill('李明');
    assert.equal(await page.locator('.student-row.found').count(), 2);
    await search.clear();
    const six = button('06 唐语桐'),
      seven = button('07 李明');
    await six.click();
    await seven.click();
    await state('唐语桐 与 李明（07） 已交换。');
    await screenshot('exchange');
    for (const label of ['放弃草稿', '保存排班']) {
      const control = button(label);
      await visible(control);
      await control.click({ trial: true });
    }
    await button('设置第1组').click();
    assert.equal(await page.getByRole('option', { name: '固定 · 李明（01）' }).count(), 1);
    assert.equal(await page.getByRole('option', { name: '固定 · 李明（07）' }).count(), 1);
    await page.getByLabel('组长安排').selectOption('a-07');
    await button('应用到草稿').click();
    await button('预览未来 10 天').click();
    await page.getByRole('dialog').getByText('李明（07）', { exact: true }).waitFor();
    await button('关闭预览').click();
    await button('撤销一步').click();
    await button('撤销一步').click();

    const first = button('01 李明');
    const second = group(2).locator('.student-row').first();
    await first.focus();
    await first.press('Enter');
    await second.press('Enter');
    assert.equal(await group(2).getByRole('button', { name: '01 李明', exact: true }).count(), 1);
    await state('草稿未保存');
    await button('撤销一步').click();
    assert.equal(await group(1).getByRole('button', { name: '01 李明', exact: true }).count(), 1);

    await drag(first, group(2).locator('.student-row').first());
    assert.equal(await group(2).getByRole('button', { name: '01 李明', exact: true }).count(), 1);
    await button('撤销一步').click();
    await group(1).getByRole('button', { name: '01 李明', exact: true }).waitFor();
    await drag(first, button('移至第2组组末'));
    assert.equal(await group(2).locator('.student-row').last().getAttribute('aria-label'), '01 李明');
    await page.waitForTimeout(100);
    await first.press('Enter');
    await page.locator('button[aria-label="01 李明"][aria-pressed="true"]').waitFor();
    await button('上移一位').click();
    await state('李明（01） 已上移一位。');
    const position = await group(2).locator('.student-row').evaluateAll(rows => rows.findIndex(row => row.getAttribute('aria-label') === '01 李明'));
    assert.equal(position, 9, '学生应从组末上移一位');
    await button('改职责').click();
    await page.getByLabel('值日职责').fill('擦窗台');
    await button('应用到草稿').click();
    await button('取消选中').click();
    const incoming = group(1).locator('.student-row').first();
    const incomingNo = await incoming.locator('.student-no').innerText();
    await incoming.click();
    await group(3).locator('.student-row').nth(1).click();
    await button('设置第2组').click();
    await page.getByLabel('组长安排').selectOption('rotate');
    await button('应用到草稿').click();

    await button('预览未来 10 天').click();
    await page.locator('.preview-day').nth(9).waitFor();
    assert.equal(await page.locator('.preview-day').count(), 10);
    await button('关闭预览').click();
    await page.getByLabel('当前班级').selectOption('class-b');
    await button('继续编辑').click();
    assert.equal(await page.getByLabel('当前班级').inputValue(), 'class-a');
    await page.getByLabel('当前班级').selectOption('class-b');
    await button('保留草稿并切换').click();
    await state('这个班级尚未发布排班');
    await page.getByLabel('当前班级').selectOption('class-a');
    await state('草稿未保存');

    if (width === 1366) {
      await button('07 李明').click();
      await group(3).locator('.student-row').nth(2).click();
      await button('设置第3组').click();
      await page.getByLabel('组长安排').selectOption('a-07');
      await button('应用到草稿').click();
    }
    await button('保存排班').click();
    await state('排班已保存到服务端');
    await state('设备待应用 · 模拟回执');
    await button('今日值日').click();
    await state('设备待应用');
    await page.locator('.roster-row').getByText(incomingNo, { exact: true }).waitFor();
    await page.getByText('模拟设备控制', { exact: true }).click();
    await button('设为离线').click();
    await state('设备离线');
    if (width === 1366) await screenshot('offline');
    await button('恢复在线').click();
    await state('设备待应用');
    await button('发送应用回执').click();
    await state('设备已应用');

    if (width === 1366) {
      await button('确认履职').click();
      await state('请假信息未知。确认前请核对学生实际到岗情况。');
      await page.getByRole('dialog').getByText('李明（07）', { exact: true }).waitFor();
      await button('确认记录').click();
      await state('本组已确认');
      await button('演示场景').click();
      await button('第3组已履职，现改第1组').click();
      await state('本组未确认');
      await page.getByText(/第3组已履职 · 实际带队/).waitFor();
      assert.equal(await button('确认履职').count(), 0);
      await screenshot('reassigned');
      await button('演示场景').click();
      await button('计划组长已请假').click();
      await state('带队人选已请假，确认前需要复核。');
      await button('确认履职').click();
      await button('继续复核').click();
      await button('已核实，确认履职').waitFor();
      await button('取消').click();
      await state('待确认履职');
      await button('确认履职').click();
      await button('继续复核').click();
      await button('已核实，确认履职').click();
      await state('本组已确认');
      await button('演示场景').click();
      await button('任课教师 · 可发普通通知').click();
      await state('需班主任查看');
      assert.equal(await button('确认履职').count(), 0);
      await button('分组排班').click();
      await state('当前显示班主任发布的分组');
      assert.equal(await button('保存排班').count(), 0);
      assert.equal(await page.locator('button.student-row').count(), 0);
      await button('预览未来 10 天').click();
      await page.locator('.preview-day').nth(9).waitFor();
    }
    assert.deepEqual(errors, []);
    console.log(
      'PASS ' +
        width +
        '×' +
        height +
        ' keyboard swap, drag swap, group drop, reorder, undo, preview, draft switching, publish and receipts',
    );
    if (width === 1366) {
      await page.getByRole('button', { name: '关闭预览', exact: true }).click();
      await page.setViewportSize({ width: 390, height: 844 });
      for (const label of ['今日值日', '分组排班']) {
        await button('展开导航').click();
        await button(label).click();
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          label + ' 窄屏无横向溢出',
        );
      }
      await button('切换明暗主题').click();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (previews) await page.screenshot({ path: join(previews, 'groups-dark-390x844.png') });
    }
    await page.close();
    await new Promise((resolve) => {
      server.once('exit', resolve);
      server.kill();
    });
  }
  console.log(
    'PASS reassigned service facts, unknown leave, verified leave, and subject read-only access',
  );
} catch (error) {
  if (previews && page && !page.isClosed())
    await page.screenshot({ path: join(previews, 'browser-failure.png') });
  throw error;
} finally {
  await browser?.close();
  server?.kill();
}
