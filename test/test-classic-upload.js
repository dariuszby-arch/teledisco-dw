'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { classicUpload } = require('../src/classic-upload');
const { aplicarCTR } = require('../src/cifra');
const { DriveServer } = require('../src/webdav');
const { IndexStore } = require('../src/index-store');

const delay = ms => new Promise(r => setTimeout(r, ms));
async function until(fn) {
  for (let i=0; i<200; i++) { if (fn()) return; await delay(10); }
  throw new Error('timeout');
}
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw11-test-'));
  const tmpDir = path.join(root, 'staging');
  fs.mkdirSync(tmpDir);
  fs.writeFileSync(path.join(tmpDir, 'keep.txt'), 'unrelated');
  const empty = () => assert.deepStrictEqual(fs.readdirSync(tmpDir), ['keep.txt']);
  const payload = crypto.randomBytes(2 * 1024 * 1024 + 17);
  const key = crypto.randomBytes(32);
  let calls = 0, fail = false, remote, name, reference, lastPart;
  const storage = {
    async uploadFile(file, n, caption, progress, ref) {
      calls++; lastPart=file;
      remote = fs.readFileSync(file); name=n; reference=ref;
      if (fail) throw new Error('simulated network error');
      progress(0.5); progress(1);
      return {msgId:calls, size:remote.length};
    },
    deleteMessages: async () => {},
    novoEnvio() { throw new Error('old engine must not be used by WebDAV PUT'); }
  };
  const log = () => {};
  const ref = {type:'channel', id:'42', hash:'7'};
  const index = new IndexStore(path.join(root, 'index.json'));
  let server;
  try {
    let progress = 0;
    const upload = await classicUpload({storage, tmpDir, name:'cipher.tdc', size:payload.length, ref, key, log, onProgress:n=>progress=n});
    await upload.escrever(payload.subarray(0, 123));
    await upload.escrever(payload.subarray(123));
    assert.equal(calls,0,'no Telegram operation before local staging completes');
    const result = await upload.concluir('cipher');
    assert.equal(progress,payload.length);
    assert.deepStrictEqual(reference,ref);
    assert.equal(result.size,payload.length);
    assert.ok(!remote.equals(payload));
    assert.ok(aplicarCTR(key,result.cx,0,remote).equals(payload));
    assert(!fs.existsSync(lastPart)); empty();
    const short = await classicUpload({storage,tmpDir,name:'short',size:2,log,onProgress:()=>{}});
    await short.escrever(Buffer.from('1'));
    await assert.rejects(short.concluir(''),/Niepełne/);
    assert.equal(calls,1); empty();
    const cancelled = await classicUpload({storage,tmpDir,name:'cancelled',size:null,log,onProgress:()=>{}});
    await cancelled.escrever(payload);
    await cancelled.cancelar();
    assert.equal(calls,1); empty();
    server = new DriveServer({index,storage,tmpDir,log,ganchos:{canalPara:()=>ref}});
    const port = await server.listen();
    const url = 'http://127.0.0.1:'+port;
    let res = await fetch(url+'/data.bin',{method:'PUT',body:payload});
    assert.equal(res.status,201);
    assert.equal(name,'data.bin');
    assert.ok(remote.equals(payload));
    const previous = index.get('/data.bin');
    assert.equal(previous.size,payload.length);
    assert.deepStrictEqual(previous.parts[0].chat,ref);
    empty();
    fail=true;
    res=await fetch(url+'/data.bin',{method:'PUT',body:Buffer.from('replacement')});
    assert.equal(res.status,500);
    assert.deepStrictEqual(index.get('/data.bin'),previous,'failed overwrite must preserve current file');
    empty();
    fail=false;
    const before=calls;
    // Simulate interrupted WebDAV upload while staging the body.
    const req=http.request(url+'/abort.bin',{method:'PUT',headers:{'Content-Length':payload.length*2}});
    req.on('error',()=>{});
    req.write(payload);
    await until(()=>fs.readdirSync(tmpDir).some(x=>x.startsWith('part-')));
    req.destroy();
    await until(()=>fs.readdirSync(tmpDir).length===1 && server.active.size===0);
    assert.equal(calls,before);
    assert(!index.get('/abort.bin'));
    empty();
    res=await fetch(url+'/empty.bin',{method:'PUT',body:Buffer.alloc(0)});
    assert.equal(res.status,201);
    assert.equal(index.get('/empty.bin').size,0);
    assert.equal(calls,before);
    empty();
    assert.equal(fs.readFileSync(path.join(tmpDir,'keep.txt'),'utf8'),'unrelated');
    console.log('OK: FIX11 staging, CTR, size check, cancellation, failure, overwrite safety, zero-byte files, cleanup');
  } finally {
    if(server) await server.close();
    index.saveNow();
    fs.rmSync(root,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
