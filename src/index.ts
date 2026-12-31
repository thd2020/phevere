import './platform/configure-core';
import { app, BrowserWindow, ipcMain, screen, globalShortcut, shell, Tray, Menu, nativeImage, dialog, nativeTheme, Notification, session, powerMonitor } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { log } from './logger';
import { installDesktopDiagnostics } from './services/desktop-diagnostics';
import { provisionInstallerAudio } from './services/installer-provisioning';
import { installerAudioModelArgument, runInstallerAudioCommand } from './services/installer-audio-cli';
import { INSTALL_OCR_PACK_FLAG, runInstallerOcrCommand } from './services/installer-ocr-cli';
import { getOcrPackState, installOcrPack, onOcrPackChange } from './services/ocr-pack';
import { clipboardService } from './services/clipboard';
import { dictionaryService } from './services/dictionary';
import { wikipediaService } from './services/wikipedia';
import { searchService } from './services/search';
import { createNativeSelectionService, screenReaderActive, SelectionEvent, type NativeSelectionService } from './services/native-selection';
import {
  openMacAccessibilitySettings,
  promptOpenMacAccessibilitySettings,
} from './services/mac-accessibility';
import {
  openMacScreenRecordingSettings,
} from './services/mac-screen-recording';
import { contextCaptureHub, ContextEvent, selectionToContext } from './services/context-capture';
import { captureScreenRegion, captureAroundPoint, canCaptureWithoutPrompt } from './services/screen-capture';
import { ocrEngine, textNearPoint, ensureOcrDeps, getOcrStatus, setOcrProfile, resetOcrEngine, recognizeOcrPage, ocrPageLineCount, type OcrPageResult } from './services/ocr-engine';
import {
  closeAllPinnedOcrWindows,
  configureOcrResultClipboard,
  configureOcrResultPinnedChange,
  configureOcrResultTranslate,
  openOcrResultWindow,
  pinnedOcrWindowCount,
  updateOcrResultPage,
  type ScreenRect,
} from './services/ocr-result-window';
import { pageTarget, translateUnits } from '@phevere/core/ocr-translate';
import { isLookupWorthy } from './services/text-normalize';
import { HoverLookupService, phevereWindowFocused } from './services/hover-lookup';
import { placePopupNearPoint, placePanelNearPoint, eventCoordSpace, physicalToDip, setWindowBounds, raiseFloatingWindowOnInteract, type ScreenCoordSpace, type PanelSide } from './services/popup-placement';
import { popupSize } from './services/popup-size';
import { showWorkProgress, updateWorkProgress, closeWorkProgress, closeWorkProgressAfter } from './services/work-progress';
import { isAcceleratorPhysicallyHeld, isPrimaryMouseDown, primaryMousePressedSinceLastPoll } from './services/accelerator-key-state';
import { getForegroundWindowBoundsDip } from './services/foreground-window';
import { getNowPlaying, formatNowPlayingQuery } from './services/media-session';
import { probeTrayHost, watchTrayHost, linuxSessionInfo } from './services/linux-tray-host';
import { speakIpa, cancelIpaSpeak, fetchPronunciationAudio, fetchFirstPronunciationAudio, prefetchPronunciationUrls, installPronunciationAudioProtocol } from './services/ipa-speak';
import {
  getAudioPrefs,
  setAudioPrefs,
  listVoices,
  selectVoice,
  cancelVoiceDownload,
  synthesize,
  startSpeechStream,
  speechStreamChunk,
  stopSpeech,
  isCancelled,
  stopSpeechWorker,
  warmSpeech,
  type AudioPrefs,
  type SpeakRequest,
  type VoiceId,
} from './services/speech';
import {
  WIKIMEDIA_USER_AGENT,
  getHttp,
  fetchSenseImages,
  prefetchSenseImages,
  recordedPronunciationUrls,
  awaitRecordings,
  cacheBookWordMeaning,
  listAnswerHistory,
  listBookProgress,
  listWordbookSubs,
  listUserBooks,
  createUserBook,
  renameUserBook,
  addUserBookWords,
  removeUserBookWord,
  deleteUserBook,
  reviewBookWord,
  saveBookWord,
  setBookWordKnown,
  setWordbookGoal,
  subscribeWordbook,
  unsubscribeWordbook,
  vocabPayloadFromResult,
  lookupSettled,
  getSyncedReviewGoal,
  setSyncedReviewGoal,
  examplesFromResult,
  synonymsFromResult,
  antonymsFromResult,
  familyFromResult,
  QUESTION_KINDS,
  type AnswerDetails,
} from '@phevere/core';
import {
  ankiTextFromBook,
  BOOK_FILE_EXTENSION,
  BookLockedError,
  decodeBookFile,
  exportBookFile,
  findBookConflict,
  importBookPayload,
  isBookFile,
  isZip,
  parseAnkiPackage,
  parseAnkiText,
  type BookPayload,
  type BookScope,
} from '@phevere/core';
import {
  getClipboardSequenceNumber,
  hasClipboardImage,
  loadImageFileAsPng,
  MAX_OCR_IMAGE_PIXELS,
  pngFromBase64,
  readClipboardImage,
  readClipboardImageSignature,
} from './services/clipboard-image';
import {
  formatAcceleratorForDisplay,
  loadMonitorSettings,
  saveMonitorSettingsFile,
  mergeMonitorSettings,
  monitorDefaults,
  normalizeAccelerator,
  MonitorMode,
  MonitorSettings,
  LookupOpens,
} from './services/monitor-settings-store';
import {
  loadTranslationPrefs,
  saveTranslationPrefs,
  parseTranslationProvider,
  TranslationPrefs,
} from './services/translation-prefs-store';
import { loadApiKeys, saveApiKey } from './services/api-key-store';
import { loadSourcePrefs, saveSourcePref } from './services/source-prefs-store';
import {
  loadNotificationPrefs,
  mergeNotificationPrefs,
  NotificationKind,
  NotificationPrefs,
} from './services/notification-prefs-store';
import { getLocalDb, flushPersist as persistLocalDb, closeLocalDb, resolveSqlAsmPath, localDbPath } from './services/local-db';
import {
  checkForUpdates,
  getUpdateState,
  installPendingOnQuit,
  installUpdateNow,
  noteSessionEnding,
  rollBack,
  setUpdateMode,
  startUpdater,
} from './services/updater';
import type { UpdateMode } from './services/update-prefs-store';
import { setUiLanguagePref, uiLanguageArguments, uiLanguageState } from './services/ui-language-store';
import { setUiLocale, t } from '@phevere/core/i18n/runtime';
import { asUiLanguagePref } from '@phevere/core/i18n/locales';
import * as vocabStore from './services/vocab-store';
import { clearLookupSources, disposeSourceCapture, noteLookupSource, sourceForSavedWord } from './services/source-capture';
import { canSynthesizeKeys, focusWindowHandle, foregroundWindowHandle } from './services/key-synth';
import {
  copySelection,
  loadQuickTranslatePrefs,
  pasteText,
  saveQuickTranslatePrefs,
  shapeLike,
  type QuickTranslatePrefs,
} from './services/quick-translate';
import * as accountService from './services/account';
import * as offlineDict from './services/offline-dict-store';
import {
  applyDictionaryResultToNotebook,
  cancelVocabEnrich,
  enqueueVocabEnrich,
  refreshVocabEntry,
  startVocabEnricher,
  stopVocabEnricher,
} from './services/vocab-enrich';
// This allows TypeScript to pick up the magic constants that's auto-generated by Forge's Webpack
// plugin that tells the Electron app where to look for the Webpack-bundled app code (depending on
// whether you're running in development or production).
declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;
declare const POPUP_WINDOW_WEBPACK_ENTRY: string;
declare const OCR_OVERLAY_WEBPACK_ENTRY: string;
declare const OCR_OVERLAY_PRELOAD_WEBPACK_ENTRY: string;
declare const QUICK_PANEL_WEBPACK_ENTRY: string;
declare const QUICK_PANEL_PRELOAD_WEBPACK_ENTRY: string;
declare const OCR_RESULT_WEBPACK_ENTRY: string;
declare const OCR_RESULT_PRELOAD_WEBPACK_ENTRY: string;
declare const WEB_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

const installerAudioModel = installerAudioModelArgument(process.argv);
const installerOcrPack = process.argv.includes(INSTALL_OCR_PACK_FLAG);
/** Setup frontend subprocess: run one download command, no windows or tray. */
const installerCommand = installerAudioModel !== undefined || installerOcrPack;
if (!installerCommand) {
  // Designed as light ink/paper. Win11 "dark" app mode otherwise tints Mica/Acrylic
  // near-black while CSS keeps dark text.
  nativeTheme.themeSource = 'light';
  installDesktopDiagnostics();
}

// Register ASAP — timed-out Promise.race fetches used to crash Electron via
// unhandledRejection (Forge then relaunched → looked like a frozen toolstrip).
process.on('unhandledRejection', (reason) => {
  try {
    // logger may not be ready yet
    const { log: earlyLog } = require('./logger');
    earlyLog.error('main', 'unhandledRejection (kept alive)', {
      err: reason instanceof Error ? reason.stack || reason.message : String(reason),
    });
  } catch {
    console.error('[unhandledRejection]', reason);
  }
});

/**
 * Optional: create `%APPDATA%/phevere/.disable-gpu` (empty file) if popup/GPU
 * fails on a machine (common with some laptop iGPU drivers). Must run before ready.
 */
try {
  const disableGpuFlag = path.join(app.getPath('userData'), '.disable-gpu');
  if (fs.existsSync(disableGpuFlag)) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-gpu-compositing');
    log.info('main', 'Hardware acceleration disabled (.disable-gpu present)');
  }
} catch (e) {
  /* ignore — path may be unavailable in odd launch contexts */
}

/**
 * Chromium keeps a full accessibility tree of each page while any UI Automation or MSAA client
 * listens, and serves every query on the UI thread. Tools that crawl windows (automation
 * agents, some input helpers) then walk the word list hundreds of thousands of times a second
 * and the window stops responding. Build the tree only for a screen reader, or when
 * `%APPDATA%/phevere/.enable-accessibility` exists. Must run before ready.
 */
try {
  if (
    process.platform === 'win32' &&
    !installerCommand &&
    !fs.existsSync(path.join(app.getPath('userData'), '.enable-accessibility')) &&
    !screenReaderActive()
  ) {
    app.commandLine.appendSwitch('disable-renderer-accessibility');
  }
} catch {
  /* keep Chromium's default */
}

/** Only one packaged Phevere process. Dev/Forge must allow relaunch or the
 *  webpack restart exits immediately and leaves a wedged first instance. */
const gotSingleInstanceLock = app.isPackaged && !installerCommand ? app.requestSingleInstanceLock() : true;
if (app.isPackaged && !gotSingleInstanceLock) {
  app.exit(0);
}

// Check administrator privileges for UIAutomation
function checkAdminPrivileges(): boolean {
  if (process.platform !== 'win32') return true;
  try {
    const { execSync } = require('child_process');
    execSync('net session', { stdio: 'ignore' });
    return true;
  } catch (error) {
    return false;
  }
}

// Global variables
let mainWindow: BrowserWindow | null = null;
let popupWindows: BrowserWindow[] = [];
/** Popups in the order they last had focus; the end is the foreground one. */
let popupFocusOrder: BrowserWindow[] = [];

function trackPopupFocus(win: BrowserWindow): void {
  raiseFloatingWindowOnInteract(win);
  win.on('focus', () => {
    popupFocusOrder = popupFocusOrder.filter((w) => w !== win && !w.isDestroyed());
    popupFocusOrder.push(win);
  });
  win.on('closed', () => {
    popupFocusOrder = popupFocusOrder.filter((w) => w !== win);
  });
}

/**
 * An outside click closed the foreground popup. The popups behind it are not
 * focused, so they get no blur of their own. Until one of them is focused
 * again, watch the mouse: each later press outside every popup closes the
 * popup that is now in front, one per click.
 */
let outsideClickWatch: ReturnType<typeof setInterval> | null = null;

function stopOutsideClickWatch(): void {
  if (outsideClickWatch) clearInterval(outsideClickWatch);
  outsideClickWatch = null;
}

function frontPopup(): BrowserWindow | undefined {
  const live = popupWindows.filter((w) => !w.isDestroyed() && w.isVisible() && !pinnedPopups.has(w));
  const ordered = [...popupFocusOrder].reverse().find((w) => live.includes(w));
  return ordered || live[live.length - 1];
}

/**
 * A pop-up lost focus to one opened after it (a word looked up from it): keep it open beneath.
 * Focus going back to an older pop-up is a click outside this one, which closes it; before, any
 * pop-up counted, so a strip opened from a pop-up's text stayed after a click on that pop-up.
 */
function focusWentToNewerPopup(win: BrowserWindow, focused: BrowserWindow | null): boolean {
  if (!focused || focused === win) return false;
  const mine = popupWindows.indexOf(win);
  return mine >= 0 && popupWindows.indexOf(focused) > mine;
}

function closePopupForOutsideClick(win: BrowserWindow): void {
  win.close();
  stopOutsideClickWatch();
  // Only clear an external selection hold when focus truly left Phevere for an outside app
  // (clicking Main Window, Settings, or a pinned pop-up does not deselect text in the app behind).
  if (!BrowserWindow.getFocusedWindow()) {
    hoverLookup?.clearSelectionHold?.();
  }
  // Clear the press that closed the front popup before watching for the next one.
  primaryMousePressedSinceLastPoll();
  let wasDown = true;
  outsideClickWatch = setInterval(() => {
    const front = frontPopup();
    const focused = BrowserWindow.getFocusedWindow();
    if (!front || (focused && popupWindows.includes(focused))) {
      stopOutsideClickWatch();
      return;
    }
    const down = primaryMousePressedSinceLastPoll();
    if (down && !wasDown) {
      const p = screen.getCursorScreenPoint();
      const inside = popupWindows.some((w) => {
        if (w.isDestroyed() || !w.isVisible()) return false;
        const b = w.getBounds();
        return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
      });
      if (!inside) {
        log.debug('main', 'Close background popup on outside click');
        front.close();
      }
    }
    wasDown = down && isPrimaryMouseDown();
  }, 30);
}
let settingsWindow: BrowserWindow | null = null;
let externalWindows: BrowserWindow[] = []; // Track external windows opened by the app
let tray: Tray | null = null;
let appIsQuitting = false;
/** Native UIA hook is running (needed for both "on" and "shortcut" modes). */
let nativeSelectionActive = false;
let monitorSettings: MonitorSettings = { ...monitorDefaults };
let registeredCycleAccelerator: string | null = null;
let registeredTriggerAccelerator: string | null = null;
let registeredOcrAccelerator: string | null = null;
let registeredHoverAccelerator: string | null = null;
let registeredGrabAccelerator: string | null = null;
let registeredReadWindowAccelerator: string | null = null;
let registeredClipboardOcrAccelerator: string | null = null;
let registeredMediaAccelerator: string | null = null;
let registeredClipboardHistoryAccelerator: string | null = null;
let registeredQuickReplaceAccelerator: string | null = null;
let registeredQuickPanelAccelerator: string | null = null;
let shortcutsSuspended = false;
let clipboardImageWatchTimer: NodeJS.Timeout | null = null;
let clipboardImageWatchActive = false;
let clipboardImagePausedUntil = 0;
let lastClipboardSeq: number | null = null;
let lastClipboardImageSig: string | null = null;
let ocrScanInFlight = false;

function pauseClipboardImageWatcher(ms: number): void {
  clipboardImagePausedUntil = Math.max(clipboardImagePausedUntil, Date.now() + ms);
}

function noteOwnClipboardImageWrite(): void {
  clipboardImagePausedUntil = 0;
  const seq = getClipboardSequenceNumber();
  if (seq !== null) {
    lastClipboardSeq = seq;
    return;
  }
  lastClipboardImageSig = hasClipboardImage() ? readClipboardImageSignature() : null;
}
/** Max age of last selection for "select text, then press trigger" (ms). */
const TRIGGER_AFTER_SELECTION_MAX_MS = 60_000;
let nativeSelectionHandlerRegistered = false;
let lastSelectedText = '';
let lastSelectionEvent: ContextEvent | null = null;
/** Latest true text selection (UIA/AX/PRIMARY or in-app manual); never overwritten by passive hovers. */
let lastTrueSelection: ContextEvent | null = null;
/** WebContents ID for an in-app manual selection so we know when that page's selection collapses. */
let lastTrueSelectionWinId: number | null = null;
/** Typing sequence when `lastTrueSelection` was captured (used when hover is disabled). */
let lastTrueSelectionTypingSeq = 0;
/** Monotonic sequence for trigger shortcut lookups; drops stale async replies so two pop-ups never open. */
let triggerLookupSeq = 0;
/** External blank-space selection found by probeAtPoint before checking a focused Phevere page (keyed by seq). */
let pendingExternalBlank: {
  seq: number;
  hasLiveSelection: boolean;
  selectionText: string;
  selectionAnchor?: { x: number; y: number; space: ScreenCoordSpace };
} | null = null;
/** Timestamp of the last trigger-initiated lookup; prevents a concurrent selection debounce from double-opening. */
let lastTriggerHandledAt = 0;

function readNativeTypingSeq(): number {
  return typeof nativeSelectionService !== 'undefined' &&
    typeof nativeSelectionService?.getTypingSeq === 'function'
    ? nativeSelectionService.getTypingSeq()
    : 0;
}

/** Keep selection timestamps strictly increasing so a late getLastSelection cannot beat a newer popup-text. */
function setLastSelectionEvent(event: ContextEvent, senderWinId?: number): void {
  const prev = lastSelectionEvent && lastSelectionEvent.timestamp ? lastSelectionEvent.timestamp : 0;
  const raw = typeof event.timestamp === 'number' && event.timestamp > 0 ? event.timestamp : Date.now();
  const stamped: ContextEvent = { ...event, timestamp: Math.max(raw, prev + 1) };
  if (event.origin === 'selection' || event.origin === 'manual') {
    lastTrueSelection = stamped;
    lastTrueSelectionWinId = event.origin === 'manual' && typeof senderWinId === 'number' ? senderWinId : null;
    lastTrueSelectionTypingSeq = readNativeTypingSeq();
    const pt =
      eventCoordSpace(event) === 'physical'
        ? physicalToDip(event.x, event.y)
        : { x: event.x, y: event.y };
    hoverLookup?.holdForSelection(pt, { text: event.text, internal: event.origin === 'manual' });
    // If an explicit Alt+C trigger just opened a different hovered word while this selection
    // was still debouncing (UIA or in-app mouseup timer), keep lastSelectionEvent on the
    // opened hover word so it is never overwritten mid-load.
    if (
      monitorSettings.mode === 'shortcut' &&
      Date.now() - lastTriggerHandledAt < 1200 &&
      lastSelectionEvent?.origin === 'hover' &&
      lastSelectionEvent.requested === true
    ) {
      return;
    }
  }
  lastSelectionEvent = stamped;
  lastSelectedText = event.text || '';
}

/** Hover yields only while the pointer is on or near an active selection (spatial rule). */
function hoverYieldsToSelection(point?: { x: number; y: number }): boolean {
  if (!hoverLookup) return false;
  return hoverLookup.isPointHeldBySelection(point ?? screen.getCursorScreenPoint());
}

type DesktopNotifyTarget =
  | { type: 'settings'; section: string }
  | { type: 'clipboard-ocr' }
  | { type: 'main' };

let lastBalloonTarget: DesktopNotifyTarget | null = null;
let lastBalloonClearTimer: ReturnType<typeof setTimeout> | null = null;
const activeNotifications = new Set<Notification>();

function defaultNotifyTarget(kind: NotificationKind | null): DesktopNotifyTarget {
  if (kind === 'updates') return { type: 'settings', section: 'about' };
  if (kind === 'clipboardImage') return { type: 'clipboard-ocr' };
  if (kind === 'hoverToggle') return { type: 'settings', section: 'capture' };
  return { type: 'main' };
}

function handleDesktopNotificationClick(target?: DesktopNotifyTarget | null): void {
  const resolved = target || { type: 'main' };
  try {
    if (resolved.type === 'settings') {
      createSettingsWindow(resolved.section);
      return;
    }
    if (resolved.type === 'clipboard-ocr') {
      if (hasClipboardImage()) void ocrClipboardImage();
      else createSettingsWindow('capture');
      return;
    }
    showOrRestoreMainWindow();
  } catch (err) {
    log.warn('main', 'Notification click redirect failed', { err: String(err) });
  }
}

/** Windows tray balloon; macOS / Linux Notification (displayBalloon is Win32-only). */
/** A null kind always shows: it answers a shortcut that could not do its job. */
function notifyUser(
  content: string,
  kind: NotificationKind | null,
  title = 'Phevere',
  target?: DesktopNotifyTarget,
): void {
  if (kind && !loadNotificationPrefs()[kind]) return;
  const resolvedTarget = target ?? defaultNotifyTarget(kind);
  try {
    if (process.platform === 'win32') {
      if (tray && !tray.isDestroyed()) {
        lastBalloonTarget = resolvedTarget;
        if (lastBalloonClearTimer) clearTimeout(lastBalloonClearTimer);
        lastBalloonClearTimer = setTimeout(() => {
          lastBalloonTarget = null;
          lastBalloonClearTimer = null;
        }, 60_000);
        lastBalloonClearTimer.unref?.();
        tray.displayBalloon?.({ title, content });
      }
      return;
    }
    if (Notification.isSupported()) {
      const n = new Notification({ title, body: content });
      activeNotifications.add(n);
      const cleanup = () => activeNotifications.delete(n);
      n.on('click', () => {
        cleanup();
        handleDesktopNotificationClick(resolvedTarget);
      });
      n.on('close', cleanup);
      n.on('failed', cleanup);
      setTimeout(cleanup, 60_000).unref?.();
      n.show();
    }
  } catch {
    /* optional */
  }
}

function clipboardOcrHint(): string {
  if (process.platform === 'darwin') return t('main.notify.noClipboardImage', { keys: '⌘⌃⇧4' });
  if (process.platform === 'linux') return t('main.notify.noClipboardImage.linux');
  return t('main.notify.noClipboardImage', { keys: 'Win+Shift+S' });
}

function clipboardOcrReadyHint(): string {
  return t('main.notify.clipboardImageReady', {
    keys: formatAcceleratorForDisplay(monitorSettings.clipboardOcrShortcut),
  });
}
let lastPopupText: string = '';
let lastPopupAt: number = 0;
/** Latest strip still loading or collapsed — retarget here instead of spawning another. */
let inFlightPopup: BrowserWindow | null = null;
/** Where each strip was last asked to open, for which word, and its monotonic stamp. */
const stripTargets = new WeakMap<
  BrowserWindow,
  { x: number; y: number; space: ScreenCoordSpace; text: string; timestamp?: number }
>();
/** Popups that started closing; they are still in popupWindows until 'closed'. */
const closingPopups = new WeakSet<BrowserWindow>();
/** Popups the user pinned open; they ignore blur/outside clicks and are not reused for new lookups. */
const pinnedPopups = new WeakSet<BrowserWindow>();
/**
 * Full pop-ups that a lookup opened (Settings → Capture → Open lookups as → Full pop-up),
 * with the word's point they sit next to. `moved` is set once the user drags or resizes
 * the pop-up; from then on it stays where they put it. `side` is the side of the word it
 * took, and `placed` the positions the app last gave it (see panelMovedByHand).
 */
type PanelAnchor = {
  x: number;
  y: number;
  space: ScreenCoordSpace;
  moved: boolean;
  side?: PanelSide;
  placed?: Array<{ x: number; y: number }>;
};
const panelAnchors = new WeakMap<BrowserWindow, PanelAnchor>();
const ocrOverlayWindows = new Map<BrowserWindow, Electron.Display>();
let ocrOverlayDrag: {
  anchor: { x: number; y: number };
  mode: 'scan' | 'pin';
  timer: ReturnType<typeof setInterval> | null;
  sawDown: boolean;
} | null = null;
let ocrOverlayDisplayListener: (() => void) | null = null;
let contextHubWired = false;

function hasOpenOcrOverlay(): boolean {
  for (const win of ocrOverlayWindows.keys()) {
    if (!win.isDestroyed()) return true;
  }
  return false;
}

function isOcrOverlayWindow(win: BrowserWindow | null | undefined): boolean {
  return !!win && ocrOverlayWindows.has(win);
}
let hoverLookup: HoverLookupService | null = null;

// Native selection service
const nativeSelectionService: NativeSelectionService = !installerCommand ? createNativeSelectionService() : {
  start: async () => {},
  stop: async () => {},
  onSelection: () => {},
  isSupported: () => false,
  getStatus: () => ({ isRunning: false, platform: process.platform, method: 'installer' }),
};
let macAxPromptOpen = false;
let macAxPollTimer: ReturnType<typeof setInterval> | null = null;

function broadcastMonitorMode(): void {
  broadcastToWindows('monitor-mode-changed', { mode: monitorSettings.mode });
}

function setMonitoringMode(mode: MonitorMode): void {
  if (monitorSettings.mode === mode) {
    return;
  }
  monitorSettings = mergeMonitorSettings({ mode }, monitorSettings);
  saveMonitorSettingsFile(monitorSettings);
  applyMonitoringFromMode();
  applyHoverFromSettings();
  syncGlobalMonitorShortcuts();
  broadcastMonitorMode();
  updateTrayContextMenu();
}

function cycleMonitoringMode(): void {
  const order: MonitorMode[] = ['off', 'on', 'shortcut'];
  const i = order.indexOf(monitorSettings.mode);
  const next = order[(i + 1) % order.length];
  
  // Defer state change to prevent re-entrancy crash during globalShortcut callback
  setTimeout(() => {
    setMonitoringMode(next);
  }, 0);
}

function unregisterCycleMonitorShortcut(): void {
  if (registeredCycleAccelerator) {
    try {
      globalShortcut.unregister(registeredCycleAccelerator);
    } catch {
      /* ignore */
    }
    registeredCycleAccelerator = null;
  }
}

function unregisterTriggerShortcut(): void {
  if (registeredTriggerAccelerator) {
    try {
      globalShortcut.unregister(registeredTriggerAccelerator);
    } catch {
      /* ignore */
    }
    registeredTriggerAccelerator = null;
  }
}

/** Re-register cycle shortcut (always) and trigger shortcut (shortcut mode only). */
function syncGlobalMonitorShortcuts(): void {
  unregisterCycleMonitorShortcut();
  unregisterTriggerShortcut();
  if (shortcutsSuspended) return;

  const acc = monitorSettings.cycleShortcut;
  const ok = globalShortcut.register(acc, () => {
    setTimeout(() => cycleMonitoringMode(), 0);
  });
  if (ok) {
    registeredCycleAccelerator = acc;
  } else {
    log.warn('main', 'Failed to register cycle monitor shortcut', { acc });
  }

  if (monitorSettings.mode === 'shortcut') {
    const accTrigger = monitorSettings.triggerShortcut;
    const okTrigger = globalShortcut.register(accTrigger, () => {
      setTimeout(() => onTriggerShortcutAfterSelection(), 0);
    });
    if (okTrigger) {
      registeredTriggerAccelerator = accTrigger;
    } else {
      log.warn('main', 'Failed to register trigger shortcut', { acc: accTrigger });
    }
  }
}

type DynamicTriggerDecision =
  | {
      kind: 'selection';
      text: string;
      x: number;
      y: number;
      space: ScreenCoordSpace;
      origin: 'selection' | 'manual';
      /** True when resolved via blank-space or stored fallback. */
      fromFallback?: boolean;
      /** True when `(x, y)` sits on the actual selection (safe to hold there, never blank space). */
      anchorAtSelection?: boolean;
    }
  | { kind: 'word'; text: string; x: number; y: number; space: 'dip' }
  | { kind: 'none' };

