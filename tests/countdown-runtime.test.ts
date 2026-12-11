import { palettes } from "../shared/design-tokens.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostInstance as rawHostInstance } from "./host-harness.ts";

const bundle = readFileSync(new URL("../countdown/dist/widgets/countdown/index.js", import.meta.url), "utf8");
test("Countdown bundle mounts, updates settings and themes, and isolates instances", async () => {
  const a = await hostInstance(bundle, { eventName: "期末考试", targetDate: "2026-12-11" });
  const b = await hostInstance(bundle, { eventName: "运动会", targetDate: "2026-12-12" });
  assert.match(a.text(), /期末考试1天/);
  assert.match(a.text(), /2026年12月11日/); assert.match(b.text(), /运动会2天/);
  await a.event("settings", { eventName: "月考", targetDate: "2026-12-20", theme: "dark" });
  assert.match(a.text(), /月考10天/); assert.equal(a.background(), palettes.dark.bg);
  assert.match(b.text(), /运动会2天/);
  await a.event("settings", { targetDate: "2026-12-20", showDays: false });
  assert.doesNotMatch(a.text(), /10天/); assert.match(a.text(), /2026年12月20日/);
  await a.event("settings", { targetDate: "2026-12-20", showTargetDate: false });
  assert.doesNotMatch(a.text(), /2026年/); assert.match(a.text(), /10天/);
  await a.event("settings", { targetDate: "2026-12-20" });
  await a.event("resize", { width: 136, height: 136 });
  assert.doesNotMatch(a.text(), /2026年/); assert.match(a.text(), /10天/);
  await a.event("resize", { width: 280, height: 280 });
  assert.match(a.text(), /2026年12月20日/);
  await a.event("appearance", { dark: true }); assert.equal(a.background(), palettes.dark.bg);
  await a.event("settings", { targetDate: "2027-02-29" }); assert.match(a.text(), /检查日期/);
  await a.event("settings", {}); assert.match(a.text(), /设置日期/);
  assert.deepEqual(a.errors, []); assert.deepEqual(b.errors, []);
});
test("minute ticks do not repaint date-only Countdown; clock jumps, midnight and time deadlines work", async () => {
  const a = await hostInstance(bundle, { targetDate: "2026-12-11" });
  const batches = a.batches();
  await a.tick(new Date(2026, 11, 10, 23, 59, 59).getTime()); assert.equal(a.batches(), batches);
  await a.tick(new Date(2026, 11, 11, 0, 0).getTime()); assert.match(a.text(), /今天/);
  await a.tick(new Date(2026, 11, 12).getTime()); assert.match(a.text(), /已结束/);
  await a.tick(new Date(2026, 11, 10).getTime()); assert.match(a.text(), /1天/);
  assert.equal(a.timers.size, 1);
  await a.event("settings", { targetDate: "2026-12-10", targetTime: "00:30" });
  assert.match(a.text(), /今天/); assert.match(a.text(), /剩余 0小时30分钟/);
  await a.tick(new Date(2026, 11, 10, 0, 30).getTime()); assert.match(a.text(), /已结束/);
  assert.deepEqual(a.errors, []);
});

function hostInstance(bundle: string, settings = {}, size = { width: 424, height: 280 }) { return rawHostInstance(bundle, settings, size); }
