/**
 * Hover lookup inside Phevere's own pages. The native hover leaves Phevere's windows alone: their
 * accessibility tree is off unless a screen reader runs, and asking UI Automation about our own
 * window from the main process froze the app. So the page finds the word under a resting pointer
 * itself and hands it to the main process, which treats it like a hover anywhere else.
 */

/** How long the pointer rests on a word before it is looked up; the native hover waits as long. */
const DWELL_MS = 450;

/**
 * Text being typed: the pointer rests there to edit, not to look up. Every other word on a page
 * counts, button and menu labels included, as hovering them in another app does.
 */
const SKIP = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [data-no-hover]';

export interface HoverWord {
  word: string;
  /** The word's box, for telling when the pointer leaves it. */
  rect: DOMRect;
}

/** Intl.Segmenter, which the TypeScript lib in use does not declare yet. */
interface WordSegmenter {
  segment(text: string): Iterable<{ segment: string; index: number; isWordLike?: boolean }>;
}
const Segmenter = (Intl as unknown as { Segmenter: new (locale?: string, o?: { granularity: 'word' }) => WordSegmenter }).Segmenter;
let segmenter: WordSegmenter | null = null;

/** The word under a point in the page, or null over a gap, a control or punctuation. */
export function wordAtPoint(doc: Document, x: number, y: number): HoverWord | null {
  const range = doc.caretRangeFromPoint?.(x, y);
  const node = range?.startContainer;
  if (!range || !node || node.nodeType !== Node.TEXT_NODE) return null;
  const parent = node.parentElement;
  if (!parent || parent.isContentEditable || parent.closest(SKIP)) return null;
  const text = (node as Text).data;
  const at = range.startOffset;
  segmenter ||= new Segmenter(undefined, { granularity: 'word' });
  for (const s of segmenter.segment(text)) {
    const end = s.index + s.segment.length;
    // The caret lands on the nearer edge of a letter, so a point on a word's last letter can give
    // the offset just past it: both ends count, and the box test below settles which word it is.
    if (at < s.index || at > end || !s.isWordLike) continue;
    const r = doc.createRange();
    r.setStart(node, s.index);
    r.setEnd(node, end);
    const rect = [...r.getClientRects()].find((b) => x >= b.left - 1 && x <= b.right + 1 && y >= b.top - 1 && y <= b.bottom + 1);
    if (rect && /\p{L}/u.test(s.segment)) return { word: s.segment, rect };
  }
  return null;
}

/** Tolerance around a selection's visual rects (CSS px), matching UIA/AX/AT-SPI hit-testing. */
const SELECTION_PAD_PX = 2;

export interface ActiveSelection {
  text: string;
  rects: DOMRect[];
}

/** Active non-empty DOM text selection (including input/textarea) and its visual rects. */
export function getActiveSelection(doc: Document): ActiveSelection | null {
  const sel = doc.defaultView?.getSelection?.();
  if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
    const text = sel.toString().trim();
    if (text) {
      const rects: DOMRect[] = [];
      for (let i = 0; i < sel.rangeCount; i += 1) {
        const range = sel.getRangeAt(i);
        if (typeof range.getClientRects === 'function') {
          for (const r of [...range.getClientRects()]) {
            if (r.width > 0 && r.height > 0) rects.push(r);
          }
        }
      }
      return { text, rects };
    }
  }
  // Chromium keeps <input>/<textarea> selections in shadow DOM rather than window.getSelection().
  const active = doc.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  if (
    active &&
    (active.tagName === 'TEXTAREA' || (active.tagName === 'INPUT' && active.type !== 'password')) &&
    typeof active.selectionStart === 'number' &&
    typeof active.selectionEnd === 'number' &&
    active.selectionEnd > active.selectionStart &&
    typeof active.value === 'string'
  ) {
    const text = active.value.slice(active.selectionStart, active.selectionEnd).trim();
    if (text) {
      const rect = typeof active.getBoundingClientRect === 'function' ? active.getBoundingClientRect() : null;
      return { text, rects: rect && rect.width > 0 && rect.height > 0 ? [rect] : [] };
    }
  }
  return null;
}

