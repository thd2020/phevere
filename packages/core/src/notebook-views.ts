/**
 * Notebook views beyond the list, shared by the desktop window and the phone app:
 *
 * - Families: words grouped by a shared root, prefix, suffix, origin or Han character, and
 *   word trees where one saved word is built from another (nation, national, nationality).
 * - Map: the same relations drawn as a graph, words joined through the morphemes they share.
 * - Cards: a picture, the word split into its parts with their meanings, and the learner's
 *   own note as a mnemonic; the meaning sits on the back of the card.
 *
 * Review (the quiz, the daily plan and its charts) lives in `notebook-review.ts` and is shown in
 * the Learn tab (`learn-view.ts`), not in the Words switcher.
 *
 * Everything here returns HTML strings with `data-act` hooks, like `vocab-view.ts`; the two
 * DOM helpers at the end (map pan and zoom, card pictures) use only standard DOM calls.
 */
import { analyzeMorphemes, derivationStem, morphBreakdown, wordOrigin, type MorphEtymon } from './morphology';
import { cachedEtymon } from './notebook-etymology';
import { loadPicture } from './picture-load';
import { clean, type Family, type NotebookAnalysis, type NotebookEntry, type NotebookView, type TreeNode, type WordInfo } from './notebook-shared';
import { registerCardImagePump } from './notebook-cards';
import { t, tHtml, type MessageKey } from './i18n/runtime';

export * from './notebook-shared';
export * from './notebook-families';
export * from './notebook-map';
export * from './notebook-cards';
export * from './notebook-review';

const ICON = {
  list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
  families: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v5M12 9H6v4M12 9h6v4M4 15h4v5H4zM16 15h4v5h-4zM10 2h4v4h-4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  map: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="7" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="6" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="18" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.3 8.2l2.6 7.5M15.9 7.6l-2.7 8.1M8.5 6.8l7-.6" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  cards: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3 15l5-4 4 3 3-2 6 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="16" cy="9" r="1.5" fill="currentColor"/></svg>',
};

const VIEW_KEY: Record<NotebookView, MessageKey> = {
  list: 'notebook.view.list',
  families: 'notebook.view.families',
  map: 'notebook.view.map',
  cards: 'notebook.view.cards',
};

const VIEWS: NotebookView[] = ['list', 'families', 'map', 'cards'];

/**
 * The saved Words view. Review used to be one of them; a learner who left the notebook on Review
 * gets the list, and `learn` says to open the Learn tab instead.
 */
export function readNotebookView(stored: string | null | undefined): { view: NotebookView; learn: boolean } {
  if (stored === 'review') return { view: 'list', learn: true };
  return { view: VIEWS.includes(stored as NotebookView) ? (stored as NotebookView) : 'list', learn: false };
}

/* ------------------------------------------------------------------ analysis */

/**
 * Words, their morpheme families and word trees. `etymon` is the etymology cache Families fills
 * from Wiktionary; where it knows a word's origin, the morphemes are checked against it.
 */