/**
 * Universal spatial trigger rule across external apps and Phevere's own windows:
 *   1. Cursor directly on the active selection → whole selection wins (anchored at cursor).
 *   2. Cursor away on another actual word → hovered word wins (anchored at cursor).
 *   3. Cursor on blank/white space → fall back to the active selection, anchored beside the
 *      selection itself (`selectionAnchor`, or the stored selection's own position) rather than
 *      at the blank-space cursor.
 * If a live selection exists right now but was rejected (>2000 chars or punctuation-only),
 * do not replay an unrelated older stored selection.
 */
function resolveDynamicTrigger(input: {
  cursor: { x: number; y: number };
  word?: string;
  hasLiveSelection?: boolean;
  selectionText?: string;
  selectionAnchor?: { x: number; y: number; space: ScreenCoordSpace } | null;
  pointInSelection?: boolean;
  selectionOrigin: 'selection' | 'manual';
  fallbackSelection?: ContextEvent | null;
}): DynamicTriggerDecision {
  const rawSel = (input.selectionText || '').trim();
  const liveSel = rawSel && rawSel.length <= 2000 && isLookupWorthy(rawSel) ? rawSel : '';
  const liveRejected = (!!input.hasLiveSelection || !!rawSel) && !liveSel;
  const word = (input.word || '').trim();
  const fb = input.fallbackSelection && (input.fallbackSelection.text || '').trim() ? input.fallbackSelection : null;

  if (input.pointInSelection) {
    if (liveSel) {
      return {
        kind: 'selection',
        text: liveSel,
        x: input.cursor.x,
        y: input.cursor.y,
        space: 'dip',
        origin: input.selectionOrigin,
        fromFallback: false,
        anchorAtSelection: true,
      };
    }
    if (liveRejected) return { kind: 'none' };
    if (fb) {
      return {
        kind: 'selection',
        text: fb.text.trim(),
        x: fb.x,
        y: fb.y,
        space: eventCoordSpace(fb),
        origin: fb.origin === 'manual' ? 'manual' : 'selection',
        fromFallback: true,
        anchorAtSelection: true,
      };
    }
  }

  if (word) {
    return { kind: 'word', text: word, x: input.cursor.x, y: input.cursor.y, space: 'dip' };
  }

  if (liveSel) {
    // Blank-space trigger: pop up beside the selection itself whenever its bounds or stored anchor are known.
    const liveAnchor =
      input.selectionAnchor &&
      Number.isFinite(input.selectionAnchor.x) &&
      Number.isFinite(input.selectionAnchor.y)
        ? input.selectionAnchor
        : null;
    if (liveAnchor) {
      return {
        kind: 'selection',
        text: liveSel,
        x: liveAnchor.x,
        y: liveAnchor.y,
        space: liveAnchor.space,
        origin: input.selectionOrigin,
        fromFallback: true,
        anchorAtSelection: true,
      };
    }
    if (fb && fb.text.trim() === liveSel) {
      return {
        kind: 'selection',
        text: liveSel,
        x: fb.x,
        y: fb.y,
        space: eventCoordSpace(fb),
        origin: input.selectionOrigin,
        fromFallback: true,
        anchorAtSelection: true,
      };
    }
    return {
      kind: 'selection',
      text: liveSel,
      x: input.cursor.x,
      y: input.cursor.y,
      space: 'dip',
      origin: input.selectionOrigin,
      fromFallback: true,
      anchorAtSelection: false,
    };
  }
  if (liveRejected) return { kind: 'none' };
  if (fb) {
    return {
      kind: 'selection',
      text: fb.text.trim(),
      x: fb.x,
      y: fb.y,
      space: eventCoordSpace(fb),
      origin: fb.origin === 'manual' ? 'manual' : 'selection',
      fromFallback: true,
      anchorAtSelection: true,
    };
  }
  return { kind: 'none' };
}

function activeTriggerFallback(hover: HoverLookupService | null, now: number, dropManualWinId?: number): ContextEvent | null {
  if (typeof dropManualWinId === 'number' && lastTrueSelectionWinId === dropManualWinId) {
    lastTrueSelection = null;
    lastTrueSelectionWinId = null;
    hover?.clearSelectionHold();
  }
  if (!hover && lastTrueSelection && readNativeTypingSeq() !== lastTrueSelectionTypingSeq) {
    lastTrueSelection = null;
    lastTrueSelectionWinId = null;
  }
  if (
    lastTrueSelection &&
    (lastTrueSelection.text || '').trim() &&
    now - lastTrueSelection.timestamp <= TRIGGER_AFTER_SELECTION_MAX_MS &&
    (!hover || hover.isHeldBySelection(now))
  ) {
    return lastTrueSelection;
  }
  return null;
}

function openLookupFromTrigger(decision: DynamicTriggerDecision, senderWinId?: number): void {
  if (decision.kind === 'none') return;
  const now = Date.now();
  lastTriggerHandledAt = now;
  const ev: ContextEvent = {
    text: decision.text,
    x: decision.x,
    y: decision.y,
    timestamp: now,
    origin: decision.kind === 'word' ? 'hover' : decision.origin,
    coordSpace: decision.space,
    confidence: 0.95,
    ...(decision.kind === 'word' ? { requested: true } : {}),
  };
  // Update popup's active target without clobbering lastTrueSelection when following a hovered word.
  const prev = lastSelectionEvent && lastSelectionEvent.timestamp ? lastSelectionEvent.timestamp : 0;
  lastSelectionEvent = { ...ev, timestamp: Math.max(now, prev + 1) };
  lastSelectedText = decision.text;
  if (decision.kind === 'selection') {
    const keepExistingHold =
      decision.fromFallback === true &&
      !!lastTrueSelection &&
      lastTrueSelection.text.trim() === decision.text.trim() &&
      !!hoverLookup?.isHeldBySelection(now);
    if (!keepExistingHold) {
      lastTrueSelection = lastSelectionEvent;
      lastTrueSelectionWinId =
        decision.origin === 'manual'
          ? (typeof senderWinId === 'number' ? senderWinId : lastTrueSelectionWinId)
          : null;
      lastTrueSelectionTypingSeq = readNativeTypingSeq();
      // Only pin heldPoint when the anchor sits on the actual selection (never blank space).
      if (decision.anchorAtSelection === true) {
        const pt =
          decision.space === 'physical'
            ? physicalToDip(decision.x, decision.y)
            : { x: decision.x, y: decision.y };
        hoverLookup?.holdForSelection(pt, { text: decision.text, internal: decision.origin === 'manual' });
      }
    }
  }
  try {
    mainWindow?.webContents.send('selection-changed', decision.text);
  } catch {
    /* ignore */
  }
  rememberLookupSource(lastSelectionEvent);
  createPopupWindow(decision.x, decision.y, decision.space, true);
}

function openStoredSelectionForTrigger(ev: ContextEvent | null, now = Date.now()): boolean {
  if (!ev || !String(ev.text || '').trim()) {
    log.debug('main', 'Trigger shortcut: no stored selection');
    return false;
  }
  if (ev.origin === 'search') {
    log.debug('main', 'Trigger shortcut: ignoring search-origin entry');
    return false;
  }
  const age = now - ev.timestamp;
  if (age > TRIGGER_AFTER_SELECTION_MAX_MS) {
    log.debug('main', 'Trigger shortcut: selection too old', { ageMs: age });
    return false;
  }
  lastTriggerHandledAt = now;
  // Sync lastSelectionEvent before createPopupWindow reads it (a passive hover may have
  // overwritten lastSelectionEvent while lastTrueSelection stayed held).
  if (lastSelectionEvent !== ev) {
    const prev = lastSelectionEvent && lastSelectionEvent.timestamp ? lastSelectionEvent.timestamp : 0;
    lastSelectionEvent = { ...ev, timestamp: Math.max(now, prev + 1) };
    lastSelectedText = ev.text || '';
  }
  // The word was met in the window still in front: note it now, before the pop-up takes focus.
  rememberLookupSource(ev);
  createPopupWindow(ev.x, ev.y, eventCoordSpace(ev), true);
  return true;
}

/** True when `p` sits directly over one of our visible collapsed 36px icon strips. */
function isCursorOverCollapsedStrip(p: { x: number; y: number }): boolean {
  return popupWindows.some((w) => {
    if (!w || w.isDestroyed()) return false;
    if (typeof w.isVisible === 'function' && !w.isVisible()) return false;
    if (typeof w.isMinimized === 'function' && w.isMinimized()) return false;
    const b = typeof w.getBounds === 'function' ? w.getBounds() : null;
    if (!b || b.height > 64) return false;
    return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
  });
}

/**
 * Find the topmost visible Phevere text page containing `p` (skipping overlays and 36px icon strips).
 * Always-on-top windows (expanded pop-ups, quick panel, pinned OCR screenshots) strictly outrank
 * focused normal windows underneath so a focused mainWindow never steals triggers from a floating window.
 */
function findPhevereTextWindowAt(
  p: { x: number; y: number },
  scope: 'alwaysOnTop' | 'focused' | 'all' | boolean = 'focused',
): BrowserWindow | null {
  const mode: 'alwaysOnTop' | 'focused' | 'all' =
    typeof scope === 'boolean' ? (scope ? 'all' : 'focused') : scope;
  const isTextCandidate = (w: BrowserWindow | null | undefined): boolean => {
    if (!w || w.isDestroyed() || isOcrOverlayWindow(w)) return false;
    if (typeof w.isVisible === 'function' && !w.isVisible()) return false;
    if (typeof w.isMinimized === 'function' && w.isMinimized()) return false;
    if (typeof w.isFocusable === 'function' && !w.isFocusable()) return false;
    const b = typeof w.getBounds === 'function' ? w.getBounds() : w.getContentBounds?.();
    if (!b) return false;
    // Skip collapsed icon strips (<= 64px tall); they have toolbar buttons, not lookup text.
    if (popupWindows.includes(w) && b.height <= 64) return false;
    return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
  };
  const isTopmost = (w: BrowserWindow | null | undefined): boolean =>
    !!w && typeof w.isAlwaysOnTop === 'function' && w.isAlwaysOnTop();

  const focused = BrowserWindow.getFocusedWindow();
  const all = typeof BrowserWindow.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : [];

  // 1. Always-on-top focused window first (e.g. focused pinned pop-up / quick panel / OCR result).
  if (focused && isTopmost(focused) && isTextCandidate(focused)) {
    return focused;
  }

  // 2. Expanded pop-ups are always-on-top; check newest focus first.
  const orderedPopups = [...popupFocusOrder].reverse().concat([...popupWindows].reverse());
  for (const w of orderedPopups) {
    if (isTextCandidate(w)) return w;
  }

  // 3. Other always-on-top focusable Phevere windows (quick panel, pinned OCR screenshots).
  for (const w of all) {
    if (isTopmost(w) && isTextCandidate(w)) return w;
  }

  if (mode === 'alwaysOnTop') return null;

  // 4. Focused normal Phevere window (e.g. mainWindow / settingsWindow), ONLY when cursor is inside it.
  if (focused && isTextCandidate(focused)) {
    return focused;
  }

  // 5. Unfocused visible Phevere windows (only when native OS Z-order confirmed `own: true`,
  //    e.g. mainWindow sitting directly under the cursor while a strip pop-up holds focus).
  if (mode === 'all') {
    for (const w of all) {
      if (isTextCandidate(w)) return w;
    }
  }
  return null;
}

/**
 * Find the focused Phevere text window (or the owning Phevere window behind a focused 36px strip)
 * so pressing Alt+C on blank space outside the window still looks up its live DOM selection.
 */
function findFocusedPhevereTextWindow(): BrowserWindow | null {
  const isTextWindow = (w: BrowserWindow | null | undefined): boolean => {
    if (!w || w.isDestroyed() || isOcrOverlayWindow(w)) return false;
    if (typeof w.isVisible === 'function' && !w.isVisible()) return false;
    if (typeof w.isMinimized === 'function' && w.isMinimized()) return false;
    if (typeof w.isFocusable === 'function' && !w.isFocusable()) return false;
    const b = typeof w.getBounds === 'function' ? w.getBounds() : w.getContentBounds?.();
    if (popupWindows.includes(w) && b && b.height <= 64) return false;
    return true;
  };
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && isTextWindow(focused)) return focused;
  // When a collapsed 36px strip took focus after an in-app selection, keep checking that
  // owning Phevere window on subsequent outskirt-blank triggers (never hijack external holds).
  if (focused && popupWindows.includes(focused) && typeof lastTrueSelectionWinId === 'number') {
    const all = typeof BrowserWindow.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : [];
    const owner = all.find((w) => !w.isDestroyed() && w.webContents?.id === lastTrueSelectionWinId);
    if (owner && isTextWindow(owner)) return owner;
  }
  return null;
}

function onTriggerShortcutAfterSelection(): void {
  if (monitorSettings.mode !== 'shortcut') {
    return;
  }
  if (hasOpenOcrOverlay()) return;
  const now = Date.now();
  const hover = hoverLookup && hoverLookup.isRunning() ? hoverLookup : null;
  if (hover?.isPointerDown?.()) return;

  const seq = ++triggerLookupSeq;
  pendingExternalBlank = null;
  const cursor =
    hover && typeof hover.getCursorPoint === 'function'
      ? hover.getCursorPoint()
      : screen.getCursorScreenPoint();

  // Z-order for Phevere windows:
  //   1) Always-on-top text windows (expanded pop-ups, quick panel, pinned OCR)
  //   2) Collapsed 36px icon strips (sit above normal windows, contain no lookup text)
  //   3) Focused normal Phevere windows (mainWindow / settingsWindow) when cursor is inside them
  const ownAlwaysOnTop = findPhevereTextWindowAt(cursor, 'alwaysOnTop');
  if (ownAlwaysOnTop) {
    askPageAt(ownAlwaysOnTop, cursor, !!hover, seq);
    return;
  }

  if (isCursorOverCollapsedStrip(cursor)) {
    const fb =
      activeTriggerFallback(hover, now) ||
      (!hover && lastSelectionEvent && lastSelectionEvent.origin !== 'selection' && lastSelectionEvent.origin !== 'manual'
        ? lastSelectionEvent
        : null);
    if (fb && fb.origin !== 'search' && now - fb.timestamp <= TRIGGER_AFTER_SELECTION_MAX_MS) {
      openLookupFromTrigger({
        kind: 'selection',
        text: fb.text.trim(),
        x: fb.x,
        y: fb.y,
        space: eventCoordSpace(fb),
        origin: fb.origin === 'manual' ? 'manual' : 'selection',
        fromFallback: true,
        anchorAtSelection: true,
      });
    }
    return;
  }

  const ownFocused = findPhevereTextWindowAt(cursor, 'focused');
  if (ownFocused) {
    askPageAt(ownFocused, cursor, !!hover, seq);
    return;
  }

  // Hover disabled: if a Phevere text window is focused while the cursor rests on outskirt
  // blank space, still ask it for its live DOM selection before falling back to stored state.
  if (!hover) {
    const focusedOwn = findFocusedPhevereTextWindow();
    if (focusedOwn) {
      askPageAt(focusedOwn, cursor, false, seq);
      return;
    }
    if (lastTrueSelection && readNativeTypingSeq() !== lastTrueSelectionTypingSeq) {
      lastTrueSelection = null;
      lastTrueSelectionWinId = null;
      lastSelectionEvent = null;
      lastSelectedText = '';
      return;
    }
    openStoredSelectionForTrigger(lastTrueSelection || lastSelectionEvent, now);
    return;
  }

  // Dynamic live inspection at the current cursor: never replay a cached word from 60s ago,
  // and never let an open/focused pop-up block reading a word elsewhere on screen.
  if (typeof hover.probeAtPoint === 'function') {
    void hover.probeAtPoint(cursor.x, cursor.y).then((res) => {
      if (seq !== triggerLookupSeq || monitorSettings.mode !== 'shortcut' || hasOpenOcrOverlay()) return;
      if (hover.isPointerDown?.()) return;
      if (res.own) {
        const bgOwn = findPhevereTextWindowAt(cursor, 'all');
        if (bgOwn) {
          askPageAt(bgOwn, cursor, true, seq);
          return;
        }
        const fb = activeTriggerFallback(hover, Date.now());
        if (fb) {
          openLookupFromTrigger({
            kind: 'selection',
            text: fb.text.trim(),
            x: fb.x,
            y: fb.y,
            space: eventCoordSpace(fb),
            origin: fb.origin === 'manual' ? 'manual' : 'selection',
            fromFallback: true,
            anchorAtSelection: true,
          });
        }
        return;
      }

      // While a brand-new drag/double-click is settling and UIA has not seen the new selection
      // or a hovered word yet, do not replay a stale previous selection.
      if (res.selectionPending && !res.selectionText && !res.word) {
        return;
      }

      // Outskirt blank space while a Phevere text window is focused: ask that Phevere window
      // for its live DOM selection (and anchor beside it) before falling back to any external blank selection.
      if (!res.word && !res.pointInSelection && !res.selectionPending) {
        const focusedOwn = findFocusedPhevereTextWindow();
        if (focusedOwn) {
          if (res.liveSelection || res.selectionText) {
            pendingExternalBlank = {
              seq,
              hasLiveSelection: res.liveSelection,
              selectionText: res.selectionText,
              ...(res.selectionAnchor ? { selectionAnchor: res.selectionAnchor } : {}),
            };
          }
          askPageAt(focusedOwn, cursor, false, seq);
          return;
        }
      }

      const fallback = res.selectionPending ? null : activeTriggerFallback(hover, Date.now());
      let liveSelText = res.selectionText;
      if (
        liveSelText &&
        fallback &&
        fallback.origin === 'selection' &&
        fallback.text.length > liveSelText.length &&
        fallback.text.startsWith(liveSelText)
      ) {
        liveSelText = fallback.text;
      }
      const decision = resolveDynamicTrigger({
        cursor,
        word: res.word,
        hasLiveSelection: res.liveSelection,
        selectionText: liveSelText,
        selectionAnchor: res.selectionAnchor,
        pointInSelection: res.pointInSelection,
        selectionOrigin: 'selection',
        fallbackSelection: fallback,
      });
      openLookupFromTrigger(decision);
    });
    return;
  }

  // Fallback for minimal mocks without probeAtPoint.
  hover.requestNow();
}

function askPageForHoverWord(allowHover = true): boolean {
  const p = screen.getCursorScreenPoint();
  const win = findPhevereTextWindowAt(p, false);
  if (!win) return false;
  askPageAt(win, p, allowHover, ++triggerLookupSeq);
  return true;
}

function askPageAt(win: BrowserWindow, p: { x: number; y: number }, allowHover = true, seq?: number): void {
  const c = win.getContentBounds();
  const zoom = win.webContents.getZoomFactor() || 1;
  const payload: { x: number; y: number; screenX: number; screenY: number; allowHover?: boolean; seq?: number } = {
    x: (p.x - c.x) / zoom,
    y: (p.y - c.y) / zoom,
    screenX: p.x,
    screenY: p.y,
  };
  if (!allowHover) payload.allowHover = false;
  if (typeof seq === 'number') payload.seq = seq;
  win.webContents.send('hover-word-request', payload);
}

function askOwnWindowAt(x: number, y: number, allowHover = true, alwaysOnTopOnly = false): boolean {
  const win = findPhevereTextWindowAt({ x, y }, alwaysOnTopOnly ? 'alwaysOnTop' : 'all');
  if (!win) return false;
  askPageAt(win, { x, y }, allowHover, ++triggerLookupSeq);
  return true;
}

/** Linux desktop shortcut → `phevere --lookup-selection`: look up PRIMARY now, whatever the mode. */
const LOOKUP_SELECTION_FLAG = '--lookup-selection';

async function lookupSelectionFromCli(): Promise<void> {
  if (typeof nativeSelectionService.readCurrentSelection !== 'function') return;
  wireContextCaptureHubOnce();
  const ev = await nativeSelectionService.readCurrentSelection();
  if (!ev) {
    log.info('main', 'lookup-selection: nothing selected');
    return;
  }
  setLastSelectionEvent(ev);
  createPopupWindow(ev.x, ev.y, eventCoordSpace(ev), true);
}

function unregisterAccel(current: string | null): void {
  if (!current) return;
  try {
    globalShortcut.unregister(current);
  } catch {
    /* ignore */
  }
}

function registerOrWarn(acc: string, handler: () => void, label: string): string | null {
  try {
    const ok = globalShortcut.register(acc, handler);
    if (ok) return acc;
    log.warn('main', 'Failed to register shortcut', { label, acc });
  } catch (error) {
    log.warn('main', 'Exception registering shortcut', { label, acc, err: String(error) });
  }
  return null;
}

/** OCR / hover / grab / media / clipboard shortcuts from settings. */
function syncFixedAppShortcuts(): void {
  unregisterAccel(registeredOcrAccelerator);
  unregisterAccel(registeredHoverAccelerator);
  unregisterAccel(registeredGrabAccelerator);
  unregisterAccel(registeredReadWindowAccelerator);
  unregisterAccel(registeredClipboardOcrAccelerator);
  unregisterAccel(registeredMediaAccelerator);
  unregisterAccel(registeredClipboardHistoryAccelerator);
  registeredOcrAccelerator = null;
  registeredHoverAccelerator = null;
  registeredGrabAccelerator = null;
  registeredReadWindowAccelerator = null;
  registeredClipboardOcrAccelerator = null;
  registeredMediaAccelerator = null;
  registeredClipboardHistoryAccelerator = null;

  if (shortcutsSuspended) {
    syncQuickTranslateShortcuts();
    return;
  }

  registeredOcrAccelerator = registerOrWarn(
    monitorSettings.ocrShortcut,
    () => {
      setTimeout(() => {
        if (hasOpenOcrOverlay()) {
          closeOcrOverlay();
          log.info('main', 'OCR ROI overlay cancelled via shortcut');
          return;
        }
        void startOcrRegionCapture();
      }, 0);
    },
    'ocr',
  );

  registeredHoverAccelerator = registerOrWarn(
    monitorSettings.hoverShortcut,
    () => setTimeout(() => setHoverEnabled(!monitorSettings.hoverEnabled), 0),
    'hover',
  );

  registeredGrabAccelerator = registerOrWarn(
    monitorSettings.grabShortcut,
    () => setTimeout(() => void grabOcrUnderCursor(), 0),
    'grab',
  );

  registeredReadWindowAccelerator = registerOrWarn(
    monitorSettings.readWindowShortcut,
    () => setTimeout(() => void readForegroundWindowOcr(), 0),
    'read-window',
  );

  registeredClipboardOcrAccelerator = registerOrWarn(
    monitorSettings.clipboardOcrShortcut,
    () => setTimeout(() => void ocrClipboardImage(), 0),
    'clipboard-ocr',
  );

  registeredMediaAccelerator = registerOrWarn(
    monitorSettings.mediaShortcut,
    () => setTimeout(() => void lookupNowPlaying(), 0),
    'media',
  );

  registeredClipboardHistoryAccelerator = registerOrWarn(
    monitorSettings.clipboardHistoryShortcut,
    () => {
      setTimeout(() => {
        showOrRestoreMainWindow();
        try {
          mainWindow?.webContents.send('show-clipboard-history');
        } catch {
          /* ignore */
        }
      }, 0);
    },
    'clipboard-history',
  );

  syncQuickTranslateShortcuts();
}

function suspendGlobalShortcuts(): void {
  if (shortcutsSuspended) return;
  shortcutsSuspended = true;
  unregisterCycleMonitorShortcut();
  unregisterTriggerShortcut();
  syncFixedAppShortcuts();
}

function resumeGlobalShortcuts(): void {
  if (!shortcutsSuspended) return;
  shortcutsSuspended = false;
  syncGlobalMonitorShortcuts();
  syncFixedAppShortcuts();
}

function registerFixedAppShortcuts(): void {
  syncFixedAppShortcuts();
}

function setHoverEnabled(enabled: boolean): void {
  monitorSettings = mergeMonitorSettings({ hoverEnabled: enabled }, monitorSettings);
  saveMonitorSettingsFile(monitorSettings);
  applyHoverFromSettings();
  updateTrayContextMenu();
  broadcastToWindows('monitor-hover-changed', { hoverEnabled: enabled });
  log.info('main', enabled ? 'Hover lookup enabled' : 'Hover lookup disabled');
  notifyUser(
    t(enabled ? 'main.notify.hoverOn' : 'main.notify.hoverOff', {
      shortcut: formatAcceleratorForDisplay(monitorSettings.hoverShortcut),
    }),
    'hoverToggle',
  );
}

function applyHoverFromSettings(): void {
  const hover = ensureHoverLookup();
  if (monitorSettings.hoverEnabled && monitorSettings.mode !== 'off') {
    if (!hover.isRunning()) hover.start();
  } else if (hover.isRunning()) {
    hover.stop();
  }
}

/* ---------------------------------------------------------- quick translation */

let quickPrefs: QuickTranslatePrefs = loadQuickTranslatePrefs();
let quickBusy = false;
let quickPanel: BrowserWindow | null = null;
let quickSession: { text: string; backup: Awaited<ReturnType<typeof copySelection>>['backup']; hwnd: number | bigint | null } | null = null;

const QUICK_ENGINE_LABEL: Record<string, string> = {
  google: 'Google Translate',
  mymemory: 'MyMemory',
  deepl: 'DeepL',
  youdao: 'Youdao',
};

/** Both quick translation shortcuts, registered only while the feature is on. */
function syncQuickTranslateShortcuts(): void {
  unregisterAccel(registeredQuickReplaceAccelerator);
  unregisterAccel(registeredQuickPanelAccelerator);
  registeredQuickReplaceAccelerator = null;
  registeredQuickPanelAccelerator = null;
  if (shortcutsSuspended || !quickPrefs.enabled || !canSynthesizeKeys()) return;
  registeredQuickReplaceAccelerator = registerOrWarn(
    quickPrefs.replaceShortcut,
    () => setTimeout(() => void runQuickReplace(), 0),
    'quick-replace',
  );
  registeredQuickPanelAccelerator = registerOrWarn(
    quickPrefs.panelShortcut,
    () => setTimeout(() => void openQuickPanel(), 0),
    'quick-panel',
  );
}

/** The engines for the panel, the Translation engine from Settings first. */
function quickEngines(): Array<{ id: string; label: string }> {
  const available: string[] = dictionaryService.availableTranslationProviders();
  const preferred: string = loadTranslationPrefs().provider;
  const ordered = preferred !== 'auto' && available.includes(preferred) ? [preferred, ...available.filter((p) => p !== preferred)] : available;
  return ordered.map((id) => ({ id, label: QUICK_ENGINE_LABEL[id] || id }));
}

/** Translate and replace: copy, translate with the defaults, paste. */
async function runQuickReplace(): Promise<void> {
  if (quickBusy) return;
  quickBusy = true;
  clipboardService.pauseFor(4000);
  pauseClipboardImageWatcher(4000);
  try {
    const { text, backup } = await copySelection();
    noteOwnClipboardImageWrite();
    if (!text) return;
    const hit = await dictionaryService.translateText(text, quickPrefs.to, quickPrefs.from, loadTranslationPrefs().provider);
    if (!hit?.text) {
      notifyUser(t('main.notify.translateFailed'), null, 'Phevere', { type: 'settings', section: 'sources' });
      return;
    }
    clipboardService.pauseFor(2000);
    pauseClipboardImageWatcher(2000);
    await pasteText(shapeLike(text, hit.text), backup);
    noteOwnClipboardImageWrite();
  } catch (error) {
    log.warn('main', 'Quick translation failed', { err: String(error) });
  } finally {
    quickBusy = false;
  }
}

let quickPanelPinned = false;

