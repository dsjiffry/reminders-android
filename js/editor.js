// Rich-text helpers for notes.
// Notes are stored as a small HTML subset: b, strong, i, em, u, ul, ol, li,
// div, p, br, span. Anything else is stripped, which keeps stored HTML safe.

import { cleanInto } from './sanitize.js';

const ZWSP = '\u200b';
const MARK = '\uE000'; // private-use character: marks a block edge inside plainPreview

// Read the DOM through the built-in getters, never through properties of the node itself: a form element
// answers to its own named fields first (<input name=childNodes> hides form.childNodes), so reading
// node.childNodes on untrusted markup can be made to return anything.
let getters = null; // looked up on first use: this file is also loaded by Node tests, which have no DOM
function domGetters() {
  if (getters) return getters;
  const get = (proto, name) => Object.getOwnPropertyDescriptor(proto, name).get;
  getters = {
    nodeType: get(Node.prototype, 'nodeType'),
    nodeName: get(Node.prototype, 'nodeName'),
    childNodes: get(Node.prototype, 'childNodes'),
    textContent: get(Node.prototype, 'textContent'),
    docBody: get(Document.prototype, 'body'),
    getAttr: Element.prototype.getAttribute,
  };
  return getters;
}

function domAdapter(doc) {
  const g = domGetters();
  return {
    type: (n) => g.nodeType.call(n),
    tag: (n) => g.nodeName.call(n).toUpperCase(),
    children: (n) => [...g.childNodes.call(n)],
    text: (n) => g.textContent.call(n),
    classes: (n) => (g.getAttr.call(n, 'class') || '').split(/\s+/).filter(Boolean),
    create: (tag) => doc.createElement(tag),
    createText: (s) => doc.createTextNode(s),
    setClass: (el, s) => el.setAttribute('class', s),
    append: (p, c) => p.appendChild(c),
  };
}

// The note HTML rebuilt from an allowlist (see sanitize.js). Safe to store and to show.
export function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html'); // inert: nothing runs
  const out = doc.createElement('div');
  cleanInto(domGetters().docBody.call(doc), out, domAdapter(doc));
  return out.innerHTML;
}

