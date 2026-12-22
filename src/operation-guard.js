'use strict';
const fs=require('node:fs').promises;
const path=require('node:path');
const BUSY='Poczekaj na zakończenie transferów, zapisu indeksu lub innej operacji na strukturze dysku.';
async function pendingWrites(cacheDir) {
  if(!cacheDir)return false;
  const dir=path.join(cacheDir,'vfsMeta');
  let entries;
  try { entries=await fs.readdir(dir,{withFileTypes:true,recursive:true}); }
  catch(e){return e.code!=='ENOENT';}
  for(const entry of entries){
    if(!entry.isFile())continue;
    try{
      const meta=JSON.parse(await fs.readFile(path.join(entry.parentPath||entry.path,entry.name),'utf8'));
      if(meta.Dirty===true)return true;
    }catch(e){if(e.code!=='ENOENT')return true;}
  }
  return false;
}
class OperationGuard{
  constructor(engine,scan=pendingWrites){this.engine=engine;this.scan=scan;this.lock=null;this.pending=false;this.scanning=false;}
  active(){
    const s=this.engine.server;
    return !!(s&&(s.mutations>0||s.uploadPaths?.size||[...s.active.values()].some(t=>['enviando','recebendo','baixando'].includes(t.type))));
  }
  mounted(){const m=this.engine.mounter;return !!(m?.letter||m?.mountPath||m?.proc);}
  indexBusy(){const e=this.engine;return !!(e._backingUp||e._sync||e._audit);}
  status(){return {busy:!!(this.lock||this.active()||this.indexBusy()||(this.mounted()&&this.pending)),pending:this.pending,operation:this.lock};}
  async check(){
    if(!this.mounted())return false;
    try{return await this.scan(this.engine.mounter.cacheDir);}catch{return true;}
  }
  async refresh(){
    if(this.scanning)return;
    const before=this.status().busy;this.scanning=true;
    try{this.pending=await this.check();}finally{this.scanning=false;}
    if(before!==this.status().busy)this.engine._emit?.();
  }
  async run(name,fn){
    if(this.lock||this.active()||this.indexBusy())throw new Error(BUSY);
    this.lock=name;this.engine._emit?.();
    try{
      this.pending=await this.check();
      if(this.pending||this.active()||this.indexBusy())throw new Error(BUSY);
      return await fn();
    }finally{this.lock=null;this.engine._emit?.();}
  }
}
module.exports={OperationGuard,pendingWrites,BUSY};
