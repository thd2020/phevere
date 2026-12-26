/* Run: node scripts/test-notebook-views.js */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const coreDir = path.join(__dirname, '..', 'packages', 'core', 'src');
const cache = new Map();

/** Load a core TS module and the core modules it imports, transpiled to CommonJS. */
function load(name) {
  const base = path.join(coreDir, name.replace(/^\.\//, ''));
  // Core is TypeScript, except a few small JavaScript shims such as notebook-map-load.js.
  const file = fs.existsSync(base + '.ts') ? base + '.ts' : fs.existsSync(base + '.js') ? base + '.js' : path.join(base, 'index.ts');
  if (cache.has(file)) return cache.get(file).exports;
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  cache.set(file, mod);
  new Function('module', 'exports', 'require', js)(mod, mod.exports, (dep) => (dep.startsWith('.') ? load(path.relative(coreDir, path.resolve(path.dirname(file), dep))) : require(dep)));
  return mod.exports;
}

const { analyzeMorphemes, morphBreakdown } = load('morphology');
const views = load('notebook-views');
const { filterRecentLookups, recentListHtml, vocabEntryHtml } = load('vocab-view');

const split = (w) => morphBreakdown(w).join('·');
const labels = (w) => analyzeMorphemes(w).map((m) => `${m.kind}:${m.label}`);

// Word parts.
assert.equal(split('inspector'), 'in·spect·or');
assert.equal(split('prediction'), 'pre·dict·ion');
assert.equal(split('destruction'), 'de·struct·ion');
assert.equal(split('international'), 'inter·nat·ion·al');
assert.equal(split('spectator'), 'spect·ator');
assert.deepEqual(labels('telephone'), ['prefix:tele-', 'root:phon']);
assert.deepEqual(labels('unhappy'), ['prefix:un-']);
// No false parts on words without them.
for (const w of ['serendipity', 'germane', 'rest', 'disk', 'never', 'open', 'apple', 'bank']) {
  assert.ok(!labels(w).some((l) => l.startsWith('prefix') || l.startsWith('root')), `${w}: ${labels(w)}`);
}
// Han words split into characters.
assert.deepEqual(analyzeMorphemes('要対応').map((m) => m.label), ['要', '対', '応']);
assert.deepEqual(analyzeMorphemes('猫'), []);

const now = Date.UTC(2026, 10, 2, 12);
const DAY = 86_400_000;
const entries = [
  ['inspect', 0], ['inspector', 1], ['spectator', 2], ['nation', 3], ['national', 4], ['nationality', 5],
  ['対応', 6], ['対策', 7], ['apple', 8],
].map(([lemma, i]) => ({ id: `id${i}`, lemma, definition: `${lemma} sense`, createdAt: now - i * DAY, updatedAt: now - i * DAY }));

const a = views.analyzeNotebook(entries);
const fam = (key) => a.families.find((f) => f.key === key);
assert.deepEqual(fam('root:spect').ids.sort(), ['id0', 'id1', 'id2']);
assert.deepEqual(fam('char:対').ids.sort(), ['id6', 'id7']);
assert.equal(a.parent.get('id1'), 'id0', 'inspector grows from inspect');
assert.equal(a.parent.get('id4'), 'id3', 'national grows from nation');
assert.equal(a.parent.get('id5'), 'id4', 'nationality grows from national');
assert.ok(!a.parent.has('id8'));

assert.deepEqual(views.familyGroupings(a), ['root', 'prefix', 'suffix', 'origin', 'tree', 'char']);
const fhtml = views.familiesHtml(a, 'root');
assert.match(fhtml, /in<b>spect<\/b>or/);
assert.match(views.familiesHtml(a, 'tree'), /nationality/);
// Families are in A to Z order in one grid, with no letter index or headings; tiles are sized by family size.
assert.doesNotMatch(fhtml, /nbv-letter__head|nbv-abc/);
assert.match(fhtml, /class="nbv-fam nbv-fam--root nbv-fam--s"/);
const order = [...views.familiesHtml(a, 'root').matchAll(/<span class="nbv-fam__label">([^<]*)<\/span>/g)].map((m) => m[1]);
assert.deepEqual(order, [...order].sort((x, y) => x.localeCompare(y)), 'families in alphabetical order');
// A family that knows its other spellings shows them after the main one; without them, none.
const withForms = { ...a, families: a.families.map((f) => (f.key === 'root:spect' ? { ...f, forms: ['spect', 'spic', 'spec'] } : f)) };
assert.match(views.familiesHtml(withForms, 'root'), /<span class="nbv-fam__forms"><span>spic<\/span><span>spec<\/span><\/span>/);
// The analysis gives the spellings as one string; a family it has none for shows none.
assert.match(fhtml, /<span class="nbv-fam__label">spect<\/span>\s*<span class="nbv-fam__forms"><span>spec<\/span><span>spic<\/span><\/span>/);
assert.match(fhtml, /<span class="nbv-fam__label">nat<\/span>\s*<span class="nbv-fam__gloss">/);
assert.match(views.familiesHtml(a, 'tree'), /data-tree-open aria-label="Open the nation tree"/);

// Map: deterministic layout, every edge points at real nodes.
const m1 = views.layoutNotebookMap(a, { kinds: ['root', 'char'] });
const m2 = views.layoutNotebookMap(a, { kinds: ['root', 'char'] });
assert.deepEqual(m1.nodes.map((n) => [n.x, n.y]), m2.nodes.map((n) => [n.x, n.y]));
assert.ok(m1.edges.every((e) => m1.nodes[e.a] && m1.nodes[e.b]));
assert.ok(m1.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
// The 3D layout is deterministic too, centred on the origin, with z in use.
const m3a = views.layoutNotebookMap(a, { kinds: ['root', 'char'], dimensions: 3 });
const m3b = views.layoutNotebookMap(a, { kinds: ['root', 'char'], dimensions: 3 });
assert.deepEqual(m3a.nodes.map((n) => [n.x, n.y, n.z]), m3b.nodes.map((n) => [n.x, n.y, n.z]));
assert.ok(m3a.nodes.some((n) => n.z !== 0), 'uses depth');
assert.ok(m3a.radius > 0 && m3a.nodes.every((n) => Math.hypot(n.x, n.y, n.z) <= m3a.radius + 1));
// Words sit nearer their own morpheme than the morphemes are to each other.
const hubOf = (label) => m3a.nodes.find((n) => n.kind !== 'word' && n.label === label);
const wordOf = (label) => m3a.nodes.find((n) => n.kind === 'word' && n.label === label);
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
assert.ok(dist(wordOf('spectator'), hubOf('spect')) < dist(hubOf('spect'), hubOf('対')));
// mapHtml names the cached graph by its signature, with search, filters and the controls.
const mh = views.mapHtml(a, ['root', 'char']);
const md = views.notebookMapData(a, ['root', 'char']);
assert.match(mh, new RegExp(`data-map-sig="${md.sig.replace(/[+]/g, '\\+')}"`));
assert.ok(!/data-map-data/.test(mh), 'the graph is not written into the page');
assert.equal(md.nodes.length, m3a.nodes.length);
assert.equal(md.total, a.words.size);
assert.ok(md.edges.every(([x, y]) => md.nodes[x] && md.nodes[y]));
assert.match(mh, /data-map-search/);
assert.match(mh, /data-act="nb-map-kind" data-kind="root"/);
assert.match(mh, /data-map-act="reset"/);
// apple shares nothing: it is on the map all the same, unlinked, and Find a word finds it.
assert.match(mh, /data-count="9 words"/);
const apple = md.nodes.find((p) => p.l === 'apple');
assert.equal(apple?.u, 1, 'apple is unlinked');
assert.equal(md.nodes.filter((p) => p.u).length, 1, 'the only unlinked word');
assert.ok(!md.edges.some(([x, y]) => md.nodes[x] === apple || md.nodes[y] === apple));
assert.deepEqual(views.findMapWords(md, 'apple').map((p) => p.l), ['apple']);
assert.match(views.mapHtml(a, ['root', 'char'], { query: 'apple' }), /data-map-goto="[^"]+"/, 'the Words search opens the map on an unlinked word');
assert.equal(views.notebookMapData(a, ['root', 'char']), md, 'layout cached');
// Finding a word: itself first, then the word it inflects, then words starting with it.
assert.deepEqual(views.findMapWords(md, 'inspect').map((p) => p.l), ['inspect', 'inspector']);
assert.deepEqual(views.findMapWords(md, 'inspects').map((p) => p.l), ['inspect', 'inspector']);
assert.deepEqual(views.findMapWords(md, 'spect').map((p) => p.l), ['spect', 'spectator', 'inspect', 'inspector'], 'the part first');
assert.ok(views.queryForms('changes').includes('change'));
assert.ok(views.queryForms('studied').includes('study'));
// The Words search goes to the map: a match opens on it, a miss says so and keeps the map.
assert.match(views.mapHtml(a, ['root', 'char'], { query: 'inspects' }), /data-map-goto="id0"/);
const missed = views.mapHtml(a, ['root', 'char'], { query: 'changes' });
assert.match(missed, /No word matches “changes”/);
assert.match(missed, /data-map-sig=/);
// The focused word survives a rebuilt graph. Saving a book word from its lookup gives it a
// new id (wb:spectator becomes n2); the map finds it again by its headword, keeps it where it
// stood, and so keeps the camera.
const bookWords = ['inspect', 'inspector', 'spectator', 'spectacle', 'prospect', 'respect', 'nation', 'national', 'nationality', 'international', '対応', '対策'];
const bookEntry = (lemma, id = `wb:${lemma}`) => ({ id, lemma, definition: `${lemma} sense`, createdAt: 0, updatedAt: 0 });
const bd1 = views.notebookMapData(views.analyzeNotebook(bookWords.map((w) => bookEntry(w))), ['root', 'char']);
const spot1 = bd1.nodes.find((p) => p.id === 'wb:spectator');
const view = { pos: { x: 1, y: 2, z: 300 }, target: { x: 0, y: 0, z: 0 } };
const mem = { sig: bd1.sig, focus: 'wb:spectator', word: 'spectator', at: [spot1.x, spot1.y, spot1.z], view, query: '' };
const bd2 = views.notebookMapData(views.analyzeNotebook(bookWords.map((w) => (w === 'spectator' ? bookEntry(w, 'n2') : bookEntry(w)))), ['root', 'char']);
assert.notEqual(bd2.sig, bd1.sig);
assert.equal(bd2.from, bd1.sig, 'the new graph grew from the old one');
const spot2 = bd2.nodes.find((p) => p.id === 'n2');
assert.deepEqual([spot2.x, spot2.y, spot2.z], mem.at, 'the saved word keeps its place');
const carried = views.carryMapMemory(mem, bd2);
assert.equal(carried.sig, bd2.sig);
assert.equal(carried.focus, 'n2', 'focus follows the word to its new id');
assert.equal(carried.view, view, 'the camera stays on it');
assert.equal(views.carryMapMemory(carried, bd2), carried, 'the same graph keeps the memory as it is');
// A graph laid out afresh still focuses the word, and drops the camera so the map flies to it.
const fresh = { ...bd2, sig: 'fresh', from: undefined, nodes: bd2.nodes.map((p) => ({ ...p, x: p.x + 40 })) };
const flown = views.carryMapMemory(mem, fresh);
assert.equal(flown.focus, 'n2');
assert.equal(flown.view, null);
// A graph without the word, that did not grow from this one, leaves the memory alone.
const other = views.notebookMapData(views.analyzeNotebook(entries.filter((e) => e.lemma !== 'spectator')), ['root', 'char']);
assert.equal(views.carryMapMemory(mem, other), mem);

// Cards: piles by when the words were saved, newest pile and newest card first.
const piles = views.cardPiles(entries, now);
assert.deepEqual(piles.map((p) => p.label).slice(0, 2), ['This week', 'Last week']);
assert.equal(piles.reduce((n, p) => n + p.ids.length, 0), entries.length, 'every card in exactly one pile');
assert.equal(piles[0].ids[0], 'id0', 'newest word on top');
// Past six piles the oldest months fold into "Earlier".
const longAgo = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, lemma: `w${i}`, createdAt: Date.UTC(2025, i, 15) }));
const folded = views.cardPiles(longAgo, now);
assert.equal(folded.length, 6);
assert.equal(folded[5].label, 'Earlier');
assert.equal(folded[0].label, 'December 2025');
assert.equal(folded.reduce((n, p) => n + p.ids.length, 0), 12);

