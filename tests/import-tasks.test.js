import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tasksToNotes, repeatFor, notesFromFiles, notesFromJsonText } from '../js/import.js';

// Fixed "now" so the tests do not depend on the day they run.
const NOW = new Date(2026, 10, 28, 12, 0); // 28 Nov 2026, 12:00 local

// A Google task with a local start time (converted to ISO as Takeout stores it).
const at = (y, m, d, hh = 7, mm = 0) => ({ start: new Date(y, m - 1, d, hh, mm).toISOString() });
const task = (title, start, status = 'needsAction', extra = {}) => ({
  id: `${title}-${start?.start ?? 'none'}`, title, status,
  created: '2026-01-01T00:00:00.000Z', updated: '2026-01-02T00:00:00.000Z',
  scheduled_time: start ? { 0: start } : undefined, ...extra,
});

test('an open future task gets a one-off reminder; a completed task alerts never', () => {
  const { notes } = tasksToNotes([
    task('Done', at(2026, 12, 2), 'completed'),
    task('Open', at(2026, 12, 2)),
  ], NOW);
  assert.deepEqual(notes.map((n) => n.title), ['Open']);
  assert.equal(notes[0].archived, false);
  assert.equal(notes[0].reminders.length, 1);
  assert.equal(notes[0].reminders[0].repeat.freq, 'none');
});

test('a completed undated task is archived and has no reminder', () => {
  const { notes } = tasksToNotes([task('Filed', null, 'completed')], NOW);
  assert.equal(notes[0].archived, true);
  assert.equal(notes[0].reminders.length, 0);
});

test('a repeat whose last date has passed is not imported, even if it was daily', () => {
  const tasks = ['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-04'].map((d) => task('X', { start: new Date(`${d}T07:00:00`).toISOString() }));
  const r = tasksToNotes(tasks, NOW);
  assert.equal(r.notes.length, 0);
  assert.equal(r.expired, 1);
});

test('tasks whose reminders have all passed are not imported', () => {
  const r = tasksToNotes([task('Old', at(2026, 1, 5)), task('Old', at(2026, 2, 5), 'completed')], NOW);
  assert.equal(r.notes.length, 0);
  assert.equal(r.expired, 1);
});

test('the same title in many tasks becomes one note with a weekly repeat', () => {
  // Every Saturday and Sunday at 07:00 since February, up to today.
  const tasks = [];
  for (let d = new Date(2026, 1, 1); d <= NOW; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    if (d.getDay() === 0 || d.getDay() === 6) {
      tasks.push(task('S', { start: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 7, 0).toISOString() }, 'completed'));
    }
  }
  tasks.push(task('S', at(2026, 12, 5)));
  const { notes } = tasksToNotes(tasks, NOW);
  assert.equal(notes.length, 1);
  const [n] = notes;
  assert.equal(n.reminders.length, 1);
  const r = n.reminders[0];
  assert.equal(r.repeat.freq, 'weekly');
  assert.deepEqual(r.repeat.weekdays, [0, 6]);
  assert.equal(r.time, '07:00');
  assert.equal(n.archived, false); // one task is still open
});

test('the same title at different times gives one reminder per time', () => {
  const tasks = [];
  // Mondays and Wednesdays in December, at 07:00 and at 18:00.
  for (const day of [7, 9, 14, 16, 21, 23, 28, 30]) {
    tasks.push(task('Gym', at(2026, 12, day, 7, 0)));
    tasks.push(task('Gym', at(2026, 12, day, 18, 0)));
  }
  const { notes } = tasksToNotes(tasks, NOW);
  const reminders = [...notes[0].reminders].sort((a, b) => a.time.localeCompare(b.time));
  assert.deepEqual(reminders.map((r) => r.time), ['07:00', '18:00']);
  assert.ok(reminders.every((r) => r.repeat.freq === 'weekly' && r.repeat.weekdays.join() === '1,3'));
});

test('titles are matched ignoring case and extra spaces, and kept from the first task', () => {
  const { notes } = tasksToNotes([task('  Pay Bill ', at(2026, 12, 1)), task('pay  bill', at(2026, 12, 8))], NOW);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, 'Pay Bill');
  assert.equal(notes[0].reminders.length, 2);
});

test('repeatFor detects daily, monthly and yearly patterns and rejects one-offs', () => {
  assert.equal(repeatFor(['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-04']).freq, 'daily');
  assert.deepEqual(repeatFor(['2026-01-15', '2026-02-15', '2026-03-15', '2026-04-15']), { freq: 'monthly', monthDay: 15 });
  assert.deepEqual(repeatFor(['2024-06-09', '2025-06-09', '2026-06-09', '2027-06-09']), { freq: 'yearly', month: 6, monthDay: 9 });
  assert.equal(repeatFor(['2026-01-02', '2026-03-17', '2026-07-30']), null); // too few
  assert.equal(repeatFor(['2026-02-02', '2026-02-03', '2026-02-04']), null); // three dates in one week
});

test('an all-day task (UTC midnight) keeps its date and has no time', () => {
  const { notes } = tasksToNotes([task('Pay', { start: '2026-12-02T00:00:00.000Z' })], NOW);
  assert.equal(notes[0].reminders[0].date, '2026-12-02');
  assert.equal(notes[0].reminders[0].time, null);
});

test('the same task in two list files becomes one note', () => {
  const a = JSON.stringify({ items: [{ title: 'L1', items: [task('Shared', at(2026, 12, 3))] }] });
  const b = JSON.stringify({ items: [{ title: 'L2', items: [task('Shared', at(2026, 12, 4))] }] });
  const { notes, counts } = notesFromFiles([{ name: 'Takeout/Tasks/a.json', text: a }, { name: 'Takeout/Tasks/b.json', text: b }], NOW);
  assert.equal(notes.length, 1);
  assert.equal(counts.tasks, 1);
  assert.equal(notes[0].reminders.length, 2);
});

test('a null JSON file and null task entries do not break the import', () => {
  assert.deepEqual(notesFromJsonText('Takeout/Tasks/x.json', 'null', NOW).notes, []);
  const json = JSON.stringify({ items: [null, { title: 'L', items: [null, { id: '2', title: 'ok', status: 'needsAction' }] }] });
  assert.equal(notesFromJsonText('Takeout/Tasks/Tasks.json', json, NOW).notes.length, 1);
});

test('notes deleted for good do not block a re-import', async () => {
  const { addImported } = await import('../js/import.js');
  const { emptyData } = await import('../js/model.js');
  const data = emptyData();
  const notes = tasksToNotes([task('Gym', at(2026, 12, 2))], NOW).notes;
  assert.deepEqual(addImported(data, notes), { added: 1, skipped: 0 });
  // Delete for good: a tombstone keeps the importKey, as purge() does.
  for (const n of Object.values(data.notes)) Object.assign(n, { title: '', body: '', reminders: [], deletedAt: new Date().toISOString() });
  const again = tasksToNotes([task('Gym', at(2026, 12, 2))], NOW).notes;
  assert.deepEqual(addImported(data, again), { added: 1, skipped: 0 });
});

test('notes still in the trash block a re-import', async () => {
  const { addImported } = await import('../js/import.js');
  const { emptyData } = await import('../js/model.js');
  const data = emptyData();
  const notes = tasksToNotes([task('Gym', at(2026, 12, 2))], NOW).notes;
  addImported(data, notes);
  for (const n of Object.values(data.notes)) n.trashed = true;
  assert.deepEqual(addImported(data, tasksToNotes([task('Gym', at(2026, 12, 2))], NOW).notes), { added: 0, skipped: 1 });
});
