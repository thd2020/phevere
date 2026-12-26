/* Run: node scripts/test-popup-ipa-and-translation.js. Exercises real src/popup-new.html in Electron. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'phevere-popup-ipa-tx-'));
  env.PHEVERE_POPUP_IPA_TX_DIR = fixture;
  const child = require('node:child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], {
    env,
    stdio: 'inherit',
  });
  fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  process.exit(child.status ?? 1);
}

const { app, BrowserWindow, ipcMain } = require('electron');
const fixture = process.env.PHEVERE_POPUP_IPA_TX_DIR;
assert.ok(fixture, 'Run through Node so cleanup follows Electron exit');
app.setPath('userData', fixture);
require('./electron-test-env')(app);
app.on('window-all-closed', () => {});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const preload = path.join(fixture, 'preload.cjs');
  fs.writeFileSync(
    preload,
    `const { contextBridge, ipcRenderer } = require('electron');
    let updateCb = null;
    contextBridge.exposeInMainWorld('electronAPI', {
      resizeWindow: () => {},
      getLastSelection: async () => ({ text: '', timestamp: 0 }),
      getMonitorState: async () => ({ mode: 'on' }),
      onPopupText: (cb) => ipcRenderer.on('fixture-selection', (_, text, ts) => cb(text, ts)),
      getAudioPrefs: async () => ({ enabled: true, rate: 1, volume: 1, accent: 'auto', voice: 'full' }),
      synthesizeSpeech: async (req) => {
        ipcRenderer.send('fixture-synth', req);
        // Minimal valid 44-byte silent WAV dataUrl so renderer Audio playback succeeds.
        const buf = Buffer.alloc(44);
        buf.write('RIFF', 0); buf.writeUInt32LE(36, 4); buf.write('WAVE', 8);
        buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
        buf.writeUInt16LE(1, 22); buf.writeUInt32LE(8000, 24); buf.writeUInt32LE(8000, 28);
        buf.writeUInt16LE(1, 32); buf.writeUInt16LE(8, 34); buf.write('data', 36); buf.writeUInt32LE(0, 40);
        return { ok: true, dataUrl: 'data:audio/wav;base64,' + buf.toString('base64') };
      },
      speakIpa: async (req) => {
        ipcRenderer.send('fixture-speak-ipa', req);
        return { ok: true };
      },
      fetchPronunciationAudio: async (url) => {
        ipcRenderer.send('fixture-fetch-clip', url);
        const buf = Buffer.alloc(44);
        buf.write('RIFF', 0); buf.writeUInt32LE(36, 4); buf.write('WAVE', 8);
        buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
        buf.writeUInt16LE(1, 22); buf.writeUInt32LE(8000, 24); buf.writeUInt32LE(8000, 28);
        buf.writeUInt16LE(1, 32); buf.writeUInt16LE(8, 34); buf.write('data', 36); buf.writeUInt32LE(0, 40);
        return { ok: true, dataUrl: 'data:audio/wav;base64,' + buf.toString('base64') };
      },
    });
    contextBridge.exposeInMainWorld('dictionaryAPI', {
      onLookupUpdate: (cb) => { updateCb = cb; ipcRenderer.on('fixture-update', (_, payload) => updateCb && updateCb(payload)); },
      lookup: async (word, targetLang, opts) => {
        ipcRenderer.send('fixture-lookup', { word, targetLang, opts });
        if (word === 'bipartisan') {
          return {
            word: 'bipartisan',
            detectedLanguage: 'en',
            language: 'zh',
            pronunciation: 'UK /ˌbaɪˈpɑː(ɹ).tɪ.zæn/ · US /baɪˈpɑɹ.tə.sən/',
            pronunciations: [
              { ipa: 'ˌbaɪˈpɑː(ɹ).tɪ.zæn', accent: 'uk', source: 'Wiktionary' },
              { ipa: 'baɪˈpɑɹ.tə.sən', accent: 'us', source: 'Wiktionary' },
              { ipa: '-zən', accent: 'us', source: 'Wiktionary' },
            ],
            definitions: [{ partOfSpeech: 'adjective', meaning: 'Relating to, or supported by two groups.', source: 'Wiktionary' }],
            translations: [{ text: '两党合作的', language: 'zh', source: 'Google' }],
            examples: [],
            sources: ['Wiktionary'],
          };
        }
        if (word === 'friar') {
          return {
            word: 'friar',
            detectedLanguage: 'en',
            language: 'zh',
            pronunciation: 'UK /ˈfɹaɪə/ · US /ˈfɹaɪɚ/',
            pronunciations: [
              { ipa: 'ˈfɹaɪə', accent: 'uk', source: 'Wiktionary', audioUrl: 'https://example.test/uk-friar.wav' },
              { ipa: 'ˈfɹaɪɚ', accent: 'us', source: 'Wiktionary', audioUrl: 'https://example.test/us-friar.wav' },
            ],
            definitions: [{ partOfSpeech: 'noun', meaning: 'A member of a mendicant Christian order.', source: 'Wiktionary' }],
            translations: [{ text: '修士', language: 'zh', source: 'Google' }],
            examples: [],
            sources: ['Wiktionary'],
          };
        }
        if (word === 'ミルコビッチ') {
          if (targetLang === 'auto') {
            await new Promise((r) => setTimeout(r, 220));
            return {
              word: 'ミルコビッチ',
              detectedLanguage: 'ja',
              language: 'en',
              definitions: [],
              translations: [{ text: 'Milkovich', language: 'en', source: 'Google' }],
              examples: [],
              sources: ['Google'],
              metadata: { targetLanguage: 'en' },
            };
          }
          await new Promise((r) => setTimeout(r, 40));
          return {
            word: 'ミルコビッチ',
            detectedLanguage: 'ja',
            language: 'zh',
            definitions: [],
            translations: [{ text: '米尔科维奇', language: 'zh', source: 'Google' }],
            examples: [],
            sources: ['Google'],
            metadata: { targetLanguage: 'zh' },
          };
        }
        return { word, definitions: [], translations: [], examples: [], sources: [] };
      },
      getSupportedLanguages: async () => [],
    });`,
  );

  const synthCalls = [];
  const clipCalls = [];
  const lookupCalls = [];
  ipcMain.on('fixture-synth', (_e, req) => synthCalls.push(req));
  ipcMain.on('fixture-fetch-clip', (_e, url) => clipCalls.push(url));
  ipcMain.on('fixture-lookup', (_e, req) => lookupCalls.push(req));

  const win = new BrowserWindow({
    width: 520,
    height: 640,
    show: false,
    frame: false,
    webPreferences: { preload, contextIsolation: true, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (_e, level, msg, line) => {
    if (level >= 3) console.error(`[popup:${line}]`, msg);
  });
  await win.loadFile(path.join(root, 'src/popup-new.html'), { query: { lookup: 'panel' } });
  win.setPosition(-2000, 100);
  win.showInactive();
  await sleep(250);

  const js = (code) => win.webContents.executeJavaScript(code);

  // 1) IPA badges on "friar" must synthesize correspondent IPA via TTS, never hijack with human recording.
  win.webContents.send('fixture-selection', 'friar', 1);
  await sleep(300);
  // Pre-recorded audio prefetch may run when loading the entry; clear calls before clicking badges.
  clipCalls.length = 0;
  const chipCount = await js(`document.querySelectorAll('.ipa-speak').length`);
  assert.equal(chipCount, 2, 'friar renders both UK and US IPA chips');

  await js(`document.querySelectorAll('.ipa-speak')[0].click()`);
  await sleep(150);
  await js(`document.querySelectorAll('.ipa-speak')[1].click()`);
  await sleep(150);

  assert.equal(clipCalls.length, 0, 'clicking IPA badges must NOT fetch/play human recordings');
  assert.equal(synthCalls.length, 2, 'clicking UK and US IPA badges calls synthesizeSpeech twice');
  assert.equal(synthCalls[0].ipa, 'ˈfɹaɪə');
  assert.equal(synthCalls[0].accent, 'uk');
  assert.equal(synthCalls[1].ipa, 'ˈfɹaɪɚ');
  assert.equal(synthCalls[1].accent, 'us');

  // Top-bar speaker button still plays human audio clips.
  await js(`document.getElementById('audioIcon').click()`);
  await sleep(150);
  assert.ok(clipCalls.length >= 1, 'top-bar speaker plays human recording');

  // 1b) Dynamic inline variant switcher on "bipartisan": cached partial US /-zən/ heals and
  //     merges with US /baɪˈpɑɹ.tə.sən/ into one interactive pill; clicking "zən" updates the chip
  //     and synthesizes the full expanded /baɪˈpɑɹ.tə.zən/.
  const esbuild = require('esbuild');
  const pronCode = esbuild.buildSync({
    entryPoints: [path.join(root, 'packages/core/src/pronunciation.ts')],
    bundle: true,
    format: 'iife',
    globalName: '__pvPron',
    write: false,
  }).outputFiles[0].text;
  await js(`${pronCode}
;window.phevereLexicon = Object.assign({
  inflectionsHtml: () => '',
  wordFamilyHtml: () => '',
  phrasesHtml: () => '',
}, window.phevereLexicon || {}, { groupPronunciationChips: __pvPron.groupPronunciationChips }); undefined;`);
  synthCalls.length = 0;
  await js(`lookupText('bipartisan', { force: true }); undefined;`);
  await sleep(300);
  const biState = await js(`({
    chips: document.querySelectorAll('.ipa-chip').length,
    varLabels: [...document.querySelectorAll('.ipa-var')].map(b => b.textContent),
    varIpas: [...document.querySelectorAll('.ipa-var')].map(b => b.getAttribute('data-ipa')),
    activeBefore: document.querySelector('.ipa-var.is-active')?.textContent,
    speakIpaBefore: document.querySelector('.ipa-chip--variants .ipa-speak')?.getAttribute('data-ipa'),
  })`);
  assert.equal(biState.chips, 2, 'bipartisan renders 2 chips (UK + merged US), never a 3rd raw /-zən/ chip');
  assert.deepEqual(biState.varLabels, ['sən', 'zən']);
  assert.deepEqual(biState.varIpas, ['baɪˈpɑɹ.tə.sən', 'baɪˈpɑɹ.tə.zən']);
  assert.equal(biState.activeBefore, 'sən');
  assert.equal(biState.speakIpaBefore, 'baɪˈpɑɹ.tə.sən');

  await js(`document.querySelectorAll('.ipa-var')[1].click()`);
  await sleep(150);
  const biAfter = await js(`({
    activeAfter: document.querySelector('.ipa-var.is-active')?.textContent,
    speakIpaAfter: document.querySelector('.ipa-chip--variants .ipa-speak')?.getAttribute('data-ipa'),
  })`);
  assert.equal(biAfter.activeAfter, 'zən');
  assert.equal(biAfter.speakIpaAfter, 'baɪˈpɑɹ.tə.zən');
  assert.equal(synthCalls.length, 1, 'clicking variant segment speaks the full variant IPA');
  assert.equal(synthCalls[0].ipa, 'baɪˈpɑɹ.tə.zən');
  assert.equal(synthCalls[0].accent, 'us');

  // 2) Switching to Translation tab with To: 中文 (zh) while a Lexicon preload (auto -> en) is in flight
  //    must request zh and render 米尔科维奇 — never ENGLISH: Milkovich.
  await win.loadFile(path.join(root, 'src/popup-new.html'), { query: { lookup: 'strip' } });
  await sleep(200);
  lookupCalls.length = 0;
  await js(`(() => {
    const sel = document.getElementById('targetLanguage');
    if (sel) sel.value = 'zh';
  })()`);
  win.webContents.send('fixture-selection', 'ミルコビッチ', 2);
  await sleep(60); // while Lexicon preload (220ms, targetLang='auto') is still in flight
  await js(`document.querySelector('.tab-icon[data-tab="translation"]').click()`);
  await sleep(320); // wait past both zh (40ms) and stale auto (220ms) responses

  // Also inject a late wrong-target onLookupUpdate (ja -> en) to verify it is ignored.
  win.webContents.send('fixture-update', {
    word: 'ミルコビッチ',
    detectedLanguage: 'ja',
    language: 'en',
    definitions: [],
    translations: [{ text: 'Milkovich', language: 'en', source: 'Google' }],
    examples: [],
    sources: ['Google'],
    metadata: { targetLanguage: 'en' },
  });
  await sleep(80);

  const txDom = await js(`({
    targetValue: document.getElementById('targetLanguage')?.value,
    text: document.querySelector('.results-section')?.textContent || document.body.innerText || '',
  })`);
  assert.equal(txDom.targetValue, 'zh');
  assert.ok(lookupCalls.some((c) => c.word === 'ミルコビッチ' && c.targetLang === 'zh'), 'requested explicit zh translation');
  assert.match(txDom.text, /米尔科维奇/, 'Translation tab renders Chinese translation');
  assert.doesNotMatch(txDom.text, /Milkovich/, 'stale ja->en preload must never show under To: Chinese');

  // 3) Switching to Translation tab AFTER a Lexicon preload (auto -> en) already finished.
  lookupCalls.length = 0;
  await js(`activateTab('lexicon')`);
  win.webContents.send('fixture-selection', 'ミルコビッチ', 3);
  await sleep(320); // wait for auto -> en preload to finish completely
  await js(`document.querySelector('.tab-icon[data-tab="translation"]').click()`);
  await sleep(150);
  const txAfter = await js(`document.querySelector('.results-section')?.textContent || document.body.innerText || ''`);
  assert.match(txAfter, /米尔科维奇/, 'Translation tab re-fetches zh when prior result was in en');
  assert.doesNotMatch(txAfter, /Milkovich/);

  // 4) Clicking the Chinese translation speaker fetches native Google TTS through main-process
  //    fetchPronunciationAudio (avoiding localhost Referer 404 and weird Kokoro v1.0 Chinese).
  clipCalls.length = 0;
  synthCalls.length = 0;
  await js(`document.querySelectorAll('.tx-play')[1]?.click()`);
  await sleep(250);
  assert.ok(
    clipCalls.some((u) => u.includes('translate.google.com/translate_tts') && u.includes('tl=zh-CN')),
    `expected Chinese translation speaker to use main-process Google TTS, got clips=${JSON.stringify(clipCalls)} synth=${JSON.stringify(synthCalls)}`,
  );
  assert.equal(synthCalls.length, 0, 'online Chinese translation should not fall into Kokoro v1.0 Chinese');

  win.close();
  console.log('Popup IPA & Translation passed: UK/US IPA badges synthesize correspondent IPA (top-bar plays human), Translation tab with To: zh never displays stale ja->en preload.');
  app.exit(0);
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
