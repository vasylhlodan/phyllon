import test from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, diffStats } from '../../server/diff.js';

const apply = (ops, side) => ops.filter((o) => o.type === 'eq' || o.type === side).map((o) => o.text).join('\n');

test('diff reproduces both sides', () => {
  const a = 'one\ntwo\nthree\nfour\n';
  const b = 'one\n2\nthree\nfour\nfive\n';
  const ops = diffLines(a, b);
  assert.equal(apply(ops, 'del'), 'one\ntwo\nthree\nfour');
  assert.equal(apply(ops, 'add'), 'one\n2\nthree\nfour\nfive');
  assert.deepEqual(diffStats(ops), { added: 2, removed: 1 });
});

test('diff of a new file is all additions', () => {
  const ops = diffLines('', 'a\nb\n');
  assert.deepEqual(ops, [{ type: 'add', text: 'a' }, { type: 'add', text: 'b' }]);
});

test('identical text has no changes', () => {
  assert.deepEqual(diffStats(diffLines('x\ny', 'x\ny')), { added: 0, removed: 0 });
});
