import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampInt, emptyText, reminderStatus, pastWarning, undoArchive, undoDone,
  noteIdFromLink, linkAction, isStaleEditorClose, keepOpenNote, editorAfterSync,
  hasPendingClose, syncMayStart, createDialogStack, closesPrompts, noteAfterConfirm, trashedByIds,
  noteForNotification, editorNeedsRefill, keptNotice, matchesQuery, inNoteList,
} from '../js/ui-logic.js';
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

// ---------- search across notes and archive ----------

test('matchesQuery ignores case and surrounding spaces, and an empty query matches all', () => {
  assert.equal(matchesQuery('Buy MILK today', 'milk'), true);
  assert.equal(matchesQuery('Buy MILK today', '  milk  '), true);
  assert.equal(matchesQuery('Buy bread', 'milk'), false);
  assert.equal(matchesQuery('anything', ''), true);
  assert.equal(matchesQuery('anything', '   '), true);
});

test('inNoteList: without a search, Notes shows active notes and Archive shows archived ones', () => {
  const base = { filter: 'all', hasReminder: false, searching: false };
  assert.equal(inNoteList({ ...base, view: 'notes', archived: false, trashed: false }), true);
  assert.equal(inNoteList({ ...base, view: 'notes', archived: true, trashed: false }), false);
  assert.equal(inNoteList({ ...base, view: 'archive', archived: true, trashed: false }), true);
  assert.equal(inNoteList({ ...base, view: 'archive', archived: false, trashed: false }), false);
});

test('inNoteList: a search in Notes or Archive covers active and archived notes together', () => {
  const s = { filter: 'all', hasReminder: false, searching: true, trashed: false };
  for (const view of ['notes', 'archive']) {
    assert.equal(inNoteList({ ...s, view, archived: false }), true, `${view}: active`);
    assert.equal(inNoteList({ ...s, view, archived: true }), true, `${view}: archived`);
  }
});

test('inNoteList: trashed notes never show in a search, only in the trash', () => {
  for (const archived of [false, true]) {
    for (const view of ['notes', 'archive']) {
      assert.equal(inNoteList({ view, filter: 'all', archived, trashed: true, hasReminder: true, searching: true }), false);
    }
    assert.equal(inNoteList({ view: 'trash', filter: 'all', archived, trashed: true, hasReminder: false, searching: true }), true);
    assert.equal(inNoteList({ view: 'trash', filter: 'all', archived, trashed: false, hasReminder: false, searching: true }), false);
  }
});

test('inNoteList: Reminders keeps archived notes that have a reminder, with or without a search', () => {
  assert.equal(inNoteList({ view: 'notes', filter: 'reminders', archived: true, trashed: false, hasReminder: true, searching: false }), true);
  assert.equal(inNoteList({ view: 'notes', filter: 'reminders', archived: false, trashed: false, hasReminder: false, searching: true }), false);
  assert.equal(inNoteList({ view: 'notes', filter: 'reminders', archived: true, trashed: false, hasReminder: false, searching: true }), false);
});

// ---------- note links and syncs while a note is open ----------

const notes = {
  a: { id: 'a', title: 'A', deletedAt: null, trashed: false },
  'x/y z': { id: 'x/y z', title: 'odd id', deletedAt: null, trashed: false },
  gone: { id: 'gone', title: 'G', deletedAt: '2026-12-01T00:00:00.000Z', trashed: false },
  bin: { id: 'bin', title: 'B', deletedAt: null, trashed: true },
};

test('a note link gives the id of a live note, and nothing for anything else', () => {
  assert.equal(noteIdFromLink('reminders://note/a', notes), 'a');
  assert.equal(noteIdFromLink('reminders://note/x%2Fy%20z', notes), 'x/y z'); // the widget percent-encodes the id
  for (const url of ['reminders://note/gone', 'reminders://note/bin', 'reminders://note/missing', 'reminders://note/',
    'reminders://other/a', 'https://note/a', '', null, undefined]) {
    assert.equal(noteIdFromLink(url, notes), null, String(url));
  }
});

test('a note link cannot reach object internals or break on bad encoding', () => {
  for (const id of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) assert.equal(noteIdFromLink(`reminders://note/${id}`, notes), null, id);
  assert.equal(noteIdFromLink('reminders://note/%E0%A4%A', notes), null);
});

test('a link while a note is open: the same note stays, another note is switched to', () => {
  assert.equal(linkAction(null, true, 'a'), 'ignore');
  assert.equal(linkAction(null, false, null), 'ignore');
  assert.equal(linkAction('a', false, null), 'open');
  assert.equal(linkAction('a', true, 'a'), 'keep'); // a cold start delivers the link twice
  assert.equal(linkAction('b', true, 'a'), 'switch');
});

test('a close event that arrives after the editor was reopened is ignored', () => {
  assert.equal(isStaleEditorClose(true), true);
  assert.equal(isStaleEditorClose(false), false);
});

