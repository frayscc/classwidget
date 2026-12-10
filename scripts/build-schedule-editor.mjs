import { build } from "vite";
import { readFileSync, writeFileSync } from "node:fs";
const result = await build({ configFile: false, logLevel: "warn", build: { write: false, target: "es2020", minify: true,
  lib: { entry: "schedule/editor/entry.ts", formats: ["iife"], name: "ClassWidgetEditor" } } });
const output = Array.isArray(result) ? result[0].output : result.output;
const code = output.find(o => o.type === "chunk").code;
writeFileSync("schedule/Schedule-Editor.html", readFileSync("schedule/editor/template.html", "utf8").replace("/*__EDITOR_SCRIPT__*/", () => code.replace(/<\/script/gi, "<\\/script")));
console.log("Built standalone offline Schedule-Editor.html (no runtime dependencies)");
