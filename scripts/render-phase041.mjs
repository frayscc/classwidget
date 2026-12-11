import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const exe = `${process.env.LOCALAPPDATA}/Programs/Vitrine/vitrine.exe`;
const dir = 'docs/phase04.1/screenshots'; mkdirSync(dir,{recursive:true});
const widgets = [
 ['calendar','dist','school-calendar',{}],
 ['countdown','countdown/dist','countdown',{eventName:'示例 · 期末考试',targetDate:'2027-06-26'}],
 ['schedule','schedule/dist','schedule',{}],
];
for (const theme of ['light','dark']) for (const material of ['neutral','colorful','tinted']) {
 for (const [name,pkg,id,settings] of widgets) for (const cells of material==='tinted'?['6x4']:['2x2','4x2','4x4',name==='schedule'?'6x8':'6x4']) {
  execFileSync(exe,['render',pkg,id,'--cells',cells,'--scale','1','--settings',JSON.stringify({theme,material,...settings}),'--out',`${dir}/${name}-${theme}-${material}-${cells}.png`],{stdio:'inherit'});
 }
}
for (const [name,pkg,id,cells,settings] of [
 ['calendar-year','dist','school-calendar','6x4',{showYear:true}],
 ['calendar-year-focus','dist','school-calendar','4x4',{showYear:true,layout:'focus'}],
 ['calendar-year-wide','dist','school-calendar','4x2',{showYear:true}],
 ['calendar-invalid','dist','school-calendar','2x2',{currentWeek:0,totalWeeks:0}],
 ['countdown-long','countdown/dist','countdown','2x2',{eventName:'示例',targetDate:'2036-12-11'}],
 ['countdown-extreme','countdown/dist','countdown','2x2',{eventName:'示例',targetDate:'9999-12-31'}],
 ['countdown-time','countdown/dist','countdown','4x4',{eventName:'示例 · 教学活动',targetDate:'2027-06-26',targetTime:'09:00'}],
 ['schedule-invalid','schedule/dist','schedule','2x2',{dataJson:'invalid'}],
]) execFileSync(exe,['render',pkg,id,'--cells',cells,'--scale','1','--settings',JSON.stringify({theme:'light',...settings}),'--out',`${dir}/${name}.png`],{stdio:'inherit'});
