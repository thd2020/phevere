/**
 * The scanned-text / pinned-screenshot window: one per captured image, borderless and sized
 * tightly to the picture so there is no dark frame around it (src/ocr-result.ts). Can be pinned
 * always-on-top on the desktop like Snipaste/PixPin while keeping in-place OCR text selection
 * and translation.
 */
import { BrowserWindow, Menu, clipboard, dialog, ipcMain, nativeImage, screen } from 'electron';
import * as fs from 'fs';
import type { OcrPage } from '@phevere/core/ocr-layout';
import { t } from '@phevere/core/i18n/runtime';
import type { UnitResult } from '@phevere/core/ocr-translate';
import { setWindowBounds, raiseFloatingWindowOnInteract } from './popup-placement';

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayLike {
  bounds: ScreenRect;
  workArea: ScreenRect;
  scaleFactor?: number;
}

export type OcrResultMode = 'original' | 'picture' | 'text';
export type OcrResultOcrState = 'idle' | 'ready' | 'empty';

export interface OcrResultEntry {
  image: string;
  page: OcrPage;
  pinned: boolean;
  scaleFactor: number;
  baseWidth: number;
  baseHeight: number;
  supportsOpacity: boolean;
  platform: string;
  initialMode: 'original' | 'picture';
  ocrState: OcrResultOcrState;
}

/** On-demand OCR for a captured screenshot window (runs only when user enters Selectable or Plain text). */
export type OcrResultRecognize = (
  png: Buffer,
) => Promise<{ page: OcrPage; message?: string; retryable?: boolean }>;

/** Translate in place: the main process owns the engines and the quick-translation target. */
export interface OcrResultTranslate {
  languages(): { code: string; name: string }[];
  target(sample: string): Promise<string>;
  setTarget(code: string): void;
  translate(texts: string[], to: string, wanted: () => boolean): Promise<UnitResult[]>;
}

/** Requests a window cancelled, by sender and id; their engine requests not yet sent are dropped. */
const cancelled = new Set<string>();

const pages = new Map<number, OcrResultEntry>();
const pngBuffers = new Map<number, Buffer>();
const recognizeInFlight = new Map<
  number,
  Promise<{ page: OcrPage; ocrState: 'ready' | 'empty'; message?: string; retryable?: boolean }>
>();
const dragStarts = new Map<number, { cursor: { x: number; y: number }; bounds: Electron.Rectangle }>();
const pinnedWindows = new Set<BrowserWindow>();
let wired = false;
let translate: OcrResultTranslate | null = null;
let recognize: OcrResultRecognize | null = null;
let onCopyImageWritten: (() => void) | null = null;
let onPinnedCountChange: (() => void) | null = null;

export const MIN_OCR_WIN_W = 80;
export const MIN_OCR_WIN_H = 40;
export const MIN_OCR_OPACITY = 0.3;

export function configureOcrResultTranslate(t: OcrResultTranslate): void {
  translate = t;
}

export function configureOcrResultRecognize(fn: OcrResultRecognize): void {
  recognize = fn;
}

export function configureOcrResultClipboard(opts: { onWriteImage?: () => void }): void {
  onCopyImageWritten = opts.onWriteImage || null;
}

export function configureOcrResultPinnedChange(cb: () => void): void {
  onPinnedCountChange = cb;
}

export function pinnedOcrWindowCount(): number {
  for (const w of Array.from(pinnedWindows)) {
    if (w.isDestroyed()) pinnedWindows.delete(w);
  }
  return pinnedWindows.size;
}

export function closeAllPinnedOcrWindows(): void {
  for (const w of Array.from(pinnedWindows)) {
    pinnedWindows.delete(w);
    if (!w.isDestroyed()) {
      try {
        w.close();
      } catch {
        /* ignore */
      }
    }
  }
  onPinnedCountChange?.();
}

