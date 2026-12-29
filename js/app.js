// UI wiring: views, note cards, editor, reminders, settings and sync status.

import { loadLocal, saveLocal, newNote, mergeData, bumpVV, uid } from './model.js';
import { nextFor, startOf, describeRepeat, localDateString, WEEKDAY_NAMES, MONTH_NAMES } from './recurrence.js';
import {
  sanitizeHtml, plainPreview, previewLines, bindEditor, toggleChecklist, repairChecklines,
  breakWordAtCaret, focusBodyEnd, toggleBodyLine, syncCheckAria,
} from './editor.js';
import {
  clampInt, emptyText, inNoteList, matchesQuery, reminderStatus, pastWarning, undoArchive, undoDone,
  noteIdFromLink, linkAction, isStaleEditorClose, keepOpenNote, editorAfterSync,
  hasPendingClose, syncMayStart, createDialogStack, closesPrompts, noteAfterConfirm, trashedByIds,
  noteForNotification, editorNeedsRefill, keptNotice, noteFingerprint, remindersKey,
  showsArchivedChip, bulkArchiveMode, backAction, repeatFieldsFromDate, repeatEdits, firstOccurrence, planAlarms, alarmPlanKey,
} from './ui-logic.js';
import { pushWidgetSnapshot, takePendingToggles } from './widget.js';
import { icon, hydrateIcons } from './icons.js';
import {
  canUpdate, checkForUpdate, checkIsDue, currentVersion, downloadUpdate, installUpdate,
} from './update.js';
import {
  syncNow, loadSyncConfig, saveSyncConfig, restoreSyncConfigIfMissing, PROVIDER_LABELS,
  storeSyncPassword, loadSyncPassword, clearSyncPassword,
  loadSyncTokenAtStartup, saveSettingsWithToken, forgetToken, withToken, tokenOf, syncBlockedText, TOKEN_NOT_SAVED_TEXT,
} from './sync.js';
import { readZipEntries, takeoutEntryWanted, notesFromFiles, addImported } from './import.js';
import { canAlert } from './alerts.js';

const $ = (sel) => document.querySelector(sel);
const COLORS = ['default', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];
const VIEW_TITLES = { notes: 'Notes', reminders: 'Reminders', archive: 'Archive', trash: 'Trash' };
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Monday first
const DAY_MS = 86400000;
const UNDO_MS = 7000; // how long the Undo message stays

let data = loadLocal();
let view = 'notes';
let filter = 'all';                    // 'all' or 'reminders' (notes that have a reminder)
let query = '';
let editingId = null;
let editingIsNew = false;
let lastFingerprint = '';
let editorNote = null;                 // the note object the editor was built from and saves into
let editorStart = null;                // what that note looked like when the editor was built: see startOfEditing
let syncPassword = '';                 // in memory; the Keystore keeps the saved copy
let syncConfig = loadSyncConfig();     // the GitHub token is added in init() from the Keystore and is never saved with the rest
// How the token is held. plainRemains: an old plain-text copy could not be moved into the Keystore yet, so it must
// not be deleted until it is. unreadable: the Keystore read failed, so nothing is known about the saved token; sync
// stays off and the read is tried again when the app is opened.
let tokenState = { plainRemains: false, unreadable: false };
let selectedWeekdays = new Set([1]);
let closeFabMenu = () => {}; // set in wire(): hides the + menu (the Back button uses it)
const MAX_PENDING_ALARMS = 400; // Android limits how many alarms an app may keep pending
const DRAWER_EDGE = 40; // px from the left edge where a swipe opens the drawer (cards ignore swipes that start here)
let syncPending = false;               // a save happened and a sync is due
let syncRunning = false;
let commitTimer = null;
let syncHolds = 0;                     // above 0 while one note is swapped for another: no sync starts in between

// ---------- small helpers ----------

const now = () => new Date();
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const activeNotes = () => Object.values(data.notes).filter((n) => !n.deletedAt);
const touch = (n) => { n.updatedAt = new Date().toISOString(); bumpVV(n); };
const remindersOf = (n) => (Array.isArray(n?.reminders) ? n.reminders : []);
const byRecent = (a, b) => b.updatedAt.localeCompare(a.updatedAt);
// U+200B only marks a word break (breakWordAtCaret), so a body that differs only by it is not an edit.
const fingerprint = noteFingerprint;
const cur = () => (editingId ? data.notes[editingId] : null);
// What a note looked like when the editor was built, all of it (editorAfterSync), and in two parts (keptNotice), so that
// afterwards "what did this session change" can be answered: the text and settings, and the reminders.
const startOfEditing = (n) => ({ all: fingerprint(n), text: fingerprint({ ...n, reminders: [] }), reminders: remindersKey(n.reminders) });
const editedSince = (n) => ({ text: fingerprint({ ...n, reminders: [] }) !== editorStart.text, reminders: remindersKey(n.reminders) !== editorStart.reminders });

// Track open dialogs in the order they were opened, so Back closes the one on top.
// A dialog is listed once however often it is reopened, and its close listener is added once and stays: a close
// event that arrives after the dialog was reopened (the editor switching notes) must not drop it from the list.
const openDialogs = createDialogStack();
const watchedDialogs = new WeakSet();
const nativeShowModal = HTMLDialogElement.prototype.showModal;
HTMLDialogElement.prototype.showModal = function showModalTracked() {
  nativeShowModal.call(this);
  openDialogs.opened(this);
  if (watchedDialogs.has(this)) return;
  watchedDialogs.add(this);
  this.addEventListener('close', () => openDialogs.closeEvent(this));
};
const ZWSP = '​';
const isBlank = (n) => !n.title.trim() && !plainPreview(n.body).replace(/[☐☑•\s]/g, '') && !remindersOf(n).length;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function chip(text, cls = 'chip') {
  return el('span', cls, text);
}

function button(label, onClick, cls = 'btn') {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
  return b;
}

function save() {
  saveLocal(data);
  scheduleAutoSync();
  flushAutoSync();
  scheduleNativeReminders();
  scheduleWidgetPush();
}

let widgetTimer = null;

// ---------- selection (long-press a note, then act on several) ----------
const selected = new Set();
let pressTimer = null;
let pressFired = false;   // a long press just selected a card; swallow the click that follows

function toggleSelect(id) {
  if (selected.has(id)) selected.delete(id); else selected.add(id);
  renderAll();
}

function clearSelection() {
  if (!selected.size) return;
  selected.clear();
  renderAll();
}

function selectedNotes() {
  return [...selected].map((id) => data.notes[id]).filter((n) => n && !n.deletedAt);
}

function applyToSelected(change) {
  for (const n of selectedNotes()) { change(n); touch(n); }
  selected.clear();
  save();
  renderAll();
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// Delete the selected notes: to the trash from a normal view, forever from the trash (after a confirm).
async function deleteSelected() {
  const notes = selectedNotes();
  if (!notes.length) return;
  if (view === 'trash') {
    const ok = await askConfirm('Delete forever?', `${plural(notes.length, 'note')} removed from this device and from synced copies. This cannot be undone.`, 'Delete forever');
    if (!ok) return;
    // Read the selection again: a sync may have restored a note while the dialog was open.
    for (const n of selectedNotes()) if (n.trashed) purge(n);
    selected.clear();
    save();
    renderAll();
    return;
  }
  const ok = await askConfirm('Move to trash?', `${plural(notes.length, 'note')} will move to the trash. You can restore them from there.`, 'Move to trash');
  if (!ok) return;
  applyToSelected((n) => { n.trashed = true; }); // the pin is kept, so Restore brings it back pinned
}

// ---------- archive and undo ----------

// A message across the bottom with an Undo button. Only the latest change can be undone.
function showUndo(message, undo) {
  document.querySelector('.toast.snack.undo')?.remove(); // another notice is left alone
  const bar = el('div', 'toast snack undo');
  bar.setAttribute('role', 'status');
  const timer = setTimeout(() => removeUndo(bar), UNDO_MS);
  bar.append(el('span', '', message), button('Undo', () => { clearTimeout(timer); removeUndo(bar); undo(); }));
  document.body.append(bar);
  stackNotices();
}

function removeUndo(bar) {
  bar.remove();
  stackNotices();
}

// A notice in the page sits above the Undo message while one is up, and drops back down when it goes, so neither hides the
// other. Only notices in the page itself: one inside an open dialog is covered by the dialog, not by the Undo message.
function stackNotices() {
  const undoUp = !!document.body.querySelector(':scope > .toast.snack.undo');
  for (const n of document.body.querySelectorAll(':scope > .toast.snack.notice')) n.classList.toggle('stacked', undoUp);
}

// The same message with no button, for something that happened without the user asking for it. It never removes an Undo
// message (that change could not be taken back any more): the notice is shown above it. While a dialog is open the page
// behind it is covered, so the notice is shown inside that dialog, and it goes when that dialog closes.
let hideNotice = null; // takes the notice on screen away, with its timer and its dialog listener

function showNotice(message) {
  hideNotice?.();
  const host = openDialogs.top() || document.body;
  const stacked = host === document.body && document.querySelector('.toast.snack.undo');
  const bar = el('div', `toast snack notice${stacked ? ' stacked' : ''}`);
  bar.setAttribute('role', 'status');
  bar.append(el('span', '', message));
  host.append(bar);
  const hide = () => {
    clearTimeout(timer);
    host.removeEventListener('close', hide);
    bar.remove();
    if (hideNotice === hide) hideNotice = null;
  };
  const timer = setTimeout(hide, UNDO_MS);
  if (host !== document.body) host.addEventListener('close', hide, { once: true });
  hideNotice = hide;
}

// Offer to take a change back. Each item is { id, was, stamp }: the note as it was before, and the
// edit time the change wrote. `revert` puts one note back and says whether it did.
function offerUndo(message, items, revert) {
  if (!items.length) return;
  showUndo(message, () => {
    for (const { id, was, stamp } of items) {
      const n = data.notes[id]; // look it up again: a sync may have replaced the object
      if (revert(n, was, stamp)) bumpVV(n); // a new edit for sync, even though the edit time goes back
    }
    save();
    renderAll();
  });
}

const beforeArchive = (n) => ({ archived: n.archived, updatedAt: n.updatedAt });

function offerArchiveUndo(items, archived = true) {
  const word = archived ? 'archived' : 'unarchived';
  offerUndo(items.length === 1 ? `Note ${word}` : `${items.length} notes ${word}`, items, undoArchive);
}

// Archive notes from the list (or unarchive them with archive = false). Pins are kept, so unarchiving brings them back pinned.
function archiveNotes(notes, archive = true) {
  const items = notes.filter((n) => !!n.archived !== archive).map((n) => {
    const was = beforeArchive(n);
    n.archived = archive;
    touch(n);
    return { id: n.id, was, stamp: n.updatedAt };
  });
  save();
  renderAll();
  offerArchiveUndo(items, archive);
}

// ---------- confirmation dialog ----------
function askConfirm(title, text, okLabel = 'Delete') {
  $('#confTitle').textContent = title;
  $('#confText').textContent = text;
  $('#confYes').textContent = okLabel;
  const dlg = $('#confirm');
  dlg.returnValue = ''; // a stale 'yes' from an earlier confirm must not carry over
  $('#confYes').className = 'btn danger'; // every confirm here is destructive
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'yes'), { once: true });
  });
}
function scheduleWidgetPush() {
  if (!isNative()) return;
  clearTimeout(widgetTimer);
  widgetTimer = setTimeout(() => pushWidgetSnapshot(data), 800);
}

