'use strict';
// Liga tudo: Telegram + índice + servidor local + montagem da unidade.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { IndexStore } = require('./index-store');
const { IndexGuard, BUSY } = require('./index-guard');
const dw = require('./dw6');
const { auditIndex } = require('./index-audit');
const { TelegramStorage } = require('./telegram');
const { DriveServer } = require('./webdav');
const { Mounter, winfspInstalled, freeLetters, limparCacheAntigo } = require('./mount');
const { lerChaveEmbutida } = require('./chave-api');
const QRCode = require('qrcode');
const { importarConversas, mesclarIndices } = require('./sync');
const { Pastas } = require('./pastas');
const { Miniaturas } = require('./miniaturas');
const cifra = require('./cifra');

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
    if (resto.length !== 10 && resto.length !== 11) throw new Error('Niepełny numer. Wpisz kod kraju i numer, np. +48 000 000 000.');
  }
  if (d.length < 8) throw new Error('Niepełny numer. Wpisz kod kraju i numer, np. +48 000 000 000.');
  return '+' + d;
}

const comTempo = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('Przekroczono limit czasu')), ms))]);

class Engine {
  /**
   * @param {object} o
   * @param {string} o.dataDir  pasta de dados (índice, cache, temporários)
   * @param {string} o.rclonePath
   * @param {(cfg:object)=>void} o.saveConfig  persiste config (segredos já cifrados pelo main)
   * @param {object} o.config   config atual {apiId, apiHash, session, channel, letter, cacheSizeGB, lastBackupMsgId}
   */
  constructor({ dataDir, rclonePath, config, saveConfig, log, onState }) {
    this.dataDir = dataDir;
    this.config = config || {};
    this.saveConfig = saveConfig || (() => {});
    this.logLines = [];
    this.historyFile = path.join(dataDir, 'historia-operacji.json');
    try { const h=JSON.parse(fs.readFileSync(this.historyFile,'utf8')); this.history=Array.isArray(h)?h.slice(-300):[]; } catch { this.history=[]; }
    this.log = (...a) => {
      const line = `[${new Date().toLocaleTimeString('pl-PL')}] ` + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
      this.logLines.push(line); if (this.logLines.length > 300) this.logLines.shift();
      if (log) log(line);
      this._emit();
    };
    this.onState = onState || (() => {});
    this.tg = null;
    this.index = new IndexStore(path.join(dataDir, 'indice.json'));
    this.server = null;
    this.mounter = new Mounter({ rclonePath, cacheDir: path.join(this._pastaCache(), 'cache'), log: this.log });
    this.mounter.onUnexpectedExit = () => { this.miniaturas.parar(); this.log('Dysk został nieoczekiwanie odmontowany.'); this._emit(); };
    this.miniaturas = new Miniaturas({ dir: dataDir, index: this.index, letra: () => (this.mounter.mode === 'rclone' ? this.mounter.letter : null), log: this.log, onChange: () => this._emit() });
    this.user = null;
    // reconectando | desconectado | aguardando-qr | aguardando-codigo | aguardando-senha | conectado | montado
    this.status = this.config.session && this._api() ? 'reconectando' : 'desconectado';
    this._backupTimer = null;
    this._backingUp = false;
    this.indexGuard = new IndexGuard(this);
    this.safeTransfers = true; // FIX12 test: preserve source messages and local paths.
    this.index.onChange = () => { this._scheduleBackup(); this._emit(); };
    this.pastas = new Pastas(this);
  }

  /** Onde ficam os caches (padrão: pasta de dados; a pessoa pode escolher outro disco em Opções). */
  _pastaCache() { return this.config.pastaCache || this.dataDir; }
  // FIX3: 'direto' pozostaje identyfikatorem ustawienia, ale włącza cache tylko zapisu (writes).
  modoEnvio() { return this.config.modoEnvio === 'direto' ? 'direto' : 'cache'; }
  _limitePrevias() { const mb = this.config.cachePreviasMB; return mb === undefined || mb === null ? 1024 : Math.max(0, Number(mb) || 0); }

  async refreshLetters() { this._letters = await freeLetters(this.mounter.letter); this._emit(); return this._letters; }

  _emit() { clearTimeout(this._emitT); this._emitT = setTimeout(() => this.onState(this.state()), 100); }

  state() {
    const s = this.index.stats();
    return {
      status: this.status,
      semRede: !!this._semRede,
      user: this.user,
      hasApi: !!this._api(),
      phone: this._phone || '',
      qr: this.qr,
      channel: this.config.channel ? { title: this.config.channel.title } : null,
      mounted: this.mounter.letter ? { letter: this.mounter.letter, mode: this.mounter.mode } : null,
      letter: this.config.letter || 'T',
      cacheSizeGB: this.config.cacheSizeGB || 10,
      modoEnvio: this.modoEnvio(),
      pastaCache: this._pastaCache(),
      cachePreviasMB: this._limitePrevias(),
      cifra: this._cifraInfo(),
      freeLetters: this._letters || [],
      winfsp: winfspInstalled(),
      rclone: this.mounter.hasRclone(),
      stats: s,
      indexAudit: this._indexAuditState || null,
      indexProtection: {reason: this.indexGuard.reason(), backingUp: !!this._backingUp},
      activity: this._atividadeVisivel().map(a => { const speed = a.done / Math.max(1,(Date.now()-a.started)/1000); return {...a, speed, eta: a.total>0 && speed>0 ? Math.max(0,Math.ceil((a.total-a.done)/speed)) : null}; }),
      trash: dw.summary(this.index.meta),
      history: this.user ? this.history.filter(h => h.account === String(this.user.id)).slice(-100).reverse() : [],
      log: this.logLines.slice(-80),
      dataDir: this.dataDir,
      sync: this._syncInfo(),
      previas: this.tg && this.tg.previas ? this.tg.previas.info() : null,
      miniaturas: { ...this.miniaturas.info(), ligado: this.config.miniaturas !== false },
    };
  }

  /**
   * Transferências mostradas na tela. Leituras pequenas (o Windows montando ícones/miniaturas e o
   * pré-carregador) ficam ocultas: só aparece download de verdade (cópia, abrir arquivo grande).
   */
  _atividadeVisivel() {
    if (!this.server) return [];
    const mini = this.miniaturas.atual ? this.miniaturas.atual.split('/').pop() : null;
    return [...this.server.active.values()].filter((a) => a.type !== 'baixando' || (a.name !== mini && a.done >= 8 * 1024 * 1024));
  }

