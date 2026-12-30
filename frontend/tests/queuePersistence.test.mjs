import assert from 'node:assert/strict';
import test from 'node:test';
import { queueHarness, memoryStorage, deferred } from './helpers/queueHarness.mjs';

const recoveryKey = 'ai_transcriber_history_recovery';
const record = (extra = {}) => ({ localId: 'local', backendId: 'task', name: 'recording.wav', status: 'done',
  resultText: 'Saved wording', segments: [{ id: 's', start: 0, end: 1, text: 'Saved wording' }], ...extra });
const snapshot = (extra = {}) => ({ event: 'snapshot', file_id: 'task', filename: 'recording.wav', status: 'done',
  result: { text: 'Completed wording', segments: [{ id: 's', start: 0, end: 1, text: 'Completed wording' }], language: 'en' }, ...extra });

test('a failed history GET cannot write an empty replacement; retry preserves disk history', async () => {
  let offline = true;
  const hook = queueHarness({ api: { getHistory: async () => { if (offline) throw Error('offline'); return [record()]; } } });
  try {
    await hook.flush(); await hook.advance();
    assert.equal(hook.result.historyPersistence.state, 'error');
    assert.equal(hook.requests.length, 0);
    offline = false; hook.result.historyPersistence.retry(); await hook.flush(); await hook.advance();
    assert.equal(hook.result.filesQueue[0].resultText, 'Saved wording');
    assert(hook.requests.every(request => request.method !== 'PUT' || request.records.length === 1));
  } finally { hook.dispose(); }
});

test('a recovery copy is written before PUT and wins over stale server history after restart', async () => {
  const storage = memoryStorage();
  let hook = queueHarness({ storage, api: { getHistory: async () => [record()], saveHistory: async () => { throw Error('disk unavailable'); } } });
  try {
    await hook.flush();
    hook.result.saveTranscriptEdits('local', 'User correction', [{ id: 's', start: 0, end: 1, text: 'User correction' }]);
    assert.equal(JSON.parse(storage.getItem(recoveryKey)).records[0].resultText, 'User correction');
    await hook.advance(); assert.equal(hook.result.historyPersistence.state, 'error');
    hook.dispose();
    hook = queueHarness({ storage, api: { getHistory: async () => [record()] } });
    await hook.flush();
    assert.equal(hook.result.filesQueue[0].resultText, 'User correction');
    await hook.advance();
    assert.equal(hook.requests.at(-1).records[0].resultText, 'User correction');
    assert.equal(storage.getItem(recoveryKey), null);
  } finally { hook.dispose(); }
});

test('a completed worker result survives slow restoration of a saved idle task', async () => {
  const restoring = deferred();
  const hook = queueHarness({ api: { getHistory: async () => [record({ status: 'idle', cacheId: 'cache', resultText: '', segments: [] })], restoreAudio: () => restoring.promise } });
  try {
    await hook.flush();
    hook.result.applyProgress(snapshot({ status: 'transcribing', result: { text: '', segments: [], language: 'en' } }));
    hook.result.applyProgress(snapshot({ event: 'status' }));
    await hook.flush();
    restoring.resolve({ media_id: 'restored', tracks: [] }); await hook.flush();
    assert.equal(hook.result.filesQueue[0].status, 'done');
    assert.equal(hook.result.filesQueue[0].resultText, 'Completed wording');
  } finally { hook.dispose(); }
});

test('an unknown completed reconnect snapshot restores its text and reviews', async () => {
  const hook = queueHarness();
  try {
    await hook.flush(); hook.result.applyProgress(snapshot()); await hook.flush();
    assert.equal(hook.result.filesQueue[0].resultText, 'Completed wording');
    assert.equal(hook.result.filesQueue[0].segments.length, 1);
  } finally { hook.dispose(); }
});

test('saved edits beat original worker snapshots in either history arrival order', async () => {
  for (const snapshotFirst of [false, true]) {
    const reading = deferred();
    const hook = queueHarness({ api: { getHistory: () => reading.promise } });
    try {
      if (snapshotFirst) hook.result.applyProgress(snapshot());
      reading.resolve([record({ updatedAt: 123 })]); await hook.flush();
      if (!snapshotFirst) hook.result.applyProgress(snapshot());
      await hook.flush();
      assert.equal(hook.result.filesQueue[0].resultText, 'Saved wording');
    } finally { hook.dispose(); }
  }
});

