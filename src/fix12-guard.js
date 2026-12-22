'use strict';
// Guard snapshot-scoped background operations, not the upload data path.
function backgroundGuard(engine, {allowStopping=false, quietMs=15000, now=Date.now}={}) {
  const server=engine.server, tg=engine.tg, epoch=server?.writeEpoch || 0;
  const mounted=()=>!!(engine.mounter?.letter || engine.mounter?.mountPath || engine.mounter?.proc);
  return ()=> (allowStopping || !engine._parando) && engine.tg===tg && engine.server===server &&
    (!server || (!server.writeOps && (server.writeEpoch || 0)===epoch &&
      ![...server.active.values()].some(t=>t.type==='enviando') &&
      (!mounted() || now()-(server.lastWriteAt || 0)>=quietMs)));
}
module.exports={backgroundGuard};
