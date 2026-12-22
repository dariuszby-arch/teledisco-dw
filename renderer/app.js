// Interface do Xerife TeleDisco (sem Node: só window.api via preload)
const $ = (id) => document.getElementById(id);
const api = window.api;
let estado = null;
let telaAtual = 'unidade';
let aba = 'qr';
let qrPedido = false;
const guardedIds=['btVerificarIndice','btSincronizar','btBuscar','btBackup','btSalvarConv','btSalvarAgenda','btDesmontar','btSalvarOpc','btPastaCache','btPastaPadrao','btLimparPrevias','btCifraLigar','btCifraDesbloq','btCifraTrocar','optCifrar','btSair','btWinfsp','btMontar','trashRestore','btMarcarMeus','btDesmarcar'];
const uiPending=new Set();
function applyOperationGuard(){
  const busy=!!estado?.operationGuard?.busy;
  for(const id of guardedIds){
    const el=$(id);if(!el)continue;
    if(!el.dataset.idleTitle)el.dataset.idleTitle=el.title||' ';
    const intrinsic=(id==='trashRestore'&&(trashBusy||!trashSelected.size||!!estado?.mounted))||
      ((id==='btVerificarIndice'||id==='btSincronizar')&&(estado?.sync?.rodando||estado?.indexAudit?.running));
    el.disabled=!!(busy||intrinsic||uiPending.has(el));el.title=busy?'Poczekaj na zakończenie transferów i zapisu indeksu.':el.dataset.idleTitle.trim();
  }
  for(const el of document.querySelectorAll('#telaOpcoes input,#telaOpcoes select,#listaConv input,#optSyncAuto,#syncModo,#syncIntervalo,#syncHorario'))el.disabled=busy;
  for(const el of document.querySelectorAll('[data-guarded-folder]'))el.disabled=busy||uiPending.has(el);
  const el=$('operationGuardStatus');if(el){el.hidden=!busy;el.textContent=busy?'Operacje zmieniające strukturę są zablokowane do zakończenia transferów lub zapisu indeksu.':'';}
}


const fmt = (b) => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.max(0, Math.min(Math.floor(Math.log(b) / Math.log(1024)), u.length - 1));
  return (b / 1024 ** i).toFixed(i ? 1 : 0).replace('.', ',') + ' ' + u[i];
};

function toast(msg, erro) {
  const t = $('toast');
  t.textContent = msg; t.className = 'toast' + (erro ? ' erro' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('oculto'), erro ? 7000 : 3500);
}

async function chamar(botao, fn, ...args) {
  if (botao) {botao.disabled = true;uiPending.add(botao);}
  const erroEl = botao && botao.closest('.cartao') ? botao.closest('.cartao').querySelector('.erro-inline') : null;
  if (erroEl) erroEl.classList.add('oculto');
  try {
    const r = await api[fn](...args);
    if (!r.ok) { toast(r.error, true); if (erroEl) { erroEl.textContent = r.error; erroEl.classList.remove('oculto'); } return null; }
    return r.data === undefined ? true : r.data;
  } finally { if (botao) {uiPending.delete(botao);botao.disabled=false;} applyOperationGuard(); }
}

function mostrar(id) {
  for (const s of document.querySelectorAll('.tela')) s.classList.toggle('oculto', s.id !== id);
}