// Plain text for card previews and search. Checklists show ☐ / ☑ markers.
export function plainPreview(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  for (const line of doc.body.querySelectorAll('.checkline')) {
    line.prepend(doc.createTextNode(line.classList.contains('checked') ? '☑ ' : '☐ '));
  }
  for (const li of doc.body.querySelectorAll('li')) li.prepend(doc.createTextNode('• '));
  for (const br of doc.body.querySelectorAll('br')) br.replaceWith('\n');
  // A mark on both sides of every block, so "milk<div>bread</div>" is two lines, not "milkbread".
  // Touching marks (the end of one block, the start of the next) make one line break.
  for (const block of doc.body.querySelectorAll('div, p, li')) { block.prepend(MARK); block.append(MARK); }
  return doc.body.textContent.replaceAll(ZWSP, '').replace(/\uE000+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const STYLE_TAGS = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u' };

// The note as card preview lines: { box, checked, marker, parts: [{ text, b, i, u }] }.
// A checklist line also has `node`, its element in `root`, so a box on a card can find its line again.
// The card is built from text only and stored HTML is never injected.
// Search and notifications keep using plainPreview.
export function previewLines(root) {
  const lines = [];
  let line = null;  // the line being collected
  let marker = '';  // list marker waiting for the first line of its item
  const open = (extra) => {
    line = { box: false, checked: false, marker, parts: [], ...extra };
    marker = '';
  };
  const flush = () => {
    if (line) lines.push(line);
    line = null;
  };
  const walk = (node, styles, inBox) => {
    if (node.nodeType === 3) {
      const text = node.textContent.replaceAll(ZWSP, '');
      if (!text) return;
      if (!line) open();
      line.parts.push({ text, ...styles });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.nodeName;
    const walkAll = (parent, box = inBox) => { for (const child of parent.childNodes) walk(child, styles, box); };
    if (tag === 'BR') {
      if (inBox) return;
      if (!line) open();
      flush();
    } else if (node.classList.contains('checkline')) {
      flush();
      open({ box: true, checked: node.classList.contains('checked'), marker: '', node });
      walkAll([...node.childNodes].find((c) => c.classList?.contains('check-text')) ?? node, true);
      flush();
    } else if (tag === 'UL' || tag === 'OL') {
      flush();
      let count = 0;
      for (const child of node.childNodes) {
        if (child.nodeName !== 'LI') {
          walk(child, styles, inBox);
          continue;
        }
        flush();
        count += 1;
        marker = tag === 'OL' ? `${count}. ` : '• ';
        walkAll(child);
        if (marker) open(); // an empty item still shows its marker
        flush();
      }
      flush();
    } else if (tag === 'DIV' || tag === 'P' || tag === 'LI') {
      flush();
      walkAll(node);
      flush();
    } else {
      const style = STYLE_TAGS[tag];
      const inner = style ? { ...styles, [style]: true } : styles;
      for (const child of node.childNodes) walk(child, inner, inBox);
    }
  };
  for (const node of root.childNodes) walk(node, {}, false);
  flush();
  // At most one blank line in a row, and none at the start or the end.
  const blank = (l) => !l.box && !l.marker && !l.parts.some((p) => p.text.trim());
  const kept = lines.filter((l, i) => !blank(l) || (i > 0 && !blank(lines[i - 1])));
  while (kept.length && blank(kept[kept.length - 1])) kept.pop();
  return kept.map((l) => (blank(l) ? { ...l, parts: [] } : l));
}

export function makeCheckline(text = '', checked = false) {
  const line = document.createElement('div');
  line.className = 'checkline' + (checked ? ' checked' : '');
  const textPart = document.createElement('span');
  textPart.className = 'check-text';
  textPart.textContent = text || ZWSP;
  line.append(makeBox(), textPart, makeGrip());
  return line;
}

// The checkbox. Not editable, so deleting text cannot remove it.
function makeBox() {
  const box = document.createElement('span');
  box.className = 'box';
  box.contentEditable = 'false';
  return box;
}

// Screen readers: the box is a checkbox, named by its text, and its state follows the line. These attributes
// only exist in the editor: sanitizeHtml never stores them.
function markBox(box, line) {
  const label = (line.querySelector('.check-text')?.textContent || '').replaceAll(ZWSP, '').trim();
  box.setAttribute('role', 'checkbox');
  box.setAttribute('aria-checked', String(line.classList.contains('checked')));
  box.setAttribute('aria-label', label || 'Checklist item');
}

export function syncCheckAria(root) {
  for (const box of root.querySelectorAll('.checkline > .box')) markBox(box, box.parentElement);
}

// The drag handle at the right of a checklist line. It is not text, so it is never saved as text.
function makeGrip() {
  const grip = document.createElement('span');
  grip.className = 'grip';
  grip.contentEditable = 'false';
  grip.setAttribute('aria-hidden', 'true');
  return grip;
}

// Put every checklist line back into shape: a box, a text part and a drag handle, in that order.
// The browser can delete the box or the text part, which leaves a row with only a handle.
// Text the browser left loose in the row, and any extra text part, moves into the first text
// part in its original order, so nothing is lost. Older notes and imported lists get a box and
// a handle here too. Returns the first line that needed a fix, or null.
export function repairChecklines(editor) {
  let first = null;
  for (const line of editor.querySelectorAll('.checkline')) {
    let fixed = false;
    let box = line.querySelector(':scope > .box');
    if (!box) {
      box = makeBox();
      line.prepend(box);
      fixed = true;
    }
    box.contentEditable = 'false';
    for (const extra of line.querySelectorAll('.box')) {
      if (extra !== box) {
        extra.remove();
        fixed = true;
      }
    }
    let grip = line.querySelector(':scope > .grip');
    for (const extra of line.querySelectorAll('.grip')) {
      if (extra !== grip) {
        extra.remove();
        fixed = true;
      }
    }
    if (!grip) {
      grip = makeGrip();
      fixed = true;
    }
    // Extra text parts are unwrapped in place, so their content stays, in order, as loose nodes.
    let text = line.querySelector(':scope > .check-text');
    for (const extra of line.querySelectorAll('.check-text')) {
      if (extra === text) continue;
      extra.replaceWith(...extra.childNodes);
      fixed = true;
    }
    if (!text) {
      text = document.createElement('span');
      text.className = 'check-text';
      box.after(text);
      fixed = true;
    }
    // Loose text, inline tags and stray line breaks move into the text part: what sat before it
    // goes first, what sat after it goes last.
    const before = [];
    const after = [];
    let seenText = false;
    for (const node of [...line.childNodes]) {
      if (node === text) {
        seenText = true;
        continue;
      }
      if (node === box || node === grip) continue;
      fixed = true;
      if (node.nodeName === 'BR') node.remove();
      else (seenText ? after : before).push(node);
    }
    text.prepend(...before);
    text.append(...after);
    // An empty text part keeps the placeholder, so the caret always has somewhere to sit.
    // Typed spaces are content, so only a truly empty part gets the placeholder.
    if (text.textContent === '') {
      text.replaceChildren(ZWSP);
      fixed = true;
    }
    if (line.lastElementChild !== grip) line.append(grip);
    markBox(box, line);
    if (fixed && !first) first = line;
  }
  return first;
}

// True when the text is empty once the placeholder and spaces are removed.
export function isBlankLine(text) {
  return (text || '').replaceAll(ZWSP, '').trim() === '';
}

// What Backspace does at the start of a checklist line (Keep-style). Pure, so it can be tested.
//   'remove-up'   blank line with a line above: delete it, caret to the end of the line above
//   'remove-down' blank line with no line above but one below: delete it, caret to the start of the line below
//   'plain'       the only line, and it is blank: leave one plain empty line
//   'merge'       text line with a line above: join its text onto the line above
//   'none'        text line with nothing above: keep the text; nothing is deleted
export function planChecklineBackspace({ blank, hasAbove, hasBelow }) {
  if (blank) {
    if (hasAbove) return 'remove-up';
    if (hasBelow) return 'remove-down';
    return 'plain';
  }
  return hasAbove ? 'merge' : 'none';
}

// A collapsed range at the end of the visible text in el. Trailing placeholder characters
// stay after the caret: a caret placed after an invisible character makes Backspace delete
// that character instead of a letter.
function endOfText(el) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!isBlankLine(n.data)) last = n;
  const range = document.createRange();
  if (!last) {
    range.selectNodeContents(el);
    range.collapse(false);
  } else {
    range.setStart(last, last.data.replace(/\u200b+$/, '').length);
    range.collapse(true);
  }
  return range;
}

function placeCaret(el, atEnd = false) {
  const range = atEnd ? endOfText(el) : document.createRange();
  if (!atEnd) {
    range.selectNodeContents(el);
    range.collapse(true);
  }
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

// The element a caret goes into for a line: the text part of a checkline, the first or
// last item of a list, or the line itself.
function lineHost(el, atEnd) {
  if (el.classList.contains('checkline')) return el.querySelector(':scope > .check-text') ?? el;
  if (el.matches('ul, ol')) {
    const item = atEnd ? el.lastElementChild : el.firstElementChild;
    return item ? lineHost(item, atEnd) : el;
  }
  return el;
}

// The line above or below, ignoring stray line breaks.
function neighbour(el, dir) {
  const n = dir < 0 ? el.previousElementSibling : el.nextElementSibling;
  return n && n.tagName !== 'BR' ? n : null;
}

// True when only the zero-width placeholder sits before the caret in the text part. Spaces and
// non-breaking spaces are text, so Backspace after them deletes that character.
// A caret outside the text part (on the box or the handle) counts as the start.
function atStartOfText(text, sel) {
  if (!text.contains(sel.anchorNode)) return true;
  const before = document.createRange();
  before.setStart(text, 0);
  before.setEnd(sel.anchorNode, sel.anchorOffset);
  return before.toString().replaceAll(ZWSP, '') === '';
}

function caretInText(editor) {
  const node = window.getSelection()?.anchorNode;
  const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  const text = el?.closest('.check-text');
  return !!text && editor.contains(text);
}

// Soft keyboards such as HeliBoard keep the word before the caret open and later write it again
// in one piece, in whatever style is on by then. So a style button tapped right after a word
// would restyle the whole word. An invisible ZWSP after the word closes it first.
let wordBreak = null; // { node, offset }: the caret just after that ZWSP, until the next edit

export function endsInWord(text) {
  return /[\p{L}\p{M}\p{N}'\u2019_-]$/u.test(text || '');
}

export function breakWordAtCaret(editor) {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !sel.isCollapsed || !editor.contains(sel.anchorNode)) return;
  let node = sel.anchorNode;
  let offset = sel.anchorOffset;
  // The caret can sit between elements: look at the end of what is just before it.
  if (node.nodeType !== Node.TEXT_NODE) {
    node = node.childNodes[offset - 1];
    while (node?.lastChild) node = node.lastChild;
    offset = node?.length;
  }
  if (node?.nodeType !== Node.TEXT_NODE || !endsInWord(node.data.slice(0, offset))) return;
  node.insertData(offset, ZWSP);
  sel.collapse(node, offset + 1);
  wordBreak = { node, offset: offset + 1 };
}

// Enter in the title: the caret goes to the end of the note, or of the last unticked item.
export function focusBodyEnd(editor) {
  editor.focus();
  const open = [...editor.querySelectorAll('.checkline:not(.checked) > .check-text')];
  let target = open[open.length - 1];
  if (!target) {
    target = editor;
    while (['DIV', 'P', 'UL', 'OL', 'LI'].includes(target.lastChild?.nodeName)) target = target.lastChild;
    target = lineHost(target, true);
  }
  placeCaret(target, true);
}

// A collapsed caret that sits after a trailing placeholder (or word break), with nothing visible after it, moves
// to the end of the visible text (before the placeholder). Only the caret moves, never the text.
// After the move the text before the caret no longer ends in a placeholder, so no loop.
function fixCaretBeforePlaceholder(editor) {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !sel.isCollapsed || !sel.anchorNode) return;
  const node = sel.anchorNode;
  if (node === wordBreak?.node && sel.anchorOffset === wordBreak.offset) return; // meant to be there
  const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const text = el?.closest('.check-text');
  if (!text || !editor.contains(text)) {
    // Outside checklists, only a word break is stepped over: erasing back to it leaves the caret there.
    const at = sel.anchorOffset;
    if (node.nodeType === Node.TEXT_NODE && editor.contains(node) && at === node.length
      && node.data[at - 1] === ZWSP && endsInWord(node.data.slice(0, at - 1))) sel.collapse(node, at - 1);
    return;
  }
  const head = document.createRange();
  head.setStart(text, 0);
  head.setEnd(node, sel.anchorOffset);
  const headText = head.toString();
  if (!headText.endsWith(ZWSP) || isBlankLine(headText)) return;
  const tail = document.createRange();
  tail.setStart(node, sel.anchorOffset);
  tail.setEnd(text, text.childNodes.length);
  if (tail.toString().replaceAll(ZWSP, '') !== '') return;
  placeCaret(text, true);
}

const BACKWARD_DELETES = new Set(['deleteContentBackward', 'deleteWordBackward', 'deleteSoftLineBackward', 'deleteHardLineBackward']);

// Backspace at the start of a checklist line, done by hand instead of by the browser.
// Native deletion can take the box or the text part with it. Returns true when it handled the key.
function handleBackspace(editor, onChange) {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !sel.isCollapsed) return false;
  const line = currentCheckline(editor);
  const text = line?.querySelector(':scope > .check-text');
  if (!line || !text || !atStartOfText(text, sel)) return false;

  const above = neighbour(line, -1);
  const below = neighbour(line, 1);
  const action = planChecklineBackspace({ blank: isBlankLine(text.textContent), hasAbove: !!above, hasBelow: !!below });
  if (action === 'remove-up') {
    line.remove();
    placeCaret(lineHost(above, true), true);
  } else if (action === 'remove-down') {
    line.remove();
    placeCaret(lineHost(below, false));
  } else if (action === 'plain') {
    const div = document.createElement('div');
    div.append(document.createElement('br'));
    line.replaceWith(div);
    placeCaret(div);
  } else if (action === 'merge') {
    const host = lineHost(above, true);
    if (host.textContent.replaceAll(ZWSP, '') === '') host.replaceChildren();
    // Put the caret where the joined text starts: at the end of the line above, before the moved text.
    const join = endOfText(host);
    host.append(...text.childNodes);
    line.remove();
    sel.removeAllRanges();
    sel.addRange(join);
  }
  // 'none' keeps the text and leaves the line as it is: the key is still consumed.
  if (action !== 'none') onChange();
  return true;
}

