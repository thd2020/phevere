/**
 * Frequency-based sense ordering (packages/core/src/sense-frequency.ts).
 * Run: node scripts/test-sense-frequency.js
 *
 * The glosses below are real Free Dictionary API responses (all entries,
 * first six senses of each part of speech), in the order the API returns them.
 */
const assert = require('assert');
const path = require('path');
const esbuild = require('esbuild');

const src = path.join(__dirname, '..', 'packages', 'core', 'src');
const bundle = esbuild.buildSync({
  stdin: {
    contents:
      "export * from './sense-frequency'; export * from './sense-gloss-tokens';" +
      " export { mergeSimilarDefinitions, sortDefinitionsByReadingOrder, canonicalPos } from './definition-merge';" +
      " export * from './sense-frequency-data';",
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  external: ['wink-lemmatizer'],
}).outputFiles[0].text;
const mod = { exports: {} };
new Function('module', 'exports', 'require', bundle)(mod, mod.exports, require);
const sf = mod.exports;

const FIXTURES = {
  run: [
    ["verb","To run."],
    ["noun","Act or instance of running, of moving rapidly using the feet."],
    ["noun","Act or instance of hurrying (to or from a place) (not necessarily by foot); dash or errand, trip."],
    ["noun","A pleasure trip."],
    ["noun","Flight, instance or period of fleeing."],
    ["noun","Migration (of fish)."],
    ["noun","A group of fish that migrate, or ascend a river for the purpose of spawning."],
    ["verb","To move swiftly."],
    ["verb","(fluids) To flow."],
    ["verb","(of a vessel) To sail before the wind, in distinction from reaching or sailing close-hauled."],
    ["verb","To control or manage, be in charge of."],
    ["verb","To be a candidate in an election."],
    ["verb","To make run in a race or an election."],
    ["adjective","In a liquid state; melted or molten."],
    ["adjective","Cast in a mould."],
    ["adjective","Exhausted; depleted (especially with \"down\" or \"out\")."],
    ["adjective","(of a zoology) Travelled, migrated; having made a migration or a spawning run."],
    ["adjective","Smuggled."],
  ],
  bank: [
    ["noun","An institution where one can place and borrow money and take care of financial affairs."],
    ["noun","A branch office of such an institution."],
    ["noun","An underwriter or controller of a card game; also banque."],
    ["noun","A fund from deposits or contributions, to be used in transacting business; a joint stock or capital."],
    ["noun","The sum of money etc. which the dealer or banker has as a fund from which to draw stakes and pay losses."],
    ["noun","Money; profit"],
    ["verb","To deal with a bank or financial institution, or for an institution to provide financial services to a client."],
    ["verb","To put into a bank."],
    ["verb","To conceal in the rectum for use in prison."],
    ["noun","An edge of river, lake, or other watercourse."],
    ["noun","An elevation, or rising ground, under the sea; a shallow area of shifting sand, gravel, mud, and so forth (for example, a sandbank or mudbank)."],
    ["noun","A slope of earth, sand, etc.; an embankment."],
    ["noun","The incline of an aircraft, especially during a turn."],
    ["noun","An incline, a hill."],
    ["noun","A mass noun for a quantity of clouds."],
    ["verb","To roll or incline laterally in order to turn."],
    ["verb","To cause (an aircraft) to bank."],
    ["verb","To form into a bank or heap, to bank up."],
    ["verb","To cover the embers of a fire with ashes in order to retain heat."],
    ["verb","To raise a mound or dike about; to enclose, defend, or fortify with a bank; to embank."],
    ["verb","To pass by the banks of."],
    ["noun","A row or panel of items stored or grouped together."],
    ["noun","A row of keys on a musical keyboard or the equivalent on a typewriter keyboard."],
    ["noun","A contiguous block of memory that is of fixed, hardware-dependent size, but often larger than a page and partitioning the memory such that two distinct banks do not overlap."],
    ["noun","A set of multiple adjacent drop targets."],
    ["verb","(order and arrangement) To arrange or order in a row."],
    ["noun","A bench, as for rowers in a galley; also, a tier of oars."],
    ["noun","A bench or seat for judges in court."],
    ["noun","The regular term of a court of law, or the full court sitting to hear arguments upon questions of law, as distinguished from a sitting at nisi prius, or a court held for jury trials. See banc."],
    ["noun","A kind of table used by printers."],
    ["noun","A bench, or row of keys belonging to a keyboard, as in an organ."],
    ["noun","Slang for money"],
  ],
  bear: [
    ["noun","A large omnivorous mammal, related to the dog and raccoon, having shaggy hair, a very small tail, and flat feet; a member of family Ursidae."],
    ["noun","A rough, unmannerly, uncouth person."],
    ["noun","An investor who sells commodities, securities or futures in anticipation of a fall in prices."],
    ["noun","A state policeman (short for smokey bear)."],
    ["noun","A large, hairy man, especially one who is homosexual."],
    ["noun","A portable punching machine."],
    ["verb","To endeavour to depress the price of, or prices in."],
    ["adjective","(investments) Characterized by declining prices in securities markets or by belief that the prices will fall."],
    ["verb","To carry or convey, literally or figuratively."],
    ["verb","To support, sustain, or endure."],
    ["verb","To support, keep up, or maintain."],
    ["verb","To press or impinge upon."],
    ["verb","To produce, yield, give birth to."],
    ["verb","(originally nautical) To be, or head, in a specific direction or azimuth (from somewhere)."],
    ["noun","Barley, especially four-rowed barley or six-rowed barley."],
    ["noun","A pillowcase; a fabric case or covering as for a pillow."],
  ],
  light: [
    ["noun","Visible electromagnetic radiation. The human eye can typically detect radiation (light) in the wavelength range of about 400 to 750 nanometers. Nearby shorter and longer wavelength ranges, although not visible, are commonly called ultraviolet and infrared light."],
    ["noun","A source of illumination."],
    ["noun","Spiritual or mental illumination; enlightenment, useful information."],
    ["noun","(in the plural) Facts; pieces of information; ideas, concepts."],
    ["noun","A notable person within a specific field or discipline."],
    ["noun","The manner in which the light strikes a picture; that part of a picture which represents those objects upon which the light is supposed to fall; the more illuminated part of a landscape or other scene; opposed to shade."],
    ["verb","To start (a fire)."],
    ["verb","To set fire to; to set burning."],
    ["verb","To illuminate; to provide light for when it is dark."],
    ["verb","To become ignited; to take fire."],
    ["verb","To attend or conduct with a light; to show the way to by means of a light."],
    ["verb","To make (a bonus) available to be collected by hitting a target, and thus light up the feature light corresponding to that bonus to indicate its availability."],
    ["adjective","Having light; bright; clear; not dark or obscure."],
    ["adjective","Pale or whitish in color; highly luminous and more or less deficient in chroma."],
    ["adjective","(of coffee) Served with extra milk or cream."],
    ["noun","A stone that is not thrown hard enough."],
    ["noun","See lights."],
    ["verb","To unload a ship, or to jettison material to make it lighter"],
    ["verb","To lighten; to ease of a burden; to take off."],
    ["adjective","Having little or relatively little actual weight; not cumbrous or unwieldy."],
    ["adjective","Having little weight as compared with bulk; of little density or specific gravity."],
    ["adjective","Of short or insufficient weight; weighing less than the legal, standard or proper amount; clipped or diminished."],
    ["adjective","Lacking that which burdens or makes heavy."],
    ["adjective","Not heavy or soggy; spongy; well raised."],
    ["adjective","Gentle; having little force or momentum."],
    ["adverb","Carrying little."],
    ["verb","To find by chance."],
    ["verb","To stop upon (of eyes or a glance); to notice"],
    ["verb","To alight; to land or come down."],
  ],
  fair: [
    ["noun","Something which is fair (in various senses of the adjective)."],
    ["noun","A woman, a member of the ‘fair sex’; also as a collective singular, women."],
    ["noun","Fairness, beauty."],
    ["noun","A fair woman; a sweetheart."],
    ["noun","Good fortune; good luck."],
    ["verb","To smoothen or even a surface (especially a connection or junction on a surface)."],
    ["verb","To bring into perfect alignment (especially about rivet holes when connecting structural members)."],
    ["verb","To construct or design a structure whose primary function is to produce a smooth outline or reduce air drag or water resistance."],
    ["verb","To make fair or beautiful."],
    ["adjective","Beautiful, of a pleasing appearance, with a pure and fresh quality."],
    ["adjective","Unblemished (figuratively or literally); clean and pure; innocent."],
    ["adjective","Light in color, pale, particularly with regard to skin tone but also referring to blond hair."],
    ["adjective","Just, equitable."],
    ["adjective","Adequate, reasonable, or decent."],
    ["adjective","(of a wind) Favorable to a ship's course."],
    ["adverb","Clearly, openly, frankly, civilly, honestly, favorably, auspiciously, agreeably"],
    ["noun","A community gathering to celebrate and exhibit local achievements."],
    ["noun","An event for public entertainment and trade, a market."],
    ["noun","An event for professionals in a trade to learn of new products and do business, a trade fair."],
    ["noun","A travelling amusement park (called a funfair in British English and a (travelling) carnival in US English)."],
  ],
  set: [
    ["verb","To put (something) down, to rest."],
    ["verb","To attach or affix (something) to something else, or in or upon a certain place."],
    ["verb","To put in a specified condition or state; to cause to be."],
    ["verb","To start (a fire)."],
    ["verb","To cause to stop or stick; to obstruct; to fasten to a spot."],
    ["verb","To determine or settle."],
    ["noun","A punch for setting nails in wood."],
    ["noun","A device for receiving broadcast radio waves (or, more recently, broadcast data); a radio or television."],
    ["noun","A small tuber or bulb used instead of seed, particularly onion sets and potato sets."],
    ["noun","The amount the teeth of a saw protrude to the side in order to create the kerf."],
    ["noun","That which is staked; a wager; hence, a gambling game."],
    ["noun","Permanent change of shape caused by excessive strain, as from compression, tension, bending, twisting, etc."],
    ["noun","The system of tunnels that is the home of a badger."],
    ["noun","The pattern of distinctive threads and yarns that make up the plaid of a Scottish tartan."],
    ["noun","A small, square-cut piece of quarried stone used for paving and edging."],
    ["adjective","Fixed in position."],
    ["adjective","Rigid, solidified."],
    ["adjective","Ready, prepared."],
    ["adjective","Intent, determined (to do something)."],
    ["adjective","Prearranged."],
    ["adjective","Fixed in one’s opinion."],
    ["noun","A young plant fit for setting out; a slip; shoot."],
    ["noun","A rudimentary fruit."],
    ["noun","The setting of the sun or other luminary; (by extension) the close of the day."],
    ["noun","General movement; direction; drift; tendency."],
    ["noun","A matching collection of similar things. (Note the similar meaning in Etymology 1, Noun.)"],
    ["noun","A collection of various objects for a particular purpose."],
    ["verb","To divide a class group in a subject according to ability"],
  ],
  book: [
    ["noun","A collection of sheets of paper bound together to hinge at one edge, containing printed or written material, pictures, etc."],
    ["noun","A long work fit for publication, typically prose, such as a novel or textbook, and typically published as such a bound collection of sheets, but now sometimes electronically as an e-book."],
    ["noun","A major division of a long work."],
    ["noun","A record of betting (from the use of a notebook to record what each person has bet)."],
    ["noun","A convenient collection, in a form resembling a book, of small paper items for individual use."],
    ["noun","The script of a musical or opera."],
    ["verb","To reserve (something) for future use."],
    ["verb","To write down, to register or record in a book or as in a book."],
    ["verb","(law enforcement) To record the name and other details of a suspected offender and the offence for later judicial action."],
    ["verb","To issue with a caution, usually a yellow card, or a red card if a yellow card has already been issued."],
    ["verb","To travel very fast."],
    ["verb","To record bets as bookmaker."],
  ],
};

function defsFor(word, order) {
  let rows = FIXTURES[word];
  if (order) rows = order.flatMap((pos) => rows.filter((r) => r[0] === pos));
  const defs = rows.map(([partOfSpeech, meaning], i) => ({
    partOfSpeech,
    meaning,
    source: 'Free Dictionary API',
    senseOrder: i,
  }));
  return sf.sortDefinitionsByReadingOrder(sf.mergeSimilarDefinitions(defs));
}

function posOrder(defs) {
  const order = [];
  for (const d of defs) {
    const pos = sf.canonicalPos(d.partOfSpeech);
    if (!order.includes(pos)) order.push(pos);
  }
  return order;
}

const indexOf = (defs, re) => defs.findIndex((d) => re.test(d.meaning));
const find = (defs, re) => defs.find((d) => re.test(d.meaning));

// Not loaded yet: when there is no status-tier inversion, the input comes back untouched
// (the first lookup must not wait). When an obsolete sense/POS leads a live one, Layer 1
// demotes it immediately even before WordNet finishes loading.
{
  const defs = defsFor('bear');
  assert.strictEqual(sf.senseFrequencyReady(), false);
  assert.strictEqual(sf.orderSensesByFrequency('bear', defs), defs);

  const sillyPreload = [
    { partOfSpeech: 'adjective', meaning: '(obsolete) Happy, blessed, innocent.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: 'Foolish, lacking good sense.', source: 'Free Dictionary API' },
  ];
  const sillyOut = sf.orderSensesByFrequency('silly', sillyPreload);
  assert.match(sillyOut[0].meaning, /^Foolish/, 'Layer 1 demotes obsolete sense even before WordNet loads');

  const tantamountPreload = [
    { partOfSpeech: 'verb', meaning: '(obsolete) To be equivalent to.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: 'Equivalent in effect or significance.', source: 'Free Dictionary API' },
  ];
  const tantOut = sf.orderSensesByFrequency('tantamount', tantamountPreload);
  assert.deepStrictEqual(posOrder(tantOut), ['adjective', 'verb'], 'Layer 1 demotes all-obsolete POS even before WordNet loads');
}

sf.primeSenseFrequency({
  words: sf.SENSE_FREQUENCY_WORDS,
  vocab: sf.SENSE_FREQUENCY_VOCAB,
  synsets: sf.SENSE_FREQUENCY_SYNSETS,
  monoPos: sf.SENSE_FREQUENCY_MONO_POS,
  verbGrammar: sf.SENSE_FREQUENCY_VERB_GRAMMAR,
  adjGrammar: sf.SENSE_FREQUENCY_ADJ_GRAMMAR,
});
assert.strictEqual(sf.senseFrequencyReady(), true);

// Tokeniser: the build script and the runtime must reduce words the same way.
assert.deepStrictEqual(sf.glossTokens('Financial institution; (countable) finances'), ['financ', 'institu']);
assert.deepStrictEqual(sf.glossTokens('currency, currents'), ['currenc', 'current']);
assert.deepStrictEqual(sf.glossTokens('moving, moved, move'), ['mov']);

assert.strictEqual(sf.frequencyBand(0), 0);
assert.strictEqual(sf.frequencyBand(1), 1);
assert.strictEqual(sf.frequencyBand(20), 4);
assert.strictEqual(sf.frequencyBand(25), 4);
assert.strictEqual(sf.frequencyBand(106), 6);

// run: SemCor tags the verb about 300 times and the noun about 30. Fed noun-first
// (as Datamuse lists it), the verb still leads, and "to move swiftly" aligns to
// WordNet's first verb sense (106 tags) and comes before "to control or manage" (20).
{
  const out = sf.orderSensesByFrequency('run', defsFor('run', ['noun', 'adjective', 'verb']));
  assert.deepStrictEqual(posOrder(out), ['verb', 'noun', 'adjective']);
  assert.strictEqual(find(out, /^To move swiftly/).frequency, 106);
  assert.strictEqual(find(out, /^To control or manage/).frequency, 20);
  assert.ok(indexOf(out, /^To move swiftly/) < indexOf(out, /^To control or manage/));
  assert.ok(indexOf(out, /^To control or manage/) < indexOf(out, /^\(of a vessel\) To sail/));
}

// bank: the financial institution stays ahead of the land/slope bank. SemCor has 20
// and 25 tags for them, the same frequency band, so the source order decides;
// both still align to the right WordNet sense. The noun (48 tags) beats the verb (3).
{
  const out = sf.orderSensesByFrequency('bank', defsFor('bank'));
  assert.deepStrictEqual(posOrder(out), ['noun', 'verb']);
  assert.strictEqual(find(out, /^An institution where one can place/).frequency, 20);
  assert.strictEqual(find(out, /^An incline, a hill/).frequency, 25);
  assert.ok(indexOf(out, /^An institution where one can place/) < indexOf(out, /^An incline, a hill/));
  assert.ok(indexOf(out, /^An incline, a hill/) < indexOf(out, /^A kind of table used by printers/));
  const aligned = sf.alignToWordNet('bank', [
    { partOfSpeech: 'noun', meaning: 'A device used to store coins or currency.', source: 'x' },
  ]);
  assert.notStrictEqual(aligned[0]?.sense, 1, '"currency" must not match the river bank\'s "currents".');
}

// bear: the verb (about 100 tags) moves ahead of the animal noun (1 tag), and
// "to produce, give birth" (17) and "to support, endure" (13) lead the verbs.
{
  const out = sf.orderSensesByFrequency('bear', defsFor('bear'));
  assert.deepStrictEqual(posOrder(out), ['verb', 'noun', 'adjective']);
  assert.ok(indexOf(out, /^To produce, yield/) < indexOf(out, /^To endeavour to depress the price/));
  assert.ok(indexOf(out, /^To support, sustain/) < indexOf(out, /^To press or impinge/));
}

// light: noun (117 tags) before adjective (about 45) before verb (27), and the
// physics sense (46) before "a notable person" (no match, stays by its neighbour).
{
  const out = sf.orderSensesByFrequency('light', defsFor('light'));
  assert.deepStrictEqual(posOrder(out), ['noun', 'adjective', 'verb', 'adverb']);
  assert.match(out[0].meaning, /^Visible electromagnetic radiation/);
  assert.strictEqual(out[0].frequency, 46);
  assert.strictEqual(find(out, /^A source of illumination/).frequency, 23);
}

// fair: the adjective (13 tags) moves ahead of the noun the API lists first;
// adverb (2 WN senses) precedes rare rivet-smoothing verb (1 WN sense).
// With modern rankedHints or Wiktionary's (archaic)/(obsolete) tags, the amusement park leads.
{
  const out = sf.orderSensesByFrequency('fair', defsFor('fair'));
  assert.deepStrictEqual(posOrder(out), ['adjective', 'noun', 'adverb', 'verb']);
  const outOnline = sf.orderSensesByFrequency('fair', defsFor('fair'), {
    rankedHints: [
      { partOfSpeech: 'noun', meaning: 'A travelling amusement park (called a funfair in British English); a carnival or funfair.' },
      { partOfSpeech: 'noun', meaning: 'An event for public entertainment and trade, a market.' },
    ],
  });
  assert.ok(indexOf(outOnline, /^A travelling amusement park/) < indexOf(outOnline, /^A fair woman; a sweetheart/));
}

// set: verb (about 150 tags) before noun before adjective; "to put down" (30)
// leads and "to start (a fire)" with no WordNet match stays near its neighbours.
{
  const out = sf.orderSensesByFrequency('set', defsFor('set', ['adjective', 'noun', 'verb']));
  assert.deepStrictEqual(posOrder(out), ['verb', 'noun', 'adjective']);
  assert.match(out[0].meaning, /^To put \(something\) down/);
}

// book: noun (59 tags) before verb (5), whichever comes first in the source.
{
  const out = sf.orderSensesByFrequency('book', defsFor('book', ['verb', 'noun']));
  assert.deepStrictEqual(posOrder(out), ['noun', 'verb']);
  assert.strictEqual(find(out, /^A long work fit for publication/).frequency, 46);
  assert.ok(indexOf(out, /^A long work fit for publication/) < indexOf(out, /^The script of a musical/));
}

// Function-word classes WordNet lacks stay first when they lead reading order ("like", "and"),
// while minor preposition senses on content words ("come", "bar", "save", "pace", "vice") never
// hijack the primary verb/noun.
{
  const likeOut = sf.orderSensesByFrequency('like', [
    { partOfSpeech: 'preposition', meaning: 'Similar to, reminiscent of.', source: 'x' },
    { partOfSpeech: 'verb', meaning: 'To enjoy, be pleased by; to favor; to be in favor of.', source: 'x' },
    { partOfSpeech: 'noun', meaning: 'Something that a person likes.', source: 'x' },
    { partOfSpeech: 'interjection', meaning: 'Used to express mild agreement.', source: 'x' },
  ]);
  assert.deepStrictEqual(posOrder(likeOut), ['preposition', 'verb', 'noun', 'interjection']);

  const comeOut = sf.orderSensesByFrequency('come', [
    { partOfSpeech: 'verb', meaning: 'To move toward the speaker.', source: 'Wiktionary' },
    { partOfSpeech: 'preposition', meaning: 'Used to indicate a point in time.', source: 'Wiktionary' },
  ]);
  assert.deepStrictEqual(posOrder(comeOut), ['verb', 'preposition'], 'come: verb beats minor preposition');

  const barOut = sf.orderSensesByFrequency('bar', [
    { partOfSpeech: 'noun', meaning: 'A solid, more or less rigid object of metal or wood.', source: 'Wiktionary' },
    { partOfSpeech: 'verb', meaning: 'To obstruct the passage of.', source: 'Wiktionary' },
    { partOfSpeech: 'preposition', meaning: 'Except, other than.', source: 'Wiktionary' },
  ]);
  assert.deepStrictEqual(posOrder(barOut), ['noun', 'verb', 'preposition'], 'bar: noun beats minor preposition');

  const viceOut = sf.orderSensesByFrequency('vice', [
    { partOfSpeech: 'preposition', meaning: 'Instead of, in place of.', labels: ['dated'], source: 'Wiktionary' },
    { partOfSpeech: 'noun', meaning: 'Bad or immoral behaviour.', source: 'Wiktionary' },
  ]);
  assert.deepStrictEqual(posOrder(viceOut), ['noun', 'preposition'], 'vice: Tier 0 noun beats dated Tier 1 preposition');
}

// No counts for the word: nothing moves when tiers and consensus tie.
{
  const defs = [
    { partOfSpeech: 'noun', meaning: 'b', source: 'x' },
    { partOfSpeech: 'verb', meaning: 'a', source: 'x' },
  ];
  assert.strictEqual(sf.orderSensesByFrequency('phevere', defs), defs);
}

// ------------------------------------------------ Layer 1: senseStatusTier
{
  const tier = (meaning, labels) => sf.senseStatusTier({ partOfSpeech: 'noun', meaning, labels, source: 'x' });
  // Tier 0: core modern / grammar-only / standard register / broad national varieties
  assert.strictEqual(tier('A building for living in.'), 0);
  assert.strictEqual(tier('(countable, formal) An official statement.'), 0);
  assert.strictEqual(tier('(informal, chiefly UK) A close friend.'), 0);
  assert.strictEqual(tier('(figuratively, by extension) A turning point.'), 0);
  assert.strictEqual(tier('(law) A formal claim.'), 0);
  assert.strictEqual(tier('(Australia) A small town.'), 0);
  assert.strictEqual(tier('(of her) Pertaining to a female subject.'), 0, '"her" pronoun must not trigger heraldry');
  // Tier 1: niche domain, slang, vulgar, literary, poetic, humorous, dated, nonstandard, narrow dialect
  assert.strictEqual(tier('(heraldry) A blood-red tincture.'), 1);
  assert.strictEqual(tier('(Her.) Blood-red.'), 1);
  assert.strictEqual(tier('(alchemy) Transmutation.'), 1);
  assert.strictEqual(tier('(nautical) Direction of a vessel.'), 1);
  assert.strictEqual(tier('(slang) Money.'), 1);
  assert.strictEqual(tier('(dated) A radio receiver.'), 1);
  assert.strictEqual(tier('(Scotland) A young lad.'), 1);
  assert.strictEqual(tier('(Australia, dialectal) A creek.'), 1);
  assert.strictEqual(tier('A small hill.', ['Yorkshire']), 1);
  // Tier 2: rare, archaic, historical, proscribed, eye dialect, nonce-word
  assert.strictEqual(tier('(archaic) Obedient; compliant.'), 2);
  assert.strictEqual(tier('(rare) To darken.'), 2);
  assert.strictEqual(tier('(historical) A medieval tax.'), 2);
  assert.strictEqual(tier('(proscribed) Regardless.'), 2);
  assert.strictEqual(tier('(eye dialect) Going to.'), 2);
  assert.strictEqual(tier('(nonce-word) A made-up thing.'), 2);
  // Tier 3: obsolete, extinct, archaic+obsolete, stub/heading/GCIDE cross-ref
  assert.strictEqual(tier('(obsolete) Happy, blessed, innocent.'), 3);
  assert.strictEqual(tier('(archaic, obsolete) Weak, helpless.'), 3);
  assert.strictEqual(tier('A strange beast. [Obs.]'), 3);
  assert.strictEqual(tier('This term needs a definition.'), 3);
  assert.strictEqual(tier('a. & n. from Squint, v.'), 3);
  assert.strictEqual(tier('See lights.'), 3);
}

// ------------------------------------------------ Layer 2: no backward fill & no Tier 1-3 inheritance
{
  const out = sf.orderSensesByFrequency('silly', [
    { partOfSpeech: 'noun', meaning: 'A silly person.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: '(obsolete) Happy, blessed, innocent.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: 'Unaligned obscure filler gloss with zero overlap.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: 'Ludicrous, foolish; lacking good sense or judgement.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: '(archaic) Weak, frail, helpless.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: 'Lacking seriousness; given to frivolity.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(posOrder(out), ['adjective', 'noun']);
  assert.match(out[0].meaning, /^Ludicrous, foolish/, 'strong SemCor (c=7) beats unaligned index-0 and obsolete');
  assert.ok(indexOf(out, /Unaligned obscure/) < indexOf(out, /^\(archaic\)/), 'unaligned Tier 0 beats Tier 2');
  assert.ok(indexOf(out, /^\(archaic\)/) < indexOf(out, /^\(obsolete\)/), 'Tier 2 beats Tier 3');
}

// ------------------------------------------------ Layer 3: Expanded WordNet, monoPos, UK->US, zero-SemCor rank prior
{
  // ephemeral: adj (count 1) beats FreeDict's rare noun (count 0)
  const eph = sf.orderSensesByFrequency('ephemeral', [
    { partOfSpeech: 'noun', meaning: 'Something which lasts for a short period of time; a short-lived insect.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: 'Lasting for a very short period of time; fleeting.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(posOrder(eph), ['adjective', 'noun']);

  // Monosemous words via SENSE_FREQUENCY_MONO_POS
  for (const [word, expectedPos, wrongPos] of [
    ['ubiquitous', 'adjective', 'noun'],
    ['esoteric', 'adjective', 'noun'],
    ['devoid', 'adjective', 'verb'],
    ['tantamount', 'adjective', 'verb'],
    ['alacrity', 'noun', 'verb'],
    ['acrimony', 'noun', 'adjective'],
    ['hegemony', 'noun', 'adjective'],
    ['obfuscate', 'verb', 'adjective'],
    ['garble', 'verb', 'noun'],
    ['conflate', 'verb', 'adjective'],
  ]) {
    const out = sf.orderSensesByFrequency(word, [
      { partOfSpeech: wrongPos, meaning: `A rare ${wrongPos} use.`, source: 'Free Dictionary API' },
      { partOfSpeech: expectedPos, meaning: `The primary modern ${expectedPos} meaning.`, source: 'Free Dictionary API' },
    ]);
    assert.deepStrictEqual(posOrder(out), [expectedPos, wrongPos], `${word} monoPos puts ${expectedPos} first`);
  }

  // sanguine: zero-SemCor polysemous word -> adj (2 WN senses) before noun (1 WN sense),
  // and inside adj, WN sense 1 (optimistic) beats WN sense 2 (ruddy) beats heraldry (Tier 1).
  const sang = sf.orderSensesByFrequency('sanguine', [
    { partOfSpeech: 'noun', meaning: '(heraldry) A blood-red tincture.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: '(heraldry) Of a blood-red colour.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: 'Inclined to a healthy reddish color; ruddy.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: 'Confidently optimistic and cheerful.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(posOrder(sang), ['adjective', 'noun']);
  assert.match(sang[0].meaning, /^Confidently optimistic/);
  assert.match(sang[1].meaning, /^Inclined to a healthy reddish/);
  assert.match(sang[2].meaning, /^\(heraldry\)/);

  // buxom: WN sense 1 (full-figured/bosom) > WN sense 2 (plump/vigorous) > archaic (obedient)
  const bux = sf.orderSensesByFrequency('buxom', [
    { partOfSpeech: 'adjective', meaning: '(archaic) Obedient, compliant, tractable.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: 'Healthily plump and vigorous.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: "Of a woman's body: having a large bosom and pleasing curves.", source: 'Free Dictionary API' },
  ]);
  assert.match(bux[0].meaning, /large bosom/);
  assert.match(bux[1].meaning, /Healthily plump/);
  assert.match(bux[2].meaning, /^\(archaic\)/);

  // knave: WN sense 1 (scoundrel) > WN sense 2 (jack in cards) > archaic (boy/servant)
  const knave = sf.orderSensesByFrequency('knave', [
    { partOfSpeech: 'noun', meaning: '(archaic) A boy, lad, or male servant.', source: 'Free Dictionary API' },
    { partOfSpeech: 'noun', meaning: 'One of four face cards in a deck bearing a picture of a young prince; a jack.', source: 'Free Dictionary API' },
    { partOfSpeech: 'noun', meaning: 'A deceitful and unreliable scoundrel; a rogue.', source: 'Free Dictionary API' },
  ]);
  assert.match(knave[0].meaning, /scoundrel/);
  assert.match(knave[1].meaning, /face cards/);
  assert.match(knave[2].meaning, /^\(archaic\)/);

  // squint: verb (count 3) leads noun & adj
  const squint = sf.orderSensesByFrequency('squint', [
    { partOfSpeech: 'noun', meaning: 'Abnormal alignment of one or both eyes.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: 'Directed to one side with doubt or suspicion.', source: 'Free Dictionary API' },
    { partOfSpeech: 'verb', meaning: 'To partly close the eyes, as against bright light.', source: 'Free Dictionary API' },
    { partOfSpeech: 'verb', meaning: "To cross one's eyes as if in strabismus.", source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(posOrder(squint), ['verb', 'noun', 'adjective']);

  // queer: adj (count 9) leads; modern sense beats obsolete
  const queer = sf.orderSensesByFrequency('queer', [
    { partOfSpeech: 'verb', meaning: 'To hinder or spoil the plans of.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: '(obsolete) Bad, worthless, counterfeit.', source: 'Free Dictionary API' },
    { partOfSpeech: 'adjective', meaning: 'Weird, odd, deviating from the usual or expected.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(posOrder(queer), ['adjective', 'verb']);
  assert.match(queer[0].meaning, /^Weird, odd/);

  // denigrate: verb leads rare adj; modern senses lead obsolete "blacken"
  const den = sf.orderSensesByFrequency('denigrate', [
    { partOfSpeech: 'adjective', meaning: '(obsolete) Blackened.', source: 'Free Dictionary API' },
    { partOfSpeech: 'verb', meaning: '(obsolete) To make black.', source: 'Free Dictionary API' },
    { partOfSpeech: 'verb', meaning: 'To charge falsely with malicious intent; to attack the reputation of someone.', source: 'Free Dictionary API' },
    { partOfSpeech: 'verb', meaning: 'To cause to seem less serious; to belittle or play down.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(posOrder(den), ['verb', 'adjective']);
  assert.match(den[0].meaning, /belittle/);
  assert.match(den[2].meaning, /^\(obsolete\)/);

  // colour: UK->US spelling fallback resolves to WordNet "color" (noun > verb > adj)
  const colour = sf.orderSensesByFrequency('colour', [
    { partOfSpeech: 'adjective', meaning: 'Having colour rather than black and white.', source: 'Free Dictionary API' },
    { partOfSpeech: 'verb', meaning: 'To add colour to; to dye or paint.', source: 'Free Dictionary API' },
    { partOfSpeech: 'noun', meaning: 'The spectral composition of visible light; hue.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(posOrder(colour), ['noun', 'verb', 'adjective']);

  // corroborate: live verb ahead of obsolete adj
  const corr = sf.orderSensesByFrequency('corroborate', [
    { partOfSpeech: 'adjective', meaning: '(obsolete) Strengthened; confirmed.', source: 'Free Dictionary API' },
    { partOfSpeech: 'verb', meaning: 'To confirm or give support to a statement or theory.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(posOrder(corr), ['verb', 'adjective']);
}

// ------------------------------------------------ Layer 4: Datamuse hints + cross-source consensus
{
  const hinted = sf.orderSensesByFrequency(
    'blorptastic',
    [
      { partOfSpeech: 'noun', meaning: 'A niche noun sense.', source: 'Wiktionary' },
      { partOfSpeech: 'adjective', meaning: 'Secondary adjective meaning about planets.', source: 'Wiktionary' },
      { partOfSpeech: 'adjective', meaning: 'Primary adjective meaning about sparkling stars.', source: 'Wiktionary' },
    ],
    {
      preferredPosOrder: ['adj', 'n'],
      rankedHints: [
        { partOfSpeech: 'adj', meaning: 'Relating to sparkling bright stars.' },
        { partOfSpeech: 'adj', meaning: 'Relating to distant planets.' },
      ],
    },
  );
  assert.deepStrictEqual(posOrder(hinted), ['adjective', 'noun']);
  assert.match(hinted[0].meaning, /sparkling stars/);

  // Multi-source consensus beats stale Webster-1913-only sense inside same tier/band
  const consensus = sf.orderSensesByFrequency('blorptastic', [
    { partOfSpeech: 'noun', meaning: 'An old nineteenth-century gloss.', source: "Webster's Unabridged 1913 (GCIDE)" },
    { partOfSpeech: 'noun', meaning: 'A modern consensus meaning.', source: 'Wiktionary · Free Dictionary API', sources: ['Wiktionary', 'Free Dictionary API'] },
  ]);
  assert.match(consensus[0].meaning, /modern consensus/);
}

// ------------------------------------------------ Universal WordNet Grammar Baseline
{
  // Polysemous & monosemous verbs lacking explicit tags get universal transitivity baseline
  const denGram = sf.wordnetGrammarFor('denigrate', [
    { partOfSpeech: 'verb', meaning: 'To belittle or disparage.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(denGram.senses, [['transitive']]);
  assert.deepStrictEqual(denGram.head, { verb: ['transitive'] });

  const obfGram = sf.wordnetGrammarFor('obfuscate', [
    { partOfSpeech: 'verb', meaning: 'To make obscure or unclear.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(obfGram.senses, [['transitive']]);
  assert.deepStrictEqual(obfGram.head, { verb: ['transitive'] });

  const garbleGram = sf.wordnetGrammarFor('garble', [
    { partOfSpeech: 'verb', meaning: 'To distort a message or story.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(garbleGram.senses, [['transitive']]);
  assert.deepStrictEqual(garbleGram.head, { verb: ['transitive'] });

  const squintGram = sf.wordnetGrammarFor('squint', [
    { partOfSpeech: 'verb', meaning: 'To partly close the eyes against glare.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(squintGram.senses, [['intransitive']]);
  assert.deepStrictEqual(squintGram.head, { verb: ['intransitive'] });

  // Never overrides/duplicates explicit transitivity already present from Wiktionary/Datamuse/GCIDE
  const explicitDen = sf.wordnetGrammarFor('denigrate', [
    { partOfSpeech: 'verb', meaning: 'To belittle.', grammar: ['transitive'], source: 'Wiktionary' },
    { partOfSpeech: 'verb', meaning: '(transitive) To defame.', source: 'Free Dictionary API' },
  ]);
  assert.deepStrictEqual(explicitDen.senses, [undefined, undefined]);
  assert.deepStrictEqual(explicitDen.head, {});

  // Uniform adjective syntax markers (predicative, postpositive, attributive)
  assert.deepStrictEqual(
    sf.wordnetGrammarFor('tantamount', [{ partOfSpeech: 'adjective', meaning: 'Equivalent in effect.', source: 'x' }]),
    { senses: [['predicative']], head: { adjective: ['predicative'] } },
  );
  assert.deepStrictEqual(
    sf.wordnetGrammarFor('galore', [{ partOfSpeech: 'adjective', meaning: 'In great numbers.', source: 'x' }]),
    { senses: [['postpositive']], head: { adjective: ['postpositive'] } },
  );
  assert.deepStrictEqual(
    sf.wordnetGrammarFor('mere', [{ partOfSpeech: 'adjective', meaning: 'Nothing more than specified.', source: 'x' }]),
    { senses: [['attributive']], head: { adjective: ['attributive'] } },
  );

  // Partial adjective syntax markers ("late"): only the attributive sense ("deceased") gets [attributive],
  // never the general predicable sense ("tardy")!
  const lateGram = sf.wordnetGrammarFor('late', [
    { partOfSpeech: 'adjective', meaning: 'Arriving after the expected or usual time; tardy.', source: 'x' },
    { partOfSpeech: 'adjective', meaning: 'Of a person: dead, deceased, no longer alive.', source: 'x' },
  ]);
  assert.strictEqual(lateGram.senses[0], undefined, '"late" = tardy must not be marked attributive');
  assert.deepStrictEqual(lateGram.senses[1], ['attributive'], '"late" = deceased aligns to late(a)');
  assert.strictEqual(lateGram.head.adjective, undefined);
}

// ------------------------------------------------ Regression suite: real-world ranking traps
{
  // 1. Weak SemCor (c=1..3) and 0-count WordNet synsets must not bury modern Datamuse/Wiktionary #1 senses.
  const affinity = sf.orderSensesByFrequency(
    'affinity',
    [
      { partOfSpeech: 'noun', meaning: 'A natural attraction or feeling of kinship to a person or thing.', source: 'Wiktionary' },
      { partOfSpeech: 'noun', meaning: 'The attraction between an antibody and an antigen.', labels: ['medicine'], source: 'Wiktionary' },
    ],
    {
      preferredPosOrder: ['noun'],
      rankedHints: [{ partOfSpeech: 'noun', meaning: 'A natural attraction or feeling of kinship to a person or thing.' }],
    },
  );
  assert.match(affinity[0].meaning, /^A natural attraction/, 'affinity: general meaning beats c=1 antibody-antigen');

  const vinyl = sf.orderSensesByFrequency(
    'vinyl',
    [
      { partOfSpeech: 'noun', meaning: 'The univalent radical CH2=CH-, derived from ethylene.', labels: ['organic compound'], source: 'Wiktionary' },
      { partOfSpeech: 'noun', meaning: 'Phonograph records as a medium.', labels: ['music'], source: 'Wiktionary' },
    ],
    {
      preferredPosOrder: ['noun'],
      rankedHints: [{ partOfSpeech: 'noun', meaning: 'Phonograph records as a medium.' }],
    },
  );
  assert.match(vinyl[0].meaning, /^Phonograph records/, 'vinyl: Datamuse modern sense beats c=1 organic radical');

  // 2. Single-token anti-hijack: rock cleft must not steal chimney#1 (c=9) via "vertical".
  const chimney = sf.orderSensesByFrequency(
    'chimney',
    [
      { partOfSpeech: 'noun', meaning: 'A vertical tube or hollow column used to emit environmentally polluting gaseous and solid matter; a flue.', source: 'Wiktionary' },
      { partOfSpeech: 'noun', meaning: 'A narrow cleft in a rock face; a narrow vertical cave passage.', source: 'Wiktionary' },
    ],
    {
      preferredPosOrder: ['noun'],
      rankedHints: [
        { partOfSpeech: 'noun', meaning: 'A vertical tube or hollow column used to emit environmentally polluting gaseous and solid matter; a flue.' },
        { partOfSpeech: 'noun', meaning: 'A narrow cleft in a rock face; a narrow vertical cave passage.' },
      ],
    },
  );
  assert.match(chimney[0].meaning, /^A vertical tube/, 'chimney: smoke flue beats rock cleft');

  // 3. Proper nouns / acronyms demoted on lowercase lookups ("wasp", "crux", "kern", "nerf"), preserved on capitalized ("WASP").
  const wasp = sf.orderSensesByFrequency('wasp', [
    { partOfSpeech: 'noun', meaning: 'Alternative letter-case form of WASP (“white Anglo-Saxon Protestant”).', source: 'Wiktionary' },
    { partOfSpeech: 'noun', meaning: '(US) Acronym of White Anglo-Saxon Protestant.', source: 'Datamuse' },
    { partOfSpeech: 'noun', meaning: 'Any of many types of stinging flying insect resembling a hornet.', source: 'Wiktionary' },
  ]);
  assert.match(wasp[0].meaning, /stinging flying insect/, 'wasp: insect beats WASP acronym');

  const crux = sf.orderSensesByFrequency('crux', [
    { partOfSpeech: 'noun', meaning: '(astronomy) A distinctive winter constellation of the southern sky.', properNoun: true, source: 'Datamuse' },
    { partOfSpeech: 'noun', meaning: 'The basic, central, or essential point or feature.', source: 'Wiktionary' },
  ]);
  assert.match(crux[0].meaning, /^The basic, central/, 'crux: essential point beats Crux constellation');

  // 4. Dangling back-reference ("in this way") never ranks #1 ahead of standalone sense.
  const infiltrate = sf.orderSensesByFrequency('infiltrate', [
    { partOfSpeech: 'verb', meaning: 'To cause to penetrate in this way.', source: 'Wiktionary' },
    { partOfSpeech: 'verb', meaning: 'To surreptitiously penetrate, enter or gain access to.', source: 'Wiktionary' },
  ]);
  assert.match(infiltrate[0].meaning, /^To surreptitiously penetrate/, 'infiltrate: standalone sense beats dangling sub-sense');

  // 5. Modal auxiliary verbs ("can", "may") and primary interjections ("bravo", "hello") stay #1.
  const canOut = sf.orderSensesByFrequency(
    'can',
    [
      { partOfSpeech: 'noun', meaning: 'A cylindrical metal container.', source: 'Wiktionary' },
      { partOfSpeech: 'verb', meaning: 'To preserve by heating and sealing in a jar or can.', source: 'Wiktionary' },
      { partOfSpeech: 'verb', meaning: '(auxiliary verb, defective) To be able to.', grammar: ['auxiliary'], source: 'Wiktionary' },
    ],
    {
      preferredPosOrder: ['verb', 'noun'],
      rankedHints: [{ partOfSpeech: 'verb', meaning: '(auxiliary verb, defective) To be able to.' }],
    },
  );
  assert.deepStrictEqual(posOrder(canOut), ['verb', 'noun']);
  assert.match(canOut[0].meaning, /To be able to/, 'can: modal auxiliary leads over canning');

  const bravo = sf.orderSensesByFrequency('bravo', [
    { partOfSpeech: 'interjection', meaning: 'Well done!', source: 'Wiktionary' },
    { partOfSpeech: 'noun', meaning: 'A hired soldier; an assassin; a desperado.', source: 'Wiktionary' },
  ]);
  assert.deepStrictEqual(posOrder(bravo), ['interjection', 'noun'], 'bravo: primary interjection beats assassin noun');

  // 6. Status tiering false positives & statusOnly mode for non-English entries.
  assert.strictEqual(sf.senseStatusTier({ partOfSpeech: 'noun', meaning: '(obsolete except US) Autumn.', source: 'x' }), 0);
  assert.strictEqual(sf.senseStatusTier({ partOfSpeech: 'noun', meaning: '(rare in the singular) Pants.', source: 'x' }), 0);
  assert.strictEqual(sf.senseStatusTier({ partOfSpeech: 'noun', meaning: '(uncommon) An odd usage.', source: 'x' }), 2);
  const deOut = sf.orderSensesByFrequency(
    'Beispiel',
    [
      { partOfSpeech: 'noun', meaning: '(obsolete) Parable, proverb.', source: 'Wiktionary' },
      { partOfSpeech: 'noun', meaning: 'Example.', source: 'Wiktionary' },
    ],
    { statusOnly: true },
  );
  assert.match(deOut[0].meaning, /^Example/, 'statusOnly demotes obsolete senses on non-English entries');

  // 7. Universal Lexicographic Dependency Rule: circular/denominative senses yield to substantive
  //    senses both within a POS ("ascetic" adj) and across POSes ("monogram", "helix").
  const monogramOut = sf.orderSensesByFrequency('monogram', [
    { partOfSpeech: 'verb', meaning: '(transitive) To mark something with a monogram.', source: 'Wiktionary' },
    { partOfSpeech: 'noun', meaning: 'One of the symbols used in either the I Ching divination or the Taixuanjing divination:', source: 'Wiktionary' },
    { partOfSpeech: 'noun', meaning: 'The unbroken line ⚊ for Heaven;', source: 'Wiktionary' },
    { partOfSpeech: 'noun', meaning: 'The once-broken line ⚋ for Earth;', source: 'Wiktionary' },
    { partOfSpeech: 'noun', meaning: 'The twice-broken line 𝌀 for Man (only used in Taixuanjing divination).', source: 'Wiktionary' },
    { partOfSpeech: 'noun', meaning: 'A design or motif composed of one or more letters, often intertwined, used as an identifying mark.', source: 'Wiktionary' },
  ]);
  assert.deepStrictEqual(posOrder(monogramOut), ['noun', 'verb'], 'monogram: substantive noun beats circular denominative verb');
  assert.match(monogramOut[0].meaning, /^A design or motif/, 'monogram: primary noun sense leads ahead of colon parent and semicolon children');
  assert.match(monogramOut[1].meaning, /^One of the symbols/, 'monogram: colon parent stays bundled ahead of its semicolon child fragments (including capitalized closing item)');

  const asceticOut = sf.orderSensesByFrequency('ascetic', [
    { partOfSpeech: 'adjective', meaning: 'Of or relating to ascetics.', source: 'Wiktionary' },
    { partOfSpeech: 'adjective', meaning: 'Characterized by rigorous self-denial or self-discipline; austere.', source: 'Wiktionary' },
  ]);
  assert.match(asceticOut[0].meaning, /^Characterized by rigorous/, 'ascetic: substantive definition introduces POS ahead of circular "Of or relating to ascetics."');

  // 8. Stale FreeDict+Wiktionary verbatim echo must NOT outrank refined modern Wiktionary primary sense.
  const probationOut = sf.orderSensesByFrequency('probation', [
    { partOfSpeech: 'noun', meaning: 'A period of time when a person occupies a position only conditionally and may be removed if certain conditions are not met.', source: 'Wiktionary', sources: ['Wiktionary'] },
    { partOfSpeech: 'noun', meaning: 'The act of testing; proof.', source: 'Wiktionary · Free Dictionary API', sources: ['Wiktionary', 'Free Dictionary API'] },
  ]);
  assert.match(probationOut[0].meaning, /^A period of time/, 'Wiktionary-family mirror consensus must not promote stale minor sense above modern primary sense');

  // 9. Offline partial WordNet sense-number ranking activates for helix even with unaligned niche senses.
  const helixOffline = sf.orderSensesByFrequency('helix', [
    { partOfSpeech: 'noun', meaning: 'A spiral or coiled structure; a continuous whorl.', source: 'Wiktionary' },
    { partOfSpeech: 'noun', meaning: 'A curve on the surface of a cylinder or cone; the three-dimensional spiral curve seen in a screw.', source: 'Wiktionary' },
    { partOfSpeech: 'noun', meaning: 'An upside down midair 360° spin in playboating.', source: 'Wiktionary' },
  ]);
  assert.match(helixOffline[0].meaning, /^A curve on the surface/, 'helix: WordNet synset #1 (3D curve) beats synset #2 (spiral whorl) even offline with unaligned playboating sense');
}

console.log('sense-frequency ok');
