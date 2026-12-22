// Optional review movies. All frames come from the app's actual daylight renderer.
// In the preview, one second corresponds to one hour at the illustrative Hangzhou location.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import assert from "node:assert/strict";

const root=path.resolve(import.meta.dirname,"..");
const dir=path.join(root,".local","phase21-delivery");
mkdirSync(dir,{recursive:true});
const binary=path.join(root,".local","sun-movie.exe");
execFileSync("rustc",["--edition=2024","-O",path.join(import.meta.dirname,"daylight-preview.rs"),"-o",binary],{windowsHide:true});
for(const [i,id] of ["sail","peak","wind"].entries()){
  const name=path.join(dir,id+"-24h.mp4");
  const renderer=spawn(binary,[String(i)],{windowsHide:true,stdio:["ignore","pipe","inherit"]});
  const encoder=spawn("ffmpeg",["-loglevel","error","-y","-f","rawvideo","-pixel_format","rgba","-video_size","1280x720","-framerate","60","-i","pipe:0","-an","-c:v","libx264","-threads","3","-preset","veryfast","-crf","16","-pix_fmt","yuv420p","-g","60","-movflags","+faststart",name],{windowsHide:true,stdio:["pipe","ignore","inherit"]});
  renderer.stdout.pipe(encoder.stdin);
  for(const [code] of await Promise.all([once(renderer,"close"),once(encoder,"close")])) assert.equal(code,0);
  const stream=JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0","-show_entries","stream=nb_frames,width,height,duration","-of","json",name])).streams[0];
  assert.equal(Number(stream.nb_frames),1440);
  assert.equal(Number(stream.duration),24);
  console.log(id,stream);
}
