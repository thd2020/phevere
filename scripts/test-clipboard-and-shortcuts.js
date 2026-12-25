/* Offline tests for clipboard image scaling, shortcut normalization/capture, and leak-free OCR helpers.
 * Run: node scripts/test-clipboard-and-shortcuts.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function transpileAndLoad(relPath, stubs = {}, extraGlobals = {}) {
  const full = path.join(__dirname, '..', relPath);
  const src = fs.readFileSync(full, 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(js, {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (Object.prototype.hasOwnProperty.call(stubs, id)) return stubs[id];
      return require(id);
    },
    process,
    Buffer,
    console,
    setImmediate,
    ...extraGlobals,
  });
  return mod.exports;
}

// 1. computeScaledDimensions (clipboard-image.ts)
{
  const fakeElectron = {
    clipboard: { availableFormats: () => [], readImage: () => null },
    nativeImage: { createFromPath: () => null, createFromBuffer: () => null },
  };
  const { computeScaledDimensions, MAX_OCR_IMAGE_PIXELS } = transpileAndLoad('src/services/clipboard-image.ts', {
    electron: fakeElectron,
    '../logger': { wrapConsole: () => ({ log() {}, warn() {}, info() {} }) },
  });
  assert.equal(MAX_OCR_IMAGE_PIXELS, 4_200_000);

  const big = computeScaledDimensions(4000, 10000);
  assert.equal(big.scaled, true);
  assert.equal(big.width, 1296);
  assert.equal(big.height, 3240);
  assert.ok(big.width * big.height <= MAX_OCR_IMAGE_PIXELS);

  const small = computeScaledDimensions(800, 600);
  assert.deepEqual({ ...small }, { width: 800, height: 600, scaled: false });

  const exact = computeScaledDimensions(2000, 2100);
  assert.deepEqual({ ...exact }, { width: 2000, height: 2100, scaled: false });

  assert.deepEqual({ ...computeScaledDimensions(0, 500) }, { width: 0, height: 500, scaled: false });
  assert.deepEqual({ ...computeScaledDimensions(500, -10) }, { width: 500, height: -10, scaled: false });
  assert.deepEqual({ ...computeScaledDimensions(500, 500, 0) }, { width: 500, height: 500, scaled: false });
}

// 2. normalizeAccelerator, formatAcceleratorForDisplay, and monitor-settings-store migration/fallback
{
  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'phevere-mon-test-'));
  try {
    const store = transpileAndLoad('src/services/monitor-settings-store.ts', {
      electron: { app: { getPath: () => tmpUserData } },
    });
    const {
      monitorDefaults,
      normalizeAccelerator,
      formatAcceleratorForDisplay,
      loadMonitorSettings,
      mergeMonitorSettings,
    } = store;

    assert.equal(monitorDefaults.grabShortcut, 'CommandOrControl+Alt+Shift+G');
    assert.equal(monitorDefaults.readWindowShortcut, 'CommandOrControl+Alt+Shift+W');
    assert.equal(monitorDefaults.clipboardOcrShortcut, 'CommandOrControl+Alt+Shift+I');
    assert.equal(monitorDefaults.mediaShortcut, 'CommandOrControl+Alt+Shift+P');
    assert.equal(monitorDefaults.clipboardHistoryShortcut, 'CommandOrControl+Alt+Shift+V');

    // Alias equivalence & modifier ordering
    assert.equal(normalizeAccelerator('Ctrl+Shift+I', 'win32'), 'Control+Shift+I');
    assert.equal(normalizeAccelerator('CommandOrControl+Shift+I', 'win32'), 'Control+Shift+I');
    assert.equal(normalizeAccelerator('Shift+Ctrl+i', 'win32'), 'Control+Shift+I');
    assert.equal(normalizeAccelerator('CommandOrControl+Shift+I', 'darwin'), 'Command+Shift+I');
    assert.equal(normalizeAccelerator('Cmd+Shift+I', 'darwin'), 'Command+Shift+I');
    assert.equal(normalizeAccelerator('Ctrl+Alt+Shift+I', 'linux'), 'Control+Alt+Shift+I');
    assert.equal(normalizeAccelerator('Ctrl+Shift++', 'win32'), 'Control+Shift+Plus');
    assert.equal(normalizeAccelerator('Ctrl+Shift+Plus', 'win32'), 'Control+Shift+Plus');
    assert.equal(normalizeAccelerator('+', 'win32'), 'Plus');
    assert.equal(normalizeAccelerator('', 'win32'), '');
    assert.equal(normalizeAccelerator('Control+Shift', 'win32'), '');

    // Display formatting
    assert.equal(formatAcceleratorForDisplay('CommandOrControl+Alt+Shift+I', 'win32'), 'Ctrl+Alt+Shift+I');
    assert.equal(formatAcceleratorForDisplay('CommandOrControl+Alt+Shift+I', 'darwin'), '⌘⌥⇧I');
    assert.equal(formatAcceleratorForDisplay('Super+Shift+G', 'linux'), 'Super+Shift+G');
    assert.equal(formatAcceleratorForDisplay('Super+Shift+G', 'win32'), 'Win+Shift+G');
    assert.equal(formatAcceleratorForDisplay('Ctrl+Shift++', 'win32'), 'Ctrl+Shift++');

    // Legacy JSON migration (missing the 4 new fields)
    fs.writeFileSync(
      path.join(tmpUserData, 'monitor-settings.json'),
      JSON.stringify({
        mode: 'shortcut',
        cycleShortcut: 'CommandOrControl+Alt+Shift+M',
        triggerShortcut: 'CommandOrControl+Alt+Shift+Y',
        hoverEnabled: false,
        ocrShortcut: 'F8',
        hoverShortcut: 'CommandOrControl+Shift+H',
        mediaShortcut: 'CommandOrControl+Alt+Shift+P',
      }),
      'utf8',
    );
    const loaded = loadMonitorSettings();
    assert.equal(loaded.mode, 'shortcut');
    assert.equal(loaded.hoverEnabled, false);
    assert.equal(loaded.ocrShortcut, 'F8');
    assert.equal(loaded.grabShortcut, monitorDefaults.grabShortcut);
    assert.equal(loaded.readWindowShortcut, monitorDefaults.readWindowShortcut);
    assert.equal(loaded.clipboardOcrShortcut, monitorDefaults.clipboardOcrShortcut);
    assert.equal(loaded.clipboardHistoryShortcut, monitorDefaults.clipboardHistoryShortcut);

    // mergeMonitorSettings empty-string fallback for all 9 shortcuts
    const merged = mergeMonitorSettings(
      {
        cycleShortcut: ' ',
        triggerShortcut: '',
        ocrShortcut: '',
        hoverShortcut: '',
        grabShortcut: '',
        readWindowShortcut: '',
        clipboardOcrShortcut: '',
        mediaShortcut: '',
        clipboardHistoryShortcut: '',
      },
      monitorDefaults,
    );
    assert.equal(merged.cycleShortcut, monitorDefaults.cycleShortcut);
    assert.equal(merged.triggerShortcut, monitorDefaults.triggerShortcut);
    assert.equal(merged.ocrShortcut, monitorDefaults.ocrShortcut);
    assert.equal(merged.hoverShortcut, monitorDefaults.hoverShortcut);
    assert.equal(merged.grabShortcut, monitorDefaults.grabShortcut);
    assert.equal(merged.readWindowShortcut, monitorDefaults.readWindowShortcut);
    assert.equal(merged.clipboardOcrShortcut, monitorDefaults.clipboardOcrShortcut);
    assert.equal(merged.mediaShortcut, monitorDefaults.mediaShortcut);
    assert.equal(merged.clipboardHistoryShortcut, monitorDefaults.clipboardHistoryShortcut);
  } finally {
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  }
}

// 3. shortcut-capture.ts (keyboardEventToElectronAccelerator)
{
  const nav = { platform: 'Win32', userAgent: 'Windows NT 10.0' };
  const scWin = transpileAndLoad('src/shortcut-capture.ts', {}, { navigator: nav });
  const ev = (props) => ({
    key: '',
    code: '',
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ...props,
  });

  // Shifted punctuation falls back to physical code
  assert.equal(
    scWin.keyboardEventToElectronAccelerator(ev({ key: '_', code: 'Minus', ctrlKey: true, shiftKey: true })),
    'CommandOrControl+Shift+-',
  );
  assert.equal(
    scWin.keyboardEventToElectronAccelerator(ev({ key: ':', code: 'Semicolon', ctrlKey: true, shiftKey: true })),
    'CommandOrControl+Shift+;',
  );
  // metaKey maps to Super on Windows
  assert.equal(
    scWin.keyboardEventToElectronAccelerator(ev({ key: 'i', code: 'KeyI', metaKey: true })),
    'Super+I',
  );
  // Ignores standalone modifiers
  assert.equal(scWin.keyboardEventToElectronAccelerator(ev({ key: 'Control', ctrlKey: true })), null);
  assert.equal(scWin.keyboardEventToElectronAccelerator(ev({ key: 'OS', metaKey: true })), null);
  assert.equal(scWin.keyboardEventToElectronAccelerator(ev({ key: 'Super', metaKey: true })), null);
  // Rejects bare or Shift-only typing keys
  assert.equal(scWin.keyboardEventToElectronAccelerator(ev({ key: 'a', code: 'KeyA' })), null);
  assert.equal(scWin.keyboardEventToElectronAccelerator(ev({ key: ' ', code: 'Space' })), null);
  assert.equal(scWin.keyboardEventToElectronAccelerator(ev({ key: 'A', code: 'KeyA', shiftKey: true })), null);
  // Accepts function keys & modified chords
  assert.equal(scWin.keyboardEventToElectronAccelerator(ev({ key: 'F9', code: 'F9' })), 'F9');
  assert.equal(
    scWin.keyboardEventToElectronAccelerator(ev({ key: 'I', code: 'KeyI', ctrlKey: true, shiftKey: true })),
    'CommandOrControl+Shift+I',
  );
  assert.equal(
    scWin.keyboardEventToElectronAccelerator(ev({ key: 'c', code: 'KeyC', altKey: true })),
    'Alt+C',
  );

  // macOS maps metaKey -> CommandOrControl
  const scMac = transpileAndLoad(
    'src/shortcut-capture.ts',
    {},
    { navigator: { platform: 'MacIntel', userAgent: 'Macintosh' } },
  );
  assert.equal(
    scMac.keyboardEventToElectronAccelerator(ev({ key: 'i', code: 'KeyI', metaKey: true, shiftKey: true })),
    'CommandOrControl+Shift+I',
  );
}

// 4. accelerator-key-state.ts Insert & quote mapping
{
  const aks = transpileAndLoad('src/services/accelerator-key-state.ts', {});
  assert.equal(aks.keyNameToVk('Insert'), 0x2d);
  assert.equal(aks.keyNameToKeysym('Insert'), 0xff63);
  assert.equal(aks.keyNameToVk("'"), 0xde);
  assert.equal(aks.keyNameToVk('QUOTE'), 0xde);
  assert.equal(aks.keyNameToKeysym("'"), 0x27);
  assert.equal(aks.keyNameToCgKeyCode("'"), 0x27);
  const parsed = aks.parseElectronAccelerator('CommandOrControl+Shift+Insert');
  assert.equal(parsed.ctrl, true);
  assert.equal(parsed.shift, true);
  assert.equal(parsed.keyToken, 'Insert');
  const parsedQuote = aks.parseElectronAccelerator("CommandOrControl+Shift+'");
  assert.equal(parsedQuote.keyVk, 0xde);
}

// 4b. popup-placement.ts recomputes display after cursor fallback
{
  const leftDisplay = { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const rightDisplay = { id: 2, scaleFactor: 1, bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } };
  const placement = transpileAndLoad('src/services/popup-placement.ts', {
    electron: {
      screen: {
        getCursorScreenPoint: () => ({ x: 2400, y: 300 }),
        getDisplayNearestPoint: (pt) => (pt.x >= 1920 ? rightDisplay : leftDisplay),
        getAllDisplays: () => [leftDisplay, rightDisplay],
        getPrimaryDisplay: () => leftDisplay,
        screenToDipPoint: (p) => p,
        dipToScreenPoint: (p) => p,
      },
    },
  });
  const placed = placement.placePopupNearPoint(-500, -500, 315, 36, { space: 'dip' });
  assert.equal(placed.displayId, 2, 'cursor fallback must recompute display to the cursor monitor');
  assert.ok(placed.x >= 1920 && placed.x < 3840, `placed x=${placed.x} must sit on display 2`);
}

// 4c. screen-capture.ts clips off-display bounds and subtracts offset from cropW/cropH
(async () => {
  let croppedRect = null;
  const fullThumb = {
    isEmpty: () => false,
    getSize: () => ({ width: 1920, height: 1080 }),
    crop: (rect) => {
      croppedRect = rect;
      return { toPNG: () => Buffer.from('png') };
    },
  };
  const display = { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const sc = transpileAndLoad('src/services/screen-capture.ts', {
    electron: {
      desktopCapturer: { getSources: async () => [{ id: 'screen:1', display_id: '1', thumbnail: fullThumb }] },
      screen: { getDisplayNearestPoint: () => display },
      nativeImage: {},
    },
    '../logger': { wrapConsole: () => ({ log() {}, warn() {}, error() {} }) },
    './mac-screen-recording': {
      ensureMacScreenRecordingForCapture: async () => true,
      getMacScreenRecordingStatus: () => 'granted',
      promptOpenMacScreenRecordingSettings: async () => {},
    },
  });
  // Maximized Windows frame (-8, -8) with 100x80 partial overlap -> clipped to (0, 0, 92, 72).
  const res = await sc.captureScreenRegion({ x: -8, y: -8, width: 100, height: 80 });
  assert.ok(res);
  assert.deepEqual({ ...croppedRect }, { x: 0, y: 0, width: 92, height: 72 });
  assert.deepEqual({ ...res.bounds }, { x: 0, y: 0, width: 92, height: 72 });
  // captureAroundPoint clamps to display.bounds (including taskbar y=1060), not workArea (1040).
  const nearBottom = await sc.captureAroundPoint(100, 1060, 40, 40);
  assert.ok(nearBottom);
  assert.equal(nearBottom.bounds.y + nearBottom.bounds.height, 1080);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

// 5. fastImageToInput parity with ModelBase.imageToInput
{
  const { fastImageToInput } = transpileAndLoad('src/services/ocr-split-lines.ts', {});
  const width = 4;
  const height = 3;
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 37 + 13) & 255;

  // Reference ModelBase formula
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  const R = [];
  const G = [];
  const B = [];
  for (let i = 0; i < rgba.length; i += 4) {
    R.push((rgba[i] / 255 - mean[0]) / std[0]);
    G.push((rgba[i + 1] / 255 - mean[1]) / std[1]);
    B.push((rgba[i + 2] / 255 - mean[2]) / std[2]);
  }
  const ref = new Float32Array([...B, ...G, ...R]);

  const got = fastImageToInput({ data: rgba, width, height }, { mean, std });
  assert.equal(got.data?.constructor?.name, 'Float32Array');
  assert.equal(got.width, width);
  assert.equal(got.height, height);
  assert.equal(got.data.length, ref.length);
  for (let i = 0; i < ref.length; i++) {
    assert.ok(Math.abs(got.data[i] - ref[i]) < 1e-6, `mismatch at ${i}`);
  }
}

// 6. createSplitIntoLineImages Mat lifecycle & degenerate contour guards
(async () => {
  const { createSplitIntoLineImages } = transpileAndLoad('src/services/ocr-split-lines.ts', {});
  let created = 0;
  let deleted = 0;
  class FakeMat {
    constructor(opts = {}) {
      created++;
      this._deleted = false;
      this.rows = opts.rows || 4;
      this.cols = opts.cols || 10;
      this.matSize = [this.rows, this.cols];
      this.data = opts.data || new Uint8Array(this.rows * this.cols * 4).fill(42);
    }
    delete() {
      if (!this._deleted) {
        this._deleted = true;
        deleted++;
      }
    }
  }

  let contourList = [];
  class FakeMatVector {
    constructor() {
      created++;
      this._deleted = false;
    }
    size() {
      return contourList.length;
    }
    get(i) {
      return contourList[i]();
    }
    delete() {
      if (!this._deleted) {
        this._deleted = true;
        deleted++;
      }
    }
  }

  const fakeCv = {
    CV_32FC2: 13,
    CV_32SC2: 12,
    COLOR_RGBA2GRAY: 1,
    RETR_LIST: 1,
    CHAIN_APPROX_SIMPLE: 2,
    INTER_CUBIC: 2,
    BORDER_REPLICATE: 1,
    Mat: FakeMat,
    MatVector: FakeMatVector,
    Size: class {
      constructor(w, h) {
        this.width = w;
        this.height = h;
      }
    },
    Point: class {
      constructor(x, y) {
        this.x = x;
        this.y = y;
      }
    },
    Scalar: class {},
    matFromImageData: (img) => new FakeMat({ rows: img.height, cols: img.width }),
    matFromArray: (rows, cols) => new FakeMat({ rows, cols }),
    cvtColor: () => {},
    findContours: () => {},
    minAreaRect: (cnt) => cnt._rect || { center: { x: 15, y: 10 }, size: { width: 20, height: 8 }, angle: 0 },
    getPerspectiveTransform: () => new FakeMat({ rows: 3, cols: 3 }),
    warpPerspective: (_src, dst, _m, dsize) => {
      dst.rows = dsize.height;
      dst.cols = dsize.width;
      dst.matSize = [dsize.height, dsize.width];
      dst.data = new Uint8Array(dsize.width * dsize.height * 4).fill(77);
    },
    getRotationMatrix2D: () => new FakeMat({ rows: 2, cols: 3 }),
    warpAffine: (_src, dst, _m, dsize) => {
      dst.rows = dsize.height;
      dst.cols = dsize.width;
      dst.matSize = [dsize.height, dsize.width];
      dst.data = new Uint8Array(dsize.width * dsize.height * 4).fill(88);
    },
  };

  let unclipReturnsEmpty = false;
  const fakeClipper = {
    JoinType: { jtRound: 1 },
    EndType: { etClosedPolygon: 0 },
    ClipperOffset: class {
      AddPath() {}
      Execute(out) {
        if (unclipReturnsEmpty) return;
        out.push([
          { X: 0, Y: 0 },
          { X: 20, Y: 0 },
          { X: 20, Y: 8 },
          { X: 0, Y: 8 },
        ]);
      }
    },
  };

  class FakeImageRaw {
    constructor(d) {
      this.data = d.data;
      this.width = d.width;
      this.height = d.height;
    }
  }

  const split = createSplitIntoLineImages(fakeCv, fakeClipper, FakeImageRaw);
  const srcImg = { width: 100, height: 50, data: new Uint8Array(100 * 50 * 4) };
  const maskImg = { width: 100, height: 50, data: new Uint8Array(100 * 50 * 4) };

  // Empty contours
  contourList = [];
  const resEmpty = await split(maskImg, srcImg);
  assert.equal(resEmpty.length, 0);
  assert.equal(deleted, created, 'all Mats deleted on empty contours');

  // Mix of valid contour, tiny contour, and zero-area/zero-perimeter degenerate contour
  contourList = [
    () => {
      const m = new FakeMat();
      m._rect = { center: { x: 10, y: 10 }, size: { width: 20, height: 8 }, angle: 0 };
      return m;
    },
    () => {
      const m = new FakeMat();
      m._rect = { center: { x: 5, y: 5 }, size: { width: 1, height: 1 }, angle: 0 };
      return m;
    },
    () => {
      const m = new FakeMat();
      m._rect = { center: { x: 0, y: 0 }, size: { width: 0, height: 0 }, angle: 0 };
      return m;
    },
    () => {
      unclipReturnsEmpty = true;
      const m = new FakeMat();
      m._rect = { center: { x: 20, y: 20 }, size: { width: 15, height: 10 }, angle: 0 };
      return m;
    },
  ];
  unclipReturnsEmpty = false;
  const resValid = await split(maskImg, srcImg);
  assert.equal(resValid.length, 1);
  assert.equal(resValid[0].image.data[0], 77);
  // Copied bytes belong to a VM-context Uint8Array outside WASM heap
  assert.equal(resValid[0].image.data?.constructor?.name, 'Uint8Array');
  assert.equal(deleted, created, 'all Mats and MatVectors deleted with zero leaks');

  console.log('clipboard-and-shortcuts tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
