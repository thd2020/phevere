/**
 * Build an Electron accelerator string from a keydown event (for globalShortcut / settings).
 * Returns null if the event is modifier-only or unrecognized.
 */

export function isMac(): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform) || navigator.userAgent.includes('Mac');
}

export function isLinux(): boolean {
  return /Linux/i.test(navigator.platform) && !/Android/i.test(navigator.userAgent);
}

/** Map non-printable / special keys to Electron accelerator names. */
function keyToAcceleratorToken(ev: KeyboardEvent): string | null {
  const k = ev.key;
  if (k === 'Dead' || k === 'Unidentified') {
    return null;
  }
  if (k === 'Escape') {
    return null;
  }
  if (['Control', 'Shift', 'Alt', 'Meta', 'OS', 'Super'].includes(k)) {
    return null;
  }

  const named: Record<string, string> = {
    ' ': 'Space',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Enter: 'Enter',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Tab: 'Tab',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    Insert: 'Insert',
    ContextMenu: 'ContextMenu',
    CapsLock: 'Capslock',
    NumLock: 'Numlock',
    ScrollLock: 'Scrolllock',
    PrintScreen: 'PrintScreen',
    AudioVolumeMute: 'VolumeMute',
    AudioVolumeDown: 'VolumeDown',
    AudioVolumeUp: 'VolumeUp',
    MediaTrackNext: 'MediaNextTrack',
    MediaTrackPrevious: 'MediaPreviousTrack',
    MediaStop: 'MediaStop',
    MediaPlayPause: 'MediaPlayPause',
  };
  if (named[k]) {
    return named[k];
  }

  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(k)) {
    return k.toUpperCase();
  }

  if (k.length === 1) {
    const c = k.toUpperCase();
    if (/[A-Z0-9]/.test(c)) {
      return c;
    }
    const punct: Record<string, string> = {
      '`': '`',
      '-': '-',
      '=': '=',
      '[': '[',
      ']': ']',
      '\\': '\\',
      ';': ';',
      "'": "'",
      ',': ',',
      '.': '.',
      '/': '/',
      '+': 'Plus',
    };
    if (punct[k]) {
      return punct[k];
    }
  }

  // Fallback: physical code (helps when Shift or keyboard layout alters ev.key)
  const code = ev.code;
  if (code.startsWith('Key')) {
    return code.slice(3).toUpperCase();
  }
  if (code.startsWith('Digit')) {
    return code.slice(5);
  }
  const codePunct: Record<string, string> = {
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backquote: '`',
  };
  if (codePunct[code]) {
    return codePunct[code];
  }
  if (code.startsWith('Numpad')) {
    return null;
  }

  return null;
}

const STANDALONE_KEYS = new Set([
  'PrintScreen',
  'VolumeMute',
  'VolumeDown',
  'VolumeUp',
  'MediaNextTrack',
  'MediaPreviousTrack',
  'MediaStop',
  'MediaPlayPause',
]);

export function keyboardEventToElectronAccelerator(ev: KeyboardEvent): string | null {
  const mac = isMac();
  const parts: string[] = [];

  // Explicitly check both ctrlKey and modifiers to prevent dropping Ctrl leading combos
  const hasCtrl = ev.ctrlKey || ev.key === 'Control';
  const hasMeta = ev.metaKey;
  const hasAlt = ev.altKey;
  const hasShift = ev.shiftKey;

  if (mac) {
    if (hasMeta) parts.push('CommandOrControl');
    if (hasCtrl) parts.push('Control');
  } else {
    if (hasCtrl) parts.push('CommandOrControl');
    if (hasMeta) parts.push('Super');
  }
  
  if (hasAlt) {
    parts.push('Alt');
  }
  if (hasShift) {
    parts.push('Shift');
  }

  const token = keyToAcceleratorToken(ev);
  if (!token) {
    return null;
  }

  // If the user only pressed a modifier key by itself, ignore it
  if (['Control', 'Shift', 'Alt', 'Meta', 'OS', 'Super'].includes(ev.key)) {
    return null;
  }

  // Reject bare or Shift-only typing/editing keys so global shortcuts cannot hijack normal typing.
  const canStandAlone = /^F([1-9]|1[0-9]|2[0-4])$/.test(token) || STANDALONE_KEYS.has(token);
  if (!hasCtrl && !hasAlt && !hasMeta && !canStandAlone) {
    return null;
  }

  parts.push(token);
  return parts.join('+');
}

/**
 * Listen for the next key chord. Escape cancels (calls onDone(null)).
 * Returns a disposer to cancel listening.
 */
export function captureNextShortcut(onDone: (accelerator: string | null) => void): () => void {
  const handler = (e: KeyboardEvent): void => {
    e.preventDefault();
    e.stopImmediatePropagation();

    if (e.key === 'Escape') {
      cleanup();
      onDone(null);
      return;
    }

    const acc = keyboardEventToElectronAccelerator(e);
    if (acc) {
      cleanup();
      onDone(acc);
    }
  };

  const cleanup = (): void => {
    window.removeEventListener('keydown', handler, true);
  };

  window.addEventListener('keydown', handler, true);
  return cleanup;
}
