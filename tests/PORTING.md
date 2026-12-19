# Porting and validation notes

The initial standalone implementation was extracted from the original Nexus Memory V4 ICA module at the `greenfield-next` source revision. Nexus Memory-specific memory-state and scene-presence lookups were removed; SillyTavern chat context remains the source for active character and scene matching.

The existing ICA settings namespace and local backup key are intentionally retained for compatibility. The standalone extension owns its own settings panel, stylesheet, manifest, boot lifecycle, and tests.

The ICA-only ZIP importer accepts the Scenario Importer `nexus-memory-ica-package` manifest at `ica/manifest.json`, maps only `character_avatar` and `intimacy_portrait` assets, and rejects unsafe manifest paths.