test('removed tasks are forgotten and cannot resurrect on reconnect or reload', async () => {
  const storage = memoryStorage(); const forgotten = [];
  let hook = queueHarness({ storage, api: { getHistory: async () => [record()], forgetTask: async id => { forgotten.push(id); } } });
  try {
    await hook.flush(); await hook.result.cancelOrRemove(hook.result.filesQueue[0]);
    hook.result.applyProgress(snapshot()); await hook.flush();
    assert.equal(hook.result.filesQueue.length, 0); assert.deepEqual(forgotten, ['task']);
    hook.dispose();
    hook = queueHarness({ storage, api: { getHistory: async () => [record()] } });
    hook.result.applyProgress(snapshot()); await hook.flush();
    assert.equal(hook.result.filesQueue.length, 0);
  } finally { hook.dispose(); }
});

test('PUT, Clear and new records are serialized; clearing does not remove later additions', async () => {
  const first = deferred(), order = []; let active = 0, maximum = 0;
  const hook = queueHarness({ api: {
    getHistory: async () => [record()],
    saveHistory: async records => { active++; maximum = Math.max(maximum, active); order.push(['PUT', records.map(r => r.resultText)]); if (order.length === 1) await first.promise; active--; },
    clearHistory: async () => { active++; maximum = Math.max(maximum, active); order.push(['DELETE']); active--; },
  } });
  try {
    await hook.flush();
    hook.result.saveTranscriptEdits('local', 'First edit', [{ id: 's', start: 0, end: 1, text: 'First edit' }]);
    await hook.advance();
    const clearing = hook.result.clearQueue();
    hook.result.applyProgress(snapshot({ file_id: 'new-task', filename: 'new.wav' }));
    await hook.flush(); assert.equal(order.length, 1);
    first.resolve(); await clearing; await hook.flush(); await hook.advance();
    assert.equal(maximum, 1);
    assert.deepEqual(order.map(item => item[0]), ['PUT', 'DELETE', 'PUT']);
    assert.equal(hook.result.filesQueue.length, 1); assert.equal(hook.result.filesQueue[0].backendId, 'new-task');
    assert.deepEqual(Array.from(order.at(-1)[1]), ['Completed wording']);
  } finally { hook.dispose(); }
});

test('double-clicking pause makes one request and the initial state request cannot undo it', async () => {
  const reading = deferred(), pausing = deferred(); let calls = 0;
  const hook = queueHarness({ api: { getQueueState: () => reading.promise, pauseQueue: async () => { calls++; await pausing.promise; } } });
  try {
    await hook.flush();
    const first = hook.result.togglePause(); const second = hook.result.togglePause();
    assert.equal(calls, 1); pausing.resolve(); await Promise.all([first, second]);
    reading.resolve({ is_paused: false }); await hook.flush();
    assert.equal(hook.result.isQueuePaused, true); assert.equal(hook.result.isPausePending, false);
  } finally { hook.dispose(); }
});

test('attaching a replacement recording clears a stale audio inspection error', async () => {
  const hook = queueHarness({ api: { getHistory: async () => [record({ cacheId: 'missing' })], restoreAudio: async () => { throw Error('missing audio'); } } });
  try {
    await hook.flush(); assert(hook.result.filesQueue[0].inspectionError);
    await hook.result.attachListeningSource('local', new File(['audio'], 'recording.wav')); await hook.flush();
    assert.equal(hook.result.filesQueue[0].inspectionError, undefined);
    assert.equal(hook.result.filesQueue[0].mediaId, 'prepared');
    assert.equal(hook.result.filesQueue[0].resultText, 'Saved wording');
  } finally { hook.dispose(); }
});

test('a successful newer save removes stale recovery when browser quota blocks its replacement', async () => {
  const storage = memoryStorage(); let offline = true, quota = false, server;
  const setItem = storage.setItem;
  storage.setItem = (key, value) => { if (quota && key === recoveryKey) throw Error('QuotaExceededError'); setItem(key, value); };
  const hook = queueHarness({ storage, api: { getHistory: async () => [record()], saveHistory: async records => {
    if (offline) throw Error('offline'); server = structuredClone(records);
  } } });
  try {
    await hook.flush();
    hook.result.saveTranscriptEdits('local', 'First edit', [{ id: 's', start: 0, end: 1, text: 'First edit' }]);
    await hook.advance(); assert.equal(JSON.parse(storage.getItem(recoveryKey)).records[0].resultText, 'First edit');
    const stale = JSON.parse(storage.getItem(recoveryKey));
    stale.savedAt = Date.now() + 60_000; // Clock changes must not make this copy authoritative forever.
    storage.setItem(recoveryKey, JSON.stringify(stale));
    quota = true; offline = false;
    hook.result.saveTranscriptEdits('local', 'Latest edit', [{ id: 's', start: 0, end: 1, text: 'Latest edit' }]);
    await hook.advance();
    assert.equal(server[0].resultText, 'Latest edit');
    assert.equal(storage.getItem(recoveryKey), null);
  } finally { hook.dispose(); }
});

