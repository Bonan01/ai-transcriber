import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/trackSelection.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } });
const { trackSelectionError } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const file = { audioTracks: [{ index: 0 }, { index: 1 }, { index: 2 }], trackSpeakers: [] };

test('multiple tracks require an explicit selection only in track mode', () => {
  assert.equal(trackSelectionError(file, false), null);
  assert.match(trackSelectionError(file, true), /at least two/);
  assert.equal(trackSelectionError({ ...file, audioTracks: [{ index: 0 }] }, true), null);
});
test('mixed track can be excluded and chosen voices keep their source indices', () => {
  assert.equal(trackSelectionError({ ...file, trackSpeakers: [{ index: 1, speaker: 'Alice' }, { index: 2, speaker: 'Bob' }] }, true), null);
});
test('duplicate names and invalid track references block transcription', () => {
  assert.match(trackSelectionError({ ...file, trackSpeakers: [{ index: 1, speaker: 'Alice' }, { index: 2, speaker: ' alice ' }] }, true), /different name/);
  assert.match(trackSelectionError({ ...file, trackSpeakers: [{ index: 1, speaker: 'Alice' }, { index: 9, speaker: 'Bob' }] }, true), /this recording/);
});
test('incomplete or failed inspection cannot silently transcribe the wrong stream', () => {
  assert.match(trackSelectionError({ ...file, inspecting: true }, false), /Reading audio/);
  assert.equal(trackSelectionError({ ...file, inspectionError: 'Broken recording' }, true), 'Broken recording');
});
