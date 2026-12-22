'use strict';
// Run with Electron, not Node. No account, data or Telegram connection is used.
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const path=require('node:path');
app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:1040,height:660,useContentSize:true,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false}});
 try{
  await win.loadFile(path.join(__dirname,'..','renderer','index.html'));
  const r=await win.webContents.executeJavaScript(`(()=>{
    const $=id=>document.getElementById(id);
    $('telaUnidade').classList.remove('oculto');
    $('disco').classList.add('montado');
    $('btMontar').classList.add('oculto');$('btAbrir').classList.remove('oculto');$('btDesmontar').classList.remove('oculto');
    $('discoTitulo').textContent='TeleDisco DW (T:)';
    $('discoSub').textContent='Zamontowany — otwórz w Eksploratorze plików jak zwykły dysk';
    $('discoUso').textContent='6,3 GB w indeksie · nie jest to zajętość serwera Telegrama';
    $('nUso').textContent='6,3 GB';$('nArq').textContent='73';$('nPastas').textContent='9';$('nModo').textContent='Pełny';
    $('transferSummary').textContent='Wysyłanie: 0 B/s • Odczyt: 0 B/s (średnia aktywnych transferów)';
    const main=document.querySelector('main'),toolbar=document.querySelector('.index-audit-toolbar'),status=$('indexAuditStatus');
    const measure=()=>({mainHeight:main.clientHeight,scrollHeight:main.scrollHeight,toolbarHeight:toolbar.getBoundingClientRect().height,statusHeight:status.getBoundingClientRect().height});
    const idle=measure();
    status.textContent='Sprawdzono: 12345 · usunięto: 230 · pominięto: 9876';
    status.classList.remove('oculto');
    const active=measure();
    return {idle,active};
  })()`);
  assert.equal(r.idle.statusHeight,0,'idle audit description must not occupy space');
  assert(r.idle.toolbarHeight<=42,'audit toolbar should be compact');
  assert.equal(r.idle.toolbarHeight,r.active.toolbarHeight,'status must not create another row');
  assert(r.idle.scrollHeight<=r.idle.mainHeight+1,'idle dashboard should fit default window');
  assert(r.active.scrollHeight<=r.active.mainHeight+1,'audit result should not add scrolling');
  console.log('OK dashboard FIX10:',JSON.stringify(r));
  win.destroy();app.exit(0);
 }catch(e){console.error(e);win.destroy();app.exit(1);}
}).catch(e=>{console.error(e);app.exit(1);});
