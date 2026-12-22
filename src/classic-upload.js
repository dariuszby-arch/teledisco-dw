'use strict';
// FIX11: stage one Telegram-sized part locally, then use GramJS CustomFile/sendFile.
// Keep the existing ciphertext/IV and index format. The file is private, not in the mounted drive.
const fs = require('fs').promises;
const path = require('path');
const { novoCifrador } = require('./cifra');

async function classicUpload({ storage, tmpDir, name, size, ref, key, onProgress, log }) {
  await fs.mkdir(tmpDir, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(tmpDir, 'part-'));
  const file = path.join(dir, 'payload');
  let fd;
  let received = 0;
  let finished = false;
  const cipher = key ? novoCifrador(key) : null;
  async function cleanup() {
    if (fd) { const handle = fd; fd = null; await handle.close().catch(e => log('Nie udało się zamknąć pliku tymczasowego:', e.message)); }
    await fs.unlink(file).catch(e => { if (e.code !== 'ENOENT') log('Nie udało się usunąć pliku tymczasowego:', e.message); });
    await fs.rmdir(dir).catch(e => { if (e.code !== 'ENOENT') log('Nie udało się usunąć folderu tymczasowego:', e.message); });
  }
  try { fd = await fs.open(file, 'wx', 0o600); }
  catch (e) { await cleanup(); throw e; }
  return {
    async escrever(buf) {
      if (finished) throw new Error('Wysyłanie jest już zakończone');
      if (size !== null && received + buf.length > size) throw new Error('Rozmiar danych przekracza deklarowany rozmiar pliku.');
      const bytes = cipher ? cipher.cifrar(buf) : buf;
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesWritten } = await fd.write(bytes, offset, bytes.length - offset, null);
        if (!bytesWritten) throw new Error('Nie udało się zapisać danych tymczasowych.');
        offset += bytesWritten;
      }
      received += buf.length;
    },
    async concluir(caption) {
      if (finished) throw new Error('Wysyłanie jest już zakończone');
      finished = true;
      try {
        if (size !== null && size !== received) throw new Error(`Niepełne wysyłanie (${received} z ${size} bajtów)`);
        const handle = fd; fd = null; await handle.close();
        const result = await storage.uploadFile(file, name, caption, fraction => {
          if (Number.isFinite(fraction)) onProgress(Math.round(Math.min(1, Math.max(0, fraction)) * received));
        }, ref);
        // The size in the index is the exact staged byte count (CTR does not change it).
        return { msgId: result.msgId, size: received, ...(cipher ? { cx: cipher.iv } : {}) };
      } finally { await cleanup(); }
    },
    async cancelar() { if (!finished) { finished = true; await cleanup(); } },
  };
}

module.exports = { classicUpload };