test('successful Clear cannot revive stale recovery after a quota error', async () => {
  const storage = memoryStorage(); let quota = false;
  const setItem = storage.setItem;
  storage.setItem = (key, value) => { if (quota && key === recoveryKey) throw Error('QuotaExceededError'); setItem(key, value); };
  const hook = queueHarness({ storage, api: { getHistory: async () => [record()], saveHistory: async () => { throw Error('offline'); } } });
  try {
    await hook.flush();
    hook.result.saveTranscriptEdits('local', 'Pending edit', [{ id: 's', start: 0, end: 1, text: 'Pending edit' }]);
    await hook.advance(); assert(storage.getItem(recoveryKey));
    quota = true; await hook.result.clearQueue(); await hook.flush();
    assert.equal(hook.result.filesQueue.length, 0);
    assert.equal(storage.getItem(recoveryKey), null);
  } finally { hook.dispose(); }
});

test('independently changed disk wording and pending local edits are both retained', async () => {
  const storage = memoryStorage();
  let hook = queueHarness({ storage, api: { getHistory: async () => [record()], saveHistory: async () => { throw Error('offline'); } } });
  try {
    await hook.flush();
    hook.result.saveTranscriptEdits('local', 'Pending local wording', [{ id: 's', start: 0, end: 1, text: 'Pending local wording' }]);
    await hook.advance(); hook.dispose();
    hook = queueHarness({ storage, api: { getHistory: async () => [record({ resultText: 'Independently saved wording', segments: [{ id: 's', start: 0, end: 1, text: 'Independently saved wording' }] })] } });
    await hook.flush();
    assert.equal(hook.result.filesQueue.length, 2);
    assert.deepEqual(Array.from(hook.result.filesQueue, file => file.resultText).sort(), ['Independently saved wording', 'Pending local wording'].sort());
    assert(hook.result.filesQueue.some(file => file.file.name.includes('(recovered edits)')));
  } finally { hook.dispose(); }
});

test('new edits after a failed initial GET have partial recovery and merge with unread disk records', async () => {
  const storage = memoryStorage();
  let hook = queueHarness({ storage, api: { getHistory: async () => { throw Error('offline'); } } });
  try {
    await hook.flush();
    hook.result.applyProgress(snapshot({ file_id: 'new-task', filename: 'new.wav' })); await hook.flush();
    const localId = hook.result.filesQueue[0].localId;
    hook.result.saveTranscriptEdits(localId, 'Offline user edit', [{ id: 's', start: 0, end: 1, text: 'Offline user edit' }]);
    assert.equal(JSON.parse(storage.getItem(recoveryKey)).complete, false);
    await hook.advance(); assert.equal(hook.requests.length, 0); hook.dispose();
    hook = queueHarness({ storage, api: { getHistory: async () => [record()] } }); await hook.flush();
    assert.equal(hook.result.filesQueue.length, 2);
    assert(hook.result.filesQueue.some(file => file.resultText === 'Offline user edit'));
    assert(hook.result.filesQueue.some(file => file.resultText === 'Saved wording'));
  } finally { hook.dispose(); }
});

test('an earlier in-flight ACK cannot delete recovery for a newer pending edit', async () => {
  const storage = memoryStorage(), first = deferred(), second = deferred(); let calls = 0;
  const hook = queueHarness({ storage, api: { getHistory: async () => [record()], saveHistory: async () => { calls++; await (calls === 1 ? first.promise : second.promise); } } });
  try {
    await hook.flush();
    hook.result.saveTranscriptEdits('local', 'First edit', [{ id: 's', start: 0, end: 1, text: 'First edit' }]); await hook.advance();
    hook.result.saveTranscriptEdits('local', 'Second edit', [{ id: 's', start: 0, end: 1, text: 'Second edit' }]);
    first.resolve(); await hook.flush();
    assert.equal(JSON.parse(storage.getItem(recoveryKey)).records[0].resultText, 'Second edit');
    second.resolve(); await hook.flush(); assert.equal(storage.getItem(recoveryKey), null);
  } finally { first.resolve(); second.resolve(); hook.dispose(); }
});

test('malformed recovery blocks automatic writes and leaves disk history protected', async () => {
  const storage = memoryStorage({ [recoveryKey]: JSON.stringify({ version: 1, records: [null] }) });
  const hook = queueHarness({ storage, api: { getHistory: async () => [record()] } });
  try {
    await hook.flush(); await hook.advance();
    assert.equal(hook.result.historyPersistence.state, 'error'); assert.equal(hook.requests.length, 0);
  } finally { hook.dispose(); }
});

