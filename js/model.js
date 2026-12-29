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

// ---------- cleaning data that came from outside ----------
// Notes arrive from local storage, the sync file and imports. Anything in them can be the wrong type, and a
// wrong type must not be able to throw later (a title that is an object, a missing updatedAt, a reminder with
// no date). normalizeNote forces the types and drops what cannot be fixed.

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// Keys that would reach Object.prototype if used as a name in a plain object.
export const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EPOCH = '1970-01-01T00:00:00.000Z';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const FREQS = new Set(['none', 'daily', 'weekly', 'monthly', 'yearly']);

const text = (v) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');

// A time as text: a non-empty string stays as it is, a number is milliseconds (made an ISO string), else `fallback`.
function isoOr(v, fallback) {
  if (typeof v === 'string' && v) return v;
  if (typeof v === 'number' && Number.isFinite(v)) {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return fallback;
}

function normalizeReminder(r) {
  if (!isObj(r) || typeof r.date !== 'string' || !DATE_RE.test(r.date)) return null;
  const [y, m, d] = r.date.split('-').map(Number);
  const real = new Date(y, m - 1, d);
  if (real.getFullYear() !== y || real.getMonth() !== m - 1 || real.getDate() !== d) return null;
  const rep = isObj(r.repeat) ? r.repeat : {};
  const freq = FREQS.has(rep.freq) ? rep.freq : 'none';
  r.time = typeof r.time === 'string' && TIME_RE.test(r.time) ? r.time : null;
  r.repeat = {
    ...rep,
    freq,
    interval: Math.min(99, Math.max(1, Math.trunc(Number(rep.interval)) || 1)),
    weekdays: Array.isArray(rep.weekdays) ? rep.weekdays.filter((w) => Number.isInteger(w) && w >= 0 && w <= 6) : [],
  };
  if (r.repeat.monthDay != null) r.repeat.monthDay = Math.min(31, Math.max(1, Math.trunc(Number(r.repeat.monthDay)) || 1));
  if (r.repeat.month != null) r.repeat.month = Math.min(12, Math.max(1, Math.trunc(Number(r.repeat.month)) || 1));
  r.doneThrough = isoOr(r.doneThrough, null);
  if (typeof r.notifiedFor !== 'string') r.notifiedFor = null;
  return r;
}

// Forces the types the app relies on, in place. `key` is the id the note is stored under. Returns the note,
// or null when it is not a note at all (then it must be left out).
export function normalizeNote(n, key) {
  if (!isObj(n)) return null;
  const id = typeof key === 'string' ? key : n.id;
  if (typeof id !== 'string' || !id || UNSAFE_KEYS.has(id)) return null;
  n.id = id;
  n.title = text(n.title);
  n.body = text(n.body);
  n.color = typeof n.color === 'string' && n.color ? n.color : 'default';
  for (const k of ['pinned', 'archived', 'trashed']) n[k] = n[k] === true;
  n.createdAt = isoOr(n.createdAt, isoOr(n.updatedAt, EPOCH));
  n.updatedAt = isoOr(n.updatedAt, n.createdAt);
  n.deletedAt = n.deletedAt ? isoOr(n.deletedAt, n.updatedAt) : null;
  upgradeNote(n);
  n.reminders = n.reminders.map(normalizeReminder).filter(Boolean);
  if (n.vv !== undefined) {
    const vv = {};
    if (isObj(n.vv)) {
      for (const [k, v] of Object.entries(n.vv)) {
        if (!UNSAFE_KEYS.has(k) && Number.isFinite(v) && v >= 0) vv[k] = v;
      }
    }
    n.vv = vv;
  }
  return n;
}

// A notes map with every note normalized and every unusable entry (or unsafe key) left out.
// The result has no prototype, so no key can reach Object.prototype.
export function normalizeNotes(notes) {
  const out = Object.create(null);
  if (!isObj(notes)) return out;
  for (const [key, n] of Object.entries(notes)) {
    if (UNSAFE_KEYS.has(key)) continue;
    const ok = normalizeNote(n, key);
    if (ok) out[key] = ok;
  }
  return out;
}

export function loadLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    // Reject data of the wrong shape rather than crash on it later.
    if (!parsed || typeof parsed !== 'object' || !parsed.notes || typeof parsed.notes !== 'object') return emptyData();
    parsed.notes = { ...normalizeNotes(parsed.notes) };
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
// notifiedFor is not part of it: it only records which alert this phone already showed.
function contentOf(n) {
  const reminders = (n.reminders || []).map((r) => ({ ...r, notifiedFor: null }));
  return JSON.stringify([n.title, n.body, n.color, n.pinned, n.archived, n.trashed, reminders, !!n.deletedAt]);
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
  const an = isObj(a?.notes) ? a.notes : {};
  const bn = isObj(b?.notes) ? b.notes : {};
  const ids = new Set([...Object.keys(an), ...Object.keys(bn)]);
  for (const id of ids) {
    if (UNSAFE_KEYS.has(id)) continue; // "__proto__" and the like are never note ids
    // Own properties only: "constructor" is not a note just because every object has one.
    const x = hasOwn(an, id) ? normalizeNote(an[id], id) : null;
    const y = hasOwn(bn, id) ? normalizeNote(bn[id], id) : null;
    if (!x && !y) continue;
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
