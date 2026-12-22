import { loopbackPort } from './loopback-port.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const port = await loopbackPort();
const origin = 'http://127.0.0.1:' + port;
const shots = process.env.CW_STUDIO_SHOTS;
const child = spawn(process.execPath, ['scripts/dev.mjs'], {
  env: { ...process.env, CW_STUDIO_PORT: String(port), CW_STUDIO_STATIC: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
});

let browser;
let page;
try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('独立预览启动超时')), 45_000);
    child.stdout.on('data', (data) => {
      if (String(data).includes(origin)) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(Error('预览已退出 ' + code));
    });
  });
  if (shots) await mkdir(shots, { recursive: true });
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
  const sockets = [];
  page.on('websocket', (socket) => sockets.push(socket.url()));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const group = (n) => page.locator('.group-column').nth(n - 1);
  const captain = (n, label) => group(n).locator('.captain').getByText(label, { exact: true }).waitFor();
  const dialog = () => page.getByRole('dialog');
  const api = origin + '/api/v1/classes/class-a/duty/plan';
  const state = async () => {
    const result = await page.request.get(api);
    assert.equal(result.status(), 200);
    return result.json();
  };
  const save = async () => {
    await button('保存排班').click();
    await page.getByText('排班已保存到服务端', { exact: true }).waitFor();
    return state();
  };
  const mode = async (value) => {
    await button('更改排班方式').click();
    await dialog().getByLabel('排班方式', { exact: true }).selectOption(value);
  };
  const editLeader = async (index, value) => {
    await button('设置第' + index + '组').click();
    await dialog().getByLabel('组长安排').selectOption(value);
    await button('应用到草稿').click();
  };
  const capture = async (name) => {
    if (shots) await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' });
  };

  await page.goto(origin);
  assert(!/\/\@vite\/client/.test(await (await page.request.get(origin)).text()));
  await button('分组排班').click();
  await captain(1, '固定 · 李明（01）');
  const initial = await state();
  const ids = (plan) =>
    plan.groups.flatMap((group) => group.members.map((member) => member.studentId)).sort();
  assert.equal(ids(initial.plan).length, 49);
  await editLeader(4, 'rotate');
  await editLeader(5, 'least');
  await mode('continuous');
  await dialog().getByLabel('小组数量').fill('7');
  await button('应用到草稿').click();
  await captain(7, '未分配成员');
  await button('设置第7组').click();
  assert.equal(await dialog().getByLabel('组长安排').inputValue(), ':fixed');
  await button('取消').click();
  const continuous = await save();
  assert.deepEqual(
    continuous.plan.groups.slice(5).map((group) => group.leadership),
    [
      { policy: 'fixed', captainId: null },
      { policy: 'fixed', captainId: null },
    ],
  );
  assert.deepEqual(
    continuous.plan.groups.slice(3, 5).map((group) => group.leadership),
    [{ policy: 'rotate' }, { policy: 'least' }],
  );

  await mode('alternating');
  await button('应用到草稿').click();
  await button('单周分组').click();
  await button('02 沈书妍').click();
  await button('03 林浩宇').click();
  await captain(2, '待指定组长');
  await captain(3, '待指定组长');
  await button('撤销一步').click();
  await captain(2, '固定 · 沈书妍');
  await captain(3, '固定 · 林浩宇');

  async function moveCaptain() {
    await button('01 李明').press('Enter');
    await button('双周分组').click();
    await button('移至第8组组末').press('Enter');
    await captain(3, '待指定组长');
  }
  await moveCaptain();
  await button('单周分组').click();
  await captain(1, '待指定组长');
  await button('撤销一步').click();
  await captain(1, '固定 · 李明（01）');
  await moveCaptain();
  await button('设置第8组').click();
  assert.equal(await dialog().getByLabel('组长安排').inputValue(), ':fixed');
  await capture('leader-unassigned-dialog-1366x768');
  await button('取消').click();
  await capture('alternating-pending-leader-1366x768');
  await button('轮换规则').click();
  await page.locator('[data-date="2026-12-16"]').getByText('待指定组长', { exact: true }).waitFor();
  await button('预览未来 10 天').click();
  await dialog().locator('.preview-day').first().getByText('待指定组长', { exact: true }).waitFor();
  await button('关闭预览').click();

  const awaiting = await save();
  assert.equal(awaiting.plan.groups.length, 10);
  assert.deepEqual(ids(awaiting.plan), ids(initial.plan));
  assert.deepEqual(awaiting.plan.groups[0].leadership, { policy: 'fixed', captainId: null });
  assert(
    awaiting.plan.groups
      .slice(5)
      .every((group) => group.leadership.policy === 'fixed' && group.leadership.captainId === null),
  );
  await button('今日值日').click();
  await page.locator('.today-hero').getByText('待指定组长', { exact: true }).waitFor();
  assert(await button('确认履职').isDisabled());
  await capture('today-pending-leader-1366x768');

  await button('去指定组长').click();
  await dialog().getByLabel('组长安排').selectOption('a-01');
  await button('应用到草稿').click();
  await save();
  await page.reload();
  await button('分组排班').click();
  await captain(3, '固定 · 李明（01）');
  await button('今日值日').click();
  await button('确认履职').click();
  await button('确认记录').click();
  await page.getByText('本组已确认', { exact: true }).waitFor();

  await button('分组排班').click();
  await mode('weekly');
  assert(await button('应用到草稿').isDisabled());
  await dialog().getByLabel('第8组的成员去向').selectOption('g1');
  await button('应用到草稿').click();
  await button('保存排班').click();
  await button('确认影响并保存').click();
  await page.getByText('排班已保存到服务端', { exact: true }).waitFor();
  const merged = await state();
  assert.equal(merged.plan.groups.length, 5);
  assert.deepEqual(ids(merged.plan), ids(initial.plan));
  assert.deepEqual(merged.plan.groups[0].leadership, { policy: 'fixed', captainId: null });
  assert.deepEqual(
    merged.plan.groups.slice(3).map((group) => group.leadership),
    [{ policy: 'rotate' }, { policy: 'least' }],
  );
  await button('今日值日').click();
  await page.getByText(/第8组已履职.*李明（01）/).waitFor();

  const session = await (await page.request.get(origin + '/api/v1/me')).json();
  const { planRevision, rosterRevision, calendarRevision } = merged.revisions;
  const flexible = {
    ...merged.plan,
    duties: 'flexible',
    groups: merged.plan.groups.map((group) => ({
      ...group,
      leadership: { policy: 'least' },
      members: group.members.map((member) => ({ ...member, area: null })),
    })),
  };
  delete flexible.unassignedAreas;
  const seed = await page.request.put(api, {
    headers: { Origin: origin, 'X-CSRF-Token': session.csrfToken },
    data: {
      operationId: crypto.randomUUID(),
      guard: { planRevision, rosterRevision, calendarRevision },
      plan: flexible,
      effectiveFrom: '2026-12-16',
    },
  });
  assert.equal(seed.status(), 200, await seed.text());
  await page.reload();
  await button('分组排班').click();
  await mode('alternating');
  await button('应用到草稿').click();
  const expandedFlexible = await save();
  assert(expandedFlexible.plan.groups.every((group) => group.leadership.policy === 'least'));
  assert.deepEqual(ids(expandedFlexible.plan), ids(initial.plan));
  // Select across board rows, then move across weeks in one reversible action.
  await button('单周分组').click();
  const chooseTwo = async () => {
    await button('多选学生').click();
    for (const n of [1, 2]) await group(n).locator('button.student-row').first().click();
    await page.getByText('已选 2 人', { exact: true }).waitFor();
  };
  await chooseTwo();
  await button('双周分组').click();
  await group(1).getByText('分到本组', { exact: true }).click();
  assert.equal(await group(1).locator('button.student-row').count(), 2);
  await button('撤销一步').click();
  assert.equal(await group(1).locator('button.student-row').count(), 0);
  await button('单周分组').click();
  await chooseTwo();
  await capture('duty-batch');
  await button('组长次数 +1').click();
  await button('撤销一步').click();
  assert(await button('保存排班').isDisabled());
  await chooseTwo();
  await button('组长次数 +1').click();
  const counted = await save();
  const byId = (data, id) => data.counts.find((row) => row.studentId === id)?.count ?? 0;
  for (const g of expandedFlexible.plan.groups.slice(0, 2)) {
    const id = g.members[0].studentId;
    assert.equal(byId(counted, id), byId(expandedFlexible, id) + 1);
  }
  assert.deepEqual(counted.plan, expandedFlexible.plan);
  assert.deepEqual(sockets, []);
  console.log(
    'PASS 固定职责扩组、跨组移动和交换、撤销与指定组长、保存重载、缩组去向和历史、灵活职责策略、跨周多选分组、批量计次与撤销、无热更新连接',
  );
} finally {
  await browser?.close();
  child.kill();
}
