// Which notes may alert, and when. No DOM access, so it runs in Node tests too.
// Used for both the system notifications (scheduled ahead) and the in-app check.

import { nextFor, nextOccurrence } from './recurrence.js';

// Trashed and deleted notes never alert. Restoring a note makes its reminders alert again.
export function canAlert(n) {
  return !!n && !n.deletedAt && !n.trashed;
}

// The next `ahead` occurrences of every reminder on notes that may alert, after `now`.
export function upcomingAlerts(notes, now, ahead) {
  const out = [];
  for (const n of notes) {
    if (!canAlert(n) || !Array.isArray(n.reminders)) continue;
    for (const r of n.reminders) {
      let at = nextFor(r, now);
      for (let i = 0; i < ahead && at; i++) {
        out.push({ note: n, reminderId: r.id, at });
        at = nextOccurrence(r, at);
      }
    }
  }
  return out;
}
