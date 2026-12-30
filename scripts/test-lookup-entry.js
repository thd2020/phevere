/**
 * Whole lookups through DictionaryService on a fake network (packages/core/src/dictionary.ts):
 * a word with no entry keeps its "Did you mean …" suggestions on every later update, as the
 * translation and other late pieces arrive after the empty result.
 *
 * Run: node scripts/test-lookup-entry.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');

const compiled = esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../packages/core/src/index.ts')],
  bundle: true, platform: 'node', format: 'cjs', write: false,
  external: ['cmu-pronouncing-dictionary'],
}).outputFiles[0].text;
const fixture = { exports: {} };
vm.runInNewContext(compiled, {
  module: fixture, exports: fixture.exports, console: { log() {}, warn() {}, error() {} },
  require: (name) => (name === 'cmu-pronouncing-dictionary' ? { dictionary: {} } : require(name)),
  setTimeout, clearTimeout, setInterval, clearInterval, Date, Error, URL, URLSearchParams, TextEncoder, TextDecoder,
});
const { configureCore, DictionaryService, DictionaryError } = fixture.exports;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notFound = () => new DictionaryError('HTTP 404', 'HTTP_404', false);

/** Answers by host and path; anything not listed is a 404. `json` routes may be async. */
const routes = { json: [], text: [] };
const requested = [];
const coreConfig = {
  sha256Hex: (text) => text,
  http: {
    requestJson: async (url) => {
      requested.push(url);
      for (const [test, answer] of routes.json) if (test(new URL(url))) return answer(new URL(url));
      throw notFound();
    },
    requestText: async (url) => {
      requested.push(url);
      for (const [test, answer] of routes.text) if (test(new URL(url))) return { ok: true, status: 200, text: await answer(new URL(url)) };
      return { ok: false, status: 404, text: '' };
    },
    requestBytes: async () => ({ ok: false, status: 404, bytes: new Uint8Array(), contentType: '' }),
  },
};
configureCore({ ...coreConfig, lookupCache: { get: () => null, set: () => {} } });

