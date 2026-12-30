/**
 * Forms and spellings of other words (packages/core/src/form-of.ts) and the facts in the Forms
 * section (inflections.ts), offline, on trimmed kaikki.org pages in scripts/fixtures/inflections.
 *
 * "gleaned", "paparazzi", "vicissitudes", "children", "went" and "idiosyncracy" are forms of
 * another word; "glasses", "data", "arms", "news" and "is" have meanings of their own. The Forms
 * of paparazzo list paparazzi and drop paparazzos; paparazzi, being a plural, gets no plural.
 *
 * Run: node scripts/test-word-forms.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const coreDir = path.join(__dirname, '..', 'packages', 'core', 'src');
const cache = new Map();

/** Load a core TS module and the core modules it imports, transpiled to CommonJS. */
function load(name) {
  const base = path.join(coreDir, name.replace(/^\.\//, ''));
  const file = fs.existsSync(base + '.ts') ? base + '.ts' : path.join(base, 'index.ts');
  if (cache.has(file)) return cache.get(file).exports;
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  cache.set(file, mod);
  new Function('module', 'exports', 'require', js)(mod, mod.exports, (dep) => (dep.startsWith('.') ? load(path.relative(coreDir, path.resolve(path.dirname(file), dep))) : require(dep)));
  return mod.exports;
}

const fo = load('form-of');
const { fetchInflections, inflectionsFromKaikki, selectInflections, weighForms } = load('inflections');
const { inflectionsHtml, didYouMeanHtml } = load('lexicon-parts');

/** A notebook in sql.js with the reported rows, run through the v2 forms migration (vocab-sync.ts). */
async function savedNotebook(http) {
  const esbuild = require('esbuild');
  const initSqlJs = require('sql.js');
  const bundle = esbuild.buildSync({
    stdin: {
      contents: `
        export { configureCore } from './src/runtime';
        export { addVocab, reviewVocab, findByLemma, updateVocabNote, registerHeadwordResolver } from './src/vocab-store';
        export { resolveFormOf } from './src/form-of';
        export { foldStoredForms, resolveStoredForms } from './src/vocab-sync';
        export { VOCAB_SCHEMA_SQL } from './src/schema';
      `,
      resolveDir: path.join(__dirname, '..', 'packages', 'core'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    // Without the lemmatizer, as on the phone.
    external: ['wink-lemmatizer'],
    loader: { '.json': 'json' },
  }).outputFiles[0].text;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', bundle)(mod, mod.exports, (d) => {
    if (d === 'wink-lemmatizer') throw new Error('not on the phone');
    return require(d);
  });
  const core = mod.exports;
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  for (const stmt of core.VOCAB_SCHEMA_SQL.split(';')) if (stmt.trim()) db.run(stmt);
  const queryAll = async (sql, params = []) => {
    const st = db.prepare(sql);
    try {
      st.bind(params);
      const out = [];
      while (st.step()) out.push(st.getAsObject());
      return out;
    } finally {
      st.free();
    }
  };
  let n = 0;
  core.configureCore({
    http,
    sha256Hex: () => '',
    vocabDb: { ready: async () => {}, initError: () => null, queryAll, queryOne: async (q, p) => (await queryAll(q, p))[0] || null, runWrite: async (q, p = []) => db.run(q, p) },
    deviceName: () => 'test',
    newId: () => `id-${String(++n).padStart(3, '0')}`,
  });
  const add = (lemma, definition, extra = {}) => core.addVocab({ lemma, definition, sourceLang: 'en', ...extra });
  const vicPlural = await add('vicissitudes', "Regular change or succession from one thing to another, or one part of a cycle to the next; alternation; mutual succession; interchange.\n(often in the plural) A change, especially in one's life or fortunes.", { createdAt: 1000 });
  await core.updateVocabNote(vicPlural.id, 'from Middlemarch');
  const vic = await add('vicissitude', "Regular change or succession from one thing to another, or one part of a cycle to the next; alternation; mutual succession; interchange; variability.\nA change, especially in one's life or fortunes.", { createdAt: 5000 });
  for (let i = 0; i < 3; i++) await core.reviewVocab(vic.id, 3, 10_000 + i);
  const gleaned = await add('gleaned', 'To collect (grain, grapes, etc.) left behind after the main harvest or gathering.', { reading: 'US /ɡlind/' });
  await core.reviewVocab(gleaned.id, 3, 20_000);
  await add('paparazzi', 'plural of paparazzo\nAlternative form of paparazzo.');
  await add('paparazzo', 'A freelance photographer who sells photographs of celebrities to the media.');
  const idio = await add(
    'idiosyncracy',
    '↑ “ idiosyncracy ”, in Dictionary.com Unabridged , Dictionary.com, LLC , 1995–present.\n↑ “idiosyncracy”, in The American Heritage Dictionary of the English Language , 4th edition, Boston, Mass. : Houghton Mifflin , 2000 , →ISBN .',
    { createdAt: 2000 },
  );
  await core.reviewVocab(idio.id, 4, 30_000);
  await add('idiosyncrasy', 'A behavior or way of thinking that is characteristic of a person or a group.', { createdAt: 9000 });
  await add('glasses', 'Spectacles, frames bearing two lenses worn in front of the eyes.');
  await add('lobotomized', 'simple past and past participle of lobotomize');
  // grenade, studied and due, beside "grenades" saved as a verb with a sense of its own and more reviews.
  const grenade = await add('grenade', 'A small explosive device, often designed to be thrown by hand.', { partOfSpeech: 'noun', reading: '/ɡɹəˈneɪd/' });
  await core.reviewVocab(grenade.id, 3, 40_000);
  const grenades = await add('grenades', '(motor racing, slang, intransitive) Of an engine: to be violently wrecked.', { partOfSpeech: 'verb', note: 'heard at the race' });
  for (let i = 0; i < 3; i++) await core.reviewVocab(grenades.id, 3, 41_000 + i);
  db.run(`UPDATE vocab SET review_due = NULL WHERE id = ?`, [grenades.id]);
  const grenadeDue = (await core.findByLemma('grenade')).reviewDue;
  db.run(`INSERT INTO book_words (lemma, reps, updated_at) VALUES ('gleaned', 2, 1)`);
  db.run(`INSERT INTO user_books (book_id, title, words, created_at, updated_at) VALUES ('u1', 'Reading', '["gleaned","glean","paparazzi"]', 1, 1)`);

  // Offline: the references go, and what the saved data decides is folded.
  await core.foldStoredForms(50_000);
  assert.ok(await core.findByLemma('lobotomize'), '"simple past of lobotomize", a regular ending: decided offline');
  const vicOne = await core.findByLemma('vicissitude');
  assert.equal(await core.findByLemma('vicissitudes'), null, 'merged into the saved singular it shares a meaning with');
  assert.equal(vicOne.createdAt, 1000, 'the earlier save date');
  assert.ok(vicOne.reps >= 3, 'the more studied schedule');
  assert.equal(vicOne.note, 'from Middlemarch');
  assert.equal((await core.findByLemma('idiosyncracy')).definition || '', '', 'reference lines are not a meaning');
  assert.ok(await core.findByLemma('gleaned'), 'past forms need the network unless the saved senses say so');

  // Online, through the fake kaikki pages.
  await core.resolveStoredForms(http, { pauseMs: 0 });
  const glean = await core.findByLemma('glean');
  assert.ok(glean && !(await core.findByLemma('gleaned')));
  assert.equal(glean.definition, 'To collect (grain, grapes, etc.) left behind after the main harvest or gathering.', "glean's own senses, saved with gleaned, stay");
  assert.ok(!glean.reading, "gleaned's IPA is not glean's");
  assert.ok(glean.reps >= 1);
  assert.ok(await core.findByLemma('paparazzo') && !(await core.findByLemma('paparazzi')));
  const idioOne = await core.findByLemma('idiosyncrasy');
  assert.ok(idioOne && !(await core.findByLemma('idiosyncracy')));
  assert.equal(idioOne.createdAt, 2000);
  assert.equal(idioOne.definition, 'A behavior or way of thinking that is characteristic of a person or a group.');
  assert.ok(idioOne.reps >= 1, "the misspelling's review comes along");
  assert.ok(await core.findByLemma('glasses'), 'glasses are spectacles');
  // The saved lemma's row keeps its part of speech and IPA, takes the form's own sense and note,
  // the more studied schedule, and a due date even though that row had none.
  const grenadeOne = await core.findByLemma('grenade');
  assert.ok(grenadeOne && !(await core.findByLemma('grenades')));
  assert.equal(grenadeOne.partOfSpeech, 'noun');
  assert.equal(grenadeOne.reading, '/ɡɹəˈneɪd/');
  assert.equal(
    grenadeOne.definition,
    'A small explosive device, often designed to be thrown by hand.\n(motor racing, slang, intransitive) Of an engine: to be violently wrecked.',
  );
  assert.equal(grenadeOne.note, 'heard at the race');
  assert.ok(grenadeOne.reps >= 3, "grenades' schedule, the more studied");
  assert.equal(grenadeOne.reviewDue, grenadeDue, 'no due date is lost');

  const history = await queryAll(`SELECT lemma FROM answer_history ORDER BY answered_at`);
  assert.ok(!history.some((h) => ['gleaned', 'idiosyncracy', 'vicissitudes'].includes(h.lemma)), 'answers point at the new word');
  assert.ok(history.some((h) => h.lemma === 'glean'));
  assert.deepEqual(await queryAll(`SELECT lemma, reps FROM book_words`), [{ lemma: 'glean', reps: 2 }]);
  assert.deepEqual(JSON.parse((await queryAll(`SELECT words FROM user_books`))[0].words), ['glean', 'paparazzo']);
  const ids = new Set((await queryAll(`SELECT id FROM vocab`)).map((r) => r.id));
  const tombs = (await queryAll(`SELECT id FROM vocab_deleted`)).map((r) => r.id);
  assert.equal(tombs.length, 4, 'vicissitudes, paparazzi, idiosyncracy and grenades leave tombstones for sync');
  assert.ok(tombs.every((id) => !ids.has(id)));

  // The passes ask only about words not asked before.
  assert.equal(await core.foldStoredForms(60_000), 0);
  assert.equal(await core.resolveStoredForms(http, { pauseMs: 0 }), 0);

  // A save from a lookup stores the word the lookup opens, even before the page turned to it.
  core.registerHeadwordResolver((w) => core.resolveFormOf(http, w).then((l) => l || w));
  const goose = await core.addVocab({ lemma: 'geese', definition: 'plural of goose', reading: '/ɡiːs/', sourceLang: 'en', resolveForm: true });
  assert.equal(goose.lemma, 'goose');
  assert.ok(!goose.reading, "geese's IPA is not goose's");
  assert.ok(!goose.definition, '"plural of goose" is not a meaning; the lookup fills goose in');
  // When the check cannot answer, a form saved beside its saved lemma still folds at once.
  core.registerHeadwordResolver(() => Promise.reject(new Error('offline')));
  await add('berry', 'A small succulent fruit.');
  const berries = await core.addVocab({ lemma: 'berries', definition: 'plural of berry', sourceLang: 'en', resolveForm: true });
  assert.equal(berries.lemma, 'berry', 'the fold after the save');
  assert.equal(await core.findByLemma('berries'), null);
  // An import is saved as it comes.
  assert.equal((await core.addVocab({ lemma: 'mice', definition: 'plural of mouse', sourceLang: 'en' })).lemma, 'mice');

  // Datamuse down: "teeth" (tooth or teethe) gets no answer rather than staying itself, so it is
  // not noted as checked, and the next run, with the frequencies back, folds it into tooth.
  const noFreq = {
    ...http,
    requestJson: async (url) => {
      if (/md=f/.test(url)) throw new Error('offline');
      return http.requestJson(url);
    },
  };
  await add('teeth', '');
  await assert.rejects(core.resolveFormOf(noFreq, 'teeth'), (err) => err.code === 'NO_FREQUENCY');
  await core.resolveStoredForms(noFreq, { pauseMs: 0 });
  assert.ok(await core.findByLemma('teeth'), 'teeth stays saved while the frequencies are missing');
  const checked = await queryAll(`SELECT value FROM sync_state WHERE key = 'lemma-forms-checked-v2'`);
  assert.ok(!JSON.parse(checked[0].value).includes('teeth'), 'and is not marked checked');
  await core.resolveStoredForms(http, { pauseMs: 0 });
  assert.ok(!(await core.findByLemma('teeth')) && (await core.findByLemma('tooth')), 'a later run folds it');
}

const page = (w) => fs.readFileSync(path.join(__dirname, 'fixtures', 'inflections', `en-${w}.jsonl`), 'utf8');
const rows = (table) => Object.fromEntries(table.rows.map((r) => [r.label, r.forms]));

// Two lemmas: the one far more common wins ("childer" is dialectal); two common ones stay ambiguous.
const freq = new Map([
  ['child', 180.9], ['childer', 0.027], ['ax', 1.2], ['axe', 3.3], ['axis', 23.7], ['be', 2600], ['wer', 0.05], ['tooth', 30], ['teethe', 0.3], ['run', 300], ['rin', 0.01],
]);
assert.equal(fo.dominantLemma(['child', 'childer'], freq), 'child');
assert.equal(fo.dominantLemma(['axe', 'axis'], freq), null);
assert.equal(fo.dominantLemma(['child', 'unknown'], freq), null, 'a lemma without a frequency decides nothing');
assert.equal(fo.dominantLemma(['ax', 'axe', 'axis'], freq, [['ax', 'axe'], ['axis']]), null, '"ax and axe" is one lemma beside axis');

// Which forms get a line of their own above the entry ("ran /ræn/ · past tense of run"), as the
// Oxford Advanced Learner's Dictionary gives them a short entry: its searches of 2026-11-04.
{
  const own = ['ran:run', 'mice:mouse', 'men:man', 'taught:teach', 'better:good', 'worse:bad', 'geese:goose', 'teeth:tooth',
    'was:be', 'were:be', 'been:be', 'went:go', 'is:be', 'had:have', 'did:do', 'has:have', 'knives:knife', 'wolves:wolf',
    'leaves:leaf', 'lives:life', 'feet:foot', 'swam:swim', 'sung:sing', 'bought:buy', 'lying:lie', 'wrote:write',
    'caught:catch', 'held:hold', 'brought:bring', 'sat:sit', 'worst:bad', 'best:good'];
  const plain = ['children:child', 'gleaned:glean', 'paparazzi:paparazzo', 'vicissitudes:vicissitude', 'savings:saving',
    'cities:city', 'criteria:criterion', 'crises:crisis', 'phenomena:phenomenon', 'stopped:stop',
    'analyses:analysis', 'goes:go', 'fishes:fish'];
  for (const pair of own) assert.equal(fo.hasOwnFormEntry(...pair.split(':')), true, `${pair} has a short entry in OALD`);
  for (const pair of plain) assert.equal(fo.hasOwnFormEntry(...pair.split(':')), false, `${pair} opens the headword in OALD`);
  // Where OALD departs from any rule: "does" has its own entry (it is also the plural of doe) and
  // "women" opens woman, while "men" has an entry. The rule gives the opposite for both.
  assert.equal(fo.hasOwnFormEntry('does', 'do'), false);
  assert.equal(fo.hasOwnFormEntry('women', 'woman'), true);
  // "oxen" opens ox in OALD; the rule gives it a line, as no word is special-cased to agree.
  assert.equal(fo.hasOwnFormEntry('oxen', 'ox'), true);
  // The line's wording comes from Wiktionary's gloss first: "simple past and past participle" is both.
  const taught = [
    JSON.stringify({ word: 'taught', lang_code: 'en', pos: 'verb', sounds: [{ ipa: '/tɔːt/' }], senses: [{ tags: ['form-of', 'participle', 'past'], glosses: ['simple past and past participle of teach'], form_of: [{ word: 'teach' }] }] }),
    JSON.stringify({ word: 'taught', lang_code: 'en', pos: 'adj', senses: [{ tags: ['alt-of', 'misspelling'], glosses: ['Misspelling of taut.'], alt_of: [{ word: 'taut' }] }] }),
  ].join('\n');
  const read = fo.readFormOf(taught, 'taught');
  assert.deepEqual(read.lemmas, ['teach']);
  assert.deepEqual([...read.labels.get('teach')], ['past tense', 'past participle']);
  assert.equal(read.ipa, '/tɔːt/');

  // Modal verb "must" has auxiliary verb senses plus an unrelated noun alt_of "musth";
  // auxiliary senses must NOT be discarded when there is no verb form-of (fixes must -> musth).
  const mustPage = [
    JSON.stringify({ word: 'must', lang_code: 'en', pos: 'verb', senses: [{ tags: ['auxiliary', 'modal'], glosses: ['To do as a requirement.'] }] }),
    JSON.stringify({ word: 'must', lang_code: 'en', pos: 'noun', senses: [{ tags: ['alt-of', 'alternative'], glosses: ['Alternative form of musth.'], alt_of: [{ word: 'musth' }] }] }),
  ].join('\n');
  assert.deepEqual(fo.readFormOf(mustPage, 'must').lemmas, [], 'must stays must (does not redirect to musth)');
}

// A word with no entry offers spellings instead of opening a guess.
assert.equal(didYouMeanHtml({ metadata: {} }, 'act'), '');
const offer = didYouMeanHtml({ metadata: { suggestions: ['governess', 'coverless', 'cleverness', 'covers'] } }, 'act');
assert.match(offer, /^<p class="lx-didyoumean">Did you mean <span class="lx-link"[^>]*data-q="governess">governess<\/span>, .*coverless.* or .*cleverness.*\?<\/p>$/);
assert.doesNotMatch(offer, /covers"/, 'three at most');
assert.match(didYouMeanHtml({ metadata: { suggestions: ['governess', 'governesses', 'governessy', 'governess cart', 'covertness'] } }, 'act'), /governess<\/span> or .*covertness/, 'no extensions of a suggestion, no phrases');

// Through a fake HTTP client: kaikki pages, then Datamuse for frequencies and for definitions.
(async () => {
  const requests = [];
  // WordNet, through Datamuse, defines savings as a word of its own; geese only as a band name.
  const defs = {
    savings: { word: 'savings', defs: ['n\ta fund of money put by as a reserve'] },
    // As Datamuse answered on 2026-11-05.
    glasses: { word: 'glasses', defs: ['n\tSpectacles, frames bearing two lenses worn in front of the eyes. ', 'n\tField glasses; binoculars. '] },
    geese: { word: 'geese', defHeadword: 'Geese', defs: ['N\tan American rock band'] },
    paparazzi: { word: 'paparazzi', defs: ['n\t(nonstandard, uncountable) Paparazzi taken as a group.', 'n\t(nonstandard) A paparazzo.'] },
  };
  const http = {
    requestText: async (url) => {
      requests.push(url);
      const w = decodeURIComponent(url.split('/').pop().replace(/\.jsonl$/, ''));
      // Pages small enough to write here: "grenades" is only the plural and -s form of grenade.
      const inline = {
        grenades: [
          { lang_code: 'en', word: 'grenades', pos: 'noun', senses: [{ tags: ['form-of', 'plural'], form_of: [{ word: 'grenade' }], glosses: ['plural of grenade'] }] },
          { lang_code: 'en', word: 'grenades', pos: 'verb', senses: [{ tags: ['form-of', 'present', 'singular', 'third-person'], form_of: [{ word: 'grenade' }], glosses: ['third-person singular simple present indicative of grenade'] }] },
        ],
      };
      if (inline[w]) return { ok: true, status: 200, text: inline[w].map((e) => JSON.stringify(e)).join('\n') };
      try {
        return { ok: true, status: 200, text: page(w) };
      } catch {
        return { ok: false, status: 404, text: '' };
      }
    },
    requestJson: async (url) => {
      requests.push(url);
      const w = decodeURIComponent(/sp=([^&]+)/.exec(url)[1]);
      if (/md=d/.test(url)) return defs[w] ? [defs[w]] : [];
      return freq.has(w) ? [{ word: w, tags: [`f:${freq.get(w)}`] }] : [];
    },
    requestBytes: async () => ({ ok: false, status: 404, bytes: new Uint8Array(), contentType: '' }),
  };
  const opens = async (w) => fo.resolveFormOf(http, w);
  // Forms of one word open as that word.
  const forms = {
    gleaned: 'glean', vicissitudes: 'vicissitude', paparazzi: 'paparazzo', idiosyncracy: 'idiosyncrasy', went: 'go',
    children: 'child', geese: 'goose', taught: 'teach', men: 'man',
    teeth: 'tooth', is: 'be', was: 'be', were: 'be', been: 'be', had: 'have',
  };
  for (const [w, lemma] of Object.entries(forms)) assert.equal(await opens(w), lemma, `${w} opens ${lemma}`);
  // Any non-minor sense of its own in any part of speech keeps the word on its own page
  // (no single-sense or part-of-speech carve-outs: ran, mice, oxen, rested all keep their own entries).
  for (const w of ['glasses', 'data', 'arms', 'news', 'savings', 'axes', 'bacteria', 'ironed', 'rested', 'ran', 'mice', 'oxen', 'glean', 'paparazzo', 'vicissitude', 'child', 'go', 'be']) {
    assert.equal(await opens(w), null, `${w} is a word in its own right`);
  }
  const paginatedKaikki = [
    JSON.stringify({ lang_code: 'en', word: 'paginated', pos: 'verb', senses: [{ tags: ['form-of', 'participle', 'past'], form_of: [{ word: 'paginate' }], glosses: ['simple past and past participle of paginate'] }] }),
    JSON.stringify({ lang_code: 'en', word: 'paginated', pos: 'adj', senses: [{ tags: ['not-comparable'], glosses: ['(of text) Whose pages have been numbered'] }] }),
  ].join('\n');
  assert.deepEqual(fo.formOfLemmasFromKaikki(paginatedKaikki, 'paginated'), [], 'participial adjective "paginated" stays itself');
  const typesettingKaikki = [
    JSON.stringify({ lang_code: 'en', word: 'typesetting', pos: 'noun', senses: [{ tags: ['countable', 'uncountable'], glosses: ['The setting of written material into type.'] }] }),
    JSON.stringify({ lang_code: 'en', word: 'typesetting', pos: 'verb', senses: [{ tags: ['form-of', 'gerund', 'participle', 'present'], form_of: [{ word: 'typeset' }], glosses: ['present participle and gerund of typeset'] }] }),
  ].join('\n');
  assert.deepEqual(fo.formOfLemmasFromKaikki(typesettingKaikki, 'typesetting'), [], 'gerund noun "typesetting" stays itself');
  const typesettingsKaikki = JSON.stringify({
    lang_code: 'en', word: 'typesettings', pos: 'noun',
    senses: [{ tags: ['form-of', 'plural'], form_of: [{ word: 'typesetting' }], glosses: ['plural of typesetting'] }],
  });
  assert.deepEqual(fo.formOfLemmasFromKaikki(typesettingsKaikki, 'typesettings'), ['typesetting'], 'plural "typesettings" resolves to "typesetting"');
  const talkingKaikki = [
    JSON.stringify({ lang_code: 'en', word: 'talking', pos: 'noun', senses: [{ tags: ['countable', 'uncountable'], glosses: ['The action of the verb talk.'] }] }),
    JSON.stringify({ lang_code: 'en', word: 'talking', pos: 'verb', senses: [{ tags: ['form-of', 'gerund', 'participle', 'present'], form_of: [{ word: 'talk' }], glosses: ['present participle and gerund of talk'] }] }),
  ].join('\n');
  assert.deepEqual(fo.formOfLemmasFromKaikki(talkingKaikki, 'talking'), ['talk'], 'tautological verbal noun "The action of the verb talk." still redirects to "talk"');
  const nestedSubSenseKaikki = [
    JSON.stringify({
      lang_code: 'en', word: 'baking', pos: 'noun',
      senses: [
        { tags: ['uncountable'], glosses: ['The action of the verb to bake.'] },
        { tags: ['uncountable'], glosses: ['The action of the verb to bake.', 'The cooking of bread or pastry in an oven.'] },
      ],
    }),
    JSON.stringify({ lang_code: 'en', word: 'baking', pos: 'verb', senses: [{ tags: ['form-of', 'gerund', 'participle', 'present'], form_of: [{ word: 'bake' }], glosses: ['present participle and gerund of bake'] }] }),
  ].join('\n');
  assert.deepEqual(fo.formOfLemmasFromKaikki(nestedSubSenseKaikki, 'baking'), [], 'nested sub-sense under a tautological umbrella gloss keeps the verbal noun');
  await assert.rejects(fo.resolveFormOf(http, 'nosuchword'), 'no page is no answer, so the caller falls back');

  // Wiktionary's REST senses as text, the fallback.
  const html = (s) => `<span class="form-of-definition use-with-mention">${s}</span>`;
  assert.equal(fo.formOfLemmaFromGlosses([html('simple <a>past</a> and <a>past</a> <a>participle</a> of <i>glean</i>')], 'gleaned'), 'glean');
  assert.equal(fo.formOfLemmaFromGlosses(['plural of paparazzo', 'Alternative form of paparazzo.', 'Paparazzi taken as a group.'], 'paparazzi'), 'paparazzo');
  assert.equal(fo.formOfLemmaFromGlosses(['Alternative spelling of idiosyncrasy.'], 'idiosyncracy'), 'idiosyncrasy');
  assert.equal(fo.formOfLemmaFromGlosses(['plural of glass', 'Spectacles, frames bearing two lenses.'], 'glasses'), null);
  assert.equal(fo.formOfLemmaFromGlosses(['plural of child', 'plural of childer'], 'children'), null, 'two lemmas need the tagged page');
  assert.equal(fo.formOfLemmaFromGlosses(['British standard spelling of groveler.'], 'groveller'), null, 'a regional standard spelling stays');
  assert.equal(fo.formOfLemmaFromGlosses(['Abbreviation of laboratory.'], 'lab'), null);
  assert.equal(fo.formOfLemmaFromGlosses(['plural of die (“polyhedron used in games of chance”)'], 'dice'), 'die');
  assert.equal(fo.formOfLemmaFromGlosses(['Alternative form of calipers , a device used to measure dimensions.'], 'caliper'), null);
  assert.equal(fo.formOfGlossLemma('(transitive) Variant spelling of supersede [dated]'), 'supersede');
  assert.equal(fo.isMinorGloss('(obsolete except UK, dialectal) Harvested.'), true);
  assert.equal(fo.isMinorGloss('(transitive) To harvest grain.'), false);
  assert.equal(
    fo.formOfLemmaFromGlosses(['simple past and past participle of glean', '(obsolete except UK, dialectal) Harvested; picked up.'], 'gleaned'),
    'glean',
    'minor register glosses do not block a regular form redirect',
  );
  assert.equal(
    fo.formOfLemmaFromGlosses(
      [
        { partOfSpeech: 'Verb', meaning: 'simple past tense and past participle of pledge' },
        { partOfSpeech: 'Adjective', meaning: 'Bound by a pledge.' },
      ],
      'pledged',
    ),
    null,
    'participial adjective stays itself so its adjective sense is not lost',
  );
  assert.equal(
    fo.formOfLemmaFromGlosses(
      [
        { partOfSpeech: 'Verb', meaning: 'simple past and past participle of paginate' },
        { partOfSpeech: 'Adjective', meaning: '(of text) Whose pages have been numbered.' },
      ],
      'paginated',
    ),
    null,
    'paginated keeps its adjective sense',
  );
  assert.equal(
    fo.formOfLemmaFromGlosses(
      [
        { partOfSpeech: 'Noun', meaning: 'The setting of written material into type.' },
        { partOfSpeech: 'Verb', meaning: 'present participle and gerund of typeset' },
      ],
      'typesetting',
    ),
    null,
    'gerund noun typesetting keeps its noun sense in REST fallback',
  );
  assert.equal(
    fo.formOfLemmaFromGlosses(
      [
        { partOfSpeech: 'Noun', meaning: '(uncountable) The action of the verb to "study".' },
        { partOfSpeech: 'Verb', meaning: 'present participle and gerund of study' },
      ],
      'studying',
    ),
    'study',
    'tautological verbal noun stub with leading parens/quotes in REST fallback still redirects to base verb',
  );
  assert.equal(
    fo.formOfLemmaFromGlosses(
      [
        { partOfSpeech: 'Noun', meaning: 'verbal noun of walk.' },
        { partOfSpeech: 'Verb', meaning: 'present participle and gerund of walk' },
      ],
      'walking',
    ),
    'walk',
    'verbal noun pointer in REST fallback matches Kaikki and redirects to base verb',
  );
  assert.equal(
    fo.formOfLemmaFromGlosses(
      [
        { partOfSpeech: 'Noun', meaning: 'plural of ox' },
        { partOfSpeech: 'Adjective', meaning: 'Of, relating to, or resembling an ox; oxlike.' },
      ],
      'oxen',
    ),
    null,
    'any non-minor own sense in another POS keeps the word on its own page',
  );
  assert.equal(
    fo.formOfLemmaFromGlosses(
      [
        { partOfSpeech: 'Noun', meaning: 'plural of glass' },
        { partOfSpeech: 'Noun', meaning: 'Spectacles, frames bearing two lenses.' },
      ],
      'glasses',
    ),
    null,
    'one own sense in the same POS keeps the form itself',
  );

  // References from the page's References section are not senses (the saved "idiosyncracy").
  const saved = [
    '↑ “ idiosyncracy ”, in Dictionary.com Unabridged , Dictionary.com, LLC , 1995–present.',
    '↑ “idiosyncracy”, in The American Heritage Dictionary of the English Language , 4th edition, Boston, Mass. : Houghton Mifflin , 2000 , →ISBN .',
    '↑ James A. H. Murray et al. , editors ( 1884–1928 ), “Idiosyncrasy”, in A New English Dictionary on Historical Principles ( Oxford English Dictionary ), London : Clarendon Press , →OCLC .',
    "↑ Webster's Third New International Dictionary (unabridged) , Chicago, Illinois, Encyclopedia Britannica, Inc., 1993",
  ];
  for (const line of saved) assert.ok(fo.isCitationGloss(line), line);
  assert.ok(fo.isCitationGloss('<span class="mw-cite-backlink"><a href="#cite_ref-1">↑</a></span> <span class="mw-reference-text">x</span>'));
  assert.equal(fo.stripCitationLines(saved.join('\n')), '');
  for (const sense of ['A behavior or way of thinking that is characteristic of a person or a group.', 'plural of paparazzo', 'Any member of the family Cactaceae, first described in 1753.']) {
    assert.ok(!fo.isCitationGloss(sense), sense);
  }
  assert.equal(fo.formOfLemmaFromGlosses(['Alternative spelling of idiosyncrasy.', ...saved], 'idiosyncracy'), 'idiosyncrasy');

  // Regular English endings, for the saved notebook without a network.
  for (const [s, l] of [['vicissitudes', 'vicissitude'], ['gleaned', 'glean'], ['bifurcated', 'bifurcate'], ['stopped', 'stop'], ['sublimating', 'sublimate'], ['berries', 'berry'], ['dying', 'die'], ['nicer', 'nice']]) {
    assert.ok(fo.isRegularInflection(s, l), `${s} is ${l} with an ending`);
  }
  for (const [s, l] of [['paparazzi', 'paparazzo'], ['children', 'child'], ['glean', 'glean'], ['alumni', 'alum']]) {
    assert.ok(!fo.isRegularInflection(s, l), `${s} is not ${l} with a regular ending`);
  }

  // Forms: paparazzo lists paparazzi; paparazzos, which Datamuse barely knows, goes.
  const paparazzo = selectInflections(inflectionsFromKaikki(page('paparazzo'), 'en', 'paparazzo'), ['noun']);
  assert.deepEqual(rows(paparazzo.tables[0]), { Plural: ['paparazzi', 'paparazzos'] }, 'no possessive row');
  const weighed = weighForms(paparazzo.tables, new Map([['paparazzi', 0.079], ['paparazzos', 0]]));
  assert.deepEqual(rows(weighed[0]), { Plural: ['paparazzi'] });
  // cacti, cactuses (less common), and neither cactusses nor the zero plural "cactus".
  const cactus = selectInflections(inflectionsFromKaikki(page('cactus'), 'en', 'cactus'), ['noun']);
  assert.deepEqual(rows(cactus.tables[0]).Plural, ['cacti', 'cactuses', 'cactusses']);
  const cacti = weighForms(cactus.tables, new Map([['cacti', 0.346], ['cactuses', 0.0498], ['cactusses', 0]]))[0].rows[0];
  assert.deepEqual([cacti.forms, cacti.notes], [['cacti', 'cactuses'], ['', 'less common']]);
  // Without a frequency for every form (Datamuse did not answer), only Wiktionary's first stays.
  assert.deepEqual(rows(weighForms(cactus.tables, new Map([['cacti', 0.3]]))[0]).Plural, ['cacti']);
  assert.deepEqual(rows(weighForms(paparazzo.tables, new Map())[0]).Plural, ['paparazzi']);
  // Forms Wiktionary labels keep the label: octopi is hypercorrect, octopodes rare.
  const octopus = selectInflections(inflectionsFromKaikki(page('octopus'), 'en', 'octopus'), ['noun']).tables[0].rows[0];
  assert.equal(octopus.forms[0], 'octopuses');
  assert.equal(octopus.notes[octopus.forms.indexOf('octopi')], 'hypercorrect');
  assert.ok(!octopus.forms.includes('octopii'), 'hypercorrect and rare at once is left out');
  // fish: the zero plural Wiktionary gives first stays.
  assert.deepEqual(rows(selectInflections(inflectionsFromKaikki(page('fish'), 'en', 'fish'), ['noun']).tables[0]).Plural, ['fish', 'fishes']);
  // die: the tool's plural and the cube's, each named.
  const dieRows = selectInflections(inflectionsFromKaikki(page('die'), 'en', 'die'), ['verb', 'noun']).tables.find((t) => t.pos === 'noun').rows;
  assert.ok(dieRows.some((r) => r.forms.includes('dice') && /polyhedron/.test(r.label)), 'dice for the cube');
  assert.ok(dieRows.some((r) => r.forms.includes('dies') && r.label !== 'Plural'), 'dies for the tool, named');
  assert.ok(!octopus.forms.includes('octopusses'), 'a nonstandard form is left out');
  const octHtml = inflectionsHtml({ formOf: [], tables: [{ pos: 'noun', rows: [octopus], grids: [], weight: 6 }] }, 'octopus', 'act');
  assert.match(octHtml, />octopi<\/span> <span class="lx-note">hypercorrect<\/span>/);

  // A plural gets no plural of its own: paparazzi shows paparazzo's forms, never "paparazzis".
  const paps = inflectionsFromKaikki(page('paparazzi'), 'en', 'paparazzi');
  paps.lemmaTables = inflectionsFromKaikki(page('paparazzo'), 'en', 'paparazzo').tables;
  const papSel = selectInflections(paps, ['noun']);
  assert.equal(papSel.tablesFor, 'paparazzo');
  assert.ok(!JSON.stringify(papSel.tables).includes('paparazzis'));
  assert.deepEqual(papSel.formOf.map((f) => [f.lemma, f.label]), [['paparazzo', 'plural']]);
  // "glasses" (spectacles) has no plural "glasses"; "idiosyncracy" names its standard spelling.
  const glasses = inflectionsFromKaikki(page('glasses'), 'en', 'glasses');
  assert.ok(!glasses.tables.some((t) => t.pos === 'noun'));
  assert.deepEqual(inflectionsFromKaikki(page('idiosyncracy'), 'en', 'idiosyncracy').formOf, [{ lemma: 'idiosyncrasy', label: 'alternative spelling', pos: 'noun' }]);

  // Verbs: glean, go and be; "went" is the past of go and nothing else.
  assert.deepEqual(rows(selectInflections(inflectionsFromKaikki(page('glean'), 'en', 'glean'), ['verb']).tables[0]), {
    'Third-person singular': ['gleans'],
    'Present participle': ['gleaning'],
    Past: ['gleaned'],
    'Past participle': ['gleaned'],
  });
  assert.deepEqual(rows(selectInflections(inflectionsFromKaikki(page('go'), 'en', 'go'), ['verb']).tables[0]), {
    'Third-person singular': ['goes'],
    'Present participle': ['going'],
    Past: ['went'],
    'Past participle': ['gone'],
  });
  assert.deepEqual(rows(selectInflections(inflectionsFromKaikki(page('be'), 'en', 'be'), ['verb']).tables[0]), {
    Present: ['am', 'are'],
    'Third-person singular': ['is'],
    'Present participle': ['being'],
    Past: ['was', 'were'],
    'Past participle': ['been'],
  });
  // am and are, was and were are different persons, never "less common" than each other.
  const beTables = selectInflections(inflectionsFromKaikki(page('be'), 'en', 'be'), ['verb']).tables;
  const beWeighed = weighForms(beTables, new Map([['am', 300], ['are', 3000], ['was', 3000], ['were', 900]]));
  assert.ok(!beWeighed[0].rows.some((r) => r.notes), 'no row of be is weighed');
  assert.deepEqual(rows(beWeighed[0]).Past, ['was', 'were']);
  assert.deepEqual(inflectionsFromKaikki(page('went'), 'en', 'went').formOf, [{ lemma: 'go', label: 'past', pos: 'verb' }]);
  assert.deepEqual(rows(selectInflections(inflectionsFromKaikki(page('child'), 'en', 'child'), ['noun']).tables[0]), { Plural: ['children'] });
  assert.deepEqual(rows(selectInflections(inflectionsFromKaikki(page('vicissitude'), 'en', 'vicissitude'), ['noun']).tables[0]), { Plural: ['vicissitudes'] });

  // A regional spelling is the standard where it is used: "estrus" stays.
  const estrus = JSON.stringify({ lang_code: 'en', word: 'estrus', pos: 'noun', senses: [{ tags: ['US', 'alt-of', 'alternative'], alt_of: [{ word: 'oestrus' }], glosses: ['Alternative spelling of oestrus.'] }] });
  assert.deepEqual(fo.formOfLemmasFromKaikki(estrus, 'estrus'), []);

  // Datamuse down: the Forms still list only standard plurals. Wiktionary gives "paparazzi or
  // paparazzos" and "cacti or cactuses" alike without a label, so its first form is the one kept;
  // a form it labels rare keeps its label (criterions), and a single plural stays (graffiti).
  {
    const offline = {
      ...http,
      requestJson: async (url) => {
        requests.push(url);
        throw new Error('offline');
      },
    };
    const plural = async (w) => rows(selectInflections(await fetchInflections(offline, w, 'en'), ['noun']).tables[0]).Plural;
    assert.deepEqual(await plural('paparazzo'), ['paparazzi'], 'no paparazzos without frequencies');
    assert.deepEqual(await plural('cactus'), ['cacti'], 'cactusses is not listed unweighed');
    const inline = (entry) => JSON.stringify({ lang_code: 'en', pos: 'noun', ...entry });
    const criterion = inline({ word: 'criterion', forms: [{ form: 'criteria', tags: ['plural'] }, { form: 'criterions', tags: ['plural', 'rare'] }], senses: [{ glosses: ['A standard or test by which something can be judged.'] }] });
    const graffito = inline({ word: 'graffito', forms: [{ form: 'graffiti', tags: ['plural'] }], senses: [{ glosses: ['A single instance of graffiti.'] }] });
    const crit = weighForms(selectInflections(inflectionsFromKaikki(criterion, 'en', 'criterion'), ['noun']).tables, new Map())[0].rows[0];
    assert.deepEqual([crit.forms, crit.notes], [['criteria', 'criterions'], ['', 'rare']]);
    assert.deepEqual(rows(weighForms(selectInflections(inflectionsFromKaikki(graffito, 'en', 'graffito'), ['noun']).tables, new Map())[0]).Plural, ['graffiti']);
    // Back online, the weighed list returns cactuses as less common.
    const cactusFreq = { cacti: 0.346, cactuses: 0.0498, cactusses: 0 };
    const online = {
      ...http,
      requestJson: async (url) => {
        const w = decodeURIComponent(/sp=([^&]+)/.exec(url)[1]);
        return [{ word: w, tags: [`f:${cactusFreq[w] ?? 0}`] }];
      },
    };
    const back = selectInflections(await fetchInflections(online, 'cactus', 'en'), ['noun']).tables[0].rows[0];
    assert.deepEqual([back.forms, back.notes], [['cacti', 'cactuses'], ['', 'less common']]);
  }

  // The saved notebook, once: forms become their word and merge into it where it is saved.
  await savedNotebook(http);

  // Present/inflected forms must not mix base-lemma verb/noun senses with their own senses,
  // including when wink-lemmatizer is absent (mobile) and for qualified/verbal-noun form-of glosses.
  {
    const dm = load('definition-merge');
    const lp = load('lookup-policy');
    assert.equal(lp.isGrammaticalFormOfGloss('present participle and gerund of run'), true);
    assert.equal(lp.isGrammaticalFormOfGloss('third-person singular simple present indicative of work'), true);
    assert.equal(lp.isGrammaticalFormOfGloss('verbal noun of walk'), true);
    assert.equal(fo.formOfGlossLemma('verbal noun of walk'), 'walk');
    assert.equal(fo.formOfGlossLemma('plural of work in its countable senses'), 'work');
    assert.equal(fo.isOwnNounGloss('n\t(slang, often with "the") Diarrhea/diarrhoea.'), false, 'slang plural sense must not block runs -> run redirect');
    const runningMixed = [
      { partOfSpeech: 'noun', meaning: 'The action of the verb to run.', source: 'Wiktionary' },
      { partOfSpeech: 'adjective', meaning: 'Moving or advancing by running.', source: 'Wiktionary' },
      { partOfSpeech: 'verb', meaning: 'present participle and gerund of run', source: 'Wiktionary' },
      { partOfSpeech: 'verb', meaning: 'To move swiftly on foot.', source: 'Free Dictionary API' },
      { partOfSpeech: 'verb', meaning: 'To operate or function.', source: 'Free Dictionary API' },
    ];
    const cleaned = dm.stripCrossLemmaSenses('running', runningMixed, (m) => lp.isGrammaticalFormOfGloss(m) || !!fo.formOfGlossLemma(m));
    assert.equal(cleaned.some((d) => d.meaning === 'To move swiftly on foot.'), false, 'FreeDict base-lemma verb senses of run stripped from running');
    assert.equal(cleaned.some((d) => d.meaning === 'Moving or advancing by running.'), true, 'running keeps its own adjective sense');
    assert.equal(cleaned.some((d) => /present participle/.test(d.meaning)), true, 'Wiktionary form-of pointer kept');
    const worksMixed = [
      { partOfSpeech: 'noun', meaning: 'A factory or industrial plant.', source: 'Wiktionary' },
      { partOfSpeech: 'noun', meaning: 'plural of work in its countable senses', source: 'Wiktionary' },
      { partOfSpeech: 'verb', meaning: 'third-person singular simple present indicative of work', source: 'Wiktionary' },
      { partOfSpeech: 'verb', meaning: 'To do a specific task.', source: 'Free Dictionary API' },
      { partOfSpeech: 'noun', meaning: 'Employment or labor.', source: 'Free Dictionary API' },
    ];
    const cleanedWorks = dm.stripCrossLemmaSenses('works', worksMixed, (m) => lp.isGrammaticalFormOfGloss(m) || !!fo.formOfGlossLemma(m));
    assert.equal(cleanedWorks.some((d) => d.meaning === 'To do a specific task.'), false, 'FreeDict base verb of work stripped from works');
    assert.equal(cleanedWorks.some((d) => d.meaning === 'Employment or labor.'), false, 'FreeDict base noun of work stripped from works');
    assert.equal(cleanedWorks.some((d) => d.meaning === 'A factory or industrial plant.'), true, 'works keeps its own plural sense');
  }

  console.log(`Word forms passed (${requests.length} fake requests): forms open as their lemma, references are not senses, Forms list standard forms, saved forms fold once.`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
