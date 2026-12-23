// Usage: node scripts/stage-desktop-update.mjs <ClassWidget-X.Y.Z-Setup.exe> <staging-data-directory>
import {createHash, randomUUID} from "node:crypto";
import {readFile, mkdir, writeFile, rename, lstat} from "node:fs/promises";
import {basename, join,resolve} from "node:path";
import {pathToFileURL} from "node:url";

export async function stage(setup, data) {
  const name=basename(setup);
  const version=/^ClassWidget-((?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2})-Setup\.exe$/.exec(name)?.[1];
  const stat=await lstat(setup);
  if (!version || !stat.isFile() || stat.size<64 || stat.size>268435456) throw Error("Expected ClassWidget-X.Y.Z-Setup.exe (max 256 MiB)");
  const bytes=await readFile(setup);
  if (bytes.length!==stat.size || bytes.readUInt16LE(0)!==0x5a4d || bytes.readUInt32LE(bytes.readUInt32LE(0x3c))!==0x4550) {
    throw Error("Invalid Windows installer");
  }
  const manifest={version,size:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")};
  const dir=join(resolve(data),"updates","windows-x64");
  await mkdir(dir,{recursive:true});
  for (const [filename,body] of [[name,bytes],["manifest.json",JSON.stringify(manifest,null,2)+"\n"]]) {
    const tmp=join(dir,randomUUID()+".tmp");
    await writeFile(tmp,body,{flag:"wx"});
    await rename(tmp,join(dir,filename));
  }
  return manifest;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  if (process.argv.length!==4) throw Error("Usage: node scripts/stage-desktop-update.mjs <ClassWidget-X.Y.Z-Setup.exe> <staging-data-directory>");
  console.log(await stage(process.argv[2],process.argv[3]));
}
