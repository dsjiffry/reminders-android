// Small UI decisions with no DOM access, so they run in Node tests too.

import { nextFor, nextOccurrence, startOf } from './recurrence.js';
import { compareVV } from './model.js';
import { canAlert, upcomingAlerts } from './alerts.js';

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

// Does `text` match the search `query`? An empty query matches everything. Case ignored, and any run of
// white space (new lines, non-breaking spaces) counts as one space on both sides.
export function matchesQuery(text, query) {
  const q = squash(query);
  return !q || squash(text).includes(q);
}

// Whether a note shows in the list for `view` (notes, archive or trash) and `filter` (all or reminders).
// While a search is on (`searching`), Notes and Archive both look through every note that is not in the trash,
// archived or not. Trashed notes are only listed in the trash.
export function inNoteList({ view, filter, archived, trashed, hasReminder, searching }) {
  if (view === 'trash') return !!trashed;
  if (trashed) return false;
  if (view === 'notes' && filter === 'reminders') return !!hasReminder;
  if (searching) return true;
  if (view === 'archive') return !!archived;
  return !archived;
}

// Status of a reminder at `now`: upcoming, done, or overdue (one-off that passed).
export function reminderStatus(r, now) {
  const next = nextFor(r, now);
  if (next) return { kind: 'upcoming', at: next };
  const start = startOf(r);
  const done = !!r.doneThrough && new Date(r.doneThrough) >= start;
  if (done) return { kind: 'done', at: start };
  // An all-day reminder alerts at 9:00 but belongs to the whole day: it is not overdue until the day is over.
  const sameDay = start.getFullYear() === now.getFullYear() && start.getMonth() === now.getMonth() && start.getDate() === now.getDate();
  if (!r.time && sameDay) return { kind: 'upcoming', at: start };
  return { kind: 'overdue', at: start };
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

// ---------- opening a note from a link or after a sync ----------

// The note a reminders://note/<id> link opens: its id, or null when it is not such a link or the note
// is gone (deleted, trashed, never existed). `notes` is the id -> note map.
export function noteIdFromLink(url, notes) {
  const m = /^reminders:\/\/note\/(.+)$/.exec(url || '');
  if (!m) return null;
  let id;
  try { id = decodeURIComponent(m[1]); } catch { return null; }
  const note = Object.prototype.hasOwnProperty.call(notes, id) ? notes[id] : null;
  return note && !note.deletedAt && !note.trashed ? id : null;
}

// What to do with a note link, given the editor state:
// 'ignore' (nothing to open), 'open' (editor closed), 'keep' (that note is already open: a cold start
// delivers the same link twice) or 'switch' (another note is open: finish with it, then open this one).
export function linkAction(id, editorOpen, editingId) {
  if (!id) return 'ignore';
  if (!editorOpen) return 'open';
  return editingId === id ? 'keep' : 'switch';
}

// A dialog's close event arrives in a later task than close() itself. When the editor was reopened in
// between (a link switched notes), that event belongs to the earlier opening and must be ignored: running
// it would end the editing of the note the editor shows now, and its typing would never be saved.
export const isStaleEditorClose = (editorOpen) => !!editorOpen;

// After a sync the note that was open in the editor keeps the local copy the editor was built from. Only
// while that same note is still the open one (a sync must never put it into another note's place), and
// not when the sync brought a newer version of it (`merged`, the note now stored under that id).
export function keepOpenNote(openNote, editingId, merged) {
  if (!openNote || openNote.id !== editingId) return false;
  if (!merged || merged === openNote) return false;
  return compareVV(openNote.vv, merged.vv) !== 'y';
}

// A sync can store a newer copy of the note the editor shows (another device changed it) at any moment: when it
// started with the editor closed, and the note was opened while it ran, keepOpenNote never applied. The editor
// then holds text its note no longer has, and the next save would write that text over the newer copy and bump
// its history, so the next sync would push it and the other device's edit would be gone without a trace.
// This decides what the editor does right after the merge, once the typing so far has been saved into `opened`
// (so the merge saw it as an edit of this device, and mergeData kept it as a conflict copy if it clashed).
//   opened   the note object the editor was built from and saves into
//   stored   the note stored under that id now (undefined when it is gone)
//   openedFp, storedFp   what each shows to the user (the `fingerprint` of app.js)
//   startFp  what `opened` showed when the editor was built: tells whether this session changed anything
// Returns { action, edited }. action is
//   'none'    the stored note is still the object the editor saves into: nothing to do
//   'adopt'   another object with the same content: keep the editor as it is and save into the stored one
//   'reload'  newer content: show the stored note. What was typed is not lost: `edited` says this session changed
//             the note, and that version is already stored as a conflict copy
//   'close'   the note was deleted or trashed on another device: close the editor without saving over that
export function editorAfterSync({ opened, stored, openedFp, storedFp, startFp }) {
  const edited = openedFp !== startFp;
  if (!opened || stored === opened) return { action: 'none', edited };
  if (!stored || stored.deletedAt || stored.trashed) return { action: 'close', edited };
  return { action: openedFp === storedFp ? 'adopt' : 'reload', edited };
}

// A reminder picker or a delete confirm open over the editor was started from the note as the editor showed it (the picker
// edits "reminder number n" of that note's list). When a sync reloads the note, or closes the editor because the note is
// gone, that is no longer the note, so both are closed and nothing is applied. 'adopt' keeps the content as it was, so
// what is open stays valid.
export const closesPrompts = (action) => action === 'reload' || action === 'close';

// The note a confirm dialog acts on once it is answered, or null. It was opened for note `id` (the one the editor
// showed), and the object that note had then may be gone: a sync can store another copy under the same id while the
// dialog is open, so the note is looked up again, and only acted on when the editor still shows it and it is still alive.
export function noteAfterConfirm(ok, id, editingId, notes) {
  if (!ok || !id || editingId !== id) return null;
  const note = Object.prototype.hasOwnProperty.call(notes, id) ? notes[id] : null;
  return note && !note.deletedAt && !note.trashed ? note : null;
}

// The notes in the trash that a "delete forever" confirm was about, looked up again by id once it is answered: a sync
// can have replaced the objects, restored a note, or deleted it, while the dialog was open.
export function trashedByIds(ids, notes) {
  return ids
    .map((id) => (Object.prototype.hasOwnProperty.call(notes, id) ? notes[id] : null))
    .filter((n) => n && !n.deletedAt && n.trashed);
}

// ---------- closing the editor, syncing, and the stack of open dialogs ----------

// True while an editor session is waiting to be finished: the editor dialog is already closed (Done or Back was
// pressed, or a link closed it) but its 'close' event has not run onEditorClosed yet, so editingId is still set.
export const hasPendingClose = (editorOpen, editingId) => !editorOpen && !!editingId;

// May a due sync start now? Not while the editor is open, and not while one note is being swapped for another
// ('holding'): a sync that starts in that gap can bring a newer copy of the next note after the editor
// was already built from the old local one. The sync then runs when the editor is closed for good.
export const syncMayStart = ({ pending, editorOpen, holding }) => !!pending && !editorOpen && !holding;

// The dialogs that are open, oldest first, so Back closes the newest. A dialog is never in the list twice
// (reopening it moves it to the top), and a 'close' event removes it only if the dialog really is closed:
// the event comes in a later task than close(), and the dialog may have been reopened since.
export function createDialogStack(isOpen = (d) => d.open) {
  const list = [];
  const drop = (d) => { const i = list.indexOf(d); if (i >= 0) list.splice(i, 1); };
  return {
    opened(d) { drop(d); list.push(d); },
    closeEvent(d) { if (!isOpen(d)) drop(d); },
    top() { for (let i = list.length - 1; i >= 0; i--) if (isOpen(list[i])) return list[i]; return undefined; },
    size: () => list.length,
  };
}

// ---------- other ways into a note: notification tap, widget tick, sync notice ----------

// The note a tap on a reminder notification opens. `extra` is what was attached when it was scheduled ({ noteId }).
// Returns { id } to open it, { notice } when it cannot be opened (deleted, in the trash, or never existed), or {} when the
// notification names no note (the test notification): then nothing happens, as before. A notification can outlive its note:
// it stays in the shade after the note is trashed or deleted, here or on another device.
export function noteForNotification(extra, notes) {
  const id = extra && typeof extra.noteId === 'string' ? extra.noteId : '';
  if (!id) return {};
  const note = Object.prototype.hasOwnProperty.call(notes, id) ? notes[id] : null;
  if (!note || note.deletedAt) return { notice: 'That note was deleted.' };
  if (note.trashed) return { notice: 'That note is in the trash.' };
  return { id };
}

// A widget tick changes the body of the notes in `changed` behind the editor's back. If the editor shows (or is still
// finishing with) one of them, it must be refilled from the note: its next save would write its older text over the tick.
export const editorNeedsRefill = (changed, editingId) => !!editingId && changed.has(editingId);

// What the editor says about the user's own changes when another device's version of the note took over
// (reload, or the note was deleted or trashed there). mergeData keeps this device's version as a "(conflict copy)" note,
// but with no reminders: the text, colour, pin and archive state are kept, a change to the reminders is not kept anywhere.
// `text` is true when anything but the reminders was changed in this editing session, `reminders` when they were.
export function keptNotice({ text, reminders }) {
  if (text && reminders) return 'Your changes are kept as a copy, without the reminders.';
  if (text) return 'Your changes are kept as a copy.';
  if (reminders) return 'Your reminder changes were not kept.';
  return '';
}

// ---------- comparing notes ----------

const canon = (v) => (Array.isArray(v) ? v.map(canon)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);

// Reminders as text, to tell whether they changed. notifiedFor is left out (it only records which alert this
// phone already showed, and normalizing a note adds it), and keys are in a fixed order.
export const remindersKey = (reminders) =>
  JSON.stringify((Array.isArray(reminders) ? reminders : []).map((r) => {
    const { notifiedFor, ...rest } = r && typeof r === 'object' ? r : {};
    return canon(rest);
  }));

// What a note shows to the user. U+200B only marks a word break, so a body that differs only by it is not an edit.
export const noteFingerprint = (n) =>
  JSON.stringify([n.title, (n.body || '').replaceAll('\u200b', ''), remindersKey(n.reminders), n.color, n.pinned, n.archived, n.trashed]);

// ---------- search ----------

// Lower-case text with every run of white space (tabs, new lines, non-breaking spaces) as one space,
// and the invisible word-break mark U+200B removed.
const squash = (s) => String(s ?? '').toLowerCase().replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();

// Archived notes show an "Archived" label wherever a search is on, and in every list except the Archive itself.
export const showsArchivedChip = ({ archived, trashed, view, searching }) =>
  !!archived && !trashed && (!!searching || view !== 'archive');

// ---------- bulk archive ----------

// What the Archive button of the selection bar does: 'unarchive' when every selected note is already archived
// (it cannot be empty), else 'archive' (notes that are archived already are left as they are).
export const bulkArchiveMode = (notes) => (notes.length && notes.every((n) => n.archived) ? 'unarchive' : 'archive');

// ---------- Back button ----------

// What the Back button does, top layer first: an open dialog, the + menu, the drawer, a selection,
// a search, a view other than Notes, and last the app itself.
export function backAction({ dialogOpen, menuOpen, drawerOpen, selecting, searching, view, filter }) {
  if (dialogOpen) return 'dialog';
  if (menuOpen) return 'menu';
  if (drawerOpen) return 'drawer';
  if (selecting) return 'selection';
  if (searching) return 'search';
  if (view !== 'notes' || filter !== 'all') return 'view';
  return 'exit';
}

// ---------- reminder picker ----------

// The weekday, day of the month and month that a picked date implies ('YYYY-MM-DD'), or null.
export function repeatFieldsFromDate(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  if (Number.isNaN(d.getTime())) return null;
  return { weekday: d.getDay(), monthDay: d.getDate(), month: d.getMonth() + 1 };
}

// Which repeat fields of a saved reminder were set by hand, so changing the date must not overwrite them.
// A field counts only if the saved frequency uses it (weekdays: weekly, day of month: monthly and yearly,
// month: yearly) and it differs from what the date implies. Others (an imported reminder stores weekdays [1])
// follow the date. `base` is the start date of the reminder.
export function repeatEdits(rep, base) {
  const r = rep || {};
  const freq = r.freq;
  return {
    weekdays: freq === 'weekly' && !!r.weekdays?.length && !(r.weekdays.length === 1 && r.weekdays[0] === base.getDay()),
    monthDay: (freq === 'monthly' || freq === 'yearly') && !!r.monthDay && r.monthDay !== base.getDate(),
    month: freq === 'yearly' && !!r.month && r.month !== base.getMonth() + 1,
  };
}

// The first time a reminder really alerts at or after its start date. With a repeat that does not
// include the start day (weekly on Mon, but the date is a Wednesday) that is a later day.
export function firstOccurrence(r) {
  const start = startOf(r);
  return nextOccurrence(r, new Date(start.getTime() - 1)) || start;
}

// ---------- system alarms ----------

export const MAX_ALARMS = 400; // Android keeps a limited number of pending alarms per app
export const ALARM_HORIZON_DAYS = 365; // nothing is scheduled further ahead than this; a later reschedule picks it up
// The most occurrences of one repeating reminder that are scheduled at once. A daily one needs many, a yearly one few.
export const ALARM_MAX_EACH = { daily: 60, weekly: 30, monthly: 14, yearly: 3 };
const DAY_MS = 86400000;

// The occurrences to schedule as system alarms, sorted by time, never more than `limit`.
// Only upcoming one-off reminders count: each takes one slot, reserved first (the soonest ones if there are
// more than `limit`). The rest is shared by the repeating reminders (at least `minEach` occurrences each when
// there is room, at most ALARM_MAX_EACH for their kind), soonest first. Nothing is planned past the horizon.
export function planAlarms(notes, now, { limit = MAX_ALARMS, minEach = 10, horizonDays = ALARM_HORIZON_DAYS, maxEach = ALARM_MAX_EACH } = {}) {
  const end = new Date(now.getTime() + horizonDays * DAY_MS);
  const byTime = (a, b) => a.at - b.at || (a.reminderId < b.reminderId ? -1 : 1);
  const oneOffs = [];
  const repeating = [];
  for (const n of notes) {
    if (!canAlert(n) || !Array.isArray(n.reminders)) continue;
    for (const r of n.reminders) {
      const first = nextFor(r, now); // null for a one-off that is past or done
      if (!first || first > end) continue;
      if (r.repeat?.freq && r.repeat.freq !== 'none') repeating.push({ note: n, r, first });
      else oneOffs.push({ note: n, reminderId: r.id, at: first });
    }
  }
  oneOffs.sort(byTime);
  const out = oneOffs.slice(0, limit);
  const free = limit - out.length;
  if (repeating.length && free > 0) {
    const share = Math.max(minEach, Math.floor(free / repeating.length));
    const more = [];
    for (const { note, r, first } of repeating) {
      const cap = Math.min(share, maxEach[r.repeat.freq] ?? minEach);
      let at = first;
      for (let i = 0; i < cap && at && at <= end; i++) {
        more.push({ note, reminderId: r.id, at });
        at = nextOccurrence(r, at);
      }
    }
    more.sort(byTime);
    out.push(...more.slice(0, free));
  }
  return out.sort(byTime);
}

// What decides whether the system alarms need to change: the same ids, titles, texts and exact flag mean
// the alarms already set are right. `list` is the notifications as given to the plugin.
export const alarmPlanKey = (list, exact) =>
  JSON.stringify([!!exact, list.map((n) => [n.id, n.title, n.body])]);