// Apply checkbox taps made on the widget to the matching notes.
async function applyWidgetToggles() {
  const pending = await takePendingToggles();
  if (!pending.length) return false;
  // Whatever was typed in the open note goes into the note first, so the tick is applied on top of it and both survive.
  if (editingId && pending.some((t) => t.noteId === editingId)) commitEditor();
  const changed = new Set();
  for (const { noteId, idx, checked } of pending) {
    const n = data.notes[noteId];
    if (!n || n.deletedAt) continue;
    const doc = new DOMParser().parseFromString(`<body>${n.body}</body>`, 'text/html');
    const line = doc.body.querySelectorAll('.checkline')[idx];
    if (!line) continue;
    // The widget says which state the tap wanted: set that, so a tap that was already applied is not undone.
    // (Older queued taps carry no state and flip the line, as before.)
    const want = typeof checked === 'boolean' ? checked : !line.classList.contains('checked');
    if (line.classList.contains('checked') === want) continue;
    line.classList.toggle('checked', want);
    n.body = sanitizeHtml(doc.body.innerHTML);
    touch(n);
    changed.add(noteId);
  }
  saveLocal(data);
  // The editor still shows the text from before the tick, and its next save would write that text over it.
  if (editorNeedsRefill(changed, editingId)) fillEditor(cur());
  return true;
}

// Permanently delete: keep a tombstone so the deletion syncs to other devices.
function purge(n) {
  const t = new Date().toISOString();
  Object.assign(n, { title: '', body: '', reminders: [], pinned: false, deletedAt: t, updatedAt: t });
  bumpVV(n);
}

// Times always show as 12-hour with AM/PM, whatever the phone's locale says, e.g. "9:05 AM".
function clockText(d) {
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

function formatWhen(d, allDay = false) {
  const diff = Math.round((dayStart(d) - dayStart(now())) / DAY_MS);
  let day;
  if (diff === 0) day = 'Today';
  else if (diff === 1) day = 'Tomorrow';
  else if (diff === -1) day = 'Yesterday';
  else {
    day = d.toLocaleDateString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: d.getFullYear() === now().getFullYear() ? undefined : 'numeric',
    });
  }
  const clock = allDay ? 'All day' : clockText(d);
  return `${day}, ${clock}`;
}

// ---------- views ----------

function visibleNotes() {
  const searching = !!query.trim();
  return activeNotes().filter((n) =>
    // Archived notes that have a reminder stay on the Reminders list, so their reminders are not lost.
    inNoteList({ view, filter, archived: !!n.archived, trashed: !!n.trashed, hasReminder: remindersOf(n).length > 0, searching })
    // The preview is only built while a search is on: it parses every note's HTML.
    && (!searching || matchesQuery(`${n.title} ${plainPreview(n.body)}`, query)));
}

function renderAll() {
  // "Reminders" is Notes filtered to notes that have a reminder.
  const current = view === 'notes' ? (filter === 'reminders' ? 'reminders' : 'notes') : view;
  document.querySelectorAll('.drawer-nav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.key === current));
  $('#viewTitle').textContent = VIEW_TITLES[current];
  const sections = $('#sections');
  sections.replaceChildren();
  const list = visibleNotes();
  $('#emptyTrash').hidden = view !== 'trash' || !list.length;
  const shown = new Set(list.map((n) => n.id));
  for (const id of [...selected]) if (!shown.has(id)) selected.delete(id);
  $('#appBar').hidden = selected.size > 0;
  $('#selBar').hidden = selected.size === 0;
  $('#selCount').textContent = String(selected.size);
  const inTrash = view === 'trash';
  $('#selPin').hidden = inTrash;
  $('#selArchive').hidden = inTrash;
  const archiveLabel = bulkArchiveMode(selectedNotes()) === 'unarchive' ? 'Unarchive' : 'Archive';
  $('#selArchive').title = archiveLabel;
  $('#selArchive').setAttribute('aria-label', archiveLabel);
  $('#selRestore').hidden = !inTrash;
  const trashLabel = inTrash ? 'Delete forever' : 'Move to trash';
  $('#selTrash').title = trashLabel;
  $('#selTrash').setAttribute('aria-label', trashLabel);
  const empty = $('#empty');
  empty.hidden = list.length > 0;
  const showingReminders = view === 'notes' && filter === 'reminders';
  empty.textContent = emptyText(current, query);
  if (!list.length) return;

  if (showingReminders) {
    renderReminders(sections, list);
  } else if (view === 'notes') {
    const pinned = list.filter((n) => n.pinned);
    const others = list.filter((n) => !n.pinned);
    if (pinned.length) sections.append(sectionEl('Pinned', pinned));
    if (others.length) sections.append(sectionEl(pinned.length ? 'Others' : '', others));
  } else {
    sections.append(sectionEl('', list));
  }
}

function sectionEl(title, notes) {
  const wrap = document.createElement('section');
  if (title) wrap.append(el('div', 'section-title', title));
  const grid = el('div', 'grid');
  grid.append(...notes.slice().sort(byRecent).map(cardEl));
  wrap.append(grid);
  return wrap;
}

// Keep-style reminder chip on cards: blue tick + time, red when overdue.
function reminderChip(r) {
  const s = reminderStatus(r, now());
  if (s.kind === 'done') return chip(`Done · ${formatWhen(s.at, !r.time)}`, 'chip done');
  const repeats = r.repeat?.freq && r.repeat.freq !== 'none' ? ' ⟳' : '';
  const label = `${s.kind === 'overdue' ? 'Overdue · ' : ''}${formatWhen(s.at, !r.time)}${repeats}`;
  const c = chip(label, `chip${s.kind === 'overdue' ? ' danger' : ''}`);
  c.prepend(el('span', 'rchk'));
  return c;
}

// Adds preview text with its bold/italic/underline. Text nodes only, never HTML.
function appendParts(target, parts) {
  for (const p of parts) {
    let node = document.createTextNode(p.text);
    for (const tag of ['u', 'i', 'b']) {
      if (!p[tag]) continue;
      const wrap = document.createElement(tag);
      wrap.append(node);
      node = wrap;
    }
    target.append(node);
  }
}

// A checkbox on a card: a tap ticks the item without opening the note (see the card's click handler).
// The button is much larger than the box drawn in it.
function cardBox(item, index) {
  const b = el('button', 'ck-hit');
  b.type = 'button';
  b.dataset.line = index;
  b.setAttribute('role', 'checkbox');
  b.setAttribute('aria-checked', String(item.checked));
  b.setAttribute('aria-label', item.parts.map((p) => p.text).join('').trim() || 'Empty item');
  b.append(el('span', 'ck-box'));
  return b;
}

// Tick from the card. The edit time stays, so the card keeps its place (sectionEl sorts by it), and
// the version counter still moves, so sync sees a new version. The widget and reminders update via save().
function tickOnCard(id, index) {
  const n = data.notes[id];
  if (!n || n.deletedAt || n.trashed) return;
  const body = toggleBodyLine(n.body, index);
  if (body === null) return;
  n.body = body;
  bumpVV(n);
  save();
  renderAll();
}

function cardEl(n) {
  const card = el('article', 'card');
  card.dataset.color = n.color || 'default';
  card.setAttribute('role', 'button');
  const archivedChip = showsArchivedChip({ archived: n.archived, trashed: n.trashed, view, searching: !!query.trim() });
  card.setAttribute('aria-label', `${n.title || plainPreview(n.body).slice(0, 80) || 'Untitled note'}${archivedChip ? ', Archived' : ''}`);
  if (selected.has(n.id)) card.classList.add('selected');
  if (n.pinned) {
    const pinIco = el('span', 'pin-ico');
    pinIco.innerHTML = icon('pin');
    card.append(pinIco);
  }

  if (n.title) card.append(el('h3', '', n.title));
  const body = new DOMParser().parseFromString(`<body>${n.body || ''}</body>`, 'text/html').body;
  const lines = previewLines(body);
  if (lines.some((l) => l.box)) {
    const items = lines.filter((l) => l.box || l.parts.length);
    const tickable = view !== 'trash';
    const boxes = [...body.querySelectorAll('.checkline')];
    const list = el('div', `ck-list${tickable ? ' tick' : ''}`);
    for (const it of items.slice(0, 12)) {
      const row = el('div', `ck-row${it.box ? '' : ' plain'}${it.checked ? ' checked' : ''}`);
      if (it.box) row.append(tickable ? cardBox(it, boxes.indexOf(it.node)) : el('span', 'ck-box'));
      const text = el('span', 'ck-text', it.marker);
      appendParts(text, it.parts);
      row.append(text);
      list.append(row);
    }
    if (items.length > 12) list.append(el('div', 'ck-more', `+${items.length - 12} more`));
    card.append(list);
  } else if (lines.length) {
    const preview = el('div', 'preview');
    lines.forEach((l, i) => {
      preview.append(`${i ? '\n' : ''}${l.marker}`);
      appendParts(preview, l.parts);
    });
    card.append(preview);
  }

  const meta = el('div', 'meta');
  // Trashed notes show no reminder. Up to two chips, then a count.
  const rs = remindersOf(n);
  if (rs.length && !n.trashed) {
    for (const r of rs.slice(0, 2)) meta.append(reminderChip(r));
    if (rs.length > 2) meta.append(el('span', 'rem-more', `+${rs.length - 2}`));
  }
  // Archived notes that show up in Notes (search) or on the Reminders list say so, and so does every search.
  // The Archive view needs no label while nothing is searched.
  if (archivedChip) meta.prepend(chip('Archived', 'chip plain'));
  if (meta.childElementCount) card.append(meta);

  if (view === 'trash') {
    const actions = el('div', 'actions');
    actions.append(
      button('Restore', () => { n.trashed = false; touch(n); save(); renderAll(); }),
      button('Delete forever', async () => {
        if (!(await askConfirm('Delete forever?', 'This note is removed from this device and from synced copies.', 'Delete forever'))) return;
        // Look the note up again: a sync may have replaced it, or brought it back from the trash, while the dialog was open.
        const live = trashedByIds([n.id], data.notes);
        if (!live.length) return;
        live.forEach(purge); save(); renderAll();
      }, 'btn danger'),
    );
    card.append(actions);
  } else {
    card.tabIndex = 0;
  }
  // Selection works in every view. Only the normal views open the editor on a tap.
  const open = () => { if (view !== 'trash') openEditor(n.id); };
  card.addEventListener('click', (e) => {
    if (card.dataset.dragged) { delete card.dataset.dragged; return; } // a swipe is not a tap
    if (pressFired) { pressFired = false; return; }
    if (selected.size) { toggleSelect(n.id); return; }
    const box = e.target.closest('.ck-hit');
    if (box) tickOnCard(n.id, Number(box.dataset.line));
    else open();
  });
  card.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target !== card) return; // Enter on Restore/Delete inside the card is theirs
    if (selected.size) toggleSelect(n.id);
    else open();
  });
  // Long press = hold still for 450 ms. A touch screen sends tiny pointermove events
  // even for a steady finger, so only real movement (more than 10 px) cancels the press.
  let start = null;
  card.addEventListener('pointerdown', (e) => {
    clearTimeout(pressTimer);
    start = { x: e.clientX, y: e.clientY };
    pressTimer = setTimeout(() => { pressFired = true; toggleSelect(n.id); }, 450);
  });
  card.addEventListener('pointermove', (e) => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) clearTimeout(pressTimer);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
    card.addEventListener(ev, () => clearTimeout(pressTimer));
  }
  // Swipe sideways more than 80 px to archive (or unarchive in the Archive view).
  // Only mostly-horizontal drags count, and pan-y keeps vertical scrolling working.
  if (view !== 'trash') {
    card.style.touchAction = 'pan-y';
    let swipe = null;
    // The card follows the finger while dragging, then slides out before the note moves.
    const slideTo = (px) => {
      card.style.transition = px === 0 ? 'transform 180ms ease' : 'none';
      card.style.transform = px === 0 ? '' : `translateX(${px}px)`;
    };
    card.addEventListener('pointerdown', (e) => {
      delete card.dataset.dragged; // clear a flag left by a swipe that had no click after it
      // A touch that starts in the drawer's edge zone belongs to the drawer swipe, not to archiving.
      if (e.clientX <= DRAWER_EDGE && getComputedStyle($('#scrim')).display !== 'none') { swipe = null; return; }
      swipe = { x: e.clientX, y: e.clientY, dragging: false };
    });
    card.addEventListener('pointermove', (e) => {
      if (!swipe) return;
      const dx = e.clientX - swipe.x;
      const dy = e.clientY - swipe.y;
      if (!swipe.dragging && Math.abs(dx) > 10 && Math.abs(dx) > 2 * Math.abs(dy)) swipe.dragging = true;
      // A pinned note cannot be swiped: it only gives a little and springs back (see pointerup).
      if (swipe.dragging) slideTo(n.pinned ? Math.sign(dx) * Math.min(Math.abs(dx) / 4, 20) : dx);
    });
    card.addEventListener('pointerup', (e) => {
      if (!swipe) return;
      const dx = e.clientX - swipe.x;
      const dy = e.clientY - swipe.y;
      const wasDragging = swipe.dragging;
      swipe = null;
      if (!wasDragging) return;
      card.dataset.dragged = '1'; // the click that follows this pointerup must not open the note
      // Pinned notes are not swiped away: unpin first. Nothing is archived or saved here.
      if (n.pinned || Math.abs(dx) < 80 || Math.abs(dx) < 2 * Math.abs(dy)) { slideTo(0); return; }
      clearTimeout(pressTimer);
      const dir = Math.sign(dx);
      const archiving = !n.archived;
      card.style.transition = 'transform 200ms ease, opacity 200ms ease';
      card.style.transform = `translateX(${dir * card.offsetWidth}px)`;
      card.style.opacity = '0';
      setTimeout(() => {
        const live = data.notes[n.id]; // look it up again: a sync may have replaced the note in these 200 ms
        if (!live || live.deletedAt || live.trashed || live.archived === archiving) { renderAll(); return; }
        if (archiving) { archiveNotes([live]); return; }
        live.archived = false;
        touch(live);
        save();
        renderAll();
      }, 200);
    });
    card.addEventListener('pointercancel', () => { swipe = null; slideTo(0); });
  }
  card.addEventListener('contextmenu', (e) => e.preventDefault());
  return card;
}

