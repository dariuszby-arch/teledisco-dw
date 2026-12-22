'use strict';
// Servidor WebDAV local (127.0.0.1) que expõe o índice + Telegram como sistema de arquivos.
// O rclone (com WinFsp) monta este servidor como letra de unidade no Windows.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { classicUpload } = require('./classic-upload');
const crypto = require('crypto');
const { norm, parentOf, baseOf, keyOf, tagParte: tagMsg } = require('./index-store');

const PART_SIZE = 1900 * 1024 * 1024; // abaixo do limite de 2 GB por arquivo do Telegram
const FAKE_TOTAL = 1024 ** 5; // 1 PB: o Windows mostra a unidade como "infinita"

const esc = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const hrefOf = (p, isDir) => {
  const enc = p.split('/').map((s) => encodeURIComponent(s)).join('/');
  return isDir && !enc.endsWith('/') ? enc + '/' : enc;
};

const MIME = { '.txt': 'text/plain', '.html': 'text/html', '.json': 'application/json', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.mp3': 'audio/mpeg', '.pdf': 'application/pdf', '.zip': 'application/zip' };

const tagParte = (x) => (x.chat ? `${x.chat.type[0]}${x.chat.id || ''}.${x.msgId}` : x.msgId);

class DriveServer {
  /**
   * @param {object} o
   * @param {import('./index-store').IndexStore} o.index
   * @param {object} o.storage  backend com uploadFile/readRange/deleteMessages
   * @param {string|function} [o.tmpDir] pasta local de preparação dos envios
   * @param {string} [o.token]  token Bearer exigido (rclone envia)
   */
  constructor({ index, storage, tmpDir, token, log, onActivity, onOperation, ganchos, preserveMessages = false, mutationBlocked = () => false }) {
    this.index = index;
    this.preserveMessages = preserveMessages;
    this.uploadPaths = new Set();
    this.mutations=0;
    this.mutationBlocked=mutationBlocked;
    this.ganchos = ganchos || {}; // canalPara, aoCriarPasta, aoMover, antesDeApagar (pastas = canais)
    this.storage = storage;
    this.tmpDir = tmpDir || path.join(os.tmpdir(), 'teledisco-dw11');
    this.token = token || null;
    this.log = log || (() => {});
    this.onActivity = onActivity || (() => {});
    this.onOperation = onOperation || (() => {});
    this.server = null;
    this.port = 0;
    this.carenciaApagar = 2 * 60 * 1000; // versão antiga de um arquivo substituído: apaga depois de 2 min
    this.readIdleMs=30000; // per chunk; continuous long transfers are not time-limited
    this.active = new Map(); // id -> {type, name, done, total}
  }

  listen(port = 0) {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this._handle(req, res).catch((e) => this._fail(res, e)));
      this.server.requestTimeout = 0;
      this.server.headersTimeout = 60000;
      this.server.keepAliveTimeout = 30000;
      this.server.on('error', reject);
      this.server.listen(port, '127.0.0.1', () => { this.port = this.server.address().port; resolve(this.port); });
    });
  }

  close() { return new Promise((r) => (this.server ? this.server.close(() => r()) : r())); }

  _fail(res, e) {
    const map = { ENOENT: 404, EEXIST: 412, EISDIR: 405, ENOTDIR: 409, EPERM: 403, EACCES: 403, EINVAL: 400 };
    const code = map[e.code] || 500;
    if (code === 500) this.log('Błąd:', e.stack || e.message);
    if (!res.headersSent) { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); }
    res.end(String(e.message || e));
  }

  _track(type, name, total) {
    const id = crypto.randomBytes(4).toString('hex');
    const t = { id, type, name, done: 0, total, started: Date.now() };
    this.active.set(id, t);
    this.onActivity();
    return t;
  }
  _untrack(t) { this.active.delete(t.id); this.onActivity(); }

  _pathOf(req) {
    const u = new URL(req.url, 'http://x');
    let p;
    try { p = decodeURIComponent(u.pathname); } catch { p = u.pathname; }
    return norm(p);
  }

  async _handle(req, res) {
    if (this.token) {
      const auth = req.headers.authorization || '';
      if (auth !== `Bearer ${this.token}`) { res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }); return res.end(); }
    }
    const mutating=['PUT','DELETE','MKCOL','MOVE','COPY','PROPPATCH','LOCK','UNLOCK'].includes(req.method);
    if(mutating && this.mutationBlocked()){req.resume();res.writeHead(503,{'Retry-After':'3'});return res.end('Trwa chroniona operacja indeksu. Ponów zapis.');}
    if(mutating){this.mutations++;this.onActivity();}
    try {
    const p = this._pathOf(req);
    res.setHeader('DAV', '1,2');
    res.setHeader('MS-Author-Via', 'DAV');
    switch (req.method) {
      case 'OPTIONS':
        res.writeHead(200, { Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE, COPY, LOCK, UNLOCK' });
        return res.end();
      case 'PROPFIND': return this._propfind(req, res, p);
      case 'PROPPATCH': return await this._proppatch(req, res, p);
      case 'GET': case 'HEAD': return this._get(req, res, p);
      case 'PUT': {
        const key = keyOf(p);
        if (this.uploadPaths.has(key)) { req.resume(); res.writeHead(409); return res.end('Trwa już zapis do tego pliku'); }
        this.uploadPaths.add(key);
        try { return await this._put(req, res, p); }
        finally { this.uploadPaths.delete(key); }
      }
      case 'DELETE': if (this.preserveMessages && this._uploadConflict(p)) {req.resume();res.writeHead(409);return res.end('Trwa zapis plików w tym folderze');} return await this._delete(req, res, p);
      case 'MKCOL': return await this._mkcol(req, res, p);
      case 'MOVE': case 'COPY': return await this._moveCopy(req, res, p);
      case 'LOCK': return await this._lock(req, res, p);
      case 'UNLOCK': res.writeHead(204); return res.end();
      default: res.writeHead(405); return res.end();
    }
    } finally {if(mutating){this.mutations--;this.onActivity();}}
  }

  _uploadConflict(p) {
    const k=keyOf(p);
    return [...this.uploadPaths].some(x => x===k || x.startsWith(k+'/') || k.startsWith(x+'/'));
  }

  _readBody(req) {
    return new Promise((resolve) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => resolve(Buffer.concat(ch).toString('utf8'))); });
  }

  _propXml(node) {
    const isDir = node.type === 'dir';
    const mtime = new Date(node.mtime || Date.now()).toUTCString();
    const ctime = new Date(node.ctime || node.mtime || Date.now()).toISOString();
    const name = node.path === '/' ? 'TeleDisco' : baseOf(node.path);
    let props = `<D:displayname>${esc(name)}</D:displayname><D:getlastmodified>${mtime}</D:getlastmodified><D:creationdate>${ctime}</D:creationdate>`;
    if (isDir) {
      props += '<D:resourcetype><D:collection/></D:resourcetype>';
      if (node.path === '/') {
        const used = this.index.stats().bytes;
        props += `<D:quota-used-bytes>${used}</D:quota-used-bytes><D:quota-available-bytes>${FAKE_TOTAL - used}</D:quota-available-bytes>`;
      }
    } else {
      const ext = path.extname(node.path).toLowerCase();
      props += `<D:resourcetype/><D:getcontentlength>${node.size || 0}</D:getcontentlength><D:getcontenttype>${MIME[ext] || 'application/octet-stream'}</D:getcontenttype><D:getetag>"${(node.parts || []).map(tagParte).join('-')}-${node.size}"</D:getetag>`;
    }
    props += '<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>';
    return `<D:response><D:href>${esc(hrefOf(node.path, isDir))}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
  }

  async _propfind(req, res, p) {
    await this._readBody(req);
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); return res.end(); }
    const depth = req.headers.depth === '0' ? 0 : 1;
    let xml = '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">';
    xml += this._propXml(node);
    if (depth > 0 && node.type === 'dir') {
      const filhos = this.index.list(p);
      for (const c of filhos) xml += this._propXml(c);
      if (this.ganchos.aoListar) { try { this.ganchos.aoListar(filhos.filter((c) => c.type === 'file')); } catch {} }
    }
    xml += '</D:multistatus>';
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(xml);
  }

  async _proppatch(req, res, p) {
    const body = await this._readBody(req);
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); return res.end(); }
    // Aceita (e ignora) propriedades do Windows, respondendo OK para cada uma
    const names = [...body.matchAll(/<(?:[\w-]+:)?(Win32\w+|getlastmodified|[\w-]+)\s*(?:xmlns[^>]*)?>/g)].map((m) => m[1]).filter((n) => !['propertyupdate', 'set', 'prop', 'remove'].includes(n));
    const props = [...new Set(names)].map((n) => `<Z:${n} xmlns:Z="urn:schemas-microsoft-com:"/>`).join('');
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${esc(hrefOf(node.path, node.type === 'dir'))}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`);
  }

  async _get(req, res, p) {
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); return res.end(); }
    if (node.type === 'dir') {
      const items = this.index.list(p).map((c) => `<li><a href="${esc(hrefOf(c.path, c.type === 'dir'))}">${esc(baseOf(c.path))}${c.type === 'dir' ? '/' : ''}</a></li>`).join('');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(req.method === 'HEAD' ? '' : `<!doctype html><meta charset="utf-8"><h3>${esc(node.path)}</h3><ul>${items}</ul>`);
    }
    const size = node.size || 0;
    let start = 0, end = size - 1, status = 200;
    const range = req.headers.range;
    if (range && size > 0) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (m) {
        if (m[1] === '') { start = Math.max(size - Number(m[2]), 0); }
        else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), size - 1); }
        if (start >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
        status = 206;
      }
    }
    if ((node.parts || []).some((x) => x.cx) && this.ganchos.podeAbrirCifrado && !this.ganchos.podeAbrirCifrado()) {
      this.log('Zaszyfrowany plik bez hasła na tym komputerze:', node.path, '(wpisz hasło w Ustawienia > Szyfrowanie)');
      res.writeHead(403); return res.end('Zaszyfrowany plik: brak hasła szyfrowania na tym komputerze');
    }
    const ext = path.extname(node.path).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': size === 0 ? 0 : end - start + 1,
      'Accept-Ranges': 'bytes',
      'Last-Modified': new Date(node.mtime).toUTCString(),
      ETag: `"${(node.parts || []).map(tagParte).join('-')}-${size}"`,
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    if (req.method === 'HEAD' || size === 0) { res.writeHead(status,headers); return res.end(); }

    const t = this._track('baixando', baseOf(node.path), end - start + 1);
    t.readTags=(node.parts || []).map(tagMsg);
    let aborted = false, rejectClose;
    const closed=new Promise((_,reject)=>{rejectClose=reject;});
    closed.catch(()=>{});
    const onClose=()=>{aborted=true;rejectClose(Object.assign(new Error('Odczyt przerwany przez klienta.'),{code:'ECANCELED'}));};
    res.once('close',onClose);
    const next=async iterator=>{
      let timeout;
      try {
        return await Promise.race([iterator.next(),closed,new Promise((_,reject)=>{
          timeout=setTimeout(()=>reject(Object.assign(new Error('Brak danych z Telegrama przez '+this.readIdleMs/1000+' s.'),{code:'ETIMEDOUT'})),this.readIdleMs);
        })]);
      } finally {clearTimeout(timeout);}
    };
    let iterator;
    try {
      let partStart = 0;
      for (const part of node.parts || []) {
        const partEnd = partStart + part.size - 1;
        if (partEnd >= start && partStart <= end) {
          const s = Math.max(start, partStart) - partStart;
          const e = Math.min(end, partEnd) - partStart;
          iterator=this.storage.readRange(part,s,e)[Symbol.asyncIterator]();
          while(!aborted) {
            const item=await next(iterator);
            if(item.done)break;
            const buf=item.value;
            if(!Buffer.isBuffer(buf) || t.done+buf.length>t.total)throw new Error('Niepoprawny rozmiar danych Telegrama.');
            if(!buf.length)continue;
            if(!res.headersSent)res.writeHead(status,headers);
            t.done += buf.length;
            if (Date.now() - (t.aviso || 0) > 1000) { t.aviso = Date.now(); this.onActivity(); }
            if (!res.write(buf)) await Promise.race([closed,new Promise(resolve=>res.once('drain',resolve))]);
          }
          iterator=null;
        }
        if(aborted)break;
        partStart += part.size;
      }
      if(!aborted && t.done!==t.total)throw new Error('Brak pełnych danych: '+t.done+' z '+t.total+' bajtów.');
      if(!aborted)res.end();
    } catch (e) {
      if(e.code!=='ECANCELED') {
        this.log('Błąd odczytu', node.path, '['+start+'-'+end+']', e.message);
        // No misleading successful HTTP response with incomplete Content-Length.
        if(!res.headersSent && !res.destroyed) {
          res.writeHead(e.code==='ENOENT'?404:e.code==='ETIMEDOUT'?504:502,{'Content-Type':'text/plain; charset=utf-8','Connection':'close'});
          res.end(e.message);
        } else if(!res.destroyed)res.destroy(e);
      }
    } finally {
      if(iterator?.return)Promise.resolve(iterator.return()).catch(()=>{});
      res.off('close',onClose);
      this._untrack(t);
    }
  }

  async _put(req, res, p) {
    if (p === '/') { res.writeHead(405); return res.end(); }
    const parent = this.index.get(parentOf(p));
    if (!parent || parent.type !== 'dir') { await this._readBody(req); res.writeHead(409); return res.end('Folder nadrzędny nie istnieje'); }
    const existing = this.index.get(p);
    if (existing && existing.type === 'dir') { await this._readBody(req); res.writeHead(405); return res.end(); }

    // FIX11: cada parte é preparada em arquivo local e enviada por GramJS (8 workers).
    // Arquivos acima de 1,9 GB viram várias mensagens (limite de 2 GB por arquivo do Telegram).
    const name = baseOf(p);
    const cl = req.headers['content-length'];
    const total = cl !== undefined && /^\d+$/.test(cl) ? Number(cl) : null;
    const nPartes = total !== null ? Math.max(1, Math.ceil(total / PART_SIZE)) : null;
    const chave = this.ganchos.chaveCifra ? this.ganchos.chaveCifra() : null;
    const parts = [];
    const t = this._track('enviando', name, total || 0);
    let ref = null, envio = null, noEnvio = 0, enviadoAntes = 0;
    try {
      ref = this.ganchos.canalPara ? await this.ganchos.canalPara(p) : null;
      const abrir = async () => {
        const i = parts.length;
        const tam = total !== null ? Math.min(PART_SIZE, total - i * PART_SIZE) : null;
        const multi = nPartes === null ? null : nPartes > 1;
        const nomeTg = chave ? `${crypto.randomBytes(8).toString('hex')}.tdc` : (multi || (multi === null && i > 0) ? `${name}.parte${String(i + 1).padStart(3, '0')}` : name);
        envio = await classicUpload({ storage: this.storage, tmpDir: typeof this.tmpDir === 'function' ? this.tmpDir() : this.tmpDir, name: nomeTg, size: tam, ref, key: chave, log: this.log, onProgress: (n) => { t.done = enviadoAntes + n; if (Date.now() - (t.aviso || 0) > 1000) { t.aviso = Date.now(); this.onActivity(); } } });
        noEnvio = 0;
      };
      const fechar = async () => {
        const i = parts.length;
        const caption = chave ? '🔒 Xerife TeleDisco (arquivo cifrado)' : `📁 ${p}${nPartes > 1 || (nPartes === null && i > 0) ? ` (parte ${i + 1}${nPartes ? '/' + nPartes : ''})` : ''}`;
        const r = await envio.concluir(caption);
        enviadoAntes += r.size;
        t.done = enviadoAntes;
        const x = ref ? { msgId: r.msgId, size: r.size, chat: ref, dono: true } : { msgId: r.msgId, size: r.size };
        if (r.cx) x.cx = r.cx;
        parts.push(x);
        envio = null;
      };
      let fim = false;
      req.on('aborted', () => { fim = true; });
      for await (let chunk of req) {
        while (chunk.length) {
          if (!envio) await abrir();
          const take = Math.min(chunk.length, PART_SIZE - noEnvio);
          await envio.escrever(chunk.subarray(0, take));
          noEnvio += take;
          chunk = chunk.subarray(take);
          if (noEnvio >= PART_SIZE) await fechar();
        }
      }
      if (fim || req.aborted) throw new Error('Wysyłanie anulowane');
      if (envio && noEnvio > 0) await fechar();
      if (fim || req.aborted) throw new Error('Wysyłanie anulowane');
      const recebido = parts.reduce((a, x) => a + x.size, 0);
      if (total !== null && recebido !== total) throw new Error(`Niepełne wysyłanie (${recebido} z ${total} bajtów)`);
    } catch (e) {
      if (envio) await envio.cancelar();
      // desfaz o que já subiu
      if (parts.length) { require('./dw6').retire(this.index.meta, parts); this.index.changed(); if (!this.preserveMessages) this.storage.deleteMessages(parts.map((x) => x.msgId), ref).catch(() => {}); }
      this.onOperation('Błąd wysyłania', p);
      this._untrack(t);
      throw e;
    }
    this._untrack(t);

    // grava no índice e apaga a versão antiga (se ninguém mais usa)
    const size = parts.reduce((a, x) => a + x.size, 0);
    const old = this.index.putFile(p, { size, parts });
    if (this.preserveMessages) this.index.saveNow();
    const seg = Math.max((Date.now() - t.started) / 1000, 0.1);
    this.log(`Wysłano do Telegrama: ${p} (${(size / 1048576).toFixed(1).replace('.', ',')} MB w ${Math.round(seg)} s${chave ? ', zaszyfrowano' : ''})`);
    this.onOperation(existing ? 'Nadpisano' : 'Wysłano', p, '', size);
    await this._deleteOrphans(old, this.carenciaApagar);
    res.writeHead(existing ? 204 : 201);
    res.end();
  }

  /**
   * Apaga do Telegram as mensagens que nenhum arquivo usa mais. Com 'carencia' (ms), espera antes:
   * se alguém ainda está lendo a versão antiga (ou dois envios do mesmo arquivo se cruzaram), nada quebra.
   */
  async _deleteOrphans(parts, carencia) {
    if (!parts || !parts.length) return;
    if (this.preserveMessages) {this.log('FIX12: zachowano wiadomości źródłowe ('+parts.length+').');return {deleted:0,errors:0};}
    if (carencia) { const t = setTimeout(() => this._deleteOrphans(parts).catch(() => {}), carencia); if (t.unref) t.unref(); return; }
    const used = this.index.usedTags();
    for(const t of this.active.values())for(const tag of t.readTags||[])used.add(tag);
    // apaga só mensagens dos canais do TeleDisco (principal e pastas); conversas importadas nunca são apagadas
    const grupos = new Map();
    for (const x of parts) {
      if (x.chat && (!x.dono || x.chat.type!=='channel')) continue;
      if (used.has(tagMsg(x))) continue;
      const k = x.chat ? JSON.stringify(x.chat) : '';
      if (!grupos.has(k)) grupos.set(k, new Set());
      grupos.get(k).add(x.msgId);
    }
    let errors=0, deleted=0;
    for (const [k, ids] of grupos) {
      try { await this.storage.deleteMessages([...ids], k ? JSON.parse(k) : null); deleted += ids.size; } catch (e) { errors++; this.log('Nie udało się usunąć starych wiadomości', e.message); }
    }
    return {deleted, errors};
  }

  async _delete(req, res, p) {
    if (!this.index.get(p) || p === '/') throw Object.assign(new Error('Nie znaleziono elementu do usunięcia'), {code:'ENOENT'});
    const manter = this.ganchos.antesDeApagar ? this.ganchos.antesDeApagar(p) : false;
    // FIX9: permanent deletion, as in FIX5. Never add new records to the old trash.
    // Existing legacy trash references remain protected by usedTags().
    const removed = this.index.remove(p, {remember: !manter});
    this.index.saveNow();
    if (!manter) await this._deleteOrphans(removed);
    this.onOperation(manter ? 'Odłączono folder kanału' : 'Usunięto', p);
    res.writeHead(204);
    res.end();
  }

  async _mkcol(req, res, p) {
    await this._readBody(req);
    if (this.index.get(p)) { res.writeHead(405); return res.end(); }
    const parent = this.index.get(parentOf(p));
    if (!parent) { res.writeHead(409); return res.end(); }
    this.index.mkdir(p);
    this.onOperation('Utworzono folder', p);
    if (this.ganchos.aoCriarPasta) this.ganchos.aoCriarPasta(p);
    res.writeHead(201);
    res.end();
  }

  async _moveCopy(req, res, p) {
    const destHeader = req.headers.destination;
    if (!destHeader) { res.writeHead(400); return res.end('Brak nagłówka Destination'); }
    let dest;
    try { dest = norm(decodeURIComponent(new URL(destHeader, 'http://x').pathname)); } catch { res.writeHead(400); return res.end(); }
    if(this.preserveMessages && (this._uploadConflict(p)||this._uploadConflict(dest))){res.writeHead(409);return res.end('Trwa zapis plików w tym folderze');}
    const overwrite = (req.headers.overwrite || 'T').toUpperCase() !== 'F';
    const existed = !!this.index.get(dest);
    const removed = req.method === 'MOVE' ? this.index.move(p, dest, overwrite) : this.index.copy(p, dest, overwrite);
    this.index.saveNow();
    await this._deleteOrphans(removed);
    this.onOperation(req.method === 'MOVE' ? 'Przeniesiono' : 'Skopiowano', p, dest);
    if (this.ganchos.aoMover) this.ganchos.aoMover(p, dest, req.method === 'COPY');
    res.writeHead(existed ? 204 : 201);
    res.end();
  }

  async _lock(req, res, p) {
    await this._readBody(req);
    const token = 'opaquelocktoken:' + crypto.randomUUID();
    if (!this.index.get(p)) {
      // Windows cria arquivo vazio com LOCK antes do PUT
      const parent = this.index.get(parentOf(p));
      if (parent && parent.type === 'dir') this.index.putFile(p, { size: 0, parts: [] });
    }
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Lock-Token': `<${token}>` });
    res.end(`<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth><D:timeout>Second-3600</D:timeout><D:locktoken><D:href>${token}</D:href></D:locktoken></D:activelock></D:lockdiscovery></D:prop>`);
  }
}

module.exports = { DriveServer, PART_SIZE };