function render(s) {
  estado = s;
  const logado = s.status === 'conectado' || s.status === 'montado';
  document.querySelector('nav').classList.toggle('oculto', !logado);
  $('usuario').innerHTML = s.user ? `Zalogowano jako<br><b></b>` : '';
  if (s.user) $('usuario').querySelector('b').textContent = s.user.name || s.user.phone;

  $('semChave').classList.toggle('oculto', !!s.hasApi);
  if (!logado) {
    mostrar('telaLogin');
    const reconectando = s.status === 'reconectando';
    $('passoReconectando').classList.toggle('oculto', !reconectando);
    $('dicaReconectando').textContent = s.semRede ? 'Brak internetu lub Telegram nie odpowiada. Ponawianie próby... (sesja pozostaje zapisana)' : 'Używanie zapisanej sesji. Nie trzeba ponownie skanować kodu.';
    const inicio = s.status === 'desconectado' || s.status === 'aguardando-qr';
    $('abas').classList.toggle('oculto', !inicio);
    $('passoQr').classList.toggle('oculto', !(inicio && aba === 'qr'));
    $('passoTel').classList.toggle('oculto', !(inicio && aba === 'tel'));
    $('passoCod').classList.toggle('oculto', s.status !== 'aguardando-codigo');
    $('passoSenha').classList.toggle('oculto', s.status !== 'aguardando-senha');
    document.querySelectorAll('.aba').forEach((x) => x.classList.toggle('ativo', x.dataset.aba === aba));
    if (s.qr) { $('qrImg').src = s.qr.dataUrl; $('qrCarregando').classList.add('oculto'); }
    else { $('qrImg').removeAttribute('src'); $('qrCarregando').classList.remove('oculto'); }
    // QR Code começa sozinho, sem clicar em nada
    if (s.hasApi && aba === 'qr' && s.status === 'desconectado' && !qrPedido) { qrPedido = true; api.qrIniciar(); }
    if (s.status === 'aguardando-qr') qrPedido = true;
  } else {
    qrPedido = false;
    mostrar({ unidade: 'telaUnidade', sync: 'telaSync', opcoes: 'telaOpcoes', registro: 'telaRegistro', kosz: 'telaKosz' }[telaAtual]);
    renderSync(s.sync);
  }

  // painel da unidade
  const m = s.mounted;
  $('disco').classList.toggle('montado', !!m);
  $('discoTitulo').textContent = m ? `TeleDisco DW (${m.letter}:)` : 'TeleDisco DW';
  $('discoSub').textContent = m ? 'Zamontowany — otwórz w Eksploratorze plików jak zwykły dysk' : (logado ? 'Gotowy do zamontowania' : 'Rozłączony');
  $('discoUso').textContent = `${fmt(s.stats.bytes)} w indeksie · nie jest to zajętość serwera Telegrama`;
  $('btMontar').classList.toggle('oculto', !!m);
  $('btAbrir').classList.toggle('oculto', !m);
  $('btDesmontar').classList.toggle('oculto', !m);
  $('letra').disabled = !!m;
  const sel = $('letra');
  const letras = [...new Set([...(m ? [m.letter] : []), ...s.freeLetters])].sort();
  const atual = m ? m.letter : (sel.value || s.letter);
  if (sel.dataset.l !== letras.join()) {
    sel.innerHTML = letras.map((L) => `<option value="${L}">${L}:</option>`).join('');
    sel.dataset.l = letras.join();
  }
  sel.value = letras.includes(atual) ? atual : (letras.includes(s.letter) ? s.letter : letras[letras.length - 1] || '');
  $('nArq').textContent = s.stats.files.toLocaleString('pl-PL');
  $('nPastas').textContent = s.stats.dirs.toLocaleString('pl-PL');
  $('nUso').textContent = fmt(s.stats.bytes);
  const audit = s.indexAudit;
  $('btVerificarIndice').disabled = !!audit?.running || !!s.sync?.rodando;
  const auditStatus = $('indexAuditStatus');
  let auditText = '', auditDetail = '';
  if (audit?.running) auditText = `Sprawdzanie: ${audit.checked || 0} / ${audit.total || 0}…`;
  else if (audit?.error) { auditText = 'Błąd kontroli'; auditDetail = audit.error; }
  else if (audit?.result) {
    const r = audit.result;
    auditText = `Sprawdzono: ${r.checkedFiles} · usunięto: ${r.removedFiles} · pominięto: ${r.skippedFiles}`;
    auditDetail = `Sprawdzono pliki: ${r.checkedFiles}. Usunięto nieaktualne wpisy: ${r.removedFiles} (${fmt(r.removedBytes)}). Pominięto pliki z obcych rozmów lub niepewnymi odnośnikami: ${r.skippedFiles}.` + (r.backup ? ' Utworzono kopię indeksu.' : '');
  }
  auditStatus.textContent = auditText;
  auditStatus.title = auditDetail || auditText;
  auditStatus.classList.toggle('oculto', !auditText);

  $('nModo').textContent = m ? (m.mode === 'rclone' ? 'Pełny' : 'Natywny') : '—';
  $('avisoWinfsp').classList.toggle('oculto', s.winfsp);
  if (s.channel) $('nomeCanal').textContent = s.channel.title;
  const mi = s.miniaturas;
  $('infoMiniaturas').textContent = !mi || !mi.ligado ? 'Wyłączone.' : !s.mounted ? 'Uruchomi się po zamontowaniu dysku.'
    : mi.total ? `${mi.feitos.toLocaleString('pl-PL')} z ${mi.total.toLocaleString('pl-PL')} gotowych${mi.rodando ? ' — przygotowywanie...' : mi.feitos >= mi.total ? ' ✓' : ''}` : (mi.ativo ? 'Rozpoczynanie...' : '');
  $('infoPrevias').textContent = s.previas ? `W użyciu: ${fmt(s.previas.bytes)} z ${fmt(s.previas.limite)} (${s.previas.arquivos.toLocaleString('pl-PL')} podglądów)` : (s.cachePreviasMB === 0 ? 'Wyłączone: nic nie jest zapisywane na dysku.' : '');
  $('infoPastaCache').textContent = s.pastaCache || '';
  renderCifra(s.cifra);

  const speeds = s.activity.reduce((a,t)=>{ if(t.type==='enviando')a.up+=t.speed||0; else a.down+=t.speed||0; return a; },{up:0,down:0});
  $('transferSummary').textContent = 'Wysyłanie: '+fmt(speeds.up)+'/s • Odczyt: '+fmt(speeds.down)+'/s (średnia aktywnych transferów)';
  const at = $('atividade');
  if (!s.activity.length) at.innerHTML = '<p class="vazio">Brak aktywnych transferów.</p>';
  else {
    at.innerHTML = '';
    for (const a of s.activity) {
      const pct = a.total ? Math.min(100, (a.done / a.total) * 100) : 0;
      const el = document.createElement('div');
      el.className = 'item';
      el.innerHTML = `<span class="tipo"></span><span class="nome"></span><span></span><div class="barra"><i style="width:${pct.toFixed(1)}%"></i></div>`;
      el.children[0].textContent = ({ enviando: 'Wysyłanie', baixando: 'Pobieranie', recebendo: 'Pobieranie' })[a.type] || a.type;
      el.children[1].textContent = a.name;
      el.children[2].textContent = (a.total ? `${fmt(a.done)} / ${fmt(a.total)} (${Math.floor(pct)}%)` : fmt(a.done));
      const details=document.createElement('small'); details.className='transfer-details';
      details.textContent='Średnia: '+fmt(a.speed||0)+'/s'+(a.eta!=null?' • Pozostało ok. '+Math.floor(a.eta/60)+' min '+a.eta%60+' s':'');
      el.appendChild(details);
      at.appendChild(el);
    }
  }
  const legacy=s.trash||[];
  $('legacyRecoveryCard').classList.toggle('oculto',!logado||!legacy.length);
  if(telaAtual==='kosz')renderTrash(legacy);
  $('operationHistory').textContent = (s.history||[]).map(h=>new Date(h.at).toLocaleString('pl-PL')+' — '+h.action+': '+h.source+(h.destination?' → '+h.destination:'')+(h.bytes!=null?' ('+fmt(h.bytes)+')':'')).join('\n') || 'Brak zapisanych operacji.';
  const log = $('log');
  const fim = log.scrollTop + log.clientHeight >= log.scrollHeight - 10;
  log.textContent = s.log.join('\n');
  if (fim) log.scrollTop = log.scrollHeight;
  applyOperationGuard();
}

