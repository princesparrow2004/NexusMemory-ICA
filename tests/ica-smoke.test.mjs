import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../settings.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

test('standalone SillyTavern extension manifest and entry points are present', () => {
  assert.equal(manifest.display_name, 'NexusMemory ICA');
  assert.deepEqual(manifest.js, ['index.js']);
  assert.deepEqual(manifest.css, ['style.css']);
});

test('ICA keeps the original independent settings namespace and core controls', () => {
  for (const token of [
    "nexusMemoryInlineAvatars", 'ICA_DEFAULT_SETTINGS', 'displayFrequency',
    'messageScope', 'variantMode', 'intimacyKeywords', 'upsertIcaCharacter',
    'registerInlineAvatarEvents', 'CHARACTER_MESSAGE_RENDERED',
    'USER_MESSAGE_RENDERED', 'MESSAGE_UPDATED', 'CHAT_CHANGED'
  ]) assert.ok(js.includes(token), `missing ICA core token: ${token}`);
  for (const token of [
    'nm-ica-section', 'nm-ica-btn-scan-png', 'nm-ica-btn-pick-png',
    'nm-ica-btn-import-zip', 'nm-ica-btn-sync-chars', 'nm-ica-btn-reprocess'
  ]) assert.ok(html.includes(token), `missing settings control: ${token}`);
  for (const token of [
    'nm-ica-char-aliases', 'nm-ica-char-mode', 'nm-ica-char-action', 'nm-ica-char-vkw'
  ]) assert.ok(js.includes(token), `missing dynamically rendered character control: ${token}`);
});

test('ICA-only Scenario Importer manifests are read with safe path checks', () => {
  assert.ok(js.includes("entryByPath.get('ica/manifest.json')"));
  assert.ok(js.includes("['character_avatar', 'intimacy_portrait']"));
  assert.ok(js.includes("path.startsWith('ica/assets/')"));
  assert.ok(js.includes("part === '..'"));
  assert.ok(js.includes('manifestAsset'));
});

test('standalone module does not depend on Nexus Memory systems', () => {
  assert.doesNotMatch(js, /getChatMemory|setExtensionPrompt|loadWorldInfo|buildStoryScopeKey/);
  assert.ok(js.includes('uploadPersistentImage'));
  assert.ok(js.includes('nm_inline_avatars_backup'));
  assert.ok(css.includes('.nm-ica-wrap'));
  assert.ok(css.includes('.nm-ica-char-list'));
});
