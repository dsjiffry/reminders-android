// Small UI decisions with no DOM access, so they run in Node tests too.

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
