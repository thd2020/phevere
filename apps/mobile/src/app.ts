import { scrollLexiconTo } from './lexicon-scroll';
import './platform/configure-core';
import {
  addVocab,
  type AboutInfo,
  systemFromUserAgent,
  morphemeOf,
  dictionaryService,
  fetchSenseImages,
  prefetchSenseImages,
  hydratePictures,
  pictureSrc,
  wirePictureZoom,
  hideSenseImage,
  unhideSenseImage,
  fillEmptyDefinitions,
  refreshFromLookup,
  lookupSettled,
  findByLemma,
  listEmptyDefinitions,
  listEmptyReadings,
  listCorruptedVocab,
  listVocab,
  removeVocab,
  saveLemma,
  vocabPayloadFromResult,
  examplesFromResult,
  synonymsFromResult,
  antonymsFromResult,
  familyFromResult,
  attachLearnCharts,
  revealQuestion,
  reviewArmed,
  markKnownInReview,
  primeBookLevels,
  ROUND_WORDS,
  memoryLevel,
  wikipediaService,
  type Pronunciation,
  type DictionaryResult,
  type SenseImage,
  type VocabEntry,
  type WikipediaResult,
  type AccountState,
  accountButtonHtml,
  accountPanelHtml,
  HOLARKY_ACCOUNT,
  deleteEmailMatches,
  attachNotebookMap,
  attachFamilies,
  closeTreeInspector,
  treeInspectorOpen,
  traceNotebookFamilies,
  attachCardTable,
  readCardLayouts,
  withCardLayout,
  disposeNotebookMaps,
  peekSuggestions,
  suggestWords,
  fetchWordImage,
  fillWordImages,
  vocabCopyText,
  flashCopied,
  startReview,
  startExtraRound,
  extraNewCount,
  answerReview,
  overrideReview,
  advanceReview,
  isNewWord,
  previewReview,
  formatReviewGap,
  reviewVocab,
  BOOK_LIST_PAGE,
  bookEntry,
  buildWordsContext,
  cacheBookWordMeaning,
  dropCurrentReview,
  isBookOnlyId,
  listBookProgress,
  listCorruptedBookWords,
  listWordbookSubs,
  loadWordbook,
  reviewBookWord,
  reviewNeedsMeaning,
  saveBookWord,
  scopeEntries,
  setBookWordKnown,
  setWordbookGoal,
  startScopeReview,
  subscribeWordbook,
  unsubscribeWordbook,
  wordbookMeta,
  listUserBooks,
  createUserBook,
  renameUserBook,
  addUserBookWords,
  removeUserBookWord,
  deleteUserBook,
  isUserBookId,
  sourceGroups,
  sourceBookTitle,
  extractSentence,
  normalizeSourceContext,
  lookupTextMatches,
  type SourceContext,
  type UserBook,
  type BookWordProgress,
  type WordbookSub,
  type WordsContext,
  type WordsScope,
  type BookSort,
  type FamilyGrouping,
  type MorphKind,
  type NotebookView,
  readNotebookView,
  reviewAnswerDetails,
  scopeBookFor,
  listAnswerHistory,
  mineStartedTodayFromHistory,
  getSyncedReviewGoal,
  setSyncedReviewGoal,
  isCorruptedVocabDefinition,
  learnerModel,
  studyPace,
  hintReview,
  armCountdown,
  markHeard,
  singleVoice,
  awaitRecordings,
  recordingPending,
  type RecordingSource,
  keepDraft,
  placeTile,
  returnTile,
  tileKey,
  type SingleVoice,
  type LearnerModel,
  type StudyPace,
  type AnswerRecord,
  type LearnPage,
  type RecentLookup,
  type ReviewState,
  API_PROVIDERS,
  patchApiKeyCard,
  type ApiProviderId,
  parseGoal,
  learnListsLeft,
  learnPickValue,
  syncLearnPick,
  microphoneAvailable,
  readLearnPrefs,
  watchMicrophone,
  writeLearnPrefs,
  type LearnPrefs,
  type LearnSettingsInput,
  findBookConflict,
  importBookPayload,
  type BookScope,
  followIndexRail,
  wireIndexRail,
  bookMenuItems,
  bookRemovalPrompt,
  bookPickItems,
  openMenu,
  savedForSpelling,
  vocabLangKey,
  vocabLookupLang,
  closeMenu,
  menuOpen,
  setAppIconSource,
  enhanceSelect,
  resolveUiLocale,
  asUiLanguagePref,
  setUiLocale,
  UI_LANGUAGE_SELECT_ID,
  formatPercent,
  t,
  tHtml,
} from '@phevere/core';
import { OcrView } from '@phevere/core/ocr-view';
import { pageLines, type OcrPage } from '@phevere/core/ocr-layout';
import { pageTarget, translateUnits } from '@phevere/core/ocr-translate';
import { extractLookupQuery, queryFromLocation, startIncomingText } from './incoming-text';
import { appIconSource } from './platform/app-icons';
import { flushNotebook, onNotebookReloaded } from './platform/sqljs-vocab-db';
import { playClip, playRecorded, prefetchRecorded, recordedReady, recordedUrls, speakIpa, speakText, stopAudio } from './platform/audio';
import {
  applyInsets,
  hasNativeBridge,
  installNativeCallbacks,
  nativeCall,
} from './platform/native';
import { bookPayloadFromPicked, exportBook, importNotebookText } from './platform/notebook-io';
import {
  downloadCatalogPack,
  importUserFile,
  listCatalogStatus,
  markInstalledPacksOnCore,
  packStorageBytes,
  removePack,
  type CatalogStatus,
  type PackStep,
} from './platform/offline';
import { applyPrefsToCore, loadPrefs, savePrefs, type MobilePrefs } from './platform/prefs';
import { startPhoneUpdates } from './platform/updates';
import { updateStatusText, type PhoneUpdateState, type PhoneUpdater } from './app-update';
import * as accountPlatform from './platform/account';
import {
  lookupBody,
  lexiconSenses,
  senseFigureHtml,
  etymologyEntryUrl,
  navHtml,
  notebookBody,
  learnBody,
  type LearnState,
  scanHtml,
  scanOcrPage,
  appBarHtml,
  popupBarHtml,
  settingsBody,
  emptyLibraryState,
  keyPresent,
  type CaptureInfo,
  type LangSide,
  type PickerId,
  type ResultTab,
  type ScanPage,
  type SettingsSection,
  type VoiceStatus,
  MOCK_BAR,
  speedText,
  type Tab,
  type WikiArticle,
  esc,
} from './views';

const root = document.getElementById('app')!;

let tab: Tab = 'lookup';
let settingsSection: SettingsSection = 'capture';
let query = '';
let draft = '';
let looking = false;
let lookupGeneration = 0;
/** Callers waiting on the open lookup's next version (a speaker pressed before its recording came). */
const resultWaiters = new Set<(r: DictionaryResult) => void>();
/** The first clip already handed to the phone's cache, so each update does not ask again. */
let prefetchedClip = '';
/** The speaker waiting for its word's recording, as a selector, so a repaint draws it loading again. */
let loadingSpeaker = '';
/** Presses of the lookup's speaker, so an older press stays silent once a newer one comes. */
let speakPress = 0;
let result: DictionaryResult | null = null;
let saved: VocabEntry | null = null;
let status = '';
let resultTab: ResultTab = 'lexicon';
let langMenu: PickerId | '' = '';
let voice: VoiceStatus | null = null;
let voiceTimer: number | null = null;
let lexiconPos = '';
let lexiconWord = '';
let paintedLexiconWord = '';
let paintedTab: Tab = 'lookup';
let paintedNotebookKey = '';
const tabScroll = new Map<Tab, number>();
let etymologySource = '';
let posJumpLock = false;
let posJumpTimer: number | null = null;
let wiki: WikipediaResult[] = [];
let wikiArticle: WikiArticle | null = null;
let wikiStack: WikiArticle[] = [];
let wikiFetch = 0;
let wikiLoading = false;
let wikiError = '';
let wikiListOnly = false;
let lookupError = '';
let notebook: VocabEntry[] = [];
/** Pictures for the Lexicon's senses, keyed by the word and its sense list. */
let senseImages: { key: string; list: Array<SenseImage | null> } | null = null;

const NOTEBOOK_SORT_KEY = 'phevere.notebookSort';
const RECENT_KEY = 'phevere.recentLookups';
const RECENT_CAP = 30;

function readStore(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStore(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage blocked: the setting lasts this session only */
  }
}

/** Newest first. Lists saved before 2.4 hold bare words, which have no time. */
function loadRecent(): RecentLookup[] {
  try {
    const list = JSON.parse(readStore(RECENT_KEY) || '[]');
    if (!Array.isArray(list)) return [];
    return list
      .map((w: unknown) => (typeof w === 'string' ? { q: w, at: 0 } : { q: String((w as RecentLookup)?.q || ''), at: Number((w as RecentLookup)?.at) || 0 }))
      .filter((w) => w.q.trim())
      .slice(0, RECENT_CAP);
  } catch {
    return [];
  }
}

let notebookSort: 'recent' | 'az' = readStore(NOTEBOOK_SORT_KEY) === 'az' ? 'az' : 'recent';
let recentLookups: RecentLookup[] = loadRecent();

/** Newest first, one entry per word (case-folded), capped. */
function rememberRecent(q: string): void {
  const key = q.trim().toLowerCase();
  if (!key) return;
  recentLookups = [{ q: q.trim(), at: Date.now() }, ...recentLookups.filter((w) => w.q.trim().toLowerCase() !== key)].slice(0, RECENT_CAP);
  writeStore(RECENT_KEY, JSON.stringify(recentLookups));
}

function removeRecent(q: string): void {
  const key = q.trim().toLowerCase();
  if (!key) return;
  const before = recentLookups.slice();
  const next = before.filter((w) => w.q.trim().toLowerCase() !== key);
  if (next.length === before.length) return;
  recentLookups = next;
  writeStore(RECENT_KEY, JSON.stringify(recentLookups));
  toast(t('notebook.list.removedFromRecent'), () => {
    const beforeKeys = new Set(before.map((w) => w.q.trim().toLowerCase()));
    const cur = new Map(recentLookups.map((w) => [w.q.trim().toLowerCase(), w]));
    const added = recentLookups.filter((w) => !beforeKeys.has(w.q.trim().toLowerCase()));
    recentLookups = [...added, ...before.map((b) => cur.get(b.q.trim().toLowerCase()) || b)].slice(0, RECENT_CAP);
    writeStore(RECENT_KEY, JSON.stringify(recentLookups));
    paint();
  });
}

function clearRecent(): void {
  if (!recentLookups.length) return;
  const before = recentLookups.slice();
  recentLookups = [];
  writeStore(RECENT_KEY, '[]');
  toast(t('mobile.lookup.recentCleared'), () => {
    const seen = new Set(recentLookups.map((w) => w.q.trim().toLowerCase()));
    recentLookups = [...recentLookups, ...before.filter((w) => !seen.has(w.q.trim().toLowerCase()))].slice(0, RECENT_CAP);
    writeStore(RECENT_KEY, JSON.stringify(recentLookups));
    paint();
  });
}
let notebookFilter = '';
const NB_VIEW_KEY = 'phevere.notebookView';
const NB_GROUP_KEY = 'phevere.notebookGroup';
const NB_LANG_KEY = 'phevere.wordsLang';
const NB_MAP_KEY = 'phevere.notebookMapKinds';
const NB_GOAL_KEY = 'phevere.reviewGoal';
const NB_CARDS_KEY = 'phevere.notebookCardsLayout';
// Review moved from the Words switcher to the Learn tab; a saved Review view becomes the list.
const savedView = readNotebookView(readStore(NB_VIEW_KEY));
if (savedView.learn) writeStore(NB_VIEW_KEY, savedView.view);
const nbState = {
  view: savedView.view as NotebookView,
  group: (readStore(NB_GROUP_KEY) || 'root') as FamilyGrouping,
  mapKinds: (readStore(NB_MAP_KEY) || 'root,prefix,char').split(',').filter(Boolean) as MorphKind[],
  flipped: new Set<string>(),
  // Expanded or not, per list; a single choice saved by an older version applies to every list.
  cardLayouts: readCardLayouts(readStore(NB_CARDS_KEY)),
  review: null as ReviewState | null,
  goal: Number(readStore(NB_GOAL_KEY)) || 10,
  lang: readStore(NB_LANG_KEY) || 'all',
};
/** Every word, for Review and the Words views; refreshNotebook keeps it equal to the list. */
let reviewPool: VocabEntry[] = [];
let grading = false;
let reviewStarting = false;
/* Learn: Today or Progress, and the answer history Progress draws from (null until loaded). */
const LEARN_PAGE_KEY = 'phevere.learnPage';
let learnPage: LearnPage = readStore(LEARN_PAGE_KEY) === 'progress' ? 'progress' : 'today';
/* Settings → Learn: the countdown and the speaking switch, and whether a microphone is there. */
const LEARN_PREFS_KEY = 'phevere.learnPrefs';
let learnPrefs: LearnPrefs = readLearnPrefs(readStore(LEARN_PREFS_KEY));
let microphone = false;

function saveLearnPrefs(next: Partial<LearnPrefs>): void {
  learnPrefs = { ...learnPrefs, ...next };
  writeStore(LEARN_PREFS_KEY, writeLearnPrefs(learnPrefs));
}

function learnSettingsInput(): LearnSettingsInput {
  const left = wordsState.ctx ? learnListsLeft(wordsState.ctx) : null;
  return {
    goal: nbState.goal,
    books: wbSubs.map((s) => ({
      id: s.bookId,
      title: wordbookMeta(s.bookId)?.title || wbUserBooks.find((b) => b.bookId === s.bookId)?.title || s.bookId,
      goal: s.dailyNew,
      left: left?.books.get(s.bookId),
    })),
    prefs: learnPrefs,
    microphone,
    mineLeft: left?.mine,
    pace: learner?.pace ?? null,
  };
}

/** A goal changed in Settings → Learn: My words' (book empty) or a word book's. A round under way keeps going. */
async function setLearnGoal(book: string, goal: number): Promise<void> {
  if (book) {
    await setWordbookGoal(book, goal);
    await refreshWords();
  } else {
    nbState.goal = goal;
    writeStore(NB_GOAL_KEY, String(goal));
    await setSyncedReviewGoal(goal).catch(() => undefined);
  }
  if (!nbState.review?.started) nbState.review = null;
}
let answerHistory: AnswerRecord[] | null = null;

async function loadAnswerHistory(): Promise<void> {
  try {
    answerHistory = await listAnswerHistory();
  } catch {
    answerHistory = [];
  }
}

/** What the answer history says about the learner, for choosing questions and today's new words; null until loaded. */
let learner: { model: LearnerModel; pace: StudyPace | null } | null = null;

async function loadLearner(): Promise<void> {
  let rows: AnswerRecord[] = [];
  try {
    rows = await listAnswerHistory();
  } catch {
    rows = [];
  }
  answerHistory = rows;
  const now = Date.now();
  learner = { model: learnerModel(rows, now), pace: studyPace(rows, now) };
}

/* Word books: the list the Words tab shows (My words, a book or All books) and its data. */
const WORDS_SCOPE_KEY = 'phevere.wordsScope';
const BOOK_SORT_KEY = 'phevere.bookSort';
function readBookSort(v: string | null): BookSort {
  return v === 'recent' || v === 'az' ? v : 'book';
}
const wbMeaningInFlight = new Set<string>();
const wordsState = {
  scope: (readStore(WORDS_SCOPE_KEY) || 'mine') as WordsScope,
  library: false,
  ctx: null as WordsContext | null,
  limit: BOOK_LIST_PAGE,
  sort: readBookSort(readStore(BOOK_SORT_KEY)),
  /** Book words opened on their brief definition, by lowercase headword. */
  open: new Set<string>(),
  loading: wbMeaningInFlight,
  bookPick: false,
};
let wbSubs: WordbookSub[] = [];
let wbUserBooks: UserBook[] = [];
let wbProgress = new Map<string, BookWordProgress>();
const wbBooks = new Map<string, string[]>();
/* Example sentences for the quiz's gap questions, looked up ahead for words already started. */
const reviewExamples = new Map<string, string[]>();
const reviewSynonyms = new Map<string, string[]>();
const reviewAntonyms = new Map<string, string[]>();
const reviewFamily = new Map<string, string[]>();
const examplesInFlight = new Set<string>();

async function prefetchExamples(wait = false): Promise<void> {
  const r = nbState.review;
  if (!r) return;
  const byId = new Map(scopePool().map((e) => [e.id, e]));
  const lemmas: string[] = [];
  for (let i = r.index + (wait ? 0 : 1); i < r.queue.length && lemmas.length < 3; i++) {
    const e = byId.get(r.queue[i]);
    const key = String(e?.lemma || '').toLowerCase();
    if (!e || !key || reviewExamples.has(key) || examplesInFlight.has(key) || memoryLevel(e) < 1) continue;
    lemmas.push(String(e.lemma));
  }
  const jobs = lemmas.map(async (lemma) => {
    const key = lemma.toLowerCase();
    examplesInFlight.add(key);
    try {
      const res = await dictionaryService.lookup(lemma, prefs.targetLang, dictionaryService.getEnabledSources(), { translationProvider: prefs.translationProvider });
      reviewExamples.set(key, examplesFromResult(res));
      reviewSynonyms.set(key, synonymsFromResult(res));
      reviewAntonyms.set(key, antonymsFromResult(res));
      reviewFamily.set(key, familyFromResult(res));
    } catch {
      /* offline: no gap-fill from examples */
    } finally {
      examplesInFlight.delete(key);
    }
  });
  if (wait) await Promise.all(jobs);
}

function rebuildWordsContext(): void {
  const mine = reviewPool.length >= notebook.length ? reviewPool : notebook;
  wordsState.ctx = buildWordsContext(mine, wbProgress, wbSubs, wbBooks, wbUserBooks);
  const known = ['mine', 'all', 'sources'];
  if (!known.includes(wordsState.scope) && !wbSubs.some((s) => s.bookId === wordsState.scope)) {
    setWordsScope('mine');
  }
  if (wordsState.scope === 'all' && !wbSubs.length) setWordsScope('mine');
}

function setWordsScope(scope: WordsScope): void {
  wordsState.scope = scope;
  wordsState.library = false;
  wordsState.limit = BOOK_LIST_PAGE;
  nbState.review = null;
  writeStore(WORDS_SCOPE_KEY, scope);
}

/** Subscriptions, progress and the words of each subscribed book. */
async function refreshWords(): Promise<void> {
  try {
    wbSubs = await listWordbookSubs();
    wbUserBooks = await listUserBooks();
    wordsState.bookPick = wbUserBooks.some((b) => !b.deleted);
    wbProgress = new Map((await listBookProgress()).map((p) => [p.lemma, p]));
    for (const s of wbSubs) if (!isUserBookId(s.bookId) && !wbBooks.has(s.bookId)) wbBooks.set(s.bookId, await loadWordbook(s.bookId));
    await primeBookLevels(wbSubs.map((s) => s.bookId));
    if (wordsState.scope !== 'mine' && !reviewPool.length) await loadReviewPool();
    rebuildWordsContext();
  } catch (err) {
    console.warn('[words] word books unavailable', err);
  }
}

/** The entries the current scope reviews: My words, or the scope's book words. */
function scopePool(): Array<VocabEntry | ReturnType<typeof bookEntry>> {
  if (wordsState.scope === 'mine' || wordsState.scope === 'sources' || !wordsState.ctx) return reviewPool;
  return scopeEntries(wordsState.scope, wordsState.ctx);
}

/** Looks up a book word's meaning and keeps it with the word's book progress. */
async function fetchBookMeaning(lemma: string): Promise<void> {
  const key = lemma.toLowerCase();
  if (wbMeaningInFlight.has(key)) return;
  wbMeaningInFlight.add(key);
  try {
    let settleResolve: ((r: DictionaryResult) => void) | null = null;
    const settledPromise = new Promise<DictionaryResult>((resolve) => {
      settleResolve = resolve;
    });
    let latest: DictionaryResult | null = null;
    const res = await dictionaryService.lookup(lemma, prefs.targetLang, dictionaryService.getEnabledSources(), {
      translationProvider: prefs.translationProvider,
      skipEtymology: true,
      onUpdate: (updated) => {
        latest = updated;
        if (lookupSettled(updated)) {
          settleResolve?.(updated);
          settleResolve = null;
          const p = vocabPayloadFromResult(updated, lemma);
          const m = { definition: p.definition, reading: p.reading, partOfSpeech: p.partOfSpeech };
          void cacheBookWordMeaning(lemma, m, { replace: true }).then((changed) => {
            if (!changed) return;
            const prev = wbProgress.get(key);
            wbProgress.set(key, { ...(prev || { lemma: key, known: false, updatedAt: 0 }), ...m });
          }).catch(() => undefined);
        }
      },
    });
    let best = latest && lookupSettled(latest) ? latest : res;
    if (!lookupSettled(best)) {
      const waited = await Promise.race([
        settledPromise,
        new Promise<null>((r) => setTimeout(() => r(null), 2500)),
      ]);
      if (waited) best = waited;
    }
    const payload = vocabPayloadFromResult(best, lemma);
    const meaning = { definition: payload.definition, reading: payload.reading, partOfSpeech: payload.partOfSpeech };
    await cacheBookWordMeaning(lemma, meaning, { replace: lookupSettled(best) });
    const prev = wbProgress.get(key);
    wbProgress.set(key, { ...(prev || { lemma: key, known: false, updatedAt: 0 }), ...meaning });
  } catch {
    /* offline: the word is asked as a flash card, and an opened row says it has no definition */
  } finally {
    wbMeaningInFlight.delete(key);
  }
}

/** Looks up the next queued book words that have no meaning yet, so their quiz can ask it. */
async function prefetchMeanings(wait = false): Promise<void> {
  const r = nbState.review;
  if (!r || wordsState.scope === 'mine') return;
  const lemmas = reviewNeedsMeaning(r, scopePool(), wait ? ROUND_WORDS : 4).filter((l) => !wbMeaningInFlight.has(l.toLowerCase()));
  if (!lemmas.length) return;
  const jobs = lemmas.map((lemma) => fetchBookMeaning(lemma));
  const done = Promise.all(jobs).then(() => {
    rebuildWordsContext();
    if (!wait && tab === 'learn' && !nbState.review?.answer) paint();
  });
  if (wait) await done;
}

