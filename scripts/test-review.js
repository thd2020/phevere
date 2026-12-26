/**
 * Quiz review and FSRS scheduling (packages/core/src/review-quiz.ts, review-schedule.ts,
 * notebook-review.ts): the queue, which question a word gets, wrong options, answer checking and
 * grading, the session flow, the FSRS update, the column migration and sync of the new fields.
 *
 * Run: node scripts/test-review.js
 */
const assert = require('assert/strict');
const path = require('path');
const esbuild = require('esbuild');
const initSqlJs = require('sql.js');

const root = path.join(__dirname, '..');
const bundle = esbuild.buildSync({
  stdin: {
    contents: `
      export * from './src/review-quiz';
      export * from './src/review-schedule';
      export { reviewHtml, MARK_MS } from './src/notebook-review';
      export { learnTodayHtml } from './src/learn-view';
      export { buildWordsContext } from './src/wordbooks';
      export { accountPanelHtml, deleteEmailMatches } from './src/account-view';
      export { configureCore } from './src/runtime';
      export { addVocab, listVocab, getVocab, findByLemma, reviewVocab, updateVocabNote, refreshFromLookup, listCorruptedVocab, onVocabChanged } from './src/vocab-store';
      export { syncVocab } from './src/vocab-sync';
      export { listAnswerHistory, replaySchedule, historyByWord, skillMastery, skillFor, localLemma, recordLemmaAliases } from './src/answer-history';
      export { reviewBookWord, setBookWordKnown, listBookProgress, rebuildWordSchedule, subscribeWordbook, listWordbookSubs, cacheBookWordMeaning, listCorruptedBookWords } from './src/wordbook-store';
      export { startedTodayFromHistory, mineStartedTodayFromHistory } from './src/wordbooks';
      export { syncProgress, getSyncedReviewGoal, setSyncedReviewGoal } from './src/progress-sync';
      export { syncWordbooks } from './src/wordbook-sync';
      export { AccountController, syncProgressForAccount } from './src/account';
      export { isStubOrCrossRefGloss, isGrammaticalFormOfGloss } from './src/lookup-policy';
      export { lookupSettled, vocabPayloadFromResult, savedSenses, isCorruptedVocabDefinition } from './src/vocab-payload';
      export { HolarkyAccountError } from './src/holarky-account';
      export { VOCAB_SCHEMA_SQL, vocabColumnMigrations } from './src/schema';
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

const core = loadCore();
const DAY = 86_400_000;
const MIN = 60_000;
const now = new Date(2026, 10, 3, 10, 0, 0).getTime();

/* ------------------------------------------------------------------ queue */
{
  const words = [
    { id: 'due1', lemma: 'a', reps: 3, state: 2, stability: 5, reviewDue: now - 2 * DAY, createdAt: now - 30 * DAY },
    { id: 'due2', lemma: 'b', reps: 3, state: 2, stability: 5, reviewDue: now - DAY, createdAt: now - 30 * DAY },
    { id: 'later', lemma: 'c', reps: 3, state: 2, stability: 9, reviewDue: now + 3 * DAY, createdAt: now - 30 * DAY },
    // Saved by addVocab: due time equals save time, never reviewed.
    { id: 'new1', lemma: 'd', reps: 0, reviewDue: now - 5 * DAY, createdAt: now - 5 * DAY },
    { id: 'new2', lemma: 'e', reps: 0, reviewDue: now - 4 * DAY, createdAt: now - 4 * DAY },
    { id: 'new3', lemma: 'f', reps: 0, createdAt: now - 3 * DAY },
  ];
  const q = core.reviewQueue(words, 2, now);
  assert.deepEqual(q, ['due1', 'new1', 'due2', 'new2'], 'due words oldest first, new words spread among them, goal respected');
  assert.deepEqual(core.reviewQueue(words, 2, now, 2), ['due1', 'due2'], 'new words started today count against the goal');
  assert.ok(!q.includes('later'));
  // An SM-2 "Again" left reps at 0 with the due time after the save time: still a review.
  assert.equal(core.isNewWord({ reps: 0, reviewDue: now, createdAt: now - DAY }), false);
  assert.equal(core.isNewWord({ reps: 0, reviewDue: now - DAY, createdAt: now - DAY }), true);
}

/* -------------------------------------------- what Learn leaves out */
{
  // Saved entries like those in a real notebook: a math sign, a Chinese line translated as a
  // sentence, ISO codes filed under Symbol, and a translation that only echoes the headword.
  const odd = [
    { id: 'psi', lemma: '𝜓', partOfSpeech: 'symbol', sourceLang: 'en', definition: 'Psychology.\nPsychiatry.\nA wavefunction.', reps: 0, createdAt: now - 9 * DAY },
    { id: 'line', lemma: '曹雪芹写贵重物品:金丝ハ宝攒珠', partOfSpeech: 'sentence', sourceLang: 'ja', definition: 'Translation from JA to ZH', reps: 0, createdAt: now - 8 * DAY },
    { id: 'lil', lemma: 'LIL', partOfSpeech: 'symbol', sourceLang: 'en', definition: 'ISO 639-3 language code for Lillooet.\nA book.', reps: 0, createdAt: now - 7 * DAY },
    { id: 'and', lemma: 'AND', partOfSpeech: 'symbol', sourceLang: 'en', definition: 'ISO 639-3 language code for Ansus.\nAs a coordinating conjunction.', reps: 0, createdAt: now - 6 * DAY },
    { id: 'code', lemma: 't/cpcif', definition: 'tcpcif', reps: 0, createdAt: now - 5 * DAY },
    { id: 'dots', lemma: '…?!', definition: 'punctuation', reps: 0, createdAt: now - 5 * DAY },
    { id: 'long', lemma: 'the quick brown fox jumps over the lazy dog again and again', definition: 'a pangram', reps: 0, createdAt: now - 5 * DAY },
    // Untagged, but the lookup would have sent it to translation: a CJK line of more than twelve characters.
    { id: 'zh', lemma: '我昨天在图书馆借了三本关于历史的书', definition: 'Translation from ZH to EN', reps: 0, createdAt: now - 5 * DAY },
  ];
  const words = [
    { id: 'pm', lemma: 'papier-mâché', partOfSpeech: 'noun', definition: 'Alternative spelling of papier-mâché. [Torn-up paper mixed with paste.]', reps: 0, createdAt: now - 4 * DAY },
    { id: 'cd', lemma: 'cease and desist', partOfSpeech: 'verb', definition: 'To stop and not resume an action.', reps: 0, createdAt: now - 3 * DAY },
    { id: 'gu', lemma: 'give up', partOfSpeech: 'verb', definition: 'To stop trying.', reps: 0, createdAt: now - 2 * DAY },
    { id: 'zhw', lemma: '图书馆', sourceLang: 'zh', definition: 'library', reps: 0, createdAt: now - 2 * DAY },
    { id: 'mustard', lemma: 'mustard yellow', definition: '芥末黄', reps: 0, createdAt: now - DAY },
    { id: 'bird', lemma: 'a bird in the hand is worth two in the bush', partOfSpeech: 'proverb', definition: 'Something you have is worth more than something you might get.', reps: 0, createdAt: now - DAY },
    // A book word not looked up yet has no meaning; it stays for the plain card.
    { id: 'wb:abandon', lemma: 'abandon', reps: 0 },
  ];
  for (const e of odd) assert.equal(core.isLearnable(e), false, `${e.lemma} is not studied in Learn`);
  for (const e of words) assert.equal(core.isLearnable(e), true, `${e.lemma} is studied in Learn`);

  // Not in today's plan, its counts or the stages, however many new-word slots are free.
  const plan = core.reviewPlan([...odd, ...words.slice(0, 2)], 20, now);
  assert.deepEqual(plan.ids, ['pm', 'cd']);
  assert.equal(plan.fresh, 2);
  const html = core.reviewHtml([...odd, ...words.slice(0, 2)], core.startReview([...odd, ...words.slice(0, 2)], 20, now), 20, { now });
  assert.match(html, /aria-label="0 mature, 0 young, 0 learning, 2 new"/);
  // A reviewed one due today is not asked either.
  const dueSign = { ...odd[0], reps: 3, state: 2, stability: 5, lastReview: now - 5 * DAY, reviewDue: now - DAY };
  assert.equal(core.reviewPlan([dueSign, words[0]], 10, now).due, 0);
  assert.match(core.reviewHtml([dueSign, words[0]], core.startReview([dueSign, words[0]], 10, now), 10, { now }), /aria-label="0 mature, 0 young, 0 learning, 1 new"/);

  // Re-looked up as a sentence mid-round: skipped when its turn comes, never asked.
  const round = core.startReview(words.slice(0, 3), 10, now);
  round.started = true;
  assert.equal(round.queue[0], 'pm');
  const changed = [{ ...words[0], partOfSpeech: 'sentence', definition: 'Translation from FR to EN' }, ...words.slice(1, 3)];
  assert.equal(core.ensureReviewQuestion(round, changed, { now }).id, 'cd');
  assert.deepEqual(round.queue, ['cd', 'gu']);
}

/* -------------------------------------------------------------- strength */
{
  assert.equal(core.memoryLevel({ reps: 0, createdAt: now }), 0);
  assert.equal(core.memoryLevel({ reps: 1, state: 1, stability: 3 }), 1, 'learning');
  assert.equal(core.memoryLevel({ reps: 5, state: 3, stability: 30 }), 1, 'relearning after a lapse');
  assert.equal(core.memoryLevel({ reps: 3, state: 2, stability: 2 }), 1);
  assert.equal(core.memoryLevel({ reps: 3, state: 2, stability: 10 }), 2);
  assert.equal(core.memoryLevel({ reps: 6, state: 2, stability: 40 }), 3);
  assert.equal(core.memoryLevel({ reps: 4, reviewInterval: 25, reviewDue: now, createdAt: now - 90 * DAY }), 3, 'SM-2 rows use the interval');
}

/* ----------------------------------------------------- text helpers, typing */
{
  assert.equal(core.maskWord('the act of ignoring something; ignored', 'ignore'), 'the act of … something; …');
  assert.equal(core.maskWord('running quickly, a runway', 'run'), '… quickly, a runway');
  assert.equal(core.maskWord('more happy; happiest of all', 'happy'), 'more …; … of all');
  assert.deepEqual(core.clozeFrom({ lemma: 'ignore', note: 'Short. She ignored the warning signs completely.' }), {
    sentence: 'She _____ the warning signs completely.',
    form: 'ignored',
  });
  assert.equal(core.clozeFrom({ lemma: 'ignore', note: 'ignore this' }), null, 'too short to be a sentence');
  // A saved noun is not asked as a verb form a rare sense has ("erranded", "fowling").
  const servants = 'All the servants were on holiday or erranded out of the house. She ran three errands for her aunt.';
  assert.equal(core.clozeFrom({ lemma: 'errand', partOfSpeech: 'noun', note: servants }).form, 'errands');
  assert.equal(core.clozeFrom({ lemma: 'fowl', partOfSpeech: 'noun', note: 'We took our guns and went fowling.' }), null);
  assert.equal(core.clozeFrom({ lemma: 'fowl', partOfSpeech: 'noun, verb', note: 'We took our guns and went fowling.' }).form, 'fowling');
  assert.equal(core.clozeFrom({ lemma: 'errand', note: servants }).form, 'erranded', 'no part of speech: every form');
  assert.equal(core.checkTyped('Serendipity', ['serendipity']), 'right');
  // Duolingo's typo rule: one letter missing, extra, replaced or swapped with its neighbour, and
  // the slip must not spell another word.
  assert.equal(core.checkTyped('serendiptiy', ['serendipity']), 'typo', 'one swap');
  for (const t of ['strt', 'stert', 'strart', 'satrt']) assert.equal(core.checkTyped(t, ['start']), 'typo', t);
  assert.equal(core.checkTyped('stret', ['start']), 'wrong', 'two slips');
  assert.equal(core.checkTyped('starts', ['start']), 'wrong', 'another form of the word');
  assert.equal(core.checkTyped('used', ['use']), 'wrong', 'another form of the word');
  core.registerListedWords(['star', 'smart', 'he', 'cat']);
  assert.equal(core.checkTyped('star', ['start']), 'wrong', 'a slip that spells a listed word');
  assert.equal(core.checkTyped('smart', ['start']), 'wrong');
  assert.equal(core.checkTyped('te', ['the']), 'typo', 'a three-letter word still gets one slip');
  assert.equal(core.checkTyped('he', ['the']), 'wrong', '"he" is a word');
  assert.equal(core.checkTyped('cat', ['cot']), 'wrong', '"cat" is a word');
  assert.equal(core.checkTyped('og', ['of']), 'wrong', 'no slip in a word under three letters');
  assert.equal(core.checkTyped('lok aftr', ['look after']), 'typo', 'one slip in each word of a phrase');
  assert.equal(core.checkTyped('lok afer', ['look after']), 'typo');
  assert.equal(core.checkTyped('look', ['look after']), 'wrong', 'a missing word is not a typo');
  // The other national spelling is the same word, when it is a listed word; both word books list both.
  core.registerListedWords(['colour', 'color', 'centre', 'center', 'realise', 'realize', 'four', 'for']);
  assert.equal(core.checkTyped('colour', ['color']), 'right', 'British spelling of an American answer');
  assert.equal(core.checkTyped('Center', ['centre']), 'right');
  assert.equal(core.checkTyped('realize it', ['realise it']), 'right');
  assert.equal(core.checkTyped('colur', ['colour']), 'typo');
  assert.equal(core.checkTyped('precize', ['precise']), 'typo', 'an unlisted spelling is still a typo');
  assert.equal(core.checkTyped('four', ['for']), 'wrong', 'a short word is not folded');
  // A space or hyphen missed inside a phrase or compound is a typo.
  assert.equal(core.checkTyped('icecream', ['ice cream']), 'typo');
  assert.equal(core.checkTyped('ice-cream', ['ice cream']), 'typo');
  assert.equal(core.checkTyped('well known', ['well-known']), 'typo');
  assert.equal(core.checkTyped('a part', ['apart']), 'wrong', 'splitting a one-word answer is not a typo');
  const marks = (t, a) => (core.typoMarks(t, a) || []).map((p) => (p.slip ? `[${p.text}]` : p.text)).join('');
  assert.equal(marks('harbuor', 'harbour'), 'harb[ou]r', 'a swap marks both letters');
  assert.equal(marks('harbur', 'harbour'), 'harb[o]ur', 'a missing letter is marked');
  assert.equal(marks('harbeur', 'harbour'), 'harb[o]ur', 'a replaced letter is marked');
  assert.equal(marks('harbiour', 'harbour'), 'har[b]our', 'an extra letter marks the one it followed');
  assert.equal(marks('lok aftr', 'look after'), 'lo[o]k aft[e]r');
  assert.equal(core.typoMarks('stret', 'start'), null);
  assert.equal(marks('colour lok', 'color look'), 'color lo[o]k', 'the other spelling is not marked');
  assert.equal(core.checkTyped('to abandon', ['abandon']), 'right');
  assert.equal(core.checkTyped('cafe', ['café']), 'right');
  assert.equal(core.checkTyped('', ['x']), 'wrong');
  assert.equal(core.editDistance('kitten', 'sitting'), 3);
}

/* ---------------------------------------------------------------- grading */
{
  assert.equal(core.autoGrade('meaning-choice', 'wrong', 1000), 1);
  assert.equal(core.autoGrade('meaning-choice', 'right', 3000), 3);
  assert.equal(core.autoGrade('meaning-choice', 'right', 12000), 2, 'slow recognition is Hard');
  assert.equal(core.autoGrade('word-choice', 'right', 500), 3, 'recognition never earns Easy');
  assert.equal(core.autoGrade('recall', 'right', 3500, 8), 4, 'quick recall is Easy');
  assert.equal(core.autoGrade('recall', 'right', 9000, 8), 3);
  assert.equal(core.autoGrade('recall', 'right', 20000, 8), 2);
  assert.equal(core.autoGrade('recall', 'typo', 2000, 8), 3, 'a quick typo is Good, never Easy');
  assert.equal(core.autoGrade('recall', 'typo', 20000, 8), 2, 'a slow typo is Hard');
  assert.equal(core.autoGrade('recall', 'typo', 2000, 8, { hintShare: 0.2 }), 2, 'hints still lower a typo');
  assert.equal(core.autoGrade('recall', 'typo', 2000, 8, { hintShare: 0.5 }), 1);
  assert.equal(core.autoGrade('cloze', 'wrong', 2000, 8), 1);
}

/* ------------------------------------------------- distractors, questions */
const pool = [
  { id: 't', lemma: 'abandon', partOfSpeech: 'verb', sourceLang: 'en', definition: 'to leave behind for good', reps: 0, createdAt: now },
  { id: 'v1', lemma: 'abolish', partOfSpeech: 'verb', sourceLang: 'en', definition: 'to end a law or system officially' },
  { id: 'v2', lemma: 'absorb', partOfSpeech: 'verb', sourceLang: 'en', definition: 'to take in a liquid' },
  { id: 'v3', lemma: 'accuse', partOfSpeech: 'verb', sourceLang: 'en', definition: 'to say someone did wrong' },
  { id: 'n1', lemma: 'harbour', partOfSpeech: 'noun', sourceLang: 'en', definition: 'a sheltered place for ships' },
  { id: 'n2', lemma: 'lantern', partOfSpeech: 'noun', sourceLang: 'en', definition: 'a lamp with a case' },
  { id: 'dup', lemma: 'desert', partOfSpeech: 'verb', sourceLang: 'en', definition: 'to leave behind for good' },
  { id: 'self', lemma: 'abandons', partOfSpeech: 'verb', sourceLang: 'en', definition: 'third person of abandon' },
  { id: 'zh', lemma: '放弃', partOfSpeech: 'verb', sourceLang: 'zh', definition: 'to give up' },
];
{
  const rand = core.seededRandom(7);
  const lures = core.pickDistractors(pool[0], pool, 'meaning', 3, rand);
  assert.equal(lures.length, 3);
  const ids = lures.map((e) => e.id);
  assert.ok(ids.every((id) => ['v1', 'v2', 'v3'].includes(id)), `same part of speech first: ${ids}`);
  assert.ok(!ids.includes('dup'), 'no option with the same meaning');
  assert.ok(!ids.includes('self'), 'no option that names the word');
  assert.ok(!ids.includes('zh'), 'no option in another script');
  const words = core.pickDistractors(pool[0], pool, 'word', 3, core.seededRandom(3)).map((e) => e.lemma);
  assert.ok(!words.includes('abandon') && !words.includes('放弃'));

  const q0 = core.buildQuestion(pool[0], pool, { audio: true, now }, core.seededRandom(1));
  assert.equal(q0.kind, 'meaning-choice', 'a new word starts with recognising its meaning');
  assert.equal(q0.options.length, 4);
  assert.equal(q0.options[q0.correct], 'to leave behind for good');
  assert.equal(new Set(q0.options).size, 4);

  const learning = { ...pool[0], reps: 2, state: 1, stability: 2, lastReview: now - DAY };
  const kinds1 = new Set();
  for (let s = 0; s < 30; s++) kinds1.add(core.buildQuestion(learning, pool, { audio: true, now }, core.seededRandom(s)).kind);
  assert.ok(kinds1.has('word-choice'), 'a learning word recalls the word from four');
  assert.ok([...kinds1].every((k) => ['word-choice', 'meaning-choice'].includes(k)), `no listening first thing in a session, and a fresh word is not spelled: ${[...kinds1]}`);
  const heavy = new Array(8).fill('word-choice');
  const kindsHeavy = new Set();
  for (let s = 0; s < 30; s++) kindsHeavy.add(core.buildQuestion(learning, pool, { audio: true, now, asked: heavy }, core.seededRandom(s)).kind);
  assert.ok(kindsHeavy.has('listen-choice'), 'a session full of meaning questions turns to listening');
  assert.ok([...kindsHeavy].every((k) => ['listen-choice', 'recall', 'spell-tiles'].includes(k)), `or to spelling: ${[...kindsHeavy]}`);
  const noAudio = new Set();
  for (let s = 0; s < 30; s++) noAudio.add(core.buildQuestion(learning, pool, { audio: false, now, asked: heavy }, core.seededRandom(s)).kind);
  assert.ok(!noAudio.has('listen-choice'), 'no listening question with sound off');

  const firm = { ...pool[0], reps: 4, state: 2, stability: 10, lastReview: now - 10 * DAY };
  const kinds2 = new Set();
  for (let s = 0; s < 40; s++) kinds2.add(core.buildQuestion(firm, pool, { audio: true, now }, core.seededRandom(s)).kind);
  assert.deepEqual([...kinds2], ['recall'], 'a word held for days is typed; no cloze without a sentence');
  const spelled = new Array(8).fill('recall');
  assert.equal(core.buildQuestion(firm, pool, { audio: true, now, asked: spelled }, core.seededRandom(1)).kind, 'listen-type', 'listening balances a spelling-heavy session');
  // A new word coming back in its first session is recognised again, never spelled: spelling waits for a later day.
  for (const repeat of [1, 2]) {
    for (let s = 0; s < 20; s++) {
      const k = core.buildQuestion(pool[0], pool, { now, repeat, audio: true, asked: new Array(6).fill('meaning-choice') }, core.seededRandom(s)).kind;
      assert.ok(!core.TYPED_KINDS.includes(k), `repeat ${repeat} of a new word asked ${k}`);
    }
  }
  const recall = core.buildQuestion(firm, pool, { audio: false, now }, core.seededRandom(2));
  assert.equal(recall.kind, 'recall');
  assert.equal(recall.hint, 'a');
  assert.equal(recall.prompt, 'to leave behind for good');

  const strong = { ...firm, stability: 60, note: 'They had to abandon the car in the snow.' };
  let cloze = null;
  for (let s = 0; s < 20 && !cloze; s++) {
    const q = core.buildQuestion(strong, pool, { audio: true, now }, core.seededRandom(s));
    assert.ok(core.TYPED_KINDS.includes(q.kind), `a mature word is produced, not recognised: ${q.kind}`);
    if (q.kind === 'cloze') cloze = q;
  }
  assert.ok(cloze, 'a mature word with a sentence gets the gap');
  assert.equal(cloze.prompt, 'They had to _____ the car in the snow.');

  const bare = { id: 'b', lemma: 'zephyr', reps: 0, createdAt: now };
  assert.equal(core.buildQuestion(bare, [bare], { audio: false, now }).kind, 'flash', 'nothing else can be asked');
  assert.equal(core.buildQuestion(bare, [bare, ...pool], { audio: true, now }, core.seededRandom(1)).kind, 'flash', 'a word without senses shows itself first, never forced into listening');
}

/* ------------------------------------------ forms, unusable senses, mix */
{
  // Two forms or spellings of one word are never offered together, and the lemma is the answer.
  assert.ok(core.sameLemma('vicissitude', 'vicissitudes'));
  assert.ok(core.sameLemma('glean', 'gleaned'));
  assert.ok(core.sameLemma('colour', 'color'));
  assert.ok(core.sameLemma('travelled', 'traveled'));
  assert.ok(core.sameLemma('rat', 'ratted') && !core.sameLemma('rat', 'rated'), 'a one-syllable word doubles its consonant');
  // Different words that only look like forms of each other stay apart.
  for (const [a, b] of [
    ['rate', 'rat'], ['huge', 'hug'], ['band', 'ban'], ['forest', 'fore'], ['tower', 'tow'], ['add', 'ad'], ['leader', 'lead'],
    ['recent', 'resent'], ['ascent', 'assent'], ['advice', 'advise'], ['device', 'devise'], ['care', 'car'], ['early', 'ear'],
    ['letter', 'let'], ['corner', 'corn'], ['number', 'numb'], ['award', 'aware'], ['filling', 'filing'],
  ]) assert.ok(!core.sameLemma(a, b), `${a} and ${b} are different words`);
  assert.ok(!core.sameLemma('principal', 'principle'), 'confusable words stay apart');
  assert.ok(!core.sameLemma('ingenious', 'ingenuous'));
  assert.ok(!core.sameLemma('desert', 'dessert'));
  const forms = [
    { id: 'vs', lemma: 'vicissitudes', partOfSpeech: 'noun', sourceLang: 'en', definition: 'regular change or succession from one thing to another; a change in fortunes' },
    { id: 'v', lemma: 'vicissitude', partOfSpeech: 'noun', sourceLang: 'en', definition: 'regular change or succession from one thing to another' },
    { id: 'gd', lemma: 'gleaned', partOfSpeech: 'verb', sourceLang: 'en', definition: 'simple past of glean' },
    { id: 'g', lemma: 'glean', partOfSpeech: 'verb', sourceLang: 'en', definition: 'to collect what is left after a harvest' },
    { id: 'c1', lemma: 'vagary', partOfSpeech: 'noun', sourceLang: 'en', definition: 'an unexpected and inexplicable change' },
    { id: 'c2', lemma: 'citadel', partOfSpeech: 'noun', sourceLang: 'en', definition: 'a fortress on high ground above a city' },
    { id: 'c3', lemma: 'dossier', partOfSpeech: 'noun', sourceLang: 'en', definition: 'a collection of papers about a person' },
    { id: 'c4', lemma: 'prelude', partOfSpeech: 'noun', sourceLang: 'en', definition: 'an action that comes before something more important' },
    { id: 'c5', lemma: 'foliage', partOfSpeech: 'noun', sourceLang: 'en', definition: 'the leaves of a plant' },
  ];
  for (let s = 0; s < 60; s++) {
    for (const target of forms) {
      for (const kind of [{ repeat: 0 }, { repeat: 1 }, { repeat: 1, audio: true, asked: new Array(8).fill('word-choice') }]) {
        const q = core.buildQuestion({ ...target, reps: 0, createdAt: now }, forms, { now, ...kind }, core.seededRandom(s));
        if (!q.optionWords.length) continue;
        for (let i = 0; i < q.optionWords.length; i++) {
          for (let j = i + 1; j < q.optionWords.length; j++) {
            assert.ok(!core.sameLemma(q.optionWords[i], q.optionWords[j]), `${q.kind} for ${target.lemma} offers ${q.optionWords[i]} and ${q.optionWords[j]}`);
          }
        }
      }
    }
  }
  // The word asked is always the word answered and recorded, never another headword.
  const rate = { id: 'wb:rate', lemma: 'rate', partOfSpeech: 'noun', sourceLang: 'en', definition: 'the speed at which something happens', reps: 0, createdAt: now };
  const rat = { id: 'wb:rat', lemma: 'rat', partOfSpeech: 'noun', sourceLang: 'en', definition: 'a rodent larger than a mouse' };
  const rq = core.buildQuestion(rate, [rate, rat, ...forms], { now, repeat: 1 }, core.seededRandom(2));
  assert.equal(rq.lemma, 'rate');
  assert.deepEqual(rq.answers, ['rate']);
  const gq = core.buildQuestion({ ...forms[3], reps: 2, state: 2, stability: 6, createdAt: now }, forms, { now }, core.seededRandom(4));
  assert.equal(gq.lemma, 'glean', 'answered under the word that was asked');
  // Both forms due: one question, when the entries say they are one word (form-of gloss or the same meaning).
  const dueForms = forms.slice(0, 4).map((e, i) => ({ ...e, reps: 2, state: 2, stability: 3, reviewDue: now - (4 - i) * 1000, createdAt: now - 9 * DAY }));
  assert.deepEqual(core.reviewQueue(dueForms, 10, now), ['vs', 'g'], 'one form of each word; the entry with a usable sense is kept');
  // Look-alikes with different meanings both stay.
  const alike = [
    { id: 'a1', lemma: 'lead', definition: 'to guide or conduct', reps: 2, state: 2, stability: 3, reviewDue: now - 2000, createdAt: now - 9 * DAY },
    { id: 'a2', lemma: 'leader', definition: 'one who leads a group', reps: 2, state: 2, stability: 3, reviewDue: now - 1000, createdAt: now - 9 * DAY },
    { id: 'a3', lemma: 'advise', definition: 'to give advice to', reps: 2, state: 2, stability: 3, reviewDue: now - 900, createdAt: now - 9 * DAY },
    { id: 'a4', lemma: 'advice', definition: 'an opinion about what to do', reps: 2, state: 2, stability: 3, reviewDue: now - 800, createdAt: now - 9 * DAY },
  ];
  assert.deepEqual(core.reviewQueue(alike, 10, now), ['a1', 'a2', 'a3', 'a4']);
  // The same spelling saved from two languages' entries is two words to learn.
  const twoGives = [
    { id: 'g1', lemma: 'give', definition: 'to transfer', sourceLang: 'en', reps: 0, createdAt: now - 2 * DAY },
    { id: 'g2', lemma: 'give', definition: 'to yield', sourceLang: 'da', reps: 0, createdAt: now - DAY },
  ];
  assert.deepEqual(core.reviewQueue(twoGives, 10, now), ['g1', 'g2']);
  // Book words are never folded together, and a pass over a whole book is fast.
  const book = require(path.join(root, 'packages', 'core', 'wordbooks', 'kaoyan.json')).words.map((w) => ({ id: `wb:${w}`, lemma: w, reps: 0 }));
  const t0 = Date.now();
  assert.equal(core.dedupeLemmas(book).length, book.length, 'every kaoyan headword kept');
  assert.ok(Date.now() - t0 < 600, `one pass over kaoyan took ${Date.now() - t0} ms`);

  // Citations instead of a sense: no meaning to ask, so the word is skipped (or only heard).
  const idio = {
    id: 'idio',
    lemma: 'idiosyncracy',
    sourceLang: 'en',
    reps: 0,
    createdAt: now,
    definition:
      '↑ “ idiosyncracy ”, in Dictionary.com Unabridged , Dictionary.com, LLC , 1995–present.\n↑ “idiosyncracy”, in The American Heritage Dictionary of the English Language , 4th edition, Boston, Mass. : Houghton Mifflin , 2000 , →ISBN .',
  };
  assert.equal(core.questionMeaning(idio), '');
  assert.equal(core.canAsk(idio, { audio: false }), false);
  assert.equal(core.canAsk(idio, { audio: true }), false, 'not pushed into listening for want of a meaning');
  const real = { id: 'idio2', lemma: 'idiosyncrasy', sourceLang: 'en', reps: 0, createdAt: now - 1, definition: 'a behaviour or way of thinking peculiar to a person' };
  const both = core.startReview([idio, real], 10, now);
  both.started = true;
  assert.equal(core.ensureReviewQuestion(both, [idio, real, ...forms], { audio: true, now }).id, 'idio2', 'the entry with nothing usable is skipped');
  const skip = core.startReview([idio, forms[4]], 10, now);
  skip.started = true;
  assert.equal(core.ensureReviewQuestion(skip, [idio, ...forms], { audio: false, now }).id, 'c1', 'a word with nothing usable to ask is skipped');
  assert.equal(core.usableSense('plural of vicissitude', 'vicissitudes'), false);
  assert.equal(core.usableSense('An earthenware container, used for burial. .mw-parser-output .deflabel{font-variant:small-caps}', 'urn'), false, 'Wiktionary style text');
  assert.equal(core.usableSense('A change, especially in one’s life or fortunes.', 'vicissitude'), true);
  // An everyday sense before a dialect one.
  const shed = { lemma: 'shed', definition: '(transitive, UK, dialectal) To part, separate or divide.\n(ambitransitive) To part with, cast off, let fall.\nTo pour; to make flow.' };
  assert.match(core.bestSense(shed), /^\(ambitransitive\)/);

  // The mix of a whole session: listening stays under its cap, the other skills both appear.
  const mixPool = [];
  const lemmas = ['harbour', 'lantern', 'meadow', 'quarry', 'ravine', 'saddle', 'thicket', 'umbrella', 'valley', 'willow', 'anchor', 'beacon', 'canyon', 'dune', 'estuary', 'fjord', 'glacier', 'hamlet', 'isthmus', 'jetty'];
  lemmas.forEach((l, i) =>
    mixPool.push({ id: l, lemma: l, partOfSpeech: 'noun', sourceLang: 'en', definition: `a kind of place number ${i} described here`, reps: 3, state: 2, stability: [1, 2, 6, 12, 30][i % 5], lastReview: now - DAY, reviewDue: now - 1000 * (i + 1), createdAt: now - 30 * DAY }),
  );
  const asked = [];
  for (let i = 0; i < 60; i++) {
    const target = mixPool[i % mixPool.length];
    const q = core.buildQuestion(target, mixPool, { audio: true, now, asked }, core.seededRandom(i));
    asked.push(q.kind);
  }
  const share = (skill) => asked.filter((k) => core.kindSkill(k) === skill).length / asked.length;
  assert.ok(share('listening') <= core.LISTEN_CAP + 1e-9, `listening share ${share('listening')}`);
  assert.ok(share('listening') > 0.05, 'listening still appears');
  assert.ok(share('meaning') > 0.2 && share('spelling') > 0.2, `meaning ${share('meaning')}, spelling ${share('spelling')}`);
  // The user's own run had 21 listening questions out of 44; the same words now get at most a fifth.
  assert.ok(asked.slice(0, 44).filter((k) => core.kindSkill(k) === 'listening').length <= 8);
  assert.ok(asked.slice(0, 4).every((k) => core.kindSkill(k) !== 'listening'), 'no listening in the first four');
  // Words without senses (book words whose lookup failed): plain cards, not listening.
  const bare10 = Array.from({ length: 10 }, (_, i) => ({ id: `wb:b${i}`, lemma: `bareword${String.fromCharCode(97 + i)}`, reps: 0, createdAt: now }));
  const bs = core.startReview(bare10, 10, now);
  bs.started = true;
  const bareKinds = [];
  for (let i = 0; i < 10; i++) {
    const q = core.ensureReviewQuestion(bs, bare10, { audio: true, now });
    if (!q) break;
    bareKinds.push(q.kind);
    core.answerReview(bs, { knew: true }, now + 1000);
    core.advanceReview(bs, { ...bare10[i], reviewDue: now + 3 * DAY }, now + 1000);
  }
  assert.equal(bareKinds.length, 10);
  assert.ok(bareKinds.every((k) => k === 'flash'), `kinds ${bareKinds}`);
}

/* ----------------------------------------------- leeches, rounds, allowance */
{
  const leech = { ...pool[0], reps: 9, state: 2, stability: 30, lapses: 5, lastReview: now - DAY, reviewDue: now - 1000 };
  assert.ok(core.isLeech(leech));
  assert.equal(core.questionStage(leech), 1, 'a leech is asked at the learning stage');
  const lq = core.buildQuestion(leech, pool, { now }, core.seededRandom(1));
  assert.equal(lq.leech, true);
  assert.ok(['word-choice', 'meaning-choice'].includes(lq.kind));
  const lpool = [leech, ...pool.slice(1)];
  const ls = core.startReview([leech], 10, now);
  ls.started = true;
  for (let i = 0; i < 5; i++) {
    if (!core.ensureReviewQuestion(ls, lpool, { now })) break;
    core.answerReview(ls, {}, now);
    core.advanceReview(ls, { ...leech, reviewDue: now + MIN }, now);
  }
  assert.equal(ls.results.length, core.MAX_LEECH_ASKS, 'a leech comes back at most once more in a session');

  assert.equal(core.newWordAllowance(10, 30), 10);
  assert.equal(core.newWordAllowance(10, 50), 10);
  assert.equal(core.newWordAllowance(10, 60), 8);
  assert.equal(core.newWordAllowance(10, 100), 0);
  const many = Array.from({ length: 70 }, (_, i) => ({ id: `d${i}`, lemma: `word${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}x`, reps: 2, state: 2, stability: 3, reviewDue: now - (i + 1) * 1000, createdAt: now - 9 * DAY }));
  const fresh = Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, lemma: `fresh${String.fromCharCode(97 + i)}q`, reps: 0, createdAt: now - (i + 1) * DAY }));
  const plan = core.reviewPlan([...many, ...fresh], 10, now);
  assert.equal(plan.due, 70);
  assert.equal(plan.fresh, 6, 'seventy reviews due hold back four of ten new words');
  assert.equal(plan.heldBack, 4);
  const round = core.startReview([...many, ...fresh], 10, now);
  assert.equal(round.queue.length, core.ROUND_WORDS, 'a round has twenty words');
  assert.equal(round.rest, 76 - core.ROUND_WORDS);

  // Too easy: a right answer saved as Easy; tapping again undoes it.
  const easy = core.startReview([pool[0]], 10, now);
  easy.started = true;
  const eq = core.ensureReviewQuestion(easy, pool, { now });
  core.answerReview(easy, { choice: eq.correct }, now + 2000);
  assert.equal(easy.answer.grade, 3);
  core.overrideReview(easy, 'easy');
  assert.equal(easy.answer.grade, 4, 'Too easy');
  core.overrideReview(easy, 'easy');
  assert.equal(easy.answer.grade, 3, 'undo');
  core.overrideReview(easy);
  assert.equal(easy.answer.grade, 1, "I didn't know it");
  core.overrideReview(easy, 'easy');
  assert.equal(easy.answer.grade, 4, 'switching straight to Too easy');
}

/* ---------------------------------------------------------- session flow */
{
  const entries = pool.slice(0, 6);
  const state = core.startReview(entries, 10, now);
  assert.equal(state.started, false);
  state.started = true;
  const q = core.ensureReviewQuestion(state, entries, { audio: false, now });
  assert.ok(q);
  assert.equal(core.ensureReviewQuestion(state, entries, { audio: false, now }), q, 'stable across re-renders');
  const wrong = (q.correct + 1) % q.options.length;
  const a = core.answerReview(state, { choice: wrong }, now + 2000);
  assert.equal(a.result, 'wrong');
  assert.equal(a.grade, 1);
  assert.equal(core.answerReview(state, { choice: q.correct }, now + 3000), null, 'one answer per question');
  core.overrideReview(state);
  assert.equal(state.answer.grade, 3, 'I knew it');
  core.overrideReview(state);
  assert.equal(state.answer.grade, 1, 'undo');
  const before = state.queue.length;
  core.advanceReview(state, { ...entries[0], reviewDue: now + 2 * MIN }, now + 4000);
  assert.equal(state.queue.length, before + 1, 'due again within 20 minutes: back in this session');
  assert.equal(state.index, 1);
  assert.equal(state.results.length, 1);
  assert.equal(state.question, null);

  // A typed answer.
  const typedState = core.startReview([pool[0]], 10, now);
  typedState.started = true;
  typedState.question = core.buildQuestion({ ...pool[0], reps: 4, state: 2, stability: 10 }, pool, { audio: false, now }, core.seededRandom(2));
  const ta = core.answerReview(typedState, { typed: 'Abandon' }, now + 3000);
  assert.equal(ta.result, 'right');
  assert.equal(ta.grade, 4);
  core.overrideReview(typedState);
  assert.equal(typedState.answer.grade, 1, "I didn't know it");
  core.advanceReview(typedState, { ...pool[0], reviewDue: now + 3 * DAY }, now + 4000);
  assert.equal(typedState.queue.length, 1, 'due in days: not repeated');

  // At most three asks per word in one session.
  const loop = core.startReview([pool[0]], 10, now);
  loop.started = true;
  for (let i = 0; i < 5; i++) {
    if (!core.ensureReviewQuestion(loop, pool, { now })) break;
    core.answerReview(loop, {}, now);
    core.advanceReview(loop, { ...pool[0], reviewDue: now + MIN }, now);
  }
  assert.equal(loop.results.length, core.MAX_ASKS_PER_SESSION);
  const html = core.reviewHtml(pool, loop, 10, { now });
  assert.match(html, /Done for today/);
  assert.match(html, /data-act="lookup" data-q="abandon"/, 'missed words open in lookup');
}

/* ------------------------------------------------------- rendered feedback */
{
  const state = core.startReview(pool, 10, now);
  state.started = true;
  core.ensureReviewQuestion(state, pool, { audio: true, now });
  let html = core.reviewHtml(pool, state, 10, { now, audio: true });
  assert.match(html, /data-act="nb-choose" data-choice="3"/);
  assert.match(html, /I don't know/);
  core.answerReview(state, {}, now + 1000);
  html = core.reviewHtml(pool, state, 10, {
    now,
    audio: true,
    preview: (e, g) => core.previewReview(e, g, now),
    formatGap: core.formatReviewGap,
  });
  assert.match(html, /Not quite/);
  assert.match(html, /data-act="lookup" data-q="[^"]+">Open in lookup/);
  assert.match(html, /data-act="nb-override"[^>]*>I knew it/);
  assert.match(html, /data-act="nb-next"/);
  assert.match(html, /<b class="is-g1">Again<\/b> · back in 1 min/);
  // The mark is drawn over the whole question: the stage holds the prompt, the options and the ink.
  const stage = html.slice(html.indexOf('nbv-quiz__stage'), html.indexOf('nbv-quiz__actions'));
  assert.match(stage, /class="nbv-options/);
  assert.match(stage, /class="nbv-ink is-wrong"/);
  assert.match(stage, /class="nbv-wash is-wrong"/);
  assert.equal((stage.match(/nbv-ink__reveal--/g) || []).length, 2, 'a cross is two strokes');
  // A repaint a second later resumes the mark from where it is; after it has played it is gone.
  const later = core.reviewHtml(pool, state, 10, { now: now + 2000, audio: true });
  assert.match(later, /nbv-quiz__stage is-wrong" style="--t:-1000ms"/);
  assert.match(later, /nbv-ink is-wrong/);
  const done = core.reviewHtml(pool, state, 10, { now: now + 1000 + core.MARK_MS, audio: true });
  assert.doesNotMatch(done, /nbv-ink/);
  // A right answer offers "Too easy".
  const right = core.startReview(pool, 10, now);
  right.started = true;
  const rq = core.ensureReviewQuestion(right, pool, { now });
  core.answerReview(right, { choice: rq.correct }, now + 1500);
  const rhtml = core.reviewHtml(pool, right, 10, { now: now + 1600 });
  assert.match(rhtml, /data-mode="easy"[^>]*>Too easy/);
  assert.match(rhtml, /class="nbv-ink is-right"/);
  assert.equal((rhtml.match(/nbv-ink__reveal--/g) || []).length, 1, 'a tick is one stroke');
}

/* ------------------------------------------- quick look-up buttons in Learn */
{
  const quizSection = (html) => html.slice(0, html.indexOf('</section>'));
  // Before answering, zero quick look-up buttons appear on any question prompt or option rows.
  const dkWord = { ...pool[0], id: 'dk-give', lemma: 'give', sourceLang: 'da', definition: 'to give as a gift or present' };
  const dkPool = [dkWord, ...pool.slice(1)];
  const mcState = core.startReview(dkPool, 10, now);
  mcState.started = true;
  mcState.queue = [dkWord.id];
  mcState.index = 0;
  const mcQ = {
    id: dkWord.id,
    lemma: 'give',
    level: 1,
    kind: 'meaning-choice',
    prompt: 'give',
    options: ['to give as a gift or present', pool[1].definition, pool[2].definition, pool[3].definition],
    optionWords: ['give', pool[1].lemma, pool[2].lemma, pool[3].lemma],
    correct: 0,
    answers: [],
    reveal: 0,
  };
  mcState.question = mcQ;
  const mcPre = quizSection(core.reviewHtml(dkPool, mcState, 10, { now }));
  assert.equal(mcPre.includes('data-act="lookup"'), false, 'meaning-choice pre-answer shows zero quick look-up buttons');
  assert.equal(mcPre.includes('nbv-option-row'), false, 'unanswered choices keep no option-row wrapper');
  for (let i = 1; i <= 3; i++) {
    assert.equal(mcPre.includes(pool[i].lemma), false, `meaning-choice pre-answer hides distractor ${pool[i].lemma}`);
  }

  // After answering meaning-choice: all 4 become div.nbv-option with quick look-up buttons and distractor lemmas, never disabled buttons or duplicate prompt lookup.
  mcState.answer = { choice: 1, result: 'wrong', grade: 1, at: now };
  const mcPost = core.reviewHtml(dkPool, mcState, 10, { now });
  const mcPromptBlock = mcPost.slice(mcPost.indexOf('nbv-quiz__word'), mcPost.indexOf('nbv-options'));
  assert.equal(mcPromptBlock.includes('data-act="lookup"'), false, 'prompt headword does not duplicate answer card lookup');
  assert.match(mcPost, /<div class="nbv-option is-right">/);
  assert.match(mcPost, /<div class="nbv-option is-wrong is-chosen">/);
  assert.doesNotMatch(mcPost, /<button[^>]*class="nbv-option[^"]*"[^>]*disabled/);
  assert.match(mcPost, new RegExp(`<small>${pool[2].lemma}</small>`), 'unpicked wrong meaning-choice options also show their word');
  assert.doesNotMatch(mcPost, new RegExp(`data-q="${pool[1].lemma}" data-lang="da"`), 'English distractors do not inherit the prompt entry language');
  for (const w of ['give', pool[1].lemma, pool[2].lemma, pool[3].lemma]) {
    assert.ok(mcPost.includes(`data-q="${w}"`), `meaning-choice post-answer has quick look-up for ${w}`);
  }
  assert.match(mcPost, /nbv-answer__head[\s\S]*class="nbv-lookup" data-act="lookup" data-q="give" data-lang="da"/);

  // Word-option questions omit lookup buttons before answering, then render lookup buttons inside each div.nbv-option after answering.
  for (const kind of ['word-choice', 'listen-choice', 'cloze-choice']) {
    const wcState = core.startReview(pool, 10, now);
    wcState.started = true;
    wcState.queue = [pool[0].id];
    wcState.question = {
      id: pool[0].id,
      lemma: pool[0].lemma,
      level: 1,
      kind,
      prompt: kind === 'cloze-choice' ? 'Across the _____.' : pool[0].definition,
      options: [pool[0].lemma, pool[1].lemma, pool[2].lemma, pool[3].lemma],
      optionWords: [pool[0].lemma, pool[1].lemma, pool[2].lemma, pool[3].lemma],
      correct: 0,
      answers: [],
      reveal: 0,
    };
    const pre = quizSection(core.reviewHtml(pool, wcState, 10, { now }));
    assert.equal(pre.includes('data-act="lookup"'), false, `${kind} pre-answer shows zero quick look-up buttons`);
    assert.equal(pre.includes('nbv-option-row'), false, `${kind} pre-answer uses clean choice buttons`);

    wcState.answer = { choice: 0, result: 'right', grade: 3, at: now };
    const post = core.reviewHtml(pool, wcState, 10, { now });
    for (let i = 0; i < 4; i++) {
      assert.match(post, new RegExp(`<div class="nbv-option[^>]*>[\\s\\S]*class="nbv-lookup" data-act="lookup" data-q="${pool[i].lemma}"`), `${kind} post-answer has lookup for ${pool[i].lemma}`);
    }
  }

  // synonym-choice & antonym-choice omit lookup pre-answer and target options[i] (not optionWords[correct]=lemma) post-answer.
  for (const kind of ['synonym-choice', 'antonym-choice']) {
    const relState = core.startReview(pool, 10, now);
    relState.started = true;
    relState.queue = [pool[0].id];
    relState.question = {
      id: pool[0].id,
      lemma: pool[0].lemma,
      level: 2,
      kind,
      prompt: pool[0].lemma,
      options: ['haven', pool[1].lemma, pool[2].lemma, pool[3].lemma],
      optionWords: [pool[0].lemma, pool[1].lemma, pool[2].lemma, pool[3].lemma],
      correct: 0,
      answers: [],
      reveal: 0,
    };
    const relPre = quizSection(core.reviewHtml(pool, relState, 10, { now }));
    assert.equal(relPre.includes('data-act="lookup"'), false, `${kind} pre-answer shows zero quick look-up buttons`);
    relState.answer = { choice: 0, result: 'right', grade: 3, at: now };
    const relPost = core.reviewHtml(pool, relState, 10, { now });
    assert.match(relPost, /<div class="nbv-option is-right is-chosen">[\s\S]*haven[\s\S]*class="nbv-lookup" data-act="lookup" data-q="haven"/);
  }

  // word-form cue hides lookup before answering and adds lowercased lookup once answered; flash shows lookup only on revealed answer card.
  const wfState = core.startReview(pool, 10, now);
  wfState.started = true;
  wfState.queue = [pool[0].id];
  wfState.question = {
    id: pool[0].id,
    lemma: pool[0].lemma,
    level: 2,
    kind: 'word-form',
    prompt: 'An old _____.',
    cue: 'DECREPITUDE',
    options: [],
    optionWords: [],
    correct: -1,
    answers: [pool[0].lemma],
    reveal: 0,
  };
  const wfPre = quizSection(core.reviewHtml(pool, wfState, 10, { now }));
  assert.match(wfPre, /class="nbv-quiz__cue"[^>]*>DECREPITUDE</);
  assert.equal(wfPre.includes('data-act="lookup"'), false, 'word-form pre-answer hides cue lookup button');
  wfState.answer = { result: 'wrong', grade: 1, at: now, typed: 'wrong' };
  const wfPost = core.reviewHtml(pool, wfState, 10, { now });
  assert.match(wfPost, /class="nbv-quiz__cue-row"><p class="nbv-quiz__cue"[^>]*>DECREPITUDE<\/p><button type="button" class="nbv-lookup" data-act="lookup" data-q="decrepitude"/);

  const flUnrevealed = core.startReview(pool, 10, now);
  flUnrevealed.started = true;
  flUnrevealed.queue = [pool[0].id];
  flUnrevealed.question = {
    id: pool[0].id,
    lemma: pool[0].lemma,
    level: 0,
    kind: 'flash',
    prompt: pool[0].lemma,
    options: [],
    optionWords: [],
    correct: -1,
    answers: [],
    reveal: 0,
  };
  assert.equal(quizSection(core.reviewHtml(pool, flUnrevealed, 10, { now })).includes('data-act="lookup"'), false, 'unrevealed flash card hides lookup button');
  flUnrevealed.revealed = true;
  const flHtml = core.reviewHtml(pool, flUnrevealed, 10, { now });
  const flPromptBlock = flHtml.slice(flHtml.indexOf('nbv-quiz__word'), flHtml.indexOf('nbv-answer'));
  assert.equal(flPromptBlock.includes('data-act="lookup"'), false, 'flash prompt does not duplicate revealed answer card lookup');
  assert.match(flHtml, new RegExp(`nbv-answer__head[\\s\\S]*class="nbv-lookup" data-act="lookup" data-q="${pool[0].lemma}"`));

  // Summary rows (already known, moved, missed) carry quick look-up icon buttons.
  const sumState = core.startReview(pool, 10, now);
  sumState.started = true;
  sumState.queue = [pool[0].id];
  sumState.index = 1;
  sumState.knownMarked = [pool[1].lemma];
  sumState.results = [{ id: pool[0].id, lemma: pool[0].lemma, grade: 1, ms: 4000, maturityBefore: 'young', maturityAfter: 'relearning' }];
  const sumHtml = core.reviewHtml(pool, sumState, 10, { now });
  assert.match(sumHtml, new RegExp(`nbv-moved--known[\\s\\S]*<button type="button" class="nbv-missed__word" data-act="lookup" data-q="${pool[1].lemma}"`));
  assert.match(sumHtml, new RegExp(`nbv-moved--known[\\s\\S]*class="nbv-lookup" data-act="lookup" data-q="${pool[1].lemma}"`));
  assert.match(sumHtml, new RegExp(`nbv-moved--down[\\s\\S]*class="nbv-lookup" data-act="lookup" data-q="${pool[0].lemma}"`));
  assert.match(sumHtml, new RegExp(`nbv-missed[\\s\\S]*class="nbv-lookup" data-act="lookup" data-q="${pool[0].lemma}"`));
}

