import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encryptJson, decryptJson } from '../js/crypto.js';
import { mergeData, emptyData, newNote } from '../js/model.js';

test('encrypt then decrypt round-trips', async () => {
  const obj = { version: 1, notes: { a: { id: 'a', title: 'Milk' } } };
  const text = await encryptJson(obj, 'correct horse');
  assert.ok(!text.includes('Milk'), 'plaintext must not appear in the encrypted file');
  assert.deepEqual(await decryptJson(text, 'correct horse'), obj);
});

test('wrong password is rejected', async () => {
  const text = await encryptJson({ notes: {} }, 'right');
  await assert.rejects(decryptJson(text, 'wrong'), /Wrong sync password/);
});

test('non-sync files are rejected', async () => {
  await assert.rejects(decryptJson('{"hello":1}', 'x'), /not a reminders sync file/);
});

test('merge keeps the newer copy of each note', () => {
  const older = newNote({ id: 'n1', title: 'old', updatedAt: '2026-01-01T00:00:00.000Z' });
  const newer = { ...older, title: 'new', updatedAt: '2026-01-02T00:00:00.000Z' };
  const a = { ...emptyData(), notes: { n1: older } };
  const b = { ...emptyData(), notes: { n1: newer, n2: newNote({ id: 'n2' }) } };
  const merged = mergeData(a, b);
  assert.equal(merged.notes.n1.title, 'new');
  assert.ok(merged.notes.n2);
});

test('a newer deletion tombstone wins over an older live note', () => {
  const live = newNote({ id: 'n1', updatedAt: '2026-01-01T00:00:00.000Z' });
  const dead = { ...live, deletedAt: '2026-01-03T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z' };
  const merged = mergeData({ ...emptyData(), notes: { n1: live } }, { ...emptyData(), notes: { n1: dead } });
  assert.ok(merged.notes.n1.deletedAt);
});
