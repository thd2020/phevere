/**
 * Preload for the fullscreen OCR region picker.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { exposeUiLanguage } from './ui-language-bridge';

exposeUiLanguage();

contextBridge.exposeInMainWorld('ocrOverlayAPI', {
  complete: (region: { x: number; y: number; width: number; height: number; mode?: 'scan' | 'pin'; global?: boolean }) => {
    ipcRenderer.send('ocr-overlay-complete', region);
  },
  cancel: (reason?: string) => {
    ipcRenderer.send('ocr-overlay-cancel', reason || '');
  },
  setMode: (mode: 'scan' | 'pin') => {
    ipcRenderer.send('ocr-overlay-set-mode', mode);
  },
  activate: () => {
    ipcRenderer.send('ocr-overlay-activate');
  },
  dragStart: (x: number, y: number, mode: 'scan' | 'pin') => {
    ipcRenderer.send('ocr-overlay-drag-start', { x, y, mode });
  },
  dragEnd: (mode: 'scan' | 'pin') => {
    ipcRenderer.send('ocr-overlay-drag-end', mode);
  },
  onMode: (cb: (mode: 'scan' | 'pin') => void) => {
    ipcRenderer.on('ocr-overlay-mode', (_event, mode: 'scan' | 'pin') => cb(mode));
  },
  onActive: (cb: (active: boolean) => void) => {
    ipcRenderer.on('ocr-overlay-active', (_event, active: boolean) => cb(!!active));
  },
  onBounds: (cb: (origin: { x: number; y: number }) => void) => {
    ipcRenderer.on('ocr-overlay-bounds', (_event, origin: { x: number; y: number }) => cb(origin));
  },
  onDragRect: (
    cb: (payload: {
      rect: { x: number; y: number; width: number; height: number } | null;
      cursor?: { x: number; y: number };
    }) => void,
  ) => {
    ipcRenderer.on('ocr-overlay-rect', (_event, payload) => cb(payload));
  },
});
