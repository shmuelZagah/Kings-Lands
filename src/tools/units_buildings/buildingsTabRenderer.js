import { dataRegistry } from '../../data/dataRegistry.js';
import { ANIMATION_LAB_NAME } from '../../data/labNames.js';
import { renderChipPickerHtml } from './chipPicker.js';
import { getBuildingLevelCount } from '../../data/buildingParts.js';
import { renderBuildingCategoryAndRequiresHtml } from './buildingRulesPanel.js';
import { renderUpgradesHtml } from './upgradesPanel.js';
import { iconControlHtml } from './iconPicker.js';
import { isNonCombatBaseOrMountVisual } from '../labSync.js';
import { getBuildingCategoriesForRace } from '../../data/buildingRules.js';
import { hasBuiltinBuildingArchitecture } from '../../data/builtinBuildingArchitectures.js';
/**
 * Kings Lands — Buildings Tab Renderer for Units & Buildings Lab
 * (src/tools/units_buildings/buildingsTabRenderer.js)
 *
 * 100% English, concise labels (1-2 words per field) covering:
 * 1. Explicit toggle buttons on every building: `Has Levels` (`canAutoLevel`) and `Has fire points` (shows the fire points panel).
 * 2. Building owns unit recruitment (`options`), including `Unlock Level`, `Train Time (s)`, `XP Reward`, and `Cost`.
 * 3. Fire points (arrow shooting points) are the only way a building shoots (see firePointsPanel.js).
 * 4. Special Buildings (`ballista_tower`, `infirmary`, `banner_house`) settings.
 */

function bldNumInput(field, label, value, step = 1, min = 0, max = 99999) {
  return `
    <label class="flex flex-col gap-0.5">
      <span class="text-[10px] font-semibold text-slate-400 truncate">${label}</span>
      <input
        type="number"
        data-bld-field="${field}"
        value="${value ?? 0}"
        step="${step}"
        min="${min}"
        max="${max}"
        class="w-full rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 mono outline-none"
      />
    </label>
  `;
}


const escHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * Two small pick lists on every building:
 *  - which partial buildings (fence, wall, bridge...) this building can be the base of (it starts / ends them from its centre)
 *  - which build traits a unit must have to build it (the unit lists the traits it has in the Units tab)
 */
function renderBaseAndRequirementEditor(bDef, buildingsData) {
  const traits = (Array.isArray(buildingsData?.buildTraits) ? buildingsData.buildTraits : []).map((t) => ({ id: t.id, name: t.name || t.id }));
  return `
        <div class="flex flex-col gap-1.5 pt-1 border-t border-slate-800/80">
          <span class="text-[10px] font-semibold text-slate-400">Build requirements</span>
          ${renderChipPickerHtml('bld-req', traits, bDef.buildRequirements, { emptyText: 'Any builder', tip: 'A unit can build this only if it has every trait listed (set on the unit, Units tab). Empty = any builder. Traits are created in the Weapons & Tools tab.' })}
        </div>`;
}

export function buildingMatchesRace(bDef, raceId = null) {
  if (!bDef) return false;
  if (!raceId) return true;
  return !bDef.race || bDef.race === 'shared' || bDef.race === raceId;
}

export function getOrderedBuildingsList(buildingsData, includePartials = false, raceId = null) {
  const bMap = buildingsData?.buildings || {};
  return Object.values(bMap).filter(
    (b) => b && (includePartials || !b.partialOnly) && buildingMatchesRace(b, raceId)
  );
}

export function getFirstBuildingId(buildingsData, includePartials = false, raceId = null) {
  const list = getOrderedBuildingsList(buildingsData, includePartials, raceId);
  return list[0]?.id || null;
}

// Which category the left list shows: '' = all buildings. Only a view filter, nothing is saved.
let buildingListFilter = '';
export function setBuildingListFilter(id) { buildingListFilter = id || ''; }

