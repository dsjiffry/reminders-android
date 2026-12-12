// Small UI decisions with no DOM access, so they run in Node tests too.

import { nextFor, nextOccurrence, startOf } from './recurrence.js';
import { compareVV } from './model.js';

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