// The editor dialog as the app uses it: close() shuts it at once but its 'close' event comes later.
// The app code below is the same wiring as openNoteFromUrl, closeEditorNow and onEditorClosed in js/app.js.
function editorHarness({ guardStaleClose }) {
  const state = { open: false, editingId: null, queued: [], ended: [] };
  const finish = () => { // onEditorClosed
    if (guardStaleClose && isStaleEditorClose(state.open)) return;
    state.ended.push(state.editingId);
    state.editingId = null;
  };
  const dialog = { close() { state.open = false; state.queued.push(finish); } };
  const openEditor = (id) => { if (state.open) return; state.editingId = id; state.open = true; };
  const openNoteFromUrl = (url, allNotes, { immediateClose }) => {
    const id = noteIdFromLink(url, allNotes);
    const action = linkAction(id, state.open, state.editingId);
    if (action === 'ignore' || action === 'keep') return;
    if (action === 'switch') { dialog.close(); if (immediateClose) finish(); }
    openEditor(id);
  };
  const flush = () => { while (state.queued.length) state.queued.shift()(); };
  return { state, dialog, openEditor, openNoteFromUrl, flush };
}

test('switching notes with a link: the late close event of the first note does not end the second', () => {
  const old = editorHarness({ guardStaleClose: false });
  old.openEditor('a');
  old.openNoteFromUrl('reminders://note/gone2', { gone2: { id: 'gone2' } }, { immediateClose: false });
  assert.equal(old.state.editingId, 'gone2');
  old.flush();
  assert.equal(old.state.editingId, null, 'without the fix the editor shows a note that no longer counts as open');

  const fixed = editorHarness({ guardStaleClose: true });
  fixed.openEditor('a');
  fixed.openNoteFromUrl('reminders://note/b', { b: { id: 'b' } }, { immediateClose: true });
  assert.deepEqual(fixed.state.ended, ['a'], 'the first note was finished at once');
  assert.equal(fixed.state.open, true);
  fixed.flush(); // the late close event
  assert.equal(fixed.state.editingId, 'b', 'the second note is still the one being edited');
  assert.deepEqual(fixed.state.ended, ['a']);
  fixed.dialog.close(); // Done on the second note
  fixed.flush();
  assert.deepEqual(fixed.state.ended, ['a', 'b']);
  assert.equal(fixed.state.editingId, null);
});

test('the same link twice (a cold start) opens the note once and leaves the editor alone', () => {
  const h = editorHarness({ guardStaleClose: true });
  h.openNoteFromUrl('reminders://note/a', notes, { immediateClose: true });
  h.openNoteFromUrl('reminders://note/a', notes, { immediateClose: true });
  h.flush();
  assert.equal(h.state.open, true);
  assert.equal(h.state.editingId, 'a');
  assert.deepEqual(h.state.ended, []);
});

// What runSync does with the open note after the slow part: merge, then maybe put the local copy back.
const afterSync = (data, merged, openNote, editingId) => {
  const out = mergeData(data, merged);
  if (openNote && keepOpenNote(openNote, editingId, out.notes[openNote.id])) out.notes[openNote.id] = openNote;
  return out;
};
const note = (id, title, vv) => ({ id, title, body: title, color: 'default', pinned: false, archived: false, trashed: false, reminders: [], createdAt: 'T0', updatedAt: 'T1', deletedAt: null, vv });

test('a sync does not put the note it started with into the place of the note opened meanwhile', () => {
  const a = note('a', 'Alpha edited', { d1: 2 });
  const b = note('b', 'Bravo', { d1: 1 });
  const data = { version: 1, notes: { a, b } };
  const merged = { version: 1, notes: { a, b } }; // nothing new from the repo
  // The user opened Bravo while Alpha's sync was running: editingId is 'b', the note the sync started with is Alpha.
  const out = afterSync(data, merged, a, 'b');
  assert.equal(out.notes.b, b);
  assert.equal(out.notes.b.title, 'Bravo');
  assert.equal(out.notes.a, a);
  assert.equal(Object.values(out.notes).filter((n) => n.title === 'Alpha edited').length, 1);
});

test('after a sync the open note keeps its local copy only while it is still open and not behind', () => {
  const a = note('a', 'mine', { d1: 2 });
  const newerFromRepo = note('a', 'from the repo', { d1: 2, d2: 1 });
  const olderFromRepo = note('a', 'old', { d1: 1 });
  const sameHistory = note('a', 'same', { d1: 2 });
  assert.equal(keepOpenNote(a, 'a', newerFromRepo), false, 'the repo copy is ahead: it wins');
  assert.equal(keepOpenNote(a, 'a', olderFromRepo), true);
  assert.equal(keepOpenNote(a, 'a', sameHistory), true);
  assert.equal(keepOpenNote(a, 'a', a), false, 'nothing to put back');
  assert.equal(keepOpenNote(a, 'b', note('b', 'x', {})), false, 'another note is open now');
  assert.equal(keepOpenNote(a, null, newerFromRepo), false, 'the editor closed');
  assert.equal(keepOpenNote(null, 'a', newerFromRepo), false, 'no note was open when the sync began');
  assert.equal(keepOpenNote(a, 'a', undefined), false);
  assert.equal(keepOpenNote({ id: 'a', title: 'old format' }, 'a', { id: 'a', title: 'other' }), true, 'notes from before histories');
});

test('a note the repo has a newer version of is not covered by the stale local copy', () => {
  const local = note('a', 'local', { d1: 1 });
  const remote = note('a', 'remote', { d1: 1, d2: 1 });
  const out = afterSync({ version: 1, notes: { a: local } }, { version: 1, notes: { a: remote } }, local, 'a');
  assert.equal(out.notes.a.title, 'remote');
});

// ---------- the stack of open dialogs (Back closes the newest) ----------

