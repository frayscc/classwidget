import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const exe = `${process.env.LOCALAPPDATA}/Programs/Vitrine/vitrine.exe`;
const dir = 'docs/phase04/screenshots'; mkdirSync(dir, {recursive:true});
for (const theme of ['light','dark']) {
 for (const [name,pkg,id,settings] of [
  ['calendar','dist','school-calendar',{}],
  ['countdown','countdown/dist','countdown',{eventName:'示例 · 期末考试',targetDate:'2027-06-26'}],
  ['schedule','schedule/dist','schedule',{}],
 ]) for (const cells of ['2x2','4x2','2x3','4x4',...(name==='schedule'?['4x6']:[])]) {
  execFileSync(exe,['render',pkg,id,'--cells',cells,'--scale','2','--settings',JSON.stringify({theme,...settings}),'--out',`${dir}/${name}-${theme}-${cells}.png`],{stdio:'inherit'});
 }
}
const edgeCases = [
 ['calendar-year','dist','school-calendar','2x2',{dateFormat:'en',showYear:true}],
 ['calendar-focus','dist','school-calendar','4x2',{layout:'focus'}],
 ['calendar-vertical','dist','school-calendar','4x2',{layout:'vertical'}],
 ['calendar-hidden','dist','school-calendar','4x2',{showWeek:false,showWeekday:false,showProgress:false}],
 ['calendar-invalid','dist','school-calendar','2x2',{currentWeek:99,totalWeeks:0}],
 ['countdown-timed','countdown/dist','countdown','4x2',{eventName:'示例 · 教学活动',targetDate:'2027-06-26',targetTime:'09:00'}],
 ['countdown-extreme','countdown/dist','countdown','2x2',{eventName:'很长的教学活动名称用于检查省略效果',targetDate:'9999-12-31'}],
 ['countdown-hidden','countdown/dist','countdown','4x2',{targetDate:'2027-06-26',showDays:false}],
 ['countdown-unset','countdown/dist','countdown','2x2',{}],
 ['countdown-invalid','countdown/dist','countdown','2x2',{targetDate:'2027-02-29'}],
 ['schedule-invalid','schedule/dist','schedule','2x2',{dataJson:'invalid'}],
 ['schedule-before','schedule/dist','schedule','4x2',{firstWeekStart:'2027-08-30'}],
 ['schedule-after','schedule/dist','schedule','4x2',{firstWeekStart:'2026-01-05',lastWeek:2}],
];
for (const [name,pkg,id,cells,settings] of edgeCases) {
 execFileSync(exe,['render',pkg,id,'--cells',cells,'--scale','2','--settings',JSON.stringify({theme:'light',...settings}),'--out',`${dir}/${name}.png`],{stdio:'inherit'});
}
