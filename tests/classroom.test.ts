import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostInstance } from "./host-harness.ts";
import { resolvePalette } from "../shared/colors.ts";
import { semanticColors, type ColorName } from "../shared/design-tokens.ts";

test("all semantic materials preserve text contrast in both themes", () => {
 const parse = (s:string) => s.startsWith("#") ? [1,3,5].map(i=>parseInt(s.slice(i,i+2),16)).concat(1) : s.match(/[0-9.]+/g)!.map(Number);
 const blend = (s:string, back:number[]) => { const c=parse(s); return c.slice(0,3).map((v,i)=>v*(c[3]??1)+back[i]*(1-(c[3]??1))); };
 const lum = (c:number[]) => c.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
 for(const dark of [false,true]) for(const role of Object.keys(semanticColors) as ColorName[]) for(const material of ["neutral","tinted","colorful"]) for(const backdrop of [0,255]) {
  const p=resolvePalette(dark,role,material), bg=blend(p.bg,[backdrop,backdrop,backdrop]);
  for(const back of [bg,blend(p.track,bg)]) for(const color of [p.text,p.secondary,p.accent]) {
   const a=lum(back),b=lum(parse(color).slice(0,3));
   assert.ok((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5, `${role}/${dark}/${material}/${color}`);
  }
  const face=lum(parse(p.flipFace).slice(0,3)), digit=lum(parse(p.flipDigit).slice(0,3));
  assert.ok((Math.max(face,digit)+.05)/(Math.min(face,digit)+.05)>=4.5, `clock ${role}/${dark}/${material}`);
  const chipBg=blend(p.chipAccentBg,bg), chipFg=parse(p.chipAccentFg).slice(0,3);
  const ca=lum(chipBg), cb=lum(chipFg);
  assert.ok((Math.max(ca,cb)+.05)/(Math.min(ca,cb)+.05)>=4.5, `chip ${role}/${dark}/${material}`);
  assert.notEqual(p.chipAccentBg, p.track, `chip distinct from track ${role}/${dark}/${material}`);
 }
});

test("actual widget bundles keep displayed text at least 20 DIP at supported sizes", async () => {
 for(const path of ["../dist/widgets/school-calendar/index.js","../dist/widgets/countdown/index.js","../dist/widgets/schedule/index.js","../dist/widgets/duty/index.js","../dist/widgets/attendance/index.js","../dist/widgets/announcement/index.js","../dist/widgets/flip-clock/index.js","../dist/widgets/shortcuts/index.js","../dist/widgets/weather/index.js"]) {
  const bundle=readFileSync(new URL(path,import.meta.url),"utf8");
  for(const size of [{width:136,height:136},{width:280,height:136},{width:424,height:568}]) {
   const h=await hostInstance(bundle,{eventName:"测试活动",targetDate:"2027-06-26"},size);
   for(const s of h.styles()) if(typeof s.fontSize==="number") assert.ok(s.fontSize>=20, `${path}: ${s.fontSize}`);
   assert.deepEqual(h.errors,[]);
  }
 }
});
