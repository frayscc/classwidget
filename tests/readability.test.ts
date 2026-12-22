import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostInstance } from "./host-harness.ts";
import { resolvePalette } from "../shared/colors.ts";
import { tokens } from "../shared/design-tokens.ts";

const bundle = (id: string) => readFileSync(new URL("../dist/widgets/" + id + "/index.js", import.meta.url), "utf8");
test("a live clock changes the board or digits with the accent in every material", async () => {
  const clock = await hostInstance(bundle("flip-clock"));
  for (const dark of [false, true]) for (const material of ["neutral","tinted","colorful"]) {
    const paints = new Set<string>();
    for (const color of ["orange", "teal", "purple"] as const) {
      await clock.event("settings", {theme: dark ? "dark" : "light", material, color});
      const {flipFace, flipDigit} = resolvePalette(dark, color, material);
      assert.ok(clock.styles().some(s => s.background === flipFace && s.position === "absolute"));
      assert.ok(clock.styles().some(s => s.color === flipDigit && s.fontSize >= 20));
      paints.add(flipFace + flipDigit);
    }
    assert.equal(paints.size,3);
  }
});

test("non-circular duty counters retain zero and multiple digits, including on the leader", async () => {
  const people = [0,12,125].map((count,i) => ({id:String(i+1),name:"同学"+i,count,isLeader:i===0}));
  const today = {groupName:"第1组",flexible:true,people,slots:[{area:"值日",members:people.map(p=>p.name)}],leader:{actual:people[0].name}};
  const duty=await hostInstance(bundle("duty"),{_teaching:{configured:true,today}},{width:560,height:136});
  const counters=duty.styles().filter(s=>s.height===19 && s.borderRadius===tokens.radiusBadge);
  assert.equal(counters.length,3);
  assert.ok(counters.every(s=>s.borderRadius*2 < Math.min(s.width,s.height)));
  assert.ok(counters[2].width > counters[0].width);
});

test("schedule list and announcement body use shared semibold in actual bundles", async () => {
  const size={width:424,height:1000};
  const schedule=await hostInstance(bundle("schedule"),{},size);
  assert.match(schedule.text(),/07:40/);
  const lessons=schedule.styles().filter(s=>s.fontSize===24 || s.fontSize===20);
  assert.ok(lessons.length>=10 && lessons.every(s=>s.fontWeight===tokens.weight.semibold));
  const notice=await hostInstance(bundle("announcement"),{_teaching:{items:[{title:"明天",body:"请带好水杯"}]}},size);
  assert.ok(notice.text().includes("请带好水杯"));
  const lines=notice.styles().filter(s=>typeof s.fontSize==="number");
  assert.ok(lines.length>=3 && lines.every(s=>s.fontWeight===tokens.weight.semibold));
});
