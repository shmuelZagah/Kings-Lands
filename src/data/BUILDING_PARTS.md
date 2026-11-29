# Building parts (stage 1)

A building has a list of **parts** (`buildings.<id>.parts` in `src/data/shared/buildings.json`). Schema, defaults, level
filtering, legacy conversion and validation: `src/data/buildingParts.js` (the only place that knows the schema).

| kind | what | extra fields |
|---|---|---|
| `model` | something you see | `model:{type:'glb'|'prefab'|'primitive', ref}` |
| `fire_point` | where arrows are shot from (no tower needed) | `range, damage, reloadMinTicks, reloadMaxTicks, volleyCount, elevationRangeBonus, levelStats?` |
| `exit_point` | where units come out (facing = the building facing (rot not used yet)) | - |

Common: `id, kind, name, parent (group id | null), enabled, pos[3] (metres from the building centre, y up), rot[3] (rad), scale[3], minLevel, maxLevel|null`.

## Reading / writing
- Read: `effectiveParts(bDef, sharedBuildingWatchtower)` - stored parts, or the old tower fields converted (so nothing changes until a building is edited).
- Write: `dataRegistry.saveBuilding(id, { ...bDef, parts })` (validated: broken parts are rejected with a message). Never write another way.
- Create: `newPart(kind, overrides, existingParts)`. Level filter: `partsActiveAtLevel(parts, level)`. Stats at a level: `fireStatsAtLevel(part, level)`.
- Part animation: keyframe tracks use the part id as joint name (`tracks.<partId>`), like `tracks.torso`.

## Studio
`buildBuildingsStudioViewData` (buildingStudioAdapter.js) makes every part a joint under `torso` named by the part id and sets
`unit.parts`, `unit.hiddenJoints` (head, turret_socket, cape_back, quiver_back: never show), `unit.jointLabels`. Rig mode edits of such a joint must be written back
to the matching `parts[i]` (pos/rot/scale) and saved via `saveBuilding`; torso/pelvis edits keep going to `studioRig`.

## Simulation (stage 2)
Only buildings with STORED `parts` use them (buildings without are untouched, so nothing changes until edited):
- `fire_point` (active at the building's level, stats via `fireStatsAtLevel`) shoots on its own cooldown; **no tower / `hasWatchtower` needed**. A stored-parts building with no fire point never shoots.
- `exit_point`: the first active one is where recruited units appear (building-local offset: +Z = facing, +X = right); the muster spot is in front of it.
- `model` parts: drawn on the building body in the game: primitives and imported **glb with textures** (the file is stored inside the part: `model:{type:'glb', glbBase64, fitSize}`; prefab parts are not drawn yet).
- `enabled:false` switches a part off everywhere in the game (no model, no shooting, no exit); the Studio shows it dimmed.
- Not yet parts-driven: garrison exits, hero spawn, vision, the HUD tower icon and the AI still use the old tower fields.

## Who edits what
- **Studio (animation lab, Rig):** add / move / group / delete model parts, groups, the exit point; move fire points (it cannot add or delete them or edit stats).
- **Units & Buildings lab, Buildings tab, "Fire points":** add / delete fire points, base stats, the level a point first appears (`minLevel`) and per-level modifiers (`levelStats`, only the edited stats). Editing a building that still has the old built-in tower converts it to stored parts first.
- Rendering in the game: model parts follow the body, nested by group; appear when the building reaches their level (also when it levels up while the match runs); the old built-in tower is not drawn once a building has stored parts; parts keep their proportions while the body rises during construction and appear at 70% progress.

## Levels, level clips and glb detail (round 12)
- Number of levels: `getBuildingLevelCount(bDef)` (src/data/buildingParts.js) — 1 when "Has levels" is off, else `maxLevel` (1–10). Every level selector uses it.
- Fire points are the only way a building shoots; `b.hasWatchtower` means "has an active fire point at its level". The old tower fields no longer exist (migrated into `parts`).
- Level decorations (gilded roof, braziers, buttresses) were removed.
- Clips: no `level_up`. `build_construct` is the level entry. Per-level versions are stored as `<type>_human_<clip>_lv<N>` (N >= 2); the game uses the level version if it exists, else the base clip. Entering level N plays `build_construct_lv<N>` only if it exists.
- glb parts: the stored model is full quality (max 16,000 tris at import); `model.detail` (`original|high|medium|low|custom` + `customBudget`) is applied at render time (`src/tools/studio/buildingGlbRender.js`).
