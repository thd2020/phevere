/**
 * Runs the offline test scripts one after another and stops at the first failure.
 * Run: npm test  (or node scripts/run-tests.js notebook-views review to pick some)
 */
const { spawnSync } = require('child_process');
const path = require('path');

const ALL = [
  'notebook-views', 'desktop-map-bundle', 'morphology', 'review', 'vocab-sync', 'wordbooks', 'vocab-lang', 'vocab-lemma', 'notebook-csv',
  'sense-images', 'picture-loading', 'sense-frequency', 'pronunciation', 'inflections', 'lang-detect', 'multilingual-sources', 'sense-notes',
  'etymology-sources', 'source-cache', 'etymology-cache', 'etymology-availability', 'etymology-headword', 'etymology-popup',
  'ocr-text', 'ocr-layout', 'ocr-translate', 'ocr-typography', 'ocr-result-window', 'multi-monitor-capture', 'scan-translate-requests', 'ocr-pack', 'speech-stream', 'hover-selection', 'hover-strip','native-selection-repeat',
  'popup-opening', 'popup-retrigger', 'popup-sizing', 'popup-sense-pictures', 'popup-ipa-and-translation', 'clipboard-and-shortcuts', 'mobile-regressions', 'desktop-diagnostics', 'node-http-fallback', 'installer-audio-cli',
  'sense-text', 'definition-merge', 'word-sources', 'notebook-pages', 'book-file', 'plural-forms', 'morpheme', 'word-suggest', 'learn-session', 'learn-adapt', 'word-forms', 'lookup-entry', 'slow-network', 'translation-case', 'settings-about', 'i18n-strings', 'i18n-catalog',
  'installer-audio', 'native-lifecycle', 'android-candidate-workflow', 'updater', 'mobile-update',
];

const names = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
for (const name of names) {
  const res = spawnSync(process.execPath, [path.join(__dirname, `test-${name}.js`)], { stdio: 'inherit' });
  if (res.status !== 0) {
    console.error(`\ntest-${name} failed`);
    process.exit(res.status || 1);
  }
}
console.log(`\n${names.length} test scripts passed`);
