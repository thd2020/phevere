/*
 * Run: node scripts/test-hover-strip.js
 * Hover A, move away, hover B: the strip opens at B's word. Drives the real hover service,
 * the real placement code and the real strip handlers from src/index.ts against fake
 * windows and a fake two-monitor screen (100% and 150%), so no window ever opens.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const transpile = (code) =>
  ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;

let now = 10_000;
const clock = { now: () => now };

// Two displays side by side: 1920x1080 at 100%, then 1920x1080 physical at 150% (1280x720 DIP).
const displays = [
  { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
  { id: 2, scaleFactor: 1.5, bounds: { x: 1920, y: 0, width: 1280, height: 720 }, workArea: { x: 1920, y: 0, width: 1280, height: 690 } },
];
const inside = (b, p) => p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
let cursor = { x: 0, y: 0 };
const screen = {
  getAllDisplays: () => displays,
  getPrimaryDisplay: () => displays[0],
  getCursorScreenPoint: () => ({ ...cursor }),
  getDisplayNearestPoint: (p) => displays.find((d) => inside(d.bounds, p)) || (p.x >= 1920 ? displays[1] : displays[0]),
  getDisplayMatching: (r) => screen.getDisplayNearestPoint({ x: r.x + r.width / 2, y: r.y + r.height / 2 }),
  screenToDipPoint: (p) => (p.x >= 1920 ? { x: 1920 + (p.x - 1920) / 1.5, y: p.y / 1.5 } : { x: p.x, y: p.y }),
  dipToScreenPoint: (p) => (p.x >= 1920 ? { x: 1920 + (p.x - 1920) * 1.5, y: p.y * 1.5 } : { x: p.x, y: p.y }),
};

function loadModule(file, stubs, platform) {
  const mod = { exports: {} };
  vm.runInNewContext(transpile(fs.readFileSync(path.join(root, file), 'utf8')), {
    module: mod,
    exports: mod.exports,
    require: (name) => stubs[name] || require(name),
    process: { platform },
    Date: clock,
    setInterval: () => 0,
    clearInterval: () => {},
    console,
    Math,
    Number,
  });
  return mod.exports;
}

const placement = loadModule('src/services/popup-placement.ts', { electron: { screen } }, 'win32');

// Hub shared by the hover service and the main-process handler under test.
const handlers = [];
const hub = { onContext: (h) => handlers.push(h), emit: (event) => handlers.forEach((h) => h(event)) };

// Words on screen: the hover service reads whichever word box holds the pointer.
const words = [
  { text: 'alpha', x: 180, y: 290, width: 60, height: 20 },
  { text: 'beta', x: 2480, y: 390, width: 50, height: 20 },
  { text: 'gamma', x: 900, y: 700, width: 70, height: 20 },
  { text: 'the', x: 400, y: 100, width: 30, height: 20 },
  { text: 'the', x: 400, y: 600, width: 30, height: 20 },
];
let wordDelay = null;
const hoverModule = loadModule('src/services/hover-lookup.ts', {
  electron: { screen, BrowserWindow: {} },
  '../logger': { wrapConsole: () => ({ log() {}, warn() {} }) },
  './text-normalize': {
    isLookupWorthy: (t) => !!String(t || '').trim(),
    normalizeQuery: (t) => ({ kind: 'word', trimmed: String(t).trim() }),
  },
  './context-capture': { contextCaptureHub: hub },
  './screen-capture': { captureAroundPoint: async () => null },
  './ocr-engine': { ocrEngine: {}, lineNearPoint: () => null, textNearPoint: () => '' },
}, 'linux');

let mouseDown = false;
let liveSelectionAtPoint = null;
let liveSelectionPending = false;
const hover = new hoverModule.HoverLookupService({
  dwellMs: 450,
  cooldownMs: 900,
  cursor: { point: () => ({ ...cursor }) },
  isMouseDown: () => mouseDown,
  isBlocked: () => mouseDown,
  getWordAtPoint: (x, y) => {
    if (liveSelectionAtPoint && inside(liveSelectionAtPoint, { x, y })) {
      return { text: '', x, y, hasSelection: true, pointInSelection: true, selectionText: liveSelectionAtPoint.text };
    }
    if (liveSelectionPending) {
      return { text: '', x, y, hasSelection: true, selectionPending: true };
    }
    const hit = words.find((w) => inside(w, { x, y }));
    const answer = hit ? { text: hit.text, x, y } : { text: '', x, y };
    if (!wordDelay) return answer;
    return new Promise((resolve) => { wordDelay = () => resolve(answer); });
  },
  onSelectionHit: (x, y, selectionText, selectionPending) => {
    const text = typeof selectionText === 'string' ? selectionText.trim() : '';
    if (text) {
      hub.emit({ text, x, y, timestamp: clock.now(), origin: 'selection', coordSpace: 'dip', confidence: 0.95, requested: true });
      return;
    }
    if (selectionPending) return;
    const ev = context.lastTrueSelection;
    if (ev && hover.isHeldBySelection()) context.openStoredSelectionForTrigger(ev);
  },
  onEmptyForced: () => {
    const ev = context.lastTrueSelection;
    if (ev && hover.isHeldBySelection()) {
      context.openStoredSelectionForTrigger(ev);
    }
  },
  onSelectionHoldCleared: () => {
    context.lastTrueSelection = null;
    context.lastTrueSelectionWinId = null;
  },
});

// Fake BrowserWindow: records bounds, and rescales the first move onto a display with
// another scale factor the way Windows' WM_DPICHANGED does.
let created = 0;
class FakeWindow {
  constructor(options) {
    created += 1;
    this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
    this.listeners = {};
    this.destroyed = false;
    this.visible = false;
    this.loading = true;
    this.text = '';
    this.webContents = {
      on: (name, fn) => this.on(name, fn),
      isLoadingMainFrame: () => this.loading,
      getZoomFactor: () => 1,
      send: (channel, payload) => {
        if (channel === 'popup-text') {
          this.text = payload;
          return;
        }
        if (channel === 'hover-word-request') {
          const hit = words.find((w) => inside(w, { x: payload.screenX, y: payload.screenY }));
          const decision = context.resolveDynamicTrigger({
            cursor: { x: payload.screenX, y: payload.screenY },
            word: hit ? hit.text : '',
            selectionText: '',
            pointInSelection: false,
            selectionOrigin: 'manual',
            fallbackSelection: context.lastTrueSelection && hover.isHeldBySelection() ? context.lastTrueSelection : null,
          });
          context.openLookupFromTrigger(decision);
        }
      },
    };
    FakeWindow.all.push(this);
  }
  on(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); return this; }
  once(name, fn) { return this.on(name, fn); }
  emit(name) { (this.listeners[name] || []).splice(0).forEach((fn) => fn()); }
  loadURL() { return Promise.resolve(); }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  show() { this.visible = true; }
  focus() {}
  getSize() { return [this.bounds.width, this.bounds.height]; }
  getBounds() { return { ...this.bounds }; }
  getContentBounds() { return { ...this.bounds }; }
  setBounds(rect) {
    const from = screen.getDisplayMatching(this.bounds).scaleFactor;
    const to = screen.getDisplayMatching(rect).scaleFactor;
    const k = to / from;
    this.bounds = k === 1 ? { ...rect } : { ...rect, width: Math.round(rect.width * k), height: Math.round(rect.height * k) };
  }
  /** Finish loading the page, firing the handlers createPopupWindow registered. */
  finishLoad() {
    this.loading = false;
    this.emit('ready-to-show');
    this.emit('did-finish-load');
  }
  /** close() runs 'close' at once and 'closed' later, like a real window. */
  close() { this.emit('close'); }
  closed() { this.destroyed = true; this.visible = false; this.emit('closed'); }
}
FakeWindow.all = [];
FakeWindow.getFocusedWindow = () => null;
FakeWindow.getAllWindows = () => FakeWindow.all.filter((w) => !w.isDestroyed());

