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
  line.innerHTML = '<span class="box"></span><span class="check-text"></span>';
  line.querySelector('.check-text').textContent = text || ZWSP;
  line.append(makeGrip());
  return line;
}

// The drag handle at the right of a checklist line. It is not text, so it is never saved as text.
function makeGrip() {
  const grip = document.createElement('span');
  grip.className = 'grip';
  grip.contentEditable = 'false';
  grip.setAttribute('aria-hidden', 'true');
  return grip;
}

// Older notes and imported lists have no handle yet. Add one to each checklist line.
export function ensureGrips(editor) {
  for (const line of editor.querySelectorAll('.checkline')) {
    if (!line.querySelector(':scope > .grip')) line.append(makeGrip());
  }
}

function placeCaret(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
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
// checklist line, and Enter on an empty line leaves the checklist.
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