function quickPanelWindow(): BrowserWindow {
  if (quickPanel && !quickPanel.isDestroyed()) return quickPanel;
  quickPanel = new BrowserWindow(withWin11Chrome({
    width: 440,
    height: 260,
    show: false,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: true,
    webPreferences: {
      preload: QUICK_PANEL_PRELOAD_WEBPACK_ENTRY,
      additionalArguments: uiLanguageArguments(),
      nodeIntegration: false,
      contextIsolation: true,
    },
  }, 'solid'));
  raiseFloatingWindowOnInteract(quickPanel);
  quickPanel.on('blur', () => {
    if (!quickPanelPinned) closeQuickPanel(false);
  });
  quickPanel.on('closed', () => {
    quickPanel = null;
    quickPanelPinned = false;
  });
  quickPanel.webContents.on('did-finish-load', () => {
    quickPanelPinned = false;
  });
  void quickPanel.loadURL(QUICK_PANEL_WEBPACK_ENTRY);
  return quickPanel;
}

/** Choose a translation: copy the selection, then show the panel near the pointer. */
async function openQuickPanel(): Promise<void> {
  if (quickBusy) return;
  quickBusy = true;
  clipboardService.pauseFor(4000);
  pauseClipboardImageWatcher(4000);
  try {
    const hwnd = foregroundWindowHandle();
    const { text, backup } = await copySelection();
    noteOwnClipboardImageWrite();
    if (!text) return;
    quickSession = { text, backup, hwnd };
    const win = quickPanelWindow();
    if (!(quickPanelPinned && win.isVisible())) {
      const cur = screen.getCursorScreenPoint();
      const [w, h] = win.getSize();
      const placed = placePopupNearPoint(cur.x, cur.y, w, h, { space: 'dip' });
      win.setPosition(placed.x, placed.y);
    }
    const payload = {
      text,
      from: quickPrefs.from,
      to: quickPrefs.to,
      pinned: quickPanelPinned,
      providers: quickEngines(),
      languages: dictionaryService.getSupportedLanguages().map((l) => ({ code: l.code, name: l.name })),
    };
    const send = () => {
      if (win.isDestroyed()) return;
      win.webContents.send('quick-panel-open', payload);
      win.show();
      win.focus();
    };
    if (win.webContents.isLoadingMainFrame()) win.webContents.once('did-finish-load', send);
    else send();
  } catch (error) {
    log.warn('main', 'Quick translation panel failed', { err: String(error) });
  } finally {
    quickBusy = false;
  }
}

/** Hide the panel, give focus back to the app the text came from, and paste when one was chosen. */
function closeQuickPanel(paste: string | false): void {
  const session = quickSession;
  quickSession = null;
  quickPanelPinned = false;
  if (quickPanel && !quickPanel.isDestroyed() && quickPanel.isVisible()) quickPanel.hide();
  if (!session) return;
  focusWindowHandle(session.hwnd);
  if (process.platform === 'darwin') app.hide();
  if (paste === false) return;
  clipboardService.pauseFor(2000);
  pauseClipboardImageWatcher(2000);
  setTimeout(() => {
    void pasteText(shapeLike(session.text, paste), session.backup).finally(() => {
      noteOwnClipboardImageWrite();
    });
  }, 120);
}

ipcMain.handle('quick-panel-translate', async (_e, req: { from?: string; to?: string; provider?: string }) => {
  if (!quickSession) return null;
  const provider = (req?.provider || 'auto') as Parameters<typeof dictionaryService.translateText>[3];
  const hit = await dictionaryService.translateText(quickSession.text, req?.to || 'auto', req?.from || 'auto', provider);
  return hit?.text ? { text: hit.text, language: hit.language, detected: hit.detectedSourceLanguage } : null;
});
ipcMain.on('quick-panel-choose', (_e, text: string) => closeQuickPanel(String(text || '')));
ipcMain.on('quick-panel-cancel', () => closeQuickPanel(false));
ipcMain.on('quick-panel-set-pinned', (_e, pinned: boolean) => {
  quickPanelPinned = !!pinned;
});
ipcMain.on('quick-panel-resize', (_e, height: number) => {
  if (!quickPanel || quickPanel.isDestroyed() || !Number.isFinite(height)) return;
  const b = quickPanel.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const maxH = Math.max(120, Math.min(560, wa.height - 20));
  const nextH = Math.max(120, Math.min(maxH, Math.round(height)));
  const maxY = wa.y + wa.height - nextH - 10;
  const nextY = Math.max(wa.y + 10, Math.min(b.y, maxY));
  const maxX = wa.x + wa.width - b.width - 10;
  const nextX = Math.max(wa.x + 10, Math.min(b.x, maxX));
  quickPanel.setBounds({ x: Math.round(nextX), y: Math.round(nextY), width: b.width, height: nextH }, false);
});

ipcMain.handle('quick-translate-get', () => ({
  prefs: quickPrefs,
  supported: canSynthesizeKeys(),
  languages: dictionaryService.getSupportedLanguages().map((l) => ({ code: l.code, name: l.name })),
}));

function allMonitorShortcuts(s = monitorSettings): string[] {
  return [
    s.cycleShortcut,
    s.triggerShortcut,
    s.ocrShortcut,
    s.hoverShortcut,
    s.grabShortcut,
    s.readWindowShortcut,
    s.clipboardOcrShortcut,
    s.mediaShortcut,
    s.clipboardHistoryShortcut,
  ];
}

function takenMonitorShortcuts(): string[] {
  if (shortcutsSuspended) return [];
  const taken: string[] = [];
  if (!registeredCycleAccelerator) taken.push('cycle');
  if (monitorSettings.mode === 'shortcut' && !registeredTriggerAccelerator) taken.push('trigger');
  if (!registeredOcrAccelerator) taken.push('ocr');
  if (!registeredHoverAccelerator) taken.push('hover');
  if (!registeredGrabAccelerator) taken.push('grab');
  if (!registeredReadWindowAccelerator) taken.push('readWindow');
  if (!registeredClipboardOcrAccelerator) taken.push('clipboardOcr');
  if (!registeredMediaAccelerator) taken.push('media');
  if (!registeredClipboardHistoryAccelerator) taken.push('clipboardHistory');
  return taken;
}

ipcMain.handle('shortcuts-suspend', () => {
  suspendGlobalShortcuts();
  return { success: true };
});

ipcMain.handle('shortcuts-resume', () => {
  resumeGlobalShortcuts();
  return { success: true };
});

ipcMain.handle('quick-translate-set', (_e, patch: Partial<QuickTranslatePrefs>) => {
  const next = { ...quickPrefs, ...(patch || {}) };
  if (next.enabled) {
    const replace = (next.replaceShortcut || '').trim();
    const panel = (next.panelShortcut || '').trim();
    const nReplace = normalizeAccelerator(replace);
    const nPanel = normalizeAccelerator(panel);
    if (!replace || !panel || !nReplace || !nPanel) {
      return { success: false, error: t('main.shortcuts.invalid'), prefs: quickPrefs };
    }
    const takenNorm = new Set(allMonitorShortcuts().map((a) => normalizeAccelerator(a)).filter(Boolean));
    if (nReplace === nPanel || takenNorm.has(nReplace) || takenNorm.has(nPanel)) {
      return { success: false, error: t('main.shortcuts.mustDiffer'), prefs: quickPrefs };
    }
    if (checkAcceleratorSyntax(replace) === 'invalid' || checkAcceleratorSyntax(panel) === 'invalid') {
      return { success: false, error: t('main.shortcuts.invalid'), prefs: quickPrefs };
    }
  }
  // Save even when another app holds a shortcut, so the reader can pick a different one.
  quickPrefs = saveQuickTranslatePrefs(next, quickPrefs);
  shortcutsSuspended = false;
  syncGlobalMonitorShortcuts();
  syncFixedAppShortcuts();
  const inUse: string[] = [];
  if (quickPrefs.enabled && !registeredQuickReplaceAccelerator) inUse.push('replace');
  if (quickPrefs.enabled && !registeredQuickPanelAccelerator) inUse.push('panel');
  return { success: true, prefs: quickPrefs, taken: inUse };
});

// The scanned-text window translates into the quick-translation target, with the Translation engine from Settings.
configureOcrResultTranslate({
  languages: () => dictionaryService.getSupportedLanguages().map((l) => ({ code: l.code, name: l.name })),
  target: (sample) => pageTarget(dictionaryService, sample, quickPrefs.to),
  setTarget: (code) => {
    if (code) quickPrefs = saveQuickTranslatePrefs({ to: code }, quickPrefs);
  },
  translate: (texts, to, wanted) => translateUnits(dictionaryService, texts, to, { provider: loadTranslationPrefs().provider, wanted }),
});
configureOcrResultClipboard({ onWriteImage: noteOwnClipboardImageWrite });
configureOcrResultPinnedChange(() => updateTrayContextMenu());

function ownRegisteredNormalizedSet(): Set<string> {
  const active = [
    registeredCycleAccelerator,
    registeredTriggerAccelerator,
    registeredOcrAccelerator,
    registeredHoverAccelerator,
    registeredGrabAccelerator,
    registeredReadWindowAccelerator,
    registeredClipboardOcrAccelerator,
    registeredMediaAccelerator,
    registeredClipboardHistoryAccelerator,
    registeredQuickReplaceAccelerator,
    registeredQuickPanelAccelerator,
  ];
  return new Set(active.map((a) => (a ? normalizeAccelerator(a) : '')).filter(Boolean));
}

function checkAcceleratorSyntax(accelerator: string): 'ok' | 'taken' | 'invalid' {
  const acc = (accelerator || '').trim();
  if (!acc || !normalizeAccelerator(acc)) return 'invalid';
  if (ownRegisteredNormalizedSet().has(normalizeAccelerator(acc))) return 'ok';
  try {
    const ok = globalShortcut.register(acc, () => {});
    if (ok) {
      globalShortcut.unregister(acc);
      return 'ok';
    }
    return 'taken';
  } catch {
    return 'invalid';
  }
}

function applyMonitoringFromMode(): void {
  if (monitorSettings.mode === 'off') {
    void stopSelectionMonitoring();
  } else {
    startSelectionMonitoring();
  }
}

/** Resolve tray/window icon — __dirname can differ when webpack moves the main bundle. */
function resolveTrayIconPath(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'tray-icon.png');
  }
  const candidates = [
    path.join(__dirname, '../../resources/tray-icon.png'),
    path.join(app.getAppPath(), 'resources', 'tray-icon.png'),
    path.join(process.cwd(), 'resources', 'tray-icon.png'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return p;
      }
    } catch {
      /* ignore */
    }
  }
  return candidates[0];
}