function renderReminders(container, notes) {
  const groups = { overdue: [], upcoming: [], done: [] };
  for (const n of notes) {
    for (const r of remindersOf(n)) {
      const s = reminderStatus(r, now());
      groups[s.kind].push({ n, r, s });
    }
  }
  groups.upcoming.sort((a, b) => a.s.at - b.s.at);
  groups.overdue.sort((a, b) => b.s.at - a.s.at);

  const titles = { overdue: 'Overdue', upcoming: 'Upcoming', done: 'Done' };
  for (const key of ['overdue', 'upcoming', 'done']) {
    if (!groups[key].length) continue;
    const wrap = document.createElement('section');
    wrap.append(el('div', 'section-title', titles[key]));
    const list = el('div', 'rem-list');
    list.append(...groups[key].map(reminderRow));
    wrap.append(list);
    container.append(wrap);
  }
}

function reminderRow({ n, r, s }) {
  const row = el('div', `rem-row ${s.kind}`);
  const check = el('button', 'rem-check', s.kind === 'done' ? '✓' : '');
  check.type = 'button';
  check.title = s.kind === 'done' ? 'Mark as not done' : 'Mark as done';
  check.setAttribute('aria-label', check.title);
  check.addEventListener('click', (e) => { e.stopPropagation(); toggleDone(n, r); });

  const info = el('div', 'rem-info');
  info.append(
    el('div', 'rem-title', n.title || plainPreview(n.body).split('\n')[0] || 'Untitled'),
    el('div', 'rem-sub',
      `${s.kind === 'overdue' ? 'Was due ' : ''}${formatWhen(s.at, !r.time)} · ${describeRepeat(r)}${showsArchivedChip({ archived: n.archived, trashed: n.trashed, view, searching: !!query.trim() }) ? ' · Archived' : ''}`),
  );
  row.append(check, info);
  row.addEventListener('click', () => openEditor(n.id));
  return row;
}

function toggleDone(n, r) {
  const s = reminderStatus(r, now());
  const was = { reminderId: r.id, doneThrough: r.doneThrough, updatedAt: n.updatedAt };
  r.doneThrough = s.kind === 'done' ? null : s.at.toISOString();
  touch(n);
  save();
  renderAll();
  if (s.kind === 'done') return;
  offerUndo('Marked as done', [{ id: n.id, was: { ...was, marked: r.doneThrough }, stamp: n.updatedAt }], undoDone);
}

// ---------- editor ----------

function openEditor(id, isNew = false) {
  const n = data.notes[id];
  if (!n || $('#editor').open) return;
  // Done or Back was pressed a moment ago and its close event has not arrived yet: finish that note first,
  // or its last typing, an empty-note discard and its sync would be skipped when that event is ignored.
  const finishing = hasPendingClose($('#editor').open, editingId);
  if (finishing) syncHolds++;
  try {
    if (finishing) endEditorSession();
    showEditor(n, id, isNew);
  } finally {
    if (finishing) syncHolds--;
  }
}

function showEditor(n, id, isNew) {
  editingId = id;
  editingIsNew = isNew;
  editorNote = n;
  editorStart = startOfEditing(n);
  fillEditor(n);
  $('#editor').showModal();
  syncStyleButtons();
  syncSystemBars(); // the editor is open now, so the note's colour can be read
  // A new note is ready for typing. An existing one opens for reading, with the keyboard down.
  if (isNew) $('#edTitle').focus();
}

// Put a note's text and settings into the editor.
function fillEditor(n) {
  $('#edTitle').value = n.title || '';
  $('#edBody').innerHTML = sanitizeHtml(n.body);
  repairChecklines($('#edBody'));
  // The baseline is the note as commitEditor reads it back, after the repair, so opening alone is not an edit.
  lastFingerprint = fingerprint({ ...n, title: $('#edTitle').value, body: sanitizeHtml($('#edBody').innerHTML) });
  $('#saved').textContent = '';
  syncUncheckButton();
  renderEditorMeta(n);
}

function createNote(asList = false) {
  if (view === 'archive' || view === 'trash') view = 'notes';
  const forReminder = view === 'notes' && filter === 'reminders';
  selected.clear();
  const n = newNote();
  if (asList) n.body = `<div class="checkline"><span class="box"></span><span class="check-text">${ZWSP}</span></div>`;
  data.notes[n.id] = n;
  openEditor(n.id, true);
  if (asList) $('#edBody .check-text')?.focus(); // a new list starts at its first item, not the title
  // "+" on the Reminders list starts with the picker. Cancel leaves a new note that is dropped if left empty.
  if (forReminder) openReminderDialog(-1);
}

// Editor reminder row: one chip per reminder (tap to change it), then "Remind me" / "Add reminder".
function renderReminderChip(n) {
  if (!n) return;
  const rs = remindersOf(n);
  $('#rmChip .rm-chip-text').textContent = rs.length ? 'Add reminder' : 'Remind me';
  $('#rmChips').replaceChildren(...rs.map((r, i) => {
    const repeat = r.repeat?.freq && r.repeat.freq !== 'none' ? ` · ${describeRepeat(r)}` : '';
    const s = reminderStatus(r, now()); // s.at is the next occurrence of a repeating reminder
    const { kind } = s;
    const state = { done: 'Done · ', overdue: 'Overdue · ' }[kind] || '';
    const b = el('button', `rm-chip-btn${state ? ` ${kind}` : ''}`, `${state}${formatWhen(s.at, !r.time)}${repeat}`);
    b.type = 'button';
    b.addEventListener('click', () => openReminderDialog(i));
    return b;
  }));
}

let rmIndex = -1; // which reminder the picker edits; -1 = a new one

// The reminder the picker is editing, if any.
const currentReminder = () => (rmIndex >= 0 ? remindersOf(cur())[rmIndex] : null);

function openReminderDialog(index = -1) {
  const n = cur();
  if (!n) return;
  rmIndex = index;
  const current = index >= 0 ? remindersOf(n)[index] : null;
  setReminderUI(current ? JSON.parse(JSON.stringify(current)) : null, { defaultOn: !current }); // "Remind me" starts a reminder
  $('#rmDialog').showModal();
}

// Save the picker into this note: add a reminder, change one, or remove one (when "Set a reminder" is off).
function applyReminderDialog() {
  const n = cur();
  if (!n) return;
  const list = remindersOf(n).slice();
  const prev = rmIndex >= 0 ? list[rmIndex] : null;
  const next = readReminderUI(prev);
  if (next) {
    const r = { ...next, id: prev?.id || uid() };
    if (prev) list[rmIndex] = r; else list.push(r);
  } else if (prev) {
    list.splice(rmIndex, 1);
  }
  n.reminders = list;
  commitEditor(); // saves only when something changed
  renderReminderChip(n);
}

