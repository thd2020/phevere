/**
 * Hover-to-lookup: when the cursor dwells over a word, emit a ContextEvent.
 *
 * Prefer UIA RangeFromPoint (selectable text). If that returns nothing, OCR a
 * line-shaped strip under the cursor (unselectable UI) and pick the word box.
 */

import { screen, BrowserWindow } from 'electron';
import { wrapConsole } from '../logger';
import { isLookupWorthy, normalizeQuery } from './text-normalize';
import { contextCaptureHub } from './context-capture';
import { captureAroundPoint } from './screen-capture';
import { ocrEngine, lineNearPoint, textNearPoint } from './ocr-engine';
import type { WordAtPoint } from './native-selection';

const console = wrapConsole('hover-lookup');

export interface HoverLookupOptions {
  /** Mouse must stay within this many DIP pixels. */
  moveTolerancePx?: number;
  /** Dwell before probing the word under the cursor. */
  dwellMs?: number;
  /** Minimum gap between hover popups. */
  cooldownMs?: number;
  /** Half-width of the first OCR crop (DIP). Height is derived from this. */
  ocrHalfWidthPx?: number;
  /** Skip OCR fallback (e.g. scan in flight, missing pack, or pointer on selection). */
  skipOcr?: (point?: { x: number; y: number }) => boolean;
  /** Skip OCR fallback for explicit trigger lookups (e.g. OCR pack missing or scan already in flight). */
  skipTriggerOcr?: (point?: { x: number; y: number }) => boolean;
  /** Skip while any of these windows are focused. */
  isBlocked?: () => boolean;
  /** Primary button state; a press after a selection ends that selection's hold on hover. */
  isMouseDown?: () => boolean;
  /** True if the primary mouse button was pressed between polls (catches fast clicks). */
  wasMousePressed?: () => boolean;
  /** True while the pointer is over one of Phevere's own windows (clicking there does not deselect an external app). */
  isOverOwnWindow?: () => boolean;
  /** Monotonic counter incremented when the user types/edits text (clears stale holds & hover cache). */
  getTypingSeq?: () => number;
  /** Longest a selection keeps hover quiet when no press is seen. */
  selectionHoldMs?: number;
  /**
   * A result counts only while the pointer is still this close (DIP) to where the dwell
   * started. UIA and OCR take hundreds of ms, and a word read after the pointer left
   * would open the strip where the pointer used to be.
   */
  staleTolerancePx?: number;
  /** UIA word-at-point; returns empty when unavailable. */
  getWordAtPoint?: (x: number, y: number) => WordAtPoint | Promise<WordAtPoint>;
  /** A read asked for (requestNow) landed on a Phevere window, at this DIP point: that page reads its own word. */
  onOwnWindow?: (x: number, y: number) => void;
  /** A read asked for (requestNow) landed on an active selection at this DIP point. */
  onSelectionHit?: (x: number, y: number, selectionText?: string, selectionPending?: boolean) => void;
  /** A read asked for (requestNow) found no word under the pointer (blank space). */
  onEmptyForced?: (x: number, y: number) => void;
  /** Called when an active selection hold clears (by outside click or expiry). */
  onSelectionHoldCleared?: () => void;
  /**
   * Pointer in DIP. Default: Electron's. Plasma Wayland passes KWin's, because
   * Xwayland's copy freezes while the pointer is over a native Wayland window.
   */
  cursor?: { point: () => { x: number; y: number }; start?: () => void; stop?: () => void };
}

const DEFAULTS = {
  moveTolerancePx: 6,
  dwellMs: 450,
  cooldownMs: 900,
  /**
   * First-pass crop is a *line strip*, not a word square. PP-OCR/DBNet finds
   * text instances; word bounds come from those boxes (glyph height), not DIP.
   */
  ocrHalfWidthPx: 180,
  selectionHoldMs: 60_000,
  staleTolerancePx: 24,
};

/** How long a {@link HoverLookupService.requestNow} waits for the running probe to finish. */
const FORCED_PROBE_MS = 2500;