function startedTodayKey(): string {
  const d = new Date();
  return `phevere.reviewStarted.${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function startedToday(): string[] {
  try {
    const list = JSON.parse(readStore(startedTodayKey()) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
let expandedVocab = new Set<string>();
let prefs: MobilePrefs = loadPrefs();
let packs: CatalogStatus[] = [];
let packMsg = '';
/** Sources, Offline and API keys state that outlives a repaint. */
const lib = emptyLibraryState();
let toastMsg = '';
let toastTimer: number | null = null;
/** What the toast's Undo button does, when it has one. */
let toastUndo: (() => void) | null = null;
let capture: CaptureInfo = { platform: 'web', canDrawOverlays: false };
/** The Android updater in the full app; null on iOS, in the pop-up and in the browser. */
let phoneUpdates: PhoneUpdater | null = null;

/** Settings → About; read when the page first opens. */
let aboutInfo: AboutInfo | null = null;

/** The version the app was built from; the test harness bundles the app without it. */
const BUILT_VERSION: string = typeof __PHEVERE_VERSION__ === 'string' ? __PHEVERE_VERSION__ : '';

/**
 * The installed version: Android asks the package manager (versionName and versionCode);
 * iOS and the browser build use the version the app was built from (apps/mobile/package.json).
 */
async function loadAboutInfo(): Promise<void> {
  let version = BUILT_VERSION;
  let build = '';
  if (capture.platform === 'android' && hasNativeBridge()) {
    try {
      const info = await nativeCall<{ versionName?: string; versionCode?: number }>('updateInfo', {});
      version = info.versionName || version;
      build = info.versionCode ? String(info.versionCode) : '';
    } catch {
      /* the built-in version stands */
    }
  }
  aboutInfo = { version, build: build || undefined, platform: capture.platform, system: systemFromUserAgent(navigator.userAgent) };
}
let accountState: AccountState | null = null;
/** The account sheet is open from the app bar. */
let accountOpen = false;
/** The next paint opens the sheet, so it slides in; later repaints keep it still. */
let accountSheetEntering = false;
/** Delete account is waiting for the server. */
let accountDeleteBusy = false;
/** The account sheet is asking for the email to confirm deletion. */
let accountDeleting = false;

/** Swaps only the app-bar button, so a background sync doesn't reset scroll positions. */
function refreshAccountButton(): void {
  if (stripMode) return;
  const html = accountButtonHtml(accountState, accountOpen);
  const btn = document.querySelector('.hx-account-btn');
  if (btn) {
    if (html) btn.outerHTML = html;
    else btn.remove();
  } else if (html) {
    document.querySelector('.brand-end')?.insertAdjacentHTML('beforeend', html);
  }
}

/** What the app-bar button shows; the bar repaints only when this changes. */
function accountBadgeKey(s: AccountState | null): string {
  if (!s?.configured) return '';
  return [s.user?.email || '', s.user?.name || '', s.syncing, !!s.lastError, s.signingIn].join('|');
}
let scan: ScanPage | null = null;
/** The scan's text laid out for reading, and the view that shows and edits it. */
let scanPage: OcrPage | null = null;
let scanView: OcrView | null = null;
/** Bumped per picture, so a repaint keeps the rendered picture (and its selection) in place. */
let scanId = 0;
type SheetState = 'closed' | 'half' | 'full';
let scanSheet: SheetState = 'closed';

const stripMode = new URLSearchParams(window.location.search).get('mode') === 'strip';
let stripExpanding = false;
let stripCanPin = false;
let stripPinned = false;
if (stripMode) document.documentElement.dataset.mode = 'strip';

const history: string[] = [];
const HISTORY_CAP = 40;
let histIndex = -1;
/* ---------------------------------------------------------------- Back */

/**
 * One history for the system Back (Android's button and gesture, the iPhone's edge swipe), as a
 * browser keeps one for its pages: every move to another place is a step, and Back retraces the
 * steps one at a time. A place is a tab of the bar, the word on Lookup, or the word-book library.
 * Moving to a place from the content (a word opened from a Words row, a card, the map, Learn or
 * a link) is a step; tapping a tab in the bar is not. As in Material's bottom navigation and
 * Android's Navigation library, a bar tab starts the history afresh, so Back from Words, Learn
 * or Settings goes to the start screen.
 * The tabs inside a place (Lookup's Dictionary, Translation and Wikipedia, the Words views,
 * Learn's Today and Progress, the Settings sections) are views of it, not steps: Back leaves the
 * place from whichever was showing, as Android's navigation guidance has it for tabs and view
 * switches, and returns to the one last shown. Whatever is open over a place (a menu, a sheet,
 * the language list, the suggestions, a scan, a review, a Wikipedia article, the map's word
 * panel) closes first. The start screen, Lookup with Recent, is the root: reaching it starts the
 * history afresh, Back with no steps left goes there, and only there does Back leave the app, as
 * Android's predictive back asks. The native shell is told when the page has nothing to go back
 * to, so the system can show its back-to-home preview.
 */
interface Place {
  tab: Tab;
  query: string;
  resultTab: ResultTab;
  settingsSection: SettingsSection;
  nbView: NotebookView;
  library: boolean;
  learnPage: LearnPage;
  /** The lookup trail of the arrows in the bar, and where in it the place was. */
  trail: string[];
  at: number;
  scroll: number;
}
const backStack: Place[] = [];
const BACK_CAP = 60;
let here: Place | null = null;
/**
 * How the next repaint that moves to another place came about. 'quiet' is Back restoring a
 * place, which is not a new step; 'trail' is the bar's back arrow, which takes back the step
 * that led to the current word when it can.
 */
let navMove: 'quiet' | 'trail' | null = null;
/**
 * The bar tab just tapped. As Android's Navigation library does for a bottom bar, choosing a
 * tab drops the history: Back from it goes to the start screen, and from there leaves the app.
 */
let barTab: Tab | null = null;

/** "ob-" and "ob", "can't" and "cant", and "ice cream" and "icecream" stay distinct pages. */
function foldQuery(v: string): string {
  return v
    .trim()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function placeNow(): Place {
  return {
    tab,
    query: query.trim(),
    resultTab,
    settingsSection,
    nbView: nbState.view,
    library: !!wordsState.library,
    learnPage,
    trail: history.slice(),
    at: histIndex,
    scroll: document.scrollingElement?.scrollTop || 0,
  };
}

/** The same place, whichever of its tabs is showing. */
function samePlace(a: Place, b: Place): boolean {
  if (a.tab !== b.tab) return false;
  if (a.tab === 'lookup') return foldQuery(a.query) === foldQuery(b.query);
  if (a.tab === 'notebook') return a.library === b.library;
  return true;
}

/** The start screen: Lookup with no word, which lists Recent. */
function atStart(): boolean {
  return tab === 'lookup' && !scan && !query && !result && !looking;
}

/** Called after every paint: a move to another place becomes a step Back can retrace. */
function notePlace(): void {
  if (stripMode) return;
  const move = navMove;
  navMove = null;
  const now = placeNow();
  if (!here) {
    here = now;
    return;
  }
  const chosen = barTab === now.tab;
  barTab = null;
  if (samePlace(now, here)) {
    // A repaint, or another tab of the same place: Back returns to the tab last shown.
    here = { ...now, scroll: here.scroll };
    return;
  }
  if (chosen || (now.tab === 'lookup' && !now.query)) {
    // The start screen is the root of the history, as Android's start destination is: from
    // there Back leaves the app, however it was reached. A tab chosen in the bar starts afresh
    // too; with no steps, Back goes from it to the start screen.
    backStack.length = 0;
  } else if (move === 'trail') {
    const top = backStack[backStack.length - 1];
    if (top && samePlace(top, now)) backStack.pop();
  } else if (move !== 'quiet') {
    backStack.push(here);
    if (backStack.length > BACK_CAP) backStack.shift();
  }
  here = now;
}

/** Clear Lookup back to its start: no word, Recent listed. Lookups still running are dropped. */
function clearLookup(): void {
  lookupGeneration += 1;
  query = '';
  draft = '';
  looking = false;
  status = '';
  lookupError = '';
  result = null;
  saved = null;
  wiki = [];
  wikiArticle = null;
  wikiStack = [];
  wikiFetch += 1;
  wikiError = '';
  wikiListOnly = false;
  wikiLoading = false;
  resultTab = 'lexicon';
  lexiconPos = '';
  etymologySource = '';
  lexiconWord = '';
}

/** What a tab needs loaded before it shows the latest words, packs or voices. */
async function loadTab(next: Tab): Promise<void> {
  if (next === 'notebook' || next === 'learn') await refreshNotebook();
  // Learn and every Words view but the list work on the whole notebook, not the first page of it.
  if (next === 'learn' || (next === 'notebook' && (nbState.view !== 'list' || wordsState.scope !== 'mine'))) {
    await loadReviewPool();
    rebuildWordsContext();
  }
  if (next === 'settings') {
    await refreshPacks();
    if (settingsSection === 'audio') await refreshVoice();
  }
}

/** Go back to a place from the history, as it was left: its word, its tab and its scroll. */
function restorePlace(p: Place): void {
  // The trail of the bar's arrows: keep the words ahead (Forward) when the place's trail leads here.
  const leads = p.at < history.length && p.trail.slice(0, p.at + 1).every((q, i) => history[i] === q);
  if (!leads) history.splice(0, history.length, ...p.trail);
  histIndex = Math.min(p.at, history.length - 1);
  wordsState.library = p.library;
  // Only the place's own tab comes back: the Words view and Learn's page are kept as settings,
  // and going back to a lookup must not undo a change made on Words or Learn since.
  if (p.tab === 'settings') settingsSection = p.settingsSection;
  if (p.tab === 'notebook' && nbState.view !== p.nbView) {
    nbState.view = p.nbView;
    writeStore(NB_VIEW_KEY, nbState.view);
  }
  if (p.tab === 'learn' && learnPage !== p.learnPage) {
    learnPage = p.learnPage;
    writeStore(LEARN_PAGE_KEY, learnPage);
  }
  const scrollBack = () => {
    if (here && samePlace(here, p)) window.requestAnimationFrame(() => window.scrollTo({ top: p.scroll }));
  };
  if (p.tab === 'lookup' && foldQuery(p.query) !== foldQuery(query)) {
    navMove = 'quiet';
    if (p.query) {
      void lookup(p.query, true, p.resultTab).then(scrollBack);
    } else {
      tab = 'lookup';
      clearLookup();
      paint();
      scrollBack();
    }
    navMove = null;
    return;
  }
  tab = p.tab;
  if (p.tab === 'lookup') resultTab = p.resultTab;
  navMove = 'quiet';
  paint();
  navMove = null;
  scrollBack();
  if (p.tab !== 'lookup') {
    // The tab shows what it had at once and the latest once loaded.
    void loadTab(p.tab).then(() => {
      if (here && samePlace(here, p)) {
        paint();
        scrollBack();
      }
    });
  }
}

/** Whether Back has anything to do in the page, or would leave the app. */
function canGoBack(): boolean {
  if (stripMode) return false;
  return (
    !atStart() ||
    backStack.length > 0 ||
    treeInspectorOpen() ||
    menuOpen() ||
    accountOpen ||
    !!langMenu ||
    !!document.querySelector('dialog[open], form.search .suggest, .sv-menu:not([hidden])')
  );
}

let backShown: boolean | null = null;
let backFrame = 0;
/** Tell the native shell whether Back stays in the page, once the current change settles. */
function syncBack(): void {
  if (backFrame) return;
  backFrame = window.setTimeout(() => {
    backFrame = 0;
    const on = canGoBack();
    if (on === backShown) return;
    backShown = on;
    if (hasNativeBridge()) void nativeCall('setBackEnabled', { on }, 5000).catch(() => undefined);
  }, 0);
}

/**
 * One step back, innermost first; false when there is nothing left and Back should leave the
 * app. It does what the page's own back or close control would.
 */
function goBack(): boolean {
  if (closeTreeInspector()) return true;
  if (menuOpen()) {
    closeMenu();
    return true;
  }
  const svMenu = document.querySelector<HTMLElement>('.sv-menu:not([hidden])');
  if (svMenu) {
    svMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    if (!svMenu.hidden) svMenu.hidden = true;
    return true;
  }
  const sheet = document.querySelector<HTMLDialogElement>('dialog[open]');
  if (sheet) {
    sheet.dispatchEvent(new Event('cancel'));
    if (sheet.open) sheet.close();
    return true;
  }
  if (accountOpen) {
    accountOpen = false;
    accountDeleting = false;
    paint();
    return true;
  }
  if (langMenu) {
    langMenu = '';
    paint();
    return true;
  }
  if (document.querySelector('form.search .suggest')) {
    suggestHeld = true;
    suggestSeq++;
    (document.activeElement as HTMLElement | null)?.blur?.();
    paintSuggest();
    return true;
  }
  if (lib.inspecting) {
    lib.inspecting = null;
    paint();
    return true;
  }
  // The map's word panel, as its own Close does.
  const mapClose = document.querySelector<HTMLElement>('.nbv-map__panel:not([hidden]) [data-map-act="close"]');
  if (mapClose) {
    mapClose.click();
    return true;
  }
  if (scan) {
    if (scanSheet !== 'closed') setScanSheet('closed');
    else {
      scanView?.destroy();
      scanView = null;
      scan = null;
      clearScanPick();
      paint();
    }
    return true;
  }
  if (tab === 'learn' && nbState.review?.started) {
    // As the review's own close: an answer on screen is saved first.
    const r = nbState.review;
    void (r.answer ? commitReview() : Promise.resolve()).then(() => {
      nbState.review = null;
      paint();
    });
    return true;
  }
  // Inside the Wikipedia reader, the article before, then the list of articles.
  if (tab === 'lookup' && wikiCanBack()) {
    void handleAct('wiki-back', root, new Event('back'));
    return true;
  }
  const prev = backStack.pop();
  if (prev) {
    restorePlace(prev);
    return true;
  }
  if (!atStart()) {
    restorePlace({ ...placeNow(), tab: 'lookup', query: '', resultTab: 'lexicon', trail: [], at: -1, scroll: 0 });
    return true;
  }
  return false;
}

function toast(msg: string, undo?: () => void): void {
  toastMsg = msg;
  toastUndo = undo || null;
  paint();
  if (toastTimer) window.clearTimeout(toastTimer);
  // A toast with an action stays long enough to reach it.
  toastTimer = window.setTimeout(() => {
    toastMsg = '';
    toastUndo = null;
    paint();
  }, undo ? 6000 : 2400);
}

function toastHtml(): string {
  if (!toastMsg) return '';
  const action = toastUndo ? `<button type="button" class="toast__action" data-act="toast-undo">${tHtml('common.undo')}</button>` : '';
  return `<div class="toast" role="status"><span class="toast__msg">${esc(toastMsg)}</span>${action}</div>`;
}

type NotifyRoute = { kind: 'incoming' | 'saved' | 'ocr' | 'updates'; word?: string };

function postOsNotify(kind: 'incoming' | 'saved' | 'ocr', title: string, body: string, word?: string): void {
  if (!hasNativeBridge()) return;
  if (kind === 'incoming' && !prefs.notifyIncoming) return;
  if (kind === 'saved' && !prefs.notifySaved) return;
  if (kind === 'ocr' && !prefs.notifyOcr) return;
  if (kind === 'incoming' && !stripMode && document.visibilityState === 'visible') return;
  const route: NotifyRoute = word ? { kind, word } : { kind };
  void nativeCall('notify', { title, body, route }).catch(() => undefined);
}

/** Handles a tap on an OS notification without re-posting notifications. */
async function handleNotifyRoute(route: NotifyRoute | null | undefined): Promise<void> {
  if (!route || typeof route !== 'object') return;
  accountOpen = false;
  if (route.kind !== 'ocr' && scan) {
    scanView?.destroy();
    scanView = null;
    scan = null;
    scanSheet = 'closed';
    clearScanPick();
  }
  const word = typeof route.word === 'string' ? route.word.trim() : '';
  switch (route.kind) {
    case 'incoming':
      tab = 'lookup';
      if (word) {
        resetTrail();
        await lookup(word);
      } else {
        paint();
      }
      return;
    case 'saved':
      tab = 'notebook';
      barTab = 'notebook';
      await loadTab('notebook');
      if (word) {
        const hit = notebook.find((e) => String(e.lemma || '').toLowerCase() === word.toLowerCase());
        if (hit) {
          nbState.view = 'list';
          wordsState.scope = 'mine';
          wordsState.library = false;
          expandedVocab.add(hit.id);
        } else {
          tab = 'lookup';
          await lookup(word);
          return;
        }
      }
      paint();
      return;
    case 'ocr':
      tab = 'lookup';
      if (scan) {
        paint();
      } else {
        paint();
        await runOcr();
      }
      return;
    case 'updates':
      tab = 'settings';
      barTab = 'settings';
      settingsSection = 'about';
      if (!aboutInfo) await loadAboutInfo();
      paint();
      return;
    default:
      return;
  }
}

function lookupPaneHtml(): string {
  const langs = dictionaryService.getSupportedLanguages();
  return lookupBody({
    looking,
    status,
    result,
    saved,
    resultTab,
    langs,
    sourceLang: prefs.sourceLang,
    targetLang: prefs.targetLang,
    langMenu,
    recentLangs: prefs.recentLangs || [],
    wiki,
    wikiLang: wikiLanguage(),
    wikiArticle,
    wikiLoading,
    wikiError,
    lexiconPos,
    etymologySource,
    query,
    error: lookupError,
    recent: recentLookups,
    savedFor: (q) => savedForSpelling(notebook, q),
    headTools: !stripMode,
    bookPick: wordsState.bookPick,
    saveWord: result ? saveLemma(result) : undefined,
    // An empty list (pictures off, or a word part) keeps no picture boxes; null means loading.
    senseImages: prefs.senseImages === false || (result && morphemeOf(result)) ? [] : currentSenseImages(),
    ownWords: morphemeOf(result) ? ownWords() : undefined,
  });
}

/**
 * Saved words and the words of followed books, for a word part's "my words". Built again only
 * when the notebook or the books change, so the part page's sections stay cached across paints.
 */
let ownWordsMemo: { sig: string; words: { mine: string[]; books: string[] } } | null = null;
function ownWords(): { mine: string[]; books: string[] } {
  const bookWords = wbSubs.map((s) => wbBooks.get(s.bookId)?.length || 0).join(',');
  const sig = `${notebook.length}|${notebook[0]?.lemma || ''}|${bookWords}|${wbUserBooks.map((b) => b.words?.length || 0).join(',')}`;
  if (ownWordsMemo?.sig === sig) return ownWordsMemo.words;
  const words = {
    mine: notebook.map((e) => e.lemma),
    books: [...wbSubs.flatMap((s) => wbBooks.get(s.bookId) || []), ...wbUserBooks.flatMap((b) => b.words || [])],
  };
  ownWordsMemo = { sig, words };
  return words;
}

function senseKey(r: DictionaryResult | null): string {
  if (!r) return '';
  return `${r.word || ''}\n${lexiconSenses(r).map((d) => `${d.partOfSpeech || ''}|${d.meaning || ''}`).join('\n')}`;
}

function currentSenseImages(): Array<SenseImage | null> | null {
  if (prefs.senseImages === false || !senseImages || !result) return null;
  return senseImages.key === senseKey(result) ? senseImages.list : null;
}

/**
 * Puts loaded pictures into the painted Lexicon without repainting it (scroll stays put): into
 * the box kept for them when there is one. When the search is over (`final`), boxes that got no
 * picture are removed.
 */
function placeSenseFigures(final = false): void {
  const list = currentSenseImages();
  if (!list) return;
  // Pictures arrive in steps, and a later step can move a picture to the sense it fits better, so
  // the figures follow the latest list. A placeholder waits until the last step.
  list.forEach((img, i) => {
    const body = root.querySelector(`.definition-item[data-sense="${i}"] .definition-sense-body`);
    if (!body) return;
    const present = body.querySelector('.sense-figure');
    const pending = !!present && present.classList.contains('is-pending');
    if (!img) {
      if (present && !pending) present.remove();
      return;
    }
    if (present && !pending && present.querySelector('[data-page]')?.getAttribute('data-page') === img.pageUrl) return;
    if (present) present.outerHTML = senseFigureHtml(img, i);
    else body.insertAdjacentHTML('afterbegin', senseFigureHtml(img, i));
  });
  if (final) root.querySelectorAll('.sense-figure.is-pending').forEach((el) => el.remove());
  showSenseFigures();
}

/**
 * Shows each sense picture once its bytes are here (picture-load.ts): the box stays blank until
 * then, a failed request is asked again, and a picture that never comes gives its place back.
 */
function showSenseFigures(): void {
  hydratePictures(root, {
    onLoad: (img) => img.parentElement?.classList.add('is-loaded'),
    onFail: (img) => img.closest('figure')?.remove(),
  });
}

/**
 * Opens connections to the hosts that serve the pictures when a word is submitted, so the first
 * thumbnail does not wait for a handshake: thumbnails come from thumb.wikimedia.org, the larger
 * view from upload.wikimedia.org. The hints go in again for each lookup: the WebView drops a
 * preconnected socket that stays unused for about ten seconds.
 */
function warmPictureHost(): void {
  // Only a hint: a lookup goes on without it.
  try {
    for (const host of ['thumb', 'upload']) {
      document.getElementById(`pictureHostHint-${host}`)?.remove();
      const link = document.createElement('link');
      link.id = `pictureHostHint-${host}`;
      link.rel = 'preconnect';
      link.href = `https://${host}.wikimedia.org`;
      document.head.appendChild(link);
    }
  } catch {
    /* no document head */
  }
}

/** Fetches pictures after the text has painted; a stale lookup's pictures are dropped. */
let senseImagesPending = '';

async function loadSenseImages(generation: number): Promise<void> {
  // A prefix or a root has no picture: one found for "shine" would illustrate the word, not the part.
  if (prefs.senseImages === false || !result || morphemeOf(result)) return;
  const key = senseKey(result);
  if (senseImages?.key === key || senseImagesPending === key) return;
  const senses = lexiconSenses(result);
  if (!senses.length) return;
  senseImagesPending = key;
  try {
    const list = await fetchSenseImages(
      result.word || query,
      senses.map((d) => ({ meaning: d.meaning, partOfSpeech: d.partOfSpeech, frequency: d.frequency })),
      {
        lang: result.detectedLanguage || 'en',
        // The first pictures go in while the slower steps look for the rest.
        onUpdate: (partial) => {
          if (generation !== lookupGeneration) return;
          senseImages = { key, list: partial };
          placeSenseFigures();
        },
      },
    );
    if (generation !== lookupGeneration) return;
    senseImages = { key, list };
    placeSenseFigures(true);
  } finally {
    if (senseImagesPending === key) senseImagesPending = '';
  }
  // The result may have been replaced (a late source) while the pictures loaded.
  if (generation === lookupGeneration && result && senseKey(result) !== key) void loadSenseImages(generation);
}

