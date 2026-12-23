import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostInstance } from "./host-harness.ts";
const bundle = (name: string) => readFileSync(new URL("../dist/widgets/"+name+"/index.js", import.meta.url), "utf8");

test("duty packs all six visible members at preview and snapped dimensions, with stable hit targets", async () => {
 const people = ["林青禾", "齐晨光", "沈念夏", "程明月", "陶安然", "林青禾"].map((name,i) =>
   ({name,id:"student"+i,count:i,isLeader:i===0}));
 const settings = { _teaching: { configured:true, today:{ people, flexible:true } } };
 const h = await hostInstance(bundle("duty"),settings,{width:560,height:135});
 for(const width of [568,560,559.92,277,280]) {
   await h.event("resize",{width,height:135});
   assert.doesNotMatch(h.text(), /\+/);
   assert.equal(h.styles().filter(s => s.fontSize === 15).length, 6);
   assert.equal(h.styles().filter(s => s.height === 19 && s.alignSelf === "center").length, 6);
   assert.deepEqual(h.targets(), people.map(p => p.id));
   for(const m of people) assert.ok(h.text().includes(m.name + m.count));
 }
 await h.event("settings",{...settings,showLeaderCounts:false});
 assert.doesNotMatch(h.text(),/[0-9]/);
 await h.event("resize",{width:135,height:135});
 assert.equal((h.text().match(/\+/g) ?? []).length,1);
 await h.event("settings",{...settings,_dutySkip:{digits:"",feedback:""}});
 assert.deepEqual(h.targets(),[]);
 assert.deepEqual(h.errors,[]);
});

test("attendance overflow visits every name, stops on resize and never leaks hidden names", async () => {
 const entries = Array.from({length:18},(_,i) => ({ name:"示例"+String(i).padStart(2,"0"), status:i<13?"leave":"late" }));
 const settings = { _teaching: { platform:true, configured:true, expectedCount:49,
   morning:{marked:true, presentCount:36, leaveCount:13,lateCount:5,entries},
   afternoon:{marked:true, presentCount:49, leaveCount:0,lateCount:0,entries:[]} } };
 const h = await hostInstance(bundle("attendance"),settings,{width:418,height:277});
 assert.equal(h.timers.size,1);
 let all = h.text();
 for(let i=1;i<12;i++){
   await h.tick(Date.now()+i*12000);
   all += h.text();
 }
 for(const {name} of entries) assert.ok(all.includes(name),name);
 await h.event("resize",{width:560,height:550});
 assert.equal(h.timers.size,0);
 for(const {name} of entries) assert.ok(h.text().includes(name));
 await h.event("resize",{width:277,height:135});
 await h.event("settings",{...settings,showNames:false});
 assert.doesNotMatch(h.text(),/示例/);
 assert.equal(h.timers.size,0);
 assert.deepEqual(h.errors,[]);
});

test("all short notices share one tall card in pinned/important/normal order. Long bodies rotate without loss", async () => {
 const items = [{title:"普通标题",body:"普通正文"}, {title:"重要标题",body:"重要正文",priority:"important"},
   {title:"优先标题",body:"优先正文",pinned:true}];
 const h = await hostInstance(bundle("announcement"),{_teaching:{items}},{width:277,height:914});
 assert.match(h.text(),/优先标题.*优先正文.*重要标题.*重要正文.*普通标题.*普通正文/);
 assert.equal(h.timers.size,0);
 await h.event("settings",{_teaching:{items:[{title:"通知",body:"说明".repeat(210)+"终"}]}});
 assert.equal(h.timers.size,1);
 let all = h.text();
 await h.tick(Date.now()+20000);
 all += h.text();
 assert.ok(all.includes("终"));
 await h.event("settings",{_teaching:{items:[]}});
 assert.doesNotMatch(h.text(),/说明/);
 assert.equal(h.timers.size,0);
 assert.deepEqual(h.errors,[]);
});

test("overflow notices scroll below a fixed heading and stop on resize", async () => {
 const items = Array.from({length: 4}, (_,i) => ({title:"公告编号"+i,body:"请及时查收"}));
 const h = await hostInstance(bundle("announcement"),{_teaching:{items}},{width:277,height:180});
 assert.equal(h.timers.size,1);
 assert.match(h.text(),/4条/);
 assert.ok(h.styles().some(s => /^transform .*ms linear$/.test(String(s.transition))));
 await h.tick(Date.now()+3000);
 assert.ok(h.styles().some(s => String(s.transform).includes("translate(0px, -")));
 let last = false, loop = false;
 for (let i=0; i<14; i++) {
   await h.tick(Date.now()+30000*(i+1));
   assert.equal(h.timers.size,1);
   if (h.text().includes("公告编号3")) last = true;
   if (last && h.text().includes("公告编号0")) { loop = true; break; }
 }
 assert.ok(loop);
 await h.event("resize",{width:277,height:914});
 assert.equal(h.timers.size,0);
 assert.match(h.text(),/公告编号3/);
 assert.deepEqual(h.errors,[]);
});
