'use strict';
// Índice da unidade: árvore de pastas/arquivos -> mensagens do Telegram.
// Guardado em JSON local e com backup no próprio canal (ver telegram.js).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dw = require('./dw6');

function norm(p) {
  p = String(p || '/').replace(/\\/g, '/');
  const parts = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return '/' + parts.join('/');
}
const keyOf = (p) => norm(p).toLowerCase(); // Windows: nomes sem diferenciar maiúsculas
const parentOf = (p) => { const n = norm(p); const i = n.lastIndexOf('/'); return i <= 0 ? '/' : n.slice(0, i); };
const baseOf = (p) => { const n = norm(p); return n.slice(n.lastIndexOf('/') + 1); };
/** Identifica a mensagem de uma parte: "tdc:12" (canal principal), "c123:45" (canal), "self:9" (Mensagens Salvas)... */
const tagParte = (pt) => (pt.chat ? (pt.chat.type === 'self' ? 'self' : (pt.chat.type === 'channel' ? 'c' : pt.chat.type === 'chat' ? 'g' : 'u') + pt.chat.id) + ':' + pt.msgId : 'tdc:' + pt.msgId);

class IndexStore {
  constructor(file) {
    this.file = file;
    this.nodes = new Map();   // key -> node
    this.children = new Map(); // key da pasta -> Set(key filho)
    this.rev = 0;
    this.onChange = null;
    this._saveTimer = null;
    this._reset();
  }

