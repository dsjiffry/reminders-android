import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planChecklineBackspace, isBlankLine } from '../js/editor.js';

test('Backspace on a blank checklist line with a line above removes it', () => {
  assert.equal(planChecklineBackspace({ blank: true, hasAbove: true, hasBelow: true }), 'remove-up');
  assert.equal(planChecklineBackspace({ blank: true, hasAbove: true, hasBelow: false }), 'remove-up');
});

test('Backspace on a blank first line with a line below removes it and keeps the list', () => {
  assert.equal(planChecklineBackspace({ blank: true, hasAbove: false, hasBelow: true }), 'remove-down');
});

test('Backspace on the only line, when blank, leaves a plain empty line', () => {
  assert.equal(planChecklineBackspace({ blank: true, hasAbove: false, hasBelow: false }), 'plain');
});

test('Backspace at the start of a text line joins its text onto the line above', () => {
  assert.equal(planChecklineBackspace({ blank: false, hasAbove: true, hasBelow: false }), 'merge');
  assert.equal(planChecklineBackspace({ blank: false, hasAbove: true, hasBelow: true }), 'merge');
});

test('Backspace at the start of the first text line deletes nothing', () => {
  assert.equal(planChecklineBackspace({ blank: false, hasAbove: false, hasBelow: true }), 'none');
  assert.equal(planChecklineBackspace({ blank: false, hasAbove: false, hasBelow: false }), 'none');
});

test('a line counts as blank when it holds only the placeholder or spaces', () => {
  assert.equal(isBlankLine(''), true);
  assert.equal(isBlankLine('\u200b'), true);
  assert.equal(isBlankLine(' \u200b  '), true);
  assert.equal(isBlankLine(undefined), true);
  assert.equal(isBlankLine('a'), false);
  assert.equal(isBlankLine('\u200bx'), false);
});
