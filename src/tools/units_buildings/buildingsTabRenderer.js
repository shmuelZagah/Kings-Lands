import { dataRegistry } from '../../data/dataRegistry.js';
import { ANIMATION_LAB_NAME } from '../../data/labNames.js';
import { renderFirePointsHtml, firePointsOf } from './firePointsPanel.js';
import { getBuildingLevelCount } from '../../data/buildingParts.js';
import { renderBuildingRulesHtml } from './buildingRulesPanel.js';
import { renderUpgradesHtml } from './upgradesPanel.js';
import { iconControlHtml } from './iconPicker.js';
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
function renderBaseAndRequirementEditor(bDef, buildingsData, linearData) {
  const partials = Object.values(linearData?.types || dataRegistry.getLinearStructures()?.types || {});
  const bases = new Set(Array.isArray(bDef.partialBases) ? bDef.partialBases : []);
  const traits = Array.isArray(buildingsData?.buildTraits) ? buildingsData.buildTraits : [];
  const reqs = new Set(Array.isArray(bDef.buildRequirements) ? bDef.buildRequirements : []);
  const box = (attr, id, label, on) =>
    `<label class="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-slate-200 cursor-pointer"><input type="checkbox" ${attr}="${escHtml(id)}" ${on ? 'checked' : ''} class="accent-amber-400" />${escHtml(label)}</label>`;
  return `
        <div class="flex flex-col gap-1.5 pt-1 border-t border-slate-800/80" data-tip="Tick the partial buildings (fence, wall, bridge...) this building can be the start or end of. They extend out of its centre.">
          <span class="text-[10px] font-semibold text-slate-400">Base for partial buildings</span>
          <div class="flex flex-wrap gap-1">${
            partials.length
              ? partials.map((p) => box('data-bld-base', p.id, p.label || p.id, bases.has(p.id))).join('')
              : '<span class="text-[10px] text-slate-500">No partial buildings defined</span>'
          }</div>
        </div>
        <div class="flex flex-col gap-1.5 pt-1 border-t border-slate-800/80" data-tip="A unit can build this only if it has every ticked trait (set on the unit, Units tab). No ticks = any builder.">
          <span class="text-[10px] font-semibold text-slate-400">Build requirements</span>
          <div class="flex flex-wrap gap-1">${
            traits.length
              ? traits.map((t) => box('data-bld-req', t.id, t.name || t.id, reqs.has(t.id))).join('')
              : '<span class="text-[10px] text-slate-500">No build traits yet</span>'
          }</div>
          <div class="flex items-center gap-1.5">
            <input type="text" id="ub-bld-new-trait-input" placeholder="New build trait, e.g. tall_builder" class="flex-1 rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 mono outline-none" />
            <button type="button" id="ub-btn-add-build-trait" class="rounded bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-xs font-black text-slate-950 cursor-pointer">+ Add trait</button>
          </div>
        </div>`;
}

export function getOrderedBuildingsList(buildingsData) {
  const bMap = buildingsData?.buildings || {};
  return Object.values(bMap).filter(Boolean);
}

export function getFirstBuildingId(buildingsData) {
  const list = getOrderedBuildingsList(buildingsData);
  return list[0]?.id || null;
}

// Which category the left list shows: '' = all buildings. Only a view filter, nothing is saved.
let buildingListFilter = '';
export function setBuildingListFilter(id) { buildingListFilter = id || ''; }

