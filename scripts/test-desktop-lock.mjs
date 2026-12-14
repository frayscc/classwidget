// Real-process integration test. Uses a new private profile and random,
// memory-only credentials; never reads or changes the teacher's Vitrine data.
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..');
const args=process.argv.slice(2);
const exe=path.resolve(args.includes('--exe')?args[args.indexOf('--exe')+1]:path.join(root,'desktop/dist/ClassWidget-0.4.2/ClassWidget.exe'));
const uiPause=args.includes('--ui-pause'), idle=args.includes('--idle'), noEdit=args.includes('--no-edit');
const profile=path.join(root,'.local/desktop',`lock-integration-${randomBytes(8).toString('hex')}`);
await fs.mkdir(profile,{recursive:true});
let endpoint,host;
const password=randomBytes(24).toString('base64url'),newPassword=randomBytes(24).toString('base64url');
let currentPassword=password;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const report={profile,exe,checks:[],idleTest:idle};
const mark=name=>{report.checks.push(name);process.stdout.write(`PASS ${name}\n`);};
function launch(argv){return spawn(exe,argv,{cwd:root,windowsHide:false,stdio:'ignore',env:{...process.env,CLASSWIDGET_DATA_DIR:profile}});}
async function cli(argv){const p=launch(argv);return await new Promise((resolve,reject)=>{p.on('error',reject);p.on('exit',code=>resolve(code));});}
async function waitFor(test,label,timeout=20000){const start=Date.now();while(Date.now()-start<timeout){if(await test())return;await sleep(100);}throw Error(`Timeout: ${label}`);}
async function rpc(kind,data,session=null,nonce){
  const request={nonce:nonce??endpoint.nonce,session,op:data===undefined?{kind}:{kind,data}};
  const body=Buffer.from(JSON.stringify(request));
  const head=Buffer.alloc(4);head.writeUInt32LE(body.length);
  return await new Promise((resolve,reject)=>{
    const socket=net.connect({host:'127.0.0.1',port:endpoint.port});let bytes=Buffer.alloc(0);
    socket.setTimeout(30000,()=>socket.destroy(Error('RPC timeout')));
    socket.on('error',reject);socket.on('connect',()=>socket.write(Buffer.concat([head,body])));
    socket.on('data',b=>{bytes=Buffer.concat([bytes,b]);if(bytes.length>=4&&bytes.length>=bytes.readUInt32LE(0)+4){socket.end();try{resolve(JSON.parse(bytes.subarray(4).toString()));}catch(e){reject(e);}}});
  });
}
async function ok(kind,data,session=null){const response=await rpc(kind,data,session);assert.ok(!response.error,`${kind} was refused`);return response.ok;}
async function denied(kind,data,session=null,nonce){const response=await rpc(kind,data,session,nonce);assert.ok(response.error,`${kind} unexpectedly allowed`);}
async function start(){const previous=endpoint?.nonce;host=launch(['--background']);await waitFor(async()=>{
    try{const next=JSON.parse(await fs.readFile(path.join(profile,'security-session.json'),'utf8'));if(next.nonce===previous)return false;endpoint=next;return (await ok('Status')).configured!==undefined;}catch{return false;}
  },'host startup',30000);}
