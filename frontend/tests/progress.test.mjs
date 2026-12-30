import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/progress.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } });
const { stagePercent, stageLabel, updatedProgress } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const file = { status: 'transcribing', duration: 100, segments: [{ end: 99 }], progress: 99, progressStage: 'Transcribing audio' };
const update = (state, data) => ({ ...state, ...data, ...updatedProgress(state, data) });

test('speech 99% resets for speaker loading, real counters and clustering', () => {
  let state = update(file, { status: 'diarizing', progress_stage: 'Loading speaker model', progress: null });
  assert.equal(stagePercent(state), null);
  assert.equal(stageLabel(state), 'Loading speaker model');
  state = update(state, { progress_stage: 'Analyzing voices', progress: 12.9 });
  assert.equal(stagePercent(state), 12);
  state = update(state, { progress_stage: 'Grouping speakers' });
  assert.equal(stagePercent(state), null);
  state = update(state, { status: 'done' });
  assert.equal(stagePercent(state), null);
  assert.equal(state.progressStage, null);
});

test('status-only changes and legacy postprocessing snapshots cannot retain speech percent', () => {
  for (const status of ['diarizing', 'reviewing', 'queued', 'loading_model', 'done', 'error']) {
    assert.equal(stagePercent(update(file, { status })), null);
    assert.equal(stagePercent({ ...file, status, progressStage: undefined }), null);
  }
});

test('reconnect snapshots, null progress and same-stage information retain their meaning', () => {
  let state = update(file, { status: 'reviewing', event: 'snapshot', progress_stage: 'Checking uncertain sections', progress: 50 });
  assert.equal(stagePercent(state), 50);
  state = update(state, { event: 'info', message: 'Still checking' });
  assert.equal(stagePercent(state), 50);
  state = update(state, { progress: null });
  assert.equal(stagePercent(state), null);
  state = update(state, { status: 'transcribing', progress_stage: 'Reading audio track', progress: null });
  assert.equal(stagePercent(state), null);
  state = update(state, { progress_stage: 'Transcribing tracks', progress: 50 });
  assert.equal(stagePercent(state), 50);
});

test('only old speech events use timestamp fallback; measured stages support zero and completion', () => {
  assert.equal(stagePercent({ ...file, progress: undefined, progressStage: undefined }), 99);
  assert.equal(stagePercent({ ...file, progress: null }), null);
  assert.equal(stagePercent({ ...file, progress: NaN }), null);
  assert.equal(stagePercent({ ...file, progress: Infinity }), null);
  assert.equal(stagePercent({ ...file, progress: -2 }), 0);
  assert.equal(stagePercent({ ...file, progress: 100.1 }), 100);
  assert.equal(stagePercent({ ...file, inspecting: true, preparation: { progress: 24.9 } }), 24);
});
