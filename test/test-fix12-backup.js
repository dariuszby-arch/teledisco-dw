'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {IndexStore}=require('../src/index-store');
const {Engine}=require('../src/engine');
const dw=require('../src/dw6');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'td-fix12-backup-'));
(async()=>{
 const e=Object.create(Engine.prototype);
 e.dataDir=dir;e.index=new IndexStore(path.join(dir,'index.json'));e.config={};e.saveConfig=()=>{};e.log=()=>{};e._emit=()=>{};e._localIndexBackup=()=>{};e._carregarChave=()=>{};e.safeTransfers=true;
 let release,started;const gate=new Promise(r=>release=r), ready=new Promise(r=>started=r);
 let id=0, snapshots=[];
 e.tg={peer:{},findLatestIndex:async known=>id?{msgId:id,igual:id===known}:null,
 backupIndex:async json=>{snapshots.push(dw.clone(json));if(!id){started();await gate;}return ++id;},
 confirmIndexBackup:async()=>{}};
 e.index.onChange=()=>e._scheduleBackup();
 const put=(p,id)=>e.index.putFile(p,{size:1,parts:[{msgId:id,size:1}]});
 put('/first',1);
 const first=e.backupNow();await ready;put('/second',2);release();await first;
 assert(e._backupDirty);assert(e._backupTimer);assert.equal(snapshots[0].nodes.filter(n=>n.type==='file').length,1);
 await e.backupNow();assert(!e._backupDirty);assert.equal(snapshots[1].nodes.filter(n=>n.type==='file').length,2);
 const remote=dw.clone(snapshots[1]);remote.nodes=remote.nodes.filter(n=>n.path!=='/first');
 assert.throws(()=>e._aplicarRemoto({msgId:3,data:remote}),/konflikt indeksu/);
 assert(e.index.get('/first'));assert(e.index.get('/second'));
 assert.throws(()=>e._aplicarRemoto({msgId:1,data:remote}),/starszy indeks/);
 clearTimeout(e._backupTimer);e.index.saveNow();
 console.log('OK: kolejny zapis po zmianie w trakcie uploadu, ochrona lokalnych plików i odrzucenie starego indeksu');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
