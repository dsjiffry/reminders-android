import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAlert, upcomingAlerts } from '../js/alerts.js';

const NOW = new Date(2026, 10, 28, 12, 0);
const note = (id, extra = {}) => ({
  id, title: id, body: '', trashed: false, deletedAt: null,
  reminders: [{ id: `${id}-r`, date: '2026-12-01', time: '09:00', repeat: { freq: 'daily', interval: 1, weekdays: [2] }, doneThrough: null }],
  ...extra,
});

test('an active note with a repeating reminder gets the next occurrences', () => {
  const alerts = upcomingAlerts([note('a')], NOW, 3);
  assert.equal(alerts.length, 3);
  assert.ok(alerts.every((x) => x.note.id === 'a' && x.reminderId === 'a-r'));
});

test('trashed notes produce no alerts', () => {
  assert.equal(upcomingAlerts([note('a', { trashed: true })], NOW, 10).length, 0);
  assert.equal(canAlert(note('a', { trashed: true })), false);
});

test('deleted (tombstoned) notes produce no alerts', () => {
  assert.equal(upcomingAlerts([note('a', { deletedAt: '2026-11-01T00:00:00.000Z' })], NOW, 10).length, 0);
});

test('restoring a trashed note brings its alerts back', () => {
  const trashed = note('a', { trashed: true });
  assert.equal(upcomingAlerts([trashed], NOW, 2).length, 0);
  trashed.trashed = false;
  assert.equal(upcomingAlerts([trashed], NOW, 2).length, 2);
});

test('only the active notes alert when trashed and active notes are mixed', () => {
  const alerts = upcomingAlerts([note('a', { trashed: true }), note('b')], NOW, 1);
  assert.deepEqual(alerts.map((x) => x.note.id), ['b']);
});
