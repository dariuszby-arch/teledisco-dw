'use strict';
const http = require('node:http');
const {randomBytes} = require('node:crypto');

class RcloneControl {
  constructor() {
    this.password=randomBytes(32).toString('hex');
    this.port=0;
    this.tail='';
  }
  args() { return ['--rc','--rc-addr=127.0.0.1:0']; }
  env() { return {...process.env,RCLONE_RC_USER:'teledisco',RCLONE_RC_PASS:this.password,RCLONE_RC_NO_AUTH:'false'}; }
  observe(data) {
    this.tail=(this.tail+data.toString()).slice(-8192);
    const m=/Serving remote control on \[?http:\/\/127\.0\.0\.1:(\d+)\//.exec(this.tail);
    if(m && Number(m[1])>0 && Number(m[1])<=65535)this.port=Number(m[1]);
  }
  async pendingWrites() {
    if(!this.port) throw new Error('Brak lokalnego portu sterowania rclone.');
    const stats=await new Promise((resolve,reject)=>{
      const req=http.request({hostname:'127.0.0.1',port:this.port,path:'/vfs/stats',method:'POST',
        auth:'teledisco:'+this.password,headers:{'Content-Type':'application/json','Content-Length':2}},res=>{
        let body='';res.setEncoding('utf8');
        res.on('data',chunk=>{body+=chunk;if(body.length>1024*1024)req.destroy(new Error('Za duża odpowiedź rclone'));});
        res.on('end',()=>{try{if(res.statusCode!==200)throw new Error('rclone HTTP '+res.statusCode);resolve(JSON.parse(body));}catch(e){reject(e);}});
        res.on('error',reject);
      });
      const timeout=setTimeout(()=>req.destroy(new Error('Przekroczono czas odczytu kolejki rclone.')),2500);
      req.on('close',()=>clearTimeout(timeout));req.on('error',reject);req.end('{}');
    });
    const q=stats.diskCache;
    if(!q || !Number.isSafeInteger(q.uploadsQueued) || q.uploadsQueued<0 || !Number.isSafeInteger(q.uploadsInProgress) || q.uploadsInProgress<0)
      throw new Error('Brak danych kolejki rclone.');
    return q.uploadsQueued>0 || q.uploadsInProgress>0;
  }
  async forget() {
    if(!this.port) throw new Error('Brak lokalnego portu sterowania rclone.');
    await new Promise((resolve,reject)=>{
      const req=http.request({hostname:'127.0.0.1',port:this.port,path:'/vfs/forget',method:'POST',
        auth:'teledisco:'+this.password,headers:{'Content-Type':'application/json','Content-Length':2}},res=>{
        res.resume();
        res.on('end',()=>res.statusCode===200?resolve():reject(new Error('rclone HTTP '+res.statusCode)));
        res.on('error',reject);
      });
      const timeout=setTimeout(()=>req.destroy(new Error('Przekroczono czas odświeżania katalogów rclone.')),5000);
      req.on('close',()=>clearTimeout(timeout));
      req.on('error',reject);
      req.end('{}');
    });
  }
}
module.exports={RcloneControl};
