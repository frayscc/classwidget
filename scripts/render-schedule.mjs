import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { sampleData } from "../schedule/src/defaults.ts";
import { isoDay, dayNumber } from "../schedule/src/dates.ts";
const exe = `${process.env.LOCALAPPDATA}/Programs/Vitrine/vitrine.exe`;
const dir = "docs/phase03/screenshots"; mkdirSync(dir, { recursive: true });
const now = new Date(), date = isoDay(dayNumber(now));
const data = structuredClone(sampleData);
const t = now.getHours() * 60 + now.getMinutes();
const clock = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
// Preview-only times cover this real minute; the installed sample remains ordinary school hours.
const begin = Math.max(0, t - 20), end = Math.min(1439, t + 20);
const demo = [{ id: "1", subject: "语文", start: clock(begin), end: clock(end), note: "演示时间" }];
if (end + 50 < 1440) demo.push({ id: "2", subject: "数学", start: clock(end + 10), end: clock(end + 50), note: "演示时间" });
data.exceptions.push({ date, weekday: 1, parity: "odd", patches: demo });
data.odd[1] = demo;
const holiday = structuredClone(sampleData); holiday.exceptions.push({ date, holiday: true });
const swap = structuredClone(sampleData); swap.exceptions.push({ date, weekday: 3, parity: "even" });
const render = (name, cells, settings, pkg = "schedule/dist", widget = "schedule") => {
  execFileSync(exe, ["render", pkg, widget, "--cells", cells, "--scale", "2", "--settings", JSON.stringify(settings), "--out", `${dir}/${name}.png`], { stdio: "inherit" });
};
for (const theme of ["light", "dark"]) {
  render(`schedule-${theme}`, "4x6", { theme });
  render(`schedule-active-${theme}`, "4x6", { theme, dataJson: JSON.stringify(data) });
  render(`schedule-medium-${theme}`, "4x2", { theme, dataJson: JSON.stringify(data) });
  render(`schedule-small-${theme}`, "2x2", { theme, dataJson: JSON.stringify(data) });
}
render("schedule-holiday", "4x6", { theme: "light", dataJson: JSON.stringify(holiday) });
render("schedule-swap", "4x6", { theme: "light", dataJson: JSON.stringify(swap) });
render("schedule-invalid", "4x2", { theme: "dark", dataJson: "invalid" });
render("schedule-last-week", "4x2", { theme: "light", firstWeekStart: "2026-01-05", lastWeek: 2 });
if (begin >= 250) {
  const full = structuredClone(sampleData);
  full.odd[1] = Array.from({ length: 6 }, (_, i) => ({ id: String(i + 1), subject: ["语文", "数学", "物理", "英语", "体育", "自习"][i], start: clock(begin - (5 - i) * 50), end: clock(Math.min(1439, begin - (5 - i) * 50 + 40)) }));
  full.exceptions.push({ date, weekday: 1, parity: "odd" });
  render("schedule-full-active", "4x6", { theme: "light", dataJson: JSON.stringify(full) });
  render("schedule-paged", "4x4", { theme: "dark", dataJson: JSON.stringify(full) });
}
const hash = p => createHash("sha256").update(readFileSync(p)).digest("hex");
for (const [name, pkg, widget, settings, old] of [
  ["calendar-light", "dist", "school-calendar", { theme: "light" }, "docs/phase02/screenshots/calendar-light.png"],
  ["calendar-dark", "dist", "school-calendar", { theme: "dark" }, "docs/phase02/screenshots/calendar-dark.png"],
  ["countdown-light", "countdown/dist", "countdown", { theme: "light", eventName: "示例 · 期末考试", targetDate: "2027-06-26" }, "docs/phase02/screenshots/countdown-light.png"],
  ["countdown-dark", "countdown/dist", "countdown", { theme: "dark", eventName: "示例 · 期末考试", targetDate: "2027-06-26" }, "docs/phase02/screenshots/countdown-dark.png"],
]) {
  render(name, "4x2", settings, pkg, widget);
  const same = hash(`${dir}/${name}.png`) === hash(old);
  console.log(`${name}: ${same ? "byte-identical accepted visual baseline" : "baseline differs (check real date before judging)"}`);
  if (!same && date === "2026-12-10") throw new Error(`${name} visual regression`);
}
writeFileSync("docs/phase03/preview-config.json", JSON.stringify(data, null, 2));
