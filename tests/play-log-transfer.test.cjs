const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');

const source = readFileSync('dist/play-log-transfer.mjs', 'utf8');
const moduleSource = source.replace(/export \{[^}]+\};?\s*$/, 'globalThis.transfer = {MAX_EVENT_JSON_BYTES, encodeRun, readRun, uploadRun};');
const context = {TextEncoder, TextDecoder, JSON, Error, String, Number, Array, Object, Map, Set, unescape, encodeURIComponent, Promise};
vm.createContext(context);
vm.runInContext(moduleSource, context);
const {MAX_EVENT_JSON_BYTES, encodeRun, readRun, uploadRun} = context.transfer;

function event(seq, type = 'chain', extra = {}) {
  return {seq, at: seq, type, ...extra};
}

function bundle(events, overrides = {}) {
  const id = overrides.id || 'run-1';
  return {
    schemaVersion: 1, board: {rows: 7, columns: 5},
    manifest: {id, eventCount: events.length, lastSeq: events.length, ended: true},
    run: {id, seed: 'seed', mode: 'rogue', rules: 'overdrive-4', startedAt: '2026-01-01T00:00:00.000Z',
      events, integrity: {status: 'complete', issues: []}, ...overrides.run}
  };
}

function firestore() {
  const docs = new Map();
  const path = (...parts) => parts.join('/');
  const f = {
    doc(db, ...parts) { return {path: path(...parts)}; },
    collection(db, ...parts) { return {path: path(...parts)}; },
    async getDocFromServer(ref) { const value = docs.get(ref.path); return {exists: () => value !== undefined, data: () => value}; },
    async getDocsFromServer(ref) {
      const prefix = ref.path + '/';
      return {docs: [...docs.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({id: key.slice(prefix.length), exists: () => true, data: () => value}))};
    },
    async runTransaction(db, callback) {
      const transaction = {
        async get(ref) { const value = docs.get(ref.path); return {exists: () => value !== undefined, data: () => value}; },
        set(ref, value) { docs.set(ref.path, structuredClone(value)); }
      };
      return callback(transaction);
    }
  };
  return {db: {}, f, docs};
}

test('encodes contiguous complete runs into deterministic <=48KiB chunks', () => {
  const events = [event(1, 'run_start'), ...Array.from({length: 40}, (_, i) => event(i + 2, 'chain', {blob: 'x'.repeat(4000)})), event(42, 'run_end')];
  const encoded = encodeRun(bundle(events));
  assert.ok(encoded.chunks.length > 1);
  assert.equal(encoded.chunks[0].firstSeq, 1);
  assert.equal(encoded.chunks.at(-1).lastSeq, events.length);
  encoded.chunks.forEach((chunk, index) => {
    assert.equal(chunk.firstSeq, index ? encoded.chunks[index - 1].lastSeq + 1 : 1);
    assert.equal(chunk.eventCount, chunk.lastSeq - chunk.firstSeq + 1);
  });
  assert.ok(encoded.chunks.every(chunk => chunk.byteLength <= MAX_EVENT_JSON_BYTES));
  assert.ok(encoded.chunks.every(chunk => chunk.id === `chunk-${String(chunk.firstSeq).padStart(8, '0')}-${String(chunk.lastSeq).padStart(8, '0')}`));
});

test('rejects incomplete, duplicated, wrong-ID and oversized runs', () => {
  const cases = [
    [bundle([event(1, 'run_start'), event(2, 'chain')]), /run must end/],
    [bundle([event(1, 'run_start'), event(3, 'run_end')]), /contiguous/],
    [bundle([event(1, 'run_start'), event(2, 'run_end')], {id: 'a', run: {id: 'b'}}), /must match/],
    [bundle([event(1, 'run_start'), event(2, 'run_end')], {run: {integrity: {status: 'incomplete', issues: ['x']}}}), /integrity/],
    [bundle([event(1, 'run_start'), event(2, 'chain', {blob: 'x'.repeat(60 * 1024)}), event(3, 'run_end')]), /exceeds/]
  ];
  for (const [input, pattern] of cases) assert.throws(() => encodeRun(input), pattern);
});

test('uploads chunks before an immutable manifest and is retry-safe', async () => {
  const store = firestore();
  const input = bundle([event(1, 'run_start'), event(2), event(3, 'run_end')]);
  let allowed = true;
  const first = await uploadRun({db: store.db, f: store.f, uid: 'u1', bundle: input, isAllowed: () => allowed});
  assert.equal(first.manifest.chunkCount, 1);
  const paths = [...store.docs.keys()];
  const second = await uploadRun({db: store.db, f: store.f, uid: 'u1', bundle: input, isAllowed: () => allowed});
  assert.deepEqual(second.manifest, first.manifest);
  assert.deepEqual([...store.docs.keys()], paths);
  const read = await readRun({db: store.db, f: store.f, uid: 'u1', id: 'run-1', isAllowed: () => allowed});
  assert.deepEqual(read.events, input.run.events);
});

test('does not create the manifest when a chunk write fails and resumes without duplication', async () => {
  const store = firestore();
  const input = bundle([event(1, 'run_start'), ...Array.from({length: 30}, (_, i) => event(i + 2, 'chain', {blob: 'x'.repeat(4000)})), event(32, 'run_end')]);
  let calls = 0;
  const failing = {...store.f, async runTransaction(db, callback) { calls++; if (calls === 2) throw Error('network'); return store.f.runTransaction(db, callback); }};
  await assert.rejects(() => uploadRun({db: store.db, f: failing, uid: 'u1', bundle: input}), /network/);
  assert.equal([...store.docs.keys()].some(key => key.endsWith('/playLogRuns/run-1')), false);
  await uploadRun({db: store.db, f: store.f, uid: 'u1', bundle: input});
  assert.equal((await readRun({db: store.db, f: store.f, uid: 'u1', id: 'run-1'})).events.length, input.run.events.length);
});

test('enforces ownership before and after Firestore operations and rejects collisions', async () => {
  const store = firestore();
  const input = bundle([event(1, 'run_start'), event(2, 'run_end')]);
  let checks = 0;
  await uploadRun({db: store.db, f: store.f, uid: 'u1', bundle: input, isAllowed: () => { checks++; return true; }});
  assert.ok(checks >= 5);
  await assert.rejects(() => uploadRun({db: store.db, f: store.f, uid: 'u1', bundle: input, isAllowed: () => false}), /ownership/);
  const collision = bundle([event(1, 'run_start', {changed: true}), event(2, 'run_end')]);
  await assert.rejects(() => uploadRun({db: store.db, f: store.f, uid: 'u1', bundle: collision}), /collision/);
});

test('leaves the manifest unpublished when a previous partial writer left unexpected chunks', async () => {
  const store = firestore();
  const input = bundle([event(1, 'run_start'), event(2, 'run_end')]);
  const extra = {...encodeRun(input).chunks[0], id: 'chunk-00000001-00000001'};
  store.docs.set('users/u1/playLogRuns/run-1/chunks/' + extra.id, extra);
  await assert.rejects(uploadRun({db:store.db, f:store.f, uid:'u1', bundle:input}), /server chunks/);
  assert.equal(store.docs.has('users/u1/playLogRuns/run-1'), false);
});
