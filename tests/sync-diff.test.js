import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameData } from '../js/sync.js';
import { mergeData, emptyData } from '../js/model.js';

test('sameData ignores key order', () => {
  assert.equal(sameData({ a: 1, b: { x: 2, y: 3 } }, { b: { y: 3, x: 2 }, a: 1 }), true);
});

test('sameData detects a changed note', () => {
  const a = emptyData();
  a.notes.n1 = { id: 'n1', title: 'Milk', updatedAt: '2026-11-28T10:00:00Z' };
  const b = JSON.parse(JSON.stringify(a));
  b.notes.n1.title = 'Eggs';
  assert.equal(sameData(a, b), false);
});

test('fresh install adopts the remote copy and needs no push', () => {
  const remote = emptyData();
  remote.notes.n1 = { id: 'n1', title: 'Milk', updatedAt: '2026-11-28T10:00:00Z' };
  const merged = mergeData(emptyData(), remote);
  assert.equal(sameData(merged, remote), true);
});

test('a local-only note means the merged copy differs from remote', () => {
  const remote = emptyData();
  const local = emptyData();
  local.notes.n2 = { id: 'n2', title: 'New', updatedAt: '2026-11-28T11:00:00Z' };
  const merged = mergeData(local, remote);
  assert.equal(sameData(merged, remote), false);
});