/** True when `(x, y)` lies inside any of `rects` (expanded by `pad` CSS px). */
export function pointInRects(rects: DOMRect[], x: number, y: number, pad = SELECTION_PAD_PX): boolean {
  return rects.some(
    (b) => x >= b.left - pad && x <= b.right + pad && y >= b.top - pad && y <= b.bottom + pad,
  );
}

/**
 * Spatial target resolution for an explicit trigger (`Alt+C`) at `(x, y)`:
 *   1. Pointer is on the active selection → selection wins.
 *   2. Pointer moved onto another word (and hover is allowed) → word under pointer wins.
 *   3. Pointer is on blank space while a selection is active → fall back to the selection.
 */
export function resolveTargetAtPoint(
  doc: Document,
  x: number,
  y: number,
  allowHover = true,
): { text: string; kind: 'selection' | 'hover'; hit?: HoverWord } | null {
  const sel = getActiveSelection(doc);
  if (sel && pointInRects(sel.rects, x, y, SELECTION_PAD_PX)) {
    return { text: sel.text, kind: 'selection' };
  }
  if (allowHover) {
    const hit = wordAtPoint(doc, x, y);
    if (hit) return { text: hit.word, kind: 'hover', hit };
  }
  if (sel) {
    return { text: sel.text, kind: 'selection' };
  }
  return null;
}

/**
 * Looks up the word the pointer rests on. Uses the same spatial rule as external apps:
 *   - While dragging (button held) or while the pointer sits on an active selection, passive
 *     hover stays quiet so it never overwrites the selected phrase.
 *   - Moving the pointer onto another word elsewhere triggers hover normally while leaving
 *     the existing selection intact.
 *
 * `onRequest` hears the trigger shortcut pressed over this page and applies the same spatial
 * rule live against `window.getSelection()` and `wordAtPoint`.
 */
export function wireInPageHover(
  send: (
    screenX: number,
    screenY: number,
    word: string,
    requested?: boolean,
    kind?: 'hover' | 'selection' | 'empty',
  ) => void,
  onRequest?: (
    answer: (x: number, y: number, screenX: number, screenY: number, allowHover?: boolean) => void,
  ) => void,
): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sent: HoverWord | null = null;
  onRequest?.((x, y, screenX, screenY, allowHover = true) => {
    const target = resolveTargetAtPoint(document, x, y, allowHover);
    if (!target) {
      // Reply 'empty' so main can fall back to an active external selection if this window is unfocused.
      send(screenX, screenY, '', true, 'empty');
      return;
    }
    if (target.hit) sent = target.hit;
    send(screenX, screenY, target.text, true, target.kind);
  });
  document.addEventListener(
    'mousemove',
    (e) => {
      if (timer) clearTimeout(timer);
      timer = null;
      const { clientX: x, clientY: y } = e;
      if (sent && !(x >= sent.rect.left && x <= sent.rect.right && y >= sent.rect.top && y <= sent.rect.bottom)) sent = null;
      if (e.buttons || sent) return;
      timer = setTimeout(() => {
        timer = null;
        const sel = getActiveSelection(document);
        if (sel && pointInRects(sel.rects, x, y, SELECTION_PAD_PX)) return;
        const hit = wordAtPoint(document, x, y);
        if (!hit) return;
        sent = hit;
        send(e.screenX, e.screenY, hit.word, false, 'hover');
      }, DWELL_MS);
    },
    { passive: true },
  );
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const cancelOnScroll = () => {
    cancel();
    sent = null;
  };
  document.addEventListener('mousedown', cancel, true);
  document.addEventListener('scroll', cancelOnScroll, true);
  document.addEventListener('mouseleave', cancel);
  window.addEventListener('blur', cancel);
}
