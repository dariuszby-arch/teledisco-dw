'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { readMounts, rcloneArgs, prepareMount, pathWithin, fuseAvailable } = require('../src/mount-linux');
const autostart = require('../src/autostart-linux');
(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mx-test-'));
  try {
    assert.deepStrictEqual(readMounts(() => '1 2 0:1 / /home/mój\\040dysk rw - fuse.rclone :webdav: rw\n'), [{ point: '/home/mój dysk', type: 'fuse.rclone' }]);
    const point = path.join(temp, 'TeleDisco');
    await prepareMount(point);
    fs.writeFileSync(path.join(point, 'important.txt'), 'nie usuwaj');
    await assert.rejects(prepareMount(point), /nie jest pusty/);
    assert.strictEqual(fs.readFileSync(path.join(point, 'important.txt'), 'utf8'), 'nie usuwaj');
    const link = path.join(temp, 'link');
    fs.symlinkSync(point, link);
    await assert.rejects(prepareMount(link), /zwykłym katalogiem/);
    assert(pathWithin(point, path.join(point, 'x')));
    assert(!pathWithin(point, point + '-inne'));
    for (const comCache of [true, false]) {
      const args = rcloneArgs({ point, port: 43210, cacheDir: temp, conf: path.join(temp,'rclone.conf'), cacheSizeGB: 1, comCache });
      assert(args.includes(point));
      assert(args.includes('--umask=077'));
      assert(args.includes('--vfs-cache-mode=' + (comCache ? 'full' : 'writes')));
      assert(!args.some(a => /FileSystemName|--volname|--allow-other|bearer-token|taskkill/i.test(a)));
    }
    process.env.XDG_CONFIG_HOME = temp;
    autostart.setEnabled(true, '/home/test/TeleDisco DW.AppImage');
    assert(autostart.enabled());
    assert.match(fs.readFileSync(path.join(temp,'autostart','teledisco-dw.desktop'),'utf8'), /Exec="\/home\/test\/TeleDisco DW.AppImage" --oculto/);
    autostart.setEnabled(false);
    assert(!autostart.enabled());
    console.log('OK: FUSE, bezpieczny punkt montowania, parametry rclone, autostart XDG; dostępność /dev/fuse:', fuseAvailable());
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exitCode = 1; });
