import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [source, settings] = await Promise.all([
    readFile(new URL('../index.js', import.meta.url), 'utf8'),
    readFile(new URL('../settings.html', import.meta.url), 'utf8'),
]);

test('ICA chat lock is keyed to the active SillyTavern chat and fails closed when locked chat identity is unavailable', () => {
    assert.match(source, /function getActiveIcaChatLockKey\(\)[\s\S]*?ctx\.chatId/);
    assert.match(source, /function isIcaAllowedInActiveChat\([\s\S]*?Boolean\(activeChatId && activeChatId === lockedChatId\)/);
});

test('ICA rendering and full-chat reprocessing respect the chat lock', () => {
    assert.match(source, /!isIcaAllowedInActiveChat\(settings\)/);
    assert.match(source, /!isIcaAllowedInActiveChat\(s\)/);
    assert.match(source, /if \(!settings\.enabled \|\| !isIcaAllowedInActiveChat\(settings\)\) \{ clearAllIcaDecorations\(\); return 0; \}/);
    assert.match(source, /const onChatChanged = \(\) => \{[\s\S]*?clearAllIcaDecorations\(\);[\s\S]*?isIcaAllowedInActiveChat\(s\)/);
});

test('ICA settings provide lock, unlock, and per-chat reset controls without deleting shared portraits', () => {
    for (const id of ['nm-ica-btn-lock-chat', 'nm-ica-btn-unlock-chat', 'nm-ica-btn-reset-chat']) {
        assert.ok(settings.includes(id), `missing UI control: ${id}`);
        assert.ok(source.includes(id), `missing click handler: ${id}`);
    }
    assert.match(source, /Saved character profiles and portraits were preserved/);
    assert.match(source, /settings\.chatLockId = ''/);
});
