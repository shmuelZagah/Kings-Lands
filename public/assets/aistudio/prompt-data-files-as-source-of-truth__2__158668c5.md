# Task: make the shipped data files the single source of truth (retire the browser draft as an override layer)

## Problem
The labs (Units & Buildings, Animation/Studio, map editor) keep their edits in a browser draft
(`localStorage` key `kings_lands_data_registry_draft_v1`, `DRAFT_STORAGE_KEY` in `src/data/dataRegistry.js`).
The draft is loaded BEFORE the files and wins per id with a whole-object copy (`buildOverridesPayload` →
`hydrateBundleFromOverrides`, ~lines 596–930; `loadInitialBundle`, ~1317). Consequences seen in practice:

- A stale full copy of an entry (e.g. `guard_tower` saved while it was a `partialOnly` "Wall Tower") silently hides every later
  change to that entry in the files, and the entry stays invisible in the lab although the game/files have it.
  The "Shipped files updated — overrides merged cleanly" notice is wrong: whole objects win, nothing is merged.
- The lab and the real game can show different data (the game reads the files, the lab reads files + draft).
- Derived data (partial buildings projected into `buildings.buildings` by `projectPartialBuildingsIntoBuildingsMap`)
  can leak into the draft and later collide with real ids.
- A partial building's definition exists twice (buildings map entry and the copy embedded in its linear-structure type);
  only the Partial Buildings tab used to mirror edits between them (`syncPartialDef` in `unitsBuildingsLabApp.js`).
  `UnitsBuildingsStateManager._syncPartialDefsFromBuildingsMap()` now syncs on save; long term there should be one copy.

## Goal
The data files under `src/data/shared/` (+ `order.json`, split layout from `src/data/dataLayout.js`, built by
`scripts/data/build.mjs`) are the only state. The game, the sim worker, the dev server and the labs all start by reading them.
What is in the files is what appears in the game. Restarting the server = a normal game start, no hidden local state.

## What to do
1. **Dev write endpoint.** Add a vite dev-server plugin (`vite.config.js`) with a small POST endpoint (dev only; never in the
   production build) that receives the changed data sections and writes them to `src/data/shared/*.json` using the existing
   split/assemble logic (`splitBundle` / `assembleBundle` in `src/data/dataLayout.js`, incl. `withoutProjectedPartialBuildings`
   and `order.json`). Write only the files whose content actually changed, atomically (temp file + rename), pretty-printed
   exactly like `scripts/data/build.mjs` so git diffs stay minimal. Reject paths outside `src/data/shared/`.
   Make sure writing these files does not trigger a full-page HMR reload of a running lab/game (ignore or handle that path).
2. **Registry save path.** In `src/data/dataRegistry.js` replace "persist overrides to localStorage" (`persistOverridesToStorage`,
   `commitBundle`) with "send changed sections to the endpoint". Keep the debounce already used by the labs (`scheduleSave`,
   `saveAll` in `src/tools/units_buildings/unitsBuildingsStateManager.js`, and the equivalents in `src/tools/studio/studioStateManager.js`,
   `src/tools/heroes/heroStateManager.js`, `src/tools/map_editor/mapStateManager.js`). Saving must not block the UI; large files
   (`buildingSkins`, `unitsVisuals`, meshes — megabytes) are written per section, only when that section changed.
3. **Load path.** `loadInitialBundle` loads the files only. Remove draft hydration/merge (`hydrateBundleFromOverrides`,
   `migrateDraftData`/`pruneDraftForRuntime` usage for drafts, `loadFromLegacyStorageKeys`, the "overrides merged cleanly" notice).
   Keep file-format migrations that are about the FILES, not the draft.
3b. **Safety net, optional and small.** A localStorage copy may remain only as a crash backup written when the endpoint call fails;
   it must never override file contents. On startup, if a backup exists and differs from the files, show a clear
   "unsaved local changes" notice with Restore / Discard — never apply it silently. Delete any old
   `kings_lands_data_registry_draft_v1` / legacy keys on first load after this change (one-time cleanup).
