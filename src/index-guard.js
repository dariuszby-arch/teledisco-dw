'use strict';
// A read-only view of the current rclone process. Old, detached cache directories
// and preview downloads do not count as a pending upload.
const BUSY = 'Poczekaj na zakończenie wysyłania plików do Telegrama.';
const UNKNOWN = 'Nie można jeszcze potwierdzić stanu kolejki rclone. Spróbuj ponownie.';
class IndexGuard {
  constructor(engine) { this.e=engine; this.sample=null; this.epoch=0; this.inflight=null; }
  proc() { return this.e.mounter?.proc || null; }
  active() {
    const s=this.e.server;
    return !!(s && (s.indexWriteOps || s.uploadPaths?.size || [...s.active.values()].some(t=>t.type==='enviando')));
  }
  reason() {
    if(this.active()) return BUSY;
    const proc=this.proc();
    if(!proc) return '';
    if(this.sample?.proc!==proc || this.sample.pending===null || Date.now()-this.sample.at>8000) return UNKNOWN;
    return this.sample.pending ? BUSY : '';
  }
  async refresh() {
    const proc=this.proc();
    if(!proc) { if(this.sample){this.sample=null;this.epoch++;this.e._emit?.();} return; }
    if(this.inflight?.proc===proc) return this.inflight.promise;
    const control=this.e.mounter.control;
    const work=(async()=>{
      let pending=null;
      try { pending=await control.pendingWrites(); } catch {}
      if(this.proc()!==proc)return;
      const previous=this.sample;
      this.sample={proc,pending,at:Date.now()};
      if(previous?.proc!==proc || previous?.pending!==pending){this.epoch++;this.e._emit?.();}
    })();
    this.inflight={proc,promise:work};
    try{await work;}finally{if(this.inflight?.promise===work)this.inflight=null;}
  }
  capture({allowStopping=false}={}) {
    const server=this.e.server, tg=this.e.tg, proc=this.proc(), epoch=this.epoch, writeEpoch=server?.indexWriteEpoch||0;
    return ()=> (allowStopping||!this.e._parando) && server===this.e.server && tg===this.e.tg &&
      proc===this.proc() && epoch===this.epoch && writeEpoch===(server?.indexWriteEpoch||0) && !this.reason();
  }
}
module.exports={IndexGuard,BUSY,UNKNOWN};
