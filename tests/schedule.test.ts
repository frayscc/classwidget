import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dayNumber, parseDay } from "../schedule/src/dates.ts";
import { defaults, sampleData } from "../schedule/src/defaults.ts";
import { newAnchor, weekState } from "../schedule/src/weeks.ts";
import { parseData } from "../schedule/src/parse.ts";
import { resolveDay } from "../schedule/src/rules.ts";
import { lessonStatus } from "../schedule/src/status.ts";
const d = (day: number, hour = 8, minute = 0) => new Date(2026, 11, day, hour, minute);
const settings = { ...defaults, firstWeekStart: "2026-08-31", lastWeekEnd: "2027-01-24" };
const anchor = newAnchor(d(7), 15);

test("15周周一 / 周五、16周周一 / 周三及周日到周一切换", () => {
  for (const [date, week, parity] of [[7, 15, "odd"], [11, 15, "odd"], [14, 16, "even"], [16, 16, "even"], [13, 15, "odd"]] as const) {
    const state = weekState(d(date), settings, anchor);
    assert.equal(state.week, week); assert.equal(state.parity, parity); assert.equal(state.kind, "active");
    const result = resolveDay(sampleData, d(date), state.parity);
    assert.deepEqual(result.lessons, sampleData[parity][d(date).getDay()] ?? []);
  }
  assert.equal(weekState(new Date(2026, 11, 13, 23, 59, 59), settings, anchor).week, 15);
  assert.equal(weekState(new Date(2026, 11, 14, 0, 0), settings, anchor).week, 16);
});
test("周六调休周一、周日调休周三；可提前指定双周来源而非跟随当天单周", () => {
  const data = structuredClone(sampleData);
  data.exceptions.push({ date: "2026-12-12", weekday: 1 }, { date: "2026-12-13", weekday: 3, parity: "even" });
  assert.deepEqual(resolveDay(data, d(12), "odd").lessons, data.odd[1]);
  assert.deepEqual(resolveDay(data, d(13), "odd").lessons, data.even[3]);
  assert.deepEqual(resolveDay(data, d(14), "even").lessons, data.even[1]);
  assert.equal(resolveDay(sampleData, d(12), "odd").lessons.length, 0);
});
test("工作日停课、局部替换 / 删除 / 新增 / 改时，优先级与日期隔离", () => {
  const data = structuredClone(sampleData);
  data.exceptions.push({ date: "2026-12-07", patches: [{ id: "2", subject: "临时化学" }, { id: "3", remove: true }, { id: "7", subject: "活动", start: "16:00", end: "16:30" }, { id: "4", start: "10:40", end: "11:20" }] });
  const result = resolveDay(data, d(7), "odd");
  assert.equal(result.error, ""); assert.equal(result.lessons[0].subject, "语文");
  assert.equal(result.lessons.find(l => l.id === "2")?.subject, "临时化学");
  assert.equal(result.lessons.some(l => l.id === "3"), false);
  assert.equal(result.lessons.find(l => l.id === "4")?.start, "10:40");
  assert.equal(result.lessons.at(-1)?.subject, "活动");
  assert.equal(sampleData.odd[1][1].subject, "数学");
  assert.deepEqual(resolveDay(data, d(8), "odd").lessons, sampleData.odd[2]);
  data.exceptions.push({ date: "2026-12-08", holiday: true, weekday: 1, parity: "even" });
  assert.equal(resolveDay(data, d(8), "odd").lessons.length, 0);
  data.exceptions[1].patches = [{ id: "1", subject: "临时返校" }];
  assert.equal(resolveDay(data, d(8), "odd").lessons.length, 1);
  assert.equal(resolveDay(data, d(8), "odd").lessons[0].subject, "临时返校");
});
test("上课前、当前课程、课间、边界时刻、课程结束、休息", () => {
  const lessons = sampleData.odd[1];
  assert.equal(lessonStatus(lessons, d(7, 7, 30)).kind, "before");
  assert.equal(lessonStatus(lessons, d(7, 7, 40)).current?.id, "1");
  const current = lessonStatus(lessons, d(7, 8, 0));
  assert.equal(current.current?.subject, "语文"); assert.equal(current.remaining, 20); assert.equal(current.progress, .5);
  const gap = lessonStatus(lessons, d(7, 8, 20));
  assert.equal(gap.kind, "break"); assert.equal(gap.next?.subject, "数学"); assert.equal(gap.remaining, 10);
  assert.equal(lessonStatus(lessons, d(7, 8, 30)).current?.subject, "数学");
  assert.equal(lessonStatus(lessons, d(7, 15, 30)).kind, "ended");
  assert.equal(lessonStatus([], d(7)).kind, "rest");
});
test("锚点可重启恢复、周次重校准、首周和末周边界与日期校验", () => {
  const manual = newAnchor(d(7), 15);
  assert.equal(weekState(d(14), defaults, JSON.parse(JSON.stringify(manual))).week, 16);
  assert.equal(weekState(d(14), { ...defaults, currentWeek: 18 }, newAnchor(d(14), 18)).week, 18);
  assert.equal(weekState(d(14), { ...settings, currentWeek: 18 }, manual).week, 16, "explicit start has priority");
  assert.equal(weekState(new Date(2026, 7, 30), settings, anchor).kind, "before");
  assert.equal(weekState(new Date(2027, 0, 24, 23), settings, anchor).kind, "active");
  assert.equal(weekState(new Date(2027, 0, 25), settings, anchor).kind, "after");
  assert.equal(weekState(d(7), { ...settings, firstWeekStart: "2026-09-01" }, anchor).kind, "invalid");
  assert.equal(weekState(d(7), { ...settings, lastWeekEnd: "2027-02-01" }, anchor).kind, "invalid");
  assert.equal(parseDay("2027-02-29"), null); assert.notEqual(parseDay("2028-02-29"), null);
});
test("配置解析拒绝重复节次、重叠时间、重复日期与非法临时调课", () => {
  assert.equal(parseData("").sample, true);
  assert.equal(parseData(JSON.stringify(sampleData)).error, "");
  assert.notEqual(parseData("garbage").error, "");
  const data = structuredClone(sampleData); data.odd[1][1].start = "08:00";
  assert.match(parseData(JSON.stringify(data)).error, /重叠/);
  data.odd[1][1].start = "08:30"; data.exceptions.push({ date: "2026-12-07", patches: [{ id: "2", start: "07:50" }] });
  assert.match(resolveDay(data, d(7), "odd").error, /重叠/);
  data.exceptions.push({ date: "2026-12-07", holiday: true });
  assert.match(parseData(JSON.stringify(data)).error, /重复/);
});
test("本地日期与周一计算在夏令时切换时不漂移", () => {
  const module = new URL("../schedule/src/weeks.ts", import.meta.url).href;
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `import assert from 'node:assert/strict';import {weekState,newAnchor} from ${JSON.stringify(module)};const a=new Date(2026,2,2);const s={currentWeek:1,firstWeekStart:'2026-03-02',lastWeek:21,lastWeekEnd:''};assert.equal(weekState(new Date(2026,2,8,23,59),s,newAnchor(a,1)).week,1);assert.equal(weekState(new Date(2026,2,9),s,newAnchor(a,1)).week,2);`], { env: { ...process.env, TZ: "America/New_York" }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});