function renderEditorMeta(n) {
  renderReminderChip(n);
  const pin = $('#edPin');
  pin.classList.toggle('on', !!n.pinned);
  pin.title = n.pinned ? 'Unpin' : 'Pin';
  pin.setAttribute('aria-label', pin.title);
  pin.setAttribute('aria-pressed', String(!!n.pinned));
  $('#edArchive').textContent = n.archived ? 'Unarchive' : 'Archive';
  // Tint the editor itself so the chosen colour shows while editing, not only on the card.
  $('#editor .ed').dataset.color = n.color || 'default';
  $('#colors').replaceChildren(...COLORS.map((c) => {
    const b = el('button', `swatch${(n.color || 'default') === c ? ' on' : ''}`);
    b.type = 'button';
    b.dataset.color = c;
    b.title = c[0].toUpperCase() + c.slice(1);
    b.setAttribute('aria-label', `${b.title} colour`);
    b.addEventListener('click', () => {
      n.color = c;
      commitEditor();
      renderEditorMeta(n);
    });
    return b;
  }));
  syncSystemBars();
}

// B, I and U are lit while that style is on at the caret.
function syncStyleButtons() {
  const inBody = $('#edBody').contains(window.getSelection()?.anchorNode);
  for (const cmd of ['bold', 'italic', 'underline']) {
    const on = inBody && document.queryCommandState(cmd);
    const btn = $(`.tb[data-cmd="${cmd}"]`);
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
}

// "Uncheck all" shows only while the note has a checked checklist item.
function syncUncheckButton() {
  syncCheckAria($('#edBody')); // box states for screen readers follow the lines
  $('#edUncheck').hidden = !$('#edBody').querySelector('.checkline.checked');
}

// Copy editor fields into the note. Saves only when something changed.
function commitEditor() {
  clearTimeout(commitTimer);
  const n = cur();
  if (!n) return;
  // Compare first, and only store the text when it changed, so opening and closing a note never edits it.
  const title = $('#edTitle').value;
  const body = sanitizeHtml($('#edBody').innerHTML);
  if (fingerprint({ ...n, title, body }) !== lastFingerprint) {
    n.title = title;
    n.body = body;
    lastFingerprint = fingerprint(n);
    touch(n);
    save();
  }
  syncUncheckButton();
  $('#saved').textContent = `Saved ${clockText(now())}`;
}

function commitSoon() {
  clearTimeout(commitTimer);
  commitTimer = setTimeout(commitEditor, 400);
}

function onEditorClosed() {
  // The close event comes in a later task than close(). If the editor was reopened since (a link opened
  // another note), it belongs to the earlier opening: ending the new one here would stop its typing being saved.
  if (isStaleEditorClose($('#editor').open)) return;
  endEditorSession();
}

// Finish with the note the editor showed: save it, drop it if it is a new empty one, show the main screen.
// Sync is not started while a note is being swapped for another (syncHolds); it runs when that one closes.
function endEditorSession() {
  clearTimeout(commitTimer);
  const n = cur();
  if (n) {
    commitEditor();
    // A brand-new note closed while still empty is discarded.
    if (editingIsNew && isBlank(n)) {
      purge(n); // tombstone, so a copy already sent to the repo is removed on every device
      save();
    }
  }
  editingId = null;
  editingIsNew = false;
  editorNote = null;
  renderAll();
  syncSystemBars(); // back to the app theme
  flushAutoSync(); // main screen is back: sync any save made in the editor
}

// Close the editor and finish with its note right now, for when another note opens in the same step.
// (The dialog's own close event arrives later; onEditorClosed ignores it if the editor has reopened by then.)
function closeEditorNow() {
  $('#editor').close();
  endEditorSession();
}

// A sync stored another copy of the note the editor shows (another device changed it). The editor must not keep
// saving its text into the new copy: that would write old text over the other device's edit (see editorAfterSync).
// Called synchronously after the merge, once the typing so far has been saved, so the merge counted it as an edit of
// this device: if it clashed, mergeData kept it as a "(conflict copy)" note and the stored note is the other device's.
function reconcileEditorAfterSync() {
  if (!editingId || !editorNote) return;
  const stored = data.notes[editingId];
  const { action, edited } = editorAfterSync({
    opened: editorNote,
    stored,
    openedFp: fingerprint(editorNote),
    storedFp: stored ? fingerprint(stored) : '',
    startFp: editorStart.all,
  });
  if (action === 'none') return;
  const kept = edited ? keptNotice(editedSince(editorNote)) : ''; // read before editorNote is replaced
  if (action === 'close') {
    // Nothing is saved over it: forget the note first, so closing the editor does not commit.
    const gone = stored?.deletedAt ? 'deleted' : 'moved to the trash';
    editingId = null;
    editorNote = null;
    // Only now: closing the picker moves focus off its field, which fires a change that would commit into the editor.
    dismissEditorPrompts(); // the picker and a confirm were about the note as it was
    if ($('#editor').open) $('#editor').close();
    endEditorSession();
    showNotice(`This note was ${gone} on another device.${kept ? ` ${kept}` : ''}`);
    return;
  }
  editorNote = stored; // from here on the editor saves into the note that is stored
  if (action === 'adopt') {
    // Same content: leave the text and caret alone. Rebuild what is bound to the old object, and take a new baseline.
    lastFingerprint = fingerprint({ ...stored, title: $('#edTitle').value, body: sanitizeHtml($('#edBody').innerHTML) });
    editorStart = startOfEditing(stored);
    renderEditorMeta(stored);
    return;
  }
  editorStart = startOfEditing(stored);
  fillEditor(stored);
  // Only now the editor shows the stored copy: closing the picker fires a change on its field, and that must not commit
  // the old text into the new copy.
  if (closesPrompts(action)) dismissEditorPrompts(); // the picker and a confirm were about the note as it was
  $('#saved').textContent = edited ? `Changed on another device.${kept ? ` ${kept}` : ''}` : 'Updated from another device.';
}

// Close what is open over the editor and belongs to the note it shows: the reminder picker and a delete confirm. Nothing is
// applied (the picker applies only on Save, and the confirm is answered "no"), so no reminder is half made and nothing
// is deleted. Both dialogs leave the dialog stack when their close events arrive (createDialogStack), and Back skips them
// until then.
function dismissEditorPrompts() {
  if ($('#rmDialog').open) $('#rmDialog').close();
  if ($('#confirm').open) $('#confirm').close('no');
  rmIndex = -1;
}

// ---------- reminder controls inside the editor ----------

function buildWeekdays() {
  $('#rmWeekdays').replaceChildren(...WEEK_ORDER.map((wd) => {
    const b = el('button', '', WEEKDAY_NAMES[wd][0]);
    b.type = 'button';
    b.dataset.wd = wd;
    b.title = WEEKDAY_NAMES[wd];
    b.setAttribute('aria-label', WEEKDAY_NAMES[wd]);
    b.addEventListener('click', () => {
      if (selectedWeekdays.has(wd)) {
        if (selectedWeekdays.size > 1) selectedWeekdays.delete(wd); // keep at least one day
      } else {
        selectedWeekdays.add(wd);
      }
      rmEdited.weekdays = true;
      refreshWeekdayButtons();
      syncReminderControls();
      commitEditor();
    });
    return b;
  }));
}

// Which repeat fields the user set by hand. The others follow the picked date (its weekday, day of the month, month).
let rmEdited = { weekdays: false, monthDay: false, month: false };

function applyDateDefaults() {
  const f = repeatFieldsFromDate($('#rmDate').value);
  if (!f) return;
  if (!rmEdited.weekdays) { selectedWeekdays = new Set([f.weekday]); refreshWeekdayButtons(); }
  if (!rmEdited.monthDay) $('#rmMonthDayInput').value = f.monthDay;
  if (!rmEdited.month) $('#rmMonth').value = f.month;
}

function buildMonths() {
  $('#rmMonth').replaceChildren(...MONTH_NAMES.map((m, i) => new Option(m, String(i + 1))));
}

function refreshWeekdayButtons() {
  for (const b of $('#rmWeekdays').children) {
    const on = selectedWeekdays.has(Number(b.dataset.wd));
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
}

// The default new reminder is the next 09:00, so it is never already in the past.
function nextDefaultWhen() {
  const d = now();
  const t = new Date(d);
  t.setHours(9, 0, 0, 0);
  if (t <= d) t.setDate(t.getDate() + 1);
  return t;
}

function setReminderUI(r, { defaultOn = false } = {}) {
  const today = localDateString(nextDefaultWhen());
  const base = startOf(r ?? { date: today, time: '09:00' });
  const rep = r?.repeat || {};
  $('#rmOn').checked = !!r || defaultOn;
  $('#rmDate').value = r?.date || today;
  $('#rmTime').value = r?.time || '09:00';
  $('#rmAllDay').checked = !!r && !r.time;
  $('#rmFreq').value = rep.freq || 'none';
  $('#rmInterval').value = rep.interval || 1;
  $('#rmMonthDayInput').value = rep.monthDay || base.getDate();
  $('#rmMonth').value = rep.month || base.getMonth() + 1;
  selectedWeekdays = new Set(rep.weekdays?.length ? rep.weekdays : [base.getDay()]);
  // A saved repeat that is just what its date implies still follows the date when that is changed.
  rmEdited = repeatEdits(rep, base);
  refreshWeekdayButtons();
  syncReminderControls();
}

// Read the reminder controls into a reminder object (or null if off).
function readReminderUI(prev) {
  if (!$('#rmOn').checked) return null;
  const freq = $('#rmFreq').value;
  const date = $('#rmDate').value || localDateString(now());
  const time = $('#rmAllDay').checked ? null : ($('#rmTime').value || '09:00');
  const start = startOf({ date, time });
  const repeat = {
    freq,
    interval: clampInt($('#rmInterval').value, 1, 99, 1),
    weekdays: [...selectedWeekdays].sort((a, b) => a - b),
    monthDay: clampInt($('#rmMonthDayInput').value, 1, 31, start.getDate()),
    month: clampInt($('#rmMonth').value, 1, 12, start.getMonth() + 1),
  };
  // Keep "done" state only while the schedule itself is unchanged.
  const same = !!prev && prev.date === date && prev.time === time
    && JSON.stringify(prev.repeat) === JSON.stringify(repeat);
  return { date, time, repeat, doneThrough: same ? (prev.doneThrough ?? null) : null };
}

function syncReminderControls() {
  const on = $('#rmOn').checked;
  $('#rmFields').hidden = !on;
  // The date input does not show the weekday, so say it next to the field.
  const picked = $('#rmDate').value ? new Date($('#rmDate').value + 'T12:00') : null;
  $('#rmWeekday').textContent = picked && !Number.isNaN(picked) ? picked.toLocaleDateString(undefined, { weekday: 'long' }) : '';
  const freq = $('#rmFreq').value;
  $('#rmRepeat').hidden = freq === 'none';
  $('#rmUnit').textContent = { daily: 'day(s)', weekly: 'week(s)', monthly: 'month(s)', yearly: 'year(s)' }[freq] || '';
  $('#rmWeekdays').hidden = freq !== 'weekly';
  $('#rmMonthDay').hidden = freq !== 'monthly' && freq !== 'yearly';
  $('#rmMonth').hidden = freq !== 'yearly';
  // An all-day reminder has no time. The field is only hidden, so its value is back when "All day" is off.
  $('#rmTime').hidden = $('#rmAllDay').checked;
  // The date picker's CLEAR leaves no date: nothing can be saved until one is picked.
  const noDate = on && !$('#rmDate').value;
  $('#rmSave').disabled = noDate;
  $('#rmSummary').classList.toggle('error', noDate);
  const r = on && !noDate ? readReminderUI(currentReminder()) : null;
  // The first real occurrence: with a repeat that skips the picked day, that is a later day.
  const summary = r ? `${formatWhen(firstOccurrence(r), !r.time)} · ${describeRepeat(r)}` : '';
  $('#rmSummary').textContent = noDate ? 'Pick a date to save the reminder.' : summary;
  const warning = pastWarning(r, now()); // a warning only: Save stays usable
  $('#rmPast').textContent = warning;
  $('#rmPast').hidden = !warning;
}

// ---------- notifications ----------

function checkDueReminders() {
  const t = now();
  let changed = false;
  for (const n of Object.values(data.notes)) {
    if (!canAlert(n)) continue; // trashed or deleted notes never alert
    for (const r of remindersOf(n)) {
      // Look back one minute so a tick that lands just after the due time still fires.
      const due = nextFor(r, new Date(t.getTime() - 60000));
      if (!due || due > t) continue;
      const key = due.toISOString();
      if (r.notifiedFor === key) continue;
      r.notifiedFor = key; // per reminder, kept on this device only
      changed = true;
      alertUser(n);
    }
  }
  if (changed) saveLocal(data);
  if (view === 'notes' && filter === 'reminders' && !$('#editor').open) renderAll();
  if ($('#editor').open) renderReminderChip(cur()); // a reminder can become overdue while the note is open
}

function alertUser(n) {
  const title = n.title || 'Reminder';
  const body = plainPreview(n.body).slice(0, 200);
  showToast(title, body, () => { if (!$('#editor').open) openEditor(n.id); });
  if ('Notification' in window && Notification.permission === 'granted') {
    try { new Notification(title, { body, tag: n.id }); } catch { /* not supported here */ }
  }
}

function showToast(title, body, onClick) {
  const t = el('div', 'toast');
  const head = el('strong');
  head.innerHTML = `${icon('bell')}`;
  head.append(` ${title}`);
  t.append(head, el('span', '', body));
  t.addEventListener('click', () => { t.remove(); onClick?.(); });
  document.body.append(t);
  setTimeout(() => t.remove(), 12000);
}

// On Android, reminders use the system notification permission, so show that.
// In a browser, show the web Notification permission (reminders alert only while the page is open).
async function refreshNotifyButton() {
  const btn = $('#notifyBtn');
  const hint = $('#notifyHint');
  if (isNative()) {
    const perm = await LN()?.checkPermissions?.().catch(() => null);
    const granted = perm?.display === 'granted';
    btn.textContent = granted ? 'Notifications are on' : 'Allow notifications';
    btn.disabled = granted;
    hint.textContent = granted
      ? 'Reminders alert you at the set time, even when the app is closed.'
      : 'Notifications are off, so reminders will not alert you. If Allow does nothing, turn them on for Reminders in Android settings.';
    refreshExactRow();
    return;
  }
  hint.textContent = 'Reminders alert while this page is open.';
  if (!('Notification' in window)) { btn.textContent = 'Not supported in this browser'; btn.disabled = true; return; }
  btn.textContent = {
    granted: 'Notifications are on',
    denied: 'Blocked in browser settings',
    default: 'Allow notifications',
  }[Notification.permission];
}

// Android 12+ "Alarms & reminders": without it, reminders still alert but can be late.
// Shown only on Android, and only when the permission is missing (on Android 11 and older it is always granted).
let exactWasGranted = null;
async function refreshExactRow() {
  const row = $('#exactRow');
  const ln = LN();
  if (!row || !ln?.checkExactNotificationSetting) { if (row) row.hidden = true; return; }
  const r = await ln.checkExactNotificationSetting().catch(() => null);
  const granted = r?.exact_alarm === 'granted';
  row.hidden = granted;
  if (granted) {
    // The user just turned it on: reschedule so the next alerts use exact timing.
    if (exactWasGranted === false) scheduleNativeReminders();
  }
  exactWasGranted = granted;
}

// ---------- sync ----------

function setStatus(text, isError = false) {
  $('#syncStatus').textContent = text;
  $('#syncStatus').classList.toggle('error', isError);
  $('#syncInfo').textContent = text;
}

function initialStatus() {
  if (!syncConfig.provider) return 'Sync is off';
  const blocked = syncBlockedText(syncConfig, syncPassword, tokenState.unreadable);
  const label = `Sync: ${PROVIDER_LABELS[syncConfig.provider]}.`;
  return blocked ? `${label} ${blocked}` : label;
}

async function runSync() {
  if (!syncConfig.provider) return setStatus('Sync is off. Choose a location in settings.');
  const blocked = syncBlockedText(syncConfig, syncPassword, tokenState.unreadable);
  if (blocked) return setStatus(blocked, true);
  if (syncRunning) { syncPending = true; return; } // run again once the current sync ends
  syncRunning = true;
  let failed = false;
  if (editingId) commitEditor();
  setStatus('Syncing…');
  try {
    // The note open in the editor keeps what the editor shows; its changes are saved when it closes.
    // Open means the editor is on screen: while it is closing, editingId is still set for a moment.
    const openNote = $('#editor').open && editingId ? data.notes[editingId] : null;
    const merged = await syncNow({ data, password: syncPassword, config: syncConfig });
    // Save the typing since the sync began first (a note opened meanwhile, too), so the merge sees it as an edit.
    if (editingId) commitEditor();
    data = mergeData(data, merged); // keep edits made while the sync was running
    if (openNote && keepOpenNote(openNote, editingId, data.notes[openNote.id])) data.notes[openNote.id] = openNote;
    reconcileEditorAfterSync(); // the stored copy of the open note may be another device's now
    // Store, then reschedule Android alarms and refresh widgets. Not save(): that would queue another sync.
    saveLocal(data);
    scheduleNativeReminders();
    scheduleWidgetPush();
    const time = clockText(now());
    setStatus(`Synced at ${time} to ${PROVIDER_LABELS[syncConfig.provider]}`);
    renderAll();
  } catch (err) {
    failed = true;
    syncPending = true; // try again on the next save, editor close or resume
    setStatus(err.message || 'Sync failed', true);
  } finally {
    syncRunning = false;
    if (!failed) flushAutoSync(); // after a failure, wait for the next trigger instead of looping
  }
}

// A save marks a sync as due. It runs when the main screen is shown (editor closed),
// never while the editor is open, so typing is not interrupted.
function scheduleAutoSync() {
  if (!syncConfig.provider) return;
  syncPending = true;
}

function flushAutoSync() {
  if (!syncMayStart({ pending: syncPending, editorOpen: $('#editor').open, holding: syncHolds > 0 })) return;
  if (!syncConfig.provider || syncBlockedText(syncConfig, syncPassword, tokenState.unreadable)) return;
  syncPending = false;
  runSync();
}

// Remember the password typed in settings: in memory and in the Keystore.
async function rememberPassword() {
  const typed = $('#syncPassword').value;
  if (!typed) return;
  syncPassword = typed;
  await storeSyncPassword(typed);
}

// The settings dialog covers the toast, so a token that could not be kept is also written inside the dialog.
function showTokenNote(text) {
  $('#tokenNote').textContent = text;
  $('#tokenNote').hidden = !text;
}

// Save and Sync now: reads the form into syncConfig, stores the token in the Keystore, and only then writes the
// settings without it. A token that could not be stored securely stays in memory until the app closes (or, if an old
// plain copy exists, that copy is kept) and a message says so. The field is emptied either way: a saved token is
// never shown again. Returns true when the token could not be stored.
async function commitSettings() {
  const typed = readSettingsForm();
  const res = await saveSettingsWithToken({ cfg: syncConfig, typed, state: tokenState });
  tokenState = res.state;
  if (typed) $('#ghToken').value = '';
  refreshTokenField();
  const failed = res.stored === false;
  showTokenNote(failed ? TOKEN_NOT_SAVED_TEXT : '');
  if (failed) showToast('Token not saved', 'This phone could not store the token securely. It is kept until the app closes.');
  await rememberPassword();
  return failed;
}

// A failed read at startup is tried again each time the app is opened, until the Keystore answers.
async function retryUnreadableToken() {
  if (!tokenState.unreadable) return;
  const res = await loadSyncTokenAtStartup();
  if (res.unreadable) return;
  applyStartupToken(res);
  refreshTokenField();
  setStatus(initialStatus());
}

// Takes the result of loadSyncTokenAtStartup(). A token typed meanwhile stays when the Keystore holds none.
function applyStartupToken(res) {
  tokenState = { plainRemains: res.plainRemains, unreadable: res.unreadable };
  syncConfig = withToken(syncConfig, res.token);
  // Copy the settings (never the token) to app data. Not while an old plain token could not be moved yet: saving
  // would delete the only copy, and the move is tried again at the next start.
  if (!res.plainRemains) saveSyncConfig(syncConfig);
}

function refreshTokenField() {
  $('#ghToken').placeholder = tokenOf(syncConfig)
    ? 'Saved on this phone. Type a new one to replace it.'
    : 'github_pat_…';
}

function showProviderFields() {
  $('#githubFields').hidden = $('#syncProvider').value !== 'github';
}

// ---------- app updates (Android only) ----------

let pendingUpdate = null;

function setUpdateStatus(text, isError = false) {
  $('#updStatus').textContent = text;
  $('#updStatus').style.color = isError ? 'var(--danger)' : '';
}

// quiet = startup check: only reports when a newer release exists.
async function runUpdateCheck(quiet) {
  if (!canUpdate()) return;
  $('#updCheck').disabled = true;
  setUpdateStatus('Checking…');
  try {
    const found = await checkForUpdate();
    pendingUpdate = found;
    if (!found) {
      $('#updInstall').hidden = true;
      $('#updNotes').textContent = '';
      if (!quiet) setUpdateStatus(`You have the latest version (${await currentVersion()}).`);
      else setUpdateStatus('');
      return;
    }
    setUpdateStatus(`Version ${found.version} is available (you have ${found.current}).`);
    $('#updNotes').textContent = found.notes;
    $('#updInstall').hidden = false;
    $('#updInstall').textContent = `Download and install ${found.version}`;
    if (quiet) showToast('Update available', `Version ${found.version} is ready to install. Open settings to update.`,
      () => openSettings());
  } catch (err) {
    // A failed startup check stays silent; a manual check says why it failed.
    if (quiet) setUpdateStatus('');
    else setUpdateStatus(err.message || 'Could not check for updates.', true);
  } finally {
    $('#updCheck').disabled = false;
  }
}

async function runUpdateInstall() {
  if (!pendingUpdate) return;
  const btn = $('#updInstall');
  btn.disabled = true;
  setUpdateStatus('Downloading… 0%');
  try {
    await downloadUpdate(pendingUpdate.url, (p) => setUpdateStatus(`Downloading… ${p}%`));
    setUpdateStatus('Downloaded. Confirm the install on the next screen.');
    const res = await installUpdate();
    if (res.needsPermission) {
      setUpdateStatus('Allow installs from Reminders in the settings screen, then tap Download and install again.');
    }
  } catch (err) {
    setUpdateStatus(err.message || 'Update failed.', true);
  } finally {
    btn.disabled = false;
  }
}

function openSettings() {
  closeDrawer(); // so closing settings returns to the list, not the menu
  const c = syncConfig;
  $('#updateSection').hidden = !canUpdate();
  $('#syncProvider').value = c.provider || '';
  $('#ghOwner').value = c.github?.owner || '';
  $('#ghRepo').value = c.github?.repo || '';
  $('#ghBranch').value = c.github?.branch || 'main';
  $('#ghPath').value = c.github?.path || 'reminders-sync.enc.json';
  $('#ghToken').value = ''; // a saved token is not shown, only that one exists
  refreshTokenField();
  showTokenNote('');
  $('#syncPassword').value = syncPassword;
  showProviderFields();
  refreshNotifyButton();
  $('#syncInfo').textContent = '';
  $('#settings').showModal();
}

// Reads the settings form into syncConfig (in memory only: commitSettings() saves it, after the token is stored).
// Returns the token typed in the form, or '' to keep the saved one.
function readSettingsForm() {
  const typedToken = $('#ghToken').value.trim();
  syncConfig = {
    provider: $('#syncProvider').value,
    github: {
      owner: $('#ghOwner').value.trim(),
      repo: $('#ghRepo').value.trim(),
      branch: $('#ghBranch').value.trim() || 'main',
      path: $('#ghPath').value.trim() || 'reminders-sync.enc.json',
      token: typedToken || tokenOf(syncConfig),
    },
  };
  return typedToken;
}

async function emptyTrash() {
  const list = activeNotes().filter((n) => n.trashed);
  if (!list.length) return;
  const ok = await askConfirm('Empty trash?',
    `${list.length} ${list.length === 1 ? 'note' : 'notes'} will be permanently deleted. This also removes ${list.length === 1 ? 'it' : 'them'} from synced copies.`, 'Empty trash');
  if (!ok) return;
  // The same notes, looked up again: a sync may have replaced them, or restored one, while the dialog was open.
  trashedByIds(list.map((n) => n.id), data.notes).forEach(purge);
  save();
  renderAll();
}

// ---------- drawer and theme ----------

// Switch the main list: notes, reminders, archive or trash.
function showView(key) {
  view = key === 'reminders' ? 'notes' : key;
  filter = key === 'reminders' ? 'reminders' : 'all';
  selected.clear();
  closeDrawer();
  renderAll();
}

// A closed drawer (off screen, on phones) must not take keyboard or screen reader focus. On wide screens it is docked and always usable.
function syncDrawerInert() {
  const open = $('#drawer').classList.contains('open');
  const docked = getComputedStyle($('#scrim')).display === 'none';
  $('#drawer').inert = !open && !docked;
}

function openDrawer() {
  $('#drawer').classList.add('open');
  $('#scrim').classList.add('show');
  syncDrawerInert();
}

function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#scrim').classList.remove('show');
  syncDrawerInert();
}

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;
const effectiveDark = () => {
  const t = document.documentElement.dataset.theme;
  return t ? t === 'dark' : systemDark();
};

function applyThemeIcon() {
  $('#themeBtn').innerHTML = icon(effectiveDark() ? 'sun' : 'moon');
  $('#themeBtn').title = effectiveDark() ? 'Switch to light mode' : 'Switch to dark mode';
  // Status and navigation bars follow the app theme (native plugin; no-op in a browser).
  syncSystemBars();
}

// Status and navigation bars: the app theme, or the note's colour while a coloured note is open.
// The editor's colour is read from the page, so the bars always match what is on screen.
function syncSystemBars() {
  const plugin = window.Capacitor?.Plugins?.SystemBars;
  if (!plugin) return; // not running on Android
  let color;
  const note = cur();
  if ($('#editor').open && note && note.color && note.color !== 'default') {
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle($('#editor .ed')).backgroundColor);
    if (m) color = '#' + [m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('');
  }
  plugin.setTheme({ dark: effectiveDark(), color }).catch(() => {});
}

function toggleTheme() {
  const next = effectiveDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('reminders.theme', next); } catch { /* ignore */ }
  applyThemeIcon();
}