export interface PointProbeResult {
  word: string;
  x: number;
  y: number;
  own: boolean;
  hasSelection: boolean;
  /** True only when the native OS control itself reported a live selection (false for non-UIA held-point fallback). */
  liveSelection: boolean;
  selectionText: string;
  selectionAnchor?: { x: number; y: number; space: 'dip' | 'physical' };
  pointInSelection: boolean;
  selectionPending: boolean;
}

export class HoverLookupService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private anchor = { x: 0, y: 0 };
  private dwellStartedAt = 0;
  private dwellConsumed = false;
  private lastEmitText = '';
  private lastEmitAt = 0;
  private lastEmitPoint: { x: number; y: number } | null = null;
  private lastSeenTypingSeq = 0;
  /** The last word's strip closed with the pointer still on it; stay quiet there until it leaves. */
  private quietUntilLeave = false;
  /** Until this time the next tick probes at once, skipping the dwell and the repeat checks. */
  private forcedUntil = 0;
  private probing = false;
  /** Bumped by every selection, so a probe that started before it cannot emit after it. */
  private generation = 0;
  private heldAt = 0;
  private heldPoint: { x: number; y: number } | null = null;
  private heldText = '';
  private heldInternal = false;
  private heldTypingSeq = 0;
  private heldSawRelease = false;
  private readonly opts: Required<
    Omit<
      HoverLookupOptions,
      | 'isBlocked'
      | 'getWordAtPoint'
      | 'onOwnWindow'
      | 'onSelectionHit'
      | 'onEmptyForced'
      | 'onSelectionHoldCleared'
      | 'skipOcr'
      | 'skipTriggerOcr'
      | 'cursor'
      | 'isMouseDown'
      | 'wasMousePressed'
      | 'isOverOwnWindow'
      | 'getTypingSeq'
    >
  > &
    Pick<
      HoverLookupOptions,
      | 'isBlocked'
      | 'getWordAtPoint'
      | 'onOwnWindow'
      | 'onSelectionHit'
      | 'onEmptyForced'
      | 'onSelectionHoldCleared'
      | 'skipOcr'
      | 'skipTriggerOcr'
      | 'cursor'
      | 'isMouseDown'
      | 'wasMousePressed'
      | 'isOverOwnWindow'
      | 'getTypingSeq'
    >;

  constructor(options: HoverLookupOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.opts.cursor?.start?.();
    const pos = this.cursorPoint();
    this.anchor = { x: pos.x, y: pos.y };
    this.dwellStartedAt = Date.now();
    this.dwellConsumed = false;
    this.lastSeenTypingSeq = this.currentTypingSeq();
    this.timer = setInterval(() => void this.tick(), 80);
    console.log('Hover lookup started');
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.opts.cursor?.stop?.();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    console.log('Hover lookup stopped');
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Note an active text selection. Drop any probe already running, keep hover quiet at
   * `point` (and fallback OCR there) until a click outside Phevere or typing clears the selection,
   * while allowing hover once the pointer deliberately moves onto another word elsewhere.
   * When `point` is omitted, the selection location is unknown so the hold covers everywhere.
   */
  holdForSelection(
    point?: { x: number; y: number } | { internal?: boolean; text?: string } | null,
    opts?: { text?: string; internal?: boolean },
  ): void {
    const isPoint =
      !!point &&
      'x' in point &&
      'y' in point &&
      typeof point.x === 'number' &&
      typeof point.y === 'number' &&
      Number.isFinite(point.x) &&
      Number.isFinite(point.y);
    const meta = isPoint ? opts : (point as { text?: string; internal?: boolean } | null) || opts;
    this.generation += 1;
    this.heldAt = Date.now();
    this.heldPoint = isPoint ? { x: (point as { x: number; y: number }).x, y: (point as { x: number; y: number }).y } : null;
    this.heldText = typeof meta?.text === 'string' ? meta.text.trim().toLowerCase() : '';
    this.heldInternal = !!meta?.internal;
    this.heldTypingSeq = this.currentTypingSeq();
    this.heldSawRelease = !this.opts.isMouseDown?.();
    this.opts.wasMousePressed?.();
  }

  /** Clear any active selection hold so hover resumes everywhere immediately. */
  clearSelectionHold(): void {
    const wasHeld = !!this.heldAt;
    this.heldAt = 0;
    this.heldPoint = null;
    this.heldText = '';
    this.heldInternal = false;
    this.heldTypingSeq = 0;
    this.heldSawRelease = false;
    if (wasHeld) this.opts.onSelectionHoldCleared?.();
  }

  /** True if the primary mouse button is currently held down. */
  isPointerDown(): boolean {
    return !!this.opts.isMouseDown?.();
  }

  /** Current pointer position in DIP (uses KWin watched cursor on Plasma Wayland). */
  getCursorPoint(): { x: number; y: number } {
    return this.cursorPoint();
  }

  private currentTypingSeq(): number {
    try {
      const n = this.opts.getTypingSeq?.() ?? 0;
      return typeof n === 'number' && Number.isFinite(n) ? n : 0;
    } catch {
      return 0;
    }
  }

  /**
   * Editing/typing after a selection replaces or collapses it, and editing a word invalidates
   * any in-flight probe or cooldown so hovering right after an edit reads the new word.
   * Keep `lastEmitText`/`lastEmitPoint` with `quietUntilLeave = true` so an *unchanged* word
   * under a parked cursor never re-opens and steals focus while the user types elsewhere.
   */
  private syncTypingInvalidation(pos?: { x: number; y: number }): void {
    const seq = this.currentTypingSeq();
    if (this.heldAt && seq !== this.heldTypingSeq) {
      this.clearSelectionHold();
    }
    if (seq !== this.lastSeenTypingSeq) {
      this.lastSeenTypingSeq = seq;
      this.generation += 1;
      this.lastEmitAt = 0;
      if (this.lastEmitPoint) this.quietUntilLeave = true;
      if (pos) this.resetDwell(pos.x, pos.y);
      else this.dwellConsumed = false;
    }
  }

  /** True while the latest selection is still considered active (not clicked away, typed over, or expired). */
  isHeldBySelection(now = Date.now()): boolean {
    if (!this.heldAt) return false;
    if (this.currentTypingSeq() !== this.heldTypingSeq) {
      this.clearSelectionHold();
      return false;
    }
    if (now - this.heldAt > this.opts.selectionHoldMs) {
      this.clearSelectionHold();
      return false;
    }
    return true;
  }

  /** True while `point` is on or near the held selection (or the selection has no known point). */
  isPointHeldBySelection(point?: { x: number; y: number }, now = Date.now()): boolean {
    if (!this.isHeldBySelection(now)) return false;
    if (!this.heldPoint || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return true;
    return Math.hypot(point.x - this.heldPoint.x, point.y - this.heldPoint.y) <= this.opts.staleTolerancePx;
  }

  /**
   * Release the selection hold once a fresh mouse press lands outside Phevere's own windows
   * (clicking tabs, Pin, or Save on a pop-up does not deselect text in the app behind it).
   * Returns true only when the selection has no known point and must block probing globally.
   */
  private watchSelectionHold(pos: { x: number; y: number }): boolean {
    if (!this.isHeldBySelection()) return false;
    const down = !!this.opts.isMouseDown?.();
    const pressed = !!this.opts.wasMousePressed?.();
    if (!down) this.heldSawRelease = true;
    if (this.heldSawRelease && (down || pressed)) {
      if (!this.heldInternal && this.opts.isOverOwnWindow?.()) {
        return !this.heldPoint;
      }
      this.clearSelectionHold();
      this.resetDwell(pos.x, pos.y);
      return false;
    }
    return !this.heldPoint;
  }

  /** True while the pointer is still on the spot (DIP) a hover word was read at. */
  pointerNear(x: number, y: number, tolerancePx = this.opts.staleTolerancePx): boolean {
    const pos = this.cursorPoint();
    return Math.abs(pos.x - x) <= tolerancePx && Math.abs(pos.y - y) <= tolerancePx;
  }

  /**
   * Read the word under the pointer now instead of after a dwell. The trigger shortcut
   * uses this when the stored hover word is somewhere the pointer has left.
   */
  requestNow(): void {
    if (!this.running) return;
    this.forcedUntil = Date.now() + FORCED_PROBE_MS;
    if (!this.probing) {
      const pos = this.cursorPoint();
      this.resetDwell(pos.x, pos.y);
    }
    void this.tick();
  }

  /**
   * Direct live probe at a DIP screen point for explicit trigger lookups (Alt+C).
   * Bypasses dwell, cooldown, isBlocked, and passive hold so an open/focused pop-up never blocks
   * subsequent triggers and edited words are always read fresh under the current cursor.
   */
  async probeAtPoint(x: number, y: number): Promise<PointProbeResult> {
    // Sync outside clicks and typing first so an outside click within the last 80ms (or while
    // a slow passive probe was running) clears any stale selection hold before resolving Alt+C.
    this.watchSelectionHold({ x, y });
    this.syncTypingInvalidation();
    // Invalidate any in-flight passive probe and mark this spot consumed so a passive probe
    // cannot overwrite the triggered word or fire redundantly 80ms later.
    this.generation += 1;
    this.anchor = { x, y };
    this.dwellStartedAt = Date.now();
    this.dwellConsumed = true;

    let word = '';
    let hasSelection = false;
    let liveSelection = false;
    let selectionText = '';
    let selectionAnchor: { x: number; y: number; space: 'dip' | 'physical' } | undefined;
    let pointInSelection = false;
    let selectionPending = false;

    if (this.opts.getWordAtPoint) {
      try {
        const nativePt = process.platform === 'win32' ? cursorToNative(x, y) : { x, y };
        const hit = await this.opts.getWordAtPoint(nativePt.x, nativePt.y);
        if (hit?.own) {
          return {
            word: '',
            x,
            y,
            own: true,
            hasSelection: false,
            liveSelection: false,
            selectionText: '',
            pointInSelection: false,
            selectionPending: false,
          };
        }
        hasSelection = !!hit?.hasSelection;
        liveSelection = !!hit?.hasSelection && !hit?.selectionPending;
        selectionPending = !!hit?.selectionPending;
        selectionText = typeof hit?.selectionText === 'string' ? hit.selectionText.trim() : '';
        if (
          hit?.selectionAnchor &&
          typeof hit.selectionAnchor.x === 'number' &&
          typeof hit.selectionAnchor.y === 'number' &&
          Number.isFinite(hit.selectionAnchor.x) &&
          Number.isFinite(hit.selectionAnchor.y)
        ) {
          selectionAnchor = {
            x: hit.selectionAnchor.x,
            y: hit.selectionAnchor.y,
            space: process.platform === 'win32' ? 'physical' : 'dip',
          };
        }
        pointInSelection =
          !!hit?.pointInSelection ||
          (!!hit?.hasSelection && hit?.pointInSelection === undefined && !hit?.text && !selectionPending);
        if (pointInSelection) {
          return {
            word: '',
            x,
            y,
            own: false,
            hasSelection: true,
            liveSelection: true,
            selectionText,
            ...(selectionAnchor ? { selectionAnchor } : {}),
            pointInSelection: true,
            selectionPending,
          };
        }
        if (hit && hit.text && !wordBoxHolds(hit, nativePt)) {
          console.log('UIA word is beside the cursor; reading pixels instead', hit.text);
        } else if (hit && hit.text && isLookupWorthy(hit.text)) {
          const q = normalizeQuery(hit.text);
          if (q.kind === 'word' && q.trimmed) {
            word = q.trimmed;
          }
        }
      } catch (error) {
        console.warn('probeAtPoint getWordAtPoint failed', error);
      }
    }

    // Fallback for hosts that expose words without UIA selection ranges: if the pointer is
    // still sitting right on the held selection's own word, let the whole selection win.
    if (word && this.isPointHeldBySelection({ x, y }) && wordInHeldSelection(word, this.heldText)) {
      return {
        word: '',
        x,
        y,
        own: false,
        hasSelection: true,
        liveSelection: false,
        selectionText,
        pointInSelection: true,
        selectionPending,
      };
    }

    if (!word && !selectionPending) {
      // Non-UIA / clipboard-fallback app: if cursor sits on the held selection spot, let selection win.
      if (this.isPointHeldBySelection({ x, y })) {
        return {
          word: '',
          x,
          y,
          own: false,
          hasSelection: true,
          liveSelection: false,
          selectionText,
          pointInSelection: true,
          selectionPending: false,
        };
      }
      const skip = this.opts.skipTriggerOcr
        ? this.opts.skipTriggerOcr({ x, y })
        : this.opts.skipOcr?.({ x, y });
      if (!skip) {
        const picked = await ocrWordUnderCursor(x, y, this.opts.ocrHalfWidthPx);
        if (picked && isLookupWorthy(picked)) {
          word = picked.trim();
        }
      }
    }

    return {
      word,
      x,
      y,
      own: false,
      hasSelection,
      liveSelection,
      selectionText,
      ...(selectionAnchor ? { selectionAnchor } : {}),
      pointInSelection,
      selectionPending,
    };
  }

  /**
   * The strip that showed the last hover word closed, so that word may open it again.
   * A click that closed it usually leaves the pointer on the word; then the word opens
   * again only after the pointer has left it, or the strip would come straight back.
   */
  forgetLastEmit(): void {
    // Drop the post-close cooldown so editing a word and hovering back is never delayed.
    this.lastEmitAt = 0;
    const last = this.lastEmitPoint;
    if (last && this.pointerNear(last.x, last.y)) {
      this.quietUntilLeave = true;
      return;
    }
    this.lastEmitText = '';
    this.lastEmitPoint = null;
    this.quietUntilLeave = false;
  }

  private cursorPoint(): { x: number; y: number } {
    return this.opts.cursor ? this.opts.cursor.point() : screen.getCursorScreenPoint();
  }

  private resetDwell(x: number, y: number): void {
    this.anchor = { x, y };
    this.dwellStartedAt = Date.now();
    this.dwellConsumed = false;
  }

  private async tick(): Promise<void> {
    if (!this.running || this.probing) return;

    const pos = this.cursorPoint();
    this.syncTypingInvalidation(pos);

    // A trigger pressed during a selection hold or a drag is not carried over to
    // wherever the pointer is once it ends.
    if (this.watchSelectionHold(pos)) {
      this.forcedUntil = 0;
      this.resetDwell(pos.x, pos.y);
      return;
    }

    if (this.opts.isBlocked && this.opts.isBlocked()) {
      this.forcedUntil = 0;
      this.resetDwell(pos.x, pos.y);
      return;
    }

    const last = this.lastEmitPoint;
    if (this.quietUntilLeave && last && !this.pointerNear(last.x, last.y)) this.forgetLastEmit();

    const forced = Date.now() < this.forcedUntil;
    const dx = Math.abs(pos.x - this.anchor.x);
    const dy = Math.abs(pos.y - this.anchor.y);
    if (dx > this.opts.moveTolerancePx || dy > this.opts.moveTolerancePx) {
      this.resetDwell(pos.x, pos.y);
      if (!forced) return;
    }

    if (!forced) {
      if (this.dwellConsumed) return;
      if (Date.now() - this.dwellStartedAt < this.opts.dwellMs) return;
      // Wait out the cooldown without spending the dwell. When probe() returned early
      // for it, the dwell still counted as used, and a word hovered soon after the last
      // one never opened until the pointer moved again.
      if (Date.now() - this.lastEmitAt < this.opts.cooldownMs) return;
    }

    this.forcedUntil = 0;
    this.dwellConsumed = true;
    this.probing = true;
    try {
      await this.probe(this.anchor.x, this.anchor.y, forced);
    } finally {
      this.probing = false;
      // If a trigger arrived while a stale probe was finishing, run it right away.
      if (this.running && Date.now() < this.forcedUntil) {
        Promise.resolve().then((): void => {
          void this.tick();
        });
      }
    }
  }

  private async probe(x: number, y: number, forced = false): Promise<void> {
    const now = Date.now();
    const generation = this.generation;
    const startTypingSeq = this.currentTypingSeq();

    let text = '';
    const anchorX = x;
    const anchorY = y;

    // Only answer a trigger when this probe is still fresh, unblocked, un-edited, and at the pointer.
    // A stale passive probe finishing after the user moved, typed, or pressed Alt+C must never
    // swallow `forcedUntil` or overwrite with the old word.
    const stillAtAnchor = () =>
      generation === this.generation &&
      this.currentTypingSeq() === startTypingSeq &&
      !this.opts.isBlocked?.() &&
      this.pointerNear(anchorX, anchorY);
    const shouldAnswerTrigger = () => (forced || Date.now() < this.forcedUntil) && stillAtAnchor();

    if (this.opts.getWordAtPoint) {
      try {
        // Win32 UIA wants physical pixels; Electron cursor points are DIP.
        // Never use the UIA bounding rect as the popup anchor — those rects are
        // physical and on HiDPI they pin the strip to a workArea corner.
        const nativePt =
          process.platform === 'win32' ? cursorToNative(x, y) : { x, y };
        const hit = await this.opts.getWordAtPoint(nativePt.x, nativePt.y);
        // Phevere's own window or dialog: no OCR either, the page handles its own words.
        if (hit?.own) {
          if (shouldAnswerTrigger()) {
            this.forcedUntil = 0;
            this.opts.onOwnWindow?.(x, y);
          }
          return;
        }
        // Pointer is directly on an active selection (or a selection gesture is settling):
        // suppress passive hover/OCR, and let an explicit trigger look up the selection.
        // Note: native monitors now report `hasSelection: true` alongside `text` when a selection
        // exists *elsewhere* in the control (`pointInSelection: false`), so moving onto another
        // word still hovers normally.
        const onSelection =
          !!hit?.pointInSelection ||
          !!hit?.selectionPending ||
          (!!hit?.hasSelection && hit?.pointInSelection === undefined && !hit?.text);
        if (onSelection) {
          if (shouldAnswerTrigger()) {
            this.forcedUntil = 0;
            this.opts.onSelectionHit?.(anchorX, anchorY, hit.selectionText, !!hit.selectionPending);
          }
          return;
        }
        if (hit && hit.text && !wordBoxHolds(hit, nativePt)) {
          console.log('UIA word is beside the cursor; reading pixels instead', hit.text);
        } else if (hit && hit.text && isLookupWorthy(hit.text)) {
          const q = normalizeQuery(hit.text);
          if (q.kind === 'word' && q.trimmed) {
            text = q.trimmed;
          }
        }
      } catch (error) {
        console.warn('getWordAtPoint failed', error);
      }
    }

    // Fallback when a host exposes words without selection ranges: stay quiet while the
    // pointer is still on the held selection's own text.
    if (text && this.isPointHeldBySelection({ x: anchorX, y: anchorY }) && wordInHeldSelection(text, this.heldText)) {
      if (shouldAnswerTrigger()) {
        this.forcedUntil = 0;
        this.opts.onSelectionHit?.(anchorX, anchorY, undefined, false);
      }
      return;
    }

    if (!text) {
      // Non-UIA / clipboard-fallback app: do not OCR right on top of the freshly selected spot.
      if (this.isPointHeldBySelection({ x: anchorX, y: anchorY })) {
        if (shouldAnswerTrigger()) {
          this.forcedUntil = 0;
          this.opts.onSelectionHit?.(anchorX, anchorY, undefined, false);
        }
        return;
      }
      if (!this.opts.skipOcr?.({ x: anchorX, y: anchorY })) {
        const picked = await ocrWordUnderCursor(x, y, this.opts.ocrHalfWidthPx);
        if (picked && isLookupWorthy(picked)) {
          text = picked.trim();
        }
      }
    }

    if (!text) {
      if (shouldAnswerTrigger()) {
        this.forcedUntil = 0;
        this.opts.onEmptyForced?.(anchorX, anchorY);
      }
      return;
    }
    // UIA and OCR take hundreds of ms; drop probes invalidated by a new selection, block, or move.
    if (!stillAtAnchor()) return;
    // Jitter inside one word restarts the dwell; that must not move the strip. The same
    // word somewhere else, or after its strip closed, is a new lookup.
    const last = this.lastEmitPoint;
    const t = this.opts.staleTolerancePx;
    if (
      !forced &&
      text === this.lastEmitText &&
      last &&
      Math.abs(last.x - anchorX) <= t &&
      Math.abs(last.y - anchorY) <= t &&
      (this.quietUntilLeave || now - this.lastEmitAt < this.opts.cooldownMs * 3)
    ) {
      return;
    }

    const requested = shouldAnswerTrigger();
    this.lastEmitText = text;
    this.lastEmitAt = now;
    this.lastEmitPoint = { x: anchorX, y: anchorY };
    this.quietUntilLeave = false;
    this.forcedUntil = 0;

    contextCaptureHub.emit({
      text,
      x: anchorX,
      y: anchorY,
      timestamp: Date.now(),
      origin: 'hover',
      coordSpace: 'dip',
      confidence: 0.85,
      ...(requested ? { requested: true } : {}),
    });
  }
}

function wordInHeldSelection(word: string, heldTextLower: string): boolean {
  if (!heldTextLower) return true;
  const w = word.trim().toLowerCase();
  if (!w) return false;
  if (w === heldTextLower) return true;
  // CJK/kana scripts do not delimit words with spaces.
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(w)) {
    return heldTextLower.includes(w);
  }
  let from = 0;
  while (from <= heldTextLower.length - w.length) {
    const idx = heldTextLower.indexOf(w, from);
    if (idx < 0) return false;
    const before = idx > 0 ? heldTextLower[idx - 1] : '';
    const after = idx + w.length < heldTextLower.length ? heldTextLower[idx + w.length] : '';
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    from = idx + 1;
  }
  return false;
}

