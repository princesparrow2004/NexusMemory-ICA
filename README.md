# NexusMemory ICA

A standalone SillyTavern extension containing the Inline Character Avatars (ICA) module ported from Nexus Memory V4. It does not load or depend on Nexus Memory's WKW, memory extraction, lorebook, or context-injection systems.

## Features retained

- Per-character portrait ownership with default and intimacy/alternate slots.
- Full-name, first-name, last-name (optional), and custom-alias matching.
- Per-character match modes, inline badge/highlight behavior, and per-character variant keywords.
- Every-mention, first-mention-per-message, and active-scene display frequency.
- AI-only, user-only, or both message scopes.
- Default, alternate, and keyword-driven automatic variant selection.
- Avatar sizing and circular/rounded presentation.
- Character-card PNG metadata inspection (chara, ccv3, tEXt, zTXt, iTXt), embedded portrait extraction, and active/local PNG inspection.
- Individual image uploads, ZIP portrait-pack import, pending/unassigned asset tray, conflict preservation, duplicate handling, and character syncing.
- Persistent SillyTavern image uploads with compact inline fallback, extension-settings persistence, and a localStorage recovery backup.
- Debounced message reprocessing, event lifecycle cleanup, cache invalidation, and duplicate-decoration protection.

The manager has no fixed two-character or small portrait-count cap; it stores portrait slots per character and renders the full character list.

## Importing portrait ZIPs

Supports ordinary portrait ZIPs whose filenames identify characters, plus the Scenario Importer ICA-only package format:

- `manifest.json` with format `nexus-memory-ica-assets`
- `ica/manifest.json` with `assets[]`
- `character_avatar` and `intimacy_portrait` assets under `ica/assets/`

Manifest paths are validated before matching files are read. Unrelated files are ignored. Existing portraits are preserved and conflicts are sent to the assignment tray rather than overwritten.

## Install

Install this repository as a SillyTavern third-party extension, then reload SillyTavern. The settings panel appears under Extensions.

## Data compatibility

ICA uses the existing `nexusMemoryInlineAvatars` extension-settings namespace and `nm_inline_avatars_backup` localStorage backup key so previously saved ICA profiles can be hydrated without installing Nexus Memory. Image files uploaded to SillyTavern remain in its image storage. The extension does not inject image bytes or ICA records into chat context.

## Development

Run `npm test` to syntax-check the extension and run static regression checks.
