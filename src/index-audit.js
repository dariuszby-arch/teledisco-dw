'use strict';
// Manual, read-only Telegram audit. Only the local index is changed, after a complete scan.
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const dw = require('./dw6');

const batchSize = 100;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const eligible = p => p && Number.isSafeInteger(p.msgId) && p.msgId > 0 &&
  (!p.chat || p.chat.type === 'self' || (p.chat.type === 'channel' && p.dono === true && /^\d+$/.test(String(p.chat.id))));
const groupKey = p => !p.chat ? 'tdc' : p.chat.type === 'self' ? 'self' : 'c' + p.chat.id;

async function auditIndex(index, storage, { accountId, check = () => {}, beforeCommit = async () => {}, progress = () => {}, delay = pause } = {}) {
  const revision = index.rev;
  const snapshot = JSON.stringify(index.toJSON());
  const before = JSON.parse(snapshot);
  const files = before.nodes.filter(n => n.type === 'file');
  const groups = new Map(), candidates = [], missing = new Set();
  let skippedFiles = 0, checkedMessages = 0;
  const guard = () => {
    check();
    if (index.rev !== revision) throw new Error('Zawartość dysku zmieniła się podczas kontroli. Indeks nie został zmieniony przez kontrolę. Spróbuj ponownie po zakończeniu operacji na plikach.');
  };
  guard();
  for (const file of files) {
    const parts = file.parts;
    // Zero-byte files have no messages. Non-owned conversations and malformed references are never removed.
    if (!Array.isArray(parts) || !parts.length || !parts.every(eligible)) {
      if (!(Array.isArray(parts) && parts.length === 0 && file.size === 0)) skippedFiles++;
      continue;
    }
    const keys = [];
    for (const p of parts) {
      const key = groupKey(p);
      if (!groups.has(key)) groups.set(key, { ref: p.chat || null, ids: new Set() });
      groups.get(key).ids.add(p.msgId);
      keys.push(key + ':' + p.msgId);
    }
    candidates.push({ file, keys });
  }
  const total = [...groups.values()].reduce((s, g) => s + g.ids.size, 0);
  progress({ checked: 0, total, skippedFiles });
  for (const [key, g] of groups) {
    guard();
    await storage.verifyIndexAccess(g.ref, accountId);
    guard();
    const ids = [...g.ids];
    for (let i = 0; i < ids.length; i += batchSize) {
      guard();
      const chunk = ids.slice(i, i + batchSize);
      const result = await storage.verifyIndexMessages(g.ref, chunk, accountId);
      guard();
      if (!(result instanceof Map) || result.size !== chunk.length || chunk.some(id => typeof result.get(id) !== 'boolean')) {
        throw new Error('Telegram zwrócił niejednoznaczną odpowiedź. Indeks pozostawiono bez zmian.');
      }
      for (const id of chunk) if (result.get(id) === false) missing.add(key + ':' + id);
      checkedMessages += chunk.length;
      progress({ checked: checkedMessages, total, skippedFiles });
      if (checkedMessages < total) await delay(350);
    }
  }
  // Potwierdź brak niezależnym odczytem i ponowną kontrolą dostępu, zanim zmienisz indeks.
  for (const [key, g] of groups) {
    const ids = [...g.ids].filter(id => missing.has(key + ':' + id));
    if (!ids.length) continue;
    guard();
    await delay(350);
    await storage.verifyIndexAccess(g.ref, accountId);
    guard();
    for (let i = 0; i < ids.length; i += batchSize) {
      const chunk = ids.slice(i, i + batchSize);
      guard();
      const confirmation = await storage.verifyIndexMessages(g.ref, chunk, accountId);
      guard();
      if (!(confirmation instanceof Map) || confirmation.size !== chunk.length || chunk.some(id => typeof confirmation.get(id) !== 'boolean')) {
        throw new Error('Nie udało się potwierdzić braku wiadomości. Indeks pozostawiono bez zmian.');
      }
      for (const id of chunk) if (confirmation.get(id)) missing.delete(key + ':' + id);
      if (i + batchSize < ids.length) await delay(350);
    }
  }
  await beforeCommit();
  guard();
  const stale = candidates.filter(c => c.keys.some(key => missing.has(key)));
  const result = { checkedMessages, checkedFiles: candidates.length, skippedFiles,
    removedFiles: stale.length, removedBytes: stale.reduce((sum, c) => sum + (Number(c.file.size) || 0), 0), backup: null };
  if (!stale.length) return result;
  const stalePaths = new Set(stale.map(c => c.file.path));
  // Persist the pre-audit state first. Never send or delete any Telegram messages.
  const backupPath = path.join(path.dirname(index.file), 'indice-przed-kontrola-' + Date.now() + '-' + randomUUID() + '.json');
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  fs.writeFileSync(backupPath, snapshot, { flag: 'wx', mode: 0o600 });
  const next = { ...before, meta: dw.clone(before.meta), rev: revision + 1, nodes: before.nodes.filter(n => !stalePaths.has(n.path)) };
  for (const c of stale) { dw.record(next.meta,c.file,true); dw.retire(next.meta,c.file.parts); }
  try {
    index.fromJSON(next);
    index.saveNow();
  } catch (e) {
    // Restore in memory if the atomic index save fails. The pre-audit backup remains intact.
    index.fromJSON(JSON.parse(snapshot));
    throw new Error('Nie udało się zapisać zaktualizowanego indeksu. Zachowano kopię bezpieczeństwa. ' + e.message);
  }
  result.backup = path.basename(backupPath);
  if (index.onChange) index.onChange();
  return result;
}

module.exports = { auditIndex };
