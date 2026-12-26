/**
 * IPA for English words that CMUdict and Wiktionary do not transcribe ("holon", "operon"):
 * Datamuse's `md=r` pronunciation (ARPAbet) becomes the US IPA, and the notebook reading
 * line shows it. Responses recorded from the live services on 2026-11-03 are in
 * scripts/fixtures/pronunciation; everything else answers 404.
 * Run: node scripts/test-pronunciation.js
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const CORE = path.join(__dirname, '..', 'packages', 'core', 'src');
const FIX = path.join(__dirname, 'fixtures', 'pronunciation');

require.extensions['.ts'] = function compileTs(module, filename) {
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  module._compile(out, filename);
};
const core = (name) => require(path.join(CORE, name));
const fixture = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');

const { arpabetToIpa, isCmuWord } = core('cmu-ipa.ts');
const { accentsFromHint, extractIpaFromWikitext, formatPronunciationLine } = core('pronunciation.ts');

// The chips read like a learner's dictionary: British, then American, one each, the
// transcription most sources agree on leading, and one variant at most. The 'moratorium' list is
// what Free Dictionary, Wiktionary and Kaikki sent on 2026-11-07.
{
  const { tidyPronunciations, inferAccent, ipaKey } = core('pronunciation.ts');
  const shown = (list, lang = 'en') => tidyPronunciations(list, lang).map((p) => `${p.accent} ${p.ipa}`);
  assert.deepStrictEqual(shown([
    { ipa: 'ˌmɔ.ɹəˈtɔ.ɹi.əm', accent: 'us' },
    { ipa: 'ˌmɒ.ɹəˈtɔː.ɹi.əm', accent: 'uk' },
    { ipa: 'ˌmɔː.ɹəˈtɔː.ɹi.əm', accent: 'uk' },
    { ipa: 'ˌmɒ.ɹəˈtɔː.ɹɪəm', accent: 'other' },
    { ipa: 'ˌmɔː.ɹəˈtɔː.ɹɪəm', accent: 'other' },
  ]), ['uk ˌmɒ.ɹəˈtɔː.ɹi.əm', 'us ˌmɔ.ɹəˈtɔ.ɹi.əm'], 'the British /mɔː-/ only adds length marks to the American line');
  // A rare variant listed first loses to the one two sources give.
  assert.deepStrictEqual(shown([
    { ipa: 'ˈiː.ðə', accent: 'uk' },
    { ipa: 'ˈaɪ.ðə', accent: 'uk' },
    { ipa: 'ˈaɪðə', accent: 'uk' },
  ]), ['uk ˈaɪ.ðə', 'uk ˈiː.ðə']);
  // Unlabelled transcriptions are filed by their sounds; one that only repeats a shown one goes.
  assert.strictEqual(inferAccent('ˈhɒlən'), 'uk');
  assert.strictEqual(inferAccent('ˈkɑɹd'), 'us');
  assert.strictEqual(inferAccent('ˈhɑlɚ'), 'us');
  assert.strictEqual(inferAccent('ˈwɪmzi'), null);
  assert.strictEqual(ipaKey('ˌmɒ.ɹəˈtɔː.ɹɪəm'), ipaKey('mɒrəˈtɔːriəm'));
  assert.deepStrictEqual(shown([{ ipa: 'ˈwɪm.zi', accent: 'us' }, { ipa: 'ˈwɪmzi', accent: 'other' }]), ['us ˈwɪm.zi']);
  // Another language keeps its own transcriptions, with no accent read into a Spanish r.
  assert.deepStrictEqual(shown([{ ipa: 'aˈmor', accent: 'other' }, { ipa: 'aˈmoɾ', accent: 'other' }], 'es'), ['other aˈmor', 'other aˈmoɾ']);

  // Accents stay grouped together (UK | UK | US, never UK | US | UK).
  assert.deepStrictEqual(
    shown([
      { ipa: 'ˈtɪŋk.tʃə', accent: 'uk' },
      { ipa: 'ˈtɪŋk.tʃɚ', accent: 'us' },
      { ipa: 'ˈtɪŋk.tjə', accent: 'uk' },
    ]),
    ['uk ˈtɪŋk.tʃə', 'uk ˈtɪŋk.tjə', 'us ˈtɪŋk.tʃɚ'],
    'UK variants stay adjacent ahead of US',
  );

  // Identical US/UK IPA collapses to one chip when there are no distinct recordings,
  // and stays two chips when UK and US carry distinct recordings.
  assert.deepStrictEqual(
    shown([
      { ipa: 'ˈkæt', accent: 'uk' },
      { ipa: 'ˈkæt', accent: 'us' },
    ]),
    ['other ˈkæt'],
    'identical US/UK IPA without audio collapses to one unlabelled chip',
  );
  assert.deepStrictEqual(
    shown([
      { ipa: 'ˈkæt', accent: 'uk', audioUrl: 'https://example.org/uk.ogg' },
      { ipa: 'ˈkæt', accent: 'us', audioUrl: 'https://example.org/us.ogg' },
    ]),
    ['uk ˈkæt', 'us ˈkæt'],
    'identical US/UK IPA with distinct recordings keeps both chips',
  );

  // hintHasUs requires a boundary before "us" so Aus., focus.ogg, and radius_1.ogg are not US.
  const { accentsFromHint } = core('pronunciation.ts');
  assert.deepStrictEqual(accentsFromHint('Aus.'), ['other']);
  assert.deepStrictEqual(accentsFromHint('focus.ogg'), ['other']);
  assert.deepStrictEqual(accentsFromHint('radius_1.ogg'), ['other']);
  assert.deepStrictEqual(accentsFromHint('en-au-focus.ogg'), ['other']);
  assert.deepStrictEqual(accentsFromHint('en-us-focus.ogg'), ['us']);
  assert.deepStrictEqual(accentsFromHint('us_focus.ogg'), ['us']);
  assert.deepStrictEqual(accentsFromHint('GA'), ['us']);

  // Multi-etymology level-4 ====Pronunciation==== headings are all extracted (and stop before other languages).
  const multiEtyWiki = `==English==
===Etymology 1===
From Old English.
====Pronunciation====
* {{a|UK}} {{IPA|en|/tɪə/}}
* {{a|US}} {{IPA|en|/tɪɚ/}}
====Noun====
# A drop of liquid from the eye.
===Etymology 2===
From Old English.
====Pronunciation====
* {{a|UK}} {{IPA|en|/tɛə/}}
* {{a|US}} {{IPA|en|/tɛɚ/}}
====Verb====
# To rip apart.
==French==
===Pronunciation===
* {{IPA|en|/fɒls/}}
`;
  const multiIpa = extractIpaFromWikitext(multiEtyWiki).map((p) => `${p.accent} ${p.ipa}`);
  assert.deepStrictEqual(
    multiIpa,
    ['uk tɪə', 'us tɪɚ', 'uk tɛə', 'us tɛɚ'],
    'level-4 Pronunciation sections across multiple etymologies are extracted without bleeding into other languages',
  );

  // Partial Wiktionary shorthands (trailing `-zən`, `-məl`, `-tɹɪ`, `-siz`, leading `ˌɛ-`, `ˈɑn-`,
  // `ˈɔː-`, `ˈpɹɛs-`) expand cleanly against their preceding full IPA, while affix headwords (`-ism`)
  // keep their legitimate partial IPA.
  const { expandPartialIpa, groupPronunciationChips } = core('pronunciation.ts');
  assert.strictEqual(expandPartialIpa('baɪˈpɑɹ.tə.sən', '-zən'), 'baɪˈpɑɹ.tə.zən');
  assert.strictEqual(expandPartialIpa('ˈkæɹəˌmɛl', '-məl'), 'ˈkæɹəməl');
  assert.strictEqual(expandPartialIpa('ləˈbɔɹətɹe', '-tɹɪ'), 'ləˈbɔɹətɹɪ');
  assert.strictEqual(expandPartialIpa('ˈdaɪ.ə.sɪs', '-siz'), 'ˈdaɪ.ə.siz');
  assert.strictEqual(expandPartialIpa('ˈpɐː.tɪ.zæn', '-zən'), 'ˈpɐː.tɪ.zən');
  assert.strictEqual(expandPartialIpa('vaz', '-s'), 'vas');
  assert.strictEqual(expandPartialIpa('ˌiːkəˈnɒmɪk', 'ˌɛ-'), 'ˌɛkəˈnɒmɪk');
  assert.strictEqual(expandPartialIpa('ˈɛnvə(ˌ)loʊp', 'ˈɑn-'), 'ˈɑnvə(ˌ)loʊp');
  assert.strictEqual(expandPartialIpa('ˈɒfən', 'ˈɔː-'), 'ˈɔːfən');
  assert.strictEqual(expandPartialIpa('ˈpɹiː.sɪ.dənt', 'ˈpɹɛs-'), 'ˈpɹɛsɪ.dənt');
  assert.strictEqual(expandPartialIpa('pə(j).dʒɑ.mɑs', 'pɑː(j)-'), 'pɑː(j).dʒɑ.mɑs');

  const bipartisanProns = extractIpaFromWikitext([
    '==English==', '===Pronunciation===',
    '* {{IPA|en|/ˌbaɪˈpɑː(ɹ).tɪ.zæn/|a=UK}}',
    '* {{audio|en|LL-Q1860 (eng)-Vealhurl-bipartisan.wav|a=Southern England}}',
    '* {{IPA|en|/baɪˈpɑɹ.tə.sən/|/-zən/|a=GA}}',
  ].join('\n'));
  assert.deepStrictEqual(
    tidyPronunciations(bipartisanProns, 'en').map((p) => `${p.accent} ${p.ipa}`),
    ['uk ˌbaɪˈpɑː(ɹ).tɪ.zæn', 'us baɪˈpɑɹ.tə.sən', 'us baɪˈpɑɹ.tə.zən'],
    'bipartisan expands GA /-zən/ to full /baɪˈpɑɹ.tə.zən/',
  );

  // Cached raw partial IPA (`/-zən/`) also heals inside tidyPronunciations & groupPronunciationChips.
  const cachedBipartisanChips = groupPronunciationChips([
    { ipa: 'ˌbaɪˈpɑː(ɹ).tɪ.zæn', accent: 'uk' },
    { ipa: 'baɪˈpɑɹ.tə.sən', accent: 'us' },
    { ipa: '-zən', accent: 'us' },
  ]);
  assert.strictEqual(cachedBipartisanChips.length, 2, 'UK + single grouped US chip');
  assert.strictEqual(cachedBipartisanChips[1].accent, 'us');
  assert.strictEqual(cachedBipartisanChips[1].prefix, 'baɪˈpɑɹ.tə.');
  assert.strictEqual(cachedBipartisanChips[1].suffix, '');
  assert.deepStrictEqual(
    cachedBipartisanChips[1].variants.map((v) => `${v.segment} => ${v.ipa}`),
    ['sən => baɪˈpɑɹ.tə.sən', 'zən => baɪˈpɑɹ.tə.zən'],
    'US trailer variants merge into one dynamic chip with full speakable IPAs',
  );

  // Affix entry (`-ism`) with no full base keeps its partial IPA intact.
  const ismProns = extractIpaFromWikitext('==English==\n===Pronunciation===\n* {{IPA|en|/-ˌɪz(ə)m/|[ˌɪzm̩]}}');
  assert.deepStrictEqual(ismProns.map((p) => p.ipa), ['-ˌɪz(ə)m'], 'affix entry keeps its leading hyphen');

  // Same-accent stem variants like tincture (UK tʃə / tjə) and economic (UK ˌiː / ˌɛ) group cleanly.
  const tinctureChips = groupPronunciationChips([
    { ipa: 'ˈtɪŋk.tʃə', accent: 'uk' },
    { ipa: 'ˈtɪŋk.tjə', accent: 'uk' },
    { ipa: 'ˈtɪŋk.tʃɚ', accent: 'us' },
  ]);
  assert.strictEqual(tinctureChips.length, 2);
  assert.strictEqual(tinctureChips[0].prefix, 'ˈtɪŋk.');
  assert.deepStrictEqual(tinctureChips[0].variants.map((v) => v.segment), ['tʃə', 'tjə']);

  const econChips = groupPronunciationChips([
    { ipa: 'ˌiːkəˈnɒmɪk', accent: 'uk' },
    { ipa: 'ˌɛkəˈnɒmɪk', accent: 'uk' },
  ]);
  assert.strictEqual(econChips.length, 1);
  assert.strictEqual(econChips[0].prefix, '');
  assert.strictEqual(econChips[0].suffix, 'kəˈnɒmɪk');
  assert.deepStrictEqual(econChips[0].variants.map((v) => v.segment), ['ˌiː', 'ˌɛ']);

  // Non-English IPA and audio extraction across Wiktionary sections, template expansion, and native editions.
  const {
    extractPronTemplateFromWikitext,
    extractIpaFromExpandedWikitext,
    extractNativeEditionIpa,
  } = core('pronunciation.ts');
  const sufiWt = [
    '==Danish==', '===Pronunciation===', '* {{IPA|da|[ˈsufi]}}',
    '==Italian==', '===Pronunciation===', '{{it-pr|sùfi}}',
    '==Maltese==', '===Pronunciation===', '* {{IPA|mt|/ˈsuː.fɪ/}}', '* {{rhymes|mt|uːfɪ|s=2}}',
    '==Swahili==', '===Pronunciation===', '* {{audio|sw|Sw-ke-sufi.flac|a=Kenya}}',
  ].join('\n');
  assert.deepStrictEqual(extractIpaFromWikitext(sufiWt, 'da', 'Danish').map((p) => p.ipa), ['ˈsufi'], 'Danish narrow IPA extracted');
  assert.deepStrictEqual(extractIpaFromWikitext(sufiWt, 'mt', 'Maltese').map((p) => p.ipa), ['ˈsuː.fɪ'], 'Maltese IPA extracted');
  const swProns = extractIpaFromWikitext(sufiWt, 'sw', 'Swahili');
  assert.ok(swProns.some((p) => p.audioUrl && /Sw-ke-sufi\.flac/.test(p.audioUrl)), 'Swahili audio extracted');
  assert.strictEqual(extractPronTemplateFromWikitext(sufiWt, 'it', 'Italian'), '{{it-pr|sùfi}}');
  const itExpanded = extractIpaFromExpandedWikitext(
    '*[[Wiktionary:IPA|IPA]]: <span class="IPA nowrap">/ˈsu.fi/</span>\n* Rhymes: <span class="IPA nowrap">-ufi</span>',
  );
  assert.deepStrictEqual(itExpanded.map((p) => p.ipa), ['ˈsu.fi'], 'Italian expanded template keeps IPA and skips Rhymes');

  const bipartisanWt = [
    '==English==', '===Pronunciation===', '* {{IPA|en|/ˌbaɪˈpɑː(ɹ).tɪ.zæn/|a=UK}}',
    '==French==', '===Adjective===', '# bipartisan',
    '==Italian==', '===Etymology===', '{{ubor|it|en|bipartisan}} (though commonly pronounced: /biˈpar.ti.zan/).',
  ].join('\n');
  assert.deepStrictEqual(extractIpaFromWikitext(bipartisanWt, 'fr', 'French'), [], 'French section never inherits English IPA');
  assert.deepStrictEqual(extractIpaFromWikitext(bipartisanWt, 'it', 'Italian').map((p) => p.ipa), ['biˈpar.ti.zan'], 'Italian inline IPA extracted');
  assert.deepStrictEqual(
    extractNativeEditionIpa("== {{langue|fr}} ==\n'''bipartisan''' {{pron|bi.paʁ.ti.zɑ̃|fr}} {{m}}", 'fr').map((p) => p.ipa),
    ['bi.paʁ.ti.zɑ̃'],
    'French Wiktionary {{pron}} extracted',
  );
  // Plain-Latin monosyllables (French /plas/, /tabl/, Spanish /sol/) pass cleanIpa when delimited or from IPA templates.
  assert.deepStrictEqual(
    extractIpaFromWikitext('==French==\n===Pronunciation===\n* {{IPA|fr|/plas/|/tabl/}}', 'fr', 'French').map((p) => p.ipa),
    ['plas', 'tabl'],
    'plain-Latin French monosyllable IPAs are kept',
  );
  assert.deepStrictEqual(
    extractNativeEditionIpa("== {{langue|en}} ==\n'''place''' {{pron|pleɪs|en|nocat=1}}", 'fr'),
    [],
    'native Wiktionary page with only an English section never leaks onto French',
  );
  assert.deepStrictEqual(
    extractNativeEditionIpa("== {{langue|fr}} ==\n{{pron|pleɪs|en|nocat=1}}\n{{pron|plas|fr}}", 'fr').map((p) => p.ipa),
    ['plas'],
    '{{pron}} with a mismatched positional language and named param is rejected',
  );
}

// Smart host priority ordering, accent-specific lookup, pure-JS MD5 Commons direct URL resolution, and capped recording wait.
{
  const { commonsDirectUploadUrl, recordedPronunciationUrls, recordedPronunciationUrlsForAccent } = core('pronunciation.ts');
  const { RECORDING_WAIT_MS, recordingWaitMs } = core('pronounce-once.ts');

  const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');
  for (const [raw, canonical] of [
    ['https://commons.wikimedia.org/wiki/Special:FilePath/En-us-apple.ogg', 'En-us-apple.ogg'],
    ['https://commons.wikimedia.org/wiki/Special:FilePath/en-uk-harbour.ogg', 'En-uk-harbour.ogg'],
    ['https://commons.wikimedia.org/wiki/Special:Redirect/file/File:Fr-%C3%AAtre.ogg', 'Fr-être.ogg'],
    ['https://commons.wikimedia.org/wiki/Special:FilePath/De-%C3%84pfel.ogg?download=1', 'De-Äpfel.ogg'],
  ]) {
    const h = md5(canonical);
    const expected = `https://upload.wikimedia.org/wikipedia/commons/${h[0]}/${h.slice(0, 2)}/${encodeURIComponent(canonical)}`;
    assert.strictEqual(commonsDirectUploadUrl(raw), expected, `direct upload URL for ${canonical}`);
  }
  assert.strictEqual(commonsDirectUploadUrl('https://api.dictionaryapi.dev/media/pronunciations/en/cat-us.mp3'), null);
  assert.strictEqual(commonsDirectUploadUrl('https://upload.wikimedia.org/wikipedia/commons/a/ab/Test.ogg'), null);

  const mixed = [
    { ipa: 'ˈæpəl', accent: 'us', audioUrl: 'https://ssl.gstatic.com/dictionary/static/sounds/20200429/apple--_us_1.mp3' },
    { ipa: 'ˈæpəl', accent: 'us', audioUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/En-us-apple.ogg' },
    { ipa: 'ˈæpəl', accent: 'us', audioUrl: 'https://api.dictionaryapi.dev/media/pronunciations/en/apple-us.mp3' },
    { ipa: 'ˈæpəl', accent: 'uk', audioUrl: 'https://ssl.gstatic.com/dictionary/static/sounds/20200429/apple--_gb_1.mp3' },
    { ipa: 'ˈæpəl', accent: 'uk', audioUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/12/En-uk-apple.ogg' },
  ];
  assert.deepStrictEqual(recordedPronunciationUrls(mixed), [
    'https://api.dictionaryapi.dev/media/pronunciations/en/apple-us.mp3',
    'https://commons.wikimedia.org/wiki/Special:FilePath/En-us-apple.ogg',
    'https://ssl.gstatic.com/dictionary/static/sounds/20200429/apple--_us_1.mp3',
    'https://upload.wikimedia.org/wikipedia/commons/1/12/En-uk-apple.ogg',
    'https://ssl.gstatic.com/dictionary/static/sounds/20200429/apple--_gb_1.mp3',
  ], 'US then UK, with fast reliable hosts ranked ahead of gstatic');
  assert.deepStrictEqual(recordedPronunciationUrlsForAccent(mixed, 'uk'), [
    'https://upload.wikimedia.org/wikipedia/commons/1/12/En-uk-apple.ogg',
    'https://ssl.gstatic.com/dictionary/static/sounds/20200429/apple--_gb_1.mp3',
  ], 'UK chip gets only UK recordings, fastest host first');
  assert.deepStrictEqual(recordedPronunciationUrlsForAccent(mixed, 'us'), [
    'https://api.dictionaryapi.dev/media/pronunciations/en/apple-us.mp3',
    'https://commons.wikimedia.org/wiki/Special:FilePath/En-us-apple.ogg',
    'https://ssl.gstatic.com/dictionary/static/sounds/20200429/apple--_us_1.mp3',
  ], 'US chip gets only US recordings, fastest host first');
  assert.deepStrictEqual(recordedPronunciationUrlsForAccent([{ ipa: 'x', accent: 'us', audioUrl: 'https://api.dictionaryapi.dev/a.mp3' }], 'uk'), [], 'UK chip never plays US recording');

  assert.strictEqual(RECORDING_WAIT_MS, 2200, 'RECORDING_WAIT_MS lowered to 2200ms');
  assert.ok(recordingWaitMs() >= 2200 && recordingWaitMs() <= 4000, `recordingWaitMs capped at 4000ms (${recordingWaitMs()})`);
}

// Datamuse writes ARPAbet with a trailing space, as its tags come.
assert.strictEqual(arpabetToIpa('HH AA1 L AH0 N '), 'ˈhɑlən');
assert.strictEqual(arpabetToIpa('OW0 P EH1 R AH0 N '), 'oʊˈpɛɹən');

(async () => {
  // The gap: CMUdict lacks both words and holon's Wiktionary page has no Pronunciation section.
  assert.strictEqual(await isCmuWord('holon'), false);
  assert.strictEqual(await isCmuWord('operon'), false);
  const wikitext = JSON.parse(fixture('wiktionary-wikitext-holon.json')).parse.wikitext['*'];
  assert.strictEqual(extractIpaFromWikitext(wikitext).filter((p) => p.ipa).length, 0, 'holon: no IPA on Wiktionary');

  const runtime = core('runtime.ts');
  const { DictionaryService } = core('dictionary.ts');
  const routes = [
    [/api\.datamuse\.com\/words\?sp=holon&md=d[a-z]*r/, () => fixture('datamuse-holon.json')],
    [/api\.datamuse\.com\/words\?sp=operon&md=d[a-z]*r/, () => fixture('datamuse-operon.json')],
    [/wiktionary\.org\/api\/rest_v1\/page\/definition\/holon$/, () => fixture('wiktionary-def-holon.json')],
    [/wiktionary\.org\/w\/api\.php\?action=parse&page=holon&/, () => fixture('wiktionary-wikitext-holon.json')],
  ];
  const seen = [];
  const http = {
    async requestText(url) {
      seen.push(url);
      const hit = routes.find(([re]) => re.test(url));
      return hit ? { ok: true, status: 200, text: hit[1]() } : { ok: false, status: 404, text: '' };
    },
    async requestJson(url) {
      const r = await this.requestText(url);
      if (!r.ok) {
        const { DictionaryError } = core('base.ts');
        throw new DictionaryError(`HTTP ${r.status}`, `HTTP_${r.status}`, false);
      }
      return JSON.parse(r.text);
    },
    async requestBytes() {
      return { ok: false, status: 404, bytes: new Uint8Array(), contentType: '' };
    },
  };
  const persisted = new Map();
  runtime.configureCore({
    http,
    sha256Hex: () => 'x',
    lookupCache: {
      get: (k) => persisted.get(k) || null,
      set: (k, value, savedAt) => persisted.set(k, { value, savedAt }),
    },
  });
  const quiet = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};

  const settle = async (word) => {
    const service = new DictionaryService();
    let latest;
    const first = await service.lookup(word, 'auto', undefined, { skipEtymology: true, onUpdate: (r) => (latest = r) });
    await new Promise((r) => setTimeout(r, 400));
    return latest || first;
  };

  const holon = await settle('holon');
  assert.ok(holon.definitions.some((d) => /quasiparticle/.test(d.meaning)), 'holon: senses from the fixtures');
  assert.ok(seen.some((u) => /datamuse\.com\/words\?sp=holon&md=d[a-z]*r/.test(u)), 'Datamuse asked for the pronunciation');
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(holon.pronunciations)),
    [{ ipa: 'ˈhɑlən', accent: 'us', source: 'Datamuse' }],
    'holon: US IPA from Datamuse',
  );
  // The notebook saves formatPronunciationLine(result.pronunciations) as the row's reading.
  assert.strictEqual(formatPronunciationLine(holon.pronunciations), 'US /ˈhɑlən/');

  // Datamuse IPA is the last resort: a Wiktionary or Free Dictionary transcription wins.
  routes.unshift([/api\.dictionaryapi\.dev\/api\/v2\/entries\/en\/operon/, () => JSON.stringify([
    { word: 'operon', phonetic: '/ˈɒpəˌɹɒn/', meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: 'A unit of genetic material.' }] }] },
  ])]);
  const operon = await settle('operon');
  assert.ok(operon.pronunciations.every((p) => p.source !== 'Datamuse'), `operon: ${JSON.stringify(operon.pronunciations)}`);
  assert.ok(operon.pronunciations.some((p) => p.ipa === 'ˈɒpəˌɹɒn'));

  // Regional accents: "Southern England" -> uk, "New England" -> us, "New South Wales" -> other (not uk);
  // unlabelled/other audio never stamps onto explicit uk/us IPA chips (e.g. "friar").
  const friarProns = extractIpaFromWikitext([
    '==English==', '===Pronunciation===',
    '* {{a|RP}} {{IPA|en|/ˈfɹaɪə/}}',
    '* {{a|GA}} {{IPA|en|/ˈfɹaɪɚ/}}',
    '* {{audio|en|LL-Q1860 (eng)-Vealhurl-fryer.wav|a=Southern England}}',
  ].join('\n'));
  const friarUk = friarProns.find((p) => p.accent === 'uk');
  const friarUs = friarProns.find((p) => p.accent === 'us');
  assert.ok(friarUk && friarUk.audioUrl && /Vealhurl-fryer/.test(friarUk.audioUrl), 'Southern England audio attaches to UK');
  assert.ok(friarUs && !friarUs.audioUrl, 'Southern England audio must NOT attach to US');
  assert.deepStrictEqual(accentsFromHint('New England'), ['us']);
  assert.deepStrictEqual(accentsFromHint('Southern England'), ['uk']);
  assert.deepStrictEqual(accentsFromHint('New South Wales'), ['other']);
  const auProns = extractIpaFromWikitext([
    '==English==', '===Pronunciation===',
    '* {{a|RP}} {{IPA|en|/ˈdɑːns/}}',
    '* {{a|GA}} {{IPA|en|/ˈdæns/}}',
    '* {{audio|en|en-au-dance.ogg|a=Australia}}',
  ].join('\n'));
  assert.ok(!auProns.find((p) => p.accent === 'uk')?.audioUrl, 'Australian audio does not stamp onto UK');
  assert.ok(!auProns.find((p) => p.accent === 'us')?.audioUrl, 'Australian audio does not stamp onto US');

  // A bucket saved without Datamuse (or whose Datamuse entry was removed/expired) only fetches
  // the missing Datamuse IPA on the next lookup while keeping cached sources intact.
  const bucketKey = 'src-bucket:v2:holon';
  const saved = persisted.get(bucketKey);
  assert.ok(saved && saved.value?.sources, 'holon bucket persisted');
  const stale = JSON.parse(JSON.stringify(saved.value));
  delete stale.sources['datamuse:holon'];
  persisted.set(bucketKey, { value: stale, savedAt: Date.now() });
  seen.length = 0;
  const again = await settle('holon');
  assert.ok(seen.some((u) => u.includes('datamuse.com')), 'missing Datamuse entry is fetched on the next lookup');
  assert.ok(!seen.some((u) => u.includes('wiktionary')), 'cached Wiktionary source is not re-fetched');
  assert.strictEqual(formatPronunciationLine(again.pronunciations), 'US /ˈhɑlən/');

  Object.assign(console, quiet);
  console.log('pronunciation ok');
  process.exit(0);
})().catch((err) => {
  process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});
