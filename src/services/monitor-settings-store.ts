import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

export type MonitorMode = 'off' | 'on' | 'shortcut';

/** How a lookup from a selection, hover or the trigger shortcut opens on the desktop. */
export type LookupOpens = 'strip' | 'panel';

export interface MonitorSettings {
  mode: MonitorMode;
  cycleShortcut: string;
  triggerShortcut: string;
  /** Hover-to-word lookup (UIA / OCR under cursor). */
  hoverEnabled: boolean;
  /** Toggle OCR region overlay. */
  ocrShortcut: string;
  /** Toggle hover lookup. */
  hoverShortcut: string;
  /** Scan small region under pointer. */
  grabShortcut: string;
  /** Scan foreground window. */
  readWindowShortcut: string;
  /** Scan clipboard image. */
  clipboardOcrShortcut: string;
  /** Look up what is playing (Windows media session). */
  mediaShortcut: string;
  /** Open clipboard history panel. */
  clipboardHistoryShortcut: string;
  /** Keep the app, page or document and sentence with each saved word (source-capture.ts). */
  rememberSources: boolean;
  /** The icon strip first (expand it for the lookup), or the full pop-up straight away. */
  lookupOpens: LookupOpens;
}

const FILE_NAME = 'monitor-settings.json';

export const monitorDefaults: MonitorSettings = {
  mode: 'on',
  /** Avoid Ctrl+Shift+D — Chrome uses it for “bookmark all tabs”. */
  cycleShortcut: 'CommandOrControl+Alt+Shift+M',
  triggerShortcut: 'CommandOrControl+Alt+Shift+Y',
  hoverEnabled: true,
  ocrShortcut: 'CommandOrControl+Shift+O',
  hoverShortcut: 'CommandOrControl+Shift+H',
  /** Use Ctrl+Alt+Shift+* for scan/media/clipboard actions to avoid hijacking common app shortcuts. */
  grabShortcut: 'CommandOrControl+Alt+Shift+G',
  readWindowShortcut: 'CommandOrControl+Alt+Shift+W',
  clipboardOcrShortcut: 'CommandOrControl+Alt+Shift+I',
  /** Not Ctrl+Shift+P: VS Code, byndery and other editors open their command list with it. */
  mediaShortcut: 'CommandOrControl+Alt+Shift+P',
  clipboardHistoryShortcut: 'CommandOrControl+Alt+Shift+V',
  rememberSources: true,
  lookupOpens: 'strip',
};

const MOD_ORDER = ['Command', 'Control', 'Alt', 'Shift', 'Super'] as const;

const NAMED_KEY_ALIASES: Record<string, string> = {
  space: 'Space',
  tab: 'Tab',
  enter: 'Enter',
  return: 'Enter',
  esc: 'Escape',
  escape: 'Escape',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  plus: 'Plus',
  '+': 'Plus',
  printscreen: 'PrintScreen',
  contextmenu: 'ContextMenu',
  capslock: 'Capslock',
  numlock: 'Numlock',
  scrolllock: 'Scrolllock',
  volumemute: 'VolumeMute',
  volumedown: 'VolumeDown',
  volumeup: 'VolumeUp',
  medianexttrack: 'MediaNextTrack',
  mediaprevioustrack: 'MediaPreviousTrack',
  mediastop: 'MediaStop',
  mediaplaypause: 'MediaPlayPause',
};

/**
 * Canonicalize an Electron accelerator for reliable collision checks across aliases
 * (`Ctrl` vs `CommandOrControl`, `Cmd` vs `Command`, `+` vs `Plus`, casing, modifier order).
 * Returns `''` if the accelerator has no single primary key token.
 */
