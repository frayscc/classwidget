import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const root = path.resolve(import.meta.dirname, "..");
const exe = process.argv[2] || path.join(process.env.LOCALAPPDATA, "Programs/Vitrine/vitrine.exe");
const out = process.env.CLASSWIDGET_RENDER_OUTPUT || path.join(root, ".local", "phase20-widgets");
const profile = path.join(root, ".local", "20-render-profile");
mkdirSync(profile, {recursive: true});
mkdirSync(out, {recursive: true});

const _shortcuts = ["语文","数学","英语","物理","化学","课件","生物","历史","地理","白板","画图","计算器"]
  .map((label,i) => ({label,id:String(i),kind:i===5 || i>=9?"app":"folder"}));
_shortcuts[9].icon = "data:image/png;base64," + readFileSync(path.join(root, "assets/icon.png")).toString("base64");
_shortcuts[9].label = "组件";
for (const theme of ["light","dark"]) {
  function show(id,w,h,settings={},label=id) {
    const file = path.join(out, `${label}-${theme}-${w}x${h}.png`);
    const dim = n => Math.round(n * 1910 / 27 - 6);
    const r = spawnSync(exe,
      ["render", path.join(root,"dist"),id,"--size",`${dim(w)}x${dim(h)}`,"--scale","1","--settings",JSON.stringify({theme,...settings}),"--out",file],
      {windowsHide:true, encoding:"utf8", env:{...process.env, APPDATA:profile,CLASSWIDGET_DATA_DIR:profile}});
    assert.equal(r.status,0,r.stderr || r.stdout || String(r.error));
    const img = readFileSync(file);
    assert.equal(img.toString("ascii",1,4),"PNG");
    assert.equal(img.readUInt32BE(16),dim(w));
    assert.equal(img.readUInt32BE(20),dim(h));
    console.log(path.basename(file));
  }
  show("school-calendar",4,2);
  show("countdown",4,2,{eventName:"期末考试",targetDate:"2027-06-15",startDate:"2026-09-01"});
  show("schedule",4,2);
  for (const [w,h] of [[4,2],[6,3],[24,10]]) {
    show("flip-clock",w,h);
    show("flip-clock",w,h,{showSeconds:true,material:"tinted"},"clock-seconds");
  }
  show("flip-clock",6,3,{color:"orange"},"clock-orange");
  show("flip-clock",6,3,{color:"purple",material:"colorful"},"clock-purple");
  show("flip-clock",8,4,{animate:false,material:"colorful"},"clock-static");
  show("shortcuts",4,2,{_shortcuts:_shortcuts.slice(0,3)});
  show("shortcuts",6,4,{_shortcuts});
  show("shortcuts",16,12,{_shortcuts,material:"tinted"});
  show("shortcuts",2,2,{_shortcuts});
  show("shortcuts",2,2,{_shortcuts:[{..._shortcuts[0],label:"小学数学教案及演示文档"}]},"shortcuts-long");
  show("shortcuts",4,2,{_shortcuts,material:"colorful"},"shortcuts-pages");
  show("shortcuts",4,2,{_shortcuts:[null,{id:"bad"}]},"shortcuts-invalid");
  show("shortcuts",2,2,{},"shortcuts-empty");
}