const HOVER_OCR_MAX_HALF_W = 360;
const HOVER_OCR_MAX_HALF_H = 80;

function cursorToNative(x: number, y: number): { x: number; y: number } {
  try {
    return screen.dipToScreenPoint({ x: Math.round(x), y: Math.round(y) });
  } catch {
    return { x, y };
  }
}

/**
 * Chromium answers RangeFromPoint with the neighbouring word at some page zooms and
 * window positions. Trust the UIA word only when its box contains the cursor.
 */
function wordBoxHolds(hit: WordAtPoint, pt: { x: number; y: number }): boolean {
  const b = hit.bounds;
  if (!b || !(b.width > 0) || !(b.height > 0)) return true;
  const pad = 2;
  return pt.x >= b.x - pad && pt.x <= b.x + b.width + pad && pt.y >= b.y - pad && pt.y <= b.y + b.height + pad;
}

function cursorInCapture(
  capture: { bounds: { x: number; y: number }; scaleFactor: number },
  x: number,
  y: number,
): { px: number; py: number; scale: number } {
  const scale = capture.scaleFactor || 1;
  return {
    px: (x - capture.bounds.x) * scale,
    py: (y - capture.bounds.y) * scale,
    scale,
  };
}

/**
 * Hover OCR: same probe for every PP-OCR pack.
 * 1) Line strip to find a glyph height under the cursor.
 * 2) Recrop a window sized from that height (not the det-box width — v5 boxes
 *    are tighter than v4 at the same unclip).
 * 3) Pick the token at the cursor in that window.
 */