export function normalizeAccelerator(acc: string, platform: NodeJS.Platform = process.platform): string {
  const cleaned = String(acc || '')
    .trim()
    .replace(/^\+$/, 'Plus')
    .replace(/\+\+$/, '+Plus');
  const parts = cleaned
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';

  const mods = new Set<(typeof MOD_ORDER)[number]>();
  const keys: string[] = [];
  for (const part of parts) {
    const low = part.toLowerCase();
    if (low === 'commandorcontrol' || low === 'cmdorctrl') {
      mods.add(platform === 'darwin' ? 'Command' : 'Control');
    } else if (low === 'command' || low === 'cmd') {
      mods.add('Command');
    } else if (low === 'control' || low === 'ctrl') {
      mods.add('Control');
    } else if (low === 'alt' || low === 'option') {
      mods.add('Alt');
    } else if (low === 'shift') {
      mods.add('Shift');
    } else if (low === 'super' || low === 'meta' || low === 'win' || low === 'windows') {
      mods.add('Super');
    } else {
      keys.push(part);
    }
  }
  if (keys.length !== 1) return '';

  const rawKey = keys[0];
  const lowKey = rawKey.toLowerCase();
  const fMatch = /^f([1-9]|1[0-9]|2[0-4])$/i.exec(rawKey);
  const canonKey =
    NAMED_KEY_ALIASES[lowKey] ??
    (fMatch ? `F${fMatch[1]}` : rawKey.length === 1 ? rawKey.toUpperCase() : rawKey);

  const orderedMods = MOD_ORDER.filter((m) => mods.has(m));
  return [...orderedMods, canonKey].join('+');
}

/** Format an Electron accelerator into human-readable key labels for notifications and tooltips. */
export function formatAcceleratorForDisplay(acc: string, platform: NodeJS.Platform = process.platform): string {
  const mac = platform === 'darwin';
  const cleaned = String(acc || '')
    .trim()
    .replace(/^\+$/, 'Plus')
    .replace(/\+\+$/, '+Plus');
  const parts = cleaned
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      if (/^(CommandOrControl|CmdOrCtrl)$/i.test(p)) return mac ? '⌘' : 'Ctrl';
      if (/^(Control|Ctrl)$/i.test(p)) return mac ? '⌃' : 'Ctrl';
      if (/^(Command|Cmd)$/i.test(p)) return mac ? '⌘' : 'Super';
      if (/^Shift$/i.test(p)) return mac ? '⇧' : 'Shift';
      if (/^(Alt|Option)$/i.test(p)) return mac ? '⌥' : 'Alt';
      if (/^(Super|Meta|Windows|Win)$/i.test(p)) return mac ? '⌘' : platform === 'linux' ? 'Super' : 'Win';
      if (/^Plus$/i.test(p)) return '+';
      return p.length === 1 ? p.toUpperCase() : p;
    });
  return parts.join(mac ? '' : '+');
}

function pickLookupOpens(value: unknown, fallback: LookupOpens): LookupOpens {
  return value === 'strip' || value === 'panel' ? value : fallback;
}

function resolvePath(): string {
  try {
    return path.join(app.getPath('userData'), FILE_NAME);
  } catch {
    return path.join(process.cwd(), FILE_NAME);
  }
}

