import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostInstance } from "./host-harness.ts";
import { countdownProgress } from "../src/countdown/progress.ts";

test("countdown ring uses an explicit interval, clamps, and never invents progress", () => {
 assert.equal(countdownProgress(new Date(2026,0,1),"","2026-01-11","").progress,undefined);
 assert.equal(countdownProgress(new Date(2026,0,6),"2026-01-01","2026-01-11","").progress,.5);
 assert.equal(countdownProgress(new Date(2025,0,1),"2026-01-01","2026-01-11","").progress,1);
 assert.equal(countdownProgress(new Date(2027,0,1),"2026-01-01","2026-01-11","").progress,0);
 assert.ok(countdownProgress(new Date(),"2026-02-01","2026-01-01","").error);
});
test("static Schedule shows all ten lessons and omits redundant header metadata", async () => {
 const lessons=Array.from({length:10},(_,i)=>({id:String(i+1),subject:`课程${i+1}`,start:`${String(i+7).padStart(2,"0")}:00`,end:`${String(i+7).padStart(2,"0")}:40`}));
 const days={"1":lessons,"2":[],"3":[],"4":[],"5":[]};
 const bundle=readFileSync(new URL("../dist/widgets/schedule/index.js",import.meta.url),"utf8");
 const h=await hostInstance(bundle,{dataJson:JSON.stringify({version:1,odd:days,even:days,exceptions:[]}),firstWeekStart:"2026-08-31"},{width:424,height:1000},{time:new Date(2026,11,7,8,10).getTime()});
 for(let i=1;i<=10;i++)assert.match(h.text(),new RegExp(`课程${i}`));
 assert.doesNotMatch(h.text(),/第15周|单周|双周|周一|点击翻页|请增大组件|校准本周/);
 assert.equal(h.text().split("08:00").length-1,1,"current course time belongs only to the list");
 const manifest=JSON.parse(readFileSync(new URL("../vitrine.json",import.meta.url),"utf8"));
 assert.equal(manifest.widgets.every((w:any)=>w.interactive===(w.id==="attendance"||w.id==="duty"||w.id==="shortcuts")),true);
 assert.deepEqual(h.errors,[]);
});
test("native settings expose accent across all nine widgets and keep AI prompt separate", () => {
 const schedSchema=JSON.parse(readFileSync(new URL("../src/schedule/settings.json",import.meta.url),"utf8"));
 const schedFields=Object.assign({},...schedSchema.map((s:any)=>s.settings));
 assert.deepEqual(Object.keys(schedFields).sort(),["color","material","theme"]);
 assert.match(readFileSync(new URL("../schedule/AI-Schedule-Prompt.txt",import.meta.url),"utf8"),/odd.*even/);
 const dutyPrompt=readFileSync(new URL("../src/duty/AI-Duty-Prompt.txt",import.meta.url),"utf8");
 assert.match(dutyPrompt,/version.*1/);
 assert.match(dutyPrompt,/flexible/);
 assert.match(dutyPrompt,/黑板与讲台/);
 for(const path of ["../src/school-calendar/settings.json","../src/countdown/settings.json","../src/schedule/settings.json","../src/duty/settings.json","../src/attendance/settings.json","../src/announcement/settings.json","../src/shortcuts/settings.json","../src/flip-clock/settings.json","../src/weather/settings.json"]) {
  const groups=JSON.parse(readFileSync(new URL(path,import.meta.url),"utf8"));
  assert.equal(Object.assign({},...groups.map((s:any)=>s.settings)).color.label,"强调色");
 }
});

test("countdown ring has no repeated day label and hides its own warnings when disabled", async () => {
 const bundle=readFileSync(new URL("../dist/widgets/countdown/index.js",import.meta.url),"utf8");
 const h=await hostInstance(bundle,{targetDate:"2026-12-11",startDate:"2026-12-01"},{width:280,height:136});
 assert.equal(h.text().split("1天").length-1,1);
 assert.equal(h.circles().length,2);
 await h.event("resize",{width:280,height:280});
 await h.event("settings",{targetDate:"2026-12-11",startDate:"invalid",showProgress:false});
 assert.equal(h.circles().length,0);
 assert.doesNotMatch(h.text(),/起始日期/);
 assert.deepEqual(h.errors,[]);
});
