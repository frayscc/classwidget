import {mkdir,readdir,rename,unlink} from "node:fs/promises";
import {join} from "node:path";

const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"});
const pattern=/^daily-\d{4}-\d{2}-\d{2}\.db$/;

export class DailyBackups {
  private readonly directory:string;
  private completed?:string;
  private pending?:Promise<void>;
  constructor(dataDir:string,private store:{backup():Promise<string>}) {
    this.directory=join(dataDir,"backups");
  }
  check(now:number) {
    const day=date.format(now);
    if (this.pending) return this.pending;
    if (this.completed===day) return Promise.resolve();
    this.pending=this.save(day).finally(()=>{this.pending=undefined;});
    return this.pending;
  }
  async settle() {await this.pending?.catch(()=>{});}
  private async save(day:string) {
    await mkdir(this.directory,{recursive:true,mode:0o700});
    const files=(await readdir(this.directory)).filter(f=>pattern.test(f));
    const name="daily-"+day+".db";
    if (!files.includes(name)) {
      const source=await this.store.backup();
      await rename(source,join(this.directory,name));
      files.push(name);
    }
    // Keep manual and pre-upgrade snapshots out of daily rotation.
    for (const file of files.sort().slice(0,-7)) await unlink(join(this.directory,file));
    this.completed=day;
  }
}
