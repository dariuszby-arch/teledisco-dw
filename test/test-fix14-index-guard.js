'use strict';
const assert=require('node:assert/strict');
const http=require('node:http');
const {IndexGuard}=require('../src/index-guard');
const {RcloneControl}=require('../src/rclone-control');
const {Engine}=require('../src/engine');
const {IndexStore}=require('../src/index-store');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'td-fix14-'));
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
(async()=>{
 const control=new RcloneControl();
 let q={uploadsQueued:0,uploadsInProgress:0};
 const rc=http.createServer((req,res)=>{
   assert.equal(req.url,'/vfs/stats');
   assert.equal(req.headers.authorization,'Basic '+Buffer.from('teledisco:'+control.password).toString('base64'));
   res.end(JSON.stringify({diskCache:q,inUse:20})); // open read handles are NOT writes
 });
 await new Promise(r=>rc.listen(0,'127.0.0.1',r));
 control.observe('NOTICE: Serving remote control on http://127.0.0.1:'+rc.address().port+'/\n');
 const e=Object.create(Engine.prototype);
 e.dataDir=dir;e.config={};e.user={id:'1'};e.saveConfig=()=>{};e.log=()=>{};e._emit=()=>{};e._localIndexBackup=()=>{};e._scheduleBackup=()=>{};e._gravarBase=()=>{};
 e.index=new IndexStore(path.join(dir,'index.json'));
 e.server={active:new Map(),uploadPaths:new Set(),indexWriteOps:0,indexWriteEpoch:0};
 e.mounter={proc:{},control};
 let lookups=0,backups=0,merges=0;
 e.tg={peer:{},findLatestIndex:async()=>{lookups++;return null;},backupIndex:async()=>{backups++;return 1;}};
 e._aplicarRemoto=()=>{merges++;};
 const guard=e.indexGuard=new IndexGuard(e);
 try{
  await guard.refresh();assert.equal(guard.reason(),'');
  e.server.active.set('preview',{type:'baixando'});assert.equal(guard.reason(),'','downloads and previews are safe');
  q.uploadsQueued=2;await guard.refresh();assert(guard.reason());
  assert.equal(await e.buscarMudancas(),false);
  await assert.rejects(e.buscarMudancas({manual:true}),/Poczekaj/);
  await assert.rejects(e.verificarIndice(),/Poczekaj/);
  await assert.rejects(e.sincronizar({manual:true}),/Poczekaj/);
  await assert.rejects(e.backupNow({manual:true}),/Poczekaj/);
  assert.equal(await e.backupNow(),false);assert(e._backupDirty);assert.equal(lookups,0);assert.equal(backups,0);
  q.uploadsQueued=0;q.uploadsInProgress=1;await guard.refresh();assert(guard.reason());
  q.uploadsInProgress=0;await guard.refresh();assert.equal(guard.reason(),'');
  e.server.uploadPaths.add('/put');assert(guard.reason());e.server.uploadPaths.clear();
  e.server.indexWriteOps=1;assert(guard.reason());e.server.indexWriteOps=0;
  e.server.active.set('upload',{type:'enviando'});assert(guard.reason());e.server.active.delete('upload');
  // A mutation that begins and ends while Telegram is answering invalidates the snapshot.
  const gate=deferred(),started=deferred();
  e.tg.findLatestIndex=async()=>{started.resolve();return await gate.promise;};
  const reading=e.buscarMudancas();await started.promise;e.server.indexWriteEpoch+=2;
  gate.resolve({msgId:2,data:{nodes:[]}});assert.equal(await reading,false);assert.equal(merges,0);
  e.tg.findLatestIndex=async()=>null;
  assert.equal(await e.backupNow({manual:true}),true);assert.equal(backups,1);
  // A remount discards the old process state, old detached caches don't block.
  q.uploadsQueued=3;await guard.refresh();const old=e.mounter.proc;e.mounter.proc=null;
  assert.equal(guard.reason(),'');e.mounter.proc={};assert(guard.reason());assert.notEqual(e.mounter.proc,old);
  q.uploadsQueued=0;await guard.refresh();assert.equal(guard.reason(),'');
  q={};await guard.refresh();assert.match(guard.reason(),/potwierdzić/);q={uploadsQueued:0,uploadsInProgress:0};await guard.refresh();assert.equal(guard.reason(),'');
  assert.equal(e._audit,null);assert.equal(e._sync,null);
  console.log('OK: only current index operations guarded; current queue, in-flight mutations, read-only previews, automatic deferral, remount recovery and unknown RC handled');
 }finally{await new Promise(r=>rc.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
