// Import from a Google Takeout export: Google Keep notes and Google Tasks.
// Runs only on this phone. Nothing is sent anywhere.
//
// Accepts the Takeout .zip (reads Keep/*.json and Tasks/*.json from it) or loose JSON files.
// HTML copies of Keep notes are ignored: the JSON copies carry the same content.

import { newNote, bumpVV, uid } from './model.js';
import { localDateString } from './recurrence.js';

// Keep colours that exist in this app. Google's BROWN has no match, so it becomes orange.
const COLOR_MAP = {
  DEFAULT: 'default', RED: 'red', ORANGE: 'orange', YELLOW: 'yellow', GREEN: 'green',
  TEAL: 'teal', BLUE: 'blue', PURPLE: 'purple', PINK: 'pink', BROWN: 'orange',
};

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const multiline = (s) => esc(s).replace(/\r?\n/g, '<br>');
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36) + '-' + s.length; };
const keepKey = (k) => (typeof k.createdTimestampUsec === 'number'
  ? `keep:${k.createdTimestampUsec}`
  : `keep:h:${hash(JSON.stringify([k.title, k.textContent, k.listContent]))}`);
const isoFromUsec = (usec) => (typeof usec === 'number' && usec > 0 ? new Date(usec / 1000).toISOString() : null);

// ---------- zip reading (no library: zip central directory + DecompressionStream) ----------

async function inflateEntry(raw, method) {
  if (method === 0) return new TextDecoder().decode(raw);
  if (method !== 8) throw new Error(`Unsupported zip compression (${method})`);
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}

// Returns { 'path/inside/zip.json': text } for entries that pass `wanted(name)`.
export async function readZipEntries(buffer, wanted) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This is not a zip file.');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out = {};
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('The zip file is damaged.');
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!wanted(name)) continue;
    const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    try {
      out[name] = await inflateEntry(bytes.subarray(start, start + compSize), method);
    } catch {
      // Skip an entry we cannot read (unsupported compression, damaged data).
    }
  }
  return out;
}

// ---------- Google Keep ----------

// One Keep JSON note -> one app note (or null when it has no content).
export function keepToNote(k) {
  const isList = Array.isArray(k.listContent) && k.listContent.length > 0;
  const hasText = !!(k.title || k.textContent || isList);
  if (!hasText) return null;

  let body = isList
    ? k.listContent.map((li) => `<div class="checkline${li.isChecked ? ' checked' : ''}"><span class="box"></span><span class="check-text">${esc(li.text) || '​'}</span></div>`).join('')
    : multiline(k.textContent);
  for (const a of k.annotations || []) {
    if (a.url) body += `<div>${esc(a.title || a.url)}: ${esc(a.url)}</div>`;
  }

  const created = isoFromUsec(k.createdTimestampUsec) || new Date().toISOString();
  const edited = isoFromUsec(k.userEditedTimestampUsec) || created;
  const note = newNote({
    title: k.title || '',
    body,
    color: COLOR_MAP[k.color] || 'default',
    pinned: !!k.isPinned && !k.isTrashed,
    archived: !!k.isArchived && !k.isTrashed,
    trashed: !!k.isTrashed,
    createdAt: created,
    updatedAt: edited,
    importKey: keepKey(k),
  });
  bumpVV(note);
  return note;
}

// ---------- Google Tasks ----------

// One task -> one note. Open tasks with a start time get a one-off reminder,
// completed tasks are archived so the main list stays clean.
export function taskToNote(task) {
  const completed = task.status === 'completed';
  const start = task.scheduled_time?.['0']?.start;
  let reminder = null;
  if (!completed && start) {
    const d = new Date(start);
    const allDayUtc = /T00:00:00(\.0+)?Z$/.test(start); // Google's all-day tasks are stored as UTC midnight
    const date = allDayUtc ? start.slice(0, 10) : localDateString(d);
    const time = allDayUtc ? null : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const [y, m, day] = date.split('-').map(Number);
    reminder = {
      date,
      time,
      repeat: { freq: 'none', interval: 1, weekdays: [1], monthDay: day, month: m },
      doneThrough: null,
    };
  }
  const stamp = new Date().toISOString();
  const note = newNote({
    title: task.title || '',
    body: '',
    archived: completed,
    reminders: reminder ? [{ ...reminder, id: uid() }] : [],
    createdAt: task.created || task.updated || stamp,
    updatedAt: task.updated || task.created || stamp,
    importKey: `task:${task.id || `${task.title}|${task.created}`}`,
  });
  bumpVV(note);
  return note;
}

// Tasks.json: { items: [ { title, items: [ task, ... ] }, ... ] }
export function tasksToNotes(json) {
  const notes = [];
  for (const list of json.items || []) {
    for (const task of list?.items || []) {
      if (task && task.title) notes.push(taskToNote(task));
    }
  }
  return notes;
}

// ---------- deciding what each file is ----------

export function notesFromJsonText(name, text) {
  let json;
  try { json = JSON.parse(text); } catch { return { kind: 'skip', notes: [] }; }
  if (!json || typeof json !== 'object') return { kind: 'skip', notes: [] };
  const isTasks = Array.isArray(json.items) && json.items.some((l) => Array.isArray(l?.items));
  if (isTasks || /\/Tasks\//.test(name)) return { kind: 'tasks', notes: tasksToNotes(json) };
  if (json && typeof json === 'object' && ('textContent' in json || 'listContent' in json || 'createdTimestampUsec' in json || 'title' in json)) {
    const note = keepToNote(json);
    return { kind: 'keep', notes: note ? [note] : [] };
  }
  return { kind: 'skip', notes: [] };
}

// files: [{ name, text }]. Returns notes and counts by kind.
export function notesFromFiles(files) {
  const counts = { keep: 0, tasks: 0, skipped: 0 };
  const notes = [];
  for (const f of files) {
    let r;
    try { r = notesFromJsonText(f.name, f.text); } catch { r = { kind: 'skip', notes: [] }; }
    counts[r.kind === 'skip' ? 'skipped' : r.kind] += r.kind === 'skip' ? 1 : r.notes.length;
    notes.push(...r.notes);
  }
  return { notes, counts };
}

// Which zip entries are worth reading: Keep and Tasks JSON only.
export const takeoutEntryWanted = (name) => name.endsWith('.json') && /(^|\/)(Keep|Tasks)\//.test(name);

// Adds notes to `data`, skipping any already imported (same importKey).
// Returns the number added and the number skipped as duplicates.
export function addImported(data, notes) {
  const seen = new Set(Object.values(data.notes).map((n) => n.importKey).filter(Boolean));
  let added = 0;
  let skipped = 0;
  for (const n of notes) {
    if (seen.has(n.importKey)) { skipped++; continue; }
    seen.add(n.importKey);
    data.notes[n.id] = n;
    added++;
  }
  return { added, skipped };
}