test('a failed retranscription upload keeps the previous edited transcript exportable', async () => {
  const hook = queueHarness({ api: { getHistory: async () => [record({ cacheId: 'cache', updatedAt: 123 })], uploadFile: async () => { throw Error('Model unavailable'); } } });
  try {
    await hook.flush(); await hook.result.retranscribeFile('local', { tracksToSpeakers: false }); await hook.flush();
    const file = hook.result.filesQueue[0];
    assert.equal(file.status, 'done'); assert.equal(file.resultText, 'Saved wording'); assert.equal(file.updatedAt, 123);
    assert.match(file.warning, /previous transcript was kept.*Model unavailable/);
  } finally { hook.dispose(); }
});

test('a failed worker rerun restores the previous result and ignores late failure snapshots', async () => {
  const hook = queueHarness({ api: { getHistory: async () => [record({ cacheId: 'cache' })] } });
  try {
    await hook.flush(); await hook.result.retranscribeFile('local', { tracksToSpeakers: false }); await hook.flush();
    assert.equal(hook.result.filesQueue[0].status, 'queued'); assert(hook.result.filesQueue[0].previousResult);
    hook.result.applyProgress({ file_id: 'uploaded', event: 'status', status: 'error', message: 'GPU out of memory' }); await hook.flush();
    assert.equal(hook.result.filesQueue[0].status, 'done'); assert.equal(hook.result.filesQueue[0].resultText, 'Saved wording');
    hook.result.applyProgress(snapshot({ file_id: 'uploaded', status: 'error', result: { text: '', segments: [], language: 'en' } })); await hook.flush();
    assert.equal(hook.result.filesQueue.length, 1); assert.equal(hook.result.filesQueue[0].status, 'done');
  } finally { hook.dispose(); }
});

test('rerun backups survive reload when an error snapshot arrives before history', async () => {
  const reading = deferred();
  const previousResult = { resultText: 'Saved wording', segments: record().segments, updatedAt: 123 };
  const hook = queueHarness({ api: { getHistory: () => reading.promise } });
  try {
    hook.result.applyProgress(snapshot({ status: 'error', result: { text: '', segments: [], language: 'en' } }));
    reading.resolve([record({ status: 'idle', resultText: '', segments: [], cacheId: 'cache', previousResult })]); await hook.flush();
    assert.equal(hook.result.filesQueue[0].status, 'done');
    assert.equal(hook.result.filesQueue[0].resultText, 'Saved wording');
  } finally { hook.dispose(); }
});

test('legacy recovery and old envelopes keep both independently saved versions', async () => {
  for (const key of ['ai_transcriber_results', recoveryKey]) {
    const local = record({ status: undefined, resultText: 'Local legacy wording', segments: [{ start: 0, end: 1, text: 'Local legacy wording' }] });
    const value = key === recoveryKey ? { version: 1, revision: 'old', savedAt: 0, records: [local] } : [local];
    const hook = queueHarness({ storage: memoryStorage({ [key]: JSON.stringify(value) }), api: { getHistory: async () => [record({ status: undefined })] } });
    try {
      await hook.flush();
      assert.deepEqual(Array.from(hook.result.filesQueue, file => file.resultText).sort(), ['Local legacy wording', 'Saved wording']);
      await hook.advance();
      assert.equal(hook.requests.at(-1).records.length, 2);
    } finally { hook.dispose(); }
  }
});

test('an unbased idle recovery cannot erase an already completed result for the same task', async () => {
  for (const complete of [true, false]) {
    const stale = { version: 1, revision: 'old', savedAt: 0, complete, records: [record({ status: 'idle', resultText: '', segments: [] })] };
    const hook = queueHarness({ storage: memoryStorage({ [recoveryKey]: JSON.stringify(stale) }), api: { getHistory: async () => [record()] } });
    try {
      await hook.flush(); assert.equal(hook.result.filesQueue.length, 1);
      assert.equal(hook.result.filesQueue[0].status, 'done'); assert.equal(hook.result.filesQueue[0].resultText, 'Saved wording');
    } finally { hook.dispose(); }
  }
});