let trashRendered = '';
let trashItems=[], trashFolder='', trashPage=0, trashSort='at', trashDescending=true, trashBusy=false;
const trashSelected=new Set(), TRASH_PAGE_SIZE=150;
const pathName=p=>p.split('/').filter(Boolean).pop()||p;
const pathParent=p=>p.slice(0,p.lastIndexOf('/'))||'/';
const under=(p,root)=>!root||root==='/'||p===root||p.startsWith(root+'/');
function renderTrash(items) {
  const snapshot=JSON.stringify(items);
  if(snapshot===trashRendered){drawTrash();return;}
  trashRendered=snapshot;trashItems=items;
  const ids=new Set(items.map(x=>x.id));
  for(const id of trashSelected)if(!ids.has(id))trashSelected.delete(id);
  drawTrash();
}
function trashFiltered(){
  const q=$('trashSearch').value.toLocaleLowerCase('pl-PL').trim();
  return trashItems.filter(e=>under(e.path,trashFolder)&&(!q||e.path.toLocaleLowerCase('pl-PL').includes(q))).sort((a,b)=>{
    const x=trashSort==='name'?pathName(a.path):a[trashSort], y=trashSort==='name'?pathName(b.path):b[trashSort];
    const c=typeof x==='number'?x-y:String(x).localeCompare(String(y),'pl',{numeric:true});
    return (trashDescending?-c:c)||a.path.localeCompare(b.path,'pl',{numeric:true});
  });
}
function trashControls(filtered,page){
  const n=trashSelected.size;
  $('trashRestore').disabled=trashBusy||!n||!!estado?.mounted||!!estado?.operationGuard?.busy;
  $('trashSelectResults').disabled=trashBusy||!filtered.length;$('trashClearSelection').disabled=trashBusy||!n;
  const pg=$('trashSelectPage');pg.disabled=trashBusy||!page.length;pg.checked=!!page.length&&page.every(e=>trashSelected.has(e.id));pg.indeterminate=page.some(e=>trashSelected.has(e.id))&&!pg.checked;
  $('trashStats').textContent=trashItems.length.toLocaleString('pl-PL')+' zachowanych elementów • '+fmt(trashItems.reduce((sum,e)=>sum+e.bytes,0))+' • zaznaczono: '+n;
}
function drawTrash(){
  const folders=new Map();
  for(const e of trashItems){
    let p=e.type==='dir'?e.path:pathParent(e.path);
    while(p&&p!=='/'){folders.set(p,(folders.get(p)||0)+1);p=pathParent(p);}
  }
  if(trashFolder&&!folders.has(trashFolder))trashFolder='';
  const left=$('trashFolders');left.replaceChildren();
  const addFolder=(p,label,count,depth)=>{
    const b=document.createElement('button');b.type='button';b.className='trash-folder'+(trashFolder===p?' active':'');b.title=p||'Wszystkie elementy';
    b.style.paddingLeft=(8+Math.min(depth,8)*12)+'px';
    const name=document.createElement('span');name.textContent=label;const n=document.createElement('small');n.textContent=count;
    b.append(name,n);b.onclick=()=>{trashFolder=p;trashPage=0;drawTrash();};left.append(b);
  };
  addFolder('','Wszystkie elementy',trashItems.length,0);
  for(const p of [...folders.keys()].sort((a,b)=>a.localeCompare(b,'pl',{numeric:true})))addFolder(p,'▸ '+pathName(p),folders.get(p),p.split('/').filter(Boolean).length);
  $('trashLocation').textContent=trashFolder||'Wszystkie elementy';
  const filtered=trashFiltered(), pages=Math.max(1,Math.ceil(filtered.length/TRASH_PAGE_SIZE));
  trashPage=Math.min(trashPage,pages-1);
  const page=filtered.slice(trashPage*TRASH_PAGE_SIZE,(trashPage+1)*TRASH_PAGE_SIZE);
  $('trashPageInfo').textContent=filtered.length+' wyników • '+(trashPage+1)+' / '+pages;
  $('trashPrev').disabled=trashPage===0;$('trashNext').disabled=trashPage===pages-1;
  for(const b of document.querySelectorAll('[data-trash-sort]')){
    const name={name:'Nazwa',path:'Katalog',bytes:'Rozmiar',at:'Usunięto'}[b.dataset.trashSort];
    b.textContent=name+(b.dataset.trashSort===trashSort?(trashDescending?' ▼':' ▲'):'');
  }
  const body=$('trashList');body.replaceChildren();
  if(!page.length){const tr=document.createElement('tr');const td=document.createElement('td');td.colSpan=6;td.textContent=trashItems.length?'Brak wyników.':'Brak zachowanych elementów.';td.className='trash-empty';tr.append(td);body.append(tr);}
  for(const e of page){
    const tr=document.createElement('tr');tr.classList.toggle('selected',trashSelected.has(e.id));
    const cell=(value,cls)=>{const td=document.createElement('td');td.textContent=value;td.title=value;if(cls)td.className=cls;tr.append(td);return td;};
    const check=document.createElement('input');check.type='checkbox';check.checked=trashSelected.has(e.id);check.disabled=trashBusy;check.setAttribute('aria-label','Zaznacz '+e.path);
    check.onchange=()=>{if(check.checked)trashSelected.add(e.id);else trashSelected.delete(e.id);tr.classList.toggle('selected',check.checked);trashControls(filtered,page);};
    cell('','trash-check').append(check);
    const name=cell((e.type==='dir'?'▸ ':'')+pathName(e.path),'trash-name');
    if(e.type==='dir'){name.title='Dwuklik: pokaż zawartość folderu';name.classList.add('trash-open');tr.ondblclick=()=>showTrashContents(e);}
    cell(pathParent(e.path),'trash-path');cell(fmt(e.bytes),'trash-size');cell(new Date(e.at).toLocaleString('pl-PL'),'trash-date');cell(String(e.files),'trash-count');
    tr.onclick=event=>{if(trashBusy||event.target===check)return;check.checked=!check.checked;check.onchange();};
    body.append(tr);
  }
  trashControls(filtered,page);
}
async function showTrashContents(e){
  const content=await chamar(null,'trashContents',e.id);
  if(!content)return;
  $('trashDetailsTitle').textContent=e.path+' — zawartość';
  $('trashDetailsList').textContent=content.map(n=>(n.type==='dir'?'[Katalog] ':'')+n.path+(n.type==='file'?' · '+fmt(n.size):'')).join('\n');
  $('trashDetails').classList.remove('oculto');
}
$('trashCloseDetails').onclick=()=>$('trashDetails').classList.add('oculto');
$('trashSearch').oninput=()=>{trashPage=0;drawTrash();};
$('trashPrev').onclick=()=>{trashPage=Math.max(0,trashPage-1);drawTrash();};
$('trashNext').onclick=()=>{trashPage++;drawTrash();};
$('trashSelectPage').onchange=()=>{
 const page=trashFiltered().slice(trashPage*TRASH_PAGE_SIZE,(trashPage+1)*TRASH_PAGE_SIZE);
 for(const e of page)if($('trashSelectPage').checked)trashSelected.add(e.id);else trashSelected.delete(e.id);
 drawTrash();
};
$('trashSelectResults').onclick=()=>{for(const e of trashFiltered())trashSelected.add(e.id);drawTrash();};
$('trashClearSelection').onclick=()=>{trashSelected.clear();drawTrash();};
for(const b of document.querySelectorAll('[data-trash-sort]'))b.onclick=()=>{const key=b.dataset.trashSort;trashDescending=key===trashSort?!trashDescending:key==='at'||key==='bytes';trashSort=key;trashPage=0;drawTrash();};
$('btLegacyRecovery').onclick=()=>{
  if(!estado?.trash?.length)return;
  telaAtual='kosz';render(estado);
};
$('btRecoveryBack').onclick=()=>{
  telaAtual='opcoes';render(estado);
};
async function restoreLegacy(){
  if(trashBusy||!trashSelected.size||estado?.operationGuard?.busy)return;
  if(estado?.mounted){toast('Najpierw odmontuj dysk po zakończeniu transferów.',true);return;}
  const ids=[...trashSelected];
  trashBusy=true;drawTrash();$('trashStatus').textContent='Przywracanie danych…';
  try{
    const r=await api.restoreTrashMany(ids);
    if(!r.ok){$('trashStatus').textContent=r.error;toast(r.error,true);return;}
    const message='Przywrócono '+r.data.length+' elementów. Zamontuj dysk ponownie.';
    $('trashStatus').textContent=message;toast(message);for(const id of ids)trashSelected.delete(id);
    $('trashDetails').classList.add('oculto');
  }catch(e){$('trashStatus').textContent=e.message;toast(e.message,true);}
  finally{trashBusy=false;drawTrash();}
}
$('trashRestore').onclick=restoreLegacy;
$('btDuplicates').onclick=async()=>{const groups=await chamar($('btDuplicates'),'findDuplicates');if(groups){const format=g=>g.length?g.map((x,i)=>'Grupa '+(i+1)+':\n'+x.join('\n')).join('\n\n'):'Brak';$('duplicateResults').textContent='Identyczne odnośniki Telegrama:\n'+format(groups.confirmed)+'\n\nMożliwe duplikaty (tylko nazwa i rozmiar):\n'+format(groups.candidates);}};

