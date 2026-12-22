'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, shell, safeStorage, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Engine } = require('./src/engine');
const { spawn } = require('child_process');
const { winfspInstalled } = require('./src/mount');


if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

// Versão portátil: guarda tudo ao lado do .exe
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
const dataDir = portableDir ? path.join(portableDir, 'TeleDisco-dados') : path.join(app.getPath('userData'), 'dados');
fs.mkdirSync(dataDir, { recursive: true });
const configFile = path.join(dataDir, 'config.json');
const rclonePath = app.isPackaged ? path.join(process.resourcesPath, 'vendor', 'rclone.exe') : path.join(__dirname, 'vendor', 'rclone.exe');
const iconPath = path.join(__dirname, 'assets', 'icon.ico');
const winfspMsi = app.isPackaged ? path.join(process.resourcesPath, 'vendor', 'winfsp.msi') : path.join(__dirname, 'vendor', 'winfsp.msi');

// ---------- Config com segredos cifrados (safeStorage / DPAPI do Windows) ----------
// Login salvo à prova de falhas:
//  - segredos cifrados pelo Windows (DPAPI, só este usuário deste PC abre);
//  - se o DPAPI não estiver disponível, cifra com uma chave local (AES-256-GCM) em vez de texto puro;
//  - se a decifragem falhar uma vez, o valor original é mantido no arquivo (o login não se perde);
//  - cópia de segurança (config.json.bak) usada se o config.json corromper (ex.: queda de energia).
const SECRET_KEYS = ['apiHash', 'session', 'chaveCifra'];
const naoLidos = {}; // segredos que não consegui decifrar: preservados como estavam
// Registro em arquivo (dados\registro.log) — ajuda a entender problemas sem precisar de console.
const arqRegistro = path.join(dataDir, 'registro.log');
function registrar(line) {
  try {
    const st = fs.statSync(arqRegistro);
    if (st.size > 1024 * 1024) fs.renameSync(arqRegistro, arqRegistro + '.1');
  } catch {}
  try { fs.appendFileSync(arqRegistro, line + '\r\n'); } catch {}
}

