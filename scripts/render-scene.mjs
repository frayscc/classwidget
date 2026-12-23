// Run against the original Vitrine CLI. Use the same render as the host via
// an asset path to stay below Windows' command line length limit.
import {spawnSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const exe=process.argv[2]||path.join(process.env.LOCALAPPDATA,'Programs/Vitrine/vitrine.exe');
const out=path.resolve('.local/scene-preview');
mkdirSync(out,{recursive:true});
for(const theme of ['light','dark']){
 for(const id of ['scene','school-calendar','countdown','schedule']){
  for(const side of id==='scene'?[136,280,424]:[280]){
   const settings={theme,material:'neutral',animate:false,
    _scene:{image:'assets/previews/scene.png',effect:'snow',lights:[[.48,.114]]}};
   const name=id+'-'+theme+'-'+side+'.png';
   const r=spawnSync(exe,['render',path.resolve('dist'),id,'--size',side+'x'+side,'--scale','1','--settings',JSON.stringify(settings),'--out',path.join(out,name)],
    {encoding:'utf8',windowsHide:true,env:{...process.env,APPDATA:out,CLASSWIDGET_DATA_DIR:out}});
   assert.equal(r.status,0,r.stderr||r.stdout||String(r.error));
   console.log(name);
  }
 }
}
