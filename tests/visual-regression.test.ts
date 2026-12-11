import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostInstance } from "./host-harness.ts";
import { palettes } from "../shared/design-tokens.ts";

// Transparent glass must stay legible over the lightest and darkest wallpaper.
test("V2 glass secondary text meets 4.5:1 over black and white wallpaper", () => {
  const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const luminance = (values: number[]) => values.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((n, v, i) => n + v * [.2126, .7152, .0722][i], 0);
  for (const p of Object.values(palettes)) for (const backdrop of [0, 255]) {
    const channels = p.bg.match(/[0-9.]+/g)!.map(Number);
    const bg = luminance(channels.slice(0, 3).map(v => v * channels[3] + backdrop * (1 - channels[3])));
    for (const role of [p.text, p.secondary, p.muted, p.warning]) {
      const fg = luminance(rgb(role));
      assert.ok((Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05) >= 4.5, `${p.solid}: ${role}`);
    }
  }
});

test("small Schedule shows the current subject during the final lesson", async () => {
  const bundle = readFileSync(new URL("../schedule/dist/widgets/schedule/index.js", import.meta.url), "utf8");
  const host = await hostInstance(bundle, { firstWeekStart: "2026-08-31" }, { width: 136, height: 136 }, { time: new Date(2026, 11, 7, 15, 0).getTime() });
  assert.match(host.text(), /当前课.*班会/);
  assert.doesNotMatch(host.text(), /下一节课/);
  assert.deepEqual(host.errors, []);
});


test("small Schedule keeps invalid configuration readable without a lesson", async () => {
  const bundle = readFileSync(new URL("../schedule/dist/widgets/schedule/index.js", import.meta.url), "utf8");
  const host = await hostInstance(bundle, { dataJson: "invalid" }, { width: 136, height: 136 });
  assert.match(host.text(), /配置无效/);
  assert.deepEqual(host.errors, []);
});