function chaveLocal() {
  const p = path.join(dataDir, 'chave-local.bin');
  try { const k = fs.readFileSync(p); if (k.length === 32) return k; } catch {}
  const k = crypto.randomBytes(32);
  fs.writeFileSync(p, k);
  return k;
}
function cifrarSegredo(v) {
  if (safeStorage.isEncryptionAvailable()) return safeStorage.encryptString(v).toString('base64');
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', chaveLocal(), iv);
  const d = Buffer.concat([c.update(v, 'utf8'), c.final()]);
  return 'l1:' + Buffer.concat([iv, c.getAuthTag(), d]).toString('base64');
}
function decifrarSegredo(enc) {
  if (enc.startsWith('l1:')) {
    const b = Buffer.from(enc.slice(3), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', chaveLocal(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }
  return safeStorage.decryptString(Buffer.from(enc, 'base64'));
}

function lerArquivoConfig() {
  for (const f of [configFile, configFile + '.bak']) {
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (f !== configFile) registrar('Nie można odczytać config.json: użyto kopii zapasowej'); return j; }
    catch (e) { if (e.code !== 'ENOENT') registrar(`${path.basename(f)} nieczytelny: ${e.message}`); }
  }
  return {};
}

function loadConfig() {
  const raw = lerArquivoConfig();
  const cfg = { ...raw };
  registrar(`--- Uruchamianie v${app.getVersion()} (${app.isPackaged ? 'zainstalowany' : 'dev'}) dane=${dataDir} szyfrowanie=${safeStorage.isEncryptionAvailable()}`);
  for (const k of SECRET_KEYS) {
    if (raw[k + 'Enc']) {
      try { cfg[k] = decifrarSegredo(raw[k + 'Enc']); registrar(`${k}: odczytano (${cfg[k].length})`); }
      catch (e) { cfg[k] = ''; naoLidos[k] = raw[k + 'Enc']; registrar(`${k}: Nie udało się odszyfrować (zachowano w pliku): ${e.message}`); }
      delete cfg[k + 'Enc'];
    } else if (raw[k]) registrar(`${k}: tekst jawny (zostanie zaszyfrowany)`);
  }
  return cfg;
}
function saveConfig(cfg) {
  const out = { ...cfg };
  for (const k of SECRET_KEYS) {
    if (out[k]) { out[k + 'Enc'] = cifrarSegredo(out[k]); delete naoLidos[k]; }
    else if (naoLidos[k]) out[k + 'Enc'] = naoLidos[k]; // não apaga o que não consegui ler
    delete out[k];
  }
  const txt = JSON.stringify(out, null, 2);
  const tmp = configFile + '.tmp';
  fs.writeFileSync(tmp, txt);
  fs.renameSync(tmp, configFile);
  try { fs.writeFileSync(configFile + '.bak', txt); } catch {}
}

let win = null;
let tray = null;
let engine = null;
let quitting = false;
let config = {};

function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

function createWindow() {
  win = new BrowserWindow({
    width: 1040, height: 700, minWidth: 760, minHeight: 540,
    backgroundColor: '#070b12',
    title: 'TeleDisco DW',
    icon: iconPath,
    autoHideMenuBar: true,
    show: !process.argv.includes('--oculto'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (process.env.TELEDISCO_SHOT && !app.isPackaged) { // teste: salva print da janela e fecha
    win.webContents.on('did-finish-load', () => setTimeout(async () => {
      fs.writeFileSync(process.env.TELEDISCO_SHOT, (await win.webContents.capturePage()).toPNG());
      quitting = true; app.exit(0);
    }, 2500));
  }
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!config.trayHintShown && tray) {
      tray.displayBalloon({ title: 'TeleDisco DW', content: 'Program działa w zasobniku systemowym. Dysk pozostaje zamontowany.', iconType: 'info' });
      config.trayHintShown = true; saveConfig(config);
    }
  });
}

function updateTray(state) {
  if (!tray) return;
  const m = state && state.mounted;
  tray.setToolTip(m ? `TeleDisco DW — dysk ${m.letter}: zamontowany` : 'TeleDisco DW');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Otwórz TeleDisco DW', click: () => { win.show(); win.focus(); } },
    m ? { label: `Otwórz dysk ${m.letter}:`, click: () => shell.openPath(`${m.letter}:\\`) } : { label: 'Zamontuj dysk', enabled: state && state.status === 'conectado' && !state.operationGuard?.busy, click: () => engine.operationGuard.run('Montowanie',()=>doMount()).catch(e=>dialog.showErrorBox('Montowanie dysku',e.message)) },
    m ? { label: 'Odmontuj', enabled: !state?.operationGuard?.busy, click: () => engine.operationGuard.run('Odmontowanie',()=>engine.unmount()).catch(e=>dialog.showErrorBox('Odmontowanie dysku',e.message)) } : { type: 'separator' },
    { type: 'separator' },
    { label: 'Zakończ', enabled: !state?.operationGuard?.busy, click: () => quitApp() },
  ]));
}

// ---------- WinFsp (vem junto no app): sem ele a unidade fica limitada a arquivos de 50 MB ----------
let instalandoWinfsp = null;
function instalarWinfsp() {
  if (winfspInstalled()) return Promise.resolve(true);
  if (!fs.existsSync(winfspMsi)) return Promise.resolve(false);
  if (instalandoWinfsp) return instalandoWinfsp;
  engine.log('Instalowanie WinFsp (składnik montowania dysku). Potwierdź zgodę Windows...');
  instalandoWinfsp = new Promise((resolve) => {
    const p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'msiexec.exe'), ['/i', winfspMsi, '/passive', '/norestart'], { windowsHide: false });
    p.on('error', () => resolve(-1));
    p.on('exit', (code) => resolve(code));
  }).then((code) => {
    const ok = winfspInstalled();
    engine.log(ok ? 'WinFsp zainstalowany: obsługa dużych plików.' : `WinFsp nie został zainstalowany (kod ${code}). Dysk będzie działał w trybie ograniczonym.`);
    instalandoWinfsp = null;
    engine._emit();
    return ok;
  });
  return instalandoWinfsp;
}

