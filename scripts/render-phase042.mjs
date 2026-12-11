import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const exe=`${process.env.LOCALAPPDATA}/Programs/Vitrine/vitrine.exe`;
const dir='docs/phase04.2/screenshots';mkdirSync(dir,{recursive:true});
const lessons=Array.from({length:10},(_,i)=>({id:String(i+1),subject:['语文','数学','英语','物理','化学','历史','体育','地理','自习','班会'][i],start:`${String(i+7).padStart(2,'0')}:00`,end:`${String(i+7).padStart(2,'0')}:40`}));
const days=Object.fromEntries([1,2,3,4,5].map(d=>[d,lessons]));
const data={version:1,odd:days,even:days,exceptions:[]};
for(const theme of ['light','dark']) {
 for(const [name,pkg,id,cells,settings] of [
 ['calendar','dist','school-calendar','4x2',{}],
 ['calendar-blue','dist','school-calendar','4x2',{color:'blue'}],
 ['calendar-square','dist','school-calendar','4x4',{}],
 ['countdown','countdown/dist','countdown','4x2',{eventName:'期末考试',targetDate:'2027-01-14',startDate:'2026-11-24',color:'blue'}],
 ['countdown-no-start','countdown/dist','countdown','4x2',{eventName:'期末考试',targetDate:'2027-01-14',color:'blue'}],
 ['schedule-ten','schedule/dist','schedule','6x14',{dataJson:JSON.stringify(data),firstWeekStart:'2026-08-31'}],
 ['schedule-max','schedule/dist','schedule','8x18',{dataJson:JSON.stringify(data),firstWeekStart:'2026-08-31'}],
 ['schedule-short','schedule/dist','schedule','4x8',{dataJson:JSON.stringify(data),firstWeekStart:'2026-08-31'}],
 ]) execFileSync(exe,['render',pkg,id,'--cells',cells,'--scale','1.5','--settings',JSON.stringify({theme,...settings}),'--out',`${dir}/${name}-${theme}.png`],{stdio:'inherit'});
}
