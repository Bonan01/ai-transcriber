import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/review.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } });
const { resolveReview } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const a = { id:'a', start:0, end:2, text:'First', track:0, speaker:'A' };
const b = { id:'b', start:1, end:3, text:'Other voice', track:1, speaker:'B' };
const alternate = { ...a, id:'alt', start:.5, text:'Better?' };
const file = { status:'done', segments:[a, b], reviews:[{ id:'r', original:[a], alternative:[alternate], status:'pending' }] };

test('choosing a proposal preserves the other track and can be undone', () => {
  const next = resolveReview(file, 'r', 'accepted');
  assert.deepEqual(next.segments, [alternate, b]);
  assert.equal(file.segments[0].text, 'First');
  assert.equal(next.reviews[0].status, 'accepted');
  assert.deepEqual(resolveReview(next, 'r', 'undo').segments, [a, b]);
  assert.match(next.resultText, /Other voice/);
});
test('a proposal cannot overwrite later manual edits or apply twice', () => {
  assert.throws(() => resolveReview({ ...file, segments:[{ ...a, text:'My edit' }, b] }, 'r', 'accepted'), /edited after/);
  const next = resolveReview(file, 'r', 'accepted');
  assert.throws(() => resolveReview(next, 'r', 'accepted'), /already changed/);
  assert.throws(() => resolveReview({ ...next, segments:[{ ...alternate, speaker:'Renamed' }, b] }, 'r', 'undo'), /edited after/);
});
test('manual correction preserves segment times and speaker assignment', () => {
  const next = resolveReview(file, 'r', 'edited', [{ ...a, text:'Confirmed', track:9, start:99 }]);
  assert.deepEqual(next.segments, [{ ...a, text:'Confirmed' }, b]);
  assert.throws(() => resolveReview(file, 'r', 'edited', [{ ...a, text:' ' }]), /non-empty/);
});
