import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostInstance } from "./host-harness.ts";
import { parts, clockLayout } from "../src/flip-clock/model.ts";
import { grid, tiles } from "../src/shortcuts/model.ts";
import { tokens } from "../shared/design-tokens.ts";

const bundle = (id: string) => readFileSync(new URL(`../dist/widgets/${id}/index.js`, import.meta.url), "utf8");
const clock = bundle("flip-clock"), shortcuts = bundle("shortcuts");
const list = Array.from({length: 12}, (_, i) => ({id: String(i), label: "课程" + i, kind: i % 2 ? "app" : "folder"}));

test("24-hour clock pads local fields and scales for four and six digits", () => {
  const t = new Date(2027, 0, 1, 5, 4, 3);
  assert.deepEqual(parts(t, true), ["05", "04", "03"]);
  assert.deepEqual(parts(t, false), ["05", "04"]);
  for (const seconds of [true, false]) {
    const groups = seconds ? 3 : 2;
    for (const width of [235, 378, 1090, 1650]) for (const height of [93, 220, 600]) {
      const m = clockLayout(width, height, seconds);
      assert.ok(groups * m.w + (groups - 1) * m.separator <= width);
      assert.ok(m.h <= height && m.digit >= 20 && m.digit * 1.42 <= m.w);
    }
  }
});

test("clock flips only changed leaves, settles, skips replay after wake and disposes old timers", async () => {
  const h = await hostInstance(clock, {}, undefined, {time: new Date(2026,11,10,23,58,30).getTime()});
  assert.equal(h.text(), "2358");
  assert.deepEqual([...h.timers.values()], [30005]);
  const next = new Date(2026,11,10,23,59,0,5).getTime();
  const leaves = () => h.styles().filter(s => s.opacity && s.transform);
  await h.tick(next);
  assert.equal(leaves().length, 2);
  assert.ok(leaves().every(s => s.transform === "scaleY(0.001)"));
  await h.tick(next + tokens.flipHalfMs);
  assert.equal(leaves().filter(s => s.transform === "scaleY(1)").length, 1);
  await h.tick(next + 300);
  assert.equal(h.text(), "2359");
  assert.equal(h.timers.size, 1);
  await h.tick(next + 60000);
  assert.equal(leaves().length, 4);
  await h.event("settings", {showSeconds: true});
  assert.equal(h.text(), "000000");
  assert.deepEqual([...h.timers.values()], [1000]);
  await h.tick(next + 78000);
  assert.equal(h.text(), "000018");
  assert.equal(h.timers.size, 1);
  await h.event("settings", {showSeconds: true, animate: false});
  await h.tick(next + 79000);
  assert.equal(h.text(), "000019");
  assert.equal(h.timers.size, 1);
  await h.event("settings", {});
  assert.deepEqual([...h.timers.values()], [41000]);
  assert.deepEqual(h.errors, []);
});

test("shortcut projection keeps only valid unique display fields and cannot pass paths", () => {
  assert.deepEqual(tiles(null), []);
  const app = { id: "1", label: "工具", kind: "app" };
  const icon = "data:image/png;base64," + readFileSync(new URL("../assets/icon.png", import.meta.url)).toString("base64");
  assert.deepEqual(tiles([{...app, icon:"file:///private"}]), [app]);
  assert.deepEqual(tiles([{...app, icon}]), [{...app, icon}]);
  const one = {id: "0", label: "数学", kind: "folder"};
  assert.deepEqual(tiles([{...one, path: "private"}, one, null, {...one,id: "12"}, {...one,id:"2",kind:"url"},
    {...one,id:"3",label:"  "}, {...one,id:"-1"}]), [one]);
});

test("shortcut capacity reserves navigation only for overflow and never shrinks labels", () => {
  for (const width of [101, 235, 366, 527, 1090]) for (const height of [93, 101, 226, 810]) {
    for (let i = 1; i <= 12; i++) {
      const m = grid(width, height, i);
      assert.ok(m.icon >= 32 && m.w >= 64 && m.h >= 61);
      assert.ok(m.w * m.columns + (m.columns - 1) * m.gap <= width);
      assert.ok(m.h * m.rows + (m.rows - 1) * m.gap + (m.pages > 1 ? m.footer + m.gap : 0) <= height);
    }
  }
  assert.equal(grid(235, 93, 3).pages, 1);
  assert.equal(grid(366, 226, 12).pages, 1);
});

test("shortcut bundle pages manually, updates hit targets after resize and resets on change", async () => {
  const h = await hostInstance(shortcuts, {_shortcuts: list}, {width:135,height:135});
  assert.deepEqual(h.shortcutTargets(), ["0"]);
  assert.equal(h.timers.size, 0);
  assert.match(h.text(), /1\/12$/);
  await h.event("pointer", {type:"click",target:h.pageControls()[0]});
  assert.match(h.text(), /12\/12$/);
  assert.deepEqual(h.shortcutTargets(), ["11"]);
  await h.event("pointer", {type:"click",target:h.pageControls()[1]});
  assert.deepEqual(h.shortcutTargets(), ["0"]);
  await h.event("resize", {width:418,height:276});
  assert.deepEqual(h.shortcutTargets(), list.map(t => t.id));
  assert.deepEqual(h.pageControls(), []);
  await h.event("settings", {_shortcuts:[list[4]]});
  assert.deepEqual(h.shortcutTargets(), ["4"]);
  await h.event("settings", {_shortcuts:[]});
  assert.match(h.text(), /添加/);
  assert.deepEqual(h.shortcutTargets(), []);
  assert.deepEqual(h.errors, []);
});
