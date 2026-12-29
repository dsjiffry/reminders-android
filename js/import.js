// Import from a Google Takeout export: Google Keep notes and Google Tasks.
// Runs only on this phone. Nothing is sent anywhere.
//
// Accepts the Takeout .zip (reads Keep/*.json and Tasks/*.json from it) or loose JSON files.
// HTML copies of Keep notes are ignored: the JSON copies carry the same content.

import { newNote, bumpVV, uid, normalizeNote } from './model.js';
import { localDateString, nextOccurrence } from './recurrence.js';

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
// Google Tasks has no repeat setting. A task that appears again and again with the
// same title (for example every Saturday and Sunday) becomes ONE note. Its dates are
// turned back into a repeating reminder where the pattern is clear, and a list of
// one-off reminders where it is not. Tasks whose reminders have all passed are not imported.

const pad = (n) => String(n).padStart(2, '0');
const DAY_MS = 86400000;

// Comparison key for titles: "S", " s " and "S" in a different case are the same task.
const titleKey = (t) => String(t.title || '').trim().replace(/\s+/g, ' ').toLowerCase();

// A task's start as { date: 'YYYY-MM-DD', time: 'HH:mm' | null }, or null when it has none.
function occurrenceOf(task) {
  const start = task.scheduled_time?.['0']?.start;
  if (!start) return null;
  const d = new Date(start);
  if (Number.isNaN(d.getTime())) return null;
  // Google's all-day tasks are stored as UTC midnight: keep the date, no time.
  if (/T00:00:00(\.0+)?Z$/.test(start)) return { date: start.slice(0, 10), time: null };
  return { date: localDateString(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

// 'YYYY-MM-DD' -> calendar parts. Day arithmetic uses UTC so daylight saving never shifts a date.
function parseYmd(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const utcDay = Date.UTC(y, m - 1, d) / DAY_MS;
  return { y, m, d, day: utcDay, wd: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

// Finds a repeat that explains the dates, or null. `dates` is sorted and unique.
// Four or more dates are needed, so a few one-off tasks never turn into a repeat.
export function repeatFor(dates) {
  const n = dates.length;
  if (n < 4) return null;
  const parts = dates.map(parseYmd);
  const first = parts[0];
  const last = parts[n - 1];

  // Every day in a row.
  if (last.day - first.day + 1 === n) return { freq: 'daily' };

  // Same month and day in different years, e.g. a yearly reminder.
  const years = new Set(parts.map((p) => p.y));
  if (years.size === n && parts.every((p) => p.m === first.m && p.d === first.d)) {
    return { freq: 'yearly', month: first.m, monthDay: first.d };
  }

  // Same day of the month, once per month, with most months covered.
  const months = new Set(parts.map((p) => p.y * 12 + p.m));
  const spanMonths = (last.y * 12 + last.m) - (first.y * 12 + first.m) + 1;
  if (months.size === n && parts.every((p) => p.d === first.d) && n / spanMonths >= 0.6) {
    return { freq: 'monthly', monthDay: first.d };
  }

  // Some weekdays every week, e.g. Saturday and Sunday. Over at least three weeks,
  // about half of the expected days must be present (finished tasks may be missing).
  const weekdays = [...new Set(parts.map((p) => p.wd))].sort((a, b) => a - b);
  const mondayOf = (p) => p.day - ((p.wd + 6) % 7);
  const weeks = Math.round((mondayOf(last) - mondayOf(first)) / 7) + 1;
  if (weeks >= 3 && n / (weeks * weekdays.length) >= 0.5) return { freq: 'weekly', weekdays };

  return null;
}

// Reminders for the dates of one time of day. `today` is 'YYYY-MM-DD' on this phone.
function remindersFor(dates, time, today) {
  const repeat = repeatFor(dates);
  if (!repeat) {
    return dates.map((date) => ({ date, time, repeat: { freq: 'none', interval: 1, weekdays: [1] }, doneThrough: null }));
  }
  // A repeat never ends on its own, so it only comes in while its last recorded date is not yet past.
  if (dates[dates.length - 1] < today) return [];
  const p = parseYmd(dates[0]);
  return [{
    date: dates[0],
    time,
    repeat: {
      freq: repeat.freq,
      interval: 1,
      weekdays: repeat.weekdays || [p.wd],
      monthDay: repeat.monthDay || p.d,
      month: repeat.month || p.m,
    },
    doneThrough: null,
  }];
}

// One group of tasks with the same title -> one note, or null when nothing is left to remind of.
function groupToNote(tasks, now) {
  const occ = tasks.map(occurrenceOf).filter(Boolean);
  const byTime = new Map(); // time ('' for all day) -> dates
  for (const o of occ) {
    const k = o.time ?? '';
    if (!byTime.has(k)) byTime.set(k, new Set());
    byTime.get(k).add(o.date);
  }
  // A task that is already completed never alerts, so a group that is all completed gets no reminders.
  const allDone = tasks.every((t) => t.status === 'completed');
  const today = localDateString(now);
  let reminders = [];
  if (!allDone) {
    for (const [k, dates] of byTime) reminders.push(...remindersFor([...dates].sort(), k || null, today));
  }
  // Keep only one-off reminders that still have an upcoming alert.
  reminders = reminders.filter((r) => r.repeat.freq !== 'none' || nextOccurrence(r, now));

  // Every task is dated and none is still upcoming: all expired or done, so nothing to import.
  if (occ.length === tasks.length && !reminders.length) return null;

  const stamps = tasks.flatMap((t) => [t.created, t.updated]).filter(Boolean).sort();
  const created = stamps[0] || now.toISOString();
  const updated = stamps[stamps.length - 1] || created;
  const note = newNote({
    title: String(tasks[0].title).trim(),
    body: '',
    archived: tasks.every((t) => t.status === 'completed'),
    reminders: reminders.map((r) => ({ ...r, id: uid() })),
    createdAt: created,
    updatedAt: updated,
    importKey: `tasks:${titleKey(tasks[0])}`,
  });
  bumpVV(note);
  return note;
}

// Tasks from every list in one or more Tasks.json files -> one note per distinct title.
// Returns { notes, expired } where expired counts titles left out because they have passed.
export function tasksToNotes(tasks, now = new Date()) {
  const groups = new Map();
  for (const task of tasks) {
    if (!task || !task.title) continue;
    const k = titleKey(task);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(task);
  }
  const notes = [];
  let expired = 0;
  for (const group of groups.values()) {
    const note = groupToNote(group, now);
    if (note) notes.push(note); else expired++;
  }
  return { notes, expired };
}

// Tasks.json: { items: [ { title, items: [ task, ... ] }, ... ] }
export function tasksFromJson(json) {
  const out = [];
  for (const list of json?.items || []) {
    for (const task of list?.items || []) if (task) out.push(task);
  }
  return out;
}

// ---------- deciding what each file is ----------

// Returns { kind: 'keep' | 'tasks' | 'skip', notes, tasks }.
// Tasks are returned raw so that files can be grouped together (see notesFromFiles).
export function readJsonFile(name, text) {
  const skip = { kind: 'skip', notes: [], tasks: [] };
  let json;
  try { json = JSON.parse(text); } catch { return skip; }
  if (!json || typeof json !== 'object') return skip;
  const isTasks = Array.isArray(json.items) && json.items.some((l) => Array.isArray(l?.items));
  if (isTasks || /\/Tasks\//.test(name)) return { kind: 'tasks', notes: [], tasks: tasksFromJson(json) };
  if ('textContent' in json || 'listContent' in json || 'createdTimestampUsec' in json || 'title' in json) {
    const note = keepToNote(json);
    return { kind: 'keep', notes: note ? [note] : [], tasks: [] };
  }
  return skip;
}

// Single-file convenience: notes from one JSON file.
export function notesFromJsonText(name, text, now = new Date()) {
  const r = readJsonFile(name, text);
  if (r.kind !== 'tasks') return r;
  const { notes, expired } = tasksToNotes(r.tasks, now);
  return { kind: 'tasks', notes, expired };
}

// files: [{ name, text }]. Returns notes, counts by kind, and how many expired task titles were skipped.
export function notesFromFiles(files, now = new Date()) {
  const counts = { keep: 0, tasks: 0, skipped: 0, expired: 0 };
  const notes = [];
  const tasks = [];
  for (const f of files) {
    let r;
    try { r = readJsonFile(f.name, f.text); } catch { r = { kind: 'skip', notes: [], tasks: [] }; }
    if (r.kind === 'skip') { counts.skipped++; continue; }
    if (r.kind === 'keep') { counts.keep += r.notes.length; notes.push(...r.notes); }
    tasks.push(...r.tasks);
  }
  // Tasks are grouped across all files, so the same task in two lists still becomes one note.
  const taskResult = tasksToNotes(tasks, now);
  counts.tasks = taskResult.notes.length;
  counts.expired = taskResult.expired;
  notes.push(...taskResult.notes);
  return { notes, counts };
}

// Which zip entries are worth reading: Keep and Tasks JSON only.
export const takeoutEntryWanted = (name) => name.endsWith('.json') && /(^|\/)(Keep|Tasks)\//.test(name);

// Adds notes to `data`, skipping any already imported (same importKey).
// Returns the number added and the number skipped as duplicates.
export function addImported(data, notes) {
  // Notes deleted for good (tombstones) do not count: importing again brings them back.
  // Notes still in the trash do count, so emptying the trash later is not undone by a re-import.
  const seen = new Set(Object.values(data.notes).filter((n) => !n.deletedAt).map((n) => n.importKey).filter(Boolean));
  let added = 0;
  let skipped = 0;
  for (const raw of notes) {
    const n = normalizeNote(raw, raw?.id); // wrong types are fixed, and anything that is not a note is left out
    if (!n) continue;
    if (seen.has(n.importKey)) { skipped++; continue; }
    seen.add(n.importKey);
    data.notes[n.id] = n;
    added++;
  }
  return { added, skipped };
}