// ---------- native (Android via Capacitor) ----------

const Cap = window.Capacitor;
const isNative = () => !!Cap?.isNativePlatform?.();
const LN = () => Cap?.Plugins?.LocalNotifications;
const APP = () => Cap?.Plugins?.App;
// Stable positive 31-bit id, so each scheduled occurrence can be cancelled later.
function notifId(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
  return (h & 0x7fffffff) || 1;
}

let nativeTimer = null;
let nativeChain = Promise.resolve(); // reschedules run one after the other, never two at once
function scheduleNativeReminders() {
  if (!isNative() || !LN()) return;
  clearTimeout(nativeTimer);
  nativeTimer = setTimeout(() => { nativeTimer = null; runNativeReschedule(); }, 1500);
}

function runNativeReschedule() {
  nativeChain = nativeChain.then(rescheduleNative);
  return nativeChain;
}

// Run the reschedule that is waiting for its 1.5 s delay now, and wait until it is done. Used before the app
// goes to the background or exits, when the timer might never fire.
async function flushNativeReminders() {
  if (!isNative() || !LN()) return;
  if (nativeTimer !== null) {
    clearTimeout(nativeTimer);
    nativeTimer = null;
    runNativeReschedule();
  }
  await nativeChain;
}

// Replace all pending system notifications with the upcoming occurrences.
async function rescheduleNative() {
  try {
    await rescheduleNativeUnsafe();
  } catch (err) {
    // Permission denied or a rejected schedule must not become an unhandled rejection.
    console.warn('Could not schedule notifications', err);
  }
}

