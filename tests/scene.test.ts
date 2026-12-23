import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hostInstance} from './host-harness.ts';
import {convertObj} from '../scripts/obj-to-scene.mjs';
import {validateScene} from '../contracts/phase10/scene-model.mjs';
const model = validateScene(JSON.parse(readFileSync('assets/scenes/christmas.json','utf8')));
const image='data:image/png;base64,'+readFileSync('assets/previews/scene.png').toString('base64');
const _scene={image,lights:[[.48,.11]],effect:model.effect};
const js=readFileSync('dist/widgets/scene/index.js','utf8');

test('desktop scene receives pixels, animates snow and lights, disposes the timer on stop/removal',async()=>{
  const card=await hostInstance(js,{animate:true});
  assert.equal(card.timers.size,0);
  await card.event('settings',{_scene,animate:true});
  assert.equal(card.circles().length,28);
  assert.equal(card.timers.size,1);
  const first=JSON.stringify(card.circles());
  await card.tick(2048);
  assert.notEqual(JSON.stringify(card.circles()),first);
  const second=JSON.stringify(card.circles());
  await card.tick(2270);
  assert.notEqual(JSON.stringify(card.circles()),second);
  await card.event('settings',{_scene,animate:false});
  assert.equal(card.timers.size,0);
  await card.event('settings',{_scene:{..._scene,effect:"sparkle"},animate:true});
  assert.equal(card.timers.size,1);
  await card.event('settings',{_scene:{message:"场景不可用"},animate:true});
  assert.equal(card.timers.size,0);
  assert.match(card.text(),/场景不可用/);
  assert.deepEqual(card.errors,[]);
});
test('the standalone AI brief and downloadable example pass the same scene contract', () => {
  const brief = readFileSync('docs/phase23/scene-spec-for-ai.md', 'utf8');
  const example = JSON.parse(readFileSync('docs/phase23/examples/star-bay.json', 'utf8'));
  const embedded = brief.split('\x60\x60\x60json')[1].split('\x60\x60\x60')[0];
  assert.deepEqual(JSON.parse(embedded),example);
  assert.equal(validateScene(example).effect, 'sparkle');
});

test('external geometry is fitted and triangulated without following file references',()=>{
  const obj="mtllib remote.mtl\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\n";
  const mesh=convertObj(obj+"f -4/1 -3/2 -2/3 -1/4","窗").objects[0];
  assert.deepEqual(mesh.faces,[[0,1,2],[0,2,3]]);
  assert.throws(()=>convertObj(obj+"f 1 2 5","窗"));
  assert.throws(()=>convertObj(obj+"f 1 2 3","窗","red"));
  assert.throws(()=>validateScene({...model,script:"bad"}));
});