// A dialog like the browser's: showModal() opens it at once, close() shuts it at once, but its 'close'
// event is queued and arrives later. `wrap` is the app's showModal wrapper: list the dialog, attach its listener once.
function fakeDialogs(stack) {
  const queue = [];
  const watched = new WeakSet();
  const make = (id) => {
    const d = { id, open: false, listeners: [] };
    d.showModal = () => {
      d.open = true;
      stack.opened(d);
      if (watched.has(d)) return;
      watched.add(d);
      d.listeners.push(() => stack.closeEvent(d));
    };
    d.close = () => { if (!d.open) return; d.open = false; queue.push(d); };
    return d;
  };
  const flush = () => { while (queue.length) { const d = queue.shift(); d.listeners.forEach((f) => f()); } };
  return { make, flush };
}

test('a dialog opened twice is listed once, and a late close event does not drop it while it is open', () => {
  const stack = createDialogStack();
  const { make, flush } = fakeDialogs(stack);
  const editor = make('editor');
  editor.showModal();
  editor.close();        // a link closes note A ...
  editor.showModal();    // ... and opens note B in the same step
  assert.equal(stack.size(), 1, 'never listed twice');
  flush();               // the queued close event of the first opening
  assert.equal(stack.size(), 1, 'still listed: it is open');
  assert.equal(stack.top(), editor, 'Back finds the editor and can close it');
  stack.top().close();
  flush();
  assert.equal(stack.size(), 0);
  assert.equal(stack.top(), undefined);
});

test('after a switch the editor can be closed and reopened again and again', () => {
  const stack = createDialogStack();
  const { make, flush } = fakeDialogs(stack);
  const editor = make('editor');
  for (let i = 0; i < 4; i++) {
    editor.showModal();
    editor.close(); editor.showModal(); // switch
    flush();
    assert.equal(stack.top(), editor, `round ${i}`);
    editor.close();
    flush();
    assert.equal(stack.top(), undefined, `round ${i} closed`);
  }
});

test('ordinary dialogs are stacked newest first and leave the stack when they close', () => {
  const stack = createDialogStack();
  const { make, flush } = fakeDialogs(stack);
  const editor = make('editor'); const picker = make('rmDialog'); const confirm = make('confirm');
  editor.showModal(); picker.showModal(); confirm.showModal();
  assert.equal(stack.top(), confirm);
  confirm.close(); flush();
  assert.equal(stack.top(), picker);
  picker.close(); flush();
  assert.equal(stack.top(), editor);
  picker.showModal(); // the same dialog again, later
  assert.equal(stack.top(), picker);
  assert.equal(stack.size(), 2);
  picker.close(); editor.close(); flush();
  assert.equal(stack.size(), 0);
});

test('a dialog that was closed but whose close event is still to come is not the one Back closes', () => {
  const stack = createDialogStack();
  const { make, flush } = fakeDialogs(stack);
  const editor = make('editor'); const picker = make('rmDialog');
  editor.showModal(); picker.showModal();
  picker.close();
  assert.equal(stack.top(), editor);
  flush();
  assert.equal(stack.top(), editor);
});

test('a dialog reopened above another one comes to the top', () => {
  const stack = createDialogStack();
  const { make, flush } = fakeDialogs(stack);
  const editor = make('editor'); const picker = make('rmDialog');
  editor.showModal(); picker.showModal();   // picker over the editor
  editor.close(); editor.showModal();       // the editor is reopened over the picker (note switch)
  flush();
  assert.equal(stack.top(), editor);
  assert.equal(stack.size(), 2);
});

// ---------- sync while one note is swapped for another ----------

test('a due sync starts only with the editor closed and no note swap under way', () => {
  assert.equal(syncMayStart({ pending: true, editorOpen: false, holding: false }), true);
  assert.equal(syncMayStart({ pending: true, editorOpen: false, holding: true }), false, 'between note A and note B');
  assert.equal(syncMayStart({ pending: true, editorOpen: true, holding: false }), false);
  assert.equal(syncMayStart({ pending: false, editorOpen: false, holding: false }), false);
});

test('a note swap saves the first note without starting a sync; the sync runs when the second one closes', () => {
  // The same order as openNoteFromUrl in js/app.js: hold, finish note A (its save asks for a sync), open note B, release.
  const s = { holds: 0, pending: true, editorOpen: true, editingId: 'a', started: 0 };
  const flush = () => { if (syncMayStart({ pending: s.pending, editorOpen: s.editorOpen, holding: s.holds > 0 })) { s.pending = false; s.started++; } };
  s.holds++;
  s.editorOpen = false;            // closeEditorNow: close() ...
  s.editingId = null; flush();     // ... then the end of note A, which saves and flushes
  s.editorOpen = true; s.editingId = 'b'; // openEditor(B)
  s.holds--;
  flush();
  assert.equal(s.started, 0, 'no sync between the two notes');
  assert.equal(s.pending, true, 'the sync stays due');
  s.editorOpen = false; flush();   // Done on note B
  assert.equal(s.started, 1);
});

// ---------- Done on a note, then a link before its close event ----------

test('a closed editor with its note still set means a close is waiting to be finished', () => {
  assert.equal(hasPendingClose(false, 'a'), true);
  assert.equal(hasPendingClose(false, null), false);
  assert.equal(hasPendingClose(true, 'a'), false, 'open: nothing waiting');
  assert.equal(hasPendingClose(true, null), false);
});

