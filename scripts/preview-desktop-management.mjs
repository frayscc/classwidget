// Native UI fixture: real authority, real bundled packages, isolated profile.
// Passwords/nonces remain in memory. No test-only entry point exists in the app.
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
const root=path.resolve(import.meta.dirname,'..');
const argv=process.argv.slice(2);
const exe=path.resolve(argv.includes('--exe')?argv[argv.indexOf('--exe')+1]:path.join(root,'desktop/dist/ClassWidget-0.10.2/ClassWidget.exe'));
const profile=path.join(root,'.local/desktop',`management-ui-${randomBytes(6).toString('hex')}`);
await fs.mkdir(profile,{recursive:true});
const password=randomBytes(24).toString('base64url');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const helpers=[];
function launch(args){const child=spawn(exe,args,{windowsHide:false,stdio:'ignore',env:{...process.env,CLASSWIDGET_DATA_DIR:profile}});if(!args.includes('--background'))helpers.push(child);return child;}
const host=launch(['--background']);
let endpoint,session;
async function rpc(kind,data){
 const body=Buffer.from(JSON.stringify({nonce:endpoint.nonce,session,op:data===undefined?{kind}:{kind,data}}));
 const frame=Buffer.alloc(4);frame.writeUInt32LE(body.length);
 return new Promise((resolve,reject)=>{const socket=net.connect({host:'127.0.0.1',port:endpoint.port});let bytes=Buffer.alloc(0);
 socket.setTimeout(15000,()=>socket.destroy(Error('RPC timeout')));socket.on('error',reject);
 socket.on('connect',()=>socket.write(Buffer.concat([frame,body])));
 socket.on('data',b=>{bytes=Buffer.concat([bytes,b]);if(bytes.length>=4&&bytes.length>=bytes.readUInt32LE(0)+4){socket.end();const result=JSON.parse(bytes.subarray(4).toString());if(result.error)reject(Error(result.error));else resolve(result.ok);}});
 });
}
try{
 for(let i=0;i<300;i++){try{endpoint=JSON.parse(await fs.readFile(path.join(profile,'security-session.json'),'utf8'));break;}catch{await sleep(100);}}
 if(!endpoint)throw Error('Authority not started; another desktop host may be running');
 await rpc('Initialize',{password,confirmation:password});session=(await rpc('Unlock',password)).session;
 for(let i=0;i<300;i++){try{const l=JSON.parse(await fs.readFile(path.join(profile,'layout.json'),'utf8'));if(l.instances.length===3)break;}catch{}await sleep(100);}
 const theme=argv.includes('--theme')?argv[argv.indexOf('--theme')+1]:'system';
 if(!['system','light','dark'].includes(theme))throw Error('Expected system, light or dark');
 await rpc('SaveConfig',{language:'zh',managementTheme:['system','light','dark'].indexOf(theme)});
 launch(['--panel','--page',argv.includes('--schedule')?'schedule':'general']);
 await fs.writeFile(path.join(root,'.local/desktop/latest-management-ui.json'),JSON.stringify({profile,exe,pid:host.pid},null,2));
 console.log(`READY ${profile}`);
 const command=path.join(profile,'ui-command.json');
 let done=false;
 while(!done&&host.exitCode===null){
  await sleep(250);
  let action;try{action=JSON.parse(await fs.readFile(command,'utf8'));await fs.unlink(command);}catch{continue;}
  if(action.kind==='stop'){done=true;continue;}
  if(action.kind==='lock'){await rpc('Lock');session=null;}
  else if(action.kind==='unlock'){session=(await rpc('Unlock',password)).session;}
  else if(action.kind==='page'){if(!(await rpc('Status')).unlocked)session=(await rpc('Unlock',password)).session;launch(['--panel','--page',action.page]);}
  else if(action.kind==='security'){launch(['--security']);}
  console.log(`ACTION ${action.kind}`);
 }
}finally{
 if(endpoint&&host.exitCode===null){try{const s=await rpc('Status');if(!s.unlocked)session=(await rpc('Unlock',password)).session;await new Promise(resolve=>launch(['--quit']).on('exit',resolve));}catch{}}
 await sleep(1500);
 // Only our fixture's own helper processes, never the teacher's running panel.
 for(const helper of helpers)if(helper.exitCode===null)helper.kill();
}
