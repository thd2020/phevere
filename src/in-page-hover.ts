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
const SELECTION_PAD_PX = 4;

/** Maximum selection length forwarded over IPC for lookup. */
const MAX_SELECTION_CHARS = 2000;

export interface ActiveSelection {
  text: string;
  rects: DOMRect[];
}

export interface PagePointInspection {
  /** Word directly under (x, y), or '' when over blank space / controls / inside the selection. */
  word: string;
  /** True when the document currently has any non-empty selection (even if > 2000 chars). */
  hasSelection: boolean;
  /** Non-empty selected text in this document right now (capped to lookup limit), if any. */
  selectionText: string;
  /** True when (x, y) lies directly inside any client rect of the live DOM selection. */
  pointInSelection: boolean;
  /** Viewport CSS client anchor (center-bottom of the last visible selection rect), when visible. */
  selectionAnchor?: { x: number; y: number };
}

/** Active non-empty DOM text selection (including input/textarea) and its visual rects. */
export function getActiveSelection(doc: Document, win?: Window | null): ActiveSelection | null {
  const view = win ?? doc.defaultView;
  const sel = view?.getSelection?.();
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
      return { text: text.length <= MAX_SELECTION_CHARS ? text : '', rects };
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
      return {
        text: text.length <= MAX_SELECTION_CHARS ? text : '',
        rects: rect && rect.width > 0 && rect.height > 0 ? [rect] : [],
      };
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

/** Pick the center-bottom of the last visible selection rect in viewport CSS coordinates. */
function selectionAnchorFromRects(
  rects: DOMRect[],
  win: Window | null | undefined,
): { x: number; y: number } | undefined {
  if (!rects.length) return undefined;
  const vw = typeof win?.innerWidth === 'number' && win.innerWidth > 0 ? win.innerWidth : 0;
  const vh = typeof win?.innerHeight === 'number' && win.innerHeight > 0 ? win.innerHeight : 0;
  let picked: DOMRect | null = null;
  for (const r of rects) {
    if (r.width <= 0 || r.height <= 0) continue;
    if (vw > 0 && vh > 0) {
      if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
    }
    picked = r;
  }
  if (!picked) return undefined;
  return { x: picked.left + picked.width / 2, y: picked.bottom };
}

/**
 * Inspect both the live DOM selection geometry and the word under `(x, y)` in one call.
 * Used by the trigger shortcut so selecting inside Phevere follows the exact same rule as outside:
 * directly on the selection or on blank space looks up the whole selection; on another word looks up that word.
 */
export function inspectPoint(
  doc: Document,
  win: Window | null | undefined,
  x: number,
  y: number,
  allowHover = true,
): PagePointInspection {
  const sel = getActiveSelection(doc, win);
  const pointInSelection = !!(sel && pointInRects(sel.rects, x, y, SELECTION_PAD_PX));
  const hit = !pointInSelection && allowHover ? wordAtPoint(doc, x, y) : null;
  const selectionAnchor = sel ? selectionAnchorFromRects(sel.rects, win ?? doc.defaultView) : undefined;
  return {
    word: hit?.word || '',
    hasSelection: !!sel,
    selectionText: sel?.text || '',
    pointInSelection,
    ...(selectionAnchor ? { selectionAnchor } : {}),
  };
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
  if (sel && sel.text && pointInRects(sel.rects, x, y, SELECTION_PAD_PX)) {
    return { text: sel.text, kind: 'selection' };
  }
  if (allowHover) {
    const hit = wordAtPoint(doc, x, y);
    if (hit) return { text: hit.word, kind: 'hover', hit };
  }
  if (sel && sel.text) {
    return { text: sel.text, kind: 'selection' };
  }
  return null;
}

export interface InPageHoverMeta {
  hasSelection?: boolean;
  selectionText?: string;
  pointInSelection?: boolean;
  selectionAnchor?: { x: number; y: number };
  seq?: number;
}

/**
 * Looks up the word the pointer rests on. Uses the same spatial rule as external apps:
 *   - While dragging (button held) or while the pointer sits on an active selection, passive
 *     hover stays quiet so it never overwrites the selected phrase.
 *   - Moving the pointer onto another word elsewhere triggers hover normally while leaving
 *     the existing selection intact.
 *
 * `onRequest` hears the trigger shortcut pressed over this page and returns live DOM selection
 * geometry plus the word under the pointer (even over blank space) so the main process resolves
 * it with one universal rule across external apps and Phevere's own windows.
 */
export function wireInPageHover(
  send: (
    screenX: number,
    screenY: number,
    word: string,
    requested?: boolean,
    meta?: InPageHoverMeta,
  ) => void,
  onRequest?: (
    answer: (x: number, y: number, screenX: number, screenY: number, allowHover?: boolean, seq?: number) => void,
  ) => void,
): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sent: HoverWord | null = null;
  onRequest?.((x, y, screenX, screenY, allowHover = true, seq) => {
    const info = inspectPoint(document, window, x, y, allowHover);
    if (info.word) {
      const hit = wordAtPoint(document, x, y);
      if (hit) sent = hit;
    }
    send(screenX, screenY, info.word, true, {
      hasSelection: info.hasSelection,
      selectionText: info.selectionText,
      pointInSelection: info.pointInSelection,
      ...(info.selectionAnchor ? { selectionAnchor: info.selectionAnchor } : {}),
      ...(typeof seq === 'number' ? { seq } : {}),
    });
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
        const sel = getActiveSelection(document, window);
        if (sel && pointInRects(sel.rects, x, y, SELECTION_PAD_PX)) return;
        const hit = wordAtPoint(document, x, y);
        if (!hit) return;
        sent = hit;
        send(e.screenX, e.screenY, hit.word, false);
      }, DWELL_MS);
    },
    { passive: true },
  );
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const cancelAndReset = () => {
    cancel();
    sent = null;
  };
  document.addEventListener('mousedown', cancel, true);
  document.addEventListener('input', cancelAndReset, true);
  document.addEventListener('keyup', cancelAndReset, true);
  document.addEventListener('scroll', cancelAndReset, true);
  document.addEventListener('mouseleave', cancel);
  window.addEventListener('blur', cancel);
}
