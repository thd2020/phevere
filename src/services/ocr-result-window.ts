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

export interface OcrResultEntry {
  image: string;
  page: OcrPage;
  pinned: boolean;
  scaleFactor: number;
  baseWidth: number;
  baseHeight: number;
  supportsOpacity: boolean;
  platform: string;
}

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
const dragStarts = new Map<number, { cursor: { x: number; y: number }; bounds: Electron.Rectangle }>();
const pinnedWindows = new Set<BrowserWindow>();
let wired = false;
let translate: OcrResultTranslate | null = null;
let onCopyImageWritten: (() => void) | null = null;
let onPinnedCountChange: (() => void) | null = null;

export const MIN_OCR_WIN_W = 80;
export const MIN_OCR_WIN_H = 40;
export const MIN_OCR_OPACITY = 0.3;

export function configureOcrResultTranslate(t: OcrResultTranslate): void {
  translate = t;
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
}): ScreenRect {
  const sf = opts.scaleFactor > 0 ? opts.scaleFactor : 1;
  const rawW = opts.region ? opts.region.width : opts.pageWidth / sf;
  const rawH = opts.region ? opts.region.height : opts.pageHeight / sf;
  const maxW = Math.max(MIN_OCR_WIN_W, Math.floor(opts.workArea.width * 0.92));
  const maxH = Math.max(MIN_OCR_WIN_H, Math.floor(opts.workArea.height * 0.92));
  const fit = Math.min(1, maxW / Math.max(1, rawW), maxH / Math.max(1, rawH));
  const width = Math.max(MIN_OCR_WIN_W, Math.min(maxW, Math.round(rawW * fit)));
  const height = Math.max(MIN_OCR_WIN_H, Math.min(maxH, Math.round(rawH * fit)));
  const idealX = opts.region
    ? opts.region.x
    : (opts.near ? opts.near.x : opts.workArea.x + opts.workArea.width / 2) - width / 2;
  const idealY = opts.region
    ? opts.region.y
    : (opts.near ? opts.near.y : opts.workArea.y + opts.workArea.height / 2) - height / 2;
  const x = Math.round(Math.min(Math.max(opts.workArea.x, idealX), opts.workArea.x + opts.workArea.width - width));
  const y = Math.round(Math.min(Math.max(opts.workArea.y, idealY), opts.workArea.y + opts.workArea.height - height));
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
    return { bounds: b, workArea: display.workArea, scaleFactor: display.scaleFactor || 1 };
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
      if (typeof req.aspectRatio === 'number') applyAspectRatio(win, req.aspectRatio);
      const next =
        typeof req.x === 'number' && typeof req.y === 'number'
          ? {
              x: Math.round(
                Math.min(
                  Math.max(display.workArea.x, req.x),
                  display.workArea.x + display.workArea.width - Math.max(MIN_OCR_WIN_W, Math.round(req.width)),
                ),
              ),
              y: Math.round(
                Math.min(
                  Math.max(display.workArea.y, req.y),
                  display.workArea.y + display.workArea.height - Math.max(MIN_OCR_WIN_H, Math.round(req.height)),
                ),
              ),
              width: Math.max(MIN_OCR_WIN_W, Math.round(req.width)),
              height: Math.max(MIN_OCR_WIN_H, Math.round(req.height)),
            }
          : computeZoomBounds({
              current: cur,
              targetWidth: req.width,
              targetHeight: req.height,
              workArea: display.workArea,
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
        canTranslate?: boolean;
        mode?: 'picture' | 'text';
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
      const items: Electron.MenuItemConstructorOptions[] = [
        {
          label: t('lexicon.ocr.pin'),
          type: 'checkbox',
          checked: Boolean(state?.pinned),
          click: () => send('toggle-pin'),
        },
        { type: 'separator' },
      ];
      if (state?.hasText) {
        if (state.canTranslate) {
          items.push({
            label: t('common.translate'),
            type: 'checkbox',
            checked: Boolean(state.translated),
            click: () => send('translate'),
          });
        }
        items.push({
          label: state.mode === 'text' ? t('lexicon.ocr.picture') : t('lexicon.ocr.text'),
          click: () => send(state.mode === 'text' ? 'picture' : 'text'),
        });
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

/** Push finished background OCR layout into an already-open screenshot window. */
export function updateOcrResultPage(win: BrowserWindow, page: OcrPage): void {
  if (win.isDestroyed()) return;
  const id = win.webContents.id;
  const entry = pages.get(id);
  if (entry) {
    entry.page = page;
  }
  try {
    win.webContents.send('ocr-result-page', page);
  } catch {
    /* window may have closed */
  }
}

/**
 * Open the borderless window for one captured PNG, sized tightly to the picture with zero frame
 * padding. Placed in place at `opts.region` when coming from Region Scan, or centered on `opts.near`.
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
  icon?: Electron.NativeImage | string;
}): BrowserWindow {
  wire();
  const anchor = opts.region
    ? { x: Math.round(opts.region.x + opts.region.width / 2), y: Math.round(opts.region.y + opts.region.height / 2) }
    : opts.near || screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(anchor);
  const scaleFactor = display.scaleFactor || 1;
  const bounds = computeOcrWindowBounds({
    pageWidth: opts.page.width,
    pageHeight: opts.page.height,
    scaleFactor,
    workArea: display.workArea,
    region: opts.region,
    near: opts.near,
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
  const id = win.webContents.id;
  pages.set(id, {
    image: `data:image/png;base64,${opts.png.toString('base64')}`,
    page: opts.page,
    pinned,
    scaleFactor,
    baseWidth,
    baseHeight,
    supportsOpacity: process.platform !== 'linux',
    platform: process.platform,
  });
  win.on('closed', () => {
    pages.delete(id);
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
    dragStarts.delete(id);
    if (pinnedWindows.delete(win)) onPinnedCountChange?.();
    if (!win.isDestroyed()) win.destroy();
  });
  return win;
}
