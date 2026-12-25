const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const {game} = require('./harness.cjs');

const cloudSource = readFileSync('dist/cloud.js', 'utf8').replace(/initializeCloud\(\);\s*$/, '');
const pref = 'overdrive2248-play-log-autosync-v1:';
const outbox = 'overdrive2248-play-log-outbox-v1:';
const owner = JSON.stringify(['demo-2248-play-log', 'player-a']);

function cloud(app, uid = 'player-a') {
  app.run(cloudSource);
  app.run(`firebaseConfig = {projectId:'demo-2248-play-log'};
    user = {uid:${JSON.stringify(uid)}};
    sdk = Promise.resolve({f:{}});
    window.navigator = {onLine:true};
    refreshPlayLogPreference();`);
}

async function finishRogue(app, seed) {
  app.run(`startGame('rogue',${JSON.stringify(seed)});run.rogue.hands=1;`);
  assert.ok(app.run('findHint().length') >= 2);
  await app.run('path=findHint();commit()');
  assert.equal(app.run('run.status'), 'abandoned');
}

test('only new opted-in runs are queued; offline rollover and a different account preserve the pending run', async () => {
  let app = game();
  cloud(app);
  assert.equal(app.els.playLogAutoSync.checked, false);
  await finishRogue(app, 'PRE-CONSENT');
  assert.equal(app.run(`playLog.uploadQueue(${JSON.stringify(owner)}).ready.length`), 0);

  app.run('window.navigator.onLine=false;');
  app.els.playLogAutoSync.checked = true;
  app.els.playLogAutoSync.onchange();
  await finishRogue(app, 'OFFLINE');
  const id = app.run('run.id');
  assert.equal(app.data[outbox + id], owner);
  assert.match(app.els.playLogSyncStatus.textContent, /オフライン/);

  app = game(app.data);
  cloud(app, 'player-b');
  app.run("let uploads=0;loadPlayLogTransfer=async()=>({uploadRun:async()=>{uploads++;}});");
  app.els.playLogAutoSync.checked = true;
  app.els.playLogAutoSync.onchange();
  await app.run('syncPlayLogs()');
  assert.equal(app.run('uploads'), 0);
  assert.equal(app.data[outbox + id], owner);

  app.run("user={uid:'player-a'};refreshPlayLogPreference();");
  assert.equal(app.els.playLogAutoSync.checked, true);
  await app.run('syncPlayLogs()');
  assert.equal(app.run('uploads'), 1);
  assert.equal(app.data[outbox + id], undefined);
  assert.match(app.els.playLogSyncStatus.textContent, /1件を同期/);
});

test('normal mode termination queues its log and protects it under local retention until acknowledged', async () => {
  const app = game();
  cloud(app);
  app.data[pref + owner] = 'on';
  app.run("window.navigator.onLine=false;startGame('normal','NORMAL-QUEUE')");
  const id = app.run('run.id');
  await app.run('path=findHint();commit()');
  app.run("startGame('score60','OTHER');startGame('normal','REPLACE-PAUSED');");
  assert.equal(app.data[outbox + id], owner);
  app.run("user={uid:'other'};for(let i=0;i<16;i++){startGame('score60','ROLLOVER-'+i);finishRun('complete',60000,false);}");
  const archived = JSON.parse(app.run(`JSON.stringify(playLog.uploadQueue(${JSON.stringify(owner)}).ready)`));
  const pinnedRun = archived.find(bundle => bundle.run.id === id);
  assert.equal(pinnedRun?.run.events.at(-1).reason, 'restart');
  app.run(`playLog.releaseUpload(${JSON.stringify(id)},'other');`);
  assert.equal(app.data[outbox + id], owner);
});

test('failed sends remain queued, opt-out pauses a running send, and a later retry acknowledges it', async () => {
  const app = game();
  cloud(app);
  app.data[pref + owner] = 'on';
  app.run('window.navigator.onLine=false;');
  await finishRogue(app, 'RETRY');
  const id = app.run('run.id');
  app.run(`window.navigator.onLine=true;
    let attempts=0;
    loadPlayLogTransfer=async()=>({uploadRun:async()=>{attempts++;throw Object.assign(new Error('denied'),{code:'permission-denied'});}});`);
  await app.run('syncPlayLogs()');
  assert.match(app.els.playLogSyncStatus.textContent, /送信待ち/);
  assert.equal(app.data[outbox + id], owner);
  app.run(`let finishSend;
    loadPlayLogTransfer=async()=>({uploadRun:async({isAllowed})=>{
      await new Promise(resolve=>finishSend=resolve);
      if(!isAllowed())throw Error('cancelled');
    }});`);
  const sending = app.run('syncPlayLogs()');
  await new Promise(setImmediate);
  app.els.playLogAutoSync.checked = false;
  app.els.playLogAutoSync.onchange();
  app.run('finishSend()');
  await sending;
  assert.equal(app.data[outbox + id], owner);
  app.run('loadPlayLogTransfer=async()=>({uploadRun:async()=>{attempts++;}});');
  app.data[pref + owner] = 'on';
  await app.run('syncPlayLogs()');
  assert.equal(app.run('attempts'), 2);
  assert.equal(app.data[outbox + id], undefined);
});

