import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { unzipSync, zipSync } from "fflate";

execFileSync(process.execPath, ["node_modules/@vitrine/sdk/bin/vitrine-widget.js", "pack"], {
  stdio: "inherit",
});

const manifest = JSON.parse(readFileSync("vitrine.json", "utf8"));
const slug = manifest.id.split(".").pop();
const archivePath = `${slug}-${manifest.version}.vitrine`;
const extraPrompts = [
  ["schedule/AI-Schedule-Prompt.txt", "AI-Schedule-Prompt.txt"],
  ["src/duty/AI-Duty-Prompt.txt", "AI-Duty-Prompt.txt"],
];

const files = unzipSync(readFileSync(archivePath));
// Ship classroom instructions, independent of the repository's historical README.
files["README.md"] = readFileSync("docs/phase18/client-guide.txt");
for (const [src, dest] of extraPrompts) {
  if (!existsSync(src)) continue;
  const promptBytes = readFileSync(src);
  files[dest] = promptBytes;
  writeFileSync(`dist/${dest}`, promptBytes);
}
// Stable timestamps avoid relinking the host when the payload has not changed.
writeFileSync(archivePath, zipSync(files, { level: 9, mtime: new Date(2000, 0, 1) }));

console.log(`Packed ${archivePath} (${manifest.id} v${manifest.version}, ${manifest.widgets.length} widgets)`);
