/**
 * Word books (packages/core/src/wordbooks.ts, wordbook-store.ts, wordbook-sync.ts): the shipped
 * data files, the migration on an existing notebook, subscriptions, progress per word counted in
 * every book, the review queue per scope, saving a book word to My words, and sync between two
 * devices.
 *
 * Run: node scripts/test-wordbooks.js
 */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const initSqlJs = require('sql.js');

const root = path.join(__dirname, '..');
const bundle = esbuild.buildSync({
  stdin: {
    contents: `
      export * from './src/wordbooks';
      export * from './src/wordbook-store';
      export * from './src/wordbook-sync';
      export { syncProgress } from './src/progress-sync';
      export { listAnswerHistory } from './src/answer-history';
      export { wordbookLibraryHtml, wordbookListHtml, sortBookEntries, wordbookHeaderHtml, wordsScopeSwitchHtml, bookMenuItems, bookRemovalPrompt, bookPickItems } from './src/wordbook-views';
      export { vocabEntryHtml } from './src/vocab-view';
      export { configureCore } from './src/runtime';
      export { addVocab, listVocab, reviewVocab, findByLemma } from './src/vocab-store';
      export { syncVocab } from './src/vocab-sync';
      export { VOCAB_SCHEMA_SQL, vocabColumnMigrations } from './src/schema';
      export { advanceReview, answerReview, ensureReviewQuestion } from './src/review-quiz';
    `,
    resolveDir: path.join(root, 'packages', 'core'),
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
}).outputFiles[0].text;

function loadCore() {
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', bundle)(mod, mod.exports, require);
  return mod.exports;
}

function sqlDb(db) {
  const api = {
    ready: async () => {},
    initError: () => null,
    async queryAll(sql, params = []) {
      const st = db.prepare(sql);
      try {
        st.bind(params);
        const rows = [];
        while (st.step()) rows.push(st.getAsObject());
        return rows;
      } finally {
        st.free();
      }
    },
    async queryOne(sql, params) {
      return (await api.queryAll(sql, params))[0] || null;
    },
    async runWrite(sql, params = []) {
      db.run(sql, params);
    },
  };
  return api;
}

function device(SQL, name, db = new SQL.Database()) {
  const core = loadCore();
  for (const stmt of core.VOCAB_SCHEMA_SQL.split(';')) if (stmt.trim()) db.run(stmt);
  let n = 0;
  core.configureCore({ http: {}, sha256Hex: () => '', vocabDb: sqlDb(db), newId: () => `${name}-${++n}` });
  return { core, db };
}

function fakeServer() {
  const spaces = new Map();
  let seq = 0;
  return {
    sync(ns, cursor, changes) {
      if (!spaces.has(ns)) spaces.set(ns, new Map());
      const records = spaces.get(ns);
      for (const c of changes) {
        const prev = records.get(c.id);
        if (prev && c.updatedAt <= prev.updatedAt) continue;
        records.set(c.id, { ...c, seq: ++seq });
      }
      const out = [...records.values()].filter((r) => r.seq > cursor).sort((a, b) => a.seq - b.seq);
      return { changes: out.map(({ seq: _s, ...r }) => r), cursor: out.length ? out[out.length - 1].seq : cursor, more: false };
    },
    spaces,
  };
}

const DAY = 86_400_000;

async function main() {
  const SQL = await initSqlJs();

  // ---- Data files ----
  const dir = path.join(root, 'packages', 'core', 'wordbooks');
  const catalog = loadCore().WORDBOOKS;
  assert.ok(catalog.length >= 10, 'ten books');
  for (const meta of catalog) {
    const book = JSON.parse(fs.readFileSync(path.join(dir, `${meta.id}.json`), 'utf8'));
    for (const k of ['id', 'title', 'level', 'count', 'source', 'sourceUrl', 'licence', 'licenceUrl', 'retrieved']) assert.ok(book[k], `${meta.id}.${k}`);
    assert.equal(book.words.length, meta.count, `${meta.id} count matches`);
    assert.equal(new Set(book.words.map((w) => w.toLowerCase())).size, book.words.length, `${meta.id} has no duplicates`);
    assert.ok(['MIT', 'CC BY-SA 4.0'].includes(book.licence), `${meta.id} licence`);
  }
  assert.deepEqual(catalog.map((b) => b.rank), catalog.map((_, i) => i + 1), 'catalog in path order');
  const ngsl = JSON.parse(fs.readFileSync(path.join(dir, 'ngsl.json'), 'utf8')).words;
  assert.deepEqual(ngsl.slice(0, 3), ['the', 'be', 'and'], 'NGSL keeps frequency order');

  // ---- Migration: an existing notebook gains the tables and keeps its rows ----
  {
    const old = new SQL.Database();
    old.run(`CREATE TABLE vocab (id TEXT PRIMARY KEY, lemma TEXT NOT NULL, reading TEXT, definition TEXT, part_of_speech TEXT, source_lang TEXT, target_lang TEXT,
      sources TEXT, note TEXT, tags TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, review_due INTEGER, review_interval INTEGER DEFAULT 0, ease REAL DEFAULT 2.5, reps INTEGER DEFAULT 0)`);
    old.run(`INSERT INTO vocab (id, lemma, definition, created_at, updated_at, reps) VALUES ('v1', 'ability', 'Being able.', 1, 1, 2)`);
    const { core } = device(SQL, 'old', old);
    const cols = old.exec('PRAGMA table_info(vocab)')[0].values.map((r) => r[1]);
    for (const sql of core.vocabColumnMigrations(cols)) old.run(sql);
    const tables = old.exec(`SELECT name FROM sqlite_master WHERE type='table'`)[0].values.flat();
    assert.ok(tables.includes('wordbook_subs') && tables.includes('book_words'), 'tables created');
    const rows = await core.listVocab(10);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].definition, 'Being able.', 'vocab row untouched');
    assert.equal(rows[0].reps, 2);
  }

  // ---- Subscriptions, progress and the queue ----
  const { core } = device(SQL, 'a');
  const now = new Date(2026, 10, 3, 9).getTime();
  const bookA = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
  const bookB = ['gamma', 'eta', 'theta', 'beta'];
  core.registerWordbookWords('starter', bookA);
  core.registerWordbookWords('zhongkao', bookB);
  await core.subscribeWordbook('starter', 3, now);
  await core.subscribeWordbook('zhongkao', 2, now);
  await core.unsubscribeWordbook('zhongkao', now + 1);
  assert.deepEqual((await core.listWordbookSubs()).map((s) => s.bookId), ['starter'], 'unsubscribed book hidden');
  await core.subscribeWordbook('zhongkao', undefined, now + 2);
  const subs = await core.listWordbookSubs();
  assert.equal(subs.find((s) => s.bookId === 'zhongkao').dailyNew, 2, 'resubscribing keeps the goal');

  await core.addVocab({ lemma: 'beta', definition: 'second letter' });
  const ctxOf = async () =>
    core.buildWordsContext(
      (await core.listVocab(100)).map((e) => ({ ...e })),
      await core.listBookProgress(),
      await core.listWordbookSubs(),
      new Map([
        ['starter', bookA],
        ['zhongkao', bookB],
      ]),
    );
  let ctx = await ctxOf();
  const listA = core.scopeEntries('starter', ctx);
  assert.deepEqual(listA.map((e) => e.lemma), bookA, 'book scope keeps book order');
  assert.ok(listA[1].saved && !listA[1].id.startsWith('wb:'), 'a saved word shows as its vocab row');
  assert.deepEqual(listA[2].books, ['starter', 'zhongkao'], 'badges list every subscribed book');
  assert.equal(core.scopeEntries('all', ctx).length, 8, 'all books counts each word once');

  const q1 = core.scopeReviewQueue('starter', ctx, { now });
  assert.deepEqual(
    q1,
    [ctx.saved.get('beta').id, 'wb:gamma', 'wb:alpha'],
    'three new words in a single book include an unreviewed saved word, shared books first then book order',
  );
  const why = new Map();
  core.pickNewBookWords(['starter'], ctx, now, 0, why);
  assert.deepEqual(why.get('wb:gamma'), { books: 2, family: null });
  const qAll = core.scopeReviewQueue('all', ctx, { now, mineGoal: 10 });
  assert.equal(qAll[0], ctx.saved.get('beta').id, 'My words first in the rotation');
  assert.ok(qAll.includes('wb:eta') && qAll.includes('wb:alpha'), 'every subscribed book contributes');
  assert.equal(new Set(qAll).size, qAll.length, 'no word twice');
  assert.equal(qAll.length, 1 + 3 + 2, 'My words goal plus each book goal, from one pool');

  // Learning gamma once counts in both books.
  await core.reviewBookWord('gamma', 3, now);
  await core.setBookWordKnown('alpha', true, now);
  ctx = await ctxOf();
  const pA = core.bookProgress('starter', ctx, now);
  const pB = core.bookProgress('zhongkao', ctx, now);
  assert.equal(pA.known, 1, 'alpha known in starter');
  assert.equal(pA.learning, 1, 'gamma learning in starter');
  assert.equal(pB.learning, 1, 'gamma learning in zhongkao too');
  assert.equal(pA.startedToday, 1);
  assert.equal(pA.newToday, 2, 'goal less started today');
  assert.deepEqual(
    core.scopeReviewQueue('starter', ctx, { now }).filter((id) => id !== 'wb:gamma'),
    [ctx.saved.get('beta').id, 'wb:delta'],
    'known word skipped; single book picks saved unreviewed beta and next unsaved delta',
  );

  // The meaning cache stays local and does not mark the row changed.
  await core.cacheBookWordMeaning('delta', { definition: 'fourth letter', reading: '/ˈdɛltə/' });
  const deltaRow = (await core.listBookProgress()).find((p) => p.lemma === 'delta');
  assert.equal(deltaRow.updatedAt, 0);
  ctx = await ctxOf();
  const state = core.startScopeReview('starter', ctx, { now });
  const lookups = core.reviewNeedsMeaning(state, core.scopeEntries('starter', ctx), 5);
  assert.ok(lookups.includes('gamma') && !lookups.includes('delta') && !lookups.includes('beta'), 'only book words without a meaning are looked up');
  const withEps = core.reviewNeedsMeaning({ ...state, queue: [...state.queue, 'wb:epsilon'] }, core.scopeEntries('starter', ctx), 5);
  assert.ok(withEps.includes('epsilon'), 'uncached book word in queue is looked up');

  // Saving a studied book word moves its progress onto the new vocab row AND keeps it counted in startedToday.
  const saved = await core.saveBookWord('gamma');
  assert.ok(saved.reps > 0 && saved.stability > 0, 'progress carried to My words');
  ctx = await ctxOf();
  assert.ok(ctx.saved.has('gamma'));
  assert.equal(core.bookProgress('zhongkao', ctx, now).learning, 1, 'still learning in the book');
  assert.equal(core.bookProgress('starter', ctx, now).startedToday, 1, 'saved book word still counts toward starter startedToday');
  assert.equal(core.bookProgress('starter', ctx, now).newToday, 2, 'does not double-offer an extra new word after saving');
  const histNow = await core.listAnswerHistory();
  assert.equal(core.bookProgress('starter', ctx, now, histNow).startedToday, 1, 'history-backed bookProgress agrees');
  assert.equal(core.startedTodayFromHistory(histNow, bookA, now), 1, 'startedTodayFromHistory counts gamma');

  // Removing a shipped book keeps its words' progress, which belongs to the word: adding the
  // book again shows it, and the confirmation says so.
  await core.reviewBookWord('eta', 3, now);
  await core.unsubscribeWordbook('zhongkao', now + 5);
  assert.ok((await core.listBookProgress()).find((p) => p.lemma === 'eta').reps > 0, 'progress kept after Remove');
  await core.subscribeWordbook('zhongkao', undefined, now + 6);
  ctx = await ctxOf();
  assert.equal(core.bookProgress('zhongkao', ctx, now).learning, 2, 'eta and gamma still learning when the book is back');
  assert.match(core.bookRemovalPrompt('zhongkao').detail, /progress on its words is kept/);
  assert.equal(core.bookRemovalPrompt('zhongkao').confirm, 'Remove');

  // Each list's menu sits on its chip: My words exports, a book also has Remove.
  assert.deepEqual(core.bookMenuItems('mine').map((i) => i.label), ['Export…', 'Export for Anki…']);
  assert.deepEqual(core.bookMenuItems('starter').map((i) => i.label), ['Export…', 'Export for Anki…', 'Remove']);
  assert.deepEqual(core.bookMenuItems('all'), []);
  const sw = core.wordsScopeSwitchHtml('starter', ctx, false);
  assert.equal((sw.match(/data-act="wb-menu"/g) || []).length, 1, 'only the open list carries a menu');
  assert.match(sw, /data-act="wb-menu" data-scope="starter"/);
  assert.doesNotMatch(sw, /wb-scope__x/, 'no close button on the chips');
  assert.match(core.wordbookLibraryHtml(ctx), /data-act="wb-new"/, 'Make a word book sits in the library, where books are added');
  assert.match(core.wordbookLibraryHtml(ctx), /data-act="wb-import"/, 'Import sits in the library, where books are added');

  // "Add to word book" offers the books you made or imported, ticked where the word is; never
  // Phevere's own books, and never a deleted one.
  const own = [
    { bookId: 'mine-1', title: 'GEB', words: ['Braid', 'fugue'], deleted: false, createdAt: 1, updatedAt: 1 },
    { bookId: 'mine-2', title: 'Imported deck', words: ['canon'], deleted: false, createdAt: 2, updatedAt: 2 },
    { bookId: 'mine-3', title: 'Gone', words: ['braid'], deleted: true, createdAt: 3, updatedAt: 3 },
  ];
  const picks = core.bookPickItems('braid', own);
  assert.deepEqual(picks.map((p) => [p.label, p.checked]), [['GEB', true], ['Imported deck', false]]);
  assert.deepEqual(picks[1].data, { book: 'mine-2', q: 'braid' });

  // ---- Library: every card keeps its source and licence, folded into a Source disclosure ----
  {
    const lib = core.wordbookLibraryHtml(ctx);
    const cards = lib.split('<li class="wb-path__item').slice(1);
    assert.equal(cards.length, core.WORDBOOKS.length);
    for (const [i, card] of cards.entries()) {
      const meta = core.WORDBOOKS[i];
      const src = card.slice(card.indexOf('<details class="wb-path__src">'), card.indexOf('</details>'));
      assert.ok(src.includes('<summary>Source</summary>'), `${meta.id} has a Source disclosure`);
      assert.ok(src.includes(`href="${meta.sourceUrl}"`) && src.includes(`href="${meta.licenceUrl}"`) && src.includes(meta.licence), `${meta.id} attribution inside it`);
      assert.ok(!card.slice(0, card.indexOf('<details')).includes(meta.licenceUrl), `${meta.id} licence not on the card face`);
    }
  }

  // ---- Sync: subscriptions and progress reach the second device ----
  const server = fakeServer();
  const account = { getUser: async () => ({ id: 'u1' }), sync: async (ns, c, ch) => server.sync(ns, c, JSON.parse(JSON.stringify(ch))) };
  await core.syncWordbooks(account);
  const b = device(SQL, 'b');
  await b.core.syncWordbooks(account);
  assert.deepEqual((await b.core.listWordbookSubs()).map((s) => [s.bookId, s.dailyNew]).sort(), [
    ['starter', 3],
    ['zhongkao', 2],
  ]);
  assert.ok([...server.spaces.get('phevere/wordbooks').keys()].every((id) => id.startsWith('sub:')), 'only subscriptions in phevere/wordbooks');
  assert.equal((await b.core.listBookProgress()).length, 0, 'no progress through the free collection');
  assert.ok(!server.spaces.has('phevere/vocab'), 'word books use their own namespace');
  // Progress and "Already know it" arrive as the answer history (phevere/progress, Plus).
  await core.syncProgress(account);
  await b.core.syncProgress(account);
  const bRows = await b.core.listBookProgress();
  assert.ok(bRows.find((p) => p.lemma === 'alpha').known, 'known flag synced');
  assert.ok(bRows.find((p) => p.lemma === 'gamma').reps > 0, 'progress synced');
  assert.equal(bRows.find((p) => p.lemma === 'delta'), undefined, 'cached meaning not synced');

  // Unsubscribing on device b reaches device a; the newer edit wins.
  await b.core.unsubscribeWordbook('zhongkao', Date.now() + DAY);
  await b.core.syncWordbooks(account);
  await core.syncWordbooks(account);
  assert.deepEqual((await core.listWordbookSubs()).map((s) => s.bookId), ['starter']);

  // A book's list orders by book place, newest added, or A to Z, and keeps each word's place number.
  // Recent means what it means in My words: when a word was saved, or for a book word started,
  // newest first. A later review does not move a word, and untouched words follow in book order.
  const met = [
    { id: 'a', lemma: 'state', createdAt: 0, lastReview: null },
    { id: 'b', lemma: 'Abate', createdAt: 5000, lastReview: null },
    { id: 'c', lemma: 'might', createdAt: 1000, lastReview: 9000 },
    { id: 'd', lemma: 'part', createdAt: 0, lastReview: null },
    { id: 'e', lemma: 'zeal', createdAt: '1970-01-01T00:00:07.000Z', lastReview: null },
  ];
  assert.deepEqual(core.sortBookEntries(met, 'book').map((r) => r.e.lemma), ['state', 'Abate', 'might', 'part', 'zeal']);
  assert.deepEqual(core.sortBookEntries(met, 'recent').map((r) => `${r.n}:${r.e.lemma}`), ['5:zeal', '2:Abate', '3:might', '1:state', '4:part']);
  assert.deepEqual(core.sortBookEntries(met, 'az').map((r) => `${r.n}:${r.e.lemma}`), ['2:Abate', '3:might', '4:part', '1:state', '5:zeal']);
  const listHtml = core.wordbookListHtml(met, { scope: 'kaoyan', limit: 10, sort: 'az' });
  assert.match(listHtml, /data-act="wb-sort" data-sort="az" aria-pressed="true"/);
  // A shipped book has no Recent sort; a remembered Recent falls back to the book's order.
  assert.doesNotMatch(listHtml, /data-sort="recent"/, 'no Recent in a shipped book');
  assert.match(core.wordbookListHtml(met, { scope: 'kaoyan', limit: 10, sort: 'recent' }), /data-sort="book" aria-pressed="true"/);
  assert.match(core.wordbookListHtml(met, { scope: 'all', limit: 10, sort: 'recent' }), /data-sort="recent" aria-pressed="true"/, 'All books keeps Recent');
  assert.match(core.wordbookListHtml(met, { scope: 'kaoyan', limit: 10, bookPick: true }), /data-act="ub-pick" data-q="state"/);
  assert.doesNotMatch(core.wordbookListHtml(met, { scope: 'kaoyan', limit: 10 }), /ub-pick/);
  // Every book row copies its word, before Look up, and the word button stays the row's opener.
  assert.equal((listHtml.match(/class="wb-act wb-copy" data-act="nb-copy"/g) || []).length, met.length);
  assert.match(listHtml, /data-act="nb-copy" data-q="Abate" title="Copy" aria-label="Copy Abate">/);
  assert.ok(listHtml.indexOf('data-act="nb-copy" data-q="Abate"') < listHtml.indexOf('data-act="lookup" data-q="Abate"'));
  assert.doesNotMatch(core.wordbookHeaderHtml('starter', ctx), /wb-goal|wb-unsub/, 'no goal chips or Remove link in a book header');

  // ---- Corrupted book_words detection and healing (Issue #3) ----
  {
    const c = device(SQL, 'heal').core;
    await c.cacheBookWordMeaning('might', { definition: 'imp. of May .' });
    await c.cacheBookWordMeaning('congress', { definition: 'A meeting of individuals; sexual intercourse. [Obs.]' });
    await c.cacheBookWordMeaning('scale', { definition: 'Same as 1st Scale.' });
    await c.cacheBookWordMeaning('harbour', { definition: 'A sheltered place for ships.' });

    const bad = (await c.listCorruptedBookWords(20)).map((r) => r.lemma).sort();
    assert.deepEqual(bad, ['congress', 'might', 'scale'], 'listCorruptedBookWords finds stub/cross-ref/[Obs.] rows and skips healthy ones');

    // Corrupted cached meaning is replaced automatically even without { replace: true }.
    const healed = await c.cacheBookWordMeaning('might', { definition: 'Used to express possibility.', reading: '/maɪt/' });
    assert.equal(healed, true);
    const mightRow = (await c.listBookProgress()).find((p) => p.lemma === 'might');
    assert.equal(mightRow.definition, 'Used to express possibility.');
    assert.equal(mightRow.reading, '/maɪt/');

    // Healthy cached meaning is NOT downgraded to a stub and NOT overwritten without { replace: true }.
    assert.equal(await c.cacheBookWordMeaning('might', { definition: 'imp. of May .' }), false, 'never downgrades healthy meaning to stub');
    assert.equal(await c.cacheBookWordMeaning('might', { definition: 'Alternative wording.' }), false, 'keeps healthy meaning unless replace: true');
    assert.equal(await c.cacheBookWordMeaning('might', { definition: 'Great and impressive power or strength.' }, { replace: true }), true, 'replace: true upgrades healthy meaning');
    assert.equal((await c.listBookProgress()).find((p) => p.lemma === 'might').definition, 'Great and impressive power or strength.');
  }

  // ---- Made book with all-saved words, cross-language homographs, and known toggle on saved words ----
  {
    const mine = [
      { id: 'v-give-da', lemma: 'give', sourceLang: 'da', definition: 'at give (Danish)', reps: 3, state: 2, stability: 20, lastReview: now - DAY, reviewDue: now - 1000, createdAt: now - 10 * DAY },
      { id: 'v-gift-de', lemma: 'gift', sourceLang: 'de', definition: 'poison (German)', reps: 0, createdAt: now - 5 * DAY },
      { id: 'v-braid', lemma: 'braid', sourceLang: 'en', definition: 'interlaced strands', reps: 0, createdAt: now - 4 * DAY },
      { id: 'v-fugue', lemma: 'fugue', sourceLang: 'en', definition: 'contrapuntal composition', reps: 0, createdAt: now - 3 * DAY },
      { id: 'v-known', lemma: 'knownword', sourceLang: 'en', definition: 'already mastered', reps: 2, state: 2, stability: 4, lastReview: now - DAY, reviewDue: now - 1000, createdAt: now - 10 * DAY },
    ];
    const userBook = { bookId: 'mine-geb', title: 'GEB', words: ['braid', 'fugue', 'knownword'], deleted: false, createdAt: 1, updatedAt: 1 };
    const shipped = new Map([['starter', ['give', 'gift', 'knownword']]]);
    const subs = [
      { bookId: 'starter', dailyNew: 5, active: true, createdAt: 1, updatedAt: 1 },
      { bookId: 'mine-geb', dailyNew: 5, active: true, createdAt: 2, updatedAt: 2 },
    ];
    const prog = [{ lemma: 'knownword', known: true, updatedAt: 1 }];
    const hctx = core.buildWordsContext(mine, prog, subs, shipped, [userBook]);

    // Danish "give" and German "gift" do NOT hijack the English word book entries.
    assert.equal(hctx.saved.has('give'), false, 'Danish give not placed in English ctx.saved');
    assert.equal(hctx.saved.has('gift'), false, 'German gift not placed in English ctx.saved');
    const starterEntries = core.scopeEntries('starter', hctx);
    assert.equal(starterEntries[0].id, 'wb:give', 'starter give stays English book entry');
    assert.equal(starterEntries[1].id, 'wb:gift', 'starter gift stays English book entry');
    const allEntries = core.scopeEntries('all', hctx);
    assert.ok(allEntries.some((e) => e.id === 'v-give-da'), 'Danish give kept in All');
    assert.ok(allEntries.some((e) => e.id === 'wb:give'), 'English book give also kept in All');

    // A made book whose words are ALL in My words still yields its unreviewed words in Learn.
    const madePlan = core.scopeReviewPlan('mine-geb', hctx, { now });
    assert.equal(madePlan.fresh, 2, 'made book picks unreviewed saved words braid and fugue');
    assert.equal(madePlan.due, 0, 'known && saved word excluded from due reviews');
    assert.deepEqual(madePlan.ids.sort(), ['v-braid', 'v-fugue']);
    assert.equal(core.bookProgress('mine-geb', hctx, now).due, 0, 'bookProgress excludes known && saved from due');
    assert.equal(core.bookProgress('mine-geb', hctx, now).known, 1, 'bookProgress counts known && saved as known');

    // Saved rows in wordbookListHtml and vocabEntryHtml expose wb-known toggle so users can mark/unmark Known.
    const wbHtml = core.wordbookListHtml(core.scopeEntries('mine-geb', hctx), { scope: 'mine-geb', limit: 10 });
    assert.match(wbHtml, /data-act="wb-known" data-q="braid" data-known="1"/, 'saved row in book can be marked known');
    assert.match(wbHtml, /data-act="wb-known" data-q="knownword" data-known="0" aria-pressed="true"/, 'saved known row in book can be unmarked');
    const vHtml = core.vocabEntryHtml({ ...mine[4], known: true }, true, now);
    assert.match(vHtml, /data-act="wb-known" data-q="knownword" data-known="0" aria-pressed="true"/, 'saved known row in My words can be unmarked');
    assert.match(vHtml, /Marked known/, 'known review fact shown in My words');
  }

  // ---- wordbook-sync dailyNew: null fallback, refresh() call, and saveBookWord sourceLang guard ----
  {
    const db = new SQL.Database();
    const core2 = loadCore();
    for (const stmt of core2.VOCAB_SCHEMA_SQL.split(';')) if (stmt.trim()) db.run(stmt);
    let refreshed = 0;
    const vdb = { ...sqlDb(db), refresh: async () => { refreshed += 1; } };
    let seqId = 0;
    core2.configureCore({ http: {}, sha256Hex: () => '', vocabDb: vdb, newId: () => `wb2-${++seqId}` });
    const nullGoalAcct = {
      getUser: async () => ({ id: 'u-null' }),
      sync: async () => ({
        changes: [
          { id: 'sub:starter', updatedAt: 1000, deleted: false, data: { dailyNew: null, active: true, createdAt: 1000 } },
          { id: 'sub:zhongkao', updatedAt: 1000, deleted: false, data: { dailyNew: 0, active: true, createdAt: 1000 } },
        ],
        cursor: 2,
        more: false,
      }),
    };
    await core2.syncWordbooks(nullGoalAcct);
    assert.equal(refreshed, 1, 'syncWordbooks calls vocabDb.refresh()');
    const subs2 = await core2.listWordbookSubs();
    assert.equal(subs2.find((s) => s.bookId === 'starter').dailyNew, 10, 'null dailyNew defaults to 10 (not 0)');
    assert.equal(subs2.find((s) => s.bookId === 'zhongkao').dailyNew, 0, 'explicit 0 dailyNew stays 0');

    // saveBookWord does NOT leak English book_words meaning/progress onto a Danish homograph.
    await core2.cacheBookWordMeaning('give', { definition: 'To transfer possession.' });
    await core2.reviewBookWord('give', 3, now);
    const daSaved = await core2.saveBookWord('give', { sourceLang: 'da', definition: 'At overdrage.' });
    assert.equal(daSaved.sourceLang, 'da');
    assert.equal(daSaved.definition, 'At overdrage.');
    assert.equal(daSaved.reps || 0, 0, 'Danish saveBookWord does not copy English book_words progress');
    const enSaved = await core2.saveBookWord('give', { sourceLang: 'en' });
    assert.equal(enSaved.sourceLang, 'en');
    assert.equal(enSaved.definition, 'To transfer possession.');
    assert.ok(enSaved.reps > 0, 'English saveBookWord carries English book_words progress');
  }

  console.log('test-wordbooks: all passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