test('Done on note A and a link before the close event: note A is still finished, once', () => {
  // The wiring of openEditor and onEditorClosed in js/app.js, driven by the pure decisions.
  const st = { open: true, editingId: 'a', finished: [], queued: [] };
  const end = () => { st.finished.push(st.editingId); st.editingId = null; };
  const onClose = () => { if (isStaleEditorClose(st.open)) return; end(); };
  const done = () => { st.open = false; st.queued.push(onClose); };
  const openEditor = (id) => {
    if (st.open) return;
    if (hasPendingClose(st.open, st.editingId)) end();
    st.editingId = id; st.open = true;
  };
  done();                // Done on A
  openEditor('b');       // the link arrives before A's close event
  assert.deepEqual(st.finished, ['a'], 'A was finished by the new opening');
  while (st.queued.length) st.queued.shift()(); // A's late close event
  assert.deepEqual(st.finished, ['a'], 'and not a second time');
  assert.equal(st.editingId, 'b');
  assert.equal(st.open, true);
  st.open = false; st.queued.push(onClose); // Done on B
  while (st.queued.length) st.queued.shift()();
  assert.deepEqual(st.finished, ['a', 'b']);
});

// ---------- a sync stores another device's copy of the note the editor shows ----------

const fp = (n) => JSON.stringify([n.title, n.body, n.reminders, n.color, n.pinned, n.archived, n.trashed]);

// The part of js/app.js that matters here, on plain objects. The editor shows `title` and `body` and saves into
// `editorNote` (commitEditor); afterSync is what runSync does once the slow part is over: save the typing, merge,
// then reconcileEditorAfterSync. `reconcile: false` is the code before that step existed.
function editorModel(data, id) {
  const n = data.notes[id];
  const m = { data, id, editorNote: n, title: n.title, body: n.body, last: fp(n), startFp: fp(n), open: true };
  m.type = (t) => { m.body += t; };
  m.commit = () => { // commitEditor
    const cur = m.id ? m.data.notes[m.id] : null;
    if (!cur) return;
    if (fp({ ...cur, title: m.title, body: m.body }) !== m.last) {
      cur.title = m.title; cur.body = m.body; m.last = fp(cur); bumpVV(cur); cur.updatedAt = 'T9';
    }
  };
  m.reconcile = () => { // reconcileEditorAfterSync
    if (!m.id || !m.editorNote) return 'none';
    const stored = m.data.notes[m.id];
    const { action, edited } = editorAfterSync({ opened: m.editorNote, stored, openedFp: fp(m.editorNote), storedFp: stored ? fp(stored) : '', startFp: m.startFp });
    m.edited = edited;
    if (action === 'none') return action;
    if (action === 'close') { m.id = null; m.editorNote = null; m.open = false; return action; }
    m.editorNote = stored;
    m.startFp = fp(stored);
    if (action === 'adopt') { m.last = fp({ ...stored, title: m.title, body: m.body }); return action; }
    m.title = stored.title; m.body = stored.body; m.last = fp({ ...stored, title: m.title, body: m.body });
    return action;
  };
  m.afterSync = (merged, { reconcile = true } = {}) => {
    if (m.id) m.commit();
    m.data = mergeData(m.data, merged);
    return reconcile ? m.reconcile() : 'off';
  };
  m.done = () => { m.commit(); m.open = false; m.id = null; m.editorNote = null; }; // endEditorSession
  return m;
}
const alphaLocal = () => ({ ...note('a', 'Alpha', { seed: 1 }), body: 'alpha text' });
const bravo = () => note('b', 'Bravo', { seed: 1 });
// The other device changed Alpha: newer history, new text (and maybe a colour).
const alphaFromRepo = (extra = {}) => ({ ...alphaLocal(), body: 'REMOTE alpha text', vv: { seed: 1, other: 1 }, updatedAt: 'T2', ...extra });
const withNotes = (...ns) => ({ version: 1, notes: Object.fromEntries(ns.map((n) => [n.id, n])) });
const liveCopies = (data) => Object.values(data.notes).filter((n) => n.id !== 'a' && n.id !== 'b' && !n.deletedAt);

test('what the editor does after a sync: nothing, adopt, reload or close', () => {
  const opened = alphaLocal();
  const sameContent = { ...opened, vv: { seed: 2 } };
  const newer = alphaFromRepo();
  const args = (stored) => ({ opened, stored, openedFp: fp(opened), storedFp: stored ? fp(stored) : '', startFp: fp(opened) });
  assert.deepEqual(editorAfterSync(args(opened)), { action: 'none', edited: false });
  assert.deepEqual(editorAfterSync(args(sameContent)), { action: 'adopt', edited: false });
  assert.deepEqual(editorAfterSync(args(newer)), { action: 'reload', edited: false });
  assert.equal(editorAfterSync(args({ ...newer, trashed: true })).action, 'close');
  assert.equal(editorAfterSync(args({ ...newer, deletedAt: 'T3' })).action, 'close');
  assert.equal(editorAfterSync(args(undefined)).action, 'close');
  assert.equal(editorAfterSync({ ...args(newer), opened: null }).action, 'none', 'no editor session');
  assert.equal(editorAfterSync({ ...args(newer), startFp: 'older' }).edited, true, 'this session changed the note');
});