/** Repaint the page, and note a move to another place for Back. */
function paint(): void {
  paintPage();
  notePlace();
  syncBack();
}

function paintPage(): void {
  document.documentElement.dataset.popup = prefs.floatingStrip ? 'floating' : 'half';
  document.documentElement.dataset.notify = capture.platform === 'ios' ? 'ios' : 'android';
  document.documentElement.dataset.platform = capture.platform;
  if (settingsSection === 'notifications' && capture.platform === 'web') settingsSection = 'capture';
  const canBack = histIndex > 0;
  const canFwd = histIndex >= 0 && histIndex < history.length - 1;
  const live = document.getElementById('q') as HTMLInputElement | null;
  const keepFocus = !!(live && document.activeElement === live);
  const caret = keepFocus ? live!.selectionStart : null;
  if (keepFocus) draft = live!.value;
  const nbqLive = document.getElementById('nbq') as HTMLInputElement | null;
  const keepNbq = !!(nbqLive && document.activeElement === nbqLive);
  const nbqCaret = keepNbq ? nbqLive!.selectionStart : null;
  if (keepNbq) notebookFilter = nbqLive!.value;
  const deleteLive = document.getElementById('account-delete-email') as HTMLInputElement | null;
  const typedDelete = deleteLive?.value || '';
  const keepDelete = !!(deleteLive && document.activeElement === deleteLive);
  const deleteCaret = keepDelete ? deleteLive!.selectionStart : null;
  const entering = accountSheetEntering;
  accountSheetEntering = false;
  const settingsTabsScroll = document.querySelector<HTMLElement>('.settings-tabs')?.scrollLeft ?? 0;
  const notebookKey = `${wordsState.scope}|${wordsState.library ? 1 : 0}|${nbState.view}|${nbState.lang}|${notebookSort}|${wordsState.sort}|${notebookFilter}`;
  const prevPageScroll =
    paintedTab === tab && tab === 'notebook' && notebookKey === paintedNotebookKey
      ? (document.scrollingElement?.scrollTop ?? window.scrollY ?? 0)
      : 0;
  const prevLexPanel = document.querySelector<HTMLElement>('.lexicon-pos-panel');
  const prevLexScroll =
    prevLexPanel && tab === 'lookup' && resultTab === 'lexicon' && !!lexiconWord && lexiconWord === paintedLexiconWord
      ? prevLexPanel.scrollTop
      : null;
  const prevWikiFrame = document.getElementById('wiki-frame') as HTMLIFrameElement | null;
  if (prevWikiFrame && wikiArticle?.url) {
    try {
      const y = prevWikiFrame.contentWindow?.scrollY ?? prevWikiFrame.contentDocument?.documentElement?.scrollTop ?? 0;
      if (y > 0) wikiScrollMemory = { url: wikiArticle.url, y };
    } catch {
      /* cross-origin */
    }
  }
  const hit = lookupPaneHtml();
  if (tab === 'lookup' && scan) {
    paintScan(scan, hit);
    return;
  }
  const body =
    tab === 'notebook'
      ? notebookBody(notebook, notebookSort, notebookFilter, expandedVocab, { ...nbState, pool: reviewPool }, wordsState)
      : tab === 'learn'
        ? learnBody(learnViewState(), wordsState.scope === 'sources' ? { ...wordsState, scope: 'mine' } : wordsState)
        : tab === 'settings'
        ? settingsBody(
            prefs,
            dictionaryService.getSourceStats().sources,
            packs,
            packMsg,
            capture,
            settingsSection,
            voice,
            lib,
            phoneUpdates?.state() ?? null,
            learnSettingsInput(),
            aboutInfo || { version: BUILT_VERSION, platform: capture.platform },
          )
        : hit;
  const lexiconFill = tab === 'lookup' && resultTab === 'lexicon' && !!result;
  root.innerHTML = `
    <div class="shell${tab === 'settings' ? ' shell-settings' : ''}${lexiconFill ? ' shell-lexicon' : ''}${resultTab === 'wikipedia' && wikiArticle ? ' shell-wiki' : ''}">
      ${stripMode ? popupBarHtml(canBack || wikiCanBack(), canFwd, !!query, stripCanPin, stripPinned) : appBarHtml(tab, draft, canBack, canFwd, accountButtonHtml(accountState, accountOpen))}
      <main class="page">${body}</main>
    </div>
    ${stripMode ? '' : navHtml(tab)}
    ${!stripMode && accountOpen && accountState?.configured ? `<div class="sheet-scrim${entering ? ' is-entering' : ''}" data-act="account-close"></div>
    <section class="account-sheet${entering ? ' is-entering' : ''}" role="dialog" aria-modal="true" aria-label="${tHtml('mobile.account.sheet')}">
      <span class="account-sheet__grip" aria-hidden="true"></span>
      ${accountPanelHtml(accountState, { deleting: accountDeleting, device: 'phone' })}
    </section>` : ''}
    ${toastHtml()}`;
  markSpeakersLoading(loadingSpeaker, true);
  const q = document.getElementById('q') as HTMLInputElement | null;
  if (keepFocus && q) {
    q.focus();
    if (typeof caret === 'number') q.setSelectionRange(caret, caret);
    paintSuggest();
  }
  const nbq = document.getElementById('nbq') as HTMLInputElement | null;
  if (keepNbq && nbq) {
    nbq.focus();
    if (typeof nbqCaret === 'number') nbq.setSelectionRange(nbqCaret, nbqCaret);
  }
  const deleteInput = document.getElementById('account-delete-email') as HTMLInputElement | null;
  if (deleteInput && typedDelete) {
    deleteInput.value = typedDelete;
    const confirm = document.querySelector<HTMLButtonElement>('[data-act="account-delete-confirm"]');
    if (confirm) confirm.disabled = accountDeleteBusy || !deleteEmailMatches(accountState, typedDelete);
  }
  if (deleteInput && keepDelete) {
    deleteInput.focus();
    if (typeof deleteCaret === 'number') deleteInput.setSelectionRange(deleteCaret, deleteCaret);
  }
  paintedLexiconWord = lexiconFill ? lexiconWord : '';
  paintedTab = tab;
  if (tab === 'notebook') paintedNotebookKey = notebookKey;
  bindLexiconPane(prevLexScroll);
  syncIpaVarThumbs(root);
  showSenseFigures();
  bindWikiReader();
  bindMockBar();
  const uiLanguage = document.getElementById(UI_LANGUAGE_SELECT_ID) as HTMLSelectElement | null;
  if (uiLanguage) enhanceSelect(uiLanguage);
  bindAzRail();
  // A repaint replaces the map's element; release the old 3D renderer straight away.
  disposeNotebookMaps(true);
  if (tab === 'notebook' || tab === 'learn') revealWordsScope();
  if (tab === 'settings') revealSettingsTab(settingsTabsScroll);
  if (tab === 'notebook') {
    bindNotebookViews();
    if (prevPageScroll > 0) window.scrollTo?.({ top: prevPageScroll });
  }
  if (tab === 'learn') bindLearn();
  lib.inspectorEntering = false;
  if (lib.highlightKey && tab === 'settings' && settingsSection === 'api') {
    const card = document.querySelector(`.sv-key[data-provider="${CSS.escape(lib.highlightKey)}"]`);
    card?.scrollIntoView({ block: 'center' });
    lib.highlightKey = '';
  }
}

/** The Learn tab's state, starting today's session for the chosen list when there is none. */
function learnViewState(): LearnState {
  const pace = learner?.pace ?? null;
  const mineStarted = answerHistory ? mineStartedTodayFromHistory(answerHistory, reviewPool) : startedToday().length;
  if (!nbState.review && wordsState.ctx) {
    nbState.review = startScopeReview(wordsState.scope, wordsState.ctx, {
      mineGoal: nbState.goal,
      mineStartedToday: mineStarted,
      pace,
      history: answerHistory,
    });
  }
  if (!nbState.review && reviewPool.length) nbState.review = startReview(reviewPool, nbState.goal, Date.now(), mineStarted, pace);
  return {
    review: nbState.review || startReview([], nbState.goal),
    goal: nbState.goal,
    pool: reviewPool,
    reviewOptions: {
      audio: prefs.audioEnabled !== false,
      preview: previewReview,
      formatGap: formatReviewGap,
      examples: (lemma) => reviewExamples.get(lemma.toLowerCase()),
      synonyms: (lemma) => reviewSynonyms.get(lemma.toLowerCase()),
      antonyms: (lemma) => reviewAntonyms.get(lemma.toLowerCase()),
      family: (lemma) => reviewFamily.get(lemma.toLowerCase()),
      learner: learner?.model ?? null,
      pace,
      learnPrefs,
      microphone,
    },
    page: learnPage,
    history: answerHistory,
  };
}

async function loadReviewPool(): Promise<void> {
  try {
    reviewPool = await listVocab(100_000);
  } catch {
    reviewPool = notebook;
  }
}

function bindNotebookViews(): void {
  const page = document.querySelector('.nbv-body');
  if (!page) return;
  attachNotebookMap(page);
  attachFamilies(page);
  if (nbState.view === 'families') {
    // Families groups the whole notebook (the review pool), not just the list's first page.
    const words = reviewPool.length > notebook.length ? reviewPool : notebook;
    traceNotebookFamilies(
      words.map((e) => String(e.lemma || '')),
      () => document.querySelector('.nbv-body'),
      () => {
        if (tab === 'notebook' && nbState.view === 'families' && !document.querySelector('.nbv-body details[open]')) paint();
      },
    );
  }
  const fillImages = () => {
    if (prefs.senseImages !== false) {
      fillWordImages(page, (lemma, lang, gloss, pos, onPicture, signal, again, senses) =>
        fetchWordImage(lemma, { lang, gloss, pos, senses, onUpdate: onPicture, signal, again }),
      );
    }
  };
  attachCardTable(page, {
    onLayout: (layout, list) => {
      nbState.cardLayouts = withCardLayout(nbState.cardLayouts, list || 'mine', layout);
      writeStore(NB_CARDS_KEY, JSON.stringify(nbState.cardLayouts));
    },
    onCards: fillImages,
  });
  fillImages();
}

function bindLearn(): void {
  const page = document.querySelector<HTMLElement>('.lrn-body');
  if (!page) return;
  attachLearnCharts(page);
  if (learnPage === 'progress') {
    if (!answerHistory) void loadAnswerHistory().then(() => tab === 'learn' && learnPage === 'progress' && paint());
    return;
  }
  if (prefs.senseImages !== false) {
    fillWordImages(page, (lemma, lang, gloss, pos, onPicture, signal, again, senses) =>
      fetchWordImage(lemma, { lang, gloss, pos, senses, onUpdate: onPicture, signal, again }),
    );
  }
  focusReview(page);
  void prefetchMeanings();
  void prefetchExamples();
  prefetchReviewRecordings();
  // Today's plan waits for nothing; once the learner and synced history are loaded, a session not yet started plans again.
  if (!learner || !answerHistory) {
    void loadLearner().then(() => {
      if (nbState.review && !nbState.review.started) nbState.review = null;
      if (tab === 'learn' && learnPage === 'today') paint();
    });
  }
}

/** Keeps the chosen list (or Add a word book) visible in the scrolling switcher. */
function revealWordsScope(): void {
  const chip = document.querySelector<HTMLElement>('.wb-scope.is-active');
  const bar = chip?.parentElement;
  if (!chip || !bar) return;
  const left = chip.offsetLeft - bar.offsetLeft;
  if (left < bar.scrollLeft || left + chip.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = left - 16;
}

/** Settings tabs scroll on a narrow phone: keep where the row was, and bring the open tab into view. */
function revealSettingsTab(scrollLeft: number): void {
  const bar = document.querySelector<HTMLElement>('.settings-tabs');
  const tab = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!bar || !tab) return;
  bar.scrollLeft = scrollLeft;
  const b = bar.getBoundingClientRect();
  const target = tab.getBoundingClientRect();
  const pad = 4;
  if (target.left - pad < b.left) bar.scrollLeft -= b.left - target.left + pad;
  else if (target.right + pad > b.right) bar.scrollLeft += target.right - b.right + pad;
}

/** After a Review paint: the answer box gets the cursor, a listening question plays once. */
let reviewAutoplayed = '';
function focusReview(page: HTMLElement): void {
  const input = page.querySelector<HTMLInputElement>('#nbv-answer');
  if (input) {
    input.focus();
    // After a Hint the box holds the letters shown so far; typing goes on after them.
    input.setSelectionRange(input.value.length, input.value.length);
  }
  // Settings → Learn: the countdown on a choice question, answered as not known when it runs out.
  armCountdown(nbState.review, learnPrefs.countdown, () => tab === 'learn' && learnPage === 'today', () => paint());
  // A new question starts with its progress bar and instruction below the sticky app bar.
  revealQuestion(page, document.querySelector('.top'));
  // After an answer, keep Continue (and the grade line below it) clear of the top and bottom bars.
  const actions = page.querySelector<HTMLElement>('.nbv-quiz__actions');
  if (actions) {
    const topEdge = document.querySelector('.top')?.getBoundingClientRect().bottom ?? 0;
    const navEl = document.querySelector('.nav');
    const bottomEdge = navEl ? navEl.getBoundingClientRect().top : window.innerHeight;
    const r = actions.getBoundingClientRect();
    if (r.top < topEdge + 8 || r.bottom > bottomEdge - 8) {
      actions.scrollIntoView({ block: 'center' });
    }
  } else {
    page.querySelector<HTMLElement>('.nbv-quiz__grade')?.scrollIntoView({ block: 'nearest' });
  }
  const listen = page.querySelector<HTMLElement>('[data-autoplay]');
  const key = listen && nbState.review ? `${nbState.review.index}:${listen.dataset.autoplay}` : '';
  if (!listen || key === reviewAutoplayed || !prefs.audioEnabled) return;
  reviewAutoplayed = key;
  const btn = listen.querySelector<HTMLElement>('[data-act="nb-play"]');
  if (!btn) return;
  const word = listen.dataset.autoplay || '';
  const played = playLemma(word, btn, btn.dataset.lang);
  void pulseSpeak(btn, played);
  // A listening question's countdown starts once its word has played or failed to.
  void played.catch(() => undefined).then(() => {
    if (markHeard(nbState.review, word)) paint();
  });
}

function answerCurrentReview(input: { choice?: number; typed?: string; knew?: boolean }): void {
  if (!nbState.review || !answerReview(nbState.review, input)) return;
  paint();
}

/**
 * After a letter tile is placed or taken back the row is redrawn; the focus goes to the next
 * letter left (or the word built), so a keyboard or screen reader carries on from there.
 */
function refocusTile(): void {
  if (nbState.review?.answer) return;
  const next = document.querySelector<HTMLElement>('.nbv-tiles__bank button.nbv-tile') || document.querySelector<HTMLElement>('.nbv-tiles__built button.nbv-tile');
  next?.focus({ preventScroll: true });
}