export function analyzeNotebook(entries: NotebookEntry[], etymon: (lemma: string) => MorphEtymon | null = cachedEtymon): NotebookAnalysis {
  const words = new Map<string, WordInfo>();
  const byMorph = new Map<string, Family>();
  for (const entry of entries) {
    const lemma = clean(entry.lemma);
    if (!lemma) continue;
    const morphs = analyzeMorphemes(lemma, /^[a-z]/i.test(lemma) ? etymon(lemma) : null);
    words.set(entry.id, { entry, morphs, parts: morphBreakdown(lemma, morphs), origin: wordOrigin(morphs) });
    const seen = new Set<string>();
    for (const m of morphs) {
      const key = `${m.kind}:${m.label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let fam = byMorph.get(key);
      if (!fam) {
        fam = { key, kind: m.kind, label: m.label, gloss: m.gloss, origin: m.origin, ids: [], ...(m.forms ? { forms: m.forms } : {}) };
        byMorph.set(key, fam);
      }
      fam.ids.push(entry.id);
    }
  }
  const families = [...byMorph.values()]
    .filter((f) => f.ids.length > 1)
    .sort((a, b) => b.ids.length - a.ids.length || a.label.localeCompare(b.label));

  // Word trees: a saved word whose stem starts another saved word is its parent. Stems go in
  // a map, and each word tries the substrings that could be a parent's stem, so this stays
  // linear in the notebook size.
  const byStem = new Map<string, { id: string; len: number }>();
  const latin: Array<{ id: string; lower: string }> = [];
  for (const w of words.values()) {
    const lower = clean(w.entry.lemma).toLowerCase();
    if (!/^[a-z]+$/.test(lower)) continue;
    latin.push({ id: w.entry.id, lower });
    const stem = derivationStem(lower);
    if (stem.length < 4) continue;
    const prev = byStem.get(stem);
    if (!prev || lower.length < prev.len) byStem.set(stem, { id: w.entry.id, len: lower.length });
  }
  const parent = new Map<string, string>();
  for (const child of latin) {
    let best: { id: string; len: number } | null = null;
    // The stem must start the word, or follow a prefix of at most five letters.
    for (let at = 0; at <= 5; at++) {
      for (let end = child.lower.length - 1; end - at >= 4; end--) {
        if (best && end - at <= best.len) break;
        if (child.lower.length - (end - at) > 9) break;
        const hit = byStem.get(child.lower.slice(at, end));
        if (hit && hit.id !== child.id && hit.len < child.lower.length) {
          best = { id: hit.id, len: end - at };
          break;
        }
      }
    }
    if (best) parent.set(child.id, best.id);
  }
  const kids = new Map<string, string[]>();
  for (const [c, p] of parent) kids.set(p, [...(kids.get(p) || []), c]);
  const build = (id: string, depth = 0): TreeNode => ({
    id,
    children: depth > 6 ? [] : (kids.get(id) || []).map((c) => build(c, depth + 1)),
  });
  const trees = [...kids.keys()]
    .filter((id) => !parent.has(id))
    .map((id) => build(id))
    .sort((a, b) => treeSize(b) - treeSize(a));
  return { words, families, trees, parent };
}

function treeSize(n: TreeNode): number {
  return 1 + n.children.reduce((s, c) => s + treeSize(c), 0);
}

/* ------------------------------------------------------------- view switcher */

export function notebookViewSwitchHtml(view: NotebookView): string {
  const views = VIEWS;
  return `<div class="nbv-switch" role="tablist" aria-label="${tHtml('notebook.view.label')}">${views
    .map(
      (v) => `<button type="button" role="tab" class="nbv-switch__btn${v === view ? ' is-active' : ''}" data-act="nb-view" data-view="${v}" aria-selected="${v === view}" title="${tHtml(VIEW_KEY[v])}">${ICON[v]}<span>${tHtml(VIEW_KEY[v])}</span></button>`,
    )
    .join('')}</div>`;
}

/* --------------------------------------------------------------- DOM helpers */

type Img = { thumb: string; title: string; pageUrl: string; credit: string } | null;

/**
 * How a card asks for its picture: word, language, saved sense, part of speech, early news, a
 * signal that is aborted when the card scrolls away (its requests not sent yet are then dropped),
 * and `again` when the card asks a second time after a search that found nothing (a pool that
 * failed a moment ago is then built again instead of being reused).
 */
export type WordImageFetcher = (
  lemma: string,
  lang?: string,
  gloss?: string,
  pos?: string,
  onPicture?: (img: Img) => void,
  signal?: AbortSignal,
  again?: boolean,
  senses?: string[],
) => Promise<Img>;

/** Card pictures being chosen at once, across every list on the page. */
const CARD_SLOTS = 4;
let cardRunning = 0;
const cardQueue = new Set<any>();
interface CardState {
  visible: boolean;
  near: boolean;
  fetch: WordImageFetcher;
  /** A card whose search ended without a picture waits until then before it asks again. */
  retryAt?: number;
  /** When the card exhausted its in-view retries and turned empty; re-entering after a minute retries again. */
  emptyAt?: number;
  /** The running search for the card's picture, aborted when the card scrolls away. */
  ctl?: AbortController | null;
  /** Detaches this box from its IntersectionObservers once loaded or disconnected. */
  unobserve?: () => void;
}
const cardState = new WeakMap<any, CardState>();
/** A card whose search found nothing is asked again when it comes back into view after this. */
const CARD_RETRY_MS = 20_000;
/** An `is-empty` card that leaves and re-enters the viewport after this long gets a fresh retry. */
const CARD_REENTER_RETRY_MS = 60_000;

/**
 * A card behind the top card of a closed pile cannot be seen, so it waits until its pile opens
 * or the table is scattered.
 */
function coveredCard(box: any): boolean {
  const card = box.closest?.('[data-pile][data-rank]');
  if (!card || card.getAttribute('data-rank') === '0') return false;
  const table = card.closest?.('[data-layout]');
  if (!table || table.getAttribute('data-layout') !== 'piles') return false;
  const key = card.getAttribute('data-pile') || '';
  const pile = table.querySelector?.(`.nbv-pile[data-pile="${String(key).replace(/"/g, '\\"')}"]`);
  return !(pile && pile.getAttribute('aria-expanded') === 'true');
}

/**
 * Puts a card's picture in once its bytes are here (picture-load.ts: asked again after a failed
 * request, never shown half-loaded); until then the card keeps its letter.
 */
function showPicture(box: any, img: Img): void {
  if (!img || !img.thumb) return;
  if (box.getAttribute('data-img-want') === img.thumb) return;
  box.setAttribute('data-img-want', img.thumb);
  // A card asking again does not wait out the minute a failed picture is otherwise left alone,
  // or its retries 20 and 40 seconds later would never reach the network.
  void loadPicture(img.thumb, { again: (cardTries.get(box) || 0) > 0 }).then((src) => {
    // A later picture for the card (a better fit found by a slower source) has taken its place.
    if (box.getAttribute('data-img-want') !== img.thumb) return;
    if (src) placePicture(box, img, src);
    else if (!box.querySelector('img')) {
      box.removeAttribute('data-img-want');
      markRetry(box);
    }
  });
}

function placePicture(box: any, img: NonNullable<Img>, src: string): void {
  box.classList?.remove?.('is-empty');
  let el = box.querySelector('img');
  if (el && el.getAttribute('src') === src) return;
  if (!el) {
    el = box.ownerDocument.createElement('img');
    el.decoding = 'async';
    el.alt = '';
    el.referrerPolicy = 'no-referrer';
    el.addEventListener('load', () => {
      box.classList.add('has-img');
      const st = cardState.get(box);
      st?.unobserve?.();
      if (st) st.unobserve = undefined;
      cardQueue.delete(box);
    });
    box.appendChild(el);
  }
  el.src = src;
  // The picture's credit, on hover; the phone's full-screen viewer shows it too.
  el.title = `${img.title} · ${img.credit}`;
}

/** Starts the next cards: on screen first, then the ones about to scroll in. */
function pumpCards(): void {
  // Prune detached boxes so cardQueue never retains disconnected DOM nodes.
  for (const b of [...cardQueue]) {
    if (b.isConnected === false) {
      stopCard(b);
      const st = cardState.get(b);
      st?.unobserve?.();
      if (st) st.unobserve = undefined;
      cardQueue.delete(b);
    }
  }
  while (cardRunning < CARD_SLOTS && cardQueue.size) {
    const now = Date.now();
    const ready = Array.from(cardQueue).filter((b) => b.isConnected !== false && !coveredCard(b) && !((cardState.get(b)?.retryAt || 0) > now));
    const next = ready.find((b) => cardState.get(b)?.visible) || ready.find((b) => cardState.get(b)?.near);
    if (!next) return;
    cardQueue.delete(next);
    startCard(next);
  }
}

/**
 * Triggers pending card picture loads (called directly when piles open or Expand All toggles,
 * uncovering cards that were already registered while hidden inside a closed pile).
 */
export function pumpWordImages(): void {
  pumpCards();
}

registerCardImagePump(pumpWordImages);

/** Searches a card may make again after one ended without a picture while it stayed on screen. */
const CARD_RETRIES = 3;
const cardTries = new WeakMap<any, number>();

/**
 * Lets a card whose search ended without a picture ask again: at once when it comes back into
 * view after being cut off, otherwise after CARD_RETRY_MS while it is on screen, up to CARD_RETRIES
 * times; after that, `emptyAt` lets it retry again when it re-enters the viewport after a minute.
 */
function markRetry(box: any, cutOff = false): void {
  const st = cardState.get(box);
  if (!st || box.querySelector('img')) return;
  const tries = cardTries.get(box) || 0;
  if (!cutOff && tries >= CARD_RETRIES) {
    st.emptyAt = Date.now();
    return;
  }
  if (!cutOff) cardTries.set(box, tries + 1);
  st.emptyAt = undefined;
  box.removeAttribute('data-img-done');
  st.retryAt = cutOff ? 0 : Date.now() + CARD_RETRY_MS;
  if (cutOff) return;
  setTimeout(() => {
    if (box.isConnected === false || box.hasAttribute('data-img-done') || !(st.visible || st.near)) return;
    cardQueue.add(box);
    pumpCards();
  }, CARD_RETRY_MS + 50);
}

function parseCardSenses(box: any, gloss?: string): string[] | undefined {
  const raw = box.getAttribute?.('data-img-senses');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const list = parsed.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 3);
        if (list.length) return list;
      }
    } catch {
      const parts = String(raw).split('|').map((s) => s.trim()).filter(Boolean).slice(0, 3);
      if (parts.length) return parts;
    }
  }
  return gloss ? [gloss] : undefined;
}

