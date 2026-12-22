import {spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..');
const exe=process.argv[2] || path.join(process.env.LOCALAPPDATA,'Programs/Vitrine/vitrine.exe');
const out=path.join(root,process.argv.includes('--upgrade')?'docs/phase08/053':'docs/phase08/052');
const profile=path.join(root,'.local','08-render');
mkdirSync(profile,{recursive:true});
mkdirSync(out,{recursive:true});
const subjects=['语文','数学','英语','物理','化学','音乐','体育','历史','自习','班会'];
const times=['07:40','08:30','09:40','10:30','11:20','13:40','14:30','15:20','16:10','17:00'];
const slots=subjects.map((subject,i)=>{
  const [h,m]=times[i].split(':').map(Number);
  const end=new Date(Date.UTC(2000,0,1,h,m+40)).toISOString().slice(11,16);
  return {id:String(i+1),subject,start:times[i],end};
});
const week=Object.fromEntries([1,2,3,4,5,6,7].map(day=>[day,slots]));
const dataJson=JSON.stringify({version:1,odd:week,even:week,exceptions:[]});
function render(id,theme,w,h,settings,label){
  const file=path.join(out,label+'-'+theme+'-'+w+'x'+h+'.png');
  const dim=n=>n*1910/27-6;
  const r=spawnSync(exe,['render',path.join(root,'dist'),id,'--size',dim(w)+'x'+dim(h),'--scale','1','--settings',JSON.stringify({theme,...settings}),'--out',file],{windowsHide:true,encoding:'utf8',env:{...process.env,APPDATA:profile,CLASSWIDGET_DATA_DIR:profile}});
  assert.equal(r.status,0,r.stderr||r.stdout||String(r.error));
  const img=readFileSync(file);
  assert.ok(Math.abs(img.readUInt32BE(16)-dim(w))<=1 && Math.abs(img.readUInt32BE(20)-dim(h))<=1);
  console.log(path.basename(file),img.readUInt32BE(16),img.readUInt32BE(20));
}
for(const theme of ['light','dark']){
  if(process.argv.includes('--upgrade')){
    for(const registerMode of ['leave','late']){
      render('attendance',theme,4,2,{registerMode,_teaching:{configured:true,expectedCount:45,presentCount:45,entries:[]}},registerMode);
      render('attendance',theme,4,2,{registerMode,_rollCall:{late:registerMode==='late',digits:'01',feedback:''}},'keypad-'+registerMode);
    }
    continue;
  }
  for (const [w,h] of [[2,2],[4,2],[6,4]]) {
    render('attendance',theme,w,h,{_rollCall:{late:theme==='dark',digits:'01',feedback:''}},'keypad');
  }
  render('attendance',theme,4,2,{registerMode:'leave',_teaching:{configured:true,expectedCount:45,presentCount:44,leaveCount:1,entries:[{status:'leave',name:'小张'}]}},'leave');
  render('schedule',theme,6,14,{dataJson},'schedule');
}
