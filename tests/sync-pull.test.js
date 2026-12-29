import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ghPull } from '../js/sync.js';
import { textToB64 } from '../js/crypto.js';

const cfg = { github: { owner: 'o', repo: 'r', path: 'sync/reminders.json', branch: 'main', token: 't' } };

function mockFetch(responses) {
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    const r = responses.shift();
    return {
      status: r.status ?? 200,
      ok: (r.status ?? 200) >= 200 && (r.status ?? 200) < 300,
      json: async () => r.json,
      text: async () => r.text ?? '',
    };
  };
  return calls;
}

test('404 means there is no remote file', async () => {
  mockFetch([{ status: 404 }]);
  assert.deepEqual(await ghPull(cfg), { text: null, meta: {} });
});

test('a small base64 file is decoded and the GET is never cached', async () => {
  const calls = mockFetch([{ json: { sha: 'abc', size: 5, encoding: 'base64', content: textToB64('hello') + '\n' } }]);
  const out = await ghPull(cfg);
  assert.equal(out.text, 'hello');
  assert.equal(out.meta.sha, 'abc');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.cache, 'no-store');
});

test('a large file (empty content, encoding none) is fetched raw, not treated as missing', async () => {
  const calls = mockFetch([
    { json: { sha: 'big', size: 2_000_000, encoding: 'none', content: '' } },
    { text: 'RAW TEXT' },
  ]);
  const out = await ghPull(cfg);
  assert.equal(out.text, 'RAW TEXT');
  assert.equal(out.meta.sha, 'big');
  assert.equal(calls.length, 2);
  assert.match(calls[1].opts.headers.Accept, /vnd\.github\.raw/);
  assert.equal(calls[1].opts.cache, 'no-store');
});

test('an empty body with size > 0 also triggers the raw read', async () => {
  const calls = mockFetch([{ json: { sha: 's', size: 10, encoding: 'base64', content: '' } }, { text: 'abc' }]);
  assert.equal((await ghPull(cfg)).text, 'abc');
  assert.equal(calls.length, 2);
});

test('a genuinely empty file keeps its sha so the next push can replace it', async () => {
  mockFetch([{ json: { sha: 'e', size: 0, encoding: 'base64', content: '' } }]);
  assert.deepEqual(await ghPull(cfg), { text: '', meta: { sha: 'e' } });
});

test('a failed raw read is an error, not "no remote file"', async () => {
  mockFetch([{ json: { sha: 'x', size: 9, encoding: 'none', content: '' } }, { status: 500 }]);
  await assert.rejects(() => ghPull(cfg), /GitHub read failed \(500\)/);
});

test('an empty raw read of a file that has content is an error, never "no remote file"', async () => {
  mockFetch([{ json: { sha: 'x', size: 2_000_000, encoding: 'none', content: '' } }, { text: '' }]);
  await assert.rejects(() => ghPull(cfg), /empty file/);
});

test('a folder at the sync path is an error', async () => {
  mockFetch([{ json: [{ name: 'a' }] }]);
  await assert.rejects(() => ghPull(cfg), /folder/);
});
