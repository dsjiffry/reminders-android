import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextOccurrence, nextFor, describeRepeat } from '../js/recurrence.js';

const at = (y, m, d, h = 9, min = 0) => new Date(y, m - 1, d, h, min);
const rem = (date, time, repeat = { freq: 'none' }, extra = {}) => ({ date, time, repeat, doneThrough: null, ...extra });
const ms = (d) => d.getTime();

test('one-off reminder fires only in the future', () => {
  const r = rem('2026-12-01', '09:00');
  assert.equal(ms(nextOccurrence(r, at(2026, 11, 30))), ms(at(2026, 12, 1)));
  assert.equal(nextOccurrence(r, at(2026, 12, 1, 10)), null);
});

test('daily every 2 days keeps the original phase', () => {
  const r = rem('2026-01-01', '09:00', { freq: 'daily', interval: 2 });
  assert.equal(ms(nextOccurrence(r, at(2026, 1, 2, 10))), ms(at(2026, 1, 3)));
  assert.equal(ms(nextOccurrence(r, at(2026, 1, 3, 10))), ms(at(2026, 1, 5)));
});

test('weekly on Monday and Wednesday', () => {
  // 2026-11-02 is a Monday.
  const r = rem('2026-11-02', '09:00', { freq: 'weekly', interval: 1, weekdays: [1, 3] });
  assert.equal(ms(nextOccurrence(r, at(2026, 11, 2, 10))), ms(at(2026, 11, 4)));
  assert.equal(ms(nextOccurrence(r, at(2026, 11, 4, 10))), ms(at(2026, 11, 9)));
});

test('every 2 weeks on Monday', () => {
  const r = rem('2026-11-02', '09:00', { freq: 'weekly', interval: 2, weekdays: [1] });
  assert.equal(ms(nextOccurrence(r, at(2026, 11, 3))), ms(at(2026, 11, 16)));
});

test('monthly on the 31st skips short months', () => {
  const r = rem('2026-01-31', '09:00', { freq: 'monthly', interval: 1, monthDay: 31 });
  assert.equal(ms(nextOccurrence(r, at(2026, 2, 1))), ms(at(2026, 3, 31)));
  assert.equal(ms(nextOccurrence(r, at(2026, 3, 31, 10))), ms(at(2026, 5, 31)));
});

test('every 2 months', () => {
  const r = rem('2026-01-10', '09:00', { freq: 'monthly', interval: 2, monthDay: 10 });
  assert.equal(ms(nextOccurrence(r, at(2026, 1, 11))), ms(at(2026, 3, 10)));
});

test('yearly on a given date', () => {
  const r = rem('2026-03-15', '09:00', { freq: 'yearly', interval: 1, month: 3, monthDay: 15 });
  assert.equal(ms(nextOccurrence(r, at(2026, 3, 16))), ms(at(2027, 3, 15)));
});

test('done occurrences are skipped by nextFor', () => {
  const r = rem('2026-01-01', '09:00', { freq: 'daily', interval: 1 }, { doneThrough: at(2026, 1, 2).toISOString() });
  assert.equal(ms(nextFor(r, at(2026, 1, 2, 8))), ms(at(2026, 1, 3)));
});

test('a done one-off reminder has no next occurrence', () => {
  const r = rem('2026-12-01', '09:00', { freq: 'none' }, { doneThrough: at(2026, 12, 1).toISOString() });
  assert.equal(nextFor(r, at(2026, 11, 30)), null);
});

test('all-day reminder fires at 09:00', () => {
  const r = rem('2026-12-01', null);
  assert.equal(ms(nextOccurrence(r, at(2026, 11, 30))), ms(at(2026, 12, 1, 9)));
});

test('describeRepeat reads naturally', () => {
  assert.equal(describeRepeat(rem('2026-11-02', '09:00', { freq: 'weekly', interval: 2, weekdays: [3, 1] })), 'Every 2 weeks on Mon, Wed');
  assert.equal(describeRepeat(rem('2026-11-02', '09:00')), 'Does not repeat');
});