/* ------------------------------------------------------------------- FSRS */
{
  const fresh = { reps: 0, createdAt: now };
  const good = core.scheduleReview(fresh, 3, now);
  assert.equal(good.state, 1, 'learning');
  assert.equal(good.reps, 1);
  assert.equal(good.reviewDue - now, 10 * MIN, 'second learning step');
  assert.ok(good.stability > 1 && good.difficulty >= 1 && good.difficulty <= 10);
  const again = core.scheduleReview(fresh, 1, now);
  assert.equal(again.reviewDue - now, MIN);
  const easy = core.scheduleReview(fresh, 4, now);
  assert.equal(easy.state, 2, 'Easy skips learning');
  assert.ok(easy.reviewInterval >= 7, `easy interval ${easy.reviewInterval}`);

  // Through the learning steps into review.
  const second = core.scheduleReview({ ...fresh, ...good }, 3, now + 10 * MIN);
  assert.equal(second.state, 2);
  assert.ok(second.reviewInterval >= 1);

  // SM-2 rows: stability equals the old interval at 90% retention.
  const mem = core.memoryFromSm2(2.5, 10);
  assert.ok(Math.abs(mem.stability - 10) < 1e-6, `stability ${mem.stability}`);
  assert.ok(mem.difficulty >= 1 && mem.difficulty <= 10);
  assert.ok(core.memoryFromSm2(1.3, 10).difficulty > core.memoryFromSm2(2.8, 10).difficulty, 'lower ease, harder word');
  const legacy = { reps: 4, reviewInterval: 10, ease: 2.5, reviewDue: now, createdAt: now - 60 * DAY };
  const card = core.cardFromEntry(legacy, now);
  assert.equal(card.state, 2);
  assert.ok(Math.abs(card.stability - 10) < 1e-6);
  const up = core.scheduleReview(legacy, 3, now);
  assert.ok(up.reviewInterval > 10, `Good on a ten-day word goes further: ${up.reviewInterval}`);
  assert.equal(up.reps, 5);
  const lapse = core.scheduleReview(legacy, 1, now);
  assert.equal(lapse.state, 3, 'relearning');
  assert.equal(lapse.lapses, 1);
  assert.ok(lapse.reviewDue - now <= 10 * MIN);
  assert.ok(lapse.stability < 10);
  assert.equal(core.formatReviewGap(10 * MIN), '10 min');
  assert.equal(core.formatReviewGap(3 * DAY), '3 days');
  assert.equal(core.formatReviewGap(DAY), '1 day');
}

