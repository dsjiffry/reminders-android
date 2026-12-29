// Tests for the fixes from the code review and the security test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanInto } from '../js/sanitize.js';
import { mergeData, normalizeNote, normalizeNotes, loadLocal, emptyData } from '../js/model.js';
import { encryptJson, decryptJson, MIN_ITERATIONS, MAX_ITERATIONS } from '../js/crypto.js';
import {
  matchesQuery, showsArchivedChip, bulkArchiveMode, backAction, repeatFieldsFromDate, firstOccurrence,
  planAlarms, reminderStatus, MAX_ALARMS, ALARM_HORIZON_DAYS, alarmPlanKey, noteFingerprint, remindersKey, repeatEdits,
} from '../js/ui-logic.js';
import { nextOccurrence } from '../js/recurrence.js';

// ---------- sanitizer (a fake DOM: elements are { type: 1, tag, cls, kids }) ----------

const el = (tag, kids = [], extra = {}) => ({ type: 1, tag, cls: extra.cls || [], kids, ...extra });
const tx = (s) => ({ type: 3, text: s });
const fakeDom = {
  type: (n) => n.type,
  tag: (n) => n.tag,
  children: (n) => n.kids, // never n.childNodes: that is what DOM clobbering overwrites
  text: (n) => n.text,
  classes: (n) => n.cls,
  create: (tag) => ({ type: 1, tag: tag.toUpperCase(), cls: [], kids: [] }),
  createText: (s) => ({ type: 3, text: s }),
  setClass: (e, s) => { e.cls = s.split(' '); e.classAttr = s; },
  append: (p, c) => p.kids.push(c),
};
const show = (n) => (n.type === 3 ? n.text : `<${n.tag.toLowerCase()}${n.classAttr ? ` class="${n.classAttr}"` : ''}>${n.kids.map(show).join('')}</${n.tag.toLowerCase()}>`);
const clean = (root) => { const out = el('DIV'); cleanInto(root, out, fakeDom); return out.kids.map(show).join(''); };

test('sanitizer: the form + clobbered childNodes payload keeps its text but nothing active', () => {
  const evil = el('DIV', [
    el('FORM', [tx('kept'), el('IMG', [], { onerror: 'alert(1)' }), el('INPUT', [], { name: 'childNodes' }), el('INPUT', [], { name: 'childNodes' })],
      { childNodes: 'clobbered', attributes: 'clobbered', onclick: 'alert(1)' }),
    tx('after'),
  ]);
  const html = clean(el('BODY', [evil]));
  assert.equal(html, '<div><div>kept</div>after</div>');
  assert.ok(!/onerror|onclick|alert|clobbered/.test(html));
});

test('sanitizer: an allowed tag is copied without attributes (an onclick on <b> does not survive)', () => {
  const b = el('B', [tx('hi')], { onclick: 'alert(1)', attributes: 'clobbered', cls: ['checked', 'evil'] });
  assert.equal(clean(el('BODY', [b])), '<b class="checked">hi</b>');
});

