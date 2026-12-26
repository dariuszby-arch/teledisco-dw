'use strict';
// Exercise the authenticated, read-only queue query with the real bundled rclone.
// No Telegram, WinFsp or FUSE required. Local temporary backend only.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {RcloneControl}=require('../src/rclone-control');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'td-fix14-rclone-'));
 const data=path.join(dir,'data');fs.mkdirSync(data);
 const conf=path.join(dir,'empty.conf');fs.writeFileSync(conf,'');
 const exe=process.env.DW_TEST_RCLONE || path.join(__dirname,'..','vendor',process.platform==='win32'?'rclone.exe':'rclone');
 const control=new RcloneControl();
 let port=0,logs='',exited=false;
 const p=spawn(exe,['serve','webdav',data,'--addr=127.0.0.1:0','--config='+conf,
  '--vfs-cache-mode=full','--vfs-write-back=5s','--cache-dir='+path.join(dir,'cache'),'--log-level=NOTICE',...control.args()],
  {env:control.env(),windowsHide:true,stdio:['ignore','pipe','pipe']});
 const onData=d=>{control.observe(d);logs=(logs+d.toString()).slice(-8192);const m=/WebDav Server started on \[?http:\/\/127\.0\.0\.1:(\d+)\//i.exec(logs);if(m)port=Number(m[1]);};
 p.stdout.on('data',onData);p.stderr.on('data',onData);p.on('exit',()=>exited=true);
 let spawnError;p.on('error',e=>{spawnError=e;exited=true;});
 try {
  for(let i=0;i<100&&(!port||!control.port)&&!exited;i++)await pause(100);
  if(spawnError)throw spawnError;
  assert(port&&control.port&&!exited,logs);
  assert.equal(await control.pendingWrites(),false);
  const unauthorized=await fetch('http://127.0.0.1:'+control.port+'/vfs/stats',{method:'POST',body:'{}'});
  assert.equal(unauthorized.status,401);
  const put=await fetch('http://127.0.0.1:'+port+'/queue.bin',{method:'PUT',body:Buffer.from('FIX14 test')});
  assert([200,201,204].includes(put.status),'PUT '+put.status);
  assert.equal(await control.pendingWrites(),true,'queued write must be seen before backend write-back');
  let done=false;
  for(let i=0;i<100;i++){if(!await control.pendingWrites()){done=true;break;}await pause(200);}
  assert(done,'queue must clear without restarting rclone');
  assert.equal(fs.readFileSync(path.join(data,'queue.bin'),'utf8'),'FIX14 test');
  console.log('OK: real rclone authenticated queue: idle -> queued -> idle; data preserved');
 }finally{
  if(!exited){p.kill();for(let i=0;i<50&&!exited;i++)await pause(100);}
  fs.rmSync(dir,{recursive:true,force:true});
 }
})().catch(err=>{console.error(err);process.exitCode=1;});
