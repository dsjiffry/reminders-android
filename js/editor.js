// Rich-text helpers for notes.
// Notes are stored as a small HTML subset: b, strong, i, em, u, ul, ol, li,
// div, p, br, span. Anything else is stripped, which keeps stored HTML safe.

const ALLOWED_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'BR', 'DIV', 'P', 'UL', 'OL', 'LI', 'SPAN']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'IMG']);
const ALLOWED_CLASSES = new Set(['checkline', 'checked', 'box', 'check-text', 'grip']);
const ZWSP = '​';

export function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  cleanChildren(doc.body);
  return doc.body.innerHTML;
}

function cleanChildren(parent) {
  for (const node of [...parent.childNodes]) {
    if (node.nodeType === Node.TEXT_NODE) continue;
    if (node.nodeType !== Node.ELEMENT_NODE || DROP_TAGS.has(node.tagName)) {
      node.remove();
      continue;
    }
    // Drag handles are display-only. Never store them, so they do not leak into text or the saved body.
    if (node.classList?.contains('grip')) {
      node.remove();
      continue;
    }
    cleanChildren(node);
    if (!ALLOWED_TAGS.has(node.tagName)) {
      node.replaceWith(...node.childNodes);
      continue;
    }
    // Drop every attribute except a few class names we use for checklists.
    const classes = [...node.classList].filter((c) => ALLOWED_CLASSES.has(c));
    for (const attr of [...node.attributes]) node.removeAttribute(attr.name);
    if (classes.length) node.setAttribute('class', classes.join(' '));
  }
}

// Plain text for card previews and search. Checklists show ☐ / ☑ markers.
export function plainPreview(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  for (const line of doc.body.querySelectorAll('.checkline')) {
    line.prepend(doc.createTextNode(line.classList.contains('checked') ? '☑ ' : '☐ '));
  }
  for (const li of doc.body.querySelectorAll('li')) li.prepend(doc.createTextNode('• '));
  for (const br of doc.body.querySelectorAll('br')) br.replaceWith('\n');
  for (const block of doc.body.querySelectorAll('div, p, li')) block.append('\n');
  return doc.body.textContent.replaceAll(ZWSP, '').replace(/\n{3,}/g, '\n\n').trim();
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

  editor.addEventListener('click', (e) => {
    const box = e.target.closest?.('.box');
    if (box && editor.contains(box)) {
      const line = box.parentElement;
      line.classList.toggle('checked');
      moveChecklistLine(editor, line);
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

  // Backspace at the start of a checklist line is handled here. Android keyboards often send
  // only beforeinput, so both events are covered. A composing word is left to the keyboard.
  const backspace = (e) => {
    if (!e.isComposing && handleBackspace(editor, onChange)) e.preventDefault();
  };
  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Backspace') backspace(e);
  });
  editor.addEventListener('beforeinput', (e) => {
    if (BACKWARD_DELETES.has(e.inputType)) backspace(e);
  });
  // Safety net: after any other edit, no line may lose its box, text part or handle.
  // If the browser moved the caret out of a line's text, put it at the end of the repaired line.
  editor.addEventListener('input', () => {
    const fixed = repairChecklines(editor);
    if (fixed && !caretInText(editor)) placeCaret(lineHost(fixed, true), true);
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