/** Saves the answered question's grade and moves to the next one. */
async function commitReview(): Promise<void> {
  const r = nbState.review;
  const q = r?.question;
  const a = r?.answer;
  if (!r || !q || !a || grading) return;
  grading = true;
  const entry = reviewPool.find((e) => e.id === q.id);
  if (entry && isNewWord(entry)) {
    writeStore(startedTodayKey(), JSON.stringify([...new Set([...startedToday(), q.id])]));
  }
  let updated: VocabEntry | ReturnType<typeof bookEntry> | null = null;
  const details = reviewAnswerDetails(r, wordsState.scope, wordsState.ctx);
  try {
    if (isBookOnlyId(q.id)) {
      // A book word that is not in My words: progress goes to the book_words table.
      const p = await reviewBookWord(q.lemma, a.grade, Date.now(), details);
      wbProgress.set(p.lemma, p);
      rebuildWordsContext();
      updated = wordsState.ctx ? bookEntry(q.lemma, wordsState.ctx) : null;
    } else {
      const saved = await reviewVocab(q.id, a.grade, Date.now(), details);
      updated = saved;
      if (saved) {
        notebook = notebook.map((e) => (e.id === q.id ? saved : e));
        reviewPool = reviewPool.map((e) => (e.id === q.id ? saved : e));
        rebuildWordsContext();
      }
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
  advanceReview(r, updated);
  // The word of the question just left stops, and one still loading never plays over the next.
  sayLemma?.cancel();
  // Today's answers count against the learner's usual day, so the next round plans fewer new words.
  if (learner?.pace) learner.pace.answersToday = (learner.pace.answersToday || 0) + 1;
  answerHistory = null;
  grading = false;
  paint();
}

let wikiScrollMemory: { url: string; y: number } | null = null;
const reviewRecordingsPrefetched = new Set<string>();
function prefetchReviewRecordings(): void {
  const r = nbState.review;
  if (!r || !prefs.audioEnabled) return;
  const byId = new Map(scopePool().map((e) => [e.id, e]));
  for (let i = r.index; i < Math.min(r.queue.length, r.index + 4); i++) {
    const lemma = String(byId.get(r.queue[i])?.lemma || '').trim();
    const key = lemma.toLowerCase();
    if (!key || lemma.split(/\s+/).length >= 4 || reviewRecordingsPrefetched.has(key)) continue;
    reviewRecordingsPrefetched.add(key);
    if (reviewRecordingsPrefetched.size > 200) reviewRecordingsPrefetched.clear();
    void dictionaryService
      .lookup(lemma, prefs.targetLang, dictionaryService.getEnabledSources(), {
        skipEtymology: true,
        onUpdate: (updated) => prefetchRecorded(updated),
      })
      .then((res) => prefetchRecorded(res))
      .catch(() => undefined);
  }
}

function wikiLanguage(): string {
  const lang = (result?.detectedLanguage || prefs.wikiLang || 'en').toLowerCase().split('-')[0];
  return /^[a-z]{2,3}$/.test(lang) && lang !== 'auto' ? lang : 'en';
}

async function loadWikiHits(term: string): Promise<void> {
  const generation = lookupGeneration;
  wikiLoading = true;
  wikiError = '';
  try {
    const lang = wikiLanguage();
    let hits = (await wikipediaService.searchHits(term, lang, 5)).results || [];
    if (!hits.length && lang !== 'en') {
      hits = (await wikipediaService.searchHits(term, 'en', 5)).results || [];
    }
    if (generation !== lookupGeneration) return;
    wiki = hits;
  } catch (err) {
    if (generation !== lookupGeneration) return;
    wiki = [];
    wikiError = err instanceof Error ? err.message : String(err);
  } finally {
    if (generation === lookupGeneration) wikiLoading = false;
  }
}

function titleMatchesQuery(title: string): boolean {
  const a = title.replace(/_/g, ' ').trim().toLowerCase();
  const b = (result?.word || query).replace(/_/g, ' ').trim().toLowerCase();
  return !!a && a === b;
}

async function maybeAutoOpenWiki(): Promise<void> {
  if (wikiListOnly || wikiArticle || !wiki.length) return;
  const exact = wiki.find((w) => titleMatchesQuery(w.title));
  const item = wiki.length === 1 ? wiki[0] : exact;
  if (item) await openWikiArticle(item);
}

async function openWikiArticle(item: WikipediaResult, fromReader = false): Promise<void> {
  const lang = item.language || wikiLanguage();
  if (fromReader && wikiArticle?.html) wikiStack.push(wikiArticle);
  else if (!fromReader) wikiStack = [];
  const token = ++wikiFetch;
  wikiArticle = { title: item.title, url: item.url, html: '', lang };
  wikiLoading = true;
  wikiError = '';
  paint();
  try {
    const html = await wikipediaService.fetchArticleHtml(item.title, lang);
    if (token !== wikiFetch) return;
    wikiArticle = { title: item.title, url: item.url, html, lang };
  } catch (err) {
    if (token !== wikiFetch) return;
    wikiError = err instanceof Error ? err.message : String(err);
  } finally {
    if (token !== wikiFetch) return;
    wikiLoading = false;
    paint();
  }
}

const WIKI_RESERVED_NS = new Set([
  'file',
  'image',
  'special',
  'help',
  'wikipedia',
  'template',
  'category',
  'mediawiki',
  'portal',
  'draft',
  'module',
  'timedtext',
  'user',
  'talk',
  'wt',
  'media',
]);

function wikiLangFromHost(host: string): string | null {
  const m = host.match(/^([a-z0-9.-]+)\.wikipedia\.org$/i);
  if (!m) return null;
  const sub = m[1].toLowerCase();
  if (sub === 'www' || sub === 'm') return 'en';
  return sub.split('.')[0] || null;
}

function openExternal(url: string): void {
  if (hasNativeBridge()) void nativeCall('openUrl', { url });
  else window.open(url, '_blank');
}

function scrollWikiHash(doc: Document, hash: string): void {
  const id = decodeURIComponent(hash.replace(/^#/, ''));
  if (!id) return;
  const el = doc.getElementById(id) || doc.getElementsByName(id)[0];
  el?.scrollIntoView({ block: 'start' });
}

function bindWikiReader(): void {
  const frame = document.getElementById('wiki-frame') as HTMLIFrameElement | null;
  if (!frame || !wikiArticle?.html) return;
  const article = wikiArticle;
  const base = `https://${article.lang || wikiLanguage()}.wikipedia.org/wiki/${encodeURIComponent(article.title.replace(/ /g, '_'))}`;
  let bound = false;
  const onReady = (): void => {
    if (bound) return;
    const doc = frame.contentDocument;
    if (!doc) return;
    bound = true;
    if (wikiScrollMemory && wikiScrollMemory.url === article.url && wikiScrollMemory.y > 0) {
      const y = wikiScrollMemory.y;
      wikiScrollMemory = null;
      frame.contentWindow?.scrollTo(0, y);
    }
    doc.addEventListener('click', (ev) => {
      const a = (ev.target as HTMLElement | null)?.closest?.('a');
      if (!a) return;
      const raw = a.getAttribute('href') || '';
      if (!raw || raw.toLowerCase().startsWith('javascript:')) {
        ev.preventDefault();
        return;
      }
      if (raw.startsWith('#')) {
        ev.preventDefault();
        scrollWikiHash(doc, raw);
        return;
      }
      let abs: URL;
      try {
        abs = new URL(raw, base);
      } catch {
        ev.preventDefault();
        return;
      }
      if (abs.protocol !== 'http:' && abs.protocol !== 'https:') {
        ev.preventDefault();
        return;
      }
      try {
        const cur = new URL(article.url);
        if (abs.origin === cur.origin && abs.pathname === cur.pathname && abs.hash) {
          ev.preventDefault();
          scrollWikiHash(doc, abs.hash);
          return;
        }
      } catch {
        /* ignore */
      }
      const lang = wikiLangFromHost(abs.hostname);
      const pathMatch = abs.pathname.match(/^\/wiki\/([^/]+)$/);
      if (lang && pathMatch) {
        const title = decodeURIComponent(pathMatch[1].replace(/_/g, ' '));
        const ns = title.includes(':') ? title.split(':')[0] : '';
        if (ns && WIKI_RESERVED_NS.has(ns.toLowerCase())) {
          ev.preventDefault();
          openExternal(abs.toString());
          return;
        }
        ev.preventDefault();
        void openWikiArticle(
          { title, extract: '', url: abs.toString(), language: lang, pageId: 0 },
          true,
        );
        return;
      }
      ev.preventDefault();
      openExternal(abs.toString());
    });
  };
  frame.addEventListener('load', onReady, { once: true });
  frame.srcdoc = article.html;
  if (frame.contentDocument?.readyState === 'complete' && frame.contentDocument.body?.childNodes.length) {
    onReady();
  }
}

async function refreshNotebook(): Promise<void> {
  try {
    // Every word: the list, its search and count, and the saved marks in books all need them.
    notebook = await listVocab(100_000);
    reviewPool = notebook;
  } catch (err) {
    status = err instanceof Error ? err.message : String(err);
  }
  await refreshWords();
}

async function syncLocalReviewGoalFromDb(): Promise<void> {
  try {
    const synced = await getSyncedReviewGoal();
    if (synced && Number.isFinite(synced.goal) && synced.goal > 0 && synced.goal !== nbState.goal) {
      nbState.goal = synced.goal;
      writeStore(NB_GOAL_KEY, String(synced.goal));
    }
  } catch {
    /* ignore */
  }
}

/** The notebook changed under this page (a sync, or a save in the other page). */
async function showNotebookChange(): Promise<void> {
  await syncLocalReviewGoalFromDb();
  if (nbState.review && !nbState.review.started) nbState.review = null;
  learner = null;
  answerHistory = null;
  await refreshNotebook();
  if (tab === 'learn') {
    await loadReviewPool();
    rebuildWordsContext();
  }
  const shown = result;
  if (shown) {
    const now = await findByLemma(saveLemma(shown), shown.detectedLanguage).catch(() => saved);
    // A newer lookup finds its own saved state.
    if (result === shown) {
      const changed = (now?.id || null) !== (saved?.id || null);
      saved = now;
      if (changed && tab === 'lookup') paint();
    }
  }
  if (tab === 'notebook' || tab === 'learn') paint();
}

async function refreshPacks(): Promise<void> {
  try {
    packs = await listCatalogStatus();
    await markInstalledPacksOnCore(prefs.sources);
  } catch {
    packs = [];
  }
}

/**
 * Looks a word up. `lang` asks for one language's entry (the entry's language switch); without
 * it the source language set in Settings, or detection, decides.
 */
async function lookup(raw: string, fromHist = false, keepTab?: ResultTab, lang?: string): Promise<void> {
  const q = extractLookupQuery(raw);
  if (!q) return;
  const generation = ++lookupGeneration;
  query = q;
  draft = q;
  tab = 'lookup';
  looking = true;
  status = '';
  lookupError = '';
  result = null;
  saved = null;
  wiki = [];
  wikiArticle = null;
  wikiStack = [];
  wikiFetch += 1;
  wikiError = '';
  wikiListOnly = false;
  wikiLoading = false;
  resultTab = keepTab || 'lexicon';
  lexiconPos = '';
  etymologySource = '';
  lexiconWord = q;
  if (!fromHist) {
    rememberLookup(q);
    rememberRecent(q);
  }
  paint();
  // The word's pictures are gathered while the dictionaries answer, apart from the senses.
  if (prefs.senseImages !== false) {
    prefetchSenseImages(q, { lang: lang || (prefs.sourceLang === 'auto' ? 'en' : prefs.sourceLang) });
    warmPictureHost();
  }
  const enabled = dictionaryService.getEnabledSources();
  const readingWikiArticle = () => tab === 'lookup' && resultTab === 'wikipedia' && !!wikiArticle;
  let settled = false;
  let refreshedSavedGen = false;
  try {
    const next = await dictionaryService.lookup(q, prefs.targetLang, enabled, {
      translationProvider: prefs.translationProvider,
      sourceLanguage: lang || (prefs.sourceLang === 'auto' ? undefined : prefs.sourceLang),
      onUpdate: (partial) => {
        if (generation !== lookupGeneration) return;
        result = partial;
        looking = false;
        prefetchClips(partial);
        for (const wake of [...resultWaiters]) wake(partial);
        if (!readingWikiArticle()) paint();
        // Pictures go in as soon as there are senses to match them to; a later source that
        // changes the sense list is matched again from the same pool, without new requests.
        void loadSenseImages(generation);
        if (!refreshedSavedGen && lookupSettled(partial)) {
          refreshedSavedGen = true;
          const targetLemma = saveLemma(partial);
          void findByLemma(targetLemma, partial.detectedLanguage)
            .then(async (row) => {
              if (!row) return;
              const payload = vocabPayloadFromResult(partial, row.lemma);
              const upgraded = await refreshFromLookup([row.lemma], { ...payload, sourceLang: partial.detectedLanguage });
              if (upgraded && generation === lookupGeneration) saved = upgraded;
            })
            .catch(() => undefined);
        }
      },
    });
    if (generation !== lookupGeneration) return;
    result = next;
    settled = true;
    prefetchClips(next);
    for (const wake of [...resultWaiters]) wake(next);
    // The saved word in the language shown: "give" opened in Danish is not the English one.
    let nextSaved = await findByLemma(saveLemma(next), next.detectedLanguage).catch(() => null);
    // A saved word's card is brought up to date with a finished lookup, so it says what this page says.
    if (nextSaved && lookupSettled(next)) {
      const payload = vocabPayloadFromResult(next, nextSaved.lemma);
      nextSaved = (await refreshFromLookup([nextSaved.lemma], { ...payload, sourceLang: next.detectedLanguage }).catch(() => null)) || nextSaved;
    }
    if (generation !== lookupGeneration) return;
    saved = nextSaved;
    void loadSenseImages(generation);
    // A word part has no Wikipedia article ("*ten-" is not Ten (number)).
    if (morphemeOf(next)) {
      if (resultTab === 'translation' || resultTab === 'wikipedia') resultTab = 'lexicon';
      return;
    }
    if (!wiki.length && !wikiLoading && !wikiArticle) {
      void loadWikiHits(next.word || q).then(() => {
        if (tab === 'lookup' && resultTab === 'wikipedia' && !wikiArticle) {
          void maybeAutoOpenWiki().then(() => {
            if (!readingWikiArticle()) paint();
          });
        }
      });
    }
  } catch (err) {
    if (generation !== lookupGeneration) return;
    lookupError = err instanceof Error ? err.message : String(err);
    // No recording will come: a speaker waiting on this lookup speaks at once.
    for (const wake of [...resultWaiters]) wake(result || ({ word: q } as DictionaryResult));
  } finally {
    if (generation === lookupGeneration) {
      looking = false;
      if (!readingWikiArticle()) paint();
    }
  }
}

/**
 * Where the latest selection lookup came from, as the Android shell reported it: the launching
 * app's name, and a page title or URL when the LSPosed module read one. A save of that word keeps it.
 */
let incomingSource: { text: string; context: SourceContext; at: number } | null = null;
const INCOMING_SOURCE_MS = 30 * 60 * 1000;

async function takeIncomingSource(): Promise<void> {
  if (capture.platform !== 'android' || !hasNativeBridge() || prefs.rememberSources === false) return;
  try {
    const hint = await nativeCall<{ text?: string | null; source?: unknown }>('takeSourceHint', {}, 3000);
    const raw = hint?.source && typeof hint.source === 'object' ? { ...(hint.source as Record<string, unknown>) } : null;
    if (raw && typeof raw.sentence === 'string' && hint?.text) {
      raw.sentence = extractSentence(raw.sentence, hint.text) || raw.sentence;
    }
    const context = normalizeSourceContext(raw);
    if (hint?.text && context) incomingSource = { text: hint.text, context, at: Date.now() };
  } catch {
    /* an older shell has no hint */
  }
}

function sourceForSave(lemma: string, rawQuery?: string): SourceContext | undefined {
  if (prefs.rememberSources === false) return undefined;
  const src = incomingSource;
  if (
    !src ||
    Date.now() - src.at > INCOMING_SOURCE_MS ||
    (!lookupTextMatches(src.text, lemma) && !(rawQuery && lookupTextMatches(src.text, rawQuery)))
  ) {
    return undefined;
  }
  return src.context;
}

async function saveCurrent(): Promise<void> {
  if (!result) return;
  const lemma = saveLemma(result);
  let changed = false;
  try {
    if (saved) {
      await removeVocab(saved.id);
      saved = null;
      toast(t('mobile.toast.removedFromMyWords'));
    } else {
      // resolveForm: a tap before the page turns from "geese" to goose still saves goose.
      const payload = { ...vocabPayloadFromResult(result, lemma), context: sourceForSave(lemma, query), resolveForm: true };
      saved = await addVocab(payload);
      toast(t('mobile.toast.savedToMyWords'));
      postOsNotify('saved', t('mobile.notify.saved'), lemma, lemma);
    }
    changed = true;
  } catch (err) {
    toast(t('mobile.toast.couldNotSave', { error: err instanceof Error ? err.message : String(err) }));
  }
  await refreshNotebook();
  paint();
  // In the pop-up, the page may be closed a moment after this tap: write the word now. The
  // star and the toast do not wait for it (a notebook with packs is a large file).
  if (changed) await flushNotebook().catch((err) => toast(t('mobile.toast.couldNotSave', { error: err instanceof Error ? err.message : String(err) })));
}

/**
 * Scan repaints only the sheet: rebuilding the picture would drop the reader's selection,
 * zoom and pan every time a lookup updates.
 */
function paintScan(page: ScanPage, hit: string): void {
  let view = root.querySelector<HTMLElement>('.scan-view');
  if (!view || view.dataset.scanId !== String(scanId)) {
    scanView?.destroy();
    scanPage = scanOcrPage(page);
    root.innerHTML = scanHtml(page, scanPage, scanId);
    view = root.querySelector<HTMLElement>('.scan-view')!;
    scanView = new OcrView(view, scanPage, view.querySelector<HTMLImageElement>('.scan-frame img')!, {
      copyText,
      saveImage: saveScanImage,
      // Into the Translation target from Settings, with its engine.
      translator: {
        languages: dictionaryService.getSupportedLanguages().map((l) => ({ code: l.code, name: l.name })),
        target: (sample) => pageTarget(dictionaryService, sample, prefs.targetLang),
        setTarget: (code) => {
          prefs.targetLang = code;
          persistPrefs();
        },
        translate: (texts, to, wanted) => translateUnits(dictionaryService, texts, to, { provider: prefs.translationProvider, wanted }),
      },
    });
    bindScanViewer(view);
  }
  const sheet = view.querySelector<HTMLElement>('.scan-sheet')!;
  sheet.dataset.state = scanSheet;
  sheet.classList.toggle('has-lang-sheet', !!langMenu);
  view.dataset.sheet = scanSheet;
  const body = view.querySelector<HTMLElement>('.scan-sheet__body')!;
  const prevLexPanel = body.querySelector<HTMLElement>('.lexicon-pos-panel');
  const prevLexScroll =
    prevLexPanel && scanSheet !== 'closed' && resultTab === 'lexicon' && !!lexiconWord && lexiconWord === paintedLexiconWord
      ? prevLexPanel.scrollTop
      : null;
  body.innerHTML = scanSheet === 'closed' ? '' : hit;
  view.querySelector<HTMLElement>('.scan-toast')!.innerHTML = toastHtml();
  paintedLexiconWord = scanSheet !== 'closed' && resultTab === 'lexicon' && !!result ? lexiconWord : '';
  bindLexiconPane(prevLexScroll);
  syncIpaVarThumbs(root);
  showSenseFigures();
  bindWikiReader();
}

/** Position the sliding active-variant pill inside every grouped IPA chip. */
function syncIpaVarThumbs(scope: ParentNode = document): void {
  if (!scope || typeof scope.querySelectorAll !== 'function') return;
  const position = () => {
    scope.querySelectorAll<HTMLElement>('.ipa-var-track').forEach((track) => {
      const active = track.querySelector<HTMLElement>('.ipa-var.is-active') || track.querySelector<HTMLElement>('.ipa-var');
      const thumb = track.querySelector<HTMLElement>('.ipa-var-thumb');
      if (!active || !thumb) return;
      const w = active.offsetWidth;
      if (w <= 0) return;
      thumb.style.width = `${w}px`;
      thumb.style.transform = `translateX(${active.offsetLeft}px)`;
      track.classList.add('has-thumb');
    });
  };
  position();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(position);
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    void document.fonts.ready.then(position).catch(() => undefined);
  }
}

/** Keep the looked-up words highlighted after the system selection goes away. */
function markScanPick(): void {
  const sel = window.getSelection();
  const layer = root.querySelector('.scan-view .ocr-layer, .scan-view .ocr-text');
  if (!sel || !sel.rangeCount || !layer || !layer.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
  const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  const Hl = (window as unknown as { Highlight?: new (r: Range) => unknown }).Highlight;
  if (reg && Hl) reg.set('scan-pick', new Hl(sel.getRangeAt(0).cloneRange()));
}

function clearScanPick(): void {
  (CSS as unknown as { highlights?: Map<string, unknown> }).highlights?.delete('scan-pick');
}

/** Look up where the text is: in the pop-up itself, or in the Scan sheet. */
function lookupInPlace(text: string): void {
  const q = extractLookupQuery(text);
  if (!q) return;
  if (scan) {
    markScanPick();
    if (scanSheet === 'closed') scanSheet = 'half';
  }
  void lookup(q);
}

/** Save the scanned picture with its edits as a PNG. */
async function saveScanImage(png: Blob): Promise<void> {
  const bytes = new Uint8Array(await png.arrayBuffer());
  const name = `${t('mobile.scan.imageFileName')}.png`;
  try {
    if (hasNativeBridge()) {
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      await nativeCall('saveFile', { name, mime: 'image/png', b64: btoa(bin) });
    } else {
      const url = URL.createObjectURL(png);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg !== 'Cancelled') toast(t('mobile.scan.couldNotSaveImage'));
  }
}

/**
 * Picture viewer: fit to the screen, pinch to zoom (1-6x), drag to pan when zoomed, double-tap
 * to zoom in or out. A still long press is left to the browser, which selects text.
 * The bottom sheet's handle drags between closed, half and full.
 */
function bindScanViewer(view: HTMLElement): void {
  const stage = view.querySelector<HTMLElement>('.scan-stage')!;
  const canvas = view.querySelector<HTMLElement>('.scan-canvas')!;
  const frame = view.querySelector<HTMLElement>('.scan-frame')!;
  const ratio = Number(frame.dataset.ratio) || 0.75;
  let s = 1, x = 0, y = 0;
  const apply = () => { canvas.style.transform = `translate(${x}px, ${y}px) scale(${s})`; };
  const clamp = () => {
    const W = stage.clientWidth, H = stage.clientHeight;
    const fw = frame.offsetWidth * s, fh = frame.offsetHeight * s;
    const ox = frame.offsetLeft * s, oy = frame.offsetTop * s;
    x = fw <= W ? (W - fw) / 2 - ox : Math.min(-ox, Math.max(W - fw - ox, x));
    y = fh <= H ? (H - fh) / 2 - oy : Math.min(-oy, Math.max(H - fh - oy, y));
  };
  const layout = () => {
    const W = stage.clientWidth, H = stage.clientHeight;
    const fw = Math.min(W, H * ratio);
    frame.style.width = `${fw}px`;
    frame.style.height = `${fw / ratio}px`;
    scanView?.fit();
    clamp();
    apply();
  };
  const zoomAt = (px: number, py: number, next: number) => {
    const r = stage.getBoundingClientRect();
    const cx = px - r.left, cy = py - r.top;
    next = Math.max(1, Math.min(6, next));
    x = cx - ((cx - x) * next) / s;
    y = cy - ((cy - y) * next) / s;
    s = next;
    clamp();
    apply();
  };
  layout();
  new ResizeObserver(layout).observe(stage);

  const pts = new Map<number, { x: number; y: number }>();
  let pinch: { d: number; s: number } | null = null;
  let pan: { x: number; y: number; ox: number; oy: number; moved: boolean } | null = null;
  let lastTap = { t: 0, x: 0, y: 0 };
  let tapTimer = 0;
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const mid = () => { const [a, b] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  stage.addEventListener('pointerdown', (e) => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) { pinch = { d: dist(), s }; pan = null; }
    else if (pts.size === 1 && !(e.target as HTMLElement | null)?.closest?.('[contenteditable]')) pan = { x: e.clientX, y: e.clientY, ox: x, oy: y, moved: false };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size === 2) {
      const m = mid();
      zoomAt(m.x, m.y, (pinch.s * dist()) / pinch.d);
    } else if (pan && s > 1) {
      const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
      if (!pan.moved && Math.hypot(dx, dy) < 8) return;
      pan.moved = true;
      x = pan.ox + dx;
      y = pan.oy + dy;
      clamp();
      apply();
    }
  });
  const up = (e: PointerEvent) => {
    const wasPan = pan?.moved;
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size === 0) {
      // A tap inside a line being edited places the caret or selects a word; it never zooms.
      const inField = !!(e.target as HTMLElement | null)?.closest?.('[contenteditable]');
      if (!wasPan && e.type === 'pointerup' && !inField) {
        const now = Date.now();
        if (now - lastTap.t < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 24) {
          window.clearTimeout(tapTimer);
          zoomAt(e.clientX, e.clientY, s > 1.2 ? 1 : 2.5);
          lastTap = { t: 0, x: 0, y: 0 };
        } else {
          lastTap = { t: now, x: e.clientX, y: e.clientY };
          // A plain tap on the picture (not a double tap, not a selection) puts the panel away.
          window.clearTimeout(tapTimer);
          tapTimer = window.setTimeout(() => {
            if (scanSheet !== 'closed' && !(window.getSelection()?.toString() || '').trim()) setScanSheet('closed');
          }, 320);
        }
      }
      pan = null;
    }
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);

  // The panel shares the screen with the picture: dragging its handle changes its height, the
  // picture's area shrinks or grows with it, and the picture re-fits (ResizeObserver above).
  const sheet = view.querySelector<HTMLElement>('.scan-sheet')!;
  const handle = view.querySelector<HTMLElement>('.scan-sheet__handle')!;
  let drag: { id: number; y: number; h: number; moved: boolean } | null = null;
  handle.addEventListener('pointerdown', (e) => {
    handle.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, y: e.clientY, h: sheet.offsetHeight, moved: false };
    view.classList.add('is-dragging');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y;
    if (Math.abs(dy) > 6) drag.moved = true;
    const max = view.clientHeight - 96;
    sheet.style.height = `${Math.max(0, Math.min(max, drag.h - dy))}px`;
  });
  // Every way a drag can end (release, cancel, lost capture) settles on a state and clears the
  // inline height, so the panel can never be left half-drawn.
  const release = (e: PointerEvent) => {
    if (!drag) return;
    const moved = drag.moved;
    const h = sheet.offsetHeight;
    drag = null;
    view.classList.remove('is-dragging');
    sheet.style.height = '';
    if (e.type !== 'pointerup') { paint(); return; }
    const vh = view.clientHeight;
    const next: SheetState = !moved
      ? (scanSheet === 'full' ? 'half' : 'full')
      : h < vh * 0.22 ? 'closed' : h < vh * 0.66 ? 'half' : 'full';
    setScanSheet(next);
  };
  handle.addEventListener('pointerup', release);
  handle.addEventListener('pointercancel', release);
  handle.addEventListener('lostpointercapture', release);
}

function setScanSheet(next: SheetState): void {
  if (next === 'closed') clearScanPick();
  scanSheet = next;
  paint();
}

async function runOcr(): Promise<void> {
  if (!hasNativeBridge()) {
    toast(t('mobile.scan.needsApp'));
    return;
  }
  try {
    const res = await nativeCall<ScanPage>('scanOcr', {});
    if (!res?.jpeg) {
      toast(t('mobile.scan.noPicture'));
      return;
    }
    showScan(res);
  } catch (err) {
    const msg = err instanceof Error ? err.message : t('mobile.scan.failed');
    // The native scanner's codes for a scan the user called off; never shown.
    if (msg === 'Cancelled' || msg === 'No photo' || msg === 'No image') return; // i18n-ignore: native error codes
    toast(msg);
  }
}

function showScan(res: ScanPage): void {
  scanId += 1;
  scanSheet = 'closed';
  clearScanPick();
  scan = {
    jpeg: res.jpeg,
    width: Number(res.width) || 0,
    height: Number(res.height) || 0,
    words: Array.isArray(res.words) ? res.words : [],
    lines: Array.isArray(res.lines) ? res.lines : undefined,
    engine: typeof res.engine === 'string' ? res.engine : undefined,
  };
  tab = 'lookup';
  const words = pageLines(scanOcrPage(scan)).reduce((n, l) => n + l.words.length, 0);
  postOsNotify('ocr', t('mobile.notify.scanFinished'), words ? t('mobile.notify.scanWords', { count: words }) : t('mobile.notify.scanNoText'));
  paint();
}

// Browser preview only: show a saved scan, since there is no camera bridge to make one.
if (typeof __PHEVERE_DEV__ !== 'undefined' && __PHEVERE_DEV__) {
  (window as unknown as { __phevereShowScan?: (p: ScanPage) => void }).__phevereShowScan = showScan;
}

/**
 * Hides a picture the reader marked as wrong: it never shows again on this sense, and the senses
 * are matched again (another fitting picture may take its place, or none). The toast's Undo
 * brings it back.
 */
async function hideSensePicture(frame: HTMLElement): Promise<void> {
  if (!result) return;
  const figure = frame.closest<HTMLElement>('.sense-figure');
  const index = Number(figure?.dataset.senseFigure ?? -1);
  const sense = lexiconSenses(result)[index];
  const word = result.word || query;
  const picture = { pageUrl: frame.dataset.page || '' };
  const opts = { lang: result.detectedLanguage || 'en', sense: sense?.meaning };
  const generation = lookupGeneration;
  await hideSenseImage(word, picture, opts);
  figure?.remove();
  senseImages = null;
  void loadSenseImages(generation);
  toast(t('mobile.picture.hidden'), () => {
    void unhideSenseImage(word, picture, opts).then(() => {
      if (generation !== lookupGeneration) return;
      senseImages = null;
      void loadSenseImages(generation);
    });
  });
}

