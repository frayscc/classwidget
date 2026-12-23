import {createHash, randomUUID} from "node:crypto";
import {lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {sceneBytes, validateScene, type SceneEntry} from "../../contracts/phase10/scene-model.mjs";

const factory=fileURLToPath(new URL("../../assets/scenes/christmas.json",import.meta.url));
const digest=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
const json=(bytes:Buffer)=>JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
const capacity=64;

export class SceneError extends Error {
  constructor(readonly status:number,message:string) {super(message);}
}

// One SQLite school per data volume. The directory contains only immutable,
// content-addressed files. Client strings never select a path outside this map.
export class SceneLibrary {
  private readonly entries=new Map<string,SceneEntry>();
  private readonly dir:string;

  constructor(root:string) {
    this.dir=join(root,"scenes");
    const builtin=this.read(factory);
    const scene=validateScene(json(builtin));
    this.entries.set("christmas",{id:"christmas",name:scene.name,sha256:digest(builtin),size:builtin.length});
    if (!lstatSync(this.dir,{throwIfNoEntry:false})) return;
    this.checkDir();
    for (const file of readdirSync(this.dir).sort()) {
      if (this.entries.size>=capacity) break;
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const id=file.slice(0,-5);
      try {
        const bytes=this.read(join(this.dir,file));
        if (id!==digest(bytes)) throw Error();
        const {name}=validateScene(json(bytes));
        this.entries.set(id,{id,name,sha256:id,size:bytes.length});
      } catch {
        console.warn("Skipped invalid scene file",id);
      }
    }
  }

  private checkDir() {
    if (!lstatSync(this.dir).isDirectory()) throw new SceneError(503,"场景存储目录无效。");
  }

  private read(path:string) {
    const stat=lstatSync(path);
    if (!stat.isFile() || stat.size>sceneBytes) throw new SceneError(503,"场景文件异常。");
    return readFileSync(path);
  }

  list() {return {scenes:[...this.entries.values()]};}

  get(id:string) {
    const entry=this.entries.get(id);
    if (!entry) throw new SceneError(404,"场景不存在。");
    if (id!=="christmas") this.checkDir();
    const bytes=this.read(id==="christmas"?factory:join(this.dir,id+".json"));
    if (digest(bytes)!==entry.sha256) throw new SceneError(503,"场景文件校验失败。");
    return bytes;
  }

  add(input:Buffer) {
    let value;
    try {value=json(input);}
    catch {throw new SceneError(422,"请选择 UTF-8 编码的 JSON 文件。");}
    let scene;
    try {scene=validateScene(value);}
    catch (error) {throw new SceneError(422,(error as Error).message);}
    const bytes=Buffer.from(JSON.stringify(scene));
    if (bytes.length>sceneBytes) throw new SceneError(413,"场景文件不能超过 512 KiB。");
    const id=digest(bytes);
    if (this.entries.has(id) || [...this.entries.values()].some(row=>row.name===scene.name))
      throw new SceneError(409,"场景库已有同名场景。请修改名称后导入。");
    if (this.entries.size>=capacity) throw new SceneError(409,"场景库已满，最多可保存 64 个场景。");
    if (!lstatSync(this.dir,{throwIfNoEntry:false})) mkdirSync(this.dir,{mode:0o700});
    this.checkDir();
    const dest=join(this.dir,id+".json");
    if (lstatSync(dest,{throwIfNoEntry:false})) throw new SceneError(409,"已有同名文件，请核对存储目录。");
    const tmp=join(this.dir,randomUUID()+".tmp");
    try {
      writeFileSync(tmp,bytes,{flag:"wx",mode:0o600,flush:true});
      renameSync(tmp,dest);
    } catch (error) {
      try {unlinkSync(tmp);} catch { /* no temporary file */ }
      throw error;
    }
    const entry={id,name:scene.name,sha256:id,size:bytes.length};
    this.entries.set(id,entry);
    return entry;
  }

  remove(id:string) {
    if (id==="christmas") throw new SceneError(409,"无法删除内置场景。");
    this.get(id);
    unlinkSync(join(this.dir,id+".json"));
    this.entries.delete(id);
  }
}
