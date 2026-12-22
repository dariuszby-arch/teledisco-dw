'use strict';
// Additional versioned metadata. Existing index schema and identifiers remain unchanged.
const crypto = require('crypto');
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const tag = pt => pt.chat ? (pt.chat.type === 'self' ? 'self' : ({channel:'c',chat:'g',user:'u'}[pt.chat.type] || 'u') + pt.chat.id) + ':' + pt.msgId : 'tdc:' + pt.msgId;
const clone = value => JSON.parse(JSON.stringify(value));
function data(meta) {
  const d = meta.dw6 = object(meta.dw6);
  d.retired = object(d.retired); d.paths = object(d.paths); d.trash = object(d.trash);
  return d;
}
function identity(n) {
  if (!n || n.type !== 'file') return null;
  const parts = n.parts || [];
  return JSON.stringify([n.size || 0, parts.length ? parts.map(p => [tag(p), p.size, p.cx || null]) : ['empty', n.ctime]]);
}
function pathKey(n) {
  return crypto.createHash('sha256').update(JSON.stringify([String(n.path).toLowerCase(), n.type === 'dir' ? ['dir', n.ctime || 0] : identity(n)])).digest('hex');
}
function record(meta, n, removed) {
  if (!n || !['file','dir'].includes(n.type)) return;
  const d = data(meta), k = pathKey(n), old = d.paths[k];
  d.paths[k] = { at: Math.max(Date.now(), Number(old?.at || 0) + 1), removed: !!removed };
}
function retire(meta, parts) {
  const d = data(meta);
  for (const p of parts || []) d.retired[tag(p)] = true;
}
function blocked(meta, t) { return meta.dw6?.retired?.[t] === true; }
function pathRemoved(meta, node) { return !!node && meta.dw6?.paths?.[pathKey(node)]?.removed === true; }
function trashEntries(meta) { return Object.values(object(meta.dw6?.trash)).filter(e => e?.status === 'trash' && Array.isArray(e.nodes)); }
function trashTags(meta, into) {
  for (const e of trashEntries(meta)) for (const n of e.nodes) if (n.type === 'file') for (const p of n.parts || []) into.add(tag(p));
  return into;
}
function latest(a, b) {
  if (!a) return b; if (!b) return a;
  if (a.at !== b.at) return a.at > b.at ? a : b;
  // deterministic conflict resolution; preserve trash rather than expose/delete on ties
  if (a.status !== b.status) return [a,b].sort((x,y) => ({trash:2, restored:1, purged:0}[y.status] || 0)-({trash:2, restored:1, purged:0}[x.status] || 0))[0];
  if (a.removed !== b.removed) return a.removed ? a : b;
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
}
function merge(base, local, remote) {
  if (![base,local,remote].some(x => x && typeof x === 'object')) return undefined;
  const out = { retired: {}, paths: {}, trash: {} };
  for (const d of [base, remote, local]) {
    if (!d) continue;
    for (const [k,v] of Object.entries(object(d.retired))) if (v === true) out.retired[k] = true;
    for (const field of ['paths','trash']) for (const [k,v] of Object.entries(object(d[field]))) if (v && typeof v === 'object') out[field][k] = latest(out[field][k],v);
  }
  return out;
}
function summary(meta) {
  return trashEntries(meta).sort((a,b)=>b.at-a.at).map(e => ({
    id:e.id, path:e.path, type:e.nodes.find(n=>n.path===e.path)?.type||'file', at:e.at, files:e.nodes.filter(n=>n.type==='file').length,
    bytes:e.nodes.reduce((v,n)=>v+(n.type==='file' ? n.size || 0 : 0),0),
  }));
}
function duplicates(nodes) {
  const m = new Map();
  for (const n of nodes) {
    if (n.type !== 'file' || !n.parts?.length) continue;
    const k=identity(n);
    if (!m.has(k)) m.set(k,[]);
    m.get(k).push(n.path);
  }
  return [...m.values()].filter(x=>x.length>1);
}
function candidates(nodes) {
  const groups=new Map();
  for(const n of nodes){
    if(n.type!=='file'||!n.size||!n.parts?.length)continue;
    const name=String(n.path).split('/').pop().toLowerCase().replace(/ \(\d+\)(?=\.[^.]+$|$)/,'');
    const k=JSON.stringify([name,n.size]);
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k).push(n);
  }
  return [...groups.values()].filter(g=>new Set(g.map(identity)).size>1).map(g=>g.map(n=>n.path));
}
module.exports = { candidates, data, tag, clone, identity, record, retire, blocked, pathRemoved, trashEntries, trashTags, merge, summary, duplicates };
