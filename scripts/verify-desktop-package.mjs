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
  'ClassWidget.exe', 'LICENSE-ClassWidget.txt', 'LICENSE-Vitrine.txt',
  'README-使用说明.txt', 'start-classwidget.ps1', '恢复管理员密码.ps1', 'packs/' + pack,
].sort();
const compare = (value, expected, label) => {
  assert(value && Buffer.from(value).equals(expected), label + ' differs');
};
const digest = x => createHash('sha256').update(x).digest('hex');
const zipName = name + '-portable.zip';
const setupName = name + '-Setup.exe';
const archive = readFileSync(join(dist, zipName));
const content = Object.entries(unzipSync(archive))
  .map(([path, data]) => [path.replaceAll('\\', '/'), data])
  .filter(([path]) => !path.endsWith('/'));
assert.deepEqual(content.map(([path]) => path).sort(), files);
assert.deepEqual(readdirSync(stage, {recursive:true, withFileTypes:true})
  .filter(entry => entry.isFile())
  .map(entry => join(entry.parentPath,entry.name).slice(stage.length+1).replaceAll('\\','/')).sort(),files);
for (const [path, bytes] of content) compare(bytes, readFileSync(join(stage,path)), path);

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
const guide = readFileSync(join(root,'docs','phase21','client-guide.txt'));
compare(bundle['README.md'],guide,'Embedded guide');
const portableGuide = readFileSync(join(stage,'README-使用说明.txt'),'utf8').replace(/^\uFEFF/,'');
assert(portableGuide.startsWith('ClassWidget '+desktopVersion+' '));
assert(portableGuide.endsWith(guide.toString('utf8').split('首次使用').at(-1)));
assert(portableGuide.includes('layout.json.before-0.10.1.bak'));
for (const [path, data] of [[name+'/ClassWidget.exe',exe], [zipName,archive],
  [setupName,readFileSync(join(dist,setupName))], [name+'/packs/'+pack,teaching]]) {
  console.log(digest(data)+'  '+path);
}
