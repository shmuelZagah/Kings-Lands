# Kings Lands — data layout (per race)

The game data no longer lives in five big JSON files. It lives in many small files under `src/data/`,
one **identity card per race**. `dataRegistry.js` is still the only reader/writer; the labs and the game
call the same registry API as before.

```
src/data/
  races/<race>.json            identity card: id, name, teamColors, bases[], units[], heroes[], gear[], animations[], buildings, buildingIds[], partialBuildingIds[], file paths
  races/<race>/units.json      { visuals: {id: unitVisual}, stats: {id: unitStat} }   non-base units of the race
  races/<race>/gear.json       { prefabs: {...} }                                      armour / weapons of the race
  races/<race>/animations.json { keyframes, procedural }                               clips named after the race's units
  races/<race>/buildings.json  { buildings, linearStructures, buildingVisuals, buildingSkins? } race buildings & partial pieces
  races/<race>/heroes.json     { heroes, prefabs }                                     (only races that have heroes)
  bases/<baseId>.json          ONE base character / mount (the heavy meshes)
  shared/                      engineConfig, unitsMeta (palettes, factions, rules), unitStatsMeta (formationRules),
                               buildings, buildingVisuals, linearStructures, weaponTypes, heroesMeta (spell trees...),
                               gear + animations without a race, order.json (original key order, so UI lists keep their order)
  dataLayout.js                splitBundle() / assembleBundle(): pure, tested, used by the build script, the app and the tests
  dataFiles.generated.js       GENERATED static imports of every file above (Vite and node load the same files)
  defaults.js                  assembles the shipped bundle: defaultUnitsVisuals, defaultUnitStats, defaultBuildingsData, ...
```

Rules
* `mirukenkay` is a normal race (card `races/mirukenkay.json`, its gear in `races/mirukenkay/gear.json`); its bases are in `bases/`. `BASE_ONLY_RACE_IDS` (dataLayout.js) lists ids that are bases only, never races; it is empty now.
* Buildings & partial buildings live either in `races/<race>/buildings.json` (`race: "<race>"`) or in `shared/buildings.json` (`race` unset or `"shared"`); `shared/buildings.json` also holds economy, categories, upgrades, and buildTraits. Partial building definitions live once in `buildings.buildings` flagged `partialOnly: true` and are referenced by id from `linearStructures.types`.
* **Files are the single source of truth**: in Vite dev mode, `dataRegistry.js` writes changed sections directly to disk via `POST /__kings_lands/data` (no persistent browser override draft layer).
* Never mutate big mesh arrays in place (see `dataRegistry.js`).

## Registry API for races
`getRaces()` / `getRace(id)` (unchanged: faction definitions), and new: `getRaceCards()`, `getRaceCard(id)`,
`getUnitsForRace(id)`, `getBasesForRace(id)`, `getGearForRace(id)`, `getHeroesForRace(id)`, `getBuildingsForRace(id)`.
All return copies.

## Changing the shipped data (the old "replace units.json" step)
A lab's **Export JSON** still produces the old monolithic files. To ship them:
1. put the exported files in a folder with the old names (`visuals/units.json`, `unitStats.json`, `buildings.json`,
   `buildingVisuals.json`, `heroes.json`, `engineConfig.json`),
2. `node scripts/data/build.mjs split <that folder>`  (rewrites `races/`, `bases/`, `shared/` and the generated index),
3. run the tests, commit.
`node scripts/data/build.mjs index` only regenerates `dataFiles.generated.js` (after adding a file by hand);
`node scripts/data/build.mjs check` prints what the files assemble to.

## How to add a race (checklist)
1. Add the race to `factions` in `shared/unitsMeta.json` (`displayName`, `teamColors`).
2. Create `races/<race>.json` (copy another card, set `id`, `name`; lists may start empty) and the files it points to
   (`units.json`, `gear.json`, `animations.json` as `{}`-shaped like the others).
3. Add its base character(s) as `bases/<baseId>.json` (a unit visual with `"race": "<race>"`) and its unit stats in
   `races/<race>/units.json` → `stats` (with `"race": "<race>"`).
4. `node scripts/data/build.mjs index`, then `node --test tests/regression/data_split_equality.test.mjs`.
   Nothing else: no code changes.
(Faster: create the race in the labs, Export JSON, and use the `split` command above.)

## The simulation
The sim never reads the registry or localStorage for game data. `dataRegistry.getSimSnapshot()` produces a frozen,
versioned snapshot (`src/sim/simConfig.js`); `SimBridge` sends it with the INIT of a NEW match and the worker's
`GameState` applies it with `applySimSnapshot` (the only place that changes sim data). Lab edits reach the next
match; a running match keeps the snapshot it started with (the live `SYNC_*` commands were removed).
Tests: `tests/regression/sim_snapshot.test.mjs`, `data_split_equality.test.mjs`, `races_registry.test.mjs`.

## Building rules (shared/buildings.json)

Top level: `economy`, `buildingCategories` (`[{ id, name }]`, edited in the Units & Buildings lab), `buildings`.
Per building (all optional, helpers in `src/data/buildingRules.js`):

