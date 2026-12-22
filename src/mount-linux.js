'use strict';
// Linux: user-only FUSE mount. Never perform synchronous I/O on the mounted drive.
const fs = require('fs');
const { RcloneControl } = require('./rclone-control');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const defaultMountPath = () => path.join(os.homedir(), 'TeleDisco');
const decodeMount = s => s.replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
function readMounts(read = () => fs.readFileSync('/proc/self/mountinfo', 'utf8')) {
  return read().trim().split('\n').filter(Boolean).map(line => {
    const [left, right] = line.split(' - ');
    return { point: decodeMount(left.split(' ')[4]), type: right?.split(' ')[0] || '' };
  });
}
function mountAt(point) { return readMounts().find(m => m.point === point); }
function executable(file) { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; } }
function fuseHelper() { return ['/usr/bin/fusermount3', '/bin/fusermount3', '/usr/bin/fusermount', '/bin/fusermount'].find(executable); }
function fuseAvailable() {
  try { fs.accessSync('/dev/fuse', fs.constants.R_OK | fs.constants.W_OK); return !!fuseHelper(); } catch { return false; }
}
async function prepareMount(point) {
  if (mountAt(point)) throw new Error('Folder montowania jest już zamontowany. Odmontuj go przed ponowną próbą.');
  await fsp.mkdir(point, { mode: 0o700, recursive: true });
  const stat = await fsp.lstat(point);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || await fsp.realpath(point) !== point)
    throw new Error('Folder montowania musi być zwykłym katalogiem należącym do Ciebie.');
  if ((await fsp.readdir(point)).length) throw new Error('Folder montowania nie jest pusty. Nie będziemy ukrywać istniejących plików: ' + point);
}
function rcloneArgs({ point, port, cacheDir, conf, cacheSizeGB, comCache }) {
  return [
    'mount', ':webdav:', point, `--webdav-url=http://127.0.0.1:${port}/`, '--webdav-vendor=other',
    ...(comCache ? ['--vfs-cache-mode=full', `--vfs-cache-max-size=${cacheSizeGB || 10}G`, '--vfs-cache-max-age=168h', '--vfs-write-back=3s'] : ['--vfs-cache-mode=off']),
    '--vfs-read-chunk-size=16M', '--vfs-read-chunk-size-limit=256M', '--buffer-size=1M',
    '--dir-cache-time=10s', '--poll-interval=0', '--timeout=2h', '--contimeout=30s',
    '--low-level-retries=20', '--transfers=2', '--umask=077', `--cache-dir=${cacheDir}`,
    '--log-level=NOTICE', '--no-checksum', `--config=${conf}`,
  ];
}
function run(file, args) {
  return new Promise((resolve, reject) => execFile(file, args, { timeout: 15000 }, (err, _, stderr) => err ? reject(new Error(String(stderr).trim() || err.message)) : resolve()));
}
class Mounter {
  constructor({ rclonePath, cacheDir, log, point = defaultMountPath() }) {
    this.rclonePath = rclonePath;
    this.cacheDir = cacheDir;
    this.log = log || (() => {});
    this.point = path.resolve(point);
    this.proc = null;
    this.mode = null;
    this.mountPath = null;
    this._mounting = null;
    this._unmounting = null;
  }
  hasRclone() { return executable(this.rclonePath); }
  mount(options) {
    if (this.mountPath) return Promise.resolve({ mode: this.mode, path: this.mountPath });
    if (this._mounting) return this._mounting;
    this._mounting = this._start(options).finally(() => { this._mounting = null; });
    return this._mounting;
  }
  async _start({ port, token, cacheSizeGB, comCache }) {
    if (this.proc) throw new Error('Poprzedni proces montowania nadal działa.');
    if (!this.hasRclone()) throw new Error('Nie znaleziono dołączonego programu rclone.');
    if (!fuseAvailable()) throw new Error('Brak dostępu do FUSE. Zainstaluj pakiet fuse3 i sprawdź /dev/fuse.');
    await prepareMount(this.point);
    const cacheDir = this.cacheDir;
    await fsp.mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const conf = path.join(cacheDir, 'rclone-vazio.conf');
    await fsp.writeFile(conf, '', { mode: 0o600 });
    const args = rcloneArgs({ point: this.point, port, cacheDir, conf, cacheSizeGB, comCache });
    // Authorization stays out of argv and logs. No allow-other, no root mount.
    const rc = new RcloneControl();
    const env = { ...rc.env(), RCLONE_WEBDAV_BEARER_TOKEN: token };
    const proc = spawn(this.rclonePath, [...args,...rc.args()], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    this.rc=rc;
    this.proc = proc;
    let exited = false, lastErr = '';
    this.log('Montowanie przez rclone / FUSE:', this.point);
    const onData = d => { rc.observe(d); for (const raw of d.toString().split(/\r?\n/).filter(Boolean)) { const line = raw.split(token).join('[ukryto]'); lastErr = line; this.log('[rclone]', line); } };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    const finish = code => {
      if (exited) return;
      exited = true;
      if (this.proc === proc && !this._unmounting) {
        const wasMounted = !!this.mountPath;
        this.proc = null; this.mountPath = null; this.mode = null;
        if (wasMounted && this.onUnexpectedExit) this.onUnexpectedExit(code);
      }
    };
    proc.on('error', e => { lastErr = e.message; finish(-1); });
    proc.on('exit', finish);
    try {
      for (let i = 0; i < 80; i++) {
        if (exited) throw new Error('rclone nie zdołał zamontować dysku: ' + lastErr);
        const m = mountAt(this.point);
        if (m && m.type === 'fuse.rclone' && this.proc === proc) {
          this.mountPath = this.point; this.mode = 'rclone';
          return { mode: this.mode, path: this.mountPath };
        }
        await sleep(250);
      }
      throw new Error('Przekroczono czas montowania dysku. ' + lastErr);
    } catch (e) {
      if (this.proc === proc) {
        try { proc.kill('SIGTERM'); } catch {}
        for (let i = 0; i < 40 && !exited; i++) await sleep(250);
      }
      throw e;
    }
  }
  async refreshDirectories() {
    if(this.mode==='rclone' && this.proc && this.rc) await this.rc.forget();
  }

  unmount() {
    if (this._unmounting) return this._unmounting;
    this._unmounting = this._stop().finally(() => { this._unmounting = null; });
    return this._unmounting;
  }
  async _stop() {
    if (this._mounting) await this._mounting.catch(() => {});
    const proc = this.proc;
    // Never unmount somebody else's drive or a non-FUSE mount.
    if (!proc) return;
    if (this.mountPath && mountAt(this.mountPath)?.type === 'fuse.rclone') {
      const helper = fuseHelper();
      if (!helper) throw new Error('Brak narzędzia fusermount3.');
      try { await run(helper, ['-u', this.mountPath]); }
      catch (e) { throw new Error('Nie udało się odmontować dysku. Zamknij pliki i okna Thunara: ' + e.message); }
    }
    if (proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill('SIGTERM'); } catch {}
      for (let i = 0; i < 60 && proc.exitCode === null && proc.signalCode === null; i++) await sleep(250);
    }
    if (proc.exitCode === null && proc.signalCode === null) throw new Error('Proces rclone nadal działa. Poczekaj na zakończenie transferów.');
    if (this.mountPath && mountAt(this.mountPath)) throw new Error('Folder nadal jest zamontowany.');
    this.proc = null; this.mode = null; this.mountPath = null;
  }
}
function pathWithin(parent, target) {
  const relative = path.relative(parent, target);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}
module.exports = { Mounter, defaultMountPath, fuseAvailable, readMounts, rcloneArgs, prepareMount, pathWithin };
