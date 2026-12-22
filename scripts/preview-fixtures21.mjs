// Rebuild original daytime backgrounds directly from the host painter.
// No desktop or profile changes. Node 22.18+ and the desktop Rust toolchain.
import { crc32, deflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, ".local", "solar21");
const native = path.join(root, ".local", "21-native");
mkdirSync(out, { recursive: true });

function png(file,w,h) {
  const rgba = readFileSync(file);
  assert.equal(rgba.length, w*h*4);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w,0);
  header.writeUInt32BE(h,4);
  header.set([8,6],8);
  const rows = Buffer.alloc(h*(w*4+1));
  for (let i=0; i<h; i++) rgba.copy(rows,i*(w*4+1)+1,i*w*4,(i+1)*w*4);
  const chunk = (tag,data) => {
    const buf = Buffer.alloc(data.length+12);
    buf.writeUInt32BE(data.length,0);
    buf.write(tag,4);
    data.copy(buf,8);
    buf.writeUInt32BE(crc32(buf.subarray(4,-4)),buf.length-4);
    return buf;
  };
  writeFileSync(file.replace(/\.rgba$/, ".png"),Buffer.concat([
    Buffer.from("89504e470d0a1a0a","hex"),chunk("IHDR",header),
    chunk("IDAT",deflateSync(rows)),chunk("IEND",Buffer.alloc(0)),
  ]));
}
const shot=path.join(native, "accent.rgba");
if (existsSync(shot)) png(shot,980,680);
if (!process.argv.includes("--picker-only")) {
  const binary=path.join(out,"daylight-preview.exe");
  execFileSync("rustc",["--edition=2024","-O",path.join(import.meta.dirname,"daylight-preview.rs"),"-o",binary],{cwd:out,windowsHide:true});
  execFileSync(binary,[],{cwd:out,windowsHide:true});
  for (let i=0;i<3;i++) for (const hour of [0,2,4,6,8,10,12,14,16,17,18,20,22]) png(path.join(out,i+"-"+hour+".rgba"),1920,1080);
}
