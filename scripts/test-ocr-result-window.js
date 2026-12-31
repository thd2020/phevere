/* Run: node scripts/test-ocr-result-window.js. Exercises borderless sizing, pinning, background OCR upgrade, and overlay Pin mode in real Electron. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'phevere-ocr-pin-'));
  env.PHEVERE_OCR_PIN_DIR = fixture;
  const child = require('node:child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], {
    env,
    stdio: 'inherit',
  });
  fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  process.exit(child.status ?? 1);
}

const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const fixture = process.env.PHEVERE_OCR_PIN_DIR;
assert.ok(fixture, 'Run through Node so cleanup follows Electron exit');
app.setPath('userData', fixture);
require('./electron-test-env')(app);
app.on('window-all-closed', () => {});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function buildFixtureBundles() {
  const aliasPlugin = {
    name: 'phevere-core-alias',
    setup(build) {
      build.onResolve({ filter: /^@phevere\/core(\/.*)?$/ }, (args) => {
        const sub = args.path.slice('@phevere/core'.length);
        const base = sub ? path.join(root, 'packages', 'core', 'src', sub) : path.join(root, 'packages', 'core', 'src', 'index.ts');
        if (fs.existsSync(base) && fs.statSync(base).isFile()) return { path: base };
        if (fs.existsSync(base + '.ts')) return { path: base + '.ts' };
        if (fs.existsSync(base + '.css')) return { path: base + '.css' };
        if (fs.existsSync(path.join(base, 'index.ts'))) return { path: path.join(base, 'index.ts') };
        return null;
      });
    },
  };
  const mainMod = path.join(fixture, 'ocr-result-window.cjs');
  await esbuild.build({
    entryPoints: [path.join(root, 'src', 'services', 'ocr-result-window.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: mainMod,
    external: ['electron'],
    plugins: [aliasPlugin],
    logLevel: 'silent',
  });
  const preloadOut = path.join(fixture, 'ocr-result-preload.cjs');
  await esbuild.build({
    entryPoints: [path.join(root, 'src', 'ocr-result-preload.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: preloadOut,
    external: ['electron'],
    plugins: [aliasPlugin],
    logLevel: 'silent',
  });
  const overlayPreloadOut = path.join(fixture, 'ocr-overlay-preload.cjs');
  await esbuild.build({
    entryPoints: [path.join(root, 'src', 'ocr-overlay-preload.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: overlayPreloadOut,
    external: ['electron'],
    plugins: [aliasPlugin],
    logLevel: 'silent',
  });
  const rendererJs = path.join(fixture, 'ocr-result.js');
  const rendererCss = path.join(fixture, 'ocr-result.css');
  await esbuild.build({
    entryPoints: [path.join(root, 'src', 'ocr-result.ts')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    outfile: rendererJs,
    loader: { '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty' },
    plugins: [aliasPlugin],
    logLevel: 'silent',
  });
  let html = fs.readFileSync(path.join(root, 'src', 'ocr-result.html'), 'utf8');
  html = html.replace('</head>', `<link rel="stylesheet" href="ocr-result.css" /></head>`);
  html = html.replace('</body>', `<script src="ocr-result.js"></script></body>`);
  const htmlPath = path.join(fixture, 'ocr-result.html');
  fs.writeFileSync(htmlPath, html);
  assert.ok(fs.existsSync(rendererCss), 'renderer CSS emitted');
  return {
    mod: require(mainMod),
    preloadOut,
    overlayPreloadOut,
    entryUrl: 'file://' + htmlPath.replace(/\\/g, '/'),
    overlayUrl: 'file://' + path.join(root, 'src', 'ocr-overlay.html').replace(/\\/g, '/'),
  };
}

function makePng(width, height) {
  const buf = Buffer.alloc(width * height * 4, 240);
  return nativeImage.createFromBitmap(buf, { width, height }).toPNG();
}

function samplePage(width, height, words) {
  return {
    width,
    height,
    engine: 'test',
    angle: 0,
    blocks: words.length
      ? [
          {
            paragraphs: [
              {
                lines: [
                  {
                    id: 1,
                    text: words.join(' '),
                    vertical: false,
                    estimated: false,
                    quad: [
                      [12, 16],
                      [width - 12, 16],
                      [width - 12, 36],
                      [12, 36],
                    ],
                    joins: words.slice(1).map(() => ' '),
                    words: words.map((w, idx) => ({
                      text: w,
                      confidence: 0.98,
                      quad: [
                        [12 + idx * 70, 16],
                        [76 + idx * 70, 16],
                        [76 + idx * 70, 36],
                        [12 + idx * 70, 36],
                      ],
                    })),
                  },
                ],
              },
            ],
          },
        ]
      : [],
  };
}

app.whenReady().then(async () => {
  const { mod, preloadOut, overlayPreloadOut, entryUrl, overlayUrl } = await buildFixtureBundles();
  const {
    computeOcrWindowBounds,
    computeSpanWorkArea,
    computeZoomBounds,
    configureOcrResultRecognize,
    openOcrResultWindow,
    updateOcrResultPage,
    pinnedOcrWindowCount,
    closeAllPinnedOcrWindows,
    configureOcrResultPinnedChange,
  } = mod;

  // 1. Pure geometry checks: tight borderless sizing, no 560x420 minimum void, aspect-preserving clamp, cross-seam stay-in-place.
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const tight = computeOcrWindowBounds({
    pageWidth: 520,
    pageHeight: 180,
    scaleFactor: 2,
    workArea: area,
    region: { x: 300, y: 200, width: 260, height: 90 },
  });
  assert.deepEqual(tight, { x: 300, y: 200, width: 260, height: 90 }, 'small region stays tight in place with zero extra border');

  // Cross-monitor seam: region straddling monitor 1 (0..1920) and monitor 2 (1920..3840) stays in place across the seam.
  const dualDisplays = [
    { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 },
    { bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 },
  ];
  const seamRegion = { x: 1720, y: 200, width: 400, height: 260 };
  assert.deepEqual(
    computeSpanWorkArea(seamRegion, dualDisplays, dualDisplays[1].workArea),
    { x: 0, y: 0, width: 3840, height: 1040 },
    'span workArea unions touched displays across seam',
  );
  const acrossSeam = computeOcrWindowBounds({
    pageWidth: 400,
    pageHeight: 260,
    scaleFactor: 1,
    workArea: dualDisplays[1].workArea,
    region: seamRegion,
    displays: dualDisplays,
  });
  assert.deepEqual(acrossSeam, seamRegion, 'cross-seam capture stays in place across x=1920 seam instead of snapping right');

  // Uneven side-by-side monitors: cross-seam span intersects vertical band so zoom/Plain-text never enters dead void.
  const unevenDisplays = [
    { bounds: { x: 0, y: 200, width: 1920, height: 1080 }, workArea: { x: 0, y: 200, width: 1920, height: 1040 }, scaleFactor: 1 },
    { bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, workArea: { x: 1920, y: 0, width: 2560, height: 1400 }, scaleFactor: 1 },
  ];
  assert.deepEqual(
    computeSpanWorkArea({ x: 1750, y: 300, width: 340, height: 180 }, unevenDisplays, unevenDisplays[0].workArea),
    { x: 0, y: 200, width: 4480, height: 1040 },
    'uneven side-by-side monitors clamp cross-seam window within shared vertical band',
  );

  // Single-monitor capture still clamps within that monitor alone.
  const singleOnly = computeOcrWindowBounds({
    pageWidth: 300,
    pageHeight: 200,
    scaleFactor: 1,
    workArea: dualDisplays[0].workArea,
    region: { x: 1700, y: 200, width: 200, height: 150 },
    displays: dualDisplays,
  });
  assert.deepEqual(singleOnly, { x: 1700, y: 200, width: 200, height: 150 }, 'single-monitor capture keeps its own bounds');

  const huge = computeOcrWindowBounds({
    pageWidth: 3000,
    pageHeight: 2000,
    scaleFactor: 1,
    workArea: area,
  });
  assert.ok(huge.width <= Math.floor(area.width * 0.92), 'huge image clamps width to workArea');
  assert.ok(huge.height <= Math.floor(area.height * 0.92), 'huge image clamps height to workArea');
  assert.ok(Math.abs(huge.width / huge.height - 1.5) < 0.02, 'huge image preserves aspect ratio');

  const zoomed = computeZoomBounds({
    current: { x: 300, y: 200, width: 260, height: 90 },
    targetWidth: 390,
    targetHeight: 135,
    workArea: area,
  });
  assert.deepEqual(zoomed, { x: 235, y: 178, width: 390, height: 135 }, 'zoom resizes smoothly around center');

  // 2. Real Electron borderless screenshot window: tight fit, zero mat padding, Pin toggle, opacity, Text resize/restore.
  let pinEvents = 0;
  configureOcrResultPinnedChange(() => {
    pinEvents += 1;
  });

  const png1 = makePng(260, 110);
  const page1 = samplePage(260, 110, ['Hello', 'borderless']);
  const win1 = openOcrResultWindow({
    png: png1,
    page: page1,
    entry: entryUrl,
    preload: preloadOut,
    region: { x: 180, y: 140, width: 260, height: 110 },
  });
  await new Promise((r) => win1.webContents.once('did-finish-load', r));
  await sleep(250);

  const b1 = win1.getBounds();
  assert.equal(b1.width, 260, `borderless window matches exact screenshot width (got ${b1.width})`);
  assert.equal(b1.height, 110, `borderless window matches exact screenshot height (got ${b1.height})`);
  assert.equal(win1.isAlwaysOnTop(), false, 'normal scan starts unpinned');

  const styleCheck = await win1.webContents.executeJavaScript(`(() => {
    const stage = document.querySelector('.ocr-window__stage');
    const bar = document.querySelector('.ocr-window__bar');
    const csStage = getComputedStyle(stage);
    const csBar = getComputedStyle(bar);
    return {
      stagePad: csStage.paddingTop,
      barOpacityIdle: Number(csBar.opacity),
      words: document.querySelectorAll('.ocr-w').length,
      hasPin: !!document.querySelector('[data-ocr-win-act="pin"]'),
      hasClose: !!document.querySelector('[data-ocr-win-act="close"]'),
    };
  })()`);
  assert.equal(styleCheck.stagePad, '0px', 'zero dark border padding around picture');
  assert.equal(styleCheck.barOpacityIdle, 0, 'floating toolbar hides when pointer is away');
  assert.equal(styleCheck.words, 2, 'OCR text layer overlays words in place');
  assert.equal(styleCheck.hasPin, true, 'floating toolbar exposes Pin button');
  assert.equal(styleCheck.hasClose, true, 'floating toolbar exposes Close button');

  // Click Pin button -> always-on-top + tracked count increments.
  await win1.webContents.executeJavaScript(`document.querySelector('[data-ocr-win-act="pin"]').click()`);
  await sleep(120);
  assert.equal(win1.isAlwaysOnTop(), true, 'clicking Pin sets alwaysOnTop');
  assert.equal(pinnedOcrWindowCount(), 1, 'pinned window count tracks newly pinned window');
  assert.ok(pinEvents >= 1, 'pin change callback notifies tray');
  const pinPressed = await win1.webContents.executeJavaScript(
    `document.querySelector('[data-ocr-win-act="pin"]').getAttribute('aria-pressed')`,
  );
  assert.equal(pinPressed, 'true', 'Pin button reflects pressed state');

  // Opacity adjustment clamps cleanly (including 0 -> MIN_OCR_OPACITY, and Shift+wheel deltaX both directions).
  if (process.platform !== 'linux') {
    const op60 = await win1.webContents.executeJavaScript(`window.ocrResultAPI.setOpacity(0.6)`);
    assert.ok(Math.abs(op60 - 0.6) < 0.01, 'setOpacity applies 0.6');
    const opZero = await win1.webContents.executeJavaScript(`window.ocrResultAPI.setOpacity(0)`);
    assert.ok(Math.abs(opZero - 0.3) < 0.01, 'setOpacity clamps 0 to >= 0.3');
    await win1.webContents.executeJavaScript(`window.ocrResultAPI.setOpacity(1)`);
    // Shift+wheel in Chromium delivers deltaX with deltaY=0: positive decreases, negative increases.
    await win1.webContents.executeJavaScript(`document.querySelector('.ocr-window__stage').dispatchEvent(new WheelEvent('wheel', { deltaY: 0, deltaX: 120, shiftKey: true, bubbles: true, cancelable: true }))`);
    await sleep(60);
    const toastDown = await win1.webContents.executeJavaScript(`document.querySelector('.ocr-window__toast').textContent`);
    assert.equal(toastDown, '90%', 'Shift+wheel deltaX>0 decreases opacity to 90%');
    await win1.webContents.executeJavaScript(`document.querySelector('.ocr-window__stage').dispatchEvent(new WheelEvent('wheel', { deltaY: 0, deltaX: -120, shiftKey: true, bubbles: true, cancelable: true }))`);
    await sleep(60);
    const toastUp = await win1.webContents.executeJavaScript(`document.querySelector('.ocr-window__toast').textContent`);
    assert.equal(toastUp, '100%', 'Shift+wheel deltaX<0 increases opacity back to 100%');
  }

  // Switch to Text mode -> window expands to readable sheet with zero runtime/ResizeObserver errors;
  // switch back to Picture -> restores 260x110 cleanly.
  await win1.webContents.executeJavaScript(`(() => {
    window.__ocrRuntimeErrors = [];
    window.addEventListener('error', (e) => window.__ocrRuntimeErrors.push(String(e.message || e.error || 'error')));
    document.querySelector('[data-ocr-act="text"]').click();
  })()`);
  await sleep(180);
  const bText = win1.getBounds();
  assert.ok(bText.width >= 480 && bText.height >= 340, `Text mode expands small window (${bText.width}x${bText.height})`);
  await win1.webContents.executeJavaScript(`document.querySelector('[data-ocr-act="picture"]').click()`);
  await sleep(180);
  const bBack = win1.getBounds();
  assert.equal(bBack.width, 260, `Picture mode restores exact width (${bBack.width})`);
  assert.equal(bBack.height, 110, `Picture mode restores exact height (${bBack.height})`);
  const runtimeErrors = await win1.webContents.executeJavaScript(`window.__ocrRuntimeErrors`);
  assert.deepEqual(runtimeErrors, [], `switching Picture <-> Text emits no runtime errors (got ${JSON.stringify(runtimeErrors)})`);

  // Unpin -> alwaysOnTop returns false.
  await win1.webContents.executeJavaScript(`document.querySelector('[data-ocr-win-act="pin"]').click()`);
  await sleep(100);
  assert.equal(win1.isAlwaysOnTop(), false, 'clicking Pin again unpins window');
  assert.equal(pinnedOcrWindowCount(), 0, 'unpinned window leaves pinned set');
  win1.close();
  await sleep(80);

  // 3. Fast screenshot capture (Original image mode first, zero OCR on shot, lazy OCR on mode switch, distinct Copy icons).
  let recognizeCalls = 0;
  configureOcrResultRecognize(async () => {
    recognizeCalls += 1;
    await sleep(40);
    return { page: samplePage(380, 140, ['Lazy', 'OCR', 'works']) };
  });
  const png2 = makePng(380, 140);
  const win2 = openOcrResultWindow({
    png: png2,
    page: { width: 380, height: 140, blocks: [], engine: 'none', angle: 0 },
    entry: entryUrl,
    preload: preloadOut,
    region: { x: 240, y: 200, width: 380, height: 140 },
    pinned: true,
    initialMode: 'original',
    ocrState: 'idle',
  });
  await new Promise((r) => win2.webContents.once('did-finish-load', r));
  await sleep(220);
  assert.equal(win2.isAlwaysOnTop(), true, 'direct Pin window starts alwaysOnTop');
  assert.equal(pinnedOcrWindowCount(), 1, 'direct Pin window counted immediately');
  assert.equal(recognizeCalls, 0, 'opening screenshot in Original image mode runs zero OCR on shot');

  const originalState = await win2.webContents.executeJavaScript(`(() => {
    const view = document.querySelector('.ocr-view');
    const copyImg = document.querySelector('[data-ocr-act="copy-image"]');
    const copyAll = document.querySelector('[data-ocr-act="copy-all"]');
    const edit = document.querySelector('[data-ocr-act="edit"]');
    return {
      mode: view.dataset.mode,
      hasOriginalTab: !!document.querySelector('[data-ocr-act="original"]'),
      hasSelectableTab: !!document.querySelector('[data-ocr-act="picture"]'),
      hasPlainTextTab: !!document.querySelector('[data-ocr-act="text"]'),
      copyImgHidden: copyImg?.hidden,
      copyAllHidden: copyAll?.hidden,
      editHidden: edit?.hidden,
      copyImgHasLines: Boolean(copyImg?.querySelector('line')),
      copyAllHasLines: Boolean(copyAll?.querySelector('line')),
      copyIconsDiffer: copyImg?.innerHTML !== copyAll?.innerHTML,
      words: document.querySelectorAll('.ocr-w').length,
      pin: document.querySelector('[data-ocr-win-act="pin"]')?.getAttribute('aria-pressed'),
    };
  })()`);
  assert.deepEqual(
    originalState,
    {
      mode: 'original',
      hasOriginalTab: true,
      hasSelectableTab: true,
      hasPlainTextTab: true,
      copyImgHidden: false,
      copyAllHidden: true,
      editHidden: true,
      copyImgHasLines: false,
      copyAllHasLines: true,
      copyIconsDiffer: true,
      words: 0,
      pin: 'true',
    },
    'Original image mode exposes 3 tabs, shows only Copy image (standard copy icon), hides Copy all & Edit, and parses zero text',
  );

  // Switch to Selectable image -> triggers lazy OCR once, reveals Copy all (text icon) & Edit & words.
  await win2.webContents.executeJavaScript(`document.querySelector('[data-ocr-act="picture"]').click()`);
  await sleep(220);
  assert.equal(recognizeCalls, 1, 'switching to Selectable image runs OCR lazily once');
  const selectableState = await win2.webContents.executeJavaScript(`({
    mode: document.querySelector('.ocr-view').dataset.mode,
    words: document.querySelectorAll('.ocr-w').length,
    copyImgHidden: document.querySelector('[data-ocr-act="copy-image"]')?.hidden,
    copyAllHidden: document.querySelector('[data-ocr-act="copy-all"]')?.hidden,
    editHidden: document.querySelector('[data-ocr-act="edit"]')?.hidden,
    pin: document.querySelector('[data-ocr-win-act="pin"]')?.getAttribute('aria-pressed'),
  })`);
  assert.deepEqual(
    selectableState,
    { mode: 'picture', words: 3, copyImgHidden: false, copyAllHidden: false, editHidden: false, pin: 'true' },
    'Selectable image mode activates OCR layer, Copy all, Copy image, and Edit while staying pinned',
  );

  // Switch to Plain text -> reuses cached OCR (zero extra calls), shows Copy all and hides Copy image.
  await win2.webContents.executeJavaScript(`document.querySelector('[data-ocr-act="text"]').click()`);
  await sleep(180);
  assert.equal(recognizeCalls, 1, 'switching to Plain text reuses cached OCR without re-running');
  const plainTextState = await win2.webContents.executeJavaScript(`({
    mode: document.querySelector('.ocr-view').dataset.mode,
    text: document.querySelector('.ocr-text')?.textContent?.trim(),
    copyAllHidden: document.querySelector('[data-ocr-act="copy-all"]')?.hidden,
    copyImgHidden: document.querySelector('[data-ocr-act="copy-image"]')?.hidden,
  })`);
  assert.deepEqual(
    plainTextState,
    { mode: 'text', text: 'Lazy OCR works', copyAllHidden: false, copyImgHidden: true },
    'Plain text mode shows cached text and Copy all without redundant Copy image button',
  );
  // Ctrl+A in Plain text selects only .ocr-text, never toolbar button labels.
  const ctrlAText = await win2.webContents.executeJavaScript(`(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }));
    return window.getSelection()?.toString()?.trim();
  })()`);
  assert.equal(ctrlAText, 'Lazy OCR works', 'Ctrl+A in Plain text selects only the text pane, not toolbar labels');

  // Escape while editing exits Edit mode instead of closing the window.
  await win2.webContents.executeJavaScript(`(() => {
    document.querySelector('[data-ocr-act="edit"]').click();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  })()`);
  await sleep(100);
  assert.equal(win2.isDestroyed(), false, 'Escape in Edit mode exits editing rather than closing the window');
  const stillEditing = await win2.webContents.executeJavaScript(`document.querySelector('.ocr-view').classList.contains('is-editing')`);
  assert.equal(stillEditing, false, 'Escape exited Edit mode cleanly');

  // Switch back to Original image -> restores exact 380x140 bounds and hides OCR layer & Copy all again.
  await win2.webContents.executeJavaScript(`document.querySelector('[data-ocr-act="original"]').click()`);
  await sleep(180);
  const bBackOrig = win2.getBounds();
  assert.equal(bBackOrig.width, 380, `Original image restores exact width (${bBackOrig.width})`);
  assert.equal(bBackOrig.height, 140, `Original image restores exact height (${bBackOrig.height})`);
  const backOrigHidden = await win2.webContents.executeJavaScript(`({
    mode: document.querySelector('.ocr-view').dataset.mode,
    copyAllHidden: document.querySelector('[data-ocr-act="copy-all"]')?.hidden,
    copyImgHidden: document.querySelector('[data-ocr-act="copy-image"]')?.hidden,
    words: document.querySelectorAll('.ocr-w').length,
  })`);
  assert.deepEqual(backOrigHidden, { mode: 'original', copyAllHidden: true, copyImgHidden: false, words: 0 });
  assert.equal(win2.isAlwaysOnTop(), true, 'mode switches keep pinned window alwaysOnTop');

  // 3a. Empty lazy OCR keeps window in Original image and disables Selectable/Plain text.
  configureOcrResultRecognize(async () => ({
    page: { width: 220, height: 96, blocks: [], engine: 'test', angle: 0 },
    message: 'No text found',
  }));
  const winEmpty = openOcrResultWindow({
    png: makePng(220, 96),
    page: { width: 220, height: 96, blocks: [], engine: 'none', angle: 0 },
    entry: entryUrl,
    preload: preloadOut,
    region: { x: 280, y: 240, width: 220, height: 96 },
    initialMode: 'original',
    ocrState: 'idle',
  });
  await new Promise((r) => winEmpty.webContents.once('did-finish-load', r));
  await sleep(180);
  await winEmpty.webContents.executeJavaScript(`document.querySelector('[data-ocr-act="picture"]').click()`);
  await sleep(160);
  const emptyOcrRes = await winEmpty.webContents.executeJavaScript(`({
    mode: document.querySelector('.ocr-view').dataset.mode,
    picDisabled: document.querySelector('[data-ocr-act="picture"]')?.disabled,
    textDisabled: document.querySelector('[data-ocr-act="text"]')?.disabled,
  })`);
  assert.deepEqual(
    emptyOcrRes,
    { mode: 'original', picDisabled: true, textDisabled: true },
    'empty OCR stays in Original image and disables text modes',
  );
  winEmpty.close();
  await sleep(80);

  // 3a2. Real dual-monitor cross-seam window placement (when host has 2+ side-by-side monitors).
  const realDisplays = require('electron').screen.getAllDisplays();
  if (realDisplays.length >= 2) {
    const sorted = [...realDisplays].sort((a, b) => a.bounds.x - b.bounds.x);
    const leftD = sorted[0];
    const rightD = sorted.find((d) => d.bounds.x >= leftD.bounds.x + leftD.bounds.width - 2);
    if (rightD) {
      const seamX = rightD.bounds.x;
      const seamY = Math.max(leftD.workArea.y, rightD.workArea.y) + 120;
      const crossRegion = { x: seamX - 180, y: seamY, width: 360, height: 160 };
      const winSeam = openOcrResultWindow({
        png: makePng(360, 160),
        page: samplePage(360, 160, ['Across', 'seam']),
        entry: entryUrl,
        preload: preloadOut,
        region: crossRegion,
        initialMode: 'original',
        ocrState: 'ready',
      });
      await new Promise((r) => winSeam.webContents.once('did-finish-load', r));
      await sleep(250);
      const bSeam = winSeam.getBounds();
      assert.ok(
        bSeam.x < seamX && bSeam.x + bSeam.width > seamX,
        `real cross-seam window straddles seamX=${seamX} (got x=${bSeam.x}, w=${bSeam.width})`,
      );
      assert.equal(bSeam.x, crossRegion.x, `real cross-seam x stays in place (${bSeam.x} vs ${crossRegion.x})`);
      assert.equal(bSeam.width, crossRegion.width, `real cross-seam width stays exact (${bSeam.width})`);
      // Switch to Plain text and back -> still restores across the seam!
      await winSeam.webContents.executeJavaScript(`document.querySelector('[data-ocr-act="text"]').click()`);
      await sleep(180);
      await winSeam.webContents.executeJavaScript(`document.querySelector('[data-ocr-act="original"]').click()`);
      await sleep(180);
      const bSeamBack = winSeam.getBounds();
      assert.equal(bSeamBack.x, crossRegion.x, `returning from Plain text restores cross-seam x (${bSeamBack.x})`);
      winSeam.close();
      await sleep(80);
    }
  }

  closeAllPinnedOcrWindows();
  await sleep(100);
  assert.equal(pinnedOcrWindowCount(), 0, 'closeAllPinnedOcrWindows closes all pinned screenshots');

  // 3b. Large capture (>92% workArea) opens fitted without pre-scrollbars.
  const pngBig = makePng(3200, 2200);
  const winBig = openOcrResultWindow({
    png: pngBig,
    page: samplePage(3200, 2200, ['Large', 'capture']),
    entry: entryUrl,
    preload: preloadOut,
  });
  await new Promise((r) => winBig.webContents.once('did-finish-load', r));
  await sleep(220);
  const bigScrollable = await winBig.webContents.executeJavaScript(
    `document.querySelector('.ocr-window__stage').classList.contains('is-scrollable')`,
  );
  assert.equal(bigScrollable, false, 'large capture opens fitted to window without scrollbars');
  winBig.close();
  await sleep(80);

  // 4. Region overlay Pin toggle (URL ?mode=pin, P hotkey, drag emits mode).
  let captured = null;
  ipcMain.once('ocr-overlay-complete', (_e, payload) => {
    captured = payload;
  });
  const ov = new BrowserWindow({
    width: 600,
    height: 400,
    show: false,
    webPreferences: { preload: overlayPreloadOut, contextIsolation: true, nodeIntegration: false },
  });
  await ov.loadURL(`${overlayUrl}?mode=pin`);
  await sleep(120);
  const ovState = await ov.webContents.executeJavaScript(`(() => {
    const initial = document.body.dataset.mode;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
    const afterP1 = document.body.dataset.mode;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
    const afterP2 = document.body.dataset.mode;
    window.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 50, clientY: 60, bubbles: true }));
    window.dispatchEvent(new MouseEvent('mousemove', { button: 0, clientX: 250, clientY: 160, bubbles: true }));
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 250, clientY: 160, bubbles: true }));
    return { initial, afterP1, afterP2 };
  })()`);
  await sleep(80);
  assert.deepEqual(ovState, { initial: 'pin', afterP1: 'scan', afterP2: 'pin' }, 'overlay starts in Pin mode via query param and toggles with P');
  assert.deepEqual(captured, { x: 50, y: 60, width: 200, height: 100, mode: 'pin' }, 'overlay emits exact region and mode=pin');
  ov.close();

  console.log('OCR result window passed: borderless tight fit, zero mat padding, hover toolbar, Pin/alwaysOnTop, opacity, Text resize/restore, background OCR upgrade, and overlay Pin mode.');
  app.exit(0);
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