test('retry after initial GET failure merges staged partial changes before the first PUT', async () => {
  let offline = true;
  const hook = queueHarness({ api: { getHistory: async () => { if (offline) throw Error('offline'); return [record()]; } } });
  try {
    await hook.flush(); hook.result.applyProgress(snapshot({ file_id: 'new-task' })); await hook.flush(); await hook.advance();
    assert.equal(hook.requests.length, 0);
    assert.equal(JSON.parse(hook.storage.getItem(recoveryKey)).complete, false);
    offline = false; hook.result.historyPersistence.retry(); await hook.flush(); await hook.advance();
    assert.equal(hook.result.filesQueue.length, 2);
    assert.equal(hook.requests.length, 1); assert.equal(hook.requests[0].records.length, 2);
  } finally { hook.dispose(); }
});

test('reload exposes the backup while a successful worker result wins in either arrival order', async () => {
  for (const snapshotFirst of [false, true]) {
    const reading = deferred();
    const previousResult = { resultText: 'Saved wording', segments: record().segments, updatedAt: 123 };
    const hook = queueHarness({ api: { getHistory: () => reading.promise } });
    try {
      if (snapshotFirst) hook.result.applyProgress(snapshot());
      reading.resolve([record({ status: 'idle', resultText: '', segments: [], previousResult })]); await hook.flush();
      if (!snapshotFirst) {
        assert.equal(hook.result.filesQueue[0].status, 'done');
        assert.equal(hook.result.filesQueue[0].resultText, 'Saved wording');
        hook.result.applyProgress(snapshot()); await hook.flush();
      }
      assert.equal(hook.result.filesQueue[0].resultText, 'Completed wording');
      assert.equal(hook.result.filesQueue[0].previousResult, undefined);
      await hook.advance();
      assert.equal(hook.requests.at(-1).records[0].previousResult, undefined);
    } finally { hook.dispose(); }
  }
});

test('cancelling a rerun during upload keeps old edits and forgets the delayed task', async () => {
  const uploading = deferred(), forgotten = [];
  const hook = queueHarness({ api: { getHistory: async () => [record({ cacheId: 'cache' })], uploadFile: () => uploading.promise,
    forgetTask: async id => { forgotten.push(id); } } });
  try {
    await hook.flush(); const rerun = hook.result.retranscribeFile('local', { tracksToSpeakers: false }); await hook.flush();
    await hook.result.cancelOrRemove(hook.result.filesQueue[0]); await hook.flush();
    assert.equal(hook.result.filesQueue[0].status, 'done'); assert.equal(hook.result.filesQueue[0].resultText, 'Saved wording');
    uploading.resolve({ file_id: 'delayed' }); await rerun; await hook.flush();
    hook.result.applyProgress(snapshot({ file_id: 'delayed' })); await hook.flush();
    assert(forgotten.includes('delayed')); assert.equal(hook.result.filesQueue.length, 1);
    assert.equal(hook.result.filesQueue[0].resultText, 'Saved wording');
  } finally { uploading.resolve({ file_id: 'delayed' }); hook.dispose(); }
});

test('cancelling an accepted rerun restores its backup and ignores late completed snapshots', async () => {
  const hook = queueHarness({ api: { getHistory: async () => [record({ cacheId: 'cache', updatedAt: 123 })] } });
  try {
    await hook.flush(); await hook.result.retranscribeFile('local', { tracksToSpeakers: false }); await hook.flush();
    await hook.result.cancelOrRemove(hook.result.filesQueue[0]); await hook.flush();
    hook.result.applyProgress(snapshot({ file_id: 'uploaded' })); await hook.flush();
    assert.equal(hook.result.filesQueue.length, 1); assert.equal(hook.result.filesQueue[0].resultText, 'Saved wording');
    assert.equal(hook.result.filesQueue[0].updatedAt, 123);
  } finally { hook.dispose(); }
});

test('cancelling source preparation for a saved transcript preserves the transcript and source', async () => {
  const preparing = deferred(), removed = [];
  const hook = queueHarness({ api: {
    getHistory: async () => [record({ cacheId: 'cache', updatedAt: 123 })],
    prepareMedia: async (_file, _progress, signal) => {
      signal.addEventListener('abort', () => preparing.reject(new Error('Preparation cancelled')), { once: true });
      return preparing.promise;
    },
    removeMedia: async id => { removed.push(id); },
  } });
  try {
    await hook.flush();
    const rerun = hook.result.retranscribeFile('local', { tracksToSpeakers: false }, new File(['replacement'], 'replacement.wav'));
    await hook.flush(); assert.equal(hook.result.filesQueue[0].inspecting, true);
    await hook.result.cancelOrRemove(hook.result.filesQueue[0]); await rerun; await hook.flush(); await hook.advance();
    const file = hook.result.filesQueue[0];
    assert(file, 'Cancel preparation must not remove a saved transcript');
    assert.equal(file.status, 'done'); assert.equal(file.resultText, 'Saved wording'); assert.equal(file.updatedAt, 123);
    assert.equal(file.file.name, 'recording.wav'); assert.equal(file.cacheId, 'cache'); assert.equal(file.mediaId, 'restored-cache');
    assert.equal(file.inspecting, false); assert.equal(file.inspectionError, undefined);
    assert(!removed.includes('restored-cache'));
    assert(hook.requests.every(request => request.method !== 'PUT' || request.records.length === 1));
  } finally { preparing.reject(new Error('Test cleanup')); hook.dispose(); }
});

