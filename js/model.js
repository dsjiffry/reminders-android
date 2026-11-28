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

export function loadLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    // Reject data of the wrong shape rather than crash on it later.
    if (!parsed || typeof parsed !== 'object' || !parsed.notes || typeof parsed.notes !== 'object') return emptyData();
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
    reminder: null,        // see recurrence.js for the shape
    notifiedFor: null,     // ISO time of the last occurrence we alerted on (this device only)
    createdAt: now,
    updatedAt: now,
    deletedAt: null,       // tombstone: note is permanently deleted, kept so the deletion syncs
    ...partial,
  };
}

// Merge two data sets. Each note is taken from whichever side was updated
// last (last-writer-wins). Tombstones (deletedAt) win the same way, so
// deletions propagate between devices.
export function mergeData(a, b) {
  const out = emptyData();
  const ids = new Set([...Object.keys(a.notes || {}), ...Object.keys(b.notes || {})]);
  for (const id of ids) {
    const x = a.notes?.[id];
    const y = b.notes?.[id];
    if (!x) out.notes[id] = y;
    else if (!y) out.notes[id] = x;
    else out.notes[id] = Date.parse(y.updatedAt) > Date.parse(x.updatedAt) ? y : x;
  }
  return out;
}