  _reset() {
    this.nodes.clear(); this.children.clear();
    this.meta = {};
    const now = Date.now();
    this.nodes.set('/', { path: '/', type: 'dir', mtime: now, ctime: now });
    this.children.set('/', new Set());
  }

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.fromJSON(data);
      return true;
    } catch { return false; }
  }

  fromJSON(data) {
    // Build the replacement tree separately. A malformed remote index must never
    // leave the live directory tree half-replaced.
    if (!data || !Array.isArray(data.nodes) || !data.nodes.every(n => n && typeof n.path === 'string' && ['file','dir'].includes(n.type)))
      throw new Error('Nieprawidłowa struktura indeksu.');
    const before = { nodes: this.nodes, children: this.children, meta: this.meta, rev: this.rev };
    this.nodes = new Map(); this.children = new Map();
    try {
      this._reset();
      this.rev = data.rev || 0;
      this.meta = data.meta && typeof data.meta === 'object' ? data.meta : {};
      const list = data.nodes.slice().sort((a, b) => a.path.length - b.path.length);
      const seen = new Set();
      for (const n of list) {
        const k = keyOf(n.path);
        if (k === '/') continue;
        if (seen.has(k)) throw new Error('Powielona ścieżka w indeksie: ' + n.path);
        seen.add(k);
        this._insert(n);
      }
    } catch (e) {
      Object.assign(this, before);
      throw e;
    }
  }

  toJSON() {
    return { app: 'xerife-teledisco', version: 1, rev: this.rev, savedAt: Date.now(), nodes: [...this.nodes.values()], meta: this.meta };
  }

  _insert(node) {
    const k = keyOf(node.path);
    const pk = keyOf(parentOf(node.path));
    if (!this.nodes.has(pk)) this.mkdirp(parentOf(node.path), true);
    this.nodes.set(k, node);
    this.children.get(pk).add(k);
    if (node.type === 'dir' && !this.children.has(k)) this.children.set(k, new Set());
  }

  changed() {
    this.rev++;
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow(), 500);
    if (this.onChange) this.onChange();
  }

  saveNow() {
    clearTimeout(this._saveTimer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.toJSON()));
    fs.renameSync(tmp, this.file);
  }

  get(p) { return this.nodes.get(keyOf(p)) || null; }

  list(p) {
    const set = this.children.get(keyOf(p));
    if (!set) return [];
    return [...set].map((k) => this.nodes.get(k)).filter(Boolean);
  }

  mkdirp(p, silent) {
    const n = norm(p);
    if (n === '/') return this.nodes.get('/');
    const existing = this.get(n);
    if (existing) {
      if (existing.type !== 'dir') throw Object.assign(new Error('Plik o tej nazwie już istnieje'), { code: 'ENOTDIR' });
      return existing;
    }
    this.mkdirp(parentOf(n), true);
    const now = Date.now();
    const node = { path: n, type: 'dir', mtime: now, ctime: now };
    this._insert(node);
    if (dw.pathRemoved(this.meta, node)) dw.record(this.meta, node, false);
    if (!silent) this.changed(); else this.rev++;
    return node;
  }

  mkdir(p) {
    const n = norm(p);
    if (this.get(n)) throw Object.assign(new Error('Już istnieje'), { code: 'EEXIST' });
    const parent = this.get(parentOf(n));
    if (!parent || parent.type !== 'dir') throw Object.assign(new Error('Folder nadrzędny nie istnieje'), { code: 'ENOENT' });
    const node = this.mkdirp(n, true);
    this.changed();
    return node;
  }

  /** Grava/atualiza arquivo. Retorna as partes antigas (para apagar no Telegram se ficarem órfãs). */
  putFile(p, { size, parts, mtime }) {
    const n = norm(p);
    const parent = this.get(parentOf(n));
    if (!parent || parent.type !== 'dir') throw Object.assign(new Error('Folder nadrzędny nie istnieje'), { code: 'ENOENT' });
    const old = this.get(n);
    if (old && old.type === 'dir') throw Object.assign(new Error('To jest folder'), { code: 'EISDIR' });
    const now = Date.now();
    const node = { path: old ? old.path : n, type: 'file', size, parts, mtime: mtime || now, ctime: old ? old.ctime : now };
    if (old) {
      if (dw.identity(old) !== dw.identity(node)) { dw.record(this.meta, old, true); dw.retire(this.meta, old.parts); }
      this.nodes.set(keyOf(n), node);
    } else this._insert(node);
    if (dw.pathRemoved(this.meta, node)) dw.record(this.meta, node, false);
    this.changed();
    return old ? old.parts || [] : [];
  }

  /** Remove arquivo ou pasta (recursivo). Retorna todas as partes removidas. */
  remove(p, { remember = true } = {}) {
    const k = keyOf(p);
    if (k === '/') throw Object.assign(new Error('Nie można usunąć katalogu głównego'), { code: 'EPERM' });
    const node = this.nodes.get(k);
    if (!node) throw Object.assign(new Error('Nie znaleziono'), { code: 'ENOENT' });
    const removed = [];
    const walk = (key) => {
      const nd = this.nodes.get(key);
      if (!nd) return;
      if (nd.type === 'dir') for (const c of [...(this.children.get(key) || [])]) walk(c);
      else {
        removed.push(...(nd.parts || []));
        if (remember) dw.retire(this.meta, nd.parts);
      }
      // Explicit detach removes only paths; keep Telegram messages available for explicit recovery.
      dw.record(this.meta, nd, true);
      this.nodes.delete(key);
      this.children.delete(key);
    };
    walk(k);
    this.children.get(keyOf(parentOf(node.path)))?.delete(k);
    this.changed();
    return removed;
  }

  /** Move/renomeia. Só mexe no índice: nada é reenviado ao Telegram. */
  move(from, to, overwrite) {
    const src = this.get(from);
    if (!src) throw Object.assign(new Error('Źródło nie istnieje'), { code: 'ENOENT' });
    const dst = norm(to);
    if (keyOf(dst) === keyOf(from) && src.path === dst) return [];
    if ((keyOf(dst) + '/').startsWith(keyOf(from) + '/') && keyOf(dst) !== keyOf(from)) {
      throw Object.assign(new Error('Nie można przenieść folderu do jego wnętrza'), { code: 'EINVAL' });
    }
    const parent = this.get(parentOf(dst));
    if (!parent || parent.type !== 'dir') throw Object.assign(new Error('Folder docelowy nie istnieje'), { code: 'ENOENT' });
    if (keyOf(from).startsWith(keyOf(dst) + '/')) throw Object.assign(new Error('Nie można nadpisać folderu nadrzędnego'), { code: 'EINVAL' });
    let removed = [];
    const existing = this.get(dst);
    if (existing && keyOf(dst) !== keyOf(from)) {
      if (!overwrite) throw Object.assign(new Error('Miejsce docelowe już istnieje'), { code: 'EEXIST' });
      removed = this.remove(dst);
    }
    // coleta subárvore
    const items = [];
    const walk = (key) => {
      const nd = this.nodes.get(key);
      items.push(nd);
      if (nd.type === 'dir') for (const c of this.children.get(key) || []) walk(c);
    };
    const srcKey = keyOf(from);
    walk(srcKey);
    const srcPath = src.path;
    // remove da árvore
    for (const nd of items) {
      dw.record(this.meta, nd, true);
      this.nodes.delete(keyOf(nd.path)); this.children.delete(keyOf(nd.path));
    }
    this.children.get(keyOf(parentOf(srcPath)))?.delete(srcKey);
    // reinsere com novo caminho (pais antes dos filhos)
    for (const nd of items) {
      nd.path = dst + nd.path.slice(srcPath.length);
      dw.record(this.meta, nd, false);
      this._insert(nd);
    }
    this.changed();
    return removed;
  }

  copy(from, to, overwrite) {
    const src = this.get(from);
    if (!src) throw Object.assign(new Error('Źródło nie istnieje'), { code: 'ENOENT' });
    const dst = norm(to);
    if (keyOf(from) === keyOf(dst) || keyOf(dst).startsWith(keyOf(from) + '/') || keyOf(from).startsWith(keyOf(dst) + '/')) throw Object.assign(new Error('Nieprawidłowe miejsce docelowe kopii'), { code: 'EINVAL' });
    const parent = this.get(parentOf(dst));
    if (!parent || parent.type !== 'dir') throw Object.assign(new Error('Folder docelowy nie istnieje'), { code: 'ENOENT' });
    let removed = [];
    if (this.get(dst)) {
      if (!overwrite) throw Object.assign(new Error('Miejsce docelowe już istnieje'), { code: 'EEXIST' });
      removed = this.remove(dst);
    }
    const srcPath = src.path;
    const items = [];
    const walk = (key) => {
      const nd = this.nodes.get(key);
      items.push(nd);
      if (nd.type === 'dir') for (const c of this.children.get(key) || []) walk(c);
    };
    walk(keyOf(from));
    for (const nd of items) {
      const copy = JSON.parse(JSON.stringify(nd));
      copy.path = dst + nd.path.slice(srcPath.length);
      dw.record(this.meta, copy, false);
      this._insert(copy); // cópia compartilha as mesmas mensagens (sem reenviar)
    }
    this.changed();
    return removed;
  }

  /** Mensagens ainda usadas por algum arquivo (cópias compartilham mensagens). Conjunto de tagParte. */
  usedTags() {
    const s = new Set();
    for (const n of this.nodes.values()) if (n.type === 'file') for (const pt of n.parts || []) s.add(tagParte(pt));
    return dw.trashTags(this.meta, s);
  }

  // Explicit deletion from the mounted drive: keep original references and paths, not a second upload.
  trash(p) {
    const n = this.get(p);
    if (!n || keyOf(p) === '/') throw Object.assign(new Error('Nie można przenieść tego elementu do kosza'), { code: 'EINVAL' });
    const nodes = [];
    const walk = nd => { nodes.push(dw.clone(nd)); if (nd.type === 'dir') for (const c of this.list(nd.path)) walk(c); };
    walk(n);
    const id = crypto.randomUUID();
    dw.data(this.meta).trash[id] = { id, path: n.path, at: Date.now(), status: 'trash', nodes };
    this.remove(p);
    this.saveNow();
    return id;
  }

  restoreTrash(id) { return this.restoreTrashMany([id])[0]; }

  restoreTrashMany(ids) {
    const entries = [...new Set(ids)].map(id => {
      const e=this.meta.dw6?.trash?.[id];
      if (!e || e.status !== 'trash' || !Array.isArray(e.nodes)) throw new Error('Element kosza już się zmienił.');
      return e;
    });
    // Plan all changes before inserting any nodes. Missing parent directories are recreated.
    // Two deleted directory entries can merge, but never overwrite an active file.
    const plan=new Map();
    const addDir=p=>{
      if(p==='/')return;
      addDir(parentOf(p));
      const key=keyOf(p), old=plan.get(key)||this.get(p);
      if(old){if(old.type!=='dir')throw new Error('Plik blokuje przywracanie katalogu: '+p);return;}
      plan.set(key,{path:norm(p),type:'dir',mtime:Date.now(),ctime:Date.now()});
    };
    for(const entry of entries)for(const n of entry.nodes.slice().sort((x,y)=>x.path.length-y.path.length)){
      if(n.path==='/')throw new Error('Nie można przywrócić katalogu głównego.');
      addDir(parentOf(n.path));
      const k=keyOf(n.path), old=plan.get(k)||this.get(n.path);
      if(old){
        if(old.type==='dir' && n.type==='dir')continue;
        throw new Error('Istnieje już element o tej nazwie: '+n.path+'. Zmień jego nazwę lub przywróć wersje osobno.');
      }
      plan.set(k,dw.clone(n));
    }
    for(const n of [...plan.values()].sort((x,y)=>x.path.length-y.path.length)){
      this._insert(n);dw.record(this.meta,n,false);
    }
    const paths=[];
    for(const e of entries){
      paths.push(e.path);
      dw.data(this.meta).trash[e.id]={id:e.id,path:e.path,at:Math.max(Date.now(),e.at+1),status:'restored'};
    }
    this.changed();this.saveNow();
    return paths;
  }

  forgetTrash(id) { return this.forgetTrashMany([id])[0]; }

  forgetTrashMany(ids) {
    const entries=[...new Set(ids)].map(id=>{
      const e=this.meta.dw6?.trash?.[id];
      if(!e||e.status!=='trash'||!Array.isArray(e.nodes))throw new Error('Element kosza już się zmienił.');
      return e;
    });
    const removed=[];
    for(const e of entries){
      const parts=e.nodes.flatMap(n=>n.parts||[]);
      dw.retire(this.meta,parts);
      dw.data(this.meta).trash[e.id]={id:e.id,path:e.path,at:Math.max(Date.now(),e.at+1),status:'purged'};
      removed.push({path:e.path,parts});
    }
    this.changed();this.saveNow();
    return removed;
  }

  stats() {
    let files = 0, dirs = 0, bytes = 0;
    for (const n of this.nodes.values()) {
      if (n.type === 'file') { files++; bytes += n.size || 0; } else dirs++;
    }
    return { files, dirs: dirs - 1, bytes };
  }
}

module.exports = { IndexStore, norm, keyOf, parentOf, baseOf, tagParte };
