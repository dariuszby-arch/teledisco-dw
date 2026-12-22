'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {DriveServer}=require('../src/webdav');
const {IndexStore}=require('../src/index-store');
const {RcloneControl}=require('../src/rclone-control');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'td-fix8-'));
 const index=new IndexStore(path.join(dir,'index.json'));
 index.mkdirp('/folder');
 index.putFile('/folder/app.exe',{size:64,parts:[{msgId:1,size:64}]});
 let mode='ok', resolveBlocked;
 const storage={async *readRange(part,s,e){
   if(mode==='blocked')await new Promise(r=>resolveBlocked=r);
   if(mode==='missing')throw Object.assign(new Error('missing'),{code:'ENOENT'});
   if(mode==='short')return;
   if(mode==='partial'){yield Buffer.alloc(1,7);return;}
   yield Buffer.alloc(e-s+1,7);
 }};
 const logs=[];
 const server=new DriveServer({index,storage,log:(...a)=>logs.push(a.join(' '))});
 server.readIdleMs=60;
 let rcServer;
 try {
   const port=await server.listen();
   const url='http://127.0.0.1:'+port+'/folder/app.exe';
   const id=index.trash('/folder/app.exe');
   assert.equal((await fetch(url)).status,404);
   index.restoreTrash(id);
   const get=()=>fetch(url,{headers:{Range:'bytes=0-63'}});
   let r=await get();assert.equal(r.status,206);assert.deepEqual(Buffer.from(await r.arrayBuffer()),Buffer.alloc(64,7));
   mode='blocked';r=await get();assert.equal(r.status,504);assert.match(await r.text(),/Brak danych/);
   assert.equal(server.active.size,0);
   resolveBlocked();
   mode='missing';r=await get();assert.equal(r.status,404);
   mode='short';r=await get();assert.equal(r.status,502);
   mode='partial'; await assert.rejects(async()=>{let x=await get();await x.arrayBuffer();});
   mode='ok';r=await get();assert.equal((await r.arrayBuffer()).byteLength,64);
   assert(logs.some(l=>l.includes('/folder/app.exe')&&l.includes('Brak danych')));
   const rc=new RcloneControl();
   rcServer=http.createServer((req,res)=>{
     assert.equal(req.url,'/vfs/forget');assert.equal(req.method,'POST');
     assert.equal(req.headers.authorization,'Basic '+Buffer.from('teledisco:'+rc.password).toString('base64'));
     res.end('{}');
   });
   await new Promise(resolve=>rcServer.listen(0,'127.0.0.1',resolve));
   rc.observe('NOTICE: Serving remote control on http://127.0.');rc.observe('0.1:'+rcServer.address().port+'/\n');
   await rc.forget();
   console.log('OK: restored file read, stalled/short/missing response, cache-control authentication');
 }finally{
   if(rcServer){rcServer.closeAllConnections();await new Promise(r=>rcServer.close(r));}
   server.server?.closeAllConnections();await server.close();
   index.saveNow();fs.rmSync(dir,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