  recordOperation(action, source, destination = '', bytes = null) {
    if (!this.user) return;
    this.history.push({account:String(this.user.id), at:Date.now(), action, source, destination, bytes});
    this.history = this.history.slice(-300);
    try {
      fs.mkdirSync(this.dataDir,{recursive:true});
      const tmp=this.historyFile+'.tmp';
      fs.writeFileSync(tmp,JSON.stringify(this.history),{mode:0o600}); fs.renameSync(tmp,this.historyFile);
    } catch (e) { this.log('Nie udało się zapisać historii operacji:',e.message); }
    this._emit();
  }

  findDuplicates() {
    if (!this.user) throw new Error('Najpierw połącz się z Telegramem.');
    return { confirmed:dw.duplicates(this.index.nodes.values()), candidates:dw.candidates(this.index.nodes.values()) };
  }

  trashContents(id) {
    if(!this.user)throw new Error('Najpierw połącz się z Telegramem.');
    const e=this.index.meta.dw6?.trash?.[id];
    if(!e||e.status!=='trash')throw new Error('Element kosza już się zmienił.');
    return e.nodes.map(n=>({path:n.path,type:n.type,size:n.size||0}));
  }

  restoreTrash(id) { return this.restoreTrashMany([id]).then(paths=>paths[0]); }

  restoreTrashMany(ids) {
    if(!Array.isArray(ids)||!ids.length)throw new Error('Zaznacz elementy kosza.');
    if (!this.tg || !this.user) throw new Error('Najpierw połącz się z Telegramem.');
    const requireUnmounted=()=>{if(this._guard().active())throw this._indexError();if(this.mounter?.letter || this.mounter?.mountPath || this.mounter?.proc)throw new Error('Odmontuj dysk po zakończeniu transferów, aby odzyskać dane z poprzedniej wersji.');};
    requireUnmounted();
    if (this._sync || this._audit) throw new Error('Poczekaj na zakończenie synchronizacji lub kontroli.');
    return this._serial(async () => {
      if (!this.tg || !this.user || this._parando) throw new Error('Brak połączenia.');
      requireUnmounted();
      const tg=this.tg, account=this.user.id;
      tg.pausePreviews?.(60000);
      const check=()=>{requireUnmounted();if(this.tg!==tg || this.user?.id!==account || this._parando)throw new Error('Zmieniono połączenie z Telegramem.');};
      const remote=await tg.findLatestIndex(this.config.lastBackupMsgId);
      check();
      if(this.config.lastBackupMsgId && !remote)throw new Error('Nie można potwierdzić najnowszego indeksu Telegrama.');
      if(remote && !remote.igual)this._aplicarRemoto(remote);
      const entries=[...new Set(ids)].map(id=>{
        const e=this.index.meta.dw6?.trash?.[id];
        if(!e || e.status!=='trash')throw new Error('Element kosza już się zmienił.');
        return e;
      });
      const groups=new Map();
      for(const e of entries)for(const n of e.nodes)for(const pt of n.parts||[]){
        if(pt.chat && pt.chat.type!=='self' && !(pt.dono && pt.chat.type==='channel'))continue;
        const key=pt.chat ? pt.chat.type+':'+(pt.chat.id||''):'tdc';
        if(!groups.has(key))groups.set(key,{ref:pt.chat||null,ids:new Set()});
        groups.get(key).ids.add(pt.msgId);
      }
      for(const g of groups.values()){
        await tg.verifyIndexAccess(g.ref,account);check();
        const ids=[...g.ids];
        for(let i=0;i<ids.length;i+=100){
          const batch=ids.slice(i,i+100), present=await tg.verifyIndexMessages(g.ref,batch,account);check();
          if(batch.some(x=>present.get(x)!==true))throw new Error('Niektóre wiadomości usunięto poza programem lub są niedostępne. Elementy pozostawiono w koszu.');
        }
      }
      if(entries.some(e=>this.index.meta.dw6?.trash?.[e.id]!==e))throw new Error('Element kosza już się zmienił.');
      requireUnmounted();
      const paths=this.index.restoreTrashMany(entries.map(e=>e.id));
      for(const path of paths)this.recordOperation('Odzyskano dane z poprzedniej wersji',path);
      this.log('Przywrócono elementów:',paths.length,'Zamontuj dysk ponownie, aby uzyskać dostęp.');
      return paths;
    });
  }

  purgeTrash(id) { return this.purgeTrashMany([id]); }

