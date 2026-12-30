/* Run: node scripts/test-mobile-regressions.js */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const esbuild = require('esbuild');

/** The interface strings and the Language setting's helpers app.ts calls: the real ones, in English. */
const i18n = (() => {
  const code = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '..', 'packages/core/src/i18n/index.ts')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
  }).outputFiles[0].text;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', code)(mod, mod.exports, require);
  return mod.exports;
})();

function load(file, imports, globals = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'apps/mobile/src', file), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, { module, exports: module.exports, require: (name) => {
    assert.ok(name in imports, `Missing mock ${name}`);
    return imports[name];
  // The Language setting reads the phone's languages at start-up.
  }, URL, URLSearchParams, console, navigator: { language: 'en', languages: ['en'], userAgent: '' }, ...globals }, { filename: file });
  return module.exports;
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

async function startupAndGestures(floatingStrip) {
  const calls = [];
  const lookups = [];
  const events = {};
  const classes = new Set();
  const root = { innerHTML: '', addEventListener: (name, handler) => { events[name] = handler; } };
  const document = {
    documentElement: { dataset: {}, classList: { toggle: (key, on) => on ? classes.add(key) : classes.delete(key) } },
    getElementById: (id) => id === 'app' ? root : null,
    querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {},
  };
  const window = {
    location: { search: '?mode=strip', href: 'https://example.test/?mode=strip', origin: 'https://example.test' },
    addEventListener: () => {}, setTimeout: () => 1, clearTimeout: () => {},
  };
  const globals = { window, document };
  const incoming = load('incoming-text.ts', {}, globals);
  const prefs = { floatingStrip, sources: {}, sourceLang: 'auto', targetLang: 'zh', wikiLang: 'en' };
  let releaseNotebook;
  const notebook = new Promise((resolve) => { releaseNotebook = resolve; });
  const core = {
    ...i18n,
    listVocab: () => notebook,
    listEmptyDefinitions: async () => [], listEmptyReadings: async () => [],
    listCorruptedVocab: async () => [], listCorruptedBookWords: async () => [],
    lookupSettled: () => false, isCorruptedVocabDefinition: () => false,
    getSyncedReviewGoal: async () => null, setSyncedReviewGoal: async () => {},
    mineStartedTodayFromHistory: () => 0,
    findByLemma: async () => null, saveLemma: (result) => result.word, morphemeOf: () => null, primeBookLevels: async () => undefined,
    // Pictures are not under test here either.
    prefetchSenseImages: () => {}, fetchSenseImages: async () => [], hideSenseImage: async () => {}, unhideSenseImage: async () => {},
    hydratePictures: () => {}, pictureSrc: () => '',
    dictionaryService: {
      getSupportedLanguages: () => [], getEnabledSources: () => [],
      lookup: (q, lang, sources, options) => new Promise((resolve) => lookups.push({ q, options, resolve })),
    },
    wikipediaService: { search: async () => [] },
    // Notebook views are not under test here; the shell only needs the calls to exist.
    disposeNotebookMaps: () => {},
    readNotebookView: (v) => ({ view: v === 'review' || !v ? 'list' : v, learn: v === 'review' }),
    readCardLayouts: () => ({}),
    withCardLayout: (all, list, layout) => ({ ...all, [list]: layout }),
    listWordbookSubs: async () => [], listUserBooks: async () => [], listBookProgress: async () => [],
    listCorruptedVocab: async () => [], listCorruptedBookWords: async () => [],
    lookupSettled: () => false, isCorruptedVocabDefinition: () => false,
    getSyncedReviewGoal: async () => null, setSyncedReviewGoal: async () => {},
    mineStartedTodayFromHistory: () => 0,
    buildWordsContext: () => ({ mine: [], progress: new Map(), subs: [], books: new Map(), index: new Map(), saved: new Map() }),
    // Settings → Learn: stored options and the microphone check.
    readLearnPrefs: () => ({ countdown: 0, speaking: true }), writeLearnPrefs: (p) => JSON.stringify(p),
    microphoneAvailable: async () => false, watchMicrophone: () => {}, wireNumberWheels: () => {},
    setAppIconSource: () => {},
  };
  // The notebook file shared with the other page: a write there reaches this page.
  const reloadListeners = [];
  const notebookStore = {
    flushNotebook: async () => {},
    onNotebookReloaded: (fn) => { reloadListeners.push(fn); return () => {}; },
  };
  const native = {
    hasNativeBridge: () => true, installNativeCallbacks: () => {}, applyInsets: () => {},
    nativeCall: async (method, params) => {
      calls.push({ method, params });
      if (method === 'getCapturePrefs') return { platform: 'android', floatingStrip };
      if (method === 'getPendingText') {
        assert.equal(typeof window.__pvIncoming, 'function', 'handler must exist before native handshake');
        return { text: 'first', origin: 'process-text', canPin: floatingStrip };
      }
      return {};
    },
  };
  const accountCalls = [];
  const account = new Proxy({}, { get: (_t, name) => (...args) => { accountCalls.push(String(name)); } });
  const app = load('app.ts', {
    './lexicon-scroll': load('lexicon-scroll.ts', {}),
    './platform/configure-core': {}, '@phevere/core': core, './incoming-text': incoming,
    // Scan only: the in-place text view and its page model (test-ocr-layout.js covers them).
    '@phevere/core/ocr-view': { OcrView: class {} }, '@phevere/core/ocr-layout': { pageLines: () => [] }, '@phevere/core/ocr-translate': { pageTarget: async () => 'en', translateUnits: async () => [] },
    './platform/audio': { recordedUrls: () => [], prefetchRecorded: () => {} }, './platform/native': native, './platform/notebook-io': {},
    './platform/offline': { listCatalogStatus: async () => [], markInstalledPacksOnCore: async () => {} },
    './platform/prefs': { loadPrefs: () => prefs, savePrefs: () => {}, applyPrefsToCore: () => {} },
    // The pop-up never starts the updater; test-mobile-update.js covers it.
    './platform/updates': { startPhoneUpdates: async () => { throw new Error('the pop-up must not check for updates'); } },
    './app-update': { updateStatusText: () => '' },
    './views': {
      esc: (s) => s, lookupBody: ({ result }) => JSON.stringify(result), appBarHtml: (_t, q) => q,
      popupBarHtml: (_b, _f, _w, canPin, pinned) => (canPin ? `[pin:${pinned ? 'on' : 'off'}]` : '[pin:none]'),
      lexiconSenses: (r) => (r && r.definitions) || [],
      // Settings state the shell creates at start-up; its shape does not matter here.
      emptyLibraryState: () => ({ openDetails: new Set(), packProgress: null, inspecting: null, inspectorEntering: false, packDetails: new Map() }),
      keyPresent: () => false,
    },
    './platform/account': account,
    './platform/app-icons': { appIconSource: () => () => '' },
    './platform/sqljs-vocab-db': notebookStore,
  }, globals);
  const boot = app.startApp();
  await tick();
  assert.equal(lookups[0].q, 'first', 'cold-start query must run even while notebook initialization is blocked');
  window.__pvIncoming('second', 'share');
  assert.equal(lookups[1].q, 'second');
  lookups[1].options.onUpdate({ word: 'second' });
  lookups[0].options.onUpdate({ word: 'stale' });
  lookups[0].resolve({ word: 'stale' });
  await tick();
  assert.ok(root.innerHTML.includes('second'));
  assert.ok(!root.innerHTML.includes('stale'), 'late results must not replace the latest shared word');
  // The swipe starts on the pop-up header; swipes on the content only scroll.
  events.touchstart({ touches: [{ clientX: 50, clientY: 250 }], target: { closest: () => ({}) } });
  events.touchend({ changedTouches: [{ clientX: 55, clientY: 100 }] });
  assert.equal(calls.filter((c) => c.method === 'expandStrip').length, floatingStrip ? 0 : 1);
  assert.ok(!root.innerHTML.includes('strip-actions'), 'extra button strip must be absent');
  assert.ok(root.innerHTML.includes(floatingStrip ? '[pin:off]' : '[pin:none]'), 'pin control appears only on the floating pop-up');
  const pinTarget = { dataset: { act: 'pin-strip' }, classList: { contains: () => false }, closest: () => null };
  events.click({ target: { closest: (sel) => (sel === '[data-act]' ? pinTarget : null) } });
  await tick();
  if (floatingStrip) {
    assert.ok(root.innerHTML.includes('[pin:on]'), 'tapping pin marks the floating pop-up pinned');
    assert.deepEqual(calls.filter((c) => c.method === 'setPopupPinned').map((c) => c.params.pinned), [true]);
    events.click({ target: { closest: (sel) => (sel === '[data-act]' ? pinTarget : null) } });
    await tick();
    assert.ok(root.innerHTML.includes('[pin:off]'), 'tapping pin again unpins the floating pop-up');
    assert.deepEqual(calls.filter((c) => c.method === 'setPopupPinned').map((c) => c.params.pinned), [true, false]);
  } else {
    assert.deepEqual(calls.filter((c) => c.method === 'setPopupPinned'), [], 'non-floating sheet never calls setPopupPinned');
  }
  window.__pvIncoming('third', 'process-text');
  assert.equal(lookups[2].q, 'third');
  releaseNotebook([]);
  await boot;
  // The app saved a word while the pop-up was open: the pop-up shows it, and leaves syncing to the app.
  assert.equal(reloadListeners.length, 1, 'the page listens for the other page’s writes');
  reloadListeners[0]();
  await tick();
  // The pop-up never starts the account or syncs; the full app does that.
  assert.deepEqual(accountCalls, [], 'the pop-up must not touch the Holarky account');
}

/**
 * One history for Back in the full app. A lookup opened from Recent or from a Words row is a
 * step; a tab tapped in the bottom bar is not, and Back from it goes to Recent, as with
 * Android's Navigation library. Only Recent lets the app close, and the native shell hears when
 * Back would leave.
 */