// Android 12+ needs the user to allow "Alarms & reminders". Without it, alarms fire late.
const EXACT_ASKED_KEY = 'reminders.exactAsked';
async function exactAlarmsGranted(ln) {
  try {
    const r = await ln.checkExactNotificationSetting();
    return r?.exact_alarm === 'granted';
  } catch {
    return false;
  }
}

// The plan that was last scheduled successfully in this run (see alarmPlanKey). A resume with the same plan changes nothing.
let lastPlanKey = null;
let testNotifId = null; // the id of the last "send a test" notification, which a reschedule must not cancel

async function rescheduleNativeUnsafe() {
  const ln = LN();
  await channelsReady; // reminders are scheduled on a channel, so it must exist first

  const previews = new Map();
  const list = planAlarms(Object.values(data.notes), now(), { limit: MAX_PENDING_ALARMS }).map(({ note: n, reminderId, at }) => {
    if (!previews.has(n.id)) previews.set(n.id, plainPreview(n.body).slice(0, 200));
    return {
      id: notifId(`${n.id}|${reminderId}|${at.toISOString()}`),
      title: n.title || 'Reminder',
      body: previews.get(n.id) || 'Reminder',
      // Allowed during Doze, so the alert fires at its time, not minutes later.
      schedule: { at, allowWhileIdle: true },
      channelId: 'reminders',
      extra: { noteId: n.id },
    };
  });

  // Notifications must already be allowed. schedule() asks for the permission again on every call, and each
  // prompt makes the app resume and reschedule, so with the permission missing nothing is scheduled here.
  // Granting it later resumes the app, and that reschedule goes through.
  const perm = await ln.checkPermissions?.().catch(() => null);
  const notifOk = perm?.display === 'granted';
  // The "Alarms & reminders" permission is asked for once, and only when something is really being scheduled
  // and notifications are allowed. If it stays denied, alarms fall back to inexact.
  let exact = await exactAlarmsGranted(ln);
  const askNow = !exact && notifOk && list.length > 0 && !localStorage.getItem(EXACT_ASKED_KEY);
  if (askNow) exact = true; // the plugin shows the one-time prompt while it schedules
  for (const n of list) n.isExactNotification = exact;
  const planKey = alarmPlanKey(list, exact);
  if (notifOk && planKey === lastPlanKey) return; // the alarms already set are the right ones

  // Cancel what is no longer wanted first, so the new ones never push the total over Android's limit.
  const pending = await ln.getPending();
  const wanted = new Set(list.map((n) => n.id));
  if (testNotifId !== null) wanted.add(testNotifId); // a test notification is not part of the plan
  const stale = pending.notifications.map((n) => n.id).filter((id) => !wanted.has(id));
  if (stale.length) await ln.cancel({ notifications: stale.map((id) => ({ id })) });
  if (!notifOk) {
    lastPlanKey = null; // nothing was scheduled: the next run, with the permission, must do it
    return;
  }
  if (list.length) {
    if (askNow) localStorage.setItem(EXACT_ASKED_KEY, '1'); // before schedule(), whose prompt makes the app resume
    await ln.schedule({ notifications: list });
  }
  lastPlanKey = planKey;
}

// Android notification channels: each one is a category the user can mute or restyle in system settings.
// createChannel does not overwrite a channel the user has already changed.
const CHANNELS = [
  { id: 'reminders', name: 'Reminders', description: 'Alerts when a reminder is due', importance: 4 },
  { id: 'sync', name: 'Sync and updates', description: 'Sync problems and new app versions', importance: 2 },
];

let channelsReady = Promise.resolve();
function createChannels() {
  const ln = LN();
  if (!ln?.createChannel) return channelsReady;
  channelsReady = (async () => {
    for (const ch of CHANNELS) {
      try { await ln.createChannel(ch); } catch { /* channel setup must not block the app */ }
    }
  })();
  return channelsReady;
}