test('(a) a note opened during a sync that brings another device\'s edit: the editor shows that edit, and typing builds on it', () => {
  const data = withNotes(alphaLocal(), bravo());
  const repo = withNotes(alphaFromRepo(), bravo());
  const m = editorModel(data, 'a');                // opened from the local copy while the sync ran
  const merged = mergeData(data, repo);            // what the sync brought: Alpha is the repo copy
  assert.equal(m.afterSync(merged), 'reload');
  assert.equal(m.body, 'REMOTE alpha text', 'the editor was refreshed');
  assert.equal(m.edited, false);
  m.type('!');
  m.done();
  assert.equal(m.data.notes.a.body, 'REMOTE alpha text!', 'the typing is on top of the other device\'s text');
  const next = mergeData(m.data, repo);            // the next sync pushes this
  assert.equal(next.notes.a.body, 'REMOTE alpha text!');
  assert.deepEqual(liveCopies(next), []);
});

test('(a) the same sequence without the refresh loses the other device\'s text (the bug)', () => {
  const data = withNotes(alphaLocal(), bravo());
  const repo = withNotes(alphaFromRepo(), bravo());
  const m = editorModel(data, 'a');
  m.afterSync(mergeData(data, repo), { reconcile: false });
  m.type('!');
  m.done();
  const next = mergeData(m.data, repo);
  assert.equal(next.notes.a.body, 'alpha text!', 'the repo copy was written over and then wins the next sync');
  assert.equal(/REMOTE/.test(JSON.stringify(next)), false, 'the other device\'s text is nowhere');
});

test('(d) closing the note without typing, after another device changed its colour, writes nothing', () => {
  const data = withNotes(alphaLocal(), bravo());
  const repo = withNotes(alphaFromRepo({ color: 'yellow' }), bravo());
  const m = editorModel(data, 'a');
  m.afterSync(mergeData(data, repo));
  m.done();
  assert.equal(m.data.notes.a.body, 'REMOTE alpha text');
  assert.equal(m.data.notes.a.color, 'yellow');
  assert.deepEqual(m.data.notes.a.vv, { seed: 1, other: 1 }, 'no edit was recorded');
  assert.equal(m.data.notes.a.updatedAt, 'T2');
});

test('(d) the same close without the refresh writes the old text over the other device\'s (the bug)', () => {
  const data = withNotes(alphaLocal(), bravo());
  const repo = withNotes(alphaFromRepo({ color: 'yellow' }), bravo());
  const m = editorModel(data, 'a');
  m.afterSync(mergeData(data, repo), { reconcile: false });
  m.done();
  assert.equal(m.data.notes.a.body, 'alpha text');
  assert.equal(compareVVof(m.data.notes.a), 'ahead', 'and the history was bumped, so the next sync pushes it');
});
const compareVVof = (n) => (n.vv.seed === 1 && n.vv.other === 1 && Object.keys(n.vv).length === 3 ? 'ahead' : 'same');

test('(b) typing done before the sync returned: the other device\'s text stays, the typing is kept as a conflict copy', () => {
  const data = withNotes(alphaLocal(), bravo());
  const repo = withNotes(alphaFromRepo(), bravo());
  const m = editorModel(data, 'a');
  m.type('qw'); m.commit();                        // typed and saved by the debounce before the sync merged
  const merged = mergeData(m.data, repo);          // the sync's own merge: a clash, so a conflict copy is made
  assert.equal(m.afterSync(merged), 'reload');
  assert.equal(m.edited, true);
  assert.equal(m.body, 'REMOTE alpha text', 'the editor shows the note as it is stored');
  assert.equal(m.data.notes.a.body, 'REMOTE alpha text');
  const copies = liveCopies(m.data);
  assert.equal(copies.length, 1);
  assert.equal(copies[0].body, 'alpha textqw', 'what was typed is kept');
  assert.equal(copies[0].title, 'Alpha (conflict copy)');
  m.type('e'); m.done();
  assert.equal(m.data.notes.a.body, 'REMOTE alpha texte');
  assert.equal(liveCopies(m.data).length, 1);
  const next = mergeData(m.data, repo);
  assert.equal(next.notes.a.body, 'REMOTE alpha texte');
  assert.equal(liveCopies(next).some((n) => n.body === 'alpha textqw'), true);
});

test('(b) typing done after the sync merged, not yet saved when it returns: same result', () => {
  const data = withNotes(alphaLocal(), bravo());
  const repo = withNotes(alphaFromRepo(), bravo());
  const m = editorModel(data, 'a');
  const merged = mergeData(data, repo);            // the sync merged while the note was still untouched
  m.type('qw');                                    // typed during the push, 400 ms debounce not over
  assert.equal(m.afterSync(merged), 'reload');     // the typing is saved first, then merged as an edit of this device
  assert.equal(m.edited, true);
  assert.equal(m.data.notes.a.body, 'REMOTE alpha text');
  assert.deepEqual(liveCopies(m.data).map((n) => n.body), ['alpha textqw']);
  assert.equal(m.body, 'REMOTE alpha text');
});

test('(b) the same typing without the refresh loses the other device\'s text on the next keystroke (the bug)', () => {
  const data = withNotes(alphaLocal(), bravo());
  const repo = withNotes(alphaFromRepo(), bravo());
  const m = editorModel(data, 'a');
  m.type('qw'); m.commit();
  m.afterSync(mergeData(m.data, repo), { reconcile: false });
  assert.equal(m.data.notes.a.body, 'REMOTE alpha text', 'stored right after the sync');
  m.type('e'); m.done();
  assert.equal(m.data.notes.a.body, 'alpha textqwe', 'the editor text went over it');
  assert.equal(/REMOTE/.test(JSON.stringify(mergeData(m.data, repo))), false);
});

