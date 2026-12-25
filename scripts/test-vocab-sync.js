/**
 * Notebook sync (packages/core/src/vocab-sync.ts): two devices, each with its own sql.js notebook,
 * syncing through one account. Checks edits, deletes, the same word saved on both devices, and that
 * the devices end up identical.
 *
 * Run: node scripts/test-vocab-sync.js
 * Against a running sync API, with an access token for a test user who has an empty notebook:
 *   PHEVERE_SYNC_TEST_API=http://127.0.0.1:8787 PHEVERE_SYNC_TEST_TOKEN=<token> node scripts/test-vocab-sync.js
 */
const assert = require('assert');
const path = require('path');
const esbuild = require('esbuild');
const initSqlJs = require('sql.js');

const root = path.join(__dirname, '..');
const API = process.env.PHEVERE_SYNC_TEST_API || '';
const TOKEN = process.env.PHEVERE_SYNC_TEST_TOKEN || '';

// One bundle of the core pieces under test; each device evaluates its own copy, so each has its
// own configureCore() state, as two installs would.
const bundle = esbuild.buildSync({
  stdin: {
    contents: `
      export { configureCore } from './src/runtime';
      export { addVocab, listVocab, removeVocab, updateVocabNote, findByLemma, getVocab, reviewVocab } from './src/vocab-store';
      export { syncVocab, foldStoredForms, foldStoredPlurals, foldSavedWord } from './src/vocab-sync';
      export { syncProgress } from './src/progress-sync';
      export { reviewBookWord } from './src/wordbook-store';
      export { VOCAB_SCHEMA_SQL } from './src/schema';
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

const tick = () => new Promise((r) => setTimeout(r, 3));

/** The account server's sync rules, in memory: newest updatedAt per id, seq-ordered pulls. */
function fakeServer() {
  const records = new Map();
  let seq = 0;
  return {
    sync(cursor, changes) {
      for (const c of changes) {
        const prev = records.get(c.id);
        if (prev && c.updatedAt <= prev.updatedAt) continue;
        records.set(c.id, { ...c, data: c.deleted ? null : c.data, seq: ++seq });
      }
      const out = [...records.values()].filter((r) => r.seq > cursor).sort((a, b) => a.seq - b.seq).slice(0, 500);
      return {
        changes: out.map(({ seq: _s, ...r }) => r),
        cursor: out.length ? out[out.length - 1].seq : cursor,
        more: out.length === 500,
      };
    },
  };
}

async function makeDevice(SQL, name, account) {
  const core = loadCore();
  const db = new SQL.Database();
  for (const stmt of core.VOCAB_SCHEMA_SQL.split(';')) if (stmt.trim()) db.run(stmt);
  const vocabDb = {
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
      return (await vocabDb.queryAll(sql, params))[0] || null;
    },
    async runWrite(sql, params = []) {
      db.run(sql, params);
    },
  };
  let n = 0;
  core.configureCore({
    http: {},
    sha256Hex: () => '',
    vocabDb,
    newId: () => `${name}-${String(++n).padStart(3, '0')}-${Math.random().toString(36).slice(2, 6)}`,
  });
  return {
    core,
    name,
    sync: () => core.syncVocab(account),
    async snapshot() {
      const rows = await core.listVocab(1000);
      return rows
        .map((r) => ({ id: r.id, lemma: r.lemma, definition: r.definition || '', note: r.note || '', updatedAt: r.updatedAt }))
        .sort((a, b) => (a.id < b.id ? -1 : 1));
    },
  };
}

// ---- Accounts: in-memory, or a real one on a running server ----

function fakeAccount(server) {
  return { getUser: async () => ({ id: 'user-1' }), sync: async (_ns, cursor, changes) => server.sync(cursor, JSON.parse(JSON.stringify(changes))) };
}

/**
 * A real account on a running Holarky API. Sign-in happens in a browser (Auth0), so this takes an
 * access token obtained there; both devices share it, which exercises the same sync calls.
 */
function liveAccount() {
  const sub = JSON.parse(Buffer.from(TOKEN.split('.')[1], 'base64url').toString('utf8')).sub;
  return {
    getUser: async () => ({ id: sub }),
    async sync(ns, cursor, changes) {
      const res = await fetch(`${API}/v1/sync/${ns}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ cursor, changes }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(`sync failed: ${res.status} ${body.error}`);
      return body;
    },
  };
}

