import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const root = path.resolve(import.meta.dirname, "..");
const exe = process.argv[2] || path.join(process.env.LOCALAPPDATA, "Programs/Vitrine/vitrine.exe");
const out = process.env.CLASSWIDGET_RENDER_OUTPUT || path.join(root, ".local", "201-scroll");
mkdirSync(out, {recursive: true});

function period(count) {
  return {marked:true, leaveCount:count, lateCount:0, presentCount:49-count,
    entries:Array.from({length:count},(_, i) => ({name:"同学"+(i+1),status:"leave"}))};
}

// The preview command settles transitions by advancing its paint time by 10s.
// Compare the actual clipped content before/after the 2.2s pause, not frame rate.
for (const nameScroll of ["horizontal","vertical"]) {
  for (const count of [1, 25]) {
    const settings = JSON.stringify({theme:"light", nameScroll,
      periodLayout: nameScroll === "horizontal" ? "rows" : "columns",
      _teaching:{platform:true,configured:true,expectedCount:49,morning:period(count),afternoon:period(1)}});
    const frames = [100,3000].map(wait => {
      const file = path.join(out, [nameScroll,count,wait].join("-")+".png");
      const r = spawnSync(exe, ["render",path.join(root,"dist"),"attendance","--size","560x277",
        "--wait",String(wait),"--settings",settings,"--out",file], {windowsHide:true, encoding:"utf8",
          env:{...process.env,APPDATA:out,CLASSWIDGET_DATA_DIR:out}});
      assert.equal(r.status,0,r.stderr || r.stdout || String(r.error));
      return readFileSync(file);
    });
    assert.equal(frames[0].equals(frames[1]),count===1,nameScroll+" "+count);
    console.log(nameScroll, count, count===1 ? "static" : "moved");
  }
}