// reminders://note/<id> (sent by the home-screen widget) opens that note in the editor.
function openNoteFromUrl(url) {
  openNoteFromOutside(noteIdFromLink(url, data.notes)); // null for a note deleted or trashed since the widget last updated
}

// Open a note that something outside the app asked for (a widget link, a notification tap), whatever the editor is doing.
function openNoteFromOutside(id) {
  const action = linkAction(id, $('#editor').open, editingId);
  if (action === 'ignore' || action === 'keep') return; // 'keep': a cold start delivers the same link twice
  if (action !== 'switch') return openEditor(id);
  syncHolds++; // a sync starting between the two notes could pull a newer copy of the second one past the editor
  try {
    dismissEditorPrompts(); // a picker or confirm over this note must not stay open over the next one
    closeEditorNow(); // saves the open note, so nothing typed is lost
    openEditor(id);
  } finally {
    syncHolds--;
  }
}

// A tap on a reminder notification. The notification can outlive its note, so a trashed or deleted one is not opened.
function openNoteFromNotification(extra) {
  const { id, notice } = noteForNotification(extra, data.notes);
  if (notice) return showNotice(notice);
  openNoteFromOutside(id || null);
}

async function initNative() {
  // Apply widget taps first, then publish the snapshot so widgets match the app.
  if (await applyWidgetToggles()) renderAll();
  pushWidgetSnapshot(data);
  // Widget taps that open a note: when the app is already running, and when it was started by one.
  APP()?.addListener('appUrlOpen', ({ url }) => openNoteFromUrl(url));
  APP()?.getLaunchUrl?.().then((res) => openNoteFromUrl(res?.url)).catch(() => {});
  APP()?.addListener('appStateChange', async ({ isActive }) => {
    if (!isActive) {
      if (editingId) commitEditor(); // save before Android may kill the app
      await flushNativeReminders(); // the delayed reschedule may never get its turn once the app is paused
      return;
    }
    scheduleNativeReminders(); // alarms may have been lost or changed while away (time zone, reboot, other device)
    if (await applyWidgetToggles()) renderAll();
    pushWidgetSnapshot(data);
    await retryUnreadableToken(); // the Keystore may answer now
    // Coming back to the app: pull changes other devices saved to the repo.
    syncPending = true;
    flushAutoSync();
  });

  // Google sign-in and the file picker do not work inside the Android WebView,
  // so only GitHub is offered on Android.

  await createChannels(); // before any reminder is scheduled on a channel
  LN()?.requestPermissions?.();
  LN()?.addListener('localNotificationActionPerformed', (e) => openNoteFromNotification(e.notification?.extra));
  APP()?.addListener('backButton', async () => {
    // Top layer first: a dialog, the + menu, the drawer, a selection, a search, another view, then leave the app.
    const top = openDialogs.top();
    const action = backAction({
      dialogOpen: !!top, menuOpen: !$('#fabMenu').hidden, drawerOpen: $('#drawer').classList.contains('open'),
      selecting: selected.size > 0, searching: !!query.trim(), view, filter,
    });
    switch (action) {
      case 'dialog':
        if (top.id === 'confirm') top.close('no'); // Back cancels a confirm, never confirms it
        else top.close();
        return;
      case 'menu': return closeFabMenu();
      case 'drawer': return closeDrawer();
      case 'selection': return clearSelection();
      case 'search':
        query = '';
        $('#search').value = '';
        return renderAll();
      case 'view': return showView('notes');
      default:
        // Make sure the latest reminders are set before the app exits, but never let a stuck plugin call keep Back from exiting.
        await Promise.race([flushNativeReminders().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2000))]);
        APP().exitApp();
    }
  });
  scheduleNativeReminders();
  if (checkIsDue()) runUpdateCheck(true);
}

// ---------- wiring ----------

function wire() {
  document.querySelectorAll('.drawer-nav .nav-item').forEach((b) => {
    b.addEventListener('click', () => showView(b.dataset.key));
  });
  $('#menuBtn').addEventListener('click', openDrawer);
  // Swipe right from the left edge opens the menu. The start must be within 40px of the edge.
  // Android's own back gesture uses the very edge (about the first 20dp), so the zone starts just inside it.
  // The drawer follows the finger: swipe in from the edge to open it, or drag it left to close it.
  // On release it settles open or closed, by how far it was dragged or how fast the finger was moving.
  const drawerEl = $('#drawer');
  const scrimEl = $('#scrim');
  const TRAVEL = 305; // how far the drawer slides: its closed position is translateX(-105%) of 290px
  let drag = null; // { mode, x0, y0, base, offset, started, lastX, lastT, v }
  const docked = () => getComputedStyle(scrimEl).display === 'none'; // wide screens dock the drawer, nothing to drag
  const busy = () => !!document.querySelector('dialog[open]');
  const applyOffset = (offset) => {
    drawerEl.style.transform = `translateX(${offset}px)`;
    scrimEl.style.opacity = String((offset + TRAVEL) / TRAVEL);
  };
  const settle = (open) => {
    drag = null;
    drawerEl.style.transition = '';
    scrimEl.style.transition = '';
    drawerEl.style.transform = '';
    scrimEl.style.opacity = '';
    drawerEl.classList.toggle('open', open);
    scrimEl.classList.toggle('show', open);
    syncDrawerInert();
  };
  syncDrawerInert();
  window.addEventListener('resize', syncDrawerInert);
  document.addEventListener('touchstart', (e) => {
    drag = null;
    if (docked() || busy()) return;
    const t = e.touches[0];
    const isOpen = drawerEl.classList.contains('open');
    if (!isOpen && t.clientX <= DRAWER_EDGE) {
      drag = { mode: 'open', x0: t.clientX, y0: t.clientY, base: -TRAVEL, started: false, lastX: t.clientX, lastT: e.timeStamp, v: 0 };
    } else if (isOpen) {
      drag = { mode: 'close', x0: t.clientX, y0: t.clientY, base: 0, started: false, lastX: t.clientX, lastT: e.timeStamp, v: 0 };
    }
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!drag) return;
    const t = e.touches[0];
    const dx = t.clientX - drag.x0;
    const dy = t.clientY - drag.y0;
    if (!drag.started) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx)) { drag = null; return; } // a vertical scroll, not a drawer drag
      drag.started = true;
      drawerEl.style.transition = 'none';
      scrimEl.style.transition = 'none';
    }
    e.preventDefault(); // keep the page from scrolling while the drawer moves
    const dt = Math.max(1, e.timeStamp - drag.lastT);
    drag.v = (t.clientX - drag.lastX) / dt; // px per ms, recent
    drag.lastX = t.clientX;
    drag.lastT = e.timeStamp;
    drag.offset = Math.min(0, Math.max(-TRAVEL, drag.base + dx));
    applyOffset(drag.offset);
  }, { passive: false });
  const endDrag = () => {
    if (!drag || !drag.started) { drag = null; return; }
    const progress = (drag.offset + TRAVEL) / TRAVEL;
    const open = drag.v > 0.4 ? true : drag.v < -0.4 ? false : progress > 0.5;
    settle(open);
  };
  document.addEventListener('touchend', endDrag, { passive: true });
  document.addEventListener('touchcancel', endDrag, { passive: true });
  $('#scrim').addEventListener('click', closeDrawer);
  $('#themeBtn').addEventListener('click', toggleTheme);
  // Save an open note when the page is hidden or closed, not only when the editor closes.
  document.addEventListener('visibilitychange', () => { if (document.hidden && editingId) commitEditor(); });
  window.addEventListener('pagehide', () => { if (editingId) commitEditor(); });
  // With no explicit theme choice, follow the system when it changes while the app is open.
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (!document.documentElement.dataset.theme) applyThemeIcon();
  });
  $('#search').addEventListener('input', (e) => { query = e.target.value; renderAll(); });
  $('#emptyTrash').addEventListener('click', emptyTrash);

  // New-note button: a tap starts a text note. Holding it for 450 ms opens the menu with List or Text.
  const fab = $('#newNoteBtn');
  let fabTimer = null;
  let fabHeld = false;
  fab.addEventListener('pointerdown', () => {
    fabHeld = false;
    clearTimeout(fabTimer);
    fabTimer = setTimeout(() => { fabHeld = true; setFabMenu(true); }, 450);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
    fab.addEventListener(ev, () => clearTimeout(fabTimer));
  }
  fab.addEventListener('click', (e) => {
    e.stopPropagation();
    if (fabHeld) { fabHeld = false; return; } // the long press already opened the menu
    createNote(false);
  });
  // The + menu sits over a dimmed backdrop. Tapping the backdrop or outside closes it.
  const setFabMenu = (open) => {
    $('#fabMenu').hidden = !open;
    $('#fabScrim').hidden = !open;
  };
  closeFabMenu = () => setFabMenu(false);
  $('#fabList').addEventListener('click', () => { setFabMenu(false); createNote(true); });
  $('#fabText').addEventListener('click', () => { setFabMenu(false); createNote(false); });
  $('#fabScrim').addEventListener('click', () => setFabMenu(false));
  document.addEventListener('click', (e) => {
    if (!$('#fabMenu').hidden && !e.target.closest('.fab-stack')) setFabMenu(false);
  });

  // Thin divider under the app bar once the page has scrolled.
  window.addEventListener('scroll', () => {
    $('#appBar').classList.toggle('scrolled', window.scrollY > 4);
  }, { passive: true });

  // Selection bar
  $('#selClose').addEventListener('click', clearSelection);
  $('#selPin').addEventListener('click', () => {
    const pin = !selectedNotes().every((n) => n.pinned);
    applyToSelected((n) => { n.pinned = pin; });
  });
  $('#selArchive').addEventListener('click', () => {
    const notes = selectedNotes();
    const mode = bulkArchiveMode(notes);
    selected.clear();
    archiveNotes(notes, mode === 'archive');
  });
  $('#selTrash').addEventListener('click', deleteSelected);
  $('#selRestore').addEventListener('click', () => applyToSelected((n) => { n.trashed = false; }));
  $('#selAll').addEventListener('click', () => {
    for (const n of visibleNotes()) selected.add(n.id);
    renderAll();
  });
  $('#edUncheck').addEventListener('click', () => {
    $('#edBody').querySelectorAll('.checkline.checked').forEach((line) => line.classList.remove('checked'));
    commitEditor();
  });
  document.addEventListener('pointerup', () => setTimeout(() => { pressFired = false; }, 300));

  // Confirmation dialog
  $('#confYes').addEventListener('click', () => $('#confirm').close('yes'));
  $('#confNo').addEventListener('click', () => $('#confirm').close('no'));

  // Editor
  $('#editor').addEventListener('close', onEditorClosed);
  $('#edClose').addEventListener('click', () => $('#editor').close());
  $('#edDone').addEventListener('click', () => $('#editor').close());
  $('#edPin').addEventListener('click', () => {
    const n = cur(); if (!n) return;
    n.pinned = !n.pinned; commitEditor(); renderEditorMeta(n);
  });
  $('#edArchive').addEventListener('click', () => {
    const n = cur(); if (!n) return;
    commitEditor(); // typing not yet saved is its own edit, which Undo leaves alone
    const was = beforeArchive(n);
    n.archived = !n.archived;
    commitEditor();
    // Undo is for Archive only, and not for a blank new note, which is discarded as the editor closes.
    const items = n.archived && !(editingIsNew && isBlank(n)) ? [{ id: n.id, was, stamp: n.updatedAt }] : [];
    $('#editor').close();
    offerArchiveUndo(items);
  });
  $('#edTrash').addEventListener('click', async () => {
    const id = editingId;
    if (!cur()) return;
    const ok = await askConfirm('Delete note?', 'This note moves to the trash. You can restore it from there.', 'Delete');
    // The note as it is now: a sync may have stored another copy of it while the dialog was open, and trashing the
    // copy the dialog was opened for would change nothing.
    const n = noteAfterConfirm(ok, id, editingId, data.notes);
    if (!n) return;
    n.trashed = true; commitEditor(); $('#editor').close();
  });
  $('#rmChip').addEventListener('click', () => openReminderDialog(-1));
  $('#rmSave').addEventListener('click', () => {
    applyReminderDialog(); $('#rmDialog').close();
  });
  $('#rmCancel').addEventListener('click', () => {
    $('#rmDialog').close(); // nothing is applied until Save
  });
  $('#edTitle').addEventListener('input', commitSoon);
  $('#edTitle').addEventListener('change', commitEditor);
  $('#edTitle').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    focusBodyEnd($('#edBody'));
  });
  $('#edBody').addEventListener('input', commitSoon);
  bindEditor($('#edBody'), commitSoon);

  // Hide the reminder row only while the on-screen keyboard is open while writing.
  const vv = window.visualViewport;
  const keyboardUp = () => !!vv && vv.height < window.innerHeight * 0.75;
  $('#edBody').addEventListener('focus', () => $('#editor').classList.toggle('kb-open', keyboardUp()));
  $('#edBody').addEventListener('blur', () => $('#editor').classList.remove('kb-open'));
  vv?.addEventListener('resize', () => {
    $('#editor').classList.toggle('kb-open', keyboardUp() && document.activeElement === $('#edBody'));
  });

  document.querySelectorAll('.tb[data-cmd]').forEach((b) => {
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the text selection
    b.addEventListener('click', () => {
      $('#edBody').focus();
      if (!b.dataset.cmd.startsWith('insert')) breakWordAtCaret($('#edBody'));
      document.execCommand(b.dataset.cmd);
      syncStyleButtons();
      commitSoon();
    });
  });
  document.addEventListener('selectionchange', () => { if ($('#editor').open) syncStyleButtons(); });
  $('#edBody').addEventListener('input', syncStyleButtons);
  $('#tbCheck').addEventListener('mousedown', (e) => e.preventDefault());
  $('#tbCheck').addEventListener('click', () => {
    toggleChecklist($('#edBody'));
    syncUncheckButton();
    commitSoon();
  });

  // "Every 0" becomes 1. Added first, so the preview below reads the corrected number.
  $('#rmInterval').addEventListener('change', (e) => { e.target.value = clampInt(e.target.value, 1, 99, 1); });
  $('#rmMonthDayInput').addEventListener('change', () => { rmEdited.monthDay = true; });
  $('#rmMonth').addEventListener('change', () => { rmEdited.month = true; });
  ['#rmOn', '#rmDate', '#rmTime', '#rmAllDay', '#rmFreq', '#rmInterval', '#rmMonthDayInput', '#rmMonth']
    .forEach((sel) => $(sel).addEventListener('change', () => {
      // Closing the picker moves focus off its field, which fires this change: with the picker closed there is nothing to apply.
      if (!$('#rmDialog').open) return;
      // A new date or a first repeat takes the weekday, day of the month and month from the date, unless set by hand.
      if (sel === '#rmDate' || sel === '#rmFreq') applyDateDefaults();
      syncReminderControls();
      commitEditor();
    }));

  // Settings
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#setClose').addEventListener('click', () => $('#settings').close());
  $('#syncProvider').addEventListener('change', showProviderFields);
  $('#saveSettings').addEventListener('click', async () => {
    const tokenFailed = await commitSettings();
    // On a restored phone with only one of the two secrets entered, say what is still missing, not "saved".
    const blocked = syncBlockedText(syncConfig, syncPassword, tokenState.unreadable);
    if (tokenFailed) setStatus(TOKEN_NOT_SAVED_TEXT, true);
    else if (blocked) setStatus(blocked, true);
    else setStatus('Settings saved.');
    syncPending = true; // settings are provided: sync now, then on every save
    flushAutoSync();
    $('#settings').close();
  });
  $('#syncNow').addEventListener('click', async () => {
    await commitSettings();
    runSync();
  });
  // An empty token field keeps the saved token (so it cannot be wiped by accident): this is the way to remove it.
  $('#forgetToken').addEventListener('click', async () => {
    syncConfig = { ...syncConfig, github: { ...(syncConfig.github || {}), token: '' } };
    $('#ghToken').value = '';
    // Removes the Keystore copy and rewrites the settings without any plain copy of the token.
    const res = await forgetToken({ cfg: syncConfig, state: tokenState });
    tokenState = res.state;
    refreshTokenField();
    showTokenNote('');
    if (res.cleared && res.written) setStatus('Saved token removed. Enter it again to sync.');
    else setStatus('The saved token could not be fully removed. Try again.', true);
  });
  // An empty password field is ignored when saving (so it cannot wipe the password by accident): this is the way to clear it.
  $('#forgetPassword').addEventListener('click', async () => {
    syncPassword = '';
    $('#syncPassword').value = '';
    await clearSyncPassword();
    setStatus('Saved password removed. Enter it again to sync.');
  });
  $('#updCheck').addEventListener('click', () => runUpdateCheck(false));
  $('#updInstall').addEventListener('click', runUpdateInstall);
  $('#importBtn').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', runImport);
  $('#notifyBtn').addEventListener('click', async () => {
    if (isNative()) await LN()?.requestPermissions?.();
    else if ('Notification' in window) await Notification.requestPermission();
    refreshNotifyButton();
  });
  $('#testNotifyBtn').addEventListener('click', sendTestNotification);
  $('#exactBtn').addEventListener('click', async () => {
    // Opens the system screen for "Alarms & reminders". The user switches it on there.
    await LN()?.changeExactNotificationSetting?.().catch(() => null);
    refreshExactRow();
    refreshNotifyButton();
  });
  // Coming back from system settings: show the current state.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && isNative()) refreshNotifyButton();
  });
}