// ---------- eventos ----------
document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', async () => {
  document.querySelectorAll('.nav').forEach((x) => x.classList.toggle('ativo', x === b));
  telaAtual = b.dataset.tela;
  if (telaAtual === 'opcoes') carregarOpcoes();
  if (telaAtual === 'sync' && !conversas) carregarConversas();
  if (estado) render(estado);
}));

function normalizaTelefone(p) {
  let s = String(p || '').trim();
  const temMais = s.startsWith('+') || s.startsWith('00');
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2);
  if (!temMais) { d = d.replace(/^0+/, ''); if (d.length === 10 || d.length === 11) d = '55' + d; }
  // Brasil: tira o 0 antes do DDD (+55 0 92 ...) e confere o formato
  if (d.startsWith('55')) {
    d = '55' + d.slice(2).replace(/^0+/, '');
    const resto = d.slice(2);
    if (resto.length !== 10 && resto.length !== 11) return null;
  }
  if (d.length < 8) return null;
  return '+' + d;
}

const previa = () => { const v = $('tel').value.trim(); const n = normalizaTelefone(v); $('telPrevia').textContent = v ? (n ? 'Kod zostanie wysłany na: ' + n : 'Niepełny numer: wpisz kod kraju i numer telefonu.') : ''; };
$('tel').addEventListener('input', previa);
document.querySelectorAll('.aba').forEach((b) => b.addEventListener('click', () => {
  aba = b.dataset.aba;
  document.querySelectorAll('.aba').forEach((x) => x.classList.toggle('ativo', x === b));
  if (aba === 'tel') { api.qrCancelar(); setTimeout(() => $('tel').focus(), 50); }
  else qrPedido = false; // volta a gerar o QR
  if (estado) render(estado);
}));
api.aoErro((m) => { toast(m, true); qrPedido = aba === 'qr'; setTimeout(() => { qrPedido = false; if (estado) render(estado); }, 5000); });
$('btCodigo').onclick = async () => {
  const r = await chamar($('btCodigo'), 'enviarCodigo', $('tel').value);
  if (r) { $('dicaCod').textContent = r.viaApp ? 'Kod został wysłany w aplikacji Telegram (rozmowa „Telegram”).' : 'Kod został wysłany SMS-em.'; setTimeout(() => $('cod').focus(), 50); }
};
$('btVoltarTel').onclick = () => { aba = 'tel'; render({ ...estado, status: 'desconectado' }); };
$('btEntrar').onclick = async () => {
  const r = await chamar($('btEntrar'), 'entrar', $('cod').value);
  if (r && !r.needPassword) toast('Połączono! Montowanie dysku...');
  if (r && r.needPassword) setTimeout(() => $('senha').focus(), 50);
};
$('btSenha').onclick = async () => {
  const r = await chamar($('btSenha'), 'senha', $('senha').value);
  $('senha').value = '';
  if (r) toast('Połączono! Montowanie dysku...');
};
for (const [inp, bt] of [['tel', 'btCodigo'], ['cod', 'btEntrar'], ['senha', 'btSenha']]) {
  $(inp).addEventListener('keydown', (e) => { if (e.key === 'Enter') $(bt).click(); });
}

