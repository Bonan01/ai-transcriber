import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/hardware.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } });
const { compatibleComputeType, computeTypeOptions } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

test('CPU settings normalize saved GPU precision and only offer compatible options', () => {
  for (const precision of ['float16', 'int8_float16']) {
    assert.equal(compatibleComputeType('cpu', precision), 'auto');
    assert.equal(compatibleComputeType('cuda', precision), precision);
  }
  assert.deepEqual(computeTypeOptions('cpu').map(option => option.value), ['auto', 'int8']);
  assert.equal(compatibleComputeType('cpu', 'int8'), 'int8');
});

test('Auto preserves GPU choices while unrecognized saved values reset to Auto', () => {
  assert.equal(compatibleComputeType('auto', 'float16'), 'float16');
  assert.equal(compatibleComputeType('cuda', 'invalid'), 'auto');
});