test('cancelling preparation of a new recording still removes the unfinished queue entry', async () => {
  const preparing = deferred();
  const hook = queueHarness({ api: { prepareMedia: async (_file, _progress, signal) => {
    signal.addEventListener('abort', () => preparing.reject(new Error('Preparation cancelled')), { once: true });
    return preparing.promise;
  } } });
  try {
    await hook.flush(); hook.result.addFiles([new File(['new recording'], 'new.wav')]); await hook.flush();
    assert.equal(hook.result.filesQueue[0].inspecting, true);
    await hook.result.cancelOrRemove(hook.result.filesQueue[0]); await hook.flush();
    assert.equal(hook.result.filesQueue.length, 0);
  } finally { preparing.reject(new Error('Test cleanup')); hook.dispose(); }
});

test('a replacement that finishes after cancellation cannot replace the saved listening source', async () => {
  const preparing = deferred(), removed = [];
  const hook = queueHarness({ api: {
    getHistory: async () => [record({ cacheId: 'cache' })],
    prepareMedia: () => preparing.promise,
    removeMedia: async id => { removed.push(id); },
  } });
  try {
    await hook.flush();
    const rerun = hook.result.retranscribeFile('local', { tracksToSpeakers: false }, new File(['replacement'], 'replacement.wav'));
    await hook.flush(); const cancelling = hook.result.cancelOrRemove(hook.result.filesQueue[0]);
    preparing.resolve({ media_id: 'late-replacement', tracks: [], cache_id: 'new-cache' });
    await Promise.all([rerun, cancelling]); await hook.flush();
    assert.equal(hook.result.filesQueue[0].mediaId, 'restored-cache');
    assert.equal(hook.result.filesQueue[0].resultText, 'Saved wording');
    assert.deepEqual(removed, ['late-replacement']);
  } finally { preparing.resolve({ media_id: 'late-replacement', tracks: [] }); hook.dispose(); }
});

test('a failed replacement keeps the original audio and edits made while it was preparing', async () => {
  const preparing = deferred(), removed = [];
  const hook = queueHarness({ api: {
    getHistory: async () => [record({ cacheId: 'cache' })], prepareMedia: () => preparing.promise,
    removeMedia: async id => { removed.push(id); },
  } });
  try {
    await hook.flush();
    const rerun = hook.result.retranscribeFile('local', { tracksToSpeakers: false }, new File(['replacement'], 'replacement.wav'));
    await hook.flush();
    hook.result.saveTranscriptEdits('local', 'New edit', [{ start: 0, end: 1, text: 'New edit' }]);
    preparing.reject(new Error('Unreadable recording')); await rerun; await hook.flush();
    const file = hook.result.filesQueue[0];
    assert.equal(file.status, 'done'); assert.equal(file.resultText, 'New edit');
    assert.equal(file.file.name, 'recording.wav'); assert.equal(file.mediaId, 'restored-cache');
    assert.equal(file.sourceSize, undefined, 'replacement byte count does not belong to the original source');
    assert.match(file.warning, /previous transcript and source were kept.*Unreadable recording/);
    assert.equal(removed.length, 0);
  } finally { preparing.reject(new Error('Test cleanup')); hook.dispose(); }
});

test('history keeps its persistent recording identity and draft key in either snapshot arrival order', async () => {
  for (const snapshotFirst of [false, true]) {
    const reading = deferred();
    const storage = memoryStorage({ 'ai_transcriber_draft:local': JSON.stringify({ version: 1, text: 'Unsaved edit', segments: [], base: 'saved' }) });
    const hook = queueHarness({ storage, api: { getHistory: () => reading.promise } });
    try {
      if (snapshotFirst) hook.result.applyProgress(snapshot());
      reading.resolve([record()]); await hook.flush();
      if (!snapshotFirst) { hook.result.applyProgress(snapshot()); await hook.flush(); }
      assert.equal(hook.result.filesQueue.length, 1);
      const file = hook.result.filesQueue[0];
      assert.equal(file.localId, 'local'); assert.equal(hook.result.selectedLocalId, 'local');
      assert.equal(JSON.parse(storage.getItem(`ai_transcriber_draft:${file.localId}`)).text, 'Unsaved edit');
      await hook.advance();
      assert(hook.requests.every(request => request.method !== 'PUT' || request.records[0].localId === 'local'));
    } finally { hook.dispose(); }
  }
});

