/**
 * Kings Lands — Linear Structures Tab Renderer for Units & Buildings Lab
 * (src/tools/units_buildings/linearStructuresTabRenderer.js)
 *
 * Dark-slate Tailwind editor for data-driven linear structures (`linearStructures.json`)
 * and quick building tag assignment. Tooltips (`data-tip`) only, 100% English.
 */

import {
  LINEAR_STRUCTURE_MODES,
  LINEAR_HP_SCOPES,
  COLLAPSE_WHEN_MODES,
  WALKABLE_LAYERS,
  collectAllBuildingTags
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
  if (st.mode === 'single') return '📐';
  return '🚧';
}

function renderTagChipList(tags, delAttr, placeholder, addAttr, addInputId, suggestions = []) {
  const chips = (Array.isArray(tags) ? tags : [])
    .map(
      (t) => `<span class="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-slate-200 mono">${esc(t)}<button type="button" data-${delAttr}="${esc(t)}" class="text-rose-400 hover:text-rose-200 cursor-pointer font-black leading-none">×</button></span>`
    )
    .join('');
  const listId = `${addInputId}-list`;
  const datalist = suggestions.length
    ? `<datalist id="${listId}">${suggestions.map((s) => `<option value="${esc(s)}"></option>`).join('')}</datalist>`
    : '';
  return `
    <div class="flex flex-wrap gap-1">${chips || '<span class="text-[10px] text-slate-500">None</span>'}</div>
    <div class="flex items-center gap-1.5">
      <input type="text" id="${addInputId}" ${suggestions.length ? `list="${listId}"` : ''} placeholder="${esc(placeholder)}" class="flex-1 rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 mono outline-none" />
      <button type="button" data-${addAttr}="1" class="rounded bg-emerald-600 hover:bg-emerald-500 px-2 py-1 text-[11px] font-black text-slate-950 cursor-pointer">+ Add</button>
    </div>
    ${datalist}
  `;
}