  purgeTrashMany(ids) {
    if(this.safeTransfers) throw new Error('FIX12 TEST: trwałe opróżnianie kosza jest wyłączone.');
    if(!Array.isArray(ids)||!ids.length)throw new Error('Zaznacz elementy kosza.');
    if (!this.tg || !this.user || !this.server) throw new Error('Najpierw połącz się z Telegramem.');
    if (this._sync || this._audit) throw new Error('Poczekaj na zakończenie bieżącej operacji.');
    return this._serial(async () => {
      const tg=this.tg, account=this.user?.id, server=this.server;
      const check=()=>{if (!tg || !account || !server || this.tg!==tg || this.user?.id!==account || this._parando) throw new Error('Telegram nie jest połączony.'); if([...server.active.values()].some(t=>t.type==='enviando'))throw new Error('Poczekaj na zakończenie wysyłania plików.');};
      check();
      const remote=await tg.findLatestIndex(this.config.lastBackupMsgId);
      check();
      if (this.config.lastBackupMsgId && !remote) throw new Error('Nie można potwierdzić najnowszego indeksu Telegrama.');
      if (remote && !remote.igual) this._aplicarRemoto(remote);
      const entries=[...new Set(ids)].map(id=>{
        const e=this.index.meta.dw6?.trash?.[id];
        if(!e || e.status!=='trash')throw new Error('Element kosza już się zmienił. Odśwież listę i spróbuj ponownie.');
        return e;
      });
      const targetTags=new Set(entries.flatMap(e=>e.nodes.flatMap(n=>(n.parts||[]).map(dw.tag))));
      const guardReads=()=>{if([...server.active.values()].some(t=>t.readTags?.some(k=>targetTags.has(k))))throw new Error('Trwa odczyt pliku z kosza. Zamknij plik lub poczekaj na zakończenie odczytu.');};
      guardReads();
      const groups=new Map();
      for (const entry of entries)for (const n of entry.nodes)for (const pt of n.parts || []) {
        if (pt.chat && (!pt.dono || pt.chat.type!=='channel')) continue;
        groups.set(pt.chat ? 'c'+pt.chat.id : 'tdc', pt.chat || null);
      }
      for (const ref of groups.values()) { await tg.verifyIndexAccess(ref,account); check(); }
      guardReads();
      if(entries.some(e=>this.index.meta.dw6?.trash?.[e.id]!==e))throw new Error('Element kosza już się zmienił.');
      const backup=path.join(this.dataDir,'indice-przed-oproznieniem-'+Date.now()+'-'+crypto.randomUUID()+'.json');
      fs.writeFileSync(backup,JSON.stringify(this.index.toJSON()),{flag:'wx',mode:0o600});
      const removed=this.index.forgetTrashMany(entries.map(e=>e.id));
      try {
        const json=dw.clone(this.index.toJSON());
        const msgId=await tg.backupIndex(json);
        check();guardReads();
        // Telegram search can lag behind a newly uploaded index. Verify by direct message ID.
        if(typeof tg.confirmIndexBackup==='function')await tg.confirmIndexBackup(msgId,json);
        else {const confirmed=await tg.findLatestIndex(msgId);if(!confirmed?.igual || confirmed.msgId!==msgId)throw new Error('Nie można potwierdzić zapisu indeksu.');}
        check();guardReads();
        const newest=await tg.findLatestIndex(msgId);
        if(newest && Number(newest.msgId)>Number(msgId))throw new Error('Na Telegramie pojawił się nowszy indeks.');
        check();guardReads();
        this.config.lastBackupMsgId=msgId; this.saveConfig(this.config); this._gravarBase(json);
      } catch(e) {
        // No physical deletion has been attempted: roll back every affected trash entry.
        for(const entry of entries){
          const cur=this.index.meta.dw6?.trash?.[entry.id];
          if(cur?.status==='purged')dw.data(this.index.meta).trash[entry.id]={...entry,at:Math.max(Date.now(),cur.at+1)};
        }
        this.index.changed();this.index.saveNow();
        throw new Error('Nie udało się bezpiecznie zapisać indeksu. Nie usunięto wiadomości: '+e.message);
      }
      const result=await server._deleteOrphans(removed.flatMap(e=>e.parts).filter(p=>!p.chat || (p.dono && p.chat.type==='channel')));
      for(const e of removed)this.recordOperation('Usunięto z kosza',e.path);
      if (result?.errors) this.log('Nie wszystkie wiadomości udało się usunąć. Możliwe pozostawienie części plików w Telegramie.');
      return {elements:removed.length, deleted:result?.deleted||0, errors:result?.errors||0};
    });
  }

  _newClient(session) {
    if (this.tg) this.tg.disconnect();
    const k = this._api();
    if (!k) throw new Error('Klucz API aplikacji nie został skonfigurowany.');
    const lim = this._limitePrevias();
    this.tg = new TelegramStorage({ apiId: k.apiId, apiHash: k.apiHash, session: session === undefined ? this.config.session : session, log: this.log, cacheDir: lim > 0 ? path.join(this._pastaCache(), 'previas') : null });
    if (this.tg.previas) this.tg.previas.limite = lim * 1024 * 1024;
    this._carregarChave();
  }

  // ---------- Criptografia opcional dos arquivos ----------
  _carregarChave() {
    if (!this.tg) return;
    this.tg.chave = null;
    if (!this.config.chaveCifra) return;
    try {
      const k = Buffer.from(this.config.chaveCifra, 'base64');
      const cofre = this.index.meta.cifra;
      if (k.length === 32 && (!cofre || !cofre.id || cofre.id === cifra.idChave(k))) this.tg.chave = k;
    } catch {}
  }

  _cifraInfo() {
    const cofre = this.index.meta.cifra;
    const temChave = !!(this.tg && this.tg.chave);
    return { ligado: !!this.config.cifrar && temChave, existe: !!cofre, desbloqueada: temChave, precisaSenha: !!cofre && !temChave };
  }

  _guardarChave(k) {
    this.config.chaveCifra = k.toString('base64');
    if (this.tg) this.tg.chave = k;
  }

  /** Liga a criptografia dos próximos envios. 1ª vez cria a chave; depois só confere a senha. */
  async ligarCifra(senha) {
    if (!this.tg) throw new Error('Najpierw połącz się z Telegramem.');
    await this.buscarMudancas().catch(() => {}); // outro PC pode já ter criado a chave
    let k;
    if (this.index.meta.cifra && this.tg.chave && !senha) k = this.tg.chave; // já desbloqueada neste PC
    else if (this.index.meta.cifra) k = cifra.abrirCofre(this.index.meta.cifra, senha);
    else {
      const r = cifra.criarCofre(senha);
      k = r.chave;
      this.index.meta.cifra = r.cofre;
      this.index.changed();
      this.log('Utworzono klucz szyfrowania. Zachowaj hasło: bez niego nie otworzysz zaszyfrowanych plików.');
    }
    this._guardarChave(k);
    this.config.cifrar = true;
    this.saveConfig(this.config);
    this.log('Szyfrowanie włączone: kolejne wysyłane pliki będą szyfrowane.');
    this._emit();
    return this._cifraInfo();
  }

  desligarCifra() {
    this.config.cifrar = false;
    this.saveConfig(this.config);
    this.log('Szyfrowanie wyłączone dla kolejnych transferów (wcześniej zaszyfrowane pliki nadal można otwierać).');
    this._emit();
    return this._cifraInfo();
  }

  /** Outro computador: digita a senha para abrir os arquivos cifrados. */
  desbloquearCifra(senha) {
    if (!this.index.meta.cifra) throw new Error('Brak zaszyfrowanych plików na tym koncie.');
    this._guardarChave(cifra.abrirCofre(this.index.meta.cifra, senha));
    this.saveConfig(this.config);
    this.log('Hasło szyfrowania przyjęte: zaszyfrowane pliki można otwierać na tym komputerze.');
    this._emit();
    return this._cifraInfo();
  }

  trocarSenhaCifra(atual, nova) {
    if (!this.index.meta.cifra) throw new Error('Szyfrowanie nie zostało jeszcze włączone.');
    const k = cifra.abrirCofre(this.index.meta.cifra, atual);
    this.index.meta.cifra = cifra.embrulhar(k, nova);
    this.index.changed();
    this._guardarChave(k);
    this.saveConfig(this.config);
    this.log('Hasło szyfrowania zmienione.');
    this._emit();
    return this._cifraInfo();
  }