$('btMontar').onclick = async () => {
  toast('Montowanie dysku...');
  if (await chamar($('btMontar'), 'montar', $('letra').value)) toast('Dysk zamontowany! Otwórz Eksplorator plików.');
};
$('btAbrir').onclick = () => api.abrirUnidade();
$('btOutraConta').onclick = () => { qrPedido = false; api.pararReconexao(); };
$('btWinfsp').onclick = async () => { toast('Instalowanie WinFsp... potwierdź zgodę systemu Windows.'); if (await chamar($('btWinfsp'), 'instalarWinfsp')) toast('WinFsp zainstalowany! Dysk obsługuje duże pliki.'); };
$('btDesmontar').onclick = () => chamar($('btDesmontar'), 'desmontar');
$('letra').addEventListener('focus', () => api.letras());

let pastaCacheEscolhida; // undefined = não mudou; '' = padrão
const modoEscolhido = () => (document.querySelector('input[name=modoEnvio]:checked') || {}).value || 'cache';
const atualizaModo = () => $('lblCache').classList.remove('oculto'); // Oba tryby buforują zapis.
document.querySelectorAll('input[name=modoEnvio]').forEach((r) => r.addEventListener('change', atualizaModo));
async function carregarOpcoes() {
  const o = await chamar(null, 'opcoes');
  if (!o) return;
  $('optAutoMount').checked = o.autoMount;
  $('optAutoStart').checked = o.autoStart;
  $('optCache').value = o.cacheSizeGB;
  $('optMiniaturas').checked = o.miniaturas;
  document.querySelectorAll('input[name=modoEnvio]').forEach((r) => { r.checked = r.value === o.modoEnvio; });
  const sel = $('optPrevias');
  if (![...sel.options].some((x) => Number(x.value) === o.cachePreviasMB)) sel.add(new Option(`${o.cachePreviasMB} MB`, String(o.cachePreviasMB)));
  sel.value = String(o.cachePreviasMB);
  pastaCacheEscolhida = undefined;
  $('infoPastaCache').textContent = o.pastaCache;
  atualizaModo();
}
$('btPastaCache').onclick = async () => {
  const p = await chamar($('btPastaCache'), 'escolherPastaCache');
  if (p) { pastaCacheEscolhida = p; $('infoPastaCache').textContent = p + '  (kliknij Zapisz)'; }
};
$('btPastaPadrao').onclick = () => { pastaCacheEscolhida = ''; $('infoPastaCache').textContent = 'Folder domyślny (kliknij Zapisz)'; };
$('btSalvarOpc').onclick = async () => {
  const o = { autoMount: $('optAutoMount').checked, autoStart: $('optAutoStart').checked, cacheSizeGB: Number($('optCache').value), miniaturas: $('optMiniaturas').checked, modoEnvio: modoEscolhido(), cachePreviasMB: Number($('optPrevias').value) };
  if (pastaCacheEscolhida !== undefined) o.pastaCache = pastaCacheEscolhida;
  const r = await chamar($('btSalvarOpc'), 'salvarOpcoes', o);
  if (!r) return;
  pastaCacheEscolhida = undefined;
  toast(r.remontar === 'feito' ? 'Ustawienia zapisane. Dysk zamontowano ponownie w nowym trybie.' : r.remontar === 'depois' ? 'Ustawienia zapisane. Nowy tryb zadziała po zakończeniu transferów i ponownym zamontowaniu dysku.' : 'Ustawienia zapisane.');
  carregarOpcoes();
};

