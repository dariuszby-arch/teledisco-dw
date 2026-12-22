'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {OperationGuard,pendingWrites}=require('../src/operation-guard');
const {IndexStore}=require('../src/index-store');
const {DriveServer}=require('../src/webdav');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'td-fix13-'));
(async()=>{
 const index=new IndexStore(path.join(root,'index.json'));
 const engine={mounter:{letter:'T',cacheDir:root},_emit(){}};
 const guard=new OperationGuard(engine);
 const srv=engine.server=new DriveServer({index,storage:{},mutationBlocked:()=>!!guard.lock});
 const url='http://127.0.0.1:'+await srv.listen();
 try{
  const cache=path.join(root,'vfsMeta','remote');fs.mkdirSync(cache,{recursive:true});
  const meta=path.join(cache,'file');fs.writeFileSync(meta,JSON.stringify({Dirty:true}));
  await guard.refresh();assert(guard.status().busy);assert(await pendingWrites(root));
  await assert.rejects(guard.run('audit',()=>assert.fail('cache dirty')),/Poczekaj/);
  fs.writeFileSync(meta,JSON.stringify({Dirty:false}));await guard.refresh();assert(!guard.status().busy);
  srv.active.set('u',{type:'enviando'});assert(guard.status().busy);
  await assert.rejects(guard.run('config',()=>assert.fail('active upload')),/Poczekaj/);srv.active.clear();
  srv.mutations=1;await assert.rejects(guard.run('restore',()=>assert.fail('active mutation')),/Poczekaj/);srv.mutations=0;
  engine._backingUp=true;await assert.rejects(guard.run('audit',()=>assert.fail('index backup')),/Poczekaj/);engine._backingUp=false;
  let ready,release;const started=new Promise(r=>ready=r),hold=new Promise(r=>release=r);
  const op=guard.run('sync',async()=>{ready();await hold;});await started;
  assert(guard.status().busy);await assert.rejects(guard.run('config',()=>assert.fail('concurrent command')),/Poczekaj/);
  for(const method of ['PUT','DELETE','MKCOL','MOVE','COPY','PROPPATCH','LOCK','UNLOCK']){
   const response=await fetch(url+'/blocked',{method});assert.equal(response.status,503,method);
  }
  assert.equal((await fetch(url+'/',{method:'GET'})).status,200);
  release();await op;assert(!guard.status().busy);
  assert.equal((await fetch(url+'/folder',{method:'MKCOL'})).status,201);
  assert.equal(srv.mutations,0);assert(index.get('/folder'));
  await assert.rejects(guard.run('failed',()=>{throw Error('test');}),/test/);assert(!guard.status().busy);
  fs.writeFileSync(meta,'invalid');assert(await pendingWrites(root));
  console.log('OK: cache Dirty, active transfer, WebDAV mutation, index backup, exclusive operation, 8 blocked methods, read-only access, release on success/error');
 }finally{srv.server.closeAllConnections();await srv.close();index.saveNow();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(root,{recursive:true,force:true}));