async function stop(){if(host?.exitCode===null){const s=await ok('Status');if(!s.configured)await ok('Initialize',{password:currentPassword,confirmation:currentPassword});if(!s.unlocked)await ok('Unlock',currentPassword);assert.equal(await cli(['--quit']),0);await waitFor(()=>host.exitCode!==null,'normal quit');}}
async function stage(label,argv){if(!uiPause)return;launch(argv);const info={profile,exe,pid:host.pid,stage:label};await fs.writeFile(path.join(root,'.local/desktop/latest-lock-test.json'),JSON.stringify(info));process.stdout.write(`UI_STAGE ${label}\n`);await waitFor(async()=>fs.access(path.join(profile,`continue-${label}`)).then(()=>true,()=>false),label,600000);}
try{
  await start();assert.equal((await ok('Status')).unlocked,false);mark('startup defaults locked');
  await stage('setup-ui',['--security']);
  await denied('Status',undefined,null,'invalid nonce');mark('unauthenticated IPC rejected');
  await denied('Initialize',{password,confirmation:newPassword});
  await ok('Initialize',{password,confirmation:password});assert.equal((await ok('Status')).unlocked,false);mark('password confirmation and locked initialization');
  for(let i=0;i<3;i++)await denied('Unlock','wrong');
  await denied('Unlock',password);await sleep(1100);
  let session=(await ok('Unlock',password)).session;mark('wrong password and shared failure backoff');
  await waitFor(async()=>{
    try{const l=JSON.parse(await fs.readFile(path.join(profile,'layout.json'),'utf8'));return l.instances.length===3;}catch{return false;}
  },'bundled widgets bootstrap',30000);
  const layoutFile=path.join(profile,'layout.json');const saved=await fs.readFile(layoutFile);const layout=JSON.parse(saved);
  assert.deepEqual(layout.instances.map(x=>x.package).sort(),['dev.classwidget.countdown','dev.classwidget.schedule','dev.classwidget.school-calendar']);mark('three unchanged teaching packages installed after unlock');
  await ok('SaveGallery',{},session);await ok('SaveConfig',{managementTheme:2},session);assert.equal(JSON.parse(await fs.readFile(path.join(profile,'settings.json'),'utf8')).managementTheme,2);mark('unlocked settings, management theme and gallery commits');
  const timetable=layout.instances.find(i=>i.package==='dev.classwidget.schedule');
  assert.deepEqual(timetable.settings,{});
  const defaults={dataJson:'',currentWeek:15,firstWeekStart:'',lastWeek:21,lastWeekEnd:''};
  const week={1:[],2:[],3:[],4:[],5:[]};
  const dataJson=JSON.stringify({version:1,odd:{...week,1:[{id:'1',subject:'Math',start:'08:00',end:'08:45'}]},even:week,exceptions:[]});
  const change={id:timetable.id,original:{},settings:{...defaults,dataJson}};
  await ok('Lock');
  await denied('SaveSchedule',change,session);
  for(const [kind,data]of [['SaveLayout',{...layout,version:999}],['SaveConfig',{}],['SaveGallery',{}],['Install',path.join(root,'school-calendar-0.2.2.vitrine')],['Uninstall','dev.classwidget.school-calendar'],['Autostart',true],['DevPath',path.join(root,'dist')],['Activity'],['Change',{old:password,new:newPassword,confirmation:newPassword}]])await denied(kind,data,session);
  for(const argv of [['--quit'],['--edit'],['install',path.join(root,'school-calendar-0.2.2.vitrine')]])assert.notEqual(await cli(argv),0);
  assert.deepEqual(await fs.readFile(layoutFile),saved);assert.equal(host.exitCode,null);mark('locked management matrix and CLI bypass attempts rejected');for(const page of ['about','security','schedule']){const helper=launch(['--panel','--page',page]);await sleep(700);assert.equal((await ok('Status')).unlocked,false);assert.deepEqual(await fs.readFile(layoutFile),saved);if(helper.exitCode===null)helper.kill();}mark('new management routes remain locked and do not change layout');
  const old=session;session=(await ok('Unlock',password)).session;await denied('SaveLayout',layout,old);mark('old asynchronous session rejected after re-unlock');await denied('SaveConfig',{managementTheme:1},old);assert.equal(JSON.parse(await fs.readFile(path.join(profile,'settings.json'),'utf8')).managementTheme,2);mark('theme write rejects revoked management session');
  await denied('SaveSchedule',change,old);
  await denied('SaveSchedule',{...change,settings:{...defaults,dataJson:'{}'}},session);
  assert.deepEqual(await fs.readFile(layoutFile),saved);
  await ok('SaveSchedule',change,session);
  const updated=JSON.parse(await fs.readFile(layoutFile));
  const expected=structuredClone(layout);
  expected.instances.find(i=>i.id===timetable.id).settings={dataJson};
  assert.deepEqual(updated,expected);
  await denied('SaveSchedule',{...change,settings:defaults},session);
  assert.deepEqual(JSON.parse(await fs.readFile(layoutFile)),expected);
  await ok('SaveSchedule',{...change,original:{dataJson},settings:defaults},session);
  assert.deepEqual(await fs.readFile(layoutFile),saved);
  mark('schedule rejects locked, revoked, invalid and stale writes and restores the original layout');
  await denied('Change',{old:'wrong',new:newPassword,confirmation:newPassword},session);
  await ok('Change',{old:password,new:newPassword,confirmation:newPassword},session);currentPassword=newPassword;
  assert.equal((await ok('Status')).unlocked,false);await denied('Unlock',password);
  session=(await ok('Unlock',newPassword)).session;mark('password change verifies old password and revokes session');
  const phc=await fs.readFile(path.join(profile,'security.phc'),'utf8');assert.ok(phc.startsWith('$argon2id$'));assert.ok(!phc.includes(password)&&!phc.includes(newPassword));
  await stop();await start();assert.equal((await ok('Status')).unlocked,false);assert.deepEqual(await fs.readFile(layoutFile),saved);mark('restart defaults locked and saved layout survives');
  await stage('unlock-ui',['--security']);
  session=(await ok('Unlock',newPassword)).session;
  await stage('panel-ui',['--panel','--page','general']);
  if(uiPause)assert.equal((await ok('Status')).unlocked,false,'security settings Lock button must lock');
  session=(await ok('Unlock',newPassword)).session;
  if(idle){
    if(!noEdit){assert.equal(await cli(['--edit']),0);await waitFor(async()=> (await ok('Status')).editing===true,'edit mode opens');}
    report.idleEnteredEdit=!noEdit;
    session=(await ok('Activity',undefined,session)).session;const start=process.hrtime.bigint();
    process.stdout.write('IDLE_TEST_STARTED 300-second real monotonic session\n');
    for(let elapsed=30;elapsed<=270;elapsed+=30){await sleep(30000);assert.equal((await ok('Status')).unlocked,true);process.stdout.write(`IDLE_CHECK ${elapsed}s unlocked\n`);}
    await sleep(25000);assert.equal((await ok('Status')).unlocked,true);mark('real 295-second idle remains unlocked despite polling');
    await sleep(6500);const status=await ok('Status');assert.equal(status.unlocked,false);assert.equal(status.editing,false);assert.equal(host.exitCode,null);assert.deepEqual(await fs.readFile(layoutFile),saved);
    report.idleElapsedSeconds=Number(process.hrtime.bigint()-start)/1e9;mark(noEdit?'real 300-second auto-lock without saving or restarting widgets':'real 300-second auto-lock cancels edit without saving or restarting widgets');
  }
  await stop();report.success=true;
}catch(e){report.success=false;report.error=String(e.message);throw e;}
finally{
  try{await stop();}catch{}
  await fs.writeFile(path.join(profile,'report.json'),JSON.stringify(report,null,2));
  process.stdout.write(`REPORT ${path.join(profile,'report.json')}\n`);
}