// Shows one test notification about 5 seconds from now, on the same channel reminders use.
// It is not saved in the notes and does not change any permission. It needs notifications to be allowed already.
async function sendTestNotification() {
  const hint = $('#testNotifyHint');
  if (isNative()) {
    const ln = LN();
    if (!ln) { hint.textContent = 'Notifications are not available in this build.'; return; }
    const perm = await ln.checkPermissions?.().catch(() => null);
    if (perm?.display !== 'granted') {
      hint.textContent = 'Allow notifications first, then try again.';
      refreshNotifyButton();
      return;
    }
    try {
      await channelsReady;
      testNotifId = notifId(`test|${Date.now()}`); // a reschedule must not cancel it before it shows
      await ln.schedule({ notifications: [{
        id: testNotifId,
        title: 'Reminders test',
        body: 'Notifications are working.',
        schedule: { at: new Date(Date.now() + 5000) },
        isExactNotification: await exactAlarmsGranted(ln), // the same timing real reminders get
        channelId: 'reminders',
      }] });
      hint.textContent = 'Test sent. It should appear in about 5 seconds.';
    } catch (err) {
      console.warn('Test notification failed', err);
      hint.textContent = 'Could not send the test notification.';
    }
    return;
  }
  if (!('Notification' in window)) { hint.textContent = 'Notifications are not supported in this browser.'; return; }
  if (Notification.permission !== 'granted') {
    hint.textContent = 'Allow notifications first, then try again.';
    return;
  }
  setTimeout(() => new Notification('Reminders test', { body: 'Notifications are working.' }), 5000);
  hint.textContent = 'Test sent. It should appear in about 5 seconds.';
}

// Google Takeout import: reads the chosen zip or JSON files on this phone only.
async function runImport(e) {
  const picked = [...(e.target.files || [])];
  e.target.value = ''; // allow choosing the same file again
  if (!picked.length) return;
  const status = $('#importStatus');
  status.textContent = 'Reading the file…';
  try {
    const files = [];
    for (const f of picked) {
      if (f.name.toLowerCase().endsWith('.zip')) {
        const entries = await readZipEntries(await f.arrayBuffer(), takeoutEntryWanted);
        files.push(...Object.entries(entries).map(([name, text]) => ({ name, text })));
      } else {
        files.push({ name: f.name, text: await f.text() });
      }
    }
    const { notes, counts } = notesFromFiles(files);
    if (!notes.length) {
      const left = counts.expired ? ` ${counts.expired} past tasks were left out.` : '';
      status.textContent = `Nothing new to import.${left} Choose the Takeout .zip or its Keep and Tasks JSON files if you expected notes.`;
      return;
    }
    const { added, skipped } = addImported(data, notes);
    if (added) {
      save(); // stored and synced like any other change
      renderAll();
    }
    const expired = counts.expired ? ` ${counts.expired} past tasks were left out.` : '';
    status.textContent = `Added ${added} notes (${counts.keep} from Keep, ${counts.tasks} tasks). ${skipped} were already imported, so skipped.${expired}`;
  } catch (err) {
    status.textContent = err.message || 'The import failed.';
  }
}

async function init() {
  hydrateIcons();
  buildWeekdays();
  buildMonths();
  // If browser storage was emptied but the native copy of the settings survived, bring it back. That copy is excluded
  // from backups, so after a restore onto a new phone owner and repo come back only if the WebView data was restored.
  if (await restoreSyncConfigIfMissing()) syncConfig = loadSyncConfig();
  // The token comes from the Keystore. A plain-text copy left by an older version is moved there first, then deleted.
  // After a restore onto another phone nothing can be decrypted, so the token is blank and the user types it again.
  // If the Keystore cannot be read at all, nothing is touched and the read is tried again when the app is opened.
  applyStartupToken(await loadSyncTokenAtStartup());
  syncPassword = await loadSyncPassword(); // from the Keystore, so syncing works without retyping
  wire();
  applyThemeIcon();
  renderAll();
  setStatus(initialStatus());
  checkDueReminders();
  setInterval(checkDueReminders, 20000);
  if (isNative()) initNative();
  // Opening the app pulls changes that other devices saved to the repo.
  syncPending = true;
  flushAutoSync();
}

init();
