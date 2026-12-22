'use strict';
// Login salvo (reconexão sem internet / sessão encerrada) e cache de carregamento (prévias).
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { Engine } = require('../src/engine');
const { TelegramStorage } = require('../src/telegram');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdlogin-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // ---------- login salvo ----------
  const salvo = { session: 'SESSAO-SALVA', apiId: '1', apiHash: 'a'.repeat(32) };
  let gravado = null;
  const e = new Engine({ dataDir: path.join(tmp, 'd1'), rclonePath: 'x', config: { ...salvo }, saveConfig: (c) => { gravado = { ...c }; } });
  assert.strictEqual(e.state().status, 'reconectando', 'abre já reconectando (não mostra QR)');
  // FIX3: brak ustawienia oznacza pełny cache; dawny identyfikator 'direto' oznacza cache zapisu.
  assert.strictEqual(e.state().modoEnvio, 'cache');
  e.mounter.letter = 'Z';
  assert.strictEqual(e.setOpcoesCache({ modoEnvio: 'cache' }), false);
  assert.strictEqual(e.setOpcoesCache({ modoEnvio: 'direto' }), true);
  assert.strictEqual(e.state().modoEnvio, 'direto');
  const { rcloneCacheArgs, hasPendingWrites } = require('../src/mount');
  for (const [mode, expected] of [[undefined, 'full'], [true, 'full'], [false, 'writes']]) {
    const args = rcloneCacheArgs(mode, 7);
    assert(args.includes('--vfs-cache-mode=' + expected));
    assert(args.includes('--vfs-cache-max-size=7G'));
    assert(args.includes('--vfs-write-back=3s'));
    assert(!args.includes('--vfs-cache-mode=off'));
  }
  const pendingDir = path.join(tmp, 'pending');
  assert.strictEqual(await hasPendingWrites(pendingDir), false);
  const meta = path.join(pendingDir, 'vfsMeta', 'test');
  fs.mkdirSync(meta, { recursive: true });
  const metaFile = path.join(meta, 'file');
  fs.writeFileSync(metaFile, JSON.stringify({ Dirty: true }));
  assert.strictEqual(await hasPendingWrites(pendingDir), true);
  fs.writeFileSync(metaFile, JSON.stringify({ Dirty: false }));
  assert.strictEqual(await hasPendingWrites(pendingDir), false);
  assert.strictEqual(e.setOpcoesCache({ pastaCache: path.join(tmp, 'new-cache') }), true);
  const direct = new Engine({ dataDir: path.join(tmp, 'direct'), rclonePath: 'x', config: { modoEnvio: 'direto' } });
  assert.strictEqual(direct.state().modoEnvio, 'direto');
  assert.strictEqual(e.setOpcoesCache({ modoEnvio: 'cache' }), true);
  assert.strictEqual(e.state().modoEnvio, 'cache');
  e.mounter.letter = null;
  console.log('OK: domyślny pełny cache, zachowanie wybranego trybu i przełączanie');
  let falhas = 2, entrou = false;
  e._newClient = function () { this.tg = { connect: async () => { if (falhas-- > 0) throw new Error('sem internet'); }, sessaoValida: async () => true, disconnect: () => {} }; };
  e._afterLogin = async function () { entrou = true; this.status = 'conectado'; };
  const qr = e.startQr(); // a tela tenta gerar QR enquanto reconecta: tem que ser ignorado
  assert.strictEqual(await qr, undefined);
  const t0 = Date.now();
  assert.strictEqual(await e.resume(), true);
  assert.ok(entrou && e.status === 'conectado');
  assert.ok(Date.now() - t0 > 10000, 'tentou de novo depois de falhar');
  assert.strictEqual(e.config.session, 'SESSAO-SALVA', 'login continua salvo');
  console.log('OK: sem internet ao ligar, reconecta sozinho com o login salvo');

  const e2 = new Engine({ dataDir: path.join(tmp, 'd2'), rclonePath: 'x', config: { ...salvo }, saveConfig: (c) => { gravado = { ...c }; } });
  e2._newClient = function () { this.tg = { connect: async () => {}, sessaoValida: async () => false, disconnect: () => {} }; };
  assert.strictEqual(await e2.resume(), false);
  assert.strictEqual(e2.status, 'desconectado');
  assert.strictEqual(gravado.session, '', 'sessão encerrada no Telegram: pede login de novo');
  console.log('OK: sessão encerrada pelo Telegram pede login de novo');

  const e3 = new Engine({ dataDir: path.join(tmp, 'd3'), rclonePath: 'x', config: { ...salvo } });
  e3._newClient = function () { this.tg = { connect: async () => { throw new Error('sem internet'); }, disconnect: () => {} }; };
  const pr = e3.resume();
  await sleep(300);
  e3.pararReconexao();
  assert.strictEqual(await pr, false);
  assert.strictEqual(e3.status, 'desconectado', '"Entrar com outra conta" funciona');
  console.log('OK: dá para trocar de conta enquanto reconecta');

  // ---------- cache de carregamento ----------
  const dir = path.join(tmp, 'previas');
  const mk = () => new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '', cacheDir: dir });
  const MB = 1024 * 1024;
  let baixados = [];
  const falso = (tg) => { tg._getChunk = async (part, o) => { baixados.push(o); return Buffer.alloc(Math.min(MB, part.size - o), o / MB + 1); }; tg._aquecerMensagens = async () => {}; return tg; };
  const video = { path: '/v/filme.mp4', parts: [{ msgId: 5, size: 5 * MB + 10, chat: { type: 'channel', id: '9', hash: '1' } }] };
  const ler = async (tg, pt, s, e) => { const out = []; for await (const b of tg.readRange(pt, s, e)) out.push(b); return Buffer.concat(out); };

  const tg1 = falso(mk());
  tg1.preaquecer([video, { path: '/v/a.txt', parts: [{ msgId: 6, size: 100 }] }]);
  for (let i = 0; i < 50 && (tg1._trabalhando || tg1._filaPrev.length); i++) await sleep(20);
  await sleep(100);
  assert.deepStrictEqual(baixados.sort((a, b) => a - b), [0, 5 * MB], 'abrir a pasta baixa começo e fim do vídeo (txt não)');

  const tg2 = falso(mk()); // depois de reiniciar o app
  baixados = [];
  const inicio = await ler(tg2, video.parts[0], 0, 1000);
  assert.strictEqual(inicio.length, 1001);
  assert.strictEqual(inicio[0], 1);
  const fim = await ler(tg2, video.parts[0], 5 * MB, 5 * MB + 9);
  assert.strictEqual(fim.length, 10);
  assert.deepStrictEqual(baixados, [], 'começo e fim vieram do cache em disco, sem baixar');
  await ler(tg2, video.parts[0], 2 * MB, 2 * MB + 5);
  assert.deepStrictEqual(baixados, [2 * MB], 'o meio do arquivo é baixado normalmente');
  assert.ok(tg2.previas.info().arquivos >= 2);
  await tg2.previas.limpar();
  assert.strictEqual(tg2.previas.info().arquivos, 0);
  console.log('OK: cache de carregamento (prévias) em disco');
  {
   const tg=new TelegramStorage({apiId:1,apiHash:'a'.repeat(32),session:''});
   let requests=0;
   tg._getChunk=async()=>{requests++;await new Promise(r=>setTimeout(r,20));return Buffer.alloc(64,1);};
   const part={msgId:1,size:64};
   const chunks=await Promise.all([tg._trecho(part,0,{}),tg._trecho(part,0,{})]);
   assert.equal(requests,1);assert.deepEqual(chunks[0],chunks[1]);
   tg.pausePreviews();
   assert(tg._previewPauseUntil>Date.now());
   tg._getChunk=async()=>Buffer.alloc(5);
   await assert.rejects(tg._trecho(part,0,{}),/Niepełny fragment/);
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('TUDO OK');
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', e); process.exit(1); });
