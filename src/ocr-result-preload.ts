/**
 * Preload for the borderless scanned-text / pinned-screenshot window (ocr-result.ts):
 * page data, background OCR updates, pinning, smooth drag/resize/opacity, context menu,
 * clipboard/save, in-place lookups, and translation.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { exposeUiLanguage } from './ui-language-bridge';
import { installInPageHover } from './in-page-hover-bridge';

exposeUiLanguage();
installInPageHover();

contextBridge.exposeInMainWorld('ocrResultAPI', {
  data: (): Promise<{
    image: string;
    page: unknown;
    pinned: boolean;
    scaleFactor: number;
    baseWidth: number;
    baseHeight: number;
    supportsOpacity: boolean;
    platform: string;
    initialMode: 'original' | 'picture';
    ocrState: 'idle' | 'ready' | 'empty';
  } | null> => ipcRenderer.invoke('ocr-result-data'),
  recognize: (): Promise<{
    page: unknown;
    ocrState: 'ready' | 'empty';
    message?: string;
    retryable?: boolean;
  } | null> => ipcRenderer.invoke('ocr-result-recognize'),
  onPageUpdated: (cb: (page: unknown) => void): (() => void) => {
    const handler = (_e: unknown, page: unknown) => cb(page);
    ipcRenderer.on('ocr-result-page', handler);
    return () => ipcRenderer.removeListener('ocr-result-page', handler);
  },
  onMenuAction: (cb: (msg: { action: string; value?: number }) => void): (() => void) => {
    const handler = (_e: unknown, msg: { action: string; value?: number }) => cb(msg);
    ipcRenderer.on('ocr-result-menu-action', handler);
    return () => ipcRenderer.removeListener('ocr-result-menu-action', handler);
  },
  copyText: (text: string): Promise<void> => ipcRenderer.invoke('ocr-result-copy-text', text),
  copyImage: (png: ArrayBuffer): Promise<void> => ipcRenderer.invoke('ocr-result-copy-image', png),
  saveImage: (png: ArrayBuffer): Promise<{ saved: boolean }> => ipcRenderer.invoke('ocr-result-save-image', png),
  lookup: (x: number, y: number, text: string, sentence?: string) => ipcRenderer.send('show-popup', { x, y, text, sentence }),
  translateInfo: (): Promise<{ languages: { code: string; name: string }[] }> => ipcRenderer.invoke('ocr-result-tr-info'),
  translateTarget: (sample: string): Promise<string> => ipcRenderer.invoke('ocr-result-tr-target', sample),
  setTranslateTarget: (code: string): Promise<void> => ipcRenderer.invoke('ocr-result-tr-set', code),
  translate: (texts: string[], to: string, id: number): Promise<unknown> => ipcRenderer.invoke('ocr-result-tr', texts, to, id),
  cancelTranslate: (id: number) => ipcRenderer.send('ocr-result-tr-cancel', id),
  setPinned: (pinned: boolean): Promise<boolean> => ipcRenderer.invoke('ocr-result-set-pinned', pinned),
  setOpacity: (opacity: number): Promise<number> => ipcRenderer.invoke('ocr-result-set-opacity', opacity),
  getBounds: (): Promise<{
    bounds: { x: number; y: number; width: number; height: number };
    workArea: { x: number; y: number; width: number; height: number };
    scaleFactor: number;
  } | null> => ipcRenderer.invoke('ocr-result-bounds'),
  resize: (req: {
    width: number;
    height: number;
    x?: number;
    y?: number;
    aspectRatio?: number;
    minWidth?: number;
    minHeight?: number;
  }): Promise<{ x: number; y: number; width: number; height: number } | null> => ipcRenderer.invoke('ocr-result-resize', req),
  dragStart: () => ipcRenderer.send('ocr-result-drag-start'),
  dragMove: () => ipcRenderer.send('ocr-result-drag-move'),
  dragEnd: () => ipcRenderer.send('ocr-result-drag-end'),
  showContextMenu: (state: {
    pinned: boolean;
    hasText: boolean;
    ocrEmpty?: boolean;
    canTranslate: boolean;
    mode: 'original' | 'picture' | 'text';
    translated: boolean;
    editing?: boolean;
    opacity: number;
  }) => ipcRenderer.send('ocr-result-context-menu', state),
  close: () => ipcRenderer.send('ocr-result-close'),
});