/* ---------------------------------------------- storage, migration, sync */
function vocabDbOn(db) {
  const vdb = {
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
      return (await vdb.queryAll(sql, params))[0] || null;
    },
    async runWrite(sql, params = []) {
      db.run(sql, params);
    },
  };
  return vdb;
}

function columns(db) {
  return db.exec('PRAGMA table_info(vocab)')[0].values.map((r) => r[1]);
}

async function main() {
  const SQL = await initSqlJs();

  // A notebook from before FSRS: the old table, one reviewed word.
  const old = new SQL.Database();
  old.run(`CREATE TABLE vocab (id TEXT PRIMARY KEY, lemma TEXT NOT NULL, reading TEXT, definition TEXT, part_of_speech TEXT,
    source_lang TEXT, target_lang TEXT, sources TEXT, note TEXT, tags TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    review_due INTEGER, review_interval INTEGER DEFAULT 0, ease REAL DEFAULT 2.5, reps INTEGER DEFAULT 0)`);
  old.run(`INSERT INTO vocab (id, lemma, definition, created_at, updated_at, review_due, review_interval, ease, reps)
    VALUES ('w1', 'abandon', 'to leave behind', 1, 2, ?, 10, 2.5, 4)`, [now]);
  for (const stmt of core.VOCAB_SCHEMA_SQL.split(';')) if (stmt.trim()) old.run(stmt);
  const alters = core.vocabColumnMigrations(columns(old));
  assert.equal(alters.length, 8);
  for (const sql of alters) old.run(sql);
  assert.deepEqual(core.vocabColumnMigrations(columns(old)), [], 'second run adds nothing');
  for (const c of ['stability', 'difficulty', 'state', 'lapses', 'last_review', 'learning_steps', 'device', 'context']) assert.ok(columns(old).includes(c), c);
  const kept = old.exec(`SELECT lemma, review_interval, reps FROM vocab WHERE id = 'w1'`)[0].values[0];
  assert.deepEqual(kept, ['abandon', 10, 4], 'existing row untouched');

  // Desktop worker migration: same columns, same idempotence (src/services/local-db-worker.cjs).
  const workerSrc = require('fs').readFileSync(path.join(root, 'src', 'services', 'local-db-worker.cjs'), 'utf8');
  for (const c of ['stability', 'difficulty', 'state', 'lapses', 'last_review', 'learning_steps', 'device', 'context']) {
    assert.ok(workerSrc.includes(`['${c}',`), `worker adds ${c}`);
  }

  // Reviewing on the migrated notebook writes FSRS state.
  core.configureCore({ http: {}, sha256Hex: () => '', vocabDb: vocabDbOn(old), newId: () => `id-${Math.random()}` });
  const reviewed = await core.reviewVocab('w1', 3, now);
  assert.equal(reviewed.state, 2);
  assert.ok(reviewed.stability > 10);
  assert.equal(reviewed.lastReview, now);
  assert.ok(reviewed.reviewInterval > 10);
  assert.ok(reviewed.ease >= 1.3 && reviewed.ease <= 3);

  // Answer history: every graded answer and "Already know it" is recorded, and replaying the
  // history in time order gives exactly the state the live updates wrote.
  {
    const db = new SQL.Database();
    for (const stmt of core.VOCAB_SCHEMA_SQL.split(';')) if (stmt.trim()) db.run(stmt);
    let n = 0;
    core.configureCore({ http: {}, sha256Hex: () => '', vocabDb: vocabDbOn(db), newId: () => `h-${++n}`, deviceName: () => 'TEST-PC' });
    const word = await core.addVocab({ lemma: 'harbour', definition: 'a sheltered port' });
    // A word reviewed under SM-2 before the history existed.
    db.run(`INSERT INTO vocab (id, lemma, definition, created_at, updated_at, review_due, review_interval, ease, reps)
      VALUES ('legacy', 'beacon', 'a signal fire', ?, ?, ?, 12, 2.3, 5)`, [now - 90 * DAY, now - 3 * DAY, now - DAY]);
    const steps = [
      [0, 3, 'meaning-choice', 4200],
      [2 * MIN, 1, 'word-choice', 9000],
      [12 * MIN, 3, 'listen-choice', 3100],
      [1 * DAY, 3, 'word-choice', 2500],
      [4 * DAY, 4, 'recall', 2900],
      [15 * DAY, 2, 'recall', 16000],
      [31 * DAY, 3, 'cloze', 5000],
    ];
    let live;
    for (const [dt, grade, kind, ms] of steps) {
      live = await core.reviewVocab(word.id, grade, now + dt, { kind, correct: grade > 1, ms });
      await core.reviewBookWord('quay', grade, now + dt + 1000, { kind, correct: grade > 1, ms, bookId: 'starter' });
    }
    await core.setBookWordKnown('pier', true, now + 2 * DAY, 'starter');
    const legacyLive = await core.reviewVocab('legacy', 3, now, { kind: 'recall', correct: true, ms: 4000 });
    await core.reviewVocab('legacy', 1, now + 20 * DAY, { kind: 'cloze', correct: false, ms: 7000 });
    const legacyAfter = await core.getVocab('legacy');

    const history = await core.listAnswerHistory();
    assert.equal(history.length, steps.length * 2 + 1 + 2, 'every answer and the known mark recorded');
    const first = history.find((r) => r.lemma === 'harbour');
    assert.equal(first.kind, 'meaning-choice');
    assert.equal(first.skill, 'meaning');
    assert.equal(first.ms, 4200);
    assert.equal(first.device, 'TEST-PC');
    assert.equal(first.wordId, word.id);
    assert.equal(first.prior, null, 'a new word has no prior');
    assert.equal(history.find((r) => r.lemma === 'quay').bookId, 'starter');
    const known = history.find((r) => r.lemma === 'pier');
    assert.equal(known.kind, 'known');
    assert.equal(known.grade, null);
    const legacyFirst = history.find((r) => r.lemma === 'beacon');
    assert.equal(legacyFirst.prior.reps, 5, 'a word started before the history keeps its prior schedule');
    assert.equal(history.filter((r) => r.lemma === 'beacon' && r.prior).length, 1, 'only the first answer carries it');

    const byWord = core.historyByWord(history);
    const FIELDS = ['reviewDue', 'reviewInterval', 'ease', 'reps', 'stability', 'difficulty', 'state', 'lapses', 'lastReview', 'learningSteps'];
    const pick = (o) => Object.fromEntries(FIELDS.map((k) => [k, o[k]]));
    assert.deepEqual(pick(core.replaySchedule(byWord.get('harbour')).schedule), pick(live), 'replay equals the live updates');
    const quayRow = (await core.listBookProgress()).find((p) => p.lemma === 'quay');
    assert.deepEqual(pick(core.replaySchedule(byWord.get('quay')).schedule), pick(quayRow), 'book words too');
    assert.equal(core.replaySchedule(byWord.get('pier')).known, true);
    assert.equal(core.replaySchedule(byWord.get('pier')).schedule, null, 'known does not start a word');
    assert.deepEqual(pick(core.replaySchedule(byWord.get('beacon')).schedule), pick(legacyAfter), 'replay starts from the prior');
    assert.ok(legacyLive.stability > 0);
    // Shuffled input replays the same: order comes from the times, not the input.
    const shuffled = [...byWord.get('harbour')].reverse();
    assert.deepEqual(pick(core.replaySchedule(shuffled).schedule), pick(live));

    // A schedule overwritten (say by an older device) is rebuilt from the history.
    db.run(`UPDATE vocab SET stability = 1, reps = 99, state = 1 WHERE id = ?`, [word.id]);
    db.run(`DELETE FROM book_words WHERE lemma = 'quay'`);
    assert.equal(await core.rebuildWordSchedule('harbour'), true);
    assert.equal(await core.rebuildWordSchedule('quay'), true);
    assert.deepEqual(pick(await core.getVocab(word.id)), pick(live));
    const quayBack = (await core.listBookProgress()).find((p) => p.lemma === 'quay');
    assert.deepEqual(pick(quayBack), pick(quayRow));
    assert.equal(quayBack.createdAt, now + 1000, 'started when first answered');
    assert.equal(await core.rebuildWordSchedule('never-seen'), false);

    // Mastery per skill: two right answers in a row master a skill; a miss halves the score.
    const m = core.skillMastery(history).get('harbour');
    assert.equal(m.meaning.answers, 3);
    assert.equal(m.meaning.score, 0.625, 'right, wrong, right');
    assert.equal(m.meaning.mastered, false);
    assert.equal(m.listening.answers, 1);
    assert.equal(m.listening.mastered, false);
    assert.equal(m.spelling.answers, 3);
    assert.equal(m.spelling.mastered, true, 'three typed answers right');
    assert.equal(core.skillFor('listen-type'), 'listening');
    assert.equal(core.skillFor('cloze'), 'spelling');
    assert.equal(core.skillFor('known'), null);
  }

  // Sync split. A fake Holarky server that behaves like holarky-account PR #4: phevere/vocab and
  // phevere/wordbooks are free and stripped of progress fields on the way in and out;
  // phevere/progress is append-only and answers 402 plus_required without Plus.
  const PROGRESS_FIELDS = ['review_due', 'reviewDue', 'review_interval', 'reviewInterval', 'ease', 'reps', 'stability', 'difficulty', 'state', 'lapses', 'last_review', 'lastReview', 'learning_steps', 'learningSteps'];
  const strip = (data) => {
    if (!data || typeof data !== 'object') return data;
    const out = { ...data };
    for (const f of PROGRESS_FIELDS) delete out[f];
    return out;
  };
  const server = { plus: true, keptUntil: null, ns: new Map(), seq: 0, sent: new Map() };
  const store = (ns) => {
    if (!server.ns.has(ns)) server.ns.set(ns, new Map());
    return server.ns.get(ns);
  };
  function serverSync(ns, cursor, changes) {
    const paid = ns === 'phevere/progress';
    if (paid && !server.plus) throw new core.HolarkyAccountError('plus_required', 402, undefined, { error: 'plus_required', keptUntil: server.keptUntil });
    const records = store(ns);
    server.sent.set(ns, [...(server.sent.get(ns) || []), ...changes]);
    for (const c of changes) {
      const prev = records.get(c.id);
      if (paid && prev && !c.id.startsWith('state:')) continue; // append-only
      if (paid && prev && c.id.startsWith('state:') && c.updatedAt <= prev.updatedAt) continue; // state:* LWW
      if (!paid && prev && c.updatedAt <= prev.updatedAt) continue;
      records.set(c.id, { ...c, data: paid ? c.data : strip(c.data), seq: ++server.seq });
    }
    const out = [...records.values()].filter((r) => r.seq > cursor).sort((a, b) => a.seq - b.seq);
    return { changes: out.map(({ seq: _s, ...r }) => ({ ...r, data: paid ? r.data : strip(r.data) })), cursor: out.length ? out[out.length - 1].seq : cursor, more: false };
  }
  const account = {
    getUser: async () => ({ id: 'u' }),
    sync: async (ns, cursor, changes) => serverSync(ns, cursor, JSON.parse(JSON.stringify(changes))),
    getEntitlements: async () => ({
      plus: { active: server.plus, expiresAt: null, endedAt: null },
      packs: [],
      collections: { 'phevere/progress': { access: server.plus, keptUntil: server.plus ? null : server.keptUntil } },
    }),
  };
  const device = (prefix) => {
    const c = loadCore();
    const db = new SQL.Database();
    for (const stmt of c.VOCAB_SCHEMA_SQL.split(';')) if (stmt.trim()) db.run(stmt);
    let n = 0;
    c.configureCore({ http: {}, sha256Hex: () => '', vocabDb: vocabDbOn(db), newId: () => `${prefix}-${String(++n).padStart(3, '0')}`, deviceName: () => prefix });
    return { c, db };
  };
  const SCHEDULE = ['reviewDue', 'reviewInterval', 'ease', 'reps', 'stability', 'difficulty', 'state', 'lapses', 'lastReview', 'learningSteps'];
  const sched = (e) => Object.fromEntries(SCHEDULE.map((k) => [k, e[k]]));

  const A = device('a');
  const B = device('b');
  const saved = await A.c.addVocab({ lemma: 'lantern', definition: 'a lamp with a case' });
  const t1 = now;
  await A.c.reviewVocab(saved.id, 3, t1, { kind: 'meaning-choice', correct: true, ms: 3000 });
  const afterA = await A.c.reviewVocab(saved.id, 3, t1 + 10 * MIN, { kind: 'word-choice', correct: true, ms: 2500 });
  await A.c.syncVocab(account);
  const sentVocab = server.sent.get('phevere/vocab');
  assert.ok(sentVocab.length >= 1);
  for (const c of sentVocab) for (const f of SCHEDULE) assert.equal(c.data?.[f], undefined, `${f} is not sent in phevere/vocab`);

  // A pulls its own record back stripped (another device edited the note) and keeps its schedule.
  const stored = store('phevere/vocab').get(saved.id);
  serverSync('phevere/vocab', 0, [{ ...stored, updatedAt: stored.updatedAt + 5000, data: { ...stored.data, note: 'seen in a shop window' } }]);
  await A.c.syncVocab(account);
  const back = await A.c.getVocab(saved.id);
  assert.equal(back.note, 'seen in a shop window', 'the word edit arrives');
  assert.deepEqual(sched(back), sched(afterA), 'a stripped record keeps the local schedule');
  // A full re-pull from the start (a reinstall of the sync state) keeps it too.
  A.db.run(`UPDATE sync_state SET value = '0' WHERE key = 'vocab.cursor'`);
  await A.c.syncVocab(account);
  assert.deepEqual(sched(await A.c.getVocab(saved.id)), sched(afterA));

  // B gets the word without progress, as a new word.
  await B.c.syncVocab(account);
  const onB = await B.c.getVocab(saved.id);
  assert.equal(onB.note, 'seen in a shop window');
  assert.ok(!(onB.reps > 0) && onB.stability == null, 'no progress through the free collection');

  // With Plus, the answer history syncs and B rebuilds the same schedule by replay.
  const upA = await A.c.syncProgress(account);
  assert.deepEqual(upA, { status: 'synced', pushed: 2, received: 0, rebuilt: 0 });
  const events = [...store('phevere/progress').values()];
  assert.ok(events.every((e) => e.id.startsWith('ev:') && e.data.questionType && typeof e.data.correct === 'boolean' && e.data.reviewedAt > 0 && e.data.lemma === 'lantern'));
  const downB = await B.c.syncProgress(account);
  assert.equal(downB.status, 'synced');
  assert.equal(downB.received, 2);
  assert.equal(downB.rebuilt, 1);
  assert.deepEqual(sched(await B.c.getVocab(saved.id)), sched(afterA), 'merged history replays to the same state');
  assert.deepEqual(await B.c.syncProgress(account), { status: 'synced', pushed: 0, received: 0, rebuilt: 0 }, 'pulled answers are not sent back');

  // B reviews; A pulls B's answer and both agree.
  const afterB = await B.c.reviewVocab(saved.id, 4, t1 + 2 * DAY, { kind: 'recall', correct: true, ms: 2000 });
  await B.c.syncProgress(account);
  await A.c.syncProgress(account);
  assert.deepEqual(sched(await A.c.getVocab(saved.id)), sched(afterB));

  // A device that still files answers under an old headword ("gleaned", "paparazzi"): the answers
  // land on this device's card for the word, by form or by an alias the fold recorded.
  {
    const D = device('d');
    const C = device('c');
    await D.c.reviewBookWord('gleaned', 3, t1 + 4 * DAY, { kind: 'meaning-choice', correct: true, ms: 3000 });
    await D.c.reviewBookWord('paparazzi', 3, t1 + 4 * DAY, { kind: 'meaning-choice', correct: true, ms: 3000 });
    await D.c.syncProgress(account);
    const glean = await C.c.addVocab({ lemma: 'glean', definition: 'to gather bit by bit' });
    await C.c.recordLemmaAliases([['paparazzi', 'paparazzo']]);
    assert.equal(await C.c.localLemma('Gleaned'), 'glean');
    assert.equal(await C.c.localLemma('paparazzi'), 'paparazzo');
    assert.equal(await C.c.localLemma('lantern'), 'lantern', 'a word not saved here keeps its headword');
    await C.c.syncProgress(account);
    const onC = await C.c.listAnswerHistory();
    assert.ok(onC.some((r) => r.lemma === 'glean') && !onC.some((r) => r.lemma === 'gleaned'), 'filed under glean');
    assert.ok(onC.some((r) => r.lemma === 'paparazzo') && !onC.some((r) => r.lemma === 'paparazzi'), 'filed under paparazzo');
    assert.ok((await C.c.getVocab(glean.id)).reps > 0, 'and replayed onto the glean card');
  }

  // Book words that are not in My words: progress and "Already know it" travel only in the history.
  await B.c.reviewBookWord('ember', 3, t1 + 3 * DAY, { kind: 'meaning-choice', correct: true, ms: 3000, bookId: 'starter' });
  await B.c.setBookWordKnown('flint', true, t1 + 3 * DAY, 'starter');
  await B.c.subscribeWordbook('starter', 20, t1);
  await B.c.syncWordbooks(account);
  assert.ok(server.sent.get('phevere/wordbooks').every((c) => c.id.startsWith('sub:')), 'phevere/wordbooks carries subscriptions only');
  await B.c.syncProgress(account);
  await A.c.syncWordbooks(account);
  await A.c.syncProgress(account);
  assert.equal((await A.c.listWordbookSubs())[0].dailyNew, 20);
  const bookA = new Map((await A.c.listBookProgress()).map((p) => [p.lemma, p]));
  const bookB = new Map((await B.c.listBookProgress()).map((p) => [p.lemma, p]));
  assert.deepEqual(sched(bookA.get('ember')), sched(bookB.get('ember')), 'book-word schedule rebuilt from the history');
  assert.equal(bookA.get('flint').known, true, 'Already know it arrives as an answer');

  // When progress sync is not enabled on the server, answers stay local and unsent.
  server.plus = false;
  server.keptUntil = t1 + 60 * DAY;
  await A.c.reviewVocab(saved.id, 3, t1 + 9 * DAY, { kind: 'cloze', correct: true, ms: 5000 });
  assert.deepEqual(await A.c.syncProgress(account), { status: 'plus_required', keptUntil: t1 + 60 * DAY });
  assert.equal(await A.c.syncProgressForAccount(account), 0);
  assert.equal(A.db.exec(`SELECT COUNT(*) FROM answer_history WHERE synced = 0`)[0].values[0][0], 1);
  server.plus = true;
  assert.equal(await A.c.syncProgressForAccount(account), 0);
  assert.equal(A.db.exec(`SELECT COUNT(*) FROM answer_history WHERE synced = 0`)[0].values[0][0], 0, 'sent once enabled');

  // Superadmin unlocks progress sync via allTiers: true even when collections omits the namespace.
  await A.c.reviewVocab(saved.id, 3, t1 + 10 * DAY, { kind: 'cloze', correct: true, ms: 4000 });
  assert.equal(A.db.exec(`SELECT COUNT(*) FROM answer_history WHERE synced = 0`)[0].values[0][0], 1);
  let seenEntitlements = null;
  const superAccount = {
    ...account,
    async getEntitlements() {
      return {
        role: 'superadmin',
        allTiers: true,
        collections: {},
      };
    },
  };
  await A.c.syncProgressForAccount(superAccount, undefined, (ent) => {
    seenEntitlements = ent;
  });
  assert.equal(seenEntitlements?.role, 'superadmin');
  assert.equal(A.db.exec(`SELECT COUNT(*) FROM answer_history WHERE synced = 0`)[0].values[0][0], 0, 'allTiers syncs pending progress');

  // Signed-out account panel offers standard sign-in and LINUX DO sign-in, with no Holarky or Plus branding.
  const signedOutPanel = A.c.accountPanelHtml(
    { configured: true, user: null, signingIn: false, syncing: false, lastSyncAt: null, lastError: null },
    { device: 'computer', now: t1 },
  );
  assert.match(signedOutPanel, /data-act="account-sign-in"/);
  assert.match(signedOutPanel, /data-act="account-sign-in-linuxdo"[^>]*>Sign in with LINUX DO</);
  assert.equal(signedOutPanel.includes('Holarky'), false, 'signed-out panel avoids Holarky branding');

  const superPanel = A.c.accountPanelHtml(
    {
      configured: true,
      user: { id: 'u1', email: 'thdfreelancer@gmail.com', name: 'THD', avatarUrl: null, emailVerified: true, role: 'superadmin' },
      signingIn: false,
      syncing: false,
      lastSyncAt: t1,
      lastError: null,
      role: 'superadmin',
    },
    { device: 'computer', now: t1 },
  );
  assert.match(superPanel, /class="hx-acct__role">Superadmin<\/span>/);
  assert.equal(superPanel.includes('hx-plus'), false, 'account panel shows no paid-tier upsell');
  const normalPanel = A.c.accountPanelHtml(
    {
      configured: true,
      user: { id: 'u2', email: 'user@example.com', name: 'Regular', avatarUrl: null, emailVerified: true, role: 'user' },
      signingIn: false,
      syncing: false,
      lastSyncAt: t1,
      lastError: null,
      role: 'user',
    },
    { device: 'computer', now: t1 },
  );
  assert.equal(normalPanel.includes('hx-acct__role'), false, 'regular users do not show superadmin badge');
  assert.equal(normalPanel.includes('hx-plus'), false, 'regular users see no paid-tier upsell');

  // Email-less LINUX DO users render cleanly and confirm account deletion by account name.
  const linuxDoState = {
    configured: true,
    user: { id: 'oauth2|linuxdo|42', email: '', name: 'ld_alice', avatarUrl: null, emailVerified: false, role: 'user' },
    signingIn: false,
    syncing: false,
    lastSyncAt: t1,
    lastError: null,
    role: 'user',
  };
  const linuxDoDeletePanel = A.c.accountPanelHtml(linuxDoState, { device: 'computer', deleting: true, now: t1 });
  assert.match(linuxDoDeletePanel, /placeholder="ld_alice"/);
  assert.equal(A.c.deleteEmailMatches(linuxDoState, 'LD_ALICE'), true);
  assert.equal(A.c.deleteEmailMatches(linuxDoState, 'wrong'), false);

  // Linked sign-in methods list hides "Link LINUX DO" once LINUX DO is attached and lets non-current methods unlink.
  const linkedPanel = A.c.accountPanelHtml(
    {
      configured: true,
      user: {
        id: 'google-oauth2|1',
        email: 'owner@example.com',
        name: 'Owner',
        avatarUrl: null,
        emailVerified: true,
        role: 'superadmin',
        identities: [
          { id: 'google-oauth2|1', provider: 'google-oauth2', label: 'owner@example.com', linkedAt: t1, current: true },
          { id: 'oauth2|linuxdo|42', provider: 'linuxdo', label: 'ld_owner', linkedAt: t1 + 1, current: false },
        ],
      },
      signingIn: false,
      linking: false,
      unlinking: null,
      syncing: false,
      lastSyncAt: t1,
      lastError: null,
      role: 'superadmin',
    },
    { device: 'computer', now: t1 },
  );
  assert.match(linkedPanel, /Google/);
  assert.match(linkedPanel, /LINUX DO/);
  assert.match(linkedPanel, /data-act="account-unlink" data-sub="oauth2\|linuxdo\|42"/);
  assert.match(linkedPanel, /data-act="account-link"/);
  assert.equal(linkedPanel.includes('account-link-linuxdo'), false, 'Link LINUX DO button hides once LINUX DO is linked');
  assert.match(superPanel, /data-act="account-link-linuxdo"/, 'Link LINUX DO button shows when LINUX DO is not linked');

  // Opaque @privaterelay.linux.do addresses are omitted from header, identity list, and delete confirmation.
  const relayState = {
    configured: true,
    user: {
      id: 'oauth2|linuxdo|77',
      email: '2lsqbmzgw0wxnfge12021xchvn1kr1t2nbnxgiepojhf0jd972@privaterelay.linux.do',
      name: 'Pyridoxeer',
      avatarUrl: null,
      emailVerified: false,
      role: 'superadmin',
      identities: [
        {
          id: 'oauth2|linuxdo|77',
          provider: 'linuxdo',
          label: '2lsqbmzgw0wxnfge12021xchvn1kr1t2nbnxgiepojhf0jd972@privaterelay.linux.do',
          linkedAt: t1,
          current: true,
        },
      ],
    },
    signingIn: false,
    linking: false,
    unlinking: null,
    syncing: false,
    lastSyncAt: t1,
    lastError: null,
    role: 'superadmin',
  };
  const relayPanel = A.c.accountPanelHtml(relayState, { device: 'computer', now: t1 });
  assert.equal(relayPanel.includes('privaterelay.linux.do'), false, 'opaque linux.do relay email is never shown in panel');
  assert.match(relayPanel, /Pyridoxeer/);
  const relayDelete = A.c.accountPanelHtml(relayState, { device: 'computer', deleting: true, now: t1 });
  assert.match(relayDelete, /placeholder="Pyridoxeer"/);
  assert.equal(A.c.deleteEmailMatches(relayState, 'Pyridoxeer'), true);

  // The server emptied the collection after a lapse: state:purged makes the device send everything again.
  const before = store('phevere/progress').size;
  store('phevere/progress').clear();
  store('phevere/progress').set('state:purged', { id: 'state:purged', updatedAt: t1 + 70 * DAY, deleted: true, data: null, seq: ++server.seq });
  const resent = await A.c.syncProgress(account);
  assert.equal(resent.status, 'synced');
  assert.equal(store('phevere/progress').size - 1, A.db.exec(`SELECT COUNT(*) FROM answer_history`)[0].values[0][0]);
  assert.ok(before > 0);

  // The same word saved on both devices: A folds B's row into its own, and B, which only had
  // progress on its own row, keeps that progress when the tombstone for it arrives.
  const C = device('c');
  const D = device('d');
  const accountCD = { ...account };
  server.ns.delete('phevere/vocab');
  const onC = await C.c.addVocab({ lemma: 'quill', definition: 'a pen made from a feather' });
  const onD = await D.c.addVocab({ lemma: 'quill', definition: 'a feather pen' });
  for (let i = 0; i < 3; i++) await D.c.reviewVocab(onD.id, 3, t1 + i * DAY, { kind: 'recall', correct: true, ms: 3000 });
  const dSched = sched(await D.c.getVocab(onD.id));
  await D.c.syncVocab(accountCD);
  await C.c.syncVocab(accountCD); // C folds d-001 into c-001 and sends the tombstone.
  assert.ok(onC.id < onD.id);
  await D.c.syncVocab(accountCD);
  const rowsD = D.db.exec(`SELECT id FROM vocab WHERE lemma = 'quill'`)[0].values.map((r) => r[0]);
  assert.deepEqual(rowsD, [onC.id], 'one row left on D');
  assert.deepEqual(sched(await D.c.getVocab(onC.id)), dSched, 'D keeps its progress on the merged row');

  // ---- Issue #3: GCIDE stubs, obsolete markers, lookupSettled, refreshFromLookup ----
  {
    const stubs = [
      'A. & n. from Squint, v.',
      'v. t. & i. from Endorse.',
      'imp. of May .',
      'imp. & p. p. of Bend.',
      'p. p. of Go.',
      'p. pr. & vb. n. of Run.',
      'pl. of Foot.',
      'vb. n. of Swim.',
      'superl. of Good.',
      'compar. of Good.',
      'Same as Indorse.',
      'See Indorse.',
      'Compare Endorse.',
      'Cf. Endorse.',
      'Var. of Indorse.',
      'Alt. of Indorse.',
      'Synonym of endorse.',
      'This term needs a definition.',
      'Translation from EN to ZH',
      '[Obs.] Same as Indorse.',
      '(archaic) Synonym of endorse.',
    ];
    for (const s of stubs) {
      assert.equal(core.isStubOrCrossRefGloss(s), true, `stub/cross-ref detected: ${s}`);
      assert.equal(core.usableSense(s, 'endorse'), false, `usableSense rejects stub: ${s}`);
    }
    const realDefs = [
      'To look with eyes partly closed in order to see more clearly. See also peer.',
      'See to it that everything is arranged before the guests arrive.',
      'No longer produced or used; out of date.',
      'Alternative spelling of papier-mâché. [Torn-up paper mixed with paste.]',
    ];
    for (const s of realDefs) {
      assert.equal(core.isStubOrCrossRefGloss(s), false, `real definition kept: ${s}`);
    }

    // usableSense & bestSense reject [Obs.] / Obs. and demote mid-string (obsolete)/(archaic).
    assert.equal(core.usableSense('A hostile meeting; sexual intercourse. [Obs.]', 'congress'), false);
    assert.equal(core.usableSense('Obs. Great bodily strength.', 'might'), false);
    assert.equal(
      core.bestSense({
        lemma: 'congress',
        definition: 'A hostile meeting; (obsolete) sexual intercourse.\nA formal meeting or series of meetings for discussion between delegates.',
      }),
      'A formal meeting or series of meetings for discussion between delegates.',
    );
    assert.equal(
      core.bestSense({
        lemma: 'might',
        definition: 'imp. of May .\nGreat and impressive power or strength.',
      }),
      'Great and impressive power or strength.',
    );

    // Regression (Shot 1 monogram & Shot 6 helix): primary 180-char meanings are never skipped to secondary/circular senses,
    // circular self-referential verb glosses yield to main noun glosses, and meaning distractors never mix Chinese & English.
    const monogram = {
      id: 'm1',
      lemma: 'monogram',
      sourceLang: 'en',
      partOfSpeech: 'noun',
      definition:
        'A design or motif composed of one or more letters, often intertwined, used as an identifying mark of an individual or institution; the letters are usually the initials of their names.\n(transitive) To mark something with a monogram.',
    };
    assert.match(core.bestSense(monogram), /^A design or motif/, 'monogram keeps its 183-char primary noun meaning');
    const monogramInverted = {
      ...monogram,
      definition:
        '(transitive) To mark something with a monogram.\nA design or motif composed of one or more letters, often intertwined, used as an identifying mark of an individual or institution.',
    };
    assert.match(core.bestSense(monogramInverted), /^A design or motif/, 'circular denominative verb yields to non-circular noun meaning');
    assert.equal(core.isCorruptedVocabDefinition(monogramInverted), true, 'noun row starting with (transitive) is flagged for refresh');

    const helix = {
      id: 'h1',
      lemma: 'helix',
      sourceLang: 'en',
      partOfSpeech: 'noun',
      definition:
        'A curve on the surface of a cylinder or cone such that its angle to a plane perpendicular to the axis is constant; the three-dimensional curve seen in a screw or a spiral staircase.\nA small volute under the abacus of a Corinthian capital.\n螺旋',
    };
    assert.match(core.bestSense(helix), /^A curve on the surface/, 'helix keeps its 181-char primary spiral meaning');
    const mixedPool = [
      helix,
      { id: 'zh1', lemma: 'cryoablation', sourceLang: 'en', partOfSpeech: 'noun', definition: '冷冻消融' },
      { id: 'en1', lemma: 'balsa', sourceLang: 'en', partOfSpeech: 'noun', definition: 'A large tree native to tropical America.' },
      { id: 'en2', lemma: 'carotenoid', sourceLang: 'en', partOfSpeech: 'noun', definition: 'Any of a class of yellow to red organic pigments.' },
      { id: 'en3', lemma: 'prism', sourceLang: 'en', partOfSpeech: 'noun', definition: 'A transparent optical element with flat polished surfaces.' },
    ];
    const helixLures = core.pickDistractors(helix, mixedPool, 'meaning', 3, core.seededRandom(1));
    assert.equal(helixLures.length, 3);
    assert.ok(!helixLures.some((e) => e.id === 'zh1'), 'English meaning quiz must never include a Chinese-glossed distractor like 冷冻消融');
    const zhTarget = { id: 'zh2', lemma: 'ablation', sourceLang: 'en', partOfSpeech: 'noun', definition: '消融术' };
    const zhLures = core.pickDistractors(zhTarget, [...mixedPool, zhTarget], 'meaning', 3, core.seededRandom(1));
    assert.deepEqual(zhLures.map((e) => e.id), ['zh1'], 'Chinese-glossed target matches only Chinese-glossed distractors');

    // vocabPayloadFromResult and savedSenses drop stubs and prefer modern senses over obsolete/archaic/[Obs.].
    const payload = core.vocabPayloadFromResult(
      {
        word: 'squint',
        detectedLanguage: 'en',
        definitions: [
          { partOfSpeech: 'noun', meaning: 'A. & n. from Squint, v.', source: "Webster's Unabridged 1913 (GCIDE)" },
          { partOfSpeech: 'verb', meaning: '(obsolete) To glance sideways.', source: 'Wiktionary' },
          { partOfSpeech: 'verb', meaning: 'To look with the eyes partly closed.', source: 'Free Dictionary API' },
          { partOfSpeech: 'noun', meaning: 'A condition in which the eyes do not align. [Obs.]', source: "Webster's Unabridged 1913 (GCIDE)" },
        ],
      },
      'squint',
    );
    assert.equal(payload.definition, 'To look with the eyes partly closed.');
    assert.deepEqual(payload.sources, ['Free Dictionary API']);

    // lookupSettled ignores failed auxiliary non-dictionary sources (translation, tatoeba, etymology, cmu).
    assert.equal(
      core.lookupSettled({
        word: 'sanguine',
        definitions: [{ partOfSpeech: 'adjective', meaning: 'Optimistic or positive.', source: 'Free Dictionary API' }],
        metadata: {
          expectedSources: ['freeDictionary', 'wiktionary', 'datamuse'],
          sourceStatus: {
            freeDictionary: 'ok',
            wiktionary: 'ok',
            datamuse: 'miss',
            translation: 'fail',
            tatoeba: 'fail',
            etymology: 'fail',
            cmu: 'fail',
          },
        },
      }),
      true,
      'failed Google Translate / Tatoeba / etymology / cmu does not block lookupSettled',
    );
    assert.equal(
      core.lookupSettled({
        word: 'sanguine',
        definitions: [{ partOfSpeech: 'adjective', meaning: 'Blood-red.', source: "Webster's Unabridged 1913 (GCIDE)" }],
        metadata: {
          expectedSources: ['freeDictionary', 'wiktionary'],
          sourceStatus: { freeDictionary: 'ok', wiktionary: 'fail' },
        },
      }),
      false,
      'failed expected dictionary source still blocks lookupSettled',
    );
    assert.equal(
      core.lookupSettled({
        word: 'sanguine',
        definitions: [{ partOfSpeech: 'adjective', meaning: 'Blood-red.', source: "Webster's Unabridged 1913 (GCIDE)" }],
        metadata: {
          expectedSources: ['freeDictionary', 'wiktionary'],
          sourceStatus: { freeDictionary: 'ok' },
        },
      }),
      false,
      'pending expected dictionary source blocks lookupSettled',
    );

    // isCorruptedVocabDefinition & refreshFromLookup replacing Webster-1913-only rows with modern online senses.
    const E = device('e');
    const webster = "Webster's Unabridged 1913 (GCIDE)";
    assert.equal(core.isCorruptedVocabDefinition({ definition: '' }), true);
    assert.equal(core.isCorruptedVocabDefinition({ definition: 'A. & n. from Squint, v.', sources: ['Wiktionary'] }), true);
    assert.equal(core.isCorruptedVocabDefinition({ definition: 'Same as Indorse.', sources: [webster] }), true);
    assert.equal(core.isCorruptedVocabDefinition({ definition: 'Plural of mouse.', sources: ['Wiktionary'] }), true);
    assert.equal(core.isCorruptedVocabDefinition({ definition: 'Blood-red; hopeful.', sources: [webster] }), true);
    assert.equal(core.isCorruptedVocabDefinition({ definition: 'Optimistic or positive.', sources: ['Free Dictionary API', 'Wiktionary'] }), false);

    await E.c.addVocab({ lemma: 'squint', sourceLang: 'en', definition: 'A. & n. from Squint, v.', sources: [webster] });
    await E.c.addVocab({ lemma: 'sanguine', sourceLang: 'en', definition: 'Having the color of blood.', sources: [webster] });
    await E.c.addVocab({ lemma: 'endorse', sourceLang: 'en', definition: 'To approve.', sources: ['Oxford Dictionary API'] });
    await E.c.addVocab({ lemma: 'harbour', sourceLang: 'en', definition: 'A sheltered port.', sources: ['Free Dictionary API', 'Wiktionary'] });

    const corrupted = (await E.c.listCorruptedVocab(20)).map((r) => r.lemma).sort();
    assert.deepEqual(corrupted, ['sanguine', 'squint'], 'listCorruptedVocab finds stub and Webster-only rows');

    const healedSquint = await E.c.refreshFromLookup(['squint'], {
      sourceLang: 'en',
      definition: 'To look with the eyes partly closed.',
      sources: ['Free Dictionary API', 'Wiktionary'],
    });
    assert.equal(healedSquint?.definition, 'To look with the eyes partly closed.', 'Webster stub replaced by modern online senses');

    const healedSanguine = await E.c.refreshFromLookup(['sanguine'], {
      sourceLang: 'en',
      definition: 'Optimistic or positive, especially in an apparently bad situation.',
      sources: ['Free Dictionary API', 'Wiktionary'],
    });
    assert.equal(healedSanguine?.definition, 'Optimistic or positive, especially in an apparently bad situation.', 'Webster-1913-only row upgraded by modern online senses');

    // Healthy keyed premium dictionary (Oxford) stays protected when incoming lookup lacks Oxford.
    const oxBlocked = await E.c.refreshFromLookup(['endorse'], {
      sourceLang: 'en',
      definition: 'To support publicly.',
      sources: ['Free Dictionary API', 'Wiktionary'],
    });
    assert.equal(oxBlocked, null, 'healthy Oxford row protected when lookup lacks Oxford');

    // Healthy modern row is never downgraded to Webster-only or a stub.
    const noDowngrade = await E.c.refreshFromLookup(['harbour'], {
      sourceLang: 'en',
      definition: 'Same as Harbor.',
      sources: [webster],
    });
    assert.equal(noDowngrade, null, 'healthy online row never downgraded to Webster/stub');
  }

  // ---- Issue #5: startedTodayFromHistory, state:reviewGoal sync, rebuildWordSchedule homographs, AccountController mid-sync ----
  {
    const F = device('f');
    const G = device('g');
    server.ns.delete('phevere/vocab');
    server.ns.delete('phevere/progress');
    const todayNow = new Date(2026, 10, 5, 14, 0, 0).getTime();

    // 1. startedTodayFromHistory matches identically across devices after syncProgress.
    const w1 = await F.c.addVocab({ lemma: 'alacrity', definition: 'Brisk and cheerful readiness.' });
    const w2 = await F.c.addVocab({ lemma: 'brevity', definition: 'Concise and exact use of words.' });
    const w3 = await F.c.addVocab({ lemma: 'candor', definition: 'The quality of being open and honest.' });
    await F.c.reviewVocab(w1.id, 3, todayNow - 2 * DAY, { kind: 'meaning-choice', correct: true, ms: 2000 }); // started 2 days ago
    await F.c.reviewVocab(w1.id, 3, todayNow, { kind: 'word-choice', correct: true, ms: 2100 }); // reviewed again today (NOT new today)
    await F.c.reviewVocab(w2.id, 3, todayNow, { kind: 'meaning-choice', correct: true, ms: 1800 }); // first-ever graded today
    await F.c.reviewVocab(w3.id, 3, todayNow + 1000, { kind: 'meaning-choice', correct: true, ms: 1900 }); // first-ever graded today

    await F.c.syncVocab(account);
    await F.c.syncProgress(account);
    await G.c.syncVocab(account);
    await G.c.syncProgress(account);

    const histF = await F.c.listAnswerHistory();
    const histG = await G.c.listAnswerHistory();
    const mineF = await F.c.listVocab(100);
    const mineG = await G.c.listVocab(100);
    assert.equal(F.c.mineStartedTodayFromHistory(histF, mineF, todayNow), 2, 'F counts exactly 2 new words started today');
    assert.equal(G.c.mineStartedTodayFromHistory(histG, mineG, todayNow), 2, 'G agrees 100% after syncProgress');
    assert.equal(G.c.startedTodayFromHistory(histG, ['alacrity', 'brevity', 'candor'], todayNow), 2);

    // 2. state:reviewGoal syncs via phevere/progress with LWW semantics and notifies UI.
    let gNotified = 0;
    const offG = G.c.onVocabChanged(() => {
      gNotified += 1;
    });
    await F.c.setSyncedReviewGoal(15, todayNow);
    const pushGoal = await F.c.syncProgress(account);
    assert.equal(pushGoal.status, 'synced');
    assert.equal(pushGoal.pushed, 1, 'pushed state:reviewGoal');
    const pullGoal = await G.c.syncProgress(account);
    assert.equal(pullGoal.status, 'synced');
    assert.equal(pullGoal.goalChanged, true, 'G reports goalChanged');
    assert.equal(pullGoal.dailyGoal, 15, 'G receives dailyGoal = 15');
    assert.deepEqual(await G.c.getSyncedReviewGoal(), { goal: 15, updatedAt: todayNow });
    assert.ok(gNotified >= 1, 'onVocabChanged fired on remote goal update');
    // Second sync is a no-op (not re-pushed).
    assert.deepEqual(await G.c.syncProgress(account), { status: 'synced', pushed: 0, received: 0, rebuilt: 0 });
    // Newer update on G wins over F; older update does not overwrite.
    await G.c.setSyncedReviewGoal(25, todayNow + 5000);
    await G.c.syncProgress(account);
    const pullNewer = await F.c.syncProgress(account);
    assert.equal(pullNewer.goalChanged, true);
    assert.equal(pullNewer.dailyGoal, 25);
    assert.deepEqual(await F.c.getSyncedReviewGoal(), { goal: 25, updatedAt: todayNow + 5000 });
    offG();

    // 3. Bug 5.7: rebuildWordSchedule updates by id (homograph isolation) and fires onVocabChanged only on modification.
    const enGive = await F.c.addVocab({ lemma: 'give', sourceLang: 'en', definition: 'To transfer.' });
    const daGive = await F.c.addVocab({ lemma: 'give', sourceLang: 'da', definition: 'At overdrage.' });
    await F.c.reviewVocab(enGive.id, 3, todayNow, { kind: 'meaning-choice', correct: true, ms: 2000 });
    // Corrupt English give schedule and rebuild; Danish give must remain reps = 0.
    F.db.run(`UPDATE vocab SET reps = 0, stability = NULL WHERE id = ?`, [enGive.id]);
    let fChanged = 0;
    const offF = F.c.onVocabChanged(() => {
      fChanged += 1;
    });
    assert.equal(await F.c.rebuildWordSchedule('give'), true, 'rebuilt modified English give');
    assert.equal(fChanged, 1, 'notifyVocabChanged fired once on modification');
    assert.equal((await F.c.getVocab(enGive.id)).reps, 1, 'English give restored');
    assert.equal((await F.c.getVocab(daGive.id)).reps, 0, 'Danish give untouched');
    // Rebuilding again when already up to date is a no-op and does not fire notifyVocabChanged.
    assert.equal(await F.c.rebuildWordSchedule('give'), false, 'no-op rebuild returns false');
    assert.equal(fChanged, 1, 'notifyVocabChanged not fired on no-op');
    offF();

    // Both English AND Danish homographs with answers get rebuilt independently in one call.
    await F.c.reviewVocab(daGive.id, 3, todayNow + 500, { kind: 'meaning-choice', correct: true, ms: 1800 });
    F.db.run(`UPDATE vocab SET reps = 0, stability = NULL WHERE lower(lemma) = 'give'`);
    assert.equal(await F.c.rebuildWordSchedule('give'), true);
    assert.equal((await F.c.getVocab(enGive.id)).reps, 1, 'English give rebuilt alongside Danish');
    assert.equal((await F.c.getVocab(daGive.id)).reps, 1, 'Danish give rebuilt alongside English');

    // When ONLY Danish "gift" is saved, English book reviews for "gift" rebuild book_words, not Danish "gift".
    const daGift = await F.c.addVocab({ lemma: 'gift', sourceLang: 'da', definition: 'married / poison' });
    await F.c.reviewBookWord('gift', 3, todayNow, { kind: 'meaning-choice', correct: true, ms: 2000, bookId: 'starter' });
    F.db.run(`UPDATE book_words SET reps = 0, stability = NULL WHERE lemma = 'gift'`);
    assert.equal(await F.c.rebuildWordSchedule('gift'), true);
    assert.equal((await F.c.getVocab(daGift.id)).reps, 0, 'Danish gift not corrupted by English book review');
    assert.equal((await F.c.listBookProgress()).find((p) => p.lemma === 'gift').reps, 1, 'English book_words gift rebuilt');

    // AccountController.syncNow surfaces syncWordbooks and syncProgress errors in lastError.
    const errDev = device('err');
    const makeErrCtrl = (failNs) => {
      const m = new Map();
      const acct = {
        getUser: async () => ({ id: 'u-err', email: 'e@example.com', name: 'E', avatarUrl: null, emailVerified: true }),
        refreshUser: async () => ({ id: 'u-err', email: 'e@example.com', name: 'E', avatarUrl: null, emailVerified: true }),
        onChange: () => () => {},
        getEntitlements: async () => ({ allTiers: true, collections: { 'phevere/progress': { access: true, keptUntil: null } } }),
        async sync(ns, cursor, changes) {
          if (ns === failNs) throw new Error(`${failNs} server 500`);
          return serverSync(ns, cursor, JSON.parse(JSON.stringify(changes)));
        },
      };
      return new errDev.c.AccountController({
        account: acct,
        meta: { get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v), remove: (k) => m.delete(k) },
        onState: () => {},
        editDelayMs: 60_000,
        periodMs: 600_000,
      });
    };
    for (const ns of ['phevere/wordbooks', 'phevere/progress']) {
      const c = makeErrCtrl(ns);
      await c.init();
      await c.syncNow();
      assert.ok(c.getState().lastError, `${ns} failure surfaces in lastError`);
      assert.equal(c.getState().lastSyncAt, null, `${ns} failure does not claim Synced just now`);
      c.dispose();
    }
    // 404 on wordbooks (server without that namespace) stays silent and still succeeds.
    {
      const m = new Map();
      const acct404 = {
        getUser: async () => ({ id: 'u-404', email: 'e@example.com', name: 'E', avatarUrl: null, emailVerified: true }),
        refreshUser: async () => ({ id: 'u-404', email: 'e@example.com', name: 'E', avatarUrl: null, emailVerified: true }),
        onChange: () => () => {},
        getEntitlements: async () => {
          const e = new Error('not found');
          e.status = 404;
          throw e;
        },
        async sync(ns, cursor, changes) {
          if (ns === 'phevere/wordbooks') {
            const e = new Error('not found');
            e.status = 404;
            throw e;
          }
          return serverSync(ns, cursor, JSON.parse(JSON.stringify(changes)));
        },
      };
      const c = new errDev.c.AccountController({
        account: acct404,
        meta: { get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v), remove: (k) => m.delete(k) },
        onState: () => {},
        editDelayMs: 60_000,
        periodMs: 600_000,
      });
      await c.init();
      await c.syncNow();
      assert.equal(c.getState().lastError, null, '404 on unsupported namespaces stays silent');
      assert.ok(c.getState().lastSyncAt > 0, '404 still records lastSyncAt');
      c.dispose();
    }

    // 4. AccountController queues one follow-up sync when triggered mid-sync, and flushSync flushes promptly.
    const H = device('h');
    server.ns.delete('phevere/vocab');
    server.ns.delete('phevere/progress');
    const hWord = await H.c.addVocab({ lemma: 'zenith', definition: 'The highest point.' });
    let releaseFirst = null;
    let progressSyncCalls = 0;
    const controlledAccount = {
      getUser: async () => ({ id: 'u-ctrl', email: 'u@example.com', name: 'U', avatarUrl: null, emailVerified: true }),
      refreshUser: async () => ({ id: 'u-ctrl', email: 'u@example.com', name: 'U', avatarUrl: null, emailVerified: true }),
      onChange: () => () => {},
      getEntitlements: async () => ({ allTiers: true, collections: { 'phevere/progress': { access: true, keptUntil: null } } }),
      async sync(ns, cursor, changes) {
        if (ns === 'phevere/progress') {
          progressSyncCalls += 1;
          if (progressSyncCalls === 1) {
            await new Promise((resolve) => {
              releaseFirst = resolve;
            });
          }
        }
        return serverSync(ns, cursor, JSON.parse(JSON.stringify(changes)));
      },
    };
    const metaMap = new Map();
    const ctrl = new H.c.AccountController({
      account: controlledAccount,
      meta: { get: (k) => metaMap.get(k) ?? null, set: (k, v) => metaMap.set(k, v), remove: (k) => metaMap.delete(k) },
      onState: () => {},
      editDelayMs: 60_000,
      periodMs: 600_000,
    });
    // Initialise without auto-sync racing our test by starting sync manually after setting user via init.
    // Wait until the first progress sync blocks on releaseFirst.
    const initDone = ctrl.init();
    while (!releaseFirst) await new Promise((r) => setTimeout(r, 5));
    await initDone;
    assert.equal(ctrl.getState().syncing, true, 'first sync is currently in flight');
    // Grade an answer mid-sync! onVocabChanged -> requestSync() must queue syncAgain instead of dropping it.
    await H.c.reviewVocab(hWord.id, 3, todayNow, { kind: 'meaning-choice', correct: true, ms: 2000 });
    assert.equal(H.db.exec(`SELECT COUNT(*) FROM answer_history WHERE synced = 0`)[0].values[0][0], 1, 'answer is unsynced while sync #1 runs');
    releaseFirst();
    // Wait for both sync #1 and the queued follow-up sync #2 to settle.
    while (ctrl.getState().syncing) await new Promise((r) => setTimeout(r, 5));
    assert.equal(progressSyncCalls, 2, 'follow-up sync ran immediately after mid-sync edit');
    assert.equal(H.db.exec(`SELECT COUNT(*) FROM answer_history WHERE synced = 0`)[0].values[0][0], 0, 'mid-sync answer was pushed in follow-up sync');

    // flushSync cancels the 60s debounce timer and syncs immediately.
    await H.c.reviewVocab(hWord.id, 4, todayNow + 10_000, { kind: 'recall', correct: true, ms: 1800 });
    assert.equal(H.db.exec(`SELECT COUNT(*) FROM answer_history WHERE synced = 0`)[0].values[0][0], 1);
    await ctrl.flushSync(3000);
    assert.equal(progressSyncCalls, 3, 'flushSync ran immediately without waiting for 60s debounce');
    assert.equal(H.db.exec(`SELECT COUNT(*) FROM answer_history WHERE synced = 0`)[0].values[0][0], 0, 'answer flushed before quit');
    ctrl.dispose();
  }

  // ---- Task 5 regressions: quiz grading, cloze masking, preview stability, review UI ----
  {
    const c = loadCore();
    // 1. normalizeAnswer preserves Japanese dakuten/handakuten & non-Latin marks; Latin diacritics still strip.
    assert.equal(c.normalizeAnswer('café'), 'cafe');
    assert.equal(c.normalizeAnswer('がっこう'), 'がっこう');
    assert.notEqual(c.normalizeAnswer('がっこう'), c.normalizeAnswer('かっこう'), 'Japanese dakuten preserved');
    assert.equal(c.normalizeAnswer('か\u3099っこう'), 'がっこう', 'NFD Japanese dakuten normalized to NFC');
    assert.notEqual(c.normalizeAnswer('ぱん'), c.normalizeAnswer('はん'), 'Japanese handakuten preserved');
    assert.equal(c.checkTyped('かっこう', ['がっこう']), 'wrong', 'dakuten mismatch is wrong, not right or typo');
    assert.equal(c.checkTyped('たべた', ['たべる']), 'wrong', 'kana edit-distance-1 is wrong, not typo');
    assert.equal(c.checkTyped('図書室', ['図書館']), 'wrong', 'CJK ideograph edit-distance-1 is wrong, not typo');
    assert.equal(c.checkTyped('図書館', ['図書館']), 'right');

    // 2. formPattern / maskWord does NOT mask unrelated shorter English words when lemma ends in -e.
    assert.equal(c.maskWord('Do not forget to note the noted details while noting.', 'note'), 'Do not forget to … the … details while ….');
    assert.equal(c.maskWord('Stand for the fore deck.', 'fore'), 'Stand for the … deck.');
    assert.equal(c.maskWord('Drive a car with care and caring.', 'care'), 'Drive a car with … and ….');
    assert.equal(c.maskWord('Let us use useful tools while using them.', 'use'), 'Let us … useful tools while … them.');
    assert.equal(c.maskWord('A rat at a high rate.', 'rat'), 'A … at a high rate.');

    // 3. clozeFromSentences replaces ALL occurrences, and reviewHtml renders ALL gaps.
    const cl = c.clozeFromSentences('err', ['To err is human; we all err from time to time.'], 'verb');
    assert.ok(cl);
    assert.equal(cl.sentence, 'To _____ is human; we all _____ from time to time.');
    const errEntry = { id: 'e-err', lemma: 'err', definition: 'To make a mistake.', partOfSpeech: 'verb', reps: 2, state: 2, stability: 10, createdAt: now - 10 * DAY };
    const clState = {
      queue: ['e-err'],
      index: 0,
      started: true,
      question: {
        id: 'e-err',
        kind: 'cloze',
        lemma: 'err',
        level: 2,
        prompt: cl.sentence,
        options: [],
        optionWords: [],
        correct: -1,
        answers: ['err'],
        hint: 'e',
        reveal: 1,
        shown: 1,
        shownAt: now,
      },
      answer: null,
      revealed: false,
      results: [],
      seen: {},
      seed: 1,
    };
    const clHtml = c.reviewHtml([errEntry], clState, 10, { now });
    assert.equal((clHtml.match(/class="nbv-gap"/g) || []).length, 2, 'every blank in cloze renders a gap span');

    // 4. previewReview is stable (no random fuzz jump across repaints).
    const mature = { reps: 5, state: 2, stability: 25, difficulty: 5, reviewInterval: 25, lastReview: now - 25 * DAY, reviewDue: now };
    const gaps = new Set(Array.from({ length: 20 }, (_, i) => c.previewReview(mature, 3, now + i * 1000)));
    assert.equal(gaps.size, 1, 'previewReview stays deterministic across repaints');

    // 5. "Too easy" is hidden when a.auto === 4 (fast typed recall), and shown when a.auto === 3.
    const fastState = {
      queue: ['e-err'],
      index: 0,
      started: true,
      question: {
        id: 'e-err',
        kind: 'recall',
        lemma: 'err',
        level: 2,
        prompt: 'To make a mistake.',
        options: [],
        optionWords: [],
        correct: -1,
        answers: ['err'],
        hint: 'e',
        reveal: 1,
        shown: 1,
        shownAt: now,
      },
      answer: null,
      revealed: false,
      results: [],
      seen: {},
      seed: 1,
    };
    c.answerReview(fastState, { typed: 'err' }, now + 500);
    assert.equal(fastState.answer.auto, 4);
    const fastHtml = c.reviewHtml([errEntry], fastState, 10, { now: now + 600 });
    assert.doesNotMatch(fastHtml, /data-mode="easy"/, 'Too easy hidden when auto grade is already Easy (4)');

    // 6. Summary formats 59.6s as 1:00 (never 0:60) and dueTomorrow excludes known words.
    const tomorrowMid = new Date(now);
    tomorrowMid.setHours(0, 0, 0, 0);
    tomorrowMid.setDate(tomorrowMid.getDate() + 1);
    const dueTom = tomorrowMid.getTime() + 3600_000;
    const sumEntries = [
      { id: 's1', lemma: 'alpha', definition: 'first', reps: 2, state: 2, stability: 4, reviewDue: dueTom, createdAt: now - 5 * DAY },
      { id: 's2', lemma: 'beta', definition: 'second', reps: 2, state: 2, stability: 4, reviewDue: dueTom, known: true, createdAt: now - 5 * DAY },
    ];
    const sumState = {
      queue: [],
      index: 0,
      started: true,
      question: null,
      answer: null,
      revealed: false,
      results: [{ id: 's1', lemma: 'alpha', kind: 'recall', result: 'right', grade: 3, ms: 59_600 }],
      seen: {},
      seed: 1,
    };
    const sumHtml = c.reviewHtml(sumEntries, sumState, 10, { now });
    assert.doesNotMatch(sumHtml, /0:60/, 'never formats 0:60');
    assert.match(sumHtml, /<b>1:00<\/b><span>Minutes<\/span>/, 'rounds 59.6s to 1:00');
    assert.match(sumHtml, /<b>1<\/b><span>Due tomorrow<\/span>/, 'dueTomorrow excludes known words');

    // 7. Flash reveal does not duplicate the <h3> headword header, and playButton includes data-lang.
    const dkEntry = { id: 'fl-da', lemma: 'give', sourceLang: 'da', definition: 'at overdrage', reps: 0, createdAt: now - DAY };
    const flState = {
      queue: ['fl-da'],
      index: 0,
      started: true,
      question: {
        id: 'fl-da',
        kind: 'flash',
        lemma: 'give',
        level: 0,
        prompt: 'at overdrage',
        options: [],
        optionWords: [],
        correct: -1,
        answers: ['give'],
        hint: '',
        shownAt: now,
      },
      answer: null,
      revealed: true,
      results: [],
      seen: {},
      seed: 1,
    };
    const flRevealed = c.reviewHtml([dkEntry], flState, 10, { now });
    assert.equal((flRevealed.match(/<h3>give<\/h3>/g) || []).length, 1, 'revealed flash card renders headword once');
    assert.match(flRevealed, /data-act="nb-play" data-lemma="give" data-lang="da"/, 'play button carries data-lang');

    // 8. hintReview skips spaces & hyphens without charging a hint.
    const phraseState = {
      queue: ['p1'],
      index: 0,
      started: true,
      question: {
        id: 'p1',
        kind: 'recall',
        lemma: 'a-b c',
        level: 2,
        prompt: 'phrase',
        options: [],
        optionWords: [],
        correct: -1,
        answers: ['a-b c'],
        hint: 'a',
        reveal: 1,
        shown: 1,
        shownAt: now,
      },
      answer: null,
      revealed: false,
      results: [],
      seen: {},
      seed: 1,
    };
    assert.equal(c.hintsLeft(phraseState.question), 1, 'only b is hintable (hyphen, space skipped; last letter c protected)');
    assert.equal(c.hintReview(phraseState, 'a'), true);
    assert.equal(phraseState.question.draft, 'a-b', 'hint skips hyphen and reveals b in one press');
    assert.equal(phraseState.question.hinted, 1, 'charged only 1 hint');
    assert.equal(c.hintsLeft(phraseState.question), 0);
    assert.equal(c.hintReview(phraseState), false, 'does not reveal last letter c');

    // 9. answerReview ms excludes audio-wait time (markHeard) and paused countdown time.
    const listenState = {
      queue: ['e-err'],
      index: 0,
      started: true,
      question: {
        id: 'e-err',
        kind: 'listen-type',
        lemma: 'err',
        level: 2,
        prompt: '',
        options: [],
        optionWords: [],
        correct: -1,
        answers: ['err'],
        hint: '',
        reveal: 0,
        shown: 0,
        shownAt: now,
      },
      answer: null,
      revealed: false,
      results: [],
      seen: {},
      seed: 1,
    };
    c.markHeard(listenState, 'err', now + 5000);
    const la = c.answerReview(listenState, { typed: 'err' }, now + 7000);
    assert.equal(la.ms, 2000, 'listening response ms excludes 5s audio wait');

    const pausedState = {
      queue: ['e-err'],
      index: 0,
      started: true,
      question: {
        id: 'e-err',
        kind: 'meaning-choice',
        lemma: 'err',
        level: 1,
        prompt: 'err',
        options: ['a', 'b', 'c', 'd'],
        optionWords: ['err', 'x', 'y', 'z'],
        correct: 0,
        answers: ['err'],
        hint: '',
        shownAt: now,
        countdownSpent: 2300,
      },
      answer: null,
      revealed: false,
      results: [],
      seen: {},
      seed: 1,
    };
    const pa = c.answerReview(pausedState, { choice: 0 }, now + 60_000);
    assert.equal(pa.ms, 2300, 'paused choice response ms uses active countdownSpent, not wall clock');

    // 10. learnTodayHtml passes active book goal to moreHtml ("Learn N more new words").
    const bookWords = Array.from({ length: 25 }, (_, i) => `word${i}`);
    const bctx = c.buildWordsContext(
      [],
      [],
      [{ bookId: 'starter', dailyNew: 18, active: true, createdAt: 1, updatedAt: 1 }],
      new Map([['starter', bookWords]]),
    );
    const idleBook = c.learnTodayHtml({
      scope: 'starter',
      ctx: bctx,
      mine: [],
      review: { queue: [], index: 0, started: false, question: null, answer: null, revealed: false, results: [], seen: {}, seed: 1 },
      goal: 6,
      now,
    });
    assert.match(idleBook, /data-act="learn-more" data-kind="new" data-count="18"/, 'moreHtml uses active book goal (18), not My words goal (6)');
  }

  console.log('test-review: ok');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