// A layout saved by earlier versions: Scatter became the grid, anything unknown the piles.
assert.equal(views.cardLayoutOf('scatter'), 'grid');
assert.equal(views.cardLayoutOf('grid'), 'grid');
assert.equal(views.cardLayoutOf('piles'), 'piles');
assert.equal(views.cardLayoutOf(null), 'piles');
assert.equal(views.cardLayoutOf('bogus'), 'piles');

// Expanded or not is kept per list. Opening My words' only pile leaves 考研 in piles.
{
  let saved = views.readCardLayouts(null);
  assert.equal(views.cardLayoutIn(saved, 'kaoyan'), 'piles');
  saved = views.readCardLayouts(JSON.stringify(views.withCardLayout(saved, 'mine', 'grid')));
  assert.equal(views.cardLayoutIn(saved, 'mine'), 'grid');
  assert.equal(views.cardLayoutIn(saved, 'kaoyan'), 'piles');
  assert.equal(views.cardLayoutIn(saved, 'all'), 'piles');
  // The single choice of earlier versions applies to every list until a list has its own;
  // Scatter became every pile out.
  const old = views.readCardLayouts('scatter');
  assert.equal(views.cardLayoutIn(old, 'mine'), 'grid');
  assert.equal(views.cardLayoutIn(old, 'kaoyan'), 'grid');
  const mixed = views.withCardLayout(old, 'kaoyan', 'piles');
  assert.equal(views.cardLayoutIn(mixed, 'kaoyan'), 'piles');
  assert.equal(views.cardLayoutIn(mixed, 'mine'), 'grid');
  assert.equal(views.cardLayoutIn(views.readCardLayouts('{not json'), 'mine'), 'piles');
  assert.equal(views.cardLayoutIn(views.readCardLayouts('{"mine":"scatter","cet4":"bogus"}'), 'mine'), 'grid');
  assert.equal(views.cardLayoutIn(views.readCardLayouts('{"mine":"scatter","cet4":"bogus"}'), 'cet4'), 'piles');
}