function rectsIntersect(a: ScreenRect, b: ScreenRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/**
 * Pure geometry helper: work area covering the display(s) a rectangle touches.
 * A rectangle contained on one monitor uses that monitor's work area; a rectangle straddling
 * a monitor seam uses the bounding union of the touched monitors' work areas so cross-monitor
 * screenshots stay in place across the seam instead of snapping to one side.
 */
export function computeSpanWorkArea(
  rect: ScreenRect,
  displays: readonly DisplayLike[],
  fallback: ScreenRect,
): ScreenRect {
  const hit = displays.filter((d) => rectsIntersect(rect, d.bounds));
  if (!hit.length) return fallback;
  if (hit.length === 1) return hit[0].workArea;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let interLeft = -Infinity;
  let interTop = -Infinity;
  let interRight = Infinity;
  let interBottom = Infinity;
  for (const d of hit) {
    minX = Math.min(minX, d.workArea.x);
    minY = Math.min(minY, d.workArea.y);
    maxX = Math.max(maxX, d.workArea.x + d.workArea.width);
    maxY = Math.max(maxY, d.workArea.y + d.workArea.height);
    interLeft = Math.max(interLeft, d.workArea.x);
    interTop = Math.max(interTop, d.workArea.y);
    interRight = Math.min(interRight, d.workArea.x + d.workArea.width);
    interBottom = Math.min(interBottom, d.workArea.y + d.workArea.height);
  }
  // On uneven side-by-side monitors (horizontal seam), prefer the shared vertical band when
  // the rectangle fits inside it so zoom/Plain-text expansion never lands in dead void above
  // or below the shorter/offset display. Similarly intersect X for vertically stacked monitors.
  const sharedYValid =
    interBottom - interTop >= Math.max(MIN_OCR_WIN_H, rect.height) &&
    rect.y >= interTop - 2 &&
    rect.y + rect.height <= interBottom + 2;
  const sharedXValid =
    interRight - interLeft >= Math.max(MIN_OCR_WIN_W, rect.width) &&
    rect.x >= interLeft - 2 &&
    rect.x + rect.width <= interRight + 2;
  const x = sharedXValid ? interLeft : minX;
  const width = Math.max(1, (sharedXValid ? interRight : maxX) - x);
  const y = sharedYValid ? interTop : minY;
  const height = Math.max(1, (sharedYValid ? interBottom : maxY) - y);
  return { x, y, width, height };
}

/**
 * Pure geometry helper: tight borderless window bounds in DIPs for a captured picture.
 * Preserves aspect ratio when clamping to 92% of the display work area; places the window
 * directly at `region` when captured from Region Scan, or centered on `near` otherwise.
 */
export function computeOcrWindowBounds(opts: {
  pageWidth: number;
  pageHeight: number;
  scaleFactor: number;
  workArea: ScreenRect;
  region?: ScreenRect;
  near?: { x: number; y: number };
  displays?: readonly DisplayLike[];
}): ScreenRect {
  const effectiveWorkArea =
    opts.region && opts.displays?.length
      ? computeSpanWorkArea(opts.region, opts.displays, opts.workArea)
      : opts.workArea;
  const sf = opts.scaleFactor > 0 ? opts.scaleFactor : 1;
  const rawW = opts.region ? opts.region.width : opts.pageWidth / sf;
  const rawH = opts.region ? opts.region.height : opts.pageHeight / sf;
  const maxW = Math.max(MIN_OCR_WIN_W, Math.floor(effectiveWorkArea.width * 0.92));
  const maxH = Math.max(MIN_OCR_WIN_H, Math.floor(effectiveWorkArea.height * 0.92));
  const fit = Math.min(1, maxW / Math.max(1, rawW), maxH / Math.max(1, rawH));
  const width = Math.max(MIN_OCR_WIN_W, Math.min(maxW, Math.round(rawW * fit)));
  const height = Math.max(MIN_OCR_WIN_H, Math.min(maxH, Math.round(rawH * fit)));
  const idealX = opts.region
    ? opts.region.x
    : (opts.near ? opts.near.x : effectiveWorkArea.x + effectiveWorkArea.width / 2) - width / 2;
  const idealY = opts.region
    ? opts.region.y
    : (opts.near ? opts.near.y : effectiveWorkArea.y + effectiveWorkArea.height / 2) - height / 2;
  const x = Math.round(Math.min(Math.max(effectiveWorkArea.x, idealX), effectiveWorkArea.x + effectiveWorkArea.width - width));
  const y = Math.round(Math.min(Math.max(effectiveWorkArea.y, idealY), effectiveWorkArea.y + effectiveWorkArea.height - height));
  return { x, y, width, height };
}

/** Pure geometry helper: resize a borderless window around its current center inside `workArea`. */
export function computeZoomBounds(opts: {
  current: ScreenRect;
  targetWidth: number;
  targetHeight: number;
  workArea: ScreenRect;
  minWidth?: number;
  minHeight?: number;
}): ScreenRect {
  const minW = opts.minWidth ?? MIN_OCR_WIN_W;
  const minH = opts.minHeight ?? MIN_OCR_WIN_H;
  const maxW = Math.max(minW, Math.floor(opts.workArea.width * 0.94));
  const maxH = Math.max(minH, Math.floor(opts.workArea.height * 0.94));
  const width = Math.max(minW, Math.min(maxW, Math.round(opts.targetWidth)));
  const height = Math.max(minH, Math.min(maxH, Math.round(opts.targetHeight)));
  const cx = opts.current.x + opts.current.width / 2;
  const cy = opts.current.y + opts.current.height / 2;
  const x = Math.round(Math.min(Math.max(opts.workArea.x, cx - width / 2), opts.workArea.x + opts.workArea.width - width));
  const y = Math.round(Math.min(Math.max(opts.workArea.y, cy - height / 2), opts.workArea.y + opts.workArea.height - height));
  return { x, y, width, height };
}

function applyPinState(win: BrowserWindow, pinned: boolean): void {
  if (win.isDestroyed()) return;
  try {
    // Use 'floating' (not 'screen-saver') so lookup popups and system overlays stay above pinned shots on macOS.
    win.setAlwaysOnTop(pinned, pinned ? 'floating' : 'normal');
  } catch {
    win.setAlwaysOnTop(pinned);
  }
  if (process.platform !== 'win32') {
    try {
      win.setVisibleOnAllWorkspaces(pinned, { visibleOnFullScreen: pinned });
    } catch {
      /* ignore on platforms without workspace API */
    }
  }
  const prevSize = pinnedWindows.size;
  if (pinned) pinnedWindows.add(win);
  else pinnedWindows.delete(win);
  if (pinnedWindows.size !== prevSize) onPinnedCountChange?.();
}

function applyAspectRatio(win: BrowserWindow, ratio: number): void {
  if (win.isDestroyed()) return;
  try {
    win.setAspectRatio(Number.isFinite(ratio) && ratio > 0 ? ratio : 0);
  } catch {
    /* Linux window managers may ignore aspect ratio */
  }
}

function wire(): void {
  if (wired) return;
  wired = true;
  ipcMain.handle('ocr-result-data', (e) => pages.get(e.sender.id) || null);
  ipcMain.handle('ocr-result-recognize', async (e) => {
    const id = e.sender.id;
    const entry = pages.get(id);
    if (!entry) return null;
    if (entry.ocrState === 'ready') return { page: entry.page, ocrState: 'ready' as const };
    if (entry.ocrState === 'empty') return { page: entry.page, ocrState: 'empty' as const, message: t('lexicon.ocr.noText') };
    const existing = recognizeInFlight.get(id);
    if (existing) return existing;
    const png = pngBuffers.get(id);
    if (!png || !recognize) {
      entry.ocrState = 'empty';
      return { page: entry.page, ocrState: 'empty' as const, message: t('lexicon.ocr.noText') };
    }
    const job = (async () => {
      try {
        const res = await recognize!(png);
        const cur = pages.get(id);
        if (res.page?.blocks?.length) {
          if (cur) {
            cur.page = res.page;
            cur.ocrState = 'ready';
          }
          return { page: res.page, ocrState: 'ready' as const };
        }
        if (cur && !res.retryable) cur.ocrState = 'empty';
        return {
          page: res.page || entry.page,
          ocrState: 'empty' as const,
          message: res.message || t('lexicon.ocr.noText'),
          retryable: Boolean(res.retryable),
        };
      } finally {
        recognizeInFlight.delete(id);
      }
    })();
    recognizeInFlight.set(id, job);
    return job;
  });
  ipcMain.handle('ocr-result-tr-info', () => ({ languages: translate ? translate.languages() : [] }));
  ipcMain.handle('ocr-result-tr-target', (_e, sample: string) => (translate ? translate.target(String(sample || '')) : 'en'));
  ipcMain.handle('ocr-result-tr-set', (_e, code: string) => translate?.setTarget(String(code || '')));
  ipcMain.handle('ocr-result-tr', async (e, texts: unknown, to: string, id: number) => {
    const list = Array.isArray(texts) ? texts.map((x) => String(x || '')) : [];
    if (!translate) return list.map((): null => null);
    const key = `${e.sender.id}:${Number(id)}`;
    try {
      return await translate.translate(list, String(to || ''), () => !cancelled.has(key) && !e.sender.isDestroyed());
    } finally {
      cancelled.delete(key);
    }
  });
  ipcMain.on('ocr-result-tr-cancel', (e, id: number) => cancelled.add(`${e.sender.id}:${Number(id)}`));
  ipcMain.handle('ocr-result-copy-text', (_e, text: string) => {
    clipboard.writeText(String(text || ''));
  });
  ipcMain.handle('ocr-result-copy-image', (_e, png: ArrayBuffer) => {
    clipboard.writeImage(nativeImage.createFromBuffer(Buffer.from(png)));
    onCopyImageWritten?.();
  });
  ipcMain.handle('ocr-result-save-image', async (e, png: ArrayBuffer) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts = {
      defaultPath: `${t('main.ocrResult.fileName')}.png`,
      filters: [{ name: t('main.ocrResult.fileType.png'), extensions: ['png'] }],
    };
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return { saved: false };
    await fs.promises.writeFile(r.filePath, Buffer.from(png));
    return { saved: true };
  });
  ipcMain.handle('ocr-result-set-pinned', (e, pinned: boolean) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const next = Boolean(pinned);
    const entry = pages.get(e.sender.id);
    if (entry) entry.pinned = next;
    if (win) applyPinState(win, next);
    return next;
  });
  ipcMain.handle('ocr-result-set-opacity', (e, opacity: number) => {
    if (process.platform === 'linux') return 1;
    const win = BrowserWindow.fromWebContents(e.sender);
    const num = Number(opacity);
    const clamped = Math.max(MIN_OCR_OPACITY, Math.min(1, Number.isFinite(num) ? num : 1));
    if (win && !win.isDestroyed()) {
      try {
        win.setOpacity(clamped);
      } catch {
        /* ignore on platforms without opacity support */
      }
    }
    return clamped;
  });
  ipcMain.handle('ocr-result-bounds', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return null;
    const b = win.getBounds();
    const display = screen.getDisplayMatching(b);
    const workArea = computeSpanWorkArea(b, screen.getAllDisplays(), display.workArea);
    return { bounds: b, workArea, scaleFactor: display.scaleFactor || 1 };
  });
  ipcMain.handle(
    'ocr-result-resize',
    (
      e,
      req: {
        width: number;
        height: number;
        x?: number;
        y?: number;
        aspectRatio?: number;
        minWidth?: number;
        minHeight?: number;
      },
    ) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win || win.isDestroyed()) return null;
      const cur = win.getBounds();
      const display = screen.getDisplayMatching(cur);
      const allDisplays = screen.getAllDisplays();
      if (typeof req.aspectRatio === 'number') applyAspectRatio(win, req.aspectRatio);
      const targetW = Math.max(MIN_OCR_WIN_W, Math.round(req.width));
      const targetH = Math.max(MIN_OCR_WIN_H, Math.round(req.height));
      const hasPos = typeof req.x === 'number' && typeof req.y === 'number';
      const refRect: ScreenRect = hasPos ? { x: req.x!, y: req.y!, width: targetW, height: targetH } : cur;
      const workArea = computeSpanWorkArea(refRect, allDisplays, display.workArea);
      const clampedW = Math.min(targetW, Math.max(MIN_OCR_WIN_W, workArea.width));
      const clampedH = Math.min(targetH, Math.max(MIN_OCR_WIN_H, workArea.height));
      const next = hasPos
        ? {
            x: Math.round(Math.min(Math.max(workArea.x, req.x!), workArea.x + workArea.width - clampedW)),
            y: Math.round(Math.min(Math.max(workArea.y, req.y!), workArea.y + workArea.height - clampedH)),
            width: clampedW,
            height: clampedH,
          }
        : computeZoomBounds({
            current: cur,
            targetWidth: req.width,
            targetHeight: req.height,
            workArea,
            minWidth: req.minWidth,
            minHeight: req.minHeight,
          });
      setWindowBounds(win, next);
      return win.getBounds();
    },
  );
  ipcMain.on('ocr-result-drag-start', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return;
    dragStarts.set(e.sender.id, {
      cursor: screen.getCursorScreenPoint(),
      bounds: win.getBounds(),
    });
  });
  ipcMain.on('ocr-result-drag-move', (e) => {
    const start = dragStarts.get(e.sender.id);
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!start || !win || win.isDestroyed()) return;
    const cur = screen.getCursorScreenPoint();
    const nx = Math.round(start.bounds.x + (cur.x - start.cursor.x));
    const ny = Math.round(start.bounds.y + (cur.y - start.cursor.y));
    // Passing original width/height through setWindowBounds prevents mixed-DPI drift on Windows.
    setWindowBounds(win, { x: nx, y: ny, width: start.bounds.width, height: start.bounds.height });
  });
  ipcMain.on('ocr-result-drag-end', (e) => {
    dragStarts.delete(e.sender.id);
  });
  ipcMain.on('ocr-result-close', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win && !win.isDestroyed()) win.close();
  });
  ipcMain.on(
    'ocr-result-context-menu',
    (
      e,
      state: {
        pinned?: boolean;
        hasText?: boolean;
        ocrEmpty?: boolean;
        canTranslate?: boolean;
        mode?: OcrResultMode;
        translated?: boolean;
        editing?: boolean;
        opacity?: number;
      },
    ) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win || win.isDestroyed()) return;
      const send = (action: string, value?: number) => {
        if (!e.sender.isDestroyed()) e.sender.send('ocr-result-menu-action', { action, value });
      };
      const curOpacity = Math.round((Number(state?.opacity) || 1) * 100);
      const mode: OcrResultMode = state?.mode || 'original';
      const ocrEmpty = Boolean(state?.ocrEmpty);
      const items: Electron.MenuItemConstructorOptions[] = [
        {
          label: t('lexicon.ocr.pin'),
          type: 'checkbox',
          checked: Boolean(state?.pinned),
          click: () => send('toggle-pin'),
        },
        { type: 'separator' },
        {
          label: t('lexicon.ocr.originalImage'),
          type: 'radio',
          checked: mode === 'original',
          click: () => send('original'),
        },
        {
          label: t('lexicon.ocr.selectableImage'),
          type: 'radio',
          checked: mode === 'picture',
          enabled: !ocrEmpty,
          click: () => send('picture'),
        },
        {
          label: t('lexicon.ocr.plainText'),
          type: 'radio',
          checked: mode === 'text',
          enabled: !ocrEmpty,
          click: () => send('text'),
        },
        { type: 'separator' },
      ];
      if (mode !== 'original' && state?.hasText) {
        if (state.canTranslate) {
          items.push({
            label: t('common.translate'),
            type: 'checkbox',
            checked: Boolean(state.translated),
            click: () => send('translate'),
          });
        }
        items.push({
          label: t('common.edit'),
          type: 'checkbox',
          checked: Boolean(state.editing),
          click: () => send('edit'),
        });
        items.push({
          label: t('lexicon.ocr.copyAll'),
          click: () => send('copy-all'),
        });
        items.push({ type: 'separator' });
      }
      items.push(
        { label: t('lexicon.ocr.copyImage'), click: () => send('copy-image') },
        { label: t('lexicon.ocr.saveImage'), click: () => send('save-image') },
        { type: 'separator' },
      );
      if (process.platform !== 'linux') {
        items.push({
          label: t('main.ocrResult.opacity'),
          submenu: [100, 85, 70, 50].map((pct) => ({
            label: `${pct}%`,
            type: 'radio' as const,
            checked: Math.abs(curOpacity - pct) <= 7,
            click: () => send('opacity', pct / 100),
          })),
        });
      }
      items.push(
        { label: t('main.ocrResult.resetView'), click: () => send('reset-view') },
        { type: 'separator' },
        { label: t('common.close'), click: () => win.close() },
      );
      Menu.buildFromTemplate(items).popup({ window: win });
    },
  );
}

