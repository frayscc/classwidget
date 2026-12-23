import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostInstance } from "./host-harness.ts";
import { classroomHeading, surfaceMaterials, tokens } from "../shared/design-tokens.ts";

const read = (file: string) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const bundle = (id: string) => read("dist/widgets/" + id + "/index.js");

test("every teaching card hot-switches between glass, clear and its previous theme", async () => {
  const widgets = JSON.parse(read("vitrine.json")).widgets;
  assert.equal(widgets.length, 10);
  for (const { id, settings } of widgets) {
    const options = JSON.parse(read(settings)).find((g:any) => g.settings.material).settings.material.options;
    for (const theme of ["light", "dark"] as const) {
      const host = await hostInstance(bundle(id), {theme,material:"neutral"}, {width:277, height:277});
      const before = host.background();
      for (const material of ["glass", "transparent", "neutral"]) {
        assert.ok(options.some((o:any) => o.value === material), id);
        await host.event("settings", {theme,material});
        const root = host.styles().find(s => s.margin === tokens.surfaceInset && s.background);
        assert.ok(root, id);
        assert.equal(root.background, material === "glass" ? surfaceMaterials[theme].glass :
          material === "transparent" ? "transparent" : before, id);
        if (material === "transparent") {
          assert.ok(!root.boxShadow && !root.backdropFilter && root.textShadow, id);
        } else {
          assert.ok(root.boxShadow && root.backdropFilter && !root.textShadow, id);
        }
      }
      assert.deepEqual(host.errors, []);
    }
  }
});

test("attendance can hide ratios without hiding names, reasons or unknown status", async () => {
  const _teaching = {platform:true, configured:true, expectedCount:49,
    morning:{marked:true, presentCount:47, leaveCount:2, lateCount:1, entries:[
      {name:"林晨",status:"leave"}, {name:"李明",status:"leave"}, {name:"张宇",status:"late"}]},
    afternoon:{marked:false}};
  const size = {width:277,height:348};
  const card = await hostInstance(bundle("attendance"), {_teaching}, size);
  assert.match(card.text(), /47\/49/);
  await card.event("settings", {_teaching, showRatio:false, showStatusText:false});
  assert.doesNotMatch(card.text(), /47|49|应到/);
  for (const label of ["上午","下午","未登记","假","迟","林晨","李明","张宇"]) assert.ok(card.text().includes(label),card.text());
  const today = {groupName:"第一组",flexible:true,people:[{id:"1",name:"林晨",count:0,isLeader:true}],
    slots:[{area:"值日",members:["林晨"]}],leader:{actual:"林晨"}};
  const duty = await hostInstance(bundle("duty"), {_teaching:{configured:true,today}}, size);
  for (const h of [card, duty]) assert.ok(h.styles().some(s=>s.fontSize===classroomHeading(size.height) && s.fontWeight===600),h.text());
  await card.event("settings", {_teaching, showRatio:true});
  assert.match(card.text(), /47\/49/);
});

test("tall empty announcements center a large label", async () => {
  const card = await hostInstance(bundle("announcement"), {_teaching:{items:[]}}, {width:277,height:631});
  assert.match(card.text(), /暂无公告/);
  assert.equal(card.styles().find(s => s.background).justifyContent, "center");
  assert.ok(card.styles().some(s => s.textAlign === "center" && s.fontSize >= 28));
});

test("nine widget schemas expose the same four rows of nine color families and keep the classic keys", async () => {
  const { semanticColors } = await import("../shared/design-tokens.ts");
  const keys = Object.keys(semanticColors);
  assert.equal(new Set(keys).size,36);
  const base = ["red","orange","yellow","green","teal","blue","indigo","purple","pink"];
  assert.deepEqual(keys, ["-bright","","-muted","-deep"].flatMap(s=>base.map(k=>k+s)));
  for (const { id, settings } of JSON.parse(read("vitrine.json")).widgets) {
    const schema = JSON.parse(read(settings)).find((g:any) => g.settings.color).settings.color;
    assert.deepEqual(schema.options.map((o:any)=>o.value),keys,id);
    assert.ok(base.includes(schema.default));
    const h=await hostInstance(bundle(id),{material:"colorful"});
    for (const [color,paint] of Object.entries(semanticColors)) {
      await h.event("settings",{theme:"light",material:"colorful",color});
      assert.equal(h.background(), paint[2],id+" "+color);
      await h.event("settings",{theme:"dark",material:"tinted",color});
      assert.equal(h.background(), paint[5],id+" "+color);
    }
    assert.deepEqual(h.errors,[]);
  }
});