// ---------- criptografia opcional ----------
function renderCifra(c) {
  if (!c) return;
  $('cifraNova').classList.toggle('oculto', c.existe);
  $('cifraDesbloq').classList.toggle('oculto', !c.precisaSenha);
  $('cifraAtiva').classList.toggle('oculto', !(c.existe && c.desbloqueada));
  if (document.activeElement !== $('optCifrar')) $('optCifrar').checked = c.ligado;
  $('cifraStatus').textContent = !c.existe ? 'Wyłączone.'
    : c.precisaSenha ? 'Na tym koncie znajdują się zaszyfrowane pliki. Wpisz hasło, aby je otworzyć na tym komputerze.'
    : c.ligado ? '🔒 Włączone: kolejne wysyłane pliki będą szyfrowane.' : 'Wyłączone dla kolejnych transferów (zaszyfrowane wcześniej pliki nadal można otworzyć).';
}
const limpaSenhas = () => ['cifraSenha1', 'cifraSenha2', 'cifraSenhaDesbloq', 'cifraAtual', 'cifraNova1', 'cifraNova2'].forEach((id) => { $(id).value = ''; });
$('btCifraLigar').onclick = async () => {
  if ($('cifraSenha1').value.length < 6) return toast('Hasło musi mieć co najmniej 6 znaków.', true);
  if ($('cifraSenha1').value !== $('cifraSenha2').value) return toast('Hasła nie są identyczne.', true);
  if (!confirm('Zapisz hasło w bezpiecznym miejscu. Jeśli je zapomnisz, nie odzyskasz zaszyfrowanych plików. Włączyć szyfrowanie?')) return;
  if (await chamar($('btCifraLigar'), 'cifraLigar', $('cifraSenha1').value)) { limpaSenhas(); toast('Szyfrowanie włączone.'); }
};
$('btCifraDesbloq').onclick = async () => {
  if (await chamar($('btCifraDesbloq'), 'cifraDesbloquear', $('cifraSenhaDesbloq').value)) { limpaSenhas(); toast('Hasło przyjęte: zaszyfrowane pliki można już otwierać.'); }
};
$('optCifrar').onchange = async () => {
  if(estado?.operationGuard?.busy){renderCifra(estado.cifra);return;}
  const r = await chamar(null, $('optCifrar').checked ? 'cifraLigar' : 'cifraDesligar', '');
  if (r) toast($('optCifrar').checked ? 'Kolejne pliki będą szyfrowane.' : 'Szyfrowanie kolejnych transferów wyłączone.');
};
$('btCifraTrocar').onclick = async () => {
  if ($('cifraNova1').value !== $('cifraNova2').value) return toast('Nowe hasła nie są identyczne.', true);
  if (await chamar($('btCifraTrocar'), 'cifraTrocar', $('cifraAtual').value, $('cifraNova1').value)) { limpaSenhas(); toast('Hasło zmienione.'); }
};
$('btBackup').onclick = async () => { if (await chamar($('btBackup'), 'backup')) toast('Indeks zapisany na kanale.'); };
$('btDados').onclick = () => api.abrirDados();
$('btLimparPrevias').onclick = async () => { if (await chamar($('btLimparPrevias'), 'limparPrevias')) toast('Pamięć podręczna odczytu wyczyszczona.'); };
$('btSair').onclick = async () => {
  if (!confirm('Wylogować się? Dysk zostanie odmontowany. Pliki pozostaną na kanale Telegrama.')) return;
  await chamar($('btSair'), 'sair');
};