test('sanitizer: dangerous elements are dropped with their content', () => {
  for (const tag of ['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'TEMPLATE', 'INPUT', 'SELECT', 'BUTTON', 'TEXTAREA', 'IMG']) {
    assert.equal(clean(el('BODY', [tx('a'), el(tag, [tx('x')]), tx('b')])), 'ab', tag);
  }
});

test('sanitizer: text in form, fieldset, dialog, slot, output and math is kept', () => {
  for (const tag of ['FORM', 'FIELDSET', 'DIALOG']) {
    assert.equal(clean(el('BODY', [tx('a'), el(tag, [tx('x')]), tx('b')])), 'a<div>x</div>b', tag);
  }
  for (const tag of ['SLOT', 'OUTPUT', 'MATH']) {
    assert.equal(clean(el('BODY', [tx('a'), el(tag, [tx('x')], { onclick: 'alert(1)' }), tx('b')])), 'axb', tag);
  }
});

test('sanitizer: drag handles are never kept', () => {
  assert.equal(clean(el('BODY', [el('SPAN', [tx('g')], { cls: ['grip'] }), tx('t')])), 't');
});

test('sanitizer: headings, table cells and other blocks become div, so line breaks survive', () => {
  const html = clean(el('BODY', [el('H1', [tx('Title')]), el('TABLE', [el('TR', [el('TD', [tx('a')]), el('TD', [tx('b')])])]), el('BLOCKQUOTE', [tx('q')])]));
  assert.equal(html, '<div>Title</div><div><div><div>a</div><div>b</div></div></div><div>q</div>');
});

test('sanitizer: unknown inline tags are unwrapped, and checklist classes stay', () => {
  const html = clean(el('BODY', [el('FONT', [tx('x')]), el('DIV', [el('SPAN', [], { cls: ['box'] }), el('SPAN', [tx('t')], { cls: ['check-text'] })], { cls: ['checkline', 'checked'] })]));
  assert.equal(html, 'x<div class="checkline checked"><span class="box"></span><span class="check-text">t</span></div>');
});

// ---------- model: normalizing, prototype pollution, device-only fields ----------

test('normalizeNote forces types and defaults', () => {
  const n = normalizeNote({ id: 'a', title: { x: 1 }, body: 5, updatedAt: 1700000000000, reminders: [null, { date: 'bad' }, { date: '2026-12-01', time: '25:99', repeat: 'x' }] }, 'a');
  assert.equal(n.title, '');
  assert.equal(n.body, '5');
  assert.equal(n.updatedAt, new Date(1700000000000).toISOString());
  assert.equal(n.reminders.length, 1);
  assert.equal(n.reminders[0].time, null);
  assert.equal(n.reminders[0].repeat.freq, 'none');
  assert.equal(typeof n.createdAt, 'string');
});

test('a missing updatedAt does not throw in a sort', () => {
  const notes = normalizeNotes({ a: { title: 'x' }, b: { updatedAt: '2026-01-01T00:00:00Z', title: {} } });
  const sorted = Object.values(notes).sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
  assert.equal(sorted.length, 2);
  assert.equal(sorted[0].id, 'b');
});

test('normalizeNote drops things that are not notes', () => {
  assert.equal(normalizeNote(null, 'a'), null);
  assert.equal(normalizeNote('x', 'a'), null);
  assert.equal(normalizeNote({}, '__proto__'), null);
  assert.deepEqual(Object.keys(normalizeNotes({ a: 1, b: { title: 'ok' } })), ['b']);
});

test('mergeData ignores __proto__ and constructor keys and does not pollute Object.prototype', () => {
  const evilNotes = JSON.parse('{"__proto__":{"id":"p","title":"x","polluted":true},"constructor":{"id":"c","title":"y"},"ok":{"id":"ok","title":"fine","updatedAt":"2026-01-01T00:00:00Z"}}');
  const merged = mergeData(emptyData(), { version: 1, notes: evilNotes });
  assert.deepEqual(Object.keys(merged.notes), ['ok']);
  assert.equal(Object.getPrototypeOf(merged.notes), Object.prototype);
  assert.equal(({}).polluted, undefined);
  const other = mergeData({ version: 1, notes: evilNotes }, emptyData());
  assert.deepEqual(Object.keys(other.notes), ['ok']);
  // "constructor" on one side only is not a note on the other side
  const m3 = mergeData({ notes: { ok: { id: 'ok', title: 'a', updatedAt: 'T1' } } }, { notes: { ok: { id: 'ok', title: 'b', updatedAt: 'T2' } } });
  assert.deepEqual(Object.keys(m3.notes), ['ok']);
});

test('mergeData accepts malformed input without throwing', () => {
  assert.deepEqual(mergeData(emptyData(), null).notes, {});
  assert.deepEqual(mergeData({ notes: 'x' }, { notes: [] }).notes, {});
});

test('a device-only notifiedFor difference is not a conflict', () => {
  const base = { id: 'n', title: 'T', body: 'b', updatedAt: 'T1', reminders: [{ id: 'r', date: '2026-12-01', time: '09:00', repeat: { freq: 'none' }, notifiedFor: null }] };
  const x = { ...JSON.parse(JSON.stringify(base)), vv: { A: 2, B: 1 } };
  const y = { ...JSON.parse(JSON.stringify(base)), vv: { A: 1, B: 2 } };
  x.reminders[0].notifiedFor = '2026-12-01T09:00:00.000Z';
  const merged = mergeData({ notes: { n: x } }, { notes: { n: y } });
  assert.equal(Object.keys(merged.notes).length, 1, 'no conflict copy');
});

test('loadLocal normalizes stored notes', () => {
  globalThis.localStorage = { getItem: () => JSON.stringify({ version: 1, notes: { a: { title: { x: 1 } }, '__proto__': 5 } }), setItem() {} };
  try {
    const data = loadLocal();
    assert.equal(data.notes.a.title, '');
    assert.equal(typeof data.notes.a.updatedAt, 'string');
  } finally {
    delete globalThis.localStorage;
  }
});

// ---------- sync file limits ----------

test('decryptJson refuses a sync file with an unsafe iteration count', async () => {
  const good = JSON.parse(await encryptJson({ notes: {} }, 'pw'));
  for (const iterations of [1, MIN_ITERATIONS - 1, MAX_ITERATIONS + 1, 'x', 1e12]) {
    await assert.rejects(decryptJson(JSON.stringify({ ...good, iterations }), 'pw'), /unsafe encryption settings/);
  }
  assert.deepEqual(await decryptJson(JSON.stringify(good), 'pw'), { notes: {} });
});

test('decryptJson refuses a file that is far too large', async () => {
  await assert.rejects(decryptJson('x'.repeat(51 * 1024 * 1024), 'pw'), /not a reminders sync file/);
});

// ---------- search ----------

test('matchesQuery collapses all white space, including non-breaking spaces', () => {
  assert.equal(matchesQuery('milk\u00a0and\n\nbread', 'milk and bread'), true);
  assert.equal(matchesQuery('milk and bread', 'milk\u00a0 and'), true);
  assert.equal(matchesQuery('mi\u200blk', 'milk'), true);
  assert.equal(matchesQuery('abc', '  '), true);
  assert.equal(matchesQuery('abc', 'abd'), false);
});

test('the Archived chip shows in every list except the Archive, and in the Archive while searching', () => {
  const base = { archived: true, trashed: false };
  assert.equal(showsArchivedChip({ ...base, view: 'notes', searching: false }), true);
  assert.equal(showsArchivedChip({ ...base, view: 'archive', searching: false }), false);
  assert.equal(showsArchivedChip({ ...base, view: 'archive', searching: true }), true);
  assert.equal(showsArchivedChip({ archived: false, trashed: false, view: 'notes', searching: true }), false);
  assert.equal(showsArchivedChip({ ...base, trashed: true, view: 'trash', searching: true }), false);
});

// ---------- bulk archive and Back ----------

test('bulk archive becomes unarchive when every selected note is archived', () => {
  assert.equal(bulkArchiveMode([{ archived: true }, { archived: true }]), 'unarchive');
  assert.equal(bulkArchiveMode([{ archived: true }, { archived: false }]), 'archive');
  assert.equal(bulkArchiveMode([{ archived: false }]), 'archive');
  assert.equal(bulkArchiveMode([]), 'archive');
});

test('Back closes the top layer first', () => {
  const all = { dialogOpen: true, menuOpen: true, drawerOpen: true, selecting: true, searching: true, view: 'archive', filter: 'all' };
  const order = [];
  const state = { ...all };
  for (let i = 0; i < 8; i++) {
    const a = backAction(state);
    order.push(a);
    if (a === 'dialog') state.dialogOpen = false;
    else if (a === 'menu') state.menuOpen = false;
    else if (a === 'drawer') state.drawerOpen = false;
    else if (a === 'selection') state.selecting = false;
    else if (a === 'search') state.searching = false;
    else if (a === 'view') { state.view = 'notes'; state.filter = 'all'; }
    else break;
  }
  assert.deepEqual(order, ['dialog', 'menu', 'drawer', 'selection', 'search', 'view', 'exit']);
  assert.equal(backAction({ ...all, dialogOpen: false, menuOpen: false, drawerOpen: false, selecting: false, searching: false, view: 'notes', filter: 'reminders' }), 'view');
});

// ---------- reminder picker ----------

test('repeatFieldsFromDate gives the weekday, day and month of a date', () => {
  assert.deepEqual(repeatFieldsFromDate('2026-12-30'), { weekday: 3, monthDay: 30, month: 12 });
  assert.equal(repeatFieldsFromDate(''), null);
  assert.equal(repeatFieldsFromDate('nope'), null);
});

test('firstOccurrence is the first day the repeat really hits', () => {
  // 2026-12-30 is a Wednesday; weekly on Monday starts on Mon 2027-01-04
  const r = { date: '2026-12-30', time: '09:00', repeat: { freq: 'weekly', interval: 1, weekdays: [1] } };
  assert.equal(firstOccurrence(r).getTime(), new Date(2027, 0, 4, 9, 0).getTime());
  const plain = { date: '2026-12-30', time: null, repeat: { freq: 'none' } };
  assert.equal(firstOccurrence(plain).getTime(), new Date(2026, 11, 30, 9, 0).getTime());
  const weeklyOnDay = { date: '2026-12-30', time: '10:00', repeat: { freq: 'weekly', interval: 1, weekdays: [3] } };
  assert.equal(firstOccurrence(weeklyOnDay).getTime(), new Date(2026, 11, 30, 10, 0).getTime());
});

// ---------- reminder display ----------

test('an all-day reminder is not overdue later on the same day', () => {
  const r = { id: 'r', date: '2026-12-29', time: null, repeat: { freq: 'none' }, doneThrough: null };
  assert.equal(reminderStatus(r, new Date(2026, 11, 29, 9, 0)).kind, 'upcoming');
  assert.equal(reminderStatus(r, new Date(2026, 11, 29, 23, 59)).kind, 'upcoming');
  assert.equal(reminderStatus(r, new Date(2026, 11, 30, 0, 1)).kind, 'overdue');
  const timed = { ...r, time: '09:00' };
  assert.equal(reminderStatus(timed, new Date(2026, 11, 29, 9, 30)).kind, 'overdue');
  assert.equal(reminderStatus({ ...r, doneThrough: new Date(2026, 11, 29, 9, 0).toISOString() }, new Date(2026, 11, 29, 12, 0)).kind, 'done');
});

// ---------- alarm planning ----------

const noteWith = (id, reminders) => ({ id, title: id, body: '', trashed: false, deletedAt: null, reminders });
const daily = (id) => ({ id, date: '2026-12-01', time: '09:00', repeat: { freq: 'daily', interval: 1, weekdays: [] }, doneThrough: null });
const once = (id, date) => ({ id, date, time: '09:00', repeat: { freq: 'none' }, doneThrough: null });
const NOW = new Date(2026, 11, 29, 12, 0);

test('planAlarms never goes past the limit and keeps the soonest, sorted', () => {
  const notes = Array.from({ length: 20 }, (_, i) => noteWith(`n${i}`, [daily(`r${i}`)]));
  const plan = planAlarms(notes, NOW, { limit: 100 });
  assert.equal(plan.length, 100);
  for (let i = 1; i < plan.length; i++) assert.ok(plan[i - 1].at <= plan[i].at);
  assert.ok(planAlarms(notes, NOW).length <= MAX_ALARMS);
});

test('one daily reminder gets far more than ten alarms, but no more than 60', () => {
  const plan = planAlarms([noteWith('a', [daily('r')])], NOW);
  assert.equal(plan.length, 60);
});

test('a one-off reminder is not dropped when daily reminders fill the cap', () => {
  const notes = Array.from({ length: 45 }, (_, i) => noteWith(`d${i}`, [daily(`r${i}`)]));
  notes.push(noteWith('once', [once('x', '2027-01-18')])); // 20 days out
  const plan = planAlarms(notes, NOW);
  assert.equal(plan.length, MAX_ALARMS);
  assert.ok(plan.some((p) => p.note.id === 'once'));
});

test('past and done one-off reminders take no slot', () => {
  const past = once('p', '2026-12-01');
  const done = { ...once('d', '2027-02-01'), doneThrough: new Date(2027, 2, 1).toISOString() };
  const plan = planAlarms([noteWith('a', [past, done, daily('r')])], NOW, { limit: 10 });
  assert.equal(plan.length, 10);
  assert.ok(plan.every((p) => p.reminderId === 'r'));
});

test('nothing is planned past the time horizon', () => {
  const plan = planAlarms([noteWith('a', [once('far', '2028-06-01'), once('near', '2027-06-01'), daily('r')])], NOW);
  const end = NOW.getTime() + ALARM_HORIZON_DAYS * 86400000;
  assert.ok(plan.every((p) => p.at.getTime() <= end));
  assert.ok(plan.some((p) => p.reminderId === 'near') && !plan.some((p) => p.reminderId === 'far'));
  const yearly = { id: 'y', date: '2020-01-05', time: '09:00', repeat: { freq: 'yearly', interval: 1, weekdays: [] }, doneThrough: null };
  assert.equal(planAlarms([noteWith('b', [yearly])], NOW).length, 1);
});

test('other repeats get fewer alarms than daily', () => {
  const weekly = { id: 'w', date: '2026-12-01', time: '09:00', repeat: { freq: 'weekly', interval: 1, weekdays: [2] }, doneThrough: null };
  const monthly = { id: 'm', date: '2026-12-01', time: '09:00', repeat: { freq: 'monthly', interval: 1, weekdays: [] }, doneThrough: null };
  assert.equal(planAlarms([noteWith('a', [weekly])], NOW).length, 30);
  assert.equal(planAlarms([noteWith('a', [monthly])], NOW).length, 12); // a year holds 12
});

test('alarmPlanKey changes with the ids, texts and exact flag only', () => {
  const l = [{ id: 1, title: 't', body: 'b', schedule: { at: new Date() } }];
  assert.equal(alarmPlanKey(l, true), alarmPlanKey([{ ...l[0], schedule: { at: new Date(1) } }], true));
  assert.notEqual(alarmPlanKey(l, true), alarmPlanKey(l, false));
  assert.notEqual(alarmPlanKey(l, true), alarmPlanKey([{ ...l[0], title: 'u' }], true));
  assert.notEqual(alarmPlanKey(l, true), alarmPlanKey([{ ...l[0], id: 2 }], true));
  assert.notEqual(alarmPlanKey(l, true), alarmPlanKey([], true));
});

// ---------- comparing notes ----------

test('a reminder differing only by notifiedFor or key order is not an edit', () => {
  const a = { date: '2026-12-30', time: '09:00', repeat: { freq: 'none', interval: 1 }, doneThrough: null };
  const b = { doneThrough: null, repeat: { interval: 1, freq: 'none' }, time: '09:00', date: '2026-12-30', notifiedFor: null };
  const c = { ...a, notifiedFor: '2026-12-30T09:00:00.000Z' };
  assert.equal(remindersKey([a]), remindersKey([b]));
  assert.equal(remindersKey([a]), remindersKey([c]));
  assert.notEqual(remindersKey([a]), remindersKey([{ ...a, time: '10:00' }]));
  assert.notEqual(remindersKey([a]), remindersKey([{ ...a, repeat: { freq: 'daily', interval: 1 } }]));
  assert.equal(remindersKey(undefined), remindersKey([]));
  const n = { title: 't', body: 'x', color: 'default', pinned: false, archived: false, trashed: false };
  assert.equal(noteFingerprint({ ...n, reminders: [a] }), noteFingerprint({ ...n, reminders: [b] }));
  assert.notEqual(noteFingerprint({ ...n, reminders: [a] }), noteFingerprint({ ...n, reminders: [] }));
  assert.equal(noteFingerprint({ ...n, body: 'x\u200b' }), noteFingerprint(n));
});

test('normalizing a note adds notifiedFor but does not change its fingerprint', () => {
  const rem = { id: 'r', date: '2026-12-30', time: '09:00', repeat: { freq: 'none', interval: 1, weekdays: [] }, doneThrough: null };
  const note = normalizeNote({ id: 'a', title: 't', body: 'b', reminders: [{ ...rem }] }, 'a');
  assert.equal(note.reminders[0].notifiedFor, null);
  assert.equal(noteFingerprint(note), noteFingerprint({ ...note, reminders: [rem] }));
  assert.equal(noteFingerprint(note), noteFingerprint(normalizeNote(JSON.parse(JSON.stringify(note)), 'a')));
});

// ---------- the reminder picker ----------

test('repeatEdits: a repeat field is hand-edited only if the saved frequency uses it', () => {
  const base = new Date(2026, 11, 30); // a Wednesday, 30 December
  // an imported Tasks reminder stores weekdays [1] but is monthly: nothing was edited by hand
  assert.deepEqual(repeatEdits({ freq: 'monthly', weekdays: [1], monthDay: 30 }, base), { weekdays: false, monthDay: false, month: false });
  assert.deepEqual(repeatEdits({ freq: 'daily', weekdays: [1], monthDay: 5, month: 3 }, base), { weekdays: false, monthDay: false, month: false });
  assert.deepEqual(repeatEdits({ freq: 'weekly', weekdays: [1, 3] }, base), { weekdays: true, monthDay: false, month: false });
  assert.equal(repeatEdits({ freq: 'weekly', weekdays: [3] }, base).weekdays, false); // what the date implies
  assert.deepEqual(repeatEdits({ freq: 'monthly', monthDay: 15, month: 3 }, base), { weekdays: false, monthDay: true, month: false });
  assert.deepEqual(repeatEdits({ freq: 'yearly', monthDay: 15, month: 3 }, base), { weekdays: false, monthDay: true, month: true });
  assert.deepEqual(repeatEdits(undefined, base), { weekdays: false, monthDay: false, month: false });
});

test('one-off reminders are all kept; repeating ones share the rest', () => {
  const notes = [noteWith('a', [daily('r1')]), noteWith('b', [once('r2', '2027-03-01')]), noteWith('c', [once('r3', '2027-06-01')])];
  const plan = planAlarms(notes, NOW, { limit: 50 });
  assert.equal(plan.length, 50);
  // each one-off keeps its slot, the daily reminder gets the other 48
  assert.ok(plan.some((p) => p.note.id === 'b') && plan.some((p) => p.note.id === 'c'));
  assert.equal(plan.filter((p) => p.note.id === 'a').length, 48);
  assert.equal(plan.filter((p) => p.note.id === 'a').length + 2, plan.length);
});

test('trashed notes get no alarms', () => {
  const n = noteWith('a', [daily('r')]);
  n.trashed = true;
  assert.equal(planAlarms([n], NOW).length, 0);
});

test('nextOccurrence import still works (sanity)', () => {
  assert.ok(nextOccurrence(daily('r'), NOW) > NOW);
});

// ---------- widget notes ----------

test('pickWidgetNotes keeps notes that have a widget even when they are old', async () => {
  const { pickWidgetNotes } = await import('../js/widget.js');
  const notes = Array.from({ length: 150 }, (_, i) => ({ id: `n${i}`, updatedAt: `2026-01-${String(1 + (i % 28)).padStart(2, '0')}T00:00:${String(i % 60).padStart(2, '0')}Z`, archived: false, trashed: false, deletedAt: null }));
  notes[0].updatedAt = '2000-01-01T00:00:00Z'; // the oldest of all
  const out = pickWidgetNotes(notes, ['n0']);
  assert.equal(out.length, 101);
  assert.ok(out.some((n) => n.id === 'n0'));
  assert.equal(pickWidgetNotes(notes, []).length, 100);
  // trashed or deleted notes are never sent, widget or not
  notes[0].trashed = true;
  assert.ok(!pickWidgetNotes(notes, ['n0']).some((n) => n.id === 'n0'));
  // an archived note with a widget is kept; an archived note without one is not
  const arch = [{ id: 'a', updatedAt: '2026-01-01T00:00:00Z', archived: true }, { id: 'b', updatedAt: '2026-01-02T00:00:00Z', archived: true }];
  assert.deepEqual(pickWidgetNotes(arch, ['a']).map((n) => n.id), ['a']);
});

// ---------- the page ----------

test('index.html has a Content-Security-Policy and no inline script', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] || '';
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /connect-src 'self' https:\/\/api\.github\.com;/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    assert.match(m[1], /\bsrc="/, 'every script has a src');
    assert.equal(m[2].trim(), '', 'no inline script body');
  }
});

test('the sync password wording says it is stored in the Keystore', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(!/never stored/.test(html));
  assert.match(html, /Keystore/);
});
