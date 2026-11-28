// Data model, local persistence and merge logic.
// Pure functions only (no DOM), so the merge can be tested in Node.

export const STORAGE_KEY = 'reminders.v1';

export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

export function emptyData() {
  return { version: 1, notes: {} };
}

// Notes saved before a note could hold several reminders had one 'reminder' object.
// Turn it into the 'reminders' list. Alert state (notifiedFor) is per device and per reminder.
export function upgradeNote(n) {
  if (!n || typeof n !== 'object') return n;
  if (!Array.isArray(n.reminders)) {
    n.reminders = n.reminder ? [{ ...n.reminder, id: n.reminder.id || uid() }] : [];
  }
  n.reminders = n.reminders.filter(Boolean).map((r) => (r.id ? r : { ...r, id: uid() }));
  delete n.reminder;
  delete n.notifiedFor;
  return n;
}

export function loadLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    // Reject data of the wrong shape rather than crash on it later.
    if (!parsed || typeof parsed !== 'object' || !parsed.notes || typeof parsed.notes !== 'object') return emptyData();
    for (const n of Object.values(parsed.notes)) upgradeNote(n);
    return parsed;
  } catch {
    return emptyData();
  }
}

export function saveLocal(data) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

export function newNote(partial = {}) {
  const now = new Date().toISOString();
  return {
    id: uid(),
    title: '',
    body: '',              // sanitised HTML
    color: 'default',
    pinned: false,
    archived: false,
    trashed: false,
    reminders: [],         // see recurrence.js for the shape; a note can have several
    createdAt: now,
    updatedAt: now,
    deletedAt: null,       // tombstone: note is permanently deleted, kept so the deletion syncs
    ...partial,
  };
}

// ---------- edit history per note (no device clocks involved) ----------
// Each note keeps a counter per device: vv = { deviceId: edits made on that device }.
// Comparing two histories shows whether one edit came after the other, or whether
// two devices changed the same note without seeing each other's change.

const DEVICE_KEY = 'reminders.device';
let memoryDeviceId = null;

// A random id for this install, stored in local storage.
export function deviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = uid();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    memoryDeviceId ||= uid();
    return memoryDeviceId;
  }
}

// Record one local edit of a note.
export function bumpVV(n) {
  const id = deviceId();
  n.vv = { ...(n.vv || {}), [id]: (n.vv?.[id] || 0) + 1 };
}

// 'x' or 'y' when one history contains the other, 'same', or 'concurrent'.
export function compareVV(a = {}, b = {}) {
  let aAhead = false;
  let bAhead = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k] || 0;
    const y = b[k] || 0;
    if (x > y) aAhead = true;
    if (y > x) bAhead = true;
  }
  if (aAhead && bAhead) return 'concurrent';
  if (aAhead) return 'x';
  if (bAhead) return 'y';
  return 'same';
}

function maxVV(a = {}, b = {}) {
  const out = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    out[k] = Math.max(a[k] || 0, b[k] || 0);
  }
  return out;
}

const hasVV = (n) => !!n.vv && Object.keys(n.vv).length > 0;

// The parts of a note the user sees. Two notes with the same content are not a conflict.
function contentOf(n) {
  return JSON.stringify([n.title, n.body, n.color, n.pinned, n.archived, n.trashed, n.reminders, !!n.deletedAt]);
}

const newerUpdate = (x, y) => (Date.parse(y.updatedAt) > Date.parse(x.updatedAt) ? y : x);

// Merge two data sets. a = this device, b = the other copy (from the repo).
// - One history contains the other: the later edit is kept.
// - Both changed the note without seeing each other's change (a conflict): the
//   repo copy (b) stays as the note, and this device's different version is kept
//   as a new "conflict copy" note, so no edit is lost. A deletion on one side
//   and an edit on the other counts as a conflict too.
// - Notes from before histories existed: the newer updatedAt wins, as before.
// Deletions (deletedAt) travel like any other edit.
export function mergeData(a, b) {
  const out = emptyData();
  const ids = new Set([...Object.keys(a.notes || {}), ...Object.keys(b.notes || {})]);
  for (const id of ids) {
    const x = a.notes?.[id];
    const y = b.notes?.[id];
    if (x) upgradeNote(x);
    if (y) upgradeNote(y);
    if (!x) { out.notes[id] = y; continue; }
    if (!y) { out.notes[id] = x; continue; }
    if (!hasVV(x) || !hasVV(y)) { out.notes[id] = newerUpdate(x, y); continue; }

    const rel = compareVV(x.vv, y.vv);
    if (rel === 'x') { out.notes[id] = x; continue; }
    if (rel === 'y' || rel === 'same') { out.notes[id] = rel === 'same' ? newerUpdate(x, y) : y; continue; }

    // Concurrent edits.
    out.notes[id] = { ...y, vv: maxVV(x.vv, y.vv) };
    if (!x.deletedAt && contentOf(x) !== contentOf(y)) {
      const copyId = uid();
      out.notes[copyId] = {
        ...x,
        id: copyId,
        title: x.title ? `${x.title} (conflict copy)` : 'Conflict copy',
        reminders: [],                // the reminders stay on the original note only
        vv: { [deviceId()]: 1 },
        deletedAt: null,
      };
    }
  }
  return out;
}
