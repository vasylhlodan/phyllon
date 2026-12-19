import test from 'node:test';
import assert from 'node:assert/strict';
import { splitAlt, withImageWidth } from '../../editor-src/live-preview.js';
import { splitAlt as splitAltShared } from '../../public/vault-url.js';

test('an image width lives in the alt text, after a bar', () => {
  assert.deepEqual(splitAlt('diagram|320'), { alt: 'diagram', width: 320 });
  assert.deepEqual(splitAlt('a | b | 80'), { alt: 'a | b', width: 80 });
  assert.deepEqual(splitAlt('no width'), { alt: 'no width', width: null });
  assert.deepEqual(splitAlt('v2|5'), { alt: 'v2|5', width: null }, 'one digit is not a width');
  assert.deepEqual(splitAltShared('diagram|320'), splitAlt('diagram|320'), 'the editor and the PDF read it the same way');
});

test('withImageWidth sets, changes and removes the width without touching the link', () => {
  assert.equal(withImageWidth('![shot](../attachments/a.png)', 300), '![shot|300](../attachments/a.png)');
  assert.equal(withImageWidth('![shot|300](a.png "t")', 150), '![shot|150](a.png "t")');
  assert.equal(withImageWidth('![shot|300](a.png)', null), '![shot](a.png)');
  assert.equal(withImageWidth('![](a.png)', 200), '![|200](a.png)');
  assert.equal(withImageWidth('not an image', 200), null);
});