/**
 * A sense picture at its larger size over the page. A pinch, a double tap or a drag zooms and pans
 * it (picture-zoom.ts); a tap beside the picture, or Back, closes it.
 */
function openSensePicture(frame: HTMLElement): void {
  const d = frame.dataset;
  const dlg = document.createElement('dialog');
  dlg.className = 'pic-view';
  dlg.innerHTML = `<div class="pic-view__stage"><img class="pic-view__img" src="${esc(pictureSrc(d.thumb || '') || d.thumb || '')}" alt="${esc(d.title || '')}" referrerpolicy="no-referrer" tabindex="0" autofocus draggable="false" /></div>
    <p class="pic-view__cap"><span>${esc(d.title || '')}</span>${d.page ? `<button type="button" class="pic-view__credit" data-pic-credit="${esc(d.page)}">${esc(d.credit || 'Wikimedia Commons')}</button>` : ''}</p>
    ${d.page ? `<button type="button" class="pic-view__hide" data-pic-hide>${tHtml('mobile.picture.hide')}</button>` : ''}`;
  // The thumbnail shows at once; the larger rendering replaces it when it has arrived.
  const img = dlg.querySelector('img') as HTMLImageElement;
  const full = new Image();
  full.referrerPolicy = 'no-referrer';
  full.onload = () => (img.src = full.src);
  full.src = d.full || '';
  wirePictureZoom(img);
  dlg.addEventListener('click', (e) => {
    e.stopPropagation();
    // The picture itself zooms and pans; only a tap beside it closes the viewer.
    if (e.target === img) return;
    const link = (e.target as HTMLElement).closest<HTMLElement>('[data-pic-credit]');
    if (link) openExternal(link.dataset.picCredit || '');
    else if ((e.target as HTMLElement).closest('[data-pic-hide]')) {
      dlg.close();
      void hideSensePicture(frame);
    } else dlg.close();
  });
  dlg.addEventListener('cancel', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
}

/**
 * A small choice sheet over the app: a message, a line of detail and one button per answer.
 * Resolves with the chosen button's index, or -1 when dismissed.
 */
/**
 * A choice sheet. `focus` is the button that has focus when it opens; a destructive question
 * puts it on Cancel, as Apple's alerts and Material's dialogs do, so Enter never destroys.
 */
function askChoice(message: string, detail: string, buttons: string[], focus = 0): Promise<number> {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'pv-choice nbv';
    dlg.innerHTML = `<p class="pv-choice__msg">${esc(message)}</p>${detail ? `<p class="pv-choice__detail">${esc(detail)}</p>` : ''}<div class="pv-choice__btns">${buttons
      .map((b, i) => `<button type="button" class="${i === 0 ? 'nbv-primary' : 'nbv-secondary'}" data-i="${i}">${esc(b)}</button>`)
      .join('')}</div>`;
    const done = (i: number) => {
      dlg.close();
      dlg.remove();
      resolve(i);
    };
    dlg.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
      if (b) done(Number(b.dataset.i));
      else if (e.target === dlg) done(-1);
    });
    dlg.addEventListener('cancel', () => done(-1));
    document.body.appendChild(dlg);
    dlg.showModal();
    if (focus) dlg.querySelector<HTMLElement>(`[data-i="${focus}"]`)?.focus();
  });
}

/** A list from its menu (My words or a book), as an export scope. */
function exportScope(s: string): BookScope {
  if (!s || s === 'mine' || s === 'all' || s === 'sources') return { kind: 'mine' };
  return isUserBookId(s) ? { kind: 'user', id: s } : { kind: 'catalog', id: s };
}

async function exportWords(scope: string, anki: boolean): Promise<void> {
  try {
    const name = await exportBook(exportScope(scope), anki);
    toast(t('mobile.toast.savedFile', { file: name }));
  } catch (err) {
    toast(err instanceof Error ? err.message : t('mobile.toast.couldNotExport'));
  }
}

async function pickAndImportNotebook(): Promise<void> {
  try {
    let name = 'notebook.json';
    let text = '';
    let b64 = '';
    if (hasNativeBridge()) {
      const res = await nativeCall<{ name?: string; text?: string; b64?: string }>('pickFile', { mime: '*/*' });
      name = res.name || name;
      text = res.text || '';
      b64 = res.b64 || '';
    } else {
      text = await pickLocalFile();
      name = lastPickedName || name;
    }
    if (!text && !b64) return;
    const payload = await bookPayloadFromPicked(name, b64, text);
    if (!payload) {
      // An export from before word book files: rows of My words.
      const out = await importNotebookText(name, text);
      await refreshNotebook();
      toast(t('mobile.import.importedSkipped', { imported: out.imported, skipped: out.skipped }));
      paint();
      return;
    }
    let mode: 'replace' | 'keep-both' = 'keep-both';
    const conflict = await findBookConflict(payload);
    if (conflict && payload.book.kind === 'user') {
      const pick = await askChoice(
        t('mobile.import.conflictUser', { title: conflict.title }),
        t('mobile.import.conflictUserDetail', { title: conflict.title }),
        [t('mobile.import.keepBoth'), t('mobile.import.replace'), t('common.cancel')],
      );
      if (pick !== 0 && pick !== 1) return;
      mode = pick === 1 ? 'replace' : 'keep-both';
    } else if (conflict) {
      const pick = await askChoice(
        t('mobile.import.conflictCatalog', { title: conflict.title }),
        t('mobile.import.conflictCatalogDetail'),
        [t('mobile.import.mergeProgress'), t('common.cancel')],
      );
      if (pick !== 0) return;
    }
    const result = await importBookPayload(payload, mode);
    await refreshNotebook();
    await refreshWords();
    wordsState.scope = result.kind === 'mine' ? 'mine' : result.bookId;
    wordsState.library = false;
    toast(
      result.kind === 'mine'
        ? t('mobile.import.newInMyWords', { count: result.added })
        : t('mobile.import.importedBook', { title: result.title, count: result.words }),
    );
    paint();
  } catch (err) {
    toast(err instanceof Error ? err.message : t('mobile.toast.couldNotImport'));
  }
}

let lastPickedName = '';
function pickLocalFile(): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.pvbook,.apkg,.json,.csv,.tei,.txt,.u8';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        resolve('');
        return;
      }
      lastPickedName = file.name;
      file.text().then(resolve, reject);
    };
    input.click();
  });
}

async function downloadPack(id: string): Promise<void> {
  const item = packs.find((p) => p.id === id);
  if (!item || lib.packProgress) return;
  // Android WebView and iOS WKWebView suppress window.confirm unless a native delegate is wired;
  // use the app's own dialog so the confirmation always opens and works with Back.
  const [title, ...rest] = item.consent.split(/\n\n+/);
  if ((await askChoice(title || item.name, rest.join('\n\n'), [t('common.download'), t('common.cancel')], 0)) !== 0) return;
  if (lib.packProgress) return;
  packMsg = '';
  lib.packProgress = { id, fraction: null, label: t('mobile.offline.downloading') };
  paint();
  let lastPaint = 0;
  try {
    const out = await downloadCatalogPack(id, (p: PackStep) => {
      // Importing carries a fraction; the other steps have no size.
      const now = Date.now();
      if (p.step === 'import' && now - lastPaint < 120) return;
      lastPaint = now;
      lib.packProgress = {
        id,
        fraction: p.step === 'import' ? p.done / Math.max(1, p.total) : null,
        label:
          p.step === 'import'
            ? t('mobile.offline.importingProgress', { done: p.done, total: p.total })
            : p.step === 'unpack'
              ? t('mobile.offline.unpacking')
              : t('mobile.offline.downloading'),
      };
      paint();
    });
    packMsg = t('mobile.offline.installed', { name: item.name, count: out.count });
    await refreshPacks();
    if (lib.inspecting === id) await loadPackDetails(id);
  } catch (err) {
    packMsg = err instanceof Error ? err.message : String(err);
  }
  lib.packProgress = null;
  if (packMsg) toast(packMsg);
  else paint();
}

async function loadPackDetails(id: string): Promise<void> {
  const p = packs.find((x) => x.id === id);
  if (!p?.installed) return;
  try {
    lib.packDetails.set(id, { installedBytes: await packStorageBytes(id) });
  } catch {
    /* the sheet shows what the catalog knows */
  }
}

/** Store one key field and hand it to the dictionary service, so clearing a field takes effect too. */
function saveKeyField(pref: string, value: string, provider: string): void {
  (prefs as unknown as Record<string, unknown>)[pref] = value.trim();
  savePrefs(prefs);
  dictionaryService.setApiCredential(pref, value.trim());
  lib.keyResults.delete(provider);
}

function patchKeyCard(provider: string): void {
  const card = document.querySelector(`.sv-key[data-provider="${CSS.escape(provider)}"]`);
  const info = API_PROVIDERS.find((p) => p.id === provider);
  if (!card || !info) return;
  const result = lib.keyResults.get(provider);
  patchApiKeyCard(card, info, {
    status: result?.status || (keyPresent(prefs, info.id) ? 'saved' : 'unset'),
    message: result?.message,
  });
}

function persistPrefs(): void {
  savePrefs(prefs);
  applyPrefsToCore(prefs);
}

async function refreshVoice(): Promise<void> {
  if (!hasNativeBridge() || capture.platform === 'web') return;
  voice = await nativeCall<VoiceStatus>('speechVoices', {}).catch(() => null);
  watchVoice();
}

/** Poll download progress while Audio settings is open. */
function watchVoice(): void {
  if (voiceTimer || !voice?.downloading) return;
  voiceTimer = window.setInterval(async () => {
    if (tab !== 'settings' || settingsSection !== 'audio') {
      window.clearInterval(voiceTimer!);
      voiceTimer = null;
      return;
    }
    voice = await nativeCall<VoiceStatus>('speechVoices', {}).catch(() => voice);
    if (!voice?.downloading) {
      window.clearInterval(voiceTimer!);
      voiceTimer = null;
    }
    paint();
  }, 1000);
}

/** Desktop lookup trail: same word replaces the current entry; capped at 40. */
function rememberLookup(q: string): void {
  if (histIndex >= 0 && foldQuery(history[histIndex] || '') === foldQuery(q)) {
    history[histIndex] = q;
    return;
  }
  history.splice(histIndex + 1);
  history.push(q);
  if (history.length > HISTORY_CAP) history.shift();
  histIndex = history.length - 1;
}

/** A new selection from outside starts a fresh trail, as in the desktop pop-up. */
function resetTrail(): void {
  history.length = 0;
  histIndex = -1;
}

function wikiCanBack(): boolean {
  return resultTab === 'wikipedia' && !!wikiArticle;
}

/** History steps keep the open tab, except Wikipedia, which returns to Lexicon. */
function trailTab(): ResultTab {
  return resultTab === 'wikipedia' ? 'lexicon' : resultTab;
}

async function setBarSlot(slot: number): Promise<void> {
  capture.barSlot = slot;
  if (hasNativeBridge()) await nativeCall('setBarSlot', { slot }).catch(() => undefined);
  paint();
}

/**
 * Notebook: pull down from the top of the list to reload it (no Refresh button). Listens on
 * document so it stays apart from the pop-up's swipe-up gesture on root.
 */
function bindPullToRefresh(): void {
  const ARM = 56;
  let startY: number | null = null;
  let pulled = 0;
  const indicator = () => document.querySelector<HTMLElement>('.ptr');
  document.addEventListener('touchstart', (e) => {
    // A drag on the map turns the map; it must not pull the list down to reload it.
    const onMap = !!(e.target as Element | null)?.closest?.('.nbv-map');
    startY = tab === 'notebook' && !onMap && window.scrollY <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null;
    pulled = 0;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    const el = indicator();
    if (startY === null || !el) return;
    pulled = Math.min(72, Math.max(0, (e.touches[0].clientY - startY) * 0.5));
    el.style.height = `${pulled}px`;
    el.classList.toggle('is-armed', pulled >= ARM);
  }, { passive: true });
  const resetPull = () => {
    startY = null;
    pulled = 0;
    const el = indicator();
    if (el) {
      el.style.height = '0';
      el.classList.remove('is-armed');
    }
  };
  document.addEventListener('touchend', () => {
    const el = indicator();
    if (startY === null || !el) return;
    startY = null;
    if (pulled < ARM) {
      el.style.height = '0';
      el.classList.remove('is-armed');
      return;
    }
    el.classList.add('is-loading');
    el.style.height = '48px';
    void refreshNotebook().then(() => paint());
  }, { passive: true });
  document.addEventListener('touchcancel', resetPull, { passive: true });
}

/**
 * Drag the Phevere chip freely along the mock selection bar, like a reorderable list: the chip
 * follows the finger, the chips it passes slide aside, and the drop position becomes its slot.
 * The DOM is not reordered mid-drag, which would drop the pointer capture after one step.
 */
function bindMockBar(): void {
  const bar = document.querySelector<HTMLElement>('[data-mock-bar]');
  const chip = bar?.querySelector<HTMLElement>('[data-drag="bar-slot"]');
  if (!bar || !chip) return;
  let drag: {
    x: number; left: number; width: number; from: number; to: number; step: number;
    min: number; max: number; others: HTMLElement[]; centres: number[];
  } | null = null;
  const finish = (commit: boolean) => {
    if (!drag) return;
    const { from, to, others } = drag;
    drag = null;
    chip.classList.remove('is-dragging');
    chip.style.transform = '';
    others.forEach((n) => { n.style.transform = ''; });
    if (commit && to !== from) void setBarSlot(to);
  };
  chip.addEventListener('pointerdown', (e) => {
    const all = [...bar.querySelectorAll<HTMLElement>('.mock-bar__item')];
    const others = all.filter((n) => n !== chip);
    const gap = parseFloat(getComputedStyle(bar).columnGap) || 0;
    const from = all.indexOf(chip);
    const box = chip.getBoundingClientRect();
    drag = {
      x: e.clientX,
      left: box.left,
      width: box.width,
      from,
      to: from,
      step: box.width + gap,
      // The chip may travel from the first chip's left edge to the last chip's right edge.
      min: Math.min(box.left, ...others.map((n) => n.getBoundingClientRect().left)),
      max: Math.max(box.right, ...others.map((n) => n.getBoundingClientRect().right)),
      others,
      centres: others.map((n) => { const r = n.getBoundingClientRect(); return r.left + r.width / 2; }),
    };
    chip.setPointerCapture(e.pointerId);
    chip.classList.add('is-dragging');
  });
  chip.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const d = drag;
    const dx = Math.max(d.min - d.left, Math.min(d.max - d.width - d.left, e.clientX - d.x));
    chip.style.transform = `translateX(${dx}px) scale(1.08)`;
    // The finger, not the chip's centre, picks the slot, so a narrow end chip can be passed.
    d.to = d.centres.filter((c) => c < e.clientX).length;
    d.others.forEach((n, i) => {
      // Chips between the old and new slot slide one chip-width toward the gap.
      const shift = i >= d.from && i < d.to ? -d.step : i < d.from && i >= d.to ? d.step : 0;
      n.style.transform = shift ? `translateX(${shift}px)` : '';
    });
  });
  chip.addEventListener('pointerup', () => finish(true));
  chip.addEventListener('pointercancel', () => finish(false));
}

let selectionTimer: number | null = null;

/**
 * Selecting text inside Phevere behaves like other apps: with "Pop up on selection" on, the
 * pop-up opens beside the selection (Android and iOS). Inside the pop-up, on a scan, and in the
 * browser preview it looks up in place.
 */
function onSelectionSettled(): void {
  // Switch off (default): the system selection bar and its Phevere item handle it —
  // in the app, the half-screen sheet and the floating pop-up alike.
  if (!capture.autoPopup) return;
  const sel = window.getSelection();
  const raw = (sel?.toString() || '').trim();
  if (!raw || raw.length > 200) return;
  const anchor = sel?.anchorNode;
  const el = anchor && (anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement);
  if (el?.closest('input, textarea, [contenteditable="true"], [contenteditable="plaintext-only"]')) return;
  const q = extractLookupQuery(raw);
  if (!q || q === query) return;
  if (scan) {
    lookupInPlace(raw);
    return;
  }
  if (!stripMode && hasNativeBridge() && capture.platform !== 'web') {
    // Open the pop-up next to the selected words (CSS px; native converts to screen px).
    const box = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
    const rect = box ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom } : null;
    void nativeCall('openPopup', { text: q, rect }).catch(() => lookup(q));
    return;
  }
  void lookup(q);
}

function prefetchClips(r: DictionaryResult | null): void {
  const first = recordedUrls(r)[0] || '';
  if (!first || first === prefetchedClip) return;
  prefetchedClip = first;
  prefetchRecorded(r);
}

/**
 * The open lookup's recordings, waiting for its later versions while the dictionaries are still
 * out (`awaitRecordings`), so a speaker pressed early plays the recording, not the synthetic voice.
 */
function openLookupRecordings(): Promise<string[]> {
  const generation = lookupGeneration;
  let wake: ((r: DictionaryResult | null) => void) | null = null;
  return awaitRecordings((onUpdate) => {
    wake = (r) => {
      if (generation === lookupGeneration) onUpdate(r || {});
    };
    resultWaiters.add(wake);
    // Still looking: nothing to show yet, and the first version comes through the waiter.
    const now: RecordingSource | null = looking && !result ? { metadata: { pendingPronunciation: true } } : result;
    return Promise.resolve(now);
  }).finally(() => {
    if (wake) resultWaiters.delete(wake);
  });
}

/**
 * Notebook and Learn ▶ play the same recorded human clip as the lookup headword button, or the
 * synthetic voice when the word has none; never both, and a newer press stops an older one. A
 * press before the word's lookup has its pronunciation data waits for it.
 */
let sayLemma: SingleVoice | null = null;
let lemmaSpeechLang = '';

function normalizeSpeechLang(lang?: string): string {
  const c = String(lang || '').trim();
  return c && c.toLowerCase() !== 'auto' ? c : '';
}

function knownLemmaLang(lemma: string): string {
  const needle = lemma.trim().toLowerCase();
  if (!needle) return '';
  if (result && result.word.trim().toLowerCase() === needle) {
    const det = normalizeSpeechLang(result.detectedLanguage);
    if (det) return det;
  }
  const hit =
    notebook.find((e) => e.lemma.trim().toLowerCase() === needle) ||
    reviewPool.find((e) => e.lemma.trim().toLowerCase() === needle);
  if (hit) {
    const fromEntry = normalizeSpeechLang((typeof vocabLookupLang === 'function' ? vocabLookupLang(hit) : '') || hit.sourceLang);
    if (fromEntry) return fromEntry;
  }
  return '';
}

const lemmaVoice = () => singleVoice({
  recordings: async (lemma) => {
    const press = speakPress;
    const sourceLang = lemmaSpeechLang;
    const sameResult =
      result &&
      result.word.toLowerCase() === lemma.toLowerCase() &&
      (!sourceLang || !result.detectedLanguage || result.detectedLanguage.toLowerCase() === sourceLang.toLowerCase());
    if (sameResult && result) {
      const det = normalizeSpeechLang(result.detectedLanguage);
      if (press === speakPress && !lemmaSpeechLang && det) lemmaSpeechLang = det;
      if (recordedUrls(result).length || !recordingPending(result)) return recordedUrls(result);
      return openLookupRecordings();
    }
    const captureLang = (r: DictionaryResult | null | undefined) => {
      const det = normalizeSpeechLang(r?.detectedLanguage);
      if (press === speakPress && !lemmaSpeechLang && det) lemmaSpeechLang = det;
    };
    // Lookups are cached in core; a word saved earlier usually resolves without network.
    return awaitRecordings((onUpdate) =>
      dictionaryService
        .lookup(lemma, prefs.targetLang, dictionaryService.getEnabledSources(), {
          skipEtymology: true,
          ...(sourceLang ? { sourceLanguage: sourceLang } : {}),
          onUpdate: (updated) => {
            captureLang(updated);
            onUpdate(updated);
          },
        })
        .then((res) => {
          captureLang(res);
          return res;
        }),
    );
  },
  playRecording: (url, alive) => (alive() ? playClip(url, prefs) : Promise.resolve()),
  speak: (lemma, alive) => (alive() ? speakText(lemma, prefs, lemmaSpeechLang || undefined, alive) : Promise.resolve()),
  stop: stopAudio,
});

function speakerSelector(btn: HTMLElement): string {
  const act = btn.dataset.act || '';
  const lemma = btn.dataset.lemma;
  return `[data-act="${CSS.escape(act)}"]${lemma != null ? `[data-lemma="${CSS.escape(lemma)}"]` : ''}`;
}

function markSpeakersLoading(selector: string, on: boolean): void {
  if (!selector) return;
  document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
    el.classList.toggle('is-loading', on);
    if (on) el.setAttribute('aria-busy', 'true');
    else el.removeAttribute('aria-busy');
  });
}

/** Shows a speaker as loading while the word's recording is still being found, across repaints. */
function setSpeakerLoading(btn: HTMLElement | null | undefined, on: boolean): void {
  if (!btn) return;
  const selector = speakerSelector(btn);
  if (on) {
    markSpeakersLoading(loadingSpeaker, false);
    loadingSpeaker = selector;
  } else if (loadingSpeaker === selector) {
    loadingSpeaker = '';
  }
  btn.classList.toggle('is-loading', on);
  markSpeakersLoading(selector, on);
}

/** Stops every active or pending mobile audio path so two voices can never overlap or mix. */
function cancelMobileAudio(): number {
  const press = ++speakPress;
  sayLemma?.cancel();
  if (loadingSpeaker) {
    markSpeakersLoading(loadingSpeaker, false);
    loadingSpeaker = '';
  }
  void stopAudio();
  return press;
}

async function playLemma(lemma: string, btn?: HTMLElement | null, lang?: string): Promise<void> {
  if (!lemma || !prefs.audioEnabled) return;
  cancelMobileAudio();
  lemmaSpeechLang = normalizeSpeechLang(lang) || knownLemmaLang(lemma);
  sayLemma ??= lemmaVoice();
  try {
    await sayLemma(lemma, { onLoading: (on) => setSpeakerLoading(btn, on) });
  } finally {
    setSpeakerLoading(btn, false);
  }
}

/** A speaker tapped with Pronunciation switched off says why nothing plays. */
function soundOff(): boolean {
  if (prefs.audioEnabled) return false;
  toast(t('mobile.toast.pronunciationOff'));
  return true;
}

