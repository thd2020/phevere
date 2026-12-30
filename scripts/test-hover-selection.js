/* Run: node scripts/test-hover-selection.js. A text selection outranks hover lookup. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/services/hover-lookup.ts'), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;

const emitted = [];
let now = 1000;
const stubs = {
  electron: { screen: { getCursorScreenPoint: () => ({ x: 10, y: 10 }) }, BrowserWindow: {} },
  '../logger': { wrapConsole: () => ({ log() {}, warn() {} }) },
  './text-normalize': {
    isLookupWorthy: (t) => !!String(t || '').trim(),
    normalizeQuery: (t) => ({ kind: 'word', trimmed: String(t).trim() }),
  },
  './context-capture': { contextCaptureHub: { emit: (event) => emitted.push(event.text) } },
  './screen-capture': { captureAroundPoint: async () => null },
  './ocr-engine': { ocrEngine: {}, lineNearPoint: () => null, textNearPoint: () => '' },
};
const mod = { exports: {} };
vm.runInNewContext(js, {
  module: mod,
  exports: mod.exports,
  require: (name) => stubs[name] || require(name),
  process: { platform: 'linux' },
  Date: { now: () => now },
  setInterval: () => 0,
  clearInterval: () => {},
  console,
});
const { HoverLookupService } = mod.exports;
let finished = false;
process.on('exit', (code) => {
  if (!finished && code === 0) {
    console.error('Hover selection test stopped before its last check (a probe never settled).');
    process.exitCode = 1;
  }
});

let mouseDown = false;
let resolveWord = null;
const hover = new HoverLookupService({
  dwellMs: 0,
  cooldownMs: 0,
  cursor: { point: () => ({ x: 10, y: 10 }) },
  isMouseDown: () => mouseDown,
  // Mirrors primaryMousePressedSinceLastPoll(): returns true while button is held too.
  wasMousePressed: () => mouseDown,
  // Production blocks hover while the button is held (drag-select).
  isBlocked: () => mouseDown,
  getWordAtPoint: () => new Promise((resolve) => { resolveWord = resolve; }),
});
hover.start();

(async () => {
  // A dwell starts a slow UIA probe; the user selects a word before it answers.
  const first = hover.tick();
  assert.ok(resolveWord, 'the dwell must start a probe');
  hover.holdForSelection();
  resolveWord({ text: 'previous', x: 10, y: 10 });
  await first;
  assert.deepEqual(emitted, [], 'a probe that started before the selection must not emit after it');

  // While the selection stands, dwelling probes nothing.
  resolveWord = null;
  now += 500;
  await hover.tick();
  await hover.tick();
  assert.equal(resolveWord, null, 'no probe while a selection holds hover');
  assert.equal(hover.isHeldBySelection(), true);

  // A drag that is still held when the selection lands does not end the hold.
  mouseDown = true;
  hover.holdForSelection();
  await hover.tick();
  assert.equal(hover.isHeldBySelection(), true, 'the selecting drag itself must not release the hold');
  mouseDown = false;
  await hover.tick();
  assert.equal(hover.isHeldBySelection(), true);

  // The next press (a click elsewhere) ends the hold; hover works again.
  mouseDown = true;
  await hover.tick();
  assert.equal(hover.isHeldBySelection(), false, 'a new press releases the hold');
  mouseDown = false;
  resolveWord = null;
  const next = hover.tick();
  assert.ok(resolveWord, 'hover probes again after the press');
  resolveWord({ text: 'hovered', x: 10, y: 10 });
  await next;
  assert.deepEqual(emitted, ['hovered']);

  // A hold expires on its own when no press is seen.
  hover.holdForSelection();
  now += 60_001;
  assert.equal(hover.isHeldBySelection(), false, 'the hold expires after selectionHoldMs');

  hover.stop();

  // A dwell over a Phevere window leaves it to the page; the trigger's read there hands the point on.
  const own = [];
  const ownHover = new HoverLookupService({
    dwellMs: 0,
    cooldownMs: 0,
    cursor: { point: () => ({ x: 10, y: 10 }) },
    getWordAtPoint: () => ({ text: '', x: 10, y: 10, own: true }),
    onOwnWindow: (x, y) => own.push([x, y]),
    skipOcr: () => true,
  });
  ownHover.start();
  now += 1000;
  await ownHover.tick();
  assert.deepEqual(own, [], 'a plain dwell over a Phevere window asks nothing');
  ownHover.requestNow();
  await ownHover.tick();
  assert.deepEqual(own, [[10, 10]], "the trigger's read over a Phevere window goes to that window");
  ownHover.stop();

  // Moving away from a selection without clicking MUST still keep hover quiet, and
  // clicking inside Phevere's own window must not clear an external selection hold.
  let awayCursor = { x: 100, y: 100 };
  let pressed = false;
  let overOwn = false;
  let liveHasSelection = false;
  let ocrCalls = 0;
  emitted.length = 0;
  const awayHover = new HoverLookupService({
    dwellMs: 200,
    cooldownMs: 0,
    selectionHoldMs: 60_000,
    staleTolerancePx: 24,
    cursor: { point: () => awayCursor },
    isMouseDown: () => false,
    wasMousePressed: () => {
      const p = pressed;
      pressed = false;
      return p;
    },
    isOverOwnWindow: () => overOwn,
    getWordAtPoint: (x, y) =>
      liveHasSelection ? { text: '', x, y, hasSelection: true } : { text: x >= 300 ? 'elsewhere' : 'selected', x, y },
    skipOcr: () => {
      ocrCalls += 1;
      return true;
    },
  });
  awayHover.start();
  awayHover.holdForSelection();
  // Moving far away without clicking stays quiet (covers wide multi-word drags and reading).
  awayCursor = { x: 350, y: 100 };
  await awayHover.tick();
  now += 5000;
  await awayHover.tick();
  assert.deepEqual(emitted, [], 'moving away while text is selected must not trigger hover');
  assert.equal(awayHover.isHeldBySelection(), true, 'hold remains active until an outside click');

  // Clicking inside Phevere (e.g. Pin/Translation on a pop-up) must not release an external selection hold.
  overOwn = true;
  pressed = true;
  await awayHover.tick();
  assert.equal(awayHover.isHeldBySelection(), true, 'clicking inside Phevere keeps an external selection hold');
  overOwn = false;
  now += 500;
  await awayHover.tick();
  assert.deepEqual(emitted, [], 'hover stays quiet after returning from clicking inside Phevere');

  // Clicking outside Phevere clears the hold and hover resumes.
  pressed = true;
  await awayHover.tick();
  assert.equal(awayHover.isHeldBySelection(), false, 'clicking outside Phevere releases the hold');
  now += 250;
  await awayHover.tick();
  assert.deepEqual(emitted, ['elsewhere'], 'hover resumes once an outside click clears the selection');

  // Live OS selection (e.g. Shift+Arrow / Ctrl+A or during debounce) suppresses both UIA and OCR hover.
  emitted.length = 0;
  ocrCalls = 0;
  liveHasSelection = true;
  awayCursor = { x: 420, y: 100 };
  await awayHover.tick();
  now += 250;
  await awayHover.tick();
  assert.deepEqual(emitted, [], 'live OS selection suppresses hover lookup');
  assert.equal(ocrCalls, 0, 'live OS selection also skips OCR fallback');

  // Once the OS selection is gone, hover resumes immediately.
  liveHasSelection = false;
  awayCursor = { x: 460, y: 100 };
  await awayHover.tick();
  now += 250;
  await awayHover.tick();
  assert.deepEqual(emitted, ['elsewhere'], 'hover resumes immediately when OS selection clears');

  // An in-app selection hold can be cleared by clicking inside Phevere.
  awayHover.holdForSelection({ internal: true });
  overOwn = true;
  pressed = true;
  await awayHover.tick();
  assert.equal(awayHover.isHeldBySelection(), false, 'clicking inside Phevere clears an in-app selection hold');
  awayHover.stop();

  finished = true;
  console.log('Hover selection passed: in-flight probe dropped, hold until outside click, own-window clicks preserve external hold, live OS selection suppresses UIA+OCR, drag not counted, expiry, own windows answer the trigger.');
})().catch((error) => { console.error(error); process.exit(1); });
