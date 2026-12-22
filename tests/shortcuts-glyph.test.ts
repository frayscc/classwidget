import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostInstance } from "./host-harness.ts";
import { grid, monogram, tiles } from "../src/shortcuts/model.ts";

const folders = ["语", "数学", "七年级", "语文课件"].map((glyph, i) => ({
  kind: "folder", glyph, id: String(i), label: "课程" + i,
}));

test("shortcut labels stay separate from validated folder and web monograms", () => {
  assert.deepEqual(tiles(folders), folders);
  const plain = { id: "0", label: "资料", kind: "folder" };
  for (const glyph of ["", "语\n文", "语文课件夹", "A:B", 42]) {
    assert.deepEqual(tiles([{ ...plain, glyph }]), [plain]);
  }
  const app = { ...plain, kind: "app" };
  assert.deepEqual(tiles([{ ...app, glyph: "语" }]), [app]);
});

test("one to three characters share a single em, four occupy two rows in the same square", () => {
  for (const side of [48, 54, 76]) {
    const marks = folders.map(({ glyph }) => monogram(glyph, side));
    assert.deepEqual(marks.map(m => m.scaleX), [1, .5, 1 / 3, 1]);
    assert.deepEqual(marks.map(m => m.lines), [["语"], ["数学"], ["七年级"], ["语文", "课件"]]);
    assert.ok(marks.every(m => m.size >= 20 && m.size * m.lines.length <= m.face && m.top + m.face <= side));
    assert.ok(marks.every(m => m.top >= 8));
    assert.ok(marks.slice(0, 3).every(m => m.size === marks[0].size && m.size >= 20));
  }
  for (const [width, height] of [[109, 109], [251, 109], [384, 243]]) {
    for (const names of [true, false]) {
      const m = grid(width, height, 12, names, true);
      assert.ok(m.icon >= 48 && m.h >= m.icon + (names ? 29 : 0));
      assert.ok(m.w * m.columns + (m.columns - 1) * m.gap <= width);
      assert.ok(m.h * m.rows + (m.rows - 1) * m.gap + (m.pages > 1 ? m.footer + m.gap : 0) <= height);
    }
  }
});

test("native shortcut bundle hides folder and application names without losing targets", async () => {
  const bundle = readFileSync(new URL("../dist/widgets/shortcuts/index.js", import.meta.url), "utf8");
  const _shortcuts = [...folders, { id: "4", kind: "app", label: "白板" }];
  const h = await hostInstance(bundle, { _shortcuts }, { width: 418, height: 277 });
  assert.match(h.text(), /课程0/);
  assert.match(h.text(), /白板/);
  await h.event("settings", { _shortcuts, showNames: false, theme: "dark" });
  assert.equal(h.text(), "语数学七年级语文课件");
  assert.deepEqual(h.shortcutTargets(), ["0", "1", "2", "3", "4"]);
  assert.ok(h.styles().some(s => s.transform === "scaleX(0.5)"));
  assert.ok(h.styles().some(s => s.transform === "scaleX(" + 1 / 3 + ")"));
  await h.event("settings", { _shortcuts });
  assert.match(h.text(), /课程0/);
  assert.match(h.text(), /白板/);
  assert.deepEqual(h.errors, []);
});

test("system and web tiles receive no target or remote image and keep stable native hit IDs", async () => {
  const visible = [
    { id:"0", kind:"computer", label:"此电脑" },
    { id:"1", kind:"recycle", label:"回收站" },
    { id:"2", kind:"web", label:"班级作业", glyph:"作业" },
    { id:"3", kind:"web", label:"物理实验", glyph:"交互实验" },
  ];
  const _shortcuts = visible.map(t => ({ glyph:"错", ...t, path:"secret", url:"https://example.org",
    icon:"https://example.org/favicon.ico" }));
  assert.deepEqual(tiles(_shortcuts), visible);
  const bundle = readFileSync(new URL("../dist/widgets/shortcuts/index.js", import.meta.url), "utf8");
  const h = await hostInstance(bundle, { _shortcuts }, { width:418, height:277 });
  assert.match(h.text(), /此电脑回收站/);
  assert.doesNotMatch(h.text(), /secret|https:|错/);
  for (const material of ["transparent", "glass", "colorful"]) {
    await h.event("settings", { _shortcuts, showNames:false, material, color:"teal" });
    assert.deepEqual(h.shortcutTargets(), ["0", "1", "2", "3"]);
    assert.equal(h.text(), "作业交互实验");
  }
  assert.deepEqual(h.errors, []);
});