function startCard(box: any): void {
  const st = cardState.get(box);
  if (!st) return;
  box.setAttribute('data-img-done', '1');
  cardRunning += 1;
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  st.ctl = ctl;
  let released = false;
  // The card's place among the four is given back when its search ends or it scrolls away.
  const release = () => {
    if (released) return;
    released = true;
    if (st.ctl === ctl) st.ctl = null;
    cardRunning -= 1;
    pumpCards();
  };
  cardRelease.set(box, release);
  const lemma = box.getAttribute('data-img-lemma') || '';
  const gloss = box.getAttribute('data-img-gloss') || undefined;
  const pos = box.getAttribute('data-img-pos') || undefined;
  const senses = parseCardSenses(box, gloss);
  void st
    .fetch(
      lemma,
      box.getAttribute('data-img-lang') || undefined,
      gloss,
      pos,
      (img) => showPicture(box, img),
      ctl?.signal,
      (cardTries.get(box) || 0) > 0,
      senses,
    )
    .then((img) => {
      if (img && img.thumb) {
        showPicture(box, img);
        return;
      }
      if (box.querySelector('img') || box.hasAttribute('data-img-want')) return;
      box.classList.add('is-empty');
      markRetry(box, !!ctl?.signal.aborted);
    })
    .catch(() => markRetry(box, !!ctl?.signal.aborted))
    .finally(release);
}

