import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upgradeNote, mergeData, emptyData } from '../js/model.js';
import { forSync, sameData } from '../js/sync.js';
import { nextFor } from '../js/recurrence.js';

test('a note with one old-style reminder becomes a one-item list with an id', () => {
  const n = upgradeNote({ id: 'a', title: 'Old', reminder: { date: '2026-12-01', time: '09:00', repeat: { freq: 'none' } }, notifiedFor: '2026-12-01T09:00:00.000Z' });
  assert.equal(n.reminder, undefined);
  assert.equal(n.notifiedFor, undefined);
  assert.equal(n.reminders.length, 1);
  assert.ok(n.reminders[0].id);
  assert.equal(n.reminders[0].date, '2026-12-01');
});

test('a note with no reminder gets an empty list', () => {
  assert.deepEqual(upgradeNote({ id: 'b' }).reminders, []);
});

test('two monthly reminders on the 1st and the 15th are two separate schedules', () => {
  const first = { id: 'r1', date: '2026-01-01', time: '09:00', repeat: { freq: 'monthly', interval: 1, monthDay: 1 } };
  const fifteenth = { id: 'r2', date: '2026-01-15', time: '09:00', repeat: { freq: 'monthly', interval: 1, monthDay: 15 } };
  const after = new Date('2026-01-02T00:00:00');
  const a = nextFor(first, after);
  const b = nextFor(fifteenth, after);
  assert.equal(a.getDate(), 1);
  assert.equal(a.getMonth(), 1); // Jan 1 has passed, so the next is Feb 1
  assert.equal(b.getDate(), 15);
});

test('forSync removes per-device alert state from every reminder', () => {
  const d = emptyData();
  d.notes.n1 = { id: 'n1', title: 'x', vv: { A: 1 }, reminders: [{ id: 'r1', date: '2026-01-01', notifiedFor: '2026-01-01T09:00:00.000Z' }] };
  const shared = forSync(d);
  assert.equal(shared.notes.n1.reminders[0].notifiedFor, null);
  assert.equal(d.notes.n1.reminders[0].notifiedFor, '2026-01-01T09:00:00.000Z', 'local copy is untouched');
});

test('a change to alert state alone does not count as a change to send', () => {
  const a = emptyData();
  a.notes.n1 = { id: 'n1', title: 'x', vv: { A: 1 }, reminders: [{ id: 'r1', date: '2026-01-01', notifiedFor: 'T1' }] };
  const b = JSON.parse(JSON.stringify(a));
  b.notes.n1.reminders[0].notifiedFor = null;
  assert.equal(sameData(a, b), true);
});

test('mergeData upgrades an old remote note that still has a single reminder', () => {
  const remote = emptyData();
  remote.notes.n1 = { id: 'n1', title: 'old device', reminder: { date: '2026-02-01', time: null, repeat: { freq: 'none' } }, updatedAt: '2026-11-28T10:00:00Z' };
  const merged = mergeData(emptyData(), remote);
  assert.equal(merged.notes.n1.reminder, undefined);
  assert.equal(merged.notes.n1.reminders.length, 1);
});