async function doMount(letter) {
  if (engine.mounter.letter) return engine.state();
  // primeira montagem sem WinFsp: instala sozinho (uma vez; depois só pelo botão)
  if (!winfspInstalled() && !config.winfspPerguntado) {
    config.winfspPerguntado = true; saveConfig(config);
    await instalarWinfsp();
  }
  try { return await engine.mount(letter); }
  catch (e) { engine.log('Błąd montowania:', e.message); throw e; }
}

async function quitApp() {
  if(quitting)return;
  try {
    await engine.operationGuard.run('Zakończenie programu',async()=>{quitting=true;await engine.shutdown();});
    app.quit();
  } catch(e){quitting=false;dialog.showErrorBox('Nie można zakończyć programu',e.message);}
}

app.whenReady().then(async () => {
  app.setAppUserModelId('tech.xerife.teledisco');
  config = loadConfig();
  engine = new Engine({
    dataDir, rclonePath, config,
    saveConfig: (c) => { config = c; saveConfig(c); },
    log: (line) => { console.log(line); registrar(line); },
    onState: (s) => { send('estado', s); updateTray(s); },
  });
  // depois de qualquer login (QR, telefone ou reconexão) monta a unidade sozinho
  engine.onLoggedIn = () => { if (config.autoMount !== false) doMount().then(() => engine.refreshLetters()).catch(() => {}); };
  createWindow();
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.on('click', () => { win.show(); win.focus(); });
  updateTray(engine.state());
  engine.refreshLetters();

  // reconecta sozinho e monta se estava configurado
  try {
    await engine.resume();
  } catch (e) { engine.log('Nie udało się ponownie połączyć:', e.message); }
  engine.refreshLetters();
});

app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });
app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quitApp(); } });

// ---------- IPC (só invoke; o renderer não tem Node) ----------
const wrap = (fn) => async (_e, ...args) => {
  try { return { ok: true, data: await fn(...args) }; }
  catch (e) { const m = traduz(e); if (engine) engine.log('Błąd:', m); return { ok: false, error: m }; }
};
const guarded = (name, fn) => wrap((...args)=>engine.operationGuard.run(name,()=>fn(...args)));
function traduz(e) {
  const m = e.errorMessage || e.message || String(e);
  const map = {
    PHONE_NUMBER_INVALID: 'Nieprawidłowy numer telefonu. Wpisz kod kraju, np. +48 000 000 000.',
    PHONE_CODE_INVALID: 'Nieprawidłowy kod.',
    PHONE_CODE_EXPIRED: 'Kod wygasł. Poproś o nowy.',
    PASSWORD_HASH_INVALID: 'Nieprawidłowe hasło weryfikacji dwuetapowej.',
    API_ID_INVALID: 'Klucz API aplikacji jest nieprawidłowy. Sprawdź konfigurację.',
    FLOOD_WAIT: 'Zbyt wiele prób. Poczekaj kilka minut.',
    PHONE_NUMBER_BANNED: 'Ten numer jest zablokowany przez Telegram.',
  };
  for (const k of Object.keys(map)) if (m.includes(k)) return map[k];
  return m;
}

