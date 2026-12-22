import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { defaults, platformRows } from "../src/attendance/model.ts";
import { fitPeriods } from "../src/attendance/periods.ts";
import { hostInstance } from "./host-harness.ts";

function half(n: number) {
  const entries = Array.from({ length: n }, (_, i) => ({
    name: "示例" + String(i).padStart(2, "0"), status: i < 2 ? "late" as const : "leave" as const,
  }));
  const lateCount = Math.min(2, n), leaveCount = n - lateCount;
  return { entries, lateCount, leaveCount, marked: true, presentCount: 49 - leaveCount };
}
const data = (am: number, pm: number) => ({
  platform: true, configured: true, expectedCount: 49, morning: half(am), afternoon: half(pm),
});

test("attendance periods share spare height and never scroll a complete list", () => {
  for (const [am, pm] of [[18, 0], [0, 18], [19, 1], [19, 19], [1, 1]]) {
    const rows = platformRows(data(am, pm), "summary", true);
    for (const periodLayout of ["auto", "columns", "rows"]) {
      for (const nameScroll of ["auto", "horizontal", "vertical"]) {
        for (const [w, h] of [[101,101], [243,101], [368,227], [510,227], [510,500], [1060,900]]) {
          const layout = fitPeriods(rows, w, h, { ...defaults, periodLayout, nameScroll });
          if (!layout.sideBySide) assert.ok(layout.rows[0].h + layout.rows[1].h + 2 * layout.gap + 1 <= layout.bodyHeight);
          for (const row of layout.rows) {
            assert.ok(row.h >= row.viewportHeight);
            assert.equal(row.distance > 0, row.trackWidth > row.nameWidth || row.trackHeight > row.viewportHeight);
            if (w === 1060) assert.equal(row.distance, 0);
            if (w === 510 && h === 227 && periodLayout === "rows" && (am === 0 || pm === 0)) assert.equal(row.distance, 0);
          }
        }
      }
    }
  }
});

test("wide cards align columns and keep aggregate counts visible when names are hidden", () => {
  const rows = platformRows(data(4, 1), "summary", false);
  const layout = fitPeriods(rows, 510, 227, defaults);
  assert.equal(layout.sideBySide, true);
  assert.ok(layout.top > 0);
  for (const row of layout.rows) {
    assert.equal(row.lines.length, 0);
    assert.match(row.status ?? "", /假.*迟/);
    assert.equal(row.distance, 0);
  }
});

test("native attendance tracks move on the selected axis, reverse and stop on keypad, hiding or resizing", async () => {
  const code = readFileSync(new URL("../dist/widgets/attendance/index.js", import.meta.url), "utf8");
  for (const periodLayout of ["rows", "columns"]) for (const nameScroll of ["horizontal", "vertical"]) {
    const settings = { _teaching: data(28, 0), periodLayout, nameScroll };
    const h = await hostInstance(code, settings, { width: 560, height: 277 });
    const track = () => h.styles().find(s => s.transition?.startsWith("transform "));
    assert.match(h.text(), /上午.*示例27.*下午/s);
    assert.ok(h.styles().some(s => s.width === (periodLayout === "columns" ? 1 : "100%") &&
      s.height === (periodLayout === "columns" ? "100%" : 1)));
    assert.equal(h.timers.size, 1);
    assert.equal(track().transform, "translate(0px, 0px)");
    await h.tick(Date.now());
    assert.match(track().transform, nameScroll === "horizontal" ? /translate\(-\d+px, 0px\)/ : /translate\(0px, -\d+px\)/);
    assert.match(track().transition, /ms linear/);
    await h.tick(Date.now());
    assert.equal(track().transform, "translate(0px, 0px)");
    for (const override of [
      { _rollCall: { period: "morning", digits: "007", late: false, feedback: "" } },
      { showNames: false }, { _teaching: { ...settings._teaching, expired: true } },
    ]) {
      await h.event("settings", { ...settings, ...override });
      assert.equal(h.timers.size, 0);
      assert.doesNotMatch(h.text(), /示例/);
      await h.event("settings", settings);
      assert.equal(h.timers.size, 1);
    }
    await h.event("resize", { width: 1110, height: 950 });
    assert.equal(h.timers.size, 0);
    assert.equal(track(), undefined);
    assert.deepEqual(h.errors, []);
  }
});
