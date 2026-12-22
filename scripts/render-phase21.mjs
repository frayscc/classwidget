// Native offscreen cards arranged on fixture wallpapers, never a desktop capture.
// After npm run build and the solar21 wallpaper fixtures: node scripts/render-phase21.mjs
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const option = key => process.argv.includes(key) ? process.argv[process.argv.indexOf(key) + 1] : undefined;
const exe = option("--exe") || path.join(process.env.LOCALAPPDATA, "Programs/Vitrine/vitrine.exe");
const out = path.resolve(option("--out") || process.env.CLASSWIDGET_RENDER_OUTPUT || path.join(root, ".local/phase21-delivery"));
const walls = path.resolve(option("--walls") || path.join(root, ".local/solar21"));
const work = path.join(root, ".local", "phase21-layout");
const profile = path.join(work, "profile");
for (const dir of [out, profile]) mkdirSync(dir, { recursive:true });
const env = { ...process.env, APPDATA:profile, CLASSWIDGET_DATA_DIR:profile };
function run(cmd, args) {
  const r = spawnSync(cmd, args, { windowsHide:true, encoding:"utf8", env });
  assert.equal(r.status, 0, r.stderr || r.stdout || String(r.error));
}
function check(file, w, h) {
  const png = readFileSync(file);
  assert.equal(png.toString("ascii",1,4), "PNG");
  assert.equal(png.readUInt32BE(16), w);
  assert.equal(png.readUInt32BE(20), h);
}

const names = ["林青禾", "齐晨光", "沈念夏", "程明月", "陶安然", "许星河"];
const people = names.map((name,i) => ({ id:"demo-"+i, name, count:i, isLeader:i===0 }));
const duty = { configured:true, today:{ groupName:"第三组", flexible:true, people,
  slots:[{ area:"值日", members:names }], leader:{ actual:names[0], confirmed:true } } };
const half = (leaveCount,lateCount) => ({ marked:true, leaveCount, lateCount, presentCount:49-leaveCount,
  entries:names.slice(0,leaveCount+lateCount).map((name,i) => ({name,status:i<leaveCount?"leave":"late"})) });
const attendance = { platform:true, configured:true, expectedCount:49, morning:half(2,2), afternoon:half(1,0) };
const lessons = [
  ["英语早读","07:40","07:55"], ["数学","08:00","08:40"], ["语文","08:50","09:30"],
  ["道法","09:40","10:20"], ["英语","10:40","11:20"], ["语文","11:30","12:10"],
  ["体育","14:00","14:40"], ["物理","14:50","15:30"], ["化学","15:40","16:20"],
  ["物理专训","16:30","17:10"], ["自习","17:20","18:00"],
].map(([subject,start,end],i) => ({ id:String(i), subject, start, end }));
const days = Object.fromEntries([0,1,2,3,4,5,6].map(day => [day,lessons]));
const schedule = { dataJson:JSON.stringify({version:1,odd:days,even:days,exceptions:[]}) };
const day = offset => {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()+offset)).toISOString().slice(0,10);
};
const countdown = (eventName, n) => ({ eventName, targetDate:day(n), startDate:day(-112), showTargetDate:false });
const calendar = { currentWeek:17, totalWeeks:21 };
const folderBar = ["语","数","英","物","化","历","道","实验","班会"]
  .map((glyph,i) => ({ id:String(i), label:glyph, kind:"folder", glyph }));
const linksBar = [
  {kind:"computer",label:"此电脑"}, {kind:"recycle",label:"回收站"},
  {kind:"web",label:"作业",glyph:"作业"}, {kind:"web",label:"物理实验",glyph:"实验"},
  {kind:"web",label:"专训答案",glyph:"答案"}, {kind:"web",label:"校园网"},
].map((item,i) => ({ id:String(i), ...item }));

const layouts = [];
function layout(theme, family) {
  const dark = theme === "dark";
  const stem = (family ? "family-" : "preview-") + theme;
  const weather = { _weather:{ state:"ready", name:"杭州", temperature:dark?8:12,
    code:dark?0:2, night:dark, today:day(0), at:"17:00", days:[{ date:day(0), low:6, high:15, code:2 }] } };
  const cards = [];
  function add(id,x,y,settings,w=277,h=135) {
    const prefix = path.join(work, stem + "-" + cards.length + "-" + id);
    cards.push({ id,x,y,w,h,settings:{theme,material:"glass",color:"blue",...settings},
      sample:prefix+"-backdrop.png", file:prefix+".png" });
  }
  if (family) {
    add("weather",12,12,weather);
    add("school-calendar",295,12,calendar);
    add("countdown",578,12,countdown("期末考试",23));
    add("schedule",861,12,schedule);
  } else {
    add("shortcuts",8,18,{_shortcuts:folderBar,material:"transparent",color:"teal",showNames:false},135,843);
    add("shortcuts",149,18,{_shortcuts:linksBar,showNames:true},135,843);
    add("weather",300,18,weather);
    add("countdown",1069,18,countdown("期末考试",23));
    add("countdown",1069,159,countdown("中考",186));
    add("announcement",1069,301,{_teaching:{items:[]}},277,630);
    add("school-calendar",1352,18,calendar);
    add("flip-clock",1352,159,{showSeconds:true,animate:false});
    add("duty",1352,301,{_teaching:duty,showLeaderCounts:false},277,277);
    add("attendance",1352,584,{_teaching:attendance,showRatio:false,color:"green"},277,347);
    add("schedule",1635,18,schedule,277,913);
  }
  layouts.push({ cards, file:path.join(out,stem+".png"),
    wallpaper:path.join(walls,(family?"0-17":dark?"2-0":"1-8")+".png"),
    x:family?370:0, y:family?325:0, w:family?1150:1920, h:family?159:1080 });
}
for (const theme of ["light","dark"]) { layout(theme,false); layout(theme,true); }
const plan = path.join(work,"layout.json");
writeFileSync(plan,JSON.stringify(layouts));
const compose = stage => run("powershell.exe",["-NoProfile","-NonInteractive","-File",
  path.join(import.meta.dirname,"render-phase21.ps1"),plan,stage]);
compose("sample");
for (const layout of layouts) {
  for (const c of layout.cards) {
    check(c.sample,c.w,c.h);
    run(exe,["render",path.join(root,"dist"),c.id,"--size",c.w+"x"+c.h,"--scale","1",
      "--settings",JSON.stringify(c.settings),"--backdrop",c.sample,"--out",c.file]);
    check(c.file,c.w,c.h);
  }
}
compose("compose");
for (const layout of layouts) {
  check(layout.file,layout.w,layout.h);
  console.log("原生离屏合成预览",layout.file);
}
