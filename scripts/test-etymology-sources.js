/* Run: node scripts/test-etymology-sources.js */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../packages/core/src/etymology-sources.ts'), 'utf8');
const moduleFixture = { exports: {} };
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { module: moduleFixture, exports: moduleFixture.exports });
const { groupYoudaoEtymologies, sameHeadword, serializeEtymologySources } = moduleFixture.exports;
const prefix = 'An identical introduction that exceeds forty-eight characters. ';
const first = `${prefix}First explanation.`;
const second = `${prefix}A different explanation.`;
const groups = groupYoudaoEtymologies({
  zh: [
    { source: '童理民', desc: '词源学', value: first },
    { source: '童理民', desc: '词源学', value: second },
    { source: '童理民', desc: '词源，词源学', value: 'Third independent explanation.' },
    { source: '童理民', value: first.replaceAll(' ', '  ') },
    { source: '另一作者', value: first },
    { source: '有道', value: 'Youdao supplied explanation.' },
    { value: 'Another unattributed explanation.' },
    { source: '童理民', value: 'tiny' },
    null,
  ],
  en: [
    { source: 'wiktionary', value: 'From Middle English and Old French.' },
    { source: 'Wiktionary', value: 'From Middle English and Old French.' },
    { source: '童理民', value: 'An English contribution by the same author.' },
  ],
  fr: [{ source: 'Auteur', value: 'Une explication française.' }],
  invalid: { value: 'Not an entry array.' },
});
assert.equal(groups.length, 6);
assert.equal(groups[0].label, '童理民 · 中文');
assert.equal(groups[0].body, `${first}\n\n${second}\n\nThird independent explanation.`);
assert.equal(groups[1].label, '另一作者 · 中文');
assert.equal(groups[1].body, first, 'attribution must survive identical text from different authors');
assert.equal(groups[2].label, 'Youdao · 中文');
assert.equal(groups[2].body, 'Youdao supplied explanation.\n\nAnother unattributed explanation.');
assert.equal(groups[3].label, 'Wiktionary · English');
assert.equal(groups[3].body, 'From Middle English and Old French.');
assert.equal(groups[4].label, '童理民 · English');
assert.equal(groups[5].label, 'Auteur · fr');
const serialized = serializeEtymologySources(groups);
assert.equal(serialized.split('\n\n--- Alternative etymology ---\n\n').length, 6);
assert.ok(!serialized.includes('词源学'), 'headword gloss must not become source identity');
assert.ok(!serialized.includes('中文 2'));
for (const input of [undefined, null, [], {}, 'invalid']) {
  assert.equal(groupYoudaoEtymologies(input).length, 0);
  assert.equal(serializeEtymologySources(groupYoudaoEtymologies(input)), undefined);
}
// A row about another word is left out; accents and case do not make another word.
const named = groupYoudaoEtymologies({
  zh: [
    { source: '有道', word: 'cover', value: 'From Old French covrir, to cover.' },
    { source: '有道', word: 'Café', value: 'From French café, coffee house.' },
    { source: '童理民', value: 'A row that names no word stays.' },
  ],
}, 'cafe');
assert.equal(named.map((g) => g.body).join(' | '), 'From French café, coffee house. | A row that names no word stays.');
assert.ok(sameHeadword('café', 'cafe') && sameHeadword('Paris', 'paris') && sameHeadword("don’t", "don't"));
assert.ok(!sameHeadword('coverness', 'cover') && !sameHeadword('covers', 'cover') && !sameHeadword('octopi', 'octopus'));

