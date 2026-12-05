// app.js is not imported by the other tests, so a syntax error there would only show on the phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

for (const file of ['../js/app.js', '../js/import.js', '../js/sync.js', '../js/model.js', '../js/editor.js', '../js/widget.js', '../js/ui-logic.js']) {
  test(`${file} parses`, () => {
    execFileSync(process.execPath, ['--check', fileURLToPath(new URL(file, import.meta.url))]);
    assert.ok(true);
  });
}
