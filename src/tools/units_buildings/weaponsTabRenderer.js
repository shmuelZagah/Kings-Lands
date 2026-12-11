/**
 * Kings Lands — Weapons Tab Renderer for Units & Buildings Lab
 * (src/tools/units_buildings/weaponsTabRenderer.js)
 *
 * Compact, dark-slate Tailwind inspector for editing weapon groups via unified
 * Weapon Features (`melee`, `ranged`, `block`, `build`, `mine`, `carry`) that open
 * only matching settings, animations, formations, modes, and Unit-tab stat panels.
 */

import { getGearThumbnail } from '../studio/gearThumbnails.js';
import {
  resolveWeaponFeatures,
  WEAPON_FEATURE_IDS,
  WEAPON_FEATURE_DEFS,
  MINE_RESOURCE_IDS
} from '../studio/weaponRules.js';

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function typeBadgeIcon(tDef) {
  if (!tDef) return '⚔️';
  const f = resolveWeaponFeatures(tDef);
  if (f.build) return '🔨';
  if (f.mine && !f.melee && !f.ranged) return '⛏️';
  if (f.carry && !f.melee && !f.ranged && !f.build && !f.mine) return '🎒';
  if (f.block && !f.melee && !f.ranged) return '🛡️';
  if (f.ranged) return '🏹';
  if (tDef.iconKey === 'spearman') return '🔱';
  if (tDef.iconKey === 'axe' || Number(tDef.hands) === 2) return '🪓';
  return '⚔️';
}

function featureSummaryLine(tDef) {
  const f = resolveWeaponFeatures(tDef);
  const parts = [];
  if (f.melee) parts.push('Melee');
  if (f.ranged) parts.push('Ranged');
  if (f.block) parts.push('Block');
  if (f.build) parts.push('Build');
  if (f.mine) parts.push('Mine');
  if (f.carry) parts.push('Carry');
  return parts.length ? parts.join('+') : 'No features';
}

const MINE_RES_LABELS = {
  wood: '🪵 Wood',
  stone: '🪨 Stone',
  iron: '⛓️ Iron',
  coins: '🪙 Gold'
};

