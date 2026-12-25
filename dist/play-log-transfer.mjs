const MAX_EVENT_JSON_BYTES = 48 * 1024;
const ROOT_COLLECTION = 'users';
const RUN_COLLECTION = 'playLogRuns';
const CHUNK_COLLECTION = 'chunks';

function fail(message) {
  throw new Error(`Play log transfer: ${message}`);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function utf8Bytes(value) {
  return new TextEncoder().encode(value).byteLength;
}

function stringify(value, label) {
  let result;
  try {
    result = JSON.stringify(value);
  } catch (error) {
    fail(`${label} is not JSON serializable (${error.message})`);
  }
  if (typeof result !== 'string') fail(`${label} is not JSON serializable`);
  return result;
}

function readSnapshot(snapshot) {
  if (!snapshot) return {exists: false, data: undefined};
  return {
    exists: typeof snapshot.exists === 'function' ? snapshot.exists() : Boolean(snapshot.exists),
    data: typeof snapshot.data === 'function' ? snapshot.data() : snapshot.data
  };
}

function sameJson(left, right) {
  // Firestore can return scalar document fields in a different order.
  return isRecord(left) && Object.keys(left).length === Object.keys(right).length &&
    Object.entries(right).every(([key, value]) => Object.hasOwn(left, key) && left[key] === value);
}

function eventError(event, message) {
  fail(`event ${event?.seq ?? '?'} ${message}`);
}

function validateBundle(bundle) {
  if (!isRecord(bundle)) fail('bundle must be an object');
  const {schemaVersion, board, manifest, run} = bundle;
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) fail('schemaVersion must be a positive integer');
  if (!isRecord(board) || !Number.isSafeInteger(board.rows) || !Number.isSafeInteger(board.columns)) {
    fail('board must contain integer rows and columns');
  }
  if (!isRecord(manifest) || !isRecord(run)) fail('manifest and run are required');
  if (typeof manifest.id !== 'string' || typeof run.id !== 'string' || !manifest.id || manifest.id !== run.id) {
    fail('manifest.id and run.id must match');
  }
  if (!Array.isArray(run.events) || run.events.length === 0) fail('run.events must be a non-empty array');
  if (!isRecord(run.integrity) || run.integrity.status !== 'complete' ||
      !Array.isArray(run.integrity.issues) || run.integrity.issues.length !== 0) {
    fail('run integrity must be complete with no issues');
  }
  if (manifest.ended !== true) fail('manifest must mark the run as ended');
  if (!Number.isSafeInteger(manifest.eventCount) || manifest.eventCount < 1 ||
      !Number.isSafeInteger(manifest.lastSeq) || manifest.lastSeq < 1) {
    fail('manifest eventCount and lastSeq must be positive integers');
  }
  if (manifest.eventCount !== run.events.length || manifest.lastSeq !== run.events.length) {
    fail('manifest eventCount/lastSeq does not match run.events');
  }
  if (run.events[0]?.type !== 'run_start') fail('run must start with run_start');
  if (run.events.at(-1)?.type !== 'run_end') fail('run must end with run_end');

  let previous = 0;
  for (const event of run.events) {
    if (!isRecord(event) || !Number.isSafeInteger(event.seq) || event.seq !== previous + 1) {
      eventError(event, 'must have contiguous sequence numbers starting at 1');
    }
    if (typeof event.type !== 'string' || !event.type) eventError(event, 'must have a type');
    if (!Number.isFinite(event.at)) eventError(event, 'must have a finite timestamp');
    if (event.runId !== undefined && event.runId !== run.id) eventError(event, 'runId does not match the run');
    previous = event.seq;
  }
  return {schemaVersion, board, manifest, run};
}

function chunkId(firstSeq, lastSeq) {
  return `chunk-${String(firstSeq).padStart(8, '0')}-${String(lastSeq).padStart(8, '0')}`;
}

function encodeRun(bundle) {
  const {schemaVersion, board, manifest, run} = validateBundle(bundle);
  const chunks = [];
  let current = [];
  const flush = () => {
    if (!current.length) return;
    const firstSeq = current[0].seq;
    const lastSeq = current.at(-1).seq;
    const json = stringify(current, `events ${firstSeq}-${lastSeq}`);
    const byteLength = utf8Bytes(json);
    chunks.push({
      id: chunkId(firstSeq, lastSeq), runId: run.id, schemaVersion,
      firstSeq, lastSeq, eventCount: current.length, byteLength, json
    });
    current = [];
  };
  for (const event of run.events) {
    const candidate = [...current, event];
    const candidateJson = stringify(candidate, `events ${candidate[0].seq}-${candidate.at(-1).seq}`);
    if (utf8Bytes(candidateJson) > MAX_EVENT_JSON_BYTES) {
      if (!current.length) eventError(event, `JSON payload exceeds ${MAX_EVENT_JSON_BYTES} bytes`);
      flush();
      const singleJson = stringify([event], `event ${event.seq}`);
      if (utf8Bytes(singleJson) > MAX_EVENT_JSON_BYTES) {
        eventError(event, `JSON payload exceeds ${MAX_EVENT_JSON_BYTES} bytes`);
      }
      current = [event];
    } else {
      current = candidate;
    }
  }
  flush();
  const metadata = {
    id: run.id, schemaVersion, seed: String(run.seed ?? ''), mode: String(run.mode ?? ''),
    rules: String(run.rules ?? ''), startedAt: run.startedAt ?? null,
    boardRows: board.rows, boardColumns: board.columns,
    firstSeq: 1, lastSeq: manifest.lastSeq, eventCount: manifest.eventCount,
    chunkCount: chunks.length, ended: true, status: 'complete'
  };
  return {metadata, chunks};
}

