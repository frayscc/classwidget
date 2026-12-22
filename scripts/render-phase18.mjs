import {spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(import.meta.dirname, '..');
const vitrineExe = path.join(process.env.LOCALAPPDATA, 'Programs/Vitrine/vitrine.exe');
const exe = process.argv[2] || vitrineExe;
const out = process.env.CLASSWIDGET_RENDER_OUTPUT || path.join(root, '.local', 'phase18-widgets');
const profile = path.join(root, '.local', '18-render');
mkdirSync(profile, {recursive: true});
mkdirSync(out, {recursive: true});

function render(id, theme, w, h, settings, label) {
  const file = path.join(out, `${label}-${theme}-${w}x${h}.png`);
  const dim = n => n * 1910 / 27 - 6;
  const r = spawnSync(
    exe,
    ['render', path.join(root, 'dist'), id, '--size', `${dim(w)}x${dim(h)}`, '--scale', '1', '--settings', JSON.stringify({theme, ...settings}), '--out', file],
    {windowsHide: true, encoding: 'utf8', env: {...process.env, APPDATA: profile, CLASSWIDGET_DATA_DIR: profile}},
  );
  assert.equal(r.status, 0, r.stderr || r.stdout || String(r.error));
  const img = readFileSync(file);
  assert.equal(img.toString('ascii', 1, 4), 'PNG');
  assert.ok(Math.abs(img.readUInt32BE(16) - dim(w)) <= 1 && Math.abs(img.readUInt32BE(20) - dim(h)) <= 1);
  console.log(path.basename(file), img.readUInt32BE(16), img.readUInt32BE(20));
}

const names = ["林青禾", "齐晨光", "沈念夏", "程明月", "陶安然", "许星河"];
const people = names.map((name,i) => ({id:`demo-${i}`, name, count:i, isLeader:i===0}));
const duty = { configured:true, today:{ groupName:"第三组", flexible:true,
  people, slots:[{area:"值日", members:names}], leader:{actual:names[0]} } };
const half = (leaveCount,lateCount) => ({
  marked:true, leaveCount, lateCount, presentCount:49-leaveCount,
  entries: Array.from({length:leaveCount+lateCount},(_,i) =>
    ({name:names[i] ?? ("同学"+i), status:i<leaveCount?"leave":"late"}))
});
const attendance = {platform:true,configured:true,expectedCount:49,morning:half(2,2),afternoon:half(1,0)};
const notices = {items:[
  {title:"图书归还",body:"周三前交给图书委员。"},
  {title:"运动会彩排",body:"请在下午三点前到操场南侧集合，带好水杯。",pinned:true,endDate:"2026-12-30"},
  {title:"安全演练",body:"听从现场老师指挥，有序离开教室。",priority:"important"},
]};
const lessons=Array.from({length:11},(_,i)=>({id:String(i+1),subject:["语文","数学","英语","体育"][i%4],start:`${String(i+7).padStart(2,"0")}:00`,end:`${String(i+7).padStart(2,"0")}:40`}));
const days = Object.fromEntries([0,1,2,3,4,5,6].map(day => [day,lessons]));
const schedule = {dataJson:JSON.stringify({version:1,odd:days,even:days,exceptions:[]})};
for(const theme of ["light","dark"]){
  const show = (id,w,h,settings,label=id)=>render(id,theme,w,h,settings,label);
  show("duty",8,2,{_teaching:duty});
  show("duty",8,2,{_teaching:duty,showLeaderCounts:false},"duty-nocount");
  show("duty",4,2,{_teaching:duty});
  show("duty",2,2,{_teaching:duty});
  show("duty",4,3,{_teaching:duty,material:"tinted"});
  show("duty",6,4,{_teaching:{...duty,today:{...duty.today,flexible:false,
    slots:[{area:"黑板",members:names.slice(0,2)},{area:"走廊",members:names.slice(2)}]}}},"duty-roles");
  for(const [w,h] of [[8,4],[4,3],[4,2],[2,2]]) show("attendance",w,h,{_teaching:attendance});
  show("attendance",8,4,{_teaching:{...attendance,morning:half(10,5),afternoon:half(7,4)}},"attendance-busy");
  show("attendance",4,2,{_teaching:attendance,registerMode:"leave"},"attendance-leave");
  show("attendance",8,4,{_teaching:attendance,periodLayout:"rows"},"attendance-rows");
  show("attendance",8,4,{_teaching:attendance,periodLayout:"columns"},"attendance-columns");
  show("attendance",8,4,{_teaching:{...attendance,morning:half(17,8)},periodLayout:"rows",nameScroll:"horizontal"},"attendance-horizontal");
  show("attendance",8,4,{_teaching:{...attendance,morning:half(17,8)},periodLayout:"columns",nameScroll:"vertical",material:"tinted"},"attendance-vertical");
  show("attendance",6,4,{_teaching:{...attendance,morning:half(1,1),afternoon:{marked:false}},material:"colorful"},"attendance-pending");
  show("attendance",8,4,{_teaching:attendance,showNames:false},"attendance-hidden");
  show("attendance",8,4,{_teaching:{...attendance,expired:true,offline:true}},"attendance-stale");
  for(const [w,h] of [[4,13],[4,2],[4,3],[2,2],[8,4]]) show("announcement",w,h,{_teaching:notices});
  show("announcement",4,13,{_teaching:{items:[{title:"长通知",body:"请整理抽屉里的书本。".repeat(60)}]}},"announcement-long");
  show("announcement",4,3,{},"announcement-empty");
  for(const [w,h] of [[4,13],[4,12],[6,8],[4,2]]) show("schedule",w,h,schedule);
  show("school-calendar",4,2,{});
  show("countdown",4,2,{eventName:"期末考试",targetDate:"2027-06-15",startDate:"2026-09-01"});
}