async function main() {
  const SQL = await initSqlJs();
  let accountA;
  let accountB;
  if (API && TOKEN) {
    accountA = liveAccount();
    accountB = accountA;
    console.log(`using live server ${API}`);
  } else {
    const server = fakeServer();
    accountA = fakeAccount(server);
    accountB = fakeAccount(server);
  }
  const A = await makeDevice(SQL, 'a', accountA);
  const B = await makeDevice(SQL, 'b', accountB);
  const both = async () => {
    await A.sync();
    await B.sync();
    await A.sync();
  };

  // 1. A word saved on one device reaches the other with the same id.
  const apple = await A.core.addVocab({ lemma: 'apple', definition: 'a fruit' });
  await both();
  assert.deepStrictEqual((await B.core.findByLemma('apple'))?.id, apple.id);

  // 2. The newer edit wins on both devices.
  await tick();
  await A.core.updateVocabNote(apple.id, 'note from A');
  await tick();
  await B.core.updateVocabNote(apple.id, 'note from B');
  await both();
  assert.strictEqual((await A.core.findByLemma('apple'))?.note, 'note from B');

  // 3. A deletion travels.
  await tick();
  await A.core.removeVocab(apple.id);
  await both();
  assert.strictEqual(await B.core.findByLemma('apple'), null);

  // 4. An edit made after a deletion brings the word back everywhere.
  const pear = await A.core.addVocab({ lemma: 'pear' });
  await both();
  await tick();
  await A.core.removeVocab(pear.id);
  await tick();
  await B.core.updateVocabNote(pear.id, 'still studying this');
  await both();
  assert.strictEqual((await A.core.findByLemma('pear'))?.note, 'still studying this');

  // 5. The same word saved separately on both devices folds into one row.
  const brookA = await A.core.addVocab({ lemma: 'brook', definition: 'A small stream.' });
  await tick();
  const brookB = await B.core.addVocab({ lemma: 'Brook', note: 'saw it in a poem' });
  await both();
  await B.sync();
  const keepId = brookA.id < brookB.id ? brookA.id : brookB.id;
  for (const d of [A, B]) {
    const rows = (await d.core.listVocab(1000)).filter((r) => r.lemma.toLowerCase() === 'brook');
    assert.strictEqual(rows.length, 1, `${d.name} keeps one brook`);
    assert.strictEqual(rows[0].id, keepId);
    assert.strictEqual(rows[0].definition, 'A small stream.');
    assert.strictEqual(rows[0].note, 'saw it in a poem');
  }

  // 6. Many words, more than one page, and both devices identical at the end.
  for (let i = 0; i < 620; i++) await A.core.addVocab({ lemma: `word${i}` });
  await both();
  await B.sync();
  const [sa, sb] = [await A.snapshot(), await B.snapshot()];
  assert.strictEqual(sa.length, 620 + 2);
  assert.deepStrictEqual(sa, sb, 'devices converge');

  // 7. A sync with nothing new sends only what the server has not seen and receives nothing.
  const quiet = await A.sync();
  assert.strictEqual(quiet.received, 0);
  assert.strictEqual(quiet.merged, 0);

  // 7b. A word saved in the same millisecond a sync started still reaches the other device. With
  //     the clock frozen, the save and the previous sync share one timestamp.
  const realNow = Date.now;
  const frozen = realNow();
  Date.now = () => frozen;
  try {
    await A.sync();
    await A.core.addVocab({ lemma: 'samemillisecond' });
  } finally {
    Date.now = realNow;
  }
  await tick();
  await both();
  assert.ok(await B.core.findByLemma('samemillisecond'), 'a word saved in the millisecond of a sync is still sent');

  // 8. Where a word was saved travels with it; a later save does not replace it; a record from an
  //    older app, which knows nothing of it, leaves it in place.
  const ctx = { app: 'Acrobat', doc: 'GEB.pdf', page: 12, sentence: 'An Eternal Golden Braid.' };
  await A.core.addVocab({ lemma: 'braid', context: ctx });
  await both();
  assert.deepStrictEqual((await B.core.findByLemma('braid'))?.context, ctx, 'context reaches the other device');
  await tick();
  await B.core.addVocab({ lemma: 'braid', context: { app: 'Chrome', url: 'https://example.com/' } });
  assert.deepStrictEqual((await B.core.findByLemma('braid'))?.context, ctx, 'a later save keeps the first context');
  await both();
  await tick();
  const { context: _dropped, ...legacy } = await A.core.findByLemma('braid');
  await accountA.sync('phevere/vocab', 0, [{ id: legacy.id, updatedAt: Date.now(), deleted: false, data: { ...legacy, note: 'edited on an old phone' } }]);
  await both();
  for (const d of [A, B]) {
    const row = await d.core.findByLemma('braid');
    assert.strictEqual(row.note, 'edited on an old phone', `${d.name} takes the older app's edit`);
    assert.deepStrictEqual(row.context, ctx, `${d.name} keeps the context an older app did not send`);
  }

  // 9. The same spelling saved from two languages' entries is two words: "give" in English and in
  //    Danish. Each is found, saved and removed in its own language, and sync does not fold them.
  const giveEn = await A.core.addVocab({ lemma: 'give', definition: 'to transfer', sourceLang: 'en' });
  const giveDa = await A.core.addVocab({ lemma: 'give', definition: 'to yield', sourceLang: 'da' });
  assert.notStrictEqual(giveDa.id, giveEn.id, 'the Danish save does not update the English word');
  assert.strictEqual((await A.core.findByLemma('give', 'da'))?.id, giveDa.id);
  assert.strictEqual((await A.core.findByLemma('give', 'en'))?.id, giveEn.id);
  assert.strictEqual(await A.core.findByLemma('give', 'fr'), null, 'no French give is saved');
  await both();
  await B.sync();
  for (const d of [A, B]) {
    const rows = (await d.core.listVocab(2000)).filter((r) => r.lemma === 'give');
    assert.strictEqual(rows.length, 2, `${d.name} keeps both languages' give`);
  }
  await A.core.removeVocab((await A.core.findByLemma('give', 'da')).id);
  assert.strictEqual((await A.core.findByLemma('give', 'en'))?.id, giveEn.id, 'removing the Danish word keeps the English one');
  // A word saved before languages were kept (no language) is found as the language of its letters.
  const old = await A.core.addVocab({ lemma: 'brook2' });
  assert.strictEqual((await A.core.findByLemma('brook2', 'en'))?.id, old.id);

  // 10. Issue #3: folding a form whose definition is a GCIDE stub ("A. & n. from Squint, v.") clears
  //     the stub instead of carrying it onto the target lemma.
  if (!(API && TOKEN)) {
    const D = await makeDevice(SQL, 'd', accountA);
    const sqForm = await D.core.addVocab({
      lemma: 'squinting',
      sourceLang: 'en',
      definition: 'A. & n. from Squint, v.\nPresent participle of squint.',
      sources: ["Webster's Unabridged 1913 (GCIDE)"],
    });
    await D.core.foldSavedWord(sqForm);
    const squintRow = await D.core.findByLemma('squint', 'en');
    assert.ok(squintRow, 'squinting folded to squint');
    assert.strictEqual(squintRow.definition || '', '', 'GCIDE stub cleared instead of kept on folded row');

    // Folding into an existing target row also refuses to append GCIDE stubs.
    const host = await D.core.addVocab({
      lemma: 'endorse',
      sourceLang: 'en',
      definition: 'To declare one’s public approval or support of.',
    });
    const form2 = await D.core.addVocab({
      lemma: 'endorsing',
      sourceLang: 'en',
      definition: 'Same as Indorsing.\nPresent participle of endorse.',
    });
    await D.core.foldSavedWord(form2);
    const afterHost = await D.core.findByLemma('endorse', 'en');
    assert.strictEqual(afterHost.id, host.id);
    assert.strictEqual(afterHost.definition, 'To declare one’s public approval or support of.', 'stub not appended to host');

    // 11. Issue #5 Bug 5.6: out-of-order sync (answer_history arrives before vocab row, or word
    //     reviewed in a book before being saved to My words) replays schedule onto the new vocab row.
    const multiServer = (() => {
      const spaces = new Map();
      let seq = 0;
      return {
        sync(ns, cursor, changes) {
          if (!spaces.has(ns)) spaces.set(ns, new Map());
          const records = spaces.get(ns);
          for (const c of changes) {
            const prev = records.get(c.id);
            if (ns === 'phevere/progress' && prev && !c.id.startsWith('state:')) continue;
            if (ns !== 'phevere/progress' && prev && c.updatedAt <= prev.updatedAt) continue;
            const data = c.deleted ? null : c.data;
            if (ns === 'phevere/vocab' && data) {
              for (const k of ['reviewDue', 'reviewInterval', 'ease', 'reps', 'stability', 'difficulty', 'state', 'lapses', 'lastReview', 'learningSteps']) {
                delete data[k];
              }
            }
            records.set(c.id, { ...c, data, seq: ++seq });
          }
          const out = [...records.values()].filter((r) => r.seq > cursor).sort((a, b) => a.seq - b.seq);
          return { changes: out.map(({ seq: _s, ...r }) => r), cursor: out.length ? out[out.length - 1].seq : cursor, more: false };
        },
      };
    })();
    const multiAcct = {
      getUser: async () => ({ id: 'u-ooo' }),
      sync: async (ns, c, ch) => multiServer.sync(ns, c, JSON.parse(JSON.stringify(ch))),
    };
    const dev1 = await makeDevice(SQL, 'o1', multiAcct);
    const dev2 = await makeDevice(SQL, 'o2', multiAcct);
    const t0 = Date.now() - 60_000;
    const savedLantern = await dev1.core.addVocab({ lemma: 'lantern', definition: 'A portable lamp.', sourceLang: 'en' });
    await dev1.core.reviewVocab(savedLantern.id, 3, t0, { kind: 'meaning-choice', correct: true, ms: 2500 });
    await dev1.core.reviewVocab(savedLantern.id, 3, t0 + 10 * 60_000, { kind: 'word-choice', correct: true, ms: 2200 });
    await dev1.core.syncVocab(multiAcct);
    await dev1.core.syncProgress(multiAcct);

    // Device 2 pulls progress FIRST (before vocab!), then pulls vocab.
    await dev2.core.syncProgress(multiAcct);
    await dev2.core.syncVocab(multiAcct);
    const onDev2 = await dev2.core.findByLemma('lantern', 'en');
    assert.ok(onDev2, 'lantern arrived on dev2');
    assert.strictEqual(onDev2.reps, 2, 'Bug 5.6: out-of-order vocab insert replays existing answer_history');
    assert.ok(onDev2.stability > 0, 'FSRS stability restored on newly inserted vocab row');

    // Homograph safety: a Danish "give" arriving after English "give" was reviewed stays reps = 0.
    await tick();
    const tGive = Date.now();
    const giveEn1 = await dev1.core.addVocab({ lemma: 'give', definition: 'To transfer.', sourceLang: 'en' });
    await dev1.core.reviewVocab(giveEn1.id, 3, tGive + 10, { kind: 'meaning-choice', correct: true, ms: 2000 });
    await dev1.core.addVocab({ lemma: 'give', definition: 'At give.', sourceLang: 'da' });
    await dev1.core.syncVocab(multiAcct);
    await dev1.core.syncProgress(multiAcct);
    await dev2.core.syncVocab(multiAcct);
    await dev2.core.syncProgress(multiAcct);
    const dev2En = await dev2.core.findByLemma('give', 'en');
    const dev2Da = await dev2.core.findByLemma('give', 'da');
    assert.strictEqual(dev2En.reps, 1, 'English give keeps its review');
    assert.strictEqual(dev2Da.reps, 0, 'Danish give does not steal English give schedule');

    // 12. reviewVocab does NOT bump updated_at: reviewing on A never overwrites a note edit on B
    //     and never resurrects a word deleted on B.
    const rvServer = fakeServer();
    const rvAcct = fakeAccount(rvServer);
    const rvA = await makeDevice(SQL, 'rva', rvAcct);
    const rvB = await makeDevice(SQL, 'rvb', rvAcct);
    const keepWord = await rvA.core.addVocab({ lemma: 'solstice', definition: 'Turning point of the sun.' });
    const delWord = await rvA.core.addVocab({ lemma: 'equinox', definition: 'Equal day and night.' });
    await rvA.sync();
    await rvB.sync();
    await tick();
    // Device B edits note on solstice and deletes equinox.
    await rvB.core.updateVocabNote(keepWord.id, 'edited on B');
    await rvB.core.removeVocab(delWord.id);
    await tick();
    // Later, Device A reviews both words locally.
    const beforeKeepAt = (await rvA.core.getVocab(keepWord.id)).updatedAt;
    const beforeDelAt = (await rvA.core.getVocab(delWord.id)).updatedAt;
    await rvA.core.reviewVocab(keepWord.id, 3, Date.now() + 5000);
    await rvA.core.reviewVocab(delWord.id, 3, Date.now() + 5000);
    assert.strictEqual((await rvA.core.getVocab(keepWord.id)).updatedAt, beforeKeepAt, 'reviewVocab leaves updated_at untouched');
    assert.strictEqual((await rvA.core.getVocab(delWord.id)).updatedAt, beforeDelAt, 'reviewVocab leaves updated_at untouched');
    await rvB.sync();
    await rvA.sync();
    await rvB.sync();
    assert.strictEqual((await rvA.core.findByLemma('solstice'))?.note, 'edited on B', 'review on A does not overwrite B note edit');
    assert.strictEqual((await rvB.core.findByLemma('solstice'))?.note, 'edited on B', 'B keeps its note edit');
    assert.strictEqual(await rvA.core.findByLemma('equinox'), null, 'review on A does not resurrect word deleted on B');
    assert.strictEqual(await rvB.core.findByLemma('equinox'), null, 'equinox stays deleted on B');

    // 13. Homograph guards in foldStoredForm & foldStoredPlurals: English "giving" never merges into
    //     Danish "give", and non-English plurals are not folded by foldStoredPlurals.
    const homDev = await makeDevice(SQL, 'hom', rvAcct);
    const daGive = await homDev.core.addVocab({ lemma: 'give', sourceLang: 'da', definition: 'at overdrage' });
    const enGiving = await homDev.core.addVocab({ lemma: 'giving', sourceLang: 'en', definition: 'Present participle of give.' });
    await homDev.core.foldSavedWord(enGiving);
    const daAfter = await homDev.core.getVocab(daGive.id);
    const enAfter = await homDev.core.findByLemma('give', 'en');
    assert.ok(daAfter && daAfter.sourceLang === 'da' && daAfter.definition === 'at overdrage', 'Danish give untouched by folding English giving');
    assert.ok(enAfter && enAfter.id !== daGive.id, 'English giving folded to its own English give row');
    await homDev.core.addVocab({ lemma: 'chats', sourceLang: 'fr', definition: 'plural of chat' });
    await homDev.core.foldStoredPlurals();
    assert.ok(await homDev.core.findByLemma('chats', 'fr'), 'foldStoredPlurals skips non-English rows');

    // 14. Page-2 network failure preserves carried FSRS progress both when survivor arrives on page 1
    //     and when survivor arrives on page 2 after retry.
    let failOnce = true;
    const pagedAcct = {
      getUser: async () => ({ id: 'u-paged' }),
      async sync(_ns, cursor) {
        if (cursor === 0) {
          return {
            changes: [
              { id: 'old-same-page', updatedAt: 5000, deleted: true, data: null },
              { id: 'new-same-page', updatedAt: 5000, deleted: false, data: { lemma: 'zephyr', sourceLang: 'en', definition: 'A gentle breeze.' } },
              { id: 'old-next-page', updatedAt: 5000, deleted: true, data: null },
            ],
            cursor: 1,
            more: true,
          };
        }
        if (failOnce) {
          failOnce = false;
          throw new Error('network timeout on page 2');
        }
        return {
          changes: [
            { id: 'new-next-page', updatedAt: 5000, deleted: false, data: { lemma: 'mistral', sourceLang: 'en', definition: 'A cold north wind.' } },
          ],
          cursor: 2,
          more: false,
        };
      },
    };
    const pDev = await makeDevice(SQL, 'pg', pagedAcct);
    // Insert local rows with FSRS progress under the old ids.
    await pDev.core.addVocab({ lemma: 'zephyr', sourceLang: 'en', definition: 'breeze' });
    await pDev.core.addVocab({ lemma: 'mistral', sourceLang: 'en', definition: 'wind' });
    const zRow = await pDev.core.findByLemma('zephyr', 'en');
    const mRow = await pDev.core.findByLemma('mistral', 'en');
    // Review them so they carry real FSRS progress, then re-key to match the tombstone ids.
    await pDev.core.reviewVocab(zRow.id, 3, Date.now() - 10_000);
    await pDev.core.reviewVocab(zRow.id, 3, Date.now() - 5_000);
    await pDev.core.reviewVocab(mRow.id, 3, Date.now() - 10_000);
    await pDev.core.reviewVocab(mRow.id, 3, Date.now() - 5_000);
    // Re-run via sql.js direct id update on a clean device with deterministic ids:
    const pDb = new SQL.Database();
    const pCore = loadCore();
    for (const stmt of pCore.VOCAB_SCHEMA_SQL.split(';')) if (stmt.trim()) pDb.run(stmt);
    const pVocabDb = {
      ready: async () => {},
      initError: () => null,
      async queryAll(sql, params = []) {
        const st = pDb.prepare(sql);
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
        return (await pVocabDb.queryAll(sql, params))[0] || null;
      },
      async runWrite(sql, params = []) {
        pDb.run(sql, params);
      },
    };
    const fixedIds = ['old-same-page', 'old-next-page'];
    pCore.configureCore({ http: {}, sha256Hex: () => '', vocabDb: pVocabDb, newId: () => fixedIds.shift() || 'extra' });
    const oldZ = await pCore.addVocab({ lemma: 'zephyr', sourceLang: 'en', definition: 'breeze' });
    const oldM = await pCore.addVocab({ lemma: 'mistral', sourceLang: 'en', definition: 'wind' });
    await pCore.reviewVocab(oldZ.id, 3, Date.now() - 20_000);
    await pCore.reviewVocab(oldZ.id, 3, Date.now() - 10_000);
    await pCore.reviewVocab(oldM.id, 3, Date.now() - 20_000);
    await pCore.reviewVocab(oldM.id, 3, Date.now() - 10_000);
    pDb.run(`UPDATE vocab SET updated_at = 1000`);
    await assert.rejects(() => pCore.syncVocab(pagedAcct), /network timeout on page 2/);
    // Even after page 2 failed, same-page survivor already received carried progress!
    const zMid = await pCore.getVocab('new-same-page');
    assert.ok(zMid && zMid.reps === 2 && zMid.stability > 0, 'page-1 carried progress flushed before page-2 failure');
    // Retry sync: page 2 succeeds and delivers new-next-page, which receives persisted carried progress!
    await pCore.syncVocab(pagedAcct);
    const mAfter = await pCore.getVocab('new-next-page');
    assert.ok(mAfter && mAfter.reps === 2 && mAfter.stability > 0, 'cross-page carried progress survived page-2 failure');
  }

  console.log(`test-vocab-sync: ok (${API && TOKEN ? 'live server' : 'in-memory server'})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
