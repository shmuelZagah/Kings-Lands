/**
 * Kings Lands — Add-ons Tab Renderer for Units & Buildings Lab
 * (src/tools/units_buildings/addonsTabRenderer.js)
 *
 * Dark-slate Tailwind editor for host building add-on slots (circle rings),
 * allowed add-on buildings, and per-host skin selection.
 */

import { dataRegistry } from '../../data/dataRegistry.js';
import { buildingMatchesRace, getOrderedBuildingsList } from './buildingsTabRenderer.js';
import { linearStructureMatchesRace } from './linearStructuresTabRenderer.js';
import { normalizeSlotSet, normalizeIdList } from '../../data/slotRules.js';
import { renderChipPickerHtml } from './chipPicker.js';
import { renderFirePointsHtml, firePointsOf } from './firePointsPanel.js';
import { renderGarrisonBlockHtml, renderEnvironmentAbilitiesHtml } from './buildingRulesPanel.js';
import { getBuildingAbilities, canGarrison, getBuildingCategoriesForRace } from '../../data/buildingRules.js';

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderAddonsLeftListHtml(stateManager, selectedBuildingId, { raceId = null } = {}) {
  const list = getOrderedBuildingsList(stateManager.buildingsData, true, raceId);
  const rows = list.length
    ? list
        .map((b) => {
          const active = b.id === selectedBuildingId;
          const set = normalizeSlotSet(b.slots);
          const circleSlots = set ? [set] : [];
          const totalPos = set ? (set.shape === 'onSpan' ? set.allowed.length : set.count) : 0;
          const isShared = !b.race || b.race === 'shared';
          const badgeHtml = isShared
            ? '<span class="shrink-0 rounded border border-sky-500/40 bg-sky-500/15 px-1 py-0.5 text-[9px] font-bold text-sky-300">Shared</span>'
            : `<span class="shrink-0 rounded border border-amber-500/40 bg-amber-500/15 px-1 py-0.5 text-[9px] font-bold text-amber-300">${esc(b.race)}</span>`;
          return `
        <button
          type="button"
          data-addon-select-building="${esc(b.id)}"
          class="w-full flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left transition cursor-pointer ${
            active
              ? 'border-amber-400 bg-amber-500/20 text-amber-200 font-black shadow'
              : 'border-slate-800 bg-slate-900/70 hover:bg-slate-800 text-slate-200 font-semibold'
          }"
        >
          <div class="flex-1 min-w-0 flex items-center gap-1.5">
            <span class="text-xs truncate">${esc(b.name || b.id)}</span>
            ${badgeHtml}
          </div>
          <span class="shrink-0 rounded px-1.5 py-0.5 text-[10px] mono ${
            circleSlots.length > 0
              ? 'border border-teal-500/50 bg-teal-500/15 text-teal-300 font-bold'
              : 'text-slate-500'
          }">${set ? (set.shape === 'onSpan' ? `span • ${totalPos}` : `ring • ${totalPos}`) : '—'}</span>
        </button>
      `;
        })
        .join('')
    : `<div id="ub-addons-empty" class="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-4 text-center text-xs text-slate-400">No buildings for this race yet.</div>`;

  return `
    <div class="flex flex-col gap-1.5 flex-1 overflow-y-auto pr-0.5">
      ${rows}
    </div>
  `;
}

