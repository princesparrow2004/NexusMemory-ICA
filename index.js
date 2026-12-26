
import { eventSource, event_types, chat, chat_metadata, saveSettingsDebounced } from '../../../../script.js';
import { extension_settings, getContext, renderExtensionTemplateAsync } from '../../../extensions.js';

function isPlainObj(value) { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function deepClone(value) { try { return structuredClone(value); } catch { return JSON.parse(JSON.stringify(value)); } }
function deepMerge(target, source) {
    const out = isPlainObj(target) ? deepClone(target) : {};
    if (!isPlainObj(source)) return out;
    for (const key of Object.keys(source)) {
        const value = source[key];
        if (isPlainObj(value) && isPlainObj(out[key])) out[key] = deepMerge(out[key], value);
        else if (value !== undefined) out[key] = Array.isArray(value) ? deepClone(value) : value;
    }
    return out;
}
function uid(prefix = 'ica') { return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`; }
function escapeHtml(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function escapeRegex(value) { return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function textContainsTerm(haystack, term) {
    const value = String(term || '').trim().toLowerCase();
    if (!value || !haystack) return false;
    if (/^[a-z0-9_ ]+$/i.test(value)) {
        try { return new RegExp(`(^|[^a-z0-9_])${escapeRegex(value)}($|[^a-z0-9_])`, 'i').test(haystack); }
        catch { return String(haystack).includes(value); }
    }
    return String(haystack).includes(value);
}
function hashString(value) {
    let h = 2166136261;
    for (const ch of String(value || '')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16);
}
function getByPath(obj, path) { return String(path).split('.').reduce((v, k) => v?.[k], obj); }
function setByPath(obj, path, value) {
    const parts = String(path).split('.'); let target = obj;
    for (let i = 0; i < parts.length - 1; i++) { if (!isPlainObj(target[parts[i]])) target[parts[i]] = {}; target = target[parts[i]]; }
    target[parts[parts.length - 1]] = value;
}
function getActiveContext() { try { return getContext() || {}; } catch { return {}; } }
function getActiveChat() { const ctx = getActiveContext(); return Array.isArray(ctx.chat) ? ctx.chat : (Array.isArray(chat) ? chat : []); }
function getActiveExtensionSettings() { const ctx = getActiveContext(); return isPlainObj(ctx.extensionSettings) ? ctx.extensionSettings : extension_settings; }
function saveActiveSettings() { const ctx = getActiveContext(); if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced(); else saveSettingsDebounced(); }
function getEventSource() { const ctx = getActiveContext(); return ctx.eventSource || eventSource; }
function getEventTypes() { const ctx = getActiveContext(); return ctx.eventTypes || event_types; }
function getActiveGroup(ctx = getActiveContext()) { return ctx?.groupId && Array.isArray(ctx.groups) ? ctx.groups.find(group => group.id === ctx.groupId) || null : null; }
function getActiveIcaChatLockKey() {
    const ctx = getActiveContext();
    const chatId = String(ctx.chatId || '').trim();
    if (!chatId) return '';
    const groupId = String(ctx.groupId || '').trim();
    return groupId ? `group:${groupId}:chat:${chatId}` : `chat:${chatId}`;
}
function isIcaAllowedInActiveChat(settings = getInlineAvatarSettings()) {
    const lockedChatId = String(settings?.chatLockId || '').trim();
    if (!lockedChatId) return true;
    const activeChatId = getActiveIcaChatLockKey();
    return Boolean(activeChatId && activeChatId === lockedChatId);
}
function lockIcaToCurrentChat() {
    const chatId = getActiveIcaChatLockKey();
    if (!chatId) { setIcaStatus('Cannot lock ICA: SillyTavern has not identified an active chat yet.', true); return false; }
    const settings = getInlineAvatarSettings();
    settings.chatLockId = chatId;
    persistInlineAvatarSettings(false);
    invalidateIcaMatcherCache();
    clearAllIcaDecorations();
    if (settings.enabled) scheduleIcaReprocess({ force: true });
    syncIcaChatLockUI();
    setIcaStatus('ICA is now locked to this chat. Other chats will not receive ICA avatars.', false);
    return true;
}
function unlockIcaChatLock() {
    const settings = getInlineAvatarSettings();
    settings.chatLockId = '';
    persistInlineAvatarSettings(false);
    invalidateIcaMatcherCache();
    syncIcaChatLockUI();
    if (settings.enabled) scheduleIcaReprocess({ force: true });
    setIcaStatus('ICA chat lock removed. Global character profiles are available in all chats.', false);
}
function getActiveIcaChatMetadata() {
    const ctx = getActiveContext();
    if (isPlainObj(ctx.chatMetadata)) return ctx.chatMetadata;
    if (typeof chat_metadata !== 'undefined' && isPlainObj(chat_metadata)) return chat_metadata;
    return null;
}
function persistActiveIcaChatMetadata() {
    const ctx = getActiveContext();
    try {
        if (typeof ctx.saveMetadata === 'function') ctx.saveMetadata();
        else if (typeof saveMetadata === 'function') saveMetadata();
    } catch (err) { debugLog('ICA chat metadata save failed:', err?.message); }
}
function revokeIcaObjectUrls() {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        for (const url of icaRuntime.objectUrls) {
            try { URL.revokeObjectURL(url); } catch { /* ignore stale URLs */ }
        }
    }
    icaRuntime.objectUrls.clear();
}
function resetIcaForCurrentChat() {
    const chatId = getActiveIcaChatLockKey();
    if (!chatId) {
        setIcaStatus('Cannot reset ICA for this chat: SillyTavern has not identified an active chat.', true);
        return false;
    }
    clearPendingIcaAsync();
    clearAllIcaDecorations();
    invalidateIcaMatcherCache();

    // Chat-owned ICA state is stored in chat metadata, never in the shared
    // extension settings or the global portrait asset store.
    const metadata = getActiveIcaChatMetadata();
    if (metadata) {
        delete metadata.nexusMemoryICA;
        persistActiveIcaChatMetadata();
    }

    const settings = getInlineAvatarSettings();
    if (settings.chatLockId === chatId) {
        settings.chatLockId = '';
        persistInlineAvatarSettings(false);
    }
    syncIcaChatLockUI();
    setIcaStatus('Reset ICA for this chat: deleted its saved chat-specific ICA data, cleared its decorations and removed its chat lock. Shared character profiles and portraits remain available to other chats.', false);
    return true;
}
function resetAllIcaData() {
    const confirmed = typeof confirm === 'function'
        ? confirm('Reset ALL ICA data? This permanently deletes every character profile, alias, uploaded portrait, alternate avatar, and ICA setting for all chats.')
        : false;
    if (!confirmed) return false;

    clearPendingIcaAsync();
    clearAllIcaDecorations();
    revokeIcaObjectUrls();
    invalidateIcaMatcherCache();

    const extSettings = getActiveExtensionSettings();
    delete extSettings[ICA_MODULE_NAME];
    try { localStorage.removeItem(ICA_LS_BACKUP_KEY); } catch (err) { debugLog('ICA localStorage backup removal failed:', err?.message); }

    const defaults = deepMerge({}, ICA_DEFAULT_SETTINGS);
    extSettings[ICA_MODULE_NAME] = defaults;
    saveActiveSettings();
    syncIcaChatLockUI();
    renderInlineAvatarManagerUI();
    setIcaStatus('All ICA data was reset. Character profiles, aliases, uploaded portraits, alternate avatars, and ICA settings were deleted.', false);
    return true;
}
function syncIcaChatLockUI() {
    if (typeof document === 'undefined') return;
    const status = document.getElementById('nm-ica-chat-lock-status');
    if (!status) return;
    const settings = getInlineAvatarSettings();
    const activeChatId = getActiveIcaChatLockKey();
    const lockedChatId = String(settings.chatLockId || '').trim();
    if (!lockedChatId) status.textContent = 'Not locked — ICA can run in every chat.';
    else if (activeChatId && activeChatId === lockedChatId) status.textContent = 'Locked to this chat — ICA is hidden in every other chat.';
    else status.textContent = 'Locked to a different chat — ICA is disabled in this chat.';
}
function getStHeaders(extra = {}) {
    try { const fn = getActiveContext().getRequestHeaders; if (typeof fn === 'function') return { ...fn(), ...extra }; } catch {}
    return { 'Content-Type': 'application/json', ...extra };
}
function sanitizeWorldInfoName(value) { return String(value || '').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim(); }
function debugLog(...args) { console.warn('[NexusMemory ICA]', ...args); }


// Ported from the original Nexus Memory V4 ICA module; independent of its memory systems.
const ICA_MODULE_NAME = 'nexusMemoryInlineAvatars';
const ICA_LS_BACKUP_KEY = 'nm_inline_avatars_backup';
const ICA_WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
const ICA_SUPPORTED_IMAGE_EXTS = new Set(['webp', 'png', 'jpg', 'jpeg']);
const ICA_VARIANT_TAGS = ['intimacy', 'intimate', 'alt', 'nsfw', 'affection', 'romance', 'romantic', 'blush', 'lewd', 'spicy'];
const ICA_MAX_INLINE_DATA_URL_LEN = 65536;
const ICA_MIN_AVATAR_SIZE = 18;
const ICA_MAX_AVATAR_SIZE = 64;
const ICA_DEFAULT_AVATAR_SIZE = 36;

const ICA_DEFAULT_SETTINGS = {
    enabled: true,
    displayFrequency: 'every',
    messageScope: 'both',
    variantMode: 'default',
    avatarSize: 22,
    badgeShape: 'circle',
    autoScanPngCard: false,
    intimacyKeywords: 'kiss, embrace, blush, intimate, intimacy, caress, whisper, heartbeat, love, affection, tender, cuddle, hold hands, romantic, seduce, moan, breathlessly',
    characters: {},
    uploadedAssets: {},
    chatLockId: '',
};

const icaRuntime = {
    eventsRegistered: false,
    handlers: null,
    observers: [],
    pendingTimers: new Set(),
    pendingRafs: new Set(),
    objectUrls: new Set(),
    pendingZipAssets: [],
    pendingUploadTarget: null,
    statusMsg: '',
    statusIsError: false,
    lastAutoScannedKey: '',
    matcherCache: null,
    matcherCacheSig: '',
    sceneCtxCache: null,
    sceneCtxKey: '',
};

function readIcaLocalBackup() {
    try { const raw = localStorage.getItem(ICA_LS_BACKUP_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function writeIcaLocalBackup(data) {
    try { localStorage.setItem(ICA_LS_BACKUP_KEY, JSON.stringify(data)); } catch (err) { debugLog('ICA localStorage backup write failed:', err?.message); }
}

function clampIcaAvatarSize(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return ICA_DEFAULT_AVATAR_SIZE;
    return Math.min(ICA_MAX_AVATAR_SIZE, Math.max(ICA_MIN_AVATAR_SIZE, Math.round(n)));
}

function applyIcaAvatarSizeToDom(size) {
    const px = clampIcaAvatarSize(size);
    if (typeof document === 'undefined') return px;
    try {
        document.documentElement?.style?.setProperty('--nm-ica-avatar-size', `${px}px`);
        const root = document.getElementById('chat') || document;
        const avatars = root?.querySelectorAll?.('.nm-ica-avatar');
        if (avatars) {
            avatars.forEach(img => {
                img.style.width = `${px}px`;
                img.style.height = `${px}px`;
            });
        }
    } catch { /* ignore DOM sizing failures */ }
    return px;
}

function pruneIcaSecondaryCharacterDuplicates(characters) {
    if (!isPlainObj(characters)) return false;
    let changed = false;
    const normalize = value => normalizeCharacterMatchKey(String(value || '').replace(/^(?:(?:intimacy|alternate|secondary|alt)[ _-]+)+/i, ''));
    const safeAliases = values => [...new Set((Array.isArray(values) ? values : String(values || '').split(/[,;]/))
        .map(value => String(value || '').trim())
        .filter(value => value && !/^(?:(?:intimacy|intimate|alternate|secondary|alt)(?:[ _-]+|$))/i.test(value)))];
    for (const [duplicateId, duplicate] of Object.entries({ ...characters })) {
        if (!isPlainObj(duplicate)) continue;
        const cleanName = String(duplicate.name || '').normalize('NFKC').trim()
            .replace(/^(?:(?:intimacy|alternate|secondary|alt)[ _-]+)+/i, '').replace(/\s+/g, ' ').trim();
        if (!cleanName || cleanName === String(duplicate.name || '').trim()) continue;
        const target = Object.entries(characters).find(([id, entry]) => id !== duplicateId && normalize(entry?.name) === normalize(cleanName));
        if (target) {
            const base = target[1];
            const secondary = duplicate.altAvatar?.url ? duplicate.altAvatar : duplicate.defaultAvatar?.url ? duplicate.defaultAvatar : null;
            if (secondary && !base.altAvatar?.url) base.altAvatar = { ...secondary };
            base.aliases = safeAliases([
                ...(Array.isArray(base.aliases) ? base.aliases : String(base.aliases || '').split(/[,;]/)),
                ...(Array.isArray(duplicate.aliases) ? duplicate.aliases : String(duplicate.aliases || '').split(/[,;]/))
            ]).filter(value => normalize(value) !== normalize(duplicate.name));
            delete characters[duplicateId];
        } else {
            duplicate.name = cleanName;
            duplicate.aliases = safeAliases(duplicate.aliases);
            if (duplicate.defaultAvatar?.url && !duplicate.altAvatar?.url) {
                duplicate.altAvatar = { ...duplicate.defaultAvatar };
                duplicate.defaultAvatar = null;
            }
        }
        changed = true;
    }
    return changed;
}

function hydrateInlineAvatarSettings() {
    const extSettings = getActiveExtensionSettings();
    const existing = extSettings[ICA_MODULE_NAME];
    const backup = readIcaLocalBackup();
    const merged = deepMerge(deepMerge(ICA_DEFAULT_SETTINGS, isPlainObj(backup) ? backup : {}), isPlainObj(existing) ? existing : {});
    if (!isPlainObj(merged.characters)) merged.characters = {};
    if (!isPlainObj(merged.uploadedAssets)) merged.uploadedAssets = {};
    if (merged.avatarSizeUserSet !== true && Number(merged.avatarSize) === 22) {
        merged.avatarSize = ICA_DEFAULT_AVATAR_SIZE;
    }
    if (typeof merged.avatarSizeUserSet !== 'boolean') merged.avatarSizeUserSet = false;
    merged.avatarSize = clampIcaAvatarSize(merged.avatarSize);
    pruneIcaSecondaryCharacterDuplicates(merged.characters);
    extSettings[ICA_MODULE_NAME] = merged;
    writeIcaLocalBackup(merged);
    return merged;
}
function getInlineAvatarSettings() {
    const extSettings = getActiveExtensionSettings();
    const settings = isPlainObj(extSettings[ICA_MODULE_NAME]) ? extSettings[ICA_MODULE_NAME] : hydrateInlineAvatarSettings();
    if (pruneIcaSecondaryCharacterDuplicates(settings.characters)) {
        extSettings[ICA_MODULE_NAME] = settings;
        writeIcaLocalBackup(settings);
        saveActiveSettings();
    }
    return settings;
}
function persistInlineAvatarSettings(showMsg = false) {
    const s = getInlineAvatarSettings();
    getActiveExtensionSettings()[ICA_MODULE_NAME] = s;
    writeIcaLocalBackup(s);
    saveActiveSettings();
    if (showMsg) setIcaStatus('Inline avatar settings saved.', false);
}
function setIcaStatus(msg, isError = false) {
    icaRuntime.statusMsg = String(msg || '');
    icaRuntime.statusIsError = Boolean(isError);
    if (typeof document === 'undefined') return;
    const box = document.getElementById('nm-ica-status');
    const txt = document.getElementById('nm-ica-status-text');
    if (box && txt) {
        txt.textContent = icaRuntime.statusMsg;
        box.classList.remove('nm-banner-success', 'nm-banner-error');
        box.classList.add(isError ? 'nm-banner-error' : 'nm-banner-success');
        box.style.display = icaRuntime.statusMsg ? 'flex' : 'none';
    }
}
function clearIcaStatus() {
    icaRuntime.statusMsg = '';
    icaRuntime.statusIsError = false;
    if (typeof document === 'undefined') return;
    const box = document.getElementById('nm-ica-status');
    if (box) box.style.display = 'none';
}

function normalizeCharacterMatchKey(name) {
    return String(name || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();
}
function generateDefaultTriggersForCharacter(name) {
    const clean = String(name || '').replace(/\s+/g, ' ').trim();
    if (!clean) return { full: '', first: '', last: '' };
    const tokens = clean.split(/\s+/).filter(Boolean);
    const full = clean;
    const first = (tokens.length >= 2 && tokens[0].length >= 2) ? tokens[0] : '';
    const lastCand = tokens.length >= 2 ? tokens[tokens.length - 1] : '';
    const last = (lastCand.length >= 2 && lastCand.toLowerCase() !== first.toLowerCase() && lastCand.toLowerCase() !== full.toLowerCase()) ? lastCand : '';
    return { full, first, last };
}
function parseCommaList(raw) {
    return String(raw || '').split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
}

function getEffectiveTriggersForChar(charEntry) {
    if (!charEntry || charEntry.matchMode === 'disabled') return [];
    const mode = charEntry.matchMode || 'default';
    const { full, first, last } = generateDefaultTriggersForCharacter(charEntry.name || '');
    const customAliases = parseCommaList(charEntry.aliases || '');
    const map = new Map();
    const addTrig = (text, source, priority) => {
        const clean = String(text || '').trim();
        if (!clean) return;
        const key = clean.toLowerCase();
        const prev = map.get(key);
        if (!prev || priority > prev.priority) map.set(key, { text: clean, lowerText: key, source, priority });
    };
    if (mode === 'custom_only') {
        for (const a of customAliases) addTrig(a, 'custom', 4);
    } else {
        if (mode === 'include_last' && last) addTrig(last, 'last', 1);
        if (first) addTrig(first, 'first', 2);
        if (full) addTrig(full, 'full', 3);
        for (const a of customAliases) addTrig(a, 'custom', 4);
    }
    return [...map.values()];
}

function isWordCharAt(str, idx) {
    return Boolean(str && idx >= 0 && idx < str.length && ICA_WORD_CHAR_RE.test(str[idx]));
}

function buildCompiledAvatarMatchers(icaSettings, contextInfo = {}) {
    const charsObj = isPlainObj(icaSettings?.characters) ? icaSettings.characters : {};
    const toLowerSet = s => (s instanceof Set ? new Set([...s].map(x => String(x || '').toLowerCase())) : new Set());
    const activeSet = toLowerSet(contextInfo.activeCharNames);
    const sceneSet = toLowerSet(contextInfo.sceneCharNames);
    const displayFrequency = icaSettings?.displayFrequency || 'every';
    const byLowerTrigger = new Map();

    for (const [charId, entry] of Object.entries(charsObj)) {
        if (!entry || entry.matchMode === 'disabled' || (!entry.defaultAvatar?.url && !entry.altAvatar?.url)) continue;
        const normName = String(entry.name || '').trim().toLowerCase();
        const aliasesLower = parseCommaList(entry.aliases || '').map(a => a.toLowerCase());
        const isInActiveChat = activeSet.has(normName) || aliasesLower.some(a => activeSet.has(a));
        const isInScene = isInActiveChat || sceneSet.has(normName) || aliasesLower.some(a => sceneSet.has(a));
        if (displayFrequency === 'active_scene' && (sceneSet.size > 0 || activeSet.size > 0) && !isInScene) continue;
        for (const trig of getEffectiveTriggersForChar(entry)) {
            const list = byLowerTrigger.get(trig.lowerText) || [];
            list.push({ charId, charEntry: entry, ...trig, isInActiveChat });
            byLowerTrigger.set(trig.lowerText, list);
        }
    }

    const compiled = [];
    for (const candidates of byLowerTrigger.values()) {
        if (candidates.length === 1) { compiled.push(candidates[0]); continue; }
        const maxPrio = Math.max(...candidates.map(c => c.priority));
        let top = candidates.filter(c => c.priority === maxPrio);
        if (top.length > 1) {
            const activeTop = top.filter(c => c.isInActiveChat);
            if (activeTop.length >= 1) top = activeTop;
        }
        if (top.length === 1 || top[0].source === 'custom' || top[0].source === 'full') compiled.push(top[0]);
    }
    compiled.sort((a, b) => (b.text.length - a.text.length) || (b.priority - a.priority) || a.lowerText.localeCompare(b.lowerText));
    return compiled;
}

function findAvatarMatchesInText(text, compiledMatchers) {
    const raw = String(text || '');
    if (!raw || !Array.isArray(compiledMatchers) || !compiledMatchers.length) return [];
    const lower = raw.toLowerCase();
    const candidates = [];
    for (const matcher of compiledMatchers) {
        const needle = matcher.lowerText;
        if (!needle) continue;
        const nLen = needle.length;
        const startsWord = isWordCharAt(needle, 0);
        const endsWord = isWordCharAt(needle, nLen - 1);
        let from = 0;
        while (from <= lower.length - nLen) {
            const idx = lower.indexOf(needle, from);
            if (idx < 0) break;
            const end = idx + nLen;
            if ((!startsWord || !isWordCharAt(raw, idx - 1)) && (!endsWord || !isWordCharAt(raw, end))) {
                candidates.push({ start: idx, end, length: nLen, priority: matcher.priority || 0, matcher });
            }
            from = idx + 1;
        }
    }
    if (!candidates.length) return [];
    candidates.sort((a, b) => (b.length - a.length) || (b.priority - a.priority) || (a.start - b.start));
    const accepted = [];
    for (const cand of candidates) {
        if (!accepted.some(acc => !(cand.end <= acc.start || cand.start >= acc.end))) accepted.push(cand);
    }
    return accepted.sort((a, b) => a.start - b.start);
}

function getCharacterMoodStateText(charName) {
    // Optional compatibility only: if Nexus Memory metadata is present, its state text can
    // enrich automatic portrait switching. ICA does not require or create that metadata.
    try {
        const metadata = getActiveContext().chatMetadata || chat_metadata || {};
        const states = metadata?.nexusMemory?.tiers?.states;
        if (!Array.isArray(states) || !charName) return '';
        const target = String(charName).trim().toLowerCase();
        return states
            .filter(st => {
                const character = String(st?.character || '').trim().toLowerCase();
                return character && (character === target || target.startsWith(character + ' ') || character.startsWith(target + ' '));
            })
            .map(st => [st.mood, st.status, st.relationships, st.content].filter(Boolean).join(' '))
            .join(' ');
    } catch { return ''; }
}

function resolveAvatarForMatch(charEntry, matchContext = {}, icaSettings = {}) {
    const defaultUrl = charEntry?.defaultAvatar?.url || '';
    const altUrl = charEntry?.altAvatar?.url || '';
    const mode = charEntry?.action === 'switch_variant' ? 'auto' : (icaSettings?.variantMode || 'default');
    if (mode === 'alt') return altUrl || defaultUrl;
    if (mode === 'auto') {
        if (!altUrl) return defaultUrl;
        const keywords = [...parseCommaList(icaSettings?.intimacyKeywords || ''), ...parseCommaList(charEntry?.variantKeywords || '')];
        if (!keywords.length) return defaultUrl;
        const haystack = [matchContext.messageTextLower || '', matchContext.surroundingTextLower || '', getCharacterMoodStateText(charEntry?.name || '').toLowerCase()].filter(Boolean).join('\n');
        return keywords.some(kw => textContainsTerm(haystack, kw)) ? altUrl : defaultUrl;
    }
    return defaultUrl || altUrl;
}

function uint8ToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(bin);
}
function base64ToUint8(b64) {
    const clean = String(b64 || '').replace(/[\r\n\s]+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}
function computeBytesHash(bytes) {
    let h = 2166136261;
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 16777619); }
    return `${(h >>> 0).toString(16)}_${bytes.length}`;
}

function inflateRawBytes(src) {
    const out = [];
    let pos = 0, bitBuf = 0, bitCnt = 0;
    const ensureBits = n => { while (bitCnt < n) { if (pos >= src.length) throw new Error('Unexpected EOF in deflate stream'); bitBuf |= src[pos++] << bitCnt; bitCnt += 8; } };
    const readBits = n => { ensureBits(n); const v = bitBuf & ((1 << n) - 1); bitBuf >>>= n; bitCnt -= n; return v; };
    const buildTree = lengths => {
        const maxBits = lengths.reduce((m, v) => Math.max(m, v), 0);
        if (!maxBits) return null;
        const blCount = new Int32Array(maxBits + 1);
        for (const l of lengths) if (l > 0) blCount[l]++;
        const nextCode = new Int32Array(maxBits + 1);
        for (let bits = 1, code = 0; bits <= maxBits; bits++) { code = (code + blCount[bits - 1]) << 1; nextCode[bits] = code; }
        const map = new Map();
        for (let sym = 0; sym < lengths.length; sym++) if (lengths[sym] > 0) map.set((lengths[sym] << 16) | nextCode[lengths[sym]]++, sym);
        return { map, maxBits };
    };
    const decodeSym = tree => {
        if (!tree) throw new Error('Empty Huffman tree');
        for (let len = 1, code = 0; len <= tree.maxBits; len++) {
            code = (code << 1) | readBits(1);
            const sym = tree.map.get((len << 16) | code);
            if (sym !== undefined) return sym;
        }
        throw new Error('Invalid Huffman symbol');
    };
    const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
    const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
    const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
    const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
    const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    const fixedLitLengths = Array.from({ length: 288 }, (_, i) => (i <= 143 ? 8 : i <= 255 ? 9 : i <= 279 ? 7 : 8));
    const fixedLitTree = buildTree(fixedLitLengths);
    const fixedDistTree = buildTree(new Array(32).fill(5));

    let bfinal = 0;
    do {
        bfinal = readBits(1);
        const btype = readBits(2);
        if (btype === 0) {
            bitBuf = 0; bitCnt = 0;
            if (pos + 4 > src.length) throw new Error('Truncated stored block');
            const len = src[pos] | (src[pos + 1] << 8), nlen = src[pos + 2] | (src[pos + 3] << 8);
            pos += 4;
            if ((len ^ 0xffff) !== nlen || pos + len > src.length) throw new Error('Corrupt stored block');
            for (let i = 0; i < len; i++) out.push(src[pos++]);
        } else if (btype === 1 || btype === 2) {
            let litTree = fixedLitTree, distTree = fixedDistTree;
            if (btype === 2) {
                const hlit = readBits(5) + 257, hdist = readBits(5) + 1, hclen = readBits(4) + 4;
                const clLens = new Array(19).fill(0);
                for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = readBits(3);
                const clTree = buildTree(clLens);
                const allLens = [];
                while (allLens.length < hlit + hdist) {
                    const sym = decodeSym(clTree);
                    if (sym < 16) allLens.push(sym);
                    else {
                        const rep = sym === 16 ? 3 + readBits(2) : sym === 17 ? 3 + readBits(3) : 11 + readBits(7);
                        const val = sym === 16 ? (allLens[allLens.length - 1] ?? 0) : 0;
                        for (let i = 0; i < rep; i++) allLens.push(val);
                    }
                }
                litTree = buildTree(allLens.slice(0, hlit));
                distTree = buildTree(allLens.slice(hlit, hlit + hdist));
            }
            for (;;) {
                const sym = decodeSym(litTree);
                if (sym < 256) out.push(sym);
                else if (sym === 256) break;
                else {
                    const lIdx = sym - 257;
                    if (lIdx < 0 || lIdx >= LEN_BASE.length) throw new Error('Invalid length symbol');
                    const length = LEN_BASE[lIdx] + (LEN_EXTRA[lIdx] ? readBits(LEN_EXTRA[lIdx]) : 0);
                    const dSym = decodeSym(distTree);
                    if (dSym < 0 || dSym >= DIST_BASE.length) throw new Error('Invalid distance symbol');
                    const dist = DIST_BASE[dSym] + (DIST_EXTRA[dSym] ? readBits(DIST_EXTRA[dSym]) : 0);
                    if (dist <= 0 || dist > out.length) throw new Error('Invalid back-reference distance');
                    for (let i = 0; i < length; i++) out.push(out[out.length - dist]);
                }
            }
        } else {
            throw new Error('Reserved deflate block type');
        }
    } while (!bfinal);
    return new Uint8Array(out);
}

async function decompressRawDeflateBytes(compBytes) {
    if (typeof DecompressionStream === 'function') {
        try {
            const ds = new DecompressionStream('deflate-raw');
            const w = ds.writable.getWriter(); w.write(compBytes); w.close();
            return new Uint8Array(await new Response(ds.readable).arrayBuffer());
        } catch { /* fallback */ }
    }
    return inflateRawBytes(compBytes);
}

async function decompressZlibBytes(zlibBytes) {
    if (typeof DecompressionStream === 'function') {
        try {
            const ds = new DecompressionStream('deflate');
            const w = ds.writable.getWriter(); w.write(zlibBytes); w.close();
            return new Uint8Array(await new Response(ds.readable).arrayBuffer());
        } catch { /* fallback */ }
    }
    if (zlibBytes.length < 6) throw new Error('Truncated zlib stream');
    const headerLen = (zlibBytes[1] & 0x20) ? 6 : 2;
    return inflateRawBytes(zlibBytes.subarray(headerLen, zlibBytes.length - 4));
}

async function readZipArchiveEntries(arrayBuffer) {
    const JSZipCtor = globalThis.JSZip || (typeof window !== 'undefined' ? window.JSZip : null);
    if (JSZipCtor && typeof JSZipCtor.loadAsync === 'function') {
        const zip = await JSZipCtor.loadAsync(arrayBuffer);
        const entries = [];
        for (const [name, obj] of Object.entries(zip.files || {})) {
            if (obj && !obj.dir) entries.push({ name, data: await obj.async('uint8array') });
        }
        return entries;
    }
    const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    if (bytes.length < 22) throw new Error('File is too small to be a valid ZIP archive.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocdOffset = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
        if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
            if (i + 22 + view.getUint16(i + 20, true) === bytes.length) { eocdOffset = i; break; }
        }
    }
    if (eocdOffset < 0) throw new Error('Invalid ZIP archive: End of Central Directory not found.');
    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    if (totalEntries === 0xffff || cdOffset === 0xffffffff) throw new Error('Zip64 archives are not supported without JSZip.');

    const entries = [], utf8Dec = new TextDecoder('utf-8'), latinDec = new TextDecoder('latin1');
    let ptr = cdOffset;
    for (let idx = 0; idx < totalEntries; idx++) {
        if (ptr + 46 > bytes.length || view.getUint32(ptr, true) !== 0x02014b50) break;
        const flags = view.getUint16(ptr + 8, true), method = view.getUint16(ptr + 10, true);
        const compSize = view.getUint32(ptr + 20, true), nameLen = view.getUint16(ptr + 28, true);
        const extraLen = view.getUint16(ptr + 30, true), commentLen = view.getUint16(ptr + 32, true);
        const localOff = view.getUint32(ptr + 42, true);
        if (ptr + 46 + nameLen > bytes.length) break;
        const name = (flags & 0x0800 ? utf8Dec : latinDec).decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
        ptr += 46 + nameLen + extraLen + commentLen;
        if (name.endsWith('/') || localOff + 30 > bytes.length || view.getUint32(localOff, true) !== 0x04034b50) continue;
        const dataStart = localOff + 30 + view.getUint16(localOff + 26, true) + view.getUint16(localOff + 28, true);
        if (dataStart + compSize > bytes.length) continue;
        const compBytes = bytes.subarray(dataStart, dataStart + compSize);
        let data;
        if (method === 0) data = new Uint8Array(compBytes);
        else if (method === 8) data = await decompressRawDeflateBytes(compBytes);
        else { debugLog('Skipping unsupported ZIP compression method:', name, method); continue; }
        entries.push({ name, data });
    }
    return entries;
}

function parseZipAssetFilename(filePath) {
    const rawPath = String(filePath || '').trim();
    const base = rawPath.split(/[/\\]/).pop() || '';
    const invalid = { validImage: false, rawPath, filename: base, ext: '', variant: 'default', variantTag: '', isNumberedDuplicate: false, duplicateIndex: null, normalizedName: '', displayName: '' };
    if (!base || base.startsWith('.') || /(^|[/\\])__MACOSX([/\\]|$)/i.test(rawPath) || base.startsWith('._')) return invalid;
    const extMatch = base.match(/\.([a-z0-9]+)$/i);
    if (!extMatch) return invalid;
    const ext = extMatch[1].toLowerCase();
    if (!ICA_SUPPORTED_IMAGE_EXTS.has(ext)) return { ...invalid, ext };

    let stem = base.slice(0, -(ext.length + 1)).trim();
    if (!stem) return { ...invalid, ext };
    let isNumberedDuplicate = false, duplicateIndex = null;
    const dupMatch = stem.match(/^(.*?)(?:[_\-\s]+0*([2-9]\d*)|\s*\(0*([2-9]\d*)\))$/);
    if (dupMatch && dupMatch[1]?.trim()) {
        isNumberedDuplicate = true;
        duplicateIndex = Number(dupMatch[2] || dupMatch[3]);
        stem = dupMatch[1].trim();
    }

    let variant = 'default', variantTag = '';
    const tagAlt = ICA_VARIANT_TAGS.join('|');
    const pm = stem.match(new RegExp(`^(${tagAlt})[_\\-\\s]+(.+)$`, 'i'));
    const sm = !pm ? stem.match(new RegExp(`^(.+?)[_\\-\\s]+(${tagAlt})$`, 'i')) : null;
    if (pm) { variant = 'alt'; variantTag = pm[1].toLowerCase(); stem = pm[2].trim(); }
    else if (sm) { variant = 'alt'; variantTag = sm[2].toLowerCase(); stem = sm[1].trim(); }
    stem = stem.replace(/^(?:(?:character|portrait|avatar)[_-]+)+/i, '');

    const spaced = stem.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    const normalizedName = normalizeCharacterMatchKey(spaced);
    const displayName = spaced.split(/\s+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    return { validImage: Boolean(normalizedName), rawPath, filename: base, ext, variant, variantTag, isNumberedDuplicate, duplicateIndex, normalizedName, displayName };
}

function isNonCharacterZipAssetPath(filePath) {
    const rawPath = String(filePath || '').replace(/\\/g, '/');
    const base = rawPath.split('/').pop() || '';
    if (/^neutral\./i.test(base)) return true;
    if (/^cover_/i.test(base)) return true;
    if (/(^|\/)lore\//i.test(rawPath)) return true;
    if (/^lore_/i.test(base)) return true;
    return false;
}

function isAutoCreatableCharacterPortrait(parsed) {
    if (!parsed || !parsed.validImage || parsed.isNumberedDuplicate) return false;
    const norm = parsed.normalizedName || '';
    if (norm.length < 2 || norm.length > 80) return false;
    if (!/\p{L}/u.test(norm)) return false;
    if (/^\d+$/.test(norm.replace(/\s+/g, ''))) return false;
    return true;
}

function mapZipAssetToCharacter(parsed, candidates = []) {
    if (!parsed || !parsed.validImage) return { matched: false, reason: 'invalid-image', characterName: null, charId: null, variant: 'default' };
    if (parsed.isNumberedDuplicate) return { matched: false, reason: 'numbered-duplicate', characterName: null, charId: null, variant: parsed.variant };
    const normTarget = parsed.normalizedName;
    const prepared = [];
    for (const c of candidates) {
        const name = typeof c === 'string' ? c : c?.name;
        const id = typeof c === 'string' ? c : (c?.id || c?.name);
        if (!name) continue;
        const normFull = normalizeCharacterMatchKey(name);
        const tokens = normFull.split(/\s+/).filter(Boolean);
        const firstToken = tokens.length >= 2 && tokens[0].length >= 3 ? tokens[0] : '';
        const aliases = typeof c === 'object' && c?.aliases ? parseCommaList(c.aliases).map(a => normalizeCharacterMatchKey(a)).filter(Boolean) : [];
        prepared.push({ id, name, normFull, firstToken, aliases });
    }
    const exact = prepared.filter(c => c.normFull === normTarget);
    if (exact.length === 1) return { matched: true, reason: 'exact-full', characterName: exact[0].name, charId: exact[0].id, variant: parsed.variant };
    if (exact.length > 1) return { matched: false, reason: 'ambiguous-full', characterName: null, charId: null, variant: parsed.variant };
    const aliasM = prepared.filter(c => c.aliases.includes(normTarget));
    if (aliasM.length === 1) return { matched: true, reason: 'alias', characterName: aliasM[0].name, charId: aliasM[0].id, variant: parsed.variant };
    if (aliasM.length > 1) return { matched: false, reason: 'ambiguous-alias', characterName: null, charId: null, variant: parsed.variant };
    if (!normTarget.includes(' ') && normTarget.length >= 3) {
        const firstM = prepared.filter(c => c.firstToken === normTarget);
        if (firstM.length === 1) return { matched: true, reason: 'unique-first', characterName: firstM[0].name, charId: firstM[0].id, variant: parsed.variant };
        if (firstM.length > 1) return { matched: false, reason: 'ambiguous-first', characterName: null, charId: null, variant: parsed.variant };
    }
    return { matched: false, reason: 'unmatched', characterName: null, charId: null, variant: parsed.variant };
}

async function parsePngMetadataChunks(arrayBuffer) {
    const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    if (bytes.length < 8 || sig.some((b, i) => bytes[i] !== b)) throw new Error('Invalid PNG signature.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const latinDec = new TextDecoder('latin1'), utf8Dec = new TextDecoder('utf-8');
    const chunks = [];
    let offset = 8;
    while (offset + 12 <= bytes.length) {
        const len = view.getUint32(offset, false);
        const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
        const dStart = offset + 8, dEnd = dStart + len;
        if (dEnd + 4 > bytes.length) break;
        const data = bytes.subarray(dStart, dEnd);
        if (type === 'tEXt') {
            const nul = data.indexOf(0);
            if (nul >= 0) chunks.push({ type, keyword: latinDec.decode(data.subarray(0, nul)), text: latinDec.decode(data.subarray(nul + 1)) });
        } else if (type === 'zTXt') {
            const nul = data.indexOf(0);
            if (nul >= 0 && nul + 2 <= data.length && data[nul + 1] === 0) {
                try { chunks.push({ type, keyword: latinDec.decode(data.subarray(0, nul)), text: latinDec.decode(await decompressZlibBytes(data.subarray(nul + 2))) }); } catch { /* skip corrupt */ }
            }
        } else if (type === 'iTXt') {
            const nul1 = data.indexOf(0);
            if (nul1 >= 0 && nul1 + 3 <= data.length) {
                const keyword = utf8Dec.decode(data.subarray(0, nul1)), compFlag = data[nul1 + 1], compMethod = data[nul1 + 2];
                const nul2 = data.indexOf(0, nul1 + 3), nul3 = nul2 >= 0 ? data.indexOf(0, nul2 + 1) : -1;
                if (nul3 >= 0) {
                    try {
                        const rawB = data.subarray(nul3 + 1);
                        const decB = (compFlag === 1 && compMethod === 0) ? await decompressZlibBytes(rawB) : rawB;
                        chunks.push({ type, keyword, text: utf8Dec.decode(decB) });
                    } catch { /* skip corrupt */ }
                }
            }
        }
        offset = dEnd + 4;
        if (type === 'IEND') break;
    }
    return chunks;
}

function decodeCardMetadataJson(rawText) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return null;
    try {
        const obj = trimmed.startsWith('{') ? JSON.parse(trimmed) : JSON.parse(new TextDecoder('utf-8').decode(base64ToUint8(trimmed)));
        return isPlainObj(obj) ? obj : null;
    } catch { return null; }
}

async function extractCardInfoFromPngBytes(arrayBuffer, fallbackName = '') {
    const chunks = await parsePngMetadataChunks(arrayBuffer);
    let charaCard = null, ccv3Card = null;
    const foundKeywords = [];
    for (const ch of chunks) {
        const kw = String(ch.keyword || '').trim().toLowerCase();
        if (kw === 'ccv3') { foundKeywords.push('ccv3'); const p = decodeCardMetadataJson(ch.text); if (p) ccv3Card = p; }
        else if (kw === 'chara') { foundKeywords.push('chara'); const p = decodeCardMetadataJson(ch.text); if (p) charaCard = p; }
    }
    const card = ccv3Card || charaCard;
    const cardData = (card && isPlainObj(card.data)) ? card.data : (card || {});
    const characterName = String(cardData.name || card?.name || fallbackName || '').trim();
    const embeddedImages = [], unsupportedRefs = [];
    for (const asset of (Array.isArray(cardData.assets) ? cardData.assets : [])) {
        if (!isPlainObj(asset) || typeof asset.uri !== 'string') continue;
        const uri = asset.uri.trim(), assetName = String(asset.name || asset.type || 'asset').trim(), assetType = String(asset.type || '').trim().toLowerCase();
        const suggestedSlot = ICA_VARIANT_TAGS.some(tag => assetName.toLowerCase().includes(tag) || assetType.includes(tag)) ? 'alt' : 'default';
        const dataM = uri.match(/^data:image\/(png|webp|jpeg|jpg);base64,(.+)$/i);
        if (dataM) {
            try {
                const ext = dataM[1].toLowerCase() === 'jpeg' ? 'jpg' : dataM[1].toLowerCase();
                embeddedImages.push({ source: 'ccv3-data-uri', name: assetName, type: assetType || 'asset', ext, bytes: base64ToUint8(dataM[2]), suggestedSlot });
            } catch { unsupportedRefs.push({ name: assetName, uri: 'invalid data URI' }); }
        } else if (/^(https?:\/\/|\/)/i.test(uri)) {
            embeddedImages.push({ source: 'url-ref', name: assetName, type: assetType || 'asset', ext: String(asset.ext || 'png').toLowerCase(), url: uri, suggestedSlot });
        } else if (/^(embeded|ccres):\/\//i.test(uri)) {
            unsupportedRefs.push({ name: assetName, uri });
        }
    }
    return { foundKeywords: [...new Set(foundKeywords)], hasValidCardJson: Boolean(card), characterName, embeddedImages, unsupportedRefs };
}

async function tryMakeCompactInlineFallback(bytes, ext) {
    const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
    if (bytes.length <= 46000) {
        const direct = `data:${mime};base64,${uint8ToBase64(bytes)}`;
        if (direct.length <= ICA_MAX_INLINE_DATA_URL_LEN) return direct;
    }
    if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof createImageBitmap === 'function') {
        try {
            const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
            const scale = Math.min(1, 96 / Math.max(bitmap.width || 1, bitmap.height || 1));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(16, Math.round((bitmap.width || 96) * scale));
            canvas.height = Math.max(16, Math.round((bitmap.height || 96) * scale));
            const ctx2d = canvas.getContext('2d');
            if (ctx2d) {
                ctx2d.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                if (typeof bitmap.close === 'function') bitmap.close();
                for (const u of [canvas.toDataURL('image/webp', 0.8), canvas.toDataURL('image/png')]) {
                    if (u.startsWith('data:image/') && u.length <= ICA_MAX_INLINE_DATA_URL_LEN) return u;
                }
            } else if (typeof bitmap.close === 'function') bitmap.close();
        } catch { /* fallback failed */ }
    }
    return null;
}

async function uploadPersistentImage(bytes, ext, filenameStem, charName = 'nexus_memory_avatars') {
    const cleanExt = ext === 'jpeg' ? 'jpg' : (ICA_SUPPORTED_IMAGE_EXTS.has(ext) ? ext : 'png');
    const hash = computeBytesHash(bytes);
    const ica = getInlineAvatarSettings();
    const existing = ica.uploadedAssets?.[hash];
    if (existing?.url && (existing.storageType === 'server' || existing.storageType === 'data-url-fallback')) {
        return { ok: true, url: existing.url, storageType: existing.storageType, deduplicated: true, hash, filename: existing.filename || `${filenameStem}.${cleanExt}` };
    }
    const safeFolder = sanitizeWorldInfoName(charName || 'nexus_memory_avatars') || 'nexus_memory_avatars';
    const safeStem = sanitizeWorldInfoName(filenameStem || `avatar_${Date.now()}`) || `avatar_${Date.now()}`;
    try {
        const res = await fetch('/api/images/upload', {
            method: 'POST',
            headers: getStHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ image: uint8ToBase64(bytes), format: cleanExt, ch_name: safeFolder, filename: `${safeStem}_${hash.slice(0, 6)}` }),
        });
        if (!res.ok) throw new Error(`/api/images/upload HTTP ${res.status}`);
        const json = await res.json().catch(() => ({}));
        let path = typeof json?.path === 'string' ? json.path.trim() : '';
        if (!path) throw new Error('/api/images/upload returned no persistent path.');
        if (!path.startsWith('/') && !/^https?:\/\//i.test(path)) path = `/${path}`;
        ica.uploadedAssets[hash] = { hash, url: path, storageType: 'server', format: cleanExt, filename: `${safeStem}.${cleanExt}`, size: bytes.length, createdAt: Date.now() };
        persistInlineAvatarSettings(false);
        return { ok: true, url: path, storageType: 'server', deduplicated: false, hash, filename: `${safeStem}.${cleanExt}` };
    } catch (uploadErr) {
        const fallbackUrl = await tryMakeCompactInlineFallback(bytes, cleanExt);
        if (fallbackUrl) {
            ica.uploadedAssets[hash] = { hash, url: fallbackUrl, storageType: 'data-url-fallback', format: cleanExt, filename: `${safeStem}.${cleanExt}`, size: fallbackUrl.length, createdAt: Date.now() };
            persistInlineAvatarSettings(false);
            return { ok: true, url: fallbackUrl, storageType: 'data-url-fallback', warning: `${uploadErr?.message || uploadErr}; saved compact inline fallback.`, deduplicated: false, hash, filename: `${safeStem}.${cleanExt}` };
        }
        return { ok: false, error: `Upload failed (${uploadErr?.message || uploadErr}) and image is too large for reliable inline fallback.` };
    }
}

function findIcaCharByName(name) {
    const ica = getInlineAvatarSettings();
    const norm = normalizeCharacterMatchKey(name);
    if (!norm) return null;
    for (const [id, entry] of Object.entries(ica.characters || {})) {
        if (normalizeCharacterMatchKey(entry?.name) === norm) return [id, entry];
    }
    return null;
}

function upsertIcaCharacter(name, initial = {}) {
    const cleanName = String(name || '').replace(/\s+/g, ' ').trim();
    if (!cleanName) return null;
    const ica = getInlineAvatarSettings();
    const found = findIcaCharByName(cleanName);
    if (found) return { id: found[0], entry: found[1], created: false };
    const id = uid('ica_char');
    const entry = {
        id, name: cleanName, aliases: initial.aliases || '', matchMode: initial.matchMode || 'default',
        action: initial.action || 'badge', variantKeywords: initial.variantKeywords || '',
        defaultAvatar: initial.defaultAvatar || null, altAvatar: initial.altAvatar || null,
        manualDefault: Boolean(initial.manualDefault), manualAlt: Boolean(initial.manualAlt), updatedAt: Date.now(),
    };
    ica.characters[id] = entry;
    return { id, entry, created: true };
}

function getAllKnownCharacterCandidates() {
    const ica = getInlineAvatarSettings(), map = new Map(), ctx = getActiveContext();
    for (const [id, e] of Object.entries(ica.characters || {})) if (e?.name) map.set(normalizeCharacterMatchKey(e.name), { id, name: e.name, aliases: e.aliases || '' });
    const addName = raw => { const c = String(raw || '').trim(); const k = normalizeCharacterMatchKey(c); if (k && !map.has(k)) map.set(k, { id: null, name: c, aliases: '' }); };
    if (ctx.name2) addName(ctx.name2);
    const grp = getActiveGroup(ctx);
    if (grp && Array.isArray(grp.members)) {
        for (const m of grp.members) {
            if (typeof m === 'string') {
                const c = Array.isArray(ctx.characters) ? ctx.characters.find(ch => ch.avatar === m || ch.name === m) : null;
                addName(c?.name || m.replace(/\.(png|webp|jpe?g)$/i, ''));
            } else if (m?.name) addName(m.name);
        }
    }
    if (Array.isArray(ctx.characters)) for (const ch of ctx.characters) if (ch?.name) addName(ch.name);
    return [...map.values()];
}

function syncCharactersFromCurrentChat() {
    const ctx = getActiveContext(), names = [];
    let changed = false;
    if (ctx.name2 && !getActiveGroup(ctx)) names.push(ctx.name2);
    const grp = getActiveGroup(ctx);
    if (grp && Array.isArray(grp.members)) {
        for (const m of grp.members) {
            if (typeof m === 'string') {
                const c = Array.isArray(ctx.characters) ? ctx.characters.find(ch => ch.avatar === m || ch.name === m) : null;
                names.push(c?.name || m.replace(/\.(png|webp|jpe?g)$/i, ''));
            } else if (m?.name) names.push(m.name);
        }
    }
    for (const n of names) if (upsertIcaCharacter(n)?.created) changed = true;
    if (changed) persistInlineAvatarSettings(false);
    return names;
}

function registerTempObjectUrl(blob) {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
    const url = URL.createObjectURL(blob);
    icaRuntime.objectUrls.add(url);
    return url;
}
function revokeAllIcaObjectUrls() {
    for (const url of icaRuntime.objectUrls) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }
    icaRuntime.objectUrls.clear();
}
function revokeIcaObjectUrl(url) {
    if (!url || !icaRuntime.objectUrls.has(url)) return;
    try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    icaRuntime.objectUrls.delete(url);
}
function removePendingZipAsset(zipId) {
    const item = icaRuntime.pendingZipAssets.find(x => x.id === zipId);
    icaRuntime.pendingZipAssets = icaRuntime.pendingZipAssets.filter(x => x.id !== zipId);
    if (item) revokeIcaObjectUrl(item.previewUrl);
}
function clearPendingZipTray() {
    icaRuntime.pendingZipAssets = [];
    revokeAllIcaObjectUrls();
    renderIcaZipTrayUI();
}
function addPendingZipAsset(item) {
    let previewUrl = item.url || '';
    if (item.bytes && typeof Blob !== 'undefined') {
        previewUrl = registerTempObjectUrl(new Blob([item.bytes], { type: item.ext === 'jpg' ? 'image/jpeg' : `image/${item.ext || 'png'}` }));
    }
    icaRuntime.pendingZipAssets.push({ id: uid('ica_zip'), ...item, previewUrl });
}

async function assignImageToCharacterSlot(charId, slot, assetPayload, { manual = true, confirmOverwrite = true, sourceStoryKey = '' } = {}) {
    const ica = getInlineAvatarSettings(), charEntry = ica.characters?.[charId];
    if (!charEntry) throw new Error('Target character entry not found.');
    const targetKey = slot === 'alt' ? 'altAvatar' : 'defaultAvatar', manualKey = slot === 'alt' ? 'manualAlt' : 'manualDefault';
    if (charEntry[targetKey]?.url && confirmOverwrite) {
        const ok = typeof globalThis.confirm === 'function' ? globalThis.confirm(`Overwrite existing ${slot === 'alt' ? 'Intimacy/Alt' : 'Default'} avatar for "${charEntry.name}"?`) : true;
        if (!ok) return { assigned: false, cancelled: true };
    }
    charEntry[targetKey] = { url: assetPayload.url, storageType: assetPayload.storageType || 'server', filename: assetPayload.filename || '', hash: assetPayload.hash || '', ...(sourceStoryKey ? { sourceStoryKey } : {}), updatedAt: Date.now() };
    if (manual) charEntry[manualKey] = true;
    charEntry.updatedAt = Date.now();
    persistInlineAvatarSettings(false);
    renderInlineAvatarManagerUI();
    if (ica.enabled) scheduleIcaReprocess({ force: true });
    return { assigned: true, cancelled: false };
}

async function processExtractedPngCard(arrayBuffer, { charHintName = '', cardAvatarUrl = '', auto = false, localFileName = '' } = {}) {
    const info = await extractCardInfoFromPngBytes(arrayBuffer, charHintName);
    const targetName = info.characterName || charHintName;
    if (!targetName) { setIcaStatus('PNG parsed, but could not determine character name.', true); return { ok: false }; }
    const { id: charId, entry: charEntry } = upsertIcaCharacter(targetName);
    let extractedCount = 0, skippedExisting = 0, portraitMapped = false;

    for (const img of info.embeddedImages) {
        const slot = img.suggestedSlot || 'default', slotKey = slot === 'alt' ? 'altAvatar' : 'defaultAvatar';
        const uploaded = img.bytes
            ? await uploadPersistentImage(img.bytes, img.ext, `${targetName}_${img.name}`, targetName)
            : (img.url ? { ok: true, url: img.url, storageType: 'external-ref', filename: img.name } : null);
        if (!uploaded?.ok) continue;
        if (charEntry[slotKey]?.url) {
            if (auto) { skippedExisting++; continue; }
            const res = await assignImageToCharacterSlot(charId, slot, uploaded, { manual: false, confirmOverwrite: true });
            if (res.assigned) extractedCount++; else skippedExisting++;
        } else {
            await assignImageToCharacterSlot(charId, slot, uploaded, { manual: false, confirmOverwrite: false });
            extractedCount++;
        }
    }

    if (cardAvatarUrl) {
        const payload = { url: cardAvatarUrl, storageType: 'character-card', filename: localFileName || targetName };
        if (!charEntry.defaultAvatar?.url) {
            await assignImageToCharacterSlot(charId, 'default', payload, { manual: false, confirmOverwrite: false });
            portraitMapped = true;
        } else if (!auto) {
            const res = await assignImageToCharacterSlot(charId, 'default', payload, { manual: false, confirmOverwrite: true });
            if (res.assigned) portraitMapped = true; else skippedExisting++;
        }
    } else if (!charEntry.defaultAvatar?.url && !auto) {
        const up = await uploadPersistentImage(new Uint8Array(arrayBuffer), 'png', `${targetName}_card`, targetName);
        if (up.ok) { await assignImageToCharacterSlot(charId, 'default', up, { manual: false, confirmOverwrite: false }); portraitMapped = true; }
    }

    persistInlineAvatarSettings(false);
    renderInlineAvatarManagerUI();
    renderIcaZipTrayUI();
    const metaDesc = info.foundKeywords.length ? `chunks: ${info.foundKeywords.join(', ')}` : 'no chara/ccv3 text chunks';
    const unsupNote = info.unsupportedRefs.length ? ` (${info.unsupportedRefs.length} unresolvable internal URI ref(s) skipped)` : '';
    const msg = `PNG scan for "${targetName}" (${metaDesc}): ${extractedCount} embedded asset(s) mapped${portraitMapped ? ', card portrait mapped' : ''}${skippedExisting ? `, ${skippedExisting} existing kept` : ''}${unsupNote}.`;
    if (!auto || extractedCount > 0 || portraitMapped) setIcaStatus(msg, false);
    return { ok: true, extractedCount, portraitMapped, skippedExisting, unsupportedCount: info.unsupportedRefs.length };
}

async function scanActivePngCard({ auto = false } = {}) {
    const ctx = getActiveContext(), activeGroup = getActiveGroup(ctx);
    let charObj = null;
    if (!activeGroup) {
        if (ctx.characterId !== undefined && Array.isArray(ctx.characters) && ctx.characters[ctx.characterId]) charObj = ctx.characters[ctx.characterId];
        else if (ctx.name2 && Array.isArray(ctx.characters)) charObj = ctx.characters.find(c => c?.name === ctx.name2);
    } else if (Array.isArray(activeGroup.members) && activeGroup.members.length && Array.isArray(ctx.characters)) {
        const firstM = activeGroup.members[0], mKey = typeof firstM === 'string' ? firstM : firstM?.avatar || firstM?.name;
        charObj = ctx.characters.find(c => c?.avatar === mKey || c?.name === mKey);
    }
    if (!charObj?.avatar) {
        if (!auto) setIcaStatus('Active character card file is not exposed by SillyTavern for this chat. Use "Inspect Local PNG Card" or "Import .zip Asset Pack".', true);
        return { ok: false, reason: 'no-active-avatar' };
    }
    if (!/\.png$/i.test(charObj.avatar)) {
        if (!auto) setIcaStatus(`Active character avatar "${charObj.avatar}" is not a PNG file, so PNG tEXt/iTXt chunks cannot be read. Use "Inspect Local PNG Card" or import a ZIP pack.`, true);
        return { ok: false, reason: 'not-png' };
    }
    const cardUrl = `/characters/${encodeURIComponent(charObj.avatar)}`;
    try {
        const res = await fetch(cardUrl, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${cardUrl}`);
        const buf = await res.arrayBuffer(), b = new Uint8Array(buf);
        if (b.length < 8 || b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4E || b[3] !== 0x47) throw new Error('Server did not return raw PNG bytes.');
        return await processExtractedPngCard(buf, { charHintName: charObj.name || ctx.name2 || '', cardAvatarUrl: cardUrl, auto });
    } catch (err) {
        if (!auto) setIcaStatus(`Could not read original PNG bytes from SillyTavern (${err?.message || err}). Use "Inspect Local PNG Card" to select the PNG file directly from disk.`, true);
        return { ok: false, reason: err?.message || 'fetch-failed' };
    }
}