test('Done pressed just before the sync returned (close event not yet handled): nothing is written over the new copy', () => {
  const data = withNotes(alphaLocal(), bravo());
  const repo = withNotes(alphaFromRepo({ pinned: true }), bravo());
  const m = editorModel(data, 'a');
  m.type('qw');                                    // typed within the debounce, then Done: the editor is closed, editingId still set
  m.open = false;
  assert.equal(m.afterSync(mergeData(data, repo)), 'reload');
  m.done();                                        // the late close event: endEditorSession
  assert.equal(m.data.notes.a.body, 'REMOTE alpha text');
  assert.equal(m.data.notes.a.pinned, true);
  assert.deepEqual(liveCopies(m.data).map((n) => n.body), ['alpha textqw']);
});

test('the other device trashed or deleted the note meanwhile: the editor closes, nothing is saved over it', () => {
  for (const change of [{ trashed: true }, { deletedAt: 'T3', title: '', body: '' }]) {
    const data = withNotes(alphaLocal(), bravo());
    const repo = withNotes(alphaFromRepo(change), bravo());
    const m = editorModel(data, 'a');
    assert.equal(m.afterSync(mergeData(data, repo)), 'close');
    assert.equal(m.open, false);
    m.done();
    assert.deepEqual(m.data.notes.a.vv, { seed: 1, other: 1 }, 'not edited');
    assert.equal(!!m.data.notes.a.trashed || !!m.data.notes.a.deletedAt, true);
    assert.deepEqual(liveCopies(m.data), []);
  }
});

test('the note was deleted on another device while the user typed: the editor closes and the typing is kept as a copy', () => {
  const data = withNotes(alphaLocal(), bravo());
  const repo = withNotes(alphaFromRepo({ deletedAt: 'T3', title: '', body: '' }), bravo());
  const m = editorModel(data, 'a');
  m.type('qw');
  assert.equal(m.afterSync(mergeData(data, repo)), 'close');
  assert.equal(m.edited, true);
  m.done();
  assert.equal(!!m.data.notes.a.deletedAt, true);
  assert.deepEqual(liveCopies(m.data).map((n) => n.body), ['alpha textqw']);
});

test('a stored copy with the same content is adopted: the text on screen stays, saving goes to the stored note', () => {
  // Only the history is newer in the repo copy (another device changed it and changed it back).
  const data = withNotes(alphaLocal(), bravo());
  const repo = withNotes({ ...alphaLocal(), vv: { seed: 1, other: 1 }, updatedAt: 'T2' }, bravo());
  const m = editorModel(data, 'a');
  assert.equal(m.afterSync(mergeData(data, repo)), 'adopt');
  assert.notEqual(m.data.notes.a, data.notes.a, 'a different object now');
  assert.equal(m.editorNote, m.data.notes.a);
  m.type('!'); m.done();
  assert.equal(m.data.notes.a.body, 'alpha text!', 'saved into the stored note');
  assert.equal(data.notes.a.body, 'alpha text', 'the replaced object is left alone');
  assert.deepEqual(liveCopies(m.data), []);
});

test('typing the same thing on both devices: no copy, the editor is left alone', () => {
  const data = withNotes(alphaLocal(), bravo());
  const repo = withNotes(alphaFromRepo({ body: 'alpha textqw' }), bravo());
  const m = editorModel(data, 'a');
  m.type('qw');
  assert.equal(m.afterSync(mergeData(data, repo)), 'adopt');
  assert.equal(m.body, 'alpha textqw');
  assert.deepEqual(liveCopies(m.data), []);
  m.type('e'); m.done();
  assert.equal(m.data.notes.a.body, 'alpha textqwe');
});

test('(c) ordinary editing is unchanged: no replaced note, the typing is saved, nothing is refreshed', () => {
  const data = withNotes(alphaLocal(), bravo());
  const m = editorModel(data, 'a');
  m.type('qw');
  assert.equal(m.afterSync(mergeData(data, data)), 'none'); // a sync with nothing new from the repo
  assert.equal(m.body, 'alpha textqw');
  m.done();
  assert.equal(m.data.notes.a.body, 'alpha textqw');
  assert.deepEqual(m.data.notes.a.vv.seed, 1);
  assert.deepEqual(liveCopies(m.data), []);
});

test('(d) opening and closing without edits is not an edit, with a sync that brings nothing', () => {
  const data = withNotes(alphaLocal(), bravo());
  const m = editorModel(data, 'a');
  assert.equal(m.afterSync(mergeData(data, data)), 'none');
  m.done();
  assert.deepEqual(m.data.notes.a.vv, { seed: 1 });
  assert.equal(m.data.notes.a.updatedAt, 'T1');
});

// ---------- a delete confirm or the reminder picker is open while a sync stores another copy of the note ----------

// The "Delete" button of the editor on plain objects. `old` is the code before: the note is read before the dialog and
// that object is trashed after it. `fixed` looks the note up again once the dialog is answered (noteAfterConfirm).
function deleteFromEditor(data, id, { fixed, syncDuringDialog }) {
  const st = { editingId: id, open: true };
  const n = data.notes[id];                      // read before askConfirm
  syncDuringDialog(data, st);                    // the sync returns while the confirm is open; the user then answers "yes"
  const target = fixed ? noteAfterConfirm(true, id, st.editingId, data.notes) : n;
  if (!target) return st;
  target.trashed = true;                         // commitEditor saves into the stored note, then the editor closes
  st.open = false;
  return st;
}
const replaceBySync = (data) => { data.notes.a = { ...data.notes.a, vv: { seed: 1, other: 1 }, updatedAt: 'T2' }; }; // an equal copy with newer history