export function renderBuildingsLeftListHtml(stateManager, selectedBuildingId, { raceId = null } = {}) {
  const icons = {
    citadel: '🏰',
    gathering_camp: '⛺',
    house: '🏠',
    barracks: '⚔️',
    archery_range: '🏹',
    stables: '🐎',
    siege_works: '🎯',
    blacksmith: '⚒️',
    watchtower: '🗼',
    ballista_tower: '🏹',
    infirmary: '💚',
    banner_house: '🚩',
    guard_tower: '🛡️',
    fence_segment: '🚧',
    wall_tower: '🏰',
    wall_segment: '🧱',
    wall_gate: '⛩️',
    stairs_tower: '🪜',
    bridge_pillar: '🗿',
    bridge_segment: '🌉'
  };

  const categories = getBuildingCategoriesForRace(stateManager.buildingsData, raceId);
  if (buildingListFilter && !categories.some((c) => c.id === buildingListFilter)) buildingListFilter = '';
  const all = getOrderedBuildingsList(stateManager.buildingsData, false, raceId);
  const list = buildingListFilter ? all.filter((b) => b.category === buildingListFilter) : all;
  const filterTab = (id, name) => `<button type="button" data-bld-list-filter="${id}" class="cursor-pointer text-[11px] font-bold transition ${buildingListFilter === id ? 'text-amber-300 underline underline-offset-4' : 'text-slate-400 hover:text-slate-200'}">${name}</button>`;
  const activeCat = categories.find((c) => c.id === buildingListFilter);
  const filterRow = categories.length
    ? `<div class="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 pb-1.5">${filterTab('', 'All')}${categories.map((c) => filterTab(c.id, c.name)).join('')}</div>
       ${activeCat ? `<div class="px-1 pb-2">${iconControlHtml(`cat:${activeCat.id}`, activeCat.icon || '', { label: 'Category icon', title: 'Shared by every building of this category (the round button in the build menu)' })}</div>` : ''}`
    : '';
  const selectedBld = stateManager.buildingsData?.buildings?.[selectedBuildingId];
  const canDeleteSelected = Boolean(selectedBld?.isCustom && buildingMatchesRace(selectedBld, raceId));

  const rows = list.length
    ? list
        .map((b) => {
          const active = b.id === selectedBuildingId;
          const isShared = !b.race || b.race === 'shared';
          const badgeHtml = isShared
            ? '<span class="shrink-0 rounded border border-sky-500/40 bg-sky-500/15 px-1 py-0.5 text-[9px] font-bold text-sky-300">Shared</span>'
            : `<span class="shrink-0 rounded border border-amber-500/40 bg-amber-500/15 px-1 py-0.5 text-[9px] font-bold text-amber-300">${escHtml(b.race)}</span>`;
          return `
        <div
          class="w-full flex items-center justify-between gap-1.5 rounded-xl border px-2.5 py-1.5 text-left transition ${
            active
              ? 'border-amber-400 bg-amber-500/20 text-amber-200 font-black shadow'
              : 'border-slate-800 bg-slate-900/70 hover:bg-slate-800 text-slate-200 font-semibold'
          }"
        >
          <button
            type="button"
            data-select-building="${b.id}"
            class="flex-1 min-w-0 flex items-center justify-between gap-2 text-left cursor-pointer"
          >
            <div class="flex-1 min-w-0 text-left">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="text-xs truncate">${b.name || b.id}</span>
                ${badgeHtml}
              </div>
            </div>
            <span class="text-sm shrink-0">${icons[b.id] || '🏛️'}</span>
          </button>
          ${
            b.isCustom
              ? `<button type="button" data-delete-building-row="${b.id}" title="Delete ${b.name || b.id}" class="rounded-md bg-rose-950/80 hover:bg-rose-700 border border-rose-500/40 px-1.5 py-1 text-[10px] font-bold text-rose-200 cursor-pointer shrink-0 transition">🗑</button>`
              : ''
          }
        </div>
      `;
        })
        .join('')
    : `<div id="ub-bld-empty" class="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-4 text-center text-xs text-slate-400">${all.length === 0 ? 'No buildings for this race yet.' : 'No buildings in this category.'}</div>`;

  return `
    ${all.length > 0 ? filterRow : ''}
    <div class="flex flex-col gap-1.5 flex-1 overflow-y-auto pr-0.5">
      ${rows}
    </div>
    <div class="rounded-xl border border-slate-800 bg-slate-950/90 p-2 flex flex-col gap-1.5 mt-2">
      <button
        type="button"
        id="ub-btn-create-building"
        class="w-full rounded-lg border border-dashed border-amber-400/80 bg-amber-500/15 hover:bg-amber-500/25 py-1.5 px-2 text-xs font-extrabold text-amber-300 transition cursor-pointer"
        title="Create a new building without requiring a skin"
      >
        + New Building
      </button>
      ${
        canDeleteSelected
          ? `
        <button
          type="button"
          id="ub-btn-delete-building-left"
          class="w-full rounded-lg border border-rose-500/60 bg-rose-950/70 hover:bg-rose-800/80 py-1.5 px-2 text-xs font-extrabold text-rose-200 transition cursor-pointer truncate"
        >
          🗑 Delete "${selectedBld?.name || selectedBuildingId}"
        </button>
      `
          : ''
      }
    </div>
  `;
}