async function copyText(text: string): Promise<void> {
  const value = text.trim();
  if (!value) return;
  toast((await writeClipboard(value)) ? t('common.copied') : t('mobile.toast.couldNotCopy'));
}

/** Put text on the clipboard through the native bridge, or the browser's clipboard in the preview. */
async function writeClipboard(value: string): Promise<boolean> {
  try {
    if (hasNativeBridge()) await nativeCall('copy', { text: value });
    else await navigator.clipboard.writeText(value).catch(() => {
      if (!legacyCopy(value)) throw new Error('copy');
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy on a word row (data-q: the word as saved) or an opened row's "Copy with meaning" (data-id).
 * The button shows the tick; only a failure raises a toast.
 */
async function copyRowWord(target: HTMLElement): Promise<void> {
  const entry = target.dataset.id ? notebook.find((x) => x.id === target.dataset.id) : undefined;
  const text = entry ? vocabCopyText(entry) : (target.dataset.q || '').trim();
  if (!text) return;
  if (await writeClipboard(text)) flashCopied(target);
  else toast(t('mobile.toast.couldNotCopy'));
}

/** Browser preview without clipboard permission: copy through a hidden text area. */
function legacyCopy(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;opacity:0;left:-9999px';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

/**
 * Notebook A–Z rail (sort A–Z): tap a letter, or press and drag along the letters, to jump; a
 * large letter shows in the middle of the screen while dragging, as on desktop.
 */
let azRailFollow: { stop: () => void } | null = null;

function bindAzRail(): void {
  // Every paint replaces the rail, so the last one's observers go first.
  azRailFollow?.stop();
  azRailFollow = null;
  const nav = document.querySelector<HTMLElement>('[data-az-rail]');
  const hud = document.querySelector<HTMLElement>('.vocab-az-hud');
  if (!nav || !hud) return;
  // The rail stays beside the list, below the sticky top bar and above the tab bar, however
  // tall the search, book and view rows above the list are.
  const top = document.querySelector<HTMLElement>('.top');
  const bar = document.querySelector<HTMLElement>('.nav');
  azRailFollow = followIndexRail(nav, {
    list: () => document.querySelector<HTMLElement>('.vocab-list'),
    clip: () => ({
      top: top?.getBoundingClientRect().bottom ?? 0,
      bottom: bar?.getBoundingClientRect().top ?? window.innerHeight,
    }),
    watch: [document.querySelector('.page'), top, document.querySelector('.vocab-list')],
  });
  wireIndexRail(nav, {
    jump: (letter) => document.querySelector<HTMLElement>(`.vocab-list [data-az="${letter}"]`)?.scrollIntoView({ block: 'start' }),
    hud: (letter) => {
      hud.textContent = letter || '';
      hud.hidden = !letter;
    },
  });
}

function pulseSpeak(el: HTMLElement, done: Promise<void>): Promise<void> {
  document.querySelectorAll('.is-speaking').forEach((n) => n.classList.remove('is-speaking'));
  el.classList.add('is-speaking');
  const clear = () => el.classList.remove('is-speaking');
  const timeout = window.setTimeout(clear, 8000);
  return done.catch((err) => {
    toast(err instanceof Error ? err.message : t('mobile.toast.couldNotPlay'));
  }).finally(() => {
    window.clearTimeout(timeout);
    clear();
  });
}

function highlightLexiconPosTab(pos: string): void {
  const rootEl = document.querySelector('.lexicon-block--senses');
  if (!rootEl) return;
  rootEl.querySelectorAll('.lexicon-pos-tab').forEach((tab) => {
    const on = (tab as HTMLElement).dataset.pos === pos;
    tab.classList.toggle('is-active', on);
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
  });
}

function lexiconJumpNode(rootEl: Element, pos: string): HTMLElement | null {
  let target: HTMLElement | null = null;
  rootEl.querySelectorAll('.lexicon-pos-panel [data-pos]').forEach((n) => {
    if ((n as HTMLElement).getAttribute('data-pos') === pos) target = n as HTMLElement;
  });
  return target;
}

function jumpToLexiconPos(pos: string, instant: boolean): void {
  const rootEl = document.querySelector('.lexicon-block--senses');
  if (!rootEl) return;
  const target =
    (pos ? lexiconJumpNode(rootEl, pos) : null) ||
    (rootEl.querySelector('.lexicon-pos-panel [data-pos]') as HTMLElement | null);
  if (!target) return;
  posJumpLock = true;
  const panel = rootEl.querySelector('.lexicon-pos-panel') as HTMLElement | null;
  if (panel && panel.scrollHeight > panel.clientHeight + 2) scrollLexiconTo(panel, target, instant);
  else if (panel && typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ behavior: instant ? 'auto' : 'smooth', block: 'start' });
  } else if (panel) {
    scrollLexiconTo(panel, target, instant);
  }
  if (posJumpTimer) window.clearTimeout(posJumpTimer);
  posJumpTimer = window.setTimeout(() => {
    posJumpLock = false;
  }, instant ? 80 : 480);
}

let lexiconPosFrame = 0;
function scheduleLexiconPosScroll(): void {
  if (lexiconPosFrame) return;
  lexiconPosFrame = requestAnimationFrame(() => {
    lexiconPosFrame = 0;
    onLexiconPosScroll();
  });
}

function onLexiconPosScroll(): void {
  if (posJumpLock) return;
  const rootEl = document.querySelector('.lexicon-block--senses');
  if (!rootEl) return;
  const panel = rootEl.querySelector<HTMLElement>('.lexicon-pos-panel');
  const nodes = rootEl.querySelectorAll<HTMLElement>('.lexicon-pos-panel [data-pos]');
  if (!nodes.length) return;
  let pos = nodes[0].getAttribute('data-pos') || '';
  const scrollable = !!panel && panel.scrollHeight > panel.clientHeight + 2;
  const atBottom = scrollable && panel!.scrollTop + panel!.clientHeight >= panel!.scrollHeight - 2;
  if (atBottom) {
    pos = nodes[nodes.length - 1].getAttribute('data-pos') || pos;
  } else {
    const marker = (panel?.getBoundingClientRect().top || 0) + 20;
    nodes.forEach((g) => {
      if (g.getBoundingClientRect().top <= marker + 36) {
        pos = g.getAttribute('data-pos') || pos;
      }
    });
  }
  if (pos === lexiconPos) return;
  lexiconPos = pos;
  highlightLexiconPosTab(pos);
}

function sizeLexiconPane(): void {
  const layout = document.querySelector('.lexicon-pos-layout') as HTMLElement | null;
  if (!layout) return;
  // In the app's own lookup the frame is laid out by CSS (styles.css, .shell-lexicon).
  if (!stripMode && !layout.closest('.scan-sheet') && layout.closest('.shell-lexicon')) {
    layout.style.height = '';
    return;
  }
  const viewport = window.visualViewport?.height || window.innerHeight;
  const nav = document.querySelector('.nav');
  const bottom = layout.closest('.scan-sheet') ? viewport : nav ? nav.getBoundingClientRect().top : viewport;
  layout.style.height = `${Math.max(160, bottom - layout.getBoundingClientRect().top - 16)}px`;
}

function bindLexiconPane(restoreScroll: number | null = null): void {
  sizeLexiconPane();
  const panel = document.querySelector<HTMLElement>('.lexicon-pos-panel');
  panel?.addEventListener('scroll', scheduleLexiconPosScroll, { passive: true });
  if (panel && restoreScroll !== null) {
    panel.scrollTop = restoreScroll;
    if (lexiconPos) highlightLexiconPosTab(lexiconPos);
    onLexiconPosScroll();
  } else if (lexiconPos) {
    highlightLexiconPosTab(lexiconPos);
    jumpToLexiconPos(lexiconPos, true);
  }
}

function onClick(e: Event): void {
  const target = (e.target as HTMLElement | null)?.closest?.('[data-act]') as HTMLElement | null;
  const act = target?.dataset.act;
  // Any tap outside the open language list closes it.
  // The language sheet is modal: taps inside it (search box, list) keep it open.
  if (langMenu && !(e.target as HTMLElement | null)?.closest?.('.lang-sheet') && act !== 'pick-open') {
    langMenu = '';
    if (!target) paint();
  }
  if (!target) return;
  void handleAct(act || '', target, e);
}

let suggestSeq = 0;
/** After a lookup is submitted, the list stays shut until the next keystroke. */
let suggestHeld = false;

/** Common words that begin with what is typed, listed under the lookup field. */
function paintSuggest(): void {
  const input = document.getElementById('q') as HTMLInputElement | null;
  const form = input?.closest('form.search');
  if (!input || !form) return;
  let list = form.querySelector<HTMLElement>('.suggest');
  const typed = input.value.trim();
  const words = document.activeElement === input && !suggestHeld ? peekSuggestions(typed, 6) : [];
  if (!words.length) {
    list?.remove();
    return;
  }
  if (!list) {
    list = document.createElement('div');
    list.className = 'suggest';
    list.setAttribute('role', 'listbox');
    // Keep the field focused while a row is pressed, so the tap lands.
    list.addEventListener('pointerdown', (ev) => ev.preventDefault());
    form.append(list);
  }
  list.innerHTML = words
    .map((w) => {
      const head = w.toLowerCase().startsWith(typed.toLowerCase()) ? typed.length : 0;
      return `<button type="button" class="suggest__row" role="option" data-act="suggest" data-word="${esc(w)}">${esc(w.slice(0, head))}<b>${esc(w.slice(head))}</b></button>`;
    })
    .join('');
}

function onQueryInput(): void {
  suggestHeld = false;
  paintSuggest();
  const input = document.getElementById('q') as HTMLInputElement | null;
  const asked = input?.value || '';
  const seq = ++suggestSeq;
  void suggestWords(asked).then(() => {
    if (seq === suggestSeq) paintSuggest();
  });
}

async function handleAct(act: string, target: HTMLElement, e: Event): Promise<void> {
  switch (act) {
    case 'about-link':
      // The system browser, not the app's WebView.
      e.preventDefault();
      if (target.dataset.url) openExternal(target.dataset.url);
      return;
    case 'about-copy':
      await copyText(target.dataset.copy || '');
      return;
    case 'toast-undo': {
      const undo = toastUndo;
      toastUndo = null;
      toastMsg = '';
      if (toastTimer) window.clearTimeout(toastTimer);
      paint();
      undo?.();
      return;
    }
    case 'tab': {
      tabScroll.set(tab, document.scrollingElement?.scrollTop ?? window.scrollY ?? 0);
      tab = (['notebook', 'learn', 'settings'] as const).find((id) => id === target.dataset.tab) || 'lookup';
      // A bar tab is not a step: the history starts afresh from it (see notePlace).
      barTab = tab;
      await loadTab(tab);
      paint();
      if (tab === 'notebook') {
        const savedY = tabScroll.get('notebook') || 0;
        if (savedY > 0) window.requestAnimationFrame(() => window.scrollTo?.({ top: savedY }));
      }
      return;
    }
    case 'settings-section': {
      const next = target.dataset.section as SettingsSection | undefined;
      if (next === 'capture' || next === 'learn' || next === 'notifications' || next === 'sources' || next === 'offline' || next === 'api' || next === 'audio' || next === 'about') {
        settingsSection = next;
        langMenu = '';
        if (next === 'offline') await refreshPacks();
        if (next === 'audio') await refreshVoice();
        if (next === 'about' && !aboutInfo) await loadAboutInfo();
        paint();
      }
      return;
    }
    case 'account-open':
      accountOpen = !accountOpen;
      accountSheetEntering = accountOpen;
      accountDeleting = false;
      paint();
      return;
    case 'account-close':
      accountOpen = false;
      accountDeleting = false;
      paint();
      return;
    case 'account-sign-in':
      await accountPlatform.signIn();
      return;
    case 'account-sign-in-linuxdo':
      await accountPlatform.signIn(HOLARKY_ACCOUNT.linuxDoConnection);
      return;
    case 'account-link':
      await accountPlatform.linkIdentity();
      return;
    case 'account-link-linuxdo':
      await accountPlatform.linkIdentity(HOLARKY_ACCOUNT.linuxDoConnection);
      return;
    case 'account-link-cancel':
    case 'account-cancel':
      accountPlatform.cancelSignIn();
      return;
    case 'account-unlink': {
      const sub = target.dataset.sub || '';
      if (sub) await accountPlatform.unlinkIdentity(sub);
      return;
    }
    case 'account-sync':
      await accountPlatform.syncNow();
      return;
    case 'account-sign-out':
      accountOpen = false;
      await accountPlatform.signOut();
      paint();
      return;
    case 'account-delete-start':
      accountDeleting = true;
      paint();
      (document.getElementById('account-delete-email') as HTMLInputElement | null)?.focus();
      return;
    case 'account-delete-cancel':
      accountDeleting = false;
      paint();
      return;
    case 'account-delete-confirm': {
      if (accountDeleteBusy) return;
      accountDeleteBusy = true;
      (target as HTMLButtonElement).disabled = true;
      const typed = (document.getElementById('account-delete-email') as HTMLInputElement | null)?.value || '';
      try {
        if (await accountPlatform.deleteAccount(typed)) {
          accountDeleting = false;
          accountOpen = false;
          toast(t('mobile.account.deleted'));
        }
      } finally {
        accountDeleteBusy = false;
      }
      paint();
      return;
    }
    case 'ocr':
      await runOcr();
      return;
    case 'suggest': {
      const word = target.dataset.word || '';
      if (!word) return;
      draft = word;
      suggestHeld = true;
      suggestSeq++;
      (document.activeElement as HTMLElement | null)?.blur?.();
      await lookup(word);
      return;
    }
    case 'scan-close':
      scanView?.destroy();
      scanView = null;
      scan = null;
      scanSheet = 'closed';
      clearScanPick();
      paint();
      return;
    case 'back':
      // Desktop order: step back inside the Wikipedia reader first, then the lookup trail.
      if (wikiCanBack()) {
        await handleAct('wiki-back', target, e);
        return;
      }
      if (histIndex > 0) {
        histIndex -= 1;
        // A step back along the trail, not a new step: Back afterwards goes on further back.
        navMove = 'trail';
        const going = lookup(history[histIndex], true, trailTab());
        navMove = null;
        await going;
      }
      return;
    case 'fwd':
      if (histIndex < history.length - 1) {
        histIndex += 1;
        await lookup(history[histIndex], true, trailTab());
      }
      return;
    case 'lookup': {
      // A word in running text that was selected, not tapped, stays selected.
      if (target.classList.contains('lx-w') && String(window.getSelection?.() || '').trim()) return;
      // data-lang: a word saved in another language opens in it (the Danish "give").
      if (target.dataset.q) await lookup(target.dataset.q, false, undefined, target.dataset.lang || undefined);
      return;
    }
    case 'lookup-lang': {
      // The same word in another of its languages: no new history step.
      if (target.dataset.q && target.dataset.lang) await lookup(target.dataset.q, true, 'lexicon', target.dataset.lang);
      return;
    }
    case 'lex-pos': {
      const pos = target.dataset.pos || '';
      if (!pos) return;
      lexiconPos = pos;
      highlightLexiconPosTab(pos);
      jumpToLexiconPos(pos, false);
      return;
    }
    case 'result-tab':
      resultTab = (target.dataset.tab as ResultTab) || 'lexicon';
      paint();
      if (resultTab === 'wikipedia' && result) {
        if (!wiki.length && !wikiLoading) {
          await loadWikiHits(result.word || query);
          paint();
        }
        await maybeAutoOpenWiki();
      }
      return;
    case 'ety-tab': {
      const idx = Number(target.dataset.i);
      etymologySource = target.dataset.source || '';
      const rootEty = target.closest('.etymology-card') || document;
      rootEty.querySelectorAll('.etymology-tab').forEach((btn) => {
        const on = Number((btn as HTMLElement).dataset.i) === idx;
        btn.classList.toggle('is-active', on);
      });
      rootEty.querySelectorAll('[data-ety-panel]').forEach((p) => {
        (p as HTMLElement).hidden = Number((p as HTMLElement).dataset.etyPanel) !== idx;
      });
      return;
    }
    case 'ety-open': {
      const url = etymologyEntryUrl(target.dataset.url || '');
      if (url) openExternal(url);
      return;
    }
    case 'save':
      await saveCurrent();
      return;
    case 'copy':
      await copyText(result?.word || query);
      return;
    case 'web-search': {
      const term = (result?.word || query).trim();
      if (term) openExternal(`https://www.google.com/search?q=${encodeURIComponent(term)}`);
      return;
    }
    case 'speak': {
      if (soundOff()) return;
      const generation = lookupGeneration;
      // Each press supersedes every other playback path (IPA, lemma, example) so two presses give one sound.
      const press = cancelMobileAudio();
      const alive = () => press === speakPress && generation === lookupGeneration;
      // Pressed before the word's pronunciation data came: the speaker shows it is loading and
      // waits for the recording, and plays the synthetic voice only when there is none. A
      // recording not kept on the phone yet comes over the network, and the speaker stays loading.
      setSpeakerLoading(target, true);
      const played = (async () => {
        if (!recordedUrls(result).length && (recordingPending(result) || (looking && !result))) await openLookupRecordings();
        if (!alive()) return;
        // Native reports a clip only when it ends, so a clip kept on the phone ends the loading now.
        const ready = await recordedReady(result);
        if (!alive()) return;
        if (ready) setSpeakerLoading(target, false);
        await playRecorded(result, prefs, () => setSpeakerLoading(target, false), alive);
      })().finally(() => {
        // A newer press owns the loading state until it plays.
        if (press === speakPress) setSpeakerLoading(target, false);
      });
      await pulseSpeak(target, played);
      return;
    }
    case 'pick-ipa-var': {
      const track = target.closest('.ipa-var-track');
      const chip = target.closest('.ipa-chip');
      if (track) {
        track.querySelectorAll<HTMLElement>('.ipa-var').forEach((b) => {
          const on = b === target;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        syncIpaVarThumbs(track.parentElement || document);
      }
      const ipa = target.dataset.ipa || '';
      if (!ipa) return;
      const speakBtn = chip?.querySelector<HTMLElement>('[data-act="speak-ipa"]') || target;
      if (speakBtn !== target) speakBtn.dataset.ipa = ipa;
      if (soundOff()) return;
      const press = cancelMobileAudio();
      const generation = lookupGeneration;
      const alive = () => press === speakPress && generation === lookupGeneration;
      const entryLang = String(result?.detectedLanguage || '').toLowerCase();
      const isEnglish = !entryLang || entryLang === 'auto' || /^en(?:$|[-_])/.test(entryLang);
      if (!isEnglish) {
        await pulseSpeak(speakBtn, playRecorded(result, prefs, undefined, alive).catch(() => {
          if (!alive()) return;
          throw new Error(t('mobile.toast.couldNotPlayIpa'));
        }));
        return;
      }
      const accent = target.dataset.accent;
      const p: Pronunciation = { ipa, accent: accent === 'us' || accent === 'uk' ? accent : 'other' };
      await pulseSpeak(speakBtn, speakIpa(p, prefs, result?.word, alive).catch(() => {
        if (!alive()) return;
        throw new Error(t('mobile.toast.couldNotPlayIpa'));
      }));
      return;
    }
    case 'speak-ipa': {
      if (soundOff()) return;
      const ipa = target.dataset.ipa || '';
      if (!ipa) return;
      const press = cancelMobileAudio();
      const generation = lookupGeneration;
      const alive = () => press === speakPress && generation === lookupGeneration;
      const entryLang = String(result?.detectedLanguage || '').toLowerCase();
      const isEnglish = !entryLang || entryLang === 'auto' || /^en(?:$|[-_])/.test(entryLang);
      if (!isEnglish) {
        await pulseSpeak(target, playRecorded(result, prefs, undefined, alive).catch(() => {
          if (!alive()) return;
          throw new Error(t('mobile.toast.couldNotPlayIpa'));
        }));
        return;
      }
      const accent = target.dataset.accent;
      const p: Pronunciation = { ipa, accent: accent === 'us' || accent === 'uk' ? accent : 'other' };
      await pulseSpeak(target, speakIpa(p, prefs, result?.word, alive).catch(() => {
        if (!alive()) return;
        throw new Error(t('mobile.toast.couldNotPlayIpa'));
      }));
      return;
    }
    case 'speak-text': {
      if (soundOff()) return;
      const press = cancelMobileAudio();
      await pulseSpeak(target, speakText(target.dataset.text || '', prefs, target.dataset.lang, () => press === speakPress));
      return;
    }
    case 'swap': {
      const shown = result;
      const detected = shown?.detectedLanguage && shown.detectedLanguage !== 'auto' ? shown.detectedLanguage : '';
      const from = prefs.sourceLang === 'auto' ? detected : prefs.sourceLang;
      const to = prefs.targetLang;
      if (!from || from === 'auto' || !to || to === 'auto' || from === to) return;
      prefs.sourceLang = to;
      prefs.targetLang = from;
      persistPrefs();
      if (query) await lookup(query, true, 'translation');
      else paint();
      return;
    }
    case 'pick-open': {
      const id = target.dataset.picker as PickerId;
      langMenu = langMenu === id ? '' : id;
      paint();
      document.querySelector('.lang-sheet .is-on')?.scrollIntoView({ block: 'center' });
      return;
    }
    case 'pick-close':
      langMenu = '';
      paint();
      return;
    case 'pick': {
      const code = target.dataset.value || '';
      const id = target.dataset.picker as PickerId;
      langMenu = '';
      if (code !== 'auto') prefs.recentLangs = [code, ...(prefs.recentLangs || []).filter((c) => c !== code)].slice(0, 4);
      if (id === 'to') prefs.targetLang = code;
      else prefs.sourceLang = code;
      persistPrefs();
      if (query) await lookup(query, true, 'translation');
      else paint();
      return;
    }
    case 'wiki-open': {
      const item = wiki[Number(target.dataset.i)];
      if (item) await openWikiArticle(item);
      return;
    }
    case 'wiki-back':
      if (wikiStack.length) {
        wikiFetch += 1;
        wikiArticle = wikiStack.pop() || null;
        wikiError = '';
        wikiLoading = false;
        paint();
        return;
      }
      wikiFetch += 1;
      wikiListOnly = true;
      wikiArticle = null;
      wikiError = '';
      paint();
      return;
    case 'wiki-ext': {
      const url = target.dataset.url || wikiArticle?.url;
      if (!url) return;
      if (hasNativeBridge()) await nativeCall('openUrl', { url });
      else window.open(url, '_blank');
      return;
    }
    case 'nb-sort':
      notebookSort = target.dataset.sort === 'az' ? 'az' : 'recent';
      writeStore(NOTEBOOK_SORT_KEY, notebookSort);
      paint();
      return;
    case 'nb-toggle': {
      const id = target.dataset.id;
      if (!id) return;
      const opening = !expandedVocab.has(id);
      if (opening) expandedVocab.add(id);
      else expandedVocab.delete(id);
      paint();
      if (opening) {
        const entry = notebook.find((e) => e.id === id);
        if (entry && isCorruptedVocabDefinition(entry)) {
          const lang = vocabLookupLang(entry) || undefined;
          void dictionaryService
            .lookup(entry.lemma, prefs.targetLang, undefined, {
              skipEtymology: true,
              ...(lang ? { sourceLanguage: lang } : {}),
              onUpdate: (updated) => {
                if (!lookupSettled(updated)) return;
                const payload = vocabPayloadFromResult(updated, entry.lemma);
                void refreshFromLookup([entry.lemma], { ...payload, sourceLang: lang || payload.sourceLang })
                  .then((row) => {
                    if (row && tab === 'notebook') void refreshNotebook().then(paint);
                  })
                  .catch(() => undefined);
              },
            })
            .then(async (next) => {
              if (!lookupSettled(next)) return;
              const payload = vocabPayloadFromResult(next, entry.lemma);
              const row = await refreshFromLookup([entry.lemma], { ...payload, sourceLang: lang || payload.sourceLang });
              if (row && tab === 'notebook') await refreshNotebook().then(paint);
            })
            .catch(() => undefined);
        }
      }
      return;
    }
    case 'nb-view':
      nbState.view = (target.dataset.view as NotebookView) || 'list';
      writeStore(NB_VIEW_KEY, nbState.view);
      if (nbState.view !== 'list') {
        await loadReviewPool();
        rebuildWordsContext();
      }
      paint();
      window.scrollTo({ top: 0 });
      return;
    case 'wb-scope':
      setWordsScope((target.dataset.scope as WordsScope) || 'mine');
      notebookFilter = '';
      if (wordsState.scope !== 'mine' || nbState.view !== 'list') {
        await loadReviewPool();
        rebuildWordsContext();
      }
      paint();
      window.scrollTo({ top: 0 });
      return;
    case 'learn-page':
      learnPage = target.dataset.page === 'progress' ? 'progress' : 'today';
      writeStore(LEARN_PAGE_KEY, learnPage);
      if (learnPage === 'progress') await loadAnswerHistory();
      paint();
      window.scrollTo({ top: 0 });
      return;
    case 'wb-library':
      wordsState.library = !wordsState.library;
      paint();
      window.scrollTo({ top: 0 });
      return;
    case 'wb-sub': {
      const id = target.dataset.book || '';
      if (!wordbookMeta(id)) return;
      await subscribeWordbook(id);
      await refreshWords();
      setWordsScope(id);
      toast(t('mobile.books.added', { title: wordbookMeta(id)!.title }));
      paint();
      window.scrollTo({ top: 0 });
      return;
    }
    case 'wb-menu': {
      // A list's own menu, from its chip: Export, Export for Anki, Remove or Delete.
      const items = bookMenuItems(target.dataset.scope || 'mine');
      if (!items.length) return;
      openMenu(target, {
        label: target.dataset.title || t('mobile.books.menuFallback'),
        items,
        onPick: (item) => {
          const el = document.createElement('button');
          Object.assign(el.dataset, item.data || {}, { act: item.act });
          return handleAct(item.act, el, e);
        },
      });
      return;
    }
    case 'ub-pick': {
      // "Add to word book": the books you made or imported, ticked where the word is.
      const word = target.dataset.q || '';
      const items = bookPickItems(word, wbUserBooks);
      if (!word || !items.length) return;
      openMenu(target, {
        label: t('mobile.books.addToBook'),
        items,
        multi: true,
        onPick: async (item) => {
          const book = item.data?.book || '';
          const title = wordbookMeta(book)?.title || item.label;
          if (item.checked) await addUserBookWords(book, [word]);
          else await removeUserBookWord(book, word);
          toast(item.checked ? t('mobile.books.addedTo', { title }) : t('mobile.books.removedFrom', { title }));
          await refreshWords();
          paint();
        },
      });
      return;
    }
    case 'wb-export':
      await exportWords(target.dataset.scope || 'mine', target.dataset.fmt === 'anki');
      return;
    case 'wb-new': {
      const book = await createUserBook('', []);
      await refreshWords();
      setWordsScope(book.bookId);
      toast(t('mobile.books.made', { title: book.title }));
      paint();
      window.scrollTo({ top: 0 });
      const titleInput = document.querySelector<HTMLInputElement>('input[name="book-title"]');
      if (titleInput) {
        titleInput.focus();
        titleInput.select();
      }
      return;
    }
    case 'wb-import':
      await pickAndImportNotebook();
      return;
    case 'wb-unsub': {
      const id = target.dataset.book || '';
      const title = wordbookMeta(id)?.title || id;
      // Progress belongs to the word: it stays, and the confirmation says so.
      const ask = bookRemovalPrompt(id);
      if ((await askChoice(ask.title, ask.detail, [ask.confirm, t('common.cancel')], 1)) !== 0) return;
      const fromSource = isUserBookId(id) && !!wordbookMeta(id)?.sourceKey;
      if (isUserBookId(id)) await deleteUserBook(id);
      else await unsubscribeWordbook(id);
      await refreshWords();
      if (wordsState.scope === id) {
        setWordsScope(fromSource && wordsState.ctx && sourceGroups(wordsState.ctx).length ? 'sources' : 'mine');
      }
      toast(isUserBookId(id) ? t('mobile.books.deleted', { title }) : t('mobile.books.removed', { title }));
      paint();
      return;
    }
    case 'src-book': {
      // A source becomes a word book: its words in the order they were saved.
      const g = wordsState.ctx ? sourceGroups(wordsState.ctx).find((x) => x.key === target.dataset.source) : null;
      if (!g) return;
      const book = await createUserBook(sourceBookTitle(g.label), g.entries.map((e) => e.lemma), g.key);
      await refreshWords();
      setWordsScope(book.bookId);
      toast(t('mobile.books.made', { title: book.title }));
      paint();
      window.scrollTo({ top: 0 });
      return;
    }
    case 'src-add': {
      const g = wordsState.ctx ? sourceGroups(wordsState.ctx).find((x) => x.key === target.dataset.source) : null;
      if (!g || !target.dataset.book) return;
      await addUserBookWords(target.dataset.book, g.entries.map((e) => e.lemma));
      await refreshWords();
      paint();
      return;
    }
    case 'ub-drop': {
      if (!target.dataset.book || !target.dataset.q) return;
      await removeUserBookWord(target.dataset.book, target.dataset.q);
      await refreshWords();
      paint();
      return;
    }
    case 'learn-use-goal': {
      // The start card's suggested number of new words a day.
      const goal = parseGoal(target.dataset.goal);
      if (goal == null) return;
      await setLearnGoal(target.dataset.book || '', goal);
      paint();
      return;
    }
    case 'wb-expand': {
      const word = target.dataset.q || '';
      const key = word.toLowerCase();
      if (!key) return;
      if (wordsState.open.has(key)) wordsState.open.delete(key);
      else wordsState.open.add(key);
      const e = wordsState.ctx ? bookEntry(word, wordsState.ctx) : null;
      if (wordsState.open.has(key) && e && !e.definition) {
        void fetchBookMeaning(word).then(() => {
          rebuildWordsContext();
          if (tab === 'notebook') paint();
        });
      }
      paint();
      return;
    }
    case 'wb-sort':
      wordsState.sort = readBookSort(target.dataset.sort || '');
      writeStore(BOOK_SORT_KEY, wordsState.sort);
      wordsState.limit = BOOK_LIST_PAGE;
      paint();
      return;
    case 'wb-more':
      wordsState.limit += BOOK_LIST_PAGE;
      paint();
      return;
    case 'wb-known': {
      const p = await setBookWordKnown(target.dataset.q || '', target.dataset.known === '1', Date.now(), scopeBookFor(wordsState.scope, wordsState.ctx, target.dataset.q || ''));
      answerHistory = null;
      wbProgress.set(p.lemma, p);
      rebuildWordsContext();
      paint();
      return;
    }
    case 'wb-known-review': {
      if (!reviewArmed(nbState.review)) return;
      const p = await setBookWordKnown(target.dataset.q || '', true, Date.now(), scopeBookFor(wordsState.scope, wordsState.ctx, target.dataset.q || ''));
      answerHistory = null;
      wbProgress.set(p.lemma, p);
      rebuildWordsContext();
      if (nbState.review) markKnownInReview(nbState.review, target.dataset.q || '');
      paint();
      return;
    }
    case 'wb-save': {
      const lemma = target.dataset.q || '';
      if (!lemma) return;
      try {
        const cached = wbProgress.get(lemma.toLowerCase());
        let payload = {};
        if (!cached?.definition) {
          const res = await dictionaryService.lookup(lemma, prefs.targetLang, dictionaryService.getEnabledSources(), {
            translationProvider: prefs.translationProvider,
          }).catch(() => null);
          if (res) payload = vocabPayloadFromResult(res, lemma);
        }
        const entry = await saveBookWord(lemma, payload);
        if (result && saveLemma(result).toLowerCase() === lemma.toLowerCase()) {
          saved = (await findByLemma(saveLemma(result), result.detectedLanguage).catch(() => null)) || entry;
        }
        toast(t('mobile.toast.savedToMyWords'));
      } catch (err) {
        toast(t('mobile.toast.couldNotSave', { error: err instanceof Error ? err.message : String(err) }));
      }
      await refreshNotebook();
      await loadReviewPool();
      rebuildWordsContext();
      paint();
      return;
    }
    case 'vocab-lang':
      nbState.lang = target.dataset.lang || 'all';
      writeStore(NB_LANG_KEY, nbState.lang);
      paint();
      return;
    case 'nb-group':
      nbState.group = (target.dataset.group as FamilyGrouping) || 'root';
      writeStore(NB_GROUP_KEY, nbState.group);
      paint();
      return;
    case 'nb-map-kind': {
      const k = target.dataset.kind as MorphKind;
      nbState.mapKinds = nbState.mapKinds.includes(k) ? nbState.mapKinds.filter((x) => x !== k) : [...nbState.mapKinds, k];
      writeStore(NB_MAP_KEY, nbState.mapKinds.join(','));
      paint();
      return;
    }
    case 'nb-flip': {
      const id = target.dataset.id;
      if (!id) return;
      if (nbState.flipped.has(id)) nbState.flipped.delete(id);
      else nbState.flipped.add(id);
      // Turned in place: a repaint would rebuild the whole table under the reader.
      const open = nbState.flipped.has(id);
      const card = target.closest('.nbv-card');
      card?.classList.toggle('is-flipped', open);
      const btn = card?.querySelector<HTMLElement>('.nbv-card__flip');
      if (btn) {
        btn.setAttribute('aria-pressed', String(open));
        const flipLabel = open ? t('mobile.words.card.showWord') : t('mobile.words.card.showMeaning');
        btn.setAttribute('aria-label', flipLabel);
        btn.title = flipLabel;
      }
      return;
    }
    case 'learn-settings':
      // The goal on Today opens where it is changed.
      tab = 'settings';
      settingsSection = 'learn';
      await refreshWords();
      paint();
      window.scrollTo({ top: 0 });
      return;
    case 'learn-speaking':
      saveLearnPrefs({ speaking: (target as HTMLInputElement).checked });
      return;
    case 'nb-review-exit':
      // Back to the Learn page. An answer on screen is saved first, as Continue would.
      if (nbState.review?.answer) await commitReview();
      sayLemma?.cancel();
      nbState.review = null;
      paint();
      return;
    case 'learn-more': {
      if (reviewStarting) return;
      reviewStarting = true;
      showReviewButtonLoading(target);
      try {
        // Past today's plan: more new words, or reviews before they are due, from the list in Learn.
        const pool = wordsState.ctx ? scopeEntries(wordsState.scope, wordsState.ctx) : reviewPool;
        const kind = target.dataset.kind === 'ahead' ? 'ahead' : 'new';
        nbState.review = startExtraRound(pool, kind, Date.now(), Number(target.dataset.count) || extraNewCount(nbState.goal));
        await Promise.all([prefetchMeanings(true), prefetchExamples(true)]);
      } finally {
        reviewStarting = false;
        paint();
      }
      return;
    }
    case 'nb-start':
    case 'nb-round': {
      if (reviewStarting) return;
      reviewStarting = true;
      showReviewButtonLoading(target);
      try {
        // A new round plans again from what is due now and from the answers so far.
        if (target.dataset.act === 'nb-round') {
          await loadLearner();
          nbState.review = null;
          learnViewState();
        }
        // Book words get their meaning looked up before the first question is built.
        await Promise.all([prefetchMeanings(true), prefetchExamples(true)]);
        if (nbState.review) nbState.review.started = true;
      } finally {
        reviewStarting = false;
        paint();
      }
      return;
    }
    case 'nb-reveal':
      if (nbState.review) nbState.review.revealed = true;
      paint();
      return;
    case 'nb-choose':
      if (reviewArmed(nbState.review)) answerCurrentReview({ choice: Number(target.dataset.choice) });
      return;
    case 'nb-knew':
      if (reviewArmed(nbState.review)) answerCurrentReview({ knew: target.dataset.knew === '1' });
      return;
    case 'nb-skip':
      if (reviewArmed(nbState.review)) answerCurrentReview({});
      return;
    case 'nb-tile':
      // Letter tiles: placing the last one answers the question.
      if (nbState.review && reviewArmed(nbState.review) && placeTile(nbState.review, Number(target.dataset.tile))) {
        paint();
        refocusTile();
      }
      return;
    case 'nb-tile-out':
      if (nbState.review && returnTile(nbState.review, Number(target.dataset.pos))) {
        paint();
        refocusTile();
      }
      return;
    case 'nb-hint':
      // One more letter; what is typed stays, and the letter is added when it is the start of the word.
      if (nbState.review && hintReview(nbState.review, document.querySelector<HTMLInputElement>('#nbv-answer')?.value ?? undefined)) paint();
      return;
    case 'nb-override':
      if (nbState.review) overrideReview(nbState.review, target.dataset.mode === 'easy' ? 'easy' : 'flip');
      paint();
      return;
    case 'nb-next':
      await commitReview();
      return;
    case 'nb-copy':
      await copyRowWord(target);
      return;
    case 'nb-play':
      if (soundOff()) return;
      await pulseSpeak(target, playLemma(target.dataset.lemma || '', target, target.dataset.lang));
      if (markHeard(nbState.review, target.dataset.lemma || '')) paint();
      return;
    case 'nb-more': {
      const def = target.previousElementSibling as HTMLElement | null;
      if (!def) return;
      def.classList.toggle('is-clamped');
      target.textContent = def.classList.contains('is-clamped') ? t('mobile.words.showMore') : t('mobile.words.showLess');
      return;
    }
    case 'recent-del':
      if (target.dataset.q) removeRecent(target.dataset.q);
      return;
    case 'recent-clear':
      clearRecent();
      return;
    case 'nb-del':
      if (target.dataset.id) {
        await removeVocab(target.dataset.id);
        expandedVocab.delete(target.dataset.id);
        if (saved?.id === target.dataset.id) saved = null;
        await refreshNotebook();
        paint();
      }
      return;
    case 'src': {
      const name = target.dataset.name || '';
      const on = (target as HTMLInputElement).checked;
      prefs.sources[name] = on;
      persistPrefs();
      // In place: a repaint would close open disclosures and lose the scroll position.
      target.closest('.sv-src')?.classList.toggle('is-on', on);
      const ledger = target.closest('.sv-ledger');
      const head = ledger?.previousElementSibling;
      const count = head?.matches('.sv-head') ? head.querySelector('.sv-head__count') : null;
      if (ledger && count) {
        const all = ledger.querySelectorAll('input[data-act="src"]').length;
        const onCount = ledger.querySelectorAll('input[data-act="src"]:checked').length;
        count.textContent = t('mobile.sources.countOn', { on: onCount, total: all });
      }
      return;
    }
    case 'engine':
      prefs.translationProvider = (target as HTMLInputElement).value as MobilePrefs['translationProvider'];
      persistPrefs();
      document.querySelectorAll<HTMLInputElement>('input[data-act="engine"]').forEach((r) => {
        r.closest('.sv-src')?.classList.toggle('is-on', r.checked);
      });
      return;
    case 'goto-section': {
      const next = target.dataset.section;
      if (next === 'api' || next === 'offline') {
        settingsSection = next;
        lib.highlightKey = next === 'api' ? target.dataset.provider || '' : '';
        if (next === 'offline') await refreshPacks();
        paint();
      }
      return;
    }
    case 'key-reveal': {
      const pref = target.dataset.pref || '';
      if (lib.revealedKeys.has(pref)) lib.revealedKeys.delete(pref);
      else lib.revealedKeys.add(pref);
      paint();
      return;
    }
    case 'key-clear': {
      saveKeyField(target.dataset.pref || '', '', target.dataset.provider || '');
      paint();
      return;
    }
    case 'key-test': {
      const provider = (target.dataset.provider || '') as ApiProviderId;
      const card = target.closest('.sv-key');
      card?.querySelectorAll<HTMLInputElement>('input[data-pref]').forEach((input) => {
        const pref = input.dataset.pref || '';
        if (input.value.trim() !== ((prefs as unknown as Record<string, string>)[pref] || '')) saveKeyField(pref, input.value, provider);
      });
      if (!keyPresent(prefs, provider)) {
        (card?.querySelector('input[data-pref]') as HTMLInputElement | null)?.focus();
        return;
      }
      lib.keyResults.set(provider, { status: 'testing' });
      paint();
      try {
        const r = await dictionaryService.verifyApiKey(provider);
        lib.keyResults.set(provider, { status: r.ok ? 'verified' : 'failed', message: r.message });
      } catch (err) {
        lib.keyResults.set(provider, { status: 'failed', message: err instanceof Error ? err.message : String(err) });
      }
      paint();
      return;
    }
    case 'pack-open': {
      const id = target.dataset.id || '';
      lib.inspecting = id;
      lib.inspectorEntering = true;
      paint();
      await loadPackDetails(id);
      if (lib.inspecting === id) paint();
      return;
    }
    case 'pack-close':
      lib.inspecting = null;
      paint();
      return;
    case 'update-check':
      await phoneUpdates?.check();
      return;
    case 'update-install':
      await phoneUpdates?.install();
      return;
    case 'notify-allow':
      if (hasNativeBridge()) {
        await nativeCall('requestNotifications', {});
        await refreshCapture();
        paint();
      }
      return;
    case 'notify-settings':
      if (hasNativeBridge()) void nativeCall('openNotificationSettings', {});
      return;
    case 'notify': {
      const on = (target as HTMLInputElement).checked;
      if (target.dataset.key === 'incoming') prefs.notifyIncoming = on;
      else if (target.dataset.key === 'saved') prefs.notifySaved = on;
      else if (target.dataset.key === 'ocr') prefs.notifyOcr = on;
      else if (target.dataset.key === 'updates') prefs.notifyUpdates = on;
      persistPrefs();
      if (on && hasNativeBridge() && capture.notificationsGranted === false) {
        await nativeCall('requestNotifications', {});
        await refreshCapture();
        paint();
      }
      return;
    }
    case 'voice':
      voice = await nativeCall<VoiceStatus>('setSpeechVoice', { id: target.dataset.value || '' });
      watchVoice();
      paint();
      return;
    case 'voice-cancel':
      voice = await nativeCall<VoiceStatus>('cancelSpeechDownload', {});
      paint();
      return;
    case 'audio-on':
      prefs.audioEnabled = (target as HTMLInputElement).checked;
      persistPrefs();
      return;
    case 'sense-images':
      prefs.senseImages = (target as HTMLInputElement).checked;
      persistPrefs();
      if (prefs.senseImages && result) void loadSenseImages(lookupGeneration);
      return;
    case 'sense-figure':
      openSensePicture(target);
      return;
    case 'sense-credit':
      if (target.dataset.url) openExternal(target.dataset.url);
      return;
    case 'audio-speed':
    case 'audio-volume':
      return;
    case 'remember-sources':
      prefs.rememberSources = (target as HTMLInputElement).checked;
      if (!prefs.rememberSources) incomingSource = null;
      persistPrefs();
      return;
    case 'strip-on':
      prefs.floatingStrip = (target as HTMLInputElement).checked;
      persistPrefs();
      if (hasNativeBridge()) {
        void nativeCall('setFloatingStrip', { enabled: prefs.floatingStrip }).then(async () => {
          await refreshCapture();
          paint();
        });
      }
      return;
    case 'auto-popup': {
      const on = (target as HTMLInputElement).checked;
      if (hasNativeBridge()) {
        await nativeCall('setAutoPopup', { enabled: on });
        await refreshCapture();
        paint();
      }
      return;
    }
    case 'bar-place':
      await setBarSlot((target as HTMLInputElement).value === 'custom' ? Math.max(0, capture.barSlot ?? 0) : -1);
      return;
    case 'bar-slot-step':
      await setBarSlot(Math.max(0, Math.min(MOCK_BAR.length, (capture.barSlot ?? 0) + Number(target.dataset.step || 0))));
      return;
    case 'a11y-settings':
      if (hasNativeBridge()) void nativeCall('openAccessibilitySettings', {});
      return;
    case 'selection-setup':
      if (hasNativeBridge()) void nativeCall('selectionSetup', {});
      return;
    case 'overlay-perm':
      if (hasNativeBridge()) void nativeCall('requestOverlayPermission', {});
      return;
    case 'pin-strip':
      if (!stripCanPin) return;
      stripPinned = !stripPinned;
      if (hasNativeBridge()) void nativeCall('setPopupPinned', { pinned: stripPinned });
      paint();
      return;
    case 'close-strip':
      if (stripPinned) {
        stripPinned = false;
        paint();
      }
      if (hasNativeBridge()) void nativeCall('closeStrip', {});
      return;
    case 'expand-strip':
      if (stripPinned) {
        stripPinned = false;
        paint();
      }
      if (hasNativeBridge()) void nativeCall('expandStrip', { q: query });
      else window.location.href = `${window.location.pathname}${query ? `?q=${encodeURIComponent(query)}` : ''}`;
      return;
    case 'pack-dl':
      if (target.dataset.id) await downloadPack(target.dataset.id);
      return;
    case 'pack-rm': {
      const id = target.dataset.id;
      if (!id || lib.packProgress) return;
      const item = packs.find((p) => p.id === id);
      if ((await askChoice(t('mobile.offline.removePackConfirm'), item?.name || '', [t('common.remove'), t('common.cancel')], 1)) !== 0) return;
      if (lib.packProgress) return;
      await removePack(id);
      lib.packDetails.delete(id);
      await refreshPacks();
      paint();
      return;
    }
    case 'pack-file': {
      if (lib.packProgress) return;
      let name = lastPickedName || 'pack.txt';
      let text = '';
      if (hasNativeBridge()) {
        const res = await nativeCall<{ text?: string; name?: string }>('pickFile', {});
        text = res.text || '';
        name = res.name || name;
      } else {
        text = await pickLocalFile();
        name = lastPickedName || name;
      }
      if (!text || lib.packProgress) return;
      packMsg = t('mobile.offline.importing');
      lib.packProgress = { id: 'import', fraction: null, label: t('mobile.offline.importing') };
      paint();
      try {
        const out = await importUserFile(name, text, target.dataset.kind === 'cedict' ? 'cedict' : undefined);
        packMsg = t('mobile.offline.importedEntries', { count: out.count });
        await refreshPacks();
      } catch (err) {
        packMsg = err instanceof Error ? err.message : String(err);
      } finally {
        lib.packProgress = null;
      }
      paint();
      return;
    }
    default:
      return;
  }
}

function onChange(e: Event): void {
  const el = e.target as HTMLElement | null;
  if (!el) return;
  // The answer box is kept on every keystroke, so a repaint of Learn (a word that finished
  // playing, a sync, a picture) puts back what was typed.
  if (el.id === 'nbv-answer') {
    keepDraft(nbState.review, (el as HTMLInputElement).value);
    return;
  }
  // Settings → Learn: a preset or the number field. The row updates itself (syncLearnPick), so
  // saving does not repaint and the keyboard stays open on the field.
  if (el.dataset.act === 'learn-goal') {
    if (e.type !== 'change') return;
    const goal = parseGoal(learnPickValue(el));
    if (goal == null) return;
    syncLearnPick(el, goal);
    void setLearnGoal(el.dataset.book || '', goal);
    return;
  }
  if (el.dataset.act === 'learn-countdown') {
    if (e.type !== 'change') return;
    const seconds = Number(learnPickValue(el)) || 0;
    syncLearnPick(el, seconds);
    saveLearnPrefs({ countdown: seconds });
    return;
  }
  if (el.id === 'account-delete-email') {
    const confirm = document.querySelector<HTMLButtonElement>('[data-act="account-delete-confirm"]');
    if (confirm) confirm.disabled = accountDeleteBusy || !deleteEmailMatches(accountState, (el as HTMLInputElement).value);
    return;
  }
  if (e.type === 'change' && el.id === UI_LANGUAGE_SELECT_ID) {
    prefs.uiLanguage = asUiLanguagePref((el as HTMLSelectElement).value);
    savePrefs(prefs);
    void applyUiLanguage().then(() => paint());
    return;
  }
  if (el.id === 'lang-q') {
    // Filter in place so the search box keeps focus while typing.
    const needle = (el as HTMLInputElement).value.trim().toLowerCase();
    document.querySelectorAll<HTMLElement>('.lang-sheet .lang-row').forEach((row) => {
      row.hidden = !!needle && !(row.dataset.search || '').includes(needle);
    });
    document.querySelectorAll<HTMLElement>('.lang-sheet__section').forEach((h) => { h.hidden = !!needle; });
    return;
  }
  if (e.type === 'change' && el instanceof HTMLInputElement && el.name === 'book-title' && el.dataset.book) {
    void renameUserBook(el.dataset.book || '', el.value).then(async () => {
      await refreshWords();
      paint();
    });
    return;
  }
  if (e.type === 'change' && el instanceof HTMLInputElement && el.name === 'update-mode') {
    const mode = el.value;
    if (mode === 'auto' || mode === 'ask' || mode === 'off') phoneUpdates?.setMode(mode);
    return;
  }
  if (el.id === 'q') {
    draft = (el as HTMLInputElement).value;
    if (e.type === 'input') onQueryInput();
  } else if (el.id === 'nbq') {
    notebookFilter = (el as HTMLInputElement).value;
    paint();
  } else if (e.type === 'change' && el.dataset.pref && el instanceof HTMLInputElement) {
    // API keys save as you leave the field. Only the card's status changes here: a
    // repaint would swallow the tap on Test or Show that caused the field to blur.
    saveKeyField(el.dataset.pref, el.value, el.dataset.provider || '');
    if (el.dataset.provider) patchKeyCard(el.dataset.provider);
  } else if (el.id === 'audio-volume') {
    prefs.audioVolume = (Number((el as HTMLInputElement).value) || 0) / 100;
    persistPrefs();
    const label = document.getElementById('volume-value');
    if (label) label.textContent = formatPercent(Math.round(prefs.audioVolume * 100) / 100);
  } else if (el.id === 'audio-speed' || el.dataset.act === 'audio-speed') {
    prefs.audioSpeed = Number((el as HTMLInputElement).value) || 1;
    persistPrefs();
    const label = document.getElementById('speed-value');
    if (label) label.textContent = speedText(prefs.audioSpeed);
  }
}

function onSubmit(e: Event): void {
  const form = e.target as HTMLElement | null;
  if (form instanceof HTMLFormElement && form.dataset.actForm === 'nb-submit') {
    e.preventDefault();
    answerCurrentReview({ typed: (form.querySelector('#nbv-answer') as HTMLInputElement | null)?.value || '' });
    return;
  }
  if (form instanceof HTMLFormElement && form.dataset.actForm === 'ub-add') {
    e.preventDefault();
    const input = form.querySelector<HTMLInputElement>('input[name="word"]');
    const word = (input?.value || '').trim();
    if (!word) return;
    void addUserBookWords(form.dataset.book || '', [word]).then(async () => {
      await refreshWords();
      paint();
      document.querySelector<HTMLInputElement>('form[data-act-form="ub-add"] input')?.focus();
    });
    return;
  }
  if (!(form instanceof HTMLFormElement) || !form.classList.contains('search')) return;
  e.preventDefault();
  const input = document.getElementById('q') as HTMLInputElement | null;
  suggestHeld = true;
  suggestSeq++;
  paintSuggest();
  if (input?.value) void lookup(input.value);
}

/** The interface language from the setting, or the phone's own languages for System. */
function applyUiLanguage(): Promise<unknown> {
  return setUiLocale(resolveUiLocale(prefs.uiLanguage, navigator.languages || [navigator.language]));
}

export async function startApp(): Promise<void> {
  await applyUiLanguage();
  // System follows a language change made while the app is open.
  window.addEventListener('languagechange', () => {
    if (prefs.uiLanguage === 'system') void applyUiLanguage().then(() => paint());
  });
  installNativeCallbacks();
  setAppIconSource(appIconSource(() => {
    if (tab === 'notebook') paint();
  }));
  // The floating pop-up's own selection bar sends its Phevere item here.
  // Android's Back and the iPhone's edge swipe: the page steps back first; native leaves the
  // app only when this returns false.
  (window as unknown as { __pvBack?: () => boolean }).__pvBack = goBack;
  // Back returns to where a place was left on the page.
  window.addEventListener('scroll', () => {
    if (here) here.scroll = document.scrollingElement?.scrollTop || 0;
  }, { passive: true });
  // Menus, sheets and suggestions open outside paint; the shell hears of them as they appear.
  if (typeof MutationObserver === 'function' && document.body) {
    new MutationObserver(syncBack).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden'] });
  }
  const hooks = window as unknown as {
    __pvLookupText?: (text: string) => void;
    __pvNotifyRoute?: (route: NotifyRoute) => void;
    __pvSelectionAction?: () => { text: string; inPlace: boolean; rect: Record<string, number> | null } | null;
  };
  hooks.__pvLookupText = (text) => lookupInPlace(text);
  hooks.__pvNotifyRoute = (route) => {
    void handleNotifyRoute(route);
  };
  // Phevere on the selection bar (Android) or edit menu (iOS): the pop-up and Scan look up in
  // place; elsewhere native opens the pop-up beside the selection.
  hooks.__pvSelectionAction = () => {
    const sel = window.getSelection();
    const text = (sel?.toString() || '').trim();
    if (!text) return null;
    if (stripMode || scan) {
      lookupInPlace(text);
      return { text, inPlace: true, rect: null };
    }
    const box = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
    return { text, inPlace: false, rect: box ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom } : null };
  };
  startIncomingText((text, origin) => {
    stripExpanding = false;
    if (origin === 'process-text' || origin === 'share') postOsNotify('incoming', t('mobile.notify.incoming'), text, text);
    if (origin === 'process-text') void takeIncomingSource();
    resetTrail();
    void lookup(text);
  });
  applyInsets();
  applyPrefsToCore(prefs);
  await refreshCapture();
  // Speaking questions are offered once a microphone is there; Settings → Learn shows the switch then.
  const onMicrophone = (on: boolean) => {
    if (on === microphone) return;
    microphone = on;
    if (tab === 'settings' && settingsSection === 'learn') paint();
  };
  void microphoneAvailable().then(onMicrophone);
  watchMicrophone(onMicrophone);
  root.addEventListener('click', onClick);
  // Enter or Space on a focused word link or custom role="button" row activates it, as a tap does.
  root.addEventListener('keydown', (e) => {
    const el = e.target as HTMLElement | null;
    if ((e.key !== 'Enter' && e.key !== ' ') || !el?.matches?.('[role="link"][data-act], [role="button"][data-act]')) return;
    if (el.tagName === 'BUTTON' || el.tagName === 'A') return;
    e.preventDefault();
    el.click();
  });
  root.addEventListener('submit', onSubmit);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onChange);
  root.addEventListener('focusin', (e) => {
    if ((e.target as HTMLElement).id === 'q' && (e.target as HTMLInputElement).value.trim() && !suggestHeld) onQueryInput();
  });
  root.addEventListener('focusout', (e) => {
    if ((e.target as HTMLElement).id === 'q') setTimeout(paintSuggest, 0);
  });
  document.addEventListener('keydown', (ev) => {
    if (tab !== 'learn' || !nbState.review || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const page = document.querySelector<HTMLElement>('.lrn-body');
    const target = ev.target as HTMLElement | null;
    if (!page || (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    // Letter tiles from a keyboard: a letter places a tile, Backspace takes the last one back.
    if (page.querySelector('.nbv-tiles__bank') && !nbState.review.answer && (ev.key === 'Backspace' || /^\p{L}$/u.test(ev.key))) {
      ev.preventDefault();
      if (reviewArmed(nbState.review) && tileKey(nbState.review, ev.key)) paint();
      return;
    }
    if (ev.key === 'Enter') {
      if (target?.closest('[data-act="lookup"], [data-act="nb-play"], [data-act="nb-override"], [data-act="nb-review-exit"]')) return;
      const next = page.querySelector<HTMLElement>('[data-act="nb-next"], [data-act="nb-start"], [data-act="nb-reveal"], [data-act="nb-round"]');
      if (!next) return;
      ev.preventDefault();
      next.click();
      return;
    }
    if (/^[1-4]$/.test(ev.key)) {
      const n = Number(ev.key);
      const hit =
        page.querySelector<HTMLElement>(`[data-act="nb-choose"][data-choice="${n - 1}"]:not([disabled])`) ||
        (n <= 2 ? page.querySelector<HTMLElement>(`[data-act="nb-knew"][data-knew="${n === 2 ? 1 : 0}"]`) : null);
      if (!hit) return;
      ev.preventDefault();
      hit.click();
    }
  });
  root.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).id !== 'q' || (e as KeyboardEvent).key !== 'Escape') return;
    suggestHeld = true;
    suggestSeq++;
    paintSuggest();
  });
  // Settings disclosures stay open across repaints.
  root.addEventListener('toggle', (e) => {
    const d = e.target as HTMLDetailsElement | null;
    const key = d?.dataset?.key;
    if (!key) return;
    if (d!.open) lib.openDetails.add(key);
    else lib.openDetails.delete(key);
  }, true);
  // A Wikipedia thumbnail that fails to load is dropped rather than shown broken.
  root.addEventListener('error', (e) => {
    const img = e.target;
    if (img instanceof HTMLImageElement && img.closest('.wikipedia-item')) img.remove();
  }, true);
  paint();
  window.addEventListener('resize', sizeLexiconPane, { passive: true });
  document.addEventListener('selectionchange', () => {
    if (selectionTimer) window.clearTimeout(selectionTimer);
    selectionTimer = window.setTimeout(onSelectionSettled, 650);
  });
  window.visualViewport?.addEventListener('resize', sizeLexiconPane, { passive: true });
  if (hasNativeBridge()) {
    try {
      const pending = await nativeCall<{ text?: string; origin?: string; canPin?: boolean }>('getPendingText', {});
      if (stripMode && pending.canPin) {
        stripCanPin = true;
        paint();
      }
      if (pending.text) {
        void takeIncomingSource();
        void lookup(pending.text);
      }
    } catch {
      /* none */
    }
    if (!stripMode) {
      try {
        const pendingRoute = await nativeCall<{ route?: NotifyRoute | null }>('getPendingRoute', {});
        if (pendingRoute?.route) {
          void handleNotifyRoute(pendingRoute.route);
        }
      } catch {
        /* older native shell */
      }
    }
  }
  let touchStart: { x: number; y: number } | null = null;
  // Bottom-sheet pop-up: a swipe up from its header opens the full app. Swipes on the content
  // scroll the definitions; they must not throw the reader into the app.
  root.addEventListener('touchstart', (event) => {
    const touch = event.touches.length === 1 ? event.touches[0] : null;
    const onHeader = !!(event.target as Element | null)?.closest?.('.popup-bar');
    touchStart = touch && onHeader ? { x: touch.clientX, y: touch.clientY } : null;
  }, { passive: true });
  root.addEventListener('touchend', (event) => {
    const touch = event.changedTouches[0];
    if (stripMode && capture.platform === 'android' && !prefs.floatingStrip && !stripExpanding && touchStart && touch
        && touchStart.y - touch.clientY > 60 && Math.abs(touch.clientX - touchStart.x) < 80) {
      stripExpanding = true;
      void nativeCall('expandStrip', { q: query }).catch(() => { stripExpanding = false; });
    }
    touchStart = null;
  }, { passive: true });
  root.addEventListener('touchcancel', () => { touchStart = null; }, { passive: true });
  bindPullToRefresh();
  await sqlWarm();
  await syncLocalReviewGoalFromDb();
  await refreshNotebook();
  void fillEmptyCards();
  await refreshPacks();
  if (!stripMode) {
    accountPlatform.initAccount({
      onState: (next) => {
        const before = accountBadgeKey(accountState);
        accountState = next;
        if (accountOpen) paint();
        else if (before !== accountBadgeKey(next)) refreshAccountButton();
      },
      onNotebookChanged: () => void showNotebookChange(),
    });
  }
  // The other page (the app, or the pop-up over another app) wrote the notebook: show its
  // words here at once, and send them with the next sync.
  onNotebookReloaded(() => {
    void showNotebookChange();
    if (!stripMode) accountPlatform.syncSoon();
  });
  if (!stripMode && capture.platform === 'android') {
    void startPhoneUpdates({
      changed: showUpdateState,
      busy: () => looking || !!scan || document.visibilityState !== 'visible',
      notify: (text) => {
        if (prefs.notifyUpdates !== false) {
          void nativeCall('notify', { title: 'Phevere', body: text, route: { kind: 'updates' } }).catch(() => undefined);
        }
      },
      openPage: openExternal,
    }).then((updater) => {
      phoneUpdates = updater;
      if (tab === 'settings') paint();
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (!stripMode) void accountPlatform.flushSync(3000);
      return;
    }
    if (document.visibilityState !== 'visible') return;
    void refreshCapture().then((changed) => {
      if (changed) paint();
    });
    if (!stripMode) accountPlatform.syncSoon();
    void phoneUpdates?.resume();
  });
  const q = queryFromLocation();
  if (q) await lookup(q);
  paint();
}

/**
 * Repaints the Updates rows on Settings → About. A download only moves its bar and status line, so an open
 * Install updates list is not closed by every percent.
 */
function showUpdateState(s: PhoneUpdateState): void {
  if (tab !== 'settings' || settingsSection !== 'about') return;
  const bar = document.querySelector<HTMLElement>('.settings-panel .sv-progress');
  if (s.status === 'downloading' && bar) {
    const pct = Math.round(s.progress * 100);
    bar.setAttribute('aria-valuenow', String(pct));
    const fill = bar.firstElementChild as HTMLElement | null;
    if (fill) fill.style.width = `${pct}%`;
    const line = document.querySelector<HTMLElement>('.settings-panel .sv-row__sub[role="status"]');
    if (line) line.textContent = updateStatusText(s);
    return;
  }
  paint();
}

function showReviewButtonLoading(btn: HTMLElement): void {
  if ('disabled' in btn) (btn as HTMLButtonElement).disabled = true;
  btn.setAttribute?.('aria-busy', 'true');
  btn.innerHTML = `<span class="md-spinner md-spinner--sm" aria-hidden="true"></span> ${tHtml('common.loading')}`;
}

function captureSnapshot(): string {
  return JSON.stringify({
    platform: capture.platform,
    canDrawOverlays: !!capture.canDrawOverlays,
    notificationsGranted: !!capture.notificationsGranted,
    autoPopup: !!capture.autoPopup,
    accessibilityOn: !!capture.accessibilityOn,
    moduleActive: !!capture.moduleActive,
    moduleFramework: capture.moduleFramework || '',
    barSlot: capture.barSlot ?? -1,
    floatingStrip: !!prefs.floatingStrip,
  });
}

async function refreshCapture(): Promise<boolean> {
  if (!hasNativeBridge()) return false;
  const before = captureSnapshot();
  try {
    const next = await nativeCall<{
      floatingStrip?: boolean;
      canDrawOverlays?: boolean;
      platform?: string;
      notificationsGranted?: boolean;
      autoPopup?: boolean;
      accessibilityOn?: boolean;
      moduleActive?: boolean;
      moduleFramework?: string;
      barSlot?: number;
    }>('getCapturePrefs', {});
    if (typeof next.floatingStrip === 'boolean') prefs.floatingStrip = next.floatingStrip;
    capture = {
      platform: next.platform === 'ios' ? 'ios' : 'android',
      canDrawOverlays: !!next.canDrawOverlays,
      notificationsGranted: !!next.notificationsGranted,
      autoPopup: !!next.autoPopup,
      accessibilityOn: !!next.accessibilityOn,
      moduleActive: !!next.moduleActive,
      moduleFramework: next.moduleFramework || '',
      barSlot: typeof next.barSlot === 'number' ? next.barSlot : -1,
    };
    savePrefs(prefs);
  } catch {
    capture = { platform: 'android', canDrawOverlays: false };
  }
  return captureSnapshot() !== before;
}

async function fillEmptyCards(): Promise<void> {
  const emptyRows = [...(await listEmptyDefinitions(40)), ...(await listEmptyReadings(40))];
  const repairedAlready = Boolean(readStore('phevere.definitionsRepairedV3'));
  const REPAIR_LIMIT = 200;
  const corruptVocab = repairedAlready ? [] : await listCorruptedVocab(REPAIR_LIMIT).catch(() => []);
  const corruptBooks = repairedAlready ? [] : await listCorruptedBookWords(REPAIR_LIMIT).catch(() => []);
  let repairNetworkFailure = false;
  const seen = new Set<string>();
  const lookupSettledWord = async (lemma: string, lang?: string): Promise<DictionaryResult> => {
    let settleResolve: ((r: DictionaryResult) => void) | null = null;
    const settledPromise = new Promise<DictionaryResult>((resolve) => {
      settleResolve = resolve;
    });
    let latest: DictionaryResult | null = null;
    const first = await dictionaryService.lookup(lemma, prefs.targetLang, undefined, {
      skipEtymology: true,
      ...(lang ? { sourceLanguage: lang } : {}),
      onUpdate: (updated) => {
        latest = updated;
        if (lookupSettled(updated)) {
          settleResolve?.(updated);
          settleResolve = null;
        }
      },
    });
    if (latest && lookupSettled(latest)) return latest;
    if (lookupSettled(first)) return first;
    const waited = await Promise.race([settledPromise, new Promise<null>((r) => setTimeout(() => r(null), 2500))]);
    return waited || latest || first;
  };
  for (const row of [...emptyRows, ...corruptVocab]) {
    const key = vocabLangKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      // A word saved in another language (the Danish "give") is filled from that language's entry.
      const lang = vocabLookupLang(row) || undefined;
      const next = await lookupSettledWord(row.lemma, lang);
      const payload = vocabPayloadFromResult(next, row.lemma);
      if (isCorruptedVocabDefinition(row)) {
        if (lookupSettled(next)) {
          await refreshFromLookup([row.lemma], {
            sourceLang: lang || payload.sourceLang,
            definition: payload.definition,
            reading: payload.reading,
            partOfSpeech: payload.partOfSpeech,
            sources: payload.sources,
          });
        } else {
          repairNetworkFailure = true;
        }
      } else {
        await fillEmptyDefinitions([row.lemma], {
          sourceLang: lang || payload.sourceLang,
          definition: payload.definition,
          reading: payload.reading,
          partOfSpeech: payload.partOfSpeech,
          sources: payload.sources,
        });
      }
    } catch {
      if (isCorruptedVocabDefinition(row)) repairNetworkFailure = true;
      /* skip this card */
    }
  }
  for (const bw of corruptBooks) {
    try {
      const next = await lookupSettledWord(bw.lemma);
      if (!lookupSettled(next)) {
        repairNetworkFailure = true;
        continue;
      }
      const payload = vocabPayloadFromResult(next, bw.lemma);
      await cacheBookWordMeaning(
        bw.lemma,
        { definition: payload.definition, reading: payload.reading, partOfSpeech: payload.partOfSpeech },
        { replace: true },
      );
    } catch {
      repairNetworkFailure = true;
      /* skip this book word */
    }
  }
  if (!repairedAlready && navigator.onLine !== false && !repairNetworkFailure) {
    if (corruptVocab.length < REPAIR_LIMIT && corruptBooks.length < REPAIR_LIMIT) {
      writeStore('phevere.definitionsRepairedV3', '1');
    }
  }
  if (tab === 'notebook' || tab === 'learn') {
    await refreshNotebook();
    paint();
  }
}

async function sqlWarm(): Promise<void> {
  try {
    await listVocab(1);
  } catch {
    /* first paint still works */
  }
}