test('Delete confirmed after a sync stored another copy of the note trashes the stored copy', () => {
  const data = withNotes(alphaLocal(), bravo());
  const st = deleteFromEditor(data, 'a', { fixed: true, syncDuringDialog: replaceBySync });
  assert.equal(data.notes.a.trashed, true);
  assert.equal(st.open, false);
});

test('the same sequence with the note read before the dialog trashes a note nobody sees (the bug)', () => {
  const data = withNotes(alphaLocal(), bravo());
  const st = deleteFromEditor(data, 'a', { fixed: false, syncDuringDialog: replaceBySync });
  assert.equal(data.notes.a.trashed, false, 'the stored note was not trashed');
  assert.equal(st.open, false, 'and the editor closed as if it had been');
});

test('a confirm is only acted on for the note it was opened for, and only while that note is alive', () => {
  const notes = { a: alphaLocal(), b: bravo(), t: { ...bravo(), id: 't', trashed: true }, d: { ...bravo(), id: 'd', deletedAt: 'T3' } };
  assert.equal(noteAfterConfirm(true, 'a', 'a', notes), notes.a);
  assert.equal(noteAfterConfirm(false, 'a', 'a', notes), null, 'answered no');
  assert.equal(noteAfterConfirm(true, 'a', 'b', notes), null, 'another note is open now');
  assert.equal(noteAfterConfirm(true, 'a', null, notes), null, 'the editor closed');
  assert.equal(noteAfterConfirm(true, null, null, notes), null);
  assert.equal(noteAfterConfirm(true, 't', 't', notes), null, 'already in the trash');
  assert.equal(noteAfterConfirm(true, 'd', 'd', notes), null, 'deleted on another device');
  assert.equal(noteAfterConfirm(true, 'gone', 'gone', notes), null, 'not there any more');
  assert.equal(noteAfterConfirm(true, 'toString', 'toString', notes), null, 'not a note id');
});

test('delete forever and empty trash act on the notes as they are after the dialog, not on the objects read before it', () => {
  const t1 = { ...bravo(), id: 't1', trashed: true };
  const t2 = { ...bravo(), id: 't2', trashed: true };
  const t3 = { ...bravo(), id: 't3', trashed: true };
  const notes = { t1, t2, t3 };
  const ids = ['t1', 't2', 't3'];
  notes.t1 = { ...t1, vv: { x: 1 } };            // a sync replaced the object
  notes.t2 = { ...t2, trashed: false };          // another device restored it
  notes.t3 = { ...t3, deletedAt: 'T9' };         // another device deleted it already
  assert.deepEqual(trashedByIds(ids, notes), [notes.t1]);
  assert.deepEqual(trashedByIds(['nope', 'toString'], notes), []);
});

// The reminder picker edits "reminder number rmIndex" of the note's list (applyReminderDialog).
const savePicker = (note, rmIndex, change) => {
  const list = note.reminders.slice();
  if (rmIndex >= 0) list[rmIndex] = { ...list[rmIndex], ...change }; else list.push(change);
  note.reminders = list;
};
const reminder = (id, date) => ({ id, date, time: '09:00', repeat: { freq: 'none' }, doneThrough: null });

test('the picker closes when a sync reloads or closes the note, and stays for the other results', () => {
  assert.equal(closesPrompts('reload'), true);
  assert.equal(closesPrompts('close'), true);
  assert.equal(closesPrompts('adopt'), false, 'same content: the picker still means what it meant');
  assert.equal(closesPrompts('none'), false);
});

test('a picker open on the first reminder, after a reload that put another reminder first, would change the wrong one (the bug)', () => {
  const local = { ...alphaLocal(), reminders: [reminder('r1', '2030-01-05')] };
  const remote = alphaFromRepo({ reminders: [reminder('rx', '2030-01-03'), reminder('r1', '2030-01-05')] });
  const data = withNotes(local, bravo());
  const m = editorModel(data, 'a');
  const rmIndex = 0;                              // the picker was opened on r1
  const picker = { open: true };
  const action = m.afterSync(mergeData(data, withNotes(remote, bravo())));
  assert.equal(action, 'reload');
  if (closesPrompts(action)) picker.open = false; // what the app does now
  assert.equal(picker.open, false, 'the picker is closed, so Save cannot be pressed');
  // Without that, Save would apply the picker to index 0 of the new list:
  savePicker(m.data.notes.a, rmIndex, { date: '2031-02-02' });
  assert.deepEqual(m.data.notes.a.reminders.map((r) => `${r.id}@${r.date}`), ['rx@2031-02-02', 'r1@2030-01-05'], 'rx got the date meant for r1');
});

test('dialogs closed by code leave the stack, and the editor opened for the next note is on top', () => {
  const stack = createDialogStack();
  const { make, flush } = fakeDialogs(stack);
  const editor = make('editor'); const picker = make('rmDialog'); const confirm = make('confirm');
  editor.showModal(); picker.showModal(); confirm.showModal();
  // a link switches notes: picker and confirm are closed by code, then the editor is closed and opened again
  picker.close(); confirm.close();
  assert.equal(stack.top(), editor, 'Back finds the editor right away, the late close events are still to come');
  editor.close(); editor.showModal();
  flush();                                        // the queued close events: picker, confirm and the first opening of the editor
  assert.equal(stack.size(), 1);
  assert.equal(stack.top(), editor);
  editor.close(); flush();
  assert.equal(stack.size(), 0);
});

