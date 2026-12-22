import { loopbackPort } from './loopback-port.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const port = await loopbackPort();
const origin = 'http://127.0.0.1:' + port;
const shots = process.env.CW_STUDIO_SHOTS;
const server = spawn(process.execPath, ['scripts/dev.mjs'], {
  env: { ...process.env, CW_STUDIO_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let browser, page;

try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Mock 启动超时')), 20_000);
    server.stdout.on('data', (data) => {
      if (String(data).includes(origin)) {
        clearTimeout(timeout);
        resolve();
      }
    });
    server.once('exit', (code) => {
      clearTimeout(timeout);
      reject(Error('Mock 已退出 ' + code));
    });
  });
  if (shots) await mkdir(shots, { recursive: true });
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  page = await browser.newPage({
    viewport: { width: 1366, height: 768 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const dialog = () => page.getByRole('dialog');
  const mode = (name) => page.getByText(name, { exact: true }).first().waitFor();
  const shot = async (name) => {
    if (shots) await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' });
  };
  const assertDay = async (date, label, note) => {
    const row = page.locator('[data-date="' + date + '"]');
    await row.getByText(label, { exact: true }).waitFor();
    if (note) await row.getByText(note, { exact: true }).waitFor();
  };
  const startMode = async (value) => {
    await button('更改排班方式').click();
    await dialog().getByLabel('排班方式', { exact: true }).selectOption(value);
  };
  const stateFromMock = async (scenario) => {
    const reply = await page.request.get(
      origin + '/api/v1/classes/class-a/duty/plan?scenario=' + scenario,
    );
    assert.equal(reply.status(), 200);
    return reply.json();
  };
  const assertMembers = (state) => {
    const ids = state.plan.groups.flatMap((group) => group.members.map((member) => member.studentId));
    assert.equal(ids.length, 49);
    assert.equal(new Set(ids).size, 49);
  };

  await page.goto(origin);
  await button('调整规则').click();
  await mode('每周固定');
  assert.equal(await page.getByLabel('每周周一', { exact: true }).inputValue(), 'g1');
  await shot('weekly-rules-light-1366x768');
  await button('演示场景').click();
  await button('周六补双周一 · 周二停课').click();
  await mode('待确认履职');
  await button('分组排班').click();
  await page.locator('.student-row').first().waitFor();
  const initial = await stateFromMock('calendar');
  assertMembers(initial);

  await startMode('alternating');
  await dialog()
    .getByText(/新增 5 个空组/)
    .waitFor();
  await button('取消').click();
  assert.equal((await stateFromMock('calendar')).plan.groups.length, 5);
  assert.equal(await button('双周分组').count(), 0);
  await startMode('alternating');
  await button('应用到草稿').click();
  await button('双周分组').click();
  assert.equal(await page.locator('.group-column').count(), 5);
  assert.equal(await page.locator('.student-row').count(), 0);
  await button('单周分组').click();
  await button('01 李明').press('Enter');
  await button('双周分组').click();
  await button('移至第6组组末').press('Enter');
  await page
    .locator('.group-column')
    .nth(0)
    .getByRole('button', { name: '01 李明', exact: true })
    .waitFor();
  await button('01 李明').click();
  await button('单周分组').click();
  await button('06 唐语桐').click();
  await page
    .locator('.group-column')
    .nth(0)
    .getByRole('button', { name: '01 李明', exact: true })
    .waitFor();
  await button('双周分组').click();
  await button('06 唐语桐').click();
  await button('移至未分组').click();
  await page
    .getByRole('region', { name: '未分组学生' })
    .getByRole('button', { name: '06 唐语桐', exact: true })
    .click();
  await button('移至第6组组末').click();
  await button('设置第6组').click();
  await dialog().getByLabel('组长安排').selectOption('a-06');
  await button('应用到草稿').click();
  await shot('alternating-board-light-1366x768');

  await button('查看今日安排').click();
  await mode('第3组');
  assert.equal((await stateFromMock('calendar')).plan.mode, 'weekly');
  await button('调整规则').click();
  await assertDay('2026-12-19', '第6组', '补双周一');
  await shot('makeup-light-1366x768');
  await button('第 17 教学周 · 单周').click();
  await assertDay('2026-12-21', '第1组');
  await assertDay('2026-12-22', '休息日', '停课');
  await button('第 18 教学周 · 双周').click();
  await assertDay('2026-12-28', '第6组');
  await shot('alternating-rules-light-1366x768');
  await button('切换明暗主题').click();
  await shot('alternating-rules-dark-1366x768');
  await button('保存排班').click();
  await mode('排班已保存到服务端');
  const alternating = await stateFromMock('calendar');
  assert.equal(alternating.plan.mode, 'alternating');
  assert.deepEqual(
    alternating.plan.groups.slice(0, 5).map((group) => group.groupId),
    initial.plan.groups.map((group) => group.groupId),
  );
  assertMembers(alternating);

  // Keep the same isolated Mock across a reload, then seed a future override via its public API.
  await page.reload();
  await button('轮换规则').click();
  await mode('单双周轮换');
  const api = '/api/v1/classes/class-a';
  const params = '?scenario=calendar';
  const me = await (await page.request.get(origin + '/api/v1/me' + params)).json();
  async function action(type, date, input) {
    const result = await (
      await page.request.get(origin + api + '/duty/days' + params + '&from=' + date + '&to=' + date)
    ).json();
    const response = await page.request.post(origin + api + '/duty/actions' + params, {
      headers: { Origin: origin, 'X-CSRF-Token': me.csrfToken },
      data: { type, date, operationId: crypto.randomUUID(), guard: result.days[0].guard, ...input },
    });
    assert.equal(response.status(), 200, await response.text());
  }
  await action('override', '2026-12-23', {
    target: { kind: 'group', groupId: alternating.plan.groups[5].groupId },
  });
  await action('override', '2026-12-16', {
    target: { kind: 'group', groupId: alternating.plan.groups[5].groupId },
  });
  await action('confirm', '2026-12-16', {
    groupId: alternating.plan.groups[5].groupId,
    actualStudentId: 'a-06',
  });
  await startMode('weekly');
  assert(await button('应用到草稿').isDisabled());
  await dialog().getByLabel('第6组的成员去向').selectOption('g1');
  await dialog()
    .getByText(/12月23日.*临时安排/)
    .waitFor();
  await shot('merge-review-dark-1366x768');
  await button('应用到草稿').click();
  await button('撤销一步').click();
  await mode('单双周轮换');
  await startMode('weekly');
  await dialog().getByLabel('第6组的成员去向').selectOption('g1');
  await button('应用到草稿').click();
  await button('保存排班').click();
  await dialog()
    .getByText(/12月23日.*临时安排/)
    .waitFor();
  await button('确认影响并保存').click();
  await mode('排班已保存到服务端');
  const weekly = await stateFromMock('calendar');
  assert.equal(weekly.plan.mode, 'weekly');
  assertMembers(weekly);
  assert.equal(
    weekly.plan.groups[0].members.some((member) => member.studentId === 'a-06'),
    true,
  );
  await button('今日值日').click();
  await page.getByText(/第6组已履职 · 实际带队/).waitFor();
  assert.equal(await button('确认履职').count(), 0);

  await button('轮换规则').click();
  await startMode('continuous');
  await dialog().getByLabel('小组数量').fill('7');
  await dialog().getByLabel('起始上课日').fill('2026-12-20');
  await dialog()
    .getByRole('alert')
    .getByText(/普通周末及停课日/)
    .waitFor();
  await dialog().getByLabel('起始上课日').fill('2026-12-16');
  await button('应用到草稿').click();
  await assertDay('2026-12-16', '第1组');
  await assertDay('2026-12-19', '第4组', '补双周一');
  await button('第 17 教学周 · 单周').click();
  await assertDay('2026-12-21', '第5组');
  await assertDay('2026-12-22', '休息日', '停课');
  await assertDay('2026-12-23', '第6组');
  await assertDay('2026-12-24', '第7组');
  await shot('continuous-rules-dark-1366x768');
  await button('保存排班').click();
  await mode('排班已保存到服务端');
  const continuous = await stateFromMock('calendar');
  assert.equal(continuous.plan.mode, 'continuous');
  assert.equal(continuous.plan.groups.length, 7);
  assertMembers(continuous);
  await page.reload();
  await button('轮换规则').click();
  await mode('按教学日顺序轮换');
  assert.equal(await page.getByLabel('起始组', { exact: true }).inputValue(), 'g1');
  assert.equal(await page.locator('.rotation-sequence select').count(), 7);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByLabel('起始组', { exact: true }).selectOption('g2');
  const refreshedMe = await (await page.request.get(origin + '/api/v1/me' + params)).json();
  const { rosterRevision, calendarRevision, planRevision } = continuous.revisions;
  const concurrent = await page.request.put(origin + api + '/duty/plan' + params, {
    headers: { Origin: origin, 'X-CSRF-Token': refreshedMe.csrfToken },
    data: {
      operationId: crypto.randomUUID(),
      guard: { rosterRevision, calendarRevision, planRevision },
      plan: continuous.plan,
      effectiveFrom: '2026-12-16',
    },
  });
  assert.equal(concurrent.status(), 200, await concurrent.text());
  await button('保存排班').click();
  await page.getByText(/草稿已保留/).waitFor();
  assert.equal(await page.getByLabel('起始组', { exact: true }).inputValue(), 'g2');
  assert.deepEqual(errors, []);
  console.log(
    'PASS 1366×768 双主题、5→10→5、7 组连续轮换、取消与撤销、跨周和未分组、补课与停课、移除临时安排、履职快照及重载',
  );
} catch (error) {
  if (shots && page) await page.screenshot({ path: join(shots, 'rules-failure.png') });
  throw error;
} finally {
  await browser?.close();
  server.kill();
}