/** Push finished OCR layout into an already-open screenshot window. */
export function updateOcrResultPage(win: BrowserWindow, page: OcrPage): void {
  if (win.isDestroyed()) return;
  const id = win.webContents.id;
  const entry = pages.get(id);
  if (entry) {
    entry.page = page;
    entry.ocrState = page.blocks?.length ? 'ready' : 'empty';
  }
  try {
    win.webContents.send('ocr-result-page', page);
  } catch {
    /* window may have closed */
  }
}

/**
 * Open the borderless window for one captured PNG, sized tightly to the picture with zero frame
 * padding. Placed in place at `opts.region` (including across monitor seams) or centered on `opts.near`.
 */
export function openOcrResultWindow(opts: {
  png: Buffer;
  page: OcrPage;
  entry: string;
  preload: string;
  /** The interface language switches for the preload (ui-language-store.ts). */
  additionalArguments?: string[];
  /** Exact captured region in DIPs (opens in place for Region Scan). */
  region?: ScreenRect;
  near?: { x: number; y: number };
  /** Start pinned always-on-top on the desktop. */
  pinned?: boolean;
  /** Initial view mode: 'original' for fast screenshots, 'picture' for pre-recognised scans. */
  initialMode?: 'original' | 'picture';
  /** Whether OCR has already run on `page`, or should run lazily on demand. */
  ocrState?: OcrResultOcrState;
  icon?: Electron.NativeImage | string;
}): BrowserWindow {
  wire();
  const anchor = opts.region
    ? { x: Math.round(opts.region.x + opts.region.width / 2), y: Math.round(opts.region.y + opts.region.height / 2) }
    : opts.near || screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(anchor);
  const allDisplays = screen.getAllDisplays();
  const scaleFactor = display.scaleFactor || 1;
  const bounds = computeOcrWindowBounds({
    pageWidth: opts.page.width,
    pageHeight: opts.page.height,
    scaleFactor,
    workArea: display.workArea,
    region: opts.region,
    near: opts.near,
    displays: allDisplays,
  });
  const pinned = Boolean(opts.pinned);
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: MIN_OCR_WIN_W,
    minHeight: MIN_OCR_WIN_H,
    frame: false,
    resizable: true,
    movable: true,
    hasShadow: true,
    alwaysOnTop: pinned,
    show: false,
    title: t('main.ocrResult.title'),
    autoHideMenuBar: true,
    backgroundColor: '#1c1917',
    ...(opts.icon ? { icon: opts.icon } : {}),
    webPreferences: {
      preload: opts.preload,
      additionalArguments: opts.additionalArguments || [],
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  raiseFloatingWindowOnInteract(win);
  if (pinned) applyPinState(win, true);
  if (opts.page.width > 0 && opts.page.height > 0) {
    const pageRatio = opts.page.width / opts.page.height;
    const winRatio = bounds.width / Math.max(1, bounds.height);
    if (Math.abs(pageRatio - winRatio) / Math.max(pageRatio, winRatio) < 0.05) {
      applyAspectRatio(win, pageRatio);
    }
  }
  const baseWidth = Math.max(1, Math.round(opts.region ? opts.region.width : opts.page.width / scaleFactor));
  const baseHeight = Math.max(1, Math.round(opts.region ? opts.region.height : opts.page.height / scaleFactor));
  const ocrState: OcrResultOcrState = opts.ocrState ?? (opts.page.blocks?.length ? 'ready' : 'idle');
  const initialMode: 'original' | 'picture' = opts.initialMode ?? (ocrState === 'ready' ? 'picture' : 'original');
  const id = win.webContents.id;
  pngBuffers.set(id, opts.png);
  pages.set(id, {
    image: `data:image/png;base64,${opts.png.toString('base64')}`,
    page: opts.page,
    pinned,
    scaleFactor,
    baseWidth,
    baseHeight,
    supportsOpacity: process.platform !== 'linux',
    platform: process.platform,
    initialMode,
    ocrState,
  });
  win.on('closed', () => {
    pages.delete(id);
    pngBuffers.delete(id);
    recognizeInFlight.delete(id);
    dragStarts.delete(id);
    if (pinnedWindows.delete(win)) onPinnedCountChange?.();
  });
  const reveal = () => {
    if (!win.isDestroyed() && !win.isVisible()) {
      setWindowBounds(win, bounds);
      win.show();
      win.focus();
    }
  };
  win.once('ready-to-show', reveal);
  win.webContents.once('did-finish-load', () => setTimeout(reveal, 200));
  void win.loadURL(opts.entry).catch(() => {
    pages.delete(id);
    pngBuffers.delete(id);
    recognizeInFlight.delete(id);
    dragStarts.delete(id);
    if (pinnedWindows.delete(win)) onPinnedCountChange?.();
    if (!win.isDestroyed()) win.destroy();
  });
  return win;
}