  /** Chave própria (avançado) tem prioridade; senão usa a embutida no app. */
  _api() {
    if (this.config.apiId && this.config.apiHash) return { apiId: this.config.apiId, apiHash: this.config.apiHash };
    return lerChaveEmbutida();
  }

  // ---------- Login por QR Code ----------
  async startQr() {
    if (this._qrCancel) return; // já rodando
    if (this.status === 'reconectando') return; // ainda entrando com o login salvo
    const cancel = { cancelled: false };
    this._qrCancel = cancel;
    try {
      this._newClient('');
      await this.tg.connect();
      this.status = 'aguardando-qr';
      this._emit();
      const r = await this.tg.qrLogin(async (url, expires) => {
        if (cancel.cancelled) return;
        const dataUrl = await QRCode.toDataURL(url, { margin: 1, width: 320, color: { dark: '#04121a', light: '#ffffff' } });
        this.qr = { dataUrl, expires };
        this._emit();
      }, cancel);
      this.qr = null;
      if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
      await this._afterLogin();
      return r;
    } catch (e) {
      this.qr = null;
      if (e.cancelled) return { cancelled: true };
      if (this.status === 'aguardando-qr') this.status = 'desconectado';
      this._emit();
      throw e;
    } finally {
      if (this._qrCancel === cancel) this._qrCancel = null;
    }
  }

  cancelQr() {
    const c = this._qrCancel;
    if (!c) return;
    c.cancelled = true;
    if (c.wake) c.wake();
    this._qrCancel = null;
    this.qr = null;
    if (this.status === 'aguardando-qr') this.status = 'desconectado';
    this._emit();
  }

  /**
   * Ao abrir o app: entra com o login salvo. Sem internet (PC acabou de ligar), tenta de novo sozinho
   * até conseguir. Só pede login de novo se o Telegram disser que a sessão foi encerrada.
   */
  async resume() {
    if (!this._api() || !this.config.session) { this.log(`Brak zapisanej sesji (klucz: ${this._api() ? 'ok' : 'brak'}, sesja: ${this.config.session ? 'ok' : 'pusta'}). Wyświetlanie logowania.`); this.status = 'desconectado'; this._emit(); return false; }
    this.log('Logowanie z zapisaną sesją...');
    this.status = 'reconectando';
    this._emit();
    for (let t = 0; this.status === 'reconectando'; t++) {
      try {
        this._newClient();
        await comTempo(this.tg.connect(), 25000);
        const r = await comTempo(this.tg.sessaoValida(), 25000);
        if (r === false) {
          this.log('Telegram zakończył tę sesję (usunięta w urządzeniach?). Zaloguj się ponownie.');
          this.config.session = ''; this.saveConfig(this.config);
          this.status = 'desconectado'; this._emit();
          return false;
        }
        if (this.status !== 'reconectando') return false;
        await this._afterLogin();
        return true;
      } catch (e) {
        if (this.status !== 'reconectando') return false;
        const seg = Math.min(5 * (t + 1), 30);
        this._semRede = true;
        this.log(`Brak połączenia z Telegramem (${e.errorMessage || e.message}). Ponowna próba za ${seg} s...`);
        this._emit();
        await new Promise((res) => { this._acordar = res; setTimeout(res, seg * 1000); });
      } finally { this._semRede = this.status === 'reconectando' && this._semRede; }
    }
    return false;
  }

  /** "Entrar com outra conta" enquanto reconecta. */
  pararReconexao() {
    if (this.status !== 'reconectando') return;
    this.status = 'desconectado';
    if (this._acordar) this._acordar();
    if (this.tg) this.tg.disconnect();
    this._emit();
  }

  async sendCode(phone) {
    phone = normalizaTelefone(phone);
    this.cancelQr();
    this._newClient('');
    await this.tg.connect();
    const r = await this.tg.sendCode(phone);
    this.status = 'aguardando-codigo';
    this.log('Kod wysłano na', phone, r.viaApp ? '(w aplikacji Telegram)' : '(SMS-em)');
    this._emit();
    return r;
  }

  async signIn(code) {
    const r = await this.tg.signIn(code);
    if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
    await this._afterLogin();
    return r;
  }

  async checkPassword(pw) {
    await this.tg.checkPassword(pw);
    await this._afterLogin();
    return { ok: true };
  }

  async _afterLogin() {
    this.qr = null;
    this.config.session = this.tg.sessionString();
    // com tempo limite: se o Telegram não responder (ex.: app fechado à força há pouco), tenta de novo
    this.user = await comTempo(this.tg.me(), 30000);
    this.log('Zalogowano jako', this.user.name || this.user.phone);
    const ch = await comTempo(this.tg.ensureChannel(this.config.channel), 60000);
    if (ch.created) this.log('Utworzono kanał prywatny:', ch.title);
    else this.log('Używany kanał:', ch.title || this.config.channel?.title);
    this.config.channel = { id: ch.id, hash: ch.hash, title: ch.title || this.config.channel?.title || 'Xerife TeleDisco' };
    this.saveConfig(this.config);
    await this._loadIndex(ch.created);
    const base = this._lerBase();
    if(this.index.rev && (!base || base.rev!==this.index.rev)) this._scheduleBackup();
    this._carregarChave();
    if (this.index.meta.cifra && !this.tg.chave) this.log('Konto zawiera zaszyfrowane pliki. Wpisz hasło w Ustawienia > Szyfrowanie, aby je otwierać na tym komputerze.');
    this.status = 'conectado';
    await this._startServer();
    this._iniciarTimers();
    this._emit();
    if (this.onLoggedIn) this.onLoggedIn();
  }

  async _loadIndex(fresh) {
    const hasLocal = this.index.load();
    if (hasLocal && !this.index.meta.dw6) this._localIndexBackup(true);
    if (fresh) { if (!hasLocal) this.index.saveNow(); return; }
    try {
      const remoto = await this.tg.findLatestIndex(hasLocal ? this.config.lastBackupMsgId : null);
      if (remoto && !remoto.igual) {
        if (!hasLocal) {
          this.index.fromJSON(remoto.data);
          this.index.saveNow();
          this._gravarBase(remoto.data);
          this.config.lastBackupMsgId = remoto.msgId;
          this.saveConfig(this.config);
          this.log(`Indeks przywrócono z Telegrama (plików: ${this.index.stats().files}).`);
        } else this._aplicarRemoto(remoto);
      }
    } catch (e) { this.log('Nie udało się odczytać indeksu kanału:', e.message); }
    this.log(`Indeks: plików: ${this.index.stats().files}, folderów: ${this.index.stats().dirs}.`);
  }

