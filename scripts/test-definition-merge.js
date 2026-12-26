/* Run: node scripts/test-definition-merge.js
 * Two dictionaries' wording of one sense folds into one sense with both citations; senses that
 * differ in a content word, or where one narrows the other, stay apart. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const coreDir = path.join(__dirname, '..', 'packages', 'core', 'src');
const cache = new Map();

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

const { mergeSimilarDefinitions: merge } = load('definition-merge');
const sense = (meaning, source, partOfSpeech = 'adjective') => ({ partOfSpeech, meaning, source });
const label = (text) => `<span class="usage-label-sense">(<a>${text}</a>)</span> `;

// "unabridged": a qualifier in brackets in one source and written into the sense in the other.
const unabridged = merge([
  sense(`${label('of a book or document')}Not abridged, shortened, expurgated or condensed; complete.`, 'Free Dictionary'),
  sense(`${label('literature, publishing')}Of a book or document, not abridged, shortened, expurgated or condensed; complete.`, 'Wiktionary'),
  sense('Not abridged, or shortened; full; complete; entire; whole.', "Webster's Unabridged 1913 (GCIDE)"),
]);
assert.equal(unabridged.length, 2, 'the bracketed qualifier and the written-out one are one sense');
assert.deepEqual(unabridged[0].sources, ['Free Dictionary', 'Wiktionary']);
// Plural and singular, and a domain label one source adds.
assert.equal(merge([sense('A disorderly retreat of defeated troops.', 'WordNet', 'noun'), sense('(military) Disorderly retreats of defeated troop.', 'Wiktionary', 'noun')]).length, 1);
// British and American spelling, in a short sense too.
assert.equal(merge([sense('The colour of the sky.', 'A', 'noun'), sense('The color of the sky.', 'B', 'noun')]).length, 1);
assert.equal(merge([sense('To organise a meeting of members.', 'A', 'verb'), sense('To organize a meeting of the members.', 'B', 'verb')]).length, 1);

// Apart: one content word differs.
assert.equal(merge([
  sense('An instrument used for measuring the temperature of the air.', 'A', 'noun'),
  sense('An instrument used for measuring the pressure of the air.', 'B', 'noun'),
]).length, 2);
// Apart: one sense narrows the other a lot.
assert.equal(merge([
  sense('A person who teaches music.', 'A', 'noun'),
  sense('A person who teaches music to children in schools.', 'B', 'noun'),
]).length, 2);
// Apart: transitive and intransitive senses.
assert.equal(merge([
  sense('To cause someone to become very angry.', 'A', 'verb'),
  sense('To become very angry.', 'B', 'verb'),
]).length, 2);
// Apart: a negation is a content word.
assert.equal(merge([sense('Abridged, shortened or condensed; incomplete.', 'A'), sense('Not abridged, shortened or condensed; incomplete.', 'B')]).length, 2);
// Apart: same words, different part of speech.
assert.equal(merge([sense('A complete and unabridged edition of a book.', 'A', 'noun'), sense('A complete and unabridged edition of a book.', 'B', 'verb')]).length, 2);

// Merging longer Wiktionary HTML with plain-text Datamuse/FreeDict preserves inline tags & trailing valency.
{
  const merged = merge([
    {
      partOfSpeech: 'verb',
      meaning: 'To <a href="/wiki/confuse">confuse</a> or <a href="/wiki/darken">darken</a> the meaning of a statement.',
      source: 'Wiktionary',
    },
    {
      partOfSpeech: 'verb',
      meaning: '(transitive, formal) To confuse or darken the meaning of a statement. [with of]',
      source: 'Datamuse',
    },
  ]);
  assert.equal(merged.length, 1);
  assert.match(merged[0].meaning, /<a href="\/wiki\/confuse">/, 'Wiktionary HTML still wins preferMeaning');
  assert.deepEqual(merged[0].grammar, ['transitive', 'with of'], 'inline grammar & trailing valency survived merge');
  assert.deepEqual(merged[0].labels, ['formal'], 'inline usage label survived merge');
}

// Redundant grammar clashes clean up ("countable" + "countable and uncountable", case-insensitive dedupe).
{
  const merged = merge([
    { partOfSpeech: 'noun', meaning: 'Cheerful readiness and eagerness.', source: 'Wiktionary', grammar: ['countable and uncountable'], labels: ['Formal'] },
    { partOfSpeech: 'noun', meaning: 'Cheerful readiness and eagerness.', source: 'Free Dictionary', grammar: ['countable', 'uncountable'], labels: ['formal', 'literary'] },
  ]);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].grammar, ['countable and uncountable']);
  assert.deepEqual(merged[0].labels, ['Formal', 'literary']);
}

// Prose parentheticals like "(someone or something)" are NOT turned into usage labels on merge.
{
  const merged = merge([
    { partOfSpeech: 'verb', meaning: '(someone or something) To move forward rapidly across open ground.', source: 'Free Dictionary' },
    { partOfSpeech: 'verb', meaning: 'To move forward rapidly across open ground.', source: 'Wiktionary' },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].labels, undefined);
}

// Shot 5 ("probation"): Wiktionary vs stale Free Dictionary API snapshot revisions collapse cleanly,
// keeping the fresher Wiktionary wording for both senses.
{
  const prob = merge([
    sense(
      'A period of time when a person occupies a position only conditionally and may be removed if certain conditions are not met.',
      'Wiktionary',
      'noun',
    ),
    sense(
      'A period of time when a person occupies a position only conditionally and may easily be removed for poor performance.',
      'Free Dictionary API',
      'noun',
    ),
    sense(
      'A type of sentence where convicted criminals are permitted to continue living in a community but will automatically be sent to jail if they violate certain conditions.',
      'Wiktionary',
      'noun',
    ),
    sense(
      'A type of sentence where convicted criminals are allowed to continue living in the community but will automatically be sent to jail if they violate certain conditions.',
      'Free Dictionary API',
      'noun',
    ),
  ]);
  assert.equal(prob.length, 2, 'probation Wiktionary + FreeDict snapshot duplicates merge cleanly');
  assert.match(prob[0].meaning, /certain conditions are not met/, 'fresher Wiktionary wording wins over FreeDict snapshot');
  assert.match(prob[1].meaning, /permitted to continue/, 'fresher Wiktionary wording wins on sense 2');
  assert.deepEqual(prob[0].sources, ['Wiktionary', 'Free Dictionary API']);
}

// "monogram": Wiktionary expanded revision merges with older FreeDict snapshot.
{
  const mono = merge([
    sense(
      'A design or motif composed of one or more letters, often intertwined, used as an identifying mark of an individual or institution; the letters are usually the initials of their names.',
      'Wiktionary',
      'noun',
    ),
    sense(
      'A design composed of one or more letters, often intertwined, used as an identifying mark of an individual or institution.',
      'Free Dictionary API',
      'noun',
    ),
  ]);
  assert.equal(mono.length, 1, 'elaborated Wiktionary revision merges with older FreeDict snapshot');
}

// False-positive guards: unrelated 1-letter-apart words and disjoint subject domains never merge.
assert.equal(
  merge([
    sense('A wooden house built beside the river.', 'A', 'noun'),
    sense('A wooden horse built beside the river.', 'B', 'noun'),
  ]).length,
  2,
  'house and horse must never merge as spelling variants',
);
assert.equal(
  merge([
    sense('(heraldry) A field.', 'Wiktionary', 'noun'),
    sense('(mathematics) A field.', 'Wiktionary', 'noun'),
  ]).length,
  2,
  'disjoint domains (heraldry vs mathematics) must stay separate',
);
assert.equal(
  merge([
    sense('A formal written legal document issued by a court ordering a person to appear.', 'Wiktionary', 'noun'),
    sense('A formal written legal document issued by a court prohibiting a person from acting.', 'Wiktionary', 'noun'),
  ]).length,
  2,
  'two distinct Wiktionary senses sharing a boilerplate opening must stay separate',
);
const { stripCrossLemmaSenses } = load('definition-merge');
for (const baseVerb of ['exceed', 'proceed', 'succeed', 'embed', 'shred', 'hamstring']) {
  const kept = stripCrossLemmaSenses(baseVerb, [
    { partOfSpeech: 'verb', meaning: `To ${baseVerb} something.`, source: 'WordNet' },
  ]);
  assert.equal(kept.length, 1, `base verb "${baseVerb}" must keep its non-Wiktionary verb sense`);
}

console.log('Definition merge passed: bracketed qualifiers, plurals, domain labels, preserved inline notes, grammar cleanup, revision drift; apart on a different word, a narrower sense, transitivity, negation, disjoint domains, part of speech.');