export function renderAddonsRightInspectorHtml(stateManager, selectedBuildingId, uiState = {}) {
  const raceId = uiState.raceId || null;
  const bMap = stateManager.buildingsData?.buildings || {};
  const bDef = bMap[selectedBuildingId];
  if (!bDef || (raceId && !buildingMatchesRace(bDef, raceId))) {
    return `<div id="ub-addons-empty-inspector" class="p-4 text-xs text-slate-400">${raceId ? 'No buildings for this race yet. Create a building or partial building first.' : 'Select a host building from the list.'}</div>`;
  }

  const effectiveRaceScope = bDef.race && bDef.race !== 'shared' ? bDef.race : raceId;
  const allBuildings = getOrderedBuildingsList(stateManager.buildingsData, true, effectiveRaceScope);
  const setNorm = normalizeSlotSet(bDef.slots);
  const slots = setNorm ? [setNorm] : [];
  const cardsHtml =
    slots.length === 0
      ? `<div class="rounded-xl border border-slate-800 bg-slate-950/75 p-3 text-xs text-slate-400">No add-on slots on this building.</div>`
      : slots
          .map((slot, sIdx) => {
            const allowed = Array.isArray(slot.allowed) ? slot.allowed : [];
            const usedIds = new Set(allowed.map((e) => e?.buildingId).filter(Boolean));
            const addableBuildings = allBuildings.filter((cand) => cand.id !== bDef.id && !usedIds.has(cand.id));

            const allowedRows = allowed
              .map((entry, aIdx) => {
                const targetDef = bMap[entry.buildingId];
                const targetInRace = Boolean(targetDef && buildingMatchesRace(targetDef, effectiveRaceScope));

                return `
                  <div class="rounded-lg border border-slate-800 bg-slate-900/90 p-2 flex flex-col gap-1.5">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-xs font-extrabold text-amber-200 truncate">
                        ${esc(targetDef?.name || entry.buildingId)}
                        <span class="text-[10px] text-slate-400 mono">(${esc(entry.buildingId)})</span>
                        ${!targetInRace ? '<span class="ml-1 rounded border border-rose-500/40 bg-rose-500/15 px-1 py-0.5 text-[9px] font-bold text-rose-300">other race</span>' : ''}
                      </span>
                      <button
                        type="button"
                        data-addon-del-allowed="${sIdx}:${aIdx}"
                        ${allowed.length <= 1 ? 'disabled data-tip="At least one allowed building is required."' : 'data-tip="Remove from slot"'}
                        class="rounded px-1.5 py-0.5 text-[10px] font-bold transition ${
                          allowed.length <= 1
                            ? 'bg-slate-800 text-slate-500 cursor-not-allowed'
                            : 'bg-rose-950/80 hover:bg-rose-800 text-rose-300 cursor-pointer'
                        }"
                      >×</button>
                    </div>
                    ${
                      slot.shape === 'onSpan'
                        ? `<label class="flex items-center justify-between gap-2" data-tip="How many wall segments this add-on replaces.">
                      <span class="text-[10px] font-semibold text-slate-400 shrink-0">Segments</span>
                      <input type="number" min="1" max="6" step="1" data-addon-allowed-segs="${sIdx}:${aIdx}" value="${Math.max(1, (entry.occupiesSegments | 0) || 1)}"
                        class="w-20 rounded bg-slate-950 border border-slate-700 focus:border-amber-400 px-2 py-1 text-[11px] font-bold text-slate-100 mono outline-none" />
                    </label>
                    <label class="flex items-center justify-between gap-2" data-tip="Every replaced segment must be at least this level (1 = any). Example: Segments 2 + Min level 2 = needs 2 segments of level 2 or higher.">
                      <span class="text-[10px] font-semibold text-slate-400 shrink-0">Min segment level</span>
                      <input type="number" min="1" max="10" step="1" data-addon-allowed-minlv="${sIdx}:${aIdx}" value="${Math.max(1, (entry.minSegmentLevel | 0) || 1)}"
                        class="w-20 rounded bg-slate-950 border border-slate-700 focus:border-amber-400 px-2 py-1 text-[11px] font-bold text-slate-100 mono outline-none" />
                    </label>`
                        : ''
                    }
                  </div>
                `;
              })
              .join('');

            return `
              <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-black text-teal-300">${slot.shape === 'onSpan' ? 'Add-on slots (on a wall span)' : 'Add-on slots (ring around the building)'}</span>
                  <button
                    type="button"
                    data-addon-del-slot="${sIdx}"
                    data-tip="Remove all add-on slots from this building"
                    class="rounded bg-rose-950/80 hover:bg-rose-800 border border-rose-500/40 px-2 py-0.5 text-[10px] font-bold text-rose-200 cursor-pointer"
                  >Remove Slots</button>
                </div>

                <div class="grid grid-cols-2 gap-2 ${slot.shape === 'onSpan' ? 'hidden' : ''}">
                  <label class="flex flex-col gap-0.5" data-tip="Number of evenly spaced positions around the host ring.">
                    <span class="text-[10px] font-semibold text-slate-400">Positions</span>
                    <input
                      type="number"
                      min="1"
                      max="24"
                      step="1"
                      data-addon-slot-num="${sIdx}:count"
                      value="${Math.max(1, (slot.count | 0) || 1)}"
                      class="w-full rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 mono outline-none"
                    />
                  </label>
                  <label class="flex flex-col gap-0.5" data-tip="Ring radius in meters from the host center.">
                    <span class="text-[10px] font-semibold text-slate-400">Radius (m)</span>
                    <input
                      type="number"
                      min="1"
                      max="60"
                      step="0.5"
                      data-addon-slot-num="${sIdx}:radiusMeters"
                      value="${Number(slot.radiusMeters) || 10}"
                      class="w-full rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 mono outline-none"
                    />
                  </label>
                </div>

                <div class="flex flex-col gap-1.5 border-t border-slate-800/80 pt-2">
                  <span class="text-[10px] font-bold uppercase tracking-wide text-slate-400">Allowed Buildings</span>
                  ${allowedRows}
                  <select
                    data-addon-add-allowed="${sIdx}"
                    ${addableBuildings.length === 0 ? 'disabled' : ''}
                    class="w-full rounded bg-slate-900 border border-slate-700 focus:border-emerald-400 px-2 py-1 text-xs font-bold text-emerald-300 outline-none cursor-pointer"
                  >
                    <option value="">${addableBuildings.length ? '+ Add Allowed Building…' : allBuildings.length <= 1 ? 'No other buildings for this race' : 'All race buildings allowed'}</option>
                    ${addableBuildings
                      .map((cand) => `<option value="${esc(cand.id)}">${esc(cand.name || cand.id)} (${esc(cand.id)})</option>`)
                      .join('')}
                  </select>
                </div>
              </div>
            `;
          })
          .join('');

  return `
    <div class="p-3.5 flex flex-col gap-3 text-left" dir="ltr">
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="text-xs font-black text-amber-300 truncate">${esc(bDef.name || bDef.id)}</div>
        </div>
      </div>

      ${(() => {
        const cats = getBuildingCategoriesForRace(stateManager.buildingsData, effectiveRaceScope);
        const catName = (cid) => cats.find((c) => c.id === cid)?.name || cid || 'Other';
        const allPartials = Object.values(
          stateManager.linearStructuresData?.types || dataRegistry.getLinearStructures()?.types || {}
        ).filter((pt) => linearStructureMatchesRace(pt, bMap, effectiveRaceScope));
        const toChip = (pt) => ({
          id: pt.id,
          name: pt.label || pt.id,
          group: catName(pt.category || stateManager.buildingsData?.buildings?.[pt.segmentBuildingId || pt.id]?.category)
        });
        // Two separate abilities, one list in the data (`partialBases`): segments stretch out of this building,
        // building variants replace it. Each one asks "from which level of THIS building".
        const segPartials = allPartials.filter((pt) => (pt.kind || 'segment') === 'segment').map(toChip);
        const varPartials = allPartials.filter((pt) => pt.kind === 'building').map(toChip);
        const chosenOf = (list) => normalizeIdList(bDef.partialBases).filter((id) => list.some((c) => c.id === id));
        const levelRows = (list, pickerId) => chosenOf(list).map((id) => `
          <label class="flex items-center justify-between gap-2" data-tip="This building must be at least this level before it can do this (1 = any level).">
            <span class="text-[11px] font-bold text-slate-200 truncate">${esc(list.find((c) => c.id === id)?.name || id)}</span>
            <span class="flex items-center gap-1.5 shrink-0"><span class="text-[10px] font-semibold text-slate-400">From level</span>
              <input type="number" min="1" max="10" step="1" data-partial-base-level="${esc(id)}" value="${Math.max(1, Math.round(Number(bDef.partialBaseLevels?.[id])) || 1)}"
                class="w-16 rounded bg-slate-950 border border-slate-700 focus:border-amber-400 px-2 py-1 text-[11px] font-bold text-slate-100 mono outline-none" /></span>
          </label>`).join('');
        const hasSlots = slots.length > 0;
        const hasFirePoints = firePointsOf(bDef).length > 0 || Boolean(uiState.enabledFeatures?.firePoints);
        const hasPartialSegments = chosenOf(segPartials).length > 0 || Boolean(uiState.enabledFeatures?.partialSegments);
        const hasReplaceVariants = chosenOf(varPartials).length > 0 || Boolean(uiState.enabledFeatures?.replaceVariants);
        const hasGarrison = canGarrison(bDef) || Boolean(uiState.enabledFeatures?.garrison);
        const hasEnvAbilities = getBuildingAbilities(bDef).length > 0 || Boolean(uiState.enabledFeatures?.envAbilities);
        const hasWalkable = Boolean(bDef.walkableTop || bDef.walkableDeck) || Boolean(uiState.enabledFeatures?.walkable);
        const hasDropoffEntry = Boolean(bDef.isResourceDropoff) || Boolean(bDef.dropoffEntry) || Boolean(uiState.enabledFeatures?.dropoffEntry);
        const hasAccessPoints = (Array.isArray(bDef.accessPoints) && bDef.accessPoints.length > 0) || Boolean(uiState.enabledFeatures?.accessPoints);

        const canLinkSlots = allBuildings.some((cand) => cand.id !== bDef.id);
        const canLinkSegs = segPartials.length > 0;
        const canLinkVars = varPartials.length > 0;
        const featureDefs = [
          { key: 'slots', label: 'Add-on Slots (buildings attached to this one)', active: hasSlots, canAdd: canLinkSlots },
          { key: 'firePoints', label: 'Fire Points (Shooting)', active: hasFirePoints, canAdd: true },
          { key: 'partialSegments', label: 'Partial Segments (stretch out of this building)', active: hasPartialSegments, canAdd: canLinkSegs },
          { key: 'replaceVariants', label: 'Can be replaced by (building variants)', active: hasReplaceVariants, canAdd: canLinkVars },
          { key: 'garrison', label: 'Enterable / Garrison', active: hasGarrison, canAdd: true },
          { key: 'envAbilities', label: 'Environment Abilities', active: hasEnvAbilities, canAdd: true },
          { key: 'walkable', label: 'Walkable Surface', active: hasWalkable, canAdd: true },
          { key: 'accessPoints', label: 'Climb / Access Points', active: hasAccessPoints, canAdd: true },
          { key: 'dropoffEntry', label: 'Resource Drop-off (workers hand in resources)', active: hasDropoffEntry, canAdd: true }
        ];
        const available = featureDefs.filter((f) => !f.active && f.canAdd);
        const hiddenByRaceCount = featureDefs.filter((f) => !f.active && !f.canAdd).length;
        const openMap = uiState.openFeatureCards || {};
        const isOpen = (k) => openMap[k] !== false;

        const featureCard = (key, title, bodyHtml) => `
          <details data-addon-feature-fold="${key}" ${isOpen(key) ? 'open' : ''} class="rounded-xl border border-slate-800 bg-slate-950/85 p-3">
            <summary class="flex items-center justify-between gap-2 cursor-pointer select-none">
              <span class="text-xs font-black text-sky-300">${title}</span>
              <button type="button" data-addon-del-feature="${key}" title="Remove ${title}" class="rounded bg-rose-950/80 hover:bg-rose-800 border border-rose-500/40 px-1.5 py-0.5 text-[10px] font-bold text-rose-200 cursor-pointer">×</button>
            </summary>
            <div class="mt-2.5 flex flex-col gap-2">
              ${bodyHtml}
            </div>
          </details>`;

        return `
          <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
            <span class="text-xs font-black text-sky-300">Building Features & Abilities</span>
            ${
              available.length
                ? `<div class="flex items-center gap-1.5">
                    <select id="ub-addon-feature-select" class="flex-1 rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100 outline-none cursor-pointer">
                      ${available.map((f) => `<option value="${f.key}">${f.label}</option>`).join('')}
                    </select>
                    <button type="button" id="ub-addon-feature-add" class="rounded bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-xs font-black text-slate-950 cursor-pointer">+ Add</button>
                  </div>`
                : '<span class="text-[10px] text-slate-500">All available feature blocks added.</span>'
            }
            ${hiddenByRaceCount > 0 ? '<span class="text-[10px] text-slate-400">Create additional buildings or partial buildings for this race to unlock add-on slots or partial links.</span>' : ''}
          </div>
          ${hasSlots ? cardsHtml : ''}
          ${hasFirePoints ? featureCard('firePoints', 'Fire Points', renderFirePointsHtml(bDef, null, uiState.selectedFirePointId, uiState.fpScope || 'base')) : ''}
          ${hasPartialSegments ? featureCard('partialSegments', 'Partial Segments (stretch out of this building)', renderChipPickerHtml('bld-base-seg', segPartials, chosenOf(segPartials), { emptyText: 'None', groupByCategory: true, tip: 'Segments (fence, wall, bridge...) that start or end at this building.' }) + levelRows(segPartials)) : ''}
          ${hasReplaceVariants ? featureCard('replaceVariants', 'Can be replaced by (building variants)', renderChipPickerHtml('bld-base-var', varPartials, chosenOf(varPartials), { emptyText: 'None', groupByCategory: true, tip: 'This building can be turned into one of these buildings (the old one is replaced; whatever hangs on it moves to the new one).' }) + levelRows(varPartials)) : ''}
          ${hasGarrison ? featureCard('garrison', 'Enterable / Garrison', renderGarrisonBlockHtml(bDef)) : ''}
          ${hasEnvAbilities ? featureCard('envAbilities', 'Environment Abilities', renderEnvironmentAbilitiesHtml(bDef, uiState.rules || {})) : ''}
          ${hasWalkable ? featureCard('walkable', 'Walkable Surface', `
            <label class="flex items-center justify-between gap-2" data-tip="Wall top: units walk on top of it (reached through access points). Bridge deck: units cross over it from the ground.">
              <span class="text-[10px] font-semibold text-slate-400">Surface</span>
              <select data-addon-walkable="type" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100">
                <option value="wall" ${bDef.walkableDeck ? '' : 'selected'}>Wall top</option>
                <option value="deck" ${bDef.walkableDeck ? 'selected' : ''}>Bridge deck</option>
              </select>
            </label>
            ${bDef.walkableDeck ? '' : `<label class="flex items-center justify-between gap-2" data-tip="Height of the walkable top above the ground.">
              <span class="text-[10px] font-semibold text-slate-400">Top height (m)</span>
              <input type="number" data-addon-walkable="height" value="${Number(bDef.topHeightMeters) || 4.2}" step="0.1" min="0.5" max="30"
                class="w-20 rounded bg-slate-950 border border-slate-700 focus:border-amber-400 px-2 py-1 text-[11px] font-bold text-slate-100 mono outline-none" />
            </label>`}`) : ''}
          ${hasDropoffEntry ? featureCard('dropoffEntry', 'Resource Drop-off', `
            <label class="flex items-center gap-2 cursor-pointer" data-tip="Workers walk into the building (door) to hand in resources. Only then does the worker's own 'Enter Door' setting matter. Off: they just hand in at the door.">
              <input type="checkbox" data-addon-dropoff="enter" ${bDef.dropoffEntry?.enter !== false ? 'checked' : ''} class="accent-amber-400" />
              <span class="text-[11px] font-bold text-slate-200">Workers must enter the building</span>
            </label>
            <label class="flex items-center justify-between gap-2" data-tip="How many worker companies may hand in at once (inside, or at the door when they do not enter); the others wait outside. 0 = no limit.">
              <span class="text-[10px] font-semibold text-slate-400">Companies handing in at once (0 = no limit)</span>
              <input type="number" data-addon-dropoff="max" value="${Number(bDef.dropoffEntry?.maxCompaniesInside) || 0}" min="0" max="20" step="1"
                class="w-16 rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100 mono" />
            </label>`) : ''}
          ${hasAccessPoints ? featureCard('accessPoints', 'Climb / Access Points', `
            <div class="flex items-center gap-2" data-tip="How many places a unit can climb in/out of this building (a wall top, a tower roof). Only the number is set here; where each one sits is placed in the Animation Lab.">
              <span class="text-[10px] font-semibold text-slate-400">Count</span>
              <button type="button" id="ub-btn-ap-minus" class="rounded bg-slate-700 hover:bg-slate-600 w-6 h-6 text-sm font-black text-slate-100 cursor-pointer" aria-label="Fewer access points">−</button>
              <span class="text-sm font-black text-sky-300 mono w-6 text-center">${Array.isArray(bDef.accessPoints) ? bDef.accessPoints.length : 0}</span>
              <button type="button" id="ub-btn-ap-plus" class="rounded bg-sky-600 hover:bg-sky-500 w-6 h-6 text-sm font-black text-slate-950 cursor-pointer" aria-label="More access points">+</button>
            </div>`) : ''}
        `;
      })()}
    </div>
  `;
}
