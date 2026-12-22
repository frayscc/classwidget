import { sampleData } from "../../src/schedule/defaults.ts";
import { parseData } from "../../src/schedule/parse.ts";
import { palettes, tokens } from "../../shared/design-tokens";
const $ = (id: string) => document.getElementById(id)!;
let data = structuredClone(sampleData), parity: "odd" | "even" = "odd", day = "1", selectedDate = "";
const escape = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const field = (key: string, value: unknown, type = "text", placeholder = "") => `<input data-key="${key}" type="${type}" value="${escape(value)}" placeholder="${escape(placeholder)}" aria-label="${key}">`;
function message(text: string, error = false) { $("message").textContent = text; $("message").style.color = error ? palettes.light.warning : palettes.light.secondary; }
function renderLessons() {
  $("lessons").innerHTML = data[parity][day].map((l, i) => `<tr data-index="${i}"><td>${field("id", l.id)}</td><td>${field("subject", l.subject)}</td><td>${field("start", l.start, "time")}</td><td>${field("end", l.end, "time")}</td><td>${field("note", l.note)}</td><td><button data-remove="${i}">移除</button></td></tr>`).join("");
}
function renderDates() {
  $("dateList").innerHTML = data.exceptions.map(e => `<button data-date="${e.date}" class="${e.date === selectedDate ? "selected" : ""}">${e.date}${e.holiday ? " · 停课" : e.weekday ? " · 调休" : " · 调课"}</button>`).join("") || "尚无日期例外";
}
function renderRule() {
  renderDates(); const rule = data.exceptions.find(e => e.date === selectedDate);
  $("rulePanel").hidden = !rule;
  if (!rule) return;
  $("ruleDate").textContent = rule.date;
  ($("holiday") as HTMLInputElement).checked = !!rule.holiday;
  ($("sourceDay") as HTMLSelectElement).value = String(rule.weekday ?? "");
  ($("sourceParity") as HTMLSelectElement).value = rule.parity ?? "auto";
  $("patches").innerHTML = (rule.patches ?? []).map((p, i) => `<tr data-index="${i}"><td>${field("id", p.id)}</td><td><select data-key="remove"><option value="false" ${!p.remove ? "selected" : ""}>替换 / 新增</option><option value="true" ${p.remove ? "selected" : ""}>删除此节</option></select></td><td>${field("subject", p.subject, "text", "留空保留")}</td><td>${field("start", p.start, "time")}</td><td>${field("end", p.end, "time")}</td><td>${field("note", p.note, "text", "留空保留")}</td><td><button data-remove="${i}">移除</button></td></tr>`).join("");
}
$("lessons").addEventListener("input", e => {
  const target = e.target as HTMLInputElement, row = target.closest("tr"); if (!row || !target.dataset.key) return;
  (data[parity][day][Number(row.dataset.index)] as any)[target.dataset.key] = target.value;
});
$("lessons").addEventListener("click", e => { const i = (e.target as HTMLElement).dataset.remove; if (i !== undefined) { data[parity][day].splice(Number(i), 1); renderLessons(); } });
$("parity").addEventListener("change", e => { parity = (e.target as HTMLSelectElement).value as "odd" | "even"; renderLessons(); });
$("weekday").addEventListener("change", e => { day = (e.target as HTMLSelectElement).value; renderLessons(); });
$("addLesson").addEventListener("click", () => {
  const lessons = data[parity][day]; if (lessons.length >= 40) return message("每天最多 40 节", true);
  let id = 1; while (lessons.some(l => l.id === String(id))) id++;
  lessons.push({ id: String(id), subject: "新课程", start: "", end: "" }); renderLessons();
});
$("addDate").addEventListener("click", () => {
  const value = ($("newDate") as HTMLInputElement).value; if (!value) return message("请先选择日期", true);
  if (!data.exceptions.some(e => e.date === value)) data.exceptions.push({ date: value, patches: [] });
  selectedDate = value; renderRule();
});
$("dateList").addEventListener("click", e => { const date = (e.target as HTMLElement).dataset.date; if (date) { selectedDate = date; renderRule(); } });
$("removeDate").addEventListener("click", () => { data.exceptions = data.exceptions.filter(e => e.date !== selectedDate); selectedDate = ""; renderRule(); });
function syncRule() {
  const rule = data.exceptions.find(e => e.date === selectedDate); if (!rule) return;
  rule.holiday = ($("holiday") as HTMLInputElement).checked;
  const source = ($("sourceDay") as HTMLSelectElement).value;
  if (source) { rule.weekday = Number(source); rule.parity = ($("sourceParity") as HTMLSelectElement).value as "auto" | "odd" | "even"; }
  else { delete rule.weekday; delete rule.parity; }
  renderDates();
}
for (const id of ["holiday", "sourceDay", "sourceParity"]) $(id).addEventListener("change", syncRule);
$("addPatch").addEventListener("click", () => { const rule = data.exceptions.find(e => e.date === selectedDate); if (rule) { (rule.patches ??= []).push({ id: "", subject: undefined }); renderRule(); } });
$("patches").addEventListener("input", e => {
  const target = e.target as HTMLInputElement, row = target.closest("tr"), rule = data.exceptions.find(e => e.date === selectedDate);
  if (!row || !target.dataset.key || !rule) return;
  const patch = rule.patches![Number(row.dataset.index)] as any;
  if (target.dataset.key === "remove") patch.remove = target.value === "true";
  else if (target.value === "" && target.dataset.key !== "id") delete patch[target.dataset.key];
  else patch[target.dataset.key] = target.value;
});
$("patches").addEventListener("click", e => { const i = (e.target as HTMLElement).dataset.remove; const rule = data.exceptions.find(e => e.date === selectedDate); if (i !== undefined && rule) { rule.patches!.splice(Number(i), 1); renderRule(); } });
function exportJson() {
  const json = JSON.stringify(data), result = parseData(json);
  if (result.error) { message(result.error, true); return null; }
  ($("output") as HTMLTextAreaElement).value = json;
  message("配置已校验。请复制到 Vitrine → 课程表 → 设置 → 导入课表 JSON。"); return json;
}
$("export").addEventListener("click", () => { if (exportJson()) { ($("output") as HTMLTextAreaElement).focus(); ($("output") as HTMLTextAreaElement).select(); } });
$("copy").addEventListener("click", async () => { const json = exportJson(); if (!json) return; try { await navigator.clipboard.writeText(json); message("已复制，可粘贴到课程表原生设置。"); } catch { ($("output") as HTMLTextAreaElement).focus(); ($("output") as HTMLTextAreaElement).select(); message("请按 Ctrl+C 复制所选配置。"); } });
$("download").addEventListener("click", () => {
  const json = exportJson(); if (!json) return; const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = document.createElement("a"); a.href = url; a.download = "classwidget-schedule.json"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$("importFile").addEventListener("change", async e => {
  const file = (e.target as HTMLInputElement).files?.[0]; if (!file) return;
  if (file.size > 250000) return message("配置文件过大", true);
  const result = parseData(await file.text()); if (result.error) return message(result.error, true);
  data = structuredClone(result.data); selectedDate = ""; renderLessons(); renderRule(); message("已载入本地配置。");
});
$("loadText").addEventListener("click", () => {
  const result = parseData(($("output") as HTMLTextAreaElement).value); if (result.error) return message(result.error, true);
  data = structuredClone(result.data); selectedDate = ""; renderLessons(); renderRule(); message("已载入粘贴的配置。");
});
document.documentElement.style.setProperty("--bg", palettes.light.solid);
document.documentElement.style.setProperty("--text", palettes.light.text);
document.documentElement.style.setProperty("--accent", palettes.light.accent);
document.body.style.fontFamily = `"${tokens.fontFamily}", sans-serif`;
renderLessons(); renderRule();
