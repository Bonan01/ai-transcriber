import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/transcriptDrafts.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } });
const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};
const moduleUrl = `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`;
const drafts = await import(moduleUrl);
const original = { resultText: 'Original', segments: [{ start: 0, end: 3, text: 'Original', speaker: 'A', track: 1 }] };

test('draft survives editor remount and browser reload without changing the saved transcript', async () => {
  const revision = drafts.transcriptRevision(original);
  const edited = [{ ...original.segments[0], text: 'My unsaved wording' }];
  assert.equal(drafts.writeTranscriptDraft('file-one', revision, edited, 'My unsaved wording'), true);
  edited[0].text = 'External mutation';
  assert.equal(drafts.readTranscriptDraft('file-one').segments[0].text, 'My unsaved wording');
  const reloaded = await import(`${moduleUrl}#reload`);
  assert.equal(reloaded.readTranscriptDraft('file-one').text, 'My unsaved wording');
  assert.equal(original.resultText, 'Original');
  assert.notEqual(drafts.transcriptRevision({ ...original, resultText: 'A newer saved version' }), revision);
});

test('save or discard removes only the selected file draft', () => {
  drafts.writeTranscriptDraft('file-two', drafts.transcriptRevision(original), original.segments, 'Another draft');
  drafts.removeTranscriptDraft('file-one');
  assert.equal(drafts.readTranscriptDraft('file-one'), undefined);
  assert.equal(storage.has('ai_transcriber_draft:file-one'), false);
  assert.equal(drafts.readTranscriptDraft('file-two').text, 'Another draft');
});

test('full local storage retains an in-session draft and reports recovery failure', () => {
  const set = localStorage.setItem;
  localStorage.setItem = () => { throw new Error('Quota exceeded'); };
  try {
    assert.equal(drafts.writeTranscriptDraft('full-storage', 'revision', original.segments, 'Keep my edits'), false);
    assert.equal(drafts.readTranscriptDraft('full-storage').text, 'Keep my edits');
  } finally { localStorage.setItem = set; }
});

test('invalid draft data is ignored without replacing the stored recovery data', () => {
  const malformed = JSON.stringify({ version: 1, base: 'x', text: 'x', segments: [{ text: 'x' }] });
  storage.set('ai_transcriber_draft:invalid', malformed);
  assert.equal(drafts.readTranscriptDraft('invalid'), undefined);
  assert.equal(storage.get('ai_transcriber_draft:invalid'), malformed);
});

test('recovering a saved draft keeps its original and never replaces another visible draft', () => {
  drafts.writeTranscriptDraft('saved-identity', 'base', [], 'Original draft');
  assert.equal(drafts.recoverTranscriptDraft('saved-identity', 'visible-identity'), true);
  assert.equal(drafts.readTranscriptDraft('visible-identity').text, 'Original draft');
  assert.equal(drafts.readTranscriptDraft('saved-identity').text, 'Original draft');
  drafts.writeTranscriptDraft('visible-identity', 'new-base', [], 'Newer draft');
  assert.equal(drafts.recoverTranscriptDraft('saved-identity', 'visible-identity'), false);
  assert.equal(drafts.readTranscriptDraft('visible-identity').text, 'Newer draft');
  storage.set('ai_transcriber_draft:damaged-identity', '{damaged');
  assert.equal(drafts.recoverTranscriptDraft('saved-identity', 'damaged-identity'), false);
  assert.equal(storage.get('ai_transcriber_draft:damaged-identity'), '{damaged');
});
