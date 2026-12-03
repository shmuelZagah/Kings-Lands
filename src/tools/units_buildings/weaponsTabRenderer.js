/**
 * Kings Lands — Weapons Tab Renderer for Units & Buildings Lab
 * (src/tools/units_buildings/weaponsTabRenderer.js)
 *
 * Compact, dark-slate Tailwind inspector for editing weapon types, capabilities, and inspecting
 * linked weapon skins (read-only; skin import stays in the Animation Lab).
 */

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function typeBadgeIcon(tDef) {
  if (!tDef) return '⚔️';
  if (tDef.id === 'shield' || (tDef.parameterGroups?.length === 1 && tDef.parameterGroups[0] === 'block')) return '🛡️';
  if (tDef.isRanged) return '🏹';
  if (tDef.iconKey === 'spearman') return '🔱';
  if (tDef.iconKey === 'axe' || Number(tDef.hands) === 2) return '🪓';
  return '⚔️';
}

export function renderWeaponsLeftListHtml(stateManager, selectedTypeId, deleteError = '') {
  const typesMap = stateManager.weaponTypesData?.types || {};
  const typesList = Object.values(typesMap);
  const selectedType = typesMap[selectedTypeId] || typesList[0] || null;
  const activeId = selectedType?.id || '';
  const totalCount = typesList.length;

  const rows = typesList
    .map((t) => {
      const active = t.id === activeId;
      const skinsCount = stateManager.getWeaponTypeSkins(t.id).length;
      const handsLabel = Number(t.hands) === 2 ? '2H' : '1H';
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
            data-select-weapon-type="${esc(t.id)}"
            class="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
          >
            <span class="text-sm shrink-0">${typeBadgeIcon(t)}</span>
            <div class="flex-1 min-w-0">
              <div class="text-xs truncate">${esc(t.label || t.id)}</div>
              <div class="text-[10px] text-slate-400 mono truncate">${handsLabel}${t.isRanged ? ' · Ranged' : ''} · ${skinsCount} ${skinsCount === 1 ? 'skin' : 'skins'}</div>
            </div>
          </button>
          ${
            totalCount > 1
              ? `<button type="button" data-delete-weapon-type="${esc(t.id)}" aria-label="Delete ${esc(t.label || t.id)}" title="Delete ${esc(t.label || t.id)}" class="rounded-md bg-rose-950/80 hover:bg-rose-800 border border-rose-500/40 px-1.5 py-1 text-[10px] font-bold text-rose-200 cursor-pointer shrink-0 transition">🗑</button>`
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
        ? `<div id="ub-wt-delete-error" role="alert" class="mt-2 rounded-lg border border-rose-500/70 bg-rose-950/90 px-2.5 py-2 text-[11px] font-semibold text-rose-200">${esc(deleteError)}</div>`
        : ''
    }

    <div class="rounded-xl border border-slate-800 bg-slate-950/90 p-2 flex flex-col gap-1.5 mt-2">
      <button
        type="button"
        id="ub-btn-create-weapon-type"
        class="w-full rounded-lg border border-dashed border-amber-400/80 bg-amber-500/15 hover:bg-amber-500/25 py-1.5 px-2 text-xs font-extrabold text-amber-300 transition cursor-pointer"
        data-tip="Add a new weapon type that units can equip."
      >
        + New Weapon Type
      </button>
      ${
        selectedType && totalCount > 1
          ? `<button
              type="button"
              id="ub-btn-delete-weapon-type-left"
              data-delete-weapon-type="${esc(selectedType.id)}"
              class="w-full rounded-lg border border-rose-500/70 bg-rose-950/80 hover:bg-rose-800 py-1.5 px-2 text-xs font-extrabold text-rose-200 transition cursor-pointer truncate"
            >
              🗑 Delete "${esc(selectedType.label || selectedType.id)}"
            </button>`
          : ''
      }
    </div>
  `;
}

export function renderWeaponsRightInspectorHtml(stateManager, selectedTypeId, previewSkinId = null) {
  const wtData = stateManager.weaponTypesData || {};
  const typesMap = wtData.types || {};
  const tDef = typesMap[selectedTypeId] || Object.values(typesMap)[0];
  if (!tDef) {
    return `<div class="p-4 text-xs text-slate-400">Select or create a weapon type.</div>`;
  }

  const caps = wtData.capabilities || {};
  const actionsList = caps.actions || [];
  const formationsList = caps.formations || [];
  const modesList = caps.modes || [];
  const paramGroupsList = caps.parameterGroups || [];

  const grants = new Set(tDef.grantsActions || []);
  const opensF = new Set(tDef.opensFormations || []);
  const opensM = new Set(tDef.opensModes || []);
  const paramGroups = new Set(tDef.parameterGroups || []);

  const skins = stateManager.getWeaponTypeSkins(tDef.id);
  const activePreviewId = skins.some((s) => s.id === previewSkinId) ? previewSkinId : skins[0]?.id || null;
  const hands = Number(tDef.hands) === 2 ? 2 : 1;

  return `
    <div class="p-3.5 flex flex-col gap-3">
      <!-- Identity & Core Properties -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-black text-amber-200">Weapon Type</span>
          <span class="text-[10px] text-slate-400 mono">${esc(tDef.id)}</span>
        </div>

        <label class="flex flex-col gap-0.5" data-tip="Display name shown in weapon selectors.">
          <span class="text-[10px] font-semibold text-slate-400">Name</span>
          <input
            type="text"
            id="ub-wt-label-input"
            data-wt-field="label"
            value="${esc(tDef.label || tDef.id)}"
            class="w-full rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2.5 py-1 text-xs font-bold text-slate-100 outline-none"
          />
        </label>

        <div class="grid grid-cols-2 gap-2">
          <div class="flex flex-col gap-1" data-tip="Two-handed types lock the unit's other hand slot.">
            <span class="text-[10px] font-semibold text-slate-400">Hands Required</span>
            <div class="flex rounded-lg bg-slate-900 p-0.5 border border-slate-700">
              <button
                type="button"
                data-wt-hands="1"
                class="flex-1 rounded-md py-1 text-[11px] font-extrabold transition cursor-pointer ${
                  hands === 1 ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:text-white'
                }"
              >1 Hand</button>
              <button
                type="button"
                data-wt-hands="2"
                class="flex-1 rounded-md py-1 text-[11px] font-extrabold transition cursor-pointer ${
                  hands === 2 ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:text-white'
                }"
              >2 Hands</button>
            </div>
          </div>

          <div class="flex flex-col gap-1" data-tip="Marks loadouts using this type as ranged.">
            <span class="text-[10px] font-semibold text-slate-400">Combat Class</span>
            <button
              type="button"
              id="ub-wt-ranged-toggle"
              class="flex-1 rounded-lg border px-2.5 py-1 text-[11px] font-extrabold transition cursor-pointer ${
                tDef.isRanged
                  ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
              }"
            >
              ${tDef.isRanged ? '🏹 Ranged: ON' : '⚔️ Ranged: OFF'}
            </button>
          </div>
        </div>
      </div>

      <!-- Granted Actions -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <span class="text-xs font-black text-amber-200" data-tip="Animation action slots unlocked when a unit carries this weapon type.">Granted Actions</span>
          <span class="text-[10px] font-bold text-slate-400">${grants.size} active</span>
        </div>
        <div class="flex flex-wrap gap-1.5">
          ${actionsList
            .map((a) => {
              const on = grants.has(a.id);
              return `
                <div class="inline-flex items-center rounded-lg border overflow-hidden ${
                  on ? 'border-amber-400 bg-amber-500/20 text-amber-200' : 'border-slate-700 bg-slate-900 text-slate-400'
                }">
                  <button
                    type="button"
                    data-wt-toggle-list="grantsActions"
                    data-cap-id="${esc(a.id)}"
                    data-tip="${esc(a.label || a.id)} (${esc(a.id)})"
                    class="px-2 py-1 text-[11px] font-bold cursor-pointer hover:text-white transition"
                  >${esc(a.label || a.id)}${a.isAttack ? ' ⚔' : ''}</button>
                  <button
                    type="button"
                    data-cap-remove-kind="actions"
                    data-cap-remove-id="${esc(a.id)}"
                    aria-label="Remove action ${esc(a.label || a.id)}"
                    title="Remove capability"
                    class="px-1.5 py-1 text-[10px] font-bold text-slate-400 hover:bg-rose-800 hover:text-rose-100 cursor-pointer border-l border-slate-700/80 transition"
                  >×</button>
                </div>
              `;
            })
            .join('')}
        </div>
        <div class="flex items-center gap-1.5 pt-1 border-t border-slate-800/80">
          <input
            type="text"
            id="ub-wt-add-action-label"
            placeholder="New action id or label"
            class="flex-1 min-w-0 rounded bg-slate-900 border border-slate-700 px-2 py-1 text-[11px] text-slate-100 outline-none"
          />
          <label class="flex items-center gap-1 text-[10px] text-slate-300 cursor-pointer shrink-0" data-tip="Check if this action is a weapon attack clip.">
            <input type="checkbox" id="ub-wt-add-action-attack" class="accent-amber-400" />
            <span>Attack</span>
          </label>
          <button
            type="button"
            id="ub-wt-add-action-btn"
            class="rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 px-2 py-1 text-[11px] font-bold text-amber-200 cursor-pointer shrink-0"
          >+ Add</button>
        </div>
      </div>

      <!-- Opened Formations -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <span class="text-xs font-black text-amber-200" data-tip="Formations eligible when a unit equips this weapon type (respecting foot/mounted rules).">Opened Formations</span>
          <span class="text-[10px] font-bold text-slate-400">${opensF.size} active</span>
        </div>
        <div class="flex flex-wrap gap-1.5">
          ${formationsList
            .filter((f) => !f.alwaysOpen)
            .map((f) => {
              const on = opensF.has(f.id);
              const mountHint = f.requiresMounted === true ? ' · Mounted' : f.requiresMounted === false ? ' · Foot' : '';
              return `
                <div class="inline-flex items-center rounded-lg border overflow-hidden ${
                  on ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200' : 'border-slate-700 bg-slate-900 text-slate-400'
                }">
                  <button
                    type="button"
                    data-wt-toggle-list="opensFormations"
                    data-cap-id="${esc(f.id)}"
                    data-tip="${esc(f.toggleLabel || f.labelEn || f.id)}${mountHint}"
                    class="px-2 py-1 text-[11px] font-bold cursor-pointer hover:text-white transition"
                  >${esc(f.labelEn || f.id)}${mountHint}</button>
                  <button
                    type="button"
                    data-cap-remove-kind="formations"
                    data-cap-remove-id="${esc(f.id)}"
                    aria-label="Remove formation ${esc(f.labelEn || f.id)}"
                    title="Remove formation"
                    class="px-1.5 py-1 text-[10px] font-bold text-slate-400 hover:bg-rose-800 hover:text-rose-100 cursor-pointer border-l border-slate-700/80 transition"
                  >×</button>
                </div>
              `;
            })
            .join('')}
        </div>
        <div class="flex items-center gap-1.5 pt-1 border-t border-slate-800/80">
          <input
            type="text"
            id="ub-wt-add-formation-label"
            placeholder="New formation label"
            class="flex-1 min-w-0 rounded bg-slate-900 border border-slate-700 px-2 py-1 text-[11px] text-slate-100 outline-none"
          />
          <select id="ub-wt-add-formation-mount" class="rounded bg-slate-900 border border-slate-700 px-1.5 py-1 text-[11px] text-slate-200">
            <option value="any">Any</option>
            <option value="foot">Foot</option>
            <option value="mounted">Mounted</option>
          </select>
          <button
            type="button"
            id="ub-wt-add-formation-btn"
            class="rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 px-2 py-1 text-[11px] font-bold text-amber-200 cursor-pointer shrink-0"
          >+ Add</button>
        </div>
      </div>

      <!-- Opened Combat Modes -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <span class="text-xs font-black text-amber-200" data-tip="Tactical combat stances unlocked when a unit equips this weapon type.">Opened Modes</span>
          <span class="text-[10px] font-bold text-slate-400">${opensM.size} active</span>
        </div>
        <div class="flex flex-wrap gap-1.5">
          ${modesList
            .filter((m) => !m.alwaysOpen && !m.requiresSecondLoadout)
            .map((m) => {
              const on = opensM.has(m.id);
              return `
                <div class="inline-flex items-center rounded-lg border overflow-hidden ${
                  on ? 'border-sky-400 bg-sky-500/20 text-sky-200' : 'border-slate-700 bg-slate-900 text-slate-400'
                }">
                  <button
                    type="button"
                    data-wt-toggle-list="opensModes"
                    data-cap-id="${esc(m.id)}"
                    data-tip="${esc(m.description || m.labelEn || m.id)}"
                    class="px-2 py-1 text-[11px] font-bold cursor-pointer hover:text-white transition"
                  >${esc(m.icon ? `${m.icon} ` : '')}${esc(m.shortLabel || m.labelEn || m.id)}</button>
                  <button
                    type="button"
                    data-cap-remove-kind="modes"
                    data-cap-remove-id="${esc(m.id)}"
                    aria-label="Remove mode ${esc(m.shortLabel || m.labelEn || m.id)}"
                    title="Remove mode"
                    class="px-1.5 py-1 text-[10px] font-bold text-slate-400 hover:bg-rose-800 hover:text-rose-100 cursor-pointer border-l border-slate-700/80 transition"
                  >×</button>
                </div>
              `;
            })
            .join('')}
        </div>
        <div class="flex items-center gap-1.5 pt-1 border-t border-slate-800/80">
          <input
            type="text"
            id="ub-wt-add-mode-label"
            placeholder="New combat mode label"
            class="flex-1 min-w-0 rounded bg-slate-900 border border-slate-700 px-2 py-1 text-[11px] text-slate-100 outline-none"
          />
          <button
            type="button"
            id="ub-wt-add-mode-btn"
            class="rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 px-2 py-1 text-[11px] font-bold text-amber-200 cursor-pointer shrink-0"
          >+ Add</button>
        </div>
      </div>

      <!-- Parameter Panels Shown in Units Tab -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <span class="text-xs font-black text-amber-200" data-tip="Stat panels displayed in the Units tab when this weapon type is equipped.">Unit Parameter Panels</span>
        <div class="flex flex-wrap gap-1.5">
          ${paramGroupsList
            .map((pg) => {
              const on = paramGroups.has(pg.id);
              return `
                <button
                  type="button"
                  data-wt-toggle-list="parameterGroups"
                  data-cap-id="${esc(pg.id)}"
                  class="rounded-lg border px-2.5 py-1 text-[11px] font-bold cursor-pointer transition ${
                    on
                      ? 'border-amber-400 bg-amber-500 text-slate-950'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }"
                >${esc(pg.label || pg.id)}</button>
              `;
            })
            .join('')}
        </div>
      </div>

      <!-- Read-only Weapon Skins belonging to this Type -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-black text-amber-200" data-tip="Existing prefabs mapped to this weapon type. Import or assign skins in the Animation Lab.">Weapon Skins (${skins.length})</span>
          <span class="text-[10px] text-slate-400">Read-only · Import in Animation Lab</span>
        </div>
        ${
          skins.length
            ? `<div class="flex flex-col gap-1 max-h-48 overflow-y-auto pr-0.5">
                ${skins
                  .map((sk) => {
                    const isPreview = sk.id === activePreviewId;
                    return `
                      <button
                        type="button"
                        data-wt-preview-skin="${esc(sk.id)}"
                        class="w-full flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition cursor-pointer ${
                          isPreview
                            ? 'border-sky-400 bg-sky-500/15 text-sky-200 font-bold'
                            : 'border-slate-800 bg-slate-900/70 hover:bg-slate-800 text-slate-200'
                        }"
                      >
                        <div class="min-w-0 flex-1">
                          <div class="text-xs truncate">${esc(sk.def?.name || sk.id)}</div>
                          <div class="text-[10px] text-slate-400 mono truncate">${esc(sk.id)}</div>
                        </div>
                        ${
                          sk.def?.twoHanded
                            ? `<span class="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 text-[9px] font-bold text-slate-300 shrink-0">2H</span>`
                            : ''
                        }
                      </button>
                    `;
                  })
                  .join('')}
              </div>`
            : `<div class="rounded-lg border border-slate-800 bg-slate-900/60 px-2.5 py-2 text-[11px] text-slate-400">No weapon skins assigned to this type yet.</div>`
        }
      </div>
    </div>
  `;
}
