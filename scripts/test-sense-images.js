/**
 * Checks for packages/core/src/sense-images.ts: the matching rules against recorded Wiktionary
 * and Wikipedia answers (scripts/fixtures/sense-images.json, trimmed to the parts the module
 * reads), and the whole flow against a stubbed network. Live precision and coverage are measured
 * by scripts/measure-sense-images.js --relevance on scripts/fixtures/sense-images-relevance.json.
 * Run: node scripts/test-sense-images.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'sense-images.json'), 'utf8'));

/** packages/core/src/net.ts, fresh for each load: round trips, backup requests and host slots. */
function loadNet() {
  const src = fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'net.ts'), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(js, { module: mod, exports: mod.exports, require, setTimeout, clearTimeout });
  return mod.exports;
}

function load(runtimeStub) {
  const src = fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'sense-images.ts'), 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  const net = loadNet();
  const req = (name) => {
    if (name === './runtime') return runtimeStub;
    if (name === './http') return {};
    if (name === './net') return net;
    return require(name);
  };
  vm.runInNewContext(js, {
    module: mod,
    exports: mod.exports,
    require: req,
    Intl,
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    console: { ...console, warn: () => {} },
  });
  return mod.exports;
}

/** Values from the vm realm have other prototypes; compare their JSON. */
const same = (a, b, msg) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), b, msg);

const offline = { isCoreConfigured: () => false, getHttp: () => null, getLookupCache: () => null };
const si = load(offline);

function wikitext(word) {
  return fx.wiktionary[word].query.pages[0].revisions[0].slots.main.content;
}

// ---------------------------------------------------------------- query building

const titleUrl = si.buildWikipediaTitleUrl('Apple');
assert.ok(titleUrl.startsWith('https://en.wikipedia.org/w/api.php?'));
for (const part of ['titles=Apple', 'redirects=1', 'pilicense=free', 'pithumbsize=330', 'ppprop=disambiguation', 'origin=*']) {
  assert.ok(titleUrl.includes(part), `title URL lacks ${part}`);
}
assert.ok(si.buildWiktionaryUrl('猫').includes('titles=%E7%8C%AB'));
const infoUrl = si.buildImageInfoUrl(['Framing_hammer.jpg']);
assert.ok(infoUrl.startsWith('https://commons.wikimedia.org/') && infoUrl.includes('File%3AFraming%20hammer.jpg'));
assert.ok(infoUrl.includes('iiurlwidth=330') && infoUrl.includes('Categories'));
const lexUrl = decodeURIComponent(si.buildLexemeQueryUrl(['crane', 'bank'], 'en'));
assert.ok(lexUrl.startsWith('https://query.wikidata.org/sparql?format=json&query='));
assert.ok(lexUrl.includes('VALUES ?lemma { "crane"@en "bank"@en }') && lexUrl.includes('wdt:P5137') && lexUrl.includes('wdt:P18'));
assert.ok(decodeURIComponent(si.buildCommonsSearchUrl('squint')).includes('squint filetype:bitmap'), 'Commons search appends filetype:bitmap');
assert.strictEqual(si.buildOpenverseSearchUrl('ephemeral'), 'https://api.openverse.org/v1/images/?q=ephemeral&page_size=5&mature=false');

// ---------------------------------------------------------------- Wiktionary pictures