export function renderBuildingRightInspectorHtml(stateManager, buildingId, previewLevel = 1, uiState = {}) {
  const raceId = uiState.raceId || null;
  const bDef = stateManager.buildingsData.buildings?.[buildingId];
  if (!bDef || (!uiState.isPartialContext && raceId && !buildingMatchesRace(bDef, raceId))) {
    return `<div id="ub-bld-empty-inspector" class="p-4 text-xs text-slate-400">${raceId ? 'No buildings for this race yet. Click + New Building to create one.' : 'Select a building from the list.'}</div>`;
  }

  const visualsUnits = stateManager.unitsVisualsData?.units || {};
  const isCombat = (u) => {
    if (!u) return false;
    if (typeof stateManager.isCombatUnitEntry === 'function') return stateManager.isCombatUnitEntry(u.id);
    if (isNonCombatBaseOrMountVisual(u.id, visualsUnits[u.id])) return false;
    return !/(^|_)base(_\d+)?$/.test(u.id);
  };
  const ownerScope = bDef.race && bDef.race !== 'shared' ? bDef.race : raceId;
  const allUnits = Object.values(stateManager.unitStatsData.units || {}).filter((u) => {
    if (!isCombat(u)) return false;
    if (!ownerScope) return true;
    const uRace = u.race || visualsUnits[u.id]?.race || 'human';
    return uRace === ownerScope || uRace === 'shared';
  });

  const ownerValue = bDef.race && bDef.race !== 'shared' ? bDef.race : 'shared';
  const raceOptId = bDef.race && bDef.race !== 'shared' ? bDef.race : (raceId || 'human');
  const raceOptLabel = dataRegistry.getRaceCard(raceOptId)?.name || raceOptId;

  const buildTimeSec = Math.round(((bDef.buildTimeTicks || 900) / 20) * 10) / 10;
  const arrowProtPct = Math.round((bDef.arrowProtectionPermille ?? 700) / 10);
  const meleeProtPct = Math.round((bDef.meleeProtectionPermille ?? 350) / 10);
  const options = Array.isArray(bDef.options) ? bDef.options : [];
  const hasLevels = Boolean(bDef.canAutoLevel);
  const levelCount = getBuildingLevelCount(bDef);

  return `
    <div class="flex flex-col gap-3 p-3 text-left" dir="ltr">
      <!-- Construction, HP, Costs & Resource Drop-off -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-xs font-black text-amber-400">Construction & Stats</span>
          <div class="flex items-center gap-3">

            <label class="flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
              <input type="checkbox" data-bld-bool="isResourceDropoff" ${bDef.isResourceDropoff ? 'checked' : ''} class="accent-amber-400" />
              <span class="text-[10px] font-bold text-slate-300">Resource Drop-off</span>
            </label>
            ${bDef.isResourceDropoff ? `<label class="flex items-center gap-1.5 cursor-pointer whitespace-nowrap" data-tip="Workers walk into the building (door) to hand in resources. Only then does the worker's own 'Enter Door' setting matter.">
              <input type="checkbox" data-bld-bool="dropoffAllowsEntry" ${bDef.dropoffAllowsEntry !== false ? 'checked' : ''} class="accent-amber-400" />
              <span class="text-[10px] font-bold text-slate-300">Workers Enter Building</span>
            </label>` : ''}
            <label class="flex items-center gap-1.5 cursor-pointer whitespace-nowrap" data-tip="The building this race starts the match with. Without one, the game falls back to the Human citadel.">
              <input type="checkbox" data-bld-bool="isHq" ${bDef.isHq ? 'checked' : ''} class="accent-amber-400" />
              <span class="text-[10px] font-bold text-slate-300">Start Building (HQ)</span>
            </label>
          </div>
        </div>
        <div class="grid ${uiState.isPartialContext ? 'grid-cols-1' : 'grid-cols-2'} gap-2">
          <label class="flex flex-col gap-0.5">
            <span class="text-[10px] font-semibold text-slate-400">Building Name</span>
            <input type="text" data-bld-str="name" value="${bDef.name || buildingId}" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100" />
          </label>
          ${
            uiState.isPartialContext
              ? ''
              : `<label class="flex flex-col gap-0.5" data-tip="Choose whether this building belongs only to this race or is shared across all races.">
                  <span class="text-[10px] font-semibold text-slate-400">Ownership</span>
                  <select data-bld-race-select class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-sky-200">
                    <option value="${escHtml(raceOptId)}" ${ownerValue !== 'shared' ? 'selected' : ''}>${escHtml(raceOptLabel)} only</option>
                    <option value="shared" ${ownerValue === 'shared' ? 'selected' : ''}>Shared (all races)</option>
                  </select>
                </label>`
          }
        </div>
        <div class="grid grid-cols-3 gap-2">
          ${bldNumInput('buildTimeSec', 'Build Time (s)', buildTimeSec, 1, 1, 600)}
          ${bldNumInput('maxHp', 'Max HP', bDef.maxHp ?? 1200, 50, 100, 20000)}
          ${bldNumInput('footprintLength', 'Length (m)', bDef.footprintLength ?? (bDef.footprintRadiusMeters ?? 5) * 2, 0.5, 2, 30)}
          ${bldNumInput('footprintWidth', 'Width (m)', bDef.footprintWidth ?? (bDef.footprintRadiusMeters ?? 5) * 2, 0.5, 2, 30)}
          ${bldNumInput('arrowProtectionPct', 'Arrow Prot (%)', arrowProtPct, 5, 0, 95)}
          ${bldNumInput('meleeProtectionPct', 'Melee Prot (%)', meleeProtPct, 5, 0, 95)}
          ${bldNumInput('popCapBonus', 'Pop Bonus', bDef.popCapBonus ?? 0, 5, 0, 200)}
          ${bldNumInput('passiveCoinsPerSec', 'Coins / Sec', bDef.passiveCoinsPerSec ?? 0, 1, 0, 200)}
        </div>
        <div class="grid grid-cols-4 gap-1.5 pt-1">
          ${bldNumInput('cost.coins', '🪙 Coins', bDef.cost?.coins ?? 200, 10, 0, 10000)}
          ${bldNumInput('cost.wood', '🪵 Wood', bDef.cost?.wood ?? 100, 10, 0, 10000)}
          ${bldNumInput('cost.stone', '🪨 Stone', bDef.cost?.stone ?? 0, 10, 0, 10000)}
          ${bldNumInput('cost.iron', '⛓️ Iron', bDef.cost?.iron ?? 0, 10, 0, 10000)}
        </div>
        ${renderBaseAndRequirementEditor(bDef, stateManager.buildingsData)}
        <button type="button" data-bld-hitbox title="Hitbox: the collision boxes of this building (units cannot walk through them)" class="mt-1 rounded border border-slate-600 bg-slate-900 py-1 text-[11px] font-bold text-slate-200 hover:bg-slate-700 cursor-pointer">▣ Hitbox${Array.isArray(bDef.colliders) && bDef.colliders.length ? ` (${bDef.colliders.length})` : ''}</button>
      </div>

      <!-- Two Explicit Toggles: Has Levels & Has fire points -->
      <div class="rounded-xl border border-sky-500/40 bg-slate-950/75 p-2.5 flex flex-col gap-2">
        <span class="text-xs font-black text-sky-300">Levels</span>
        <div class="grid grid-cols-1 gap-2">
          <button
            type="button"
            id="ub-bld-toggle-has-levels"
            class="flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs font-extrabold transition cursor-pointer ${
              hasLevels
                ? 'border-sky-400 bg-sky-500/20 text-sky-200 shadow'
                : 'border-slate-700 bg-slate-900 text-slate-400'
            }"
          >
            <span>⬆ Has Levels</span>
            <span class="rounded px-1.5 py-0.5 text-[10px] ${hasLevels ? 'bg-sky-400 text-slate-950' : 'bg-slate-800 text-slate-400'}">${hasLevels ? 'ON' : 'OFF'}</span>
          </button>
        </div>

        ${
          hasLevels
            ? (() => {
                const maxLv = levelCount;
                const activeLv = Math.max(1, Math.min(maxLv, previewLevel | 0));
                const lvButtonsHtml =
                  `<select id="ub-bld-preview-level-select" class="w-full rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-sky-300">
                        ${Array.from({ length: maxLv }, (_, idx) => {
                          const lv = idx + 1;
                          return `<option value="${lv}" ${lv === activeLv ? 'selected' : ''}>Level ${lv} ${lv >= 2 ? `(Upgrade Lv.${lv - 1} → Lv.${lv})` : '(Base Building)'}</option>`;
                        }).join('')}
                      </select>`;

                return `
                  <div class="grid grid-cols-3 gap-2 pt-1">
                    ${bldNumInput('maxLevel', 'Max Level', bDef.maxLevel ?? 3, 1, 1, 10)}
                    ${bldNumInput('trainSpeedBonusPctPerLevel', 'Speed / Lv (%)', bDef.trainSpeedBonusPctPerLevel ?? 15, 5, 0, 100)}
                    ${bldNumInput('baseUpgradeCostCoins', 'Upgrade Gold', bDef.baseUpgradeCostCoins ?? 350, 20, 0, 5000)}
                    ${bldNumInput('xpPerLevel', 'XP / Level', bDef.xpPerLevel ?? 650, 50, 100, 5000)}
                    ${bldNumInput('hpPerLevelBonus', 'HP / Level', bDef.hpPerLevelBonus ?? 250, 50, 0, 2000)}
                  </div>
                  ${maxLv > 1 ? `<div class="border-t border-slate-800 pt-2 flex flex-col gap-1.5">
                    <span class="text-[10px] font-extrabold text-sky-300">Preview Building Level</span>
                    ${lvButtonsHtml}
                  </div>` : ''}
                `;
              })()
            : ''
        }

      </div>

      ${(() => {
        const sk = dataRegistry.getBuildingSkin(bDef.id);
        const items = Object.entries(sk?.items || {}).filter(([, v]) => !v?.pictureOnly);
        const realItems = items.filter(([, v]) => !v?.isPlaceholderCube);
        const isBuiltin = hasBuiltinBuildingArchitecture(bDef.id);
        const showDefault = isBuiltin || realItems.length === 0;
        const activeId = !showDefault && (!sk?.active || sk.active === 'default')
          ? realItems[0][0]
          : (sk?.active || 'default');
        const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        const card = (sid, label, icon, isPlaceholder = false, pic = '') => {
          const on = activeId === sid;
          return `<button type="button" data-bld-skin-pick="${esc(sid)}" class="relative flex flex-col items-center justify-between gap-1 rounded-lg border-2 p-2 text-center cursor-pointer transition ${
            on
              ? 'border-emerald-400 bg-emerald-500/15 ring-1 ring-emerald-400/50'
              : 'border-slate-700 bg-slate-900/90 hover:border-slate-500'
          }">
            ${on ? `<span data-skin-check="true" class="pointer-events-none absolute top-1 left-1 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-slate-950 text-[10px] font-black shadow ring-1 ring-slate-950">✓</span>` : ''}
            ${pic ? `<img src="${esc(pic)}" alt="" class="h-14 w-full object-contain" />` : `<span class="text-xl leading-none mt-1">${isPlaceholder ? '📦' : icon}</span>`}
            <span class="w-full truncate text-[10.5px] font-bold ${on ? 'text-emerald-300' : 'text-slate-200'}">${esc(label)}</span>
          </button>`;
        };
        return `<div class="rounded-xl border border-sky-500/40 bg-slate-950/75 p-2.5 flex flex-col gap-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-black text-sky-300">Building Skins (From Studio)</span>
            <button type="button" id="ub-btn-edit-bld-skins-studio" class="rounded-lg border border-sky-400/60 bg-sky-500/15 hover:bg-sky-500/25 px-2 py-0.5 text-[10px] font-extrabold text-sky-300 cursor-pointer transition">🎬 Import / Edit Skins in Studio</button>
          </div>
          <div class="grid grid-cols-3 gap-1.5">
            ${showDefault ? card('default', 'Default look', isBuiltin ? '🏰' : '⬜', false) : ''}
            ${items.map(([sid, it]) => card(sid, it.name || sid, '🏠', Boolean(it.isPlaceholderCube), it.thumbnailUrl || '')).join('')}
          </div>
          <select data-bld-skin-select class="hidden">
            ${showDefault ? `<option value="default" ${activeId === 'default' ? 'selected' : ''}>Default look</option>` : ''}
            ${items.map(([sid, it]) => `<option value="${esc(sid)}" ${activeId === sid ? 'selected' : ''}>${esc(it.name || sid)}</option>`).join('')}
          </select>
          ${!items.length ? `<div class="text-[10.5px] text-slate-400">Import custom .glb skins in ${ANIMATION_LAB_NAME} to add more looks.</div>` : ''}
        </div>`;
      })()}

      <!-- Fix 11: Building Owns Recruited Units, Unlock Level, Train Time (s) & XP Reward -->
      <div class="rounded-xl border border-emerald-500/40 bg-slate-950/75 p-2.5 flex flex-col gap-2">
        <span class="text-xs font-black text-emerald-300">Recruited Units</span>
        <div class="flex flex-col gap-1.5">
          ${
            options.length === 0
              ? `<div class="text-[11px] text-slate-400">No units recruited in this building.</div>`
              : options
                  .map(
                    (opt, idx) => `
                  <div class="rounded-lg border border-slate-800 bg-slate-900/90 p-2 flex flex-col gap-1.5">
                    <div class="flex items-center justify-between gap-2">
                      <div class="flex items-center gap-1.5 min-w-0">
                        <span class="text-xs font-extrabold text-amber-200 truncate">${escHtml(stateManager.unitStatsData?.units?.[opt.id]?.name || opt.name || opt.id)}</span>
                      </div>
                      <button type="button" data-bld-del-opt="${idx}" class="rounded bg-rose-950/80 hover:bg-rose-800 px-1.5 py-0.5 text-[10px] font-bold text-rose-300 cursor-pointer">Remove</button>
                    </div>
                    <div class="grid grid-cols-3 gap-2">
                      <label class="flex flex-col gap-0.5">
                        <span class="text-[9.5px] text-emerald-300 font-bold">Unlock Lv</span>
                        <input type="number" data-bld-opt-idx="${idx}" data-bld-opt-key="unlockLevel" value="${opt.unlockLevel ?? 1}" min="1" max="10" class="rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-xs font-bold text-emerald-300 mono" />
                      </label>
                      <label class="flex flex-col gap-0.5">
                        <span class="text-[9.5px] text-slate-400">Train (s)</span>
                        <input type="number" data-bld-opt-idx="${idx}" data-bld-opt-key="trainTimeSec" value="${Math.round(((opt.trainTicks || 100) / 20) * 10) / 10}" step="0.5" min="0.5" max="120" class="rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-xs font-bold text-slate-100 mono" />
                      </label>
                      <label class="flex flex-col gap-0.5">
                        <span class="text-[9.5px] text-sky-300 font-bold">Building XP</span>
                        <input type="number" data-bld-opt-idx="${idx}" data-bld-opt-key="xpReward" value="${opt.xpReward ?? 35}" step="5" min="0" max="1000" class="rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-xs font-bold text-sky-300 mono" />
                      </label>
                    </div>
                  </div>
                `
                  )
                  .join('')
          }
        </div>
        <div class="flex items-center gap-1.5 pt-1">
          <select id="ub-bld-add-unit-select" ${allUnits.length === 0 ? 'disabled' : ''} class="flex-1 rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-slate-200 disabled:opacity-50">
            ${
              allUnits.length
                ? allUnits.map((u) => `<option value="${u.id}">${escHtml(u.name || u.id)}</option>`).join('')
                : '<option value="">No combat units for this race yet</option>'
            }
          </select>
          <input id="ub-bld-add-unit-level" type="number" value="1" min="1" max="10" title="Unlock Level" class="w-12 rounded bg-slate-900 border border-slate-700 px-1.5 py-1 text-xs font-bold text-emerald-300 mono text-center" />
          <button type="button" id="ub-btn-add-unit-to-bld" ${allUnits.length === 0 ? 'disabled' : ''} class="rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed px-2.5 py-1 text-xs font-black text-slate-950 cursor-pointer">+ Add Unit</button>
        </div>
      </div>

      ${renderUpgradesHtml(bDef, stateManager.buildingsData, uiState.rules || { reqIdx: 0 })}

      ${renderBuildingCategoryAndRequiresHtml(bDef, buildingId, stateManager.buildingsData, { ...(uiState.rules || { reqIdx: 0 }), raceId: raceId || ownerScope })}

      ${
        buildingId === 'ballista_tower'
          ? `
        <div class="rounded-xl border border-amber-500/60 bg-amber-500/10 p-2.5 flex flex-col gap-2">
          <label class="flex flex-col gap-0.5">
            <span class="text-[10px] font-bold text-amber-200">Mounted Ballista Unit</span>
            <select data-bld-str="mountedBallistaUnitId" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-amber-300">
              ${allUnits
                .filter((u) => u.isSiege || u.isRanged || u.id === 'ballista')
                .map(
                  (u) =>
                    `<option value="${u.id}" ${(bDef.mountedBallistaUnitId || 'ballista') === u.id ? 'selected' : ''}>${escHtml(u.name || u.id)}</option>`
                )
                .join('')}
            </select>
          </label>
        </div>
      `
          : ''
      }
    </div>
  `;
}
