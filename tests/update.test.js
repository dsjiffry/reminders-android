import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVersion, isNewer } from '../js/update.js';

test('parseVersion accepts v-prefixed and plain versions', () => {
  assert.deepEqual(parseVersion('v1.2.3'), [1, 2, 3]);
  assert.deepEqual(parseVersion('1.10.0'), [1, 10, 0]);
  assert.equal(parseVersion('latest'), null);
  assert.equal(parseVersion('1.2'), null);
});

test('isNewer compares numerically, not as text', () => {
  assert.equal(isNewer('v1.10.0', '1.9.9'), true);
  assert.equal(isNewer('v1.0.1', '1.0.0'), true);
  assert.equal(isNewer('v1.0.0', '1.0.0'), false);
  assert.equal(isNewer('v0.9.0', '1.0.0'), false);
  assert.equal(isNewer('garbage', '1.0.0'), false);
});