// Soft keyboards such as HeliBoard send no Backspace key: they delete the text before the caret
// themselves. beforeinput then shows a selection, and cancelling it does not stop the deletion.
// Returns the line that has to be tidied up after such a deletion, or null.
//   crosses: the deletion starts above the line, so it takes the line break
//   otherwise it takes only invisible placeholders at the start of the line
function keyboardDeletion(editor) {
  const sel = window.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const end = range.endContainer;
  const line = (end.nodeType === Node.ELEMENT_NODE ? end : end.parentElement)?.closest('.checkline');
  const text = line?.querySelector(':scope > .check-text');
  if (!text || !editor.contains(line)) return null;
  const crosses = !line.contains(range.startContainer);
  const invisible = range.toString().replaceAll(ZWSP, '') === '';
  if (crosses) return invisible || isBlankLine(text.textContent) ? { line, crosses } : null;
  if (!invisible || !text.contains(end)) return null;
  const before = document.createRange();
  before.setStart(text, 0);
  before.setEnd(end, range.endOffset);
  return before.toString().replaceAll(ZWSP, '') === '' ? { line, crosses } : null;
}

// Finish what the keyboard's deletion meant. A lost line break leaves an empty row behind (the
// browser moves any text up but keeps the checkbox): remove it. A deleted placeholder changes
// nothing on screen: do the Backspace by hand.
function finishDeletion(editor, { line, crosses }, onChange) {
  const text = line.querySelector(':scope > .check-text');
  if (!line.isConnected || !text) return;
  const above = neighbour(line, -1);
  if (!crosses || !above || !isBlankLine(text.textContent)) {
    placeCaret(text);
    handleBackspace(editor, onChange);
    return;
  }
  const sel = window.getSelection();
  const caretWasHere = line.contains(sel.anchorNode);
  line.remove();
  // The browser can carry the placeholder up in a span of its own. Drop it.
  for (const span of above.querySelectorAll('.check-text > span:not([class])')) {
    if (span.textContent.replaceAll(ZWSP, '') === '' && !span.contains(sel.anchorNode)) span.remove();
  }
  // The browser can also leave the caret after a placeholder, where the next Backspace would
  // delete only that. With no visible text after the caret, move it to the end of the text.
  if (caretWasHere || (above.contains(sel.anchorNode) && !hasTextAfter(above, sel))) {
    placeCaret(lineHost(above, true), true);
  }
  onChange();
}

