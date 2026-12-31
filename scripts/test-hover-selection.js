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

  // Spatial selection rule: hovering on or near the selected spot stays quiet, while moving
  // onto another word elsewhere triggers hover immediately without needing an outside click.
  let awayCursor = { x: 100, y: 100 };
  let pressed = false;
  let overOwn = false;
  let liveHasSelection = false;
  let liveSelectionText = '';
  let ocrCalls = 0;
  const selectionHits = [];
  const emptyForced = [];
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
    getWordAtPoint: (x, y) => {
      if (liveHasSelection) {
        return { text: '', x, y, hasSelection: true, ...(liveSelectionText ? { selectionText: liveSelectionText } : {}) };
      }
      if (x >= 300) return { text: 'elsewhere', x, y };
      if (x >= 112 && x <= 140) return { text: 'neighbor', x, y };
      if (x >= 90 && x <= 110) return { text: 'selected', x, y };
      return { text: '', x, y };
    },
    onSelectionHit: (x, y, text) => selectionHits.push({ x, y, text: text || '' }),
    onEmptyForced: (x, y) => emptyForced.push({ x, y }),
    skipOcr: () => {
      ocrCalls += 1;
      return true;
    },
  });
  awayHover.start();
  awayHover.holdForSelection({ x: 100, y: 100 }, { text: 'selected' });

  // Staying on the selected word keeps passive hover quiet and does not run OCR.
  await awayHover.tick();
  now += 500;
  await awayHover.tick();
  assert.deepEqual(emitted, [], 'dwelling on the selected word stays quiet');
  assert.equal(ocrCalls, 0, 'dwelling on the selected word does not run OCR');

  // Pressing the trigger while still on the selected word reports a selection hit.
  awayHover.requestNow();
  await awayHover.tick();
  assert.deepEqual(selectionHits, [{ x: 100, y: 100, text: '' }], 'trigger on the selected spot resolves to selection');
  assert.deepEqual(emitted, [], 'trigger on the selected spot does not emit hover');

  // Clicking inside Phevere keeps the external selection hold at (100, 100).
  overOwn = true;
  pressed = true;
  await awayHover.tick();
  assert.equal(awayHover.isPointHeldBySelection({ x: 100, y: 100 }), true, 'own-window click keeps external hold');
  overOwn = false;

  // Moving just 15px onto an adjacent different word triggers hover right away (even inside 24px!).
  awayCursor = { x: 115, y: 100 };
  await awayHover.tick();
  now += 250;
  await awayHover.tick();
  assert.deepEqual(emitted, ['neighbor'], 'moving onto an adjacent word triggers hover without clicking');

  // Moving far away onto another word also triggers hover immediately without clicking.
  emitted.length = 0;
  awayCursor = { x: 350, y: 100 };
  await awayHover.tick();
  now += 250;
  await awayHover.tick();
  assert.deepEqual(emitted, ['elsewhere'], 'moving far away onto another word triggers hover without clicking');
  assert.equal(awayHover.isPointHeldBySelection({ x: 100, y: 100 }), true, 'original selection spot stays held until clicked');

  // Moving back onto the selected spot stays quiet again.
  emitted.length = 0;
  awayCursor = { x: 100, y: 100 };
  await awayHover.tick();
  now += 250;
  await awayHover.tick();
  assert.deepEqual(emitted, [], 'returning to the selected spot stays quiet');

  // Clicking outside Phevere clears the hold so hovering (100, 100) works again.
  pressed = true;
  await awayHover.tick();
  assert.equal(awayHover.isHeldBySelection(), false, 'clicking outside Phevere releases the hold');
  now += 250;
  await awayHover.tick();
  assert.deepEqual(emitted, ['selected'], 'hover resumes on the original spot after an outside click');

  // Live OS selection under the pointer (e.g. wide selection or Shift+Arrow) suppresses passive
  // hover + OCR, and returns the selected text on an explicit trigger.
  emitted.length = 0;
  selectionHits.length = 0;
  ocrCalls = 0;
  liveHasSelection = true;
  liveSelectionText = 'wide selected phrase';
  awayCursor = { x: 420, y: 100 };
  await awayHover.tick();
  now += 250;
  await awayHover.tick();
  assert.deepEqual(emitted, [], 'live OS selection at pointer suppresses passive hover');
  assert.equal(ocrCalls, 0, 'live OS selection at pointer skips OCR');
  awayHover.requestNow();
  await awayHover.tick();
  assert.deepEqual(
    selectionHits,
    [{ x: 420, y: 100, text: 'wide selected phrase' }],
    'trigger over live OS selection reports its selected text',
  );

  // Moving off the live selection onto another word resumes hover immediately.
  liveHasSelection = false;
  liveSelectionText = '';
  awayCursor = { x: 460, y: 100 };
  await awayHover.tick();
  now += 250;
  await awayHover.tick();
  assert.deepEqual(emitted, ['elsewhere'], 'hover resumes immediately once pointer leaves live OS selection');

  // Trigger over blank space (no word, no selection at point) calls onEmptyForced.
  emitted.length = 0;
  emptyForced.length = 0;
  awayCursor = { x: 50, y: 100 };
  awayHover.requestNow();
  await awayHover.tick();
  assert.deepEqual(emptyForced, [{ x: 50, y: 100 }], 'trigger over blank space invokes onEmptyForced');

  // Stale in-flight passive probe at (50, 100) must NOT swallow Alt+C after moving to (350, 100).
  let releaseSlow = null;
  emitted.length = 0;
  emptyForced.length = 0;
  let staleCursor = { x: 50, y: 100 };
  const staleHover = new HoverLookupService({
    dwellMs: 0,
    cooldownMs: 0,
    cursor: { point: () => staleCursor },
    getWordAtPoint: (x, y) => {
      if (x === 50) return new Promise((resolve) => { releaseSlow = () => resolve({ text: '', x, y }); });
      return { text: 'target', x, y };
    },
    onEmptyForced: (x, y) => emptyForced.push({ x, y }),
    skipOcr: () => true,
  });
  staleHover.start();
  const slowProbe = staleHover.tick();
  assert.equal(typeof releaseSlow, 'function', 'slow probe at (50, 100) started');
  staleCursor = { x: 350, y: 100 };
  staleHover.requestNow();
  releaseSlow();
  await slowProbe;
  await new Promise((r) => setImmediate(r));
  await staleHover.tick();
  assert.deepEqual(emptyForced, [], 'stale probe at old point must not fire onEmptyForced for Alt+C');
  assert.deepEqual(emitted, ['target'], 'Alt+C still probes the new cursor position after stale probe drops');
  staleHover.stop();

  // CJK & repeated substring matching inside held selection text.
  emitted.length = 0;
  awayHover.holdForSelection({ x: 100, y: 100 }, { text: '今天天气不错' });
  const cjkHover = new HoverLookupService({
    dwellMs: 0,
    cooldownMs: 0,
    cursor: { point: () => ({ x: 100, y: 100 }) },
    getWordAtPoint: (x, y) => ({ text: '天气', x, y }),
    skipOcr: () => true,
  });
  cjkHover.start();
  cjkHover.holdForSelection({ x: 100, y: 100 }, { text: '今天天气不错' });
  await cjkHover.tick();
  assert.deepEqual(emitted, [], 'CJK sub-word inside held CJK selection stays quiet');
  cjkHover.holdForSelection({ x: 100, y: 100 }, { text: 'another other' });
  const repHover = new HoverLookupService({
    dwellMs: 0,
    cooldownMs: 0,
    cursor: { point: () => ({ x: 100, y: 100 }) },
    getWordAtPoint: (x, y) => ({ text: 'other', x, y }),
    skipOcr: () => true,
  });
  repHover.start();
  repHover.holdForSelection({ x: 100, y: 100 }, { text: 'another other' });
  await repHover.tick();
  assert.deepEqual(emitted, [], 'repeated word token ("other" in "another other") stays quiet on selection');
  cjkHover.stop();
  repHover.stop();
  awayHover.stop();

  // In-page hover (src/in-page-hover.ts): exact same spatial rule inside Phevere's own windows.
  const inPageSrc = fs.readFileSync(path.join(__dirname, '../src/in-page-hover.ts'), 'utf8');
  const inPageJs = ts.transpileModule(inPageSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  // Fake minimal DOM with two words on line 1 ("mendicant" at x=10..90, "Christian" at x=96..170)
  // and one word on line 2 ("order" at x=10..60, y=30..46).
  const fullText = 'mendicant Christian order';
  const textNode = {
    nodeType: 3, // Node.TEXT_NODE
    data: fullText,
    parentElement: { isContentEditable: false, closest: () => null },
  };
  const wordRects = [
    { start: 0, end: 9, rect: { left: 10, top: 10, right: 90, bottom: 26, width: 80, height: 16 } }, // mendicant
    { start: 10, end: 19, rect: { left: 96, top: 10, right: 170, bottom: 26, width: 74, height: 16 } }, // Christian
    { start: 20, end: 25, rect: { left: 10, top: 30, right: 60, bottom: 46, width: 50, height: 16 } }, // order
  ];
  let mockSelText = '';
  let mockSelRects = [];
  const docListeners = new Map();
  let pendingTimer = null;
  const fakeDoc = {
    defaultView: {
      getSelection: () =>
        mockSelText
          ? {
              isCollapsed: false,
              rangeCount: 1,
              toString: () => mockSelText,
              getRangeAt: () => ({ getClientRects: () => mockSelRects }),
            }
          : { isCollapsed: true, rangeCount: 0, toString: () => '', getRangeAt: () => ({ getClientRects: () => [] }) },
    },
    caretRangeFromPoint: (x, y) => {
      const w = wordRects.find((it) => x >= it.rect.left && x <= it.rect.right && y >= it.rect.top && y <= it.rect.bottom);
      return w ? { startContainer: textNode, startOffset: w.start + 1 } : null;
    },
    createRange: () => {
      let s = 0;
      let e = 0;
      return {
        setStart: (_n, off) => { s = off; },
        setEnd: (_n, off) => { e = off; },
        getClientRects: () => {
          const w = wordRects.find((it) => it.start === s && it.end === e);
          return w ? [w.rect] : [];
        },
      };
    },
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };
  const inPageMod = { exports: {} };
  vm.runInNewContext(inPageJs, {
    module: inPageMod,
    exports: inPageMod.exports,
    Node: { TEXT_NODE: 3 },
    Intl,
    document: fakeDoc,
    window: { addEventListener: () => {}, getSelection: fakeDoc.defaultView.getSelection },
    setTimeout: (fn) => {
      pendingTimer = fn;
      return 1;
    },
    clearTimeout: () => {
      pendingTimer = null;
    },
  });
  const { resolveTargetAtPoint, wireInPageHover } = inPageMod.exports;

  const plain = (v) => JSON.parse(JSON.stringify(v));

  // Select "mendicant" inside a lookup window.
  mockSelText = 'mendicant';
  mockSelRects = [wordRects[0].rect];
  // 1. Trigger on the selection itself -> selection wins.
  assert.deepEqual(
    plain(resolveTargetAtPoint(fakeDoc, 40, 18, true)),
    { text: 'mendicant', kind: 'selection' },
    'in-page trigger on selection looks up selection',
  );
  // 2. Trigger moved 6px onto adjacent word "Christian" -> word under cursor wins.
  const adj = resolveTargetAtPoint(fakeDoc, 110, 18, true);
  assert.equal(adj?.text, 'Christian', 'in-page trigger on adjacent word looks up hovered word');
  assert.equal(adj?.kind, 'hover');
  // 3. Trigger on another line "order" -> word under cursor wins.
  const otherLine = resolveTargetAtPoint(fakeDoc, 30, 38, true);
  assert.equal(otherLine?.text, 'order', 'in-page trigger on another line looks up hovered word');
  assert.equal(otherLine?.kind, 'hover');
  // 4. Trigger on blank space -> falls back to active selection.
  assert.deepEqual(
    plain(resolveTargetAtPoint(fakeDoc, 250, 100, true)),
    { text: 'mendicant', kind: 'selection' },
    'in-page trigger on blank space falls back to active selection',
  );
  // 5. With allowHover=false, trigger still returns active selection even over another word.
  assert.deepEqual(
    plain(resolveTargetAtPoint(fakeDoc, 110, 18, false)),
    { text: 'mendicant', kind: 'selection' },
    'in-page trigger with hover disabled looks up active selection',
  );

  // 6. Wire passive hover + onRequest and verify dwell on selection vs adjacent word,
  //    plus live inspectPoint meta and input/keyup cache invalidation.
  const pageSent = [];
  let triggerPage = null;
  wireInPageHover(
    (sx, sy, word, requested, meta) => pageSent.push({ sx, sy, word, requested: !!requested, ...(meta ? { meta } : {}) }),
    (answer) => { triggerPage = answer; },
  );
  const fireMove = (x, y) => {
    for (const fn of docListeners.get('mousemove') || []) {
      fn({ clientX: x, clientY: y, screenX: x + 100, screenY: y + 100, buttons: 0 });
    }
    if (pendingTimer) {
      const fn = pendingTimer;
      pendingTimer = null;
      fn();
    }
  };
  // Dwell on selected "mendicant" -> stays quiet.
  fireMove(40, 18);
  assert.deepEqual(pageSent, [], 'in-page passive hover stays quiet over active selection');
  // Dwell on adjacent "Christian" (while "mendicant" stays selected) -> hovers "Christian".
  fireMove(110, 18);
  assert.deepEqual(
    pageSent,
    [{ sx: 210, sy: 118, word: 'Christian', requested: false }],
    'in-page passive hover fires on adjacent word without clearing selection',
  );
  // Editing text (input/keyup) clears the cached hovered word so hovering the same box re-emits.
  pageSent.length = 0;
  for (const fn of docListeners.get('keyup') || []) fn();
  fireMove(110, 18);
  assert.deepEqual(
    pageSent,
    [{ sx: 210, sy: 118, word: 'Christian', requested: false }],
    'keyup clears in-page hover cache so an edited word re-emits right away',
  );
  // Explicit trigger on multi-word selection ("mendicant Christian") -> pointInSelection=true + selectionText + selectionAnchor.
  pageSent.length = 0;
  mockSelText = 'mendicant Christian';
  mockSelRects = [wordRects[0].rect, wordRects[1].rect];
  triggerPage(110, 18, 210, 118, true, 7);
  assert.deepEqual(
    plain(pageSent),
    [{
      sx: 210,
      sy: 118,
      word: '',
      requested: true,
      meta: {
        hasSelection: true,
        selectionText: 'mendicant Christian',
        pointInSelection: true,
        selectionAnchor: { x: 133, y: 26 },
        seq: 7,
      },
    }],
    'in-page trigger on multi-word selection reports pointInSelection, full selection text, and selectionAnchor',
  );
  // Explicit trigger moved onto "order" on line 2 -> reports hovered word + selectionText with pointInSelection=false.
  pageSent.length = 0;
  triggerPage(30, 38, 130, 138, true, 8);
  assert.deepEqual(
    plain(pageSent),
    [{
      sx: 130,
      sy: 138,
      word: 'order',
      requested: true,
      meta: {
        hasSelection: true,
        selectionText: 'mendicant Christian',
        pointInSelection: false,
        selectionAnchor: { x: 133, y: 26 },
        seq: 8,
      },
    }],
    'in-page trigger moved onto unselected word reports that word alongside the selection',
  );
  // Explicit trigger with allowHover=false (outskirt blank outside window!) -> skips wordAtPoint, returns selection + selectionAnchor.
  pageSent.length = 0;
  triggerPage(900, 900, 1000, 1000, false, 10);
  assert.deepEqual(
    plain(pageSent),
    [{
      sx: 1000,
      sy: 1000,
      word: '',
      requested: true,
      meta: {
        hasSelection: true,
        selectionText: 'mendicant Christian',
        pointInSelection: false,
        selectionAnchor: { x: 133, y: 26 },
        seq: 10,
      },
    }],
    'in-page trigger from outskirt blank (allowHover=false) returns live selection and its viewport anchor',
  );
  // Explicit trigger on blank space with NO selection still replies so main can fall back or drop stale holds.
  pageSent.length = 0;
  mockSelText = '';
  mockSelRects = [];
  triggerPage(250, 100, 350, 200, true, 9);
  assert.deepEqual(
    plain(pageSent),
    [{ sx: 350, sy: 200, word: '', requested: true, meta: { hasSelection: false, selectionText: '', pointInSelection: false, seq: 9 } }],
    'in-page trigger on blank space without selection emits empty word and empty selection',
  );
  // Selection inside an <input> element is recognised by getActiveSelection / resolveTargetAtPoint.
  fakeDoc.activeElement = {
    tagName: 'INPUT',
    type: 'text',
    value: 'search friar now',
    selectionStart: 7,
    selectionEnd: 12,
    getBoundingClientRect: () => ({ left: 200, top: 200, right: 320, bottom: 224, width: 120, height: 24 }),
  };
  assert.deepEqual(
    plain(resolveTargetAtPoint(fakeDoc, 220, 210, true)),
    { text: 'friar', kind: 'selection' },
    'in-page trigger inside <input> looks up the highlighted input text',
  );
  fakeDoc.activeElement = null;

  // 7. Typing invalidation: replacing a selected word or editing a hovered word in place immediately
  //    clears the stale selection hold and reads the new word, while typing elsewhere with a parked
  //    cursor over an UNCHANGED word does NOT repeatedly pop up and steal focus!
  emitted.length = 0;
  let typingSeq = 0;
  let editedWord = 'original';
  const editHover = new HoverLookupService({
    dwellMs: 200,
    cooldownMs: 900,
    cursor: { point: () => ({ x: 100, y: 100 }) },
    getTypingSeq: () => typingSeq,
    getWordAtPoint: (x, y) => ({ text: editedWord, x, y, pointInSelection: false }),
    skipOcr: () => true,
  });
  editHover.start();
  // Select "original" (e.g. double-click), then type "changed" to overwrite it without clicking.
  editHover.holdForSelection({ x: 100, y: 100 }, { text: 'original' });
  assert.equal(editHover.isHeldBySelection(), true);
  typingSeq += 1;
  editedWord = 'changed';
  assert.equal(editHover.isHeldBySelection(), false, 'typing clears stale selection hold immediately');
  const probed = await editHover.probeAtPoint(100, 100);
  assert.equal(probed.word, 'changed', 'probeAtPoint immediately reads the edited word');
  assert.equal(probed.pointInSelection, false);
  // Move back onto a fresh spot so passive hover emits "changed" once.
  editHover.forgetLastEmit();
  typingSeq += 1;
  await editHover.tick();
  now += 250;
  await editHover.tick();
  assert.deepEqual(emitted, ['changed'], 'passive hover emits the edited word');
  // Typing elsewhere while the mouse stays parked on UNCHANGED "changed": must NOT re-emit!
  emitted.length = 0;
  typingSeq += 1;
  await editHover.tick();
  now += 500;
  await editHover.tick();
  assert.deepEqual(emitted, [], 'typing while mouse is parked on an unchanged word must not spam pop-ups');
  // Actually editing "changed" -> "updated" under the cursor DOES emit "updated" right away!
  typingSeq += 1;
  editedWord = 'updated';
  await editHover.tick();
  now += 250;
  await editHover.tick();
  assert.deepEqual(emitted, ['updated'], 'editing the word under the cursor emits the new word without moving mouse');
  editHover.stop();

  // 8. Explicit pointInSelection=false alongside hasSelection=true must NOT skip OCR or falsely match selection,
  //    and must preserve selectionAnchor so blank-space triggers pop up beside the selection!
  let triggerOcrSaw = 0;
  const ocrAwayHover = new HoverLookupService({
    dwellMs: 0,
    cooldownMs: 0,
    cursor: { point: () => ({ x: 400, y: 200 }) },
    getWordAtPoint: (x, y) => ({
      text: '',
      x,
      y,
      hasSelection: true,
      pointInSelection: false,
      selectionText: 'elsewhere',
      selectionAnchor: { x: 120, y: 340 },
    }),
    skipTriggerOcr: () => {
      triggerOcrSaw += 1;
      return true;
    },
  });
  ocrAwayHover.start();
  const resAway = await ocrAwayHover.probeAtPoint(400, 200);
  assert.equal(resAway.pointInSelection, false, 'explicit pointInSelection=false must stay false even when hasSelection=true and text is empty');
  assert.equal(resAway.liveSelection, true);
  assert.equal(resAway.selectionText, 'elsewhere');
  assert.deepEqual(plain(resAway.selectionAnchor), { x: 120, y: 340, space: 'dip' });
  assert.equal(triggerOcrSaw, 1, 'probeAtPoint still checks OCR when pointInSelection is explicitly false');
  ocrAwayHover.stop();

  finished = true;
  console.log('Hover selection passed: spatial external + in-page rules and typing invalidation verified.');
})().catch((error) => { console.error(error); process.exit(1); });