| field | meaning |
|---|---|
| `category` | id from `buildingCategories` - the worker menu shows one circle per category, buildings without one share a last circle (while nothing is categorized the menu is a flat list) |
| `requires` | `[{ building, level }]` - the team must own a completed building of at least that level; enforced in `PLACE_BUILDING` (sim), the AI planner and the menu |
| `maxGarrison` / `garrisonRangeBonusMeters` / `garrisonCanShoot` | squads that may enter (0 = cannot enter), extra range for the archers inside (default 6), whether they shoot (default true) |
| `abilities` | `[{ type, ... }]` (radius = `abilityRadiusMeters` below), types `heal_aura` and `buff_aura` (see `ABILITY_TYPES`); the range ring shows on hover and selection |
| `upgrades` (building) | ids of the global upgrades this building researches (picked in the lab) |
| `abilityRadiusMeters` | ONE radius for every ability of the building (heal, defense, attack, firing range) |
| `parts[kind=garrison_point]` | where arrows of garrisoned companies start (max one; edited in the animation Studio) |
| `abilities[buff_aura]` | `attackPercent`, `defensePercent`, `rangePercent` (all percent; +20 = 20% more; range applies to ranged units). Default 20 / 20 / 0 = the old banner house |

Old flat aura fields (`auraRadiusMeters`, `healPerTick`, ...) in saved data migrate to `abilities` on load.


## Upgrades (`buildings.json -> upgrades`)

Global per team; definitions are edited in the lab (building inspector -> Upgrades). Code: `src/data/upgradeRules.js`.

| Field | Meaning |
|---|---|
| `id`, `name` | identity |
| `effect` | `melee_attack` / `all_defense` / `ranged_power` / `fire_arrows` (behaviour is code; numbers are data) |
| `mode` | `levels` (bought level by level) or `toggle` (bought once) |
| `icon` | optional small `data:image` for the upgrade (used by levels without their own) |
| `levels[]` | `valuePercent` (total bonus at that level; for fire arrows: the base ignite chance of a hit), `cost`, `trainTicks`, `requiresBuildingLevel`, optional `icon` |

Researched levels live in `gameState.teamUpgrades` (saved with the game). `buildingCategories[].icon` and `buildings.<id>.icon` are optional small `data:image` pictures (the category circle / the building's circle in the worker menu; they fill the whole circle). The category picture is set in the lab's left list (pick the category tab), the building picture in the building's Category block (upload or capture the 3D view). Validation: `src/data/iconData.js`.

### Fire
The Fire-arrows upgrade turns EVERY ranged shot of the team into a fire arrow; its `valuePercent` is the base ignite chance when a hit lands. Other sources use 100% unless the spell data says `igniteChancePercent`. A unit's `fireImmunityPercent` (unit stats, 0-100, default 0) lowers it: `chance = base x (100 - immunity) / 100` (20% arrow vs 80% immunity = 4%). Code: `src/sim/systems/ignition.js`.


## Unit stats added with the lab sections
- `radiusMeters` is shown as **Size** in the Units lab. Editing it also scales `units.<id>.scale` in the visuals by the same ratio, so the model, its selection circle, collision and formation spacing stay in sync.
- `splashRadiusMeters` / `splashDamagePercent` (optional): area damage around an impact. Unset = engine default (siege stones 2.15 m / 45%, everything else single target); `0` radius = single target.
- Durations (`windupTicks` = attack length, `reloadMinTicks` / `reloadMaxTicks` = wait before the next attack) are stored as sim ticks; the lab edits them in seconds (20 ticks = 1 s).
- Lab sections follow the active types' `parameterGroups` (`melee` → Melee Weapon, `ranged` → Ranged Weapon, `block` → Shield; `Anti-Charge` appears inside Shield when any active type opens `spearWall` or `pikePhalanx`). `blacksmithBonuses` is no longer edited in the lab (upgrades now come from the buildings).

## Weapon types (`shared/weaponTypes.json`)
Weapon capabilities, formations, combat modes, animation action grants, and inspector parameter panels are driven by `shared/weaponTypes.json` (read/saved only via `dataRegistry.js`, carried in `simConfig.js`'s frozen sim snapshot, edited in the **Weapons** tab of the Units & Buildings Lab):
- `aliases`: maps legacy prefab/type ids (`melee_short`, `melee_long`, `bow`, `thrown`, `shield`) to canonical type ids (`melee_one_hand`, `melee_long_one_hand`, `ranged`, `hybrid_melee_throw`, `shield`).
- `capabilities.{actions, formations, modes, parameterGroups}`: master capability lists known to the code. The lab only ticks/unticks entries from them; it never creates or removes one. Each action has a `category`: `combat` and `work` are shown in the Weapons tab, `common` (idle/walk/die/take_damage/knocked_down/victory_cheer/switch_weapon) is never shown and cannot be granted by a group.
- Weapon groups (ids): `melee_one_hand`, `melee_two_hand`, `ranged`, `shield`, `hybrid_melee_throw`, `melee_long_one_hand`, `melee_long_two_hand`, `melee_medium`, `work_tools` (grants `worker_build`/`worker_chop`/`worker_mine`), `accessories` (opens nothing). `hands` is defined by the group only; a weapon prefab just points at its group via `weaponType` (the Weapons tab can move a weapon to another group and lists every weapon in the group).
- `types.<id>`: `{ id, label, hands (1|2), isRanged, grantsActions[], opensFormations[], opensModes[], parameterGroups[], fallbackAttackClip?, companion?, iconKey?, stow }`.
- **Two-lab split**: Units Lab assigns a single weapon *type* per hand slot (`Right Hand Group` / `Left Hand Group`, locking the other hand on `hands: 2`); Animation Lab picks the 3D weapon *skin* (from `gear.json` prefabs matching that type) and adjusts grip/poses.

