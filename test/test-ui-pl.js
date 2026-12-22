'use strict';
// Regression checks for the Polish interface and removal of promotional links.
const { readFileSync } = require('fs');
const { join } = require('path');
const assert = require('assert');
const read = p => readFileSync(join(__dirname, '..', p), 'utf8');
const html = read('renderer/index.html');
const ui = read('renderer/app.js');
const main = read('main.js');
const preload = read('preload.js');
assert.match(html, /<html lang="pl">/);
const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
for (const [, id] of ui.matchAll(/\$\('([^']+)'\)/g)) assert(ids.has(id), 'Missing UI element: ' + id);
for (const source of [html, ui, main, preload]) {
  assert.doesNotMatch(source, /youtube\.com|youtu\.be|t\.me\/xerifetech|abrirLink|lnkYt|lnkTg|ytOpened|shell\.openExternal/i);
}
assert.match(main, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
assert.match(html, /Zamontuj dysk/);
assert.match(html, /Szyfrowanie plików/);
assert.match(html, /Sprawdź i zaktualizuj indeks plików/);
assert.match(html, /rozmiar plików w indeksie/);
assert.doesNotMatch(ui, /Wybierz co najmniej jedną rozmowę/);
assert.match(main, /engine\.verificarIndice\(\)/);
assert.match(preload, /verificarIndice: call\('verificarIndice'\)/);
assert.match(html, /name="modoEnvio" value="cache" checked/);
assert.match(html, /Z pamięcią podręczną na dysku \(zalecane\)/);
assert.match(html, /Pamięć podręczna tylko zapisu/);
assert.doesNotMatch(html, /Przesyłanie bezpośrednie/);
assert.match(ui, /lblCache'\)\.classList\.remove\('oculto'\)/);
assert.doesNotMatch(html, /Wersja testowa|aviso beta/i);
assert.match(main, /modoEnvio: engine\.modoEnvio\(\)/);
assert.match(ui, /toLocaleString\('pl-PL'/);
const config = JSON.parse(read('package.json'));
assert.deepStrictEqual(config.build.nsis.installerLanguages, ['pl_PL']);
assert.strictEqual(config.build.nsis.language, '1045');
// FIX9: no active trash navigation or purge controls. Only conditional legacy recovery.
assert.doesNotMatch(html, /data-tela="kosz"|id="trashDelete"|id="trashEmpty"/);
assert.match(html, /id="legacyRecoveryCard"/);
assert.match(ui, /legacyRecoveryCard'\)\.classList\.toggle\('oculto',!logado\|\|!legacy\.length\)/);
assert.doesNotMatch(preload, /purgeTrash/);
assert.match(read('src/engine.js'), /requireUnmounted\(\)/);
assert.doesNotMatch(read('src/webdav.js'), /this\.index\.trash\(/);
// FIX10: no permanent explanatory paragraph and no extra row in the idle dashboard.
assert.match(html, /class="index-audit-toolbar"/);
assert.match(html, /<span class="dica oculto" id="indexAuditStatus" role="status" aria-live="polite"><\/span>/);
assert.doesNotMatch(html, /Sprawdza własne kanały TeleDisco oraz zapisane wiadomości ujęte w indeksie/);
assert.match(ui, /auditStatus\.classList\.toggle\('oculto', !auditText\)/);
assert.match(read('renderer/style.css'), /#indexAuditStatus[^}]*white-space: nowrap/);
console.log('OK: polski interfejs, identyfikatory kontrolek i brak odnośników promocyjnych');