(async () => {
  // "coverness" has no entry anywhere; Datamuse offers spellings; the translation comes late.
  routes.json.push(
    [(u) => u.hostname === 'api.datamuse.com' && u.pathname === '/sug', () => [{ word: 'governess' }, { word: 'covertness' }]],
    [
      (u) => u.hostname === 'translate.googleapis.com',
      async () => {
        await sleep(400);
        return [[['覆盖', 'coverness', null, null, 1]], null, 'en'];
      },
    ],
  );
  const service = new DictionaryService();
  const updates = [];
  const result = await service.lookup('coverness', 'zh', undefined, { onUpdate: (r) => updates.push(r) });
  assert.equal((result.definitions || []).filter((d) => d.source !== 'Fallback').length, 0, 'coverness has no senses');
  assert.equal(result.metadata.suggestions[0], 'governess', 'the closest spelling first');
  await sleep(1500);
  const after = updates.filter((r) => (r.translations || []).some((t) => t.text));
  assert.ok(after.length, 'the translation arrives as a later update');
  for (const r of after) assert.deepEqual(r.metadata.suggestions, result.metadata.suggestions, 'every later update keeps the suggestions');

  // Edge punctuation stays when Wiktionary has a page with that exact title (its REST answers of
  // 2026-11-05, shortened): "etc." is a word, "hello," is not. "etc" is Wiktionary's
  // "Alternative form of etc.", so it opens etc.; no list of abbreviations decides any of it.
  const rest = {
    'etc.': { en: [{ partOfSpeech: 'Phrase', language: 'English', definitions: [{ definition: 'Abbreviation of <i>et cetera</i> (“and so on”).' }] }] },
    etc: { en: [{ partOfSpeech: 'Phrase', language: 'English', definitions: [{ definition: '<span class="form-of-definition">Alternative form of <a href="/wiki/etc.">etc.</a></span>' }] }] },
    hello: { en: [{ partOfSpeech: 'Interjection', language: 'English', definitions: [{ definition: 'A greeting said when meeting someone.' }] }] },
    'C++': { en: [{ partOfSpeech: 'Proper noun', language: 'English', definitions: [{ definition: 'A programming language derived from C.' }] }] },
    C: { en: [{ partOfSpeech: 'Letter', language: 'English', definitions: [{ definition: 'The third letter of the English alphabet.' }] }] },
    // A full stop after a word with a page of its own ends a sentence: "no." is no, though
    // Wiktionary also has "no." (number). "it." has pages only in other languages. "e.g." keeps
    // its last stop because the same mark is inside the word.
    'no.': { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'Alternative form of <a rel="mw:WikiLink" href="/wiki/No." title="No.">No.</a>' }] }] },
    'No.': { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'Abbreviation of <a rel="mw:WikiLink" href="/wiki/number" title="number">number</a>.' }] }] },
    no: {
      en: [
        {
          partOfSpeech: 'Determiner',
          language: 'English',
          definitions: [{ definition: 'Not any.' }, { definition: 'Not a.' }, { definition: 'Alternative form of <a rel="mw:WikiLink" href="/wiki/no." title="no.">no.</a>' }],
        },
      ],
    },
    'it.': { de: [{ partOfSpeech: 'Abbreviation', language: 'German', definitions: [{ definition: 'Abkürzung von italienisch' }] }] },
    it: { en: [{ partOfSpeech: 'Pronoun', language: 'English', definitions: [{ definition: 'The thing being discussed.' }] }] },
    'e.g.': { en: [{ partOfSpeech: 'Adverb', language: 'English', definitions: [{ definition: 'For example.' }] }] },
    "'em": { en: [{ partOfSpeech: 'Pronoun', language: 'English', definitions: [{ definition: 'Them.' }] }] },
    em: { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'The name of the Latin-script letter M.' }] }] },
    'e.g': { en: [{ partOfSpeech: 'Adverb', language: 'English', definitions: [{ definition: 'An initialism of exempli gratia.' }] }] },
  };
  const kaikki = {
    etc: { word: 'etc', lang_code: 'en', pos: 'phrase', senses: [{ tags: ['alt-of', 'alternative'], alt_of: [{ word: 'etc.' }], glosses: ['Alternative form of etc..'] }] },
  };
  routes.json.unshift([
    (u) => u.hostname === 'en.wiktionary.org' && u.pathname.startsWith('/api/rest_v1/page/definition/'),
    (u) => {
      const title = decodeURIComponent(u.pathname.slice('/api/rest_v1/page/definition/'.length));
      if (rest[title]) return rest[title];
      throw notFound();
    },
  ]);
  routes.text.push([
    (u) => u.hostname === 'kaikki.org',
    (u) => {
      const w = decodeURIComponent(u.pathname.split('/').pop().replace(/\.jsonl$/, ''));
      if (kaikki[w]) return JSON.stringify(kaikki[w]);
      throw notFound();
    },
  ]);
  const exact = new DictionaryService();
  const etc = await exact.lookup('etc.', 'zh');
  assert.equal(etc.word, 'etc.', '"etc." is looked up as typed');
  assert.match(etc.definitions[0].meaning, /et cetera/);
  const bare = await exact.lookup('etc', 'zh');
  assert.equal(bare.word, 'etc.', '"etc" opens the word it is another form of');
  assert.equal(bare.metadata.formFrom, 'etc');
  const hello = await exact.lookup('hello,', 'zh');
  assert.equal(hello.word, 'hello', 'a comma is not part of hello');
  const cpp = await exact.lookup('C++', 'zh');
  assert.equal(cpp.word, 'C++');
  assert.match(cpp.definitions[0].meaning, /programming language/, 'C++ is not the letter C');
  assert.equal((await exact.lookup('no.', 'zh')).word, 'no', '"no." at the end of a sentence is no');
  assert.equal((await exact.lookup('it.', 'zh')).word, 'it', 'a page with no English section is not the typed title');
  assert.equal((await exact.lookup('e.g.', 'zh')).word, 'e.g.', 'the last stop of e.g. belongs to it');
  assert.equal((await exact.lookup("'em", 'zh')).word, "'em", 'an apostrophe with a page of its own stays');

  // "i.e." is detected as Italian, but Wiktionary has an English entry: that one opens, and the
  // entry offers the other language, which opens on request (REST answer of 2026-11-06, shortened).
  rest['i.e.'] = {
    // The English key also holds Translingual entries (as for "run"); it is still called English.
    en: [
      { partOfSpeech: 'Adverb', language: 'English', definitions: [{ definition: 'That is, namely, in other words.' }] },
      { partOfSpeech: 'Symbol', language: 'Translingual', definitions: [{ definition: 'A sign used in texts.' }] },
      { partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'An instance of saying “i.e.”.' }] },
    ],
    it: [{ partOfSpeech: 'Adverb', language: 'Italian', definitions: [{ definition: 'abbreviation of isto es' }] }],
    other: [{ partOfSpeech: 'Adverb', language: 'Middle English', definitions: [{ definition: 'that is' }] }],
  };
  routes.json.unshift([(u) => u.hostname === 'translate.googleapis.com' && u.searchParams.get('q') === 'i.e.', () => [[['cioè', 'i.e.']], null, 'it']]);
  const ie = await new DictionaryService().lookup('i.e.', 'zh');
  assert.equal(ie.detectedLanguage, 'en', 'a word with an English entry opens in English');
  assert.match(ie.definitions[0].meaning, /That is/);
  const plain = (x) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(plain(ie.languages), [{ code: 'en', name: 'English', current: true }, { code: 'it', name: 'Italian' }], 'the other language is offered; "other" is not a language');
  const ieIt = await new DictionaryService().lookup('i.e.', 'zh', undefined, { sourceLanguage: 'it' });
  assert.equal(ieIt.detectedLanguage, 'it');
  assert.match(ieIt.definitions[0].meaning, /isto es/, 'the Italian entry opens when asked for');
  assert.ok(!ieIt.definitions.some((d) => /That is/.test(d.meaning)), 'without the English senses');
  assert.deepEqual(plain(ieIt.languages.find((l) => l.current)), { code: 'it', name: 'Italian', current: true });
  // Detected as Italian (as on a real device): the lookup does not wait for the page before it
  // starts; the Wiktionary step shows the English entry it reads anyway and saves the answer, so
  // the next lookup starts in English.
  const saved = new Map();
  const store = { get: (k) => saved.get(k) || null, set: (k, value, savedAt) => void saved.set(k, { value, savedAt }) };
  configureCore({ ...coreConfig, lookupCache: store });
  const detectsItalian = () => {
    const svc = new DictionaryService();
    svc.detectSourceLanguage = async () => 'it';
    return svc;
  };
  const ieDetected = await detectsItalian().lookup('i.e.', 'zh');
  assert.match(ieDetected.definitions[0].meaning, /That is/, 'detected as Italian, the English entry opens');
  assert.ok(!ieDetected.definitions.some((d) => /isto es/.test(d.meaning)), 'without the Italian sense');
  assert.equal(ieDetected.detectedLanguage, 'en');
  assert.deepEqual(plain(ieDetected.languages.find((l) => l.current)), { code: 'en', name: 'English', current: true });
  assert.deepEqual(plain([...saved.entries()].filter(([k]) => k.startsWith('english-entry:')).map(([k, v]) => [k, v.value])), [['english-entry:v2:it:i.e.', { english: true }]]);
  const ieAgain = await detectsItalian().lookup('i.e.', 'zh');
  assert.equal(ieAgain.detectedLanguage, 'en', 'the saved answer opens it in English from the start');
  configureCore({ ...coreConfig, lookupCache: { get: () => null, set: () => {} } });

  // "savings": Wiktionary has only "plural of saving"; WordNet, through Datamuse, defines the plural
  // itself (both as answered on 2026-11-05). It keeps its own entry and its money sense comes first.
  rest.savings = { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: '<span class="form-of-definition">plural of <a href="/wiki/saving">saving</a></span>' }] }] };
  kaikki.savings = { word: 'savings', lang_code: 'en', pos: 'noun', senses: [{ tags: ['form-of', 'plural'], form_of: [{ word: 'saving' }], glosses: ['plural of saving'] }] };
  routes.json.unshift([
    (u) => u.hostname === 'api.datamuse.com' && u.pathname === '/words' && u.searchParams.get('sp') === 'savings',
    () => [{ word: 'savings', tags: ['f:30.1'], defs: ['n\ta fund of money put by as a reserve'] }],
  ]);
  const savings = await new DictionaryService().lookup('savings', 'zh');
  assert.equal(savings.word, 'savings', 'a plural with a sense of its own keeps its entry');
  const senses = savings.definitions.map((d) => d.meaning);
  assert.match(senses[0], /fund of money/, 'its own sense first');
  const plural = senses.findIndex((m) => /plural of/i.test(m));
  assert.ok(plural > 0, `"plural of saving" after it (${senses.join(' | ')})`);

  // "Mr" is spelt with its capital: "mr" in English is only Marathi's code and millirem (Wiktionary,
  // 2026-11-05). "State" at the start of a sentence is still state, which is a word of its own.
  const formOf = (lemma) => `<span class="form-of-definition use-with-mention">Abbreviation of <a href="/wiki/${lemma}">${lemma}</a>.</span>`;
  rest['Mr.'] = { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: formOf('Mister') }] }] };
  rest.Mr = { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: formOf('Mister') }, { definition: formOf('March') }] }] };
  rest.mr = {
    en: [
      { partOfSpeech: 'Symbol', language: 'English', definitions: [{ definition: 'ISO 639-1 language code for Marathi.' }] },
      { partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: formOf('millirem') }] },
    ],
  };
  rest.State = { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'A political entity that regulates society.' }] }] };
  rest.state = { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'A condition; a set of circumstances.' }] }] };
  const caps = new DictionaryService();
  const mr = await caps.lookup('Mr.', 'zh');
  assert.equal(mr.word, 'Mr', '"Mr." keeps its capital');
  assert.match(mr.definitions[0].meaning, /Mister/, 'and opens with mister, not the language code');
  assert.ok(!mr.definitions.some((d) => /Marathi/.test(d.meaning)), '"mr" is another word');
  const state = await caps.lookup('State', 'zh');
  assert.equal(state.word, 'state', 'a capital at the start of a sentence still folds');

  // "U.K." is asked for as typed: Wiktionary has no page "u.k." (2026-11-05).
  rest['U.K.'] = { en: [{ partOfSpeech: 'Proper noun', language: 'English', definitions: [{ definition: 'Initialism of <a href="/wiki/United_Kingdom">United Kingdom</a>.' }] }] };
  const uk = await new DictionaryService().lookup('U.K.', 'zh');
  assert.equal(uk.word, 'U.K.');
  assert.match(uk.definitions[0].meaning, /United Kingdom/, 'the typed title is the page asked for');

  // A misspelling still opens its word when the page also has another sense: moving form-of
  // senses last must not move "Misspelling of" away from the top.
  rest.accomodate = {
    en: [
      {
        partOfSpeech: 'Verb',
        language: 'English',
        definitions: [
          { definition: '<span class="form-of-definition">Misspelling of <a href="/wiki/accommodate">accommodate</a>.</span>' },
          { definition: '(Scotland) <a href="/wiki/accommodated">accommodated</a>' },
        ],
      },
    ],
  };
  rest.accommodate = { en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To provide housing for.' }] }] };
  const fixed = await new DictionaryService().lookup('accomodate', 'zh');
  assert.equal(fixed.word, 'accommodate', 'a misspelling opens its word');

  // Leftover regular derived-form redirects: Wiktionary text fallback with minor glosses / another-POS
  // own sense, Datamuse defHeadword, two-hop spelling chains, all-caps non-acronyms, and offline lemma fallback.
  rest.gleaned = {
    en: [
      {
        partOfSpeech: 'Verb',
        language: 'English',
        definitions: [
          { definition: 'simple past and past participle of glean' },
          { definition: '(obsolete except UK, dialectal) Harvested; picked up.' },
        ],
      },
    ],
  };
  rest.glean = { en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To gather bit by bit.' }] }] };
  const gleaned = await new DictionaryService().lookup('gleaned', 'zh');
  assert.equal(gleaned.word, 'glean', 'gleaned redirects even when Kaikki has no page');

  rest.pledged = {
    en: [
      { partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'simple past tense and past participle of pledge' }] },
      { partOfSpeech: 'Adjective', language: 'English', definitions: [{ definition: 'Bound by a pledge.' }] },
    ],
  };
  rest.pledge = { en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To make a solemn promise.' }] }] };
  const pledged = await new DictionaryService().lookup('pledged', 'zh');
  assert.equal(pledged.word, 'pledged', 'participial adjective pledged stays on its own page');
  assert.match(pledged.definitions[0].meaning, /Bound by a pledge/i, 'adjective sense leads over form-of gloss');

  rest.paginated = {
    en: [
      { partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'simple past and past participle of paginate' }] },
      { partOfSpeech: 'Adjective', language: 'English', definitions: [{ definition: '(of text) Whose pages have been numbered.' }] },
    ],
  };
  rest.paginate = {
    en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To divide (a continuous stream of text) into pages.' }] }],
    it: [{ partOfSpeech: 'Verb', language: 'Italian', definitions: [{ definition: 'inflection of paginare' }] }],
    la: [{ partOfSpeech: 'Verb', language: 'Latin', definitions: [{ definition: 'second-person plural present active imperative of pagino' }] }],
    es: [{ partOfSpeech: 'Verb', language: 'Spanish', definitions: [{ definition: 'second-person singular voseo imperative of paginar' }] }],
  };
  const paginated = await new DictionaryService().lookup('paginated', 'zh');
  assert.equal(paginated.word, 'paginated', 'paginated preserves its adjective entry instead of redirecting to paginate');
  assert.match(paginated.definitions[0].meaning, /pages have been numbered/i, 'paginated adjective sense comes first');

  rest.oxen = {
    en: [
      { partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'plural of ox' }] },
      { partOfSpeech: 'Adjective', language: 'English', definitions: [{ definition: 'Of, relating to, or resembling an ox; oxlike.' }] },
    ],
  };
  rest.ox = { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'An adult castrated male of cattle.' }] }] };
  const oxen = await new DictionaryService().lookup('oxen', 'zh');
  assert.equal(oxen.word, 'oxen', 'oxen stays on its own page because it has a non-minor adjective sense');
  assert.match(oxen.definitions[0].meaning, /oxlike/i, 'oxen shows its own adjective sense before plural of ox');

  rest.superceded = { en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'Variant spelling of supercede.' }] }] };
  rest.supercede = { en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'Alternative spelling of supersede.' }] }] };
  rest.supersede = { en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To replace or take the place of.' }] }] };
  const superceded = await new DictionaryService().lookup('superceded', 'zh');
  assert.equal(superceded.word, 'supersede', 'two-hop form/spelling chain opens the standard lemma');
  assert.equal(superceded.metadata.formFrom, 'superceded', 'keeps the original surface in formFrom');

  kaikki.walks = {
    word: 'walks',
    lang_code: 'en',
    pos: 'verb',
    senses: [{ tags: ['form-of', 'third-person', 'singular'], form_of: [{ word: 'walk' }], glosses: ['third-person singular simple present indicative of walk'] }],
  };
  rest.walk = { en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To move on foot.' }] }] };
  kaikki.AIDS = {
    word: 'AIDS',
    lang_code: 'en',
    pos: 'noun',
    senses: [{ glosses: ['Acquired immune deficiency syndrome.'] }],
  };
  rest.AIDS = { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'Acquired immune deficiency syndrome.' }] }] };
  const walksCaps = await new DictionaryService().lookup('WALKS', 'zh');
  assert.equal(walksCaps.word, 'walk', 'all-caps inflected form with no caps entry redirects to walk');
  const aids = await new DictionaryService().lookup('AIDS', 'zh');
  assert.equal(aids.word, 'AIDS', 'real all-caps acronym stays uppercase');

  routes.json.unshift([
    (u) => u.hostname === 'api.datamuse.com' && u.pathname === '/words' && u.searchParams.get('sp') === 'dichotomized',
    () => [{ word: 'dichotomized', defHeadword: 'dichotomize', defs: ['v\tTo divide into two parts.'] }],
  ]);
  rest.dichotomize = { en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To divide into two parts.' }] }] };
  const dich = await new DictionaryService().lookup('dichotomized', 'zh');
  assert.equal(dich.word, 'dichotomize', 'Datamuse defHeadword redirects regular form when Kaikki and Wiktionary lack it');

  // Offline / candidate lemma fallback displays the lemma directly when the surface is a regular inflection.
  configureCore({
    ...coreConfig,
    lookupCache: { get: () => null, set: () => {} },
    lookupOffline: async (w) =>
      w === 'rescue'
        ? [{ headword: 'rescue', language: 'en', pos: 'verb', definition: 'To save from danger.', packId: 'webster1913', packName: "Webster's 1913" }]
        : [],
  });
  const rescuing = await new DictionaryService().lookup('rescuing', 'zh');
  assert.equal(rescuing.word, 'rescue', 'regular offline lemma fallback opens the lemma directly');
  assert.equal(rescuing.metadata.formFrom, 'rescuing');
  assert.ok(!rescuing.metadata.lemmaFallback, 'no stale lemmaFallback badge on regular redirect');

  // Delayed Wiktionary senses arriving via onUpdate still redirect even if an earlier hit did not match.
  configureCore({ ...coreConfig, lookupCache: { get: () => null, set: () => {} } });
  let sendLateWikt = false;
  routes.json.unshift([
    (u) => u.hostname === 'api.datamuse.com' && u.pathname === '/words' && u.searchParams.get('sp') === 'blinked',
    () => [{ word: 'blinked', defs: ['v\tShut and open the eyes rapidly.'] }],
  ]);
  routes.json.unshift([
    (u) => u.hostname === 'en.wiktionary.org' && u.pathname === '/api/rest_v1/page/definition/blinked',
    async () => {
      while (!sendLateWikt) await sleep(20);
      return { en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'simple past and past participle of blink' }] }] };
    },
  ]);
  rest.blink = { en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To shut and open the eyes quickly.' }] }] };
  const lateUpdates = [];
  const lateSvc = new DictionaryService();
  const latePromise = lateSvc.lookup('blinked', 'zh', undefined, { onUpdate: (r) => lateUpdates.push(r) });
  await sleep(60);
  sendLateWikt = true;
  const blinked = await latePromise;
  assert.equal(blinked.word, 'blink', 'late Wiktionary form-of update redirects cleanly');

  // "tincture": collocation-only examples are stripped from both sense.examples and top-level
  // result.examples when covered by sense.collocations, and structural umbrella headings are dropped.
  rest.tincture = {
    en: [
      {
        partOfSpeech: 'Noun',
        language: 'English',
        definitions: [
          {
            definition: 'An alcoholic extract of a medicinal plant or drug.',
            examples: [
              '<b>tincture</b> of iodine; <b>tincture</b> of cannabis; <b>tincture</b> of opium',
              'He kept a small bottle of tincture in the cabinet.',
            ],
          },
          { definition: 'Scientific and alchemical senses.' },
          { definition: 'The quintessential spirit or essence of a substance.' },
        ],
      },
    ],
  };
  routes.json.unshift([
    (u) => u.hostname === 'en.wiktionary.org' && u.pathname === '/w/api.php' && u.searchParams.get('page') === 'tincture',
    () => ({
      parse: {
        wikitext: {
          '*': `==English==
===Noun===
{{en-noun|~}}

# {{lb|en|pharmacy}} An alcoholic extract of a medicinal plant or drug.
#: {{co|en|'''tincture''' of iodine;&emsp; '''tincture''' of cannabis;&emsp; '''tincture''' of opium}}
#: {{ux|en|He kept a small bottle of '''tincture''' in the cabinet.}}
# {{lb|en|heading|obsolete}} Scientific and alchemical senses.
## {{lb|en|alchemy}} The quintessential spirit or essence of a substance.
`,
        },
      },
    }),
  ]);
  const tinctRes = await new DictionaryService().lookup('tincture', 'zh', ['Wiktionary'], { skipEtymology: true });
  assert.ok(
    !tinctRes.definitions.some((d) => /Scientific and alchemical senses/i.test(d.meaning)),
    'umbrella heading is dropped from definitions',
  );
  const pharm = tinctRes.definitions.find((d) => /alcoholic extract/i.test(d.meaning));
  assert.ok(pharm, 'pharmacy sense stays');
  assert.deepEqual(plain(pharm.collocations), ['tincture of iodine', 'tincture of cannabis', 'tincture of opium']);
  assert.deepEqual(
    plain(pharm.examples),
    ['He kept a small bottle of tincture in the cabinet.'],
    'collocation-only example stripped from sense.examples while real sentence stays',
  );
  assert.ok(
    !(tinctRes.examples || []).some((e) => /tincture of iodine/i.test(e)),
    'collocation-only example stripped from top-level result.examples',
  );
  const alch = tinctRes.definitions.find((d) => /quintessential spirit/i.test(d.meaning));
  assert.ok(alch, 'sub-sense under dropped umbrella heading stays');
  assert.deepEqual(plain(alch.labels), ['obsolete', 'alchemy'], 'sub-sense inherits status label from parent heading');

  // Latin headwords with macrons (e.g. "tīnctūra") fall back automatically to the macron-stripped page ("tinctura").
  rest.tinctura = {
    la: [{ partOfSpeech: 'Noun', language: 'Latin', definitions: [{ definition: 'a dyeing, tinting' }] }],
  };
  const latinMacron = await new DictionaryService().lookup('tīnctūra', 'en', ['Wiktionary'], { skipEtymology: true, sourceLanguage: 'la' });
  assert.ok(
    latinMacron.definitions.some((d) => /dyeing/i.test(d.meaning)),
    'macron-marked Latin lookup tīnctūra falls back to tinctura definitions',
  );
  assert.equal(latinMacron.detectedLanguage, 'la');

  // GCIDE `<entity/` short codes (e.g. `<eum/` in Webster 1913's "preemptive") decode both in
  // the parser and on read from already-imported offline SQLite rows.
  {
    const { decodeGcideEntities, parseGcideCide } = fixture.exports;
    assert.equal(
      decodeGcideEntities('Of or pertaining to pre<eum/mption; having power to pre<eum/mpt; pre<eum/mpting.'),
      'Of or pertaining to preëmption; having power to preëmpt; preëmpting.',
    );
    assert.equal(
      decodeGcideEntities('<ldquo/y<rdquo/ <ae/ <AE/ <oe/ <deg/ <frac95/ <frac1x6000/ <cre/ <alpha/ <sigmat/'),
      '“y” æ Æ œ ° 9/5 1/6000 ˘ α ς',
    );
    const parsedGcide = parseGcideCide(
      '<p><ent>Preemptive</ent><hw>Pre*emp"tive</hw> <pos>a.</pos> <def>Of or pertaining to pre<eum/mption; see <i>pre<eum/mpt</i>.</def></p>',
    );
    assert.equal(parsedGcide.length, 1);
    assert.match(parsedGcide[0].definition, /^Of or pertaining to preëmption; see preëmpt\s*\.$/);
    configureCore({
      ...coreConfig,
      lookupCache: { get: () => null, set: () => {} },
      lookupOffline: async (w) =>
        w === 'preemptive'
          ? [{
              headword: 'Preemptive',
              language: 'en',
              pos: 'a',
              definition: 'Of or pertaining to pre<eum/mption; having power to pre<eum/mpt; pre<eum/mpting.',
              packId: 'webster-1913',
              packName: "Webster's Unabridged 1913 (GCIDE)",
            }]
          : [],
    });
    const preRes = await new DictionaryService().lookup('preemptive', 'zh', ['Wiktionary'], { skipEtymology: true });
    assert.ok(
      preRes.definitions.some((d) => d.meaning.includes('preëmption') && !d.meaning.includes('<eum/')),
      'already-imported GCIDE offline row decodes <eum/ on read',
    );
    configureCore({ ...coreConfig, lookupCache: { get: () => null, set: () => {} } });
  }

  // WordNet-backed language detection recognizes plain ASCII English lemmas like "paginate" without
  // hitting Google Translate, and an unconfirmed remote foreign guess ("ro") never synthesizes a
  // bogus "Romanian" language chip on English Free Dictionary senses while Wiktionary is in flight.
  {
    let translateHitsForPaginate = 0;
    routes.json.unshift([
      (u) => u.hostname === 'translate.googleapis.com' && u.searchParams.get('q') === 'paginate',
      () => {
        translateHitsForPaginate += 1;
        return [[['paginate', 'paginate']], null, 'ro'];
      },
    ]);
    const pagSvc = new DictionaryService();
    const pagLang = await pagSvc.detectLanguage('paginate');
    assert.equal(pagLang, 'en', 'paginate is detected locally as English via WordNet');
    assert.equal(translateHitsForPaginate, 0, 'WordNet-known word skips remote language detection');

    // Simulate a non-WordNet word misdetected as Romanian while Free Dictionary answers fast and
    // Wiktionary arrives slightly later with [en, it, la, es].
    let releaseWikt = false;
    routes.json.unshift(
      [
        (u) => u.hostname === 'api.dictionaryapi.dev' && u.pathname.endsWith('/repaginate'),
        () => [{ word: 'repaginate', meanings: [{ partOfSpeech: 'verb', definitions: [{ definition: 'To paginate again.' }] }] }],
      ],
      [
        (u) => u.hostname === 'en.wiktionary.org' && u.pathname === '/api/rest_v1/page/definition/repaginate',
        async () => {
          while (!releaseWikt) await sleep(20);
          return {
            en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To number pages anew.' }] }],
            it: [{ partOfSpeech: 'Verb', language: 'Italian', definitions: [{ definition: 'inflection of ripaginare' }] }],
          };
        },
      ],
    );
    const repagSvc = new DictionaryService();
    repagSvc.detectSourceLanguage = async () => 'ro';
    const repagUpdates = [];
    const repagFirst = await repagSvc.lookup('repaginate', 'zh', ['Free Dictionary API', 'Wiktionary'], {
      skipEtymology: true,
      onUpdate: (r) => repagUpdates.push(r),
    });
    assert.equal(repagFirst.detectedLanguage, 'en', 'interim English Free Dictionary senses do not claim Romanian');
    assert.ok(!(repagFirst.languages || []).some((l) => l.code === 'ro'), 'no bogus Romanian language chip on first paint');
    releaseWikt = true;
    await sleep(300);
    const repagFinal = repagUpdates[repagUpdates.length - 1] || repagFirst;
    assert.deepEqual(
      plain(repagFinal.languages),
      [{ code: 'en', name: 'English', current: true }, { code: 'it', name: 'Italian' }],
      'final language chips match Wiktionary without Romanian',
    );
  }

  // Explicit language-chip switch (assimilate -> Interlingua) stays on "assimilate" with the same
  // language bar instead of redirecting to "assimilar", and returns promptly even when wikitext lags.
  {
    rest.assimilate = {
      en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To absorb into a group or system.' }] }],
      ia: [{ partOfSpeech: 'Participle', language: 'Interlingua', definitions: [{ definition: 'past participle of <a href="/wiki/assimilar">assimilar</a>' }] }],
      it: [{ partOfSpeech: 'Verb', language: 'Italian', definitions: [
        { definition: 'inflection of assimilare:' },
        { definition: 'second-person plural present indicative' },
        { definition: 'second-person plural imperative' },
      ] }],
      la: [{ partOfSpeech: 'Verb', language: 'Latin', definitions: [{ definition: 'second-person plural present active imperative of assimilo' }] }],
    };
    rest.assimilar = {
      ca: [{ partOfSpeech: 'Verb', language: 'Catalan', definitions: [{ definition: 'to assimilate' }] }],
      ia: [{ partOfSpeech: 'Verb', language: 'Interlingua', definitions: [{ definition: 'to assimilate' }] }],
      pt: [{ partOfSpeech: 'Verb', language: 'Portuguese', definitions: [{ definition: 'to assimilate' }] }],
    };
    routes.json.unshift([
      (u) => u.hostname === 'en.wiktionary.org' && u.pathname === '/w/api.php' && u.searchParams.get('page') === 'assimilate',
      async () => {
        await sleep(1400);
        return { parse: { wikitext: { '*': '==English==\n===Verb===\n# To absorb.\n==Interlingua==\n===Participle===\n# {{past participle of|ia|assimilar}}\n' } } };
      },
    ]);
    const assimSvc = new DictionaryService();
    const assimEn = await assimSvc.lookup('assimilate', 'zh', ['Wiktionary'], { skipEtymology: true });
    assert.equal(assimEn.word, 'assimilate');
    assert.deepEqual(
      plain((assimEn.languages || []).map((l) => l.code)),
      ['en', 'ia', 'it', 'la'],
    );
    const tSwitch = Date.now();
    const assimIa = await assimSvc.lookup('assimilate', 'zh', ['Wiktionary'], {
      skipEtymology: true,
      sourceLanguage: 'ia',
    });
    const switchMs = Date.now() - tSwitch;
    assert.equal(assimIa.word, 'assimilate', 'clicking Interlingua stays on assimilate instead of jumping to assimilar');
    assert.equal(assimIa.detectedLanguage, 'ia');
    assert.match(assimIa.definitions[0].meaning, /past participle of.*assimilar/i);
    assert.deepEqual(
      plain((assimIa.languages || []).map((l) => ({ code: l.code, current: !!l.current }))),
      [
        { code: 'en', current: false },
        { code: 'ia', current: true },
        { code: 'it', current: false },
        { code: 'la', current: false },
      ],
      'language bar stays identical with Interlingua active',
    );
    assert.ok(switchMs < 600, `language-chip switch returns promptly (${switchMs}ms) without waiting on slow wikitext`);
    const assimIt = await assimSvc.lookup('assimilate', 'zh', ['Wiktionary'], {
      skipEtymology: true,
      sourceLanguage: 'it',
    });
    assert.equal(assimIt.word, 'assimilate');
    assert.match(assimIt.definitions[0].meaning, /inflection of assimilare:/i, 'parent inflection heading stays above its sub-senses');
  }

  // Translation provider fixes: Youdao `from` mapping, DeepL Pro/Free endpoint + omitted auto source_lang + uppercased target_lang,
  // and updateSignature coverage of synonyms/antonyms/collocations/examples & senses beyond 6.
  {
    const txCalls = [];
    const txSvc = new DictionaryService();
    txSvc.setYoudaoCredentials('yd-key', 'yd-secret');
    txSvc.getYoudaoData = async (_text, from, to) => {
      txCalls.push({ provider: 'youdao', from, to });
      return { word: _text, definitions: [], translations: [{ language: to, text: 'ok' }] };
    };
    await txSvc.translateWithProvider('youdao', 'hello', 'zh', 'en');
    await txSvc.translateWithProvider('youdao', 'bonjour', 'en', 'fr');
    await txSvc.translateWithProvider('youdao', 'hallo', 'zh-TW', 'de');
    await txSvc.translateWithProvider('youdao', 'world', 'en', 'auto');
    assert.deepEqual(
      txCalls,
      [
        { provider: 'youdao', from: 'en', to: 'zh-CHS' },
        { provider: 'youdao', from: 'fr', to: 'en' },
        { provider: 'youdao', from: 'de', to: 'zh-CHT' },
        { provider: 'youdao', from: 'auto', to: 'en' },
      ],
      'Youdao maps en/fr/de/auto properly instead of defaulting to zh-CHS',
    );

    const deeplCalls = [];
    txSvc.request = async (url, init) => {
      deeplCalls.push({ url, body: String(init?.body || '') });
      return { translations: [{ text: 'translated', detected_source_language: 'FR' }] };
    };
    txSvc.setDeepLApiKey('free-key:fx');
    await txSvc.translateWithProvider('deepl', 'bonjour', 'en', 'auto');
    txSvc.setDeepLApiKey('pro-key-no-fx');
    await txSvc.translateWithProvider('deepl', 'hello', 'zh', 'en');
    assert.equal(deeplCalls[0].url, 'https://api-free.deepl.com/v2/translate', ':fx key uses api-free.deepl.com');
    assert.match(deeplCalls[0].body, /target_lang=EN-US/, 'en target_lang uppercased to EN-US');
    assert.ok(!/source_lang=/.test(deeplCalls[0].body), 'auto source_lang omitted for DeepL');
    assert.equal(deeplCalls[1].url, 'https://api.deepl.com/v2/translate', 'Pro key uses api.deepl.com');
    assert.match(deeplCalls[1].body, /target_lang=ZH/, 'zh target_lang uppercased to ZH');
    assert.match(deeplCalls[1].body, /source_lang=EN/, 'en source_lang uppercased to EN');

    // updateSignature reflects late synonyms/collocations/examples and sense #7+.
    const baseDefs = Array.from({ length: 8 }, (_, i) => ({
      partOfSpeech: 'noun',
      meaning: `Sense ${i + 1}.`,
      source: 'Wiktionary',
    }));
    const r0 = { word: 'w', definitions: baseDefs, translations: [], examples: [], sources: [] };
    const rLateSense7 = {
      ...r0,
      definitions: baseDefs.map((d, i) => (i === 7 ? { ...d, labels: ['alchemy'] } : d)),
    };
    const rLateColl = {
      ...r0,
      definitions: baseDefs.map((d, i) => (i === 0 ? { ...d, collocations: ['tincture of iodine'] } : d)),
    };
    const rLateSyn = { ...r0, synonyms: ['tint'] };
    assert.notEqual(txSvc.updateSignature(r0), txSvc.updateSignature(rLateSense7), 'updateSignature catches sense #7+ changes');
    assert.notEqual(txSvc.updateSignature(r0), txSvc.updateSignature(rLateColl), 'updateSignature catches collocation enrichment');
    assert.notEqual(txSvc.updateSignature(r0), txSvc.updateSignature(rLateSyn), 'updateSignature catches top-level synonyms');
  }

  // WikipediaService.cache is LRU-capped at 100 entries.
  {
    const { WikipediaService } = fixture.exports;
    const wiki = new WikipediaService();
    wiki.request = async (url) => {
      const slug = decodeURIComponent(url.split('/').pop() || '');
      return { title: slug, extract: `Summary for ${slug}`, pageid: 1 };
    };
    for (let i = 0; i < 120; i++) {
      await wiki.search(`term_${i}`, 'en');
    }
    const stats = wiki.getCacheStats();
    assert.equal(stats.size, 100, 'WikipediaService cache stays capped at 100 entries');
    assert.ok(!stats.entries.includes('term_0_en_5'), 'oldest entry evicted');
    assert.ok(stats.entries.includes('term_119_en_5'), 'newest entry retained');
  }

  // Lowercase word ("sufi") whose English entry lives on the capitalised Wiktionary page ("Sufi")
  // while lowercase "sufi" has only non-English sections (da/fr): English stays first on default
  // lookup, remains in the language chips after switching to Danish, and self-heals stale cache.
  {
    const sufiStore = new Map();
    sufiStore.set('src-bucket:v3:sufi', {
      value: {
        v: 3,
        sources: {
          'wiktionary:sufi': {
            status: 'ok',
            ts: Date.now(),
            data: {
              definitions: [{ partOfSpeech: 'noun', meaning: 'Sufi', source: 'Wiktionary' }],
              actualLanguage: 'da',
              languages: [{ code: 'da', name: 'Danish', current: true }, { code: 'fr', name: 'French' }],
            },
          },
        },
      },
      savedAt: Date.now(),
    });
    configureCore({
      ...coreConfig,
      lookupCache: {
        get: (k) => sufiStore.get(k) || null,
        set: (k, value, savedAt) => sufiStore.set(k, { value, savedAt }),
      },
    });
    rest.sufi = {
      da: [{ partOfSpeech: 'Noun', language: 'Danish', definitions: [{ definition: 'Sufi' }] }],
      fr: [{ partOfSpeech: 'Noun', language: 'French', definitions: [{ definition: 'alternative spelling of soufi' }] }],
    };
    rest.Sufi = {
      en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'A practitioner of Sufism.' }] }],
    };
    const sufiSvc = new DictionaryService();
    const sufiEn = await sufiSvc.lookup('sufi', 'zh');
    assert.equal(sufiEn.detectedLanguage, 'en', 'sufi opens English from capitalised Sufi even after stale cache');
    assert.ok(sufiEn.definitions.some((d) => /practitioner of Sufism/i.test(d.meaning)), 'sufi shows English sense');
    assert.deepEqual(plain((sufiEn.languages || []).map((l) => l.code)), ['en', 'da', 'fr'], 'sufi keeps English + foreign badges');
    const sufiDa = await sufiSvc.lookup('sufi', 'zh', undefined, { sourceLanguage: 'da' });
    assert.equal(sufiDa.detectedLanguage, 'da', 'switching sufi to Danish opens Danish');
    assert.deepEqual(plain((sufiDa.languages || []).map((l) => l.code)), ['en', 'da', 'fr'], 'English badge stays available after switching to Danish');
    // A foreign word ("maison") whose capitalised page only has an English Proper noun surname must stay French.
    rest.maison = {
      fr: [{ partOfSpeech: 'Noun', language: 'French', definitions: [{ definition: 'house' }] }],
    };
    rest.Maison = {
      en: [{ partOfSpeech: 'Proper noun', language: 'English', definitions: [{ definition: 'A surname.' }] }],
    };
    const maisonRes = await sufiSvc.lookup('maison', 'zh');
    assert.equal(maisonRes.detectedLanguage, 'fr', 'maison stays French and ignores Proper-noun-only English surname');
    assert.ok(!(maisonRes.languages || []).some((l) => l.code === 'en'), 'maison does not add spurious English badge');
  }

  // A misspelled word must return "Did you mean …" promptly with pendingDefinitions=false even when
  // Kaikki and Wiktionary opensearch stall for seconds (never freeze behind a loading spinner).
  {
    const slowMissRoutes = {
      json: [
        [(u) => u.hostname === 'api.datamuse.com' && u.pathname === '/sug', () => [{ word: 'bipartisan' }, { word: 'bipartizan' }]],
        [
          (u) => u.hostname === 'en.wiktionary.org' && u.pathname === '/w/api.php' && u.searchParams.get('action') === 'opensearch',
          async () => {
            await sleep(2500);
            return ['bipartizann', ['bipartisan'], [''], ['']];
          },
        ],
        [(u) => u.hostname === 'translate.googleapis.com', () => [[['bipartizann', 'bipartizann', null, null, 1]], null, 'en']],
      ],
      text: [
        [
          (u) => u.hostname === 'kaikki.org',
          async () => {
            await sleep(4000);
            throw notFound();
          },
        ],
      ],
    };
    configureCore({
      ...coreConfig,
      http: {
        requestJson: async (url) => {
          for (const [test, answer] of slowMissRoutes.json) if (test(new URL(url))) return answer(new URL(url));
          throw notFound();
        },
        requestText: async (url) => {
          for (const [test, answer] of slowMissRoutes.text) if (test(new URL(url))) return { ok: true, status: 200, text: await answer(new URL(url)) };
          return { ok: false, status: 404, text: '' };
        },
        requestBytes: async () => ({ ok: false, status: 404, bytes: new Uint8Array(), contentType: '' }),
      },
      lookupCache: { get: () => null, set: () => {} },
    });
    const t0 = Date.now();
    const missRes = await new DictionaryService().lookup('bipartizann', 'zh');
    const elapsed = Date.now() - t0;
    assert.equal(missRes.metadata.pendingDefinitions, false, 'not-found result clears pendingDefinitions immediately');
    assert.equal(missRes.metadata.suggestions[0], 'bipartisan', 'returns closest spelling suggestion');
    assert.ok(elapsed < 1500, `misspelled word must not block on slow Kaikki/opensearch (${elapsed}ms)`);
  }

  // Inflected form redirected via lemma fallback ("reconciles" -> "reconcile") must neither block on
  // slow Kaikki nor emit streaming etymology updates under the raw inflected headword, and fast
  // etymology sources (Wiktionary) must stream before slow Etymonline finishes.
  {
    configureCore({
      ...coreConfig,
      http: {
        requestJson: async (url) => {
          const u = new URL(url);
          if (u.hostname === 'api.dictionaryapi.dev') {
            const w = decodeURIComponent(u.pathname.split('/').pop());
            if (w === 'reconciles' || w === 'reconcile') {
              return [{ word: 'reconcile', meanings: [{ partOfSpeech: 'verb', definitions: [{ definition: 'To restore friendly relations.' }] }] }];
            }
          }
          if (u.hostname === 'en.wiktionary.org' && u.pathname.startsWith('/api/rest_v1/page/definition/reconcile') && !u.pathname.endsWith('reconciles')) {
            return { en: [{ partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To restore a friendly relationship.' }] }] };
          }
          if (u.hostname === 'en.wiktionary.org' && u.pathname === '/w/api.php' && u.searchParams.get('page') === 'reconcile') {
            return { parse: { wikitext: { '*': '==English==\n===Etymology===\nFrom Middle English reconcilen, from Latin reconcilio.\n===Verb===\n# To restore a friendly relationship.' } } };
          }
          if (u.hostname === 'translate.googleapis.com') return [[['调和', u.searchParams.get('q') || '', null, null, 1]], null, 'en'];
          throw notFound();
        },
        requestText: async (url) => {
          const u = new URL(url);
          if (u.hostname === 'kaikki.org') {
            await sleep(4000);
            return { ok: false, status: 404, text: '' };
          }
          if (u.hostname === 'www.etymonline.com') {
            await sleep(1400);
            return { ok: false, status: 404, text: '' };
          }
          return { ok: false, status: 404, text: '' };
        },
        requestBytes: async () => ({ ok: false, status: 404, bytes: new Uint8Array(), contentType: '' }),
      },
      lookupCache: { get: () => null, set: () => {} },
    });
    const t0 = Date.now();
    const streamedUpdates = [];
    const recRes = await new DictionaryService().lookup('reconciles', 'zh', undefined, {
      onUpdate: (u) => streamedUpdates.push({ dt: Date.now() - t0, word: u.word, formFrom: u.metadata?.formFrom, ety: u.etymology || '', pendEty: u.metadata?.pendingEtymology }),
    });
    const retMs = Date.now() - t0;
    assert.equal(recRes.word, 'reconcile', 'reconciles redirects to reconcile');
    assert.equal(recRes.metadata.formFrom, 'reconciles', 'keeps formFrom=reconciles');
    assert.ok(retMs < 1500, `reconciles -> reconcile redirect must not block on slow Kaikki (${retMs}ms)`);
    let firstEty = recRes.etymology ? { dt: retMs, word: recRes.word, formFrom: recRes.metadata?.formFrom, ety: recRes.etymology } : null;
    for (let i = 0; i < 30 && !firstEty; i += 1) {
      firstEty = streamedUpdates.find((u) => /Latin reconcilio/i.test(u.ety)) || null;
      if (!firstEty) await sleep(50);
    }
    assert.ok(firstEty, 'Wiktionary etymology streams for reconcile');
    assert.equal(firstEty.word, 'reconcile', 'streaming etymology update keeps lemma headword reconcile');
    assert.equal(firstEty.formFrom, 'reconciles', 'streaming etymology update preserves formFrom');
    assert.ok(firstEty.dt < 1200, `fast Wiktionary etymology must stream before 1400ms Etymonline finishes (${firstEty.dt}ms)`);
  }

  // Raw English words must never stall behind slow wikitext (~500ms) or a hanging Kaikki check (4000ms):
  // - "friar" (REST 180ms, wikitext 500ms) paints both FreeDict and Wiktionary REST on first paint < 900ms;
  // - "probation" (even if Wiktionary REST is slow/404, unruled) still returns FreeDict < 900ms without
  //   blocking on the 4000ms Kaikki check.
  {
    configureCore({
      ...coreConfig,
      http: {
        requestJson: async (url) => {
          const u = new URL(url);
          if (u.hostname === 'api.dictionaryapi.dev') {
            const w = decodeURIComponent(u.pathname.split('/').pop());
            if (w === 'friar' || w === 'probation') {
              await sleep(120);
              return [{ word: w, meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: `FreeDict sense for ${w}.` }] }] }];
            }
          }
          if (u.hostname === 'en.wiktionary.org' && u.pathname.startsWith('/api/rest_v1/page/definition/')) {
            const w = decodeURIComponent(u.pathname.split('/').pop());
            if (w === 'friar') {
              await sleep(180);
              return { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'Wiktionary sense for friar.' }] }] };
            }
            if (w === 'probation') {
              await sleep(1200);
              return { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'Wiktionary sense for probation.' }] }] };
            }
          }
          if (u.hostname === 'en.wiktionary.org' && u.pathname === '/w/api.php') {
            await sleep(500);
            return { parse: { wikitext: { '*': '==English==\n===Etymology===\nFrom Old French.\n===Noun===\n# A sense.' } } };
          }
          if (u.hostname === 'translate.googleapis.com') return [[['修士', u.searchParams.get('q') || '', null, null, 1]], null, 'en'];
          throw notFound();
        },
        requestText: async (url) => {
          const u = new URL(url);
          if (u.hostname === 'kaikki.org') {
            await sleep(4000);
            return { ok: false, status: 404, text: '' };
          }
          return { ok: false, status: 404, text: '' };
        },
        requestBytes: async () => ({ ok: false, status: 404, bytes: new Uint8Array(), contentType: '' }),
      },
      lookupCache: { get: () => null, set: () => {} },
    });
    for (const [rawWord, expectWiktFirst] of [['friar', true], ['probation', false]]) {
      const t0 = Date.now();
      let firstPaintMs = 0;
      const res = await new DictionaryService().lookup(rawWord, 'zh', undefined, {
        onUpdate: (u) => {
          if (!firstPaintMs && (u.definitions || []).some((d) => d.source === 'Wiktionary' || d.source === 'Free Dictionary API')) {
            firstPaintMs = Date.now() - t0;
          }
        },
      });
      const retMs = Date.now() - t0;
      assert.equal(res.word, rawWord);
      if (expectWiktFirst) {
        assert.ok(res.definitions.some((d) => d.source === 'Wiktionary'), `${rawWord} includes Wiktionary REST senses on first paint`);
      } else {
        assert.ok(res.definitions.some((d) => d.source === 'Free Dictionary API'), `${rawWord} paints FreeDict without waiting on slow Wiktionary/Kaikki`);
      }
      assert.ok(retMs < 900, `raw word "${rawWord}" must not stall behind slow wikitext/Kaikki (${retMs}ms)`);
      assert.ok((firstPaintMs || retMs) < 900, `raw word "${rawWord}" first paint stays snappy (${firstPaintMs || retMs}ms)`);
    }
  }

  // Built-in offline Easter egg for "phevere" regardless of letter case.
  configureCore({
    ...coreConfig,
    http: {
      requestJson: async () => { throw new Error('Easter egg must stay offline'); },
      requestText: async () => { throw new Error('Easter egg must stay offline'); },
      requestBytes: async () => { throw new Error('Easter egg must stay offline'); },
    },
  });
  for (const variant of ['phevere', 'Phevere', 'PHEVERE']) {
    const eggZh = await new DictionaryService().lookup(variant, 'zh');
    assert.equal(eggZh.word, 'Phevere');
    assert.equal(eggZh.metadata.easterEgg, true);
    assert.equal(eggZh.metadata.pendingEtymology, false);
    assert.equal(eggZh.metadata.pendingTranslation, false);
    assert.equal(eggZh.metadata.pendingPronunciation, false);
    assert.ok(eggZh.definitions.length >= 2 && eggZh.definitions.every((d) => d.source === 'Phevere'));
    assert.ok(eggZh.etymology && /fever/i.test(eggZh.etymology));
    assert.ok(eggZh.pronunciations && eggZh.pronunciations.length === 2);
    assert.ok(eggZh.translations.length === 1 && /词热/.test(eggZh.translations[0].text));
  }
  const eggEn = await new DictionaryService().lookup('phevere', 'en');
  assert.equal(eggEn.word, 'Phevere');
  assert.equal(eggEn.language, 'en');
  assert.equal(eggEn.translations.length, 0);

  console.log('Lookup entry passed: "Did you mean" stays through later updates; "etc.", "e.g." and "C++" open as typed; "hello,", "no." and "it." open hello, no and it; "i.e." opens in English and in Italian on request; derived forms redirect cleanly.');
  // The service keeps safety-net timers for lookups; they would hold the process open.
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
