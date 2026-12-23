// Verify the staged Windows artifacts without starting a host or opening a profile.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {unzipSync} from 'fflate';

const root = resolve(import.meta.dirname, '..');
const {version, id, widgets} = JSON.parse(readFileSync(join(root, 'vitrine.json'), 'utf8'));
const dist = join(root, 'desktop', 'dist');
const desktopVersion = readFileSync(join(root,'desktop','crates','vitrine-app','src','brand.rs'),'utf8').match(/pub const VERSION: &str = "([^"]+)"/)[1];
const name = 'ClassWidget-' + desktopVersion;
const stage = join(dist, name);
const pack = 'teaching-' + version + '.vitrine';
const files = [
  'vcruntime140.dll',
  'heif/heif-convert.exe',
  'heif/heif.dll',
  'heif/libde265.dll',
  'heif/NOTICE.txt',
  'heif/licenses/getopt.c.txt',
  'heif/licenses/getopt.h.txt',
  'heif/licenses/getopt_long.c.txt',
  'heif/licenses/heif-dec.txt',
  'heif/licenses/libde265.txt',
  'heif/licenses/libheif.txt',
  'heif/licenses/LICENSE.md',
  'heif/licenses/README.ijg',
  'heif/source/build-heic-codec.cmd',
  'heif/source/libde265.tar.gz',
  'heif/source/libheif.tar.gz',
  'heif/source/libjpeg-turbo.tar.gz',
  'ClassWidget.exe', 'LICENSE-ClassWidget.txt', 'LICENSE-Vitrine.txt',
  'README-使用说明.txt', 'start-classwidget.ps1', '恢复管理员密码.ps1', 'packs/' + pack,
].sort();
const compare = (value, expected, label) => {
  assert(value && Buffer.from(value).equals(expected), label + ' differs');
};
const digest = x => createHash('sha256').update(x).digest('hex');
const setupName = name + '-Setup.exe';
assert.deepEqual(readdirSync(stage, {recursive:true, withFileTypes:true})
  .filter(entry => entry.isFile())
  .map(entry => join(entry.parentPath,entry.name).slice(stage.length+1).replaceAll('\\','/')).sort(),files);
for (const [target,source] of [
  ['LICENSE-ClassWidget.txt','LICENSE'],['LICENSE-Vitrine.txt','desktop/LICENSE'],
  ['start-classwidget.ps1','scripts/start-classwidget.ps1'],
  ['恢复管理员密码.ps1','scripts/recover-desktop-password.ps1']
]) compare(readFileSync(join(stage,target)),readFileSync(join(root,source)),target);
const installer = readFileSync(join(dist,setupName));
assert.equal(installer.readUInt16LE(0),0x5a4d);
assert.equal(installer.readUInt32LE(installer.readUInt32LE(0x3c)),0x4550);

const exe = readFileSync(join(stage, 'ClassWidget.exe'));
const offset = exe.readUInt32LE(0x3c);
assert.equal(exe.readUInt32LE(offset), 0x4550);
assert.equal(exe.readUInt16LE(offset+4), 0x8664);
const teaching = readFileSync(join(root,pack));
assert(exe.includes(teaching), 'The embedded teaching archive differs');
compare(readFileSync(join(stage,'packs',pack)),teaching,pack);
const bundle = unzipSync(teaching);
const manifest = JSON.parse(Buffer.from(bundle['vitrine.json']).toString('utf8'));
assert.equal(manifest.version,version);
assert.equal(manifest.id,id);
assert.deepEqual(manifest.widgets.map(w=>w.id).sort(),widgets.map(w=>w.id).sort());
for (const widget of manifest.widgets) assert(bundle[widget.entry]?.length, widget.id);
// Existing 0.10.2 installations keep their teaching suite. The host compares
// shortcut code byte for byte before allowing it to run while locked.
if (['0.10.2','0.11.1','0.11.2'].includes(version)) {
  assert.equal(digest(bundle['widgets/shortcuts/index.js']),
    '3ffcd571772b8cf8500fe16f5fb1d5b0942bef46a87a44d228760825e1051f8d',
    'Shortcut script changed without a teaching suite upgrade');
}
const guide = readFileSync(join(root,'docs','phase21','client-guide.txt'));
compare(bundle['README.md'],guide,'Embedded guide');
const setupGuide = readFileSync(join(stage,'README-使用说明.txt'),'utf8').replace(/^\uFEFF/,'');
assert(setupGuide.startsWith('ClassWidget '+desktopVersion+' '));
assert(setupGuide.endsWith(guide.toString('utf8').split('首次使用').at(-1)));
assert(setupGuide.includes('layout.json.before-0.11.2.bak'));
for (const [path, data] of [[name+'/ClassWidget.exe',exe],
  [setupName,installer], [name+'/packs/'+pack,teaching]]) {
  console.log(digest(data)+'  '+path);
}