async function backHistory() {
  const backFlags = [];
  const lookups = [];
  const events = {};
  const root = { innerHTML: '', addEventListener: (name, handler) => { events[name] = handler; } };
  const document = {
    documentElement: { dataset: {}, classList: { toggle: () => {} } },
    getElementById: (id) => (id === 'app' ? root : null),
    querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {},
  };
  const window = {
    location: { search: '', href: 'https://example.test/', origin: 'https://example.test' },
    addEventListener: () => {}, setTimeout, clearTimeout, requestAnimationFrame: (f) => setTimeout(f, 0), scrollTo: () => {},
  };
  const globals = { window, document };
  const incoming = load('incoming-text.ts', {}, globals);
  const prefs = { floatingStrip: false, sources: {}, sourceLang: 'auto', targetLang: 'zh', wikiLang: 'en', senseImages: false };
  const known = {
    ...i18n,
    listVocab: async () => [], listEmptyDefinitions: async () => [], listEmptyReadings: async () => [],
    findByLemma: async () => null, saveLemma: (result) => result.word, morphemeOf: () => null, primeBookLevels: async () => undefined,
    dictionaryService: {
      getSupportedLanguages: () => [], getEnabledSources: () => [], getSourceStats: () => ({ sources: [] }),
      lookup: (q, lang, sources, options) => new Promise((resolve) => lookups.push({ q, options, resolve })),
    },
    wikipediaService: { search: async () => [] },
    readNotebookView: (v) => ({ view: v === 'review' || !v ? 'list' : v, learn: v === 'review' }),
    readCardLayouts: () => ({}), withCardLayout: (all) => all,
    listWordbookSubs: async () => [], listUserBooks: async () => [], listBookProgress: async () => [],
    listCorruptedVocab: async () => [], listCorruptedBookWords: async () => [],
    lookupSettled: () => false, isCorruptedVocabDefinition: () => false,
    getSyncedReviewGoal: async () => null, setSyncedReviewGoal: async () => {},
    mineStartedTodayFromHistory: () => 0,
    buildWordsContext: () => ({ mine: [], progress: new Map(), subs: [], books: new Map(), index: new Map(), saved: new Map() }),
    readLearnPrefs: () => ({ countdown: 0, speaking: true }), writeLearnPrefs: (p) => JSON.stringify(p),
    microphoneAvailable: async () => false, watchMicrophone: () => {},
    closeTreeInspector: () => false, treeInspectorOpen: () => false, menuOpen: () => false, closeMenu: () => {},
    HOLARKY_ACCOUNT: {},
  };
  // Views and the rest of core only draw; they need to exist.
  const core = new Proxy(known, { get: (t, name) => (name in t ? t[name] : () => '') });
  const native = {
    hasNativeBridge: () => true, installNativeCallbacks: () => {}, applyInsets: () => {},
    nativeCall: async (method, params) => {
      if (method === 'getCapturePrefs') return { platform: 'android', floatingStrip: false };
      if (method === 'setBackEnabled') backFlags.push(params.on);
      return {};
    },
  };
  const views = new Proxy({
    esc: (s) => s,
    appBarHtml: (tab, q) => (tab === 'lookup' ? `[q:${q}]` : ''),
    navHtml: (tab) => `[tab:${tab}]`,
    emptyLibraryState: () => ({ openDetails: new Set(), packProgress: null, inspecting: null, inspectorEntering: false, packDetails: new Map() }),
    keyPresent: () => false,
  }, { get: (t, name) => (name in t ? t[name] : () => '') });
  const app = load('app.ts', {
    './lexicon-scroll': load('lexicon-scroll.ts', {}),
    './platform/configure-core': {}, '@phevere/core': core, './incoming-text': incoming,
    '@phevere/core/ocr-view': { OcrView: class {} }, '@phevere/core/ocr-layout': { pageLines: () => [] }, '@phevere/core/ocr-translate': { pageTarget: async () => 'en', translateUnits: async () => [] },
    './platform/audio': {}, './platform/native': native, './platform/notebook-io': {},
    './platform/offline': { listCatalogStatus: async () => [], markInstalledPacksOnCore: async () => {} },
    './platform/prefs': { loadPrefs: () => prefs, savePrefs: () => {}, applyPrefsToCore: () => {} },
    './platform/updates': { startPhoneUpdates: async () => ({ state: () => null, resume: () => {} }) },
    './platform/app-icons': { appIconSource: () => () => '' },
    './platform/sqljs-vocab-db': { flushNotebook: async () => {}, onNotebookReloaded: () => () => {} },
    './app-update': { updateStatusText: () => '' },
    './views': views,
    './platform/account': new Proxy({}, { get: () => () => {} }),
  }, globals);
  await app.startApp();
  const wait = () => new Promise((resolve) => setTimeout(resolve, 5));
  const where = () => `${/\[tab:(\w+)\]/.exec(root.innerHTML)[1]} ${/\[q:([^\]]*)\]/.exec(root.innerHTML)?.[1] ?? ''}`.trim();
  const tap = (act, data = {}) => {
    const el = { dataset: { act, ...data }, classList: { contains: () => false }, closest: () => null };
    events.click({ target: { closest: (sel) => (sel === '[data-act]' ? el : null) } });
  };
  await wait();
  assert.equal(where(), 'lookup', 'the app starts on Lookup with Recent');
  assert.equal(backFlags.at(-1), false, 'on the start screen Back is left to the system');
  // Tapping an OS notification routes to the right view without re-posting a notification.
  assert.equal(typeof window.__pvNotifyRoute, 'function', 'notification route hook must be registered');
  window.__pvNotifyRoute({ kind: 'updates' });
  await wait();
  assert.equal(where(), 'settings', 'updates notification opens Settings -> About');
  window.__pvNotifyRoute({ kind: 'incoming', word: 'serendipity' });
  await wait();
  assert.equal(where(), 'lookup serendipity', 'incoming notification opens Lookup on the word');
  // Go back to start screen so subsequent Back history assertions start from the clean initial state.
  window.__pvBack();
  await wait();
  window.__pvBack();
  await wait();
  assert.equal(where(), 'lookup', 'back returns to start screen');
  tap('lookup', { q: 'apple' });
  await wait();
  assert.equal(where(), 'lookup apple');
  assert.equal(backFlags.at(-1), true, 'away from the start screen Back stays in the app');
  // The lookup's own tabs are views of the word, not steps.
  tap('result-tab', { tab: 'translation' });
  await wait();
  tap('result-tab', { tab: 'lexicon' });
  await wait();
  tap('tab', { tab: 'notebook' });
  await wait();
  assert.equal(where(), 'notebook');
  tap('lookup', { q: 'pear' });
  await wait();
  assert.equal(where(), 'lookup pear');
  const steps = [];
  for (let i = 0; i < 5; i++) {
    const went = window.__pvBack();
    await wait();
    steps.push(went ? where() : 'leave');
    if (!went) break;
  }
  assert.deepEqual(steps, ['notebook', 'lookup', 'leave'], 'a word opened from Words goes back there; Words goes back to Recent, then the app leaves');
  assert.equal(backFlags.at(-1), false);
  // Recent is the root: a lookup from it and Back return to Recent, the next Back leaves.
  tap('lookup', { q: 'plum' });
  await wait();
  assert.equal(window.__pvBack(), true);
  await wait();
  assert.equal(where(), 'lookup');
  assert.equal(window.__pvBack(), false);
  // Tabs tapped in the bar are not steps: from Learn and then Settings, Back goes to Recent.
  tap('tab', { tab: 'learn' });
  await wait();
  tap('tab', { tab: 'settings' });
  await wait();
  assert.equal(where(), 'settings');
  assert.equal(window.__pvBack(), true);
  await wait();
  assert.equal(where(), 'lookup', 'Back from a bar tab goes to Recent');
  assert.equal(window.__pvBack(), false);
  // A word left on Lookup, then Words, then Lookup from the bar: Back goes to Recent, not Words.
  tap('lookup', { q: 'date' });
  await wait();
  tap('tab', { tab: 'notebook' });
  await wait();
  tap('tab', { tab: 'lookup' });
  await wait();
  assert.equal(where(), 'lookup date');
  assert.equal(window.__pvBack(), true);
  await wait();
  assert.equal(where(), 'lookup');
  // Re-tapping the tab already shown leaves nothing behind: a word opened from Words after it
  // still goes back to Words.
  tap('tab', { tab: 'notebook' });
  await wait();
  tap('tab', { tab: 'notebook' });
  await wait();
  tap('lookup', { q: 'lime' });
  await wait();
  assert.equal(window.__pvBack(), true);
  await wait();
  assert.equal(where(), 'notebook');
  assert.equal(window.__pvBack(), true);
  await wait();
  assert.equal(where(), 'lookup');
  // The bar's back arrow takes back the step that led to the word, as Back would.
  tap('lookup', { q: 'fig' });
  await wait();
  tap('lookup', { q: 'kiwi' });
  await wait();
  tap('back');
  await wait();
  assert.equal(where(), 'lookup fig');
  assert.equal(window.__pvBack(), true);
  await wait();
  assert.equal(where(), 'lookup', 'after the arrow, Back goes on further back');
  for (const l of lookups) l.resolve({ word: l.q });
}

async function audioFallback() {
  const calls = [];
  let failSpeech = false;
  let failOnline = false;
  const audio = load('platform/audio.ts', {
    '@phevere/core': {
      accentToBcp47: () => 'en-GB',
      ipaToEspeakPhonemes: (ipa) => (ipa ? "h@l'oU" : ''),
      ipaToKokoroPhonemes: (ipa, accent) => (ipa ? `k:${accent}` : ''),
      recordedPronunciationUrls: () => ['bad-clip'],
      recordedPronunciationUrlsForAccent: (_list, accent) => (accent === 'uk' ? ['uk-clip'] : []),
      commonsDirectUploadUrl: (u) => u,
    },
    './native': { hasNativeBridge: () => true, nativeCall: async (method, params) => {
      calls.push({ method, params });
      if ((method === 'playUrl' && (params.url === 'bad-clip' || (failOnline && String(params.url || '').includes('translate.google.com')))) || failSpeech) {
        throw new Error('unavailable');
      }
    } },
  });
  const prefs = { audioEnabled: true, audioSpeed: 1 };
  await audio.playRecorded({ word: 'hello' }, prefs);
  assert.deepEqual(calls.map((c) => c.method), ['playUrl', 'stopAudio', 'speak']);
  assert.equal(calls[2].params.text, 'hello');
  calls.length = 0;
  // A clip stopped by a newer press ends quietly: no synthetic voice over the newer one.
  await audio.playRecorded({ word: 'hello' }, prefs, undefined, () => false);
  assert.deepEqual(calls.map((c) => c.method), ['playUrl']);
  calls.length = 0;
  // IPA chips always synthesize their own IPA transcription (Kokoro neural or eSpeak), even when
  // an audioUrl is attached — the toolbar speaker plays recorded human clips.
  await audio.speakIpa({ ipa: 'həˈləʊ', accent: 'uk', audioUrl: 'https://example.test/uk.mp3' }, prefs, 'hello');
  assert.deepEqual(calls.map((c) => c.method), ['speak']);
  assert.equal(calls[0].params.text, "h@l'oU");
  assert.equal(calls[0].params.phonemes, true);
  assert.equal(calls[0].params.lang, 'en-GB');
  // A neural voice reads the same chip from its Kokoro phonemes with the UK speaker.
  assert.equal(calls[0].params.kokoro, 'k:uk');
  assert.equal(calls[0].params.speaker, 20);
  calls.length = 0;
  // Non-English fallback TTS tries native Google Translate TTS first when online, then falls back
  // to native `speak` with detectedLanguage (never defaulting to en-US); bare 'en' normalizes to 'en-US'.
  await audio.playRecorded({ word: 'bonjour', detectedLanguage: 'fr' }, prefs);
  assert.deepEqual(calls.map((c) => c.method), ['playUrl', 'stopAudio', 'playUrl']);
  assert.ok(
    calls[2].params.url.includes('translate.google.com/translate_tts') && calls[2].params.url.includes('tl=fr'),
    'online non-English fallback uses Google Translate TTS for the detected language',
  );
  calls.length = 0;
  // When online TTS fails (offline / blocked), native `speak` still receives detectedLanguage 'fr'.
  failOnline = true;
  try {
    await audio.playRecorded({ word: 'bonjour', detectedLanguage: 'fr' }, prefs);
    assert.deepEqual(calls.map((c) => c.method), ['playUrl', 'stopAudio', 'playUrl', 'speak']);
    assert.equal(calls[3].params.lang, 'fr', 'offline playRecorded must pass detectedLanguage to speakText');
  } finally {
    failOnline = false;
  }
  calls.length = 0;
  await audio.playRecorded({ word: 'hello', detectedLanguage: 'en' }, prefs);
  assert.equal(calls[2].params.lang, 'en-US', 'bare en normalizes to en-US for native TTS');
  calls.length = 0;
  // Both primary and variant UK IPA chips synthesize their own IPA directly.
  await audio.speakIpa({ ipa: 'ˈtɪŋk.tʃə', accent: 'uk', audioUrl: 'https://example.test/uk-primary.mp3' }, prefs, 'tincture');
  assert.deepEqual(calls.map((c) => c.method), ['speak'], 'primary UK chip synthesizes IPA directly');
  assert.equal(calls[0].params.phonemes, true);
  assert.equal(calls[0].params.ipa, 'ˈtɪŋk.tʃə');
  calls.length = 0;
  await audio.speakIpa({ ipa: 'ˈtɪŋk.tʃər', accent: 'uk' }, prefs, 'tincture');
  assert.deepEqual(calls.map((c) => c.method), ['speak'], 'variant UK chip synthesizes its own IPA');
  assert.equal(calls[0].params.phonemes, true);
  assert.equal(calls[0].params.ipa, 'ˈtɪŋk.tʃər');
  calls.length = 0;
  failSpeech = true;
  await assert.rejects(audio.speakText('hello', prefs), /unavailable/);

  // Web preview: stopAudio() resolves pending waitClipEnd listeners so Promises do not leak.
  const listeners = new Map();
  let paused = false;
  class MockAudio {
    constructor() { this.playbackRate = 1; this.volume = 1; this.src = ''; }
    addEventListener(name, fn) {
      const set = listeners.get(name) || new Set();
      set.add(fn);
      listeners.set(name, set);
    }
    removeEventListener(name, fn) { listeners.get(name)?.delete(fn); }
    play() { return Promise.resolve(); }
    pause() { paused = true; }
  }
  const webAudio = load('platform/audio.ts', {
    '@phevere/core': {
      accentToBcp47: () => 'en-US',
      ipaToEspeakPhonemes: () => '',
      ipaToKokoroPhonemes: () => '',
      recordedPronunciationUrls: () => ['https://example.test/clip.mp3'],
      recordedPronunciationUrlsForAccent: () => [],
      commonsDirectUploadUrl: (u) => u,
    },
    './native': { hasNativeBridge: () => false, nativeCall: async () => ({}) },
  }, { Audio: MockAudio, window: {} });
  let resolved = false;
  const playPromise = webAudio.playClip('https://example.test/clip.mp3', { audioEnabled: true, audioSpeed: 1, audioVolume: 0.5 }).then(() => { resolved = true; });
  await tick();
  assert.equal(resolved, false);
  assert.equal(listeners.get('ended')?.size, 1);
  webAudio.stopAudio();
  await playPromise;
  assert.equal(paused, true);
  assert.equal(resolved, true, 'stopAudio must resolve pending waitClipEnd promise');
  assert.equal(listeners.get('ended')?.size, 0, 'ended listener must be removed');
  assert.equal(listeners.get('error')?.size, 0, 'error listener must be removed');
}

