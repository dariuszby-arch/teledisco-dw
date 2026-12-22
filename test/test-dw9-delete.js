'use strict';
// FIX9: permanent deletion without creating new trash; legacy records remain recoverable.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {IndexStore}=require('../src/index-store');
const {DriveServer}=require('../src/webdav');
const dw=require('../src/dw6');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'td-fix9-'));
 const file=path.join(dir,'index.json');
 const index=new IndexStore(file);index.mkdirp('/data');
 const ref={type:'channel',id:'123',hash:'456'};
 const owned=(id)=>({msgId:id,size:10,chat:ref,dono:true});
 const add=(name,part)=>index.putFile('/data/'+name,{size:10,parts:[part]});
 add('old',owned(1));
 index.copy('/data/old','/data/old-copy');
 const legacy=index.trash('/data/old');
 add('new',owned(2));
 add('imported',{msgId:3,size:10,chat:{type:'channel',id:'999'},dono:false});
 add('saved',{msgId:4,size:10,chat:{type:'self'},dono:true});
 add('shared',owned(5));
 index.copy('/data/shared','/data/shared-copy');
 index.mkdirp('/data/subfolder');index.putFile('/data/subfolder/inside',{size:10,parts:[owned(6)]});
 add('detached',owned(7));
 let expectedPath,deleted=[],history=[];
 const storage={async deleteMessages(ids,chat){
   assert.equal(chat.id,'123');
   assert(!JSON.parse(fs.readFileSync(file,'utf8')).nodes.some(n=>n.path===expectedPath),'persist local index before physical deletion');
   deleted.push(...ids);
 }};
 // Even an obsolete kosz flag cannot create new trash in this version.
 const server=new DriveServer({index,storage,ganchos:{kosz:true,antesDeApagar:p=>p==='/data/detached'},onOperation:(...a)=>history.push(a)});
 try{
   const url='http://127.0.0.1:'+await server.listen();
   const del=async name=>{
     expectedPath='/data/'+name;
     const r=await fetch(url+expectedPath,{method:'DELETE'});assert.equal(r.status,204);
     assert(!index.get(expectedPath));assert.equal(dw.summary(index.meta).length,1);assert.equal(dw.summary(index.meta)[0].id,legacy);
   };
   await del('new');assert.deepEqual(deleted,[2]);
   await del('old-copy');assert.deepEqual(deleted,[2],'legacy trash protects referenced message');
   await del('imported');await del('saved');assert.deepEqual(deleted,[2],'foreign and saved messages remain');
   await del('shared');assert.deepEqual(deleted,[2]);assert(index.get('/data/shared-copy'));
   await del('shared-copy');assert.deepEqual(deleted,[2,5]);
   await del('subfolder');assert.deepEqual(deleted,[2,5,6]);
   await del('detached');assert.deepEqual(deleted,[2,5,6],'detached channel is not deleted');
   assert(history.every(([action])=>action==='Usunięto'||action==='Odłączono folder kanału'));
   const reopened=new IndexStore(file);assert(reopened.load());assert.equal(dw.summary(reopened.meta).length,1);
   reopened.restoreTrash(legacy);assert(reopened.get('/data/old'));assert.equal(dw.summary(reopened.meta).length,0);
   console.log('OK: FIX9 permanent deletion, no new trash, local persistence, shared/imported/legacy protection, legacy recovery');
 }finally{
   server.server?.closeAllConnections();await server.close();index.saveNow();fs.rmSync(dir,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