function pickShortcut(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

export function loadMonitorSettings(): MonitorSettings {
  const fp = resolvePath();
  try {
    if (!fs.existsSync(fp)) {
      return { ...monitorDefaults };
    }
    const raw = fs.readFileSync(fp, 'utf8');
    const data = JSON.parse(raw) as Partial<MonitorSettings>;
    return {
      mode: data.mode === 'off' || data.mode === 'on' || data.mode === 'shortcut' ? data.mode : monitorDefaults.mode,
      cycleShortcut: pickShortcut(data.cycleShortcut, monitorDefaults.cycleShortcut),
      triggerShortcut: pickShortcut(data.triggerShortcut, monitorDefaults.triggerShortcut),
      hoverEnabled: typeof data.hoverEnabled === 'boolean' ? data.hoverEnabled : monitorDefaults.hoverEnabled,
      ocrShortcut: pickShortcut(data.ocrShortcut, monitorDefaults.ocrShortcut),
      hoverShortcut: pickShortcut(data.hoverShortcut, monitorDefaults.hoverShortcut),
      grabShortcut: pickShortcut(data.grabShortcut, monitorDefaults.grabShortcut),
      readWindowShortcut: pickShortcut(data.readWindowShortcut, monitorDefaults.readWindowShortcut),
      clipboardOcrShortcut: pickShortcut(data.clipboardOcrShortcut, monitorDefaults.clipboardOcrShortcut),
      mediaShortcut: pickShortcut(data.mediaShortcut, monitorDefaults.mediaShortcut),
      clipboardHistoryShortcut: pickShortcut(data.clipboardHistoryShortcut, monitorDefaults.clipboardHistoryShortcut),
      rememberSources: typeof data.rememberSources === 'boolean' ? data.rememberSources : monitorDefaults.rememberSources,
      lookupOpens: pickLookupOpens(data.lookupOpens, monitorDefaults.lookupOpens),
    };
  } catch {
    return { ...monitorDefaults };
  }
}

export function saveMonitorSettingsFile(next: MonitorSettings): void {
  const fp = resolvePath();
  try {
    fs.writeFileSync(fp, JSON.stringify(next, null, 2), 'utf8');
  } catch {
    /* ignore */
  }
}

export function mergeMonitorSettings(partial: Partial<MonitorSettings>, current: MonitorSettings): MonitorSettings {
  const merged: MonitorSettings = {
    mode: partial.mode !== undefined ? partial.mode : current.mode,
    cycleShortcut: partial.cycleShortcut !== undefined ? partial.cycleShortcut : current.cycleShortcut,
    triggerShortcut: partial.triggerShortcut !== undefined ? partial.triggerShortcut : current.triggerShortcut,
    hoverEnabled: partial.hoverEnabled !== undefined ? partial.hoverEnabled : current.hoverEnabled,
    ocrShortcut: partial.ocrShortcut !== undefined ? partial.ocrShortcut : current.ocrShortcut,
    hoverShortcut: partial.hoverShortcut !== undefined ? partial.hoverShortcut : current.hoverShortcut,
    grabShortcut: partial.grabShortcut !== undefined ? partial.grabShortcut : current.grabShortcut,
    readWindowShortcut: partial.readWindowShortcut !== undefined ? partial.readWindowShortcut : current.readWindowShortcut,
    clipboardOcrShortcut: partial.clipboardOcrShortcut !== undefined ? partial.clipboardOcrShortcut : current.clipboardOcrShortcut,
    mediaShortcut: partial.mediaShortcut !== undefined ? partial.mediaShortcut : current.mediaShortcut,
    clipboardHistoryShortcut:
      partial.clipboardHistoryShortcut !== undefined ? partial.clipboardHistoryShortcut : current.clipboardHistoryShortcut,
    rememberSources: partial.rememberSources !== undefined ? partial.rememberSources : current.rememberSources,
    lookupOpens: pickLookupOpens(partial.lookupOpens, current.lookupOpens),
  };
  if (merged.mode !== 'off' && merged.mode !== 'on' && merged.mode !== 'shortcut') {
    merged.mode = current.mode;
  }
  if (!merged.cycleShortcut.trim()) merged.cycleShortcut = monitorDefaults.cycleShortcut;
  if (!merged.triggerShortcut.trim()) merged.triggerShortcut = monitorDefaults.triggerShortcut;
  if (!merged.ocrShortcut.trim()) merged.ocrShortcut = monitorDefaults.ocrShortcut;
  if (!merged.hoverShortcut.trim()) merged.hoverShortcut = monitorDefaults.hoverShortcut;
  if (!merged.grabShortcut.trim()) merged.grabShortcut = monitorDefaults.grabShortcut;
  if (!merged.readWindowShortcut.trim()) merged.readWindowShortcut = monitorDefaults.readWindowShortcut;
  if (!merged.clipboardOcrShortcut.trim()) merged.clipboardOcrShortcut = monitorDefaults.clipboardOcrShortcut;
  if (!merged.mediaShortcut.trim()) merged.mediaShortcut = monitorDefaults.mediaShortcut;
  if (!merged.clipboardHistoryShortcut.trim()) merged.clipboardHistoryShortcut = monitorDefaults.clipboardHistoryShortcut;
  return merged;
}