async function incomingAndOfflineRegressions() {
  // queryFromUrl must not double-decode percent signs.
  const win = { location: { origin: 'https://example.test', href: 'https://example.test/?q=100%25' } };
  const incoming = load('incoming-text.ts', {}, { window: win });
  assert.equal(incoming.queryFromLocation(), '100%');
  assert.equal(incoming.queryFromUrl('https://example.test/?text=50%25%20off'), '50% off');
  assert.equal(incoming.queryFromUrl('https://example.test/?q=%2520'), '%20');

  // offline.ts: packForFile non-catalog .tei + markInstalledPacksOnCore respecting prefs & removals.
  const catalog = [
    { id: 'cc-cedict', name: 'CC-CEDICT', language: 'zh', format: 'cedict', archive: 'gz', urls: [], platforms: ['phone'] },
    { id: 'freedict-eng-zho', name: 'FreeDict English–Chinese', language: 'en', format: 'freedict-tei', archive: 'tar.xz', urls: [], platforms: ['phone'] },
    { id: 'freedict-fra-eng', name: 'FreeDict French–English', language: 'fr', format: 'freedict-tei', archive: 'tar.xz', urls: [], platforms: ['phone'] },
    { id: 'wordnet-3.1', name: 'Princeton WordNet 3.1', language: 'en', format: 'wordnet', archive: 'tar.gz', urls: [], platforms: ['phone'] },
  ];
  const fullCatalog = [
    ...catalog,
    { id: 'freedict-deu-eng', name: 'FreeDict German–English', language: 'de', format: 'freedict-tei', archive: 'tar.xz', urls: [], platforms: ['desktop'] },
  ];
  const sources = [{ name: 'CC-CEDICT', isAvailable: false, enabled: false }];
  let installedRows = [{ id: 'cc-cedict', entry_count: 10, created_at: 1 }];
  const offlineCalls = [];
  const dictSvc = {
    setOfflinePacks: (ids) => offlineCalls.push(['setOfflinePacks', ids]),
    markOfflinePackAvailable: (name, enabled) => {
      offlineCalls.push(['markOfflinePackAvailable', name, enabled]);
      const hit = sources.find((s) => s.name === name);
      if (hit) { hit.isAvailable = true; hit.enabled = enabled; }
    },
    setSourceEnabled: (name, enabled) => {
      offlineCalls.push(['setSourceEnabled', name, enabled]);
      const hit = sources.find((s) => s.name === name);
      if (hit) hit.enabled = enabled;
    },
    getSourceStats: () => ({ sources }),
  };
  let mockPrefs = { sources: { 'CC-CEDICT': false } };
  const offline = load('platform/offline.ts', {
    '@phevere/core': {
      ...i18n,
      catalogFor: () => catalog,
      getCatalogItem: (id) => fullCatalog.find((c) => c.id === id),
      dictionaryService: dictSvc,
      extractTar: () => [], FreedictTeiStream: class {}, getHttp: () => ({}), isXz: () => false, KengdicCollector: class {},
      parseCedict: () => [], parseCedictLine: () => [], parseFreedictTei: () => [], parseGcideCide: () => [],
      parseJmdictJson: () => [], parseJmdictLine: () => [], parseWordNetData: () => [], wantsArchiveMember: () => true, xzDecompress: () => new Uint8Array(),
    },
    './native': { hasNativeBridge: () => false, nativeCall: async () => ({}) },
    './prefs': { loadPrefs: () => mockPrefs },
    './sqljs-vocab-db': {
      sqlJsVocabDb: { ready: async () => {}, queryAll: async () => installedRows, queryOne: async () => null, runWrite: async () => {} },
      writeDirect: async () => {},
      flushNotebook: async () => {},
    },
  });
  const spaTei = offline.packForFile('spa-eng.tei', '<TEI><text xml:lang="es"></text></TEI>');
  assert.notEqual(spaTei.id, 'freedict-eng-zho', 'non-catalog TEI must not be misclassified as FreeDict EN-ZH');
  assert.equal(spaTei.id, 'freedict-spa-eng');
  assert.equal(spaTei.language, 'es');
  assert.equal(spaTei.format, 'freedict-tei');
  const customTei = offline.packForFile('my-latin.tei', '<TEI><teiHeader><title>My Latin</title></teiHeader><text xml:lang="la"></text></TEI>');
  assert.notEqual(customTei.id, 'freedict-eng-zho');
  assert.equal(customTei.language, 'la');
  assert.equal(customTei.name, 'My Latin');
  const deuTei = offline.packForFile('freedict-deu-eng-1.9.tei', '<TEI></TEI>');
  assert.equal(deuTei.id, 'freedict-deu-eng');
  assert.equal(deuTei.language, 'de');

  await offline.markInstalledPacksOnCore();
  assert.equal(sources[0].isAvailable, true);
  assert.equal(sources[0].enabled, false, 'CC-CEDICT off-toggle in prefs must be respected');
  mockPrefs = { sources: {} };
  await offline.markInstalledPacksOnCore();
  assert.equal(sources[0].enabled, true, 'CC-CEDICT enabled by default when installed and not toggled off');
  installedRows = [];
  await offline.markInstalledPacksOnCore();
  assert.equal(sources[0].isAvailable, false, 'removed CC-CEDICT pack must be marked unavailable');
  assert.equal(sources[0].enabled, false, 'removed CC-CEDICT pack must be disabled');
}

