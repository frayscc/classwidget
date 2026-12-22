import {spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..');
const exe=process.argv[2] || path.join(process.env.LOCALAPPDATA,'Programs/Vitrine/vitrine.exe');
const out=process.env.CLASSWIDGET_RENDER_OUTPUT || path.join(root,'docs/phase08/051/widgets');
const profile=path.join(root,'.local','08-render');
mkdirSync(profile,{recursive:true});
mkdirSync(out,{recursive:true});
const payload={
 duty:{configured:true,date:'2026-12-14',isRestDay:false,today:{groupName:'第一组',leader:{actual:'小陈'},slots:[{area:'黑板',members:['小林','小陈']},{area:'地面',members:['小李','小周']}]},next:{label:'周二',groupName:'第二组'}},
 attendance:{configured:true,expectedCount:46,presentCount:44,marked:true,leaveCount:1,lateCount:1,absentCount:1,entries:[{name:'小张',status:'leave',note:'病假'},{name:'小王',status:'absent'},{name:'小李',status:'late'}]},
 announcement:{totalActive:2,items:[{id:'a',title:'周五家长会',body:'请提前整理桌面，保持教室整洁。',pinned:true,priority:'important'},{id:'b',title:'图书归还',body:'周三前交给图书委员。'}]}
};
for(const theme of ['light','dark'])for(const {id,size} of JSON.parse(readFileSync(path.join(root,'vitrine.json'))).widgets){
 for(const cells of new Set(['4x2',...(payload[id]?[size.min,size.default,size.max].map(s=>s.join('x')):[])])){
 for(const mode of id==='attendance'?['summary','leave','late']:id==='duty'?['fixed','flexible']:['']){
 const file=path.join(out,id+(mode?'-'+mode:'')+'-'+theme+'-'+cells+'.png');
 const data=structuredClone(payload[id]);
 if(mode==='flexible')data.today.flexible=true;
 const settings={theme,_teaching:data,...(id==='attendance'?{registerMode:mode}:{}),...(id==='countdown'?{targetDate:'2027-06-07',eventName:'期末考试'}:{})};
 const r=spawnSync(exe,['render',path.join(root,'dist'),id,'--cells',cells,'--settings',JSON.stringify(settings),'--out',file],{windowsHide:true,encoding:'utf8',env:{...process.env,APPDATA:profile,CLASSWIDGET_DATA_DIR:profile}});
 assert.equal(r.status,0,r.stderr||r.stdout||String(r.error));
 const img=readFileSync(file);assert.equal(img.toString('ascii',1,4),'PNG');console.log(path.basename(file),img.readUInt32BE(16),img.readUInt32BE(20));
 }
}}