let chordHeld = false;
const context = vm.createContext({
  BrowserWindow: FakeWindow,
  Date: clock,
  WeakMap,
  WeakSet,
  Math,
  monitorSettings: { mode: 'shortcut', triggerShortcut: 'Alt+C' },
  TRIGGER_AFTER_SELECTION_MAX_MS: 60000,
  lastSelectionEvent: null,
  lastTrueSelection: null,
  lastTrueSelectionWinId: null,
  lastTrueSelectionTypingSeq: 0,
  triggerLookupSeq: 0,
  pendingExternalBlank: null,
  lastTriggerHandledAt: 0,
  lastSelectedText: '',
  isLookupWorthy: (t) => !!String(t || '').trim(),
  readNativeTypingSeq: () => 0,
  lastPopupAt: 0,
  lastPopupText: '',
  popupWindows: [],
  popupFocusOrder: [],
  inFlightPopup: null,
  contextHubWired: false,
  contextCaptureHub: hub,
  hoverLookup: hover,
  mainWindow: null,
  ocrOverlayWindows: new Map(),
  hasOpenOcrOverlay: () => false,
  isOcrOverlayWindow: () => false,
  settingsWindow: null,
  externalWindows: [],
  // A focused Phevere window under the pointer, when a case sets one.
  phevereWindowFocused: () => !!FakeWindow.getFocusedWindow(),
  screen: { getCursorScreenPoint: () => cursor },
  placePopupNearPoint: placement.placePopupNearPoint,
  placePanelNearPoint: placement.placePanelNearPoint,
  eventCoordSpace: placement.eventCoordSpace,
  physicalToDip: placement.physicalToDip,
  setWindowBounds: placement.setWindowBounds,
  isAcceleratorPhysicallyHeld: () => chordHeld,
  rememberLookupSource: (ev) => remembered.push(ev.text),
  withWin11Chrome: (options) => options,
  withPopupDevFlag: (url) => url,
  MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: undefined,
  uiLanguageArguments: () => [],
  POPUP_WINDOW_WEBPACK_ENTRY: 'about:blank',
  interceptPopupHistoryKeys: () => {},
  trackPopupFocus: () => {},
  closePopupForOutsideClick: (win) => win.close(),
  sendPopupText: (win, text) => win.webContents.send('popup-text', text),
  log: { debug() {}, info() {}, warn() {}, error() {} },
  setTimeout,
});

const source = fs.readFileSync(path.join(root, 'src/index.ts'), 'utf8');
const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
function declaration(name) {
  const statement = ast.statements.find((node) =>
    ts.isFunctionDeclaration(node) && node.name?.text === name ||
    ts.isVariableStatement(node) && node.declarationList.declarations.some((entry) => entry.name.getText(ast) === name));
  assert.ok(statement, `Missing production code ${name}`);
  return statement.getText(ast);
}
vm.runInContext(transpile([
  'frontPopup', 'stripTargets', 'closingPopups', 'pinnedPopups', 'panelAnchors', 'PANEL_OPEN_WIDTH', 'PANEL_OPEN_HEIGHT', 'placePanelWindow', 'panelMovedByHand', 'focusWentToNewerPopup', 'applyPanelTarget', 'setLastSelectionEvent', 'hoverYieldsToSelection',
  'resolveDynamicTrigger', 'activeTriggerFallback', 'openLookupFromTrigger', 'openStoredSelectionForTrigger', 'isCursorOverCollapsedStrip', 'findPhevereTextWindowAt', 'findFocusedPhevereTextWindow',
  'onTriggerShortcutAfterSelection', 'askPageForHoverWord', 'askPageAt', 'askOwnWindowAt', 'createPopupWindow', 'wireContextCaptureHubOnce',
].map(declaration).join('\n') + '\nglobalThis.createPopupWindow = createPopupWindow;\nglobalThis.openStoredSelectionForTrigger = openStoredSelectionForTrigger;\nglobalThis.resolveDynamicTrigger = resolveDynamicTrigger;\nglobalThis.openLookupFromTrigger = openLookupFromTrigger;\nglobalThis.findPhevereTextWindowAt = findPhevereTextWindowAt;'), context);
context.wireContextCaptureHubOnce();
hover.start();