  // ---------- Vários computadores: o índice no canal é mesclado com o local ----------
  _arqBase() { return path.join(this.dataDir, 'indice-base.json'); }
  _lerBase() { try { return JSON.parse(fs.readFileSync(this._arqBase(), 'utf8')); } catch { return null; } }
  _gravarBase(json) { const file=this._arqBase(); fs.writeFileSync(file+'.tmp',JSON.stringify(json)); fs.renameSync(file+'.tmp',file); }

  /** Junta o índice que outro computador salvou no canal com o deste computador. */
  _localIndexBackup(force=false) {
    if (!this.index.rev || (!force && Date.now()-(this._lastLocalBackup||0)<30*60*1000)) return;
    try {
      const dir=path.join(this.dataDir,'kopie-indeksu');
      fs.mkdirSync(dir,{recursive:true});
      const name='dw6-indice-'+Date.now()+'-'+crypto.randomUUID()+'.json';
      fs.writeFileSync(path.join(dir,name),JSON.stringify(this.index.toJSON()),{flag:'wx',mode:0o600});
      this._lastLocalBackup=Date.now();
      const names=fs.readdirSync(dir).filter(n=>/^dw6-indice-\d+-[a-f0-9-]+\.json$/.test(n)).sort().reverse();
      for(const n of names.slice(8))fs.rmSync(path.join(dir,n),{force:true});
    } catch(e) { this.log('Nie udało się utworzyć lokalnej kopii indeksu:',e.message); }
  }

  _aplicarRemoto(remoto) {
    if (this.safeTransfers) {
      if (this.server && [...this.server.active.values()].some(t=>t.type==='enviando')) throw new Error('FIX12: odłożono synchronizację do końca przesyłania.');
      if (Number(remoto.msgId) <= Number(this.config.lastBackupMsgId || 0)) throw new Error('FIX12: odrzucono starszy indeks.');
      const local = this.index.toJSON();
      const next = mesclarIndices(this._lerBase(), local, remoto.data).json;
      const byPath = new Map(next.nodes.map(n => [n.path.toLowerCase(), n]));
      const lost = local.nodes.filter(n => n.type === 'file' && (!byPath.has(n.path.toLowerCase()) ||
        dw.identity(byPath.get(n.path.toLowerCase())) !== dw.identity(n)));
      if (lost.length) {
        this._localIndexBackup(true);
        throw new Error('FIX12: konflikt indeksu (' + lost.length + ' plików). Zachowano lokalne dane; zamknij pozostałe klienty.');
      }
    }
    this._localIndexBackup();
    const { json, igualAoRemoto } = mesclarIndices(this._lerBase(), this.index.toJSON(), remoto.data);
    const antes = this.index.stats().files;
    this.index.fromJSON(json);
    this.index.saveNow();
    this._gravarBase(remoto.data);
    this.config.lastBackupMsgId = remoto.msgId;
    this.saveConfig(this.config);
    if (!igualAoRemoto) this.index.changed(); // envia a versão juntada
    this._carregarChave();
    const depois = this.index.stats().files;
    this.log(`Zastosowano zmiany z innego komputera (plików: ${depois - antes >= 0 ? '+' : ''}${depois - antes}).`);
    this._emit();
  }

  _serial(fn) {
    const r = (this._fila || Promise.resolve()).then(fn, fn);
    this._fila = r.catch(() => {});
    return r;
  }

  _guard() { return this.indexGuard || (this.indexGuard=new IndexGuard(this)); }
  async _indexCheck(options) {
    const g=this._guard();
    await g.refresh();
    return g.capture(options);
  }
  _indexError() { return new Error(this._guard().reason() || BUSY); }
  async _checkAgain(check) { await this._guard().refresh(); return check(); }