// ---------- a tap on a reminder notification ----------

test('a notification tap opens a live note, and says why when it cannot', () => {
  const notes = { a: alphaLocal(), t: { ...bravo(), id: 't', trashed: true }, d: { ...bravo(), id: 'd', deletedAt: 'T3' } };
  assert.deepEqual(noteForNotification({ noteId: 'a' }, notes), { id: 'a' });
  assert.deepEqual(noteForNotification({ noteId: 't' }, notes), { notice: 'That note is in the trash.' });
  assert.deepEqual(noteForNotification({ noteId: 'd' }, notes), { notice: 'That note was deleted.' });
  assert.deepEqual(noteForNotification({ noteId: 'gone' }, notes), { notice: 'That note was deleted.' });
  assert.deepEqual(noteForNotification({ noteId: 'toString' }, notes), { notice: 'That note was deleted.' });
  for (const none of [undefined, null, {}, { noteId: '' }, { noteId: 7 }]) assert.deepEqual(noteForNotification(none, notes), {}, JSON.stringify(none));
});

test('a notification for the note that is open does nothing, for another note it switches, like a link', () => {
  const notes = { a: alphaLocal(), b: bravo() };
  const action = (extra, open, editing) => { const { id } = noteForNotification(extra, notes); return linkAction(id || null, open, editing); };
  assert.equal(action({ noteId: 'a' }, false, null), 'open');
  assert.equal(action({ noteId: 'a' }, true, 'a'), 'keep');
  assert.equal(action({ noteId: 'b' }, true, 'a'), 'switch', 'it was ignored before: openEditor returned early while a note was open');
  assert.equal(action({ noteId: 'gone' }, true, 'a'), 'ignore');
});

// ---------- a tick made on the home-screen widget while the note is open ----------

// The editor on plain strings: `body` is what it shows, `last` what it last saved or was filled with (lastFingerprint).
function widgetModel(note, { refill }) {
  const m = { note, body: note.body, last: note.body, editingId: note.id };
  m.type = (t) => { m.body += t; };
  m.commit = () => { if (m.body !== m.last) { m.note.body = m.body; m.last = m.body; } };   // commitEditor
  m.tick = () => {                                 // applyWidgetToggles for this note
    if (refill) m.commit();                        // the typing goes into the note first
    m.note.body = m.note.body.replace('[ ]', '[x]');
    if (refill && editorNeedsRefill(new Set([m.note.id]), m.editingId)) { m.body = m.note.body; m.last = m.body; }
  };
  return m;
}

test('a widget tick on the open note survives the next keystroke, and so does the typing before it', () => {
  const m = widgetModel({ id: 'c', body: '[ ] milk' }, { refill: true });
  m.type('!');                                     // typed, not yet saved
  m.tick();
  assert.equal(m.body, '[x] milk!', 'the editor shows both');
  m.type('?'); m.commit();
  assert.equal(m.note.body, '[x] milk!?');
});

test('the same tick without the refill is lost at the next keystroke (the bug)', () => {
  const m = widgetModel({ id: 'c', body: '[ ] milk' }, { refill: false });
  m.tick();
  assert.equal(m.note.body, '[x] milk');
  m.type('?'); m.commit();
  assert.equal(m.note.body, '[ ] milk?', 'the editor text went over the tick');
});

test('the editor is refilled only when the tick was for the note it shows', () => {
  assert.equal(editorNeedsRefill(new Set(['a']), 'a'), true);
  assert.equal(editorNeedsRefill(new Set(['a']), 'b'), false);
  assert.equal(editorNeedsRefill(new Set(), 'a'), false);
  assert.equal(editorNeedsRefill(new Set(['a']), null), false, 'no editor session');
});

// ---------- what the sync notice says about the user's own changes ----------

test('the notice does not claim a copy when only the reminders were changed', () => {
  assert.equal(keptNotice({ text: true, reminders: false }), 'Your changes are kept as a copy.');
  assert.equal(keptNotice({ text: false, reminders: true }), 'Your reminder changes were not kept.');
  assert.equal(keptNotice({ text: true, reminders: true }), 'Your changes are kept as a copy, without the reminders.');
  assert.equal(keptNotice({ text: false, reminders: false }), '');
  assert.equal(/copy/.test(keptNotice({ text: false, reminders: true })), false);
});

test('mergeData keeps the text, colour and pin of this device\'s version as a conflict copy, but never its reminders', () => {
  const local = { ...alphaLocal(), color: 'red', pinned: true, reminders: [reminder('r1', '2030-01-05')], vv: { seed: 1, me: 1 } };
  const remote = alphaFromRepo();
  const out = mergeData(withNotes(local, bravo()), withNotes(remote, bravo()));
  const [copy] = liveCopies(out);
  assert.equal(copy.body, 'alpha text');
  assert.equal(copy.color, 'red');
  assert.equal(copy.pinned, true);
  assert.deepEqual(copy.reminders, [], 'so a reminder-only change is kept nowhere');
  assert.equal(out.notes.a.body, 'REMOTE alpha text');
});
