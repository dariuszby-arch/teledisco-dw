'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {IndexStore}=require('../src/index-store');
const {DriveServer}=require('../src/webdav');
const {Pastas}=require('../src/pastas');
const dw=require('../src/dw6');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'td-fix12-'));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
(async()=>{
 const index=new IndexStore(path.join(dir,'index.json'));
 const boxes=new Map(), channels=new Map();
 let deleted=0, seq=0, blockedResolve, startedResolve;
 const started=new Promise(r=>startedResolve=r);
 const blocked=new Promise(r=>blockedResolve=r);
 const tg={async criarCanal(title){await delay(2);const ref={type:'channel',id:String(++seq),hash:'x'};channels.set(title,ref);boxes.set(ref.id,[]);return ref;},
 async uploadFile(file,name,caption,progress,ref){
   const b=Buffer.from(fs.readFileSync(file));
   if(name==='blocked.dat'){startedResolve();await blocked;}
   await delay(b[0]%5);
   const box=boxes.get(ref.id);box.push(b);return {msgId:box.length,size:b.length};
 },
 async *readRange(part,start,end){yield boxes.get(part.chat.id)[part.msgId-1].subarray(start,end+1);},
 async deleteMessages(){deleted++;}};
 const pa=new Pastas({index,tg,log:()=>{}});
 pa._agendar=()=>{};
 const srv=new DriveServer({index,storage:tg,preserveMessages:true,tmpDir:dir,ganchos:{canalPara:p=>pa.canalPara(p)}});
 const url='http://127.0.0.1:'+await srv.listen();
 const req=(method,p,body,headers)=>fetch(url+p,{method,body,headers});
 try{
   for(let d=0;d<6;d++){assert.equal((await req('MKCOL','/D'+d)).status,201);assert.equal((await req('MKCOL','/D'+d+'/sub')).status,201);}
   const expected=new Map();
   for(let i=0;i<20;i++)for(let d=0;d<6;d++){
     const p='/D'+d+'/sub/f'+i+'.dat';expected.set(p,Buffer.from('data '+i+' '+d+' '+crypto.randomBytes(32).toString('hex')));
   }
   await Promise.all([...expected].map(async([p,b])=>assert.equal((await req('PUT',p,b)).status,201,p)));
   assert.equal(channels.size,6);
   const reopened=new IndexStore(index.file);assert(reopened.load());assert.equal(reopened.stats().files,120);
   for(const [p,b] of expected){assert.equal(hash(Buffer.from(await (await req('GET',p)).arrayBuffer())),hash(b));assert.equal(reopened.get(p).parts[0].chat.id,channels.get(p.split('/')[1]).id);}
   const pending=req('PUT','/D0/blocked.dat',Buffer.from('blocked'));
   await started;
   assert.equal((await req('PUT','/D0/blocked.dat',Buffer.from('conflict'))).status,409);
   assert.equal((await req('MOVE','/D0',undefined,{Destination:'/Moved'})).status,409);
   assert.equal((await req('DELETE','/D0')).status,409);
   blockedResolve();assert.equal((await pending).status,201);
   assert.equal((await req('DELETE','/D0/blocked.dat')).status,204);assert.equal(deleted,0);
   console.log('OK: 120 równoległych uploadów, 6 kanałów, 120 SHA256, zapis indeksu, konflikty PUT/MOVE/DELETE i ochrona wiadomości');
 }finally{blockedResolve();srv.server.closeAllConnections();await srv.close();index.saveNow();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
