/**
 * Kings Lands — Add-ons Tab Renderer for Units & Buildings Lab
 * (src/tools/units_buildings/addonsTabRenderer.js)
 *
 * Dark-slate Tailwind editor for host building add-on slots (circle rings),
 * allowed add-on buildings, and per-host skin selection.
 */

import { dataRegistry } from '../../data/dataRegistry.js';
import { getOrderedBuildingsList } from './buildingsTabRenderer.js';
import { getCircleSlots } from '../../data/slotRules.js';

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderAddonsLeftListHtml(stateManager, selectedBuildingId) {
  const list = getOrderedBuildingsList(stateManager.buildingsData);
  const rows = list
    .map((b) => {
      const active = b.id === selectedBuildingId;
      const circleSlots = getCircleSlots(b);
      const totalPos = circleSlots.reduce((sum, s) => sum + Math.max(1, (s.count | 0) || 1), 0);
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
          <div class="flex-1 min-w-0">
            <div class="text-xs truncate">${esc(b.name || b.id)}</div>
            <div class="text-[10px] text-slate-400 mono truncate">${esc(b.id)}</div>
          </div>
          <span class="shrink-0 rounded px-1.5 py-0.5 text-[10px] mono ${
            circleSlots.length > 0
              ? 'border border-teal-500/50 bg-teal-500/15 text-teal-300 font-bold'
              : 'text-slate-500'
          }">${circleSlots.length > 0 ? `${circleSlots.length}r • ${totalPos}` : '—'}</span>
        </button>
      `;
    })
    .join('');

  return `
    <div class="flex flex-col gap-1.5 flex-1 overflow-y-auto pr-0.5">
      ${rows}
    </div>
  `;
}

export function renderAddonsRightInspectorHtml(stateManager, selectedBuildingId) {
  const bMap = stateManager.buildingsData?.buildings || {};
  const bDef = bMap[selectedBuildingId];
  if (!bDef) {
    return `<div class="p-4 text-xs text-slate-400">Select a host building from the list.</div>`;
  }

  const allBuildings = getOrderedBuildingsList(stateManager.buildingsData);
  const allSkins = dataRegistry.getBuildingSkins?.() || {};
  const slots = Array.isArray(bDef.slots) ? bDef.slots : [];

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
                const skinDoc = allSkins[entry.buildingId];
                const skinItems = Object.entries(skinDoc?.items || {});
                const chosenSkin = entry.skinId || '';

                return `
                  <div class="rounded-lg border border-slate-800 bg-slate-900/90 p-2 flex flex-col gap-1.5">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-xs font-extrabold text-amber-200 truncate">
                        ${esc(targetDef?.name || entry.buildingId)}
                        <span class="text-[10px] text-slate-400 mono">(${esc(entry.buildingId)})</span>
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
                    <label class="flex items-center justify-between gap-2" data-tip="Skin used when this add-on is built on ${esc(bDef.name || bDef.id)}.">
                      <span class="text-[10px] font-semibold text-slate-400 shrink-0">Host Skin</span>
                      <select
                        data-addon-allowed-skin="${sIdx}:${aIdx}"
                        class="flex-1 min-w-0 rounded bg-slate-950 border border-slate-700 focus:border-amber-400 px-2 py-1 text-[11px] font-bold text-slate-100 outline-none cursor-pointer"
                      >
                        <option value="" ${chosenSkin === '' ? 'selected' : ''}>Follow active skin</option>
                        <option value="default" ${chosenSkin === 'default' ? 'selected' : ''}>Default look (Built-in)</option>
                        ${skinItems
                          .map(
                            ([sid, sk]) =>
                              `<option value="${esc(sid)}" ${chosenSkin === sid ? 'selected' : ''}>${esc(sk?.name || sid)}</option>`
                          )
                          .join('')}
                      </select>
                    </label>
                  </div>
                `;
              })
              .join('');

            return `
              <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-black text-teal-300">Circle Slot #${sIdx + 1}</span>
                  <button
                    type="button"
                    data-addon-del-slot="${sIdx}"
                    data-tip="Delete this slot ring"
                    class="rounded bg-rose-950/80 hover:bg-rose-800 border border-rose-500/40 px-2 py-0.5 text-[10px] font-bold text-rose-200 cursor-pointer"
                  >Delete Ring</button>
                </div>

                <div class="grid grid-cols-2 gap-2">
                  <label class="flex flex-col gap-0.5" data-tip="Unique slot identifier on this host building.">
                    <span class="text-[10px] font-semibold text-slate-400">Slot ID</span>
                    <input
                      type="text"
                      data-addon-slot-str="${sIdx}:id"
                      value="${esc(slot.id || '')}"
                      class="w-full rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 mono outline-none"
                    />
                  </label>
                  <label class="flex flex-col gap-0.5" data-tip="Display name shown in the build menu.">
                    <span class="text-[10px] font-semibold text-slate-400">Label</span>
                    <input
                      type="text"
                      data-addon-slot-str="${sIdx}:label"
                      value="${esc(slot.label || '')}"
                      class="w-full rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 outline-none"
                    />
                  </label>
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
                  <span class="text-[10px] font-bold uppercase tracking-wide text-slate-400">Allowed Buildings & Host Skin</span>
                  ${allowedRows}
                  <select
                    data-addon-add-allowed="${sIdx}"
                    ${addableBuildings.length === 0 ? 'disabled' : ''}
                    class="w-full rounded bg-slate-900 border border-slate-700 focus:border-emerald-400 px-2 py-1 text-xs font-bold text-emerald-300 outline-none cursor-pointer"
                  >
                    <option value="">+ Add Allowed Building…</option>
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
          <div class="text-[10px] text-slate-400 mono truncate">${esc(bDef.id)}</div>
        </div>
        <button
          type="button"
          id="ub-btn-addon-add-slot"
          data-tip="Add a circular ring of add-on slots around this host building."
          class="shrink-0 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1.5 text-xs font-black text-slate-950 shadow cursor-pointer"
        >+ Add Circle Slot</button>
      </div>

      ${cardsHtml}
    </div>
  `;
}