ipcMain.handle('estado', wrap(async () => engine.state()));
ipcMain.handle('enviarCodigo', wrap((phone) => engine.sendCode(phone)));
ipcMain.handle('entrar', wrap((code) => engine.signIn(code)));
ipcMain.handle('senha', wrap((pw) => engine.checkPassword(pw)));
ipcMain.handle('qrIniciar', wrap(() => { engine.startQr().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('qrCancelar', wrap(() => engine.cancelQr()));
ipcMain.handle('pararReconexao', wrap(() => engine.pararReconexao()));
ipcMain.handle('limparPrevias', guarded('limparPrevias', () => engine.limparPrevias()));
ipcMain.handle('montar', guarded('montar', (letter) => doMount(letter)));
ipcMain.handle('desmontar', guarded('desmontar', () => engine.unmount()));
ipcMain.handle('instalarWinfsp', guarded('instalarWinfsp', async () => {
  const ok = await instalarWinfsp();
  if (!ok) throw new Error('WinFsp nie został zainstalowany. Spróbuj ponownie i kliknij „Tak”, gdy Windows poprosi o zgodę.');
  // estava no modo limitado: remonta no modo completo
  if (engine.mounter.letter && engine.mounter.mode !== 'rclone') { const L = engine.mounter.letter; await engine.unmount(); await doMount(L); }
  return true;
}));
ipcMain.handle('abrirUnidade', wrap(() => { if (engine.mounter.letter) shell.openPath(`${engine.mounter.letter}:\\`); }));
ipcMain.handle('letras', wrap(() => engine.refreshLetters()));
ipcMain.handle('backup', guarded('backup', () => engine.backupNow()));
ipcMain.handle('conversas', wrap(() => engine.listarConversas()));
ipcMain.handle('salvarSync', guarded('salvarSync', (o) => engine.salvarSync(o)));
ipcMain.handle('sincronizar', guarded('sincronizar', () => engine.sincronizar()));
ipcMain.handle('buscarMudancas', guarded('buscarMudancas', () => engine.buscarMudancas()));
ipcMain.handle('verificarIndice', guarded('verificarIndice', () => engine.verificarIndice()));
ipcMain.handle('findDuplicates', wrap(() => engine.findDuplicates()));
ipcMain.handle('restoreTrash', guarded('restoreTrash', id => engine.restoreTrash(String(id))));
ipcMain.handle('trashContents', wrap(id => engine.trashContents(String(id))));
ipcMain.handle('restoreTrashMany', guarded('restoreTrashMany', ids => engine.restoreTrashMany(Array.isArray(ids)?ids.map(String):[])));
ipcMain.handle('reativarPasta', guarded('reativarPasta', (k) => engine.reativarPasta(k)));
ipcMain.handle('sair', guarded('sair', async () => { await engine.logout(); }));
ipcMain.handle('abrirDados', wrap(() => shell.openPath(dataDir)));
ipcMain.handle('opcoes', wrap(() => ({
  autoMount: config.autoMount !== false,
  autoStart: app.getLoginItemSettings().openAtLogin,
  cacheSizeGB: config.cacheSizeGB || 10,
  miniaturas: config.miniaturas !== false,
  modoEnvio: engine.modoEnvio(),
  cachePreviasMB: engine._limitePrevias(),
  pastaCache: engine._pastaCache(),
  pastaCachePadrao: !config.pastaCache,
  portable: !!portableDir,
})));
ipcMain.handle('salvarOpcoes', guarded('salvarOpcoes', async (o) => {
  if ('autoMount' in o) config.autoMount = !!o.autoMount;
  if ('cacheSizeGB' in o) engine.setCacheSize(o.cacheSizeGB);
  if ('miniaturas' in o) engine.setMiniaturas(o.miniaturas);
  if ('autoStart' in o) app.setLoginItemSettings({ openAtLogin: !!o.autoStart, path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--oculto'] });
  saveConfig(config);
  const cacheAnterior = engine.mounter.cacheDir;
  const remontar = engine.setOpcoesCache({ modoEnvio: o.modoEnvio, cachePreviasMB: o.cachePreviasMB, pastaCache: o.pastaCache });
  if (remontar) {
    const ocupado = engine.server && [...engine.server.active.values()].some((a) => a.type === 'enviando');
    if (ocupado || await require('./src/mount').hasPendingWrites(cacheAnterior)) return { remontar: 'depois' };
    const L = engine.mounter.letter;
    await engine.unmount();
    await doMount(L);
    return { remontar: 'feito' };
  }
  return true;
}));
ipcMain.handle('escolherPastaCache', guarded('escolherPastaCache', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Folder pamięci podręcznej TeleDisco', properties: ['openDirectory', 'createDirectory'], defaultPath: engine._pastaCache() });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  if (engine.mounter.letter && p.toUpperCase().startsWith(engine.mounter.letter + ':')) throw new Error('Pamięć podręczna nie może znajdować się wewnątrz dysku TeleDisco.');
  return path.join(p, 'TeleDisco-cache');
}));
ipcMain.handle('cifraLigar', guarded('cifraLigar', (senha) => engine.ligarCifra(senha)));
ipcMain.handle('cifraDesligar', guarded('cifraDesligar', () => engine.desligarCifra()));
ipcMain.handle('cifraDesbloquear', guarded('cifraDesbloquear', (senha) => engine.desbloquearCifra(senha)));
ipcMain.handle('cifraTrocar', guarded('cifraTrocar', (atual, nova) => engine.trocarSenhaCifra(atual, nova)));