export function renderWeaponsLeftListHtml(stateManager, selectedTypeId, deleteError = '', { raceId = null } = {}) {
  const typesMap = stateManager.weaponTypesData?.types || {};
  const typesList = Object.values(typesMap);
  const selectedType = typesMap[selectedTypeId] || typesList[0] || null;
  const activeId = selectedType?.id || '';
  const totalCount = typesList.length;

  const rows = typesList
    .map((t) => {
      const active = t.id === activeId;
      const skinsCount = stateManager.getWeaponTypeSkins(t.id, raceId).length;
      const handsLabel = Number(t.hands) === 2 ? '2H' : '1H';
      const featSummary = featureSummaryLine(t);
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
              <div class="text-[10px] text-slate-400 mono truncate">${handsLabel} · ${esc(featSummary)} · ${skinsCount} ${skinsCount === 1 ? 'skin' : 'skins'}</div>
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
        data-tip="Add a new weapon group."
      >
        + New Weapon Group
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

export function renderWeaponsRightInspectorHtml(stateManager, selectedTypeId, previewSkinId = null, { raceId = null } = {}) {
  const wtData = stateManager.weaponTypesData || {};
  const typesMap = wtData.types || {};
  const tDef = typesMap[selectedTypeId] || Object.values(typesMap)[0];
  if (!tDef) {
    return `<div class="p-4 text-xs text-slate-400">Select or create a weapon group.</div>`;
  }

  const f = resolveWeaponFeatures(tDef);
  const caps = wtData.capabilities || {};
  const allActions = (caps.actions || []).filter((a) => a?.category !== 'common');
  const allFormations = (caps.formations || []).filter((fm) => !fm.alwaysOpen);
  const allModes = (caps.modes || []).filter((m) => !m.alwaysOpen && !m.requiresSecondLoadout);

  const grants = new Set(tDef.grantsActions || []);
  const opensF = new Set(tDef.opensFormations || []);
  const opensM = new Set(tDef.opensModes || []);

  // Collect eligible actions, formations, and modes solely from active features
  const eligibleActionIds = new Set();
  const eligibleFormationIds = new Set();
  const eligibleModeIds = new Set();
  for (const fid of WEAPON_FEATURE_IDS) {
    const active = Boolean(f[fid]);
    if (!active) continue;
    const def = WEAPON_FEATURE_DEFS[fid];
    if (!def) continue;
    for (const a of def.actions) eligibleActionIds.add(a);
    for (const fm of def.formations) eligibleFormationIds.add(fm);
    for (const md of def.modes) eligibleModeIds.add(md);
  }
  const actionsList = allActions.filter((a) => eligibleActionIds.has(a.id) || grants.has(a.id));
  const formationsList = allFormations.filter((fm) => eligibleFormationIds.has(fm.id));
  const modesList = allModes.filter((m) => eligibleModeIds.has(m.id));

  const allBuildTraits = Array.isArray(stateManager.buildingsData?.buildTraits)
    ? stateManager.buildingsData.buildTraits
    : [];
  const activeBuildTraits = new Set(f.build?.traits || []);

  const skins = stateManager.getWeaponTypeSkins(tDef.id, raceId);
  const activePreviewId = skins.some((s) => s.id === previewSkinId) ? previewSkinId : skins[0]?.id || null;
  const hands = Number(tDef.hands) === 2 ? 2 : 1;

  return `
    <div class="p-3.5 flex flex-col gap-3">
      <!-- Identity -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-black text-amber-200">Weapon Group</span>
          <span class="text-[10px] text-slate-400 mono">${esc(tDef.id)}</span>
        </div>

        <div class="grid grid-cols-2 gap-2">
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

          <div class="flex flex-col gap-0.5" data-tip="Two-handed types lock the unit's other hand slot.">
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
        </div>
      </div>

      <!-- Weapon Features (unified top foundation) -->
      <div class="rounded-xl border border-amber-500/40 bg-slate-950/90 p-3 flex flex-col gap-2" data-tip="Choose what this weapon or tool does. Each active feature opens its matching settings, animations, and Unit-tab stat panels.">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-black text-amber-300">Weapon Features</span>
          <span class="text-[10px] font-semibold text-slate-400">${WEAPON_FEATURE_IDS.filter((id) => Boolean(f[id])).length} active</span>
        </div>
        <div class="grid grid-cols-3 gap-1.5">
          ${WEAPON_FEATURE_IDS.map((fid) => {
            const meta = WEAPON_FEATURE_DEFS[fid];
            const on = Boolean(f[fid]);
            return `
              <button
                type="button"
                data-wt-feature="${fid}"
                aria-pressed="${on ? 'true' : 'false'}"
                class="rounded-lg border px-2 py-1.5 text-[11px] font-extrabold transition cursor-pointer flex items-center justify-center gap-1 ${
                  on
                    ? 'border-amber-400 bg-amber-500/20 text-amber-200 shadow-sm'
                    : 'border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                }"
              >${on ? '✔ ' : ''}${meta.icon} ${esc(meta.label)}</button>
            `;
          }).join('')}
        </div>
      </div>

      <!-- Build Feature Settings (only when Build is ON) -->
      ${
        f.build
          ? `<div class="rounded-xl border border-emerald-500/40 bg-slate-950/85 p-3 flex flex-col gap-2" id="ub-wt-feature-build-card" data-tip="Configure what buildings this tool can construct and what UI label appears for units holding it.">
              <div class="flex items-center justify-between">
                <span class="text-xs font-black text-emerald-300">🔨 Build Settings</span>
                <span class="text-[10px] text-slate-400">${activeBuildTraits.size} ${activeBuildTraits.size === 1 ? 'trait' : 'traits'}</span>
              </div>
              <label class="flex flex-col gap-0.5">
                <span class="text-[10px] font-semibold text-slate-400">Build Role Label</span>
                <input
                  type="text"
                  id="ub-wt-build-label"
                  value="${esc(f.build.label || 'Builder')}"
                  placeholder="Builder"
                  class="w-full rounded bg-slate-900 border border-slate-700 focus:border-emerald-400 px-2.5 py-1 text-xs font-bold text-slate-100 outline-none"
                />
              </label>
              <div class="flex flex-col gap-1">
                <span class="text-[10px] font-semibold text-slate-400">Build Traits (buildings matching all selected traits can be built with this tool)</span>
                <div class="flex flex-wrap gap-1">
                  ${
                    allBuildTraits.length
                      ? allBuildTraits
                          .map((tr) => {
                            const on = activeBuildTraits.has(tr.id);
                            return `<button type="button" data-wt-build-trait="${esc(tr.id)}" class="rounded-lg border px-2 py-1 text-[11px] font-extrabold cursor-pointer transition ${
                              on
                                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                                : 'border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800'
                            }">${on ? '✔ ' : ''}${esc(tr.name || tr.id)}</button>`;
                          })
                          .join('')
                      : '<span class="text-[10px] text-slate-500">Create traits in the left Build Traits panel.</span>'
                  }
                </div>
              </div>
            </div>`
          : ''
      }

      <!-- Mine Feature Settings (only when Mine is ON) -->
      ${
        f.mine
          ? `<div class="rounded-xl border border-emerald-500/40 bg-slate-950/85 p-3 flex flex-col gap-2" id="ub-wt-feature-mine-card" data-tip="Choose which resource types units holding this tool can harvest. Cursors and orders respond strictly to these types.">
              <div class="flex items-center justify-between">
                <span class="text-xs font-black text-emerald-300">⛏️ Mine Resources</span>
                <span class="text-[10px] text-slate-400">${f.mine.resources.length} selected</span>
              </div>
              <div class="flex flex-wrap gap-1.5">
                ${MINE_RESOURCE_IDS.map((resId) => {
                  const on = f.mine.resources.includes(resId);
                  return `<button type="button" data-wt-mine-res="${resId}" class="rounded-lg border px-2.5 py-1 text-[11px] font-extrabold cursor-pointer transition ${
                    on
                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                      : 'border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800'
                  }">${on ? '✔ ' : ''}${MINE_RES_LABELS[resId] || resId}</button>`;
                }).join('')}
              </div>
            </div>`
          : ''
      }

      <!-- Carry Feature Settings (only when Carry is ON) -->
      ${
        f.carry
          ? `<div class="rounded-xl border border-sky-500/40 bg-slate-950/85 p-3 flex flex-col gap-2" id="ub-wt-feature-carry-card" data-tip="Adds extra resource carry capacity. Passive Carry helps even when sitting in another gear set (e.g. a backpack).">
              <span class="text-xs font-black text-sky-300">🎒 Carry Settings</span>
              <div class="grid grid-cols-2 gap-2">
                <label class="flex flex-col gap-1">
                  <span class="text-[10px] font-semibold text-slate-400">Carry Bonus</span>
                  <input type="number" id="ub-wt-carry-bonus" min="0" max="300" step="5" value="${Number(f.carry.bonus) || 0}" class="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-bold text-slate-100" />
                </label>
                <div class="flex flex-col gap-1">
                  <span class="text-[10px] font-semibold text-slate-400">Gear Set Rule</span>
                  <button type="button" id="ub-wt-carry-passive" class="flex-1 rounded-lg border px-2.5 py-1 text-[11px] font-extrabold transition cursor-pointer ${
                    f.carry.passive ? 'border-sky-400 bg-sky-500/20 text-sky-200' : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }">${f.carry.passive ? 'Passive: ON (all gear sets)' : 'Passive: OFF (active set only)'}</button>
                </div>
              </div>
            </div>`
          : ''
      }

      <!-- Granted Actions (filtered to enabled features) -->
      ${
        actionsList.length
          ? `<div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
              <div class="flex items-center justify-between">
                <span class="text-xs font-black text-amber-200" data-tip="Animation action slots unlocked for the active features of this weapon group.">Animations & Actions</span>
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
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            </div>`
          : ''
      }

      <!-- Opened Formations (only when active combat features unlock formations) -->
      ${
        formationsList.length
          ? `<div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
              <div class="flex items-center justify-between">
                <span class="text-xs font-black text-amber-200" data-tip="Formations eligible when a unit equips this weapon type (respecting foot/mounted rules).">Opened Formations</span>
                <span class="text-[10px] font-bold text-slate-400">${opensF.size} active</span>
              </div>
              <div class="flex flex-wrap gap-1.5">
                ${formationsList
                  .map((fm) => {
                    const on = opensF.has(fm.id);
                    const mountHint = fm.requiresMounted === true ? ' · Mounted' : fm.requiresMounted === false ? ' · Foot' : '';
                    return `
                      <div class="inline-flex items-center rounded-lg border overflow-hidden ${
                        on ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200' : 'border-slate-700 bg-slate-900 text-slate-400'
                      }">
                        <button
                          type="button"
                          data-wt-toggle-list="opensFormations"
                          data-cap-id="${esc(fm.id)}"
                          data-tip="${esc(fm.toggleLabel || fm.labelEn || fm.id)}${mountHint}"
                          class="px-2 py-1 text-[11px] font-bold cursor-pointer hover:text-white transition"
                        >${esc(fm.labelEn || fm.id)}${mountHint}</button>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            </div>`
          : ''
      }

      <!-- Opened Combat Modes (only when active combat features unlock modes) -->
      ${
        modesList.length
          ? `<div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
              <div class="flex items-center justify-between">
                <span class="text-xs font-black text-amber-200" data-tip="Tactical combat stances unlocked when a unit equips this weapon type.">Opened Modes</span>
                <span class="text-[10px] font-bold text-slate-400">${opensM.size} active</span>
              </div>
              <div class="flex flex-wrap gap-1.5">
                ${modesList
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
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            </div>`
          : ''
      }

      <!-- Weapons in this group (move a weapon to another group here) -->
      <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-black text-amber-200" data-tip="Every weapon in this group. Use the menu on a weapon to move it to another group. Skin import stays in the Animation Lab.">Weapons in this group (${skins.length})</span>
        </div>
        ${
          skins.length
            ? `<div class="flex flex-col gap-1 max-h-64 overflow-y-auto pr-0.5">
                ${skins
                  .map((sk) => {
                    const isPreview = sk.id === activePreviewId;
                    return `
                      <div
                        class="w-full flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 transition ${
                          isPreview
                            ? 'border-sky-400 bg-sky-500/15 text-sky-200 font-bold'
                            : 'border-slate-800 bg-slate-900/70 hover:bg-slate-800 text-slate-200'
                        }"
                      >
                        <button
                          type="button"
                          data-wt-preview-skin="${esc(sk.id)}"
                          class="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                        >
                          ${getGearThumbnail(sk.id) ? `<img src="${getGearThumbnail(sk.id)}" alt="" data-wt-skin-icon="${esc(sk.id)}" class="h-8 w-8 shrink-0 rounded bg-slate-950 object-contain">` : ''}
                          <span class="min-w-0 flex-1">
                          <div class="flex items-center gap-1 min-w-0">
                            <span class="text-xs truncate">${esc(sk.def?.name || sk.id)}</span>
                            ${
                              sk.isShared
                                ? '<span class="shrink-0 rounded border border-sky-500/40 bg-sky-500/15 px-1 py-0.5 text-[9px] font-bold text-sky-300">Shared</span>'
                                : `<span class="shrink-0 rounded border border-amber-500/40 bg-amber-500/15 px-1 py-0.5 text-[9px] font-bold text-amber-300">${esc(sk.race)}</span>`
                            }
                          </div>
                          <div class="text-[10px] text-slate-400 mono truncate">${esc(sk.id)}</div>
                          </span>
                        </button>
                        <select
                          data-wt-move-skin="${esc(sk.id)}"
                          aria-label="Move ${esc(sk.def?.name || sk.id)} to another group"
                          data-tip="Move this weapon to another group."
                          class="shrink-0 max-w-[9.5rem] rounded bg-slate-900 border border-slate-700 px-1.5 py-1 text-[10px] font-semibold text-slate-200 outline-none cursor-pointer"
                        >
                          ${Object.values(typesMap)
                            .map((t) => `<option value="${esc(t.id)}"${t.id === tDef.id ? ' selected' : ''}>${esc(t.label || t.id)}</option>`)
                            .join('')}
                        </select>
                      </div>
                    `;
                  })
                  .join('')}
              </div>`
            : `<div class="rounded-lg border border-slate-800 bg-slate-900/60 px-2.5 py-2 text-[11px] text-slate-400">No weapons in this group yet.</div>`
        }
      </div>
    </div>
  `;
}
