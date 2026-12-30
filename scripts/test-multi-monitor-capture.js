/* Run: node scripts/test-multi-monitor-capture.js. Tests multi-monitor display matching, cross-display stitching, and multi-overlay sync. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'phevere-multimon-'));
  env.PHEVERE_MULTIMON_DIR = fixture;
  const child = require('node:child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], {
    env,
    stdio: 'inherit',
  });
  fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  process.exit(child.status ?? 1);
}

const { app, BrowserWindow, nativeImage } = require('electron');
const fixture = process.env.PHEVERE_MULTIMON_DIR;
assert.ok(fixture, 'Run through Node so cleanup follows Electron exit');
app.setPath('userData', fixture);
require('./electron-test-env')(app);
app.on('window-all-closed', () => {});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function solidImage(width, height, bgra) {
  const buf = Buffer.alloc(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = bgra[0];
    buf[i + 1] = bgra[1];
    buf[i + 2] = bgra[2];
    buf[i + 3] = bgra[3];
  }
  return nativeImage.createFromBitmap(buf, { width, height });
}

app.whenReady().then(async () => {
  const screenCapBundle = path.join(fixture, 'screen-capture.cjs');
  await esbuild.build({
    entryPoints: [path.join(root, 'src', 'services', 'screen-capture.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: screenCapBundle,
    external: ['electron', '../../native-addon'],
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
    logLevel: 'silent',
  });

  const { intersectRect, matchDisplaySource, stitchDisplaySlices } = require(screenCapBundle);

  // 1. intersectRect across positive and negative monitor bounds.
  assert.deepEqual(
    intersectRect({ x: -200, y: 100, width: 400, height: 200 }, { x: -1920, y: 0, width: 1920, height: 1080 }),
    { x: -200, y: 100, width: 200, height: 200 },
    'left monitor slice with negative X',
  );
  assert.deepEqual(
    intersectRect({ x: -200, y: 100, width: 400, height: 200 }, { x: 0, y: 0, width: 1280, height: 720 }),
    { x: 0, y: 100, width: 200, height: 200 },
    'right monitor slice',
  );
  assert.equal(
    intersectRect({ x: 100, y: 100, width: 100, height: 100 }, { x: 500, y: 0, width: 1000, height: 1000 }),
    null,
    'disjoint displays return null',
  );

  // 2. matchDisplaySource: display_id match, delimited token match (no "0" matching "10"), index fallback (Linux X11 empty display_id).
  const displays = [{ id: 10 }, { id: 0 }, { id: 25 }];
  assert.equal(
    matchDisplaySource(displays[1], displays, [
      { id: 'screen:10:0', display_id: '10' },
      { id: 'screen:0:0', display_id: '0' },
      { id: 'screen:25:0', display_id: '25' },
    ])?.id,
    'screen:0:0',
    'exact display_id matches',
  );
  assert.equal(
    matchDisplaySource(displays[1], displays, [
      { id: 'screen:10:0', display_id: '' },
      { id: 'screen:20:0', display_id: '' },
      { id: 'screen:30:0', display_id: '' },
    ])?.id,
    'screen:20:0',
    'empty display_id falls back to matching display index without false-matching trailing :0 sub-id',
  );

  // 3. stitchDisplaySlices across mixed DPI (left 100% red, right 150% blue): preserves highest DPI and exact pixel colors on each side.
  const leftSlice = {
    rect: { x: -100, y: 50, width: 100, height: 60 },
    image: solidImage(100, 60, [0, 0, 220, 255]), // BGRA red
    scaleFactor: 1,
  };
  const rightSlice = {
    rect: { x: 0, y: 50, width: 100, height: 60 },
    image: solidImage(150, 90, [220, 0, 0, 255]), // BGRA blue at 1.5x
    scaleFactor: 1.5,
  };
  const stitched = stitchDisplaySlices([leftSlice, rightSlice]);
  assert.ok(stitched, 'cross-monitor stitch succeeds');
  assert.deepEqual(stitched.bounds, { x: -100, y: 50, width: 200, height: 60 });
  assert.equal(stitched.scaleFactor, 1.5, 'stitch uses highest display scaleFactor');
  assert.deepEqual(stitched.image.getSize(), { width: 300, height: 90 }, 'stitched bitmap matches 200x60 DIP @ 1.5x');
  const bmp = stitched.image.toBitmap();
  const samplePx = (px, py) => {
    const off = (py * 300 + px) * 4;
    return [bmp[off], bmp[off + 1], bmp[off + 2], bmp[off + 3]];
  };
  assert.deepEqual(samplePx(20, 45), [0, 0, 220, 255], 'left monitor pixels stay red');
  assert.deepEqual(samplePx(250, 45), [220, 0, 0, 255], 'right monitor pixels stay blue');

  // 3b. Narrow trailing edge slice at fractional DPI must not crash resize with width=0.
  const narrowStitch = stitchDisplaySlices([
    { rect: { x: 0, y: 0, width: 100, height: 40 }, image: solidImage(150, 60, [10, 20, 30, 255]), scaleFactor: 1.5 },
    { rect: { x: 100, y: 0, width: 0.2, height: 40 }, image: solidImage(1, 40, [40, 50, 60, 255]), scaleFactor: 1 },
  ]);
  assert.ok(narrowStitch, 'fractional-DPI narrow trailing slice does not crash');

  // 4. Multi-monitor overlay rendering: two virtual displays receive synced mode, active hint switching, and cross-monitor cutout rect.
  const overlayUrl = 'file://' + path.join(root, 'src', 'ocr-overlay.html').replace(/\\/g, '/');
  const w1 = new BrowserWindow({
    x: -4000, y: 0, width: 500, height: 400, show: false, frame: false,
    webPreferences: { preload: overlayPreloadOut, contextIsolation: true, nodeIntegration: false },
  });
  const w2 = new BrowserWindow({
    x: -3500, y: 0, width: 500, height: 400, show: false, frame: false,
    webPreferences: { preload: overlayPreloadOut, contextIsolation: true, nodeIntegration: false },
  });
  await Promise.all([
    w1.loadURL(`${overlayUrl}?mode=scan&ox=0&oy=0&multi=1&active=1`),
    w2.loadURL(`${overlayUrl}?mode=scan&ox=500&oy=0&multi=1&active=0`),
  ]);
  await sleep(120);

  const hintBefore = await Promise.all([
    w1.webContents.executeJavaScript(`getComputedStyle(document.getElementById('hint')).display`),
    w2.webContents.executeJavaScript(`getComputedStyle(document.getElementById('hint')).display`),
  ]);
  assert.equal(hintBefore[0] !== 'none', true, 'active display shows hint pill');
  assert.equal(hintBefore[1], 'none', 'inactive display hides hint pill');

  // Sync mode & active switch across overlays.
  w1.webContents.send('ocr-overlay-mode', 'pin');
  w2.webContents.send('ocr-overlay-mode', 'pin');
  w1.webContents.send('ocr-overlay-active', false);
  w2.webContents.send('ocr-overlay-active', true);
  await sleep(60);
  const afterSync = await Promise.all([
    w1.webContents.executeJavaScript(`({ mode: document.body.dataset.mode, hint: getComputedStyle(document.getElementById('hint')).display })`),
    w2.webContents.executeJavaScript(`({ mode: document.body.dataset.mode, hint: getComputedStyle(document.getElementById('hint')).display })`),
  ]);
  assert.deepEqual(afterSync[0], { mode: 'pin', hint: 'none' }, 'display 1 hides hint and syncs Pin mode');
  assert.equal(afterSync[1].mode, 'pin', 'display 2 syncs Pin mode');
  assert.ok(afterSync[1].hint !== 'none', 'display 2 shows hint once active');

  // Cross-monitor drag spanning x=[400..650], y=[100..220] across display 1 (0..500) and display 2 (500..1000).
  const cross = { rect: { x: 400, y: 100, width: 250, height: 120 }, cursor: { x: 650, y: 220 } };
  w1.webContents.send('ocr-overlay-rect', cross);
  w2.webContents.send('ocr-overlay-rect', cross);
  await sleep(60);
  const boxes = await Promise.all([
    w1.webContents.executeJavaScript(`(() => { const b = document.getElementById('box'), d = document.getElementById('dims'); return { left: b.style.left, top: b.style.top, w: b.style.width, h: b.style.height, dims: d.style.display, dragging: document.body.classList.contains('is-dragging') }; })()`),
    w2.webContents.executeJavaScript(`(() => { const b = document.getElementById('box'), d = document.getElementById('dims'); return { left: b.style.left, top: b.style.top, w: b.style.width, h: b.style.height, dims: d.style.display, dimsText: d.textContent, dragging: document.body.classList.contains('is-dragging') }; })()`),
  ]);
  assert.deepEqual(boxes[0], { left: '400px', top: '100px', w: '250px', h: '120px', dims: 'none', dragging: true }, 'display 1 renders right-edge slice');
  assert.deepEqual(boxes[1], { left: '-100px', top: '100px', w: '250px', h: '120px', dims: 'block', dimsText: '250 × 120', dragging: true }, 'display 2 renders continuation slice and global dims');

  // Drag contained strictly on display 1 dims display 2 evenly without showing a stray box.
  const only1 = { rect: { x: 50, y: 50, width: 120, height: 80 }, cursor: { x: 170, y: 130 } };
  w1.webContents.send('ocr-overlay-rect', only1);
  w2.webContents.send('ocr-overlay-rect', only1);
  await sleep(60);
  const d2Idle = await w2.webContents.executeJavaScript(`({ box: document.getElementById('box').style.display, other: document.body.classList.contains('is-dragging-other') })`);
  assert.deepEqual(d2Idle, { box: 'none', other: true }, 'non-intersected display stays uniformly dimmed');

  // Right-click during a single-monitor drag must cancel instead of completing capture.
  const { ipcMain } = require('electron');
  let completedOnRightClick = false;
  let cancelledOnRightClick = false;
  ipcMain.once('ocr-overlay-complete', () => { completedOnRightClick = true; });
  ipcMain.once('ocr-overlay-cancel', () => { cancelledOnRightClick = true; });
  const wSingle = new BrowserWindow({
    x: -4000, y: 500, width: 400, height: 300, show: false, frame: false,
    webPreferences: { preload: overlayPreloadOut, contextIsolation: true, nodeIntegration: false },
  });
  await wSingle.loadURL(`${overlayUrl}?mode=scan&multi=0`);
  await sleep(100);
  await wSingle.webContents.executeJavaScript(`(() => {
    window.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 20, clientY: 20, bubbles: true }));
    window.dispatchEvent(new MouseEvent('mousemove', { button: 0, clientX: 180, clientY: 140, bubbles: true }));
    window.dispatchEvent(new MouseEvent('mousedown', { button: 2, clientX: 180, clientY: 140, bubbles: true }));
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2, clientX: 180, clientY: 140, bubbles: true }));
  })()`);
  await sleep(80);
  assert.equal(completedOnRightClick, false, 'right-click during drag must not trigger capture');
  assert.equal(cancelledOnRightClick, true, 'right-click during drag cancels the overlay');

  wSingle.close();
  w1.close();
  w2.close();
  console.log('Multi-monitor capture passed: rect intersection, display_id/index matching, mixed-DPI stitching, and multi-overlay sync/slicing.');
  app.exit(0);
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
