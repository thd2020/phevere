/**
 * Borderless scanned-text / pinned-screenshot window (packages/core/src/ocr-view.ts).
 *
 * - Picture mode is edge-to-edge borderless with a hover-reveal floating toolbar.
 * - Drag non-text areas, the floating bar, or Alt+drag anywhere to move the window;
 *   drag recognized words to select, copy, or look them up (PixPin convention).
 * - Ctrl+wheel (or plain wheel when pinned) smoothly scales the window itself;
 *   Alt+wheel (or Shift+wheel when pinned) adjusts opacity; middle-click resets both.
 * - P toggles Pin (always on top); right-click opens the full native context menu.
 */
import './fonts';
import '@phevere/core/ocr-view.css';
import './ocr-result.css';
import { OcrView, ocrBarHtml, type OcrViewHost, type OcrViewMode } from '@phevere/core/ocr-view';
import { extractSentence } from '@phevere/core';
import type { OcrPage } from '@phevere/core/ocr-layout';
import type { UnitResult } from '@phevere/core/ocr-translate';
import { t } from '@phevere/core/i18n/runtime';
import { windowLanguageReady } from './ui-language';

type Rect = { x: number; y: number; width: number; height: number };

const api = (window as any).ocrResultAPI as {
  data: () => Promise<{
    image: string;
    page: OcrPage;
    pinned: boolean;
    scaleFactor: number;
    baseWidth?: number;
    baseHeight?: number;
    supportsOpacity?: boolean;
    platform?: string;
    initialMode?: 'original' | 'picture';
    ocrState?: 'idle' | 'ready' | 'empty';
  } | null>;
  recognize: () => Promise<{
    page: OcrPage;
    ocrState: 'ready' | 'empty';
    message?: string;
    retryable?: boolean;
  } | null>;
  onPageUpdated: (cb: (page: OcrPage) => void) => () => void;
  onMenuAction: (cb: (msg: { action: string; value?: number }) => void) => () => void;
  copyText: (text: string) => Promise<void>;
  copyImage: (png: ArrayBuffer) => Promise<void>;
  saveImage: (png: ArrayBuffer) => Promise<{ saved: boolean }>;
  lookup: (x: number, y: number, text: string, sentence?: string) => void;
  translateInfo: () => Promise<{ languages: { code: string; name: string }[] }>;
  translateTarget: (sample: string) => Promise<string>;
  setTranslateTarget: (code: string) => Promise<void>;
  translate: (texts: string[], to: string, id: number) => Promise<UnitResult[]>;
  cancelTranslate: (id: number) => void;
  setPinned: (pinned: boolean) => Promise<boolean>;
  setOpacity: (opacity: number) => Promise<number>;
  getBounds: () => Promise<{ bounds: Rect; workArea: Rect; scaleFactor: number } | null>;
  resize: (req: {
    width: number;
    height: number;
    x?: number;
    y?: number;
    aspectRatio?: number;
    minWidth?: number;
    minHeight?: number;
  }) => Promise<Rect | null>;
  dragStart: () => void;
  dragMove: () => void;
  dragEnd: () => void;
  showContextMenu: (state: {
    pinned: boolean;
    hasText: boolean;
    ocrEmpty?: boolean;
    canTranslate: boolean;
    mode: OcrViewMode;
    translated: boolean;
    editing?: boolean;
    opacity: number;
  }) => void;
  close: () => void;
};

/**
 * Translation goes through the main process, which cannot see the run's `wanted`. Each request
 * has an id, and a request the page no longer wants is cancelled there, so its queued engine
 * requests are dropped unsent.
 */
const asking = new Map<number, () => boolean>();
let lastAsk = 0;
let watch = 0;
function translateAsked(texts: string[], to: string, wanted: () => boolean): Promise<UnitResult[]> {
  const id = ++lastAsk;
  asking.set(id, wanted);
  if (!watch) {
    watch = window.setInterval(() => {
      for (const [k, w] of asking) {
        if (w()) continue;
        asking.delete(k);
        api.cancelTranslate(k);
      }
      if (!asking.size) {
        window.clearInterval(watch);
        watch = 0;
      }
    }, 200);
  }
  return api.translate(texts, to, id).finally(() => asking.delete(id));
}