async function interactiveUiAndStateRegressions() {
  const docEvents = {};
  const rootEvents = {};
  const dialogs = [];
  const confirmCalls = [];
  const speakCalls = [];
  const findByLemmaCalls = [];
  const lookupCalls = [];
  const removedPacks = [];
  const downloadedPacks = [];
  let scanDestroyed = 0;
  let paintCount = 0;
  let captureResp = { platform: 'android', floatingStrip: false, canDrawOverlays: false, notificationsGranted: false, autoPopup: false };
  let visibilityState = 'visible';
  let svMenuOpen = false;
  let lexPanel = null;
  let lexNodes = [];
  let lexTabs = [];
  let ptrEl = null;

  const root = {
    _html: '',
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = v; paintCount += 1; },
    addEventListener: (name, handler) => {
      rootEvents[name] = rootEvents[name] || [];
      rootEvents[name].push(handler);
    },
    querySelector: (sel) => {
      if (sel === '.scan-view') return null;
      return null;
    },
    querySelectorAll: () => [],
  };
  const body = {
    appendChild: (el) => { dialogs.push(el); },
  };
  const svMenuEl = {
    hidden: false,
    events: [],
    dispatchEvent(ev) {
      this.events.push(ev);
      if (ev.key === 'Escape') { this.hidden = true; svMenuOpen = false; }
    },
  };
  const document = {
    get visibilityState() { return visibilityState; },
    body,
    documentElement: { dataset: {}, classList: { toggle: () => {} } },
    getElementById: (id) => (id === 'app' ? root : null),
    querySelector: (sel) => {
      if (sel === '.sv-menu:not([hidden])') return svMenuOpen ? svMenuEl : null;
      if (sel === '.lexicon-pos-panel') return lexPanel;
      if (sel === '.lexicon-block--senses') {
        if (!lexPanel) return null;
        return {
          querySelector: (s) => (s === '.lexicon-pos-panel' ? lexPanel : null),
          querySelectorAll: (s) => (s === '.lexicon-pos-panel [data-pos]' ? lexNodes : s === '.lexicon-pos-tab' ? lexTabs : []),
        };
      }
      if (sel === '.ptr') return ptrEl;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener: (name, handler) => {
      docEvents[name] = docEvents[name] || [];
      docEvents[name].push(handler);
    },
    createElement: (tag) => {
      const listeners = {};
      return {
        tagName: tag.toUpperCase(),
        className: '',
        innerHTML: '',
        open: false,
        dataset: {},
        showModal() { this.open = true; },
        close() { this.open = false; },
        remove() {},
        querySelector: () => null,
        addEventListener(name, fn) { listeners[name] = fn; },
        dispatchEvent(ev) { listeners[ev.type]?.(ev); },
        clickButton(i) {
          const btn = { dataset: { i: String(i) } };
          listeners.click?.({ target: { closest: (s) => (s === '[data-i]' ? btn : null) } });
        },
      };
    },
  };
  class MockKeyboardEvent {
    constructor(type, opts = {}) { this.type = type; this.key = opts.key || ''; }
  }
  const window = {
    location: { search: '', href: 'https://example.test/', origin: 'https://example.test' },
    scrollY: 0,
    innerHeight: 800,
    confirm: (msg) => { confirmCalls.push(msg); return true; },
    addEventListener: () => {},
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (f) => { f(); return 1; },
    scrollTo: () => {},
  };
  const globals = {
    window,
    document,
    requestAnimationFrame: window.requestAnimationFrame,
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => String(s) },
    KeyboardEvent: MockKeyboardEvent,
    Event: class { constructor(t) { this.type = t; } },
  };
  const incoming = load('incoming-text.ts', {}, globals);
  const prefs = { floatingStrip: false, sources: {}, sourceLang: 'auto', targetLang: 'zh', wikiLang: 'en', audioEnabled: true, audioSpeed: 1, senseImages: false };
  const reloadListeners = [];
  let vocabRows = [{ id: 'v1', lemma: 'give', sourceLang: 'da', definition: 'to give' }];
  const known = {
    ...i18n,
    listVocab: async () => vocabRows,
    removeVocab: async (id) => { vocabRows = vocabRows.filter((v) => v.id !== id); },
    saveBookWord: async (lemma) => ({ id: `wb-${lemma}`, lemma }),
    listEmptyDefinitions: async () => [],
    listEmptyReadings: async () => [],
    listCorruptedVocab: async () => [],
    listCorruptedBookWords: async () => [],
    lookupSettled: () => true,
    isCorruptedVocabDefinition: () => false,
    getSyncedReviewGoal: async () => null,
    setSyncedReviewGoal: async () => {},
    mineStartedTodayFromHistory: () => 0,
    listAnswerHistory: async () => [],
    learnerModel: () => ({}),
    studyPace: () => null,
    findByLemma: async (lemma, lang) => {
      findByLemmaCalls.push({ lemma, lang });
      return vocabRows.find((v) => v.lemma === lemma && (!lang || v.sourceLang === lang)) || null;
    },
    vocabLookupLang: (e) => e.sourceLang || '',
    saveLemma: (r) => r.word,
    morphemeOf: () => null,
    primeBookLevels: async () => undefined,
    dictionaryService: {
      getSupportedLanguages: () => [{ code: 'auto', name: 'Auto', nativeName: 'Auto' }, { code: 'en', name: 'English', nativeName: 'English' }, { code: 'zh', name: 'Chinese', nativeName: '中文' }],
      getEnabledSources: () => [],
      getSourceStats: () => ({ sources: [] }),
      lookup: (q, _tgt, _src, options) => new Promise((resolve) => lookupCalls.push({ q, options, resolve })),
    },
    wikipediaService: {
      searchHits: async () => ({ results: [{ title: 'Apple', extract: 'Fruit', url: 'https://en.wikipedia.org/wiki/Apple', language: 'en' }] }),
      fetchArticleHtml: async () => '<p>Article body</p>',
    },
    readNotebookView: () => ({ view: 'list', learn: false }),
    readCardLayouts: () => ({}),
    withCardLayout: (a) => a,
    listWordbookSubs: async () => [],
    listUserBooks: async () => [],
    listBookProgress: async () => [],
    buildWordsContext: () => ({ mine: [], progress: new Map(), subs: [], books: new Map(), index: new Map(), saved: new Map() }),
    readLearnPrefs: () => ({ countdown: 0, speaking: true }),
    writeLearnPrefs: (p) => JSON.stringify(p),
    microphoneAvailable: async () => false,
    watchMicrophone: () => {},
    closeTreeInspector: () => false,
    treeInspectorOpen: () => false,
    menuOpen: () => false,
    closeMenu: () => {},
    singleVoice: (backend) => {
      const fn = async (word, opts) => {
        opts?.onLoading?.(true);
        const urls = await backend.recordings(word);
        opts?.onLoading?.(false);
        if (!urls.length) await backend.speak(word, () => true);
        return 'speech';
      };
      fn.cancel = () => {};
      return fn;
    },
    awaitRecordings: async (start) => {
      await start(() => {});
      return [];
    },
    recordingPending: () => false,
    reviewNeedsMeaning: () => ['aberration'],
    startReview: () => ({ queue: ['book:aberration'], index: 0, started: false, results: [] }),
    HOLARKY_ACCOUNT: {},
  };
  const core = new Proxy(known, { get: (t, name) => (name in t ? t[name] : () => '') });
  const native = {
    hasNativeBridge: () => true,
    installNativeCallbacks: () => {},
    applyInsets: () => {},
    nativeCall: async (method) => {
      if (method === 'getCapturePrefs') return captureResp;
      if (method === 'scanOcr') return { jpeg: 'abc', width: 100, height: 100, words: [] };
      return {};
    },
  };
  const packsList = [
    { id: 'cc-cedict', name: 'CC-CEDICT', language: 'zh', installed: true, entryCount: 10, consent: 'Download CC-CEDICT?\n\n4 MB download.' },
  ];
  const views = new Proxy({
    esc: (s) => s,
    appBarHtml: (t, q) => (t === 'lookup' ? `[q:${q}]` : ''),
    navHtml: (t) => `[tab:${t}]`,
    scanHtml: () => '<div class="scan-view"></div>',
    scanOcrPage: () => ({ blocks: [] }),
    emptyLibraryState: () => ({ openDetails: new Set(), packProgress: null, inspecting: null, inspectorEntering: false, packDetails: new Map() }),
    keyPresent: () => false,
  }, { get: (t, name) => (name in t ? t[name] : () => '') });

  const app = load('app.ts', {
    './lexicon-scroll': load('lexicon-scroll.ts', {}),
    './platform/configure-core': {},
    '@phevere/core': core,
    './incoming-text': incoming,
    '@phevere/core/ocr-view': { OcrView: class { destroy() { scanDestroyed += 1; } fit() {} } },
    '@phevere/core/ocr-layout': { pageLines: () => [] },
    '@phevere/core/ocr-translate': { pageTarget: async () => 'en', translateUnits: async () => [] },
    './platform/audio': {
      recordedUrls: () => [],
      prefetchRecorded: () => {},
      recordedReady: async () => true,
      playClip: async () => {},
      playRecorded: async () => {},
      speakIpa: async () => {},
      speakText: async (text, _p, lang) => { speakCalls.push({ text, lang }); },
      stopAudio: () => {},
    },
    './platform/native': native,
    './platform/notebook-io': {},
    './platform/offline': {
      listCatalogStatus: async () => packsList,
      markInstalledPacksOnCore: async () => {},
      downloadCatalogPack: async (id) => { downloadedPacks.push(id); return { packId: id, count: 10 }; },
      removePack: async (id) => { removedPacks.push(id); },
      packStorageBytes: async () => 100,
    },
    './platform/prefs': { loadPrefs: () => prefs, savePrefs: () => {}, applyPrefsToCore: () => {} },
    './platform/updates': { startPhoneUpdates: async () => ({ state: () => null, resume: () => {} }) },
    './platform/app-icons': { appIconSource: () => () => '' },
    './platform/sqljs-vocab-db': {
      flushNotebook: async () => {},
      onNotebookReloaded: (fn) => { reloadListeners.push(fn); return () => {}; },
    },
    './app-update': { updateStatusText: () => '' },
    './views': views,
    './platform/account': new Proxy({}, { get: () => () => {} }),
  }, globals);

  await app.startApp();
  const wait = () => new Promise((r) => setTimeout(r, 10));
  const clickAct = (act, data = {}, extra = {}) => {
    const el = {
      dataset: { act, ...data },
      classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} },
      closest: () => null,
      setAttribute: () => {},
      removeAttribute: () => {},
      ...extra,
    };
    for (const fn of rootEvents.click || []) fn({ target: { closest: (sel) => (sel === '[data-act]' ? el : null) } });
    return el;
  };
  await wait();

  // 1. Offline pack download & remove use askChoice <dialog>, never window.confirm.
  clickAct('pack-dl', { id: 'cc-cedict' });
  await wait();
  assert.equal(confirmCalls.length, 0, 'downloadPack must not call window.confirm');
  assert.equal(dialogs.length, 1, 'downloadPack opens askChoice dialog');
  dialogs[0].clickButton(0);
  await wait();
  assert.deepEqual(downloadedPacks, ['cc-cedict']);

  clickAct('pack-rm', { id: 'cc-cedict' });
  await wait();
  assert.equal(confirmCalls.length, 0, 'pack-rm must not call window.confirm');
  assert.equal(dialogs.length, 2, 'pack-rm opens askChoice dialog');
  dialogs[1].clickButton(0);
  await wait();
  assert.deepEqual(removedPacks, ['cc-cedict']);

  // 2. foldQuery keeps "can't"/"cant" and "ice cream"/"icecream" distinct in Back history.
  clickAct('lookup', { q: "can't" });
  lookupCalls.at(-1).resolve({ word: "can't", detectedLanguage: 'en' });
  await wait();
  clickAct('lookup', { q: 'cant' });
  lookupCalls.at(-1).resolve({ word: 'cant', detectedLanguage: 'en' });
  await wait();
  assert.equal(window.__pvBack(), true);
  await wait();
  assert.ok(root.innerHTML.includes("[q:can't]"), '"can\'t" and "cant" must not collide in Back history');
  clickAct('lookup', { q: 'ice cream' });
  lookupCalls.at(-1).resolve({ word: 'ice cream', detectedLanguage: 'en' });
  await wait();
  clickAct('lookup', { q: 'icecream' });
  lookupCalls.at(-1).resolve({ word: 'icecream', detectedLanguage: 'en' });
  await wait();
  assert.equal(window.__pvBack(), true);
  await wait();
  assert.ok(root.innerHTML.includes('[q:ice cream]'), '"ice cream" and "icecream" must not collide in Back history');

  // 3. Swap languages on auto -> zh uses result.detectedLanguage ('en') -> zh -> en.
  prefs.sourceLang = 'auto';
  prefs.targetLang = 'zh';
  clickAct('lookup', { q: 'apple' });
  lookupCalls.at(-1).resolve({ word: 'apple', detectedLanguage: 'en' });
  await wait();
  clickAct('swap');
  await wait();
  assert.equal(prefs.sourceLang, 'zh');
  assert.equal(prefs.targetLang, 'en', 'swap on auto -> zh must use detectedLanguage instead of leaving zh -> zh');
  lookupCalls.at(-1).resolve({ word: 'apple', detectedLanguage: 'en' });
  await wait();

  // 4. nb-play passes target.dataset.lang through playLemma/lemmaVoice to speakText.
  clickAct('nb-play', { lemma: 'bonjour', lang: 'fr' });
  await wait();
  lookupCalls.at(-1).resolve({ word: 'bonjour', detectedLanguage: 'fr' });
  await wait();
  assert.equal(lookupCalls.at(-1).options.sourceLanguage, 'fr', 'nb-play lookup passes data-lang');
  assert.equal(speakCalls.at(-1).lang, 'fr', 'nb-play TTS speaks in target.dataset.lang');

  // 5. showNotebookChange passes shown.detectedLanguage; nb-del & wb-save sync saved state.
  clickAct('lookup', { q: 'give' });
  lookupCalls.at(-1).resolve({ word: 'give', detectedLanguage: 'da' });
  await wait();
  findByLemmaCalls.length = 0;
  reloadListeners[0]();
  await wait();
  assert.equal(findByLemmaCalls.at(-1)?.lang, 'da', 'showNotebookChange must pass shown.detectedLanguage');
  clickAct('nb-del', { id: 'v1' });
  await wait();
  findByLemmaCalls.length = 0;
  clickAct('wb-save', { q: 'give' });
  await wait();
  lookupCalls.at(-1).resolve({ word: 'give', detectedLanguage: 'da' });
  await wait();
  assert.equal(findByLemmaCalls.at(-1)?.lemma, 'give', 'wb-save syncs saved state for current lookup');
  assert.equal(findByLemmaCalls.at(-1)?.lang, 'da', 'wb-save passes current result.detectedLanguage to findByLemma');

  // 6. visibilitychange skips destructive paint() when capture prefs did not change.
  const paintsBeforeVis = paintCount;
  visibilityState = 'visible';
  for (const fn of docEvents.visibilitychange || []) fn();
  await wait();
  assert.equal(paintCount, paintsBeforeVis, 'unchanged visibilitychange must not trigger full paint()');
  captureResp = { ...captureResp, autoPopup: true };
  for (const fn of docEvents.visibilitychange || []) fn();
  await wait();
  assert.ok(paintCount > paintsBeforeVis, 'changed capture prefs on visibilitychange repaints');

  // 7. Streaming onUpdate while reading Wikipedia does not repaint/destroy the reader.
  clickAct('lookup', { q: 'apple' });
  const wikiLookup = lookupCalls.at(-1);
  wikiLookup.options.onUpdate({ word: 'apple', detectedLanguage: 'en' });
  await wait();
  clickAct('result-tab', { tab: 'wikipedia' });
  await wait();
  const paintsInWiki = paintCount;
  wikiLookup.options.onUpdate({ word: 'apple', detectedLanguage: 'en', definitions: [{ partOfSpeech: 'noun', meaning: 'fruit' }] });
  wikiLookup.resolve({ word: 'apple', detectedLanguage: 'en', definitions: [{ partOfSpeech: 'noun', meaning: 'fruit' }] });
  await wait();
  assert.equal(paintCount, paintsInWiki, 'streaming onUpdate/finish while reading Wikipedia must not call paint()');

  // 8. Streaming onUpdate in Lexicon preserves .lexicon-pos-panel.scrollTop & scroll-spy activates short bottom section.
  let scrollHandler = null;
  lexPanel = {
    scrollTop: 0,
    clientHeight: 300,
    scrollHeight: 600,
    getBoundingClientRect: () => ({ top: 100 }),
    addEventListener: (ev, fn) => { if (ev === 'scroll') scrollHandler = fn; },
    scrollTo: () => {},
  };
  lexNodes = [
    { getAttribute: () => 'noun', getBoundingClientRect: () => ({ top: 105 }) },
    { getAttribute: () => 'family', getBoundingClientRect: () => ({ top: 340 }) },
  ];
  const activeTabs = new Set();
  lexTabs = [
    { dataset: { pos: 'noun' }, classList: { toggle: (c, on) => on ? activeTabs.add('noun') : activeTabs.delete('noun') }, setAttribute: () => {} },
    { dataset: { pos: 'family' }, classList: { toggle: (c, on) => on ? activeTabs.add('family') : activeTabs.delete('family') }, setAttribute: () => {} },
  ];
  clickAct('lookup', { q: 'tincture' });
  const lexLookup = lookupCalls.at(-1);
  lexLookup.options.onUpdate({ word: 'tincture', detectedLanguage: 'en' });
  await wait();
  lexPanel.scrollTop = 210;
  lexLookup.options.onUpdate({ word: 'tincture', detectedLanguage: 'en', examples: ['late'] });
  assert.equal(lexPanel.scrollTop, 210, 'streaming onUpdate must preserve .lexicon-pos-panel.scrollTop');
  // Scroll all the way to bottom: short bottom section ('family') activates even though its top > marker + 36.
  lexPanel.scrollTop = 300;
  scrollHandler();
  assert.ok(activeTabs.has('family'), 'scroll-spy at bottom must activate short bottom section');
  lexLookup.resolve({ word: 'tincture', detectedLanguage: 'en' });
  await wait();
  lexPanel = null;

  // 9. case 'src' updates only its own ledger's header count (never main Dictionaries header).
  const mainCount = { textContent: '5 of 12 on' };
  const nativeHead = { matches: (s) => s === '.sv-head', querySelector: () => null };
  const nativeLedger = {
    previousElementSibling: nativeHead,
    querySelectorAll: (s) => (s.includes(':checked') ? [{}] : [{}, {}, {}]),
  };
  const srcEl = {
    checked: true,
    dataset: { act: 'src', name: 'Chinese Wiktionary' },
    classList: { contains: () => false },
    closest: (s) => (s === '.sv-ledger' ? nativeLedger : null),
  };
  for (const fn of rootEvents.click || []) fn({ target: { closest: (s) => (s === '[data-act]' ? srcEl : null) } });
  await wait();
  assert.equal(mainCount.textContent, '5 of 12 on', 'toggling native Wiktionary must not overwrite main Dictionaries header count');

  // 10. goBack() closes open .sv-menu.
  svMenuOpen = true;
  svMenuEl.hidden = false;
  assert.equal(window.__pvBack(), true, 'goBack handles open .sv-menu');
  assert.equal(svMenuEl.hidden, true, 'goBack hides open .sv-menu');

  // 11. bindPullToRefresh resets indicator on touchcancel.
  const ptrClasses = new Set();
  ptrEl = {
    style: { height: '0' },
    classList: {
      toggle: (c, on) => (on ? ptrClasses.add(c) : ptrClasses.delete(c)),
      add: (c) => ptrClasses.add(c),
      remove: (c) => ptrClasses.delete(c),
    },
  };
  clickAct('tab', { tab: 'notebook' });
  await wait();
  for (const fn of docEvents.touchstart || []) fn({ touches: [{ clientY: 10 }], target: { closest: () => null } });
  for (const fn of docEvents.touchmove || []) fn({ touches: [{ clientY: 140 }] });
  assert.ok(ptrClasses.has('is-armed'));
  for (const fn of docEvents.touchcancel || []) fn();
  assert.equal(ptrEl.style.height, '0', 'touchcancel must collapse pull-to-refresh indicator');
  assert.ok(!ptrClasses.has('is-armed'), 'touchcancel must clear is-armed');
  ptrEl = null;

  // 12. Enter/Space activates [role="button"][data-act] non-button elements.
  let roleBtnClicks = 0;
  let prevented = false;
  const roleBtn = {
    tagName: 'DIV',
    matches: (s) => s.includes('[role="button"][data-act]'),
    click: () => { roleBtnClicks += 1; },
  };
  for (const fn of rootEvents.keydown || []) fn({ key: 'Enter', target: roleBtn, preventDefault: () => { prevented = true; } });
  for (const fn of rootEvents.keydown || []) fn({ key: ' ', target: roleBtn, preventDefault: () => { prevented = true; } });
  assert.equal(roleBtnClicks, 2, 'Enter and Space must activate [role="button"][data-act]');
  assert.equal(prevented, true);

  // 13. handleNotifyRoute destroys active scanView when navigating away from OCR.
  root.querySelector = (sel) => {
    if (sel === '.scan-view' && root.innerHTML.includes('scan-view')) {
      return {
        dataset: { scanId: '1' },
        querySelector: (s) => {
          if (s === '.scan-stage' || s === '.scan-canvas' || s === '.scan-frame' || s === '.scan-sheet__handle') {
            return { dataset: {}, style: {}, clientWidth: 300, clientHeight: 400, offsetWidth: 300, offsetHeight: 400, offsetLeft: 0, offsetTop: 0, getBoundingClientRect: () => ({ left: 0, top: 0 }), addEventListener: () => {} };
          }
          return { dataset: {}, classList: { toggle: () => {} }, innerHTML: '', querySelector: () => null };
        },
      };
    }
    return null;
  };
  clickAct('ocr');
  await wait();
  window.__pvNotifyRoute({ kind: 'updates' });
  await wait();
  assert.equal(scanDestroyed, 1, 'handleNotifyRoute must destroy scanView when leaving OCR');
  root.querySelector = () => null;

  // 14. nb-start shows loading feedback immediately while fetching uncached wordbook definitions.
  clickAct('tab', { tab: 'learn' });
  await wait();
  let startBtnHtml = '';
  let startBtnDisabled = false;
  let startBtnBusy = '';
  const startBtn = {
    disabled: false,
    dataset: { act: 'nb-start' },
    classList: { contains: () => false },
    closest: () => null,
    setAttribute: (k, v) => { if (k === 'aria-busy') startBtnBusy = v; },
    set innerHTML(v) { startBtnHtml = v; },
    get innerHTML() { return startBtnHtml; },
  };
  for (const fn of rootEvents.click || []) fn({ target: { closest: (s) => (s === '[data-act]' ? startBtn : null) } });
  startBtnDisabled = startBtn.disabled;
  assert.equal(startBtnDisabled, true, 'Start review button must disable immediately while loading');
  assert.equal(startBtnBusy, 'true', 'Start review button must set aria-busy="true"');
  assert.ok(startBtnHtml.includes('md-spinner--sm'), 'Start review button must render loading spinner');
  await wait();
  for (const l of lookupCalls) l.resolve({ word: l.q, detectedLanguage: 'en' });

  // 15. After grading self-graded review, focusReview scrolls .nbv-quiz__actions (Continue) back into view if hidden under sticky .top.
  let scrolledArgs = null;
  const actionsEl = {
    getBoundingClientRect: () => ({ top: 10, bottom: 54 }),
    scrollIntoView: (opts) => { scrolledArgs = opts; },
  };
  const learnPageEl = {
    querySelector: (s) => (s === '.nbv-quiz__actions' ? actionsEl : null),
    querySelectorAll: () => [],
  };
  const origDocQs = document.querySelector;
  document.querySelector = (s) => {
    if (s === '.lrn-body') return learnPageEl;
    if (s === '.top') return { getBoundingClientRect: () => ({ bottom: 96 }) };
    if (s === '.nav') return { getBoundingClientRect: () => ({ top: 720 }) };
    return origDocQs(s);
  };
  clickAct('nb-knew', { knew: '1' });
  await wait();
  // Trigger a Learn repaint directly (via learn-page) to exercise focusReview with actions behind sticky .top.
  clickAct('learn-page', { page: 'today' });
  await wait();
  assert.equal(scrolledArgs?.block, 'center', 'Continue actions hidden behind sticky .top must be scrolled into view');
  document.querySelector = origDocQs;
}

