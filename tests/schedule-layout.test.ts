import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scheduleListLayout } from "../src/schedule/layout.ts";
import { hostInstance } from "./host-harness.ts";

test("list capacity uses only visible header/footer and reserves a hint only for real overflow", () => {
 const base={height:928,padding:20,count:11,current:true,next:true,source:false};
 assert.deepEqual(scheduleListLayout(base),{rows:11,overflow:false});
 assert.deepEqual(scheduleListLayout({...base,height:907}),{rows:11,overflow:false});
 assert.deepEqual(scheduleListLayout({...base,height:906}),{rows:10,overflow:true});
 assert.deepEqual(scheduleListLayout({...base,source:true}),{rows:10,overflow:true});
 assert.deepEqual(scheduleListLayout({...base,source:true,height:940}),{rows:11,overflow:false});
 assert.deepEqual(scheduleListLayout({...base,current:false,next:false,height:857}),{rows:11,overflow:false});
 for(const current of [false,true])for(const next of [false,true])for(const source of [false,true]){
  let previous=0;
  for(let height=260;height<=1288;height++){
   const result=scheduleListLayout({...base,height,current,next,source});
   assert.ok(result.rows>=previous && result.rows<=11);
   assert.equal(result.overflow,result.rows<11);
   previous=result.rows;
  }
 }
});

test("actual Schedule shows lesson 10 of eleven at 4x13, but warns when genuinely too short", async () => {
 const lessons=Array.from({length:11},(_,i)=>({id:String(i),subject:`测试课程${i}`,start:`${String(i+7).padStart(2,"0")}:00`,end:`${String(i+7).padStart(2,"0")}:40`}));
 const days=Object.fromEntries([1,2,3,4,5].map(d=>[d,lessons]));
 const bundle=readFileSync(new URL("../dist/widgets/schedule/index.js",import.meta.url),"utf8");
 const h=await hostInstance(bundle,{firstWeekStart:"2026-08-31",dataJson:JSON.stringify({version:1,odd:days,even:days,exceptions:[]})},{width:280,height:928},{time:new Date(2026,11,7,8,10).getTime()});
 assert.match(h.text(),/测试课程1017:00–17:40/);
 assert.doesNotMatch(h.text(),/请增大组件/);
 await h.event("resize",{width:280,height:856});
 assert.match(h.text(),/测试课程1017:00–17:40/);
 assert.doesNotMatch(h.text(),/请增大组件/);
 await h.event("resize",{width:280,height:712});
 assert.doesNotMatch(h.text(),/测试课程1017:00–17:40/);
 assert.match(h.text(),/共11节 · 请增大组件/);
 await h.event("resize",{width:280,height:928});
 assert.match(h.text(),/测试课程1017:00–17:40/);
 assert.doesNotMatch(h.text(),/请增大组件/);
 assert.deepEqual(h.errors,[]);
});
