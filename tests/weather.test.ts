import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostInstance } from "./host-harness.ts";
import { condition, dayName, report } from "../src/weather/model.ts";

const bundle = readFileSync(new URL("../dist/widgets/weather/index.js", import.meta.url), "utf8");
const sample = { state:"ready", name:"杭州", temperature:21, code:2, night:false,
  at:"14:15", today:"2026-11-02", days:[2,0,63,95,85].map((code,i) =>
    ({date:"2026-11-0"+(2+i), code, low:15-i*4, high:24-i*5})) };

test("weather cards reject malformed forecasts and distinguish WMO conditions", () => {
  assert.deepEqual([0,1,3,45,61,63,65,66,71,82,85,95].map(condition),
    ["晴","多云","阴","雾","小雨","中雨","大雨","冻雨","雪","阵雨","雪","雷雨"]);
  assert.equal(dayName("2027-01-01","2026-12-31"),"明天");
  assert.equal(dayName("2026-11-04","2026-11-02"),"周三");
  assert.equal(report({...sample,temperature:null}),undefined);
  assert.deepEqual(report({...sample,days:[null,{}, {...sample.days[0],low:50}]})?.days,[]);
});

test("weather bundle refreshes without pairing or exposing old data", async () => {
  const h = await hostInstance(bundle,{}, {width:424,height:424});
  assert.match(h.text(),/设置城市/);
  await h.event("settings",{_weather:sample});
  assert.match(h.text(),/杭州.*多云.*21°.*15°.*24°.*明天.*雷雨.*周五/);
  await h.event("settings",{_weather:{...sample,state:"cached",night:true,code:0}});
  assert.match(h.text(),/缓存 14:15/);
  await h.event("settings",{_weather:{state:"unavailable"}});
  assert.match(h.text(),/暂不可用/);
  assert.doesNotMatch(h.text(),/杭州|21°/);
  assert.equal(h.timers.size,0);
  assert.deepEqual(h.storage,{});
  assert.deepEqual(h.errors,[]);
});

test("weather bundle uses the shared materials and preserves classroom typography", async () => {
  for (const theme of ["light","dark"]) for (const material of ["glass","transparent","neutral","colorful"]) {
    const h = await hostInstance(bundle,{theme,material,_weather:sample});
    for (const [width,height] of [[136,136],[235,93],[280,136],[280,280],[424,424],[704,562]]) {
      await h.event("resize",{width,height});
      assert.match(h.text(),/21°/);
      if (width>=280 && height>=280) assert.match(h.text(),/明天/);
      assert.ok(h.styles().every(s=>typeof s.fontSize!=="number" || s.fontSize>=20));
      if (material==="transparent") assert.equal(h.background(),"transparent");
      if (material==="glass") assert.match(h.background(),/gradient/);
    }
    assert.deepEqual(h.errors,[]);
  }
});
