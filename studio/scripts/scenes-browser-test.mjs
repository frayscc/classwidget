import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function verifyScenes(page, button) {
  await button('动态场景').click();
  const model = JSON.parse(await readFile(new URL('../../assets/scenes/christmas.json', import.meta.url)));
  const preview = page.locator('.scene-view canvas');
  await preview.waitFor();
  assert.equal(await preview.getAttribute('aria-label'), model.name + '静态预览');
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.scene-view canvas');
    return canvas && canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
      .data.filter((value, index) => index % 4 === 3 && value > 0).length > 20000;
  });
  if (process.env.CW_SCENE_SCREENSHOT)
    await page.screenshot({path: process.env.CW_SCENE_SCREENSHOT});
  const file = page.getByLabel('场景文件');
  const upload = (json) => file.setInputFiles({
    name: 'scene.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)),
  });
  await upload({ ...model, url: 'https://example.test' });
  await page.getByText(/不能包含额外字段/).waitFor();
  await upload({ ...model, name: '冬日课堂' });
  await button('确认导入').waitFor();
  assert.equal(await page.locator('.scene-list button').count(), 1);
  await button('确认导入').click();
  await page.getByText(/已导入，教室端/).waitFor();
  assert.equal(await page.locator('.scene-list button').count(), 2);
  await button('删除').click();
  await button('取消').click();
  await button('删除').click();
  await button('确认删除').click();
  await page.getByText(/已从场景库删除/).waitFor();
  assert.equal(await page.locator('.scene-list button').count(), 1);
  assert.equal(await button('删除').count(), 0);
  console.log('Studio scenes: bundled preview, validation, confirm/import, cancel/delete passed');
}
