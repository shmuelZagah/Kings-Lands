# Task: move Kings Lands to "abilities come from the weapon in hand"

## Background
Kings Lands is a real-time strategy game (repo `shmuelZagah/Kings-Lands`). The simulation is deterministic (fixed point, `FX_ONE = 1024`) and runs in a Web Worker. Data files are the source of truth and are authored through the editing labs (the Units & Buildings lab and the Studio), not by hand.

## The core rule (read `ARCHITECTURE_RULES.md` first)
**Everything is configurable in the labs.** Shipped units, weapons and buildings are only data that initialises the labs. A new race must be creatable from scratch using the labs alone. Never add an ability or a rule without a lab control for it. The owner will test this by creating a brand new race from scratch.

## What is broken today (real bugs found by the owner)
1. A unit that held a mining tool but was not flagged "worker" got no mining cursor and ignored the order. A derived flag `toolWorker` was added as a stopgap. It is a patch, not the design.
2. The build-hammer cursor shows even for a unit that can only mine.
3. The mining cursor shows over resources the unit is not allowed to mine.
4. A company set up to chop wood only still built and mined everything. What a unit may do is decided by the unit type ("worker"), not by the tool.
5. A unit counted as a worker loses combat (combat modes and formations are blocked). A company that both fights and builds is impossible.
6. Only the Main gear set decides worker status. A work tool in the second gear set does not count unless it is "passive", so "swap to a work tool, then mine" does not work.

## Target design

### Principle
"Worker" stops being a unit type. A unit can **melee, shoot, block, build, mine or carry only according to what it holds right now**. Every ability is a **feature of the weapon type**, configured in the lab.

### The feature list of a weapon (Weapons tab of the Units & Buildings lab)
- The area at the bottom of the Weapons tab, where you currently choose which panel opens on the character, **moves to the top and becomes the foundation of the weapon**. It no longer only decides which unit panel opens. It defines what the weapon can do.
- The features are:
  - **Melee weapon**
  - **Ranged weapon**
  - **Block**
  - **Build**
  - **Mine** (with a choice of resources: wood, stone, iron, coins)
  - **Carry**
- The current separate controls (`isWorkTool`, `miningTypes`, `isPassive`, `carryBonus` in their present form) **merge into these features**. They do not stay as separate controls.
- The existing "Build" switch in the character traits of the unit page moves into the weapon / work tool as the **Build** feature. The weapon or tool has a **selectable label** (the name shown for that action in the UI), chosen in the lab.
- Every feature that is switched on **opens that feature's settings and animations on the weapon, and only that feature's**. Example: with Melee on, the stab/slash options and their animations appear, and if a stab action is chosen the unit performs it. Without the feature there are parameters but no calculation at all. Same for Block (no Block feature, no block calculation), Build, Mine and Carry.
- Switching a feature on also **opens the matching panel on the unit page**, as it does today.

### The unit page
- Panels open according to the features of the weapons the unit holds.
- Build, Mine and Melee/Ranged all look and behave the same way (one consistent mechanism).
- The manual "worker" flag as a unit-type setting is removed.

### In game
- Abilities **accumulate** across everything held (for example a work tool in one hand and a sword in the other: the unit builds or mines and fights). When gear/loadout is swapped, the abilities update immediately.
- A mixed company (workers who also fight) must work.
- A tool that is also a weapon (Melee and Mine on the same weapon) must work.
- Cursor:
  - the build cursor only over something that can be built or repaired;
  - the mining cursor only over a resource the unit is allowed to mine, **by resource type**. A wood-only unit sees no mining cursor over a mine and ignores that order.
- The simulation checks the ability and the allowed resource. It must never ask "is this a worker".

## What must be updated when the "worker" flag goes
Find every use and replace it with the question "can this unit build / mine / fight":

`isWorker`, `toolWorker`, `statIsWorker`, `isWorkerUnit`, `isCompanyWorker` (in `src/data/raceRuntimeRules.js`), `workToolsOf` (in `src/tools/studio/weaponRules.js`), `src/sim/combatCapabilitiesRegistry.js`, `src/sim/systems/workerGatheringStepper.js`, `constructionSystem.js`, morale (`moraleStaminaSystem.js`), `src/sim/ai/*` (economy and tactics), company size (`productionAndRallySystem.js`), `garrisonSystem.js`, `movementSystem.js`, `unitCombatSystem.js`, `buildingCombatSystem.js`, the cursor (`src/ui/hud/cursorSystem.js`), commands and selection (`src/ui/input/*`), HUD menus (`buildingRadialMenu.js`, `squadCommandBar.js`, `unitIconsCatalog.js`), rendering (`src/render/unitRenderer.js`, `modelFactory.js`), data loading (`src/data/dataRegistry.js`), and the choice of a race's first worker (`raceRuntimeRules.js`, the places that read `u.isWorker`).

## Data
- Files in `src/data/races/<race>/*.json` and `src/data/shared/*.json` (`weaponTypes.json`, `gear.json`, `order.json`, ...) must be updated so they only initialise the labs. The existing worker gets Build and Mine from its tools, and fighters get Melee/Ranged from their weapons.
- Provide a migration for old data (fields saved by the owner's labs).
- A new prefab must be appended to the `gear` list of its race card, otherwise `data_split_equality` fails. Use `formatJson` from `scripts/data/lib.mjs` to keep the format, then run `npm run data:index` and `npm run data:check`.

## Working rules (mandatory)
- **No code duplication.** Generic solutions, never specific to a model or a race.
- **Do not touch other people's parallel work.** Run `git fetch` and sync with `origin/main` before starting and between steps. Never overwrite other people's changes.
- **Do not push, and do not commit unless asked.** The owner commits and pushes himself. Hand over only the changed files.
- **One commit per feature set.** The commit message ends with the `Co-Authored-By` and `Claude-Session` lines given in the session.
- **Verify real behaviour.** Run the game in a browser and check the cursor and commands. Automated tests are not enough.
- **Do not break things.** The owner already reverted a change that broke things. Work in small steps and check after each one. Record the test failures before you start (there are about 11 existing ones, some caused by data the owner changed). That is the baseline: add no new failures.
- Browser tests that click in the lab write to the real data files. Revert them with `git checkout` on the data files afterwards.
- Prefer visual UI over text-based UI.

## Suggested order
1. Map every use of "worker" and present a detailed plan.
2. Weapons tab: the new feature structure.
3. Unit page: panels from features, remove the flag.
4. Data and migration.
5. Cursor and commands.
6. Simulation (build, mine, fight, accumulation).
7. The remaining systems (morale, AI, company size, entering buildings, production, first worker).
8. Automated tests and a check in a real game, including creating a new race from scratch through the labs only.

## Success criteria
- A company with a wood-only tool neither builds nor mines gold, and sees no irrelevant build or mining cursor.
- A company holding only a build tool sees the build cursor and no mining cursor.
- A mixed company (work tool in one hand, sword in the other) builds, mines and fights.
- A tool that is also a weapon works.
- Swapping gear changes the abilities immediately.
- A new race can be created from scratch through the labs alone and the game works.
- No new test failures beyond the baseline.
