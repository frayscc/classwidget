import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const root = path.resolve(import.meta.dirname, "..");
const exe = process.argv[2] || path.join(process.env.LOCALAPPDATA, "Programs/Vitrine/vitrine.exe");
const out = process.env.CLASSWIDGET_RENDER_OUTPUT || path.join(root, ".local", "phase21-icons");
const profile = path.join(root, ".local", "21-icons-profile");
mkdirSync(profile, { recursive: true });
mkdirSync(out, { recursive: true });
assert.ok(readFileSync(path.join(root, "dist/widgets/shortcuts/index.js"), "utf8").includes("recycle"),
  "Run npm run build first");
const column = ["语", "数", "英", "物", "化", "历", "道", "生物", "实验"]
  .map(glyph => ({ label:glyph, glyph, kind:"folder" }));
const folders = ["语", "数学", "七年级", "语文课件"]
  .map(glyph => ({ label:glyph, glyph, kind:"folder" }));
const sites = [
  { kind:"computer", label:"此电脑" }, { kind:"recycle", label:"回收站" },
  { kind:"web", label:"校内网" }, { kind:"web", label:"作业", glyph:"作业" },
  { kind:"web", label:"物理交互实验", glyph:"物理实验" }, { kind:"web", label:"专训答案", glyph:"看答案" },
];
for (const theme of ["light", "dark"]) {
  function show(id, w, h, items, settings = {}) {
    const file = path.join(out, `${id}-${theme}-${w}x${h}.png`);
    const _shortcuts = items.map((item, i) => ({ id:String(i), ...item }));
    const result = spawnSync(exe,
      ["render", path.join(root, "dist"), "shortcuts", "--size", `${w}x${h}`, "--scale", "1",
        "--settings", JSON.stringify({ theme, _shortcuts, ...settings }), "--out", file],
      { windowsHide:true, encoding:"utf8", env:{ ...process.env, APPDATA:profile, CLASSWIDGET_DATA_DIR:profile } });
    assert.equal(result.status, 0, result.stderr || result.stdout || String(result.error));
    const png = readFileSync(file);
    assert.equal(png.toString("ascii", 1, 4), "PNG");
    assert.equal(png.readUInt32BE(16), w);
    assert.equal(png.readUInt32BE(20), h);
    console.log(file);
  }
  for (const material of ["transparent", "glass"]) {
    show("subjects-" + material, 135, 843, column, { material, showNames:false, color:"teal" });
    show("sites-" + material, 418, 277, sites, { material });
  }
  show("folders", 418, 135, folders, { color:"teal" });
  show("colorful", 560, 277, [...folders, ...sites], { material:"colorful", showNames:false });
  show("compact", 135, 135, [sites[4], ...folders]);
  show("empty", 135, 135, [{ kind:"url", label:"无效" }]);
}