async function inspectLocalPngFile(file) {
    if (!file) return;
    try {
        setIcaStatus(`Inspecting PNG "${file.name}"...`, false);
        const buf = await file.arrayBuffer();
        await processExtractedPngCard(buf, { charHintName: file.name.replace(/\.png$/i, '').replace(/[_-]+/g, ' ').trim(), auto: false, localFileName: file.name });
    } catch (err) {
        setIcaStatus(`PNG inspection failed: ${err?.message || err}`, true);
    }
}

async function importZipAssetPack(file) {
    if (!file) return;
    try {
        setIcaStatus(`Reading ZIP "${file.name}"...`, false);
        clearPendingZipTray();
        const entries = await readZipArchiveEntries(await file.arrayBuffer());
        const candidates = getAllKnownCharacterCandidates();
        const entryByPath = new Map(entries.map(e => [String(e.name || '').replace(/\\/g, '/'), e]));
        const icaManifestEntry = entryByPath.get('ica/manifest.json');
        let parsedAll;
        if (icaManifestEntry) {
            let manifest;
            try { manifest = JSON.parse(new TextDecoder('utf-8').decode(icaManifestEntry.data)); }
            catch { throw new Error('ICA package contains an invalid ica/manifest.json.'); }
            if (!manifest || manifest.format !== 'nexus-memory-ica-package' || manifest.kind !== 'inline-character-assets' || !Number.isFinite(Number(manifest.formatVersion)) || Number(manifest.formatVersion) < 1 || !Array.isArray(manifest.assets)) throw new Error('ICA manifest has an unsupported format or no valid assets list.');
            parsedAll = manifest.assets.map(asset => {
                const path = String(asset?.path || '').replace(/\\/g, '/');
                const safe = path && !path.startsWith('/') && !/^[a-z]+:/i.test(path)
                    && !path.split('/').some(part => !part || part === '.' || part === '..')
                    && path.startsWith('ica/assets/');
                if (!safe) return null;
                const fileEntry = entryByPath.get(path);
                const assetType = String(asset?.assetType || asset?.category || '').toLowerCase();
                if (!fileEntry || !['character_avatar', 'intimacy_portrait'].includes(assetType)) return null;
                const ext = (path.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
                if (!ICA_SUPPORTED_IMAGE_EXTS.has(ext)) return null;
                const characterName = String(asset?.characterName || '').trim();
                if (!characterName) return null;
                const parsed = parseZipAssetFilename(path);
                return {
                    ...parsed, validImage: true, rawPath: path, filename: path.split('/').pop(),
                    ext, variant: assetType === 'intimacy_portrait' ? 'alt' : 'default',
                    normalizedName: normalizeCharacterMatchKey(characterName), displayName: characterName,
                    bytes: fileEntry.data, manifestAsset: asset
                };
            }).filter(Boolean);
        } else {
            parsedAll = entries.map(e => ({ ...parseZipAssetFilename(e.name), bytes: e.data }));
        }
        const skippedNonCharacter = parsedAll.filter(p => isNonCharacterZipAssetPath(p.rawPath)).length;
        const parsedEntries = parsedAll.filter(p => p.validImage && !isNonCharacterZipAssetPath(p.rawPath));
        if (!parsedEntries.length) {
            const skipNote = skippedNonCharacter ? ` (${skippedNonCharacter} non-character file(s) skipped)` : '';
            setIcaStatus(`ZIP "${file.name}" contained no supported character images (.webp, .png, .jpg, .jpeg)${skipNote}.`, true);
            return;
        }
        parsedEntries.sort((a, b) => Number(a.isNumberedDuplicate) - Number(b.isNumberedDuplicate));
        let autoMapped = 0, autoCreated = 0, ignoredDuplicates = 0, conflicts = 0, unassigned = 0, uploadErrors = 0;

        for (const item of parsedEntries) {
            if (item.isNumberedDuplicate) {
                ignoredDuplicates++;
                addPendingZipAsset({ filename: item.filename, ext: item.ext, bytes: item.bytes, variant: item.variant, suggestedName: item.displayName, reason: `Ignored numbered duplicate (_${item.duplicateIndex})` });
                continue;
            }
            let mapping = mapZipAssetToCharacter(item, candidates);
            if (!mapping.matched && mapping.reason === 'unmatched' && isAutoCreatableCharacterPortrait(item)) {
                const created = upsertIcaCharacter(item.displayName);
                if (created) {
                    if (created.created) {
                        autoCreated++;
                        candidates.push({ id: created.id, name: created.entry.name, aliases: created.entry.aliases || '' });
                    }
                    mapping = { matched: true, reason: 'auto-created', characterName: created.entry.name, charId: created.id, variant: item.variant };
                }
            }
            if (!mapping.matched) {
                unassigned++;
                addPendingZipAsset({ filename: item.filename, ext: item.ext, bytes: item.bytes, variant: item.variant, suggestedName: item.displayName, reason: mapping.reason.startsWith('ambiguous') ? 'Ambiguous character match' : 'Unmapped filename' });
                continue;
            }
            const { id: charId, entry: charEntry } = upsertIcaCharacter(mapping.characterName);
            const slotKey = mapping.variant === 'alt' ? 'altAvatar' : 'defaultAvatar';
            if (charEntry[slotKey]?.url) {
                conflicts++;
                addPendingZipAsset({ filename: item.filename, ext: item.ext, bytes: item.bytes, variant: mapping.variant, suggestedCharId: charId, suggestedName: mapping.characterName, reason: `Existing ${mapping.variant === 'alt' ? 'Alt' : 'Default'} avatar preserved` });
                continue;
            }
            const up = await uploadPersistentImage(item.bytes, item.ext, item.filename.replace(/\.[^.]+$/, ''), mapping.characterName);
            if (!up.ok) {
                uploadErrors++;
                addPendingZipAsset({ filename: item.filename, ext: item.ext, bytes: item.bytes, variant: mapping.variant, suggestedCharId: charId, suggestedName: mapping.characterName, reason: up.error || 'Upload failed' });
                continue;
            }
            await assignImageToCharacterSlot(charId, mapping.variant, up, { manual: false, confirmOverwrite: false });
            autoMapped++;
        }

        persistInlineAvatarSettings(false);
        renderInlineAvatarManagerUI();
        renderIcaZipTrayUI();
        if (getInlineAvatarSettings().enabled) scheduleIcaReprocess({ force: true });
        setIcaStatus(`ZIP "${file.name}": ${autoMapped} auto-mapped${autoCreated ? ` (${autoCreated} new character(s) created)` : ''}, ${ignoredDuplicates} numbered duplicate(s) ignored (available below), ${unassigned} unassigned, ${conflicts} existing preserved${skippedNonCharacter ? `, ${skippedNonCharacter} non-character file(s) skipped` : ''}${uploadErrors ? `, ${uploadErrors} upload error(s)` : ''}.`, uploadErrors > 0 && autoMapped === 0);
    } catch (err) {
        setIcaStatus(`ZIP import failed: ${err?.message || err}`, true);
    }
}

function unwrapIcaDecorations(container) {
    if (!container) return;
    const wraps = container.querySelectorAll('.nm-ica-wrap, .wkw-ica-wrap');
    if (wraps.length) {
        wraps.forEach(wrap => {
            const nameEl = wrap.querySelector('.nm-ica-name, .wkw-ica-name');
            wrap.replaceWith(document.createTextNode((nameEl ? nameEl.textContent : wrap.textContent) || ''));
        });
        if (typeof container.normalize === 'function') container.normalize();
    }
    container.querySelectorAll('.nm-ica-avatar, .wkw-ica-avatar').forEach(img => img.remove());
    if (container.dataset) { delete container.dataset.nmIcaSig; delete container.dataset.wkwIcaSig; }
}
function clearAllIcaDecorations() {
    if (typeof document !== 'undefined') document.querySelectorAll('#chat .mes .mes_text').forEach(el => unwrapIcaDecorations(el));
}

function getIcaSceneContext() {
    const ctx = getActiveContext(), activeCharNames = new Set(), sceneCharNames = new Set();
    if (ctx.name2 && !getActiveGroup(ctx)) { activeCharNames.add(ctx.name2); sceneCharNames.add(ctx.name2); }
    const grp = getActiveGroup(ctx);
    if (grp && Array.isArray(grp.members)) {
        for (const m of grp.members) {
            const n = typeof m === 'string'
                ? (ctx.characters?.find(ch => ch.avatar === m || ch.name === m)?.name || m.replace(/\.(png|webp|jpe?g)$/i, ''))
                : m?.name;
            if (n) { activeCharNames.add(n); sceneCharNames.add(n); }
        }
    }
    const recentSlice = getActiveChat().slice(-10);
    const combinedRecent = recentSlice.map(m => `${m?.name || ''}: ${m?.mes || ''}`).join('\n').toLowerCase();
    for (const m of recentSlice) if (m?.name && !m.is_user) activeCharNames.add(m.name);
    for (const entry of Object.values(getInlineAvatarSettings().characters || {})) {
        if (entry?.name && [entry.name, ...parseCommaList(entry.aliases || '')].some(t => textContainsTerm(combinedRecent, t))) {
            sceneCharNames.add(entry.name);
        }
    }
    // Optional metadata enrichment preserves the original scene-presence integration when
    // Nexus Memory is installed, but standalone ICA works without it.
    try {
        const metadata = getActiveContext().chatMetadata || chat_metadata || {};
        const presence = metadata?.nexusMemory?.scenePresence;
        if (isPlainObj(presence)) for (const name of Object.keys(presence)) sceneCharNames.add(name);
    } catch { /* optional compatibility */ }
    return { activeCharNames, sceneCharNames, combinedRecent };
}

function computeIcaConfigSig(icaSettings) {
    return hashString(JSON.stringify({
        e: icaSettings.enabled, f: icaSettings.displayFrequency, s: icaSettings.messageScope,
        v: icaSettings.variantMode, sz: icaSettings.avatarSize, sh: icaSettings.badgeShape, k: icaSettings.intimacyKeywords,
        c: Object.values(icaSettings.characters || {}).map(c => [c.id, c.name, c.aliases, c.matchMode, c.action, c.variantKeywords, c.defaultAvatar?.url || '', c.altAvatar?.url || '']),
    }));
}

function decorateMessageElement(mesEl, compiledMatchers = null, icaSettings = null, sceneCtx = null, force = false) {
    if (!mesEl || typeof document === 'undefined') return false;
    const settings = icaSettings || getInlineAvatarSettings();
    const mesText = mesEl.querySelector('.mes_text');
    if (!mesText) return false;
    if (!settings.enabled || !isIcaAllowedInActiveChat(settings) || mesEl.getAttribute('is_system') === 'true') { unwrapIcaDecorations(mesText); return false; }

    const rawIsUser = mesEl.getAttribute('is_user');
    const mesIdxAttr = mesEl.getAttribute('mesid');
    const isUser = rawIsUser !== null ? rawIsUser === 'true' : Boolean(mesIdxAttr !== null && getActiveChat()[Number(mesIdxAttr)]?.is_user);
    const scope = settings.messageScope || 'both';
    if ((scope === 'ai' && isUser) || (scope === 'user' && !isUser)) { unwrapIcaDecorations(mesText); return false; }

    const rawText = mesText.textContent || '';
    const expectedSig = hashString(`${computeIcaConfigSig(settings)}|${isUser ? 'U' : 'A'}|${rawText}`);
    // Coordination with SillyTavern-Whisper: both extensions share the same ICA settings
    // namespace, so computeIcaConfigSig() produces identical signatures. If Whisper already
    // decorated this message with the same settings, skip to avoid duplicate avatars.
    // Coordination with SillyTavern-Whisper: both extensions share the same ICA settings
    // namespace, so computeIcaConfigSig() produces identical signatures. If Whisper already
    // decorated this message with the same settings, skip to avoid duplicate avatars.
    if (!force && mesText.dataset?.nmIcaSig === expectedSig) return false;
    if (!force && mesText.dataset?.wkwIcaSig === expectedSig) {
        if (mesText.dataset) mesText.dataset.nmIcaSig = expectedSig;
        return false;
    }
    if (!force && mesText.dataset?.wkwIcaSig === expectedSig) {
        // Whisper already applied the same decoration; record our sig so we don't re-scan.
        if (mesText.dataset) mesText.dataset.nmIcaSig = expectedSig;
        return false;
    }

    unwrapIcaDecorations(mesText);
    const ctxScene = sceneCtx || getIcaSceneContext();
    const matchers = compiledMatchers || buildCompiledAvatarMatchers(settings, ctxScene);
    if (!matchers.length) { if (mesText.dataset) mesText.dataset.nmIcaSig = expectedSig; return false; }

    const walker = document.createTreeWalker(mesText, typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
        if (!node.nodeValue?.trim()) continue;
        const parent = node.parentElement;
        if (!parent || parent.closest('code, pre, a, script, style, textarea, input, select, button, .nm-ica-wrap, .nm-ica-avatar, .nm-ica-name, .wkw-ica-wrap, .wkw-ica-avatar, .wkw-ica-name')) continue;
        textNodes.push(node);
    }
    if (!textNodes.length) { if (mesText.dataset) mesText.dataset.nmIcaSig = expectedSig; return false; }

    const firstOnly = settings.displayFrequency === 'first', seenChars = new Set();
    const avatarSize = clampIcaAvatarSize(settings.avatarSize);
    const shapeCls = settings.badgeShape === 'rounded' ? 'nm-ica-shape-rounded' : 'nm-ica-shape-circle';
    const matchContext = { messageTextLower: rawText.toLowerCase(), surroundingTextLower: ctxScene.combinedRecent || '' };
    let changed = false;

    for (const tNode of textNodes) {
        const val = tNode.nodeValue, matches = findAvatarMatchesInText(val, matchers);
        if (!matches.length) continue;
        const picked = [];
        for (const m of matches) {
            if (firstOnly && seenChars.has(m.matcher.charId)) continue;
            const imgUrl = resolveAvatarForMatch(m.matcher.charEntry, matchContext, settings);
            if (!imgUrl) continue;
            if (firstOnly) seenChars.add(m.matcher.charId);
            picked.push({ ...m, imgUrl });
        }
        if (!picked.length) continue;
        const frag = document.createDocumentFragment();
        let cursor = 0;
        for (const m of picked) {
            if (m.start > cursor) frag.appendChild(document.createTextNode(val.slice(cursor, m.start)));
            const wrap = document.createElement('span');
            wrap.className = 'nm-ica-wrap';
            const img = document.createElement('img');
            img.className = `nm-ica-avatar ${shapeCls}`;
            img.src = m.imgUrl;
            img.alt = '';
            img.setAttribute('aria-hidden', 'true');
            img.loading = 'lazy';
            img.style.width = `${avatarSize}px`;
            img.style.height = `${avatarSize}px`;
            img.addEventListener('error', () => { img.style.display = 'none'; }, { once: true });
            const nameSpan = document.createElement('span');
            nameSpan.className = m.matcher.charEntry?.action === 'highlight' ? 'nm-ica-name nm-ica-highlight' : 'nm-ica-name';
            nameSpan.textContent = val.slice(m.start, m.end);
            wrap.appendChild(img);
            wrap.appendChild(nameSpan);
            frag.appendChild(wrap);
            cursor = m.end;
        }
        if (cursor < val.length) frag.appendChild(document.createTextNode(val.slice(cursor)));
        tNode.parentNode.replaceChild(frag, tNode);
        changed = true;
    }
    if (mesText.dataset) mesText.dataset.nmIcaSig = expectedSig;
    return changed;
}

function sceneCtxHash(sceneCtx) {
    const active = [...sceneCtx.activeCharNames].sort().join(',');
    const scene = [...sceneCtx.sceneCharNames].sort().join(',');
    return hashString(`${active}|${scene}`);
}

function getIcaSceneContextCached() {
    const activeChat = getActiveChat();
    const recentSig = activeChat.slice(-10).map(m => `${m?.name || ''}:${m?.mes || ''}`).join('\n');
    const cacheKey = `${icaRuntime.chatEpoch || 0}:${activeChat.length}:${hashString(recentSig)}`;
    if (icaRuntime.sceneCtxCache && icaRuntime.sceneCtxKey === cacheKey) {
        return icaRuntime.sceneCtxCache;
    }
    const ctx = getIcaSceneContext();
    icaRuntime.sceneCtxCache = ctx;
    icaRuntime.sceneCtxKey = cacheKey;
    return ctx;
}

function getCompiledAvatarMatchersCached(settings, sceneCtx) {
    const sig = computeIcaConfigSig(settings) + '|' + sceneCtxHash(sceneCtx);
    if (icaRuntime.matcherCache && icaRuntime.matcherCacheSig === sig) {
        return icaRuntime.matcherCache;
    }
    const compiled = buildCompiledAvatarMatchers(settings, sceneCtx);
    icaRuntime.matcherCache = compiled;
    icaRuntime.matcherCacheSig = sig;
    return compiled;
}

function invalidateIcaMatcherCache() {
    icaRuntime.matcherCache = null;
    icaRuntime.matcherCacheSig = '';
    icaRuntime.sceneCtxCache = null;
    icaRuntime.sceneCtxKey = '';
}

let icaReprocessTimer = null;
function reprocessAllRenderedMessages({ force = false } = {}) {
    if (typeof document === 'undefined') return 0;
    const settings = getInlineAvatarSettings();
    if (!settings.enabled) { clearAllIcaDecorations(); return 0; }
    // Genuine 150ms trailing-edge debounce: repeated calls reset the timer;
    // only one final operation executes after the debounce period.
    if (icaReprocessTimer) clearTimeout(icaReprocessTimer);
    icaReprocessTimer = setTimeout(() => {
        icaReprocessTimer = null;
        runIcaReprocess({ force });
    }, 150);
    return 0;
}
function runIcaReprocess({ force = false } = {}) {
    const settings = getInlineAvatarSettings();
    if (!settings.enabled || !isIcaAllowedInActiveChat(settings)) { clearAllIcaDecorations(); return 0; }
    const sceneCtx = getIcaSceneContextCached(), compiled = getCompiledAvatarMatchersCached(settings, sceneCtx);
    let count = 0;
    document.querySelectorAll('#chat .mes').forEach(mesEl => { if (decorateMessageElement(mesEl, compiled, settings, sceneCtx, force)) count++; });
    return count;
}
function scheduleIcaReprocess({ force = false } = {}) {
    if (typeof document === 'undefined') return;
    reprocessAllRenderedMessages({ force });
}

function findMessageElementByEventArg(arg) {
    if (typeof document === 'undefined') return null;
    const raw = (arg && typeof arg === 'object') ? (arg.messageId ?? arg.id ?? arg.mesid) : arg;
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const key = String(raw);
    const esc = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(key) : key.replace(/"/g, '\\"');
    return document.querySelector(`#chat .mes[mesid="${esc}"]`);
}

function scheduleIcaTimer(fn, delayMs) {
    const id = setTimeout(() => { icaRuntime.pendingTimers.delete(id); fn(); }, delayMs);
    icaRuntime.pendingTimers.add(id);
    return id;
}
function clearPendingIcaAsync() {
    if (icaReprocessTimer) { clearTimeout(icaReprocessTimer); icaReprocessTimer = null; }
    for (const tid of icaRuntime.pendingTimers) clearTimeout(tid);
    icaRuntime.pendingTimers.clear();
    if (typeof cancelAnimationFrame === 'function') for (const rid of icaRuntime.pendingRafs) cancelAnimationFrame(rid);
    icaRuntime.pendingRafs.clear();
    for (const obs of icaRuntime.observers) { try { obs.disconnect(); } catch { /* ignore */ } }
    icaRuntime.observers = [];
}

function registerInlineAvatarEvents() {
    if (icaRuntime.eventsRegistered) return;
    const evSource = getEventSource(), evTypes = getEventTypes();
    if (!evSource || !evTypes) return;
    const processRendered = (arg, expectedIsUser, force = false) => {
        const s = getInlineAvatarSettings();
        if (!s.enabled || !isIcaAllowedInActiveChat(s)) return;
        const scope = s.messageScope || 'both';
        if (!force && ((scope === 'ai' && expectedIsUser) || (scope === 'user' && !expectedIsUser))) return;
        const mesEl = findMessageElementByEventArg(arg);
        if (force) {
            // Refresh the scene context on forced updates (message edits/updates) so
            // recent-message info (combinedRecent) is never stale. The matcher cache
            // is intentionally left intact: unchanged matchers are served from cache
            // and only recompiled when the scene/config signature actually changes.
            icaRuntime.sceneCtxCache = null;
            icaRuntime.sceneCtxKey = '';
        }
        const sceneCtx = getIcaSceneContextCached();
        const compiled = getCompiledAvatarMatchersCached(s, sceneCtx);
        if (mesEl) decorateMessageElement(mesEl, compiled, s, sceneCtx, force);
        else scheduleIcaReprocess({ force });
    };
    const onChatChanged = () => {
        clearPendingIcaAsync();
        invalidateIcaMatcherCache();
        clearAllIcaDecorations();
        const s = getInlineAvatarSettings();
        syncIcaChatLockUI();
        if (!s.enabled || !isIcaAllowedInActiveChat(s)) return;
        syncCharactersFromCurrentChat();
        renderInlineAvatarManagerUI();
        scheduleIcaTimer(() => { if (getInlineAvatarSettings().enabled) scheduleIcaReprocess({ force: true }); }, 100);
        if (s.autoScanPngCard) {
            const ctx = getActiveContext(), key = `${ctx.chatId || ''}:${ctx.characterId || ctx.name2 || ''}`;
            if (key && icaRuntime.lastAutoScannedKey !== key) {
                icaRuntime.lastAutoScannedKey = key;
                scanActivePngCard({ auto: true }).catch(err => debugLog('Auto PNG scan error:', err?.message));
            }
        }
    };
    icaRuntime.handlers = [
        [evTypes.CHARACTER_MESSAGE_RENDERED, arg => processRendered(arg, false, false)],
        [evTypes.USER_MESSAGE_RENDERED, arg => processRendered(arg, true, false)],
        [evTypes.MESSAGE_UPDATED, arg => processRendered(arg, false, true)],
        [evTypes.CHAT_CHANGED, onChatChanged],
    ].filter(([evName]) => Boolean(evName));
    for (const [evName, fn] of icaRuntime.handlers) evSource.on(evName, fn);
    icaRuntime.eventsRegistered = true;
}

function unregisterInlineAvatarEvents() {
    if (!icaRuntime.eventsRegistered || !icaRuntime.handlers) return;
    const evSource = getEventSource();
    if (evSource) {
        for (const [evName, fn] of icaRuntime.handlers) {
            try {
                if (typeof evSource.removeListener === 'function') evSource.removeListener(evName, fn);
                else if (typeof evSource.off === 'function') evSource.off(evName, fn);
            } catch { /* ignore */ }
        }
    }
    icaRuntime.handlers = null;
    icaRuntime.eventsRegistered = false;
}

function enableInlineAvatars() {
    hydrateInlineAvatarSettings();
    applyIcaAvatarSizeToDom(getInlineAvatarSettings().avatarSize);
    invalidateIcaMatcherCache();
    registerInlineAvatarEvents();
    syncIcaChatLockUI();
    renderInlineAvatarManagerUI();
    if (!isIcaAllowedInActiveChat(getInlineAvatarSettings())) { clearAllIcaDecorations(); return; }
    syncCharactersFromCurrentChat();
    runIcaReprocess({ force: true });
}
function disableInlineAvatars() {
    unregisterInlineAvatarEvents();
    clearPendingIcaAsync();
    clearAllIcaDecorations();
    revokeAllIcaObjectUrls();
    invalidateIcaMatcherCache();
    icaRuntime.pendingZipAssets = [];
    icaRuntime.pendingUploadTarget = null;
}

function renderIcaZipTrayUI() {
    if (typeof document === 'undefined') return;
    const tray = document.getElementById('nm-ica-zip-tray');
    if (!tray) return;
    const items = icaRuntime.pendingZipAssets || [];
    if (!items.length) { tray.style.display = 'none'; tray.innerHTML = ''; return; }
    const charEntries = Object.values(getInlineAvatarSettings().characters || {});
    const rowsHtml = items.map(it => {
        const selId = it.suggestedCharId || (charEntries.find(c => normalizeCharacterMatchKey(c.name) === normalizeCharacterMatchKey(it.suggestedName))?.id || '');
        const opts = [
            `<option value="">-- Pick or Create "${escapeHtml(it.suggestedName || it.filename)}" --</option>`,
            ...charEntries.map(c => `<option value="${escapeHtml(c.id)}" ${c.id === selId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`),
            ...(it.suggestedName && !charEntries.some(c => normalizeCharacterMatchKey(c.name) === normalizeCharacterMatchKey(it.suggestedName))
                ? [`<option value="__new__:${escapeHtml(it.suggestedName)}" ${!selId ? 'selected' : ''}>+ New: ${escapeHtml(it.suggestedName)}</option>`] : []),
        ].join('');
        return `<div class="nm-ica-tray-item" data-zip-id="${escapeHtml(it.id)}">${it.previewUrl ? `<img class="nm-ica-tray-thumb" src="${escapeHtml(it.previewUrl)}" alt="">` : ''}<div class="nm-ica-slot-info" style="min-width:120px;"><b>${escapeHtml(it.filename)}</b><span class="nm-hint">${escapeHtml(it.reason || '')}</span></div><div class="nm-ica-tray-controls"><select class="text_pole nm-ica-tray-char">${opts}</select><select class="text_pole nm-ica-tray-slot" style="max-width:115px;"><option value="default" ${it.variant !== 'alt' ? 'selected' : ''}>Default</option><option value="alt" ${it.variant === 'alt' ? 'selected' : ''}>Alternate / Secondary</option></select><button type="button" class="menu_button nm-btn-save nm-ica-tray-assign">Assign</button><button type="button" class="menu_button nm-ica-tray-dismiss" title="Dismiss">×</button></div></div>`;
    }).join('');
    tray.innerHTML = `<div class="nm-row-between"><b>Pending / Unassigned &amp; Numbered Duplicate Assets (${items.length})</b><button type="button" id="nm-ica-tray-clear" class="menu_button">Clear Tray</button></div><div class="nm-ica-tray-list">${rowsHtml}</div>`;
    tray.style.display = 'flex';
}

function renderInlineAvatarManagerUI() {
    if (typeof document === 'undefined') return;
    const listEl = document.getElementById('nm-ica-char-list');
    if (!listEl) return;
    const entries = Object.values(getInlineAvatarSettings().characters || {});
    if (!entries.length) {
        listEl.innerHTML = '<div class="nm-hint">No characters added yet. Add a character above, click "Sync Chat Characters", or import a PNG/ZIP pack.</div>';
        return;
    }
    const renderSlot = (entry, slotKey, label, manualFlag) => {
        const av = entry[slotKey], slotName = slotKey === 'altAvatar' ? 'alt' : 'default';
        const thumb = av?.url ? `<img class="nm-ica-thumb" src="${escapeHtml(av.url)}" alt="">` : '<div class="nm-ica-thumb nm-ica-thumb-empty">None</div>';
        const tag = av?.url ? `${av.storageType === 'data-url-fallback' ? 'inline' : av.storageType === 'character-card' ? 'card' : 'saved'}${manualFlag ? ' • manual' : ''}` : 'empty';
        return `<div class="nm-ica-slot">${thumb}<div class="nm-ica-slot-info"><span class="nm-hint"><b>${escapeHtml(label)}</b> (${escapeHtml(tag)})</span><div class="nm-ica-slot-actions"><button type="button" class="menu_button nm-ica-upload-slot" data-char-id="${escapeHtml(entry.id)}" data-slot="${slotName}">${av?.url ? 'Replace' : 'Upload'}</button>${av?.url ? `<button type="button" class="menu_button nm-ica-clear-slot" data-char-id="${escapeHtml(entry.id)}" data-slot="${slotName}">Remove</button>` : ''}</div></div></div>`;
    };
    listEl.innerHTML = entries.map(entry => {
        const d = generateDefaultTriggersForCharacter(entry.name);
        const hint = d.first ? `Auto triggers: "${d.full}", "${d.first}"` : `Auto trigger: "${d.full}"`;
        return `<div class="nm-ica-char-card" data-char-id="${escapeHtml(entry.id)}"><div class="nm-ica-char-top"><div><b>${escapeHtml(entry.name)}</b><div class="nm-hint">${escapeHtml(hint)}</div></div><button type="button" class="menu_button nm-ica-del-char" data-char-id="${escapeHtml(entry.id)}" title="Delete character rule">Delete</button></div><div class="nm-ica-slots">${renderSlot(entry, 'defaultAvatar', 'Default Avatar', entry.manualDefault)}${renderSlot(entry, 'altAvatar', 'Alternate / Secondary', entry.manualAlt)}</div><label class="nm-field"><span>Custom Trigger Aliases (comma-separated, e.g., Seraphine Rothwell, Seraphine, Lady Sera)</span><input type="text" class="text_pole nm-ica-char-aliases" data-char-id="${escapeHtml(entry.id)}" value="${escapeHtml(entry.aliases || '')}" placeholder="Add aliases, nicknames, or explicit last name"></label><div class="nm-grid-2"><label class="nm-field"><span>Match Mode</span><select class="text_pole nm-ica-char-mode" data-char-id="${escapeHtml(entry.id)}"><option value="default" ${(!entry.matchMode || entry.matchMode === 'default') ? 'selected' : ''}>Default (Full + First)</option><option value="custom_only" ${entry.matchMode === 'custom_only' ? 'selected' : ''}>Custom Aliases Only</option><option value="include_last" ${entry.matchMode === 'include_last' ? 'selected' : ''}>Include Last Name</option><option value="disabled" ${entry.matchMode === 'disabled' ? 'selected' : ''}>Disabled</option></select></label><label class="nm-field"><span>Action / Behavior</span><select class="text_pole nm-ica-char-action" data-char-id="${escapeHtml(entry.id)}"><option value="badge" ${(!entry.action || entry.action === 'badge') ? 'selected' : ''}>Inline Avatar Badge</option><option value="highlight" ${entry.action === 'highlight' ? 'selected' : ''}>Avatar + Highlight Name</option><option value="switch_variant" ${entry.action === 'switch_variant' ? 'selected' : ''}>Switch Variant on Keyword</option></select></label></div><label class="nm-field"><span>Per-Character Variant Keywords (optional, comma-separated)</span><input type="text" class="text_pole nm-ica-char-vkw" data-char-id="${escapeHtml(entry.id)}" value="${escapeHtml(entry.variantKeywords || '')}" placeholder="Optional extra keywords for switching to Alt"></label></div>`;
    }).join('');
}

function syncInlineAvatarSettingsToUI() {
    if (typeof document === 'undefined') return;
    const ica = getInlineAvatarSettings(), section = document.getElementById('nm-ica-section');
    if (!section) return;
    for (const el of section.querySelectorAll('[data-nm-ica-setting]')) {
        const val = getByPath(ica, el.dataset.nmIcaSetting);
        if (el.type === 'checkbox') el.checked = Boolean(val);
        else el.value = val ?? '';
    }
    syncIcaChatLockUI();
}

function bindInlineAvatarUIEvents() {
    if (typeof document === 'undefined') return;
    const section = document.getElementById('nm-ica-section');
    if (!section || section.dataset.nmIcaBound) return;
    section.dataset.nmIcaBound = '1';

    section.addEventListener('change', async (e) => {
        const t = e.target;
        if (!t) return;
        const settingEl = t.closest?.('[data-nm-ica-setting]');
        if (settingEl) {
            const ica = getInlineAvatarSettings(), path = settingEl.dataset.nmIcaSetting;
            const val = settingEl.type === 'checkbox' ? settingEl.checked : (path === 'avatarSize' ? clampIcaAvatarSize(settingEl.value) : settingEl.value);
            setByPath(ica, path, val);
            if (path === 'avatarSize') {
                ica.avatarSizeUserSet = true;
                applyIcaAvatarSizeToDom(val);
                persistInlineAvatarSettings(false);
                return;
            }
            persistInlineAvatarSettings(false);
            if (path === 'enabled') { if (val) enableInlineAvatars(); else disableInlineAvatars(); }
            else if (ica.enabled) scheduleIcaReprocess({ force: true });
            return;
        }
        if (t.classList?.contains('nm-ica-char-aliases') || t.classList?.contains('nm-ica-char-mode') || t.classList?.contains('nm-ica-char-action') || t.classList?.contains('nm-ica-char-vkw')) {
            const ica = getInlineAvatarSettings(), entry = ica.characters?.[t.dataset.charId];
            if (!entry) return;
            if (t.classList.contains('nm-ica-char-aliases')) entry.aliases = t.value;
            else if (t.classList.contains('nm-ica-char-mode')) entry.matchMode = t.value;
            else if (t.classList.contains('nm-ica-char-action')) entry.action = t.value;
            else if (t.classList.contains('nm-ica-char-vkw')) entry.variantKeywords = t.value;
            entry.updatedAt = Date.now();
            persistInlineAvatarSettings(false);
            invalidateIcaMatcherCache();
            if (ica.enabled) scheduleIcaReprocess({ force: true });
            return;
        }
        if (t.id === 'nm-ica-png-file' || t.id === 'nm-ica-zip-file') {
            const file = t.files?.[0]; t.value = '';
            if (file) await (t.id === 'nm-ica-png-file' ? inspectLocalPngFile(file) : importZipAssetPack(file));
            return;
        }
        if (t.id === 'nm-ica-single-img-file') {
            const file = t.files?.[0]; t.value = '';
            const target = icaRuntime.pendingUploadTarget; icaRuntime.pendingUploadTarget = null;
            if (file && target) {
                const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] || 'png').toLowerCase();
                if (!ICA_SUPPORTED_IMAGE_EXTS.has(ext)) { setIcaStatus(`Unsupported image format "${ext}". Use .webp, .png, .jpg, or .jpeg.`, true); return; }
                const charEntry = getInlineAvatarSettings().characters?.[target.charId];
                if (!charEntry) return;
                const up = await uploadPersistentImage(new Uint8Array(await file.arrayBuffer()), ext, `${charEntry.name}_${target.slot}`, charEntry.name);
                if (!up.ok) { setIcaStatus(up.error || 'Image upload failed.', true); return; }
                await assignImageToCharacterSlot(target.charId, target.slot, up, { manual: true, confirmOverwrite: false });
                setIcaStatus(`Saved ${target.slot === 'alt' ? 'Intimacy/Alt' : 'Default'} avatar for "${charEntry.name}".`, false);
            }
        }
    });

    section.addEventListener('click', async (e) => {
        const t = e.target;
        if (!t) return;
        try {
            if (t.closest?.('#nm-ica-clear-status')) { clearIcaStatus(); return; }
            if (t.closest?.('#nm-ica-btn-lock-chat')) { lockIcaToCurrentChat(); return; }
            if (t.closest?.('#nm-ica-btn-unlock-chat')) { unlockIcaChatLock(); return; }
            if (t.closest?.('#nm-ica-btn-reset-chat')) { resetIcaForCurrentChat(); return; }
            if (t.closest?.('#nm-ica-btn-reset-all')) { resetAllIcaData(); return; }
            if (t.closest?.('#nm-ica-btn-scan-png')) { await scanActivePngCard({ auto: false }); return; }
            if (t.closest?.('#nm-ica-btn-pick-png')) { document.getElementById('nm-ica-png-file')?.click(); return; }
            if (t.closest?.('#nm-ica-btn-import-zip')) { document.getElementById('nm-ica-zip-file')?.click(); return; }
            if (t.closest?.('#nm-ica-btn-sync-chars')) { syncCharactersFromCurrentChat(); renderInlineAvatarManagerUI(); setIcaStatus('Synced active chat character(s) into Inline Avatar Manager.', false); return; }
            if (t.closest?.('#nm-ica-btn-reprocess')) { const n = runIcaReprocess({ force: true }); setIcaStatus(`Reprocessed chat messages (${n} decorated).`, false); return; }
            if (t.closest?.('#nm-ica-tray-clear')) { clearPendingZipTray(); return; }
            if (t.closest?.('#nm-ica-btn-add-char')) {
                const inp = document.getElementById('nm-ica-new-char-name'), name = (inp?.value || '').trim();
                if (!name) { setIcaStatus('Enter a character name first.', true); return; }
                upsertIcaCharacter(name); persistInlineAvatarSettings(false);
                if (inp) inp.value = '';
                renderInlineAvatarManagerUI(); renderIcaZipTrayUI();
                setIcaStatus(`Added "${name}" to Inline Avatar Manager.`, false);
                return;
            }
            const uploadBtn = t.closest?.('.nm-ica-upload-slot');
            if (uploadBtn) { icaRuntime.pendingUploadTarget = { charId: uploadBtn.dataset.charId, slot: uploadBtn.dataset.slot || 'default' }; document.getElementById('nm-ica-single-img-file')?.click(); return; }
            const clearBtn = t.closest?.('.nm-ica-clear-slot');
            if (clearBtn) {
                const ica = getInlineAvatarSettings(), entry = ica.characters?.[clearBtn.dataset.charId];
                if (!entry) return;
                if (clearBtn.dataset.slot === 'alt') { entry.altAvatar = null; entry.manualAlt = false; } else { entry.defaultAvatar = null; entry.manualDefault = false; }
                entry.updatedAt = Date.now(); persistInlineAvatarSettings(false); renderInlineAvatarManagerUI();
                if (ica.enabled) scheduleIcaReprocess({ force: true });
                return;
            }
            const delBtn = t.closest?.('.nm-ica-del-char');
            if (delBtn) {
                const ica = getInlineAvatarSettings(), id = delBtn.dataset.charId, name = ica.characters?.[id]?.name || 'character';
                if (ica.characters?.[id]) {
                    delete ica.characters[id]; persistInlineAvatarSettings(false); renderInlineAvatarManagerUI(); renderIcaZipTrayUI();
                    if (ica.enabled) scheduleIcaReprocess({ force: true });
                    setIcaStatus(`Removed "${name}" from Inline Avatar Manager.`, false);
                }
                return;
            }
            const assignBtn = t.closest?.('.nm-ica-tray-assign');
            if (assignBtn) {
                const itemEl = assignBtn.closest('.nm-ica-tray-item'), zipId = itemEl?.dataset?.zipId;
                const asset = icaRuntime.pendingZipAssets.find(x => x.id === zipId);
                if (!asset) return;
                const charSelVal = itemEl.querySelector('.nm-ica-tray-char')?.value || '', slotVal = itemEl.querySelector('.nm-ica-tray-slot')?.value || 'default';
                if (!charSelVal) { setIcaStatus('Select a target character before assigning.', true); return; }
                let charId = charSelVal, charName = '';
                if (charSelVal.startsWith('__new__:')) {
                    charName = charSelVal.slice(8).trim();
                    const res = upsertIcaCharacter(charName);
                    if (!res) return;
                    charId = res.id;
                } else {
                    charName = getInlineAvatarSettings().characters?.[charId]?.name || asset.suggestedName || 'Character';
                }
                const up = asset.bytes ? await uploadPersistentImage(asset.bytes, asset.ext, asset.filename.replace(/\.[^.]+$/, ''), charName) : { ok: true, url: asset.url, storageType: 'external-ref', filename: asset.filename };
                if (!up.ok) { setIcaStatus(up.error || 'Failed to upload asset.', true); return; }
                const res = await assignImageToCharacterSlot(charId, slotVal, up, { manual: true, confirmOverwrite: true });
                if (res.assigned) {
                    icaRuntime.pendingZipAssets = icaRuntime.pendingZipAssets.filter(x => x.id !== zipId);
                    renderIcaZipTrayUI();
                    setIcaStatus(`Assigned "${asset.filename}" as ${slotVal === 'alt' ? 'Intimacy/Alt' : 'Default'} avatar for "${charName}".`, false);
                }
                return;
            }
            const dismissBtn = t.closest?.('.nm-ica-tray-dismiss');
            if (dismissBtn) {
                const zipId = dismissBtn.closest('.nm-ica-tray-item')?.dataset?.zipId;
                icaRuntime.pendingZipAssets = icaRuntime.pendingZipAssets.filter(x => x.id !== zipId);
                renderIcaZipTrayUI();
            }
        } catch (err) {
            setIcaStatus(err?.message || String(err), true);
        }
    });
}

