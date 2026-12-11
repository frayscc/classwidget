import { palettes } from "../shared/design-tokens.ts";
// Exercise the actual compiled SDK bundle at its host boundary, with no DOM shim.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hostInstance } from "./host-harness.ts";
import { readFileSync } from "node:fs";

const bundle = readFileSync(new URL("../dist/widgets/school-calendar/index.js", import.meta.url), "utf8");
const instance = (settings = {}, size = { width: 424, height: 280 }) => hostInstance(bundle, settings, size);

test('built bundle reacts to settings, themes, and resizing; instances stay isolated', async () => {
  const a = await instance(); const b = await instance({ currentWeek: 3 });
  assert.match(a.text(), /12月10日第15周 · 周四15\/21/);
  assert.equal(a.circles().length, 2);
  await a.event('settings', { currentWeek: 7, totalWeeks: 28, theme: 'dark' });
  assert.match(a.text(), /第7周/); assert.match(a.text(), /7\/28/);
  assert.equal(a.background(), palettes.dark.bg);
  assert.match(b.text(), /第3周/);
  assert.ok(Math.abs(a.circles()[1].props.strokeDashoffset - Math.PI * 88 * .75) < 1e-8);
  await a.event('settings', { showProgress: false, showWeek: false, showWeekday: false });
  assert.equal(a.circles().length, 0); assert.equal(a.text(), '12月10日');
  await a.event('settings', {});
  await a.event('resize', { width: 136, height: 136 }); assert.equal(a.circles().length, 0);
  await a.event('resize', { width: 424, height: 280 }); assert.equal(a.circles().length, 2);
  await a.event('appearance', { dark: true }); assert.equal(a.background(), palettes.dark.bg);
  const restarted = await instance({ currentWeek: 7, totalWeeks: 28 });
  assert.match(restarted.text(), /第7周/);
  assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
});
test('system clock jumps and midnight update date, without advancing teaching week', async () => {
  const a = await instance(); assert.equal(a.timers.size, 1);
  await a.tick(new Date(2026, 11, 11, 0, 0).getTime());
  assert.match(a.text(), /12月11日第15周 · 周五/);
  await a.tick(new Date(2026, 11, 9, 16, 0).getTime());
  assert.match(a.text(), /12月9日第15周 · 周三/);
  const before = a.batches();
  await a.tick(new Date(2026, 11, 9, 16, 1).getTime());
  assert.equal(a.batches(), before, 'unchanged day produces no rendering operations');
  assert.equal(a.timers.size, 1);
  assert.deepEqual(a.errors, []);
});
