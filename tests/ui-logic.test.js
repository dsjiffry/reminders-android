import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampInt, emptyText } from '../js/ui-logic.js';
import { previewLines, endsInWord } from '../js/editor.js';

// Just enough of the DOM for previewLines.
const text = (t) => ({ nodeType: 3, nodeName: '#text', textContent: t, childNodes: [] });
const el = (name, kids = [], cls = '') => ({
  nodeType: 1,
  nodeName: name,
  childNodes: kids.map((k) => (typeof k === 'string' ? text(k) : k)),
  classList: { contains: (c) => cls.split(' ').includes(c) },
});
const shown = (...kids) => previewLines(el('BODY', kids))
  .map((l) => `${l.box ? (l.checked ? '[x] ' : '[ ] ') : ''}${l.marker}${l.parts.map((p) => p.text).join('')}`);

test('a list starts on its own line after a text line, with bullets or numbers', () => {
  assert.deepEqual(
    shown('Intro', el('DIV', [el('UL', [el('LI', ['apples']), el('LI', ['pears'])]), el('OL', [el('LI', ['one']), el('LI', ['two'])])])),
    ['Intro', '\u2022 apples', '\u2022 pears', '1. one', '2. two'],
  );
});

test('line breaks and blank lines are kept, at most one blank in a row', () => {
  const empty = () => el('DIV', [el('BR')]);
  assert.deepEqual(shown('a', el('BR'), 'b', empty(), empty(), el('DIV', ['c', el('BR')]), empty()), ['a', 'b', '', 'c']);
});

test('bold, italic and underline are marked, and markup in text stays text', () => {
  const [line] = previewLines(el('BODY', [el('B', ['x', el('I', ['y'])]), el('U', ['<img>'])]));
  assert.deepEqual(line.parts, [{ text: 'x', b: true }, { text: 'y', b: true, i: true }, { text: '<img>', u: true }]);
});

test('checklist rows keep their state, empty ones included, without placeholders', () => {
  const row = (t, cls = 'checkline') => el('DIV', [el('SPAN', [], 'box'), el('SPAN', [t], 'check-text')], cls);
  assert.deepEqual(shown(row('milk\u200b'), row('\u200b'), row('rice', 'checkline checked')), ['[ ] milk', '[ ] ', '[x] rice']);
});

test('only text ending in a word needs a break before a style change', () => {
  assert.equal(endsInWord('milk'), true);
  assert.equal(endsInWord('caf\u00e9'), true);
  for (const t of ['', 'milk ', 'milk\u00a0', 'milk\u200b', 'milk.']) assert.equal(endsInWord(t), false);
});

test('an interval is at least 1', () => {
  assert.equal(clampInt('0', 1, 99, 1), 1);
  assert.equal(clampInt('-3', 1, 99, 1), 1);
  assert.equal(clampInt('', 1, 99, 1), 1);
  assert.equal(clampInt('150', 1, 99, 1), 99);
  assert.equal(clampInt('2', 1, 99, 1), 2);
});

test('a search with no match says so in Reminders too', () => {
  assert.equal(emptyText('reminders', 'zz'), 'No matching reminders.');
  assert.equal(emptyText('notes', 'zz'), 'No matching notes.');
  assert.match(emptyText('reminders', '  '), /^Add a reminder/);
  assert.equal(emptyText('trash', ''), 'Nothing in the trash.');
});
