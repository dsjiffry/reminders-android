import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampInt, emptyText, reminderStatus, pastWarning, undoArchive, undoDone } from '../js/ui-logic.js';
import { previewLines, endsInWord } from '../js/editor.js';
import { mergeData, bumpVV } from '../js/model.js';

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

test('each checklist preview line points at its own element, whatever the nesting', () => {
  const row = (t) => el('DIV', [el('SPAN', [], 'box'), el('SPAN', [t], 'check-text')], 'checkline');
  const a = row('a');
  const b = row('b');
  const c = row('c');
  const lines = previewLines(el('BODY', ['intro', a, el('DIV', [el('B', [b])]), el('UL', [el('LI', ['x']), el('LI', [c])])]));
  const boxes = lines.filter((l) => l.box);
  assert.equal(boxes.length, 3);
  [a, b, c].forEach((node, i) => assert.equal(boxes[i].node, node));
  assert.equal(lines.some((l) => !l.box && l.node), false);
});

const NOW = new Date(2026, 11, 5, 12, 0); // Saturday 5 Dec 2026, noon
const rem = (date, time, freq = 'none', extra = {}) => ({ date, time, repeat: { freq, interval: 1, ...extra }, doneThrough: null });

test('a one-off reminder set in the past gets a warning, one in the future does not', () => {
  assert.match(pastWarning(rem('2026-12-05', '11:59'), NOW), /has passed/);
  assert.match(pastWarning(rem('2026-12-05', '12:00'), NOW), /has passed/);
  assert.match(pastWarning(rem('2026-12-04', '23:00'), NOW), /has passed/);
  assert.equal(pastWarning(rem('2026-12-05', '12:01'), NOW), '');
  assert.equal(pastWarning(null, NOW), '');
});

test('today, all day, is in the past only after its 9 AM alert', () => {
  assert.equal(pastWarning(rem('2026-12-05', null), new Date(2026, 11, 5, 8, 59)), '');
  assert.match(pastWarning(rem('2026-12-05', null), new Date(2026, 11, 5, 9, 0)), /9:00 AM/);
  assert.match(pastWarning(rem('2026-12-05', null), NOW), /9:00 AM/);
  assert.equal(pastWarning(rem('2026-12-06', null), NOW), '');
});

test('a repeating reminder that started in the past is not warned about while it still repeats', () => {
  assert.equal(pastWarning(rem('2020-01-01', '09:00', 'daily'), NOW), '');
  assert.equal(pastWarning(rem('2020-01-01', null, 'yearly', { month: 1, monthDay: 1 }), NOW), '');
  assert.match(pastWarning(rem('2026-02-01', '09:00', 'yearly', { month: 2, monthDay: 30 }), NOW), /no upcoming date/);
});

test('a reminder is upcoming, overdue or done', () => {
  assert.equal(reminderStatus(rem('2026-12-06', '09:00'), NOW).kind, 'upcoming');
  assert.equal(reminderStatus(rem('2026-12-04', '09:00'), NOW).kind, 'overdue');
  const done = { ...rem('2026-12-04', '09:00'), doneThrough: new Date(2026, 11, 4, 9, 0).toISOString() };
  assert.equal(reminderStatus(done, NOW).kind, 'done');
  assert.equal(reminderStatus(done, NOW).at.getTime(), new Date(2026, 11, 4, 9, 0).getTime());
});

test('undoing Archive brings back the archive state and the place in the list', () => {
  const was = { archived: false, updatedAt: '2026-12-01T00:00:00.000Z' };
  const note = { archived: true, pinned: true, updatedAt: 'T2' };
  assert.equal(undoArchive(note, was, 'T2'), true);
  assert.deepEqual(note, { archived: false, pinned: true, updatedAt: was.updatedAt });
});

test('undoing Archive keeps a pin change made after the archive', () => {
  const was = { archived: false, updatedAt: '2026-12-01T00:00:00.000Z' };
  const unpinned = { archived: true, pinned: false, updatedAt: 'T2' };
  assert.equal(undoArchive(unpinned, was, 'T2'), true);
  assert.deepEqual(unpinned, { archived: false, pinned: false, updatedAt: was.updatedAt });
  const pinned = { archived: true, pinned: true, updatedAt: 'T2' };
  assert.equal(undoArchive(pinned, was, 'T2'), true);
  assert.equal(pinned.pinned, true);
});

test('undoing Archive keeps the newer edit time if the note changed since, and skips a deleted note', () => {
  const was = { archived: false, pinned: false, updatedAt: 'T1' };
  const edited = { archived: true, pinned: false, updatedAt: 'T3' };
  assert.equal(undoArchive(edited, was, 'T2'), true);
  assert.equal(edited.updatedAt, 'T3');
  assert.equal(edited.archived, false);
  assert.equal(undoArchive({ deletedAt: 'x', archived: true }, was, 'T2'), false);
  assert.equal(undoArchive(undefined, was, 'T2'), false);
});

test('undoing "mark done" puts a repeating reminder back on the occurrence it was on', () => {
  const r = { id: 'r1', ...rem('2026-12-01', '09:00', 'daily') };
  const earlier = new Date(2026, 11, 5, 9, 0).toISOString();
  r.doneThrough = earlier;
  const note = { reminders: [r], updatedAt: 'T1' };
  const before = reminderStatus(r, NOW).at.getTime();
  const was = { reminderId: 'r1', doneThrough: r.doneThrough, updatedAt: 'T1', marked: reminderStatus(r, NOW).at.toISOString() };
  r.doneThrough = was.marked;
  note.updatedAt = 'T2';
  assert.notEqual(reminderStatus(r, NOW).at.getTime(), before);
  assert.equal(undoDone(note, was, 'T2'), true);
  assert.equal(r.doneThrough, earlier);
  assert.equal(note.updatedAt, 'T1');
  assert.equal(reminderStatus(r, NOW).at.getTime(), before);
});

test('an undone Archive still wins over the archived copy already synced, despite the older edit time', () => {
  const local = { id: 'n', title: 't', body: '', reminders: [], archived: false, pinned: true, updatedAt: '2026-12-01T00:00:00.000Z', vv: { other: 1 } };
  const was = { archived: false, updatedAt: local.updatedAt };
  local.archived = true;
  local.updatedAt = '2026-12-05T00:00:00.000Z';
  bumpVV(local);
  const synced = structuredClone(local);
  assert.equal(undoArchive(local, was, local.updatedAt), true);
  bumpVV(local);
  const merged = mergeData({ notes: { n: local } }, { notes: { n: synced } });
  assert.deepEqual(Object.keys(merged.notes), ['n']);
  assert.equal(merged.notes.n.archived, false);
  assert.equal(merged.notes.n.updatedAt, was.updatedAt);
});

test('undoing "mark done" leaves a reminder that was changed or removed since', () => {
  const was = { reminderId: 'r1', doneThrough: null, updatedAt: 'T1', marked: 'M' };
  const changed = { reminders: [{ id: 'r1', doneThrough: null }], updatedAt: 'T3' };
  assert.equal(undoDone(changed, was, 'T2'), false);
  assert.equal(changed.updatedAt, 'T3');
  assert.equal(undoDone({ reminders: [], updatedAt: 'T3' }, was, 'T2'), false);
  assert.equal(undoDone({ deletedAt: 'x', reminders: [] }, was, 'T2'), false);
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