function viewsSettingsAndNativeContractChecks() {
  // views.ts: morphSections DOM order matches rail order, etymology chain uses detectedLanguage, swap enabled on auto+detected, no dead credit figcaption.
  const coreEtyView = (() => {
    const code = esbuild.buildSync({
      entryPoints: [path.join(__dirname, '..', 'packages/core/src/etymology-view.ts')],
      bundle: true, platform: 'node', format: 'cjs', write: false,
    }).outputFiles[0].text;
    const mod = { exports: {} };
    new Function('module', 'exports', 'require', code)(mod, mod.exports, require);
    return mod.exports;
  })();
  const viewsCore = new Proxy({
    ...i18n,
    splitEtymologySources: coreEtyView.splitEtymologySources,
    formatEtymologyBody: coreEtyView.formatEtymologyBody,
    formatEtymologyChain: coreEtyView.formatEtymologyChain,
    abbreviatePos: (p) => p,
    canonicalPos: (p) => p || 'unknown',
    picturableSense: () => false,
    saveLemma: (r) => r.word,
    stripGlossText: (s) => s,
    exampleKey: (s) => s,
    tidyExample: (s) => s,
    inflectionsHtml: () => '<div>forms-body</div>',
    formLineHtml: () => '',
    didYouMeanHtml: () => '',
    senseLabelLead: (s) => s,
    senseNotesHtml: () => '',
    posGrammarHtml: () => ({ html: '', hide: [] }),
    phrasesHtml: () => '',
    languageSwitchHtml: () => '',
    definitionSourcesHtml: () => '',
    glossSectionLabel: (l) => ({ heading: l, tab: l }),
    splitByGlossLanguage: (defs) => ({ main: defs, other: [] }),
    wordFamilyHtml: () => '<div>family-body</div>',
    linkHtml: (s) => s,
    linkText: (s) => s,
    wikiLinkLookup: (s) => s,
    pruneGlossLinks: (s) => s,
    morphemeSections: () => [{ id: 'morph-origin', label: 'origin', html: '<div>morph-body</div>' }],
    morphemeOfferHtml: () => '',
    morphemeOf: () => null,
    languageDisplayName: (c) => c,
    languageName: (c) => ({ fr: 'French', en: 'English', zh: 'Chinese' }[c] || c),
    lookupNoticeText: (s) => s,
    pictureSrc: () => '',
  }, { get: (t, k) => (k in t ? t[k] : () => '') });
  const picker = load('picker.ts', { '@phevere/core': viewsCore });
  const views = load('views.ts', {
    './picker': picker,
    './settings-panels': {},
    '@phevere/core': viewsCore,
    '@phevere/core/ocr-layout': {},
    '@phevere/core/ocr-view': {},
  });
  const lexHtml = views.lookupBody({
    looking: false, status: '', saved: null, resultTab: 'lexicon',
    langs: [], sourceLang: 'auto', targetLang: 'zh', langMenu: '', recentLangs: [],
    wiki: [], wikiLang: 'en', wikiArticle: null, wikiLoading: false, wikiError: '',
    lexiconPos: '',
    result: { word: 'bio-', detectedLanguage: 'en', definitions: [{ partOfSpeech: 'prefix', meaning: 'life' }], inflections: [], wordFamily: { derived: ['biology'] } },
  });
  const morphPos = lexHtml.indexOf('data-pos="morph-origin"');
  const formsPos = lexHtml.indexOf('data-pos="forms"');
  assert.ok(morphPos > 0 && formsPos > 0 && morphPos < formsPos, 'morphSections DOM order must match rail order (before forms)');

  const etyHtml = views.lookupBody({
    looking: false, status: '', saved: null, resultTab: 'etymology',
    langs: [], sourceLang: 'auto', targetLang: 'zh', langMenu: '', recentLangs: [],
    wiki: [], wikiLang: 'en', wikiArticle: null, wikiLoading: false, wikiError: '',
    lexiconPos: '',
    result: {
      word: 'bonjour',
      detectedLanguage: 'fr',
      etymology: 'From Old French bon + jour.',
      etymologyChain: [{ language: 'Old French', languageCode: 'fro', term: 'bon jor', relation: 'inherited' }],
    },
  });
  assert.ok(etyHtml.includes('>French</span><span class="etymology-chain__term" lang="fr">bonjour</span>'), 'etymology chain must use detectedLanguage instead of hardcoded English');

  const txHtml = views.lookupBody({
    looking: false, status: '', saved: null, resultTab: 'translation',
    langs: [{ code: 'auto', name: 'Auto', nativeName: 'Auto' }, { code: 'en', name: 'English', nativeName: 'English' }, { code: 'zh', name: 'Chinese', nativeName: '中文' }],
    sourceLang: 'auto', targetLang: 'zh', langMenu: '', recentLangs: [],
    wiki: [], wikiLang: 'en', wikiArticle: null, wikiLoading: false, wikiError: '',
    lexiconPos: '',
    result: { word: 'apple', detectedLanguage: 'en', translations: [{ language: 'zh', text: '苹果' }] },
  });
  const swapMatch = txHtml.match(/<button[^>]*data-act="swap"[^>]*>/);
  assert.ok(swapMatch && !/\sdisabled\b/.test(swapMatch[0]), 'swap button must be enabled on auto -> zh when detectedLanguage is known');

  const figHtml = views.senseFigureHtml({ title: 'Apple', credit: 'CC BY', thumb: 'https://t', url: 'https://u', pageUrl: 'https://p' }, 0);
  assert.ok(!figHtml.includes('sense-figure__credit'), 'unreachable sense-figure__credit figcaption must be removed');

  // settings-panels.ts: hide LSPosed row when inactive on Android, show when active.
  const panelsCore = new Proxy({
    ...i18n,
    API_PROVIDERS: [],
    SOURCE_INFO: {},
    TRANSLATION_ENGINES: [],
    switchRowHtml: ({ label }) => `<div>${label}</div>`,
    navRowHtml: ({ label, value }) => `<button>${label}:${value || ''}</button>`,
    languageRowHtml: () => '',
  }, { get: (t, k) => (k in t ? t[k] : () => '') });
  const panels = load('settings-panels.ts', {
    '@phevere/core': panelsCore,
    './app-update': { UPDATE_MODES: [], updateActionText: () => '', updateStatusText: () => '' },
  });
  const unrootedHtml = panels.settingsBody({ floatingStrip: false, uiLanguage: 'en' }, [], [], '', { platform: 'android', canDrawOverlays: true, moduleActive: false }, 'capture');
  assert.ok(!unrootedHtml.includes('LSPosed'), 'LSPosed module row must be hidden on unrooted devices when inactive');
  const rootedHtml = panels.settingsBody({ floatingStrip: false, uiLanguage: 'en' }, [], [], '', { platform: 'android', canDrawOverlays: true, moduleActive: true, moduleFramework: 'LSPosed' }, 'capture');
  assert.ok(rootedHtml.includes('LSPosed'), 'LSPosed module row must show when active');

  // Native Android/iOS & CSS static regression checks.
  const webViewsJava = fs.readFileSync(path.join(__dirname, '..', 'apps/mobile/android/app/src/main/java/com/phevere/app/WebViews.java'), 'utf8');
  assert.ok(webViewsJava.includes('onJsConfirm') && webViewsJava.includes('WebChromeClient'), 'WebViews.java must handle onJsConfirm');
  assert.ok(webViewsJava.includes('onRenderProcessGone'), 'WebViews.java must handle onRenderProcessGone');

  const offlineDbJava = fs.readFileSync(path.join(__dirname, '..', 'apps/mobile/android/app/src/main/java/com/phevere/app/OfflineDb.java'), 'utf8');
  assert.ok(offlineDbJava.includes('NO_LOCALIZED_COLLATORS') && offlineDbJava.includes('PRAGMA auto_vacuum=INCREMENTAL'), 'OfflineDb.java must enable incremental auto_vacuum on fresh DB');

  const offlineDbSwift = fs.readFileSync(path.join(__dirname, '..', 'apps/mobile/ios/App/App/OfflineDb.swift'), 'utf8');
  assert.ok(offlineDbSwift.includes('ATTACH DATABASE ? AS legacy') && offlineDbSwift.includes('PRAGMA auto_vacuum=INCREMENTAL'), 'OfflineDb.swift must support migration and incremental vacuum');

  const iosVc = fs.readFileSync(path.join(__dirname, '..', 'apps/mobile/ios/App/App/PhevereViewController.swift'), 'utf8');
  assert.ok(iosVc.includes('WKUIDelegate'), 'PhevereViewController must conform to WKUIDelegate');
  assert.ok(iosVc.includes('runJavaScriptConfirmPanelWithMessage'), 'PhevereViewController must handle JS confirm panels');
  assert.ok(iosVc.includes('createWebViewWith') && iosVc.includes('UIApplication.shared.open'), 'PhevereViewController must open target="_blank" external links');
  assert.ok(iosVc.includes('AVAudioSession.sharedInstance()') && iosVc.includes('.setCategory(.playback)'), 'iOS playback must configure AVAudioSession .playback');
  assert.ok(iosVc.includes('AVPlayerItemFailedToPlayToEndTime') && iosVc.includes('observed.status == .failed'), 'iOS AVPlayer must reject immediately on item failure');
  assert.ok(iosVc.includes('"b64": data.base64EncodedString()'), 'iOS pickFile must return base64 for binary imports');
  assert.ok(/documentPickerWasCancelled[\s\S]*?exportingFile\s*=\s*false/.test(iosVc), 'iOS documentPickerWasCancelled must reset exportingFile');
  assert.ok(iosVc.includes('case "notebookRead":') && iosVc.includes('case "notebookWrite":') && iosVc.includes('case "notebookVersion":') && iosVc.includes('__pvNotebookChanged'), 'iOS must implement versioned multi-WebView notebook store');
  assert.ok(iosVc.includes('case "offlineLookup":') && iosVc.includes('ensureOfflineMigrated'), 'iOS must wire native OfflineDb bridge and serialize migration via NotebookStore');

  const css = fs.readFileSync(path.join(__dirname, '..', 'apps/mobile/src/styles.css'), 'utf8');
  assert.ok(/html\[data-notify="ios"\]\s*\.toast__action[\s\S]*?color:\s*var\(--md-sys-color-primary\)/.test(css), 'iOS toast action must use readable primary color');
  assert.ok(/\.toast\s*\{[\s\S]*?z-index:\s*10020;/.test(css), 'toast z-index must sit above bottom sheets');
  assert.ok(!/\.scan-close\s*\{[^}]*z-index:\s*2;/.test(css), 'scan-close must not carry duplicate z-index: 2');
  assert.ok(css.includes('.scan-sheet:has(.lang-sheet)'), 'lang-sheet must escape scan-sheet stacking context');
  assert.ok(!css.includes('.sense-figure.is-open'), 'dead .sense-figure.is-open CSS must be removed');
  assert.ok(/\.result-tabs\s*\{[^}]*grid-auto-flow:\s*column/.test(css), 'result-tabs must adapt cleanly to 2-tab morpheme pages');
  assert.ok(css.includes('@media (max-height: 540px)'), 'landscape .shell-lexicon clipping media query must be present');
  assert.ok(/\.ipa-chip button\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/.test(css), '.ipa-chip button must have 44px touch target');
  assert.ok(/\.scan-sheet__handle\s*\{[^}]*height:\s*44px;/.test(css), '.scan-sheet__handle must have 44px touch target');
  assert.ok(css.includes('.sv.sv-learn .sv-pick'), 'Settings -> Learn .sv-pick contrast override must be present');
}

async function offlinePackDialogs() {
  const events = {};
  const dialogs = [];
  const root = { innerHTML: '', addEventListener: (name, handler) => { events[name] = handler; } };
  const document = {
    documentElement: { dataset: {}, classList: { toggle: () => {} } },
    body: { appendChild: (el) => { dialogs.push(el); } },
    createElement: (tag) => {
      const listeners = {};
      const el = {
        tagName: tag.toUpperCase(), className: '', innerHTML: '', open: false, removed: false,
        addEventListener: (name, fn) => { (listeners[name] ||= []).push(fn); },
        showModal: () => { el.open = true; },
        close: () => { el.open = false; },
        remove: () => { el.removed = true; },
        querySelector: () => null,
        pick: (i) => {
          const btn = { dataset: { i: String(i) } };
          for (const fn of listeners.click || []) fn({ target: { closest: (sel) => (sel === '[data-i]' ? btn : null) } });
        },
      };
      return el;
    },
    getElementById: (id) => (id === 'app' ? root : null),
    querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {},
  };
  const window = {
    location: { search: '', href: 'https://example.test/', origin: 'https://example.test' },
    // Regression guard: WebViews without WebChromeClient / WKUIDelegate silently return false.
    confirm: () => { throw new Error('window.confirm must not be used in the mobile WebView'); },
    addEventListener: () => {}, setTimeout, clearTimeout, requestAnimationFrame: (f) => setTimeout(f, 0), scrollTo: () => {},
  };
  const globals = { window, document };
  const incoming = load('incoming-text.ts', {}, globals);
  const prefs = { floatingStrip: false, sources: {}, sourceLang: 'auto', targetLang: 'zh', wikiLang: 'en', senseImages: false };
  const known = {
    ...i18n,
    listVocab: async () => [], listEmptyDefinitions: async () => [], listEmptyReadings: async () => [],
    findByLemma: async () => null, saveLemma: (result) => result.word, morphemeOf: () => null, primeBookLevels: async () => undefined,
    dictionaryService: { getSupportedLanguages: () => [], getEnabledSources: () => [], getSourceStats: () => ({ sources: [] }), lookup: async (q) => ({ word: q }) },
    wikipediaService: { search: async () => [] },
    readNotebookView: (v) => ({ view: v === 'review' || !v ? 'list' : v, learn: v === 'review' }),
    readCardLayouts: () => ({}), withCardLayout: (all) => all,
    listWordbookSubs: async () => [], listUserBooks: async () => [], listBookProgress: async () => [],
    listCorruptedVocab: async () => [], listCorruptedBookWords: async () => [],
    lookupSettled: () => false, isCorruptedVocabDefinition: () => false,
    getSyncedReviewGoal: async () => null, setSyncedReviewGoal: async () => {},
    mineStartedTodayFromHistory: () => 0,
    buildWordsContext: () => ({ mine: [], progress: new Map(), subs: [], books: new Map(), index: new Map(), saved: new Map() }),
    readLearnPrefs: () => ({ countdown: 0, speaking: true }), writeLearnPrefs: (p) => JSON.stringify(p),
    microphoneAvailable: async () => false, watchMicrophone: () => {},
    closeTreeInspector: () => false, treeInspectorOpen: () => false, menuOpen: () => false, closeMenu: () => {},
    HOLARKY_ACCOUNT: {},
  };
  const core = new Proxy(known, { get: (t, name) => (name in t ? t[name] : () => '') });
  const packCalls = [];
  let installed = false;
  const offline = {
    listCatalogStatus: async () => [{
      id: 'freedict-fra-eng',
      name: 'FreeDict French–English',
      consent: 'Download FreeDict French–English (~210 KB)?\n\nLicense: GPL-3.0',
      installed,
    }],
    downloadCatalogPack: async (id) => {
      packCalls.push(['dl', id]);
      installed = true;
      return { packId: id, count: 8409 };
    },
    removePack: async (id) => {
      packCalls.push(['rm', id]);
      installed = false;
    },
    markInstalledPacksOnCore: async () => {},
  };
  const views = new Proxy({
    esc: (s) => s,
    emptyLibraryState: () => ({ openDetails: new Set(), packProgress: null, inspecting: null, inspectorEntering: false, packDetails: new Map() }),
    keyPresent: () => false,
  }, { get: (t, name) => (name in t ? t[name] : () => '') });
  const app = load('app.ts', {
    './lexicon-scroll': load('lexicon-scroll.ts', {}),
    './platform/configure-core': {}, '@phevere/core': core, './incoming-text': incoming,
    '@phevere/core/ocr-view': { OcrView: class {} }, '@phevere/core/ocr-layout': { pageLines: () => [] }, '@phevere/core/ocr-translate': { pageTarget: async () => 'en', translateUnits: async () => [] },
    './platform/audio': {}, './platform/native': { hasNativeBridge: () => false, installNativeCallbacks: () => {}, applyInsets: () => {}, nativeCall: async () => ({}) },
    './platform/notebook-io': {}, './platform/offline': offline,
    './platform/prefs': { loadPrefs: () => prefs, savePrefs: () => {}, applyPrefsToCore: () => {} },
    './platform/updates': { startPhoneUpdates: async () => ({ state: () => null, resume: () => {} }) },
    './platform/app-icons': { appIconSource: () => () => '' },
    './platform/sqljs-vocab-db': { flushNotebook: async () => {}, onNotebookReloaded: () => () => {} },
    './app-update': { updateStatusText: () => '' },
    './views': views,
    './platform/account': new Proxy({}, { get: () => () => {} }),
  }, globals);
  await app.startApp();
  const wait = () => new Promise((resolve) => setTimeout(resolve, 10));
  const tap = (act, data = {}) => {
    const el = { dataset: { act, ...data }, classList: { contains: () => false }, closest: () => null };
    events.click({ target: { closest: (sel) => (sel === '[data-act]' ? el : null) } });
  };
  await wait();

  // Offline pack download uses the in-app <dialog>, not window.confirm.
  tap('pack-dl', { id: 'freedict-fra-eng' });
  await wait();
  assert.equal(dialogs.length, 1, 'download opens the choice dialog');
  assert.match(dialogs[0].innerHTML, /Download FreeDict French–English/);
  assert.match(dialogs[0].innerHTML, /License: GPL-3\.0/);
  dialogs[0].pick(1); // Cancel
  await wait();
  assert.deepEqual(packCalls, [], 'cancelling does not download');

  tap('pack-dl', { id: 'freedict-fra-eng' });
  await wait();
  assert.equal(dialogs.length, 2);
  dialogs[1].pick(0); // Download
  await wait();
  assert.deepEqual(packCalls, [['dl', 'freedict-fra-eng']]);
  assert.match(root.innerHTML, /FreeDict French–English/, 'installed status is toasted');

  // Offline pack removal also uses the in-app <dialog>.
  tap('pack-rm', { id: 'freedict-fra-eng' });
  await wait();
  assert.equal(dialogs.length, 3);
  dialogs[2].pick(1); // Cancel
  await wait();
  assert.deepEqual(packCalls, [['dl', 'freedict-fra-eng']]);

  tap('pack-rm', { id: 'freedict-fra-eng' });
  await wait();
  assert.equal(dialogs.length, 4);
  dialogs[3].pick(0); // Remove
  await wait();
  assert.deepEqual(packCalls, [['dl', 'freedict-fra-eng'], ['rm', 'freedict-fra-eng']]);
}

async function recentLookupDeletion() {
  const events = {};
  const store = new Map([
    ['phevere.recentLookups', JSON.stringify([{ q: 'alpha', at: 300 }, { q: 'typoo', at: 200 }, { q: 'beta', at: 100 }])],
  ]);
  const root = { innerHTML: '', addEventListener: (name, handler) => { events[name] = handler; } };
  const document = {
    documentElement: { dataset: {}, classList: { toggle: () => {} } },
    getElementById: (id) => (id === 'app' ? root : null),
    querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {},
  };
  const window = {
    location: { search: '', href: 'https://example.test/', origin: 'https://example.test' },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    },
    addEventListener: () => {}, setTimeout, clearTimeout, requestAnimationFrame: (f) => setTimeout(f, 0), scrollTo: () => {},
  };
  const globals = { window, document };
  const incoming = load('incoming-text.ts', {}, globals);
  const prefs = { floatingStrip: false, sources: {}, sourceLang: 'auto', targetLang: 'zh', wikiLang: 'en', senseImages: false };
  const known = {
    ...i18n,
    listVocab: async () => [], listEmptyDefinitions: async () => [], listEmptyReadings: async () => [],
    findByLemma: async () => null, saveLemma: (result) => result.word, morphemeOf: () => null, primeBookLevels: async () => undefined,
    dictionaryService: { getSupportedLanguages: () => [], getEnabledSources: () => [], getSourceStats: () => ({ sources: [] }), lookup: async (q) => ({ word: q }) },
    wikipediaService: { search: async () => [] },
    readNotebookView: (v) => ({ view: v === 'review' || !v ? 'list' : v, learn: v === 'review' }),
    readCardLayouts: () => ({}), withCardLayout: (all) => all,
    listWordbookSubs: async () => [], listUserBooks: async () => [], listBookProgress: async () => [],
    listCorruptedVocab: async () => [], listCorruptedBookWords: async () => [],
    lookupSettled: () => false, isCorruptedVocabDefinition: () => false,
    getSyncedReviewGoal: async () => null, setSyncedReviewGoal: async () => {},
    mineStartedTodayFromHistory: () => 0,
    buildWordsContext: () => ({ mine: [], progress: new Map(), subs: [], books: new Map(), index: new Map(), saved: new Map() }),
    readLearnPrefs: () => ({ countdown: 0, speaking: true }), writeLearnPrefs: (p) => JSON.stringify(p),
    microphoneAvailable: async () => false, watchMicrophone: () => {},
    closeTreeInspector: () => false, treeInspectorOpen: () => false, menuOpen: () => false, closeMenu: () => {},
    HOLARKY_ACCOUNT: {},
  };
  const core = new Proxy(known, { get: (t, name) => (name in t ? t[name] : () => '') });
  const views = new Proxy({
    esc: (s) => s,
    lookupBody: ({ recent }) => `[recent:${(recent || []).map((r) => r.q).join(',')}]`,
    emptyLibraryState: () => ({ openDetails: new Set(), packProgress: null, inspecting: null, inspectorEntering: false, packDetails: new Map() }),
    keyPresent: () => false,
  }, { get: (t, name) => (name in t ? t[name] : () => '') });
  const app = load('app.ts', {
    './lexicon-scroll': load('lexicon-scroll.ts', {}),
    './platform/configure-core': {}, '@phevere/core': core, './incoming-text': incoming,
    '@phevere/core/ocr-view': { OcrView: class {} }, '@phevere/core/ocr-layout': { pageLines: () => [] }, '@phevere/core/ocr-translate': { pageTarget: async () => 'en', translateUnits: async () => [] },
    './platform/audio': {}, './platform/native': { hasNativeBridge: () => false, installNativeCallbacks: () => {}, applyInsets: () => {}, nativeCall: async () => ({}) },
    './platform/notebook-io': {}, './platform/offline': { listCatalogStatus: async () => [], markInstalledPacksOnCore: async () => {} },
    './platform/prefs': { loadPrefs: () => prefs, savePrefs: () => {}, applyPrefsToCore: () => {} },
    './platform/updates': { startPhoneUpdates: async () => ({ state: () => null, resume: () => {} }) },
    './platform/app-icons': { appIconSource: () => () => '' },
    './platform/sqljs-vocab-db': { flushNotebook: async () => {}, onNotebookReloaded: () => () => {} },
    './app-update': { updateStatusText: () => '' },
    './views': views,
    './platform/account': new Proxy({}, { get: () => () => {} }),
  }, globals);
  await app.startApp();
  const wait = () => new Promise((resolve) => setTimeout(resolve, 10));
  const tap = (act, data = {}) => {
    const el = { dataset: { act, ...data }, classList: { contains: () => false }, closest: () => null };
    events.click({ target: { closest: (sel) => (sel === '[data-act]' ? el : null) } });
  };
  const recentQs = () => JSON.parse(store.get('phevere.recentLookups') || '[]').map((r) => r.q);

  // Recent lookup deletion + Undo preserves the item's original slot.
  await wait();
  assert.deepEqual(recentQs(), ['alpha', 'typoo', 'beta']);
  tap('recent-del', { q: 'typoo' });
  await wait();
  assert.deepEqual(recentQs(), ['alpha', 'beta']);
  assert.match(root.innerHTML, /data-act="toast-undo"/);
  tap('toast-undo');
  await wait();
  assert.deepEqual(recentQs(), ['alpha', 'typoo', 'beta'], 'Undo restores the removed word in place');

  // Clear history + Undo restores all recent words.
  tap('recent-clear');
  await wait();
  assert.deepEqual(recentQs(), []);
  assert.match(root.innerHTML, /data-act="toast-undo"/);
  tap('toast-undo');
  await wait();
  assert.deepEqual(recentQs(), ['alpha', 'typoo', 'beta']);
}