export function renderLinearStructuresLeftListHtml(stateManager, selectedId, deleteError = '') {
  const typesMap = stateManager.linearStructuresData?.types || {};
  const typesList = Object.values(typesMap).filter(Boolean);
  const selectedType = typesMap[selectedId] || typesList[0] || null;
  const activeId = selectedType?.id || '';
  const totalCount = typesList.length;

  const rows = typesList
    .map((st) => {
      const active = st.id === activeId;
      const layerNote = st.walkable ? st.walkable.layer : 'no-walk';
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
              <div class="text-xs truncate">${esc(st.label || st.id)}</div>
              <div class="text-[10px] text-slate-400 mono truncate">${esc(st.mode)} · ${esc(layerNote)}</div>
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
    .join('');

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
        data-tip="Add a new linear structure type (wall, fence, bridge, etc.)."
      >
        + New Linear Structure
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

export function renderLinearStructuresRightInspectorHtml(stateManager, selectedId, tagTargetBuildingId = null) {
  const typesMap = stateManager.linearStructuresData?.types || {};
  const st = typesMap[selectedId] || Object.values(typesMap)[0];
  if (!st) {
    return `<div class="p-4 text-xs text-slate-400">Select or create a linear structure type.</div>`;
  }

  const bMap = stateManager.buildingsData?.buildings || {};
  const allBuildings = Object.values(bMap).filter(Boolean);
  const allTags = Array.from(collectAllBuildingTags(bMap)).sort();
  const anchors = st.anchors || { startTags: [], endTags: [], maxSpan: 25, defaultAnchorBuildingId: '' };
  const walkable = st.walkable || null;
  const tagEditBid =
    (tagTargetBuildingId && bMap[tagTargetBuildingId] ? tagTargetBuildingId : null) ||
    (anchors.defaultAnchorBuildingId && bMap[anchors.defaultAnchorBuildingId] ? anchors.defaultAnchorBuildingId : null) ||
    (st.segmentBuildingId && bMap[st.segmentBuildingId] ? st.segmentBuildingId : null) ||
    allBuildings[0]?.id ||
    '';
  const tagTargetBld = tagEditBid ? bMap[tagEditBid] : null;
  const effectiveMaxLen = st.maxLength ?? anchors.maxSpan ?? 25;
  const buildTimeSec = st.buildTimeTicks ? Math.round((st.buildTimeTicks / 20) * 10) / 10 : '';

  const buildingOptionsHtml = (selectedBid, includeEmpty = false) => {
    const emptyOpt = includeEmpty ? `<option value="" ${!selectedBid ? 'selected' : ''}>None</option>` : '';
    const opts = allBuildings
      .map(
        (b) =>
          `<option value="${esc(b.id)}" ${b.id === selectedBid ? 'selected' : ''}>${esc(b.name || b.id)} (${esc(b.id)})${b.structurePiece ? ' [Piece]' : ''}</option>`
      )
      .join('');
    return emptyOpt + opts;
  };

  return `
    <div class="p-3.5 flex flex-col gap-3 text-left" dir="ltr">
      <!-- Identity & Mode -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <span class="text-xs font-black text-amber-300">Linear Structure</span>
        <div class="grid grid-cols-2 gap-2">
          <label class="flex flex-col gap-0.5" data-tip="Unique data ID (lowercase letters, numbers, underscores).">
            <span class="text-[10px] font-semibold text-slate-400">Type ID</span>
            <input type="text" id="ub-ls-id-input" value="${esc(st.id)}" class="rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 mono outline-none" />
          </label>
          <label class="flex flex-col gap-0.5" data-tip="Display label in build menus and lab.">
            <span class="text-[10px] font-semibold text-slate-400">Label</span>
            <input type="text" data-ls-str="label" value="${esc(st.label || st.id)}" class="rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 outline-none" />
          </label>
        </div>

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
        <span class="text-xs font-black text-sky-300">Pieces & Collapse</span>
        <label class="flex flex-col gap-0.5" data-tip="Building spawned for each segment along the span.">
          <span class="text-[10px] font-semibold text-slate-400">Segment Building</span>
          <select data-ls-select="segmentBuildingId" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100">
            ${buildingOptionsHtml(st.segmentBuildingId, false)}
          </select>
        </label>
        <div class="grid grid-cols-2 gap-2">
          <label class="flex flex-col gap-0.5" data-tip="Center-to-center length (m) of one segment piece.">
            <span class="text-[10px] font-semibold text-slate-400">Segment Length (m)</span>
            <input type="number" data-ls-num="segmentLength" value="${st.segmentLength ?? 5}" step="0.5" min="0.5" max="100" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100 mono" />
          </label>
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
          <label class="flex flex-col gap-0.5" data-tip="Building auto-placed at ends or every maxSpan along a dragged line.">
            <span class="text-[10px] font-semibold text-slate-400">Default Anchor</span>
            <select data-ls-anchor-select="defaultAnchorBuildingId" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100">
              ${buildingOptionsHtml(anchors.defaultAnchorBuildingId, st.mode === 'single')}
            </select>
          </label>
          <label class="flex flex-col gap-0.5" data-tip="Maximum distance (m) between auto-placed anchors along the drag line.">
            <span class="text-[10px] font-semibold text-slate-400">Max Span (m)</span>
            <input type="number" data-ls-anchor-num="maxSpan" value="${anchors.maxSpan ?? 25}" step="1" min="1" max="200" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100 mono" />
          </label>
        </div>
        <div class="flex flex-col gap-1" data-tip="Buildings carrying any start tag may anchor the start of this span.">
          <span class="text-[10px] font-semibold text-slate-400">Start Anchor Tags</span>
          ${renderTagChipList(anchors.startTags, 'ls-del-anchor-tag="startTags" data-ls-tag-val', 'e.g. wall_anchor', 'ls-add-anchor-tag="startTags" data-ls-tag-input="ub-ls-start-tag-input', 'ub-ls-start-tag-input', allTags)}
        </div>
        <div class="flex flex-col gap-1" data-tip="Buildings carrying any end tag may anchor the end of this span.">
          <span class="text-[10px] font-semibold text-slate-400">End Anchor Tags</span>
          ${renderTagChipList(anchors.endTags, 'ls-del-anchor-tag="endTags" data-ls-tag-val', 'e.g. wall_anchor', 'ls-add-anchor-tag="endTags" data-ls-tag-input="ub-ls-end-tag-input', 'ub-ls-end-tag-input', allTags)}
        </div>
      </div>

      <!-- Walkable Surface & Nav Layer -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-black text-teal-300">Walkable Surface</span>
          <label class="flex items-center gap-1.5 cursor-pointer" data-tip="Enable units walking on top of this structure layer.">
            <input type="checkbox" id="ub-ls-walkable-toggle" ${walkable ? 'checked' : ''} class="accent-teal-400" />
            <span class="text-[11px] font-bold text-slate-200">Enabled</span>
          </label>
        </div>
        ${
          walkable
            ? `
              <div class="grid grid-cols-2 gap-2">
                <label class="flex flex-col gap-0.5" data-tip="ground: surface joins ground layer (e.g. bridges); wallTop: elevated layer reachable via accessPoints.">
                  <span class="text-[10px] font-semibold text-slate-400">Nav Layer</span>
                  <select data-ls-walkable-select="layer" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100">
                    ${WALKABLE_LAYERS.map((ly) => `<option value="${ly}" ${walkable.layer === ly ? 'selected' : ''}>${ly}</option>`).join('')}
                  </select>
                </label>
                <label class="flex items-center gap-1.5 pt-4 cursor-pointer" data-tip="Allow units to step directly onto/off the ends from ground (true for bridges).">
                  <input type="checkbox" data-ls-walkable-bool="freeEntryAtEnds" ${walkable.freeEntryAtEnds ? 'checked' : ''} class="accent-teal-400" />
                  <span class="text-[11px] font-bold text-slate-200">Free Entry At Ends</span>
                </label>
              </div>
              <div class="flex flex-col gap-1" data-tip="Terrain blockers overridden beneath completed segments (e.g. water).">
                <span class="text-[10px] font-semibold text-slate-400">Overrides Blockers</span>
                ${renderTagChipList(walkable.overridesBlockers, 'ls-del-walkable-tag="overridesBlockers" data-ls-tag-val', 'e.g. water', 'ls-add-walkable-tag="overridesBlockers" data-ls-tag-input="ub-ls-ov-tag-input', 'ub-ls-ov-tag-input', ['water'])}
              </div>
              <div class="flex flex-col gap-1" data-tip="Building tags that provide accessPoints between ground and this layer.">
                <span class="text-[10px] font-semibold text-slate-400">Access Tags</span>
                ${renderTagChipList(walkable.accessTags, 'ls-del-walkable-tag="accessTags" data-ls-tag-val', 'e.g. wall_access', 'ls-add-walkable-tag="accessTags" data-ls-tag-input="ub-ls-acc-tag-input', 'ub-ls-acc-tag-input', allTags)}
              </div>
            `
            : '<span class="text-[10px] text-slate-500">Units cannot walk on top of this structure.</span>'
        }
      </div>

      <!-- Cost Override & Builder Rules -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <span class="text-xs font-black text-amber-200">Builder & Piece Cost Override</span>
        <div class="grid grid-cols-2 gap-2">
          <label class="flex flex-col gap-0.5" data-tip="Who may construct pieces of this structure.">
            <span class="text-[10px] font-semibold text-slate-400">Who Can Build</span>
            <select data-ls-select="whoCanBuild" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100">
              <option value="worker" ${(st.whoCanBuild || 'worker') === 'worker' ? 'selected' : ''}>worker</option>
              <option value="none" ${st.whoCanBuild === 'none' ? 'selected' : ''}>none</option>
            </select>
          </label>
          <label class="flex flex-col gap-0.5" data-tip="Optional build time override per segment in seconds (leave empty to use building default).">
            <span class="text-[10px] font-semibold text-slate-400">Build Time Override (s)</span>
            <input type="number" id="ub-ls-build-time-sec" value="${buildTimeSec}" placeholder="Default" step="1" min="5" max="600" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100 mono" />
          </label>
        </div>
        <div class="grid grid-cols-4 gap-1.5" data-tip="Optional per-segment cost override (all 0/blank uses segment building cost).">
          ${['coins', 'wood', 'stone', 'iron']
            .map(
              (rk) => `<label class="flex flex-col gap-0.5">
                <span class="text-[9.5px] font-semibold text-slate-400 capitalize">${rk}</span>
                <input type="number" data-ls-cost="${rk}" value="${st.cost?.[rk] ?? ''}" placeholder="Default" min="0" max="10000" step="5" class="w-full rounded bg-slate-900 border border-slate-700 px-1.5 py-1 text-[11px] font-bold text-slate-100 mono" />
              </label>`
            )
            .join('')}
        </div>
      </div>

      <!-- Quick Building Tag Editor -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2" data-tip="Assign or inspect tags directly on any building.">
        <span class="text-xs font-black text-slate-200">Building Tag Editor</span>
        <select id="ub-ls-tag-bld-select" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-bold text-slate-100">
          ${buildingOptionsHtml(tagEditBid, false)}
        </select>
        ${
          tagTargetBld
            ? `<div class="flex flex-wrap gap-1">
                ${
                  Array.isArray(tagTargetBld.tags) && tagTargetBld.tags.length
                    ? tagTargetBld.tags
                        .map(
                          (t) => `<span class="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-slate-200 mono">${esc(t)}<button type="button" data-ls-bld-del-tag="${esc(t)}" class="text-rose-400 hover:text-rose-200 cursor-pointer font-black leading-none">×</button></span>`
                        )
                        .join('')
                    : '<span class="text-[10px] text-slate-500">No tags on selected building</span>'
                }
              </div>
              <div class="flex items-center gap-1.5">
                <input type="text" id="ub-ls-bld-tag-input" placeholder="e.g. wall_anchor" class="flex-1 rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 mono outline-none" />
                <button type="button" id="ub-ls-btn-add-bld-tag" class="rounded bg-emerald-600 hover:bg-emerald-500 px-2 py-1 text-[11px] font-black text-slate-950 cursor-pointer">+ Tag</button>
              </div>
              <label class="flex items-center gap-1.5 cursor-pointer pt-0.5">
                <input type="checkbox" id="ub-ls-bld-piece-chk" ${tagTargetBld.structurePiece ? 'checked' : ''} class="accent-sky-400" />
                <span class="text-[10px] font-bold text-sky-300">structurePiece (hidden from normal build menu)</span>
              </label>`
            : ''
        }
      </div>
    </div>
  `;
}
