import { test } from "node:test";
import assert from "node:assert/strict";
import { localDate, weekday, teachingProgress, presentation } from "../src/school-calendar/model.ts";

test("manual teaching weeks are independent of the real Thursday date", () => {
  const date = new Date(2026, 11, 10, 23, 59);
  assert.equal(localDate(date, "zh"), "12月10日");
  assert.equal(localDate(date, "en"), "Dec 10");
  assert.equal(localDate(date, "zh", true), "2026年12月10日");
  assert.equal(weekday(date), "周四");
  assert.equal(localDate(new Date(2027, 0, 1), "en", true), "Jan 1, 2027");
  assert.equal(localDate(new Date(2028, 1, 29), "zh"), "2月29日");
  assert.equal(weekday(new Date(2026, 11, 13)), "周日");
  assert.equal(teachingProgress(15, 21).progress, 5 / 7);
});
test("invalid settings never produce NaN or an overfilled ring", () => {
  for (const current of [0, -1, 100, 1.5, NaN, Infinity, null, "15", {}, 1, 15, 99]) {
    for (const total of [0, -2, 1.5, NaN, Infinity, null, "21", {}, 1, 21, 99]) {
      const result = teachingProgress(current, total);
      assert.ok(Number.isFinite(result.progress) && result.progress > 0 && result.progress <= 1);
      assert.ok(result.currentWeek >= 1 && result.currentWeek <= result.totalWeeks);
    }
  }
  assert.equal(teachingProgress(22, 21).corrected, true);
  assert.equal(teachingProgress(21, 21).progress, 1);
  assert.equal(teachingProgress(15, 21).corrected, false);
});
test("small and medium use distinct layouts; preferences fit narrow cards", () => {
  assert.equal(presentation(136, 136, "auto").layout, "compact");
  assert.equal(presentation(280, 136, "auto").layout, "horizontal");
  assert.equal(presentation(136, 208, "auto").layout, "vertical");
  assert.equal(presentation(280, 136, "focus").layout, "focus");
});
