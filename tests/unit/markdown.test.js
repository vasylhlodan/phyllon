import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLinks, parseTags, rewriteLinks, findMentions, linkFirstMention, excerpt, parseTasks, expandTag } from '../../server/markdown.js';

test('parseLinks finds targets, headings and aliases', () => {
  const links = parseLinks('See [[Alpha]], [[Beta#Intro]] and [[Gamma|the third]].');
  assert.deepEqual(links.map((l) => [l.target, l.heading, l.alias]), [
    ['Alpha', null, null], ['Beta', 'Intro', null], ['Gamma', null, 'the third'],
  ]);
});

test('parseLinks ignores links in code', () => {
  const text = 'Real [[One]]\n```\n[[Fenced]]\n```\nand `[[Inline]]`';
  assert.deepEqual(parseLinks(text).map((l) => l.target), ['One']);
});

test('parseTags handles nesting, headings, numbers and code', () => {
  const text = '# Heading\n#start of line, mid #Work/Projects text, (#paren) #123 not, `#code` no\nurl.com/#anchor no [[Note#heading]]';
  assert.deepEqual(parseTags(text), ['paren', 'start', 'work/projects']);
});

test('expandTag lists parents', () => {
  assert.deepEqual(expandTag('a/b/c'), ['a', 'a/b', 'a/b/c']);
});

test('rewriteLinks keeps heading, alias and folder prefix', () => {
  const { text, count } = rewriteLinks('[[old]] [[Old#h]] [[Old|x]] [[f/Old]] [[Older]]', 'Old', 'New');
  assert.equal(text, '[[New]] [[New#h]] [[New|x]] [[f/New]] [[Older]]');
  assert.equal(count, 4);
});

test('findMentions skips linked and partial-word mentions', () => {
  const text = 'Project Atlas is great. [[Project Atlas]] again. Atlasian no. project atlas yes';
  const m = findMentions(text, 'Project Atlas');
  assert.equal(m.length, 2);
});

test('linkFirstMention preserves original casing with alias', () => {
  assert.equal(linkFirstMention('about project atlas today', 'Project Atlas'), 'about [[Project Atlas|project atlas]] today');
  assert.equal(linkFirstMention('nothing here', 'Project Atlas'), null);
});

test('excerpt and tasks', () => {
  assert.equal(excerpt('# Title\n\nFirst [[Link|line]] here'), 'First line here');
  assert.deepEqual(parseTasks('- [ ] a\n- [x] b\nnot'), [{ line: 0, done: false, text: 'a' }, { line: 1, done: true, text: 'b' }]);
});