const root = document.querySelector<HTMLElement>('.ocr-view')!;
const barEl = root.querySelector<HTMLElement>('.ocr-window__bar')!;
const stage = root.querySelector<HTMLElement>('.ocr-window__stage')!;
const frame = root.querySelector<HTMLElement>('.ocr-frame')!;
const img = frame.querySelector<HTMLImageElement>('img')!;
const toastEl = root.querySelector<HTMLElement>('.ocr-window__toast')!;

let toastTimer = 0;
function toast(message: string): void {
  toastEl.textContent = message;
  toastEl.classList.add('is-on');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('is-on'), 1200);
}

async function start(): Promise<void> {
  // Subscribe before awaiting IPC/decode so fast background OCR never races past listener setup.
  let pendingPage: OcrPage | null = null;
  let applyPageUpdate: ((nextPage: OcrPage) => void) | null = null;
  api.onPageUpdated((nextPage) => {
    if (applyPageUpdate) applyPageUpdate(nextPage);
    else pendingPage = nextPage;
  });

  let onLanguageChange: (() => void) | null = null;
  await windowLanguageReady(() => onLanguageChange?.());
  const data = await api.data();
  if (!data) return;

  let page: OcrPage = pendingPage && pendingPage.blocks?.length ? pendingPage : data.page;
  let ocrState: 'idle' | 'ready' | 'empty' =
    pendingPage && pendingPage.blocks?.length
      ? 'ready'
      : data.ocrState || (page.blocks?.length ? 'ready' : 'idle');
  pendingPage = null;
  let pinned = Boolean(data.pinned);
  const supportsOpacity = data.supportsOpacity !== false;
  if (data.platform) root.dataset.platform = data.platform;
  let opacity = 1;
  let zoom = 1;
  let minZoom = 0.35;
  const initialMode: 'original' | 'picture' = data.initialMode || (ocrState === 'ready' ? 'picture' : 'original');
  let lastMode: OcrViewMode = initialMode;
  let modeSeq = 0;
  let programmaticResize = 0;
  let savedPicBounds: Rect | null = null;
  let hoverLeaveTimer = 0;
  let barCollapseTimer = 0;

  const scaleFactor = data.scaleFactor || window.devicePixelRatio || 1;
  const initBaseW = data.baseWidth && data.baseWidth > 0 ? data.baseWidth : 0;
  const initBaseH = data.baseHeight && data.baseHeight > 0 ? data.baseHeight : 0;
  const baseWidth = () => Math.max(1, Math.round(initBaseW || page.width / scaleFactor));
  const baseHeight = () => Math.max(1, Math.round(initBaseH || page.height / scaleFactor));
  const aspectRatio = () => (page.width > 0 && page.height > 0 ? page.width / page.height : 0);

  const resizeWindow = async (req: Parameters<typeof api.resize>[0]): Promise<Rect | null> => {
    programmaticResize += 1;
    try {
      return await api.resize(req);
    } finally {
      window.requestAnimationFrame(() => {
        programmaticResize = Math.max(0, programmaticResize - 1);
      });
    }
  };

  const { languages } = await api.translateInfo().catch(() => ({ languages: [] as { code: string; name: string }[] }));

  const syncPinUi = () => {
    root.classList.toggle('is-pinned', pinned);
    const pinBtn = barEl.querySelector<HTMLElement>('[data-ocr-win-act="pin"]');
    if (pinBtn) {
      const label = pinned ? t('lexicon.ocr.unpin') : t('lexicon.ocr.pin');
      pinBtn.setAttribute('aria-pressed', String(pinned));
      pinBtn.setAttribute('aria-label', label);
      pinBtn.setAttribute('title', label);
    }
  };

  let view: OcrView | null = null;

  const renderBar = () => {
    barEl.innerHTML = ocrBarHtml({
      threeModes: true,
      mode: view ? view.mode : initialMode,
      ocrEmpty: ocrState === 'empty',
      saveImage: true,
      copyImage: true,
      translate: languages.length > 0,
      pin: true,
      pinned,
      close: true,
      compact: true,
    });
    syncPinUi();
  };

  renderBar();
  img.src = data.image;
  await img.decode().catch((): undefined => undefined);

  // If the picture was clamped to fit the screen on open, start at that fit scale so it is not pre-scrolled.
  if (stage.clientWidth > 0 && stage.clientHeight > 0) {
    const initialFit = Math.min(1, stage.clientWidth / baseWidth(), stage.clientHeight / baseHeight());
    if (Number.isFinite(initialFit) && initialFit > 0 && initialFit < 0.99) {
      zoom = Math.max(0.1, initialFit);
      minZoom = Math.min(0.35, zoom);
    }
  }

  const buildHost = (): OcrViewHost => ({
    copyText: async (text: string) => {
      await api.copyText(text);
      toast(t('common.copied'));
    },
    copyImage: async (png: Blob) => {
      await api.copyImage(await png.arrayBuffer());
      toast(t('common.copied'));
    },
    saveImage: async (png: Blob) => {
      const r = await api.saveImage(await png.arrayBuffer());
      if (r.saved) toast(t('popup.scanText.saved'));
    },
    ensureOcr: async () => {
      if (ocrState === 'ready' && page.blocks.length) return page;
      if (ocrState === 'empty') {
        toast(t('lexicon.ocr.noText'));
        return null;
      }
      let res: Awaited<ReturnType<typeof api.recognize>> = null;
      try {
        res = await api.recognize();
      } catch {
        toast(t('lexicon.ocr.noText'));
        return null;
      }
      if (!res) return null;
      if (res.ocrState === 'ready' && res.page?.blocks?.length) {
        page = res.page;
        ocrState = 'ready';
        return page;
      }
      if (!res.retryable) {
        ocrState = 'empty';
        // Disable text modes in place without replacing barEl.innerHTML so keyboard focus stays intact.
        const noText = t('lexicon.ocr.noText');
        const active = document.activeElement;
        let moveFocus = false;
        barEl.querySelectorAll<HTMLButtonElement>('[data-ocr-act="picture"],[data-ocr-act="text"]').forEach((b) => {
          if (b === active) moveFocus = true;
          b.disabled = true;
          b.title = noText;
        });
        if (moveFocus) barEl.querySelector<HTMLElement>('[data-ocr-act="original"]')?.focus();
      }
      toast(res.message || t('lexicon.ocr.noText'));
      return null;
    },
    translator: languages.length
      ? {
          languages,
          target: (sample: string) => api.translateTarget(sample),
          setTarget: (code: string) => void api.setTranslateTarget(code),
          translate: (texts: string[], to: string, wanted: () => boolean) => translateAsked(texts, to, wanted),
        }
      : undefined,
  });

  const syncBarVisibilityLock = () => {
    // Keep the floating bar visible while OCR, translation progress, or Retry is active so status stays legible.
    const statusVisible = Boolean(
      barEl.querySelector('.ocr-bar__ocr-status:not([hidden]), .ocr-bar__tr:not([hidden]), [data-ocr-act="retry"]:not([hidden])'),
    );
    root.classList.toggle('is-bar-pinned', statusVisible);
  };

  let layoutRaf = 0;

  const layout = () => {
    if (view?.mode === 'text') {
      syncBarVisibilityLock();
      return;
    }
    const sw = Math.max(1, stage.clientWidth);
    const sh = Math.max(1, stage.clientHeight);
    const wantW = baseWidth() * zoom;
    const wantH = baseHeight() * zoom;
    const overflow = wantW > sw + 2 || wantH > sh + 2;
    stage.classList.toggle('is-scrollable', overflow);
    if (overflow) {
      frame.style.width = `${Math.round(wantW)}px`;
      frame.style.height = `${Math.round(wantH)}px`;
    } else {
      // Fill edge-to-edge when window aspect matches the bitmap within HiDPI rounding (~3%);
      // only letterbox when the window cannot match (tiny min-clamped strips or Linux free-resize).
      const ratio = aspectRatio();
      const winRatio = sw / sh;
      if (ratio > 0 && Math.abs(winRatio - ratio) / ratio > 0.03) {
        const fit = Math.min(sw / ratio, sh);
        frame.style.width = `${Math.round(fit * ratio)}px`;
        frame.style.height = `${Math.round(fit)}px`;
      } else {
        frame.style.width = `${sw}px`;
        frame.style.height = `${sh}px`;
      }
    }
    view?.fit();
    syncBarVisibilityLock();
  };

  const scheduleLayout = () => {
    if (layoutRaf) return;
    layoutRaf = window.requestAnimationFrame(() => {
      layoutRaf = 0;
      layout();
    });
  };

  const createView = (startMode: OcrViewMode = initialMode) => {
    view?.destroy();
    view = new OcrView(root, page, img, buildHost(), { initialMode: startMode });
    layout();
  };

  // Apply any OCR page pushed while awaiting translateInfo / img.decode().
  if (pendingPage && pendingPage.blocks?.length) {
    page = pendingPage;
    ocrState = 'ready';
    pendingPage = null;
    renderBar();
  }
  createView(initialMode);

  // Keep image modes (Original / Selectable) tight in place; expand comfortably for Plain text and restore on return.
  const handleModeTransition = async (nextMode: OcrViewMode) => {
    const prevWasText = lastMode === 'text';
    const nextIsText = nextMode === 'text';
    if (nextMode === lastMode) return;
    lastMode = nextMode;
    if (prevWasText === nextIsText) {
      layout();
      return;
    }
    const seq = ++modeSeq;
    if (nextIsText) {
      const info = await api.getBounds();
      if (seq !== modeSeq || !info) return;
      savedPicBounds = info.bounds;
      const w = Math.max(info.bounds.width, 480);
      const h = Math.max(info.bounds.height, 340);
      await resizeWindow({ width: w, height: h, aspectRatio: 0, minWidth: 320, minHeight: 220 });
    } else {
      const ratio = aspectRatio();
      if (savedPicBounds) {
        const target = savedPicBounds;
        savedPicBounds = null;
        await resizeWindow({
          x: target.x,
          y: target.y,
          width: target.width,
          height: target.height,
          aspectRatio: ratio,
        });
      } else {
        await resizeWindow({ width: baseWidth() * zoom, height: baseHeight() * zoom, aspectRatio: ratio });
      }
      if (seq === modeSeq) layout();
    }
  };

  const modeObserver = new MutationObserver(() => {
    const cur: OcrViewMode =
      root.dataset.mode === 'text' ? 'text' : root.dataset.mode === 'original' ? 'original' : 'picture';
    if (cur !== lastMode) void handleModeTransition(cur);
    syncBarVisibilityLock();
  });
  modeObserver.observe(root, { attributes: true, attributeFilter: ['data-mode', 'class'] });

  const statusObserver = new MutationObserver(syncBarVisibilityLock);
  statusObserver.observe(barEl, { subtree: true, attributes: true, childList: true });

  onLanguageChange = () => {
    renderBar();
    view?.render();
    syncBarVisibilityLock();
  };

  // Receive an OCR layout pushed from main without losing pinned state or active mode.
  applyPageUpdate = (nextPage) => {
    if (!nextPage || !nextPage.blocks?.length) {
      ocrState = 'empty';
      renderBar();
      view?.render();
      return;
    }
    page = nextPage;
    ocrState = 'ready';
    view?.setPage(page);
    renderBar();
    view?.render();
    layout();
  };

  const togglePin = async () => {
    pinned = await api.setPinned(!pinned);
    syncPinUi();
    toast(pinned ? t('popup.scanText.pinned') : t('popup.scanText.unpinned'));
  };

  const setOpacity = async (next: number) => {
    if (!supportsOpacity) return;
    opacity = await api.setOpacity(next);
    toast(`${Math.round(opacity * 100)}%`);
  };

  const setZoom = async (next: number) => {
    const clamped = Math.max(minZoom, Math.min(4, next));
    zoom = clamped;
    if (view && view.mode !== 'text') {
      const info = await api.getBounds();
      if (info) {
        const targetW = baseWidth() * zoom;
        const targetH = baseHeight() * zoom;
        const maxW = Math.floor(info.workArea.width * 0.94);
        const maxH = Math.floor(info.workArea.height * 0.94);
        const fit = Math.min(1, maxW / Math.max(1, targetW), maxH / Math.max(1, targetH));
        await resizeWindow({
          width: Math.round(targetW * fit),
          height: Math.round(targetH * fit),
          aspectRatio: aspectRatio(),
        });
      }
    }
    layout();
  };

  const resetView = async () => {
    if (supportsOpacity && opacity !== 1) opacity = await api.setOpacity(1);
    if (view && view.mode !== 'text') {
      const info = await api.getBounds();
      const bw = baseWidth();
      const bh = baseHeight();
      const fit = info
        ? Math.min(1, Math.floor(info.workArea.width * 0.92) / bw, Math.floor(info.workArea.height * 0.92) / bh)
        : 1;
      zoom = Math.max(minZoom, fit);
      await resizeWindow({ width: Math.round(bw * zoom), height: Math.round(bh * zoom), aspectRatio: aspectRatio() });
    } else {
      zoom = 1;
    }
    layout();
  };

  new ResizeObserver(() => {
    if (view?.mode === 'text') return;
    if (programmaticResize === 0 && !stage.classList.contains('is-scrollable')) {
      const bw = baseWidth();
      if (bw > 0 && stage.clientWidth > 0) {
        const inferred = stage.clientWidth / bw;
        if (Math.abs(inferred - zoom) > 0.04) zoom = Math.max(minZoom, Math.min(4, inferred));
      }
    }
    scheduleLayout();
  }).observe(stage);

  // Hover-reveal corner capsule + smooth leftward expansion when pointer enters the bar.
  const setHovered = (on: boolean) => {
    window.clearTimeout(hoverLeaveTimer);
    if (on) {
      root.classList.add('is-hovered');
    } else {
      hoverLeaveTimer = window.setTimeout(() => {
        root.classList.remove('is-hovered');
        root.classList.remove('is-bar-expanded');
      }, 140);
    }
  };
  const clearStaleSelecting = (e: PointerEvent) => {
    if (selecting && (e.buttons & 1) === 0) {
      selecting = false;
      root.classList.remove('is-selecting');
    }
  };
  document.addEventListener('pointerenter', (e) => {
    clearStaleSelecting(e);
    setHovered(true);
  });
  document.addEventListener('pointermove', (e) => {
    clearStaleSelecting(e);
    if (!root.classList.contains('is-hovered')) setHovered(true);
  });
  document.addEventListener('pointerleave', () => setHovered(false));

  barEl.addEventListener('pointerenter', () => {
    window.clearTimeout(barCollapseTimer);
    root.classList.add('is-bar-expanded');
  });
  barEl.addEventListener('pointerleave', () => {
    window.clearTimeout(barCollapseTimer);
    barCollapseTimer = window.setTimeout(() => root.classList.remove('is-bar-expanded'), 220);
  });

  // Window-level buttons (More / Pin / Close) inside the floating toolbar.
  root.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-ocr-win-act]');
    if (!btn) return;
    const act = btn.dataset.ocrWinAct;
    if (act === 'more') {
      root.classList.add('is-bar-expanded');
      const firstAction = barEl.querySelector<HTMLElement>('.ocr-bar__more button:not([hidden])');
      firstAction?.focus();
    } else if (act === 'pin') void togglePin();
    else if (act === 'close') api.close();
  });

  // PixPin-style drag-to-move vs text-selection:
  // - Drag on non-text areas, the floating bar background, or Alt+drag anywhere moves the window.
  // - Normal drag over recognized words selects text for copy and instant lookup.
  let dragging = false;
  let selecting = false;
  let hadSelectingPress = false;
  let dragPointerId = -1;
  const endDrag = () => {
    if (selecting) {
      selecting = false;
      root.classList.remove('is-selecting');
    }
    if (!dragging) return;
    dragging = false;
    dragPointerId = -1;
    root.classList.remove('is-dragging');
    api.dragEnd();
  };

  root.addEventListener('pointerdown', (e) => {
    if (e.button === 1) {
      e.preventDefault();
      void resetView();
      return;
    }
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('button, select, input, a, [contenteditable]')) return;
    // Do not hijack clicks on native scrollbars when zoomed past the viewport.
    if (target === stage && (e.offsetX >= stage.clientWidth || e.offsetY >= stage.clientHeight)) return;
    const onBar = Boolean(target.closest('.ocr-window__bar'));
    const onText = Boolean(target.closest('.ocr-w, .ocr-ln, .ocr-tr, .ocr-text'));
    if (!e.altKey && onText && !onBar) {
      selecting = true;
      hadSelectingPress = true;
      root.classList.add('is-selecting');
      return;
    }
    hadSelectingPress = false;
    e.preventDefault();
    dragging = true;
    dragPointerId = e.pointerId;
    root.classList.add('is-dragging');
    try {
      root.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic events may not have an active pointer */
    }
    api.dragStart();
  });

  root.addEventListener('pointermove', (e) => {
    if (!dragging || (dragPointerId !== -1 && e.pointerId !== dragPointerId)) return;
    api.dragMove();
  });
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  window.addEventListener('blur', endDrag);

  // Wheel zoom & opacity (Ctrl+wheel always zooms; plain wheel zooms when pinned and not scrolling).
  // Chromium converts Shift+wheel vertical ticks into deltaX, so opacity reads deltaY || deltaX.
  stage.addEventListener(
    'wheel',
    (e) => {
      if (e.altKey || (pinned && e.shiftKey)) {
        if (!supportsOpacity) return;
        const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
        if (!delta) return;
        e.preventDefault();
        const dir = delta < 0 ? 1 : -1;
        void setOpacity(Math.round((opacity + dir * 0.1) * 10) / 10);
        return;
      }
      if (!e.deltaY) return;
      const canPlainZoom = pinned && view?.mode !== 'text' && !stage.classList.contains('is-scrollable');
      if (e.ctrlKey || e.metaKey || canPlainZoom) {
        e.preventDefault();
        const dir = e.deltaY < 0 ? 1 : -1;
        void setZoom(zoom * (dir > 0 ? 1.1 : 1 / 1.1));
      }
    },
    { passive: false },
  );

  // Right-click native context menu (gives 1-click access even on tiny screenshots).
  root.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('[contenteditable]')) return;
    e.preventDefault();
    api.showContextMenu({
      pinned,
      hasText: page.blocks.length > 0,
      ocrEmpty: ocrState === 'empty',
      canTranslate: languages.length > 0,
      mode: view ? view.mode : initialMode,
      translated: Boolean(view?.translated),
      editing: root.classList.contains('is-editing'),
      opacity,
    });
  });

  api.onMenuAction((msg) => {
    if (!msg || !view) return;
    if (msg.action === 'toggle-pin') void togglePin();
    else if (msg.action === 'translate') void view.act('translate');
    else if (msg.action === 'original') void view.act('original');
    else if (msg.action === 'picture') void view.act('picture');
    else if (msg.action === 'text') void view.act('text');
    else if (msg.action === 'edit') void view.act('edit');
    else if (msg.action === 'copy-all') void view.act('copy-all');
    else if (msg.action === 'copy-image') void view.act('copy-image');
    else if (msg.action === 'save-image') void view.act('save-image');
    else if (msg.action === 'opacity' && typeof msg.value === 'number') void setOpacity(msg.value);
    else if (msg.action === 'reset-view') void resetView();
  });

  window.addEventListener('keydown', (e) => {
    const targetEl = e.target as HTMLElement | null;
    const editing = Boolean(targetEl?.isContentEditable);
    const inFormControl = targetEl instanceof HTMLSelectElement || targetEl instanceof HTMLInputElement || targetEl instanceof HTMLTextAreaElement;
    if (e.key === 'Escape') {
      if (e.defaultPrevented || editing) return;
      e.preventDefault();
      if (view?.editing) {
        void view.act('edit');
        return;
      }
      api.close();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
      e.preventDefault();
      api.close();
      return;
    }
    if (!editing && !inFormControl && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      void togglePin();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !editing && !view?.selectionText()) {
      e.preventDefault();
      void view?.act(view.mode === 'text' ? 'copy-all' : 'copy-image');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) void setZoom(zoom * 1.2);
    else if ((e.ctrlKey || e.metaKey) && e.key === '-') void setZoom(zoom / 1.2);
    else if ((e.ctrlKey || e.metaKey) && e.key === '0') void resetView();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !editing && !inFormControl) {
      e.preventDefault();
      if (view?.mode === 'original') return;
      const scope = root.querySelector(view?.mode === 'text' ? '.ocr-text' : '.ocr-layer');
      if (!scope) return;
      const r = document.createRange();
      r.selectNodeContents(scope);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    } else return;
    e.preventDefault();
  });

  // Select to look up, as in the main window: a short selection of words opens the pop-up.
  let timer = 0;
  document.addEventListener('mouseup', (e) => {
    const cameFromText = hadSelectingPress;
    hadSelectingPress = false;
    if (dragging || !cameFromText || !view) return;
    if ((e.target as HTMLElement).closest('button, select, [contenteditable]')) return;
    const text = view.selectionText().trim();
    if (!text || text.length > 80 || !/[\p{L}\p{N}]/u.test(text)) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!view || view.selectionText().trim() !== text) return;
      const paragraphs = page.blocks
        .flatMap((b) => b.paragraphs || [])
        .map((p) => (p.lines || []).map((l) => l.text).join(' '))
        .filter(Boolean);
      let sentence: string | undefined;
      for (const para of paragraphs) {
        sentence = extractSentence(para, text);
        if (sentence) break;
      }
      api.lookup(e.screenX || 0, e.screenY || 0, text, sentence);
    }, 280);
  });
}

void start();
