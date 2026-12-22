import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function verifySetup(page, origin, token, password) {
  const shots = process.env.CW_STUDIO_SHOTS;
  const school = process.env.CW_SCHOOL_NAME;
  const schoolId = process.env.CW_SCHOOL_ID;
  const username = 'studio-admin';
  const setupButton = page.getByRole('button', { name: '创建管理员', exact: true });
  const setupCode = page.getByLabel('初始化码', { exact: true });
  const setPassword = page.getByLabel('设置密码', { exact: true });
  const confirm = page.getByLabel('确认密码', { exact: true });
  const shot = async name => {
    if (!shots) return;
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' });
  };
  await setupButton.waitFor();
  await page.getByText(school, { exact: true }).waitFor();
  await page.getByText(schoolId, { exact: false }).waitFor();
  assert.equal(await page.getByLabel('学校 ID').count(), 0);
  assert.equal(await setupCode.getAttribute('type'), 'password');
  await shot('setup-light');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => localStorage.setItem('studio-theme', 'dark'));
  await page.reload();
  await setupButton.waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot('setup-mobile-dark');
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.evaluate(() => localStorage.setItem('studio-theme', 'light'));
  await page.reload();
  await setupButton.waitFor();
  const peer = await page.context().browser().newPage();
  await peer.goto(origin);
  await peer.getByLabel('初始化码', { exact: true }).waitFor();
  let posts = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/installation') {
      posts++;
      assert.deepEqual(Object.keys(request.postDataJSON()).sort(), ['password', 'token', 'username']);
    }
  });
  await page.getByLabel('管理员账号').fill(username);
  await setupCode.fill(crypto.randomUUID());
  await setPassword.fill(password);
  await confirm.fill(crypto.randomUUID());
  await setupButton.click();
  await page.getByRole('alert').filter({ hasText: '两次密码不一致' }).waitFor();
  assert.equal(posts, 0);
  await confirm.fill(password);
  await setupButton.click();
  await page.getByRole('alert').filter({ hasText: '初始化码无效' }).waitFor();
  await setupCode.fill(token);
  await setupButton.click();
  await page.getByText(/管理员已创建/).waitFor();
  assert.equal(posts, 2);
  assert.equal(await page.getByLabel('教师账号').inputValue(), username);
  assert.equal(await page.getByLabel('密码', { exact: true }).inputValue(), '');
  assert.equal(await page.getByLabel('学校 ID').count(), 0);
  assert.equal(await page.getByText(schoolId, { exact: false }).count(), 0);
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href]));
  assert(!storage.includes(token) && !storage.includes(password));
  await peer.getByLabel('初始化码').fill(token);
  await peer.getByLabel('设置密码').fill(password);
  await peer.getByLabel('确认密码').fill(password);
  await peer.getByRole('button', { name: '创建管理员' }).click();
  await peer.getByRole('alert').filter({ hasText: '已经完成设置' }).waitFor();
  await peer.getByRole('button', { name: '重新读取学校状态' }).click();
  await peer.getByRole('button', { name: '登录', exact: true }).waitFor();
  await peer.close();
  await page.reload();
  await page.getByRole('button', { name: '登录', exact: true }).waitFor();
  assert.equal(await setupCode.count(), 0);
  await shot('login-light');
  console.log('PASS 初始化只读学校、凭据与密码校验、重复初始化拒绝、重载及无学校 ID 输入');
}

export async function verifyActivation(page, origin) {
  const teacher = 'activation-test';
  await page.getByLabel('教师姓名').fill('虚构教师');
  await page.getByLabel('账号', { exact: true }).fill(teacher);
  await page.getByRole('button', { name: '创建并生成激活码' }).click();
  const activation = await page.getByLabel('一次性激活码').inputValue();
  await page.getByRole('button', { name: '完成', exact: true }).click();
  const guest = await page.context().browser().newPage();
  await guest.goto(origin);
  await guest.getByRole('button', { name: '使用激活码' }).click();
  assert.equal(await guest.getByLabel('学校 ID').count(), 0);
  await guest.getByLabel('教师账号').fill(teacher);
  await guest.getByLabel('激活码', { exact: true }).fill(activation);
  await guest.getByLabel('设置密码').fill(crypto.randomUUID());
  await guest.getByRole('button', { name: '激活并登录' }).click();
  await guest.getByText('当前账号没有可访问的班级。').waitFor();
  await guest.close();
  console.log('PASS 学校管理员邀请及教师单校激活');
}
