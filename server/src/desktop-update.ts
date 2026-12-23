import {lstat,open,readFile} from "node:fs/promises";
import type {IncomingMessage,ServerResponse} from "node:http";
import {join} from "node:path";
import {pipeline} from "node:stream/promises";

const prefix="/api/v1/desktop-updates/windows-x64/";
const version=/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/;

// Only a fixed pair of GET routes, never publish data/ as a static directory.
// No enrollment secrets or cookies needed. The publisher controls the files.
export async function serveDesktopUpdate(req:IncomingMessage,res:ServerResponse,dataDir?:string) {
  res.setHeader("Cache-Control","no-store");
  function end(status:number) {res.writeHead(status);res.end();}
  if (req.method!=="GET") return end(405);
  const manifest=req.url===prefix+"latest";
  if (!dataDir || (!manifest && !/^\/api\/v1\/desktop-updates\/windows-x64\/[a-f0-9]{64}\.exe$/.test(req.url??""))) return end(404);
  const updates=join(dataDir,"updates");
  const dir=join(updates,"windows-x64");
  const file=join(dir,"manifest.json");
  try {
    for (const parent of [updates,dir]) if (!(await lstat(parent)).isDirectory()) return end(503);
    const stat=await lstat(file);
    if (!stat.isFile() || stat.size>4096) return end(503);
    const {version:v,sha256,size}=JSON.parse(await readFile(file,"utf8"));
    if (typeof v!=="string" || !version.test(v) || !Number.isSafeInteger(size) || size<2 || size>268435456 ||
        typeof sha256!=="string" || !/^[a-f0-9]{64}$/.test(sha256)) return end(503);
    if (!manifest && req.url!==prefix+sha256+".exe") return end(404);
    const name="ClassWidget-"+v+"-Setup.exe";
    const path=join(dir,name);
    const installer=await lstat(path).catch(()=>undefined);
    if (!installer?.isFile() || installer.size!==size) return end(503);
    if (manifest) {
      res.writeHead(200,{"Content-Type":"application/json"});
      res.end(JSON.stringify({version:v,sha256,size}));
      return;
    }
    const handle=await open(path,"r");
    try {
      res.writeHead(200,{"Content-Length":size,"Content-Type":"application/octet-stream",
        "Content-Disposition":'attachment; filename="'+name+'"'});
      await pipeline(handle.createReadStream(),res);
    } finally {await handle.close();}
  } catch (error) {
    if (res.headersSent || res.destroyed) return res.destroy();
    return end((error as NodeJS.ErrnoException).code==="ENOENT" ? manifest?204:404 : 503);
  }
}