function resolveAppIconPath(): string | null {
  const darwinPackaged = [
    path.join(process.resourcesPath, `${app.getName()}.icns`),
    path.join(process.resourcesPath, 'phevere.icns'),
    path.join(process.resourcesPath, 'Phevere.icns'),
    path.join(process.resourcesPath, 'icon.icns'),
    path.join(process.resourcesPath, 'icon.png'),
    path.join(process.resourcesPath, 'tray-icon.png'),
  ];
  const darwinDev = [
    path.join(process.cwd(), 'packaging', 'icon.icns'),
    path.join(process.cwd(), 'packaging', 'icon.png'),
    path.join(process.cwd(), 'resources', 'tray-icon.png'),
  ];
  // Linux: nativeImage cannot decode .ico; ship and prefer the PNG.
  const linuxPackaged = [
    path.join(process.resourcesPath, 'icon.png'),
    path.join(process.resourcesPath, 'tray-icon.png'),
  ];
  const linuxDev = [
    path.join(process.cwd(), 'packaging', 'icon.png'),
    path.join(process.cwd(), 'resources', 'tray-icon.png'),
  ];
  const otherPackaged = [
    path.join(process.resourcesPath, 'icon.ico'),
    path.join(process.resourcesPath, 'tray-icon.png'),
    path.join(path.dirname(process.execPath), 'icon.ico'),
  ];
  const otherDev = [
    path.join(process.cwd(), 'packaging', 'icon.ico'),
    path.join(process.cwd(), 'packaging', 'icon.png'),
    path.join(process.cwd(), 'resources', 'tray-icon.png'),
  ];
  const candidates = app.isPackaged
    ? process.platform === 'darwin'
      ? darwinPackaged
      : process.platform === 'linux'
        ? linuxPackaged
        : otherPackaged
    : process.platform === 'darwin'
      ? darwinDev
      : process.platform === 'linux'
        ? linuxDev
        : otherDev;
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function getTrayIconPath(): string {
  return resolveTrayIconPath();
}

/** macOS Dock ignores BrowserWindow `icon`; set it after ready. */
function applyDockIcon(): void {
  if (process.platform !== 'darwin') return;
  try {
    if (!app.dock) return;
    const p = resolveAppIconPath();
    if (!p) return;
    const img = nativeImage.createFromPath(p);
    if (!img.isEmpty()) {
      app.dock.setIcon(img);
    }
  } catch (e) {
    log.warn('main', 'dock.setIcon failed', { err: String(e) });
  }
}

/** Taskbar / window chrome — prefer .ico in packaged builds. */
function loadWindowIcon(): Electron.NativeImage | undefined {
  try {
    const p = resolveAppIconPath() || resolveTrayIconPath();
    if (!p || !fs.existsSync(p)) {
      log.warn('main', 'App icon file missing', { p });
      return undefined;
    }
    const img = nativeImage.createFromPath(p);
    if (!img.isEmpty()) {
      return img;
    }
    log.warn('main', 'App icon image empty', { p });
  } catch (e) {
    log.warn('main', 'App icon load failed', { err: String(e) });
  }
  return undefined;
}

function withPopupDevFlag(entryUrl: string): string {
  const sep = entryUrl.includes('?') ? '&' : '?';
  return `${entryUrl}${sep}phevere_dev=${app.isPackaged ? '0' : '1'}`;
}

function showOrRestoreMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  try {
    if (process.platform === 'win32' || process.platform === 'linux') {
      mainWindow.setSkipTaskbar(false);
    }
  } catch {
    /* ignore */
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
}

/** Hide a window to tray (main window only — uses concrete BrowserWindow from IPC sender when global ref is stale). */
function hideMainToTray(target: BrowserWindow): void {
  if (!target || target.isDestroyed()) {
    return;
  }
  try {
    if (process.platform === 'win32' || process.platform === 'linux') {
      target.setSkipTaskbar(true);
    }
  } catch {
    /* ignore */
  }
  target.hide();
}

/** "Restart to update" once a release is downloaded; "Update to …" when one waits for the user. */
function updateTrayItems(): Electron.MenuItemConstructorOptions[] {
  const state = getUpdateState();
  if (!state.available || state.status === 'installing') return [];
  const version = state.available.version;
  const label =
    state.status === 'ready'
      ? t('main.tray.update.restart', { version })
      : state.canInstall
        ? t('main.tray.update.install', { version })
        : t('main.tray.update.download', { version });
  return [{ label, click: () => void installUpdateNow() }, { type: 'separator' }];
}

function buildTrayContextMenu(): Electron.Menu {
  return Menu.buildFromTemplate([
    ...updateTrayItems(),
    {
      label: t('main.tray.open'),
      click: () => showOrRestoreMainWindow(),
    },
    {
      label: t('main.menu.settings'),
      click: () => {
        createSettingsWindow();
      },
    },
    { type: 'separator' },
    {
      label: t('main.tray.selectionMode'),
      submenu: [
        {
          label: t('common.off'),
          type: 'radio',
          checked: monitorSettings.mode === 'off',
          click: () => setMonitoringMode('off'),
        },
        {
          label: t('common.on'),
          type: 'radio',
          checked: monitorSettings.mode === 'on',
          click: () => setMonitoringMode('on'),
        },
        {
          label: t('main.tray.selectionMode.shortcut'),
          type: 'radio',
          checked: monitorSettings.mode === 'shortcut',
          click: () => setMonitoringMode('shortcut'),
        },
      ],
    },
    {
      label: t('main.tray.hoverLookup'),
      type: 'checkbox',
      checked: !!monitorSettings.hoverEnabled,
      accelerator: monitorSettings.hoverShortcut,
      click: (item) => setHoverEnabled(!!item.checked),
    },
    {
      label: t('main.tray.scanRegion'),
      accelerator: monitorSettings.ocrShortcut,
      click: () => {
        if (hasOpenOcrOverlay()) {
          closeOcrOverlay();
        } else {
          void startOcrRegionCapture('scan');
        }
      },
    },
    {
      label: t('main.tray.pinRegion'),
      click: () => {
        if (hasOpenOcrOverlay()) {
          closeOcrOverlay();
        } else {
          void startOcrRegionCapture('pin');
        }
      },
    },
    ...(pinnedOcrWindowCount() > 0
      ? [
          {
            label: t('main.tray.closePinned'),
            click: () => closeAllPinnedOcrWindows(),
          },
        ]
      : []),
    {
      label: t('main.tray.scanUnderPointer'),
      accelerator: monitorSettings.grabShortcut,
      click: () => void grabOcrUnderCursor(),
    },
    {
      label: t('main.tray.scanActiveWindow'),
      accelerator: monitorSettings.readWindowShortcut,
      click: () => void readForegroundWindowOcr(),
    },
    {
      label: t('main.tray.scanClipboardImage'),
      accelerator: monitorSettings.clipboardOcrShortcut,
      click: () => void ocrClipboardImage(),
    },
    {
      label: t('main.tray.lookUpNowPlaying'),
      accelerator: monitorSettings.mediaShortcut,
      click: () => void lookupNowPlaying(),
    },
    {
      label: t('main.tray.clipboardHistory'),
      accelerator: monitorSettings.clipboardHistoryShortcut,
      click: () => {
        showOrRestoreMainWindow();
        try {
          mainWindow?.webContents.send('show-clipboard-history');
        } catch {
          /* ignore */
        }
      },
    },
    { type: 'separator' },
    ...(process.platform === 'darwin'
      ? [
          {
            label: t('main.tray.macAccessibilitySettings'),
            click: () => {
              nativeSelectionService.requestAccessibilityPrompt?.();
              void openMacAccessibilitySettings()
                .then(() => pollMacAccessibilityThenStart())
                .catch((err) => log.warn('main', 'Open Accessibility settings failed', { err: String(err) }));
            },
          } as Electron.MenuItemConstructorOptions,
          {
            label: t('main.tray.macScreenRecordingSettings'),
            click: () => {
              void openMacScreenRecordingSettings().catch((err) =>
                log.warn('main', 'Open Screen Recording settings failed', { err: String(err) }),
              );
            },
          } as Electron.MenuItemConstructorOptions,
        ]
      : []),
    {
      label: t('main.tray.quit'),
      click: () => {
        void quitPhevere();
      },
    },
  ]);
}

/** Orderly shutdown so UIA / OCR / Python child trees do not become zombies. */
async function quitPhevere(): Promise<void> {
  if (appIsQuitting) return;
  appIsQuitting = true;
  log.info('main', 'Quit Phevere (orderly)');

  try {
    hoverLookup?.stop();
  } catch {
    /* ignore */
  }
  stopMacAxPoll();
  try {
    closeWorkProgress();
  } catch {
    /* ignore */
  }

  const hideWin = (win: BrowserWindow | null | undefined) => {
    try {
      if (win && !win.isDestroyed()) win.hide();
    } catch {
      /* ignore */
    }
  };
  for (const w of ocrOverlayWindows.keys()) hideWin(w);
  popupWindows.forEach((w) => hideWin(w));
  hideWin(settingsWindow);
  externalWindows.forEach((w) => hideWin(w));
  hideWin(mainWindow);

  const bounded = (p: Promise<unknown>, ms: number) =>
    Promise.race([p, new Promise<void>((resolve) => setTimeout(resolve, ms))]);

  try {
    stopClipboardImageWatcher();
    clipboardService.stopMonitoring();
  } catch {
    /* ignore */
  }
  try {
    globalShortcut.unregisterAll();
  } catch {
    /* ignore */
  }
  try {
    ocrEngine.dispose?.();
  } catch (e) {
    log.warn('main', 'ocr dispose on quit', { err: String(e) });
  }
  try {
    stopVocabEnricher();
  } catch {
    /* ignore */
  }

  // Flush pending review/progress sync before closing SQLite so other devices see finished turns.
  await bounded(accountService.flushSync(2500).catch((): undefined => undefined), 2800);
  try {
    accountService.disposeAccount();
  } catch {
    /* ignore */
  }

  // UIA join() used to block the main thread 10s+ (Promise.race never fired) and ghost the tray.
  await Promise.allSettled([
    bounded(stopSelectionMonitoring().catch((): undefined => undefined), 800),
    bounded(closeLocalDb().catch((): undefined => undefined), 700),
  ]);

  // Launch any downloaded auto-update only after sync, selection/OCR, and SQLite have stopped
  // so the Windows silent installer never races open file locks.
  await installPendingOnQuit();

  const closeWin = (win: BrowserWindow | null | undefined) => {
    try {
      if (win && !win.isDestroyed()) win.destroy();
    } catch {
      /* ignore */
    }
  };
  stopOcrOverlayDrag();
  for (const w of ocrOverlayWindows.keys()) closeWin(w);
  ocrOverlayWindows.clear();
  popupWindows.forEach((w) => closeWin(w));
  popupWindows = [];
  closeWin(settingsWindow);
  settingsWindow = null;
  externalWindows.forEach((w) => closeWin(w));
  externalWindows = [];
  closeWin(mainWindow);
  mainWindow = null;
  for (const w of BrowserWindow.getAllWindows()) closeWin(w);

  if (tray && !tray.isDestroyed()) {
    try {
      tray.destroy();
    } catch {
      /* ignore */
    }
    tray = null;
  }

  try {
    app.exit(0);
  } catch {
    process.exit(0);
  }
  setTimeout(() => {
    process.exit(0);
  }, 400);
}

if (!app.isPackaged) {
  const stopFromCli = () => {
    void quitPhevere();
  };
  process.once('SIGINT', stopFromCli);
  process.once('SIGTERM', stopFromCli);
}

function updateTrayContextMenu(): void {
  if (!tray || tray.isDestroyed()) return;
  // macOS: setContextMenu makes a left-click open the menu. We pop up on right-click.
  if (process.platform === 'darwin') return;
  tray.setContextMenu(buildTrayContextMenu());
}

/** 1×1 PNG fallback so Tray never receives an empty image on Windows. */
const TRAY_FALLBACK_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function createTray(): void {
  if (tray && !tray.isDestroyed()) {
    return;
  }
  let image: Electron.NativeImage;
  try {
    image = nativeImage.createFromPath(getTrayIconPath());
    if (image.isEmpty()) {
      throw new Error('tray image empty');
    }
  } catch {
    try {
      image = nativeImage.createFromDataURL(`data:image/png;base64,${TRAY_FALLBACK_PNG}`);
    } catch {
      image = nativeImage.createEmpty();
    }
  }
  // Menu bar extras are ~16pt. Passing a 44px bitmap without scaleFactor made
  // Electron treat it as 44pt — twice as tall as Clock / Control Centre.
  if (!image.isEmpty()) {
    const { width, height } = image.getSize();
    if (process.platform === 'darwin') {
      const px = 32;
      const square = image.resize({ width: px, height: px, quality: 'best' });
      image = nativeImage.createFromBuffer(square.toPNG(), { scaleFactor: 2 });
    } else if (width > 32 || height > 32) {
      image = image.resize({ width: 32, height: 32, quality: 'best' });
    }
  }
  tray = new Tray(image);
  tray.setToolTip('Phevere');
  try {
    tray.setIgnoreDoubleClickEvents(true);
  } catch {
    /* older Electron */
  }
  // Left-click: main window. Right-click: menu only (some builds also emit `click`).
  let ignoreNextClick = false;
  tray.on('right-click', () => {
    ignoreNextClick = true;
    if (process.platform === 'darwin') {
      tray?.popUpContextMenu(buildTrayContextMenu());
    }
    setTimeout(() => {
      ignoreNextClick = false;
    }, 400);
  });
  tray.on('click', () => {
    if (ignoreNextClick) return;
    showOrRestoreMainWindow();
  });
  tray.on('balloon-click', () => {
    const target = lastBalloonTarget;
    lastBalloonTarget = null;
    if (lastBalloonClearTimer) {
      clearTimeout(lastBalloonClearTimer);
      lastBalloonClearTimer = null;
    }
    handleDesktopNotificationClick(target);
  });
  tray.on('balloon-closed', () => {
    if (!lastBalloonTarget) return;
    if (lastBalloonClearTimer) clearTimeout(lastBalloonClearTimer);
    lastBalloonClearTimer = setTimeout(() => {
      lastBalloonTarget = null;
      lastBalloonClearTimer = null;
    }, 2000);
    lastBalloonClearTimer.unref?.();
  });
  if (process.platform !== 'darwin') {
    tray.setContextMenu(buildTrayContextMenu());
  }
}

/**
 * Linux: Electron picks the tray backend once, in `new Tray`. With no
 * StatusNotifier host on the bus yet (panel still starting at login, or GNOME
 * without AppIndicator) it falls back to an XEmbed icon, which Wayland panels
 * never show. Probe first, and rebuild the Tray when a host appears.
 */
async function initTray(): Promise<void> {
  if (process.platform !== 'linux') {
    createTray();
    return;
  }
  const session = linuxSessionInfo();
  let state: Awaited<ReturnType<typeof probeTrayHost>> = 'unknown';
  try {
    state = await probeTrayHost();
  } catch {
    /* treat as unknown */
  }
  createTray();
  if (state === 'ready') {
    log.info('main', 'Tray: StatusNotifier host ready', session);
    return;
  }
  if (state === 'unknown') {
    log.warn('main', 'Tray: no gdbus, busctl or dbus-send; cannot check for a StatusNotifier host', session);
    return;
  }
  log.warn('main', 'Tray: no StatusNotifier host yet; waiting for one', session);
  watchTrayHost({
    onReady: () => {
      log.info('main', 'Tray: StatusNotifier host appeared; recreating tray', session);
      if (tray && !tray.isDestroyed()) {
        try {
          tray.destroy();
        } catch {
          /* ignore */
        }
      }
      tray = null;
      createTray();
    },
    onSlow: () => {
      log.error('main', 'Tray: still no StatusNotifier host; tray icon is not visible', session);
      // X11 panels with a legacy system tray still show the XEmbed fallback.
      const xembedHidden = session.sessionType === 'wayland' || /gnome/i.test(session.desktop);
      if (!xembedHidden) return;
      try {
        notifyUser(
          t(/gnome/i.test(session.desktop) ? 'main.notify.noTray.gnome' : 'main.notify.noTray'),
          null,
          'Phevere',
          { type: 'main' },
        );
      } catch {
        /* optional */
      }
    },
  });
}

// Open custom wiki window in standalone web window (not inside dictionary popup)
ipcMain.on('open-wiki', (_e, term: string, language?: string) => {
  try {
    if (!term || typeof term !== 'string' || term.trim().length === 0) {
      log.warn('main', 'Invalid Wikipedia term', { term: String(term) });
      return;
    }

    const cleanTerm = term.trim();
    const lang = typeof language === 'string' && /^[a-z]{2,3}$/i.test(language.trim()) ? language.trim().toLowerCase() : 'en';
    const url = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(cleanTerm.replace(/ /g, '_'))}`;
    log.info('main', 'Open Wikipedia', { term: cleanTerm, lang });
    createWebWindow(url);
  } catch (error) {
    log.error('main', 'Error opening Wikipedia', { err: String(error) });
  }
});

/** Win11 is NT 10.0 build 22000+. Mica/Acrylic on Win10 leaves a fully transparent hole. */
function supportsWin11Material(): boolean {
  if (process.platform !== 'win32') return false;
  const parts = os.release().split('.').map((n) => parseInt(n, 10) || 0);
  return parts[0] === 10 && (parts[2] || 0) >= 22000;
}

/** Win11 Fluent: opaque durable windows (native caption overlay); pop-ups are solid paper.
 *  macOS durable windows: hiddenInset traffic lights (same 40px caption as Windows WCO). */
function withWin11Chrome(
  opts: Electron.BrowserWindowConstructorOptions,
  material: 'mica' | 'acrylic' | 'none' | 'solid' = 'mica',
): Electron.BrowserWindowConstructorOptions {
  // Pop-ups paint their own paper background. A backgrounded material on a frameless window
  // adds a strip of non-client frame below the page (14 px at 125 %), seen as a grey margin.
  if (material === 'solid') return { backgroundColor: '#F4F0EA', ...opts };
  if (process.platform === 'darwin' && material === 'none') {
    const { frame: _frame, titleBarOverlay: _overlay, ...rest } = opts;
    return {
      backgroundColor: '#F4F0EA',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 12, y: 12 },
      ...rest,
    };
  }
  if (process.platform === 'win32' && material === 'none') {
    const { frame: _frame, ...rest } = opts;
    return {
      backgroundColor: '#F4F0EA',
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#F4F0EA',
        symbolColor: '#1c1917',
        height: 40,
      },
      ...rest,
    };
  }
  if (process.platform !== 'win32' || material === 'none' || !supportsWin11Material()) {
    return { backgroundColor: '#F4F0EA', ...opts };
  }
  return {
    backgroundMaterial: material,
    ...opts,
    // Fully transparent + OS-dark Mica reads as a black hole. Light themeSource
    // keeps DWM on the light material; paper-tinted 0-alpha avoids a black first paint.
    backgroundColor: opts.backgroundColor ?? 'rgba(244, 240, 234, 0)',
  };
}

function markWin32CaptionOverlay(win: BrowserWindow): void {
  if (process.platform !== 'win32') return;
  const inject = (): void => {
    if (win.isDestroyed()) return;
    void win.webContents
      .executeJavaScript(`document.documentElement.classList.add('has-wco')`)
      .catch((): undefined => undefined);
  };
  win.webContents.on('dom-ready', inject);
}

function markDarwinInsetChrome(win: BrowserWindow): void {
  if (process.platform !== 'darwin') return;
  const inject = (): void => {
    if (win.isDestroyed()) return;
    void win.webContents
      .executeJavaScript(`document.documentElement.classList.add('has-inset-chrome')`)
      .catch((): undefined => undefined);
  };
  win.webContents.on('dom-ready', inject);
}

/**
 * Show a window created with show:false on its first paint. ready-to-show can
 * be skipped when that first load is interrupted (a rebuild, a reload), which
 * left the main or settings window existing but invisible; the page finishing
 * its load shows it too.
 */
function showWhenLoaded(win: BrowserWindow): void {
  const reveal = (): void => {
    if (!win.isDestroyed() && !win.isVisible()) win.show();
  };
  win.once('ready-to-show', reveal);
  win.webContents.once('did-finish-load', () => setTimeout(reveal, 400));
}

function markDurableWindowChrome(win: BrowserWindow): void {
  markWin32CaptionOverlay(win);
  markDarwinInsetChrome(win);
}

/** CSS blur off while the user drags an edge. Durable windows do not use Mica. */
function wireLiveResizeLite(win: BrowserWindow): void {
  let live = false;
  let endTimer: ReturnType<typeof setTimeout> | null = null;
  const begin = (): void => {
    if (win.isDestroyed()) return;
    if (!live) {
      live = true;
      try {
        win.webContents.send('main-window-resizing', true);
      } catch {
        /* loading */
      }
    }
    if (endTimer) clearTimeout(endTimer);
    endTimer = setTimeout(finish, 160);
  };
  const finish = (): void => {
    endTimer = null;
    if (!live || win.isDestroyed()) {
      live = false;
      return;
    }
    live = false;
    try {
      win.webContents.send('main-window-resizing', false);
    } catch {
      /* ignore */
    }
  };
  win.on('will-resize', begin);
  win.on('resize', begin);
  win.on('resized', () => {
    if (endTimer) clearTimeout(endTimer);
    finish();
  });
}

const createMainWindow = (): void => {
  const windowIcon = loadWindowIcon();
  // Create the browser window.
  mainWindow = new BrowserWindow(withWin11Chrome({
    height: 600,
    width: 800,
    minWidth: 560,
    minHeight: 420,
    frame: false,
    ...(windowIcon ? { icon: windowIcon } : {}),
    webPreferences: {
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
      additionalArguments: uiLanguageArguments(),
      nodeIntegration: false,
      contextIsolation: true,
      // Allow text selection and copying in the main window
      webSecurity: true,
    },
    show: false, // Don't show main window by default
  }, 'none'));

  // and load the index.html of the app.
  mainWindow.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);

  showWhenLoaded(mainWindow);

  mainWindow.on('close', (event) => {
    if (!appIsQuitting) {
      event.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) {
        hideMainToTray(mainWindow);
      }
    }
  });

  // REMOVED: This is dangerous and bypasses proper cleanup.
  // Tray Quit goes through quitPhevere(); do not app.exit from window closed.
  // mainWindow.on('closed', () => {
  //   console.log('[DEBUG] Main window closed, quitting app...');
  //   setTimeout(() => {
  //     console.log('[DEBUG] Force quitting app...');
  //     app.exit(0);
  //   }, 100);
  // });

  if (mainWindow) {
    markDurableWindowChrome(mainWindow);
    wireLiveResizeLite(mainWindow);
  }
};

function sendPopupText(win: BrowserWindow, text: string): void {
  const t = (text || '').trim();
  if (!t || !win || win.isDestroyed()) return;
  const target = stripTargets.get(win);
  const ev = lastSelectionEvent;
  const same = ev && (ev.text || '').trim() === t;
  const ts =
    target && target.text === t && target.timestamp
      ? target.timestamp
      : same && ev.timestamp
        ? ev.timestamp
        : Date.now();
  try {
    // Always send, even while the frame is loading — Chromium queues IPC for the
    // renderer. Skipping here dropped a correction until did-finish-load, which
    // may already have run with the previous word.
    win.webContents.send('popup-text', t, ts);
  } catch {
    /* renderer may not be ready; did-finish-load retries */
  }
}

/** Mouse X1/X2 (browser-backward / browser-forward) would otherwise walk Chromium page history. */
function interceptPopupHistoryKeys(win: BrowserWindow): void {
  win.on('app-command', (event, cmd) => {
    if (cmd !== 'browser-backward' && cmd !== 'browser-forward') return;
    event.preventDefault();
    try {
      if (!win.isDestroyed()) win.webContents.send('popup-app-command', cmd);
    } catch {
      /* ignore */
    }
  });
}

/** Size a full pop-up opens at before its page fits the height to the entry. */
const PANEL_OPEN_WIDTH = 460;
const PANEL_OPEN_HEIGHT = 500;

/**
 * Move a full pop-up beside its word and note where the app put it. The position asked for
 * and the one read back are both kept: Windows may shift a window moved across monitors with
 * different scaling.
 */
function placePanelWindow(win: BrowserWindow, anchor: PanelAnchor, width: number, height: number, keepSide: boolean): void {
  const placed = placePanelNearPoint(anchor.x, anchor.y, width, height, {
    space: anchor.space,
    ...(keepSide && anchor.side ? { prefer: anchor.side } : {}),
  });
  setWindowBounds(win, { x: placed.x, y: placed.y, width, height: placed.height });
  anchor.side = placed.side;
  const got = win.getBounds();
  anchor.placed = [{ x: placed.x, y: placed.y }, { x: got.x, y: got.y }];
}

/**
 * True once the user has dragged the pop-up away from where the app put it. Windows and
 * macOS report a drag through will-move; Linux has no such event, so the position is also
 * compared with the positions the app last set.
 */
function panelMovedByHand(win: BrowserWindow, anchor: PanelAnchor): boolean {
  if (anchor.moved) return true;
  if (!anchor.placed) return false;
  const b = win.getBounds();
  const TOLERANCE = 3;
  const atPlaced = anchor.placed.some((p) => Math.abs(p.x - b.x) <= TOLERANCE && Math.abs(p.y - b.y) <= TOLERANCE);
  if (!atPlaced) anchor.moved = true;
  return anchor.moved;
}

/**
 * Show `text` in a full pop-up opened by a lookup, next to the word at (x, y). A pop-up the
 * user moved stays put, and so does one the word lies inside (a word selected in the pop-up).
 */
function applyPanelTarget(
  win: BrowserWindow,
  x: number,
  y: number,
  space: ScreenCoordSpace,
  text: string,
  showIfReady: boolean,
): void {
  try {
    if (!win || win.isDestroyed()) return;
    const prevTs = stripTargets.get(win)?.timestamp ?? 0;
    const lastEvTs = typeof lastSelectionEvent !== 'undefined' && lastSelectionEvent?.timestamp ? lastSelectionEvent.timestamp : 0;
    const targetTs = Math.max(lastEvTs, Date.now(), prevTs + 1);
    stripTargets.set(win, { x, y, space, text, timestamp: targetTs });
    const anchor = panelAnchors.get(win);
    const b = win.getBounds();
    const pt = space === 'physical' ? physicalToDip(x, y) : { x, y };
    const wordInside = pt.x >= b.x && pt.x < b.x + b.width && pt.y >= b.y && pt.y < b.y + b.height;
    if (anchor && !panelMovedByHand(win, anchor) && !wordInside) {
      anchor.x = x;
      anchor.y = y;
      anchor.space = space;
      placePanelWindow(win, anchor, b.width, b.height, false);
    }
    if (showIfReady) {
      try {
        if (!win.webContents.isLoadingMainFrame()) win.show();
      } catch {
        /* not ready */
      }
      try { win.focus(); } catch {}
    }
    if (text) sendPopupText(win, text);
  } catch (e) {
    log.warn('main', 'Popup retarget failed', { err: String(e) });
  }
}

const createPopupWindow = (x: number, y: number, space: ScreenCoordSpace = 'dip', explicitTrigger = false): void => {
  // Slim strip: eleven 28px icons (four views, then audio, copy, search, save, options, pin, close)
  // with 2px gaps, a divider and 4px padding. Keep in sync with the collapsed toolbar
  // in popup-new.html, which measures itself and corrects this after load.
  const POPUP_STRIP_ICON = 28;
  const POPUP_STRIP_GAP = 2;
  const POPUP_STRIP_PAD = 4;
  const POPUP_STRIP_ICONS = 11;
  const POPUP_STRIP_DIVIDER = 7;
  const popupWidth =
    POPUP_STRIP_PAD * 2 +
    POPUP_STRIP_ICONS * POPUP_STRIP_ICON +
    POPUP_STRIP_ICONS * POPUP_STRIP_GAP +
    POPUP_STRIP_DIVIDER;
  const popupHeight = POPUP_STRIP_ICON + POPUP_STRIP_PAD * 2;
  // Settings → Capture → Open lookups as: the strip, or the full pop-up straight away.
  const opensFull = monitorSettings.lookupOpens === 'panel';
  const openWidth = opensFull ? PANEL_OPEN_WIDTH : popupWidth;

  // Multi-monitor safe: convert physical UIA points only. DIP hover/OCR/cursor
  // must not go through screenToDipPoint (that pins HiDPI home PCs to one corner).
  const panelPlace = opensFull ? placePanelNearPoint(x, y, openWidth, PANEL_OPEN_HEIGHT, { space }) : null;
  const placed = panelPlace || placePopupNearPoint(x, y, popupWidth, popupHeight, { space });
  const openHeight = panelPlace ? panelPlace.height : popupHeight;
  const popupX = placed.x;
  const popupY = placed.y;
  log.debug('main', 'Popup bounds', { popupX, popupY, openWidth, openHeight, displayId: placed.displayId, space, opensFull });

  // Coalesce duplicate requests for the same text within a short period
  const textForPopup = (lastSelectionEvent && (lastSelectionEvent.text || '').trim()) || lastSelectedText || '';
  log.debug('main', 'Create popup window', { x, y, textLen: textForPopup.length });
  const nowTs = Date.now();
  const STRIP_MAX_H = 64;
  // A strip whose auto-close or blur already called close() is still in popupWindows
  // until 'closed'. Handing it the next word lost that word with the window.
  const isLivePopup = (win: BrowserWindow): boolean =>
    !!win && !win.isDestroyed() && !closingPopups.has(win);
  const isCollapsedStrip = (win: BrowserWindow): boolean => {
    try {
      if (!isLivePopup(win) || pinnedPopups.has(win)) return false;
      const [, h] = win.getSize();
      return h <= STRIP_MAX_H;
    } catch {
      return false;
    }
  };
  const reusableStrip = popupWindows.find((win) => isCollapsedStrip(win));

  const applyStripTarget = (
    win: BrowserWindow,
    px: number,
    py: number,
    text: string,
    showIfReady: boolean,
    stripSpace: ScreenCoordSpace = space,
  ): void => {
    try {
      if (!win || win.isDestroyed()) return;
      // The load handlers below place the strip at this target, never at whatever
      // event came in last; a hover stored meanwhile in shortcut mode is not a request.
      const prevTs = stripTargets.get(win)?.timestamp ?? 0;
      const lastEvTs = typeof lastSelectionEvent !== 'undefined' && lastSelectionEvent?.timestamp ? lastSelectionEvent.timestamp : 0;
      const targetTs = Math.max(lastEvTs, Date.now(), prevTs + 1);
      stripTargets.set(win, { x: px, y: py, space: stripSpace, text, timestamp: targetTs });
      const stillStrip = isCollapsedStrip(win);
      if (!stillStrip) return;
      const placed = placePopupNearPoint(px, py, popupWidth, popupHeight, { space: stripSpace });
      setWindowBounds(win, { x: placed.x, y: placed.y, width: popupWidth, height: popupHeight });
      if (showIfReady) {
        try {
          if (!win.webContents.isLoadingMainFrame()) win.show();
        } catch {
          /* not ready */
        }
        try { win.focus(); } catch {}
      }
      if (text) sendPopupText(win, text);
    } catch (e) {
      log.warn('main', 'Popup retarget failed', { err: String(e) });
    }
  };

  // An open lookup panel stays put; only a collapsed strip is reused. Explicit shortcuts can
  // immediately reopen the selected word, while any loading strip still handles only one request.
  // A hover over an expanded pop-up's text reuses the strip too: skipping this opened a new
  // strip window for every hover there, two for one word.
  if (!opensFull) {
    const live =
      (inFlightPopup && isCollapsedStrip(inFlightPopup) ? inFlightPopup : null)
      || reusableStrip
      || null;
    // Only a strip that is still open makes a repeat redundant. Once it has closed,
    // the same word must open it again.
    if (live && !explicitTrigger && textForPopup && lastPopupText === textForPopup && nowTs - lastPopupAt < 1000) {
      log.debug('main', 'Skip duplicate popup (same text, 1s)');
      return;
    }
    if (live) {
      lastPopupAt = nowTs;
      lastPopupText = textForPopup;
      applyStripTarget(live, x, y, textForPopup, true);
      log.debug('main', 'Retarget popup to latest selection');
      return;
    }
  }

  // Full pop-up mode keeps one pop-up for lookups: the next word, selected, hovered or
  // asked for with the trigger, shows in it and moves it to that word. A pinned pop-up stays
  // on its own word, so a new lookup opens beside it instead of replacing it.
  if (opensFull) {
    const livePanel = [...popupWindows].reverse().find((win) => isLivePopup(win) && panelAnchors.has(win) && !pinnedPopups.has(win));
    if (livePanel) {
      if (!explicitTrigger && textForPopup && lastPopupText === textForPopup && nowTs - lastPopupAt < 1000) {
        log.debug('main', 'Skip duplicate popup (same text, 1s)');
        return;
      }
      lastPopupAt = nowTs;
      lastPopupText = textForPopup;
      applyPanelTarget(livePanel, x, y, space, textForPopup, true);
      log.debug('main', 'Retarget full popup to latest selection');
      return;
    }
  }

  // Commit immediately — do not wait for did-finish-load. Otherwise shortcut mode can
  // double-open: selection (keys held) + global trigger fire almost together, both pass
  // cooldown because lastPopupAt was still unset from the async popup path.
  lastPopupAt = nowTs;
  lastPopupText = textForPopup;

                const newPopupWindow = new BrowserWindow(withWin11Chrome({
                width: openWidth,
                height: openHeight,
                x: popupX,
                y: popupY,
                frame: false,
                resizable: true,
                alwaysOnTop: true,
                skipTaskbar: true, // Hide from taskbar as requested
                focusable: true,
                show: false,
                transparent: false,
                minWidth: opensFull ? PANEL_OPEN_WIDTH : 160,
                minHeight: opensFull ? 200 : 32,
                maxWidth: 1200,
                maxHeight: 900,
                movable: true, // Make window draggable
                webPreferences: {
                  preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
                  additionalArguments: uiLanguageArguments(),
                  nodeIntegration: false,
                  contextIsolation: true,
                  webviewTag: true,
                  // Some GPU / sandbox combos fail to load the popup bundle on certain PCs.
                  sandbox: false,
                  backgroundThrottling: false,
                },
              }, 'solid'));
  inFlightPopup = newPopupWindow;
  stripTargets.set(newPopupWindow, {
    x,
    y,
    space,
    text: textForPopup,
    timestamp: Math.max(lastSelectionEvent?.timestamp ?? 0, nowTs),
  });
  if (opensFull) {
    panelAnchors.set(newPopupWindow, { x, y, space, moved: false, side: panelPlace?.side });
    // Only a drag or resize by hand fires these, never setBounds (Windows and macOS only;
    // panelMovedByHand covers Linux).
    const keepWhereUserPutIt = (): void => {
      const anchor = panelAnchors.get(newPopupWindow);
      if (anchor) anchor.moved = true;
    };
    newPopupWindow.on('will-move', keepWhereUserPutIt);
    newPopupWindow.on('will-resize', keepWhereUserPutIt);
  }
  interceptPopupHistoryKeys(newPopupWindow);
  trackPopupFocus(newPopupWindow);
  // Close on blur to match intended UX (give clicks time to land on icons)
  newPopupWindow.on('blur', () => {
    setTimeout(() => {
      try {
        if (newPopupWindow.isDestroyed()) return;

        const focused = BrowserWindow.getFocusedWindow();
        if (pinnedPopups.has(newPopupWindow)) {
          // Focus left Phevere's pop-ups from a pinned one: still dismiss any unpinned pop-up behind it.
          if (!focused || !popupWindows.includes(focused)) {
            const unpinned = frontPopup();
            if (unpinned) closePopupForOutsideClick(unpinned);
          }
          return;
        }
        const isPopupFocused = focused === newPopupWindow;

        if (!isPopupFocused && !focusWentToNewerPopup(newPopupWindow, focused)) {
          log.debug('main', 'Close popup on blur');
          closePopupForOutsideClick(newPopupWindow);
        } else {
          log.debug('main', 'Keep popup (focus)');
        }
      } catch (e) {
        log.warn('main', 'Popup blur check failed', { err: String(e) });
      }
    }, 150);
  });
// (moved) wiki handler registered at top-level below

  // The page starts as the strip or as the full pop-up from this, with no strip shown first.
  const devUrl = withPopupDevFlag(POPUP_WINDOW_WEBPACK_ENTRY);
  const popupUrl = `${devUrl}${devUrl.includes('?') ? '&' : '?'}lookup=${opensFull ? 'panel' : 'strip'}`;
  let popupLoadRetries = 0;

  const loadPopupBundle = () => {
    newPopupWindow.loadURL(popupUrl).catch((error) => {
      log.error('main', 'Popup loadURL failed', { err: String(error) });
    });
  };

  newPopupWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    log.error('main', 'Popup load failed', { errorCode, errorDescription, validatedURL, isMainFrame });
    if (!isMainFrame) return;
    // ERR_ABORTED (-3) often from intentional navigation; skip.
    if (errorCode === -3) return;
    if (popupLoadRetries < 1 && !newPopupWindow.isDestroyed()) {
      popupLoadRetries += 1;
      log.warn('main', 'Retrying popup load once', { attempt: popupLoadRetries });
      setTimeout(() => {
        if (!newPopupWindow.isDestroyed()) loadPopupBundle();
      }, 250);
    } else {
      log.error(
        'main',
        'Popup still failed after retry. If this persists, create an empty file at userData/.disable-gpu and restart Phevere.',
        { userData: app.getPath('userData') },
      );
    }
  });

  newPopupWindow.webContents.on('render-process-gone', (_event, details) => {
    log.error('main', 'Popup render process gone', { reason: details?.reason, exitCode: details?.exitCode });
    if (popupLoadRetries < 1 && !newPopupWindow.isDestroyed()) {
      popupLoadRetries += 1;
      setTimeout(() => {
        if (!newPopupWindow.isDestroyed()) loadPopupBundle();
      }, 300);
    }
  });

  loadPopupBundle();

  // After the popup finishes loading, send the selected text to the renderer
  newPopupWindow.webContents.on('did-finish-load', () => {
    pinnedPopups.delete(newPopupWindow);
    try {
      const target = stripTargets.get(newPopupWindow) || { x, y, space, text: textForPopup };
      const textToSend = target.text;
      if (panelAnchors.has(newPopupWindow)) applyPanelTarget(newPopupWindow, target.x, target.y, target.space, target.text, false);
      else applyStripTarget(newPopupWindow, target.x, target.y, textToSend, false, target.space);
      if (!newPopupWindow.isDestroyed() && !newPopupWindow.isVisible()) {
        newPopupWindow.show();
      }
      sendPopupText(newPopupWindow, textToSend);
      lastPopupText = textToSend;
    } catch (e) {
      log.warn('main', 'Send popup-text failed', { err: String(e) });
    }
    if (inFlightPopup === newPopupWindow) inFlightPopup = null;
  });

  // Show popup when ready
  newPopupWindow.once('ready-to-show', () => {
    const target = stripTargets.get(newPopupWindow);
    if (target && panelAnchors.has(newPopupWindow)) applyPanelTarget(newPopupWindow, target.x, target.y, target.space, target.text, false);
    else if (target) applyStripTarget(newPopupWindow, target.x, target.y, target.text, false, target.space);
    newPopupWindow.show();
    try { newPopupWindow.focus(); } catch {}
  });

  newPopupWindow.on('close', () => {
    closingPopups.add(newPopupWindow);
    if (inFlightPopup === newPopupWindow) inFlightPopup = null;
  });

                newPopupWindow.on('closed', () => {
                pinnedPopups.delete(newPopupWindow);
                if (inFlightPopup === newPopupWindow) inFlightPopup = null;
                popupWindows = popupWindows.filter(win => win !== newPopupWindow);
                // Hovering the word this strip showed may open a strip again.
                hoverLookup?.forgetLastEmit();

                // Keep the selected text available for an immediate explicit relookup.
                // Selection expiry is checked by the shortcut handler.
              });

  popupWindows.push(newPopupWindow);
};

/** Open Settings, or bring it forward; `section` ("offline", "api") picks the page shown. */
const createSettingsWindow = (section?: string): void => {
  const target = section && /^[a-z]+$/.test(section) ? section : '';
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    // Through #settings first: the hash may already name this page after the person moved to
    // another one, and an unchanged hash fires no hashchange.
    if (target) void settingsWindow.webContents.executeJavaScript(`location.hash = '#settings'; location.hash = '#settings/${target}'`).catch((): void => undefined);
    // A window that never painted stays hidden; focus() alone would leave the
    // gear doing nothing until restart.
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    if (!settingsWindow.isVisible()) settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  const windowIcon = loadWindowIcon();
  settingsWindow = new BrowserWindow(withWin11Chrome({
    width: 800,
    height: 600,
    minWidth: 640,
    minHeight: 480,
    webPreferences: {
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
      additionalArguments: uiLanguageArguments(),
      nodeIntegration: false,
      contextIsolation: true,
    },
    show: false,
    frame: false,
    ...(windowIcon ? { icon: windowIcon } : {}),
  }, 'none'));

  const settingsUrl = MAIN_WINDOW_WEBPACK_ENTRY + '#settings' + (target ? `/${target}` : '');
  settingsWindow.loadURL(settingsUrl);

  showWhenLoaded(settingsWindow);

  settingsWindow.on('blur', () => {
    resumeGlobalShortcuts();
  });
  settingsWindow.on('closed', () => {
    resumeGlobalShortcuts();
    settingsWindow = null;
  });
  if (settingsWindow) {
    markDurableWindowChrome(settingsWindow);
    wireLiveResizeLite(settingsWindow);
  }
};

/**
 * Phase 0 fan-in: every ContextEvent (selection, OCR, …) goes through here.
 */
function wireContextCaptureHubOnce(): void {
  if (contextHubWired) {
    return;
  }
  contextHubWired = true;

  contextCaptureHub.onContext((event: ContextEvent) => {
    const focused = BrowserWindow.getFocusedWindow();
    if (hasOpenOcrOverlay() || (focused && isOcrOverlayWindow(focused))) {
      return;
    }

    // Spatial selection check is enforced by HoverLookupService (native rects + held point)
    // and in-page-hover.ts (exact DOM selection rects) before emitting.

    setLastSelectionEvent(event);

    // Shortcut mode: store selection/hover for select-then-trigger, but never let a passive
    // hover finish while Alt+C is physically held and spawn a second pop-up alongside the trigger.
    if (
      monitorSettings.mode === 'shortcut' &&
      (event.origin === 'selection' || event.origin === 'hover' || event.origin === 'manual')
    ) {
      try {
        mainWindow?.webContents.send('selection-changed', event.text);
      } catch (e) {
        log.warn('main', 'selection-changed IPC failed', { err: String(e) });
      }
      const asked = event.requested === true;
      const heldForSelection =
        (event.origin === 'selection' || event.origin === 'manual') &&
        isAcceleratorPhysicallyHeld(monitorSettings.triggerShortcut) &&
        Date.now() - lastTriggerHandledAt > 1200;
      if (asked || heldForSelection) {
        rememberLookupSource(event);
        createPopupWindow(event.x, event.y, eventCoordSpace(event), asked);
      }
      return;
    }

    if (monitorSettings.mode === 'off' && event.origin === 'selection') {
      return;
    }

    // OCR / hover work even if the user only opened the overlay while mode was on;
    // region OCR shortcut is always registered regardless of monitor mode.
    if (monitorSettings.mode === 'off' && event.origin === 'hover') {
      return;
    }

    try {
      mainWindow?.webContents.send('selection-changed', event.text);
    } catch (e) {
      log.warn('main', 'selection-changed IPC failed', { err: String(e) });
    }
    rememberLookupSource(event);
    createPopupWindow(event.x, event.y, eventCoordSpace(event));
  });
}

/**
 * Notes the window (or media/OCR context) a lookup came from, before the pop-up takes the
 * foreground, so a save from that pop-up can say where the word was met (source-capture.ts).
 */
function rememberLookupSource(event: ContextEvent): void {
  if (!monitorSettings.rememberSources) return;
  if (event.origin === 'media') {
    noteLookupSource(event.text, { origin: 'media', context: { app: 'Now playing', title: event.text } });
    return;
  }
  if (event.origin !== 'selection' && event.origin !== 'hover') return;
  try {
    noteLookupSource(event.text, { origin: event.origin });
  } catch (error) {
    log.warn('main', 'source capture failed', { err: String(error) });
  }
}

/** Attaches where the word was met once capture finishes; the save itself never waits. */
async function attachLookupSource(entry: vocabStore.VocabEntry, rawQuery?: string): Promise<void> {
  if (!monitorSettings.rememberSources || entry.context) return;
  const context = await sourceForSavedWord(entry.lemma, rawQuery);
  if (!context) return;
  const updated = await vocabStore.setVocabContextIfEmpty(entry.id, context);
  if (updated) broadcastToWindows('vocab-updated', { id: updated.id, lemma: updated.lemma });
}

function registerNativeSelectionHandlerOnce(): void {
  if (nativeSelectionHandlerRegistered) {
    return;
  }
  nativeSelectionHandlerRegistered = true;
  wireContextCaptureHubOnce();

  nativeSelectionService.onSelection((event: SelectionEvent) => {
    contextCaptureHub.emit({
      ...event,
      origin: event.origin || 'selection',
      source: event.source || 'native',
    } as SelectionEvent);
  });
}

function stopOcrOverlayDrag(): void {
  if (ocrOverlayDrag?.timer) clearInterval(ocrOverlayDrag.timer);
  ocrOverlayDrag = null;
}

function unbindOcrOverlayDisplayWatch(): void {
  if (!ocrOverlayDisplayListener) return;
  screen.removeListener('display-added', ocrOverlayDisplayListener);
  screen.removeListener('display-removed', ocrOverlayDisplayListener);
  screen.removeListener('display-metrics-changed', ocrOverlayDisplayListener);
  ocrOverlayDisplayListener = null;
}

function broadcastOcrOverlay(channel: string, payload: unknown): void {
  for (const win of ocrOverlayWindows.keys()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send(channel, payload);
    } catch {
      /* closing */
    }
  }
}

function closeOcrOverlay(): Promise<void> {
  stopOcrOverlayDrag();
  unbindOcrOverlayDisplayWatch();
  const wins = Array.from(ocrOverlayWindows.keys());
  ocrOverlayWindows.clear();
  if (!wins.length) return Promise.resolve();
  return Promise.all(
    wins.map(
      (win) =>
        new Promise<void>((resolve) => {
          if (!win || win.isDestroyed()) {
            resolve();
            return;
          }
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          win.once('closed', finish);
          try {
            win.hide();
            win.close();
          } catch {
            finish();
          }
          setTimeout(finish, 250).unref?.();
        }),
    ),
  ).then((): void => undefined);
}

async function startOcrRegionCapture(mode: 'scan' | 'pin' = 'scan'): Promise<void> {
  wireContextCaptureHubOnce();

  const cursor = screen.getCursorScreenPoint();
  const startDisplay = screen.getDisplayNearestPoint(cursor);

  if (hasOpenOcrOverlay()) {
    broadcastOcrOverlay('ocr-overlay-mode', mode);
    for (const [win, d] of ocrOverlayWindows.entries()) {
      if (!win.isDestroyed() && d.id === startDisplay.id) {
        win.focus();
        break;
      }
    }
    return;
  }

  const displays = screen.getAllDisplays();
  const isMulti = displays.length > 1;
  const created: Array<{ win: BrowserWindow; display: Electron.Display }> = [];

  for (const display of displays) {
    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      focusable: true,
      show: false,
      webPreferences: {
        preload: OCR_OVERLAY_PRELOAD_WEBPACK_ENTRY,
        additionalArguments: uiLanguageArguments(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(false);
    setWindowBounds(win, display.bounds);

    ocrOverlayWindows.set(win, display);
    win.on('closed', () => {
      // If one overlay is closed externally (e.g. Alt+F4/Cmd+W), dismiss all sibling overlays too.
      if (ocrOverlayWindows.delete(win) && hasOpenOcrOverlay()) {
        void closeOcrOverlay();
      } else if (!hasOpenOcrOverlay()) {
        stopOcrOverlayDrag();
        unbindOcrOverlayDisplayWatch();
      }
    });
    created.push({ win, display });
  }

  ocrOverlayDisplayListener = () => {
    void closeOcrOverlay();
  };
  screen.on('display-added', ocrOverlayDisplayListener);
  screen.on('display-removed', ocrOverlayDisplayListener);
  screen.on('display-metrics-changed', ocrOverlayDisplayListener);

  try {
    const sep = OCR_OVERLAY_WEBPACK_ENTRY.includes('?') ? '&' : '?';
    await Promise.all(
      created.map(({ win, display }) => {
        const active = display.id === startDisplay.id ? 1 : 0;
        const entryUrl = `${OCR_OVERLAY_WEBPACK_ENTRY}${sep}mode=${mode}&ox=${display.bounds.x}&oy=${display.bounds.y}&multi=${isMulti ? 1 : 0}&active=${active}`;
        return win.loadURL(entryUrl);
      }),
    );
    let activeWin: BrowserWindow | null = null;
    for (const { win, display } of created) {
      if (win.isDestroyed() || !ocrOverlayWindows.has(win)) continue;
      // Repeat setWindowBounds before show so Windows mixed-DPI scaling never shrinks secondary overlays.
      setWindowBounds(win, display.bounds);
      const actual = win.getBounds();
      try {
        win.webContents.send('ocr-overlay-bounds', { x: actual.x, y: actual.y });
      } catch {
        /* ignore */
      }
      if (display.id === startDisplay.id) {
        activeWin = win;
      } else {
        win.showInactive();
      }
    }
    if (activeWin && !activeWin.isDestroyed() && ocrOverlayWindows.has(activeWin)) {
      activeWin.show();
      activeWin.focus();
    } else if (created[0] && !created[0].win.isDestroyed() && ocrOverlayWindows.has(created[0].win)) {
      created[0].win.show();
      created[0].win.focus();
    }
    log.info('main', 'OCR region overlay opened', { mode, displays: displays.length });
  } catch (error) {
    log.error('main', 'Failed to open OCR overlay', { err: String(error) });
    void closeOcrOverlay();
  }
}

async function handleOcrRegionSelected(
  region: {
    x: number;
    y: number;
    width: number;
    height: number;
    mode?: 'scan' | 'pin';
    global?: boolean;
  },
  senderWin?: BrowserWindow | null,
): Promise<void> {
  const displayOrigin =
    region.global
      ? { x: 0, y: 0 }
      : (senderWin && !senderWin.isDestroyed() ? senderWin.getBounds() : null) ||
        (senderWin ? ocrOverlayWindows.get(senderWin)?.bounds : null) || { x: 0, y: 0 };
  await closeOcrOverlay();
  if (ocrScanInFlight) return;
  ocrScanInFlight = true;

  // Overlay uses local DIP coords relative to its display unless already global DIP.
  const screenRegion = {
    x: Math.round(displayOrigin.x + region.x),
    y: Math.round(displayOrigin.y + region.y),
    width: Math.round(region.width),
    height: Math.round(region.height),
  };

  const progressX = screenRegion.x + Math.floor(screenRegion.width / 2);
  const progressY = screenRegion.y + screenRegion.height;
  const pinDirectly = region.mode === 'pin';

  log.info('main', 'OCR region selected', { ...screenRegion, mode: pinDirectly ? 'pin' : 'scan' });

  let tick: NodeJS.Timeout | null = null;
  try {
    // Clear any existing toast and let the compositor drop the overlay scrim before capturing.
    closeWorkProgress();
    await new Promise<void>((resolve) => setTimeout(resolve, 40));

    const capture = await captureScreenRegion(screenRegion);
    if (!capture) {
      log.warn('main', 'Screen capture failed for OCR region');
      showWorkProgress(progressX, progressY, {
        title: t('main.progress.captureFailed'),
        subtitle: t('main.progress.tryLargerRegion'),
      });
      closeWorkProgressAfter(1600);
      return;
    }

    if (pinDirectly) {
      const size = capture.image.getSize();
      const emptyPage = {
        width: Math.max(1, size.width),
        height: Math.max(1, size.height),
        blocks: [] as OcrPageResult['page']['blocks'],
        engine: 'none',
        angle: 0,
      };
      const win = showOcrResult(capture.png, { page: emptyPage } as OcrPageResult, { x: progressX, y: progressY }, {
        region: screenRegion,
        pinned: true,
      });
      // Release lock immediately so multiple screenshots can be pinned back-to-back while OCR finishes silently.
      ocrScanInFlight = false;
      if (win) {
        void recognizeOcrPage(capture.png)
          .then((ocr) => {
            if (!win.isDestroyed()) updateOcrResultPage(win, ocr.page);
          })
          .catch((err) => {
            log.debug('main', 'Background OCR on pinned screenshot skipped', { err: String(err) });
            if (!win.isDestroyed()) updateOcrResultPage(win, emptyPage);
          });
      }
      return;
    }

    showWorkProgress(progressX, progressY, {
      title: t('main.progress.recognizing'),
      subtitle: t('main.progress.readingText'),
    });

    const started = Date.now();
    tick = setInterval(() => {
      const secs = Math.round((Date.now() - started) / 1000);
      updateWorkProgress({
        title: t('main.progress.recognizing'),
        subtitle: t('main.progress.stillWorking', { seconds: secs }),
      });
    }, 800);

    const ocr = await recognizeOcrPage(capture.png);
    clearInterval(tick);
    tick = null;

    const text = (ocr.text || '').trim();

    if (!text || !isLookupWorthy(text)) {
      closeWorkProgress();
      log.warn('main', 'OCR produced no lookup-worthy text', {
        engine: ocr.engine,
        rawLen: (ocr.text || '').length,
      });
      const available = await ocrEngine.isAvailable().catch(() => false);
      const status = getOcrStatus();
      const hint = available
        ? t('main.scan.noText')
        : status.needsPack
          ? t('main.scan.needsPack')
          : t('main.scan.unavailable', { reason: status.lastError || t('main.scan.engineFailedToLoad') });
      contextCaptureHub.emit({
        text: hint,
        x: progressX,
        y: progressY,
        timestamp: Date.now(),
        origin: 'ocr',
        confidence: 0,
        bounds: screenRegion,
        imageHash: capture.imageHash,
      });
      return;
    }

    // More than one line of text: the picture with its text in place. One line: look it up.
    if (ocrPageLineCount(ocr) > 1) {
      closeWorkProgress();
      showOcrResult(capture.png, ocr, { x: progressX, y: progressY }, { region: screenRegion });
      return;
    }

    updateWorkProgress({
      title: t('main.progress.lookingUp'),
      subtitle: text.length > 48 ? text.slice(0, 48) + '…' : text,
    });

    // Brief beat so the user sees the transition, then hand off to the popup.
    closeWorkProgressAfter(180);

    contextCaptureHub.emit({
      text,
      x: progressX,
      y: progressY,
      timestamp: Date.now(),
      origin: 'ocr',
      bounds: screenRegion,
      imageHash: capture.imageHash,
    });
  } catch (error) {
    closeWorkProgress();
    log.warn('main', 'Region OCR failed', { err: String(error) });
  } finally {
    if (tick) clearInterval(tick);
    ocrScanInFlight = false;
  }
}

/** Open the borderless scanned-text / pinned-screenshot window. */
function showOcrResult(
  png: Buffer,
  ocr: OcrPageResult,
  near: { x: number; y: number },
  extra: { region?: ScreenRect; pinned?: boolean } = {},
): BrowserWindow | null {
  try {
    const icon = loadWindowIcon();
    return openOcrResultWindow({
      png,
      page: ocr.page,
      entry: OCR_RESULT_WEBPACK_ENTRY,
      preload: OCR_RESULT_PRELOAD_WEBPACK_ENTRY,
      additionalArguments: uiLanguageArguments(),
      near,
      ...(extra.region ? { region: extra.region } : {}),
      ...(extra.pinned ? { pinned: true } : {}),
      ...(icon ? { icon } : {}),
    });
  } catch (error) {
    log.error('main', 'Failed to open the scanned-text window', { err: String(error) });
    return null;
  }
}

function finishMultiOverlayDrag(overrideMode?: 'scan' | 'pin'): void {
  const drag = ocrOverlayDrag;
  if (!drag) return;
  stopOcrOverlayDrag();
  const cur = screen.getCursorScreenPoint();
  const x = Math.min(drag.anchor.x, cur.x);
  const y = Math.min(drag.anchor.y, cur.y);
  const width = Math.abs(cur.x - drag.anchor.x);
  const height = Math.abs(cur.y - drag.anchor.y);
  const finalMode = overrideMode === 'pin' || overrideMode === 'scan' ? overrideMode : drag.mode;
  if (width < 10 || height < 10) {
    void closeOcrOverlay();
    showWorkProgress(cur.x, cur.y, {
      title: t('main.progress.regionTooSmall'),
      subtitle: t('main.progress.selectLargerArea'),
    });
    closeWorkProgressAfter(1600);
    return;
  }
  void handleOcrRegionSelected({ x, y, width, height, mode: finalMode, global: true });
}

ipcMain.on('ocr-overlay-complete', (event, region) => {
  const senderWin = BrowserWindow.fromWebContents(event.sender);
  void handleOcrRegionSelected(region, senderWin);
});

ipcMain.on('ocr-overlay-set-mode', (_event, mode: 'scan' | 'pin') => {
  const next = mode === 'pin' ? 'pin' : 'scan';
  if (ocrOverlayDrag) ocrOverlayDrag.mode = next;
  broadcastOcrOverlay('ocr-overlay-mode', next);
});

ipcMain.on('ocr-overlay-activate', (event) => {
  if (ocrOverlayDrag) return;
  const senderWin = BrowserWindow.fromWebContents(event.sender);
  if (!senderWin || senderWin.isDestroyed() || !ocrOverlayWindows.has(senderWin)) return;
  for (const win of ocrOverlayWindows.keys()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send('ocr-overlay-active', win === senderWin);
    } catch {
      /* ignore */
    }
  }
  try {
    senderWin.focus();
  } catch {
    /* ignore */
  }
});

ipcMain.on('ocr-overlay-drag-start', (event, req: { x?: number; y?: number; mode?: 'scan' | 'pin' }) => {
  stopOcrOverlayDrag();
  const senderWin = BrowserWindow.fromWebContents(event.sender);
  const winBounds = senderWin && !senderWin.isDestroyed() ? senderWin.getBounds() : ocrOverlayWindows.get(senderWin!)?.bounds;
  const anchor =
    winBounds && typeof req?.x === 'number' && typeof req?.y === 'number'
      ? { x: Math.round(winBounds.x + req.x), y: Math.round(winBounds.y + req.y) }
      : screen.getCursorScreenPoint();
  const dragMode = req?.mode === 'pin' ? 'pin' : 'scan';
  const push = () => {
    if (!ocrOverlayDrag) return;
    const cur = screen.getCursorScreenPoint();
    const down = isPrimaryMouseDown();
    if (down) ocrOverlayDrag.sawDown = true;
    else if (ocrOverlayDrag.sawDown) {
      finishMultiOverlayDrag();
      return;
    }
    const rect = {
      x: Math.min(ocrOverlayDrag.anchor.x, cur.x),
      y: Math.min(ocrOverlayDrag.anchor.y, cur.y),
      width: Math.abs(cur.x - ocrOverlayDrag.anchor.x),
      height: Math.abs(cur.y - ocrOverlayDrag.anchor.y),
    };
    broadcastOcrOverlay('ocr-overlay-rect', { rect, cursor: cur });
  };
  ocrOverlayDrag = {
    anchor,
    mode: dragMode,
    timer: setInterval(push, 16),
    sawDown: isPrimaryMouseDown(),
  };
  push();
});

ipcMain.on('ocr-overlay-drag-end', (_event, mode?: 'scan' | 'pin') => {
  finishMultiOverlayDrag(mode);
});

ipcMain.on('ocr-overlay-cancel', (_event, reason?: string) => {
  log.debug('main', 'OCR overlay cancelled', { reason: reason || '' });
  closeOcrOverlay();
  if (reason === 'too-small') {
    const cursor = screen.getCursorScreenPoint();
    showWorkProgress(cursor.x, cursor.y, {
      title: t('main.progress.regionTooSmall'),
      subtitle: t('main.progress.selectLargerArea'),
    });
    closeWorkProgressAfter(1600);
  }
});

async function emitOcrFromPng(opts: {
  png: Buffer;
  x: number;
  y: number;
  bounds?: { x: number; y: number; width: number; height: number };
  imageHash?: string;
  origin: ContextEvent['origin'];
  progressTitle?: string;
  emptyMessage?: string;
  /** Whole images open the scanned-text window: always, or when there is more than one line. */
  view?: 'always' | 'multiline';
}): Promise<void> {
  wireContextCaptureHubOnce();
  showWorkProgress(opts.x, opts.y, {
    title: opts.progressTitle || t('main.progress.recognizing'),
    subtitle: t('main.progress.readingText'),
  });

  const started = Date.now();
  const tick = setInterval(() => {
    const secs = Math.round((Date.now() - started) / 1000);
    updateWorkProgress({
      title: opts.progressTitle || t('main.progress.recognizing'),
      subtitle: t('main.progress.stillWorking', { seconds: secs }),
    });
  }, 800);

  try {
    let ocr: { text: string; confidence?: number };
    let page: OcrPageResult | null = null;
    if (opts.view) ocr = page = await recognizeOcrPage(opts.png);
    else ocr = await ocrEngine.recognize(opts.png);
    clearInterval(tick);

    const text = (ocr.text || '').trim();
    if (page && text && (opts.view === 'always' || ocrPageLineCount(page) > 1)) {
      closeWorkProgress();
      showOcrResult(opts.png, page, { x: opts.x, y: opts.y });
      return;
    }
    if (!text || !isLookupWorthy(text)) {
      closeWorkProgress();
      const available = await ocrEngine.isAvailable().catch(() => false);
      contextCaptureHub.emit({
        text:
          opts.emptyMessage ||
          (available
            ? t('main.scan.noText')
            : getOcrStatus().needsPack
              ? t('main.scan.needsPack')
              : t('main.scan.unavailable', { reason: getOcrStatus().lastError || t('main.scan.engineFailed') })),
        x: opts.x,
        y: opts.y,
        timestamp: Date.now(),
        origin: opts.origin,
        confidence: 0,
        bounds: opts.bounds,
        imageHash: opts.imageHash,
      });
      return;
    }

    updateWorkProgress({
      title: t('main.progress.lookingUp'),
      subtitle: text.length > 48 ? text.slice(0, 48) + '…' : text,
    });
    closeWorkProgressAfter(180);

    contextCaptureHub.emit({
      text,
      x: opts.x,
      y: opts.y,
      timestamp: Date.now(),
      origin: opts.origin,
      confidence: ocr.confidence,
      bounds: opts.bounds,
      imageHash: opts.imageHash,
    });
  } catch (error) {
    closeWorkProgress();
    log.warn('main', 'OCR from image failed', { err: String(error) });
  } finally {
    clearInterval(tick);
  }
}

async function grabOcrUnderCursor(): Promise<void> {
  if (ocrScanInFlight) return;
  ocrScanInFlight = true;
  try {
    const cur = screen.getCursorScreenPoint();
    log.info('main', 'Grab OCR under cursor', { x: cur.x, y: cur.y });
    await closeOcrOverlay();
    closeWorkProgress();
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    const capture = await captureAroundPoint(cur.x, cur.y, 160, 64);
    if (!capture) {
      closeWorkProgress();
      log.warn('main', 'Grab capture failed');
      return;
    }
    await emitOcrFromPng({
      png: capture.png,
      x: cur.x,
      y: cur.y + 24,
      bounds: capture.bounds,
      imageHash: capture.imageHash,
      origin: 'ocr',
      progressTitle: t('main.progress.scanningUnderPointer'),
    });
  } catch (error) {
    closeWorkProgress();
    log.warn('main', 'Grab OCR under cursor failed', { err: String(error) });
  } finally {
    ocrScanInFlight = false;
  }
}

async function readForegroundWindowOcr(): Promise<void> {
  if (ocrScanInFlight) return;
  const bounds = getForegroundWindowBoundsDip();
  const cur = screen.getCursorScreenPoint();
  if (!bounds) {
    log.warn('main', 'Foreground window bounds unavailable');
    contextCaptureHub.emit({
      text: t('main.scan.windowFailed'),
      x: cur.x,
      y: cur.y,
      timestamp: Date.now(),
      origin: 'ocr',
    });
    return;
  }

  // Avoid OCR of Phevere chrome when it is focused.
  if (phevereWindowFocused(mainWindow, popupWindows, settingsWindow, ocrOverlayWindows.keys(), externalWindows)) {
    log.info('main', 'Read-window skipped — Phevere focused');
    return;
  }

  ocrScanInFlight = true;
  try {
    log.info('main', 'Read foreground window OCR', { ...bounds });
    await closeOcrOverlay();
    closeWorkProgress();
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    const capture = await captureScreenRegion(bounds);
    if (!capture) {
      closeWorkProgress();
      return;
    }
    await emitOcrFromPng({
      png: capture.png,
      x: capture.bounds.x + Math.floor(capture.bounds.width / 2),
      y: capture.bounds.y + 40,
      bounds: capture.bounds,
      imageHash: capture.imageHash,
      origin: 'ocr',
      progressTitle: t('main.progress.scanningWindow'),
      view: 'multiline',
    });
  } catch (error) {
    closeWorkProgress();
    log.warn('main', 'Read foreground window OCR failed', { err: String(error) });
  } finally {
    ocrScanInFlight = false;
  }
}

async function ocrClipboardImage(): Promise<void> {
  if (ocrScanInFlight) return;
  if (!hasClipboardImage()) {
    log.info('main', 'No clipboard image to OCR');
    notifyUser(clipboardOcrHint(), null, 'Phevere', { type: 'settings', section: 'capture' });
    return;
  }
  ocrScanInFlight = true;
  const cur = screen.getCursorScreenPoint();
  try {
    showWorkProgress(cur.x, cur.y, {
      title: t('main.progress.scanningClipboard'),
      subtitle: t('main.progress.readingText'),
    });
    // Let the progress toast paint before synchronous bitmap reading/downscaling runs.
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    const img = readClipboardImage({ maxPixels: MAX_OCR_IMAGE_PIXELS });
    if (!img) {
      closeWorkProgress();
      log.info('main', 'No clipboard image to OCR');
      notifyUser(clipboardOcrHint(), null, 'Phevere', { type: 'settings', section: 'capture' });
      return;
    }
    const seq = getClipboardSequenceNumber();
    if (seq !== null) lastClipboardSeq = seq;
    else lastClipboardImageSig = readClipboardImageSignature();
    await emitOcrFromPng({
      png: img.png,
      x: cur.x,
      y: cur.y,
      imageHash: img.imageHash,
      origin: 'clipboard',
      progressTitle: t('main.progress.scanningClipboard'),
      view: 'always',
    });
  } catch (error) {
    closeWorkProgress();
    log.warn('main', 'Clipboard image OCR failed', { err: String(error) });
  } finally {
    ocrScanInFlight = false;
  }
}

async function lookupNowPlaying(): Promise<void> {
  wireContextCaptureHubOnce();
  const cur = screen.getCursorScreenPoint();
  showWorkProgress(cur.x, cur.y, {
    title: t('main.progress.nowPlaying'),
    subtitle: t('main.progress.checkingNowPlaying'),
  });
  const info = await getNowPlaying();
  closeWorkProgress();
  if (!info) {
    contextCaptureHub.emit({
      text: t('main.scan.nothingPlaying'),
      x: cur.x,
      y: cur.y,
      timestamp: Date.now(),
      origin: 'media',
    });
    return;
  }
  const query = formatNowPlayingQuery(info);
  contextCaptureHub.emit({
    text: query,
    x: cur.x,
    y: cur.y,
    timestamp: Date.now(),
    origin: 'media',
  });
}

function scheduleClipboardImageWatch(): void {
  if (!clipboardImageWatchActive) return;
  if (clipboardImageWatchTimer) {
    clearTimeout(clipboardImageWatchTimer);
    clipboardImageWatchTimer = null;
  }
  clipboardImageWatchTimer = setTimeout(() => {
    clipboardImageWatchTimer = null;
    pollClipboardImageOnce();
  }, 2000);
}

function pollClipboardImageOnce(): void {
  if (!clipboardImageWatchActive) return;
  if (Date.now() >= clipboardImagePausedUntil) {
    const seq = getClipboardSequenceNumber();
    if (seq !== null) {
      if (seq !== lastClipboardSeq) {
        lastClipboardSeq = seq;
        if (loadNotificationPrefs().clipboardImage && hasClipboardImage()) {
          notifyUser(clipboardOcrReadyHint(), 'clipboardImage');
        }
      }
    } else if (loadNotificationPrefs().clipboardImage) {
      if (!hasClipboardImage()) {
        lastClipboardImageSig = null;
      } else {
        const sig = readClipboardImageSignature();
        if (sig && sig !== lastClipboardImageSig) {
          lastClipboardImageSig = sig;
          notifyUser(clipboardOcrReadyHint(), 'clipboardImage');
        }
      }
    }
  }
  scheduleClipboardImageWatch();
}

function startClipboardImageWatcher(): void {
  if (clipboardImageWatchActive) return;
  clipboardImageWatchActive = true;
  const seq = getClipboardSequenceNumber();
  if (seq !== null) {
    lastClipboardSeq = seq;
  } else {
    lastClipboardImageSig = hasClipboardImage() ? readClipboardImageSignature() : null;
  }
  scheduleClipboardImageWatch();
}

function stopClipboardImageWatcher(): void {
  clipboardImageWatchActive = false;
  if (clipboardImageWatchTimer) {
    clearTimeout(clipboardImageWatchTimer);
    clipboardImageWatchTimer = null;
  }
}

ipcMain.handle('ocr-image-file', async (_event, filePath: string) => {
  if (ocrScanInFlight) return { success: false, error: t('main.progress.working') };
  ocrScanInFlight = true;
  const cur = screen.getCursorScreenPoint();
  try {
    showWorkProgress(cur.x, cur.y, {
      title: t('main.progress.scanningImage'),
      subtitle: t('main.progress.readingText'),
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    const img = loadImageFileAsPng(String(filePath || ''), { maxPixels: MAX_OCR_IMAGE_PIXELS });
    if (!img) {
      closeWorkProgress();
      return { success: false, error: t('main.scan.imageLoadFailed') };
    }
    await emitOcrFromPng({
      png: img.png,
      x: cur.x,
      y: cur.y,
      imageHash: img.imageHash,
      origin: 'ocr',
      progressTitle: t('main.progress.scanningImage'),
      view: 'always',
    });
    return { success: true };
  } catch (error) {
    closeWorkProgress();
    log.warn('main', 'Image file OCR failed', { err: String(error) });
    return { success: false, error: t('main.scan.imageLoadFailed') };
  } finally {
    ocrScanInFlight = false;
  }
});

ipcMain.handle('ocr-image-data', async (_event, dataUrl: string) => {
  if (ocrScanInFlight) return { success: false, error: t('main.progress.working') };
  ocrScanInFlight = true;
  const cur = screen.getCursorScreenPoint();
  try {
    showWorkProgress(cur.x, cur.y, {
      title: t('main.progress.scanningImage'),
      subtitle: t('main.progress.readingText'),
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    const img = pngFromBase64(String(dataUrl || ''), { maxPixels: MAX_OCR_IMAGE_PIXELS });
    if (!img) {
      closeWorkProgress();
      return { success: false, error: t('main.scan.imageDecodeFailed') };
    }
    await emitOcrFromPng({
      png: img.png,
      x: cur.x,
      y: cur.y,
      imageHash: img.imageHash,
      origin: 'clipboard',
      progressTitle: t('main.progress.scanningImage'),
      view: 'always',
    });
    return { success: true };
  } catch (error) {
    closeWorkProgress();
    log.warn('main', 'Image data OCR failed', { err: String(error) });
    return { success: false, error: t('main.scan.imageDecodeFailed') };
  } finally {
    ocrScanInFlight = false;
  }
});

/** Plasma Wayland: KWin reports the pointer; Electron's freezes over Wayland windows. */
function linuxHoverCursor(): { point: () => { x: number; y: number }; start: () => void; stop: () => void } | undefined {
  if (process.platform !== 'linux' || !process.env.WAYLAND_DISPLAY) return undefined;
  let addon: any;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    addon = require('../native-addon');
  } catch {
    return undefined;
  }
  if (typeof addon.watchCursor !== 'function') return undefined;
  return {
    start: () => {
      addon.watchCursor(true);
    },
    stop: () => {
      addon.watchCursor(false);
    },
    point: () => addon.getWatchedCursor() || screen.getCursorScreenPoint(),
  };
}

function isCursorOverPhevereWindow(): boolean {
  const focused = BrowserWindow.getFocusedWindow();
  const p = screen.getCursorScreenPoint();
  return BrowserWindow.getAllWindows().some((w) => {
    if (w.isDestroyed() || !w.isVisible() || w.isMinimized()) return false;
    // Ignore occluded non-focused windows (e.g. mainWindow sitting behind Chrome) and click-through toasts.
    if (w !== focused && (!w.isAlwaysOnTop() || !w.isFocusable())) return false;
    const b = w.getBounds();
    return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
  });
}

function ensureHoverLookup(): HoverLookupService {
  if (!hoverLookup) {
    hoverLookup = new HoverLookupService({
      cursor: linuxHoverCursor(),
      getWordAtPoint: (x, y) => {
        if (typeof nativeSelectionService.getWordAtPoint === 'function') {
          return nativeSelectionService.getWordAtPoint(x, y);
        }
        return { text: '', x, y };
      },
      getTypingSeq: () =>
        typeof nativeSelectionService.getTypingSeq === 'function'
          ? nativeSelectionService.getTypingSeq()
          : 0,
      onOwnWindow: (x, y) => {
        askOwnWindowAt(x, y, true);
      },
      onSelectionHit: (x, y, selectionText, selectionPending) => {
        let text = typeof selectionText === 'string' ? selectionText.trim() : '';
        if (text) {
          // If the live selection is longer than the native probe's cap and matches our
          // already-captured active selection prefix, keep the full text.
          if (
            lastTrueSelection &&
            lastTrueSelection.origin === 'selection' &&
            hoverLookup?.isHeldBySelection() &&
            lastTrueSelection.text.length > text.length &&
            lastTrueSelection.text.startsWith(text)
          ) {
            text = lastTrueSelection.text;
          }
          openLookupFromTrigger({
            kind: 'selection',
            text,
            x,
            y,
            space: 'dip',
            origin: 'selection',
          });
          return;
        }
        // Do not replay a stale previous selection while a brand-new drag is still settling.
        if (selectionPending) return;
        const fb = activeTriggerFallback(hoverLookup, Date.now());
        if (fb) openStoredSelectionForTrigger(fb);
      },
      onEmptyForced: () => {
        const fb = activeTriggerFallback(hoverLookup, Date.now());
        if (fb) openStoredSelectionForTrigger(fb);
      },
      onSelectionHoldCleared: () => {
        lastTrueSelection = null;
        lastTrueSelectionWinId = null;
      },
      isMouseDown: isPrimaryMouseDown,
      wasMousePressed: primaryMousePressedSinceLastPoll,
      isOverOwnWindow: isCursorOverPhevereWindow,
      isBlocked: () =>
        isPrimaryMouseDown() ||
        hasOpenOcrOverlay() ||
        phevereWindowFocused(mainWindow, popupWindows, settingsWindow, ocrOverlayWindows.keys(), externalWindows),
      skipTriggerOcr: () => ocrScanInFlight || getOcrStatus().needsPack || !canCaptureWithoutPrompt(),
      skipOcr: (point) => {
        if (ocrScanInFlight) return true;
        if (point && hoverLookup?.isPointHeldBySelection(point)) return true;
        if (getOcrStatus().needsPack) return true;
        // Wayland without KWin capture: each OCR would open the screencast picker.
        if (!canCaptureWithoutPrompt()) return true;
        return false;
      },
    });
  }
  return hoverLookup;
}

function stopMacAxPoll(): void {
  if (macAxPollTimer) {
    clearInterval(macAxPollTimer);
    macAxPollTimer = null;
  }
}

function pollMacAccessibilityThenStart(): void {
  stopMacAxPoll();
  const deadline = Date.now() + 120_000;
  macAxPollTimer = setInterval(() => {
    if (Date.now() > deadline) {
      stopMacAxPoll();
      log.warn('main', 'Timed out waiting for Accessibility grant');
      return;
    }
    if (!nativeSelectionService.isAccessibilityTrusted?.(false)) return;
    stopMacAxPoll();
    log.info('main', 'Accessibility granted; starting selection monitor');
    startSelectionMonitoring();
  }, 1500);
}

async function offerMacAccessibilityAndRetry(): Promise<void> {
  if (process.platform !== 'darwin' || macAxPromptOpen) return;
  macAxPromptOpen = true;
  try {
    nativeSelectionService.requestAccessibilityPrompt?.();
    const opened = await promptOpenMacAccessibilitySettings();
    if (opened) pollMacAccessibilityThenStart();
  } catch (err) {
    log.warn('main', 'Accessibility prompt failed', { err: String(err) });
  } finally {
    macAxPromptOpen = false;
  }
}

function startSelectionMonitoring(): void {
  log.debug('main', 'Start native selection monitoring');

  if (nativeSelectionActive) {
    return;
  }

  const isAdmin = checkAdminPrivileges();

  if (process.platform === 'win32' && !isAdmin) {
    log.warn('main', 'Not running as administrator; UIAutomation may be limited');
  }

  nativeSelectionActive = true;

  try {
    registerNativeSelectionHandlerOnce();

    nativeSelectionService
      .start()
      .then(() => {
        log.info('main', 'Native selection service started');
        updateTrayContextMenu();
      })
      .catch((error) => {
        nativeSelectionActive = false;
        log.error('main', 'Failed to start native selection', { err: String(error) });
        if (process.platform === 'darwin') {
          log.error(
            'main',
            'Grant Accessibility to Electron (dev) or Phevere (packaged) — use the prompt or tray “Open Accessibility Settings…”',
          );
          void offerMacAccessibilityAndRetry();
        } else if (!isAdmin) {
          log.error('main', 'Try running as Administrator for UIAutomation');
        }
        updateTrayContextMenu();
      });
  } catch (error: any) {
    log.error('main', 'Start selection monitoring failed', { err: String(error), stack: error?.stack });
    nativeSelectionActive = false;
  }
}

async function stopSelectionMonitoring(): Promise<void> {
  if (!nativeSelectionActive) {
    return;
  }

  try {
    nativeSelectionActive = false;
    log.debug('main', 'Stopping selection monitoring');

    await nativeSelectionService.stop();
    log.info('main', 'Native selection service stopped');
  } catch (error) {
    log.error('main', 'Stop selection monitoring failed', { err: String(error) });
  }
  updateTrayContextMenu();
}

// IPC handlers
ipcMain.handle('start-monitoring', () => {
  setMonitoringMode('on');
  return { success: true };
});

// Manual test for text selection
ipcMain.handle('test-text-selection', () => {
  log.debug('main', 'Manual text selection test');
  
  // Reset last selected text to allow testing same text
  lastSelectedText = '';
  
  // Simulate a text selection
  const testText = 'hello world';
  
  // Get cursor position
  const cursorPosition = screen.getCursorScreenPoint();
  log.debug('main', 'Test selection cursor', { x: cursorPosition.x, y: cursorPosition.y });
  
  // Create popup with test text
  createPopupWindow(cursorPosition.x, cursorPosition.y);
  try { mainWindow?.webContents.send('selection-changed', testText); } catch {}
  
  return { success: true, text: testText };
});

// Reset selection state for testing
ipcMain.handle('reset-selection-state', () => {
  log.debug('main', 'Reset selection state');
  lastSelectedText = '';
  return { success: true };
});

ipcMain.handle('stop-monitoring', () => {
  setMonitoringMode('off');
  return { success: true };
});

ipcMain.handle('monitor-get-state', () => {
  return {
    mode: monitorSettings.mode,
    cycleShortcut: monitorSettings.cycleShortcut,
    triggerShortcut: monitorSettings.triggerShortcut,
    hoverEnabled: monitorSettings.hoverEnabled,
    ocrShortcut: monitorSettings.ocrShortcut,
    hoverShortcut: monitorSettings.hoverShortcut,
    grabShortcut: monitorSettings.grabShortcut,
    readWindowShortcut: monitorSettings.readWindowShortcut,
    clipboardOcrShortcut: monitorSettings.clipboardOcrShortcut,
    mediaShortcut: monitorSettings.mediaShortcut,
    clipboardHistoryShortcut: monitorSettings.clipboardHistoryShortcut,
    taken: takenMonitorShortcuts(),
    rememberSources: monitorSettings.rememberSources,
    lookupOpens: monitorSettings.lookupOpens,
  };
});

ipcMain.handle('monitor-set-lookup-opens', (_event, value: LookupOpens) => {
  if (value !== 'strip' && value !== 'panel') return { success: false, error: 'Invalid value' };
  monitorSettings = mergeMonitorSettings({ lookupOpens: value }, monitorSettings);
  saveMonitorSettingsFile(monitorSettings);
  return { success: true, lookupOpens: monitorSettings.lookupOpens };
});

ipcMain.handle('monitor-set-hover', (_event, enabled: boolean) => {
  setHoverEnabled(!!enabled);
  return { success: true, hoverEnabled: monitorSettings.hoverEnabled };
});

ipcMain.handle('monitor-set-remember-sources', (_event, enabled: boolean) => {
  monitorSettings = mergeMonitorSettings({ rememberSources: !!enabled }, monitorSettings);
  saveMonitorSettingsFile(monitorSettings);
  if (!monitorSettings.rememberSources) clearLookupSources();
  return { success: true, rememberSources: monitorSettings.rememberSources };
});

ipcMain.handle('monitor-toggle-hover', () => {
  setHoverEnabled(!monitorSettings.hoverEnabled);
  return { success: true, hoverEnabled: monitorSettings.hoverEnabled };
});

ipcMain.handle('start-ocr-region', () => {
  if (hasOpenOcrOverlay()) {
    closeOcrOverlay();
    return { success: true, open: false };
  }
  void startOcrRegionCapture();
  return { success: true, open: true };
});

ipcMain.handle('monitor-set-mode', (_event, mode: MonitorMode) => {
  if (mode !== 'off' && mode !== 'on' && mode !== 'shortcut') {
    return { success: false, error: 'Invalid mode' };
  }
  setMonitoringMode(mode);
  return { success: true };
});

ipcMain.handle('monitor-cycle-mode', () => {
  cycleMonitoringMode();
  return { success: true, mode: monitorSettings.mode };
});

ipcMain.handle(
  'monitor-set-shortcuts',
  (
    _event,
    payload: {
      cycleShortcut: string;
      triggerShortcut: string;
      ocrShortcut?: string;
      hoverShortcut?: string;
      grabShortcut?: string;
      readWindowShortcut?: string;
      clipboardOcrShortcut?: string;
      mediaShortcut?: string;
      clipboardHistoryShortcut?: string;
      hoverEnabled?: boolean;
    },
  ) => {
    const pick = (v: string | undefined, fallback: string) => (v === undefined ? fallback : v).trim();
    const cycle = pick(payload?.cycleShortcut, '');
    const trigger = pick(payload?.triggerShortcut, '');
    const ocr = pick(payload?.ocrShortcut, monitorSettings.ocrShortcut);
    const hover = pick(payload?.hoverShortcut, monitorSettings.hoverShortcut);
    const grab = pick(payload?.grabShortcut, monitorSettings.grabShortcut);
    const readWindow = pick(payload?.readWindowShortcut, monitorSettings.readWindowShortcut);
    const clipboardOcr = pick(payload?.clipboardOcrShortcut, monitorSettings.clipboardOcrShortcut);
    const media = pick(payload?.mediaShortcut, monitorSettings.mediaShortcut);
    const clipboardHistory = pick(payload?.clipboardHistoryShortcut, monitorSettings.clipboardHistoryShortcut);
    const all = [cycle, trigger, ocr, hover, grab, readWindow, clipboardOcr, media, clipboardHistory];
    if (all.some((s) => !s)) {
      return { success: false, error: t('main.shortcuts.allRequired') };
    }
    const normalized = all.map((a) => normalizeAccelerator(a));
    if (normalized.some((n) => !n)) {
      return { success: false, error: t('main.shortcuts.invalid') };
    }
    const qtNormalized = quickPrefs.enabled
      ? [quickPrefs.replaceShortcut, quickPrefs.panelShortcut].map((a) => normalizeAccelerator(a)).filter(Boolean)
      : [];
    if (new Set(normalized).size !== normalized.length || normalized.some((n) => qtNormalized.includes(n))) {
      return { success: false, error: t('main.shortcuts.mustDiffer') };
    }
    if (all.some((a) => checkAcceleratorSyntax(a) === 'invalid')) {
      return {
        success: false,
        error: t('main.shortcuts.invalid'),
      };
    }
    monitorSettings = mergeMonitorSettings(
      {
        cycleShortcut: cycle,
        triggerShortcut: trigger,
        ocrShortcut: ocr,
        hoverShortcut: hover,
        grabShortcut: grab,
        readWindowShortcut: readWindow,
        clipboardOcrShortcut: clipboardOcr,
        mediaShortcut: media,
        clipboardHistoryShortcut: clipboardHistory,
        hoverEnabled:
          typeof payload?.hoverEnabled === 'boolean' ? payload.hoverEnabled : monitorSettings.hoverEnabled,
      },
      monitorSettings,
    );
    saveMonitorSettingsFile(monitorSettings);
    shortcutsSuspended = false;
    syncGlobalMonitorShortcuts();
    syncFixedAppShortcuts();
    applyHoverFromSettings();
    updateTrayContextMenu();
    if (typeof payload?.hoverEnabled === 'boolean') {
      broadcastToWindows('monitor-hover-changed', { hoverEnabled: monitorSettings.hoverEnabled });
    }
    try {
      mainWindow?.webContents.send('monitor-shortcuts-changed', { ocrShortcut: monitorSettings.ocrShortcut });
    } catch {
      /* ignore */
    }
    return { success: true, taken: takenMonitorShortcuts() };
  },
);

/** Store last in-app selection without opening or moving a popup. */
function rememberSelection(x: number, y: number, text: string, senderWinId?: number): boolean {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t || !isLookupWorthy(t)) return false;
  setLastSelectionEvent(selectionToContext(t, x, y, 'manual'), senderWinId);
  try {
    mainWindow?.webContents.send('selection-changed', t);
  } catch {
    /* ignore */
  }
  return true;
}

/** In-app select-to-lookup uses the same monitor mode as UIA. */
function rememberAndMaybeOpenPopup(x: number, y: number, text: string, senderWinId?: number): void {
  if (!rememberSelection(x, y, text, senderWinId)) return;
  if (monitorSettings.mode === 'off') return;
  if (
    monitorSettings.mode === 'shortcut' &&
    (!isAcceleratorPhysicallyHeld(monitorSettings.triggerShortcut) || Date.now() - lastTriggerHandledAt <= 1200)
  ) {
    return;
  }
  createPopupWindow(x, y);
}

ipcMain.on('remember-selection', (event, { x, y, text }) => {
  rememberSelection(x, y, text, event.sender.id);
});

ipcMain.on('show-popup', (event, { x, y, text, sentence }) => {
  if (monitorSettings.rememberSources && typeof sentence === 'string' && sentence.trim()) {
    noteLookupSource(String(text || ''), { origin: 'ocr', context: { app: 'Screen scan', sentence: sentence.trim() } });
  }
  rememberAndMaybeOpenPopup(x, y, text, event.sender.id);
});

// Hover (and spatial trigger-selection) inside a Phevere page (in-page-hover.ts): the native
// hover skips our own windows, so the page returns live DOM selection geometry plus the word
// under the pointer and main resolves it with the exact same rule as external apps.
ipcMain.on(
  'in-page-hover',
  (
    event,
    payload: {
      x?: number;
      y?: number;
      text?: string;
      requested?: boolean;
      hasSelection?: boolean;
      selectionText?: string;
      pointInSelection?: boolean;
      selectionAnchor?: { x?: number; y?: number };
      seq?: number;
    },
  ) => {
    if (isPrimaryMouseDown() || hasOpenOcrOverlay()) return;
    const rawWord = String(payload?.text || '').trim();
    const word = rawWord.length <= 64 ? rawWord : '';
    const cursor = { x: Number(payload?.x) || 0, y: Number(payload?.y) || 0 };

    if (payload?.requested === true) {
      if (typeof payload.seq === 'number' && payload.seq !== triggerLookupSeq) return;
      const extBlank =
        pendingExternalBlank && pendingExternalBlank.seq === triggerLookupSeq
          ? pendingExternalBlank
          : null;
      pendingExternalBlank = null;

      const liveSel = String(payload.selectionText || '').trim();
      const hasLiveSel = payload.hasSelection === true || !!liveSel;

      // Convert viewport CSS selection anchor inside this Phevere window into screen DIP coordinates.
      let selectionAnchor: { x: number; y: number; space: ScreenCoordSpace } | null = null;
      if (
        payload.selectionAnchor &&
        typeof payload.selectionAnchor.x === 'number' &&
        typeof payload.selectionAnchor.y === 'number' &&
        Number.isFinite(payload.selectionAnchor.x) &&
        Number.isFinite(payload.selectionAnchor.y)
      ) {
        const senderWin = BrowserWindow.fromWebContents(event.sender);
        if (senderWin && !senderWin.isDestroyed()) {
          const c = senderWin.getContentBounds();
          const zoom = senderWin.webContents.getZoomFactor() || 1;
          selectionAnchor = {
            x: Math.round(c.x + payload.selectionAnchor.x * zoom),
            y: Math.round(c.y + payload.selectionAnchor.y * zoom),
            space: 'dip',
          };
        }
      }

      const fallback = activeTriggerFallback(hoverLookup, Date.now(), hasLiveSel ? undefined : event.sender.id);
      if (!hasLiveSel && !word && extBlank) {
        // Outskirt blank probe checked a focused Phevere page that had no selection of its own;
        // restore the external blank-space selection if one was present.
        const decision = resolveDynamicTrigger({
          cursor,
          word: '',
          hasLiveSelection: extBlank.hasLiveSelection,
          selectionText: extBlank.selectionText,
          selectionAnchor: extBlank.selectionAnchor,
          pointInSelection: false,
          selectionOrigin: 'selection',
          fallbackSelection: fallback,
        });
        openLookupFromTrigger(decision);
        return;
      }

      const decision = resolveDynamicTrigger({
        cursor,
        word: hoverLookup?.isRunning() ? word : '',
        hasLiveSelection: hasLiveSel,
        selectionText: liveSel,
        selectionAnchor,
        pointInSelection: payload.pointInSelection === true,
        selectionOrigin: 'manual',
        fallbackSelection: fallback,
      });
      openLookupFromTrigger(decision, liveSel ? event.sender.id : undefined);
      return;
    }

    if (!word || !hoverLookup?.isRunning()) return;
    contextCaptureHub.emit({
      text: word,
      x: cursor.x,
      y: cursor.y,
      timestamp: Date.now(),
      origin: 'hover',
      coordSpace: 'dip',
      confidence: 0.95,
    });
  },
);

ipcMain.on('popup-set-pinned', (event, pinned: boolean) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  if (pinned) pinnedPopups.add(win);
  else pinnedPopups.delete(win);
});

ipcMain.on('hide-popup', () => {
  cancelIpaSpeak();
  const kept: BrowserWindow[] = [];
  popupWindows.forEach(win => {
    if (!win || win.isDestroyed()) return;
    if (pinnedPopups.has(win)) {
      kept.push(win);
      return;
    }
    win.close();
  });
  popupWindows = kept;
});

// Settings → About: the installed version and the system, for the page and for bug reports.
ipcMain.handle('app-info', () => ({
  version: app.getVersion(),
  platform: process.platform,
  arch: process.arch,
  systemVersion: process.getSystemVersion(),
}));

ipcMain.handle('show-settings-window', (_event, section?: unknown) => {
  createSettingsWindow(typeof section === 'string' ? section : undefined);
});

// Clipboard service IPC handlers
ipcMain.handle('clipboard-start-monitoring', () => {
  clipboardService.startMonitoring();
  return { success: true };
});

ipcMain.handle('clipboard-stop-monitoring', () => {
  clipboardService.stopMonitoring();
  return { success: true };
});

ipcMain.handle('clipboard-get-history', () => {
  clipboardService.syncFromClipboard();
  return clipboardService.getHistory();
});

ipcMain.handle('clipboard-get-recent', (event, count: number = 10) => {
  return clipboardService.getRecentEntries(count);
});

ipcMain.handle('clipboard-search', (event, query: string) => {
  return clipboardService.searchHistory(query);
});

ipcMain.handle('clipboard-copy', (event, text: string) => {
  clipboardService.copyToClipboard(text);
  return { success: true };
});

ipcMain.handle('clipboard-clear', () => {
  clipboardService.clearHistory();
  return { success: true };
});

ipcMain.handle('clipboard-remove-entry', (event, id: string) => {
  return clipboardService.removeEntry(id);
});

ipcMain.handle('clipboard-get-stats', () => {
  return clipboardService.getStats();
});

ipcMain.handle('clipboard-export', () => {
  return clipboardService.exportHistory();
});

ipcMain.handle('clipboard-import', (event, jsonData: string) => {
  return clipboardService.importHistory(jsonData);
});

// Synthetic speech (eSpeak NG / Kokoro), same rules as the phone app.
ipcMain.handle('audio-prefs-get', () => getAudioPrefs());
ipcMain.handle('audio-prefs-set', (_event, patch: Partial<AudioPrefs>) => {
  const next = setAudioPrefs(patch || {});
  for (const w of BrowserWindow.getAllWindows()) {
    try {
      if (!w.isDestroyed()) w.webContents.send('audio-prefs-changed', next);
    } catch {
      /* closing */
    }
  }
  return next;
});
ipcMain.handle('speech-voices', () => ({ voices: listVoices(), selected: getAudioPrefs().voice }));
ipcMain.handle('speech-select-voice', (_event, id: VoiceId) => {
  selectVoice(id);
  return { voices: listVoices(), selected: getAudioPrefs().voice };
});
ipcMain.handle('speech-cancel-download', (_event, id: VoiceId) => {
  cancelVoiceDownload(id);
  return { voices: listVoices(), selected: getAudioPrefs().voice };
});
const singleSpeechAborts = new Map<number, AbortController>();
ipcMain.handle('speech-synthesize', async (event, req: SpeakRequest) => {
  const owner = trackSpeechOwner(event.sender);
  const prev = singleSpeechAborts.get(owner);
  if (prev) prev.abort();
  const ctl = new AbortController();
  singleSpeechAborts.set(owner, ctl);
  try {
    const wav = await synthesize(req || {}, ctl.signal);
    return { ok: true as const, dataUrl: `data:audio/wav;base64,${Buffer.from(wav).toString('base64')}` };
  } catch (error) {
    if (isCancelled(error)) return { ok: false as const, cancelled: true, error: 'cancelled' };
    log.warn('main', 'speech-synthesize failed', { err: String(error) });
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (singleSpeechAborts.get(owner) === ctl) singleSpeechAborts.delete(owner);
  }
});
// Long text: the renderer pulls sentence chunks one at a time (see startSpeechStream).
const speechOwners = new WeakSet<Electron.WebContents>();
function trackSpeechOwner(sender: Electron.WebContents): number {
  const id = sender.id;
  if (!speechOwners.has(sender)) {
    speechOwners.add(sender);
    sender.once('destroyed', () => {
      const ctl = singleSpeechAborts.get(id);
      if (ctl) {
        ctl.abort();
        singleSpeechAborts.delete(id);
      }
      stopSpeech(id);
    });
  }
  return id;
}
ipcMain.handle('speech-stream-start', (event, req: { text?: string; lang?: string }) => {
  try {
    return { ok: true as const, ...startSpeechStream(trackSpeechOwner(event.sender), req || {}) };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
  }
});
ipcMain.handle('speech-stream-chunk', async (_event, req: { id: number; index: number }) => {
  try {
    const wav = await speechStreamChunk(Number(req?.id), Number(req?.index));
    return { ok: true as const, dataUrl: `data:audio/wav;base64,${Buffer.from(wav).toString('base64')}` };
  } catch (error) {
    if (isCancelled(error)) return { ok: false as const, cancelled: true, error: 'cancelled' };
    log.warn('main', 'speech-stream-chunk failed', { err: String(error) });
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
  }
});
ipcMain.handle('speech-stop', (event) => {
  const ctl = singleSpeechAborts.get(event.sender.id);
  if (ctl) {
    ctl.abort();
    singleSpeechAborts.delete(event.sender.id);
  }
  stopSpeech(event.sender.id);
  return { ok: true as const };
});
app.on('will-quit', () => stopSpeechWorker());
app.on('will-quit', () => disposeSourceCapture());

// Dictionary service IPC handlers
ipcMain.handle('speak-ipa', async (_event, payload?: { ipa?: string; accent?: string }) => {
  try {
    await speakIpa(String(payload?.ipa || ''), payload?.accent);
    return { ok: true as const };
  } catch (error) {
    log.warn('main', 'speak-ipa failed', { err: String(error) });
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.handle('cancel-ipa-speak', () => {
  cancelIpaSpeak();
  return { ok: true as const };
});

function prefetchRecordedPronunciation(result: { pronunciations?: Parameters<typeof recordedPronunciationUrls>[0] }): void {
  prefetchPronunciationUrls(recordedPronunciationUrls(result?.pronunciations));
}

ipcMain.handle('fetch-pronunciation-audio', async (_event, url: string) => {
  return fetchPronunciationAudio(String(url || ''));
});

ipcMain.handle('fetch-first-pronunciation-audio', async (_event, urls: string[]) => {
  return fetchFirstPronunciationAudio(Array.isArray(urls) ? urls.map(String) : []);
});

/**
 * A word's recorded clips for Learn and the word lists. A press before the word's lookup has its
 * pronunciation data waits for it (`awaitRecordings`) instead of settling for the synthetic voice.
 */
ipcMain.handle('dictionary-recordings', async (_event, word: string) => {
  warmSpeech();
  const translationProvider = parseTranslationProvider(loadTranslationPrefs().provider);
  const urls = await awaitRecordings((onUpdate) =>
    dictionaryService.lookup(String(word || ''), 'auto', undefined, { translationProvider, skipEtymology: true, onUpdate }),
  );
  prefetchPronunciationUrls(urls);
  return urls;
});

ipcMain.handle('dictionary-lookup', async (event, text: string, targetLanguage: string = 'auto', enabledSources?: string[], lookupOpts?: { translationProvider?: string; sourceLanguage?: string }) => {
  const t0 = Date.now();
  // Warm the neural voice worker early so any spoken fallback starts immediately.
  warmSpeech();
  const translationProvider = parseTranslationProvider(
    lookupOpts?.translationProvider ?? loadTranslationPrefs().provider,
  );
  try {
    const result = await dictionaryService.lookup(text, targetLanguage, enabledSources, {
      translationProvider,
      sourceLanguage: lookupOpts?.sourceLanguage,
      onUpdate: (updated) => {
        try {
          if (!event.sender.isDestroyed()) {
            event.sender.send('dictionary-lookup-update', updated);
          }
        } catch {
          /* popup closed */
        }
        prefetchRecordedPronunciation(updated);
        void applyDictionaryResultToNotebook(updated).catch((err) =>
          log.debug('main', 'notebook opportunistic fill skipped', { err: String(err) }),
        );
      },
    });
    log.info('main', 'Dictionary lookup OK', {
      wordLen: (text || '').length,
      ms: Date.now() - t0,
      defs: result?.definitions?.length || 0,
      sources: result?.sources,
    });
    void applyDictionaryResultToNotebook(result).catch((err) =>
      log.debug('main', 'notebook opportunistic fill skipped', { err: String(err) }),
    );
    prefetchRecordedPronunciation(result);
    return result;
  } catch (error) {
    log.error('main', 'Dictionary lookup failed', { err: String(error), ms: Date.now() - t0 });
    throw error;
  }
});

ipcMain.handle('dictionary-set-api-key', (event, apiKey: string) => {
  dictionaryService.setApiKey(apiKey);
  saveApiKey('googleKey', apiKey);
  return { success: true };
});

ipcMain.handle('dictionary-set-deepl-api-key', (event, deeplApiKey: string) => {
  dictionaryService.setDeepLApiKey(deeplApiKey);
  saveApiKey('deeplKey', deeplApiKey);
  return { success: true };
});

// Premium dictionary credential handlers
ipcMain.handle('dictionary-set-oxford-credentials', (_event, appId: string, appKey: string) => {
  dictionaryService.setOxfordCredentials(appId, appKey);
  return { success: true };
});

ipcMain.handle('dictionary-set-youdao-credentials', (_event, appKey: string, appSecret: string) => {
  dictionaryService.setYoudaoCredentials(appKey, appSecret);
  return { success: true };
});

ipcMain.handle('dictionary-set-wordsapi-credentials', (_event, rapidApiKey: string, rapidApiHost?: string) => {
  dictionaryService.setWordsApiCredentials(rapidApiKey, rapidApiHost);
  return { success: true };
});

ipcMain.handle('dictionary-set-collins-credentials', (_event, rapidApiKey: string, rapidApiHost: string) => {
  dictionaryService.setCollinsApiCredentials(rapidApiKey, rapidApiHost);
  return { success: true };
});

// Settings → API keys. Values go straight to the service and are never logged.
ipcMain.handle('dictionary-set-api-credential', (_event, field: string, value: string) => {
  dictionaryService.setApiCredential(String(field || ''), String(value ?? ''));
  saveApiKey(String(field || ''), String(value ?? ''));
  return { success: true };
});
ipcMain.handle('dictionary-get-api-key-presence', () => dictionaryService.getApiKeyPresence());
ipcMain.handle('dictionary-verify-api-key', async (_event, provider: string) => {
  const result = await dictionaryService.verifyApiKey(provider as Parameters<typeof dictionaryService.verifyApiKey>[0]);
  log.info('main', 'API key test', { provider, ok: result.ok });
  return result;
});

ipcMain.handle('dictionary-load-cc-cedict', async (_event, url: string) => {
  const ok = await dictionaryService.loadCcCedictFromUrl(url);
  return { success: ok };
});

ipcMain.handle('dictionary-get-sources', () => {
  return dictionaryService.getAvailableSources();
});

ipcMain.handle('dictionary-get-source-stats', () => {
  return dictionaryService.getSourceStats();
});

ipcMain.handle('dictionary-clear-cache', () => {
  dictionaryService.clearCache();
  return { success: true };
});

ipcMain.handle('dictionary-get-cache-stats', () => {
  return dictionaryService.getCacheStats();
});

// Provide a cache-first recall for history lookups
ipcMain.handle('dictionary-recall', async (_event, text: string, targetLanguage: string = 'en') => {
  try {
    // First try cache
    const key = `${(text || '').toLowerCase()}_${targetLanguage}`;
    const stats = dictionaryService.getCacheStats();
    if (stats.entries.includes(key)) {
      // reuse existing regular lookup, which will return cache immediately
      return await dictionaryService.lookup(text, targetLanguage);
    }
    // If not cached, do a normal lookup (it will cache)
    return await dictionaryService.lookup(text, targetLanguage);
  } catch (e) {
    log.error('main', 'Dictionary recall failed', { err: String(e) });
    throw e;
  }
});

ipcMain.handle('dictionary-get-enabled-sources', () => {
  const list = dictionaryService.getEnabledSources();
  log.debug('main', 'getEnabledSources', { count: list.length });
  return list;
});

ipcMain.handle('dictionary-set-source-enabled', (event, sourceName: string, enabled: boolean) => {
  log.debug('main', 'setSourceEnabled', { sourceName, enabled });
  dictionaryService.setSourceEnabled(sourceName, enabled);
  try {
    saveSourcePref(sourceName, enabled);
  } catch (error) {
    log.warn('main', 'Could not save source switch', { err: String(error) });
  }
  return { success: true };
});

ipcMain.handle('dictionary-get-supported-languages', () => {
  return dictionaryService.getSupportedLanguages();
});

// Pictures for the pop-up's senses and the notebook's cards, fetched in the main process (Node
// HTTP, shared cache). With an `updateId`, the first pictures go to the window while slower
// sources still answer; a `cancellable` search (a card) stops when the card scrolls away.
const senseImageSearches = new Map<string, AbortController>();

ipcMain.on('dictionary-sense-images-cancel', (_event, updateId: string) => {
  senseImageSearches.get(String(updateId || ''))?.abort();
});

ipcMain.handle(
  'dictionary-sense-images',
  (
    event,
    lemma: string,
    senses: Array<{ meaning: string; partOfSpeech?: string }>,
    opts?: { max?: number; lang?: string; updateId?: string; cancellable?: boolean; again?: boolean; wordPicture?: boolean },
  ) => {
    const updateId = typeof opts?.updateId === 'string' ? opts.updateId : '';
    const ctl = updateId && opts?.cancellable ? new AbortController() : null;
    if (ctl) senseImageSearches.set(updateId, ctl);
    return fetchSenseImages(String(lemma || ''), Array.isArray(senses) ? senses.slice(0, 200) : [], {
      max: opts?.max,
      lang: opts?.lang,
      signal: ctl?.signal,
      again: opts?.again === true,
      wordPicture: opts?.wordPicture === true,
      onUpdate: updateId
        ? (list) => {
            try {
              if (!event.sender.isDestroyed()) event.sender.send('dictionary-sense-images-update', updateId, list);
            } catch {
              /* pop-up closed */
            }
          }
        : undefined,
    }).finally(() => {
      if (ctl) senseImageSearches.delete(updateId);
    });
  },
);

// The pictures of a submitted word start while the dictionaries answer.
ipcMain.on('dictionary-sense-images-prefetch', (_event, lemma: string, lang?: string) => {
  prefetchSenseImages(String(lemma || ''), { lang: typeof lang === 'string' && lang ? lang : 'en' });
});

ipcMain.handle('dictionary-get-translation-prefs', () => {
  return loadTranslationPrefs();
});

ipcMain.handle('dictionary-set-translation-prefs', (_event, prefs: Partial<TranslationPrefs>) => {
  const next = {
    provider: parseTranslationProvider(prefs?.provider ?? loadTranslationPrefs().provider),
  };
  saveTranslationPrefs(next);
  return next;
});

ipcMain.handle('get-notification-prefs', () => loadNotificationPrefs());

ipcMain.handle('set-notification-prefs', (_event, patch: Partial<NotificationPrefs>) => {
  return mergeNotificationPrefs(patch || {});
});

ipcMain.handle('updates-get-state', () => getUpdateState());
ipcMain.handle('updates-set-mode', (_event, mode: UpdateMode) => setUpdateMode(mode));
ipcMain.handle('updates-check', async () => {
  await checkForUpdates(true);
  return getUpdateState();
});
ipcMain.handle('updates-install', () => installUpdateNow());
ipcMain.handle('updates-rollback', () => rollBack());

/** Copy the notebook to userData/backups before another version replaces this one. Keeps the newest five. */
async function backUpNotebook(from: string, to: string): Promise<void> {
  await persistLocalDb();
  const source = localDbPath();
  if (!fs.existsSync(source)) return;
  const dir = path.join(app.getPath('userData'), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  fs.copyFileSync(source, path.join(dir, `phevere-${from}-before-${to}-${stamp}.sqlite`));
  const old = fs
    .readdirSync(dir)
    .filter((name) => /^phevere-.*\.sqlite$/.test(name))
    .sort()
    .reverse()
    .slice(5);
  for (const name of old) fs.rmSync(path.join(dir, name), { force: true });
  log.info('updater', 'notebook backed up', { dir, from, to });
}

function startUpdates(): void {
  // Logoff or shutdown on Windows: do not start an installer the session will kill halfway.
  app.on('browser-window-created', (_event, win) => win.on('session-end', noteSessionEnding));
  for (const win of BrowserWindow.getAllWindows()) win.on('session-end', noteSessionEnding);
  startUpdater({
    notify: (text) => notifyUser(text, 'updates'),
    beforeInstall: backUpNotebook,
    quit: () => void quitPhevere(),
    changed: (state) => {
      broadcastToWindows('updates-changed', state);
      updateTrayContextMenu();
    },
    parentWindow: () => (settingsWindow && !settingsWindow.isDestroyed() ? settingsWindow : null),
  });
}

// Interface language. Each window gets it on its command line (uiLanguageArguments), so it draws
// in its language from the first paint; a change rebuilds the native menus and tells every window.
ipcMain.handle('ui-language-set', async (_event, raw: unknown) => {
  const next = setUiLanguagePref(asUiLanguagePref(raw));
  await setUiLocale(next.locale);
  refreshLocalizedChrome();
  broadcastToWindows('ui-language-changed', next);
  return next;
});

/** Menus and the tray, which Electron draws natively, in the interface language. */
function refreshLocalizedChrome(): void {
  installDarwinAppMenu();
  updateTrayContextMenu();
}

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    try {
      w.webContents.send(channel, payload);
    } catch {
      /* ignore */
    }
  }
}

// Sync account (sign-in and notebook sync)
ipcMain.handle('account-get-state', () => accountService.getAccountState());
ipcMain.handle('account-sign-in', (_e, connection?: string) => accountService.signIn(typeof connection === 'string' && connection ? connection : undefined));
ipcMain.handle('account-link', (_e, connection?: string) => accountService.linkIdentity(typeof connection === 'string' && connection ? connection : undefined));
ipcMain.handle('account-unlink', (_e, identityId: string) => accountService.unlinkIdentity(String(identityId || '')));
ipcMain.handle('account-cancel-sign-in', () => accountService.cancelSignIn());
ipcMain.handle('account-sign-out', () => accountService.signOut());
ipcMain.handle('account-sync-now', () => accountService.syncNow());
ipcMain.handle('account-delete', (_e, confirmEmail: string) => accountService.deleteAccount(String(confirmEmail || '')));

// Vocabulary notebook
ipcMain.handle('vocab-list', async (_e, limit?: number) => {
  try {
    return await vocabStore.listVocab(limit ?? 2000);
  } catch (error) {
    log.error('main', 'vocab-list failed', { err: String(error) });
    throw error;
  }
});
/* ------------------------------------------------- word book files (.pvbook, Anki) */

/** Anki packages hold SQLite; open it with the same sql.js build the local database uses. */
let sqlJsForImport: Promise<any> | null = null;
const openSqliteForImport = async (bytes: Uint8Array) => {
  if (!sqlJsForImport) {
    const asm = resolveSqlAsmPath();
    if (!asm) throw new Error(t('main.books.sqliteMissing'));
    // eslint-disable-next-line no-eval
    const req = eval('require') as NodeRequire;
    sqlJsForImport = Promise.resolve(req(asm)()).catch((err: unknown) => {
      sqlJsForImport = null;
      throw err;
    });
  }
  const SQL = await sqlJsForImport;
  const db = new SQL.Database(bytes);
  return {
    all(sql: string) {
      const res = db.exec(sql)[0];
      return res ? res.values.map((v: unknown[]) => Object.fromEntries(res.columns.map((c: string, i: number) => [c, v[i]]))) : [];
    },
    close: () => db.close(),
  };
};

function notifyWordsChanged(): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    try {
      w.webContents.send('vocab-updated', { id: '', lemma: '' });
    } catch {
      /* closed */
    }
  }
}

/** Export the book being viewed as .pvbook, or as Anki's text format. */
ipcMain.handle('vocab-export', async (e, req?: { scope?: BookScope; anki?: boolean } | string) => {
  try {
    const win = BrowserWindow.fromWebContents(e.sender) || mainWindow;
    const scope: BookScope = (typeof req === 'object' && req?.scope) || { kind: 'mine' };
    const anki = typeof req === 'object' && !!req?.anki;
    const file = await exportBookFile(scope, `Phevere ${app.getVersion()}`);
    const payload = anki ? await decodeBookFile(file.bytes) : null;
    const defaultPath = anki ? file.fileName.replace(/\.pvbook$/, ' (Anki).txt') : file.fileName;
    const result = await dialog.showSaveDialog(win || undefined, {
      title: t(anki ? 'main.books.exportAnkiTitle' : 'main.books.exportTitle'),
      defaultPath,
      filters: anki ? [{ name: t('main.books.fileType.ankiText'), extensions: ['txt'] }] : [{ name: t('main.books.fileType.book'), extensions: [BOOK_FILE_EXTENSION] }],
    });
    if (result.canceled || !result.filePath) return { cancelled: true };
    if (payload) fs.writeFileSync(result.filePath, ankiTextFromBook(payload), 'utf8');
    else fs.writeFileSync(result.filePath, file.bytes);
    return { cancelled: false, path: result.filePath, count: file.count };
  } catch (error) {
    log.error('main', 'vocab-export failed', { err: String(error) });
    throw error;
  }
});

/** A .pvbook, an Anki .apkg or .txt, or an older .json or .csv notebook export. */
async function bookPayloadFromFile(filePath: string): Promise<BookPayload | null> {
  const bytes = new Uint8Array(fs.readFileSync(filePath));
  const name = path.basename(filePath);
  if (isBookFile(bytes)) return decodeBookFile(bytes);
  if (isZip(bytes)) return parseAnkiPackage(bytes, openSqliteForImport, name);
  if (/\.txt$/i.test(name)) return parseAnkiText(Buffer.from(bytes).toString('utf8'), name);
  return null;
}

ipcMain.handle('vocab-import', async (e) => {
  try {
    const win = BrowserWindow.fromWebContents(e.sender) || mainWindow;
    const picked = await dialog.showOpenDialog(win || undefined, {
      title: t('main.books.importTitle'),
      filters: [
        { name: t('main.books.fileType.books'), extensions: [BOOK_FILE_EXTENSION, 'apkg', 'txt', 'json', 'csv'] },
        { name: t('main.books.fileType.book'), extensions: [BOOK_FILE_EXTENSION] },
        { name: 'Anki', extensions: ['apkg', 'txt'] },
        { name: t('main.books.fileType.olderExport'), extensions: ['json', 'csv'] },
      ],
      properties: ['openFile'],
    });
    if (picked.canceled || !picked.filePaths[0]) return { cancelled: true };
    const filePath = picked.filePaths[0];
    let payload: BookPayload | null;
    try {
      payload = await bookPayloadFromFile(filePath);
    } catch (error) {
      if (error instanceof BookLockedError || error instanceof Error) {
        await dialog.showMessageBox(win || undefined, { type: 'warning', message: t('main.books.openFailed'), detail: error.message });
        return { cancelled: true };
      }
      throw error;
    }
    if (!payload) {
      // An export from before word book files: rows of My words.
      const raw = fs.readFileSync(filePath, 'utf8');
      const rows = filePath.toLowerCase().endsWith('.csv') ? vocabEntriesFromCsv(raw) : vocabEntriesFromJson(raw);
      let imported = 0;
      for (const row of rows) {
        if (!row.lemma?.trim()) continue;
        await vocabStore.addVocab(row).then((): void => { imported += 1; }, (): void => undefined);
      }
      notifyWordsChanged();
      return { cancelled: false, kind: 'mine', title: t('main.books.myWords'), words: imported };
    }
    let mode: 'replace' | 'keep-both' = 'keep-both';
    const conflict = await findBookConflict(payload);
    if (conflict && payload.book.kind === 'user') {
      const r = await dialog.showMessageBox(win || undefined, {
        type: 'question',
        buttons: [t('main.books.replace'), t('main.books.keepBoth'), t('common.cancel')],
        defaultId: 1,
        cancelId: 2,
        message: t('main.books.nameTaken', { title: conflict.title }),
        detail: t('main.books.nameTakenDetail', { title: conflict.title }),
      });
      if (r.response === 2) return { cancelled: true };
      mode = r.response === 0 ? 'replace' : 'keep-both';
    } else if (conflict) {
      const r = await dialog.showMessageBox(win || undefined, {
        type: 'question',
        buttons: [t('main.books.mergeProgress'), t('common.cancel')],
        defaultId: 0,
        cancelId: 1,
        message: t('main.books.alreadyAdded', { title: conflict.title }),
        detail: t('main.books.alreadyAddedDetail'),
      });
      if (r.response === 1) return { cancelled: true };
    }
    const result = await importBookPayload(payload, mode);
    notifyWordsChanged();
    return { cancelled: false, ...result };
  } catch (error) {
    log.error('main', 'vocab-import failed', { err: String(error) });
    throw error;
  }
});
ipcMain.handle('vocab-find', async (_e, lemma: string, lang?: string) => {
  try {
    return await vocabStore.findByLemma(lemma, lang);
  } catch (error) {
    log.error('main', 'vocab-find failed', { err: String(error) });
    throw error;
  }
});
ipcMain.handle('vocab-add', async (_e, payload: vocabStore.VocabAddInput & { rawQuery?: string }) => {
  try {
    // resolveForm: the heart saves the word the lookup opens, even when tapped before the page turned to it.
    const rawQuery = typeof payload?.rawQuery === 'string' ? payload.rawQuery : undefined;
    const entry = await vocabStore.addVocab({ ...payload, resolveForm: true });
    if (!entry.definition || !String(entry.definition).trim()) {
      enqueueVocabEnrich(entry.lemma);
    }
    void attachLookupSource(entry, rawQuery).catch((err) => log.warn('main', 'source attach failed', { err: String(err) }));
    return entry;
  } catch (error) {
    log.error('main', 'vocab-add failed', { err: String(error) });
    throw error;
  }
});
ipcMain.handle('vocab-remove', async (_e, id: string) => {
  try {
    await vocabStore.ensureVocabReady();
    const existing = await vocabStore.getVocab(id);
    const ok = await vocabStore.removeVocab(id);
    if (existing) cancelVocabEnrich(existing.lemma);
    return ok;
  } catch (error) {
    log.error('main', 'vocab-remove failed', { err: String(error) });
    throw error;
  }
});
ipcMain.handle('vocab-update-note', async (_e, id: string, note: string) => {
  return vocabStore.updateVocabNote(id, note);
});
/** The question facts the renderer sends with a grade, for the answer history; anything else is dropped. */
function answerDetailsFrom(raw: unknown): AnswerDetails {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const kinds: string[] = QUESTION_KINDS;
  return {
    kind: kinds.includes(String(d.kind)) ? (String(d.kind) as AnswerDetails['kind']) : undefined,
    correct: typeof d.correct === 'boolean' ? d.correct : undefined,
    ms: Number.isFinite(Number(d.ms)) ? Number(d.ms) : undefined,
    bookId: typeof d.bookId === 'string' ? d.bookId : null,
  };
}

ipcMain.handle('vocab-review', async (_e, id: string, grade: 1 | 2 | 3 | 4, details?: unknown) => {
  return vocabStore.reviewVocab(id, grade, Date.now(), answerDetailsFrom(details));
});
ipcMain.handle('vocab-history', async () => listAnswerHistory());
ipcMain.handle('review-goal-get', async () => getSyncedReviewGoal());
ipcMain.handle('review-goal-set', async (_e, goal: number) => {
  const n = Math.max(1, Math.min(999, Math.round(Number(goal) || 10)));
  await setSyncedReviewGoal(n);
  return { goal: n };
});
ipcMain.on('vocab-refresh', (_e, lemma: string) => refreshVocabEntry(String(lemma || '')));
// A destructive step asks first, in the system's own dialog like the import questions.
ipcMain.handle('vocab-confirm', async (e, ask: { message?: unknown; detail?: unknown; confirm?: unknown }) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const opts = {
    type: 'warning' as const,
    buttons: [String(ask?.confirm || t('common.ok')), t('common.cancel')],
    defaultId: 1,
    cancelId: 1,
    message: String(ask?.message || ''),
    detail: ask?.detail ? String(ask.detail) : undefined,
  };
  const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  return r.response === 0;
});

// Word books (packages/core/src/wordbook-store.ts): subscriptions and progress live in the same
// database as the notebook; the word lists themselves ship with the renderer.
ipcMain.handle('wordbook-state', async () => {
  return { subs: await listWordbookSubs(), progress: await listBookProgress(), userBooks: await listUserBooks() };
});
// Books the learner made, usually from a source in the Words tab.
ipcMain.handle('wordbook-user-create', async (_e, title: string, words: string[], source?: string) =>
  createUserBook(String(title || ''), Array.isArray(words) ? words.map(String) : [], source ? String(source) : undefined),
);
ipcMain.handle('wordbook-user-rename', async (_e, bookId: string, title: string) => renameUserBook(String(bookId), String(title || '')));
ipcMain.handle('wordbook-user-add', async (_e, bookId: string, words: string[]) =>
  addUserBookWords(String(bookId), Array.isArray(words) ? words.map(String) : []),
);
ipcMain.handle('wordbook-user-remove', async (_e, bookId: string, word: string) => removeUserBookWord(String(bookId), String(word || '')));
ipcMain.handle('wordbook-user-delete', async (_e, bookId: string) => deleteUserBook(String(bookId)));
ipcMain.handle('wordbook-subscribe', async (_e, bookId: string, dailyNew?: number) => subscribeWordbook(String(bookId), dailyNew));
ipcMain.handle('wordbook-unsubscribe', async (_e, bookId: string) => unsubscribeWordbook(String(bookId)));
ipcMain.handle('wordbook-goal', async (_e, bookId: string, dailyNew: number) => setWordbookGoal(String(bookId), Number(dailyNew) || 10));
ipcMain.handle('wordbook-review', async (_e, lemma: string, grade: 1 | 2 | 3 | 4, details?: unknown) =>
  reviewBookWord(String(lemma), grade, Date.now(), answerDetailsFrom(details)),
);
ipcMain.handle('wordbook-known', async (_e, lemma: string, known: boolean, bookId?: unknown) =>
  setBookWordKnown(String(lemma), !!known, Date.now(), typeof bookId === 'string' ? bookId : null),
);

/** Looks a book word up for its quiz and caches the meaning; null when offline. */
async function lookupBookWord(lemma: string): Promise<vocabStore.VocabAddInput | null> {
  try {
    let settleResolve: ((r: any) => void) | null = null;
    const settledPromise = new Promise<any>((resolve) => {
      settleResolve = resolve;
    });
    let latest: any = null;
    const result = await dictionaryService.lookup(lemma, 'auto', undefined, {
      skipEtymology: true,
      onUpdate: (updated) => {
        latest = updated;
        if (lookupSettled(updated)) {
          settleResolve?.(updated);
          settleResolve = null;
          const p = vocabPayloadFromResult(updated, lemma);
          void cacheBookWordMeaning(
            lemma,
            { definition: p.definition, reading: p.reading, partOfSpeech: p.partOfSpeech },
            { replace: true },
          ).catch((): undefined => undefined);
        }
      },
    });
    let best = latest && lookupSettled(latest) ? latest : result;
    if (!lookupSettled(best)) {
      const waited = await Promise.race([
        settledPromise,
        new Promise<null>((r) => setTimeout(() => r(null), 2500)),
      ]);
      if (waited) best = waited;
    }
    const payload = vocabPayloadFromResult(best, lemma);
    await cacheBookWordMeaning(
      lemma,
      { definition: payload.definition, reading: payload.reading, partOfSpeech: payload.partOfSpeech },
      { replace: lookupSettled(best) },
    );
    return payload;
  } catch (error) {
    log.warn('main', 'wordbook lookup failed', { lemma, err: String(error) });
    return null;
  }
}
ipcMain.handle('wordbook-meaning', async (_e, lemma: string) => {
  const payload = await lookupBookWord(String(lemma));
  return payload ? { definition: payload.definition, reading: payload.reading, partOfSpeech: payload.partOfSpeech } : null;
});
/** Example sentences for a quiz word (its gap-fill question), from the cached lookup. */
/** A word's example sentences and synonyms, for Learn's gap and "closest in meaning" questions. */
ipcMain.handle('wordbook-examples', async (_e, lemma: string) => {
  try {
    const result = await dictionaryService.lookup(String(lemma), 'auto');
    return { examples: examplesFromResult(result), synonyms: synonymsFromResult(result), antonyms: antonymsFromResult(result), family: familyFromResult(result) };
  } catch {
    return { examples: [], synonyms: [], antonyms: [], family: [] };
  }
});
ipcMain.handle('wordbook-save', async (_e, lemma: string, hasMeaning?: boolean) => {
  const payload = hasMeaning ? {} : (await lookupBookWord(String(lemma))) || {};
  const entry = await saveBookWord(String(lemma), payload);
  if (!entry.definition || !String(entry.definition).trim()) enqueueVocabEnrich(entry.lemma);
  return entry;
});

function vocabEntriesFromJson(raw: string): vocabStore.VocabAddInput[] {
  const parsed = JSON.parse(raw);
  const list = Array.isArray(parsed) ? parsed : parsed?.entries;
  if (!Array.isArray(list)) throw new Error('JSON notebook must be an array (or { entries: [] })');
  return list.map((row: Record<string, unknown>) => vocabRowToInput(row));
}

function parseCsvRows(raw: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cur);
      cur = '';
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cur);
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

function vocabEntriesFromCsv(raw: string): vocabStore.VocabAddInput[] {
  const rows = parseCsvRows(raw);
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  const out: vocabStore.VocabAddInput[] = [];
  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = cols[idx] ?? '';
    });
    out.push(vocabRowToInput(row));
  }
  return out;
}

function vocabRowToInput(row: Record<string, unknown>): vocabStore.VocabAddInput {
  const sourcesRaw = row.sources;
  let sources: string[] | undefined;
  if (Array.isArray(sourcesRaw)) sources = sourcesRaw.map(String);
  else if (typeof sourcesRaw === 'string' && sourcesRaw.trim()) {
    sources = sourcesRaw.split(/[|,]/).map((s) => s.trim()).filter(Boolean);
  }
  return {
    lemma: String(row.lemma || '').trim(),
    reading: row.reading ? String(row.reading) : undefined,
    definition: row.definition ? String(row.definition) : undefined,
    partOfSpeech: row.partOfSpeech ? String(row.partOfSpeech) : undefined,
    sourceLang: row.sourceLang ? String(row.sourceLang) : undefined,
    targetLang: row.targetLang ? String(row.targetLang) : undefined,
    sources,
    note: row.note ? String(row.note) : undefined,
  };
}

// Offline dictionary packs
/** Tells lookups which packs are installed, so a word cached before Webster 1913 arrived is looked up again. */
async function syncOfflinePacks(): Promise<void> {
  try {
    const packs = await offlineDict.listPacks();
    dictionaryService.setOfflinePacks(packs.map((p) => p.id));
    if (packs.some((p) => p.id === 'cc-cedict' || /cedict/i.test(p.name || ''))) {
      dictionaryService.markOfflinePackAvailable('CC-CEDICT', true);
    }
  } catch {
    /* optional */
  }
}
ipcMain.handle('offline-list-packs', async () => offlineDict.listPacks());
ipcMain.handle('offline-list-catalog', async () => offlineDict.listCatalogStatus());
ipcMain.handle('offline-remove-pack', async (_e, packId: string) => {
  await offlineDict.removePack(packId);
  await syncOfflinePacks();
  return { success: true };
});
ipcMain.handle('offline-lookup', async (_e, headword: string, language?: string) => {
  return offlineDict.lookupOffline(headword, language);
});
ipcMain.handle('offline-import-json', async () => {
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  const result = await dialog.showOpenDialog(win || undefined, {
    title: t('main.offline.importPackTitle'),
    filters: [
      { name: t('main.offline.fileType.json'), extensions: ['json', 'jsonl', 'ndjson'] },
      { name: t('main.offline.fileType.all'), extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths[0]) return { success: false, cancelled: true };
  const imported = await offlineDict.importJsonFile(result.filePaths[0]);
  await syncOfflinePacks();
  return { success: true, ...imported };
});
ipcMain.handle('offline-import-cedict-file', async () => {
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  const result = await dialog.showOpenDialog(win || undefined, {
    title: t('main.offline.importCedictTitle'),
    filters: [
      { name: 'CEDICT', extensions: ['txt', 'u8'] },
      { name: t('main.offline.fileType.all'), extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths[0]) return { success: false, cancelled: true };
  const imported = await offlineDict.importCedictTextFile(result.filePaths[0]);
  await syncOfflinePacks();
  return { success: true, ...imported };
});
ipcMain.handle('offline-pack-details', async (_e, packId: string) => offlineDict.packDetails(String(packId || '')));
ipcMain.handle('offline-download-pack', async (e, packId: string) => {
  const id = String(packId || '');
  const sender = e.sender;
  const imported = await offlineDict.downloadCatalogPack(id, (p) => {
    if (!sender.isDestroyed()) sender.send('offline-pack-progress', { id, ...p });
  });
  await syncOfflinePacks();
  return { success: true, ...imported };
});
ipcMain.handle('offline-download-cedict', async () => {
  const imported = await offlineDict.downloadAndImportCedict();
  await syncOfflinePacks();
  return { success: true, ...imported };
});

ipcMain.handle('ocr-get-status', async () => {
  try {
    const available = await ocrEngine.isAvailable();
    return { ...getOcrStatus(), available };
  } catch (error) {
    return { ...getOcrStatus(), available: false, lastError: String(error) };
  }
});
/** Pack state plus whether the active OCR model is waiting on it (hover chip, Capture tab). */
function ocrPackView() {
  return { ...getOcrPackState(), needsPack: !!getOcrStatus().needsPack };
}
ipcMain.handle('ocr-pack-state', () => ocrPackView());
ipcMain.handle('ocr-pack-install', async () => {
  try {
    await installOcrPack();
    return { ok: true, ...ocrPackView() };
  } catch (error) {
    return { ok: false, ...ocrPackView(), error: error instanceof Error ? error.message : String(error) };
  }
});
onOcrPackChange((state) => {
  if (installerCommand) return;
  if (!state.installing) {
    // Drop the cached "models missing" result so hover and Scan pick the pack up.
    resetOcrEngine();
    if (state.installed) {
      void ocrEngine
        .isAvailable()
        .then((ok) => (ok && ocrEngine.warmUp ? ocrEngine.warmUp() : undefined))
        .catch((err) => log.warn('main', 'OCR warm-up after pack install failed', { err: String(err) }));
    }
  }
  const view = { ...state, needsPack: !!getOcrStatus().needsPack };
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('ocr-pack-changed', view);
  }
});
ipcMain.handle('ocr-ensure-deps', async () => {
  log.info('main', 'OCR ensureDeps requested');
  return ensureOcrDeps();
});
ipcMain.handle('ocr-set-profile', async (_e, profileId: string, customPath?: string | null) => {
  log.info('main', 'OCR set profile', { profileId, customPath: customPath || null });
  return setOcrProfile(profileId, customPath);
});
ipcMain.handle('ocr-pick-custom-folder', async () => {
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  const result = await dialog.showOpenDialog(win || undefined, {
    title: t('main.ocr.chooseFolderTitle'),
    properties: ['openDirectory'],
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { cancelled: true };
  }
  return { cancelled: false, path: result.filePaths[0] };
});

// Wikipedia service IPC handlers
ipcMain.handle('wikipedia-search', async (event, term: string, language: string = 'en', limit: number = 5) => {
  try {
    return await wikipediaService.search(term, language, limit);
  } catch (error) {
    log.error('main', 'Wikipedia search failed', { err: String(error) });
    throw error;
  }
});

ipcMain.handle('wikipedia-search-hits', async (_event, term: string, language: string = 'en', limit: number = 5) => {
  try {
    return await wikipediaService.searchHits(term, language, limit);
  } catch (error) {
    log.error('main', 'Wikipedia searchHits failed', { err: String(error) });
    throw error;
  }
});

ipcMain.handle('wikipedia-fetch-article-html', async (_event, title: string, language: string = 'en') => {
  try {
    const safeLang = /^[a-z]{2,12}(?:-[a-z0-9]{2,10})*$/i.test(String(language || '')) ? String(language).toLowerCase() : 'en';
    return await wikipediaService.fetchArticleHtml(title, safeLang);
  } catch (error) {
    log.error('main', 'Wikipedia article HTML failed', { err: String(error) });
    throw error;
  }
});

ipcMain.handle('dictionary-fetch-image-bytes', async (_event, url: string, timeoutMs = 15_000) => {
  const raw = String(url || '').trim();
  if (!/^https:\/\//i.test(raw)) return { ok: false as const };
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':')) {
      return { ok: false as const };
    }
    const res = await getHttp().requestBytes(raw, { timeoutMs: Math.min(30_000, Math.max(3_000, Number(timeoutMs) || 15_000)) });
    if (!res.ok || !res.bytes?.byteLength || res.bytes.byteLength > 5_000_000) return { ok: false as const };
    const contentType = (res.contentType || 'image/jpeg').split(';')[0].trim();
    if (!/^image\//i.test(contentType)) return { ok: false as const };
    return { ok: true as const, bytes: res.bytes, contentType };
  } catch {
    return { ok: false as const };
  }
});

ipcMain.handle('wikipedia-get-random', async (event, language: string = 'en') => {
  try {
    return await wikipediaService.getRandomArticle(language);
  } catch (error) {
    log.error('main', 'Wikipedia random failed', { err: String(error) });
    throw error;
  }
});

ipcMain.handle('wikipedia-get-categories', async (event, pageId: number, language: string = 'en') => {
  try {
    return await wikipediaService.getCategories(pageId, language);
  } catch (error) {
    log.error('main', 'Wikipedia categories failed', { err: String(error) });
    throw error;
  }
});

ipcMain.handle('wikipedia-get-related', async (event, pageId: number, language: string = 'en', limit: number = 5) => {
  try {
    return await wikipediaService.getRelatedArticles(pageId, language, limit);
  } catch (error) {
    log.error('main', 'Wikipedia related failed', { err: String(error) });
    throw error;
  }
});

ipcMain.handle('wikipedia-clear-cache', () => {
  wikipediaService.clearCache();
  return { success: true };
});

ipcMain.handle('wikipedia-get-cache-stats', () => {
  return wikipediaService.getCacheStats();
});

// Search service IPC handlers
ipcMain.handle('get-last-selection', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const target = win ? stripTargets.get(win) : undefined;
  if (target && target.text) {
    return {
      text: target.text,
      x: target.x,
      y: target.y,
      timestamp: target.timestamp || lastSelectionEvent?.timestamp || Date.now(),
      coordSpace: target.space,
    };
  }
  return lastSelectionEvent;
});

ipcMain.handle('search-get-suggestions', async (event, query: string) => {
  try {
    return await searchService.getSuggestions(query);
  } catch (error) {
    log.error('main', 'Search suggestions failed', { err: String(error) });
    throw error;
  }
});

ipcMain.handle('search-query', async (event, query: string, limit: number = 5) => {
  try {
    return await searchService.search(query, limit);
  } catch (error) {
    log.error('main', 'Search query failed', { err: String(error) });
    throw error;
  }
});

ipcMain.handle('search-get-related', async (event, query: string) => {
  try {
    return await searchService.getRelatedSearches(query);
  } catch (error) {
    log.error('main', 'Related searches failed', { err: String(error) });
    throw error;
  }
});

ipcMain.handle('search-get-trending', async () => {
  try {
    return await searchService.getTrendingSearches();
  } catch (error) {
    log.error('main', 'Trending searches failed', { err: String(error) });
    throw error;
  }
});

ipcMain.handle('search-get-stats', async (event, query: string) => {
  try {
    return await searchService.getSearchStats(query);
  } catch (error) {
    log.error('main', 'Search stats failed', { err: String(error) });
    throw error;
  }
});

ipcMain.handle('search-clear-cache', () => {
  searchService.clearCache();
  return { success: true };
});

ipcMain.handle('search-get-cache-stats', () => {
  return searchService.getCacheStats();
});

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.on('browser-window-created', (_event, win) => {
  if (!supportsWin11Material()) return;
  win.webContents.on('dom-ready', () => {
    void win.webContents.executeJavaScript(
      `document.documentElement.classList.add('win11-mica');document.documentElement.style.colorScheme='light'`,
    ).catch((): undefined => undefined);
  });
});

function installDarwinAppMenu(): void {
  if (process.platform !== 'darwin') return;
  // Electron labels its roles in English only, so each role item carries a label in the interface language.
  const name = { app: app.name };
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { label: t('main.appMenu.about', name), click: () => createSettingsWindow('about') },
        { type: 'separator' },
        {
          label: t('main.menu.settings'),
          accelerator: 'CommandOrControl+,',
          click: () => createSettingsWindow(),
        },
        { type: 'separator' },
        { role: 'services', label: t('main.appMenu.services') },
        { type: 'separator' },
        { role: 'hide', label: t('main.appMenu.hide', name) },
        { role: 'hideOthers', label: t('main.appMenu.hideOthers') },
        { role: 'unhide', label: t('main.appMenu.showAll') },
        { type: 'separator' },
        { role: 'quit', label: t('main.appMenu.quit', name) },
      ],
    },
    {
      label: t('main.appMenu.edit'),
      submenu: [
        { role: 'undo', label: t('main.appMenu.undo') },
        { role: 'redo', label: t('main.appMenu.redo') },
        { type: 'separator' },
        { role: 'cut', label: t('main.appMenu.cut') },
        { role: 'copy', label: t('main.appMenu.copy') },
        { role: 'paste', label: t('main.appMenu.paste') },
        { role: 'pasteAndMatchStyle', label: t('main.appMenu.pasteAndMatchStyle') },
        { role: 'delete', label: t('main.appMenu.delete') },
        { role: 'selectAll', label: t('main.appMenu.selectAll') },
        { type: 'separator' },
        {
          label: t('main.appMenu.speech'),
          submenu: [
            { role: 'startSpeaking', label: t('main.appMenu.startSpeaking') },
            { role: 'stopSpeaking', label: t('main.appMenu.stopSpeaking') },
          ],
        },
      ],
    },
    {
      role: 'window',
      label: t('main.appMenu.window'),
      submenu: [
        { role: 'minimize', label: t('main.appMenu.minimize') },
        { role: 'zoom', label: t('main.appMenu.zoom') },
        { type: 'separator' },
        { role: 'front', label: t('main.appMenu.front') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('ready', () => {
  if (installerAudioModel !== undefined) {
    void runInstallerAudioCommand(installerAudioModel).then((exitCode) => app.exit(exitCode), () => app.exit(1));
    return;
  }
  if (installerOcrPack) {
    void runInstallerOcrCommand().then((exitCode) => app.exit(exitCode), () => app.exit(1));
    return;
  }
  if (!gotSingleInstanceLock) return;
  void setUiLocale(uiLanguageState().locale).then(refreshLocalizedChrome);
  // Settings → API keys saved in an earlier session (safeStorage needs the app ready).
  for (const [field, value] of loadApiKeys()) dictionaryService.setApiCredential(field, value);
  for (const [name, on] of Object.entries(loadSourcePrefs())) dictionaryService.setSourceEnabled(name, on);
  if (process.platform === 'win32') {
    // Must match electron-builder appId for correct taskbar icon grouping.
    app.setAppUserModelId('com.phevere.app');
    nativeTheme.themeSource = 'light';
  }
  applyDockIcon();
  installDarwinAppMenu();
  log.info('main', 'App ready');
  installWikimediaUserAgentHeaders();
  installPronunciationAudioProtocol();
  monitorSettings = loadMonitorSettings();
  createMainWindow();
  void initTray();
  startUpdates();
  registerFixedAppShortcuts();
  startClipboardImageWatcher();
  syncGlobalMonitorShortcuts();
  applyMonitoringFromMode();
  applyHoverFromSettings();
  clipboardService.startMonitoring();
  accountService.initAccount({
    onState: (state) => broadcastToWindows('account-state', state),
    onNotebookChanged: () => broadcastToWindows('vocab-updated', { id: '', lemma: '' }),
  });
  let lastResumeSyncAt = 0;
  const syncOnForeground = () => {
    const now = Date.now();
    if (now - lastResumeSyncAt < 20_000) return;
    lastResumeSyncAt = now;
    void accountService.syncNow().catch((): void => undefined);
  };
  app.on('browser-window-focus', (_e, win) => {
    if (win && win === mainWindow) syncOnForeground();
  });
  try {
    powerMonitor.on('resume', () => {
      lastResumeSyncAt = 0;
      syncOnForeground();
    });
  } catch {
    /* optional */
  }
  void getLocalDb()
    .then(async () => {
      log.info('main', 'Local SQLite (vocab + offline dict) ready');
      startVocabEnricher();
      await syncOfflinePacks();
      warmSpeech();
    })
    .catch((err) => log.warn('main', 'Local DB init failed', { err: String(err) }));
  // Warm RapidOCR models in the background so Ctrl+Shift+O is responsive.
  void ocrEngine
    .isAvailable()
    .then((ok) => {
      if (ok && ocrEngine.warmUp) return ocrEngine.warmUp();
    })
    .catch((err) => log.warn('main', 'OCR warm-up skipped', { err: String(err) }));
  log.info('main', 'Initialization complete');
  if (process.argv.includes(LOOKUP_SELECTION_FLAG)) {
    setTimeout(() => void lookupSelectionFromCli(), 600);
  }
  void provisionInstallerAudio().catch((err) => log.warn('installer', 'audio provisioning failed', { err: String(err) }));
});

app.on('second-instance', (_event, argv) => {
  if (argv.includes(LOOKUP_SELECTION_FLAG)) {
    void lookupSelectionFromCli();
    return;
  }
  log.info('main', 'Second instance attempted — focusing existing window');
  showOrRestoreMainWindow();
  try {
    const existing = popupWindows.find((w) => w && !w.isDestroyed());
    if (existing) {
      existing.show();
      existing.focus();
    }
  } catch {
    /* ignore */
  }
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  log.debug('main', 'window-all-closed (tray resident; quitPhevere owns exit)');
});

app.on('activate', () => {
  if (installerCommand) return;
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow();
  } else {
    showOrRestoreMainWindow();
  }
});

const EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);
const IN_APP_PROTOCOLS = new Set(['https:', 'http:']);

function validateUrlProtocol(raw: unknown, allowed: ReadonlySet<string>): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return allowed.has(parsed.protocol) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

// Cleanup on app quit
ipcMain.on('open-external', (_event, url: string) => {
  const safe = validateUrlProtocol(url, EXTERNAL_PROTOCOLS);
  if (!safe) {
    log.warn('main', 'Blocked unsafe open-external URL');
    return;
  }
  try {
    log.debug('main', 'Open external', { host: new URL(safe).hostname });
  } catch {
    log.debug('main', 'Open external');
  }
  void shell.openExternal(safe);
});

// Open URL inside Electron instead of external browser (user-toggle can call this)
ipcMain.on('open-in-app', (_event, url: string) => {
  const safe = validateUrlProtocol(url, IN_APP_PROTOCOLS);
  if (!safe) {
    log.warn('main', 'Blocked unsafe open-in-app URL');
    return;
  }
  createWebWindow(safe);
});

// Open full dictionary window in-app for a given term
ipcMain.on('open-full-lookup', (_event, term: string, lang?: string) => {
  try {
    createDictionaryWindow(term, typeof lang === 'string' ? lang : undefined);
  } catch (e) {
    log.error('main', 'Open full lookup failed', { err: String(e) });
  }
});

// New popup functionality handlers
ipcMain.on('search-wikipedia', (_event, term: string, language?: string) => {
  const cleanTerm = String(term || '').trim();
  if (!cleanTerm) return;
  const lang = typeof language === 'string' && /^[a-z]{2,3}$/i.test(language.trim()) ? language.trim().toLowerCase() : 'en';
  const url = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(cleanTerm.replace(/ /g, '_'))}`;
  createWebWindow(url);
});

            ipcMain.on('search-web', (event, term: string) => {
              log.debug('main', 'Search web', { termLen: (term || '').length });
              const url = `https://www.google.com/search?q=${encodeURIComponent(term)}`;
              createWebWindow(url);
            });

            ipcMain.on('window-resize', (event, { width, height, x, y, mode, minWidth }) => {
              log.debug('main', 'Popup resize', { width, height, x, y });
              // Resize the sender window (selection strip OR history full-lookup) —
              // never assume popupWindows[0], which left history windows stuck
              // and could resize the wrong strip when both exist.
              const size = popupSize(width, height, { mode, minWidth });
              if (!size) return;
              const w = size.width;
              const h = size.height;
              const senderWin = BrowserWindow.fromWebContents(event.sender);
              const target = senderWin;
              if (!target || target.isDestroyed()) return;
              try { target.setMinimumSize(size.minWidth, size.minHeight); } catch { /* ignore */ }
              if (!size.strip) {
                if (inFlightPopup === target) inFlightPopup = null;
                try { target.setMaximumSize(1200, 900); } catch { /* ignore */ }
                try { target.setResizable(true); } catch { /* ignore */ }
              }
              if (Number.isFinite(x) && Number.isFinite(y)) {
                const placed = placePopupNearPoint(x, y, w, h, { space: 'dip' });
                setWindowBounds(target, { x: placed.x, y: placed.y, width: w, height: h });
                return;
              }
              // A full pop-up opened by a lookup stays beside its word as the entry sets its
              // height: one placed above the word keeps its lower edge clear of it.
              const anchor = panelAnchors.get(target);
              if (anchor && !size.strip && !panelMovedByHand(target, anchor)) {
                placePanelWindow(target, anchor, w, h, true);
                return;
              }
              target.setSize(w, h);
              // The pop-up grows to fit its content; keep it inside the screen.
              try {
                const b = target.getBounds();
                const wa = screen.getDisplayMatching(b).workArea;
                const bottom = wa.y + wa.height;
                if (b.y + b.height > bottom) {
                  target.setPosition(b.x, Math.max(wa.y, bottom - b.height));
                }
              } catch {
                /* ignore */
              }
            });

            ipcMain.on('open-clipboard', () => {
              log.debug('main', 'Open clipboard window');
              // Create a clipboard history window
              const clipboardWindow = new BrowserWindow(withWin11Chrome({
                width: 500,
                height: 600,
                frame: false,
                resizable: true,
                alwaysOnTop: true,
                webPreferences: {
                  preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
                  additionalArguments: uiLanguageArguments(),
                  nodeIntegration: false,
                  contextIsolation: true,
                },
              }, 'none'));

              clipboardWindow.loadURL(MAIN_WINDOW_WEBPACK_ENTRY + '#clipboard');
              raiseFloatingWindowOnInteract(clipboardWindow);
              markDurableWindowChrome(clipboardWindow);
              wireLiveResizeLite(clipboardWindow);

              clipboardWindow.on('closed', () => {
                log.debug('main', 'Clipboard window closed');
              });
            });

            ipcMain.on('show-settings', () => {
              log.debug('main', 'Open settings');
              createSettingsWindow();
            });

            ipcMain.on('create-new-popup', (event, text: string) => {
              log.debug('main', 'Create new popup', { textLen: text.length });
              // Get current mouse position for new popup
              const mousePosition = screen.getCursorScreenPoint();
              // Set last selection so popup can render the word immediately
              setLastSelectionEvent(selectionToContext(text, mousePosition.x, mousePosition.y, 'manual'));
              // Also broadcast to recent selections UI
              try { mainWindow?.webContents.send('selection-changed', text); } catch {}
              createPopupWindow(mousePosition.x, mousePosition.y);
            });

// Window control handlers
ipcMain.on('window-minimize', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) {
    win.minimize();
  }
});