function manifestRef(db, f, uid, id) {
  return f.doc(db, ROOT_COLLECTION, uid, RUN_COLLECTION, id);
}

function chunkRef(db, f, uid, id, chunkIdValue) {
  return f.doc(db, ROOT_COLLECTION, uid, RUN_COLLECTION, id, CHUNK_COLLECTION, chunkIdValue);
}

async function allowed(isAllowed) {
  if (isAllowed && !(await isAllowed())) fail('ownership guard rejected the operation');
}

async function readServer(f, ref, isAllowed) {
  await allowed(isAllowed);
  const snapshot = await f.getDocFromServer(ref);
  await allowed(isAllowed);
  return readSnapshot(snapshot);
}

async function writeImmutable({db, f, ref, value, isAllowed}) {
  await allowed(isAllowed);
  if (typeof f.runTransaction !== 'function') fail('Firestore adapter must provide runTransaction');
  await f.runTransaction(db, async transaction => {
    await allowed(isAllowed);
    const existing = readSnapshot(await transaction.get(ref));
    if (existing.exists) {
      if (!sameJson(existing.data, value)) fail(`immutable document collision at ${ref.path ?? 'requested path'}`);
      return;
    }
    await allowed(isAllowed);
    transaction.set(ref, value);
  });
  await allowed(isAllowed);
}

function parseChunk(chunk) {
  if (!isRecord(chunk) || typeof chunk.json !== 'string' || utf8Bytes(chunk.json) > MAX_EVENT_JSON_BYTES) {
    fail(`chunk ${chunk?.id ?? '?'} has an invalid or oversized payload`);
  }
  let events;
  try { events = JSON.parse(chunk.json); } catch { fail(`chunk ${chunk.id} contains invalid JSON`); }
  if (!Array.isArray(events) || events.length !== chunk.eventCount ||
      events[0]?.seq !== chunk.firstSeq || events.at(-1)?.seq !== chunk.lastSeq) {
    fail(`chunk ${chunk.id} metadata does not match its JSON payload`);
  }
  return events;
}

async function readChunks({db, f, uid, id, isAllowed}) {
  await allowed(isAllowed);
  const snapshots = await f.getDocsFromServer(f.collection(db, ROOT_COLLECTION, uid, RUN_COLLECTION, id, CHUNK_COLLECTION));
  await allowed(isAllowed);
  return snapshots.docs.map(snapshot => snapshot.data()).sort((left, right) => left.firstSeq - right.firstSeq);
}

async function verifyChunks({db, f, uid, bundle, encoded, isAllowed}) {
  const chunks = await readChunks({db, f, uid, id: bundle.run.id, isAllowed});
  if (chunks.length !== encoded.chunks.length ||
      chunks.some((chunk, index) => !sameJson(chunk, encoded.chunks[index]))) {
    fail('server chunks do not match the local run');
  }
  const events = chunks.flatMap(parseChunk);
  const raw = stringify(events, 'verified events');
  const original = stringify(bundle.run.events, 'original events');
  if (raw !== original) fail('server events do not exactly match the local run');
  return events;
}

async function uploadRun({db, f, uid, bundle, isAllowed}) {
  if (typeof uid !== 'string' || !uid) fail('uid is required');
  const encoded = encodeRun(bundle);
  for (const chunk of encoded.chunks) {
    await writeImmutable({
      db, f, uid, isAllowed,
      ref: chunkRef(db, f, uid, bundle.run.id, chunk.id),
      value: chunk
    });
  }
  await verifyChunks({db, f, uid, bundle, encoded, isAllowed});
  const manifest = encoded.metadata;
  await writeImmutable({db, f, isAllowed, ref: manifestRef(db, f, uid, bundle.run.id), value: manifest});
  const storedManifest = await readServer(f, manifestRef(db, f, uid, bundle.run.id), isAllowed);
  if (!storedManifest.exists || !sameJson(storedManifest.data, manifest)) fail('server manifest does not exactly match the local run');
  return {manifest, chunks: encoded.chunks.map(({json, ...chunk}) => chunk), path: `users/${uid}/${RUN_COLLECTION}/${bundle.run.id}`};
}

async function readRun({db, f, uid, id, isAllowed}) {
  if (typeof uid !== 'string' || !uid || typeof id !== 'string' || !id) fail('uid and id are required');
  const storedManifest = await readServer(f, manifestRef(db, f, uid, id), isAllowed);
  if (!storedManifest.exists) fail(`run ${id} does not exist`);
  const manifest = storedManifest.data;
  if (!Number.isSafeInteger(manifest.chunkCount) || manifest.chunkCount < 1) fail('stored manifest has invalid chunkCount');
  const chunks = await readChunks({db, f, uid, id, isAllowed});
  if (chunks.length !== manifest.chunkCount) fail('stored run is missing chunks');
  const events = chunks.flatMap(parseChunk);
  if (manifest.id !== id || events.length !== manifest.eventCount ||
      events.at(-1)?.seq !== manifest.lastSeq || events.some((entry, index) => entry.seq !== index + 1) ||
      events[0]?.type !== 'run_start' || events.at(-1)?.type !== 'run_end' ||
      chunks.some(chunk => chunk.runId !== id || chunk.schemaVersion !== manifest.schemaVersion)) {
    fail('stored events do not match the manifest');
  }
  return {manifest, events};
}

export {MAX_EVENT_JSON_BYTES, encodeRun, readRun, uploadRun};
