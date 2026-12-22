'use strict';
// Exercise permanent deletion guard with a fake Telegram session; no real messages or keys.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Engine}=require('../src/engine');
const {IndexStore}=require('../src/index-store');
const {DriveServer}=require('../src/webdav');
const dw=require('../src/dw6');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'td-engine-dw6-'));
const ref={type:'channel',id:'123',hash:'456'};
(async()=>{
  const e=Object.create(Engine.prototype);
  e.dataDir=dir;e.user={id:'1'};e.config={};e.saveConfig=()=>{};e.log=()=>{};e._emit=()=>{};e.recordOperation=()=>{};e._gravarBase=()=>{};
  e.index=new IndexStore(path.join(dir,'indice.json'));
  let latest=null, fail=false, present=true, count=0;
  e.tg={
    findLatestIndex:async id=>latest ? {msgId:latest,igual:id===latest} : null,
    verifyIndexAccess:async r=>assert.equal(r.id,'123'),
    verifyIndexMessages:async (r,ids)=>new Map(ids.map(id=>[id,present])),
    backupIndex:async()=>{if(fail)throw Error('offline');latest=(latest||98)+1;return latest;},
    confirmIndexBackup:async (id,json)=>{assert.equal(id,latest);assert.equal(json.app,'xerife-teledisco');},
    deleteMessages:async ids=>{count+=ids.length;},
  };
  e.server=new DriveServer({index:e.index,storage:e.tg});
  e.index.mkdirp('/A');e.index.putFile('/A/file',{size:9,parts:[{msgId:3,size:9,chat:ref,dono:true}]});
  const id=e.index.trash('/A/file');
  e.mounter={mountPath:'/tmp/TeleDisco'};
  assert.throws(()=>e.restoreTrash(id),/Odmontuj dysk/);
  assert.equal(dw.summary(e.index.meta).length,1);
  e.mounter=null;
  // Unavailable source: preserve trash.
  present=false;await assert.rejects(e.restoreTrash(id),/niedostępne/);assert.equal(dw.summary(e.index.meta).length,1);present=true;
  // A failed remote index write must never delete anything and restores the trash record.
  fail=true;await assert.rejects(e.purgeTrash(id),/Nie udało się bezpiecznie/);assert.equal(count,0);assert.equal(dw.summary(e.index.meta).length,1);
  fail=false;
  await e.restoreTrash(id);assert.ok(e.index.get('/A/file'));
  e.index.copy('/A/file','/A/shared');
  const id2=e.index.trash('/A/file');
  const result=await e.purgeTrash(id2);
  assert.equal(result.deleted,0);assert.equal(count,0,'shared messages must never be deleted');
  const id3=e.index.trash('/A/shared');
  assert.equal((await e.purgeTrash(id3)).deleted,1);assert.equal(count,1);
  e.index.mkdirp('/A/nested');
  e.index.putFile('/A/nested/x',{size:9,parts:[{msgId:4,size:9,chat:ref,dono:true}]});
  e.index.putFile('/A/nested/y',{size:9,parts:[{msgId:5,size:9,chat:ref,dono:true}]});
  const x=e.index.trash('/A/nested/x'), y=e.index.trash('/A/nested/y'), folder=e.index.trash('/A/nested');
  await e.restoreTrashMany([x,folder]);
  assert(e.index.get('/A/nested/x'));
  const x2=e.index.trash('/A/nested/x');
  const r=await e.purgeTrashMany([x2,y]);
  assert.equal(r.elements,2);assert.equal(r.deleted,2);assert.equal(count,3);
  e.index.saveNow();
  console.log('OK: FIX6 weryfikacja kosza, błędy zapisu, potwierdzenie indeksu i ochrona wspólnych wiadomości');
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>{fs.rmSync(dir,{recursive:true,force:true});});
