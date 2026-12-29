// The allowlist behind sanitizeHtml, with no DOM access of its own: it works through a small adapter
// (see domAdapter in editor.js), so Node tests can run it on a fake tree.
//
// The clean copy is BUILT from fresh elements: only allowed tags are copied, and the only attribute that
// ever reaches the output is a class from a short list. Nothing from the input is kept, so there is
// nothing left to clean in place (cleaning in place can be fooled by DOM clobbering, where
// <form><input name=childNodes> hides a form's real child list).

export const ALLOWED_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'BR', 'DIV', 'P', 'UL', 'OL', 'LI', 'SPAN']);

// Removed together with everything inside them.
export const DROP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'IMG', 'INPUT', 'SELECT', 'OPTION',
  'BUTTON', 'TEXTAREA', 'SVG', 'TEMPLATE', 'NOSCRIPT', 'NOFRAMES', 'FRAME',
  'FRAMESET', 'APPLET', 'BASE', 'HEAD', 'TITLE', 'AUDIO', 'VIDEO', 'SOURCE', 'TRACK', 'CANVAS',
  'HR', 'MAP', 'AREA', 'PICTURE', 'PORTAL',
]);
// FORM, FIELDSET and DIALOG are block tags (below) and SLOT, OUTPUT and MATH are unknown inline tags, so their
// text is kept. Their controls (INPUT, SELECT, ...) are still dropped, and nothing of the input is copied.

// Block tags that are not stored as such: they become a div, so pasted text keeps its line breaks.
export const BLOCK_TAGS = new Set([
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'ASIDE', 'NAV',
  'MAIN', 'FIGURE', 'FIGCAPTION', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'CAPTION', 'PRE',
  'ADDRESS', 'DL', 'DT', 'DD', 'DETAILS', 'SUMMARY', 'CENTER', 'LEGEND', 'FORM', 'FIELDSET', 'DIALOG',
]);

export const ALLOWED_CLASSES = new Set(['checkline', 'checked', 'box', 'check-text', 'grip']);

// dom: { type(node) -> 1 element | 3 text | other, tag(node) -> UPPER-CASE name, children(node) -> array,
//        text(node) -> string, classes(node) -> array, create(tag), createText(s), setClass(el, s), append(parent, child) }
export function cleanInto(source, target, dom) {
  for (const child of dom.children(source)) {
    const type = dom.type(child);
    if (type === 3) {
      dom.append(target, dom.createText(dom.text(child)));
      continue;
    }
    if (type !== 1) continue;
    const tag = dom.tag(child);
    if (DROP_TAGS.has(tag)) continue;
    const classes = dom.classes(child);
    // Drag handles are display-only. Never store them, so they do not leak into text or the saved body.
    if (classes.includes('grip')) continue;
    const copyTag = ALLOWED_TAGS.has(tag) ? tag.toLowerCase() : BLOCK_TAGS.has(tag) ? 'div' : null;
    if (!copyTag) {
      cleanInto(child, target, dom); // an unknown inline tag: keep what is inside it
      continue;
    }
    const copy = dom.create(copyTag);
    if (copyTag === tag.toLowerCase()) {
      const keep = classes.filter((c) => ALLOWED_CLASSES.has(c));
      if (keep.length) dom.setClass(copy, keep.join(' '));
    }
    cleanInto(child, copy, dom);
    dom.append(target, copy);
  }
}