ipcMain.on('window-maximize', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) {
    if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  }
});

ipcMain.handle('window-hide-to-tray', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) {
    return { ok: false as const };
  }
  if (mainWindow && win.id !== mainWindow.id) {
    win.close();
    return { ok: true as const };
  }
  hideMainToTray(win);
  return { ok: true as const };
});

app.on('before-quit', (event) => {
  if (!appIsQuitting) {
    if (app.isPackaged) {
      // Tray / Cmd+Q: await UIA/OCR stop so helpers do not linger.
      event.preventDefault();
      void quitPhevere();
      return;
    }
    // `npm start`: Ctrl+C is delivered to Electron, Forge, and webpack-dev-server.
    // preventDefault() kept this process alive, so the terminal needed a second
    // interrupt after Forge had already handled the first.
    void quitPhevere();
    return;
  }
  accountService.disposeAccount();
  try {
    void persistLocalDb();
  } catch {
    /* ignore */
  }
});

app.on('will-quit', () => {
  log.info('main', 'Will quit');
  // quitPhevere already tore these down; keep as safety net for other quit paths.
  try {
    hoverLookup?.stop();
  } catch {
    /* ignore */
  }
  try {
    closeWorkProgress();
  } catch {
    /* ignore */
  }
  try {
    stopClipboardImageWatcher();
    clipboardService.stopMonitoring();
  } catch {
    /* ignore */
  }
  try {
    ocrEngine.dispose?.();
  } catch {
    /* ignore */
  }
  try {
    globalShortcut.unregisterAll();
  } catch {
    /* ignore */
  }
  if (tray && !tray.isDestroyed()) {
    try {
      tray.destroy();
    } catch {
      /* ignore */
    }
    tray = null;
  }
});