export function renderBuildingsLeftListHtml(stateManager, selectedBuildingId) {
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

  const categories = stateManager.buildingsData?.buildingCategories || [];
  if (buildingListFilter && !categories.some((c) => c.id === buildingListFilter)) buildingListFilter = '';
  const all = getOrderedBuildingsList(stateManager.buildingsData);
  const list = buildingListFilter ? all.filter((b) => b.category === buildingListFilter) : all;
  const filterTab = (id, name) => `<button type="button" data-bld-list-filter="${id}" class="cursor-pointer text-[11px] font-bold transition ${buildingListFilter === id ? 'text-amber-300 underline underline-offset-4' : 'text-slate-400 hover:text-slate-200'}">${name}</button>`;
  const activeCat = categories.find((c) => c.id === buildingListFilter);
  const filterRow = categories.length
    ? `<div class="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 pb-1.5">${filterTab('', 'All')}${categories.map((c) => filterTab(c.id, c.name)).join('')}</div>
       ${activeCat ? `<div class="px-1 pb-2">${iconControlHtml(`cat:${activeCat.id}`, activeCat.icon || '', { label: 'Category icon', title: 'Shared by every building of this category (the round button in the build menu)' })}</div>` : ''}`
    : '';
  const selectedBld = stateManager.buildingsData?.buildings?.[selectedBuildingId];
  const canDeleteSelected = Boolean(selectedBld?.isCustom);

  const rows = list
    .map((b) => {
      const active = b.id === selectedBuildingId;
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
                ${b.structurePiece ? '<span class="shrink-0 rounded border border-sky-400/50 bg-sky-500/20 px-1 py-0.2 text-[9px] font-bold text-sky-300">Piece</span>' : ''}
              </div>
              <div class="text-[10px] text-slate-400 mono truncate">${b.id}</div>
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
    .join('');

  return `
    ${filterRow}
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
  const bDef = stateManager.buildingsData.buildings?.[buildingId];
  if (!bDef) return `<div class="p-4 text-xs text-slate-400">Select a building from the list.</div>`;

  const allUnits = Object.values(stateManager.unitStatsData.units || {});
  const buildTimeSec = Math.round(((bDef.buildTimeTicks || 900) / 20) * 10) / 10;
  const arrowProtPct = Math.round((bDef.arrowProtectionPermille ?? 700) / 10);
  const meleeProtPct = Math.round((bDef.meleeProtectionPermille ?? 350) / 10);
  const options = Array.isArray(bDef.options) ? bDef.options : [];
  const hasLevels = Boolean(bDef.canAutoLevel);
  const hasFirePoints = firePointsOf(bDef).length > 0;
  const levelCount = getBuildingLevelCount(bDef);

  return `
    <div class="flex flex-col gap-3 p-3 text-left" dir="ltr">
      <!-- Construction, HP, Costs & Resource Drop-off -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-xs font-black text-amber-400">Construction & Stats</span>
          <div class="flex items-center gap-3">
            <label class="flex items-center gap-1.5 cursor-pointer whitespace-nowrap" data-tip="Marks this building as a structure/slot piece (hidden from normal worker build menu, still editable in Animation Lab).">
              <input type="checkbox" data-bld-bool="structurePiece" ${bDef.structurePiece ? 'checked' : ''} class="accent-sky-400" />
              <span class="text-[10px] font-bold text-sky-300">Structure Piece</span>
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
              <input type="checkbox" data-bld-bool="isResourceDropoff" ${bDef.isResourceDropoff ? 'checked' : ''} class="accent-amber-400" />
              <span class="text-[10px] font-bold text-slate-300">Resource Drop-off</span>
            </label>
          </div>
        </div>
        <label class="flex flex-col gap-0.5">
          <span class="text-[10px] font-semibold text-slate-400">Building Name</span>
          <input type="text" data-bld-str="name" value="${bDef.name || buildingId}" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100" />
        </label>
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
        ${renderBaseAndRequirementEditor(bDef, stateManager.buildingsData, stateManager.linearStructuresData)}
        <div class="flex flex-col gap-1.5 pt-1 border-t border-slate-800/80" data-tip="Local [x, z] ground-to-structure climb entry/exit pairs for walkable structure layers.">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[10px] font-semibold text-slate-400">Access Points</span>
            <button type="button" id="ub-btn-add-bld-ap" class="rounded bg-sky-600 hover:bg-sky-500 px-2 py-0.5 text-[10px] font-black text-slate-950 cursor-pointer">+ Add</button>
          </div>
          ${
            Array.isArray(bDef.accessPoints) && bDef.accessPoints.length > 0
              ? `<div class="flex flex-col gap-1.5">
                  ${bDef.accessPoints
                    .map((ap, apIdx) => {
                      const g = Array.isArray(ap?.ground) ? ap.ground : [0, 0];
                      const t = Array.isArray(ap?.top) ? ap.top : [0, 0];
                      const layer = ap?.layer === 'ground' ? 'ground' : 'wallTop';
                      return `
                        <div class="rounded-lg border border-slate-800 bg-slate-900/85 p-1.5 flex flex-col gap-1">
                          <div class="flex items-center justify-between gap-1.5">
                            <span class="text-[10px] font-bold text-sky-300">Point #${apIdx + 1}</span>
                            <div class="flex items-center gap-1.5">
                              <select data-bld-ap-layer="${apIdx}" class="rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-[10px] font-bold text-slate-200">
                                <option value="wallTop" ${layer === 'wallTop' ? 'selected' : ''}>wallTop</option>
                                <option value="ground" ${layer === 'ground' ? 'selected' : ''}>ground</option>
                              </select>
                              <button type="button" data-bld-del-ap="${apIdx}" class="rounded bg-rose-950/80 hover:bg-rose-800 px-1.5 py-0.5 text-[10px] font-bold text-rose-300 cursor-pointer">×</button>
                            </div>
                          </div>
                          <div class="grid grid-cols-4 gap-1">
                            <label class="flex flex-col gap-0.5">
                              <span class="text-[9px] text-slate-400">Ground X</span>
                              <input type="number" step="0.5" data-bld-ap-num="${apIdx}:ground:0" value="${Number(g[0]) || 0}" class="w-full rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-[10px] font-bold text-slate-100 mono" />
                            </label>
                            <label class="flex flex-col gap-0.5">
                              <span class="text-[9px] text-slate-400">Ground Z</span>
                              <input type="number" step="0.5" data-bld-ap-num="${apIdx}:ground:1" value="${Number(g[1]) || 0}" class="w-full rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-[10px] font-bold text-slate-100 mono" />
                            </label>
                            <label class="flex flex-col gap-0.5">
                              <span class="text-[9px] text-slate-400">Top X</span>
                              <input type="number" step="0.5" data-bld-ap-num="${apIdx}:top:0" value="${Number(t[0]) || 0}" class="w-full rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-[10px] font-bold text-slate-100 mono" />
                            </label>
                            <label class="flex flex-col gap-0.5">
                              <span class="text-[9px] text-slate-400">Top Z</span>
                              <input type="number" step="0.5" data-bld-ap-num="${apIdx}:top:1" value="${Number(t[1]) || 0}" class="w-full rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-[10px] font-bold text-slate-100 mono" />
                            </label>
                          </div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>`
              : '<span class="text-[10px] text-slate-500">No access points</span>'
          }
        </div>
        <button type="button" data-bld-hitbox title="Hitbox: the collision boxes of this building (units cannot walk through them)" class="mt-1 rounded border border-slate-600 bg-slate-900 py-1 text-[11px] font-bold text-slate-200 hover:bg-slate-700 cursor-pointer">▣ Hitbox${Array.isArray(bDef.colliders) && bDef.colliders.length ? ` (${bDef.colliders.length})` : ''}</button>
      </div>

      <!-- Two Explicit Toggles: Has Levels & Has fire points -->
      <div class="rounded-xl border border-sky-500/40 bg-slate-950/75 p-2.5 flex flex-col gap-2">
        <span class="text-xs font-black text-sky-300">Levels & Fire Points</span>
        <div class="grid grid-cols-2 gap-2">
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
          <button
            type="button"
            id="ub-bld-toggle-has-fp"
            class="flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs font-extrabold transition cursor-pointer ${
              hasFirePoints
                ? 'border-amber-400 bg-amber-500/20 text-amber-200 shadow'
                : 'border-slate-700 bg-slate-900 text-slate-400'
            }"
          >
            <span>🏹 Has fire points</span>
            <span class="rounded px-1.5 py-0.5 text-[10px] ${hasFirePoints ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-slate-400'}">${hasFirePoints ? 'ON' : 'OFF'}</span>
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

      ${hasFirePoints ? renderFirePointsHtml(bDef, null, uiState.selectedFirePointId, uiState.fpScope || "base") : ''}

      ${(() => {
        const sk = dataRegistry.getBuildingSkin(bDef.id);
        const items = Object.entries(sk?.items || {});
        const activeId = sk?.active || 'default';
        const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        const card = (sid, label, icon, isPlaceholder = false) => {
          const on = activeId === sid;
          return `<button type="button" data-bld-skin-pick="${esc(sid)}" class="relative flex flex-col items-center justify-between gap-1 rounded-lg border-2 p-2 text-center cursor-pointer transition ${
            on
              ? 'border-emerald-400 bg-emerald-500/15 ring-1 ring-emerald-400/50'
              : 'border-slate-700 bg-slate-900/90 hover:border-slate-500'
          }">
            ${on ? `<span data-skin-check="true" class="pointer-events-none absolute top-1 left-1 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-slate-950 text-[10px] font-black shadow ring-1 ring-slate-950">✓</span>` : ''}
            <span class="text-xl leading-none mt-1">${isPlaceholder ? '📦' : icon}</span>
            <span class="w-full truncate text-[10.5px] font-bold ${on ? 'text-emerald-300' : 'text-slate-200'}">${esc(label)}</span>
          </button>`;
        };
        return `<div class="rounded-xl border border-sky-500/40 bg-slate-950/75 p-2.5 flex flex-col gap-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-black text-sky-300">Building Skins (From Studio)</span>
            <button type="button" id="ub-btn-edit-bld-skins-studio" class="rounded-lg border border-sky-400/60 bg-sky-500/15 hover:bg-sky-500/25 px-2 py-0.5 text-[10px] font-extrabold text-sky-300 cursor-pointer transition">🎬 Import / Edit Skins in Studio</button>
          </div>
          <div class="grid grid-cols-3 gap-1.5">
            ${card('default', 'Default look', '🏰', false)}
            ${items.map(([sid, it]) => card(sid, it.name || sid, '🏠', Boolean(it.isPlaceholderCube))).join('')}
          </div>
          <select data-bld-skin-select class="hidden">
            <option value="default" ${activeId === 'default' ? 'selected' : ''}>Default look</option>
            ${items.map(([sid, it]) => `<option value="${esc(sid)}" ${activeId === sid ? 'selected' : ''}>${esc(it.name || sid)}</option>`).join('')}
          </select>
          ${!items.length ? `<div class="text-[10.5px] text-slate-400">Import custom .glb skins in ${ANIMATION_LAB_NAME} to add more looks.</div>` : ''}
        </div>`;
      })()}

      <!-- Fix 11: Building Owns Recruited Units, Unlock Level, Train Time (s) & XP Reward -->
      <div class="rounded-xl border border-emerald-500/40 bg-slate-950/75 p-2.5 flex flex-col gap-2">
        <span class="text-xs font-black text-emerald-300">Recruited Units & Research (By Building)</span>
        <div class="flex flex-col gap-1.5">
          ${
            options.length === 0
              ? `<div class="text-[11px] text-slate-400">No units or upgrades recruited in this building.</div>`
              : options
                  .map(
                    (opt, idx) => `
                  <div class="rounded-lg border border-slate-800 bg-slate-900/90 p-2 flex flex-col gap-1.5">
                    <div class="flex items-center justify-between gap-2">
                      <div class="flex items-center gap-1.5 min-w-0">
                        <span class="text-xs font-extrabold text-amber-200 truncate">${opt.name} <span class="text-[10px] text-slate-400 mono">(${opt.id})</span></span>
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
          <select id="ub-bld-add-unit-select" class="flex-1 rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-slate-200">
            ${allUnits.map((u) => `<option value="${u.id}">${u.name} (${u.id})</option>`).join('')}
          </select>
          <input id="ub-bld-add-unit-level" type="number" value="1" min="1" max="10" title="Unlock Level" class="w-12 rounded bg-slate-900 border border-slate-700 px-1.5 py-1 text-xs font-bold text-emerald-300 mono text-center" />
          <button type="button" id="ub-btn-add-unit-to-bld" class="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-xs font-black text-slate-950 cursor-pointer">+ Add Unit</button>
        </div>
      </div>

      ${renderUpgradesHtml(bDef, stateManager.buildingsData, uiState.rules || { reqIdx: 0 })}

      ${renderBuildingRulesHtml(bDef, buildingId, stateManager.buildingsData, uiState.rules || { reqIdx: 0 })}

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
                    `<option value="${u.id}" ${(bDef.mountedBallistaUnitId || 'ballista') === u.id ? 'selected' : ''}>${u.name} (${u.id})</option>`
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
