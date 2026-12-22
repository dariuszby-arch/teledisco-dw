'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const bigInt = require('big-integer');
const { Api } = require('telegram');
const { IndexStore } = require('../src/index-store');
const { TelegramStorage } = require('../src/telegram');
const { auditIndex } = require('../src/index-audit');
const { Engine } = require('../src/engine');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'td-audit-'));
const delay = async () => {};
const ref = { type: 'channel', id: '42', hash: '10' };
const make = name => new IndexStore(path.join(root, name, 'indice.json'));
const put = (idx, p, parts, size=10) => idx.putFile(p, { size, parts });
const options = { delay, accountId: '5' };
const storage = {
  async verifyIndexAccess() {},
  async verifyIndexMessages(r, ids) { return new Map(ids.map(id => [id, id !== 2])); },
  async deleteMessages() { throw Error('Must never delete remote data'); },
};
async function rawApiTests() {
  const t = Object.create(TelegramStorage.prototype);
  t.peer = new Api.InputPeerChannel({ channelId: bigInt(42), accessHash: bigInt(10) });
  const peer = new Api.PeerChannel({ channelId: bigInt(42) });
  const existing = new Api.Message({ id: 1, peerId: peer, media: { document: {} } });
  const gone = new Api.MessageEmpty({ id: 2 });
  const owner = new Api.Channel({ id: bigInt(42), creator: true });
  let response = { messages: [gone, existing] };
  t.client = { async invoke(req) {
    if (req instanceof Api.channels.GetChannels) return { chats: [owner] };
    assert(req instanceof Api.channels.GetMessages);
    assert.deepStrictEqual(req.id.map(x => x.id), [1, 2]);
    return response;
  } };
  await t.verifyIndexAccess(null, '5');
  assert.deepStrictEqual(await t.verifyIndexMessages(null, [1, 2], '5'), new Map([[2, false], [1,true]]));
  response = { messages: [gone] };
  await assert.rejects(t.verifyIndexMessages(null, [1, 2], '5'), /Niepełna/);
  response = { messages: [gone, new Api.MessageEmpty({ id: 1, peerId: new Api.PeerChannel({ channelId: bigInt(99) }) })] };
  await assert.rejects(t.verifyIndexMessages(null, [1, 2], '5'), /Niezgodność/);
  response = { messages: [gone, gone] };
  await assert.rejects(t.verifyIndexMessages(null, [1, 2], '5'), /Niejednoznaczna/);
  response = {};
  await assert.rejects(t.verifyIndexMessages(null, [1, 2], '5'), /Brak pełnej/);
  t.client.invoke = async () => ({ chats: [new Api.ChannelForbidden({ id: bigInt(42) })] });
  await assert.rejects(t.verifyIndexAccess(null, '5'), /Brak potwierdzenia/);
  t.client.getMe = async () => ({ id: bigInt(5) });
  await t.verifyIndexAccess({ type:'self' }, '5');
  t.client.invoke = async req => { assert(req instanceof Api.messages.GetMessages); return { messages: [new Api.Message({ id:1, peerId:new Api.PeerUser({ userId:bigInt(5) }), media:{ photo:{} } }), gone] }; };
  assert.deepStrictEqual(await t.verifyIndexMessages({type:'self'}, [1,2], '5'), new Map([[1,true],[2,false]]));
  console.log('OK: raw Telegram responses: explicit MessageEmpty by ID, access, full response and peer validation');
}
(async () => {
  await rawApiTests();
  const index = make('success');
  put(index, '/keep', [{msgId:1}]);
  put(index, '/stale-root', [{msgId:2}], 100);
  index.mkdirp('/folder');
  put(index, '/folder/broken-multipart', [{msgId:2, chat:ref, dono:true, cx:'encrypted'}, {msgId:3, chat:ref, dono:true}], 300);
  put(index, '/folder/shared-part', [{msgId:3, chat:ref, dono:true}], 10);
  put(index, '/self', [{msgId:2, chat:{type:'self'}}], 50);
  put(index, '/external', [{msgId:2, chat:{type:'user', id:'4'}}], 200);
  put(index, '/empty', [], 0);
  put(index, '/invalid', [{msgId:0}], 20);
  index.meta.custom = { keep:true };
  index.saveNow();
  let changes=0; index.onChange=()=>changes++;
  const r = await auditIndex(index, storage, options);
  assert.strictEqual(r.removedFiles, 3);
  assert.strictEqual(r.removedBytes, 450);
  assert.strictEqual(r.skippedFiles, 2);
  assert.strictEqual(index.stats().files, 5);
  assert.strictEqual(index.stats().bytes, 240);
  assert(index.get('/keep') && index.get('/folder/shared-part') && index.get('/external') && index.get('/empty') && index.get('/invalid'));
  assert(!index.get('/stale-root') && !index.get('/folder/broken-multipart') && !index.get('/self'));
  const backup = JSON.parse(fs.readFileSync(path.join(path.dirname(index.file), r.backup)));
  assert(backup.nodes.some(n => n.path === '/stale-root'));
  assert.deepStrictEqual(index.meta.custom, {keep:true});
  assert.strictEqual(changes, 1);
  const loaded = new IndexStore(index.file); assert(loaded.load()); assert.deepStrictEqual(loaded.stats(), index.stats());
  const again = await auditIndex(index, storage, options); assert.strictEqual(again.removedFiles,0); assert.strictEqual(again.backup,null);
  console.log('OK: root, owned folder channels, multipart/shared references, self, skip uncertain/external, backup, counters and idempotence');

  const transient = make('transient');
  put(transient, '/reappears', [{msgId:2}]); transient.saveNow();
  let attempts=0;
  const t = await auditIndex(transient,{...storage, async verifyIndexMessages(ref,ids) {
    attempts++; return new Map(ids.map(id=>[id,attempts>1]));
  }},options);
  assert.equal(attempts,2); assert.equal(t.removedFiles,0); assert(transient.get('/reappears'));
  console.log('OK: transient missing reply is not enough to remove an entry');

  for (const kind of ['network','FLOOD_WAIT_42','permission','ambiguous','concurrent','backup-fail','save-fail']) {
    const idx=make(kind);
    // >100 distinct messages: first batch contains a confirmed missing entry; second may fail.
    for(let i=1;i<=101;i++) put(idx,'/f'+i,[{msgId:i}],1);
    idx.saveNow();
    const before=fs.readFileSync(idx.file,'utf8');
    let calls=0;
    const fake={ ...storage, async verifyIndexMessages(ref,ids) {
      calls++;
      if (calls===2) {
        if (kind==='network' || kind.startsWith('FLOOD') || kind==='permission') throw new Error(kind);
        if (kind==='ambiguous') return new Map();
        if (kind==='concurrent') { put(idx,'/new',[{msgId:500}],1); }
      }
      return storage.verifyIndexMessages(ref,ids);
    }};
    if(kind==='backup-fail') {
      const old=fs.writeFileSync;
      fs.writeFileSync=function(file,...args) { if(String(file).includes('indice-przed-kontrola-')) throw Error('disk full'); return old.call(fs,file,...args); };
      try { await assert.rejects(auditIndex(idx,fake,options),/disk full/); }
      finally { fs.writeFileSync=old; }
    } else if (kind==='save-fail') {
      idx.saveNow=()=>{throw Error('disk full');};
      await assert.rejects(auditIndex(idx,fake,options),/Nie udało się zapisać/);
    } else {
      await assert.rejects(auditIndex(idx,fake,options));
    }
    assert(idx.get('/f2'),kind+' must keep the stale candidate');
    assert.strictEqual(idx.stats().files,kind==='concurrent'?102:101);
    clearTimeout(idx._saveTimer);
    assert.strictEqual(fs.readFileSync(idx.file,'utf8'),before);
    console.log('OK: no audit cleanup on',kind);
  }
  const engine=new Engine({dataDir:path.join(root,'engine'),rclonePath:'x',config:{}});
  engine.tg={...storage,peer:{}}; engine.user={id:'5'}; engine.status='conectado';
  put(engine.index,'/missing',[{msgId:2}]); engine.index.saveNow();
  const e=await engine.verificarIndice();
  assert.strictEqual(e.removedFiles,1);
  assert(!engine.index.get('/missing'));
  assert.equal(engine.state().indexAudit.result.removedFiles,1);
  clearTimeout(engine._backupTimer); clearTimeout(engine._emitT); clearTimeout(engine.index._saveTimer);
  console.log('OK: engine audit works without selected conversations');
})().then(()=>{fs.rmSync(root,{recursive:true,force:true}); console.log('ALL INDEX AUDIT TESTS PASSED');process.exit(0);}).catch(e=>{console.error(e);process.exit(1);});