const remembered = [];
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
const center = (w) => ({ x: w.x + Math.round(w.width / 2), y: w.y + Math.round(w.height / 2) });
const strips = () => context.popupWindows.filter((w) => !w.isDestroyed());
/** Dwell on a word: move there, wait out the dwell, tick. */
async function dwellOn(word, extraMs = 0) {
  // Arrive from elsewhere, as a hand does; a pointer that never moved has used its dwell.
  cursor = { x: 5, y: 1000 };
  await hover.tick();
  cursor = center(word);
  await hover.tick();
  now += 450 + extraMs;
  await hover.tick();
  await flush();
}
/** Where placePopupNearPoint puts a 345x36 strip for a DIP point. */
const expected = (p) => placement.placePopupNearPoint(p.x, p.y, 345, 36, { space: 'dip' });
function assertStripAt(win, word, message) {
  const want = expected(center(word));
  const got = win.getBounds();
  assert.deepEqual({ x: got.x, y: got.y, width: got.width, height: got.height },
    { x: want.x, y: want.y, width: 345, height: 36 }, message);
  assert.equal(win.text, word.text, `${message}: strip shows ${word.text}`);
}

(async () => {
  const [alpha, beta, gamma, the1, the2] = words;

  // Shortcut mode, the reporter's setting. Hover alpha, press the trigger: strip at alpha.
  await dwellOn(alpha);
  assert.equal(context.lastSelectionEvent?.text, 'alpha', 'hovering stores the word');
  assert.equal(strips().length, 0, 'shortcut mode opens nothing without the trigger');
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(strips().length, 1);
  const strip = strips()[0];
  strip.finishLoad();
  assertStripAt(strip, alpha, 'trigger over alpha opens at alpha');
  // A save from this strip names the window the word was met in (Sources).
  assert.deepEqual(remembered, ['alpha'], 'the trigger notes where the word came from');

  // Move to beta on the 150% monitor and press the trigger before any dwell finished.
  // Before the fix this reopened alpha at alpha: the strip looked stuck.
  now += 200;
  cursor = center(beta);
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(strips().length, 1, 'the strip is reused, not duplicated');
  assertStripAt(strip, beta, 'trigger over beta moves the strip to beta');

  // A strip still loading keeps its own target; a hover stored meanwhile does not move it.
  strip.close();
  strip.closed();
  now += 2000;
  cursor = center(gamma);
  context.onTriggerShortcutAfterSelection();
  await flush();
  const loading = strips()[0];
  assert.ok(loading && loading !== strip, 'a new strip opens once the old one closed');
  await dwellOn(alpha, 1000);
  assert.equal(context.lastSelectionEvent?.text, 'alpha');
  loading.finishLoad();
  assertStripAt(loading, gamma, 'a hover stored while the strip loaded must not drag it away');
  loading.close();
  loading.closed();

  // A trigger over empty space opens nothing and leaves nothing waiting for a later hover.
  now += 2000;
  cursor = { x: 1500, y: 900 };
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(strips().length, 0, 'nothing under the pointer, nothing opens');
  await dwellOn(gamma, 500);
  assert.equal(strips().length, 0, 'a later hover must not be taken for the trigger');

  // Over the focused Phevere window the native probe stands aside, so the trigger asks that page
  // for the word under the pointer, in the page's own coordinates; the page's answer opens the strip.
  const asked = [];
  const page = {
    isDestroyed: () => false,
    getContentBounds: () => ({ x: 100, y: 50, width: 800, height: 600 }),
    webContents: { getZoomFactor: () => 1.25, send: (channel, payload) => asked.push([channel, payload]) },
  };
  FakeWindow.getFocusedWindow = () => page;
  now += 2000;
  cursor = center(alpha);
  context.onTriggerShortcutAfterSelection();
  await flush();
  const at = center(alpha);
  const req0 = JSON.parse(JSON.stringify(asked));
  assert.equal(req0.length, 1, 'the trigger over a Phevere page asks that page once');
  assert.equal(req0[0][0], 'hover-word-request');
  assert.equal(req0[0][1].x, (at.x - 100) / 1.25);
  assert.equal(req0[0][1].y, (at.y - 50) / 1.25);
  assert.equal(req0[0][1].screenX, at.x);
  assert.equal(req0[0][1].screenY, at.y);
  assert.equal(typeof req0[0][1].seq, 'number');
  assert.equal(strips().length, 0, 'nothing opens before the page answers');
  hub.emit({ text: 'alpha', x: at.x, y: at.y, timestamp: now, origin: 'hover', coordSpace: 'dip', confidence: 0.95, requested: true });
  await flush();
  const asked1 = strips()[0];
  assert.ok(asked1, "the page's answer opens the strip");
  asked1.finishLoad();
  assertStripAt(asked1, alpha, "the page's answer opens at the word");
  asked1.close();
  asked1.closed();
  FakeWindow.getFocusedWindow = () => null;

  // "On" mode: hover alone opens the strip.
  context.monitorSettings.mode = 'on';
  now += 5000;
  await dwellOn(alpha);
  const onStrip = strips()[0];
  onStrip.finishLoad();
  assertStripAt(onStrip, alpha, 'hover alpha opens at alpha');

  // Move to gamma well inside the cooldown. The dwell must wait, not be spent.
  now += 10;
  cursor = center(gamma);
  await hover.tick();
  now += 460;
  await hover.tick();
  await flush();
  assert.equal(onStrip.text, 'alpha', 'nothing yet: the dwell ended inside the cooldown');
  now += 500;
  await hover.tick();
  await flush();
  assertStripAt(onStrip, gamma, 'after the cooldown the dwell on gamma moves the strip');

  // A word read after the pointer left is dropped instead of opening where it was.
  now += 2000;
  cursor = center(beta);
  await hover.tick();
  now += 450;
  wordDelay = () => {};
  const slow = hover.tick();
  assert.equal(typeof wordDelay, 'function', 'the dwell on beta started a probe');
  cursor = center(alpha);
  const release = wordDelay;
  wordDelay = null;
  release();
  await slow;
  await flush();
  assert.equal(onStrip.text, 'gamma', 'beta, read after the pointer left it, must not move the strip');
  await hover.tick();
  now += 450;
  await hover.tick();
  await flush();
  assertStripAt(onStrip, alpha, 'the dwell where the pointer is now opens alpha');

  // The same word in another place is a new lookup.
  now += 2000;
  await dwellOn(the1);
  assertStripAt(onStrip, the1, 'first "the"');
  now += 1000;
  await dwellOn(the2);
  assertStripAt(onStrip, the2, 'the same word lower on the page moves the strip there');

  // A strip that started closing is not handed the next word.
  onStrip.close();
  now += 2000;
  await dwellOn(gamma);
  const fresh = strips().find((w) => w !== onStrip);
  assert.ok(fresh, 'a closing strip must not swallow the next word');
  onStrip.closed();
  fresh.finishLoad();
  assertStripAt(fresh, gamma, 'the new strip opens at gamma');

  // A click that dismisses the strip leaves the pointer on gamma; the strip stays shut.
  fresh.close();
  fresh.closed();
  now += 100;
  mouseDown = true;
  await hover.tick();
  mouseDown = false;
  now += 1000;
  await hover.tick();
  now += 1000;
  await hover.tick();
  await flush();
  assert.equal(strips().length, 0, 'the word a click just dismissed must not reopen under the pointer');
  // Leaving the word and coming back opens it again, well inside the old 2.7 s quiet time.
  cursor = { x: 5, y: 1000 };
  await hover.tick();
  cursor = center(gamma);
  await hover.tick();
  now += 460;
  await hover.tick();
  await flush();
  assert.equal(strips().length, 1, 'gamma opens again after the pointer left and came back');
  assert.equal(created, 6);
  const again = strips()[0];
  again.finishLoad();
  again.close();
  again.closed();

  // createPopupWindow's 1 s duplicate skip only applies while a strip is open.
  now += 100;
  context.createPopupWindow(center(gamma).x, center(gamma).y, 'dip');
  assert.equal(created, 7, 'the same word reopens once its strip has closed');
  strips()[0].close();
  strips()[0].closed();

  // Back to shortcut mode for the remaining trigger cases.
  context.monitorSettings.mode = 'shortcut';

  // A trigger pressed while the button is down is dropped, not replayed after the drag.
  now += 3000;
  cursor = center(beta);
  mouseDown = true;
  context.onTriggerShortcutAfterSelection();
  await flush();
  cursor = center(alpha);
  mouseDown = false;
  await hover.tick();
  await flush();
  assert.equal(strips().length, 0, 'a trigger during a drag must not fire later somewhere else');

  // Select a word, click elsewhere (which releases the selection's hold), then press the
  // trigger over beta: beta opens at beta, not the old selection.
  now += 1000;
  context.lastSelectionEvent = null;
  context.setLastSelectionEvent({ text: 'selected', x: 300, y: 600, timestamp: now, origin: 'selection', coordSpace: 'dip' });
  assert.equal(hover.isHeldBySelection(), true);
  mouseDown = true;
  await hover.tick();
  mouseDown = false;
  assert.equal(hover.isHeldBySelection(), false, 'the click released the hold');
  cursor = center(beta);
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(strips().length, 1);
  const afterSelection = strips()[0];
  afterSelection.finishLoad();
  assertStripAt(afterSelection, beta, 'a selection the user clicked away from does not beat the word under the pointer');
  afterSelection.close();
  afterSelection.closed();

  // Without a click, select-then-trigger on the selection opens the selection where it is.
  now += 1000;
  cursor = { x: 300, y: 600 };
  context.setLastSelectionEvent({ text: 'selected', x: 300, y: 600, timestamp: now, origin: 'selection', coordSpace: 'dip' });
  context.onTriggerShortcutAfterSelection();
  await flush();
  const selected = strips()[0];
  selected.finishLoad();
  assert.equal(selected.text, 'selected', 'select, then trigger on selection, looks up the selection');
  selected.close();
  selected.closed();
  mouseDown = true;
  await hover.tick();
  mouseDown = false;
  cursor = center(beta);

  // Resting on a hover word for more than a minute: the trigger still reads it.
  now += 61_000;
  context.lastSelectionEvent = { text: 'beta', x: center(beta).x, y: center(beta).y, timestamp: now - 61_000, origin: 'hover', coordSpace: 'dip' };
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(strips().length, 1, 'an old hover word still under the pointer opens');
  strips()[0].finishLoad();
  assertStripAt(strips()[0], beta, 'an old hover word still under the pointer opens at it');

  // Physical UIA selection on the 150% monitor still lands on that monitor.
  const sel = placement.placePopupNearPoint(1920 + 900, 600, 315, 36, { space: 'physical' });
  assert.equal(sel.displayId, 2, 'physical point on the 150% monitor maps to it');
  assert.equal(sel.y, 400 + 14, 'physical y is divided by that monitor\'s scale, not the primary\'s');

  strips().forEach((w) => { w.close(); w.closed(); });

  // Settings -> Capture -> Open lookups as -> Full pop-up. Each case: the pop-up opens full,
  // shows the word, does not cover it, and stays on the word's monitor.
  context.monitorSettings.mode = 'on';
  context.monitorSettings.lookupOpens = 'panel';
  const covers = (b, w) => b.x < w.x + w.width && b.x + b.width > w.x && b.y < w.y + w.height && b.y + b.height > w.y;
  const onScreen = (b) => displays.some((d) => b.x >= d.workArea.x && b.y >= d.workArea.y
    && b.x + b.width <= d.workArea.x + d.workArea.width && b.y + b.height <= d.workArea.y + d.workArea.height);
  function assertPanelBeside(win, word, message) {
    const b = win.getBounds();
    assert.equal(b.width, 460, `${message}: full width, not a strip`);
    assert.ok(b.height >= 200, `${message}: full height, not a strip (${b.height})`);
    assert.ok(!covers(b, word), `${message}: covers ${word.text} ${JSON.stringify(b)}`);
    assert.ok(onScreen(b), `${message}: off screen ${JSON.stringify(b)}`);
    assert.equal(screen.getDisplayMatching(b).id, screen.getDisplayNearestPoint(center(word)).id, `${message}: another monitor`);
    assert.equal(win.text, word.text, `${message}: shows ${word.text}`);
  }
  const panels = () => context.popupWindows.filter((w) => !w.isDestroyed());
  const before = created;
  now += 3000;
  await dwellOn(alpha);
  assert.equal(panels().length, 1, 'hover opens one pop-up');
  const panel = panels()[0];
  panel.finishLoad();
  assertPanelBeside(panel, alpha, 'alpha, with room below');
  assert.equal(panel.getBounds().y, center(alpha).y + 14, 'below the word when it fits');
  // gamma is low on the 100% monitor: the pop-up goes above it.
  now += 3000;
  await dwellOn(gamma);
  assert.equal(created, before + 1, 'the next word reuses the open pop-up');
  assertPanelBeside(panel, gamma, 'gamma, near the bottom');
  assert.ok(panel.getBounds().y + panel.getBounds().height <= gamma.y, 'above gamma');
  // beta on the 150% monitor has room for neither 500 px below nor above: the pop-up takes
  // the larger room and is made shorter, still on that monitor and clear of the word.
  now += 3000;
  await dwellOn(beta);
  assert.equal(created, before + 1);
  assertPanelBeside(panel, beta, 'beta, on the 150% monitor');
  // The page grows the pop-up to its entry: it stays clear of the word.
  context.applyPanelTarget(panel, center(alpha).x, center(alpha).y, 'dip', 'alpha', false);
  const grown = placement.placePanelNearPoint(center(alpha).x, center(alpha).y, 460, 620, { space: 'dip' });
  assert.ok(!covers({ ...grown, width: 460 }, alpha) && grown.height === 620, 'a taller entry still sits below alpha');
  // A pop-up dragged aside by hand stays there; the next word only changes what it shows.
  panel.emit('will-move');
  const dragged = panel.getBounds();
  now += 3000;
  await dwellOn(the1);
  assert.deepEqual(panel.getBounds(), dragged, 'a moved pop-up stays where the user put it');
  assert.equal(panel.text, 'the');
  panel.close();
  panel.closed();
  // A physical selection point on the 150% monitor (Windows UI Automation) opens there.
  now += 3000;
  context.setLastSelectionEvent({ text: 'selected', x: 1920 + 900, y: 300, timestamp: now, origin: 'selection', coordSpace: 'physical' });
  context.createPopupWindow(1920 + 900, 300, 'physical');
  const picked = panels()[0];
  picked.finishLoad();
  const pb = picked.getBounds();
  assert.equal(screen.getDisplayMatching(pb).id, 2, 'a selection on the 150% monitor opens there');
  assert.ok(onScreen(pb) && pb.y >= 200 + 14, 'below the selection point (y 200 in DIP)');
  picked.close();
  picked.closed();
  // A click releases the hold the selection above put on hover.
  mouseDown = true;
  await hover.tick();
  mouseDown = false;
  // Linux reports no will-move: a pop-up dragged there is recognised by its position.
  now += 3000;
  await dwellOn(alpha);
  const linuxPanel = panels()[0];
  linuxPanel.finishLoad();
  assertPanelBeside(linuxPanel, alpha, 'alpha again');
  linuxPanel.setBounds({ ...linuxPanel.getBounds(), x: 1300, y: 80 });
  const draggedOnLinux = linuxPanel.getBounds();
  now += 3000;
  await dwellOn(gamma);
  assert.deepEqual(linuxPanel.getBounds(), draggedOnLinux, 'a pop-up dragged without will-move stays where it was put');
  assert.equal(linuxPanel.text, 'gamma');
  linuxPanel.close();
  linuxPanel.closed();
  // The entry sets the height: a pop-up opened above a word stays above it when a short
  // entry loads, instead of jumping below the word.
  now += 3000;
  await dwellOn(gamma);
  const sticky = panels()[0];
  sticky.finishLoad();
  assert.ok(sticky.getBounds().y + sticky.getBounds().height <= gamma.y, 'opens above gamma');
  vm.runInContext('placePanelWindow', context)(sticky, vm.runInContext('panelAnchors', context).get(sticky), 460, 250, true);
  const sb = sticky.getBounds();
  assert.equal(sb.height, 250);
  assert.ok(sb.y + sb.height <= gamma.y, `a short entry keeps the pop-up above gamma ${JSON.stringify(sb)}`);
  // Hover works on the pop-up's own text as anywhere else: the word shows in the pop-up, which
  // stays where it is because the word lies inside it. In Shortcut mode the trigger opens it.
  const inner = { text: 'inner', x: sb.x + 40, y: sb.y + 60, width: 40, height: 20 };
  words.push(inner);
  now += 3000;
  await dwellOn(inner);
  assert.equal(sticky.text, 'inner', 'hovering a word inside the pop-up looks it up');
  assert.deepEqual(sticky.getBounds(), sb, 'and the pop-up does not move');
  const second = { text: 'second', x: sb.x + 120, y: sb.y + 100, width: 50, height: 20 };
  words.push(second);
  now += 3000;
  context.monitorSettings.mode = 'shortcut';
  await dwellOn(second);
  assert.equal(sticky.text, 'inner', 'in Shortcut mode a hover waits for the trigger');
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(sticky.text, 'second', 'the trigger over a word in the pop-up looks it up there');
  assert.deepEqual(sticky.getBounds(), sb);
  words.pop();
  words.pop();
  sticky.close();
  sticky.closed();
  context.monitorSettings.lookupOpens = 'strip';

  // Hovers over an expanded pop-up's text share one strip; before, each opened a new strip window.
  context.monitorSettings.mode = 'on';
  for (const w of strips()) { w.close(); w.closed(); }
  now += 3000;
  await dwellOn(alpha);
  const reading = strips()[0];
  reading.finishLoad();
  reading.setBounds({ ...reading.getBounds(), width: 460, height: 500 });
  const inA = { text: 'onefold', x: reading.getBounds().x + 40, y: reading.getBounds().y + 80, width: 60, height: 20 };
  const inB = { text: 'twofold', x: reading.getBounds().x + 40, y: reading.getBounds().y + 140, width: 60, height: 20 };
  words.push(inA, inB);
  const createdBefore = created;
  now += 3000;
  await dwellOn(inA);
  const hoverStrip = strips().find((w) => w !== reading);
  assert.ok(hoverStrip, 'a hover over the expanded pop-up opens a strip');
  hoverStrip.finishLoad();
  now += 3000;
  await dwellOn(inB);
  assert.equal(created, createdBefore + 1, 'the next hover there reuses that strip');
  assert.equal(hoverStrip.text, 'twofold');
  // A click back on the pop-up it came from closes the strip; the pop-up stays.
  const clickedAway = [];
  context.closePopupForOutsideClick = (w) => { clickedAway.push(w); w.close(); };
  FakeWindow.getFocusedWindow = () => reading;
  hoverStrip.emit('blur');
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(clickedAway.map((w) => w.text), ['twofold'], 'focus back on the older pop-up closes the strip');
  // The pop-up losing focus to the newer strip stays open.
  FakeWindow.getFocusedWindow = () => hoverStrip;
  reading.emit('blur');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(clickedAway.length, 1, 'a pop-up stays open beneath a strip opened from it');
  FakeWindow.getFocusedWindow = () => null;
  words.pop();
  words.pop();

  // Close the expanded test pop-up so it doesn't cover the test words below.
  for (const w of strips()) { w.close(); w.closed(); }

  // Spatial rule in "on" mode: staying on the selected text stays quiet, while deliberately
  // moving onto another word triggers hover immediately (even without clicking to deselect).
  now += 2000;
  mouseDown = false;
  await hover.tick();
  const selectedWord = { text: 'selected', x: 280, y: 590, width: 60, height: 20 };
  words.push(selectedWord);
  cursor = { x: 300, y: 600 };
  context.contextCaptureHub.emit({ text: 'selected', x: 300, y: 600, timestamp: now, origin: 'selection', coordSpace: 'dip' });
  await flush();
  const selStrip = strips()[0];
  assert.ok(selStrip, 'selection opens a pop-up');
  selStrip.finishLoad();
  assert.equal(selStrip.text, 'selected');
  assert.equal(context.hoverYieldsToSelection({ x: 300, y: 600 }), true, 'selection holds hover at the selected spot');
  // Dwelling on the selection itself stays quiet.
  now += 2000;
  await hover.tick();
  await flush();
  assert.equal(selStrip.text, 'selected', 'dwelling on the selection does not overwrite it');
  // Moving away onto beta (without clicking!) counts as an intentional hover and opens beta.
  const betaWord = words.find((w) => w.text === 'beta') || words[0];
  assert.equal(context.hoverYieldsToSelection(center(betaWord)), false, 'hover is not held away from the selection');
  await dwellOn(betaWord);
  await flush();
  assert.equal(selStrip.text, betaWord.text, 'moving onto another word triggers hover without clicking to deselect');
  words.pop();

  // Spatial rule in shortcut mode:
  // 1) Trigger on the selection -> opens selection.
  // 2) Trigger on far end of a wide selection (live selection hit) -> opens selection.
  // 3) Trigger on blank space while unclicked selection exists -> falls back to selection.
  // 4) Trigger moved onto another word (WITHOUT clicking!) -> opens the hovered word.
  for (const w of strips()) { w.close(); w.closed(); }
  now += 2000;
  context.monitorSettings.mode = 'shortcut';
  context.contextCaptureHub.emit({ text: 'selected', x: 300, y: 600, timestamp: now, origin: 'selection', coordSpace: 'dip' });
  await flush();

  // (1) Pointer on selection.
  cursor = { x: 302, y: 600 };
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(strips().length, 1, 'shortcut on selection opens a strip');
  strips()[0].finishLoad();
  assert.equal(strips()[0]?.text, 'selected', 'shortcut on selection opens the selected text');
  for (const w of strips()) { w.close(); w.closed(); }

  // (2) Pointer on far right end of a wide live selection.
  now += 2000;
  liveSelectionAtPoint = { text: 'wide selected phrase', x: 300, y: 590, width: 400, height: 22 };
  cursor = { x: 680, y: 600 };
  context.onTriggerShortcutAfterSelection();
  await hover.tick();
  await flush();
  assert.equal(strips().length, 1, 'shortcut on far end of wide selection opens a strip');
  strips()[0].finishLoad();
  assert.equal(strips()[0]?.text, 'wide selected phrase', 'shortcut on far end of wide selection opens the full selection');
  liveSelectionAtPoint = null;
  for (const w of strips()) { w.close(); w.closed(); }

  // (3) Pointer on blank space with an unclicked active selection -> falls back to selection.
  now += 2000;
  context.contextCaptureHub.emit({ text: 'selected', x: 300, y: 600, timestamp: now, origin: 'selection', coordSpace: 'dip' });
  await flush();
  cursor = { x: 1500, y: 900 };
  context.onTriggerShortcutAfterSelection();
  await hover.tick();
  await flush();
  assert.equal(strips().length, 1, 'shortcut on blank space with active selection opens a strip');
  strips()[0].finishLoad();
  assert.equal(strips()[0]?.text, 'selected', 'shortcut on blank space falls back to active selection');
  for (const w of strips()) { w.close(); w.closed(); }

  // (4) Pointer moved onto beta (WITHOUT clicking!) -> opens beta!
  now += 2000;
  cursor = center(betaWord);
  context.onTriggerShortcutAfterSelection();
  await hover.tick();
  await flush();
  assert.equal(strips().length, 1, 'shortcut moved onto another word opens a strip');
  strips()[0].finishLoad();
  assert.equal(strips()[0]?.text, betaWord.text, 'shortcut moved onto another word opens the word under the pointer');
  for (const w of strips()) { w.close(); w.closed(); }

  // (5) Even after passive hover overwrote lastSelectionEvent with beta, activeExternalSelection
  // is still preserved: moving onto blank space and pressing Alt+C falls back to 'selected'.
  now += 2000;
  cursor = { x: 1500, y: 900 };
  context.onTriggerShortcutAfterSelection();
  await hover.tick();
  await flush();
  assert.equal(strips().length, 1, 'shortcut on blank space still falls back after hovering another word');
  strips()[0].finishLoad();
  assert.equal(strips()[0]?.text, 'selected', 'blank-space fallback still resolves activeExternalSelection');
  for (const w of strips()) { w.close(); w.closed(); }

  // (6) While a brand-new drag is still settling (selectionPending), Alt+C must not replay stale selection.
  now += 2000;
  liveSelectionPending = true;
  cursor = center(alpha);
  context.onTriggerShortcutAfterSelection();
  await hover.tick();
  await flush();
  assert.equal(strips().length, 0, 'pending drag must not replay stale previous selection');
  liveSelectionPending = false;

  // Clicking blank space clears the selection hold; shortcut on blank space now opens nothing.
  mouseDown = true;
  await hover.tick();
  mouseDown = false;
  now += 2000;
  cursor = { x: 1500, y: 900 };
  context.onTriggerShortcutAfterSelection();
  await hover.tick();
  await flush();
  assert.equal(strips().length, 0, 'shortcut on blank space after clicking away opens nothing');

  // Moving > 6 DIP across adjacent small words (even within 24 DIP) re-reads at the pointer.
  const leftSmall = { text: 'joble', x: 1000, y: 200, width: 16, height: 12 };
  const rightSmall = { text: 'tensei', x: 1018, y: 200, width: 22, height: 12 };
  words.push(leftSmall, rightSmall);
  now += 2000;
  mouseDown = false;
  context.lastSelectionEvent = {
    text: leftSmall.text,
    x: center(leftSmall).x,
    y: center(leftSmall).y,
    timestamp: now,
    origin: 'hover',
    coordSpace: 'dip',
  };
  cursor = center(rightSmall);
  context.onTriggerShortcutAfterSelection();
  await hover.tick();
  await flush();
  assert.equal(strips().length, 1, 'Alt+C opens a strip for the adjacent word');
  strips()[0].finishLoad();
  assert.equal(strips()[0].text, rightSmall.text, 'Alt+C moving > 6 DIP between nearby words reads the new word under pointer');
  for (const w of strips()) { w.close(); w.closed(); }
  words.pop();
  words.pop();

  // Moving away from an OCR event in shortcut mode reads under the pointer instead of replaying stale OCR text.
  now += 2000;
  context.lastSelectionEvent = {
    text: 'staleocr',
    x: 300,
    y: 600,
    timestamp: now,
    origin: 'ocr',
    coordSpace: 'dip',
  };
  cursor = center(betaWord);
  context.onTriggerShortcutAfterSelection();
  await hover.tick();
  await flush();
  assert.equal(strips().length, 1, 'Alt+C away from an ocr event opens a strip');
  strips()[0].finishLoad();
  assert.equal(strips()[0].text, betaWord.text, 'Alt+C away from an ocr event reads the word under pointer');
  for (const w of strips()) { w.close(); w.closed(); }

  // Regression 1b & 1c: white space trigger opens focused strip for selection; WITHOUT closing
  // that focused strip, moving to an actual word (beta) and pressing Alt+C MUST reuse the strip
  // for beta (never blocked by the focused strip, never stuck on selection!).
  now += 2000;
  context.contextCaptureHub.emit({ text: 'selected', x: 300, y: 600, timestamp: now, origin: 'selection', coordSpace: 'dip' });
  await flush();
  cursor = { x: 1500, y: 900 };
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(strips().length, 1, 'blank-space trigger opens selection strip');
  const openStrip = strips()[0];
  openStrip.finishLoad();
  assert.equal(openStrip.text, 'selected');
  FakeWindow.getFocusedWindow = () => openStrip;
  now += 200;
  cursor = center(betaWord);
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(strips().length, 1, 'focused strip is reused without closing it first');
  assert.equal(openStrip.text, betaWord.text, 'after blank-space trigger, moving onto beta opens beta instead of staying stuck on selection');
  FakeWindow.getFocusedWindow = () => null;
  for (const w of strips()) { w.close(); w.closed(); }

  // Regression 1a: holding Alt+C while a late selection debounce or passive hover arrives
  // must NEVER spawn a second pop-up alongside the trigger's pop-up.
  now += 2000;
  cursor = center(betaWord);
  chordHeld = true;
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(strips().length, 1);
  // Late debounced selection + passive hover arrive while Alt+C is still physically held:
  context.contextCaptureHub.emit({ text: 'late selection', x: 300, y: 600, timestamp: now + 50, origin: 'selection', coordSpace: 'dip' });
  context.contextCaptureHub.emit({ text: 'passive hover', x: 400, y: 400, timestamp: now + 60, origin: 'hover', coordSpace: 'dip' });
  await flush();
  chordHeld = false;
  assert.equal(strips().length, 1, 'late selection/hover while Alt+C is held must never spawn a second pop-up');
  strips()[0].finishLoad();
  assert.equal(strips()[0].text, betaWord.text, 'the loading strip keeps the triggered word');
  for (const w of strips()) { w.close(); w.closed(); }

  // Regression 1d + Z-order: focused normal window must NOT steal triggers outside its bounds OR
  // underneath an always-on-top pinned pop-up / OCR screenshot.
  const mainPage = {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocusable: () => true,
    isAlwaysOnTop: () => false,
    getBounds: () => ({ x: 50, y: 50, width: 500, height: 400 }),
    getContentBounds: () => ({ x: 50, y: 50, width: 500, height: 400 }),
    webContents: { getZoomFactor: () => 1, send: () => { throw new Error('must not ask focused window when cursor is outside'); } },
  };
  const pinnedTop = {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocusable: () => true,
    isAlwaysOnTop: () => true,
    getBounds: () => ({ x: 100, y: 100, width: 250, height: 220 }),
    getContentBounds: () => ({ x: 100, y: 100, width: 250, height: 220 }),
    webContents: { getZoomFactor: () => 1, send: () => {} },
  };
  FakeWindow.getFocusedWindow = () => mainPage;
  FakeWindow.all.push(pinnedTop);
  assert.equal(
    context.findPhevereTextWindowAt({ x: 900, y: 700 }, 'focused'),
    null,
    'cursor outside focused Phevere window must not route to that window',
  );
  assert.equal(
    context.findPhevereTextWindowAt({ x: 150, y: 150 }, 'alwaysOnTop'),
    pinnedTop,
    'always-on-top floating window beats focused normal mainWindow underneath',
  );
  FakeWindow.all.pop();
  FakeWindow.getFocusedWindow = () => null;

  // Regression: rejected live selection (>2000 chars / punctuation-only) must NOT replay an unrelated older selection.
  const rejected = context.resolveDynamicTrigger({
    cursor: { x: 400, y: 400 },
    word: '',
    hasLiveSelection: true,
    selectionText: '',
    pointInSelection: true,
    selectionOrigin: 'selection',
    fallbackSelection: { text: 'old stale', x: 100, y: 100, timestamp: now, origin: 'selection', coordSpace: 'dip' },
  });
  assert.equal(rejected.kind, 'none', 'rejected >2000-char live selection must not replay unrelated older selection');

  // Regression: blank-space trigger with live selectionAnchor pops up BESIDE THE SELECTION, not at blank-space cursor!
  const blankAnchored = context.resolveDynamicTrigger({
    cursor: { x: 1500, y: 900 },
    word: '',
    hasLiveSelection: true,
    selectionText: 'anchored phrase',
    selectionAnchor: { x: 260, y: 420, space: 'dip' },
    pointInSelection: false,
    selectionOrigin: 'selection',
    fallbackSelection: null,
  });
  assert.equal(blankAnchored.kind, 'selection');
  assert.equal(blankAnchored.x, 260, 'blank-space trigger anchors x beside the selection');
  assert.equal(blankAnchored.y, 420, 'blank-space trigger anchors y beside the selection');
  assert.equal(blankAnchored.anchorAtSelection, true);

  // Regression: outskirt blank (outside focused Phevere window!) while text is selected inside Phevere
  // asks the focused Phevere window with allowHover=false so its live DOM selection opens beside the selection!
  const outskirtAsked = [];
  const focusedMain = {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocusable: () => true,
    isAlwaysOnTop: () => false,
    getBounds: () => ({ x: 50, y: 50, width: 500, height: 400 }),
    getContentBounds: () => ({ x: 50, y: 50, width: 500, height: 400 }),
    webContents: {
      id: 42,
      getZoomFactor: () => 1,
      send: (channel, payload) => outskirtAsked.push([channel, payload]),
    },
  };
  FakeWindow.getFocusedWindow = () => focusedMain;
  now += 2000;
  cursor = { x: 1500, y: 900 }; // far outside focusedMain, over blank space!
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(outskirtAsked.length, 1, 'outskirt blank trigger asks the focused Phevere window for its live DOM selection');
  assert.equal(outskirtAsked[0][0], 'hover-word-request');
  assert.equal(outskirtAsked[0][1].allowHover, false, 'outskirt blank query only checks live selection (allowHover=false)');
  // Whereas moving to an actual word (beta) OUTSIDE focusedMain still looks up beta, NOT focusedMain's selection!
  outskirtAsked.length = 0;
  cursor = center(betaWord);
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(outskirtAsked.length, 0, 'actual word outside focusedMain is looked up directly without asking focusedMain');
  assert.equal(strips().length, 1);
  strips()[0].finishLoad();
  assert.equal(strips()[0].text, betaWord.text);
  FakeWindow.getFocusedWindow = () => null;
  for (const w of strips()) { w.close(); w.closed(); }

  // Regression: blank-space fallback must NOT drag heldPoint onto blank space.
  now += 2000;
  context.contextCaptureHub.emit({ text: 'selected', x: 300, y: 600, timestamp: now, origin: 'selection', coordSpace: 'dip' });
  await flush();
  cursor = { x: 1500, y: 900 };
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(hover.isPointHeldBySelection({ x: 1500, y: 900 }), false, 'blank-space fallback must not move heldPoint onto blank space');
  assert.equal(hover.isPointHeldBySelection({ x: 300, y: 600 }), true, 'original selection spot stays held');
  for (const w of strips()) { w.close(); w.closed(); }

  // Regression 2: editing a word in place right where the last hover happened -> Alt+C reads live, never stale!
  const editable = { text: 'before', x: 1100, y: 300, width: 50, height: 18 };
  words.push(editable);
  now += 2000;
  await dwellOn(editable);
  assert.equal(context.lastSelectionEvent?.text, 'before');
  editable.text = 'after';
  cursor = center(editable);
  context.onTriggerShortcutAfterSelection();
  await flush();
  assert.equal(strips().length, 1);
  strips()[0].finishLoad();
  assert.equal(strips()[0].text, 'after', 'Alt+C at exact same pixel after editing reads the new word, never cached original');
  words.pop();
  context.monitorSettings.mode = 'on';
  for (const w of strips()) { w.close(); w.closed(); }

  hover.stop();
  console.log('Hover strip passed: full pop-up beside the word, above it near the bottom, shorter on a short monitor, reused for the next word, kept where dragged (also with no will-move, as on Linux), physical selection on 150%, keeps its side as the entry sets its height, looks up hover over its own text without moving, one strip for hovers over an expanded pop-up, click back on the pop-up closes it; trigger reads the word under the pointer (a focused Phevere page reads its own), cooldown keeps the dwell, late reads dropped, same word elsewhere, closing strip skipped, load keeps its target, click-away stays shut, drag drops the trigger, clicked-away selection, mixed-DPI move.');
})().catch((error) => { console.error(error); process.exit(1); });
