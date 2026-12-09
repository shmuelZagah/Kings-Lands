/**
 * Kings Lands — Linear Structures Tab Renderer for Units & Buildings Lab
 * (src/tools/units_buildings/linearStructuresTabRenderer.js)
 *
 * Dark-slate Tailwind editor for data-driven linear structures (`linearStructures.json`)
 * (called "Partial Buildings" in the lab). Tooltips (`data-tip`) only, 100% English.
 */

import { dataRegistry } from '../../data/dataRegistry.js';
import { getBuildingCategoriesForRace } from '../../data/buildingRules.js';
import { renderBuildingRightInspectorHtml } from './buildingsTabRenderer.js';
import {
  PARTIAL_BUILDING_KINDS,
  LINEAR_STRUCTURE_MODES,
  LINEAR_HP_SCOPES,
  COLLAPSE_WHEN_MODES,
  listBaseBuildingIds
} from '../../data/linearStructureRules.js';

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function modeIcon(st) {
  if (!st) return '📏';
  if (st.walkable?.layer === 'ground' && st.walkable?.overridesBlockers?.includes('water')) return '🌉';
  if (st.walkable?.layer === 'wallTop') return '🏰';
  if (st.kind === 'building') return '🏛️';
  if (st.mode === 'single') return '📐';
  return '🚧';
}

export function linearStructureMatchesRace(st, buildingsMap = {}, raceId = null) {
  if (!st) return false;
  if (!raceId) return true;
  const pieceId = st.kind === 'building' ? st.id : st.segmentBuildingId;
  const r = st.race || buildingsMap?.[pieceId]?.race || null;
  return !r || r === 'shared' || r === raceId;
}