function initInlineAvatars() {
    const ica = hydrateInlineAvatarSettings();
    syncInlineAvatarSettingsToUI();
    bindInlineAvatarUIEvents();
    if (ica.enabled) {
        enableInlineAvatars();
        if (ica.autoScanPngCard) {
            const ctx = getActiveContext(), key = `${ctx.chatId || ''}:${ctx.characterId || ctx.name2 || ''}`;
            if (key && icaRuntime.lastAutoScannedKey !== key) {
                icaRuntime.lastAutoScannedKey = key;
                scanActivePngCard({ auto: true }).catch(err => debugLog('Initial auto PNG scan error:', err?.message));
            }
        }
    } else {
        disableInlineAvatars();
        renderInlineAvatarManagerUI();
    }
}



async function bootICAExtension() {
    const settingsHtml = await renderExtensionTemplateAsync('third-party/NexusMemory-ICA', 'settings');
    const target = document.querySelector('#extensions_settings');
    if (!target) throw new Error('SillyTavern extension settings container was not found.');
    target.insertAdjacentHTML('beforeend', settingsHtml);
    initInlineAvatars();
}
jQuery(async () => {
    try { await bootICAExtension(); }
    catch (error) { console.error('[NexusMemory ICA] Extension startup failed:', error); }
});