const chtml = views.cardsHtml(entries, a, new Set(['id1']), 'scatter', now);
assert.match(chtml, /<div class="nbv-table" data-layout="grid" data-scope="[^"]+">/);
// The table names its list, and Expand all toggles to Collapse all while every pile is out.
assert.match(views.cardsHtml(entries, a, new Set(), 'grid', now, { list: 'kaoyan' }), /data-list="kaoyan"/);
assert.match(chtml, /<button type="button" class="nbv-table__all" data-cards-all aria-pressed="true">[\s\S]*?<span>Collapse all<\/span><\/button>/);
assert.doesNotMatch(chtml, /Expand all/);
// Each list has its own scope, so an open pile in My words is not open in a book.
assert.notEqual(chtml.match(/data-scope="([^"]+)"/)[1], views.cardsHtml(entries.slice(1), a, new Set(), 'grid', now).match(/data-scope="([^"]+)"/)[1]);
// No layout switch: one Expand all button, pressed while every pile is out.
assert.doesNotMatch(chtml, /data-cards-layout/);
const phtml = views.cardsHtml(entries, a, new Set(['id1']), 'piles', now);
assert.match(phtml, /data-cards-all aria-pressed="false">[\s\S]*?<span>Expand all<\/span>/);
// The markup holds each pile's top cards; the table draws the rest when they near the screen.
const shownPiles = views.cardPiles(entries, now);
const faceCount = shownPiles.reduce((n, p) => n + Math.min(views.PILE_FACE_CARDS, p.ids.length), 0);
assert.equal((chtml.match(/<article class="nbv-card/g) || []).length, faceCount);
// The card's text is the lookup, not the whole card, so fast clicks on the picture only turn it.
assert.equal((chtml.match(/<article class="nbv-card[^"]*" data-act=/g) || []).length, 0);
assert.equal((chtml.match(/class="nbv-card__body" data-act="lookup" data-q="[^"]+"/g) || []).length, faceCount);
assert.match(chtml, /<article class="nbv-card" data-q="inspect"[^>]*tabindex="0"/);
assert.equal((chtml.match(/<button type="button" class="nbv-card__flip" data-act="nb-flip"/g) || []).length, faceCount);
assert.match(chtml, /class="nbv-card is-flipped" data-q="inspector"/);
// The picture and the back turn the card over; Look up on the back opens the lookup.
assert.equal((chtml.match(/class="nbv-card__pic" data-act="nb-flip"/g) || []).length, faceCount);
assert.equal((chtml.match(/class="nbv-card__face nbv-card__back" data-act="nb-flip"/g) || []).length, faceCount);
assert.match(chtml, /class="nbv-card__look" data-act="lookup" data-q="inspector" tabindex="0"/);
assert.match(chtml, /class="nbv-card__look" data-act="lookup" data-q="inspect" tabindex="-1"/);
assert.match(chtml, /class="nbv-pile[^"]*" data-pile="week" aria-expanded="false"/);
assert.match(chtml, /This week<b>\d+<\/b>/);
assert.match(chtml, /data-img-lemma="spectator"/);
assert.match(views.cardsHtml(entries, a, new Set(), undefined, now), /data-layout="piles"/);
assert.match(views.cardsHtml([], a, new Set()), /No saved words/);
// A big pile draws only its top cards, and none of them is deep.
const many = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, lemma: `word${i}`, createdAt: now - i * 1000 }));
const mhtml = views.cardsHtml(many, views.analyzeNotebook(many), new Set(), 'piles', now);
assert.equal((mhtml.match(/<article class="nbv-card/g) || []).length, views.PILE_FACE_CARDS);
assert.equal((mhtml.match(/ data-deep /g) || []).length, 0);
assert.match(mhtml, /class="nbv-pile has-depth"/);

// A word book's words that were never started have no date: they go last, in book order, in
// one "New" pile, and every word of the book is in some pile.
const book = [
  { id: 'mine1', lemma: 'alpha', createdAt: now - 1000, saved: true },
  { id: 'wb:started', lemma: 'beta', createdAt: now - 40 * DAY, saved: false },
  ...Array.from({ length: 5000 }, (_, i) => ({ id: `wb:w${i}`, lemma: `w${i}`, createdAt: 0, saved: false })),
  { id: 'old', lemma: 'gamma', createdAt: 0, saved: true },
];
const bookPiles = views.cardPiles(book, now);
assert.equal(bookPiles.reduce((n, p) => n + p.ids.length, 0), book.length, 'every book word has a card');
assert.equal(bookPiles[bookPiles.length - 1].label, 'New');
assert.equal(bookPiles[bookPiles.length - 1].ids.length, 5000);
assert.equal(bookPiles[bookPiles.length - 1].ids[0], 'wb:w0', 'book order kept');
assert.equal(bookPiles[bookPiles.length - 1].ids[4999], 'wb:w4999');
assert.equal(bookPiles[bookPiles.length - 2].label, 'Earlier', 'a saved word with no date stays in Earlier');
// The book's table renders at once however long the book is.
const t0 = Date.now();
const bhtml = views.cardsHtml(book, views.analyzeNotebook(book.slice(0, 50)), new Set(), 'grid', now);
assert.ok(Date.now() - t0 < 1500, 'a 5000-word book renders quickly');
assert.match(bhtml, /New<b>5000<\/b>/);

// The table's flow: a closed pile takes one place, an open pile one place per card, starting
// where the pile lay, so opening a pile moves only the piles after it.
const geo = { width: 600, cardW: 180, cardH: 250, gap: 16 };
const flowPiles = [
  { key: 'a', label: 'A', ids: ['a0', 'a1', 'a2', 'a3', 'a4'] },
  { key: 'b', label: 'B', ids: ['b0', 'b1'] },
  { key: 'c', label: 'C', ids: ['c0'] },
];
const closed = views.planTable(flowPiles, new Set(), geo);
assert.equal(closed.cols, 3);
assert.equal(closed.piles.get('a').y, closed.piles.get('c').y, 'three piles fit one row');
assert.equal(closed.cards.size, 8, 'every card has a place');
const openB = views.planTable(flowPiles, new Set(['b']), geo);
assert.deepEqual(openB.piles.get('a'), closed.piles.get('a'), 'a pile before the open one stays put');
assert.deepEqual(openB.piles.get('b'), closed.piles.get('b'), 'the open pile starts where it lay');
assert.ok(Math.abs(openB.cards.get('b0').x - closed.piles.get('b').x) < 4, 'its first card lands on its place');
assert.ok(Math.abs(openB.cards.get('b1').x - closed.piles.get('c').x) < 4, 'its next card takes the place after');
assert.ok(openB.piles.get('c').y > closed.piles.get('c').y, 'the pile after it is pushed to the next row');
assert.ok(openB.height > closed.height);
const all = views.planTable(flowPiles, new Set(['a', 'b', 'c']), geo);
const ys = [...all.cards.values()].map((p) => p.y);
assert.equal(new Set(flowPiles.flatMap((p) => p.ids).map((id) => Math.round(all.cards.get(id).x / 100))).size, 3, 'poured cards fill three columns');
assert.ok(Math.max(...ys) > Math.min(...ys) + 2 * geo.cardH, 'eight cards make three rows');
for (const p of all.cards.values()) assert.ok(Math.abs(p.rot) <= 1.2, 'poured cards lie nearly straight');
// A 5000-card pile lays out in a few milliseconds.
const big = [{ key: 'new', label: 'New', ids: Array.from({ length: 5000 }, (_, i) => `n${i}`) }];
const t1 = Date.now();
const bigPlan = views.planTable(big, new Set(['new']), { width: 343, cardW: 150, cardH: 220, gap: 10 });
assert.ok(Date.now() - t1 < 200);
assert.equal(bigPlan.cols, 2);
assert.equal(bigPlan.cards.size, 5000);

// Shakes, after Square's Seismic: a quarter second of strong motion is one shake, two with a
// pause between them are a double shake, and one long shake is never two.
const shake = load('shake');
const feed = (det, from, ms, strong) => {
  let hit = 0;
  let i = 0;
  for (let t = from; t < from + ms; t += 16) if (det.push(t, strong ? (i++ % 2 ? 15 : -15) : 0.2, 9.8, 0)) hit += 1;
  return hit;
};
const one = shake.shakeDetector();
assert.equal(feed(one, 0, 200, true), 0, 'under a quarter second is not a shake');
assert.equal(feed(one, 200, 100, true), 1, 'a quarter second or more is');
assert.equal(feed(shake.shakeDetector(), 0, 3000, false), 0, 'holding the phone is not a shake');
const dbl = shake.doubleShakeDetector();
let t = 0;
assert.equal(feed(dbl, t, 400, true), 0, 'one shake alone does nothing');
t += 400;
assert.equal(feed(dbl, t, 250, false), 0);
t += 250;
assert.equal(feed(dbl, t, 400, true), 1, 'a second shake after a pause is a double shake');
const long = shake.doubleShakeDetector();
assert.equal(feed(long, 0, 2000, true), 0, 'two seconds of shaking without a pause is one shake');
const slow = shake.doubleShakeDetector();
feed(slow, 0, 400, true);
feed(slow, 400, 2000, false);
assert.equal(feed(slow, 2400, 400, true), 0, 'shakes further apart than 1.5 s are two single shakes');
// Walking or a bumpy ride stays under the threshold.
const walk = shake.doubleShakeDetector();
let walked = 0;
for (let i = 0; i < 600; i++) if (walk.push(i * 16, Math.sin(i / 4) * 2.5, 9.8 + Math.sin(i / 3) * 2, 0)) walked += 1;
assert.equal(walked, 0);
// Two short, ordinary shakes: 0.3 s each at five strokes a second, peaking at 15 m/s² (about
// 1.5 g), a quarter second apart, sideways or up and down. Seismic's three-quarter rule on
// acceleration with gravity needed each shake to last 0.6 s and peak near 2 g.
const sine = (det, from, ms, peak, upDown) => {
  let hit = 0;
  for (let t = from; t < from + ms; t += 16.7) {
    const a = peak * Math.sin((2 * Math.PI * 5 * t) / 1000);
    if (upDown ? det.push(t, 0, 9.8 + a, 0) : det.push(t, a, 9.8, 0)) hit += 1;
  }
  return hit;
};
for (const upDown of [false, true]) {
  const d2 = shake.doubleShakeDetector();
  let fired = sine(d2, 0, 300, 0) + sine(d2, 300, 300, 15, upDown) + sine(d2, 600, 250, 0) + sine(d2, 850, 300, 15, upDown) + sine(d2, 1150, 500, 0);
  assert.equal(fired, 1, `two short shakes ${upDown ? 'up and down' : 'sideways'} are a double shake`);
}
// Turning the phone between portrait and landscape, again and again, is not a shake.
const turning = shake.doubleShakeDetector();
let turned = 0;
for (let t = 0; t < 20000; t += 16.7) {
  const c = t % 1200;
  const k = Math.min(1, c / 350);
  const ang = ((Math.floor(t / 1200) % 2 ? 1 - k : k) * Math.PI) / 2;
  if (turning.push(t, 9.8 * Math.sin(ang), 9.8 * Math.cos(ang), 0)) turned += 1;
}
assert.equal(turned, 0, 'turning the phone over is not a shake');

// Review queue: due reviews first, then new words up to the goal.
const rq = [
  { id: 'due', lemma: 'a', reps: 2, reviewDue: now - DAY, createdAt: now - 9 * DAY },
  { id: 'later', lemma: 'b', reps: 2, reviewDue: now + 5 * DAY, createdAt: now - 9 * DAY },
  { id: 'new1', lemma: 'c', reps: 0, createdAt: now - 3 * DAY },
  { id: 'new2', lemma: 'd', reps: 0, createdAt: now - 2 * DAY },
  { id: 'new3', lemma: 'e', reps: 0, createdAt: now - 1 * DAY },
];
assert.deepEqual(views.reviewQueue(rq, 2, now), ['due', 'new1', 'new2']);
// New words already started today count against the goal.
assert.deepEqual(views.reviewQueue(rq, 2, now, 1), ['due', 'new1']);
assert.deepEqual(views.reviewQueue(rq, 2, now, 5), ['due']);
// A lapsed word ("Again": reps 0, due now) is a due review, not a new word.
assert.deepEqual(views.reviewQueue([{ id: 'lapsed', lemma: 'f', reps: 0, reviewDue: now - 1000 }], 0, now), ['lapsed']);
// The Review view: a start screen, then a quiz question, then the empty state.
const rs = views.startReview(rq, 2, now);
assert.match(views.reviewHtml(rq, rs, 10, { now }), /data-act="nb-start"/);
rs.started = true;
assert.match(views.reviewHtml(rq, rs, 10, { now }), /class="nbv-quiz"/);
assert.match(views.reviewHtml([], views.startReview([], 2, now), 10, { now }), /Save words to start reviewing/);
assert.match(views.reviewHtml(rq.slice(1, 2), views.startReview(rq.slice(1, 2), 0, now), 10, { now }), /Nothing due today/);

// Review lives in the Learn tab: the Words switcher has four views, and a saved Review view
// becomes the list with Learn opened instead.
const viewSwitch = views.notebookViewSwitchHtml('list');
assert.equal((viewSwitch.match(/data-act="nb-view"/g) || []).length, 4);
assert.doesNotMatch(viewSwitch, /data-view="review"/);
assert.deepEqual(views.readNotebookView('review'), { view: 'list', learn: true });
assert.deepEqual(views.readNotebookView('cards'), { view: 'cards', learn: false });
assert.deepEqual(views.readNotebookView('bogus'), { view: 'list', learn: false });
{
  const { learnHtml } = load('learn-view');
  const html = learnHtml({ scope: 'mine', ctx: null, mine: rq, review: views.startReview(rq, 2, now), goal: 10, now });
  assert.match(html, /data-act="nb-start"/, 'Learn starts today\'s review');
  assert.match(html, /class="nbv-goalfact" data-act="learn-settings"><b>10<\/b><span>new words a day/, 'Today shows the goal and links to Settings');
  assert.doesNotMatch(html, /data-act="nb-goal"|data-goal-input/, 'the goal is set in Settings, not on Today');
  assert.doesNotMatch(html, /lrn-scopes/, 'no list switcher without word books');
  assert.match(html, /data-act="learn-page" data-page="progress"/);
}

// Settings → Learn: a goal per list and the countdown; no speaking switch until speaking questions exist.
{
  const { learnSettingsHtml } = load('settings-learn');
  const { readLearnPrefs, writeLearnPrefs, DEFAULT_LEARN_PREFS } = load('learn-prefs');
  const now = new Date(2026, 10, 7, 12).getTime();
  const input = { goal: 12, books: [{ id: 'cet4', title: 'CET-4', goal: 20, left: 400 }], prefs: { countdown: 8, speaking: false }, microphone: false, mineLeft: 30, now };
  const html = learnSettingsHtml(input);
  // Presets to tap and a field for any other number, not a wheel.
  assert.doesNotMatch(html, /role="spinbutton"|class="nw/, 'no wheels');
  assert.match(html, /<input type="radio" name="learn-goal-mine" value="10" data-value="10" data-act="learn-goal" data-book="" \/>/);
  assert.match(html, /class="sv-pick sv-pick--own is-on"><input type="number"[^>]*value="12"[^>]*data-act="learn-goal" data-book=""/, 'a goal that is not a preset shows in the field');
  assert.match(html, /name="learn-goal-b0" value="20" data-value="20" data-act="learn-goal" data-book="cet4" checked/, 'a book keeps its own goal');
  assert.match(html, /id="learn-goal-mine-label">My words</);
  assert.match(html, /30 not started/);
  assert.match(html, /About 16 min a day · every word started by Nov 9/, 'the plan line: time a day and the date the last word starts');
  assert.match(html, /About 27 min a day · every word started by Nov 26/);
  assert.match(html, /name="learn-countdown" value="8" data-value="8" data-act="learn-countdown" checked/);
  assert.match(learnSettingsHtml({ ...input, prefs: { countdown: 0, speaking: false } }), /value="0" data-value="0" data-act="learn-countdown" checked \/><span class="sv-pick__n">Off</, 'no countdown reads Off');
  // The pace's number joins the presets, marked.
  const pace = { answersPerDay: 90, accuracy: 0.9, firstDayAnswers: 2.5, reviewsPerNew: 7.5, suggested: 9, days: 5 };
  const paced = learnSettingsHtml({ ...input, pace });
  assert.match(paced, /class="sv-pick is-suggested"><input type="radio" name="learn-goal-mine" value="9"[^>]*\/><span class="sv-pick__n">9<\/span><span class="sv-pick__tag">Your pace</);
  assert.doesNotMatch(learnSettingsHtml({ ...input, mineLeft: undefined, books: [{ id: 'cet4', title: 'CET-4', goal: 20 }] }), /not started|every word/, 'no count, no finish date');
  assert.doesNotMatch(html, /learn-speaking/, 'no speaking switch without a microphone');
  assert.doesNotMatch(learnSettingsHtml({ ...input, microphone: true, prefs: { countdown: 8, speaking: true } }), /learn-speaking|Speaking/, 'no speaking switch even with a microphone');
  assert.deepEqual(readLearnPrefs(null), DEFAULT_LEARN_PREFS);
  assert.deepEqual(readLearnPrefs('{bad'), DEFAULT_LEARN_PREFS);
  assert.deepEqual(readLearnPrefs(writeLearnPrefs({ countdown: 10, speaking: false })), { countdown: 10, speaking: false });
  assert.equal(readLearnPrefs('{"countdown":-3}').countdown, 0);
  assert.equal(readLearnPrefs('{"countdown":2}').countdown, 5, 'a countdown below the range is the shortest one');
  assert.equal(readLearnPrefs('{"countdown":90}').countdown, 30, 'and above it the longest');
}

// Number wheel: typed entries, and neighbours that never overlap as the wheel turns.
{
  const { parseWheelEntry, wheelItemStyle } = load('number-wheel');
  const goal = { min: 1, max: 999, off: false };
  const countdown = { min: 5, max: 30, off: true };
  assert.equal(parseWheelEntry('25', goal), 25);
  assert.equal(parseWheelEntry(' 1500 ', goal), 999, 'a typed number past the end is the end');
  assert.equal(parseWheelEntry('0', goal), 1);
  assert.equal(parseWheelEntry('', goal), null, 'an empty field leaves the value');
  assert.equal(parseWheelEntry('abc', goal), null);
  assert.equal(parseWheelEntry('off', countdown), 0);
  assert.equal(parseWheelEntry('0', countdown), 0, '0 is Off on a countdown');
  assert.equal(parseWheelEntry('Off', countdown), 0);
  assert.equal(parseWheelEntry('１５', goal), 15, 'full-width digits from a Chinese keyboard');
  assert.equal(parseWheelEntry('3', countdown), 5);
  assert.equal(parseWheelEntry('45', countdown), 30);
  const centre = wheelItemStyle(0);
  assert.deepEqual([centre.y, centre.scale, centre.opacity], [0, 1, 1]);
  assert.ok(wheelItemStyle(1).weight < centre.weight && wheelItemStyle(1).scale < 0.6, 'neighbours are smaller and lighter');
  // A lining figure is about 0.68em tall: at every point of a turn, each pair of neighbours keeps a gap.
  for (let f = 0; f < 1; f += 0.05) {
    for (let k = -3; k < 3; k++) {
      const a = wheelItemStyle(k - f);
      const b = wheelItemStyle(k + 1 - f);
      assert.ok(b.y - a.y - 0.34 * (a.scale + b.scale) > 0.03, `values ${k - f} and ${k + 1 - f} overlap`);
    }
  }
}

// Progress: today against the goal, the streak, memory, skills and families.
{
  const { progressSummary, progressHtml } = load('learn-progress');
  const t0 = new Date(2026, 10, 3, 12).getTime();
  const DAYMS = 86_400_000;
  const words = [
    { id: 'p1', lemma: 'portable', reps: 4, state: 2, stability: 30, lastReview: t0 - 2 * DAYMS, reviewDue: t0 + 20 * DAYMS, createdAt: t0 - 40 * DAYMS },
    { id: 'p2', lemma: 'transport', reps: 1, state: 1, stability: 1, lastReview: t0 - 3600_000, reviewDue: t0 + 3600_000, createdAt: t0 - 2 * DAYMS },
    { id: 'p3', lemma: 'export', reps: 0, createdAt: t0 - DAYMS },
  ];
  const rec = (lemma, at, kind, skill, correct, grade = correct ? 3 : 1) => ({ id: `${lemma}-${at}`, lemma, wordId: null, bookId: null, answeredAt: at, kind, skill, correct, ms: 3000, grade, device: null, prior: null });
  const history = [
    rec('portable', t0 - 40 * DAYMS, 'meaning-choice', 'meaning', true),
    rec('portable', t0 - 2 * DAYMS, 'recall', 'spelling', true),
    rec('portable', t0 - DAYMS, 'recall', 'spelling', true),
    rec('transport', t0 - 3600_000, 'meaning-choice', 'meaning', false),
    rec('transport', t0 - 3000_000, 'listen-choice', 'listening', true),
  ];
  const s = progressSummary({ history, scope: 'mine', ctx: null, mine: words, goal: 10, now: t0 });
  assert.equal(s.newToday, 1, 'transport was first answered today');
  assert.equal(s.newGoal, 10);
  assert.equal(s.reviewsToday, 2);
  assert.equal(s.dueLeft, 1);
  assert.equal(s.streak, 3, 'today, yesterday and the day before');
  assert.deepEqual(s.lists[0], { id: 'mine', label: 'My words', total: 3, fresh: 1, learning: 1, known: 1 });
  assert.deepEqual(s.skills.spelling, { mastered: 1, tested: 1 });
  assert.deepEqual(s.skills.meaning, { mastered: 0, tested: 2 });
  assert.equal(s.perDay.length, 30);
  assert.equal(s.perDay[29].right + s.perDay[29].wrong, 2);
  assert.equal(s.inRotation, 2);
  assert.ok(s.curve[0] > s.curve[30], 'recall falls without review');
  assert.equal(s.startedCount, 2);
  assert.equal(s.learnedCount, 1, 'portable is past its first steps; transport is still learning');
  assert.equal(s.growth.length, 41, 'growth since the first answer, forty days ago');
  assert.deepEqual(s.growth[40], { day: s.growth[40].day, started: 2, learned: 1 }, 'the chart ends on the counts shown beside it');
  assert.equal(s.growth[0].started, 1, 'portable was started on the first day');
  assert.equal(progressSummary({ history: history.slice(3), scope: 'mine', ctx: null, mine: words, goal: 10, now: t0 }).growth.length, 14, 'two weeks at least');
  assert.deepEqual(s.retention, { right: 3, total: 3 }, 'answers to words already started in 30 days (Anki true retention)');
  const page = progressHtml({ history, scope: 'mine', ctx: null, mine: words, goal: 10, now: t0 });
  for (const label of ['Today', 'Answers today', 'New words', 'Reviews', 'Day streak', 'Words', 'Memory', 'Reviews ahead', 'Study days', 'Skills', 'Trouble words']) assert.match(page, new RegExp(label));
  assert.doesNotMatch(page, /Root families|How long words are held|Lists</, 'no root families, no hold buckets, no lists panel for one list');
  // Labels name things; no line tells the learner how to use a chart.
  assert.doesNotMatch(page, /Pick a|Tap a|to see its/, 'no instructions on Progress');
  assert.doesNotMatch(views.reviewHtml(rq, rs, 10, { now }), /Pick a|Tap a|to see its/, 'no instructions on Today');
  // Today: the answers given and the share right, the two meters, the week of study days.
  assert.match(page, /class="lp-stat__n">2<\/b><span class="lp-stat__label">Answers today<\/span><span class="lp-stat__sub"><b>50%<\/b> right/);
  assert.equal(s.reviewsDoneToday, 0, 'transport is still due today so 0 words finished review');
  assert.match(page, /aria-label="Reviews: 0 of 1"/, 'the review meter counts finished words against total due words');
  assert.match(page, /aria-label="New words: 1 of 10"/);
  assert.match(page, /1 left/);
  assert.equal((page.match(/class="lp-day[" ]/g) || []).length, 7, 'a week of days');
  assert.equal((page.match(/class="lp-day is-on/g) || []).length, 3, 'today, yesterday and the day before were studied');
  assert.match(page, /<b>3<\/b> Day streak/);
  // Over the goal it says so instead of "52 of 20".
  const many = progressHtml({ history, scope: 'mine', ctx: null, mine: words, goal: 1, now: t0 });
  assert.match(many, /aria-label="New words: 1 · goal 1"/);
  assert.match(many, /class="lp-meter is-done"[^>]*aria-label="New words/);
  // Words: known of started, the stages with their words, ninety days of growth.
  assert.match(page, /class="lp-stat__n">1<\/b><span class="lp-stat__label">Learned<\/span><span class="lp-stat__sub">of 2 started/);
  assert.match(page, /<details class="lp-stage"><summary><i class="lp-stage--mature"><\/i>Mature <b>1<\/b><\/summary>[\s\S]*?data-q="portable"/);
  assert.match(page, /class="lp-growth" role="img" aria-label="1 learned and 2 started, since /);
  // Memory: remembered now, the curve without review, and reviews right over 30 days.
  assert.match(page, /<span class="lp-stat__label">Remembered<\/span><span class="lp-stat__sub"><b>\d<\/b> of 2/);
  assert.match(page, /Right in reviews<\/span><span class="lp-stat__sub">Last 30 days · aim 90%/);
  assert.match(page, /class="lp-curve"[\s\S]*In a week <b>\d+%<\/b>[\s\S]*In a month <b>\d+%<\/b>/);
  // Every chart has a readout; the forecast has a bar a day for two weeks; study days are a heatmap.
  assert.match(page, /data-lrc="due14"[\s\S]*class="lrc-ylabel"[^>]*>Words due/);
  assert.equal((page.match(/data-lrc="due14"[\s\S]*?<\/svg>/)[0].match(/class="lrc-hit"/g) || []).length, 14, 'one bar a day');
  assert.match(page, /data-lrc="days"[\s\S]*aria-label="Answers per day"/);
  assert.equal((page.match(/data-lrc="days"[\s\S]*?<\/svg>/)[0].match(/class="lrc-heat /g) || []).length, 182, 'twenty-six weeks of days');
  assert.match(page, /4 days studied in 26 weeks/, "forty days ago, the day before yesterday, yesterday and today");
  assert.doesNotMatch(page, /lrp-|data-lrc-range|data-lrc="memory"/, 'nothing of the old page');
  // Words by the stages Today and the question tags use.
  assert.deepEqual(s.strength.map((b) => b.label), ['New', 'Learning', 'Young', 'Mature']);
  assert.deepEqual(s.strength.map((b) => b.words), [['export'], ['transport'], [], ['portable']]);
  // A saved symbol and a saved sentence, even one answered before and due today, change none of Progress's numbers.
  const odd = [
    { id: 'p4', lemma: 'LIL', partOfSpeech: 'symbol', definition: 'ISO 639-3 language code for Lillooet.', reps: 2, state: 2, stability: 3, lastReview: t0 - 3 * DAYMS, reviewDue: t0 - DAYMS, createdAt: t0 - 9 * DAYMS },
    { id: 'p5', lemma: '曹雪芹写贵重物品:金丝ハ宝攒珠', partOfSpeech: 'sentence', definition: 'Translation from JA to ZH', reps: 0, createdAt: t0 - DAYMS },
  ];
  const withOdd = progressSummary({ history: [...history, rec('lil', t0 - 3000, 'meaning-choice', 'meaning', true)], scope: 'mine', ctx: null, mine: [...words, ...odd], goal: 10, now: t0 });
  assert.deepEqual(withOdd.lists[0], s.lists[0]);
  assert.equal(withOdd.dueLeft, s.dueLeft);
  assert.equal(withOdd.reviewsToday, s.reviewsToday);
  assert.deepEqual(withOdd.strength.map((b) => b.words), s.strength.map((b) => b.words));
  const oddPage = progressHtml({ history, scope: 'mine', ctx: null, mine: [...words, ...odd], goal: 10, now: t0 });
  assert.equal(oddPage.match(/data-lrc="due14"[\s\S]*?<\/svg>/)[0], page.match(/data-lrc="due14"[\s\S]*?<\/svg>/)[0], 'the forecast is unchanged');
  // Memory's number is a prediction: "Remembered", never "Recalled today", which reads as answers given today.
  assert.match(page, /<span class="lp-stat__label">Remembered<\/span>/);
  assert.doesNotMatch(page, /Recalled|below 90%<\/span>/);
  assert.doesNotMatch(page, /Under 1 wk|3 wk–3 mo/, 'no week buckets');
  assert.equal(s.mix.listening, 1);
  const charts = load('learn-charts');
  const r14 = charts.retentionAt(s.rotation, t0, 14);
  assert.ok(r14.average < 1 && r14.weakest[0].lemma === 'transport', 'the learning word is weakest after two weeks');
  const empty = progressHtml({ history: [], scope: 'mine', ctx: null, mine: [], goal: 10, now: t0 });
  assert.match(empty, /Nothing answered yet today/);
  assert.match(empty, /No words in rotation yet/);
  assert.match(empty, /No answers yet/, 'no study days yet');
  assert.match(empty, /aria-label="Reviews: 0 of 0"[\s\S]*aria-label="New words: 0 of 10"/);
  assert.doesNotMatch(empty, /Right in reviews/, 'no share right before any review');

  // Task 5 progress & chart regressions:
  // 1. Growth baseline carry: pre-history mature words do not create a Today cliff or fake "known this week".
  const preHistSummary = progressSummary({ history: history.slice(3), scope: 'mine', ctx: null, mine: words, goal: 10, now: t0 });
  assert.equal(preHistSummary.growth[0].learned, 1, 'baseline pre-history learned word carried across window');
  assert.equal(preHistSummary.growth[0].started, 1, 'baseline pre-history started word carried across window');
  assert.equal(preHistSummary.growth[preHistSummary.growth.length - 1].learned, 1, 'no Today cliff');
  const preHistPage = progressHtml({ history: history.slice(3), scope: 'mine', ctx: null, mine: words, goal: 10, now: t0 });
  assert.doesNotMatch(preHistPage, /known this week/, 'legacy baseline does not inflate known this week');

  // 2. Streak & weekRow exclude known/undo events (grade == null).
  const knownOnly = [
    { id: 'k1', lemma: 'export', wordId: null, bookId: null, answeredAt: t0 - 1000, kind: 'known', skill: null, correct: true, ms: null, grade: null, device: null, prior: null },
  ];
  const knownSum = progressSummary({ history: knownOnly, scope: 'mine', ctx: null, mine: words, goal: 10, now: t0 });
  assert.equal(knownSum.streak, 0, 'known/undo events do not create a streak');
  const knownPage = progressHtml({ history: knownOnly, scope: 'mine', ctx: null, mine: words, goal: 10, now: t0 });
  assert.equal((knownPage.match(/class="lp-day is-on/g) || []).length, 0, 'known/undo events do not light up weekRow');

  // 3. Recall curve floor axis label (50% when >= 50%, 0% unclamped when < 50%).
  assert.match(page, /class="lp-axis lp-axis--floor"[^>]*>0%|class="lp-axis lp-axis--floor"[^>]*>50%/, 'recall curve shows floor label');
  const strongWords = [{ id: 'st1', lemma: 'solid', reps: 6, state: 2, stability: 120, lastReview: t0 - DAYMS, reviewDue: t0 + 90 * DAYMS, createdAt: t0 - 60 * DAYMS }];
  const strongPage = progressHtml({ history: [], scope: 'mine', ctx: null, mine: strongWords, goal: 10, now: t0 });
  assert.match(strongPage, /class="lp-axis lp-axis--floor"[^>]*>50%/, 'high recall curve labels 50% floor');
  const weakWords = [{ id: 'wk1', lemma: 'fragile', reps: 1, state: 1, stability: 0.05, lastReview: t0 - 10 * DAYMS, reviewDue: t0 + DAYMS, createdAt: t0 - 12 * DAYMS }];
  const weakPage = progressHtml({ history: [], scope: 'mine', ctx: null, mine: weakWords, goal: 10, now: t0 });
  assert.match(weakPage, /class="lp-axis lp-axis--floor"[^>]*>0%/, 'low recall curve unclamps to 0% floor');

  // 4. Heatmap month labels do not collide on a partial leading week (Oct 29 -> Nov 2).
  const oct29 = new Date(2026, 9, 29, 12).getTime();
  const hCells = Array.from({ length: 40 }, (_, i) => {
    const d = new Date(oct29);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + i);
    return { day: d.getTime(), count: i % 3, detail: '' };
  });
  const hm = charts.heatmapHtml({ id: 'hm-test', cells: hCells, noun: 'answered', summary: '' });
  const monthXs = [...hm.matchAll(/class="lrc-month" x="(\d+)"/g)].map((m) => Number(m[1]));
  for (let i = 1; i < monthXs.length; i++) assert.ok(monthXs[i] - monthXs[i - 1] >= 18, `month labels spaced apart: ${monthXs}`);

  // 5. 4-digit bar chart widens left axis margin and avoids overflowing bar value labels.
  const bigBars = charts.barChartHtml({
    id: 'big',
    yLabel: 'Words due',
    summary: '',
    data: Array.from({ length: 14 }, (_, i) => ({
      tick: String(i + 1),
      segments: [{ cls: 'mature', value: 1234 }],
      detail: '',
      aria: String(i),
    })),
  });
  const gridX = Number(bigBars.match(/class="lrc-grid[^"]*" x1="(\d+)"/)[1]);
  assert.ok(gridX > 30, `4-digit y-axis expands left margin (${gridX} > 30)`);
  assert.doesNotMatch(bigBars, /class="lrc-val"/, 'overflowing 4-digit bar value labels omitted on narrow columns');

  // 6. data-lang emitted on lookup chips in progressHtml and forecastChartHtml.
  const daWords = [
    { id: 'da1', lemma: 'give', sourceLang: 'da', reps: 2, state: 2, stability: 2, lastReview: t0 - 2 * DAYMS, reviewDue: t0 + DAYMS, createdAt: t0 - 10 * DAYMS },
  ];
  const daHist = [
    rec('give', t0 - 5 * DAYMS, 'meaning-choice', 'meaning', false),
    rec('give', t0 - 4 * DAYMS, 'meaning-choice', 'meaning', false),
    rec('give', t0 - 3 * DAYMS, 'meaning-choice', 'meaning', false),
  ];
  const daPage = progressHtml({ history: daHist, scope: 'mine', ctx: null, mine: daWords, goal: 10, now: t0 });
  assert.match(daPage, /data-act="lookup" data-q="give" data-lang="da"/, 'progress lookup chips carry data-lang');
}

// A saved word keeps its English senses first and one gloss in another language after them, as
// the lookup shows them ("isomorphism" saved its two Chinese glosses first on 2026-11-07).
{
  const { savedSenses } = load('vocab-payload');
  const zh = (m) => ({ meaning: m, source: 'Chinese Wiktionary' });
  const en = (m) => ({ meaning: m, source: 'Wiktionary' });
  const keep = (defs) => savedSenses(defs).map((d) => d.meaning);
  assert.deepEqual(keep([zh('同晶型'), zh('同构'), en('Similarity of form'), en('the similarity in form of organisms')]), ['Similarity of form', 'the similarity in form of organisms', '同晶型', '同构']);
  assert.deepEqual(keep([en('a'), en('b'), en('c'), en('d'), en('e'), zh('甲')]), ['a', 'b', 'c', '甲'], 'one gloss in another language keeps its place');
  assert.deepEqual(keep([zh('甲'), zh('乙')]), ['甲', '乙'], 'only Chinese glosses: they are the senses');
}

// Rows: Look up sits in the collapsed row, not only in the details.
const row = vocabEntryHtml({ id: 'x', lemma: 'inspect', definition: 'look' }, false, now);
const head = row.slice(0, row.indexOf('vocab-entry__details'));
assert.match(head, /data-act="lookup"/);
assert.match(head, /data-act="nb-play"/);

// Expanded rows say when and where a word was saved, and where review stands.
const facts = vocabEntryHtml({ id: 'f', lemma: 'holon', device: 'DESKTOP-4K2', sources: ['Wiktionary'], createdAt: now - DAY, reps: 2, reviewDue: now + 3 * DAY }, true, now);
assert.match(facts, /<dt>On<\/dt><dd>DESKTOP-4K2<\/dd>/);
assert.match(facts, /In 3 days, 2 reviews so far/);
assert.match(vocabEntryHtml({ id: 'g', lemma: 'new' }, true, now), /<dd>New<\/dd>/);
assert.match(facts, /<dt>Dictionary<\/dt><dd>Wiktionary<\/dd>/);
assert.doesNotMatch(facts, /<dt>Source<\/dt>/, 'no Source without a context');

// Source: the book with its page, or the page title linked to its address, and the sentence
// with the saved word marked.
const geb = vocabEntryHtml(
  { id: 's1', lemma: 'braid', context: { app: 'Acrobat', doc: 'GEB.pdf', page: 12, sentence: 'An Eternal Golden Braid, a metaphorical fugue.' } },
  true,
  now,
);
assert.match(geb, /<dt>Source<\/dt><dd>GEB\.pdf<span class="vocab-source__more">p\. 12<\/span><\/dd>/);
assert.match(geb, /<blockquote class="vocab-context">An Eternal Golden <mark>Braid<\/mark>, a metaphorical fugue\.<\/blockquote>/);
const web = vocabEntryHtml(
  { id: 's2', lemma: 'strand', context: { app: 'Chrome', title: 'Strand <b>', url: 'https://en.wikipedia.org/wiki/Strand?a=1&b=2' } },
  true,
  now,
);
assert.match(web, /<a href="https:\/\/en\.wikipedia\.org\/wiki\/Strand\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">Strand &lt;b&gt;<\/a><span class="vocab-source__more">en\.wikipedia\.org<\/span>/);
assert.doesNotMatch(web, /vocab-context/, 'no quote without a sentence');

// A source site's tile: the site's own /favicon.ico over its first letter, for any site.
const sc = load('source-context');
assert.equal(sc.siteIconUrl('reddit.com'), 'https://reddit.com/favicon.ico');
assert.equal(sc.siteIconUrl('not a host'), '');
assert.deepEqual(['reddit.com', 'en.wikipedia.org', 'bbc.co.uk', 'old.reddit.com', 'news.ycombinator.com', 't.co', 'edition.cnn.com', 'mail.qq.com', 'news.sina.com.cn', 'news.bbc.de'].map(sc.siteMonogram), ['R', 'W', 'B', 'R', 'Y', 'T', 'C', 'Q', 'S', 'B']);

// Recent lookups use the notebook row and show what the notebook knows.
const rec = recentListHtml(
  [{ q: 'inspect', at: now - 1000 }, { q: 'gargantuan', at: now - 2000 }, { q: 'old', at: 0 }],
  (q) => (q === 'inspect' ? { id: 'x', lemma: 'inspect', reading: 'US /ɪnˈspɛkt/', partOfSpeech: 'verb' } : undefined),
  now,
);
assert.match(rec, /class="vocab-item recent-item is-collapsed is-saved"/);
assert.match(rec, /\/ɪnˈspɛkt\//);
assert.equal((rec.match(/class="vocab-group"/g) || []).length, 2, 'Today and Earlier');
assert.equal((rec.match(/data-act="lookup"/g) || []).length, 6, 'row and button per item');
// Each recent row carries the lookup's save control: the heart saves or removes in place.
assert.match(rec, /class="vocab-open vocab-save is-on" data-act="nb-del" data-id="x" aria-pressed="true"/);
assert.match(rec, /class="vocab-open vocab-save" data-act="wb-save" data-q="gargantuan" aria-pressed="false"/);
// Each recent row also carries a remove-from-recent button so typos can be cleared individually.
assert.match(rec, /class="vocab-open vocab-recent-del" data-act="recent-del" data-q="inspect" title="Remove from recent" aria-label="Remove inspect from recent"/);
assert.match(rec, /class="vocab-open vocab-recent-del" data-act="recent-del" data-q="gargantuan" title="Remove from recent" aria-label="Remove gargantuan from recent"/);
assert.equal((rec.match(/data-act="recent-del"/g) || []).length, 3, 'one Remove from recent button per recent row');
assert.doesNotMatch(rec, /data-act="ub-pick"/, 'no "Add to word book" without books of your own');
const recBooks = recentListHtml([{ q: 'inspect', at: now }], () => undefined, now, { bookPick: true });
assert.match(recBooks, /data-act="ub-pick" data-q="inspect" aria-haspopup="menu"/);
assert.match(vocabEntryHtml({ id: 'b1', lemma: 'braid' }, true, now, { bookPick: true }), /data-act="ub-pick" data-q="braid"[^>]*>.*Add to word book/);
assert.doesNotMatch(vocabEntryHtml({ id: 'b1', lemma: 'braid' }, true, now), /ub-pick/);

// Copy: every collapsed row copies the word as saved, between Play and Look up; an opened My
// words row also copies the word with its meaning, keyed by the entry's id.
{
  const { vocabCopyText, copyButtonHtml } = load('vocab-view');
  const order = (html) => ['nb-play', 'nb-copy', 'lookup'].map((a) => html.indexOf(`class="vocab-${a === 'nb-play' ? 'play' : a === 'nb-copy' ? 'open vocab-copy' : 'open'}" data-act="${a}"`));
  const head = row.slice(0, row.indexOf('vocab-entry__details'));
  assert.match(head, /data-act="nb-copy" data-q="inspect" title="Copy" aria-label="Copy inspect"/);
  const at = order(head);
  assert.ok(at.every((i) => i >= 0) && at[0] < at[1] && at[1] < at[2], 'Play, Copy, Look up');
  assert.match(rec, /data-act="nb-copy" data-q="gargantuan"/);
  assert.equal((rec.match(/data-act="nb-copy"/g) || []).length, 3, 'one Copy per recent row');
  const opened = vocabEntryHtml({ id: 'c1', lemma: 'braid' }, true, now);
  assert.match(opened, /data-act="nb-copy" data-id="c1">.*Copy with meaning/);
  assert.match(copyButtonHtml(`rock 'n' roll`), /data-q="rock &#39;n&#39; roll"/);
  assert.equal(
    vocabCopyText({ lemma: 'braid', reading: 'US /bɹeɪd/ · UK /breɪd/', partOfSpeech: 'noun', definition: '1. A plait of hair.\n2. A <b>woven</b> band.\n2. A <b>woven</b> band.' }),
    'braid /breɪd/ n.\n1. A plait of hair.\n2. A woven band.',
  );
  assert.equal(vocabCopyText({ lemma: 'holon', definition: 'A whole that is part of a larger whole.' }), 'holon\nA whole that is part of a larger whole.');
  assert.equal(vocabCopyText({ lemma: ' quark ', definition: '' }), 'quark', 'no meaning saved: the word alone');
}
// Index rails stay inside the list as it shows on screen. A list rendered while its tab was
// hidden measures as 0 by 0, which used to put the rail right under the header, beside the book
// row and the sort switch.
{
  const { railBox, railStride } = load('index-rail');
  const clip = { top: 103, bottom: 606 };
  assert.deepEqual(railBox({ top: 163, bottom: 30000 }, clip), { top: 171, height: 427 }, 'below the sort row, above the status bar');
  assert.deepEqual(railBox({ top: -5000, bottom: 30000 }, clip), { top: 111, height: 487 }, 'scrolled: under the sticky header');
  assert.deepEqual(railBox({ top: 163, bottom: 400 }, clip), { top: 171, height: 221 }, 'a short list ends the rail');
  assert.equal(railBox({ top: 0, bottom: 0 }, clip), null, 'a hidden list gets no rail');
  assert.equal(railBox({ top: 163, bottom: 225 }, clip), null, 'one row has no room for a rail');
  assert.equal(railBox({ top: 700, bottom: 3000 }, clip), null, 'list below the window');
  assert.equal(railStride(13, 427, 16), 1, 'every date fits');
  assert.equal(railStride(13, 144, 16), 2, 'a short window shows every other date');
  assert.equal(railStride(27, 100, 13), 4);
  assert.equal(railStride(0, 100, 13), 1);
}

// The header search filters Recent too, and clearing it (empty or blank) brings every lookup back.
const recentItems = [{ q: 'Inspect', at: 3 }, { q: 'gargantuan', at: 2 }, { q: 'spectacle', at: 1 }];
assert.deepEqual(filterRecentLookups(recentItems, 'SPEC').map((r) => r.q), ['Inspect', 'spectacle']);
assert.deepEqual(filterRecentLookups(recentItems, 'zzz'), []);
assert.equal(filterRecentLookups(recentItems, ''), recentItems);
assert.equal(filterRecentLookups(recentItems, '   '), recentItems);

// A to Z: "#" (digits, symbols, other scripts) comes after Z in the rail and in the list.
const { AZ_INDEX, compareAz } = load('vocab-view');
assert.equal(AZ_INDEX[0], 'A');
assert.equal(AZ_INDEX[AZ_INDEX.length - 1], '#');
assert.deepEqual(['対応', 'zebra', '3D', 'apple', 'Émigré', 'Banana'].sort(compareAz), ['apple', 'Banana', 'Émigré', 'zebra', '3D', '対応']);
assert.equal(load('vocab-view').vocabAzLetter('Émigré'), 'E', 'an accented letter files under its base letter');
assert.equal(load('vocab-view').vocabAzLetter('3D'), '#');

// Origins and deep roots from Wiktionary templates.
const ety = load('etymology');
const ne = load('notebook-etymology');
const chainOf = (wt) => ety.buildEtymology(`==English==\n===Etymology===\n${wt}\n`)?.chain;
assert.deepEqual(
  ne.etymonFromChain(chainOf('From {{inh|en|enm|edifice}}, from {{der|en|fro|edifice}}, from {{der|en|la|aedificium}}. {{root|en|ine-pro|*dʰeh₁-}}')),
  { origin: 'Latin', via: ['French'], roots: ['*dʰeh₁-'], sources: [['enm', 'edifice'], ['fro', 'edifice'], ['la', 'aedificium']] },
);
// The pages of the words a word came from, and the root such a page names.
assert.equal(ne.sourcePageTitle('la', 'attēstor'), 'attestor');
assert.equal(ne.sourcePageTitle('ang', 'ġyldan'), 'gyldan');
assert.equal(ne.sourcePageTitle('grc', 'σῠ́νᾰψῐς'), 'σύναψις');
assert.equal(ne.sourcePageTitle('gem-pro', '*gulþą'), 'Reconstruction:Proto-Germanic/gulþą');
assert.deepEqual(
  ne.rootsOnSourcePage('==Latin==\n===Etymology===\nFrom {{af|la|cerebrum}}.\n{{root|la|ine-pro|*ḱerh₂-}}\n==Italian==\n{{root|it|ine-pro|*wrong-}}\n', 'la'),
  ['*ḱerh₂-'],
  'the Latin section only',
);
assert.deepEqual(ne.rootsOnSourcePage('===Etymology===\nFrom {{inh|gem-pro|ine-pro|*ǵʰelh₃-}}.', 'gem-pro'), ['*ǵʰelh₃-']);
// A page of homographs: only the etymology that names the next older word counts, and none
// when that is not known. Middle English "foul" is both foul (from fūl) and fowl (from fugol).
{
  const foulPage = '==Middle English==\n===Etymology 1===\nFrom {{inh|enm|ang|fūl}}, from {{inh|enm|ine-pro|*puH-}}.\n====Adjective====\n# dirty\n===Etymology 2===\nFrom {{inh|enm|ang|fugol}}.\n====Noun====\n# bird\n';
  assert.deepEqual(ne.rootsOnSourcePage(foulPage, 'enm', 'fūl'), ['*puH-']);
  assert.deepEqual(ne.rootsOnSourcePage(foulPage, 'enm', 'fugol'), [], 'fowl does not take the root of foul');
  assert.deepEqual(ne.rootsOnSourcePage(foulPage, 'enm'), [], 'no older word: the homographs cannot be told apart');
  // A preposition is the first part of a compound; its root is not the word's (squash, allege).
  assert.deepEqual(ne.rootsOnSourcePage('==Latin==\n===Etymology===\nFrom {{inh|la|itc-pro|*eks}}, from {{inh|la|ine-pro|*h₁eǵʰs}}.\n===Preposition===\n# out of\n', 'la'), []);
  assert.deepEqual(ne.rootsOnSourcePage('==Latin==\n===Etymology===\n{{root|la|ine-pro|*ḱerh₂-}}\n===Noun===\n# brain\n', 'la'), ['*ḱerh₂-']);
  // Two words that reach one spelling from different older words are no family.
  const homographs = views.analyzeNotebook([{ id: 'f1', lemma: 'fowl' }, { id: 'f2', lemma: 'foul' }], () => null);
  const birds = {
    fowl: { origin: 'Old English', via: [], roots: [], sources: [['enm', 'foul'], ['ang', 'fugol'], ['gem-pro', '*fuglaz']] },
    foul: { origin: 'Old English', via: [], roots: [], sources: [['enm', 'foul'], ['ang', 'fūl'], ['gem-pro', '*fūlaz']] },
  };
  assert.deepEqual(views.sourceFamilies(homographs, (l) => birds[l] || null), []);
}
// Saved words from the same earlier word share its root, even when no spelled root shows it:
// the family is named after the oldest recorded word they share.
{
  const shared = views.analyzeNotebook([
    { id: 'c1', lemma: 'cortex' },
    { id: 'c2', lemma: 'cortical' },
    { id: 'g1', lemma: 'gilt' },
    { id: 'g2', lemma: 'gilded' },
    { id: 'x1', lemma: 'squash' },
    { id: 'x2', lemma: 'allege' },
  ], () => null);
  const src = {
    cortex: { origin: 'Latin', via: [], roots: [], sources: [['la', 'cortex']] },
    cortical: { origin: 'Latin', via: [], roots: [], sources: [['la-new', 'corticalis'], ['la', 'cortex']] },
    gilt: { origin: 'Old English', via: [], roots: [], sources: [['enm', 'gilden'], ['ang', 'gyldan'], ['gem-pro', '*gulþijaną']] },
    gilded: { origin: 'Old English', via: [], roots: [], sources: [['enm', 'gilden'], ['ang', 'ġyldan'], ['gem-pro', '*gulþijaną']] },
    squash: { origin: 'Latin', via: [], roots: [], sources: [['la', 'ex'], ['la', 'quassō']] },
    allege: { origin: 'Latin', via: [], roots: [], sources: [['la', 'ex'], ['la', 'lītigō']] },
  };
  const fams = views.sourceFamilies(shared, (l) => src[l] || null);
  assert.deepEqual(fams.map((f) => [f.label, f.origin, f.ids.length]), [['cortex', 'Latin', 2], ['gyldan', 'Old English', 2]], 'a shared prefix like "ex" is no family');
  assert.ok(views.familyGroupings(shared, (l) => src[l] || null).includes('root'));
  assert.match(views.familiesHtml(shared, 'root', { etymon: (l) => src[l] || null }), /<b>4<\/b> of 6 words grouped/);
}
assert.equal(ne.etymonFromChain(chainOf('{{inh|en|enm|chyrne}}, from {{inh|en|ang|ċyrn}}')).origin, 'Old English');
// The newer {{ety}} and {{etymon}} templates, and {{ubor}}.
assert.equal(ne.etymonFromChain(chainOf('{{ety|en|:bor|la:cortex<t:bark>|tree=1}}')).origin, 'Latin');
assert.equal(ne.etymonFromChain(chainOf('{{etymon|en|id=x|:ubor|fr:bouquet<id:bundle>}}')).origin, 'French');
assert.equal(ne.etymonFromChain(chainOf('An {{ubor|en|fr|arbitrage}}')).origin, 'French');
// Inflected and derived words are traced through their base word.
assert.equal(ne.baseWord('==English==\n# {{infl of|en|attenuate||ed-form}}'), 'attenuate');
assert.equal(ne.baseWord('==English==\n# {{plural of|en|berry}}'), 'berry');
assert.equal(ne.baseWord('==English==\n===Etymology===\n{{ety|en|:af|capacity|-or<id:-ator>}}\n'), 'capacity');
assert.equal(ne.rootGlossFromWikitext('# to [[grow]] [[old]]<ref>Starostin (1998). [http://x y]</ref>\n'), 'to grow old');
// Deep-root families and strata come from the traced data.
const etyFor = { inspect: { origin: 'Latin', via: [], roots: ['*spek-'] }, spectator: { origin: 'Latin', via: ['French'], roots: ['*spek-'] } };
const lookupEty = (l) => etyFor[l] || null;
assert.deepEqual(views.deepRootFamilies(a, lookupEty).map((f) => [f.label, f.ids.length]), [['*spek-', 2]]);
assert.ok(views.familyGroupings(a, lookupEty).includes('deep'));
const strata = views.originGroups(a, lookupEty);
assert.equal(strata[0].origin, 'Latin');
assert.match(views.familiesHtml(a, 'origin', { etymon: lookupEty }), /via French/);
assert.match(views.familiesHtml(a, 'root'), /Not in a family yet/);
// Every word named on a family tile opens its lookup, not only the chips in the open drawer.
assert.match(views.familiesHtml(a, 'root'), /<button type="button" class="nbv-fam__peekw" data-act="lookup" data-q="inspect">inspect<\/button>/);

// A typed daily goal: whole numbers from 1 to 999; empty or not a number is ignored.
assert.strictEqual(views.parseGoal('15'), 15);
assert.strictEqual(views.parseGoal(' 7.6 '), 8);
assert.strictEqual(views.parseGoal('0'), 1);
assert.strictEqual(views.parseGoal('5000'), 999);
assert.strictEqual(views.parseGoal(''), null);
assert.strictEqual(views.parseGoal('abc'), null);

// A repaint after tracing calls the trace again. With nothing new to fetch it must not call
// back, or the two loop forever without yielding (4.0.0 froze on a root with an empty gloss).
(async () => {
  const now = Date.now();
  const saved = new Map([['phevere.etymons.v1', JSON.stringify({
    inspect: { origin: 'Latin', via: [], roots: ['*spek-'], at: now, v: 2 },
    spectator: { origin: 'Latin', via: [], roots: ['*spek-'], at: now, v: 2 },
  })]]);
  ne.setEtymonStore({ get: (k) => saved.get(k) ?? null, set: (k, v) => saved.set(k, v) });
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    return { ok: true, text: async () => JSON.stringify({ query: { pages: [{ title: 'Reconstruction:Proto-Indo-European/spek-', revisions: [{ slots: { main: { content: '' } } }] }] } }) };
  };
  let paints = 0;
  const trace = () => views.traceNotebookFamilies(['inspect', 'spectator'], () => null, () => {
    paints += 1;
    if (paints < 50) trace();
  });
  trace();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(requests, 1, 'the empty gloss is fetched once');
  assert.equal(paints, 1, 'one repaint for the new gloss, then the trace stops');

  // A word whose own page names no root takes the root the page of the word it came from
  // names; words traced before version 2 are traced again once.
  const store2 = new Map([['phevere.etymons.v1', JSON.stringify({ cerebrate: { origin: 'Latin', via: [], roots: [], at: now } })]]);
  ne.setEtymonStore({ get: (k) => store2.get(k) ?? null, set: (k, v) => store2.set(k, v) });
  const pagesFor = {
    cerebrate: '==English==\n===Etymology===\nFrom {{der|en|la|cerebrum}} + {{suffix|en||ate}}.\n',
    cerebrum: '==English==\n===Etymology===\n{{bor|en|la|cerebrum}}\n==Latin==\n===Etymology===\n{{root|la|ine-pro|*ḱerh₂-}}\n',
  };
  const asked = [];
  globalThis.fetch = async (url) => {
    const titles = decodeURIComponent(String(url).split('&titles=')[1] || '').split('|');
    asked.push(titles);
    const pages = titles.map((t) => (pagesFor[t] ? { title: t, revisions: [{ slots: { main: { content: pagesFor[t] } } }] } : { title: t, missing: true }));
    return { ok: true, text: async () => JSON.stringify({ query: { pages } }) };
  };
  await ne.traceEtymons(['cerebrate']);
  assert.deepEqual(asked, [['cerebrate'], ['cerebrum']]);
  assert.deepEqual(ne.cachedEtymon('cerebrate').roots, ['*ḱerh₂-']);
  assert.deepEqual(ne.cachedEtymon('cerebrate').sources, [['la', 'cerebrum']]);
  assert.equal(await ne.traceEtymons(['cerebrate']), 0, 'traced once');

  // A run that stopped after the word's own page (saved with its earlier words, roots not yet
  // read) reads the earlier words' pages next time, and only those.
  const store3 = new Map([['phevere.etymons.v1', JSON.stringify({ attest: { origin: 'Latin', via: ['French'], roots: [], sources: [['frm', 'attester'], ['la', 'attēstor']], at: now, v: 2 } })]]);
  ne.setEtymonStore({ get: (k) => store3.get(k) ?? null, set: (k, v) => store3.set(k, v) });
  pagesFor.attester = '==Middle French==\n===Etymology===\nFrom {{inh|frm|la|attēstor}}.\n===Verb===\n# to attest\n';
  pagesFor.attestor = '==Latin==\n===Etymology===\nFrom {{af|la|ad-|testor}}.\n{{root|la|ine-pro|*steh₂-}}\n===Verb===\n# to bear witness\n';
  asked.length = 0;
  await ne.traceEtymons(['attest']);
  assert.deepEqual(asked, [['attester', 'attestor']]);
  assert.deepEqual(ne.cachedEtymon('attest').roots, ['*steh₂-']);
  asked.length = 0;
  await ne.traceEtymons(['attest']);
  assert.deepEqual(asked, [], 'read once');
  // Task 6 regressions: no nested interactive buttons in vocab-view, data-lang in families & map, map panel tabindex.
{
  const vv = load('vocab-view');
  const daEntries = [
    { id: 'v-da', lemma: 'give', sourceLang: 'da', definition: 'at overdrage', createdAt: now, updatedAt: now },
    { id: 'v-da2', lemma: 'givet', sourceLang: 'da', definition: 'given (Danish)', createdAt: now, updatedAt: now },
  ];
  const entryHtml = vv.vocabEntryHtml(daEntries[0], false, now);
  // role="button" sits on .vocab-row__main (sibling of .vocab-row__end), never wrapping nested <button> controls.
  assert.match(entryHtml, /<div class="vocab-entry__toggle">\s*<div class="vocab-row__main" data-act="nb-toggle"[^>]*role="button"/);
  const entryBtnInner = entryHtml.slice(entryHtml.indexOf('class="vocab-row__main"'), entryHtml.indexOf('class="vocab-row__end"'));
  assert.doesNotMatch(entryBtnInner, /<button/, 'no nested <button> inside vocab entry role="button"');
  assert.match(entryHtml, /data-act="nb-play" data-lemma="give" data-lang="da"/, 'vocab play button carries data-lang');
  const recentHtml = vv.recentListHtml([{ q: 'give', at: now }], () => daEntries[0], now);
  const recentBtnInner = recentHtml.slice(recentHtml.indexOf('class="vocab-row__main"'), recentHtml.indexOf('class="vocab-row__end"'));
  assert.doesNotMatch(recentBtnInner, /<button/, 'recent list has no nested buttons inside role="button"');
  assert.match(recentHtml, /data-act="lookup" data-q="give" data-lang="da"/, 'recent row carries data-lang');

  // Families & Map carry data-lang for homographs; Map focus panel has tabindex="-1".
  const homA = views.analyzeNotebook([
    { id: 'h1', lemma: 'spectator', sourceLang: 'da', definition: 'observer (da)' },
    { id: 'h2', lemma: 'inspect', sourceLang: 'da', definition: 'examine (da)' },
    { id: 'h3', lemma: 'inspector', sourceLang: 'da', definition: 'examiner (da)' },
  ]);
  const famH = views.familiesHtml(homA, 'root');
  assert.match(famH, /class="nbv-word"[^>]*data-act="lookup" data-q="inspect" data-lang="da"/, 'family wordChip carries data-lang');
  assert.match(famH, /class="nbv-fam__peekw" data-act="lookup" data-q="inspect" data-lang="da"/, 'family peek carries data-lang');
  const treeH = views.familiesHtml(homA, 'tree');
  assert.match(treeH, /class="nbv-tree__word[^"]*" data-act="lookup" data-q="inspect" data-lang="da"/, 'word tree carries data-lang');
  const mapH = views.mapHtml(homA, ['root']);
  assert.match(mapH, /<aside class="nbv-map__panel" data-map-panel tabindex="-1"/, 'map focus panel is focusable with tabindex="-1"');
  const mapD = views.notebookMapData(homA, ['root']);
  assert.equal(mapD.nodes.find((n) => n.id === 'h2')?.lg, 'da', 'map word node carries lookup language');

  // Card table scroll preservation: renderer must not call vertical scrollIntoView on #wbSwitch.
  const rendererSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer.ts'), 'utf8');
  assert.doesNotMatch(rendererSrc, /wb-scope\.is-active['"]\)?\?\.scrollIntoView\(/, 'renderer must scroll scope switcher horizontally without jumping .main-shell to top');

  // Flipped card back layout: source line & context must not shrink to a clipped sliver above Look up.
  const cardsCss = fs.readFileSync(path.join(coreDir, 'notebook-cards.css'), 'utf8');
  assert.match(cardsCss, /\.nbv-card__src\s*\{[^}]*flex:\s*0\s+0\s+auto/, '.nbv-card__src must have flex: 0 0 auto so long definition lists never crush it');
}

console.log('notebook-views: ok');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