4. **Production / no dev server.** When the endpoint is unavailable (production build, cloud preview) the labs load the files
   read-only and show a visible "read-only: cannot save" state instead of falling back to a hidden draft.
5. **Single copy of partial buildings.** Remove the duplicate: keep the partial building definition only once (in
   `buildings.buildings` flagged `partialOnly`, or only inside the linear-structure type — pick one), update
   `linearStructureRules.js` (`normalizeLinearStructureType`, `projectPartialBuildingsIntoBuildingsMap`), `dataLayout.js`,
   the lab (`unitsBuildingsLabApp.js` `syncPartialDef`, kind switch handler, `createLinearStructureType`), migrate
   `src/data/shared/*.json`, and delete `_syncPartialDefsFromBuildingsMap`. Projected/derived defs must never be written to files.
6. **Cleanup.** Remove dead code and docs that describe the draft (`src/tools/studio/DATA_CONTRACT.md` item 7, the header comment of
   `dataRegistry.js`), keep `FILE_VERSIONS`/snapshot hashing only where the sim snapshot needs them.

## Races in the Units & Buildings lab (do this together with the above)
Races already exist in the data (`src/data/races/<race>.json` identity cards with `bases/units/buildings/heroes/gear/animations`
references; `BASE_ONLY_RACE_IDS` in `src/data/dataLayout.js` for races that only have a base unit). The lab does not expose them yet.
7. **Race selector.** Add a race selector in the left side of the Units & Buildings lab (lab shell `src/tools/units_buildings/unitsBuildingsLabApp.js`).
   It scopes the WHOLE lab: every tab (Units, Buildings, Partial Buildings, Add-ons, Weapons & Tools) lists and creates only that race's
   content plus clearly marked shared content. Races that currently have only a base unit simply show empty lists.
8. **Base-only races.** A race that has only a base character must not list that base as a fighter/unit in the lab; the base stays
   selectable as a base unit in the Animation Lab (`src/tools/studio/**`).
9. **Per-race buildings file.** Each race gets its own buildings data file (`races/<race>/buildings.json`: that race's buildings, its
   partial building types and building visuals), referenced from the race card's existing `buildings` field. `shared/buildings.json`
   keeps only what several races use (economy, categories, upgrades, build traits, common buildings). A building created in the lab is
   written to the selected race's file (to `shared` only when the user marks it shared). Building ids stay globally unique because
   slots, `partialBases`, requirements and the sim reference them by id across races. Update `splitBundle`/`assembleBundle`
   (`src/data/dataLayout.js`), `order.json`, `scripts/data/build.mjs`, `src/data/dataFiles.generated.js`, `src/data/DATA_LAYOUT.md`
   and the split tests (`tests/regression/data_split_equality.test.mjs`, `tests/regression/races_registry.test.mjs`).

## Out of scope (do not do)
- Do NOT split or restructure any other data files or folders. Units, gear, animations, heroes and `bases/` stay exactly as they are;
  new units/heroes/skins are written to the file their type already uses (race-scoped where that already exists).
- Models/GLB-derived mesh data is untouched: it is authored once and stays where it is. The only requirement is the "write only the
  sections that changed" rule above, so saving a building or unit never rewrites a model or skin file.
- No per-building file split and no other new storage formats (binary/compressed meshes are a separate decision for later).

## Constraints
- Other AIs work in parallel in the same repo: touch only what the steps above need, fetch and sync with `origin/main` first,
  keep each change small and reviewable, one commit per coherent step.
- No behavior change for the game itself: simulation determinism and snapshot hashes must stay identical for unchanged data.
- Run `npm run data:check`, `npm run build`, `npm test` (known pre-existing failures: 4 in `tests/skinned_import_and_anim.test.mjs`).
  Add tests: write endpoint round-trip (data → files → data equal, only changed files rewritten), a lab session that edits a building
  and sees the file change, "stale entry in files is never hidden" regression, split-equality (`tests/regression/data_split_equality.test.mjs`).
- Verify in a real browser against `npx vite` with `?units-lab=1` (edit → file on disk changes → reload shows it; `guard_tower` visible).