const cardRelease = new WeakMap<any, () => void>();

/** A card that scrolled away stops its search: its requests not sent yet are dropped. */
function stopCard(box: any): void {
  const st = cardState.get(box);
  if (!st?.ctl) return;
  st.ctl.abort();
  cardRelease.get(box)?.();
}

/**
 * Fill each `[data-img-lemma]` box with a picture: boxes on screen first, then those within
 * about a screen of it, four at a time. A box that scrolls away before its turn is dropped from
 * the queue, and one whose search is running stops it and gives its place to the next (its
 * requests not sent yet are dropped); either is asked for again when it returns. A card hidden in
 * a closed pile waits, and a picture shows as soon as the first source finds it and its bytes
 * have loaded. The word's saved sense and part of speech
 * go along, so the picture is checked against what the word means.
 */
export function fillWordImages(root: any, fetchImage: WordImageFetcher): void {
  // Boxes already waiting for a picture keep their place in the queue; the card table calls
  // this again each time it draws more cards or uncovers cards in a pile that just opened.
  const boxes: any[] = Array.from(root?.querySelectorAll?.('[data-img-lemma]:not([data-img-done])') || []).filter((b) => !cardState.has(b));
  if (!boxes.length) {
    pumpCards();
    return;
  }
  for (const b of boxes) cardState.set(b, { visible: false, near: false, fetch: fetchImage });
  const IO = (globalThis as any).IntersectionObserver;
  if (!IO) {
    boxes.slice(0, 24).forEach((b) => {
      (cardState.get(b) as { near: boolean }).near = true;
      cardQueue.add(b);
    });
    pumpCards();
    return;
  }
  const track = (key: 'visible' | 'near') => (items: any[]) => {
    const now = Date.now();
    for (const it of items) {
      const st = cardState.get(it.target);
      if (!st) continue;
      if (it.target.isConnected === false) {
        stopCard(it.target);
        st.unobserve?.();
        st.unobserve = undefined;
        cardQueue.delete(it.target);
        continue;
      }
      const wasInView = st.visible || st.near;
      st[key] = it.isIntersecting;
      const inView = st.visible || st.near;
      // A card more than a screen away stops its search, so the cards on screen go first.
      if (!inView) stopCard(it.target);
      // Bug 6E: an empty card that left and re-entered view after a minute retries instead of staying empty forever.
      if (
        !wasInView &&
        inView &&
        st.emptyAt &&
        now - st.emptyAt >= CARD_REENTER_RETRY_MS &&
        !it.target.querySelector?.('img')
      ) {
        st.emptyAt = undefined;
        st.retryAt = 0;
        it.target.classList?.remove?.('is-empty');
        it.target.removeAttribute?.('data-img-done');
      }
      if (it.target.hasAttribute('data-img-done')) continue;
      if (inView) cardQueue.add(it.target);
      else cardQueue.delete(it.target);
    }
    pumpCards();
  };
  const seen = new IO(track('visible'), { rootMargin: '0px' });
  const near = new IO(track('near'), { rootMargin: '600px 0px' });
  for (const b of boxes) {
    seen.observe(b);
    near.observe(b);
    const st = cardState.get(b);
    if (st) {
      st.unobserve = () => {
        seen.unobserve(b);
        near.unobserve(b);
      };
    }
  }
  // A pile opening or the table being scattered uncovers cards without moving them in or out of
  // view; capture phase ensures this still runs even when attachCardTable stops bubble propagation.
  if (root?.addEventListener && !pumpRoots.has(root)) {
    pumpRoots.add(root);
    root.addEventListener('click', () => setTimeout(pumpCards, 50), { capture: true });
  }
  pumpCards();
}

const pumpRoots = new WeakSet<object>();
