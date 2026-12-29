// Bridge to the Android home-screen widget (native plugin "WidgetBridge").
// The web app pushes a light snapshot of notes to native storage. Checkbox
// taps made on the widget are queued natively and applied here on resume.

const plugin = () => window.Capacitor?.Plugins?.WidgetBridge;
const clean = (s) => (s || '').replace(/​/g, '').replace(/\s+/g, ' ').trim();

// Widget rows for a note body. Checklist lines carry `i`, their index among
// all `.checkline` elements, which is also how the toggle is applied later.
export function widgetItems(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
  const boxes = [...doc.body.querySelectorAll('.checkline')];
  const items = [];
  for (const node of doc.body.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = clean(node.textContent);
      if (text) items.push({ t: 'text', text: text.slice(0, 200) });
    } else if (node.classList?.contains('checkline')) {
      items.push({
        t: 'check',
        c: node.classList.contains('checked'),
        i: boxes.indexOf(node),
        text: clean(node.textContent).slice(0, 200),
      });
    } else if (node.matches?.('ul, ol')) {
      for (const li of node.querySelectorAll('li')) {
        const text = clean(li.textContent);
        if (text) items.push({ t: 'text', text: `• ${text}`.slice(0, 200) });
      }
    } else {
      const text = clean(node.textContent);
      if (text) items.push({ t: 'text', text: text.slice(0, 200) });
    }
  }
  return items;
}

// The notes a widget can show: the `limit` most recent ones that are neither archived nor trashed, plus every note
// that already has a widget (`widgetIds`), however old, so an old note's widget never goes blank.
export function pickWidgetNotes(allNotes, widgetIds = [], limit = 100) {
  const live = allNotes.filter((n) => !n.deletedAt && !n.trashed);
  const recent = live.filter((n) => !n.archived).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
  const have = new Set(recent.map((n) => n.id));
  const wanted = new Set(widgetIds);
  return [...recent, ...live.filter((n) => wanted.has(n.id) && !have.has(n.id))];
}

async function widgetNoteIds(p) {
  try {
    const res = await p.getWidgetNoteIds?.();
    return Array.isArray(res?.ids) ? res.ids : [];
  } catch {
    return [];
  }
}

// Send the notes that can be put on a widget.
export async function pushWidgetSnapshot(data) {
  const p = plugin();
  if (!p) return;
  const notes = pickWidgetNotes(Object.values(data.notes), await widgetNoteIds(p))
    .map((n) => ({
      id: n.id,
      title: n.title || '',
      color: n.color || 'default',
      archived: !!n.archived, // kept in the snapshot for a note that has a widget, but the picker lists only active notes
      items: widgetItems(n.body).slice(0, 40),
    }));
  p.updateNotes({ notes }).catch(() => { /* widget is optional */ });
}

// Checkbox taps made on widgets since the last call: [{ noteId, idx }].
export async function takePendingToggles() {
  const p = plugin();
  if (!p) return [];
  try {
    const res = await p.getPendingToggles();
    return Array.isArray(res.pending) ? res.pending : [];
  } catch {
    return [];
  }
}