// Etymology template parser (packages/core/src/etymology.ts): la-new, doublet/clipping/back-formation,
// empty-target {{m|la||Tīnctūra}}, inline {{glossary|noun}}, non-English sections, and PIE dedup.
{
  const etySource = fs.readFileSync(path.join(__dirname, '../packages/core/src/etymology.ts'), 'utf8');
  const etyMod = { exports: {} };
  vm.runInNewContext(ts.transpileModule(etySource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { module: etyMod, exports: etyMod.exports });
  const { buildEtymology, languageName } = etyMod.exports;

  assert.equal(languageName('la-new'), 'New Latin', 'la-new maps to New Latin (typo fixed)');

  const tinctEty = buildEtymology(`==English==
===Etymology===
{{root|en|ine-pro|*teng-}}
From {{inh|en|enm|tincture}}, from {{der|en|la||Tīnctūra}}, {{glossary|noun}} of action from {{m|la|tingō|t=to dye}}, from {{der|en|ine-pro|*teng-|t=to soak}}.
{{doublet|en|tainture|teinture|tinctura}}.
{{clipping|en|mathematics}}.
{{back-formation|en|editor}}.
`);
  assert.ok(tinctEty, 'parsed English etymology');
  assert.match(tinctEty.text, /Latin Tīnctūra/, '{{m|la||Tīnctūra}} / {{der|en|la||Tīnctūra}} falls back to alt term');
  assert.match(tinctEty.text, /\bnoun of action\b/, '{{glossary|noun}} renders its display text');
  assert.match(tinctEty.text, /Doublet of tainture, teinture, tinctura/, '{{doublet}} renders all terms with commas');
  assert.match(tinctEty.text, /Clipping of mathematics/, '{{clipping}} reads term from positional[1]');
  assert.match(tinctEty.text, /Back-formation from editor/, '{{back-formation}} reads term from positional[1]');
  const pieNodes = tinctEty.chain.filter((l) => l.languageCode === 'ine-pro' && l.term === '*teng-');
  assert.equal(pieNodes.length, 1, 'repeated PIE *teng- node is deduplicated');
  assert.equal(pieNodes[0].gloss, 'to soak', 'deduplicated PIE node preserves gloss');

  const mEmpty = buildEtymology(`==English==\n===Etymology===\nFrom {{m|la||Tīnctūra}}.\n`);
  assert.match(mEmpty.text, /Latin Tīnctūra/, '{{m|la||Tīnctūra}} falls back to positional[2]');

  // Non-English language section support.
  const multiLang = `==English==
===Etymology===
From {{bor|en|fr|bonjour}}.
==French==
===Etymology===
From {{af|fr|bon|jour}}.
==Latin==
===Etymology===
From {{der|la|itc-pro|*tengō}}.
`;
  const frEty = buildEtymology(multiLang, 'fr');
  assert.ok(frEty && /bon \+ jour/.test(frEty.text) && !/French bonjour/.test(frEty.text), 'French section etymology extracted');
  const laEty = buildEtymology(multiLang, 'la');
  assert.ok(laEty && /Proto-Italic \*tengō/.test(laEty.text), 'Latin section etymology extracted');

  // Solomon: hbo -> Biblical Hebrew, transliteration preserved, inline `from {{m}}` in chain,
  // parenthetical `(variant of {{m}})` excluded from chain.
  const solomonEty = buildEtymology(`==English==
===Etymology===
From {{bor|en|la|Solomōn}} (variant of {{m|la|Salomon}}), from {{der|en|grc|Σολομών}}, from {{der|en|hbo|שְׁלֹמֹה|tr=Šĕlōmō}}, from {{m|he|שָׁלוֹם|tr=šālōm|t=peace}}. {{dbt|en|Shlomo|Suleiman}}.
`);
  assert.ok(solomonEty, 'Solomon etymology parsed');
  assert.match(solomonEty.text, /Biblical Hebrew שְׁלֹמֹה \(Šĕlōmō\)/, 'hbo renders as Biblical Hebrew with transliteration');
  assert.match(solomonEty.text, /Hebrew שָׁלוֹם \(šālōm, “peace”\)/, 'Hebrew transliteration and gloss rendered together');
  assert.ok(!solomonEty.chain.some((l) => l.term === 'Salomon'), 'parenthetical variant excluded from chain');
  assert.ok(solomonEty.chain.some((l) => l.term === 'שָׁלוֹם' && l.transliteration === 'šālōm' && l.gloss === 'peace'), 'inline from {{m}} included in chain with transliteration and gloss');

  // ascetic: {{etymon|...|tree=1}} without text=+ does NOT duplicate prose, and `c. 1646` stays lowercase `c.`.
  const asceticEty = buildEtymology(`==English==
===Etymology===
{{etymon|en|:bor|la-med:asceticus<ety:der<grc:ἀσκητῐκός>>|tree=1}}
First use appears {{circa|1646}}. From {{bor|en|la-med|asceticus}}, from {{der|en|grc|ἀσκητικός}}, from {{m|grc|ἀσκητής|t=monk, hermit}}, from {{m|grc|ἀσκέω|t=to exercise}}.
`);
  assert.ok(asceticEty, 'ascetic etymology parsed');
  assert.equal((asceticEty.text.match(/Medieval Latin asceticus/g) || []).length, 1, '{{etymon|...|tree=1}} must not duplicate prose');
  assert.ok(asceticEty.text.includes('c. 1646.'), 'circa abbreviation preserved without false capitalization');
  assert.ok(asceticEty.chain.some((l) => l.term === 'ἀσκέω' && l.gloss === 'to exercise'), 'inline from {{m}} extends ascetic chain to ἀσκέω');

  // bank: [[File:...]] stripped cleanly, lng -> Lombardic, numbered Etymology sections keep headings.
  const bankEty = buildEtymology(`==English==
===Etymology 1===
[[File:Bank of England.jpg|thumb|The [[Bank of England]] in London.]]
{{etymon|en|id=institution|:der|frm:banque<id:bank>|tree=1}}
From {{inh|en|enm|banke}}, from {{der|en|lng|bank}}.
===Etymology 2===
From {{inh|en|enm|banke}}, from {{der|en|non|bakki}}.
`);
  assert.ok(bankEty, 'bank etymology parsed');
  assert.ok(!/thumb|Bank of England/i.test(bankEty.text), '[[File:...]] with nested links stripped completely');
  assert.match(bankEty.text, /Lombardic bank/, 'lng maps to Lombardic');
  assert.match(bankEty.text, /### Etymology 1[\s\S]*### Etymology 2/, 'multiple etymologies render structured headings');
  assert.equal(bankEty.chain[0].term, 'banke', 'prose chronological order beats leading {{etymon}}');

  // bear multi-root, serendipity {{coin}}, radar {{acronym}}, goodbye {{etymon}} non-ancestry.
  const bearEty = buildEtymology(`==English==\n===Etymology===\n{{root|en|ine-pro|*bʰer-|*ǵʰwer-}}\nFrom {{inh|en|enm|bere}}.\n`);
  const bearRoots = bearEty.chain.filter((l) => l.relation === 'root');
  assert.equal(bearRoots.length, 2, 'multi-root {{root}} emits both PIE roots');
  assert.equal(bearRoots[0].gloss, undefined, 'second root must not leak into first root gloss');

  const serendEty = buildEtymology(`==English==\n===Etymology===\n{{coin|en|Horace Walpole|in=1754}}.\n`);
  assert.match(serendEty.text, /Coined by Horace Walpole in 1754/, '{{coin}} renders author and year');

  const radarEty = buildEtymology(`==English==\n===Etymology===\n{{etymon|en|RADAR|tree=1}}\n{{acronym|en|radio detection and ranging}}.\n`);
  assert.match(radarEty.text, /Acronym of radio detection and ranging/, '{{acronym}} renders cleanly');
  assert.equal(radarEty.chain.length, 0, 'radar {{etymon|en|RADAR}} does not fabricate an ancestry chain');

  const goodbyeEty = buildEtymology(`==English==\n===Etymology===\n{{etymon|en|:from<conj:and>|God|be<id:is>|with<id:preposition>|you<id:pronoun>|:influence|good<id:positive>|tree=1}}\nContraction of {{m|en|God be with you}}.\n`);
  assert.equal(goodbyeEty.chain.length, 0, 'goodbye :from/:influence does not fabricate an ancestry chain');

  // quarrel Etymology 3: {{nb...|...|otherforms=1}} renders "[and other forms]" instead of dumping
  // its tooltip spelling list raw, repeated {{m}} mentions do not repeat the preceding language name,
  // display alt form wins over link target ({{m|la|queror|querī}}), and pos={{glossary|...}} cleans up.
  const quarrelEty = buildEtymology(`==English==
===Etymology 3===
{{PIE word|en|kʷetwóres}}{{root|en|ine-pro|*kʷet-}}
From {{inh|en|enm|quarrel|t=bolt for an arbalest}}{{nb...|quarel, quarele, quarell, quarelle|otherforms=1}}, from {{der|en|xno|quarel}}, {{m|xno|quarele}}, {{m|xno|quarrel}}, and {{der|en|fro|quarel}}, {{m|fro|carrel}}, from {{der|en|la|quadrum|t=a square}} + {{m|la|-ellus}} (variant of {{m|la|-ulus|pos={{glossary|suffix}} forming {{glossary|diminutive}} {{glossary|noun}}s}}). {{m|la|queror|querī|t=to complain}} is quoted{{nb...|omitted words}} here.
`);
  assert.ok(quarrelEty, 'quarrel etymology parsed');
  assert.ok(!/quarele,\s*quarell,\s*quarelle/.test(quarrelEty.text), '{{nb...}} tooltip spelling list must not leak into prose');
  assert.ok(quarrelEty.text.includes('(“bolt for an arbalest”) [and other forms],'), '{{nb...|...|otherforms=1}} renders as " [and other forms]"');
  assert.ok(quarrelEty.text.includes('Anglo-Norman quarel, quarele, quarrel,'), 'consecutive {{m}} mentions do not repeat Anglo-Norman');
  assert.ok(quarrelEty.text.includes('Old French quarel, carrel,'), 'consecutive {{m}} mentions do not repeat Old French');
  assert.ok(quarrelEty.text.includes('-ulus (suffix forming diminutive nouns)'), 'nested {{glossary}} inside pos= renders cleanly');
  assert.ok(quarrelEty.text.includes('querī (“to complain”)'), 'display alt overrides entry title in {{m|la|queror|querī}}');
  assert.ok(quarrelEty.text.includes('quoted […] here'), '{{nb...}} without otherforms renders as " […]"');

  // Youdao mirror suppression: drop Wiktionary · English when live Wiktionary succeeded, keep when absent.
  const { filterSerializedYoudaoEtymologies } = moduleFixture.exports;
  const ydSerial = serializeEtymologySources(groups);
  const pruned = filterSerializedYoudaoEtymologies(ydSerial, { hasWiktionary: true });
  assert.ok(!pruned.includes('[Wiktionary · English]'), 'Youdao Wiktionary mirror suppressed when live Wiktionary succeeded');
  assert.ok(pruned.includes('[童理民 · 中文]'), 'non-Wiktionary Youdao authors stay');
  const kept = filterSerializedYoudaoEtymologies(ydSerial, { hasWiktionary: false });
  assert.ok(kept.includes('[Wiktionary · English]'), 'Youdao Wiktionary mirror kept as fallback when live Wiktionary absent');

  // Shared rich renderer (packages/core/src/etymology-view.ts): paragraphs, abbreviations, blockquotes,
  // collapsible cognate lists, XSS safety, and linguistic `<` / `>` preservation.
  const textLinksSrc = fs.readFileSync(path.join(__dirname, '../packages/core/src/text-links.ts'), 'utf8');
  const textLinksMod = { exports: {} };
  vm.runInNewContext(ts.transpileModule(textLinksSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    module: textLinksMod,
    exports: textLinksMod.exports,
    require: (id) => (id === './etymology' ? etyMod.exports : id === './lookup-policy' ? { stripSisterProjects: (s) => s } : require(id)),
  });
  const viewSrc = fs.readFileSync(path.join(__dirname, '../packages/core/src/etymology-view.ts'), 'utf8');
  const viewMod = { exports: {} };
  vm.runInNewContext(ts.transpileModule(viewSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    module: viewMod,
    exports: viewMod.exports,
    require: (id) => (id === './etymology' ? etyMod.exports : id === './text-links' ? textLinksMod.exports : require(id)),
  });
  const { formatEtymologyBody, formatEtymologyChain } = viewMod.exports;

  const solHtml = formatEtymologyBody('### Solomon\n\nmasc. proper name, c. 1646, late 15c., derived from <i>shelomo</i> (see <a data-ref="amend">amend (v.)</a>).\n\n源自拉丁语，同源词见法语，来自古英语。\n\n> Quoted historical note.\n\n- Scots watter\n- Dutch water\n- German Wasser\n- Gothic watō');
  assert.ok(!/<p[^>]*>[^<]*masc\.<\/p>/i.test(solHtml), 'masc. must not trigger a paragraph/line break');
  assert.ok(!/<p[^>]*>[^<]*c\.<\/p>/i.test(solHtml), 'c. must not trigger a paragraph/line break');
  assert.ok(solHtml.includes('c. 1646'), 'dates like c. 1646 must survive rendering');
  assert.ok(solHtml.includes('late 15c.'), 'century abbreviations like late 15c. must survive rendering');
  assert.ok(solHtml.includes('derived from'), 'mid-sentence English keywords stay highlighted and intact');
  assert.ok(solHtml.includes('源自') && solHtml.includes('来自') && solHtml.includes('同源词'), 'CJK etymology keywords must survive rendering');
  assert.ok(solHtml.includes('<blockquote class="etymology-quote">'), 'blockquote renders semantically');
  assert.ok(solHtml.includes('<details class="etymology-details">'), '4+ cognates fold into <details>');
  assert.ok(solHtml.includes('data-lookup="amend"'), 'Etymonline cross-reference stays clickable');
  const arrowsEty = buildEtymology(`==English==\n===Etymology===\nFrom Latin foo < PIE *bar > English baz.\n`);
  assert.ok(arrowsEty && arrowsEty.text.includes('< PIE *bar >'), 'Wiktionary parser preserves linguistic < and > arrows');
  const xssHtml = formatEtymologyBody('A < B & <img src=x onerror=alert(1)> <script>alert(1)</script>');
  assert.ok(!xssHtml.includes('<script>') && !xssHtml.includes('<img'), 'unsafe HTML tags are strictly escaped');
  assert.ok(xssHtml.includes('&lt; B'), 'linguistic < arrows are preserved, not eaten as HTML');
  const longChain = Array.from({ length: 9 }, (_, i) => ({ relation: 'derived', languageCode: 'la', language: 'Latin', term: `step${i}` }))
    .concat([{ relation: 'root', languageCode: 'ine-pro', language: 'Proto-Indo-European', term: '*mend-', gloss: 'a very long gloss that exceeds thirty-two characters' }]);
  const chainHtml = formatEtymologyChain(longChain, 'mendicant', 'en');
  assert.ok(chainHtml.includes('*mend-'), 'PIE root is never clipped off by 8-node cap');
  assert.ok(chainHtml.includes('role="listitem"'), 'chain nodes have role="listitem"');
  assert.ok(chainHtml.includes('…'), 'long glosses truncate with ellipsis instead of disappearing');
}

console.log('Etymology source grouping passed: authors, languages, full-text deduplication, serialization and rows about another word.');