test('unknown snapshots wait for history identity before a recording becomes interactive', async () => {
  const reading = deferred();
  const hook = queueHarness({ api: { getHistory: () => reading.promise } });
  try {
    hook.result.applyProgress(snapshot()); await hook.flush();
    assert.equal(hook.result.filesQueue.length, 0);
    reading.resolve([record({ cacheId: 'cache' })]); await hook.flush();
    assert.equal(hook.result.filesQueue[0].localId, 'local');
    assert.equal(hook.result.filesQueue[0].mediaId, 'restored-cache');
  } finally { reading.resolve([]); hook.dispose(); }
});

test('retrying history cannot change the identity of a visible replacement preparation', async () => {
  const reading = deferred(), preparing = deferred(), removed = [], uploads = [];
  let offline = true;
  const hook = queueHarness({ api: {
    getHistory: async () => { if (offline) throw Error('offline'); return reading.promise; },
    prepareMedia: () => preparing.promise,
    removeMedia: async id => { removed.push(id); },
    uploadFile: async payload => { uploads.push(payload.mediaId); return { file_id: 'new-task' }; },
  } });
  try {
    await hook.flush(); hook.result.applyProgress(snapshot()); await hook.flush();
    const localId = hook.result.filesQueue[0].localId;
    const rerun = hook.result.retranscribeFile(localId, { tracksToSpeakers: false }, new File(['replacement'], 'replacement.wav'));
    await hook.flush(); offline = false; hook.result.historyPersistence.retry();
    reading.resolve([record({ cacheId: 'cache' })]); await hook.flush();
    preparing.resolve({ media_id: 'new-media', cache_id: 'new-cache', tracks: [] }); await rerun; await hook.flush();
    const file = hook.result.filesQueue[0];
    assert.equal(file.localId, localId); assert.equal(file.inspecting, false); assert.equal(file.status, 'queued');
    assert.equal(file.mediaId, 'new-media'); assert.deepEqual(uploads, ['new-media']);
    assert(!removed.includes('new-media'));
    assert(removed.includes('restored-cache'), 'history-restored old source is released after replacement');
  } finally { preparing.resolve({ media_id: 'new-media', tracks: [] }); reading.resolve([]); hook.dispose(); }
});

test('retrying history preserves an in-flight listening-source attachment', async () => {
  const reading = deferred(), preparing = deferred(), removed = []; let offline = true;
  const hook = queueHarness({ api: {
    getHistory: async () => { if (offline) throw Error('offline'); return reading.promise; },
    prepareMedia: () => preparing.promise, removeMedia: async id => { removed.push(id); },
  } });
  try {
    await hook.flush(); hook.result.applyProgress(snapshot()); await hook.flush();
    const localId = hook.result.filesQueue[0].localId;
    const attaching = hook.result.attachListeningSource(localId, new File(['audio'], 'source.wav'));
    offline = false; hook.result.historyPersistence.retry(); reading.resolve([record({ cacheId: 'cache' })]); await hook.flush();
    preparing.resolve({ media_id: 'attached', tracks: [], cache_id: 'attached-cache' }); await attaching; await hook.flush();
    assert.equal(hook.result.filesQueue[0].localId, localId);
    assert.equal(hook.result.filesQueue[0].mediaId, 'attached'); assert(!removed.includes('attached'));
    assert(removed.includes('restored-cache'));
  } finally { preparing.resolve({ media_id: 'attached', tracks: [] }); reading.resolve([]); hook.dispose(); }
});

test('retry restores an old draft without replacing a newer draft under the visible identity', async () => {
  for (const editedWhileOffline of [false, true]) {
    const oldDraft = JSON.stringify({ version: 1, text: 'Old draft', segments: [], base: 'saved' });
    const newDraft = JSON.stringify({ version: 1, text: 'New draft', segments: [], base: 'snapshot' });
    const storage = memoryStorage({ 'ai_transcriber_draft:local': oldDraft });
    let offline = true;
    const hook = queueHarness({ storage, api: { getHistory: async () => { if (offline) throw Error('offline'); return [record()]; } } });
    try {
      await hook.flush(); hook.result.applyProgress(snapshot()); await hook.flush();
      const localId = hook.result.filesQueue[0].localId;
      if (editedWhileOffline) storage.setItem(`ai_transcriber_draft:${localId}`, newDraft);
      offline = false; hook.result.historyPersistence.retry(); await hook.flush();
      const file = hook.result.filesQueue[0];
      assert.equal(file.localId, localId);
      assert.equal(JSON.parse(storage.getItem(`ai_transcriber_draft:${localId}`)).text, editedWhileOffline ? 'New draft' : 'Old draft');
      assert.equal(storage.getItem('ai_transcriber_draft:local'), oldDraft);
      assert.equal(file.draftVersion ?? 0, editedWhileOffline ? 0 : 1);
    } finally { hook.dispose(); }
  }
});

