/* Run: node scripts/test-ocr-typography.js. Verifies font family, size, weight, italic, baseline, and colour recognition on real Chromium Canvas bitmaps. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'phevere-ocr-typo-'));
  env.PHEVERE_OCR_TYPO_DIR = fixture;
  const child = require('node:child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], {
    env,
    stdio: 'inherit',
  });
  fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  process.exit(child.status ?? 1);
}

const { app, BrowserWindow } = require('electron');
const fixture = process.env.PHEVERE_OCR_TYPO_DIR;
assert.ok(fixture, 'Run through Node so cleanup follows Electron exit');
app.setPath('userData', fixture);
require('./electron-test-env')(app);
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  const bundleOut = path.join(fixture, 'typo-bundle.js');
  await esbuild.build({
    entryPoints: [path.join(root, 'packages', 'core', 'src', 'ocr-typography.ts')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'OcrTypo',
    outfile: bundleOut,
    logLevel: 'silent',
  });
  const htmlPath = path.join(fixture, 'typo.html');
  fs.writeFileSync(
    htmlPath,
    `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><script src="typo-bundle.js"></script></body></html>`,
  );

  const win = new BrowserWindow({
    width: 800,
    height: 600,
    show: false,
    webPreferences: { contextIsolation: false, nodeIntegration: false },
  });
  await win.loadURL('file://' + htmlPath.replace(/\\/g, '/'));

  const results = await win.webContents.executeJavaScript(`(() => {
    const { estimateLineTypography, detectInstalledFonts } = window.OcrTypo;
    const probeCanvas = document.createElement('canvas');
    const probeCtx = probeCanvas.getContext('2d');
    const installedLatin = new Set(detectInstalledFonts(probeCtx, false).map((c) => c.name));
    const installedCjk = new Set(detectInstalledFonts(probeCtx, true).map((c) => c.name));

    // Render synthetic lines with intentionally loose, asymmetric PaddleOCR-like det boxes!
    const cases = [
      { id: 'segoe-14', text: 'Settings and preferences', family: 'Segoe UI', cat: 'sans', weight: 400, style: 'normal', size: 14, bg: '#ffffff', ink: '#1f2328', padTop: 5, padBot: 8, padL: 6, padR: 8 },
      { id: 'segoe-20-bold', text: 'Project Overview', family: 'Segoe UI', cat: 'sans', weight: 700, style: 'normal', size: 20, bg: '#ffffff', ink: '#111111', padTop: 7, padBot: 11, padL: 8, padR: 10 },
      { id: 'arial-16-italic', text: 'Emphasized note here', family: 'Arial', cat: 'sans', weight: 400, style: 'italic', size: 16, bg: '#f8f6f2', ink: '#2c2c2c', padTop: 6, padBot: 6, padL: 6, padR: 6 },
      { id: 'georgia-22-serif', text: 'Typography Matters', family: 'Georgia', cat: 'serif', weight: 400, style: 'normal', size: 22, bg: '#fffdf9', ink: '#1c1917', padTop: 8, padBot: 10, padL: 8, padR: 8 },
      { id: 'times-18-bold-italic', text: 'Chapter Seven', family: 'Times New Roman', cat: 'serif', weight: 700, style: 'italic', size: 18, bg: '#ffffff', ink: '#000000', padTop: 6, padBot: 9, padL: 6, padR: 6 },
      { id: 'consolas-15-dark', text: 'const total = count + 1;', family: 'Consolas', cat: 'mono', weight: 400, style: 'normal', size: 15, bg: '#1e1e1e', ink: '#d4d4d4', padTop: 5, padBot: 7, padL: 6, padR: 6 },
      { id: 'verdana-24', text: 'Wide Sans Headline', family: 'Verdana', cat: 'sans', weight: 400, style: 'normal', size: 24, bg: '#ffffff', ink: '#222222', padTop: 9, padBot: 12, padL: 10, padR: 10 },
      { id: 'arial-28-blue-grad', text: 'Download Now', family: 'Arial', cat: 'sans', weight: 700, style: 'normal', size: 28, bg: '#e8f1fb', bgBot: '#cfe2f7', ink: '#1a5fb4', padTop: 8, padBot: 10, padL: 10, padR: 10 },
      { id: 'yahei-18-cjk', text: '屏幕截图与文字编辑', family: 'Microsoft YaHei', cat: 'sans', weight: 400, style: 'normal', size: 18, bg: '#ffffff', ink: '#1c1917', padTop: 6, padBot: 8, padL: 6, padR: 6, cjk: true },
      { id: 'simsun-18-cjk-serif', text: '宋体排版字体还原', family: 'SimSun', cat: 'serif', weight: 400, style: 'normal', size: 18, bg: '#ffffff', ink: '#111111', padTop: 6, padBot: 8, padL: 6, padR: 6, cjk: true },
      { id: 'edge-top-left', text: 'Top Edge Header', family: 'Segoe UI', cat: 'sans', weight: 700, style: 'normal', size: 18, bg: '#ffffff', ink: '#1c1917', padTop: 1, padBot: 5, padL: 1, padR: 6, edgeTopLeft: true },
    ];

    const out = [];
    for (const tc of cases) {
      const avail = tc.cjk ? installedCjk.has(tc.family) : installedLatin.has(tc.family);
      if (!avail) {
        out.push({ id: tc.id, skipped: true });
        continue;
      }
      const c = document.createElement('canvas');
      c.width = 560;
      c.height = 120;
      const ctx = c.getContext('2d');
      if (tc.bgBot) {
        const g = ctx.createLinearGradient(0, 0, 0, c.height);
        g.addColorStop(0, tc.bg);
        g.addColorStop(1, tc.bgBot);
        ctx.fillStyle = g;
      } else {
        ctx.fillStyle = tc.bg;
      }
      ctx.fillRect(0, 0, c.width, c.height);

      const fontStr = (tc.style === 'italic' ? 'italic ' : '') + tc.weight + ' ' + tc.size + 'px "' + tc.family + '"';
      ctx.font = fontStr;
      ctx.fillStyle = tc.ink;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      const m = ctx.measureText(tc.text);
      const drawX = tc.edgeTopLeft ? 2 : 40;
      const drawY = tc.edgeTopLeft ? Math.ceil(m.actualBoundingBoxAscent) + 1 : 64;
      ctx.fillText(tc.text, drawX, drawY);

      const trueTop = drawY - m.actualBoundingBoxAscent;
      const trueBot = drawY + Math.max(0, m.actualBoundingBoxDescent);
      const trueLeft = drawX - (m.actualBoundingBoxLeft || 0);
      const trueRight = drawX + (m.actualBoundingBoxRight || m.width);

      // Build intentionally loose, asymmetric OCR quad around the true glyph bounds.
      const qx0 = Math.round(trueLeft - tc.padL);
      const qy0 = Math.round(trueTop - tc.padTop);
      const qx1 = Math.round(trueRight + tc.padR);
      const qy1 = Math.round(trueBot + tc.padBot);
      const line = {
        id: 1,
        text: tc.text,
        vertical: false,
        estimated: false,
        quad: [[qx0, qy0], [qx1, qy0], [qx1, qy1], [qx0, qy1]],
        joins: [],
        words: [{ text: tc.text, confidence: 0.99, quad: [[qx0, qy0], [qx1, qy0], [qx1, qy1], [qx0, qy1]] }],
      };

      const t0 = performance.now();
      const got = estimateLineTypography(c, c.width, c.height, c.width, c.height, line);
      const elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
      const trueBaselineLocal = drawY - qy0;
      out.push({
        id: tc.id,
        expected: { family: tc.family, cat: tc.cat, weight: tc.weight, style: tc.style, size: tc.size, baselineLocal: Math.round(trueBaselineLocal * 10) / 10, ink: tc.ink },
        got: {
          primaryFamily: got.primaryFamily,
          cat: got.isMono ? 'mono' : got.isSerif ? 'serif' : 'sans',
          weight: got.weight,
          style: got.style,
          size: Math.round(got.size * 10) / 10,
          baselineY: Math.round(got.baselineY * 10) / 10,
          ink: got.ink,
          bg: got.bg,
          score: Math.round(got.score * 1000) / 1000,
        },
        sizeErr: Math.round(Math.abs(got.size - tc.size) * 10) / 10,
        baseErr: Math.round(Math.abs(got.baselineY - trueBaselineLocal) * 10) / 10,
        elapsedMs,
      });
    }
    return out;
  })()`);

  win.close();

  const tested = results.filter((r) => !r.skipped);
  assert.ok(tested.length >= 6, `expected at least 6 installed-font test cases (got ${tested.length})`);

  let exactFamilyHits = 0;
  for (const r of tested) {
    console.log(
      `  ${r.id.padEnd(22)} exp=(${r.expected.family} ${r.expected.weight} ${r.expected.style} ${r.expected.size}px) ` +
        `got=(${r.got.primaryFamily} ${r.got.weight} ${r.got.style} ${r.got.size}px) ` +
        `sizeErr=${r.sizeErr}px baseErr=${r.baseErr}px ncc=${r.got.score} [${r.elapsedMs}ms]`,
    );
    if (r.got.primaryFamily === r.expected.family) exactFamilyHits += 1;
  }
  const parseHex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const parseRgb = (s) => {
    const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(s || '');
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
  };
  for (const r of tested) {
    assert.equal(r.got.cat, r.expected.cat, `${r.id}: category mismatch (got ${r.got.cat} / ${r.got.primaryFamily})`);
    assert.equal(r.got.style, r.expected.style, `${r.id}: italic mismatch (got ${r.got.style})`);
    const expBold = r.expected.weight >= 600;
    const gotBold = r.got.weight >= 600;
    assert.equal(gotBold, expBold, `${r.id}: bold mismatch (expected ${r.expected.weight}, got ${r.got.weight})`);
    const maxSizeErr = Math.max(1.8, r.expected.size * 0.08);
    assert.ok(r.sizeErr <= maxSizeErr, `${r.id}: size error ${r.sizeErr}px exceeds ${maxSizeErr}px`);
    assert.ok(r.baseErr <= 2.0, `${r.id}: baseline error ${r.baseErr}px exceeds 2.0px`);
    assert.ok(r.got.score >= 0.72, `${r.id}: visual match NCC too low (${r.got.score})`);
    const expInk = parseHex(r.expected.ink);
    const gotInk = parseRgb(r.got.ink);
    const inkDelta = Math.max(Math.abs(expInk[0] - gotInk[0]), Math.abs(expInk[1] - gotInk[1]), Math.abs(expInk[2] - gotInk[2]));
    assert.ok(inkDelta <= 22, `${r.id}: ink colour drift too high (${r.got.ink} vs ${r.expected.ink}, max channel delta=${inkDelta})`);
    if (r.id === 'edge-top-left') {
      assert.equal(r.got.bg, 'rgb(255, 255, 255)', `edge-top-left: out-of-bounds transparent halo must not corrupt white bg (got ${r.got.bg})`);
    }
  }
  assert.ok(
    exactFamilyHits >= Math.ceil(tested.length * 0.8),
    `exact family match rate too low: ${exactFamilyHits}/${tested.length}`,
  );
  console.log(`OCR typography passed: ${tested.length}/${tested.length} cases within tolerance (${exactFamilyHits}/${tested.length} exact family matches).`);
  app.exit(0);
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
