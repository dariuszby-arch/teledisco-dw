'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
function configPath() { return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'teledisco-dw.desktop'); }
function enabled() { return fs.existsSync(configPath()); }
function execArg(file) {
  // Desktop Entry Exec has its own quoting/percent escapes, not shell syntax.
  if (/[\r\n\0]/.test(file)) throw new Error('Nieprawidłowa ścieżka aplikacji.');
  return '"' + file.replace(/[%]/g, '%%').replace(/[\\`"$]/g, '\\$&').replace(/\\/g, '\\\\') + '"';
}
function setEnabled(value, executable) {
  const dest = configPath();
  if (!value) { fs.rmSync(dest, { force: true }); return; }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, ['[Desktop Entry]', 'Type=Application', 'Name=TeleDisco DW', 'Exec=' + execArg(executable) + ' --oculto', 'Terminal=false', 'X-GNOME-Autostart-enabled=true', ''].join('\n'), { mode: 0o600 });
}
module.exports = { enabled, setEnabled, execArg };
