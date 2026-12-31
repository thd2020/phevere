/**
 * Hover lookup in every Phevere window. Each preload calls this, so the main window, Settings, the
 * pop-ups, the quick panel, the scanned-text window and opened web pages all hand the word under a
 * resting pointer to the main process, and answer the trigger shortcut pressed over them.
 */
import { ipcRenderer } from 'electron';
import { wireInPageHover } from './in-page-hover';

export function installInPageHover(): void {
  const start = (): void =>
    wireInPageHover(
      (x, y, word, requested, meta) =>
        ipcRenderer.send('in-page-hover', {
          x,
          y,
          text: word,
          requested: requested === true,
          ...(meta?.hasSelection ? { hasSelection: true } : {}),
          ...(meta?.selectionText ? { selectionText: meta.selectionText } : {}),
          ...(meta?.pointInSelection ? { pointInSelection: true } : {}),
          ...(meta?.selectionAnchor ? { selectionAnchor: meta.selectionAnchor } : {}),
          ...(typeof meta?.seq === 'number' ? { seq: meta.seq } : {}),
        }),
      (answer) => {
        ipcRenderer.removeAllListeners('hover-word-request');
        ipcRenderer.on(
          'hover-word-request',
          (
            _event,
            p: { x: number; y: number; screenX: number; screenY: number; allowHover?: boolean; seq?: number },
          ) => answer(p.x, p.y, p.screenX, p.screenY, p.allowHover !== false, p.seq),
        );
      },
    );
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}
