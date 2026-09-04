import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/tooltipPosition.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } });
const { tooltipPosition } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const viewport = { width: 1200, height: 800 };
const hint = { width: 140, height: 30 };

test('top window controls show the entire hint below the button', () => {
  assert.deepEqual(tooltipPosition({ left: 1130, right: 1164, top: 12, bottom: 42 }, hint, viewport), { left: 1052, top: 50 });
});
test('queue cards use viewport coordinates, not their clipping container', () => {
  assert.deepEqual(tooltipPosition({ left: 295, right: 323, top: 310, bottom: 338 }, hint, viewport), { left: 239, top: 272 });
});
test('left edge hints stay inside the window', () => {
  assert.equal(tooltipPosition({ left: 0, right: 28, top: 150, bottom: 178 }, hint, viewport).left, 8);
});
test('a tall hint stays within the bottom edge', () => {
  const result = tooltipPosition({ left: 20, right: 48, top: 20, bottom: 48 }, { width: 150, height: 70 }, { width: 200, height: 100 });
  assert.deepEqual(result, { left: 8, top: 22 });
});