const bankImgs = si.extractWiktionaryImages(wikitext('bank'), 'en');
const boe = bankImgs.find((i) => /Bank of England/.test(i.file));
assert.ok(boe, 'bank: Bank of England picture found');
assert.ok(/institution where one can place and borrow money/.test(boe.senseText), 'bank: senseno resolved to its definition line');
assert.ok(!/senseno|\{\{|\(\s*\)/.test(boe.caption), 'bank: caption is plain text');

const bankSenses = [
  { meaning: '(countable) An institution where one can place and borrow money and take care of financial affairs.', partOfSpeech: 'noun' },
  { meaning: '(countable) A branch office of such an institution.', partOfSpeech: 'noun' },
  { meaning: '(transitive) To put into a bank.', partOfSpeech: 'verb' },
];
const bankMatch = si.matchWiktionaryImages(bankImgs, bankSenses, 'bank');
assert.strictEqual(bankMatch.length, 1, 'bank: one picture, the river bank finds no sense here');
assert.strictEqual(bankMatch[0].senseIndex, 0);

const hammerImgs = si.extractWiktionaryImages(wikitext('hammer'), 'en');
same(
  si
    .matchWiktionaryImages(
      hammerImgs,
      [
        { meaning: 'A tool with a heavy head and a handle used for pounding.', partOfSpeech: 'noun' },
        { meaning: 'The act of using a hammer to hit something.', partOfSpeech: 'noun' },
        { meaning: '(music) In a piano or dulcimer, a piece of wood covered in felt that strikes the string.', partOfSpeech: 'noun' },
      ],
      'hammer',
    )
    .map((m) => [m.senseIndex, hammerImgs[m.imageIndex].file]),
  [[0, 'Framing hammer.jpg'], [2, 'Piano hammer.jpg']],
);
const carImgs = si.extractWiktionaryImages(wikitext('car'), 'en');
assert.strictEqual(
  si.matchWiktionaryImages(carImgs, [{ meaning: 'A wheeled vehicle that moves independently, with at least three wheels.', partOfSpeech: 'noun' }], 'car').length,
  0,
  'car: the Lisp diagram is not a picture of a car',
);
const treeImgs = si.extractWiktionaryImages(wikitext('tree'), 'en');
assert.strictEqual(
  si.matchWiktionaryImages(treeImgs, [{ meaning: 'A perennial woody plant, differentiated from a shrub by its larger size.', partOfSpeech: 'noun' }], 'tree').length,
  0,
  'tree: a tree-structure diagram is not a plant',
);
assert.ok(!si.extractWiktionaryImages('==English==\n[[File:En-us-run.ogg|thumb|run]]', 'en').length, 'audio is no picture');
assert.ok(!si.extractWiktionaryImages('==English==\n[[File:Afloat and Ashore, cover.png|thumb|Afloat and Ashore, cover]]', 'en').length, 'a book cover is no picture');
assert.strictEqual(
  si.matchWiktionaryImages(hammerImgs, [{ meaning: 'A tool with a heavy head and a handle used for pounding.', partOfSpeech: 'verb' }], 'hammer').length,
  0,
  'parts of speech must agree',
);

// ---------------------------------------------------------------- Wikipedia articles

const page = (t) => fx.wikipediaTitle[t].query.pages[0];
assert.ok(si.acceptWikipediaPage(page('Apple'), 'apple', 'A common, round fruit produced by the tree Malus domestica.', 'apple'));
assert.ok(!si.acceptWikipediaPage(page('Crane'), 'crane', 'Any bird of the family Gruidae.', 'crane'), 'disambiguation page');
assert.ok(!si.acceptWikipediaPage(page('House'), 'house', 'A structure built or serving as an abode of human beings.', 'house'), 'no shared word');
assert.ok(!si.acceptWikipediaPage(page('Serendipity'), 'serendipity', 'A combination of events which have come together by chance.', 'serendipity'));
assert.ok(si.acceptWikipediaPage(page('Cat'), 'cat', 'cat', '猫', { exactGloss: true }), '猫: the gloss is the article title');
assert.strictEqual(si.shortGlossTitle('cat; (dialect) a kind of …'), 'cat');
assert.strictEqual(si.shortGlossTitle('A common, round fruit produced by the tree Malus domestica'), '');
const conceptPage = (over) => ({
  title: 'Justice',
  description: 'Concept of moral fairness',
  pageimage: 'Justice_Statue_Iran.jpg',
  thumbnail: { source: 'https://upload.wikimedia.org/x.jpg', width: 330, height: 400 },
  ...over,
});
assert.ok(si.acceptConceptPage(conceptPage({})));
assert.ok(!si.acceptConceptPage(conceptPage({ pageprops: { disambiguation: '' } })), 'disambiguation page');
assert.ok(!si.acceptConceptPage(conceptPage({ description: '2001 film by Peter Chelsom' })), 'a film');
assert.ok(!si.acceptConceptPage(conceptPage({ pageimage: 'Seal_of_the_United_States_Supreme_Court.svg' })), 'a seal');
same(
  si.rankArticleImages(['File:Gene structure prokaryote 2 unannotated.svg', 'File:Lac Operon.svg', 'File:OOjs UI icon edit-ltr-progressive.svg', 'File:Tree of life.svg'], 'operon', []),
  ['Lac Operon.svg'],
  'operon: only a picture that names the word',
);

// ---------------------------------------------------------------- credits and file details

const boeInfo = fx.imageinfo.query.pages.find((p) => /Bank of England/.test(p.title)).imageinfo[0];
assert.strictEqual(si.creditFromInfo(boeInfo), 'Diliff · CC BY-SA 3.0 · Wikimedia Commons');
assert.strictEqual(si.shortArtist('<a href="//commons.wikimedia.org/wiki/User:Ellywa">User:Ellywa</a> (original photo)'), 'Ellywa');
assert.strictEqual(si.commonsFileTitle('File:An action is required - geograph.org.uk - 6143024.jpg'), 'An action is required');
const svg = si.imageFromInfo('Lac Operon.svg', 'Lac Operon', {
  url: 'https://upload.wikimedia.org/wikipedia/commons/2/22/Lac_Operon.svg',
  thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/22/Lac_Operon.svg/330px-Lac_Operon.svg.png',
  mime: 'image/svg+xml',
  width: 600,
});
assert.ok(svg.url.endsWith('/960px-Lac_Operon.svg.png'), svg.url);

// ---------------------------------------------------------------- major senses

{
  const bank = [
    { meaning: 'An institution where one can place and borrow money.', partOfSpeech: 'noun' },
    { meaning: 'A branch office of such an institution.', partOfSpeech: 'noun' },
    { meaning: 'To deposit in a bank.', partOfSpeech: 'verb' },
    { meaning: 'An edge of river, lake, or other watercourse.', partOfSpeech: 'noun' },
    { meaning: 'ISO 639-3 language code for Bankal.', partOfSpeech: 'symbol' },
  ];
  const m = si.majorSenses(bank, 'bank', 4);
  same(Array.from(m.order), [0, 3, 2], 'bank: both entries, then the verb');
  const windText = [
    '==English==',
    '===Etymology 1===',
    '====Noun====',
    '# Real or perceived movement of [[atmospheric]] [[air]].',
    '====Verb====',
    '# To blow air through a wind instrument.',
    '===Etymology 2===',
    '====Verb====',
    '# To turn [[coil]]s (of a cord) around something.',
    '====Noun====',
    '# The act of winding or turning; a turn; a bend.',
  ].join('\n');
  const wind = [
    { meaning: 'Real or perceived movement of atmospheric air.', partOfSpeech: 'noun' },
    { meaning: 'The act of winding or turning; a turn; a bend.', partOfSpeech: 'noun' },
    { meaning: 'To blow air through a wind instrument.', partOfSpeech: 'verb' },
    { meaning: 'To turn coils (of a cord) around something.', partOfSpeech: 'verb' },
  ];
  const ety = Array.from(si.sensesEtymology(windText, 'en', wind, 'wind'));
  same(ety, [1, 2, 1, 2], 'wind: each sense under its etymology');
  assert.ok(si.majorSenses(wind, 'wind', 4, ety).heads.has(1), 'wind: the coil word is an entry of its own');
}

// ---------------------------------------------------------------- Wikidata lexeme senses

const binding = (lemma, sense, cat, gloss, item, label, desc, img) => ({
  lemma: { value: lemma },
  sense: { value: `http://www.wikidata.org/entity/${sense}` },
  cat: { value: `http://www.wikidata.org/entity/${cat}` },
  gloss: gloss ? { value: gloss } : undefined,
  item: item ? { value: `http://www.wikidata.org/entity/${item}` } : undefined,
  itemLabel: label ? { value: label } : undefined,
  itemDesc: desc ? { value: desc } : undefined,
  img: img ? { value: `http://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(img)}` } : undefined,
});
const craneRows = [
  binding('crane', 'L22641-S1', 'Q1084', 'family of birds', 'Q25365', 'Gruidae', 'family of birds', 'Sarus cranecropped.jpg'),
  binding('crane', 'L22641-S2', 'Q1084', 'type of machine', 'Q178692', 'crane', 'machine used for lifting', 'Turmdrehkran-liebherr.jpg'),
  binding('crane', 'L22641-S3', 'Q1084', 'heraldic animal', 'Q1786481', 'crane', 'heraldic charge', null),
  binding('crane', 'L22643-S5', 'Q24905', 'stretch towards', null, null, null, null),
  binding('bank', 'L3354-S1', 'Q1084', 'financial institution', 'Q22687', 'bank', 'financial institution', 'Bank.jpg'),
];
const craneLex = si.parseLexemeRows(craneRows, 'crane');
same(craneLex.map((l) => [l.sense, l.pos, l.file]), [
  ['L22641-S1', 'noun', 'Sarus cranecropped.jpg'],
  ['L22641-S2', 'noun', 'Turmdrehkran-liebherr.jpg'],
]);
assert.strictEqual(si.glossHead('family of birds'), 'bird');
assert.strictEqual(si.glossHead('sloping edge of a watercourse'), 'edge');
assert.strictEqual(si.glossHead("one of the Earth's four temperate seasons, occurring between winter and summer"), 'season');
assert.strictEqual(
  si.glossHead('in an East Asian context, is a general name for printing stamps and impressions thereof which are used in lieu of signatures'),
  'impression',
);
assert.strictEqual(
  si.bestImage(
    ['http://x/Special:FilePath/Equisetum%20braunii%20(strobilus).jpg', 'http://x/Special:FilePath/Internal%20organs.svg', 'http://x/Special:FilePath/1930s%20bass%20banjo%20ad.jpg'],
    'organ collection of tissues',
  ),
  'http://x/Special:FilePath/Internal%20organs.svg',
  'an image named after the item wins',
);
const fit = (l, meaning, pos = 'noun', lemma = 'crane') => si.lexemeFit(l, { meaning, partOfSpeech: pos }, lemma);
assert.ok(fit(craneLex[0], 'Any bird of the family Gruidae, large birds with long legs.') > 0, 'crane: the bird');
assert.ok(fit(craneLex[1], 'A mechanical lifting machine or device.') > 0, 'crane: the machine');
assert.strictEqual(fit(craneLex[1], 'Any bird of the family Gruidae.'), 0, 'crane: the machine is no bird');
assert.strictEqual(fit(craneLex[0], 'To stretch one’s neck.', 'verb'), 0, 'parts of speech must agree');
const lex = (gloss, itemLabel = '', itemDescription = '') => ({ sense: 'L1-S1', pos: 'noun', gloss, item: 'Q1', itemLabel, itemDescription, file: 'x.jpg' });
assert.strictEqual(fit(lex('drafting instrument'), 'The range of notes of a musical instrument or voice.', 'noun', 'compass'), 0, 'one shared word elsewhere is not enough');
assert.ok(fit(lex('drafting instrument', 'compass', 'technical drawing instrument'), 'A pair of compasses (a device used to draw circular arcs).', 'noun', 'compass') > 0, 'device and instrument name the same head');
assert.strictEqual(
  fit(lex('any of a number of instruments which produce low pitched tones', 'bass instrument'), 'The section of a musical ensemble that produces the lowest-pitched tones.', 'noun', 'bass'),
  0,
  'bass: an instrument is not a section of the ensemble',
);
assert.strictEqual(fit(lex('water source'), 'The source from which an action or supply of something springs.', 'noun', 'spring'), 0, 'spring: a water source is not the source of an action');
assert.strictEqual(fit(lex('stream of fluid projected into the surrounding medium', 'jet'), 'An engine that propels a vehicle using a stream of fluid as propulsion.', 'noun', 'jet'), 0, 'jet: an engine is not a stream');
assert.ok(fit(lex('the wood of a tree of the genus Malus', 'apple wood'), 'Synonym of applewood (the wood of the apple tree).', 'noun', 'apple') > 0, 'applewood is wood');

// Titles from definition lines: the first clause, whole words only.
assert.strictEqual(si.titleFromGloss('Panthera tigris, a large predatory mammal of the cat family, native to Asia.'), 'Panthera tigris');
assert.strictEqual(si.titleFromGloss('(zoology) A large bird of the family Gruidae with long legs and neck, found on every continent but South America and Antarctica'), 'A large bird of the family Gruidae with long legs and neck…');
assert.ok(!/\s\S{1,2}…$/.test(si.titleFromGloss('An elastic device, usually a coil of metal wire, that regains its original shape after being compressed or extended')), 'no cut words');

// A lexeme item named with a sibling compound is another thing.
assert.ok(si.siblingCompound('keystone', 'capstone'));
assert.ok(!si.siblingCompound('Gruidae', 'crane') && !si.siblingCompound('crane', 'crane') && !si.siblingCompound('tower crane', 'crane') && !si.siblingCompound('seashell', 'shell'));

// Heads behind adjective lists, and articles from a disambiguation page.
same(si.glossHeads('A royal, imperial or princely headdress; a diadem.', 'crown'), ['headdress']);
same(si.glossHeads('Hard, protective outer layers created by an animal that lives in the sea'), ['layer']);
assert.ok(si.pageFitsGloss({ title: 'Crown', description: 'Form of headwear, symbolizing the power of a ruler' }, 'crown', 'A royal, imperial or princely headdress; a diadem.', 'crown'), 'headdress and headwear');
assert.ok(si.relatedTitle('Pitcher (container)', 'pitcher') && si.relatedTitle('Tobacco pipe', 'pipe') && si.relatedTitle('Seashell', 'shell'));
assert.ok(!si.relatedTitle('Pitcher', 'pitcher') && !si.relatedTitle('The Crown', 'crown') && !si.relatedTitle('Pitcher (surname)', 'pitcher') && !si.relatedTitle('Jules Pipe Smith', 'pipe'));
{
  const jug = { meaning: 'A wide-mouthed, deep vessel for holding liquids, with a spout or lip for pouring.', partOfSpeech: 'noun' };
  const player = { meaning: 'The player who delivers the ball to the batter.', partOfSpeech: 'noun' };
  const container = { title: 'Pitcher (container)', description: 'Container with a spout used for storing and pouring liquids', extract: 'A pitcher is a container with a handle and a spout.' };
  assert.ok(si.relatedPageFit(container, jug, 'pitcher') > 0, 'the container fits the jug');
  assert.strictEqual(si.relatedPageFit(container, player, 'pitcher'), 0, 'not the player');
  const cap = { title: 'Cap (crown)', description: 'Cap which fills the inner space of a modern crown', extract: 'The cap of a crown is the cap that fills the inner space of a modern crown.' };
  assert.strictEqual(si.relatedPageFit(cap, { meaning: 'A crown for covering a tooth.', partOfSpeech: 'noun' }, 'cap'), 0, 'a crown cap is not a dental crown');
  const white = { title: 'Whiteboard', description: 'Surface for nonpermanent markings', extract: 'A whiteboard is a glossy surface for nonpermanent markings.' };
  assert.strictEqual(si.relatedPageFit(white, { meaning: 'A flat surface with markings for playing a board game.', partOfSpeech: 'noun' }, 'board'), 0, 'a whiteboard is not a game board');
}

// ---------------------------------------------------------------- assigning pictures from a pool

function poolOf(over) {
  const img = (file) => ({ url: `u/${file}`, thumb: `t/330px-${file}`, title: file, pageUrl: `https://commons.wikimedia.org/wiki/File:${file.replace(/ /g, '_')}`, credit: 'Wikimedia Commons' });
  const pool = { lemma: 'crane', lang: 'en', wiktionary: [], lexemes: craneLex, article: null, glossArticles: [], etymology: [], pictures: [], complete: true, failed: false, ...over };
  pool.pictures = [
    ...pool.lexemes.map((l, k) => ({ file: l.file, source: 'lexeme', ref: k, image: img(l.file) })),
    ...(over && over.pictures ? over.pictures : []),
  ];
  return pool;
}
const craneSenses = [
  { meaning: 'Any bird of the family Gruidae, large birds with long legs and a long neck.', partOfSpeech: 'noun' },
  { meaning: 'Ardea herodias, the great blue heron.', partOfSpeech: 'noun' },
  { meaning: 'A mechanical lifting machine or device, often used for lifting heavy loads.', partOfSpeech: 'noun' },
  { meaning: 'To extend (one’s neck).', partOfSpeech: 'verb' },
];
const assigned = si.assignPictures(poolOf(), craneSenses);
same(assigned.map((x) => x && x.title), ['Sarus cranecropped.jpg', null, 'Turmdrehkran-liebherr.jpg', null], 'crane: the bird and the machine');
same(
  si.assignPictures(poolOf(), craneSenses, { hidden: new Set(['turmdrehkran-liebherr.jpg']) }).map((x) => x && x.title),
  ['Sarus cranecropped.jpg', null, null, null],
  'a hidden picture never shows',
);
{
  // A portrait of a named person never shows, not even on a sense about people.
  const pool = poolOf();
  pool.pictures[0].portrait = true;
  assert.strictEqual(si.assignPictures(pool, craneSenses)[0], null, 'no portrait for a bird');
  assert.strictEqual(si.assignPictures(pool, [{ meaning: 'One who operates a crane.', partOfSpeech: 'noun' }])[0], null, 'no named portrait for a person sense');
}
{
  // The article titled with the word goes to a noun sense its description fits, never a verb.
  const article = { title: 'Wind', description: 'Natural movement of air or other gases', extract: 'Wind is the natural movement of air.', pageimage: 'Wind.gif', thumbnail: { source: 's', width: 1, height: 1 } };
  const pool = poolOf({ lemma: 'wind', lexemes: [], article, pictures: [{ file: 'Wind.gif', source: 'article', ref: 0 }] });
  pool.pictures[0].image = { url: 'u', thumb: 't', title: 'Wind', pageUrl: 'https://commons.wikimedia.org/wiki/File:Wind.gif', credit: 'c' };
  same(
    si
      .assignPictures(pool, [
        { meaning: 'To blow air through a wind instrument.', partOfSpeech: 'verb' },
        { meaning: 'A natural current of air outdoors.', partOfSpeech: 'noun' },
      ])
      .map((x) => x && x.title),
    [null, 'Wind'],
  );
}
{
  // A curated picture of a minor sense waits until the first sense you can see has its own, or
  // until every source has answered without one.
  const bellSenses = [
    { meaning: 'A hollow metallic percussion instrument that rings when struck.', partOfSpeech: 'noun' },
    { meaning: 'The sound of a bell being struck.', partOfSpeech: 'noun' },
    { meaning: 'A bell-shaped flower of the genus Campanula.', partOfSpeech: 'noun' },
  ];
  const flower = { file: 'Campanula.jpg', caption: 'A bell flower', senseText: 'A bell-shaped flower of the genus Campanula.', pos: 'noun', etymology: 0 };
  const img = (file) => ({ url: `u/${file}`, thumb: `t/${file}`, title: file, pageUrl: `p/${file}`, credit: 'c' });
  const only = poolOf({ lemma: 'bell', lexemes: [], wiktionary: [flower], complete: false, pictures: [{ file: flower.file, source: 'wiktionary', ref: 0, image: img(flower.file) }] });
  same(si.assignPictures(only, bellSenses), [null, null, null], 'bell: no flower while the instrument may still get one');
  only.complete = true;
  same(si.assignPictures(only, bellSenses).map((x) => x && x.title), [null, null, 'Campanula.jpg'], 'bell: the flower once no source has the instrument');
  const instrument = { file: 'Church bell.jpg', caption: 'A church bell', senseText: 'A hollow metallic percussion instrument that rings when struck.', pos: 'noun', etymology: 0 };
  const both = poolOf({
    lemma: 'bell',
    lexemes: [],
    wiktionary: [flower, instrument],
    pictures: [
      { file: flower.file, source: 'wiktionary', ref: 0, image: img(flower.file) },
      { file: instrument.file, source: 'wiktionary', ref: 1, image: img(instrument.file) },
    ],
  });
  same(si.assignPictures(both, bellSenses).map((x) => x && x.title), ['Church bell.jpg', null, 'Campanula.jpg'], 'bell: the instrument, then the flower');
  // A curated picture stays on an abstract sense ("hope" has an allegory), but only on that sense.
  const hope = { file: 'Hope allegory.jpg', caption: 'Hope', senseText: 'The belief that something wished for can happen.', pos: 'noun', etymology: 0 };
  const hopePool = poolOf({ lemma: 'hope', lexemes: [], wiktionary: [hope], pictures: [{ file: hope.file, source: 'wiktionary', ref: 0, image: img(hope.file) }] });
  same(
    si.assignPictures(hopePool, [
      { meaning: 'The belief that something wished for can happen.', partOfSpeech: 'noun' },
      { meaning: 'To want something to happen.', partOfSpeech: 'verb' },
    ]).map((x) => x && x.title),
    ['Hope allegory.jpg', null],
  );

  // {{multiple image}} / {{multiple images}} templates are extracted with captions & sense links.
  const multiWiki = `==English==
===Noun===
{{multiple image
 | align = right
 | image1 = Tincture_of_iodine.jpg
 | caption1 = A bottle of tincture of iodine (1)
 | image2 = Heraldic_tinctures.svg
 | caption2 = Heraldic tinctures {{senseno|en|heraldry}}
}}
# An alcoholic extract of a drug.
# {{senseid|en|heraldry}} One of the colours or metals in heraldry.
`;
  const multiImgs = si.extractWiktionaryImages(multiWiki, 'en');
  same(
    multiImgs.map((x) => [x.file, x.pos, x.senseText]),
    [
      ['Tincture of iodine.jpg', 'noun', 'An alcoholic extract of a drug.'],
      ['Heraldic tinctures.svg', 'noun', 'One of the colours or metals in heraldry.'],
    ],
    '{{multiple image}} parses imageN/captionN and resolves numbered & senseno links',
  );
}

// ---------------------------------------------------------------- the whole flow, stubbed network

const craneSparql = { results: { bindings: craneRows } };
function stubHttp(log, opts = {}) {
  const asked = new Map();
  return {
    requestJson: async (url, o) => {
      log.push({ url, headers: (o && o.headers) || {}, at: Date.now() });
      const n = (asked.get(url) || 0) + 1;
      asked.set(url, n);
      // A hung request answers nothing and fails when its timeout runs out, as the app's clients do.
      if (opts.hang && opts.hang(url, n)) {
        await new Promise((r) => setTimeout(r, (o && o.timeoutMs) || 8000));
        throw new Error('Request failed: timed out');
      }
      if (opts.delay) await new Promise((r) => setTimeout(r, opts.delay));
      if (opts.fail && opts.fail(url)) throw new Error('HTTP 503');
      const u = new URL(url);
      const q = u.searchParams;
      if (u.hostname === 'query.wikidata.org') {
        // The lexeme query, or the item-image query for Wiktionary's sense lines and articles.
        if (q.get('query').includes('wikibase:lemma')) return JSON.parse(JSON.stringify(craneSparql));
        return { results: { bindings: [] } };
      }
      if (u.hostname === 'en.wiktionary.org') {
        const pages = q.get('titles').split('|').map((t) => (fx.wiktionary[t] ? fx.wiktionary[t].query.pages[0] : { title: t, missing: true }));
        return { query: { pages } };
      }
      if (u.hostname === 'en.wikipedia.org' && q.get('generator') === 'search') {
        // The search for a word no curated source had a picture for: an article on the word, then one about a band.
        if (opts.search === 'none' || opts.search === 'openverse') return { batchcomplete: true };
        const word = q.get('gsrsearch');
        const name = word.charAt(0).toUpperCase() + word.slice(1);
        const page = (title, description, image, index) => ({ title, index, description, pageimage: image, thumbnail: { source: `https://upload.wikimedia.org/x/330px-${image}`, width: 330, height: 220 } });
        if (opts.search === 'gloss') {
          if (/strabismus|cross-eyed/i.test(word)) return { query: { pages: [page('Strabismus', 'Eyes not aligning when looking at something', 'Strabismus_eye.jpg', 1)] } };
          return { batchcomplete: true };
        }
        if (opts.search === 'commons' || opts.search === 'commons-category') return { query: { pages: [page(`${name} (band)`, 'American rock band', `${name} live.jpg`, 1)] } };
        return { query: { pages: [page(`${name} (band)`, 'American rock band', `${name} live.jpg`, 2), page(name, 'Small mechanical device', `${name} on a desk.jpg`, 1)] } };
      }
      if (u.hostname === 'en.wikipedia.org') {
        const t = q.get('titles');
        const name = t.charAt(0).toUpperCase() + t.slice(1);
        return fx.wikipediaTitle[name] ? JSON.parse(JSON.stringify({ query: { ...fx.wikipediaTitle[name].query, normalized: [{ from: t, to: name }] } })) : { query: { pages: [{ title: t, missing: true }] } };
      }
      if (u.hostname === 'commons.wikimedia.org' && q.get('generator') === 'search') {
        // The search for a word no curated source had a picture for: a sound, then two pictures.
        if (opts.search === 'none' || opts.search === 'openverse' || opts.search === 'gloss') return { batchcomplete: true };
        const word = q.get('gsrsearch').replace(/\s+filetype:\S+/gi, '').trim();
        const file = (title, mime, i, categories = '') => ({
          title,
          index: i + 1,
          imageinfo: [{ url: `https://upload.wikimedia.org/x/${title}`, thumburl: `https://upload.wikimedia.org/x/330px-${title}`, thumbwidth: 330, thumbheight: 220, width: 900, mime, descriptionurl: `https://commons.wikimedia.org/wiki/${title.replace(/ /g, '_')}`, extmetadata: categories ? { Categories: { value: categories } } : {} }],
        });
        if (opts.search === 'commons-category') {
          return { query: { pages: [file(`File:${word} closeup.jpg`, 'image/jpeg', 0, 'Photographs taken in New York City|Books in London')] } };
        }
        return { query: { pages: [file(`File:En-us-${word}.ogg`, 'audio/ogg', 0), file('File:Street scene.jpg', 'image/jpeg', 1), file(`File:${word} in a garden.jpg`, 'image/jpeg', 2)] } };
      }
      if (u.hostname === 'api.openverse.org') {
        if (opts.openverse429) throw new Error('HTTP 429');
        if (opts.search === 'openverse') {
          return {
            results: [
              { id: 'svg1', title: 'Vector graphic', url: 'https://example.org/icon.svg', thumbnail: 'https://api.openverse.org/v1/images/svg1/thumb/', foreign_landing_url: 'https://example.org/svg1', creator: 'Bot', license: 'cc0', width: 500, height: 500, filetype: 'svg' },
              { id: 'img1', title: 'Ephemeral blossom', url: 'https://live.staticflickr.com/1/blossom.jpg', thumbnail: 'https://api.openverse.org/v1/images/img1/thumb/', foreign_landing_url: 'https://flickr.com/photos/alice/1', creator: 'Alice', license: 'by-sa', width: 800, height: 600, filetype: 'jpg' },
            ],
          };
        }
        return { results: [] };
      }
      if (u.hostname === 'commons.wikimedia.org') {
        const pages = q.get('titles').split('|').map((t) => {
          const f = t.replace(/^File:/, '').replace(/ /g, '_');
          return {
            title: t,
            imageinfo: [{ url: `https://upload.wikimedia.org/x/${f}`, thumburl: `https://upload.wikimedia.org/x/330px-${f}`, thumbwidth: 330, thumbheight: 220, width: 900, mime: 'image/jpeg', descriptionurl: `https://commons.wikimedia.org/wiki/${t.replace(/ /g, '_')}`, extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' } } }],
          };
        });
        return { query: { pages } };
      }
      throw new Error('unexpected ' + url);
    },
  };
}
function memoryStore() {
  const m = new Map();
  return { m, get: (k) => m.get(k) || null, set: (k, value, savedAt) => void m.set(k, JSON.parse(JSON.stringify({ value, savedAt }))) };
}

(async () => {
  // The bird and the machine, from four requests: Wiktionary, the lexeme query and the title
  // query start together, then one file-details request (or two, when the sources answer apart).
  const log = [];
  const store = memoryStore();
  const mod = load({ isCoreConfigured: () => true, getHttp: () => stubHttp(log), getLookupCache: () => store });
  const updates = [];
  const imgs = await mod.fetchSenseImages('crane', craneSenses, { lang: 'en', onUpdate: (l) => updates.push(l.filter(Boolean).length) });
  same(imgs.map((x) => x && x.title), ['Gruidae', null, 'crane', null], 'crane: lexeme pictures with their item labels');
  assert.ok(/CC BY-SA 4.0/.test(imgs[0].credit) && /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(imgs[0].pageUrl));
  assert.ok(log.length <= 7, `${log.length} requests`);
  assert.ok(log.every((r) => /^Phevere\/\d.*github\.com\/thd2020\/phevere/.test(r.headers['User-Agent'])), 'User-Agent names the app');
  assert.ok(updates.length >= 1, 'first pictures arrive before the end');

  // The card for the same word reuses the pool: no request at all.
  const before = log.length;
  const card = await mod.fetchWordImage('crane', { lang: 'en', gloss: 'A mechanical lifting machine or device.' });
  assert.strictEqual(card && card.title, 'crane', 'card: the machine');
  // A sense list that changes (a later source) is matched again without asking the network.
  await mod.fetchSenseImages('crane', [...craneSenses, { meaning: 'A siphon.', partOfSpeech: 'noun' }], { lang: 'en' });
  assert.strictEqual(log.length, before, 'one pool per word');

  // A new session reads the saved pool.
  const again = load({ isCoreConfigured: () => true, getHttp: () => ({ requestJson: async () => { throw new Error('should not fetch'); } }), getLookupCache: () => store });
  assert.strictEqual((await again.fetchSenseImages('crane', craneSenses, { lang: 'en' }))[2].title, 'crane', 'persistent pool');

  // Hiding a picture: gone on that sense, also in a new session, and back after Undo.
  await again.hideSenseImage('crane', imgs[2], { lang: 'en', sense: craneSenses[2].meaning });
  assert.strictEqual((await again.fetchSenseImages('crane', craneSenses, { lang: 'en' }))[2], null, 'hidden');
  const third = load({ isCoreConfigured: () => true, getHttp: () => ({ requestJson: async () => { throw new Error('should not fetch'); } }), getLookupCache: () => store });
  assert.strictEqual((await third.fetchSenseImages('crane', craneSenses, { lang: 'en' }))[2], null, 'still hidden after a restart');
  // A card saved with that sense shows the word's other picture instead, never the hidden one.
  const hiddenCard = await third.fetchWordImage('crane', { lang: 'en', gloss: 'A mechanical lifting machine or device, often used for lifting heavy loads.' });
  assert.ok(hiddenCard && hiddenCard.pageUrl !== imgs[2].pageUrl, 'hidden on a card saved with that sense');
  // The same file on another sense (a gloss that only this picture fits) still shows.
  const other = [{ meaning: 'A machine for lifting loads, with a mechanical arm.', partOfSpeech: 'noun' }];
  assert.ok((await third.fetchSenseImages('crane', other, { lang: 'en' }))[0], 'shown on another sense');
  const both = await third.fetchSenseImages('crane', [...craneSenses, ...other], { lang: 'en' });
  assert.ok(!both.some((x) => x && x.pageUrl === imgs[2].pageUrl), 'does not move to another sense of the same list');
  await third.unhideSenseImage('crane', imgs[2], { lang: 'en', sense: craneSenses[2].meaning });
  assert.ok((await third.fetchSenseImages('crane', craneSenses, { lang: 'en' }))[2], 'back after Undo');
  const fourth = load({ isCoreConfigured: () => true, getHttp: () => ({ requestJson: async () => { throw new Error('should not fetch'); } }), getLookupCache: () => store });
  assert.ok((await fourth.fetchSenseImages('crane', craneSenses, { lang: 'en' }))[2], 'Undo is saved');

  // Both definitions AND flashcards guarantee >=1 image when any picture exists in the pool:
  // a verb-only lookup falls back to the word's best curated image on sense 0 without extra network calls,
  // while polysemous noun entries still keep high precision (only concrete senses pictured).
  {
    const verb = [{ meaning: 'To stretch out the neck to see better.', partOfSpeech: 'verb' }];
    const n = log.length;
    const defFallback = await mod.fetchSenseImages('crane', verb, { lang: 'en' });
    assert.strictEqual(defFallback[0] && defFallback[0].title, 'Common crane (1)', 'lookup: verb-only entry falls back to word image');
    const card = await mod.fetchWordImage('crane', { lang: 'en', gloss: verb[0].meaning, pos: 'verb' });
    assert.strictEqual(card && card.title, 'Common crane (1)', 'card: the best picture of the word');
    assert.strictEqual(log.length, n, 'from the pool, no request');
    // Multi-sense flashcard: sense 0 is a verb, sense 1 is a concrete noun — matches the concrete noun sense.
    const multiCard = await mod.fetchWordImage('crane', {
      lang: 'en',
      gloss: verb[0].meaning,
      pos: 'verb',
      senses: [verb[0].meaning, 'A mechanical lifting machine or device, often used for lifting heavy loads.'],
    });
    assert.strictEqual(multiCard && multiCard.title, 'crane', 'multi-sense card matches concrete noun sense');
  }

  // A word no curated source has a picture for runs Tier 2 search for BOTH definitions and flashcards,
  // and caches the search result with the pool.
  {
    const log9 = [];
    const s9 = memoryStore();
    const m9 = load({ isCoreConfigured: () => true, getHttp: () => stubHttp(log9), getLookupCache: () => s9 });
    const defImg = await m9.fetchSenseImages('gizmo', [{ meaning: 'A small gadget.', partOfSpeech: 'noun' }], { lang: 'en' });
    assert.strictEqual(defImg[0] && defImg[0].title, 'Gizmo', 'lookup: falls back to Tier 2 article image');
    const searches = () => log9.filter((r) => r.url.includes('generator=search')).length;
    assert.strictEqual(searches(), 2, 'one search on each Wikimedia site');
    const card = await m9.fetchWordImage('gizmo', { lang: 'en', gloss: 'A small gadget.' });
    assert.strictEqual(card && card.title, 'Gizmo', 'card reuses the cached search picture');
    assert.strictEqual(searches(), 2, 'not searched again');
    const later = load({ isCoreConfigured: () => true, getHttp: () => ({ requestJson: async () => { throw new Error('should not fetch'); } }), getLookupCache: () => s9 });
    assert.ok(await later.fetchWordImage('gizmo', { lang: 'en' }), 'the search is saved with the pool');
    // Only an article about something else: a Commons bitmap file named with the word.
    const m11 = load({ isCoreConfigured: () => true, getHttp: () => stubHttp([], { search: 'commons' }), getLookupCache: () => null });
    const file = await m11.fetchWordImage('gizmo', { lang: 'en', gloss: 'A small gadget.' });
    assert.strictEqual(file && file.title, 'gizmo in a garden', 'card: the Commons file named with the word');
    // Nothing anywhere: returns null gracefully.
    const m10 = load({ isCoreConfigured: () => true, getHttp: () => stubHttp([], { search: 'none' }), getLookupCache: () => null });
    assert.strictEqual(await m10.fetchWordImage('gizmo', { lang: 'en', gloss: 'A small gadget.' }), null, 'no picture anywhere');

    // cardPicture must NOT use loose=true to attach unrelated portraits or maps to abstract words.
    const portraitHttp = {
      async requestJson(url) {
        const u = new URL(url);
        if (u.hostname === 'commons.wikimedia.org' && u.searchParams.get('prop') === 'imageinfo') {
          return {
            query: {
              pages: [{
                title: 'File:Portrait_of_John_Doe.jpg',
                imageinfo: [{
                  url: 'https://upload.wikimedia.org/x/Portrait_of_John_Doe.jpg',
                  thumburl: 'https://upload.wikimedia.org/x/330px-Portrait_of_John_Doe.jpg',
                  thumbwidth: 330,
                  thumbheight: 400,
                  width: 900,
                  mime: 'image/jpeg',
                  descriptionurl: 'https://commons.wikimedia.org/wiki/File:Portrait_of_John_Doe.jpg',
                  extmetadata: { Categories: { value: 'Portraits of men|John Doe in 2020' }, LicenseShortName: { value: 'CC BY-SA 4.0' } },
                }],
              }],
            },
          };
        }
        if (u.hostname === 'en.wiktionary.org') {
          return { query: { pages: [{ title: 'serendipity', revisions: [{ slots: { main: { content: '==English==\n===Noun===\n[[File:Portrait_of_John_Doe.jpg|thumb|John Doe]]\n# An unsought, unintended, and unexpected discovery.' } } }] }] } };
        }
        if (u.hostname === 'query.wikidata.org') return { results: { bindings: [] } };
        if (u.hostname === 'api.openverse.org') return { results: [] };
        return { batchcomplete: true, query: { pages: [{ title: 'serendipity', missing: true }] } };
      },
    };
    const mPortrait = load({ isCoreConfigured: () => true, getHttp: () => portraitHttp, getLookupCache: () => null });
    assert.strictEqual(
      await mPortrait.fetchWordImage('serendipity', { lang: 'en', gloss: 'An unsought discovery.' }),
      null,
      'cardPicture never attaches a named portrait via loose fallback',
    );
  }

  // Bug 6A: a single timed-out/failed source (e.g. Wikidata SPARQL) must NOT block searchPictures.
  {
    const m6a = load({
      isCoreConfigured: () => true,
      getHttp: () => stubHttp([], { fail: (u) => u.includes('wikidata.org') }),
      getLookupCache: () => null,
    });
    const card = await m6a.fetchWordImage('gizmo', { lang: 'en', gloss: 'A small gadget.' });
    assert.strictEqual(card && card.title, 'Gizmo', 'Bug 6A: searchPictures still runs when Wikidata failed');
    const def = await m6a.fetchSenseImages('gizmo', [{ meaning: 'A small gadget.', partOfSpeech: 'noun' }], { lang: 'en' });
    assert.strictEqual(def[0] && def[0].title, 'Gizmo', 'Bug 6A: definition fallback still runs when Wikidata failed');
  }

  // Bug 6B: one failing search host (Commons down) does not drop Wikipedia hits, and city/book Commons categories do not reject valid photos.
  {
    const m6b1 = load({
      isCoreConfigured: () => true,
      getHttp: () => stubHttp([], { fail: (u) => u.includes('commons.wikimedia.org') && u.includes('generator=search') }),
      getLookupCache: () => null,
    });
    const hit = await m6b1.fetchWordImage('gizmo', { lang: 'en', gloss: 'A small gadget.' });
    assert.strictEqual(hit && hit.title, 'Gizmo', 'Bug 6B: Wikipedia search hit survives Commons search failure');

    const m6b2 = load({
      isCoreConfigured: () => true,
      getHttp: () => stubHttp([], { search: 'commons-category' }),
      getLookupCache: () => null,
    });
    const catHit = await m6b2.fetchWordImage('gizmo', { lang: 'en', gloss: 'A small gadget.' });
    assert.strictEqual(catHit && catHit.title, 'gizmo closeup', 'Bug 6B: Commons location/meta categories do not reject valid photos');
  }

  // Bug 6B (Tier 2b gloss-keyword search) + Bug 6E (empty-gloss cache poisoning):
  // First fetch with empty gloss finds nothing; later fetch with gloss keywords re-runs search and finds the image.
  {
    const m6e = load({
      isCoreConfigured: () => true,
      getHttp: () => stubHttp([], { search: 'gloss' }),
      getLookupCache: () => memoryStore(),
    });
    assert.strictEqual(await m6e.fetchWordImage('squint', { lang: 'en', gloss: '' }), null, 'empty gloss finds nothing');
    const afterGloss = await m6e.fetchWordImage('squint', { lang: 'en', gloss: 'Strabismus; cross-eyedness.' });
    assert.strictEqual(afterGloss && afterGloss.title, 'Strabismus', 'Bug 6E: arriving glosses re-run search and recover from empty cache');
  }

  // Tier 3: Openverse fallback when Tiers 1 & 2 return zero images (filtering SVGs, formatting credit), and 429 backoff.
  {
    const ovLog = [];
    const mOv = load({
      isCoreConfigured: () => true,
      getHttp: () => stubHttp(ovLog, { search: 'openverse' }),
      getLookupCache: () => null,
    });
    const img = await mOv.fetchWordImage('ephemeral', { lang: 'en', gloss: 'Lasting for a short time.' });
    assert.ok(img && img.title === 'Ephemeral blossom', 'Tier 3: Openverse fallback returns non-SVG image');
    assert.strictEqual(img.credit, 'Alice · CC BY-SA · Openverse', 'Tier 3: Openverse credit formatted');
    assert.strictEqual(img.thumb, 'https://api.openverse.org/v1/images/img1/thumb/');

    const log429 = [];
    const m429 = load({
      isCoreConfigured: () => true,
      getHttp: () => stubHttp(log429, { search: 'none', openverse429: true }),
      getLookupCache: () => null,
    });
    await m429.fetchWordImage('ephemeral', { lang: 'en', gloss: 'Short-lived.' });
    const afterFirst = log429.filter((r) => r.url.includes('api.openverse.org')).length;
    assert.strictEqual(afterFirst, 1, 'Openverse called once before 429');
    await m429.fetchWordImage('alacrity', { lang: 'en', gloss: 'Eagerness.' });
    const afterSecond = log429.filter((r) => r.url.includes('api.openverse.org')).length;
    assert.strictEqual(afterSecond, 1, 'Openverse 429 backoff prevents spamming subsequent words');
  }

  // Offline: no picture, nothing saved.
  {
    const s2 = memoryStore();
    const m2 = load({ isCoreConfigured: () => true, getHttp: () => ({ requestJson: async () => { throw new Error('offline'); } }), getLookupCache: () => s2 });
    same(await m2.fetchSenseImages('crane', craneSenses, { lang: 'en' }), [null, null, null, null]);
    assert.strictEqual([...s2.m.keys()].filter((k) => k.includes(':pool:')).length, 0, 'offline: nothing saved');
  }

  // A failed source still shows the pictures the others found, but the pool is not saved, so
  // the next lookup asks again.
  {
    const s3 = memoryStore();
    const m3 = load({ isCoreConfigured: () => true, getHttp: () => stubHttp([], { fail: (u) => u.includes('wiktionary') }), getLookupCache: () => s3 });
    const got = await m3.fetchSenseImages('crane', craneSenses, { lang: 'en' });
    assert.ok(got[0] && got[2], 'lexeme pictures despite Wiktionary failing');
    assert.strictEqual([...s3.m.keys()].filter((k) => k.includes(':pool:')).length, 0, 'a partial pool is not saved');
  }

  // A lexeme batch that times out is asked again for the one lemma.
  {
    const log5 = [];
    let failedOnce = false;
    const m5 = load({
      isCoreConfigured: () => true,
      getHttp: () => stubHttp(log5, { fail: (u) => decodeURIComponent(u).includes('wikibase:lemma') && !failedOnce && (failedOnce = true) }),
      getLookupCache: () => null,
    });
    const got = await m5.fetchSenseImages('crane', craneSenses, { lang: 'en' });
    assert.ok(got[0], 'lexeme picture after the retry');
    assert.strictEqual(log5.filter((r) => decodeURIComponent(r.url).includes('wikibase:lemma')).length, 2, 'asked twice');
  }

  // Cards on screen share requests: two words, one lexeme query, one Wiktionary request.
  {
    const log2 = [];
    const m4 = load({ isCoreConfigured: () => true, getHttp: () => stubHttp(log2), getLookupCache: () => null });
    await Promise.all([m4.fetchWordImage('crane', { lang: 'en', gloss: 'A mechanical lifting machine.' }), m4.fetchWordImage('bank', { lang: 'en', gloss: 'A financial institution.' })]);
    assert.strictEqual(log2.filter((r) => decodeURIComponent(r.url).includes('wikibase:lemma')).length, 1, 'one lexeme query');
    assert.strictEqual(log2.filter((r) => r.url.includes('wiktionary')).length, 1, 'one Wiktionary request');
    assert.ok(decodeURIComponent(log2.find((r) => r.url.includes('wikidata')).url).includes('"crane"@en "bank"@en'));
  }

  // At most three requests in flight to one host, however many cards ask at once.
  {
    const live = new Map();
    let peak = 0;
    const m5 = load({
      isCoreConfigured: () => true,
      getHttp: () => ({
        requestJson: async (url) => {
          const host = new URL(url).hostname;
          live.set(host, (live.get(host) || 0) + 1);
          peak = Math.max(peak, live.get(host));
          await new Promise((r) => setTimeout(r, 5));
          live.set(host, live.get(host) - 1);
          return stubHttp([]).requestJson(url);
        },
      }),
      getLookupCache: () => null,
    });
    const words = ['crane', 'bank', 'car', 'tree', 'hammer', 'chair', 'apple', 'house', 'cat', 'serendipity'];
    await Promise.all(words.map((w, i) => new Promise((r) => setTimeout(r, i * 20)).then(() => m5.fetchWordImage(w, { lang: 'en' }))));
    assert.ok(peak <= 3, `peak per host ${peak}`);
  }

  // A 429 is retried once after a pause.
  {
    let tries = 0;
    const m6 = load({
      isCoreConfigured: () => true,
      getHttp: () => ({
        requestJson: async (url) => {
          if (decodeURIComponent(url).includes('wikibase:lemma') && tries++ === 0) throw new Error('HTTP 429: Too Many Requests');
          return stubHttp([]).requestJson(url);
        },
      }),
      getLookupCache: () => null,
    });
    assert.ok((await m6.fetchSenseImages('crane', craneSenses, { lang: 'en' }))[0], 'retried');
    assert.strictEqual(tries, 2, 'one retry');
  }

  // The dictionary's own Wiktionary page is reused.
  {
    const log3 = [];
    const m7 = load({ isCoreConfigured: () => true, getHttp: () => stubHttp(log3), getLookupCache: () => null });
    let asked = 0;
    m7.registerWiktionaryWikitextSource(async (w) => {
      asked += 1;
      return wikitext(w);
    });
    await m7.fetchSenseImages('bank', bankSenses, { lang: 'en' });
    assert.strictEqual(asked, 1, 'the dictionary page');
    assert.ok(!log3.some((r) => r.url.includes('wiktionary')), 'no second download');
  }

  // A slow network: every request takes 1.2 s and the first lexeme query never answers. Its backup
  // request answers it a round trip later, so the pictures do not wait out the 8 s timeout and
  // the retry after it, and no host has more than three requests open.
  {
    const live = new Map();
    let peak = 0;
    const inner = stubHttp([], { delay: 1200, hang: (url, n) => n === 1 && decodeURIComponent(url).includes('wikibase:lemma') });
    const m8 = load({
      isCoreConfigured: () => true,
      getHttp: () => ({
        requestJson: async (url, o) => {
          const host = new URL(url).hostname;
          live.set(host, (live.get(host) || 0) + 1);
          peak = Math.max(peak, live.get(host));
          try {
            return await inner.requestJson(url, o);
          } finally {
            live.set(host, live.get(host) - 1);
          }
        },
      }),
      getLookupCache: () => null,
    });
    const t = Date.now();
    const pics = await m8.fetchSenseImages('crane', craneSenses, { lang: 'en' });
    const took = Date.now() - t;
    assert.ok(pics[0], 'the bird, from the lexeme query that hung once');
    assert.ok(took < 7000, `pictures in ${took} ms, not after the 8 s timeout`);
    assert.ok(peak <= 3, `peak per host ${peak} with backup requests`);
  }

  console.log('sense-images ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