function hasTextAfter(el, sel) {
  const after = document.createRange();
  after.selectNodeContents(el);
  after.setStart(sel.anchorNode, sel.anchorOffset);
  return after.toString().replaceAll(ZWSP, '') !== '';
}

const INLINE_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'SPAN']);

function escapeHtml(text) {
  const d = document.createElement('div');
  d.textContent = text;
  return d.innerHTML;
}

// Split the note into lines: { html, checked }. Plain text, lists and checklist
// lines all become lines, so switching modes keeps every line's text.
function noteLines(editor) {
  const lines = [];
  let buf = null; // inline content of the line being collected
  const flush = () => {
    if (buf !== null) lines.push({ html: buf, checked: false });
    buf = null;
  };
  for (const node of [...editor.childNodes]) {
    if (node.nodeType === Node.TEXT_NODE || (node.nodeType === Node.ELEMENT_NODE && INLINE_TAGS.has(node.tagName))) {
      const part = node.nodeType === Node.TEXT_NODE ? escapeHtml(node.textContent) : node.outerHTML;
      buf = (buf ?? '') + part;
    } else if (node.nodeName === 'BR') {
      if (buf !== null) flush();
      else lines.push({ html: '', checked: false });
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      flush();
      if (node.classList.contains('checkline')) {
        lines.push({ html: node.querySelector('.check-text')?.innerHTML ?? '', checked: node.classList.contains('checked') });
      } else if (node.tagName === 'UL' || node.tagName === 'OL') {
        for (const li of node.children) lines.push({ html: li.innerHTML, checked: false });
      } else {
        lines.push({ html: node.innerHTML, checked: false });
      }
    }
  }
  flush();
  return lines.map((l) => ({ ...l, html: l.html.replaceAll(ZWSP, '').replace(/^(<br\s*\/?>)+$/i, '') }));
}

