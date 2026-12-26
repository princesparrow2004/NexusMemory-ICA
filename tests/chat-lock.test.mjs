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

test('per-chat reset deletes only the active chat metadata and its lock, preserving shared profiles and portraits', () => {
    for (const id of ['nm-ica-btn-lock-chat', 'nm-ica-btn-unlock-chat', 'nm-ica-btn-reset-chat']) {
        assert.ok(settings.includes(id), `missing UI control: ${id}`);
        assert.ok(source.includes(id), `missing click handler: ${id}`);
    }
    assert.match(source, /function resetIcaForCurrentChat\(\)[\s\S]*?delete metadata\.nexusMemoryICA/);
    assert.match(source, /if \(settings\.chatLockId === chatId\)[\s\S]*?settings\.chatLockId = ''/);
    assert.match(source, /Shared character profiles and portraits remain available to other chats/);
    assert.match(settings, /Shared character profiles and portraits are preserved/);
    assert.match(source, /if \(!chatId\)[\s\S]*?Cannot reset ICA for this chat/);
});

test('full ICA reset is separate, confirmation-gated, and removes the global settings backup', () => {
    assert.ok(settings.includes('nm-ica-btn-reset-all'));
    assert.ok(source.includes("t.closest?.('#nm-ica-btn-reset-all')"));
    assert.match(source, /function resetAllIcaData\(\)[\s\S]*?confirm\(/);
    assert.match(source, /delete extSettings\[ICA_MODULE_NAME\]/);
    assert.match(source, /localStorage\.removeItem\(ICA_LS_BACKUP_KEY\)/);
    assert.match(source, /uploaded portraits, alternate avatars, and ICA settings were deleted/);
});
