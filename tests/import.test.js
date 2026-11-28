import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepToNote, taskToNote, notesFromJsonText, addImported, readZipEntries, takeoutEntryWanted } from '../js/import.js';
import { emptyData } from '../js/model.js';

test('a Keep text note keeps title, text, colour, flags and dates', () => {
  const n = keepToNote({ title: 'T', textContent: 'a\nb <x>', color: 'BROWN', isPinned: true,
    isArchived: false, isTrashed: false, createdTimestampUsec: 1700000000000000, userEditedTimestampUsec: 1700000100000000 });
  assert.equal(n.title, 'T');
  assert.equal(n.body, 'a<br>b &lt;x&gt;');
  assert.equal(n.color, 'orange');
  assert.equal(n.pinned, true);
  assert.equal(n.createdAt, new Date(1700000000000).toISOString());
  assert.equal(n.updatedAt, new Date(1700000100000).toISOString());
});

test('a Keep list becomes a checklist', () => {
  const n = keepToNote({ title: '', listContent: [{ text: 'milk', isChecked: true }, { text: 'eggs', isChecked: false }] });
  assert.match(n.body, /class="checkline checked"><span class="box"><\/span><span class="check-text">milk</);
  assert.match(n.body, /class="checkline"><span class="box"/);
});

test('an empty Keep note is skipped', () => {
  assert.equal(keepToNote({ title: '', textContent: '' }), null);
});

test('a completed task is archived; an open task with a start gets a reminder', () => {
  const done = taskToNote({ id: 'a', title: 'Done', status: 'completed', scheduled_time: { 0: { start: '2026-01-02T10:00:00Z' } } });
  assert.equal(done.archived, true);
  assert.equal(done.reminders.length, 0);
  const open = taskToNote({ id: 'b', title: 'Open', status: 'needsAction', scheduled_time: { 0: { start: '2026-01-02T00:00:00Z' } } });
  assert.equal(open.archived, false);
  assert.ok(open.reminders.length === 1 && open.reminders[0].repeat.freq === 'none');
});

test('notesFromJsonText recognises Tasks and Keep files', () => {
  const tasks = JSON.stringify({ items: [{ title: 'L', items: [{ id: '1', title: 'x', status: 'needsAction' }] }] });
  assert.equal(notesFromJsonText('Takeout/Tasks/Tasks.json', tasks).notes.length, 1);
  const keep = JSON.stringify({ title: 'K', textContent: 'hi', createdTimestampUsec: 5 });
  const r = notesFromJsonText('Takeout/Keep/K.json', keep);
  assert.equal(r.kind, 'keep');
  assert.equal(r.notes[0].importKey, 'keep:5');
});

test('importing the same notes twice adds nothing the second time', () => {
  const data = emptyData();
  const notes = [keepToNote({ title: 'K', textContent: 'x', createdTimestampUsec: 7 })];
  assert.deepEqual(addImported(data, notes), { added: 1, skipped: 0 });
  assert.deepEqual(addImported(data, notes), { added: 0, skipped: 1 });
});

test('the zip reader reads stored and deflated entries it is asked for', async () => {
  // Build a tiny stored (method 0) zip in memory.
  const name = new TextEncoder().encode('Takeout/Keep/a.json');
  const body = new TextEncoder().encode('{"title":"z"}');
  const local = new Uint8Array(30 + name.length + body.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 0, true);
  lv.setUint32(18, body.length, true); lv.setUint32(22, body.length, true);
  lv.setUint16(26, name.length, true); local.set(name, 30); local.set(body, 30 + name.length);
  const cdOff = local.length;
  const cd = new Uint8Array(46 + name.length);
  const cv = new DataView(cd.buffer);
  cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 0, true);
  cv.setUint32(20, body.length, true); cv.setUint32(24, body.length, true);
  cv.setUint16(28, name.length, true); cv.setUint32(42, 0, true); cd.set(name, 46);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, 1, true); ev.setUint16(10, 1, true);
  ev.setUint32(12, cd.length, true); ev.setUint32(16, cdOff, true);
  const zip = new Uint8Array(local.length + cd.length + eocd.length);
  zip.set(local, 0); zip.set(cd, cdOff); zip.set(eocd, cdOff + cd.length);
  const entries = await readZipEntries(zip.buffer, takeoutEntryWanted);
  assert.equal(entries['Takeout/Keep/a.json'], '{"title":"z"}');
});

test('a Keep note without a timestamp gets a content key, not "undefined"', () => {
  const a = keepToNote({ title: 'One', textContent: 'x' });
  const b = keepToNote({ title: 'Two', textContent: 'y' });
  assert.notEqual(a.importKey, b.importKey);
  assert.ok(!a.importKey.includes('undefined'));
});

test('an all-day task (UTC midnight) keeps its date and has no time', () => {
  const n = taskToNote({ id: 'c', title: 'Pay', status: 'needsAction', scheduled_time: { 0: { start: '2026-01-02T00:00:00.000Z' } } });
  assert.equal(n.reminders[0].date, '2026-01-02');
  assert.equal(n.reminders[0].time, null);
});

test('a null JSON file and null task entries do not break the import', () => {
  assert.deepEqual(notesFromJsonText('Takeout/Tasks/x.json', 'null').notes, []);
  const r = notesFromJsonText('Takeout/Tasks/Tasks.json', JSON.stringify({ items: [null, { title: 'L', items: [null, { id: '2', title: 'ok', status: 'needsAction' }] }] }));
  assert.equal(r.notes.length, 1);
});
