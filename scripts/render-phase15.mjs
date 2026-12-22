import {spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(import.meta.dirname, '..');
const vitrineExe = path.join(process.env.LOCALAPPDATA, 'Programs/Vitrine/vitrine.exe');
const exe = process.argv[2] || vitrineExe;
const out = process.env.CLASSWIDGET_RENDER_OUTPUT || path.join(root, '.local', 'phase15-widgets');
const profile = path.join(root, '.local', '15-render');
mkdirSync(profile, {recursive: true});
mkdirSync(out, {recursive: true});

function render(id, theme, w, h, settings, label) {
  const file = path.join(out, `${label}-${theme}-${w}x${h}.png`);
  const dim = n => n * 1910 / 27 - 6;
  const r = spawnSync(
    exe,
    ['render', path.join(root, 'dist'), id, '--size', `${dim(w)}x${dim(h)}`, '--scale', '1', '--settings', JSON.stringify({theme, ...settings}), '--out', file],
    {windowsHide: true, encoding: 'utf8', env: {...process.env, APPDATA: profile, CLASSWIDGET_DATA_DIR: profile}},
  );
  assert.equal(r.status, 0, r.stderr || r.stdout || String(r.error));
  const img = readFileSync(file);
  assert.equal(img.toString('ascii', 1, 4), 'PNG');
  assert.ok(Math.abs(img.readUInt32BE(16) - dim(w)) <= 1 && Math.abs(img.readUInt32BE(20) - dim(h)) <= 1);
  console.log(path.basename(file), img.readUInt32BE(16), img.readUInt32BE(20));
}

const morning = {
  marked:true, presentCount:47, leaveCount:2, lateCount:1,
  entries:[{status:'leave',name:'何雨桐'}, {status:'late',name:'林安'}, {status:'leave',name:'张晨'}],
};
const afternoon = {marked:true, presentCount:49, leaveCount:0, lateCount:0, entries:[]};
const _teaching = {configured:true, platform:true, expectedCount:49, morning, afternoon,
  rankings:{daysCount:90, leave:[{name:'何雨桐',count:3}],late:[{name:'林安',count:2}]}};
for (const theme of ['light', 'dark']) {
  for (const [w,h] of [[2,2],[4,2],[6,4]]) {
    for (const [label, previewName] of [['match','张明'],['long','模拟学生长姓名示例'],['unmatched','']])
      render('attendance', theme,w,h, {_teaching,_rollCall:{digits:'07',feedback:'',period:'morning',late:false,previewName}}, label);
  }
}