// Switch the note between plain lines and a checklist. Every line becomes a
// checkbox, or every checkbox becomes a plain line. The text is kept either way.
export function toggleChecklist(editor) {
  const toList = !editor.querySelector('.checkline');
  const lines = noteLines(editor);
  if (!lines.length) lines.push({ html: '', checked: false });
  const nodes = lines.map((l) => {
    if (toList) {
      const line = makeCheckline('');
      line.querySelector('.check-text').innerHTML = l.html || ZWSP;
      return line;
    }
    const div = document.createElement('div');
    div.innerHTML = l.html || '<br>';
    return div;
  });
  editor.replaceChildren(...nodes);
  editor.focus();
  placeCaret(toList ? nodes[0].querySelector('.check-text') : nodes[0]);
}

function currentCheckline(editor) {
  const sel = window.getSelection();
  let node = sel?.anchorNode;
  if (!node) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const line = el?.closest('.checkline');
  return line && editor.contains(line) ? line : null;
}

// Checked lines sink to the bottom of the checklist; unchecked lines rise above them.
// Within each group the existing order is kept.
function moveChecklistLine(editor, line) {
  const lines = [...editor.querySelectorAll('.checkline')];
  if (line.classList.contains('checked')) {
    const last = lines[lines.length - 1];
    if (last && last !== line) last.after(line);
  } else {
    const firstChecked = lines.find((l) => l.classList.contains('checked'));
    if (firstChecked && firstChecked !== line) firstChecked.before(line);
  }
}

