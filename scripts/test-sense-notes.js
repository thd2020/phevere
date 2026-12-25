/**
 * Grammar codes, usage labels, synonyms and collocations read from Wiktionary's wikitext
 * (packages/core/src/sense-notes.ts), their place in a sense (lexicon-parts.ts), the Phrases
 * section, the language switch, and sister-project boxes kept out of glosses (lookup-policy.ts).
 *
 * Run: node scripts/test-sense-notes.js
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

const {
  labelTemplateNotes, wikiSenseSections, alignSenseNotes, isGrammarLabel, glossOwnHtml, glossLabelMark,
  headNotes, extractInlineSenseNotes, kaikkiSenseNotes, extractKaikkiSense,
  isUmbrellaHeadingGloss, isExampleCoveredByCollocations, stripCollocationExamples,
} = load('sense-notes');
const { wikiInline } = load('morpheme-wiki');
const { stripSisterProjects, stripGlossText } = load('lookup-policy');
const { pruneGlossLinks } = load('text-links');
const { senseLabelLead, senseNotesHtml, posGrammarHtml, phrasesHtml, languageSwitchHtml, wordFamilyHtml, glossLanguage, splitByGlossLanguage } = load('lexicon-parts');
const { parseGcideCide, parseWordNetData, parseJmdictLine, parseFreedictTeiEntry } = load('offline-pack-parsers');
const { formOfGlossLemma, datamusePosOrder } = load('form-of');

// {{lb}} labels are joined and sorted as Wiktionary joins them: qualifiers glue to the next label.
assert.deepEqual(labelTemplateNotes(['countable', 'US', 'politics']), { grammar: ['countable'], labels: ['US', 'politics'] });
assert.deepEqual(labelTemplateNotes(['usually', 'uncountable']), { grammar: ['usually uncountable'], labels: [] });
assert.deepEqual(labelTemplateNotes(['chiefly', 'UK', 'informal']), { grammar: [], labels: ['chiefly UK', 'informal'] });
assert.deepEqual(labelTemplateNotes(['ambitransitive', 'obsolete']), { grammar: ['transitive', 'intransitive'], labels: ['obsolete'] });
assert.deepEqual(labelTemplateNotes(['tr', 'fig']), { grammar: ['transitive'], labels: ['figurative'] });
// Wiktionary keeps these apart: each shows as written, and trans is transgender.
assert.deepEqual(labelTemplateNotes(['figurative', 'figuratively', 'dialect', 'dialectal', 'trans']), { grammar: [], labels: ['figurative', 'figuratively', 'dialect', 'dialectal', 'trans'] });
assert.deepEqual(labelTemplateNotes(['of a person', '_', 'chiefly', 'archaic']), { grammar: [], labels: ['of a person chiefly archaic'] });
assert.deepEqual(
  labelTemplateNotes(['intransitive', 'with {{m|en|on}} or {{m|en|upon}}, [[formerly]] also with {{m|en|in}}']),
  { grammar: ['intransitive', 'with on or upon, formerly also with in'] , labels: [] },
  'a pattern label keeps its words and loses its markup',
);
assert.ok(isGrammarLabel('often in the plural'));
assert.deepEqual(labelTemplateNotes(['countable', 'and', 'uncountable']), { grammar: ['countable and uncountable'], labels: [] });
assert.deepEqual(
  labelTemplateNotes(['obsolete', 'except', 'historical']),
  { grammar: [], labels: ['obsolete except historical'] },
  '"except" glues mid-phrase like "and"/"or"',
);
assert.deepEqual(
  labelTemplateNotes(['obsolete', 'except', 'UK', 'dialectal']),
  { grammar: [], labels: ['obsolete except UK', 'dialectal'] },
);
assert.ok(!isGrammarLabel('law'));

// Wikitext of "proposition" and "rely" (2026-11-06, shortened): labels before the gloss, synonyms
// and collocations on the lines under it, countability on the headword line.
const wikitext = `==English==
{{wp|<dab>}}

===Etymology===
From {{inh|en|enm|proposicioun}}.

===Noun===
{{en-noun|~}}

# {{lb|en|uncountable}} The act of [[offering]] (an idea) for [[consideration]].
# {{lb|en|countable}} An [[idea]], [[plan]], or [[suggestion]] [[offer]]ed.
## {{lb|en|informal}} A suggestion of [[sexual intercourse]].
# {{wp}} {{lb|en|countable|logic}} The [[content]] of an [[assertion]] that may be taken as being [[true]] or [[false]]; {{lb|en|Aristotelian logic}} a [[predicate]] of a [[subject]].
#: {{ux|en|“Wiktionary is a good dictionary” is a '''proposition'''.}}
#: {{co|en|a tempting '''proposition'''}}
# A [[statement]] of [[religious]] [[doctrine]]; a [[creed]].

====Derived terms====
{{col|en|value proposition}}

===Verb===
{{en-verb}}

# {{lb|en|transitive|informal}} To make an [[offer]] or [[suggestion]] to (someone).
## {{lb|en|transitive|informal}} To make a suggestion of [[sexual intercourse]] to (someone).
##: {{synonyms|en|pass|come on to|hit on}}
#* {{quote-book|en|year=2001|passage=He '''propositioned''' her.}}

==French==

===Noun===
{{fr-noun|f}}

# {{lb|fr|grammar}} [[clause]]
`;
const sections = wikiSenseSections(wikitext, 'English');
assert.deepEqual(sections.map((s) => s.heading), ['Noun', 'Verb'], 'only parts of speech with senses, English only');
assert.deepEqual(sections[0].head, ['countable', 'uncountable'], '{{en-noun|~}}');
assert.deepEqual(sections[0].senses[3].notes, { grammar: ['countable'], labels: ['logic'], collocations: ['a tempting proposition'] }, 'a label later in the line labels a clause, not the sense');
assert.deepEqual(sections[1].senses[1].notes.synonyms, ['pass', 'come on to', 'hit on'], '"##:" belongs to the "##" sense');
assert.equal(sections[1].senses[0].notes.synonyms, undefined);
assert.deepEqual(wikiSenseSections(wikitext, 'French')[0].senses[0].notes, { labels: ['grammar'] });
assert.deepEqual(wikiSenseSections('==English==\n===Noun===\n{{en-noun|-}}\n# [[advice]]\n', 'English')[0].head, ['uncountable']);
assert.deepEqual(wikiSenseSections('==English==\n===Noun===\n{{en-noun|-|s}}\n# [[stuff]]\n', 'English')[0].head, ['usually uncountable']);
assert.deepEqual(wikiSenseSections('==English==\n===Noun===\n{{en-noun}}\n# [[dog]]\n', 'English')[0].head, ['countable']);

// The definitions API's glosses, in its order with its sub-senses flattened, meet the lines by
// their words; a gloss the wikitext lacks gets nothing and the next ones still match.
const glosses = [
  'The act of <a href="/wiki/offering">offering</a> (an idea) for <a href="/wiki/consideration">consideration</a>.',
  'An idea, plan, or suggestion offered.',
  'A gloss added to the page after its wikitext was read.',
  'A suggestion of sexual intercourse.',
  'The content of an assertion that may be taken as being true or false; a predicate of a subject.',
  'A statement of religious doctrine; a creed.',
];
const aligned = alignSenseNotes(sections[0].senses, glosses);
assert.deepEqual(aligned.map((n) => n && (n.grammar || n.labels || [])[0]), ['uncountable', 'countable', undefined, 'countable', 'countable', undefined]);
assert.deepEqual(aligned[3], { grammar: ['countable'], labels: ['informal'] }, "a sub-sense keeps its own labels and takes the grammar of the sense above it");

// "hold" heads groups of senses with {{lb|en|heading}}; "about" lists several collocations in one
// {{co}}, set apart by "&emsp;" (both 2026-11-06).
const holdText = `==English==
===Verb===
{{en-verb}}

# {{lb|en|heading}} Senses relating to grasping.
## {{lb|en|transitive}} To grasp.
## To contain.
##: {{co|en|walking '''about''';&emsp; rushing '''about''';&emsp; jumping '''about'''}}
`;
const holdSenses = wikiSenseSections(holdText, 'English')[0].senses;
assert.deepEqual(holdSenses.map((s) => s.notes.labels || []), [[], [], []], '"heading" is no usage label and is not passed down');
assert.equal(holdSenses[0].heading, true, '{{lb|en|heading}} marks structural heading sense');
assert.equal(holdSenses[1].heading, undefined);
assert.deepEqual(holdSenses[1].notes.grammar, ['transitive']);
assert.deepEqual(holdSenses[2].notes.collocations, ['walking about', 'rushing about', 'jumping about']);

// Sub-senses with their own domain label still inherit parent status labels (obsolete/archaic/historical/dated/rare).
const tinctureWiki = `==English==
===Noun===
{{en-noun|~}}

# {{lb|en|heading}} Scientific and alchemical senses.
# {{lb|en|obsolete|except|historical}} A colour or dye.
## {{lb|en|alchemy}} The quintessential spirit of a substance.
## {{lb|en|chemistry}} A volatile extract.
# {{lb|en|pharmacy}} An alcoholic extract of a drug.
#: {{co|en|'''tincture''' of iodine;&emsp; '''tincture''' of cannabis;&emsp; '''tincture''' of opium}}
`;
const tinctureSenses = wikiSenseSections(tinctureWiki, 'English')[0].senses;
assert.equal(tinctureSenses[0].heading, true);
assert.deepEqual(tinctureSenses[1].notes.labels, ['obsolete except historical']);
assert.deepEqual(
  tinctureSenses[2].notes.labels,
  ['obsolete except historical', 'alchemy'],
  'sub-sense with domain label inherits parent status label',
);
assert.deepEqual(tinctureSenses[3].notes.labels, ['obsolete except historical', 'chemistry']);
assert.deepEqual(tinctureSenses[4].notes.collocations, ['tincture of iodine', 'tincture of cannabis', 'tincture of opium']);

// Umbrella/non-gloss heading detection drops structural headings without touching real definitions.
assert.equal(isUmbrellaHeadingGloss('Scientific and alchemical senses.'), true);
assert.equal(isUmbrellaHeadingGloss('Senses relating to colour, dye, or pigment.'), true);
assert.equal(isUmbrellaHeadingGloss('Meanings relating to a wind instrument.'), true);
assert.equal(isUmbrellaHeadingGloss('Heraldic senses:'), true);
assert.equal(isUmbrellaHeadingGloss('To perceive through the senses.'), false);
assert.equal(isUmbrellaHeadingGloss('Relating to the five senses.'), false);
assert.equal(isUmbrellaHeadingGloss("A loss of one's senses."), false);
assert.equal(isUmbrellaHeadingGloss('Conveying multiple meanings.'), false);
assert.equal(isUmbrellaHeadingGloss('An alcoholic extract of a medicinal plant.'), false);

// Collocation-covered example stripping (tincture pharmacy sense duplication fix).
const tinctColls = ['tincture of iodine', 'tincture of cannabis', 'tincture of opium'];
assert.equal(
  isExampleCoveredByCollocations('<b>tincture</b> of iodine; <b>tincture</b> of cannabis; <b>tincture</b> of opium', tinctColls),
  true,
);
assert.equal(
  isExampleCoveredByCollocations('tincture of iodine', tinctColls),
  true,
);
assert.equal(
  isExampleCoveredByCollocations('Apply tincture of iodine to the wound.', tinctColls),
  false,
);
assert.deepEqual(
  stripCollocationExamples(
    ['<b>tincture</b> of iodine; <b>tincture</b> of cannabis; <b>tincture</b> of opium', 'Apply tincture of iodine to the wound.'],
    tinctColls,
  ),
  ['Apply tincture of iodine to the wound.'],
);
assert.equal(
  stripCollocationExamples(['tincture of iodine; tincture of cannabis; tincture of opium'], tinctColls),
  undefined,
);

// Kaikki collocation-tagged examples extract into sense.collocations.
const kaikkiCollNotes = extractKaikkiSense({
  tags: ['pharmacy'],
  examples: [
    { text: 'tincture of iodine; tincture of cannabis', tags: ['collocation'] },
    { text: 'He poured a drop of tincture.' },
  ],
});
assert.deepEqual(kaikkiCollNotes.collocations, ['tincture of iodine', 'tincture of cannabis']);

// Defensive deduplication in senseNotesHtml.
const notesDupHtml = senseNotesHtml({ collocations: ['tincture of iodine', 'Tincture of iodine', 'tincture of opium'] }, 'lookup', 'tincture');
assert.equal((notesDupHtml.match(/iodine/gi) || []).length, 1, 'duplicate collocations are deduplicated in HTML');

// A sense the API gives with its sub-senses nested in it ("go", 2026-11-06) matches its own line,
// not the sub-sense's: the sub-sense's words are cut before matching. The API keeps a
// usage-label-sense span where a label stood; moderate matches (< 0.85) that disagree with the
// mark are discarded, while exact/very strong matches (>= 0.85) survive an API-omitted span.
const goText = `==English==
===Verb===
{{en-verb}}

# To be authoritative, accepted, or valid:
## {{lb|en|intransitive}} Of an opinion or instruction, to have (final) [[authority]]; to be authoritative.
## {{lb|en|intransitive}} To be acceptable.
# {{lb|en|transitive}} To wear down.
# {{lb|en|transitive}} To move rapidly across open ground.
`;
const mark = '<span class="usage-label-sense" about="#mwt257" typeof="mw:Transclusion"></span> ';
const goApi = [
  'To be authoritative, accepted, or valid:\n<ol><li>' + mark + 'Of an opinion or instruction, to have (final) <a href="/wiki/authority">authority</a>; to be authoritative.</li><li>' + mark + 'To be acceptable.</li></ol>',
  mark + 'Of an opinion or instruction, to have (final) <a href="/wiki/authority">authority</a>; to be authoritative.',
  mark + 'To be acceptable.',
  'To wear down.',
  'To move rapidly across open ground and hills.',
];
assert.equal(glossOwnHtml(goApi[0]), 'To be authoritative, accepted, or valid:\n');
assert.deepEqual(goApi.map(glossLabelMark), [false, true, true, false, false]);
assert.ok(glossLabelMark('<span class="mw-empty-elt" about="#mwt88" typeof="mw:Transclusion"><link rel="mw:PageProp/Category" href="./Category:en:Birds"/></span>' + mark + 'A coward.'), 'an empty category span before the mark');
assert.ok(glossLabelMark('<style data-mw>.mw-parser-output .defdate{font-size:smaller}</style>' + mark + 'A coward.'), 'leading <style> before empty usage-label-sense');
assert.ok(glossLabelMark('<style data-mw>.x{}</style><span class="usage-label-sense">(<a>law</a>)</span> A claim.'), 'non-empty usage-label-sense after <style>');
const goSenses = wikiSenseSections(goText, 'English')[0].senses;
const goAligned = alignSenseNotes(goSenses, goApi.map((g) => stripGlossText(glossOwnHtml(g))), goApi.map(glossLabelMark));
assert.deepEqual(
  goAligned.map((n) => n && n.grammar),
  [undefined, ['intransitive'], ['intransitive'], ['transitive'], undefined],
  'exact match (>= 0.85) survives an omitted span; moderate match (< 0.85) with mismatched mark is still discarded',
);

// Sister-project boxes ({{wp}}, {{commons}}) come out by their class, whatever their words.
const box =
  '<div class="interproject-box sister-wikipedia sister-project noprint floatright" about="#mwt26" typeof="mw:Transclusion"><div style="float: left;" class="interproject-box-logo"><figure class="mw-halign-none" typeof="mw:File"><span><img src="//thumb.wikimedia.org/x.png" alt="" class="mw-file-element"></span><figcaption></figcaption></figure></div><div style="margin-left: 60px;">English <a rel="mw:WikiLink" href="/wiki/Wikipedia" title="Wikipedia">Wikipedia</a> has an article on:<div style="margin-left: 10px;"><b class="Latn" lang="en"><a href="https://en.wikipedia.org/wiki/proposition" class="extiw">proposition</a></b></div></div><span class="interProject"><a href="https://en.wikipedia.org/wiki/proposition" class="extiw">Wikipedia </a></span></div>';
const gloss = 'The <a rel="mw:WikiLink" href="/wiki/content" title="content">content</a> of an assertion.';
assert.equal(stripSisterProjects(box + ' ' + gloss), gloss);
assert.equal(stripGlossText(box + gloss), 'The content of an assertion.');
assert.equal(stripGlossText('<div class="sister-commons sister-project">Wikimedia Commons has media related to: <b>dog</b></div>A mammal.'), 'A mammal.');
assert.equal(pruneGlossLinks(box + gloss), 'The content of an assertion.', 'cached glosses lose the box when shown');
assert.equal(stripSisterProjects('<div class="sister-project">unclosed ' + gloss), '<div class="sister-project">unclosed ' + gloss, 'a box without its end leaves the gloss whole');
assert.equal(stripSisterProjects(gloss), gloss);

// A sense's lead: grammar in square brackets, upright, a pattern's words bold; labels in round ones.
assert.equal(
  senseLabelLead('To trust.', { grammar: ['intransitive', 'with on or upon'], labels: ['formal'] }),
  '<span class="sense-gram lx-nolink">[intransitive; with <b>on</b> or <b>upon</b>]</span> <span class="sense-label lx-nolink">(<i>formal</i>)</span> To trust.',
);
assert.equal(senseLabelLead('Advice.', { grammar: ['uncountable'] }, ['uncountable']), 'Advice.', 'a code the heading gives is not repeated');
assert.equal(
  senseLabelLead('(usually uncountable, politics) The capitalist class.'),
  '<span class="sense-gram lx-nolink">[usually uncountable]</span> <span class="sense-label lx-nolink">(<i>politics</i>)</span> The capitalist class.',
  "a source's own leading bracket is sorted the same way",
);
assert.equal(
  senseLabelLead('(business settings) The terms offered.', { grammar: ['countable'], labels: ['business settings'] }),
  '<span class="sense-gram lx-nolink">[countable]</span> <span class="sense-label lx-nolink">(<i>business settings</i>)</span> The terms offered.',
  'a bracket that repeats the notes shows once',
);
assert.equal(
  senseLabelLead('(with on or upon, formerly also with in) to trust.', { grammar: ['intransitive', 'with on or upon, formerly also with in'] }),
  '<span class="sense-gram lx-nolink">[intransitive; with <b>on</b> or <b>upon</b>, formerly also with <b>in</b>]</span> to trust.',
  'a repeated note with a comma of its own shows once',
);
assert.equal(senseLabelLead('The (main) city.'), 'The (main) city.', 'only a leading bracket is a label');
assert.equal(senseLabelLead('<b>x</b>', { labels: ['<script>'] }), '<span class="sense-label lx-nolink">(<i>&lt;script&gt;</i>)</span> <b>x</b>');

// Under a sense: synonyms and opposites link; a collocation sets the word bold.
const notes = senseNotesHtml({ synonyms: ['pass', 'hit on'], antonyms: ['refusal'], collocations: ['a tempting proposition'] }, 'lookup', 'proposition');
assert.match(notes, /Synonyms<\/span> <span[^>]*data-lookup="pass"/);
assert.match(notes, /Opposite<\/span>/);
assert.match(notes, /<b>proposition<\/b>/);
assert.equal(senseNotesHtml({}, 'act'), '');
assert.equal(senseNotesHtml({ synonyms: [] }, 'act'), '');

// The part of speech carries a code when every sense shares it, OR for countable+uncountable
// when no individual sense specifies its own countability (like alacrity, acrimony, hegemony).
assert.deepEqual(posGrammarHtml(['uncountable']), { html: '<span class="lx-poscode">[uncountable]</span>', hide: ['uncountable'] });
assert.deepEqual(posGrammarHtml(['countable', 'uncountable']), { html: '', hide: [] });
assert.deepEqual(posGrammarHtml(['countable', 'uncountable'], [['uncountable'], ['countable']]), { html: '', hide: [] }, 'proposition: per-sense countability stays on senses');
assert.deepEqual(
  posGrammarHtml(['countable', 'uncountable'], [undefined, undefined]),
  { html: '<span class="lx-poscode">[countable and uncountable]</span>', hide: ['countable', 'uncountable'] },
  'alacrity/acrimony/hegemony: renders [countable and uncountable] on POS heading when senses omit countability',
);
assert.deepEqual(posGrammarHtml(undefined), { html: '', hide: [] });

// Adjacent leading parenthetical groups (up to 3) and trailing bracket valency in senseLabelLead.
assert.equal(
  senseLabelLead('(transitive) (archaic) (law) To revoke a decree.'),
  '<span class="sense-gram lx-nolink">[transitive]</span> <span class="sense-label lx-nolink">(<i>archaic</i>, <i>law</i>)</span> To revoke a decree.',
);
assert.equal(
  senseLabelLead('Completely lacking or empty [(chiefly) with of].'),
  '<span class="sense-gram lx-nolink">[chiefly with <b>of</b>]</span> Completely lacking or empty.',
);

// Morpheme-wiki templateText coverage: U, cap, ucf, l-lite, m-lite, taxlink, vern, chem, math, defdate, +obj, +preo, +aux, ng, non-gloss.
assert.equal(wikiInline('{{U|en|the}} {{cap|quick}} {{ucf|fox}}'), 'The Quick Fox');
assert.equal(wikiInline('{{l-lite|en|bank}} and {{m-lite|en|banco}}'), 'bank and banco');
assert.equal(wikiInline('{{taxlink|Canis lupus|species}} ({{vern|gray wolf}})'), 'Canis lupus (gray wolf)');
assert.equal(wikiInline('Formula {{chem|H|2|O}} where {{math|x = 2}} {{defdate|from 16th c.}}'), 'Formula H2O where x = 2 [from 16th c.]');
assert.equal(wikiInline('Lacking {{+preo|en|of|q=chiefly}}'), 'Lacking [chiefly with of]');
assert.equal(wikiInline('To go {{+aux|de|sein}}'), 'To go [auxiliary sein]');
assert.equal(wikiInline('{{ng|Used to greet}} / {{non-gloss|Expressing joy}}'), 'Used to greet / Expressing joy');

// Expanded aliases, qualifiers, grammar labels, headNotes, trailing +obj/+preo/+aux, {{q}} routing, nymTerm cleanup.
assert.deepEqual(labelTemplateNotes(['vi', 'arch', 'hist', 'derog', 'vulg']), { grammar: ['intransitive'], labels: ['archaic', 'historical', 'derogatory', 'vulgar'] });
assert.deepEqual(labelTemplateNotes(['vt', 'not-comparable', 'in-plural', 'lit', 'metaph']), { grammar: ['transitive', 'not comparable', 'in the plural'], labels: ['literally', 'figurative'] });
assert.ok(isGrammarLabel('usually in the plural'));
assert.ok(isGrammarLabel('not generally comparable'));
assert.ok(isGrammarLabel('perfective'));
assert.ok(isGrammarLabel('masculine'));
assert.ok(isGrammarLabel('chiefly with of'));

assert.deepEqual(headNotes('{{en-noun|s|-}}\n# A sense.\n'), { grammar: ['usually countable'], labels: [] });
assert.deepEqual(headNotes('{{en-plural noun}}\n# A sense.\n'), { grammar: ['plural only'], labels: [] });
assert.deepEqual(headNotes('{{en-adj|-}}\n# A sense.\n'), { grammar: ['not comparable'], labels: [] });
assert.deepEqual(headNotes('{{en-adj|-,more}}\n# A sense.\n'), { grammar: ['not generally comparable'], labels: [] });
assert.deepEqual(headNotes('{{en-adv|-}}\n# A sense.\n'), { grammar: ['not comparable'], labels: [] });
assert.deepEqual(headNotes('{{en-verb}} {{tlb|en|transitive}}\n# To belittle.\n'), { grammar: ['transitive'], labels: [] });
assert.deepEqual(headNotes('{{en-adj}} {{tlb|en|obsolete}}\n# Strengthened.\n'), { grammar: [], labels: ['obsolete'] });
assert.deepEqual(headNotes('{{fr-noun|f}}\n# foo\n').grammar, ['feminine']);
assert.deepEqual(headNotes('{{de-noun|n,,^er}}\n# Haus\n').grammar, ['neuter']);
assert.deepEqual(headNotes('{{es-noun|m}}\n# perro\n').grammar, ['masculine']);
assert.deepEqual(headNotes('{{ru-verb|сде́лать|pf}}\n# to do\n').grammar, ['perfective']);

{
  const extraWiki = `==English==
===Adjective===
{{en-adj|-}} {{tlb|en|obsolete}}

# {{q|predicative}} Completely lacking or empty. {{+preo|en|of|q=chiefly}}
#: {{syn|en|counsel#Noun|mul:vacuus}}
`;
  const sec = wikiSenseSections(extraWiki, 'English')[0];
  assert.deepEqual(sec.head, ['not comparable']);
  assert.deepEqual(sec.headLabels, ['obsolete']);
  assert.deepEqual(sec.senses[0].notes.grammar, ['predicative', 'chiefly with of']);
  assert.deepEqual(sec.senses[0].notes.labels, ['obsolete']);
  assert.deepEqual(sec.senses[0].notes.synonyms, ['counsel', 'vacuus']);
  assert.equal(sec.senses[0].labelled, undefined, 'headLabels do not set inline labelled flag');
}

// extractInlineSenseNotes: extracts leading label groups & trailing valency, preserves prose parens.
assert.deepEqual(extractInlineSenseNotes('(transitive, law) (archaic) To revoke a decree. [with of]'), {
  meaning: 'To revoke a decree.',
  grammar: ['transitive', 'with of'],
  labels: ['law', 'archaic'],
});
assert.deepEqual(extractInlineSenseNotes('Completely lacking or empty [(chiefly) with of]'), {
  meaning: 'Completely lacking or empty',
  grammar: ['chiefly with of'],
  labels: [],
});
assert.deepEqual(extractInlineSenseNotes('(someone or something) To move forward.'), {
  meaning: '(someone or something) To move forward.',
  grammar: [],
  labels: [],
});
assert.deepEqual(extractInlineSenseNotes('(especially of a person) Cheerful and confident.'), {
  meaning: '(especially of a person) Cheerful and confident.',
  grammar: [],
  labels: [],
});

// kaikkiSenseNotes: structured grammar, labels, synonyms, antonyms, head_templates -> WikiPosSection[]
{
  const kaikkiSecs = kaikkiSenseNotes(
    [
      {
        lang_code: 'en',
        pos: 'verb',
        head_templates: [{ name: 'en-verb', args: {} }, { name: 'tlb', args: { 1: 'en', 2: 'transitive' } }],
        senses: [
          {
            glosses: ['To disparage or belittle someone.'],
            raw_glosses: ['(transitive, formal) To disparage or belittle someone. [with of]'],
            tags: ['formal', 'transitive'],
            topics: ['law'],
            raw_tags: ['chiefly UK'],
            synonyms: [{ word: 'disparage' }, { word: 'belittle' }],
            antonyms: [{ word: 'praise' }],
          },
        ],
      },
    ],
    'en',
  );
  assert.equal(kaikkiSecs.length, 1);
  assert.deepEqual(kaikkiSecs[0].head, ['transitive']);
  assert.deepEqual(kaikkiSecs[0].senses[0].notes, {
    grammar: ['transitive', 'with of'],
    labels: ['formal', 'law', 'chiefly UK'],
    synonyms: ['disparage', 'belittle'],
    antonyms: ['praise'],
  });
}

// Offline pack parsers: GCIDE transitivity/labels/stub-skip, WordNet adj syntax/verb frames, JMdict & FreeDict TEI extra
{
  const gcide = parseGcideCide(`
    <p><ent>Denigrate</ent><hw>Den"i*grate</hw>, <pos>v. t.</pos> <def>To blacken; to defame.</def></p>
    <p><ent>Silly</ent><hw>Sil"ly</hw>, <pos>a.</pos> <def><mark>Obs.</mark> Happy; blessed.</def></p>
    <p><ent>Sanguine</ent><hw>San"guine</hw>, <pos>n.</pos> <def><fld>(Her.)</fld> Blood-red tincture.</def></p>
    <p><ent>Squint</ent><hw>Squint</hw>, <pos>a. &amp; n.</pos> <def>a. &amp; n. from <er>Squint</er>, v.</def></p>
    <p><ent>May</ent><hw>Might</hw>, <pos>v.</pos> <def>imp. of <er>May</er> .</def></p>
  `);
  assert.equal(gcide.length, 3, 'pure GCIDE cross-ref stubs are skipped');
  assert.deepEqual(gcide[0].extra, { grammar: ['transitive'] });
  assert.deepEqual(gcide[1].extra, { labels: ['obsolete'] });
  assert.match(gcide[1].definition, /^\(obsolete\)/);
  assert.deepEqual(gcide[2].extra, { labels: ['heraldry'] });

  const wnAdj = parseWordNetData('00001740 00 a 01 tantamount(p) 0 000 | being essentially equal to something\n');
  assert.deepEqual(wnAdj[0].extra, { grammar: ['predicative'] });
  const wnVerb = parseWordNetData('00001740 29 v 01 obfuscate 0 000 02 + 08 00 + 11 00 | make obscure or unclear\n');
  assert.deepEqual(wnVerb[0].extra, { grammar: ['transitive'] });

  const jm = parseJmdictLine(
    '{"id":"1358280","kanji":[{"text":"食べる"}],"kana":[{"text":"たべる"}],"sense":[{"partOfSpeech":["v1","vt"],"field":["food"],"dialect":["ksb"],"misc":["col"],"gloss":[{"lang":"eng","text":"to eat"}]}]}',
  );
  assert.deepEqual(jm[0].extra, { grammar: ['transitive'], labels: ['food', 'Kansai', 'colloquial'] });

  const tei = parseFreedictTeiEntry(
    '<form><orth>Haus</orth></form><gramGrp><pos>n</pos><gen>n</gen></gramGrp><sense><usg type="dom">archit</usg><cit type="trans"><quote>house</quote></cit></sense>',
    'de',
  );
  assert.deepEqual(tei[0].extra, { grammar: ['neuter'], labels: ['archit'] });

  // GCIDE form-of recognition + Datamuse POS order helper
  assert.equal(formOfGlossLemma('a. & n. from Squint, v.'), 'squint');
  assert.equal(formOfGlossLemma('imp. of May .'), 'may');
  assert.equal(formOfGlossLemma('p. p. of Write.'), 'write');
  assert.equal(formOfGlossLemma('A kind of bird.'), null, 'ordinary prose must not match GCIDE stub');
  assert.deepEqual(datamusePosOrder({ word: 'ephemeral', tags: ['adj', 'n', 'ipa_pron:ɪˈfɛm.ə.ɹəl'] }), ['adjective', 'noun']);
}

// Phrases: phrasal verbs (the verb and its particles), idioms, the rest; the family leaves them out.
const family = [
  { relation: 'derived', items: [{ word: 'giver' }] },
  { relation: 'phrases', items: [{ word: 'give up' }, { word: 'give in' }, { word: 'give and take', label: 'idiom' }, { word: 'give way' }] },
];
const phrases = phrasesHtml(family, 'act', 'give', true);
assert.match(phrases, /Phrasal verbs<\/h4>\s*<p class="lx-words"><button[^>]*data-q="give up"/);
assert.match(phrases, /Idioms<\/h4>\s*<p class="lx-words"><button[^>]*data-q="give and take"/);
assert.match(phrases, /Other phrases<\/h4>\s*<p class="lx-words"><button[^>]*data-q="give way"/);
assert.doesNotMatch(phrasesHtml(family, 'act', 'give', false), /Phrasal verbs/, 'a word with no verb sense has no phrasal verbs');
assert.equal(phrasesHtml([{ relation: 'derived', items: [{ word: 'giver' }] }], 'act', 'give', true), '');
assert.doesNotMatch(wordFamilyHtml(family, 'act', { phrases: false }), /give up/);
assert.match(wordFamilyHtml(family, 'act'), /give up/, 'the family keeps phrases when asked to');

// Senses explained in Chinese stand apart from the English ones, each with its own sources.
{
  const en = { partOfSpeech: 'adjective', meaning: 'Weakened or worn out from age.', source: 'Free Dictionary API · Wiktionary' };
  const zh = { partOfSpeech: 'adjective', meaning: '老态龙钟的；破旧不堪的', source: 'Chinese Wiktionary' };
  const ja = { partOfSpeech: 'noun', meaning: 'ほうろう', source: 'Kaikki' };
  assert.equal(glossLanguage(zh), 'zh');
  assert.equal(glossLanguage({ meaning: 'enamel (牙釉质)', source: 'Kaikki' }), 'en', 'an English gloss naming a Chinese word stays English');
  assert.equal(glossLanguage(ja), 'ja');
  const split = splitByGlossLanguage([zh, en, ja]);
  assert.deepEqual(split.main, [en]);
  assert.deepEqual(split.other.map((g) => [g.lang, g.defs]), [['zh', [zh]], ['ja', [ja]]]);
  assert.deepEqual(splitByGlossLanguage([zh]).main, [zh], 'with no English sense nothing is split off');
}

// The language switch: English first, the rest in the page's order so a picked chip stays put,
// the language shown marked, the rest folded past seven with the shown one kept in view.
const langs = (n, current) =>
  ['en', 'fr', 'ia', 'it', 'la', 'de', 'es', 'nl', 'sv', 'da'].slice(0, n).map((code) => ({ code, name: code.toUpperCase(), ...(code === current ? { current: true } : {}) }));
const sw = languageSwitchHtml({ word: 'i.e.', languages: langs(5, 'it') }, 'lookup');
assert.deepEqual([...sw.matchAll(/>([A-Z]{2})</g)].map((m) => m[1]), ['EN', 'FR', 'IA', 'IT', 'LA']);
const folded = languageSwitchHtml({ word: 'a', languages: langs(10, 'da') }, 'act');
assert.deepEqual([...folded.split('<details')[0].matchAll(/>([A-Z]{2})</g)].map((m) => m[1]), ['EN', 'DA', 'FR', 'IA', 'IT', 'LA', 'DE'], 'a folded language shown comes into view');
assert.match(sw, /<span class="lx-lang is-current" aria-current="true">IT<\/span>/);
assert.match(sw, /data-lookup-lang="fr" data-q="i.e."/);
assert.match(languageSwitchHtml({ word: 'a', languages: langs(10, 'en') }, 'act'), /<summary class="lx-lang">\+3<\/summary>/);
assert.doesNotMatch(languageSwitchHtml({ word: 'a', languages: langs(10, 'en') }, 'act', { fold: false }), /summary/);
assert.match(languageSwitchHtml({ word: 'a', languages: langs(3, 'en') }, 'act'), /data-act="lookup-lang" data-q="a" data-lang="fr"/);
assert.equal(languageSwitchHtml({ word: 'dog', languages: langs(1, 'en') }, 'act'), '', 'one language needs no switch');

// A word opened in Danish from the switch reads the Danish section's family, never the English
// one: "give" in Danish showed "give up" and "giver" from the English section (2026-11-06).
const { buildWordFamily } = load('word-family');
const givePage = `==English==
===Verb===
# To transfer.
====Derived terms====
* [[give up]]
* [[giveaway]]

==Danish==
===Verb===
# to give
====Derived terms====
* [[afgive]]
`;
const words = (groups) => groups.flatMap((g) => g.items.map((i) => i.word));
assert.ok(words(buildWordFamily({ surface: 'give', wikitext: givePage, language: 'en', definitions: [] })).includes('give up'));
const danish = words(buildWordFamily({ surface: 'give', wikitext: givePage, language: 'da', definitions: [] }));
assert.ok(danish.includes('afgive') && !danish.includes('give up') && !danish.includes('giveaway'), danish.join(', '));
const swedish = words(buildWordFamily({ surface: 'give', wikitext: givePage, language: 'sv', definitions: [] }));
assert.ok(!swedish.includes('give up') && !swedish.includes('afgive'), 'a language the page has no section for gets no family from it');

// CJK word-family extraction must not leak template names (ja-r, l, der-top) or English glosses,
// and words already in `related` must not be repeated under `seeAlso`.
{
  const nekoPage = `==Japanese==
===Noun===
# cat
====Derived terms====
{{der-top|Derived terms}}
* {{ja-r|猫%背|ねこ%ぜ|[[hunchback]]}}
* {{l|ja|子猫|こねこ|kitten}}
* {{col3|ja|{{ja-r|野良猫|のらねこ|stray cat}}}}
* [[黒猫]] — [[black cat]]
{{der-bottom}}
====Related terms====
* {{ja-r|虎|とら|tiger}}
====See also====
* {{ja-r|虎|とら|tiger}}
* {{ja-r|犬|いぬ|dog}}
`;
  const fam = buildWordFamily({ surface: '猫', wikitext: nekoPage, language: 'ja', definitions: [] });
  const allWords = words(fam);
  assert.ok(allWords.includes('猫背') && allWords.includes('子猫') && allWords.includes('野良猫') && allWords.includes('黒猫'), `CJK terms extracted: ${allWords.join(', ')}`);
  for (const leak of ['ja-r', 'l', 'Derived terms', 'hunchback', 'kitten', 'stray cat', 'black cat', 'tiger', 'dog', 'ねこぜ', 'こねこ']) {
    assert.ok(!allWords.includes(leak), `must not leak "${leak}" into CJK word family (${allWords.join(', ')})`);
  }
  const relWords = (fam.find((g) => g.relation === 'related')?.items || []).map((i) => i.word);
  const seeWords = (fam.find((g) => g.relation === 'seeAlso')?.items || []).map((i) => i.word);
  assert.ok(relWords.includes('虎'), '虎 stays in related');
  assert.ok(!seeWords.includes('虎') && seeWords.includes('犬'), 'related terms are deduplicated out of seeAlso');
}

// A word book keeps spellings only, so an entry opened in another language whose spelling has an
// English entry (Danish "give") is not offered to one; a word with no English entry still is.
{
  const { canAddToWordBook } = load('vocab-payload');
  const langs = [{ code: 'en', name: 'English' }, { code: 'da', name: 'Danish', current: true }];
  assert.equal(canAddToWordBook({ detectedLanguage: 'da', languages: langs }), false);
  assert.equal(canAddToWordBook({ detectedLanguage: 'en', languages: [{ ...langs[0], current: true }, { code: 'da', name: 'Danish' }] }), true);
  assert.equal(canAddToWordBook({ detectedLanguage: 'fr', languages: [{ code: 'fr', name: 'French', current: true }, { code: 'it', name: 'Italian' }] }), true);
  assert.equal(canAddToWordBook({ detectedLanguage: 'fr' }), true);
}

console.log('sense notes ok: labels sorted into grammar and usage, matched to glosses, sister boxes dropped, phrases and languages shown');