function boxTouchesImageEdge(
  b: { x: number; y: number; width: number; height: number },
  imgW: number,
  imgH: number,
  pad = 3,
): boolean {
  return b.x <= pad || b.y <= pad || b.x + b.width >= imgW - pad || b.y + b.height >= imgH - pad;
}

async function ocrWordUnderCursor(x: number, y: number, halfW: number): Promise<string> {
  const halfWidth = Math.max(80, halfW);
  const halfHeight = Math.max(48, Math.round(halfWidth / 5));

  const run = async (hw: number, hh: number, upscale = 1) => {
    const capture = await captureAroundPoint(x, y, hw, hh);
    if (!capture) return null;
    const baseSize = capture.image.getSize();
    const imgW = upscale > 1 ? Math.round(baseSize.width * upscale) : baseSize.width;
    const imgH = upscale > 1 ? Math.round(baseSize.height * upscale) : baseSize.height;
    const png =
      upscale > 1 ? capture.image.resize({ width: imgW, height: imgH, quality: 'good' }).toPNG() : capture.png;
    const ocr = await ocrEngine.recognize(png);
    const { px, py, scale } = cursorInCapture(capture, x, y);
    return { ocr, px: px * upscale, py: py * upscale, scale: scale * upscale, imgW, imgH, capture, upscale };
  };

  let locate = await run(halfWidth, halfHeight, 1);
  if (!locate) return '';

  let hit = lineNearPoint(locate.ocr, locate.px, locate.py, { strict: true });
  const rawEmDip = hit?.bounds ? hit.bounds.height / (locate.scale || 1) : 0;
  // Re-run OCR at 2x on the already-captured crop when small text (~<=13 DIP) missed detection
  // or came back tiny; keeps hover from returning nothing on fine text in images.
  if (!hit || rawEmDip <= 13) {
    const size = locate.capture.image.getSize();
    const upW = Math.round(size.width * 2);
    const upH = Math.round(size.height * 2);
    const upPng = locate.capture.image.resize({ width: upW, height: upH, quality: 'good' }).toPNG();
    const ocr2 = await ocrEngine.recognize(upPng);
    const px2 = locate.px * 2;
    const py2 = locate.py * 2;
    const hit2 = lineNearPoint(ocr2, px2, py2, { strict: true });
    if (hit2) {
      locate = {
        ocr: ocr2,
        px: px2,
        py: py2,
        scale: locate.scale * 2,
        imgW: upW,
        imgH: upH,
        capture: locate.capture,
        upscale: 2,
      };
      hit = hit2;
    } else if (!hit) {
      return '';
    }
  }

  const clipped = !!(hit?.bounds && boxTouchesImageEdge(hit.bounds, locate.imgW, locate.imgH));
  let emDip = hit?.bounds ? Math.max(10, hit.bounds.height / (locate.scale || 1)) : 16;
  if (clipped) emDip = Math.max(emDip, emDip * 1.8, 28);
  const cjk = !!(hit?.text && /[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u309F\u30A0-\u30FF\uAC00-\uD7AF]/.test(hit.text)
    && !/[A-Za-z]{3,}/.test(hit.text));
  const wordHalfW = Math.min(
    HOVER_OCR_MAX_HALF_W,
    Math.max(halfWidth, Math.round(cjk ? emDip * 2 : emDip * 8), clipped ? 240 : 0),
  );
  const wordHalfH = Math.min(
    HOVER_OCR_MAX_HALF_H,
    Math.max(halfHeight, Math.round((emDip * 5) / 4), clipped ? 56 : 0),
  );
  const sameCrop = Math.abs(wordHalfW - halfWidth) < 8 && Math.abs(wordHalfH - halfHeight) < 8;
  const pass = sameCrop ? locate : (await run(wordHalfW, wordHalfH, locate.upscale)) || locate;
  return textNearPoint(pass.ocr, pass.px, pass.py, { strict: true }).trim();
}

/** True when any OCR overlay has focus, or the pointer is over the focused Phevere window. */
export function phevereWindowFocused(
  _main: BrowserWindow | null,
  _popups: BrowserWindow[],
  _settings: BrowserWindow | null,
  overlay: BrowserWindow | Iterable<BrowserWindow> | null,
  _external: BrowserWindow[]
): boolean {
  const focused = BrowserWindow.getFocusedWindow();
  if (!focused) return false;
  if (overlay) {
    if (typeof (overlay as Iterable<BrowserWindow>)[Symbol.iterator] === 'function') {
      for (const w of overlay as Iterable<BrowserWindow>) {
        if (focused === w) return true;
      }
    } else if (focused === overlay) {
      return true;
    }
  }
  // The pointer over the focused Phevere window: probing it would block the main thread that
  // window's own input runs through, and the page looks up its own words.
  const p = screen.getCursorScreenPoint();
  const b = focused.getBounds();
  return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
}