export function renderLinearStructuresLeftListHtml(stateManager, selectedId, deleteError = '', { raceId = null } = {}) {
  const typesMap = stateManager.linearStructuresData?.types || {};
  const bMap = stateManager.buildingsData?.buildings || {};
  const allTypes = Object.values(typesMap).filter(Boolean);
  const typesList = allTypes.filter((st) => linearStructureMatchesRace(st, bMap, raceId));
  const selectedType = (selectedId && typesMap[selectedId] && linearStructureMatchesRace(typesMap[selectedId], bMap, raceId) ? typesMap[selectedId] : typesList[0]) || null;
  const activeId = selectedType?.id || '';
  const totalCount = allTypes.length;

  const rows = typesList.length
    ? typesList
        .map((st) => {
          const active = st.id === activeId;
          const isBldKind = st.kind === 'building';
          const layerNote = isBldKind ? 'building' : `${st.mode} · ${st.walkable ? st.walkable.layer : 'no-walk'}`;
          const pieceId = isBldKind ? st.id : st.segmentBuildingId;
          const stRace = st.race || bMap?.[pieceId]?.race || null;
          const isShared = !stRace || stRace === 'shared';
          const badgeHtml = isShared
            ? '<span class="shrink-0 rounded border border-sky-500/40 bg-sky-500/15 px-1 py-0.5 text-[9px] font-bold text-sky-300">Shared</span>'
            : `<span class="shrink-0 rounded border border-amber-500/40 bg-amber-500/15 px-1 py-0.5 text-[9px] font-bold text-amber-300">${esc(stRace)}</span>`;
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
                data-select-linear-structure="${esc(st.id)}"
                class="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
              >
                <span class="text-sm shrink-0">${modeIcon(st)}</span>
                <div class="flex-1 min-w-0">
                  <div class="flex items-center gap-1 min-w-0">
                    <span class="text-xs truncate">${esc(st.label || st.id)}</span>
                    ${badgeHtml}
                  </div>
                  <div class="text-[10px] text-slate-400 mono truncate">${esc(layerNote)}</div>
                </div>
              </button>
              ${
                totalCount > 1
                  ? `<button type="button" data-delete-linear-structure="${esc(st.id)}" aria-label="Delete ${esc(st.label || st.id)}" title="Delete ${esc(st.label || st.id)}" class="rounded-md bg-rose-950/80 hover:bg-rose-800 border border-rose-500/40 px-1.5 py-1 text-[10px] font-bold text-rose-200 cursor-pointer shrink-0 transition">🗑</button>`
                  : ''
              }
            </div>
          `;
        })
        .join('')
    : `<div class="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-4 text-center text-xs text-slate-400">No partial buildings for this race yet.</div>`;

  return `
    <div class="flex flex-col gap-1.5 flex-1 overflow-y-auto pr-0.5">
      ${rows}
    </div>

    ${
      deleteError
        ? `<div id="ub-ls-delete-error" role="alert" class="mt-2 rounded-lg border border-rose-500/70 bg-rose-950/90 px-2.5 py-2 text-[11px] font-semibold text-rose-200">${esc(deleteError)}</div>`
        : ''
    }

    <div class="rounded-xl border border-slate-800 bg-slate-950/90 p-2 flex flex-col gap-1.5 mt-2">
      <button
        type="button"
        id="ub-btn-create-linear-structure"
        class="w-full rounded-lg border border-dashed border-amber-400/80 bg-amber-500/15 hover:bg-amber-500/25 py-1.5 px-2 text-xs font-extrabold text-amber-300 transition cursor-pointer"
        data-tip="Add a new partial building (wall, fence, bridge, etc.)."
      >
        + New Partial Building
      </button>
      ${
        selectedType && totalCount > 1
          ? `<button
              type="button"
              id="ub-btn-delete-linear-structure-left"
              data-delete-linear-structure="${esc(selectedType.id)}"
              class="w-full rounded-lg border border-rose-500/70 bg-rose-950/80 hover:bg-rose-800 py-1.5 px-2 text-xs font-extrabold text-rose-200 transition cursor-pointer truncate"
            >
              🗑 Delete "${esc(selectedType.label || selectedType.id)}"
            </button>`
          : ''
      }
    </div>
  `;
}

export function renderLinearStructuresRightInspectorHtml(stateManager, selectedId, tagTargetBuildingId = null, { raceId = null } = {}) {
  const typesMap = stateManager.linearStructuresData?.types || {};
  const bMap = stateManager.buildingsData?.buildings || {};
  const picked = selectedId && typesMap[selectedId] && linearStructureMatchesRace(typesMap[selectedId], bMap, raceId)
    ? typesMap[selectedId]
    : null;
  const st = picked || Object.values(typesMap).find((t) => linearStructureMatchesRace(t, bMap, raceId)) || null;
  if (!st) {
    return `<div class="p-4 text-xs text-slate-400">${raceId ? 'No partial buildings for this race yet. Click + New Partial Building to create one.' : 'Select or create a partial building.'}</div>`;
  }

  const anchors = st.anchors || { maxSpan: 25 };
  const walkable = st.walkable || null;
  const baseIds = listBaseBuildingIds(st.id, bMap);
  const effectiveMaxLen = st.maxLength ?? anchors.maxSpan ?? 25;

  const isBuildingKind = st.kind === 'building';
  const bodyBuildingId = isBuildingKind ? st.id : st.segmentBuildingId;
  const categories = getBuildingCategoriesForRace(stateManager.buildingsData, raceId);
  const curCat = st.category || bMap[bodyBuildingId]?.category || '';
  const isInfDepth = st.maxCrossDepth === null || st.maxCrossDepth === undefined;
  const stRace = st.race || bMap[bodyBuildingId]?.race || null;
  const ownerValue = stRace && stRace !== 'shared' ? stRace : 'shared';
  const raceOptId = ownerValue !== 'shared' ? ownerValue : (raceId || 'human');
  const raceOptLabel = dataRegistry.getRaceCard(raceOptId)?.name || raceOptId;

  const kindHeaderHtml = `
      <!-- Partial Building Kind, Category & Ownership -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-black text-amber-300">Partial Building</span>
          <div class="inline-flex rounded-lg border border-slate-700 bg-slate-900 p-0.5">
            ${PARTIAL_BUILDING_KINDS.map((k) => {
              const active = (st.kind || 'segment') === k;
              return `<button type="button" data-ls-kind="${k}" class="px-2.5 py-0.5 rounded-md text-[11px] font-extrabold cursor-pointer transition ${active ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'}">${k === 'segment' ? 'Segment' : 'Building'}</button>`;
            }).join('')}
          </div>
        </div>
        <div class="grid grid-cols-2 gap-2">
          <label class="flex flex-col gap-0.5" data-tip="Category label for grouping in menus (does not affect gameplay).">
            <span class="text-[10px] font-semibold text-slate-400">Category</span>
            <select data-ls-category class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100">
              <option value="" ${!curCat ? 'selected' : ''}>Uncategorized</option>
              ${categories.map((c) => `<option value="${esc(c.id)}" ${curCat === c.id ? 'selected' : ''}>${esc(c.name || c.id)}</option>`).join('')}
            </select>
          </label>
          <label class="flex flex-col gap-0.5" data-tip="Choose whether this partial building belongs only to this race or is shared across all races.">
            <span class="text-[10px] font-semibold text-slate-400">Ownership</span>
            <select data-ls-race-select class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-sky-200">
              <option value="${esc(raceOptId)}" ${ownerValue !== 'shared' ? 'selected' : ''}>${esc(raceOptLabel)} only</option>
              <option value="shared" ${ownerValue === 'shared' ? 'selected' : ''}>Shared (all races)</option>
            </select>
          </label>
        </div>
      </div>`;

  // Segments and buildings share the same full building parameters; a segment adds its own stretch rules below.
  const fullParamsHtml = bMap[bodyBuildingId]
    ? renderBuildingRightInspectorHtml(stateManager, bodyBuildingId, 1, { isPartialContext: true, raceId })
    : '';

  if (isBuildingKind) {
    return `
      <div class="p-3.5 flex flex-col gap-3 text-left" dir="ltr">
        ${kindHeaderHtml}
        ${fullParamsHtml}
      </div>
    `;
  }

  return `
    <div class="p-3.5 flex flex-col gap-3 text-left" dir="ltr">
      ${kindHeaderHtml}
      ${fullParamsHtml}

      <!-- Placement & Mode -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <span class="text-xs font-black text-amber-300">Placement & Mode</span>
        <div class="grid grid-cols-2 gap-2">
          <label class="flex flex-col gap-0.5" data-tip="stretch: drag line placing repeated segments; single: placed once.">
            <span class="text-[10px] font-semibold text-slate-400">Placement Mode</span>
            <select data-ls-select="mode" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100">
              ${LINEAR_STRUCTURE_MODES.map((m) => `<option value="${m}" ${st.mode === m ? 'selected' : ''}>${m}</option>`).join('')}
            </select>
          </label>
          <label class="flex flex-col gap-0.5" data-tip="perSegment: each piece has independent HP; shared: schema-validated and preserved in snapshots.">
            <span class="text-[10px] font-semibold text-slate-400">HP Scope</span>
            <select data-ls-select="hpScope" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100">
              ${LINEAR_HP_SCOPES.map((h) => `<option value="${h}" ${(st.hpScope || 'perSegment') === h ? 'selected' : ''}>${h}</option>`).join('')}
            </select>
          </label>
        </div>

        ${
          st.mode === 'single'
            ? `<div class="grid grid-cols-2 gap-2 pt-1 border-t border-slate-800/70">
                <label class="flex items-center gap-1.5 cursor-pointer" data-tip="Size a single placed piece to fit the gap between anchors up to maxLength.">
                  <input type="checkbox" data-ls-bool="stretchToFit" ${st.stretchToFit ? 'checked' : ''} class="accent-amber-400" />
                  <span class="text-[11px] font-bold text-slate-200">Stretch To Fit</span>
                </label>
                <label class="flex flex-col gap-0.5" data-tip="Maximum stretched piece length (m) in single stretchToFit mode.">
                  <span class="text-[10px] font-semibold text-slate-400">Max Length (m)</span>
                  <input type="number" data-ls-num="maxLength" value="${effectiveMaxLen}" step="1" min="1" max="200" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100 mono" />
                </label>
              </div>`
            : ''
        }
      </div>

      <!-- Pieces & Collapse -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <span class="text-xs font-black text-sky-300">Collapse</span>
        <div class="grid grid-cols-1 gap-2">
          <label class="flex flex-col gap-0.5" data-tip="When anchors fall: never = pieces stand alone; anyAnchor = destroy span if any anchor dies; allAnchors = destroy span when all anchors die.">
            <span class="text-[10px] font-semibold text-slate-400">Collapse When</span>
            <select data-ls-select="collapseWhen" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100">
              ${COLLAPSE_WHEN_MODES.map((c) => `<option value="${c}" ${st.collapseWhen === c ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
          </label>
        </div>
      </div>

      <!-- Anchors & Auto-Spacing -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <span class="text-xs font-black text-emerald-300">Anchors & Max Span</span>
        <div class="grid grid-cols-2 gap-2">
          <label class="flex flex-col gap-0.5" data-tip="Maximum distance (m) between auto-placed anchors along the drag line.">
            <span class="text-[10px] font-semibold text-slate-400">Max Span (m)</span>
            <input type="number" data-ls-anchor-num="maxSpan" value="${anchors.maxSpan ?? 25}" step="1" min="1" max="200" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100 mono" />
          </label>
        </div>
        <div class="flex flex-col gap-1" data-tip="Buildings that list this partial building under Partial Buildings (Add-ons tab).">
          <span class="text-[10px] font-semibold text-slate-400">Built from (bases)</span>
          <div class="flex flex-wrap gap-1">${
            baseIds.length
              ? baseIds.map((bid) => `<span class="inline-flex items-center rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-slate-200">${esc(bMap[bid]?.name || bid)}</span>`).join('')
              : '<span class="text-[10px] text-slate-500">No building is a base for it yet</span>'
          }</div>
        </div>
      </div>

      <!-- Walkable Surface & Nav Layer -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-black text-teal-300">Walkable Surface</span>
          <span class="text-[10px] text-slate-500">The surface itself is set in Add-ons → Walkable Surface</span>
        </div>
        ${
          walkable
            ? `
              <div class="grid grid-cols-1 gap-2">
                <label class="flex items-center gap-1.5 cursor-pointer" data-tip="Allow units to step directly onto/off the ends from ground (true for bridges).">
                  <input type="checkbox" data-ls-walkable-bool="freeEntryAtEnds" ${walkable.freeEntryAtEnds ? 'checked' : ''} class="accent-teal-400" />
                  <span class="text-[11px] font-bold text-slate-200">Free Entry At Ends</span>
                </label>
              </div>
              <label class="flex flex-col gap-0.5" data-tip="Heaviest single unit (mass) the structure carries. 0 or empty = no limit.">
                <span class="text-[10px] font-semibold text-slate-400">Max Unit Mass</span>
                <input type="number" data-ls-opt-num="maxUnitMass" value="${st.maxUnitMass ?? ''}" placeholder="No limit" step="10" min="0" max="5000" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100 mono" />
              </label>
              ${
                walkable.layer === 'ground'
                  ? `<div class="grid grid-cols-2 gap-2 pt-1 border-t border-slate-800/70">
                      <label class="flex flex-col gap-0.5" data-tip="Max water depth or cliff height (m) this bridge may cross. Check Infinity for no limit.">
                        <span class="text-[10px] font-semibold text-slate-400">Max Cross Depth / Height (m)</span>
                        <input type="number" data-ls-cross-depth value="${isInfDepth ? '' : st.maxCrossDepth}" ${isInfDepth ? 'disabled' : ''} placeholder="∞" step="0.5" min="0.5" max="200" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100 mono disabled:opacity-40" />
                      </label>
                      <label class="flex items-center gap-1.5 pt-4 cursor-pointer" data-tip="Allow crossing any water depth or cliff height.">
                        <input type="checkbox" id="ub-ls-cross-depth-inf" ${isInfDepth ? 'checked' : ''} class="accent-teal-400" />
                        <span class="text-[11px] font-bold text-slate-200">Infinity (No limit)</span>
                      </label>
                    </div>`
                  : ''
              }
            `
            : '<span class="text-[10px] text-slate-500">Units cannot walk on this structure. Turn on Walkable Surface for its building in Add-ons.</span>'
        }
      </div>

    </div>
  `;
}
