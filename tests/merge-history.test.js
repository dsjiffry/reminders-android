import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeData, emptyData, compareVV, bumpVV } from '../js/model.js';
import { sameData } from '../js/sync.js';

const note = (id, over = {}) => ({
  id, title: 'T', body: '<p>b</p>', color: 'default', pinned: false, archived: false,
  trashed: false, reminder: null, notifiedFor: null, createdAt: '2026-11-28T10:00:00Z',
  updatedAt: '2026-11-28T10:00:00Z', deletedAt: null, vv: { A: 1 }, ...over,
});
const data = (...notes) => { const d = emptyData(); for (const n of notes) d.notes[n.id] = n; return d; };

test('compareVV recognises ahead, same and concurrent histories', () => {
  assert.equal(compareVV({ A: 2 }, { A: 1 }), 'x');
  assert.equal(compareVV({ A: 1 }, { A: 2, B: 1 }), 'y');
  assert.equal(compareVV({ A: 1 }, { A: 1 }), 'same');
  assert.equal(compareVV({ A: 2 }, { B: 1 }), 'concurrent');
});

test('a later edit that contains the other wins without a copy', () => {
  const local = data(note('n1', { vv: { A: 2 }, title: 'Newer' }));
  const remote = data(note('n1', { vv: { A: 1 }, title: 'Older' }));
  const merged = mergeData(local, remote);
  assert.equal(merged.notes.n1.title, 'Newer');
  assert.equal(Object.keys(merged.notes).length, 1);
});

test('concurrent edits keep the repo copy and save this device version as a conflict copy', () => {
  const local = data(note('n1', { vv: { A: 2 }, title: 'Phone edit' }));
  const remote = data(note('n1', { vv: { A: 1, B: 1 }, title: 'Tablet edit' }));
  const merged = mergeData(local, remote);
  assert.equal(merged.notes.n1.title, 'Tablet edit');
  const copies = Object.values(merged.notes).filter((n) => n.id !== 'n1');
  assert.equal(copies.length, 1);
  assert.equal(copies[0].title, 'Phone edit (conflict copy)');
  assert.deepEqual(merged.notes.n1.vv, { A: 2, B: 1 });
});

test('concurrent edits with identical content make no copy', () => {
  const local = data(note('n1', { vv: { A: 2 } }));
  const remote = data(note('n1', { vv: { B: 1 } }));
  const merged = mergeData(local, remote);
  assert.equal(Object.keys(merged.notes).length, 1);
});

test('a deletion that is concurrent with an edit keeps the edit as a copy', () => {
  const local = data(note('n1', { vv: { A: 2 }, title: 'Keep me' }));
  const remote = data(note('n1', { vv: { B: 1 }, title: '', deletedAt: '2026-11-28T12:00:00Z' }));
  const merged = mergeData(local, remote);
  assert.ok(merged.notes.n1.deletedAt);
  const copy = Object.values(merged.notes).find((n) => n.id !== 'n1');
  assert.equal(copy.title, 'Keep me (conflict copy)');
});

test('notes without history fall back to the newer updatedAt', () => {
  const local = data(note('n1', { vv: undefined, title: 'Old', updatedAt: '2026-11-28T10:00:00Z' }));
  const remote = data(note('n1', { vv: { B: 1 }, title: 'New', updatedAt: '2026-11-28T11:00:00Z' }));
  assert.equal(mergeData(local, remote).notes.n1.title, 'New');
});

test('bumpVV counts this device edits', () => {
  const n = note('n1', { vv: undefined });
  bumpVV(n); bumpVV(n);
  assert.equal(Object.values(n.vv).reduce((s, v) => s + v, 0), 2);
});

test('sameData ignores the per-device notifiedFor flag', () => {
  const a = emptyData();
  a.notes.n1 = { id: 'n1', title: 'Milk', vv: { A: 1 }, notifiedFor: '2026-11-28T10:00:00Z' };
  const b = JSON.parse(JSON.stringify(a));
  b.notes.n1.notifiedFor = null;
  assert.equal(sameData(a, b), true);
});