app.on('quit', () => {
  log.info('main', 'Quit');
});

const WIKIMEDIA_URL_FILTER = {
  urls: [
    'https://*.wikipedia.org/*',
    'https://*.wikimedia.org/*',
    'https://*.wiktionary.org/*',
    'https://*.wikidata.org/*',
  ],
};

function installWikimediaUserAgentHeaders(): void {
  const apply = (ses: Electron.Session) => {
    try {
      ses.webRequest.onBeforeSendHeaders(WIKIMEDIA_URL_FILTER, (details, callback) => {
        const headers = { ...details.requestHeaders };
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === 'user-agent' || k.toLowerCase() === 'api-user-agent') delete headers[k];
        }
        headers['User-Agent'] = WIKIMEDIA_USER_AGENT;
        headers['Api-User-Agent'] = WIKIMEDIA_USER_AGENT;
        callback({ requestHeaders: headers });
      });
    } catch (err) {
      log.warn('main', 'Could not install Wikimedia UA filter', { err: String(err) });
    }
  };
  apply(session.defaultSession);
  apply(session.fromPartition('persist:wikipedia'));
}

// Function to open a URL in a new window
const openWebWindows: { [url: string]: BrowserWindow | null } = {};

function createWebWindow(url: string): void {
  const safeUrl = validateUrlProtocol(url, IN_APP_PROTOCOLS);
  if (!safeUrl) {
    log.warn('main', 'Blocked unsafe web window URL');
    return;
  }
  url = safeUrl;
  // Do not de-duplicate by URL; users may search/open different targets rapidly
  // Use a per-URL map only to focus existing if identical URL is requested twice in a row
  if (openWebWindows[url] && !openWebWindows[url].isDestroyed()) {
    if (openWebWindows[url].isMinimized()) openWebWindows[url].restore();
    openWebWindows[url].show();
    openWebWindows[url].focus();
    return;
  }

  let webWindow: BrowserWindow | null = new BrowserWindow({
    width: 1024,
    height: 768,
    show: false,
    webPreferences: {
      // Hover lookup only (web-window-preload.ts); the page gets no API.
      preload: WEB_WINDOW_PRELOAD_WEBPACK_ENTRY,
      partition: /wikipedia\.org|wikimedia\.org|wiktionary\.org/i.test(url) ? 'persist:wikipedia' : undefined,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  webWindow.loadURL(url);

  openWebWindows[url] = webWindow;

  let shown = false;
  const reveal = () => {
    if (shown || !webWindow || webWindow.isDestroyed()) return;
    shown = true;
    webWindow.show();
  };
  webWindow.once('ready-to-show', reveal);
  webWindow.webContents.on('did-fail-load', (_ev, code, desc, validatedURL, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    log.warn('main', 'Web window load failed', { code, desc, url: validatedURL });
    reveal();
  });
  setTimeout(reveal, 2500).unref?.();

  webWindow.on('focus', () => {
    if (webWindow && !webWindow.isDestroyed()) webWindow.moveTop();
  });

  webWindow.on('closed', () => {
    openWebWindows[url] = null;
    // Remove from external windows tracking
    externalWindows = externalWindows.filter(win => win !== webWindow);
    webWindow = null;
  });

  // Track external window for selection monitoring
  externalWindows.push(webWindow);

  // Allow multiple subsequent popups of different URLs without blocking by the map
  setTimeout(() => {
    openWebWindows[url] = null;
  }, 1000);
}


// Create a dedicated dictionary window that uses the same floating popup chrome
/** `lang`: open the word in that language (a saved Danish "give"), not the one its letters suggest. */
function createDictionaryWindow(term: string, lang?: string): void {
  const popupWidth = 560;
  const popupHeight = 500;
  const mb = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : undefined;
  const placed = placePopupNearPoint(
    (mb?.x ?? 80) + Math.round((mb?.width ?? 800) * 0.55),
    (mb?.y ?? 80) + Math.round((mb?.height ?? 600) * 0.35),
    popupWidth,
    popupHeight,
    { space: 'dip' },
  );

  // A word opened from a list is a search, not a selection: hover keeps working in its window.
  setLastSelectionEvent({ ...selectionToContext(term, 0, 0, 'manual'), origin: 'search' });

  const dictWindow = new BrowserWindow(withWin11Chrome({
    width: popupWidth,
    height: popupHeight,
    x: placed.x,
    y: placed.y,
    show: false,
    frame: false,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: true,
    movable: true,
    minWidth: 160,
    minHeight: 32,
    maxWidth: 1200,
    maxHeight: 900,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
      additionalArguments: uiLanguageArguments(),
      sandbox: false,
      backgroundThrottling: false,
      webviewTag: true,
    },
  }, 'solid'));

  interceptPopupHistoryKeys(dictWindow);
  trackPopupFocus(dictWindow);

  dictWindow.on('blur', () => {
    setTimeout(() => {
      try {
        if (dictWindow.isDestroyed()) return;
        const focused = BrowserWindow.getFocusedWindow();
        if (pinnedPopups.has(dictWindow)) {
          if (!focused || !popupWindows.includes(focused)) {
            const unpinned = frontPopup();
            if (unpinned) closePopupForOutsideClick(unpinned);
          }
          return;
        }
        if (focused === dictWindow) return;
        if (focusWentToNewerPopup(dictWindow, focused)) return;
        closePopupForOutsideClick(dictWindow);
      } catch (e) {
        log.warn('main', 'History lookup blur check failed', { err: String(e) });
      }
    }, 150);
  });

  const expandedUrl = withPopupDevFlag(POPUP_WINDOW_WEBPACK_ENTRY) + '#popup';
  dictWindow.loadURL(expandedUrl).catch((error) => {
    log.error('main', 'History lookup loadURL failed', { err: String(error) });
  });
  dictWindow.webContents.on('did-finish-load', () => {
    pinnedPopups.delete(dictWindow);
    try {
      if (!dictWindow.isDestroyed() && term) {
        dictWindow.webContents.send('popup-text', term, Date.now(), lang);
      }
    } catch (e) {
      log.warn('main', 'History lookup send popup-text failed', { err: String(e) });
    }
  });

  dictWindow.once('ready-to-show', () => {
    if (!dictWindow.isDestroyed()) {
      dictWindow.show();
      try { dictWindow.focus(); } catch { /* ignore */ }
    }
  });

  dictWindow.on('closed', () => {
    pinnedPopups.delete(dictWindow);
    popupWindows = popupWindows.filter((win) => win !== dictWindow);
  });
  popupWindows.push(dictWindow);
}
