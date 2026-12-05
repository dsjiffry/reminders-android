// Small UI decisions with no DOM access, so they run in Node tests too.

import { nextFor, nextOccurrence, startOf } from './recurrence.js';

export function clampInt(v, min, max, fallback) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

const EMPTY_TEXT = {
  notes: 'Notes you add will show up here.',
  archive: 'Archived notes live here.',
  trash: 'Nothing in the trash.',
};

// The message shown when a list has nothing in it. `view` is notes, reminders, archive or trash.
export function emptyText(view, query) {
  if (query.trim()) return view === 'reminders' ? 'No matching reminders.' : 'No matching notes.';
  if (view === 'reminders') return 'Add a reminder to any note and it will appear here.';
  return EMPTY_TEXT[view];
}

// Status of a reminder at `now`: upcoming, done, or overdue (one-off that passed).
export function reminderStatus(r, now) {
  const next = nextFor(r, now);
  if (next) return { kind: 'upcoming', at: next };
  const done = !!r.doneThrough && new Date(r.doneThrough) >= startOf(r);
  return { kind: done ? 'done' : 'overdue', at: startOf(r) };
}

// The warning in the reminder picker when what is picked will never alert, else ''.
// An all-day reminder alerts at 09:00, so "today, all day" is in the past after 9 in the morning.
export function pastWarning(r, now) {
  if (!r || nextOccurrence(r, now)) return '';
  if (r.repeat?.freq && r.repeat.freq !== 'none') return 'This repeat has no upcoming date, so it will not alert.';
  if (!r.time) return 'All-day reminders alert at 9:00 AM. That has passed, so this one will not alert.';
  return 'This time has passed, so it will not alert.';
}

// Undo for Archive and "mark done". Each puts back only what that action changed. `stamp` is the
// edit time the action wrote: while the note still has it, the earlier edit time goes back too, so
// the card returns to its old place. Archive does not change the pin, so undo leaves it alone: a pin
// change made after the archive is kept. Both return false when there is nothing to take back.
export function undoArchive(note, was, stamp) {
  if (!note || note.deletedAt) return false;
  note.archived = was.archived;
  if (note.updatedAt === stamp) note.updatedAt = was.updatedAt;
  return true;
}

// `was.marked` is the value "mark done" stored. A reminder changed since then is left alone.
export function undoDone(note, was, stamp) {
  if (!note || note.deletedAt) return false;
  const r = note.reminders.find((x) => x.id === was.reminderId);
  if (!r || r.doneThrough !== was.marked) return false;
  r.doneThrough = was.doneThrough;
  if (note.updatedAt === stamp) note.updatedAt = was.updatedAt;
  return true;
}
