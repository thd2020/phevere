/**
 * Slim always-on-top progress toast for long OCR / lookup work.
 * Frameless BrowserWindow with inline HTML — no Forge entry required.
 */

import { BrowserWindow, screen } from 'electron';
import { formatPercent, t, uiLocale } from '@phevere/core/i18n/runtime';
import { wrapConsole } from '../logger';

const console = wrapConsole('work-progress');

export interface WorkProgressState {
  title: string;
  subtitle?: string;
  /** 0–100, or omit for indeterminate shimmer. */
  percent?: number;
}

let progressWindow: BrowserWindow | null = null;
let progressLoaded = false;
let pendingState: WorkProgressState | null = null;
let pendingCloseTimer: NodeJS.Timeout | null = null;

function cancelPendingClose(): void {
  if (pendingCloseTimer) {
    clearTimeout(pendingCloseTimer);
    pendingCloseTimer = null;
  }
}

function buildShellHtml(): string {
  return `<!DOCTYPE html>
<html lang="${escapeHtml(uiLocale())}"><head><meta charset="utf-8"/>
<style>
  html,body{margin:0;height:100%;overflow:hidden;font-family:"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,sans-serif;
    background:transparent;color:#1c1917;user-select:none;-webkit-app-region:drag}
  .wrap{display:flex;flex-direction:column;justify-content:center;gap:7px;height:100%;padding:12px 15px;box-sizing:border-box;
    background:#fffdf9;border:1px solid #d7c3bb;border-radius:12px;box-shadow:inset 0 0 0 1px rgba(28,25,23,.05)}
  .row{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
  .title{font-size:13px;font-weight:600;letter-spacing:.01em;color:#1c1917}
  .pct{font-size:11px;color:#5c534e;font-variant-numeric:tabular-nums}
  .sub{font-size:11px;color:#5c534e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sub:empty{display:none}
  .track{height:3px;border-radius:999px;background:#e3ded8;overflow:hidden}
  .bar{height:100%;border-radius:999px;background:linear-gradient(90deg,#0f6e71,#9c3d00)}
  .bar.determinate{transition:width .25s ease}
  .bar.indeterminate{width:42%;animation:slide 1.15s ease-in-out infinite}
  @keyframes slide{0%{transform:translateX(-120%)}100%{transform:translateX(280%)}}
</style></head>
<body><div class="wrap">
  <div class="row"><div class="title" id="t"></div><span class="pct" id="p"></span></div>
  <div class="track"><div class="bar indeterminate" id="b"></div></div>
  <div class="sub" id="s"></div>
</div>
<script>
  window.__setProgress = function(title, subtitle, pctLabel, pct) {
    document.getElementById('t').textContent = title || '';
    document.getElementById('s').textContent = subtitle || '';
    document.getElementById('p').textContent = pctLabel || '';
    var b = document.getElementById('b');
    if (pct === null || pct === undefined) {
      b.className = 'bar indeterminate';
      b.style.width = '';
    } else {
      b.className = 'bar determinate';
      b.style.width = pct + '%';
    }
  };
</script>
</body></html>`;
}

function pushProgressState(win: BrowserWindow, state: WorkProgressState): void {
  const title = state.title || t('main.progress.working');
  const subtitle = state.subtitle || '';
  const pct =
    typeof state.percent === 'number'
      ? Math.max(0, Math.min(100, Math.round(state.percent)))
      : null;
  const pctLabel = pct == null ? '' : formatPercent(pct / 100);
  const call = `window.__setProgress && window.__setProgress(${JSON.stringify(title)},${JSON.stringify(subtitle)},${JSON.stringify(pctLabel)},${pct === null ? 'null' : pct});`;
  void win.webContents.executeJavaScript(call).catch((): void => undefined);
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function placeNear(x: number, y: number): { x: number; y: number } {
  const display = screen.getDisplayNearestPoint({ x, y });
  const { width, height } = display.workArea;
  const w = 280;
  const h = 72;
  const left = Math.max(display.workArea.x + 8, Math.min(x + 16, display.workArea.x + width - w - 8));
  const top = Math.max(display.workArea.y + 8, Math.min(y + 20, display.workArea.y + height - h - 8));
  return { x: left, y: top };
}

export function showWorkProgress(
  screenX: number,
  screenY: number,
  state: WorkProgressState
): void {
  cancelPendingClose();
  const pos = placeNear(screenX, screenY);

  if (progressWindow && !progressWindow.isDestroyed()) {
    progressWindow.setPosition(pos.x, pos.y, false);
    pendingState = state;
    if (progressLoaded) {
      pushProgressState(progressWindow, state);
      progressWindow.showInactive();
    }
    return;
  }

  progressLoaded = false;
  pendingState = state;
  progressWindow = new BrowserWindow({
    width: 280,
    height: 72,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: true,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  progressWindow.setAlwaysOnTop(true, 'screen-saver');
  progressWindow.setIgnoreMouseEvents(true);
  progressWindow.on('closed', () => {
    progressWindow = null;
    progressLoaded = false;
    pendingState = null;
    cancelPendingClose();
  });

  const win = progressWindow;
  void win
    .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildShellHtml())}`)
    .then(() => {
      if (win.isDestroyed()) return;
      progressLoaded = true;
      if (pendingState) pushProgressState(win, pendingState);
      win.showInactive();
    })
    .catch((err) => console.warn('progress window failed', err));
}

export function updateWorkProgress(state: WorkProgressState): void {
  if (!progressWindow || progressWindow.isDestroyed()) return;
  pendingState = state;
  if (progressLoaded) {
    pushProgressState(progressWindow, state);
  }
}

export function closeWorkProgress(): void {
  cancelPendingClose();
  pendingState = null;
  progressLoaded = false;
  if (progressWindow && !progressWindow.isDestroyed()) {
    progressWindow.close();
  }
  progressWindow = null;
}

export function closeWorkProgressAfter(ms: number): void {
  cancelPendingClose();
  pendingCloseTimer = setTimeout(() => {
    pendingCloseTimer = null;
    closeWorkProgress();
  }, Math.max(0, ms));
}
