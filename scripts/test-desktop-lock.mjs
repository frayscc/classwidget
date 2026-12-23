// Real-process integration test. Uses a new private profile and random,
// memory-only credentials; never reads or changes the teacher's Vitrine data.
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {unzipSync} from 'fflate';
import {execFileSync,spawn} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..');
const args=process.argv.slice(2);
const exe=path.resolve(args.includes('--exe')?args[args.indexOf('--exe')+1]:path.join(root,'desktop/dist/ClassWidget-0.10.3/ClassWidget.exe'));
const uiPause=args.includes('--ui-pause'), idle=args.includes('--idle'), noEdit=args.includes('--no-edit');
const legacy=args.includes('--legacy');
const suite='dev.classwidget.teaching';
const processes=execFileSync('powershell.exe',[
  '-NoProfile','-NonInteractive','-Command',
  'Get-Process ClassWidget,ClassWidgetDesktop,vitrine -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ProcessName; exit 0',
],{windowsHide:true,encoding:'utf8',timeout:10000});
assert.equal(processes.trim(),'','Existing desktop host detected. Skipped without stopping any process.');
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
const coreFile=path.join(profile,'teaching-data.json');
const readJson=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const ids=['school-calendar','countdown','schedule'];
const legacyLayout={version:1,instances:ids.map((widget,k)=>({
  id:'legacy'+k,widget,package:'dev.classwidget.'+widget,monitor:'primary',x:4*k,y:0,w:k===2?6:4,h:k===2?14:2,
  settings:k===2?{theme:'dark',firstWeekStart:'2026-08-31',lastWeek:21}:{}
}))};
if(legacy){
  // Only extract the three known local release artifacts into the disposable profile.
  const prior=path.join(root,'desktop/dist/ClassWidget-0.4.2/packs');
  const day={1:[],2:[],3:[],4:[],5:[]};
  const dataJson=JSON.stringify({version:1,odd:day,even:day,exceptions:[]});
  legacyLayout.instances[2].settings.dataJson=dataJson;
  for(const [k,entry] of legacyLayout.instances.entries()){
    const dir=path.join(profile,'packages',entry.package);
    const archive=path.join(prior,entry.widget+(k===2?'-0.2.4':'-0.2.2')+'.vitrine');
    if(await fs.access(archive).then(()=>true,()=>false)){
      for(const [name,bytes] of Object.entries(unzipSync(await fs.readFile(archive)))){
        const destination=path.resolve(dir,name);
        assert.ok(destination.startsWith(dir+path.sep));
        if(name.endsWith('/'))continue;
        await fs.mkdir(path.dirname(destination),{recursive:true});
        await fs.writeFile(destination,bytes);
      }
      assert.equal((await readJson(path.join(dir,'vitrine.json'))).id,entry.package);
    }else mark('old archive unavailable; layout-only migration for '+entry.widget);
  }
  const versions=path.join(profile,'schedule-versions');
  await fs.mkdir(versions);
  const book={revision:1,title:'Test legacy',copies:[{name:'Winter',created:'2026-12-01',settings:legacyLayout.instances[2].settings}]};
  await fs.writeFile(path.join(versions,createHash('sha256').update('legacy2').digest('hex')+'.json'),JSON.stringify(book));
  await fs.writeFile(path.join(profile,'layout.json'),JSON.stringify(legacyLayout));
  await fs.writeFile(path.join(profile,'gallery.json'),JSON.stringify({favourites:['dev.classwidget.schedule/schedule']}));
}
try{
  await start();assert.equal((await ok('Status')).unlocked,false);mark('startup defaults locked');
  await assert.rejects(fs.access(coreFile),{code:'ENOENT'});
  if(legacy)assert.deepEqual(await readJson(path.join(profile,'layout.json')),legacyLayout);
  await stage('setup-ui',['--security']);
  await denied('Status',undefined,null,'invalid nonce');mark('unauthenticated IPC rejected');
  await denied('Initialize',{password,confirmation:newPassword});
  await ok('Initialize',{password,confirmation:password});assert.equal((await ok('Status')).unlocked,false);mark('password confirmation and locked initialization');
  for(let i=0;i<3;i++)await denied('Unlock','wrong');
  await denied('Unlock',password);await sleep(1100);
  let session=(await ok('Unlock',password)).session;mark('wrong password and shared failure backoff');
  await waitFor(async()=>{
    try{const l=JSON.parse(await fs.readFile(path.join(profile,'layout.json'),'utf8'));return l.instances.length===3 && l.instances.every(x=>x.package===suite) && (await readJson(coreFile)).migration.done && (!legacy || !(await fs.readdir(path.join(profile,'packages'))).some(p=>legacyLayout.instances.some(i=>i.package===p)));}catch{return false;}
  },'bundled widgets bootstrap',30000);
  const layoutFile=path.join(profile,'layout.json');const saved=await fs.readFile(layoutFile);const layout=JSON.parse(saved);
  assert.deepEqual(layout.instances.map(x=>x.widget).sort(),[...ids].sort());
  const pkg=await readJson(path.join(profile,'packages',suite,'vitrine.json'));
  assert.equal(pkg.id,suite);
  assert.equal(pkg.version,"0.10.2");
  assert.deepEqual(pkg.widgets.filter(w=>w.interactive).map(w=>w.id).sort(),["attendance","duty","shortcuts"].sort());
  assert.deepEqual(pkg.widgets.map(w=>w.id).sort(),[...ids,'duty','attendance','announcement','shortcuts','flip-clock','weather'].sort());
  const core=await readJson(coreFile);
  assert.equal(core.version,1);
  if(legacy){
    assert.deepEqual(layout.instances.map(x=>x.id),['legacy0','legacy1','legacy2']);
    assert.deepEqual(layout.instances[2].settings,{theme:'dark'});
    assert.deepEqual(await readJson(path.join(core.migration.backupDir,'layout.json')),legacyLayout);
    assert.ok(core.schedule.bindings.legacy2);
    const migrated=core.schedule.profiles.find(p=>p.id===core.schedule.bindings.legacy2);
    assert.equal(migrated.versions[0].name,'Winter');
    assert.deepEqual(migrated.data,JSON.parse(legacyLayout.instances[2].settings.dataJson));
    for(const entry of legacyLayout.instances)await assert.rejects(fs.access(path.join(profile,'packages',entry.package)),{code:'ENOENT'});
    assert.ok((await readJson(path.join(profile,'gallery.json'))).favourites.includes(suite+'/schedule'));
    mark('legacy layout, gallery, backup and schedule binding migrated');
  }
  mark('single teaching package with eight widgets, three initial instances');
  await ok('SaveGallery',{},session);await ok('SaveConfig',{managementTheme:2},session);assert.equal(JSON.parse(await fs.readFile(path.join(profile,'settings.json'),'utf8')).managementTheme,2);mark('unlocked settings, management theme and gallery commits');
  const writes=[
    ['SaveTerm','term',{term:{firstWeekStart:'2026-08-31',lastWeek:21}}],
    ['SaveScheduleCore','schedule',{op:{op:'createProfile',payload:{id:'test08',name:'Test 08'}}}],
    ['SaveDuty','duty',{duty:{mode:'weekday',flexible:true,groups:[{id:'g1',name:'A',slots:[{area:'',members:['Student A']}]}],weekdayPlan:{1:'g1'},leaderCounts:{'Student A':2},skippedRecords:[]}}],
    ['SaveAttendance','attendance',{edit:{op:'setConfig',payload:{expected_count:42,roster:[{id:'01',name:'Student A'},{id:'02',name:'Student B'}]}}}],
    ['SaveAnnouncement','announcement',{announcement:{items:[]}}]
  ].map(([kind,key,data])=>[kind,key,{expected_revision:core[key].revision,...data}]);
  await ok('Lock');
  await denied('MigrateTeachingSuite',undefined,session);

  for(const [kind,,data] of writes)await denied(kind,data,session);
  assert.deepEqual(await readJson(coreFile),core);
  const now=new Date();
  const today=[now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
  const skipRec={date:today,studentId:'01'};
  await denied('RecordDutySkip',{expected_revision:core.duty.revision,record:skipRec},session);
  for(const [kind,data]of [['SaveLayout',{...layout,version:999}],['SaveConfig',{}],['ChangeShortcut',{instance:'fake',expected:null,action:{Remove:0}}],['SaveGallery',{}],['Install',path.join(root,'teaching-0.10.2.vitrine')],['Uninstall',suite],['Autostart',true],['DevPath',path.join(root,'dist')],['Activity'],['Change',{old:password,new:newPassword,confirmation:newPassword}]])await denied(kind,data,session);
  for(const argv of [['--quit'],['--edit'],['install',path.join(root,'teaching-0.10.2.vitrine')]])assert.notEqual(await cli(argv),0);
  assert.deepEqual(await fs.readFile(layoutFile),saved);assert.equal(host.exitCode,null);mark('locked management matrix and CLI bypass attempts rejected');for(const page of ['wallpaper','about','security','schedule','term','duty','attendance','announcement']){const helper=launch(['--panel','--page',page]);await sleep(700);assert.equal((await ok('Status')).unlocked,false);assert.deepEqual(await fs.readFile(layoutFile),saved);if(helper.exitCode===null)helper.kill();}mark('new management routes remain locked and do not change layout');
  const old=session;session=(await ok('Unlock',password)).session;await denied('SaveLayout',layout,old);mark('old asynchronous session rejected after re-unlock');await denied('SaveConfig',{managementTheme:1},old);assert.equal(JSON.parse(await fs.readFile(path.join(profile,'settings.json'),'utf8')).managementTheme,2);mark('theme write rejects revoked management session');
  await denied('MigrateTeachingSuite',undefined,old);

  for(const [kind,,data] of writes){
    await denied(kind,data,old);
    await denied(kind,data,session);
  }
  for(const token of [old,session]){
    await denied('RecordDutySkip',{expected_revision:core.duty.revision,record:skipRec},token);
  }
  assert.deepEqual(await readJson(coreFile),core);
  const finalCore=await readJson(coreFile);
  await ok('MigrateTeachingSuite',undefined,session);
  assert.deepEqual(await readJson(coreFile),finalCore);
  assert.deepEqual(await fs.readFile(layoutFile),saved);
  mark('five data domains reject locked, revoked and unlocked local writes; migration idempotent');
  await denied('Change',{old:'wrong',new:newPassword,confirmation:newPassword},session);
  await ok('Change',{old:password,new:newPassword,confirmation:newPassword},session);currentPassword=newPassword;
  assert.equal((await ok('Status')).unlocked,false);await denied('Unlock',password);
  session=(await ok('Unlock',newPassword)).session;mark('password change verifies old password and revokes session');
  const phc=await fs.readFile(path.join(profile,'security.phc'),'utf8');assert.ok(phc.startsWith('$argon2id$'));assert.ok(!phc.includes(password)&&!phc.includes(newPassword));
  await stop();await start();assert.equal((await ok('Status')).unlocked,false);assert.deepEqual(await fs.readFile(layoutFile),saved);assert.deepEqual(await readJson(coreFile),finalCore);mark('restart defaults locked and saved layout survives');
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
