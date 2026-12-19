import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const js = readFileSync(new URL('../index.js', import.meta.url), 'utf8');

function extractFunction(source, name) {
  const startMatch = new RegExp('^function ' + name + '\\s*\\(', 'm').exec(source);
  assert.ok(startMatch, `function not found in production source: ${name}`);
  const start = startMatch.index;
  const rest = source.slice(start + startMatch[0].length);
  const nextMatch = /^(?:async\\s+)?function\\s+[A-Za-z_$][\\w$]*\\s*\\(/m.exec(rest);
  return source.slice(start, nextMatch ? start + startMatch[0].length + nextMatch.index : source.length);
}

function loadIcaFunctions(names, prelude = '') {
  const source = [
    prelude,
    ...names.map(name => extractFunction(js, name)),
    'globalThis.__api = {' + names.join(',') + '};'
  ].join('\\n');
  const context = vm.createContext({});
  vm.runInContext(source, context);
  return context.__api;
}

const normalize = loadIcaFunctions(['normalizeCharacterMatchKey']).normalizeCharacterMatchKey;
const zipParser = loadIcaFunctions(
  ['normalizeCharacterMatchKey', 'parseZipAssetFilename'],
  `const ICA_SUPPORTED_IMAGE_EXTS = new Set(['webp', 'png', 'jpg', 'jpeg']);
   const ICA_VARIANT_TAGS = ['intimacy', 'intimate', 'alt', 'nsfw', 'affection', 'romance', 'romantic', 'blush', 'lewd', 'spicy'];`
).parseZipAssetFilename;
const triggerApi = loadIcaFunctions(
  ['normalizeCharacterMatchKey', 'generateDefaultTriggersForCharacter', 'parseCommaList', 'getEffectiveTriggersForChar'],
).getEffectiveTriggersForChar;
const matcherApi = loadIcaFunctions(
  ['isWordCharAt', 'findAvatarMatchesInText'],
  'const ICA_WORD_CHAR_RE = /[\\p{L}\\p{N}_]/u;'
);

test('ZIP filename parser recognizes character names and alternate portraits', () => {
  const normal = zipParser('characters/Seraphine_Rothwell.webp');
  assert.equal(normal.validImage, true);
  assert.equal(normal.normalizedName, 'seraphine rothwell');
  assert.equal(normal.displayName, 'Seraphine Rothwell');
  assert.equal(normal.variant, 'default');

  const alternate = zipParser('ica/assets/characters/intimacy_Seraphine_Rothwell.png');
  assert.equal(alternate.validImage, true);
  assert.equal(alternate.normalizedName, 'seraphine rothwell');
  assert.equal(alternate.variant, 'alt');
});

test('ZIP filename parser rejects metadata and unsupported image formats', () => {
  assert.equal(zipParser('__MACOSX/._Seraphine.png').validImage, false);
  assert.equal(zipParser('Seraphine.gif').validImage, false);
  assert.equal(zipParser('.hidden.png').validImage, false);
});

test('ZIP filename parser identifies numbered duplicates without changing the character key', () => {
  const parsed = zipParser('Seraphine_Rothwell_2.webp');
  assert.equal(parsed.validImage, true);
  assert.equal(parsed.isNumberedDuplicate, true);
  assert.equal(parsed.duplicateIndex, 2);
  assert.equal(parsed.normalizedName, 'seraphine rothwell');
});

test('character trigger generation supports full names, first names, and custom aliases', () => {
  const triggers = triggerApi({ name: 'Seraphine Rothwell', aliases: 'The Prefect, Sera' });
  assert.deepEqual(
    Array.from(triggers, item => item.text),
    ['Seraphine Rothwell', 'Seraphine', 'The Prefect', 'Sera']
  );
});

test('name matcher prefers the longest match and enforces word boundaries', () => {
  const long = { text: 'Ann Marie', lowerText: 'ann marie', priority: 3 };
  const short = { text: 'Ann', lowerText: 'ann', priority: 2 };
  const matches = matcherApi.findAvatarMatchesInText(
    'Ann Marie spoke to Joanne, then Ann waved.',
    [short, long]
  );
  assert.deepEqual(
    Array.from(matches, item => item.matcher.text),
    ['Ann Marie', 'Ann']
  );
});

test('character-name normalization handles punctuation, underscores, and accents', () => {
  assert.equal(normalize('Élodie_Rose!'), 'élodie rose');
});