// Tick or untick a line, then move it where ticked or unticked lines go.
function tickLine(root, line) {
  line.classList.toggle('checked');
  moveChecklistLine(root, line);
  const box = line.querySelector(':scope > .box');
  if (box) markBox(box, line);
}

// The same tick on a stored note body, for the boxes on cards. `index` counts all .checkline
// elements in the body. Only that line changes and moves. Returns null when there is no such line.
export function toggleBodyLine(html, index) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  const line = doc.body.querySelectorAll('.checkline')[index];
  if (!line) return null;
  tickLine(doc.body, line);
  return sanitizeHtml(doc.body.innerHTML);
}

// Wire up checkbox behaviour: click the box to tick it, Enter starts a new
// checklist line, Enter on an empty line leaves the checklist, and Backspace at the
// start of a line removes an empty line or joins a text line onto the one above.
export function bindEditor(editor, onChange) {
  // The caret must stay in the text part of a checklist line. Without this it can
  // land beside or before the checkbox, where typing or Backspace breaks the line.
  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !editor.contains(sel.anchorNode)) return;
    const line = currentCheckline(editor);
    const text = line?.querySelector('.check-text');
    if (!text || text.contains(sel.getRangeAt(0).startContainer)) return;
    placeCaret(text);
  });

  // While the note is not being typed in, ticking a box must not focus it and raise the keyboard.
  editor.addEventListener('mousedown', (e) => {
    if (document.activeElement !== editor && e.target.closest?.('.box')) e.preventDefault();
  });

  editor.addEventListener('click', (e) => {
    const box = e.target.closest?.('.box');
    if (box && editor.contains(box)) {
      tickLine(editor, box.parentElement);
      onChange();
    }
  });

  // Drag a line by its handle to move it. Works with touch too (touch-action is none on the handle).
  // Ticking a box still re-sorts checked lines to the bottom.
  // The editor (not the moved line) holds the pointer, so the drag keeps going while the line moves.
  let dragging = null;
  let dragCarriesCaret = false;
  editor.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest?.('.grip');
    if (!grip || !editor.contains(grip)) return;
    e.preventDefault();
    dragging = grip.parentElement;
    const sel = window.getSelection();
    dragCarriesCaret = !!sel?.anchorNode && dragging.contains(sel.anchorNode);
    dragging.classList.add('dragging');
    editor.setPointerCapture?.(e.pointerId);
  });
  editor.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    for (const other of editor.querySelectorAll('.checkline')) {
      if (other === dragging) continue;
      const r = other.getBoundingClientRect();
      if (e.clientY < r.top || e.clientY > r.bottom) continue;
      if (e.clientY < r.top + r.height / 2) other.before(dragging);
      else other.after(dragging);
      break;
    }
  });
  const endDrag = () => {
    if (!dragging) return;
    const line = dragging;
    line.classList.remove('dragging');
    dragging = null;
    // Moving a line can drop the caret. Put it back in the line the caret was in.
    if (dragCarriesCaret) placeCaret(line.querySelector('.check-text'));
    onChange();
  };
  editor.addEventListener('pointerup', endDrag);
  editor.addEventListener('pointercancel', endDrag);
  editor.addEventListener('lostpointercapture', endDrag);

  // Backspace at the start of a checklist line is handled here: by hand when a key or a
  // collapsed beforeinput arrives, and after the fact when the keyboard deletes by itself.
  // A composing word is left to the keyboard.
  const backspace = (e) => {
    if (!e.isComposing && handleBackspace(editor, onChange)) e.preventDefault();
  };
  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Backspace') backspace(e);
  });
  let deletion = null;
  editor.addEventListener('beforeinput', (e) => {
    deletion = null;
    if (!BACKWARD_DELETES.has(e.inputType)) return;
    deletion = keyboardDeletion(editor);
    backspace(e);
  });
  // Safety net: after any other edit, no line may lose its box, text part or handle.
  // If the browser moved the caret out of a line's text, put it at the end of the repaired line.
  editor.addEventListener('input', (e) => {
    wordBreak = null;
    const fixed = repairChecklines(editor);
    if (fixed && !caretInText(editor)) placeCaret(lineHost(fixed, true), true);
    // Wait for the browser to finish its own deletion before changing the lines.
    const pending = deletion;
    deletion = null;
    if (pending && BACKWARD_DELETES.has(e.inputType)) setTimeout(finishDeletion, 0, editor, pending, onChange);
  });
  // A tap at the end of a row can leave the caret after the placeholder, where Backspace would
  // delete only that. Move it before the placeholder. Typing never triggers this: the caret is
  // then before the placeholder already. Composition is left alone.
  let composing = false;
  editor.addEventListener('compositionstart', () => { composing = true; });
  editor.addEventListener('compositionend', () => { composing = false; });
  document.addEventListener('selectionchange', () => {
    if (!composing) fixCaretBeforePlaceholder(editor);
  });

  editor.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    const line = currentCheckline(editor);
    if (!line) return;
    e.preventDefault();
    const empty = line.textContent.replaceAll(ZWSP, '').trim() === '';
    if (empty) {
      const div = document.createElement('div');
      div.append(document.createElement('br'));
      line.replaceWith(div);
      placeCaret(div);
    } else {
      const next = makeCheckline('');
      line.after(next);
      placeCaret(next.querySelector('.check-text'));
    }
    onChange();
  });
}