// ---------- sincronização ----------
let conversas = null;
const quando = (t) => (t ? new Date(t).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' }) : '');
function renderSync(sy) {
  if (!sy) return;
  const st = $('syncStatus');
  if (sy.rodando) {
    const p = sy.progresso;
    st.textContent = p ? `Synchronizacja „${p.conversa}”... sprawdzono: ${p.vistos}, nowych: ${p.novos}` : 'Synchronizacja...';
  } else if (sy.ultimo) st.textContent = `Ostatnia synchronizacja: ${quando(sy.ultimo)} · ${sy.marcadas} wybranych rozmów`;
  else st.textContent = sy.marcadas ? `${sy.marcadas} wybranych rozmów. Kliknij Synchronizuj teraz.` : 'Jeszcze nie zsynchronizowano. Wybierz rozmowy i kliknij Synchronizuj teraz.';
  $('syncBarra').classList.toggle('oculto', !sy.rodando);
  $('btSincronizar').disabled = !!sy.rodando || !!estado?.indexAudit?.running;
  if (document.activeElement !== $('optSyncAuto')) $('optSyncAuto').checked = sy.auto;
  if (!agendaMexida) {
    $('syncModo').value = sy.modo;
    const si = $('syncIntervalo');
    if (![...si.options].some((x) => Number(x.value) === sy.intervaloMin)) si.add(new Option(`${sy.intervaloMin} minut`, String(sy.intervaloMin)));
    si.value = String(sy.intervaloMin);
    $('syncHorario').value = sy.horario;
    atualizaAgenda();
  }
  $('syncProxima').textContent = !sy.auto ? 'Synchronizacja automatyczna wyłączona.' : !sy.marcadas ? 'Nie wybrano rozmów do automatycznego importu. Kontrola indeksu działa niezależnie.' : sy.proxima ? `Następna synchronizacja: ${quando(Math.max(sy.proxima, Date.now()))}` : '';
  desenharPastas(sy.pastas || []);
}
let pastasAssin = '';
function desenharPastas(lista) {
  const assin = JSON.stringify(lista);
  if (assin === pastasAssin) return;
  pastasAssin = assin;
  const el = $('listaPastas');
  if (!lista.length) { el.innerHTML = '<p class="vazio">Brak folderów. Utwórz folder na dysku lub prywatny kanał w Telegramie.</p>'; return; }
  el.innerHTML = '';
  for (const p of lista) {
    const row = document.createElement('div');
    row.className = 'conv';
    row.innerHTML = '<span class="t"></span><span class="tag"></span>';
    row.querySelector('.t').textContent = p.path.slice(1) + (p.title && p.title !== p.path.slice(1) ? `  (kanał „${p.title}”)` : '');
    row.querySelector('.tag').textContent = p.apagado ? 'kanał usunięty w Telegramie' : p.off ? 'poza dyskiem' : `${p.arquivos} plików · zsynchronizowano`;
    if (p.off && !p.apagado) {
      const b = document.createElement('button');
      b.className = 'sec'; b.textContent = 'Przywróć'; b.dataset.guardedFolder='1'; b.disabled=!!estado?.operationGuard?.busy;
      b.onclick = async () => { if (await chamar(b, 'reativarPasta', p.chave)) toast('Folder przywrócony na dysku. Pliki będą pojawiać się stopniowo.'); };
      row.appendChild(b);
    }
    el.appendChild(row);
  }
}
const rotulo = { salvas: 'Zapisane wiadomości', canal: 'Kanał', grupo: 'Grupa' };
function desenharConversas() {
  const lista = $('listaConv');
  const f = $('filtroConv').value.trim().toLowerCase();
  lista.innerHTML = '';
  const mostrar = conversas.filter((c) => !f || c.title.toLowerCase().includes(f));
  if (!mostrar.length) { lista.innerHTML = '<p class="vazio">Nie znaleziono rozmów.</p>'; return; }
  for (const c of mostrar) {
    const el = document.createElement('label');
    el.className = 'conv';
    el.innerHTML = '<input type="checkbox"><span class="t"></span><span class="tag"></span>';
    el.querySelector('input').checked = c.on;
    el.querySelector('input').disabled = !!estado?.operationGuard?.busy;
    el.querySelector('input').onchange = (e) => { c.on = e.target.checked; };
    el.querySelector('.t').textContent = c.kind === 'salvas' ? 'Zapisane wiadomości' : c.title;
    el.querySelector('.tag').textContent = [rotulo[c.kind], c.kind !== 'salvas' && c.criador ? 'Twój' : '', c.jaSincronizada ? 'zsynchronizowano' : ''].filter(Boolean).join(' · ');
    lista.appendChild(el);
  }
}
async function carregarConversas() {
  $('listaConv').innerHTML = '<p class="vazio">Wczytywanie rozmów...</p>';
  const r = await chamar(null, 'conversas');
  if (!r) { $('listaConv').innerHTML = '<p class="vazio">Nie udało się wczytać rozmów.</p>'; return; }
  conversas = r;
  desenharConversas();
}
const escolha = () => (conversas || []).map(({ key, title, kind, ref, on }) => ({ key, title, kind, ref, on }));
$('filtroConv').addEventListener('input', () => conversas && desenharConversas());
$('btMarcarMeus').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = c.kind === 'salvas' || c.criador; }); desenharConversas(); };
$('btDesmarcar').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = false; }); desenharConversas(); };
$('btSalvarConv').onclick = async () => { if (conversas && await chamar($('btSalvarConv'), 'salvarSync', { conversas: escolha() })) toast('Wybór zapisany.'); };
$('optSyncAuto').onchange = () => chamar(null, 'salvarSync', { conversas: [], auto: $('optSyncAuto').checked });
let agendaMexida = false;
function atualizaAgenda() {
  $('lblIntervalo').classList.toggle('oculto', $('syncModo').value !== 'intervalo');
  $('lblHorario').classList.toggle('oculto', $('syncModo').value !== 'horario');
}
for (const id of ['syncModo', 'syncIntervalo', 'syncHorario']) $(id).addEventListener('input', () => { agendaMexida = true; atualizaAgenda(); });
$('btSalvarAgenda').onclick = async () => {
  const r = await chamar($('btSalvarAgenda'), 'salvarSync', { conversas: [], auto: $('optSyncAuto').checked, modo: $('syncModo').value, intervaloMin: Number($('syncIntervalo').value), horario: $('syncHorario').value });
  if (r) { agendaMexida = false; toast($('syncModo').value === 'horario' ? `Harmonogram zapisany: codziennie o ${$('syncHorario').value}.` : 'Harmonogram zapisany.'); }
};
async function runIndexAudit(button) {
  const r = await chamar(button, 'verificarIndice');
  if (r !== null) toast(`Kontrola zakończona. Usunięto nieaktualne wpisy: ${r.removedFiles}.`);
}
$('btVerificarIndice').onclick = () => runIndexAudit($('btVerificarIndice'));
$('btSincronizar').onclick = async () => {
  if (conversas && !(await chamar($('btSincronizar'), 'salvarSync', { conversas: escolha() }))) return;
  if (conversas ? !conversas.some(c => c.on) : !estado?.sync?.marcadas) return runIndexAudit($('btSincronizar'));
  if (await chamar($('btSincronizar'), 'sincronizar')) toast('Synchronizacja... pliki będą pojawiać się w folderze Telegram na dysku.');
};
$('btBuscar').onclick = async () => {
  const r = await chamar($('btBuscar'), 'buscarMudancas');
  if (r !== null) toast(r === true ? 'Zastosowano zmiany z innego komputera.' : 'Wszystko jest już aktualne.');
};

api.aoMudarEstado(render);
chamar(null, 'estado').then((s) => s && render(s));