const emulatorHost = process.env.PLAY_LOG_FIRESTORE_EMULATOR;
test('seeded play syncs to a real Firestore emulator and survives retry and readback', {skip: !emulatorHost}, async t => {
  assert.match(emulatorHost, /^127\.0\.0\.1:[0-9]+$/);
  const {initializeTestEnvironment, assertFails} = require('@firebase/rules-unit-testing');
  const f = require('firebase/firestore');
  const transfer = await import('../dist/play-log-transfer.mjs');
  const projectId = 'demo-2248-play-log';
  const app = game();
  cloud(app);
  const rules = app.run("rulesFor('player-a')");
  const environment = await initializeTestEnvironment({
    projectId, firestore: {host: '127.0.0.1', port: Number(emulatorHost.split(':')[1]), rules}
  });
  const db = environment.authenticatedContext('player-a').firestore();
  try {
    app.run('window.navigator.onLine=false;');
    app.els.playLogAutoSync.checked = true;
    app.els.playLogAutoSync.onchange();
    app.run("startGame('rogue','FIRESTORE-REPLAY')");
    for (let i = 0; i < 20 && app.run("run.status==='playing'"); i++) {
      if (app.run("run.rogue.phase==='reward'")) {
        app.run(`(() => {
          const offers=run.rogue.offers;
          const kind=['eraseTile','extraHands','doubleAll','rainbow',...offers].find(k=>offers.includes(k));
          const target=kind==='eraseTile'?0:kind==='defuse'?specials.indexOf('bomb'):rewardCards(kind)[0]?.id;
          if(!chooseReward(kind,target))throw Error('Invalid reward');
        })()`);
      } else {
        await app.run('path=findHint();commit()');
      }
    }
    if (app.run("run.status==='playing'")) app.run("finishRun('abandoned',elapsed(),false)");
    const bundle = JSON.parse(app.run(`JSON.stringify(playLog.uploadQueue(${JSON.stringify(owner)}).ready[0])`));
    const id = bundle.run.id;
    const expected = transfer.encodeRun(bundle);
    assert.ok(expected.chunks.length > 1);
    const manifestRef = f.doc(db, 'users', 'player-a', 'playLogRuns', id);
    const chunkRef = f.collection(manifestRef, 'chunks');

    let writes = 0;
    const interrupted = {...f, runTransaction(database, callback) {
      writes++;
      if (writes === 2) throw Error('simulated network interruption');
      return f.runTransaction(database, callback);
    }};
    await assert.rejects(transfer.uploadRun({db, f: interrupted, uid: 'player-a', bundle}),
      /simulated network interruption/);
    assert.equal((await f.getDocFromServer(manifestRef)).exists(), false);
    assert.equal((await f.getDocsFromServer(chunkRef)).size, 1);

    app.run(`var sendToEmulator;
      loadPlayLogTransfer=async()=>({uploadRun:args=>sendToEmulator(args)});
      window.navigator.onLine=true;`);
    app.run('value => {sendToEmulator=value;}')(args => transfer.uploadRun({...args, db, f}));
    await app.run('syncPlayLogs()');
    assert.equal(app.data[outbox + id], undefined, app.els.playLogSyncStatus.textContent);
    assert.match(app.els.playLogSyncStatus.textContent, /1件を同期/);

    const restored = await transfer.readRun({db, f, uid: 'player-a', id});
    assert.deepEqual(restored.events, bundle.run.events);
    assert.deepEqual(restored.manifest, expected.metadata);
    await transfer.uploadRun({db, f, uid: 'player-a', bundle});
    assert.equal((await f.getDocsFromServer(chunkRef)).size, expected.chunks.length);

    const other = environment.authenticatedContext('player-b').firestore();
    const guest = environment.unauthenticatedContext().firestore();
    const otherRef = f.doc(other, manifestRef.path);
    await assertFails(f.getDocFromServer(otherRef));
    await assertFails(f.getDocsFromServer(f.collection(otherRef, 'chunks')));
    await assertFails(f.setDoc(f.doc(other, 'users', 'player-a', 'playLogRuns', 'foreign'), {
      ...expected.metadata, id: 'foreign'
    }));
    await assertFails(f.getDocFromServer(f.doc(guest, manifestRef.path)));
    await assertFails(f.updateDoc(manifestRef, {seed: 'modified'}));
    const lateChunk = {...expected.chunks[0], id:'chunk-00000001-00000001', lastSeq:1, eventCount:1};
    await assertFails(f.setDoc(f.doc(chunkRef, lateChunk.id), lateChunk));
    t.diagnostic(`${restored.events.length} events in ${expected.chunks.length} chunks restored from ${projectId}`);
  } finally {
    await environment.cleanup();
  }
});
