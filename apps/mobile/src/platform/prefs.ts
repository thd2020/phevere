import { asUiLanguagePref, dictionaryService, type TranslationProvider, type UiLanguagePref } from '@phevere/core';

const KEY = 'phevere.mobile.prefs';

export interface MobilePrefs {
  /** Interface language: `system` follows the phone's languages. */
  uiLanguage: UiLanguagePref;
  sources: Record<string, boolean>;
  translationProvider: TranslationProvider;
  sourceLang: string;
  targetLang: string;
  /** Most recent translation languages first (language sheet "Recent"). */
  recentLangs: string[];
  wikiLang: string;
  googleKey: string;
  deeplKey: string;
  youdaoKey: string;
  youdaoSecret: string;
  oxfordId: string;
  oxfordKey: string;
  wordsKey: string;
  collinsKey: string;
  collinsHost: string;
  audioEnabled: boolean;
  audioSpeed: number;
  /**
   * Slider position 0–1. Playback gain is twice this, so the default 0.5 is the player's
   * full level and the upper half boosts quiet clips.
   */
  audioVolume: number;
  /** 2 once audioVolume uses the doubled-gain scale above. */
  volumeScale?: number;
  floatingStrip: boolean;
  /** Remember which app, site or sentence a saved word came from. */
  rememberSources: boolean;
  /** Pictures beside the senses they illustrate in the Lexicon. */
  senseImages: boolean;
  notifyIncoming: boolean;
  notifySaved: boolean;
  notifyOcr: boolean;
  /** Android: an update was found (Ask first) or downloaded (Automatically). */
  notifyUpdates: boolean;
}

export const defaultPrefs = (): MobilePrefs => ({
  uiLanguage: 'system',
  sources: {},
  translationProvider: 'auto',
  sourceLang: 'auto',
  targetLang: 'zh',
  recentLangs: [],
  wikiLang: 'en',
  googleKey: '',
  deeplKey: '',
  youdaoKey: '',
  youdaoSecret: '',
  oxfordId: '',
  oxfordKey: '',
  wordsKey: '',
  collinsKey: '',
  collinsHost: '',
  audioEnabled: true,
  audioSpeed: 1,
  audioVolume: 0.5,
  volumeScale: 2,
  floatingStrip: true,
  rememberSources: true,
  senseImages: true,
  notifyIncoming: true,
  notifySaved: true,
  notifyOcr: true,
  notifyUpdates: true,
});

export function loadPrefs(): MobilePrefs {
  const base = defaultPrefs();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<MobilePrefs> & {
      notifyClipboardImage?: boolean;
      notifyClipboardEmpty?: boolean;
      notifyHoverToggle?: boolean;
    };
    const merged: MobilePrefs = { ...base, ...parsed, sources: { ...base.sources, ...(parsed.sources || {}) } };
    if (parsed.notifyIncoming === undefined && parsed.notifyClipboardImage !== undefined) {
      merged.notifyIncoming = parsed.notifyClipboardImage;
    }
    if (parsed.notifySaved === undefined && parsed.notifyClipboardEmpty !== undefined) {
      merged.notifySaved = parsed.notifyClipboardEmpty;
    }
    if (parsed.notifyOcr === undefined && parsed.notifyHoverToggle !== undefined) {
      merged.notifyOcr = parsed.notifyHoverToggle;
    }
    merged.uiLanguage = asUiLanguagePref(parsed.uiLanguage);
    if (parsed.volumeScale !== 2) {
      // Old slider value was the gain itself; keep the same loudness on the new scale.
      const old = Number(parsed.audioVolume);
      merged.audioVolume = Number.isFinite(old) ? Math.max(0, Math.min(1, old / 2)) : 0.5;
      merged.volumeScale = 2;
    }
    return merged;
  } catch {
    return base;
  }
}

export function savePrefs(prefs: MobilePrefs): void {
  localStorage.setItem(KEY, JSON.stringify(prefs));
}

export function applyPrefsToCore(prefs: MobilePrefs): void {
  if (prefs.googleKey) dictionaryService.setApiKey(prefs.googleKey);
  if (prefs.deeplKey) dictionaryService.setDeepLApiKey(prefs.deeplKey);
  if (prefs.youdaoKey || prefs.youdaoSecret) {
    dictionaryService.setYoudaoCredentials(prefs.youdaoKey, prefs.youdaoSecret);
  }
  if (prefs.oxfordId || prefs.oxfordKey) {
    dictionaryService.setOxfordCredentials(prefs.oxfordId, prefs.oxfordKey);
  }
  if (prefs.wordsKey) dictionaryService.setWordsApiCredentials(prefs.wordsKey);
  if (prefs.collinsKey) {
    dictionaryService.setCollinsApiCredentials(prefs.collinsKey, prefs.collinsHost);
  }
  for (const [name, enabled] of Object.entries(prefs.sources)) {
    dictionaryService.setSourceEnabled(name, enabled);
  }
}
