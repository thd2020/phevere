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
}

console.log('Etymology source grouping passed: authors, languages, full-text deduplication, serialization and rows about another word.');