function noNativeBrowserDialogs() {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
    const p = path.join(dir, ent.name);
    return ent.isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
  });
  for (const file of walk(path.join(__dirname, '..', 'apps/mobile/src'))) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /\bwindow\.(confirm|alert|prompt)\s*\(/, `${path.relative(process.cwd(), file)} must not call window.confirm/alert/prompt (suppressed in Android/iOS WebViews)`);
  }
}

async function nativeOfflineStreaming() {
  const coreRoot = path.join(__dirname, '..', 'packages/core/src');
  const coreBundle = esbuild.buildSync({
    entryPoints: [path.join(coreRoot, 'index.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['cmu-pronouncing-dictionary', 'wink-lemmatizer'],
  }).outputFiles[0].text;
  const coreMod = { exports: {} };
  vm.runInNewContext(coreBundle, {
    module: coreMod,
    exports: coreMod.exports,
    console,
    require: (name) => (name === 'cmu-pronouncing-dictionary' ? { dictionary: {} } : require(name)),
    setTimeout, clearTimeout, Date, Error, URL, URLSearchParams, TextEncoder, TextDecoder,
  });
  const realCore = coreMod.exports;

  let sqlJsTouched = false;
  const fakeSqlJs = {
    sqlJsVocabDb: {
      ready: async () => { sqlJsTouched = true; },
      queryAll: async () => { sqlJsTouched = true; return []; },
      queryOne: async () => { sqlJsTouched = true; return null; },
      runWrite: async () => { sqlJsTouched = true; },
    },
    flushNotebook: async () => { sqlJsTouched = true; },
    writeDirect: async () => { sqlJsTouched = true; },
  };

  // Multi-chunk CC-CEDICT + GCIDE files split right inside lines / <p> tags.
  const cedictText = '傳統 传统 [chuan2 tong3] /tradition/traditional/\n漢字 汉字 [han4 zi4] /Chinese character/\n';
  const gcideText = '<p><hw>alpha</hw><pos>n.</pos><def>The first letter.</def></p><p><hw>beta</hw><pos>n.</pos><def>The second letter.</def></p>';
  const sessions = new Map();
  const packs = new Map();
  const entries = [];
  const calls = [];
  const native = {
    hasNativeBridge: () => true,
    nativeCall: async (method, p = {}) => {
      calls.push(method);
      if (method === 'offlineFetchPack') {
        const sid = 'sess-' + sessions.size;
        const text = p.format === 'gcide' ? gcideText : cedictText;
        sessions.set(sid, [text]);
        return { sessionId: sid, totalBytes: Buffer.byteLength(text, 'utf8'), files: [{ index: 0, size: Buffer.byteLength(text, 'utf8') }] };
      }
      if (method === 'offlineReadChunk') {
        const text = sessions.get(p.sessionId)[p.fileIndex];
        // Force tiny 21-char slices so lines and <p> tags always split across chunks.
        const start = p.offset || 0;
        const end = Math.min(text.length, start + 21);
        return { text: text.slice(start, end), nextOffset: end, eof: end >= text.length };
      }
      if (method === 'offlineCloseSession') {
        sessions.delete(p.sessionId);
        return { ok: true };
      }
      if (method === 'offlineBeginPack') {
        for (let i = entries.length - 1; i >= 0; i--) {
          if (!packs.has(entries[i].pack_id) || entries[i].pack_id === p.id) entries.splice(i, 1);
        }
        packs.delete(p.id);
        return { ok: true };
      }
      if (method === 'offlineInsertBatch') {
        for (const r of p.rows) {
          entries.push({ headword: r[0], language: r[1], pos: r[2], definition: r[3], pack_id: p.packId, extra: r[4] });
        }
        return { ok: true, count: p.rows.length };
      }
      if (method === 'offlineFinishPack') {
        packs.set(p.id, { id: p.id, name: p.name, language: p.language, source: p.source, entry_count: p.count, created_at: Date.now() });
        return { ok: true };
      }
      if (method === 'offlineAbortPack') {
        for (let i = entries.length - 1; i >= 0; i--) if (entries[i].pack_id === p.packId) entries.splice(i, 1);
        packs.delete(p.packId);
        return { ok: true };
      }
      if (method === 'offlineListPacks') return { packs: [...packs.values()] };
      if (method === 'offlineLookup') {
        const forms = new Set((p.forms || []).map((f) => f.toLowerCase()));
        const hits = entries
          .filter((e) => forms.has(e.headword.toLowerCase()) && (!p.language || e.language === p.language))
          .map((e) => ({ ...e, pack_name: packs.get(e.pack_id)?.name }));
        return { rows: hits.slice(0, p.limit || 20) };
      }
      if (method === 'offlinePackBytes') {
        const bytes = entries.filter((e) => e.pack_id === p.packId).reduce((n, e) => n + e.headword.length + e.definition.length, 0);
        return { bytes };
      }
      if (method === 'offlineRemovePack') {
        for (let i = entries.length - 1; i >= 0; i--) if (entries[i].pack_id === p.packId) entries.splice(i, 1);
        packs.delete(p.packId);
        return { ok: true };
      }
      throw new Error('Unknown method ' + method);
    },
  };
  const offline = load('platform/offline.ts', {
    '@phevere/core': realCore,
    './native': native,
    './prefs': { loadPrefs: () => ({ sources: {} }) },
    './sqljs-vocab-db': fakeSqlJs,
  }, { setTimeout, clearTimeout });

  // Concurrent installs must serialize cleanly so beginPack's orphan sweep never deletes another install's rows.
  const [zhRes, enRes] = await Promise.all([
    offline.downloadCatalogPack('cc-cedict'),
    offline.downloadCatalogPack('webster-1913'),
  ]);
  assert.equal(zhRes.count, 4, 'CC-CEDICT emits simplified + traditional rows across chunk splits');
  assert.equal(enRes.count, 2, 'GCIDE parses both <p> entries cleanly across 21-char chunk splits');
  assert.equal(sessions.size, 0, 'native download sessions are cleaned up after import');
  assert.equal(sqlJsTouched, false, 'native offline import never touches sqlJsVocabDb');

  // Lookups, storage bytes, and removal operate entirely through native offline DB.
  const hits = await offline.lookupOfflineHits('传统', 'zh', 10);
  assert.equal(hits.length, 1);
  assert.match(hits[0].definition, /tradition/);
  const gcideHits = await offline.lookupOfflineHits('beta', 'en', 10);
  assert.equal(gcideHits.length, 1);
  assert.match(gcideHits[0].definition, /second letter/);
  assert.ok((await offline.packStorageBytes('cc-cedict')) > 0);
  await offline.removePack('webster-1913');
  assert.equal((await offline.lookupOfflineHits('beta', 'en', 10)).length, 0);
  assert.equal(sqlJsTouched, false, 'native lookup/status/remove never touches sqlJsVocabDb');
}

(async () => {
  noNativeBrowserDialogs();
  await require('./test-notebook-csv')();
  await startupAndGestures(true);
  await startupAndGestures(false);
  await backHistory();
  await offlinePackDialogs();
  await recentLookupDeletion();
  await audioFallback();
  await incomingAndOfflineRegressions();
  await nativeOfflineStreaming();
  await interactiveUiAndStateRegressions();
  viewsSettingsAndNativeContractChecks();
  // IPA chips: only mnemonics in eSpeak's English table, and one stressed vowel.
  const core = '../../../packages/core/src/';
  const phon = load(core + 'ipa-phonemes.ts', { './pronunciation': load(core + 'pronunciation.ts', {}) });
  const pron = load(core + 'pronunciation.ts', {});
  const wrap = pron.extractIpaFromWikitext([
    '==English==', '===Pronunciation===',
    '* {{IPA|en|/ɹæp/}}',
    '* {{a|UK|dialectal}} {{IPA|en|/ɹɒp/}}',
    "* {{IPA|en|passage=☞ This word is often pronounced ''wrop'', rhyming with ''top''.}}",
    '* {{IPA|en|/(w)ɹæp/}}', '===Verb===',
  ].join('\n')).map((p) => `${p.accent}:${p.ipa}`);
  assert.equal(JSON.stringify(wrap), JSON.stringify(['other:ɹæp', 'uk:ɹɒp', 'other:(w)ɹæp']), 'no prose IPA, no accent carry-over');
  assert.equal(phon.ipaToEspeakPhonemes('/kæt/'), "k'at");
  assert.equal(phon.ipaToEspeakPhonemes('/θɑt/'), "T'A:t");
  assert.equal(phon.ipaToEspeakPhonemes('/lɒt/'), "l'0t");
  assert.equal(phon.ipaToEspeakPhonemes('/ˈwɑɾɚ/'), "w'A:4@r");
  assert.equal(phon.ipaToEspeakPhonemes('/həˈləʊ/'), "h@l'@U");
  const { scrollLexiconTo } = load('lexicon-scroll.ts', {});
  let scrolled;
  const panel = { scrollTop: 40, getBoundingClientRect: () => ({ top: 200 }), scrollTo: (value) => { scrolled = value; } };
  const target = { getBoundingClientRect: () => ({ top: 600 }) };
  scrollLexiconTo(panel, target, false);
  assert.equal(scrolled.top, 434);
  assert.equal(scrolled.behavior, 'smooth');
  scrollLexiconTo(panel, target, true);
  assert.equal(panel.scrollTop, 434, 'only the definition column should scroll');

  console.log('Mobile regressions passed: cold/warm share, stale lookup, Back history, no extra toolbar, independent definition scrolling, swipe expansion, audio fallback, eSpeak IPA mapping, Wiktionary IPA parsing.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