  /** Procura no canal um índice mais novo salvo por outro computador. */
  buscarMudancas({manual=false}={}) {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return false;
      const check=await this._indexCheck();
      const defer=()=>{if(manual)throw this._indexError();return false;};
      if(!check())return defer();
      const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
      if(!await this._checkAgain(check))return defer();
      this._ultimaBusca = Date.now();
      if (!remoto || remoto.igual) { this._emit(); return false; }
      this._aplicarRemoto(remoto);
      return true;
    });
  }

  // ---------- Sincronização com as conversas do Telegram ----------
  _syncInfo() {
    const sy = this.index.meta.sync || {};
    const chats = Object.values(sy.chats || {});
    return {
      rodando: !!this._sync, progresso: this._syncProg || null, ultimo: sy.ultimo || null,
      marcadas: chats.filter((c) => c.on).length, auto: this.config.syncAuto !== false, ultimaBusca: this._ultimaBusca || null,
      modo: this.config.syncModo === 'horario' ? 'horario' : 'intervalo', intervaloMin: this._intervaloSync(), horario: this.config.syncHorario || '03:00',
      proxima: this._proximaSync(),
      pastas: this.pastas.lista(),
    };
  }

  async listarConversas() {
    if (!this.tg) throw new Error('Najpierw połącz się z Telegramem.');
    const pastaIds = new Set(Object.values(this.index.meta.pastas || {}).map((e) => String(e.ref.id)));
    const lista = (await this.tg.listarConversas()).filter((c) => !(c.ref.type === 'channel' && (pastaIds.has(String(c.ref.id)) || (c.kind === 'canal' && c.criador && c.privado))));
    const salvas = this.index.meta.sync?.chats;
    for (const c of lista) {
      const s = salvas?.[c.key];
      c.on = s ? !!s.on : (!salvas && (c.kind === 'salvas' || c.criador)); // 1ª vez: Mensagens Salvas + o que é seu
      c.jaSincronizada = !!(s && s.lastId);
    }
    return lista;
  }

  _intervaloSync() { return Math.max(5, Math.min(24 * 60, Number(this.config.syncIntervaloMin) || 15)); }

  /** Quando será a próxima sincronização automática (ms), ou null se desligada. */
  _proximaSync() {
    if (this.config.syncAuto === false) return null;
    const ultimo = this._ultimaAuto || this.index.meta.sync?.ultimo || 0;
    if (this.config.syncModo === 'horario') {
      const [h, m] = String(this.config.syncHorario || '03:00').split(':').map(Number);
      const hoje = new Date(); hoje.setHours(h || 0, m || 0, 0, 0);
      let alvo = hoje.getTime();
      if (ultimo >= alvo || Date.now() - alvo > 6 * 3600 * 1000) alvo += 24 * 3600 * 1000; // já feita hoje (ou muito atrasada: amanhã)
      return alvo;
    }
    return Math.max(ultimo + this._intervaloSync() * 60 * 1000, this._inicioTimers ? this._inicioTimers + 20 * 1000 : 0);
  }

  salvarSync({ conversas, auto, modo, intervaloMin, horario }) {
    if (modo !== undefined) this.config.syncModo = modo === 'horario' ? 'horario' : 'intervalo';
    if (intervaloMin !== undefined) this.config.syncIntervaloMin = Math.max(5, Math.min(24 * 60, Number(intervaloMin) || 15));
    if (horario !== undefined && /^\d{1,2}:\d{2}$/.test(String(horario))) this.config.syncHorario = String(horario).padStart(5, '0');
    if (modo !== undefined || intervaloMin !== undefined || horario !== undefined) this.saveConfig(this.config);
    const meta = this.index.meta;
    meta.sync = meta.sync || {};
    meta.sync.chats = meta.sync.chats || {};
    for (const c of conversas || []) {
      const old = meta.sync.chats[c.key];
      if (old && !!old.on === !!c.on && old.title === c.title) continue;
      if (!old && !c.on) continue;
      meta.sync.chats[c.key] = { ...(old || {}), key: c.key, title: c.title, kind: c.kind, ref: c.ref, on: !!c.on, at: Date.now() };
    }
    if (auto !== undefined) { this.config.syncAuto = !!auto; this.saveConfig(this.config); }
    this.index.changed();
    return this._syncInfo();
  }

  /** Kontrola indeksu bez importowania rozmów i bez kasowania wiadomości w Telegramie. */
  verificarIndice() {
    if (this._audit) return this._audit;
    if (this._sync) return Promise.reject(new Error('Poczekaj na zakończenie synchronizacji.'));
    const tg = this.tg, accountId = this.user?.id;
    if (!tg || !tg.peer || !accountId) return Promise.reject(new Error('Najpierw połącz się z Telegramem.'));
    let check;
    const guard = () => {
      if (this.tg !== tg || this._parando || this.user?.id !== accountId || !tg.peer) throw new Error('Kontrola przerwana. Indeks pozostawiono bez zmian.');
      if (!check?.()) throw this._indexError();
    };
    this._indexAuditState = { running: true, checked: 0, total: 0 };
    this._emit();
    this._audit = this._serial(async () => {
      try {
        check=await this._indexCheck(); guard();
        const result = await auditIndex(this.index, tg, {
          accountId,
          beforeCommit: async()=>{if(!await this._checkAgain(check))throw this._indexError();},
          check: guard,
          progress: p => { this._indexAuditState = { running: true, ...p }; this._emit(); },
        });
        this._indexAuditState = { running: false, result };
        this.log('Kontrola indeksu zakończona. Sprawdzone wiadomości:', result.checkedMessages, 'usunięte wpisy:', result.removedFiles, 'pominięte pliki:', result.skippedFiles);
        if (result.backup) this.log('Kopia indeksu sprzed kontroli:', result.backup);
        return result;
      } catch (e) {
        const details = e.errorMessage || e.message || String(e);
        const seconds = Number(e.seconds || details.match(/FLOOD_WAIT_(\d+)/i)?.[1]);
        const wait = /FLOOD/i.test(details) ? (seconds > 0 ? ' Telegram wymaga odczekania ' + seconds + ' s.' : ' Telegram ograniczył liczbę zapytań. Spróbuj później.') : '';
        this._indexAuditState = { running: false, error: 'Kontrola nie została ukończona. Indeks nie został oczyszczony.' + wait };
        this.log(this._indexAuditState.error, wait ? '' : details);
        throw new Error(this._indexAuditState.error + (wait ? '' : ' ' + details));
      } finally { this._audit = null; this._emit(); }
    });
    return this._audit;
  }

  /** Traz para a unidade os arquivos novos das conversas marcadas. */
  sincronizar({manual=false}={}) {
    if (this._audit) return Promise.reject(new Error('Poczekaj na zakończenie kontroli indeksu.'));
    if (this._sync) return this._sync;
    this._sync = (async () => {
      try {
        const initial=await this._indexCheck();
        const defer=()=>{if(manual)throw this._indexError();return null;};
        if(!initial())return defer();
        await this.buscarMudancas({manual}).catch((e) => {if(manual)throw e;this.log('Nie udało się pobrać zmian:', e.message);});
        if(!initial())return defer();
        await this.cicloPastas(true).catch((e) => this.log('Foldery:', e.errorMessage || e.message));
        return await this._serial(async()=>{
        if(!await this._checkAgain(initial))return defer();
        const chats = Object.values(this.index.meta.sync?.chats || {}).filter((c) => c.on);
        if (!chats.length) { this.index.meta.sync = this.index.meta.sync || {}; this.index.meta.sync.ultimo = Date.now(); this.index.changed(); return 0; }
        this.log(`Synchronizacja rozmów: ${chats.length}...`);
        this._emit();
        const n = await importarConversas(this.tg, this.index, chats, {
          log: this.log,
          progresso: (pr) => { this._syncProg = pr; this._emit(); },
          cancelado: () => !initial(),
        });
        if(!await this._checkAgain(initial))return defer();
        this.index.meta.sync.ultimo = Date.now();
        this.index.changed();
        this.log(`Synchronizacja zakończona: nowych plików: ${n} (folder Telegram).`);
        return n;
        });
      } catch (e) {
        this.log('Błąd synchronizacji:', e.errorMessage || e.message);
        throw e;
      } finally { this._sync = null; this._syncProg = null; this._emit(); }
    })();
    return this._sync;
  }

  _iniciarTimers() {
    this._pararTimers();
    this._parando = false;
    this._tIndexGuard=setInterval(()=>this._guard().refresh().catch(()=>{}),1500);
    this._tIndexGuard.unref?.();
    this._guard().refresh().catch(()=>{});
    this._tBusca = setInterval(() => { if (!this._sync && !this._audit) this.buscarMudancas().catch((e) => this.log('Nie udało się pobrać zmian:', e.message)); }, 60 * 1000);
    // sincronização automática: a cada X minutos ou todo dia num horário (Sincronizar > agenda)
    this._inicioTimers = Date.now();
    const auto = () => {
      const prox = this._proximaSync();
      if (prox === null || Date.now() < prox || this._sync || this._audit || !this._syncInfo().marcadas) return;
      if(this._guard().reason())return;
      this.sincronizar().then(n=>{if(n!==null)this._ultimaAuto=Date.now();}).catch(() => {});
    };
    this._tSync = setInterval(auto, 30 * 1000);
    this._tSync1 = setTimeout(auto, 21 * 1000);
    const pastas = () => { if (!this._sync && !this._audit) this.cicloPastas(false).catch((e) => this.log('Foldery:', e.errorMessage || e.message)); };
    this._tPastas = setInterval(pastas, 2 * 60 * 1000);
    this._tPastas1 = setTimeout(pastas, 10 * 1000);
  }

  /** Pastas = canais: cria canais de pastas novas, detecta canais novos, traz o que chegou nos canais. */
  cicloPastas(completo) {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return;
      // FIX12 diagnostic mode: direct uploads still create channels via canalPara.
      // No automatic forwarding, renaming or deletion based on channel discovery.
      if (this.safeTransfers) return;
      const meta = this.index.meta;
      if (!meta.pastasMigradas) { // versões antigas: as pastas que já existiam também ganham canal
        for (const n of this.index.list('/')) if (n.type === 'dir') { const t = this.pastas.topo(n.path); if (t) this.pastas.pendentes.add(t); }
        meta.pastasMigradas = true;
        this.index.changed();
      }
      await this.pastas.processarPendentes();
      await this.pastas.detectar();
      await this.pastas.importar();
      // Automatic synchronization imports new references only. The explicit FIX4 audit verifies deletions safely.
      this._emit();
    });
  }

  async reativarPasta(chave) {
    const check=await this._indexCheck();
    if(!check()||this._sync||this._audit||this._backingUp)throw this._indexError();
    const e = this.pastas.reativar(chave);
    this.log(`Folder ${e.path} przywrócono na dysku (kanał „${e.title}”).`);
    this.cicloPastas(false).catch(() => {});
    return this._syncInfo();
  }

  /** Apaga do Telegram as mensagens que nenhum arquivo usa mais (só nos canais do TeleDisco). */
  async apagarOrfas(partes) { if (this.server && partes && partes.length) await this.server._deleteOrphans(partes); }

  _pararTimers() {
    this._parando = true;
    clearInterval(this._tIndexGuard); clearInterval(this._tBusca); clearInterval(this._tSync); clearTimeout(this._tSync1); clearInterval(this._tPastas); clearTimeout(this._tPastas1);
  }

  async _startServer() {
    if (this.server) return;
    this.token = crypto.randomBytes(24).toString('hex');
    const pa = this.pastas;
    this.server = new DriveServer({
      index: this.index, storage: this.tg, preserveMessages: this.safeTransfers, tmpDir: () => path.join(this._pastaCache(), 'dw11-upload'), token: this.token, log: this.log, onActivity: () => this._emit(), onOperation: (...a) => this.recordOperation(...a),
      ganchos: { chaveCifra: () => (this.config.cifrar && this.tg && this.tg.chave) || null, podeAbrirCifrado: () => !!(this.tg && this.tg.chave), canalPara: (p) => pa.canalPara(p), aoCriarPasta: (p) => pa.aoCriarPasta(p), aoMover: (a, b, c) => pa.aoMover(a, b, c), antesDeApagar: (p) => pa.antesDeApagar(p), aoListar: (arqs) => { if (this.tg && this.config.miniaturas !== false) this.tg.preaquecer(arqs); this.miniaturas.priorizar(arqs); } },
    });
    await this.server.listen(0);
    this.log('Serwer lokalny gotowy na porcie', this.server.port);
    this.log('FIX12 TEST: ochrona wiadomości, bez automatycznego przenoszenia kanałów; używaj tylko jednego klienta.');
  }

  async mount(letter) {
    if (!this.server) throw new Error('Najpierw połącz się z Telegramem.');
    if (this.mounter.letter) return this.state();
    if (letter) { this.config.letter = letter; this.saveConfig(this.config); }
    else {
      // automático: usa a letra salva (padrão T) ou a primeira livre a partir do fim
      const livres = await freeLetters();
      const pref = this.config.letter || 'T';
      if (!livres.includes(pref) && livres.length) { this.config.letter = livres.includes('T') ? 'T' : livres[livres.length - 1]; this.saveConfig(this.config); }
    }
    const r = await this.mounter.mount({ letter: this.config.letter || 'T', port: this.server.port, token: this.token, label: 'TeleDisco', cacheSizeGB: this.config.cacheSizeGB, comCache: this.modoEnvio() === 'cache' });
    this.status = 'montado';
    if (r.mode === 'rclone' && this.config.miniaturas !== false) this.miniaturas.iniciar();
    this._limparDisco(r.mode === 'rclone');
    this.log(`Dysk ${r.letter}: zamontowany (${r.mode === 'rclone' ? 'tryb pełny' : 'tryb natywny'}).`);
    this._emit();
    return this.state();
  }

  /** Libera espaço: caches antigos do rclone e arquivos temporários de versões anteriores. */
  async _limparDisco(emUso) {
    try {
      // no modo com cache, a pasta da montagem atual é a mais nova: mantém só ela
      let manter = null;
      if (emUso) {
        const d = path.join(this.mounter.cacheDir, 'vfs');
        const ps = await fs.promises.readdir(d).catch(() => []);
        let maior = 0;
        for (const p of ps) { const st = await fs.promises.stat(path.join(d, p)).catch(() => null); if (st && st.mtimeMs > maior) { maior = st.mtimeMs; manter = p; } }
      }
      const dirs = new Set([path.join(this.mounter.cacheDir), path.join(this.dataDir, 'cache')]);
      let total = { apagados: 0, bytes: 0, mantidas: 0 };
      for (const d of dirs) { const r = await limparCacheAntigo(d, manter); total.apagados += r.apagados; total.bytes += r.bytes; total.mantidas += r.mantidas; }
      if (total.apagados) this.log(`Zwolniono miejsce na dysku: ${(total.bytes / 1073741824).toFixed(1).replace('.', ',')} GB starej pamięci podręcznej.`);
      if (total.mantidas) this.log(`Pozostawiono foldery starej pamięci podręcznej z niezakończonymi transferami: ${total.mantidas}.`);
      await fs.promises.rm(path.join(this.dataDir, 'temp'), { recursive: true, force: true }).catch(() => {});
    } catch (e) { this.log('Nie udało się wyczyścić starej pamięci podręcznej:', e.message); }
  }

  async unmount() {
    this.miniaturas.parar();
    await this.mounter.unmount();
    if (this.status === 'montado') this.status = 'conectado';
    this.log('Dysk odmontowany.');
    this._emit();
  }

  async limparPrevias() {
    if (this.tg && this.tg.previas) await this.tg.previas.limpar();
    this.log('Pamięć podręczna odczytu wyczyszczona.');
    this._emit();
  }

  /** Liga/desliga o pré-carregamento de ícones e miniaturas. */
  setMiniaturas(ligado) {
    this.config.miniaturas = !!ligado;
    this.saveConfig(this.config);
    if (!ligado) { this.miniaturas.parar(); this.tg?.pausePreviews?.(60000); }
    else if (this.mounter.mode === 'rclone') this.miniaturas.iniciar(2000);
    this._emit();
  }

  setCacheSize(gb) {
    this.config.cacheSizeGB = Math.max(1, Math.min(500, Number(gb) || 10));
    this.saveConfig(this.config);
    this._emit();
  }

  /**
   * Opções de cache/envio. Devolve true se a unidade precisa ser remontada para valer.
   * modoEnvio: 'cache' (domyślny, pełna pamięć podręczna) | 'direto' (opcjonalny, pamięć podręczna tylko zapisu).
   */
  setOpcoesCache({ modoEnvio, cachePreviasMB, pastaCache }) {
    let remontar = false;
    if (modoEnvio !== undefined) {
      const m = modoEnvio === 'direto' ? 'direto' : 'cache';
      if (this.modoEnvio() !== m) remontar = true;
      this.config.modoEnvio = m;
    }
    if (pastaCache !== undefined) {
      const nova = pastaCache ? String(pastaCache) : '';
      if ((this.config.pastaCache || '') !== nova) {
        if (nova) fs.mkdirSync(nova, { recursive: true });
        this.config.pastaCache = nova || undefined;
        this.mounter.cacheDir = path.join(this._pastaCache(), 'cache');
        if (this.tg && this.tg.previas) { this.tg.previas.limpar().catch(() => {}); }
        remontar = true;
        this._trocarPrevias = true;
      }
    }
    if (cachePreviasMB !== undefined) {
      this.config.cachePreviasMB = Math.max(0, Math.min(100 * 1024, Math.round(Number(cachePreviasMB) || 0)));
      this._trocarPrevias = true;
    }
    this.saveConfig(this.config);
    if (this._trocarPrevias && this.tg) {
      this._trocarPrevias = false;
      const { Previas } = require('./previas');
      const lim = this._limitePrevias();
      if (lim <= 0) { if (this.tg.previas) this.tg.previas.limpar().catch(() => {}); this.tg.previas = null; }
      else {
        const dir = path.join(this._pastaCache(), 'previas');
        if (!this.tg.previas || this.tg.previas.dir !== dir) this.tg.previas = new Previas(dir, lim * 1024 * 1024);
        else { this.tg.previas.limite = lim * 1024 * 1024; this.tg.previas.pronto.then(() => this.tg.previas.total > this.tg.previas.limite && this.tg.previas._enxugar()).catch(() => {}); }
      }
    }
    this._emit();
    return remontar && !!this.mounter.letter;
  }

  _scheduleBackup() {
    this._backupDirty = true;
    clearTimeout(this._backupTimer);
    this._backupTimer = setTimeout(() => {
      this._backupTimer = null;
      this.backupNow().catch(e => this.log('Błąd zapisywania kopii indeksu:', e.message));
    }, 30000);
    this._backupTimer.unref?.();
  }

  backupNow({manual=false,allowStopping=false}={}) {
    if (!this.tg || !this.tg.peer) return Promise.resolve();
    if (manual && (this._guard().reason() || this._sync || this._audit || this._backingUp)) return Promise.reject(this._indexError());
    if (this._backingUp) return this._backupPromise || Promise.resolve();
    this._backingUp = true;
    this._emit();
    clearTimeout(this._backupTimer); this._backupTimer = null;
    this._backupPromise = this._serial(async () => {
      const check=await this._indexCheck({allowStopping});
      const defer=()=>{this._backupDirty=true;if(manual)throw this._indexError();return false;};
      if(!check())return defer();
      const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
      if(!await this._checkAgain(check))return defer();
      if (this.config.lastBackupMsgId && !remoto) throw new Error('Nie można potwierdzić ostatniego indeksu.');
      if (remoto && !remoto.igual) this._aplicarRemoto(remoto);
      this._localIndexBackup();
      const json = dw.clone(this.index.toJSON());
      this._backupDirty = false;
      const id = await this.tg.backupIndex(json);
      if (typeof this.tg.confirmIndexBackup === 'function') await this.tg.confirmIndexBackup(id, json);
      this._gravarBase(json);
      this.config.lastBackupMsgId = id;
      this.saveConfig(this.config);
      // Do not delete earlier snapshots or cancel a timer scheduled during upload.
      this.log('Indeks zapisany w Telegramie (wersja', json.rev + ').');
      return true;
    }).catch(e => { this._backupDirty = true; throw e; }).finally(() => {
      this._backingUp = false;
      this._backupPromise = null;
      this._emit();
      if (this._backupDirty && !this._parando) this._scheduleBackup();
    });
    return this._backupPromise;
  }

  async logout() {
    await this.shutdown();
    if (this.tg) { await this.tg.connect().catch(() => {}); await this.tg.logout(); await this.tg.disconnect(); }
    this.config.session = ''; this.config.channel = null; this.config.lastBackupMsgId = null; this.config.chaveCifra = ''; this.config.cifrar = false;
    if (this.tg) this.tg.chave = null;
    this.saveConfig(this.config);
    try { fs.rmSync(path.join(this.dataDir, 'indice.json'), { force: true }); } catch {}
    try { fs.rmSync(this._arqBase(), { force: true }); } catch {}
    this.index._reset();
    this.user = null; this.status = 'desconectado';
    this._emit();
  }

  async shutdown() {
    this._pararTimers();
    this.miniaturas.parar();
    await this.mounter.unmount().catch(() => {});
    if (this._backupPromise) await this._backupPromise.catch(() => {});
    if (this.index.rev && (this._backupTimer || this._backupDirty)) { clearTimeout(this._backupTimer); this._backupTimer = null; await this.backupNow({allowStopping:true}).catch(() => {}); }
    try { this.index.saveNow(); } catch {}
    if (this.server) { await this.server.close(); this.server = null; }
    if (this.status === 'montado') this.status = 'conectado';
  }
}

module.exports = { Engine, normalizaTelefone };

