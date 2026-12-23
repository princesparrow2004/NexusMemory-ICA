import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [source, settings] = await Promise.all([
    readFile(new URL('../index.js', import.meta.url), 'utf8'),
    readFile(new URL('../settings.html', import.meta.url), 'utf8'),
]);

test('ICA avatar size maximum is 64px and the renderer uses the shared clamp', () => {
    assert.match(source, /const ICA_MAX_AVATAR_SIZE = 64;/);
    assert.match(source, /Math\.min\(ICA_MAX_AVATAR_SIZE, Math\.max\(ICA_MIN_AVATAR_SIZE, Math\.round\(n\)\)\)/);
    assert.match(source, /const avatarSize = clampIcaAvatarSize\(settings\.avatarSize\);/);
    assert.doesNotMatch(source, /Math\.min\(36, Math\.max\(18, Number\(settings\.avatarSize\)/);
});

test('ICA settings expose every avatar size from 18px through 64px', () => {
    for (let size = 18; size <= 64; size++) {
        assert.match(settings, new RegExp(`<option value="${size}">${size}px</option>`));
    }
});