test('a completed early snapshot retains idle-history audio metadata on initial load and retry', async () => {
  for (const failFirst of [false, true]) {
    const reading = deferred(); let offline = failFirst;
    const hook = queueHarness({ api: { getHistory: async () => { if (offline) throw Error('offline'); return reading.promise; } } });
    try {
      if (failFirst) await hook.flush();
      hook.result.applyProgress(snapshot({ media_id: 'live-source' })); await hook.flush();
      if (failFirst) { offline = false; hook.result.historyPersistence.retry(); }
      reading.resolve([record({ status: 'idle', resultText: '', segments: [], cacheId: 'saved-audio', audioPath: 'saved-audio.mka', audioSize: 123 })]);
      await hook.flush(); await hook.advance();
      const file = hook.result.filesQueue[0];
      assert.equal(file.status, 'done'); assert.equal(file.resultText, 'Completed wording');
      assert.equal(file.cacheId, 'saved-audio'); assert.equal(file.audioPath, 'saved-audio.mka');
      assert.equal(hook.requests.at(-1).records[0].cacheId, 'saved-audio');
      if (!failFirst) assert.equal(file.localId, 'local');
    } finally { reading.resolve([]); hook.dispose(); }
  }
});

test('clearing while history is loading discards buffered worker snapshots', async () => {
  const reading = deferred(), forgotten = [];
  const hook = queueHarness({ api: { getHistory: () => reading.promise, forgetTask: async id => { forgotten.push(id); } } });
  try {
    hook.result.applyProgress(snapshot()); await hook.flush(); await hook.result.clearQueue();
    reading.resolve([record()]); await hook.flush(); hook.result.applyProgress(snapshot()); await hook.flush();
    assert.equal(hook.result.filesQueue.length, 0); assert(forgotten.includes('task'));
  } finally { reading.resolve([]); hook.dispose(); }
});

test('a long history read keeps the seed snapshot and the final completed result', async () => {
  const reading = deferred();
  const hook = queueHarness({ api: { getHistory: () => reading.promise } });
  try {
    hook.result.applyProgress(snapshot({ status: 'transcribing', result: { text: '', segments: [], language: 'en' } }));
    for (let index = 0; index < 520; index++) {
      hook.result.applyProgress({ event: 'status', file_id: 'task', status: 'transcribing', progress: index / 6 });
    }
    hook.result.applyProgress(snapshot({ event: 'status' }));
    reading.resolve([]); await hook.flush();
    assert.equal(hook.result.filesQueue.length, 1);
    assert.equal(hook.result.filesQueue[0].status, 'done');
    assert.equal(hook.result.filesQueue[0].resultText, 'Completed wording');
  } finally { reading.resolve([]); hook.dispose(); }
});

test('failed replacement retains audio restored while history was being retried', async () => {
  const reading = deferred(), preparing = deferred(), removed = []; let offline = true;
  const hook = queueHarness({ api: {
    getHistory: async () => { if (offline) throw Error('offline'); return reading.promise; },
    prepareMedia: () => preparing.promise, removeMedia: async id => { removed.push(id); },
  } });
  try {
    await hook.flush(); hook.result.applyProgress(snapshot()); await hook.flush();
    const localId = hook.result.filesQueue[0].localId;
    const rerun = hook.result.retranscribeFile(localId, { tracksToSpeakers: false }, new File(['replacement'], 'replacement.wav'));
    offline = false; hook.result.historyPersistence.retry();
    reading.resolve([record({ cacheId: 'cache' })]); await hook.flush();
    preparing.reject(new Error('Unreadable replacement')); await rerun; await hook.flush();
    const file = hook.result.filesQueue[0];
    assert.equal(file.mediaId, 'restored-cache'); assert.equal(file.cacheId, 'cache');
    assert.equal(file.resultText, 'Saved wording'); assert.equal(file.inspecting, false);
    assert(!removed.includes('restored-cache'));
  } finally { preparing.reject(new Error('cleanup')); reading.resolve([]); hook.dispose(); }
});
