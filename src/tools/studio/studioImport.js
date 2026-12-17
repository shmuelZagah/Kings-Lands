/**
 * Kings Lands — Studio "Import" tab + building skins grid (mixed into StudioApp).
 * (src/tools/studio/studioImport.js)
 *
 * Import a .glb as:
 *   • a NEW BASE UNIT   — rigged / cut into rigid joint parts, LOD0-2 (src/tools/import/glbToUnit.js: buildUnitFromScene)
 *   • GEAR              — helmet / armor / boots… as a prefab, attached to the slot you choose (mirrored for L/R pairs)
 *   • a BUILDING SKIN   — a static mesh that replaces the procedural architecture of the building you choose
 * Everything imported can be renamed and deleted again from this tab (building skins: from the Skins grid too).
 */

import { buildBuildingsStudioViewData } from '../units_buildings/buildingStudioAdapter.js';
import { dataRegistry } from '../../data/dataRegistry.js';
import { removeUnitAcrossLabs } from '../labSync.js';
import { IMPORTABLE_CLIP_SLOTS, guessAnimationSlot } from '../import/glbAnimations.js';
import { attachSkinnedBases, setSkinnedBase, clearSkinnedBase } from '../../data/skinnedBase.js';
import { clipNameFor } from './clipResolver.js';
import { BUILTIN_SLOT_PAD_SKINS } from '../../data/slotRules.js';
import { hasBuiltinBuildingArchitecture } from '../../render/buildingArchitectures.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'imported';

/** Gear slots: which joint(s) they attach to, how big the item is by default, and where its centre sits in joint space. */
const GEAR_SLOTS = [
  { slot: 'head',     label: 'Head — helmet / hat',      joints: ['head'],              size: 0.30, offset: [0, 0.14, 0] },
  { slot: 'chest',    label: 'Chest — armor / tunic',     joints: ['torso'],             size: 0.62, offset: [0, 0.30, 0] },
  { slot: 'shoulder', label: 'Shoulder — pauldron',       joints: ['arm_R', 'arm_L'],    size: 0.28, offset: [0, -0.03, 0], paired: true },
  { slot: 'bracer',   label: 'Forearm — bracer',          joints: ['forearm_R', 'forearm_L'], size: 0.28, offset: [0, -0.13, 0], paired: true },
  { slot: 'glove',    label: 'Hand — glove',              joints: ['hand_R', 'hand_L'],  size: 0.14, offset: [0, -0.05, 0], paired: true },
  { slot: 'thigh',    label: 'Thigh — trousers / cuisse', joints: ['leg_R', 'leg_L'],    size: 0.52, offset: [0, -0.24, 0], paired: true },
  { slot: 'greave',   label: 'Shin — greave',             joints: ['shin_R', 'shin_L'],  size: 0.42, offset: [0, -0.20, 0], paired: true },
  { slot: 'boots',    label: 'Foot — boots',              joints: ['foot_R', 'foot_L'],  size: 0.30, offset: [0, -0.04, 0.05], paired: true },
  { slot: 'cape',     label: 'Back — cape',               joints: ['cape_back'],         size: 0.80, offset: [0, -0.30, -0.12] }
];

/** Detail kits = triangle budgets. Lower LODs of a unit are made automatically (30 % and 8 %). */
/** Largest model kept when "Original" is chosen (storage and speed safety). */
const ORIGINAL_TRI_CAP = 200000;

const DETAIL = {
  unit:       { low: 3000, medium: 6000, high: 10000 },
  gear:       { low: 600,  medium: 1800, high: 4500 },
  weapon:     { low: 600,  medium: 1800, high: 4500 },
  building:   { low: 4000, medium: 9000, high: 16000 },
  animations: { low: 3000, medium: 6000, high: 10000 }
};

export const studioImportMethods = {
  _impState() {
    if (!this._imp) {
      this._imp = {
        kind: null, file: null, name: '', detail: 'medium', custom: '', slot: 'head',
        sides: 'both', size: '', flip: false, skirts: true, buildingId: '', equip: true, scale: 1,
        rigMode: 'skinned', animScope: 'unit',
        inspect: null, inspecting: false, inspectError: null, clipMaps: []
      };
    }
    const isBld = this._isBuildingNow();
    if (isBld) {
      this._imp.kind = 'building';
    } else if (this._imp.kind !== 'unit' && this._imp.kind !== 'gear' && this._imp.kind !== 'weapon' && this._imp.kind !== 'animations') {
      this._imp.kind = 'unit';
    }
    return this._imp;
  },

  _buildingIds() {
    const fromLab = Object.keys(this.ubStateManager?.buildingsData?.buildings || {});
    const fromUnits = Object.entries(this.unitsData.units || {}).filter(([, u]) => u?.isBuildingEntity).map(([id]) => id);
    return [...new Set([...fromLab, ...fromUnits])].filter((id) => !/_slot$/.test(id));
  },

  _isBuildingNow() {
    return this.entityCategory === 'buildings' || Boolean(this.unitsData.units?.[this.currentUnitId]?.isBuildingEntity);
  },

  _budgetFor(st) {
    // Original = keep the file's own polygon count (the importer only ever reduces, so a budget at/above it changes nothing)
    if (st.detail === 'original' && !Number(st.custom)) return Math.min(ORIGINAL_TRI_CAP, Math.max(200, st.inspect?.originalTris || ORIGINAL_TRI_CAP));
    const custom = Number(st.custom);
    if (custom >= 200) return Math.min(40000, Math.round(custom));
    const bucket = DETAIL[st.kind] || DETAIL.unit;
    return bucket[st.detail] || bucket.medium;
  },

  async _inspectSelectedGlb(file) {
    const st = this._impState();
    st.inspect = null;
    st.inspectError = null;
    st.clipMaps = [];
    this._impSceneCache = null;
    if (!file) {
      st.inspecting = false;
      this._renderImportPanel();
      return;
    }
    const token = (this._impInspectToken = (this._impInspectToken || 0) + 1);
    st.inspecting = true;
    this._renderImportPanel();
    try {
      const [{ readModelBuffer }, { inspectGlbScene }] = await Promise.all([
        import('../import/fbxReader.js'),
        import('../import/glbToSkinnedUnit.js')
      ]);
      const buf = await file.arrayBuffer();
      const scene = await readModelBuffer(buf, { allowEmptyMeshes: true, fileName: file.name });
      if (token !== this._impInspectToken) return;
      const info = inspectGlbScene(scene);
      this._impSceneCache = { file, scene };
      st.inspect = info;
      st.inspecting = false;
      if (!info.hasMesh && !info.animations.length) {
        st.inspectError = 'No meshes or animations found in this .glb / .fbx';
      } else {
        st.rigMode = info.hasSkin ? 'skinned' : 'procedural';
        const stem = String(file.name || '').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim();
        st.clipMaps = (info.animations || []).map((a) => ({
          index: a.index,
          name: a.name,
          duration: a.duration,
          slot: guessAnimationSlot(a.name) || (info.animations.length === 1 ? guessAnimationSlot(stem) : '') || '',
          rootMotionMode: 'bob_only'
        }));
        if (st.kind === 'animations') {   // onto an existing unit: a guessed slot this unit can't play becomes "Ignore"
          let ok = null;
          try { ok = new Set([...(this._actionList?.().list || []), ...(this._moveList?.() || [])]); } catch { ok = null; }
          if (ok?.size) for (const c of st.clipMaps) if (c.slot && !ok.has(c.slot)) c.slot = '';
        }
      }
    } catch (e) {
      if (token !== this._impInspectToken) return;
      st.inspecting = false;
      st.inspectError = e?.message || 'Could not read .glb / .fbx';
    }
    this._renderImportPanel();
  },

  _clipMappingRowsHtml(st, inp) {
    if (!st.clipMaps?.length) {
      if (st.inspect && !st.inspecting) {
        return `<div class="rounded border border-slate-800 bg-slate-950/40 px-2 py-1.5 text-[10px] text-slate-500">No embedded animations found in this file.</div>`;
      }
      return '';
    }
    // Onto an existing unit only offer the clips THIS unit can actually play (its weapon / gear decides the actions).
    let relevant = null;
    if (st.kind === 'animations') {
      try { relevant = new Set([...(this._actionList?.().list || []), ...(this._moveList?.() || [])]); } catch { relevant = null; }
      if (relevant && !relevant.size) relevant = null;
    }
    const slotOpts = (cur) => [
      `<option value="">— Ignore —</option>`,
      ...IMPORTABLE_CLIP_SLOTS.filter((s) => (typeof s === 'string' ? Boolean(s) : Boolean(s?.id)))
        .filter((s) => !relevant || relevant.has(typeof s === 'string' ? s : s.id) || (typeof s === 'string' ? s : s.id) === cur).map((s) => {
        const id = typeof s === 'string' ? s : s.id;
        const lbl = typeof s === 'string' ? s : (s.label || s.id);
        return `<option value="${esc(id)}" ${id === cur ? 'selected' : ''}>${esc(lbl)}</option>`;
      })
    ].join('');
    const rmOpts = (cur) => [
      ['bob_only', 'Y bounce only'],
      ['none', 'No root move'],
      ['full', 'Full 3D root']
    ].map(([v, lbl]) => `<option value="${v}" ${v === (cur || 'bob_only') ? 'selected' : ''}>${lbl}</option>`).join('');

    return `
      <div class="rounded-lg border border-violet-500/30 bg-violet-950/15 p-2 flex flex-col gap-1.5">
        <div class="flex items-center justify-between">
          <span class="font-bold text-violet-300">Animations detected (${st.clipMaps.length})</span>
          <span class="text-[10px] text-slate-400">Map → slot</span>
        </div>
        <div class="flex flex-col gap-1.5 max-h-48 overflow-y-auto pr-0.5">
          ${st.clipMaps.map((cm, idx) => `
            <div class="rounded border border-slate-800 bg-slate-950/75 p-1.5 flex flex-col gap-1">
              <div class="flex items-center justify-between gap-1 text-[10.5px]">
                <span class="truncate font-semibold text-slate-200" title="${esc(cm.name)}">${esc(cm.name)}</span>
                <span class="shrink-0 text-slate-500">${(cm.duration || 0).toFixed(2)}s</span>
              </div>
              <div class="grid grid-cols-2 gap-1">
                <select data-imp-clip-slot="${idx}" class="${inp} text-[11px]">${slotOpts(cm.slot)}</select>
                <select data-imp-clip-rm="${idx}" class="${inp} text-[11px]" title="How root bone translation is imported">${rmOpts(cm.rootMotionMode)}</select>
              </div>
            </div>
          `).join('')}
        </div>
      </div>`;
  },

  // ------------------------------------------------------------------------------------------------ the tab
  _renderImportPanel() {
    const host = this.rootContainer?.querySelector('#insp-import');
    if (!host) return;
    const st = this._impState();
    const data = this.unitsData;
    const curId = this.currentUnitId;
    const cur = data.units?.[curId];
    const isBldNow = this._isBuildingNow();
    const seg = (id, label, on) => `<button type="button" data-imp-kind="${id}" class="flex-1 rounded px-1.5 py-1 text-[11px] font-bold ${on ? 'bg-sky-500 text-slate-950' : 'bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700'}">${label}</button>`;
    const inp = 'w-full rounded bg-slate-950 border border-slate-700 px-2 py-1 text-slate-100';
    const sockets = Object.keys(this.currentUnitGroup?.userData?.sockets || {});
    const slots = GEAR_SLOTS.filter((s) => s.joints.some((j) => sockets.includes(j)) || isBldNow);
    if (!slots.some((s) => s.slot === st.slot)) st.slot = slots[0]?.slot || 'head';
    const slotDef = GEAR_SLOTS.find((s) => s.slot === st.slot) || GEAR_SLOTS[0];
    const blds = this._buildingIds();
    if (/^slotpad:/.test(st.buildingId || '') && !blds.includes(st.buildingId)) blds.push(st.buildingId);
    if (!st.buildingId || !blds.includes(st.buildingId)) st.buildingId = blds.includes(curId) ? curId : blds[0] || '';
    const budget = this._budgetFor(st);

    // what the user imported before on Units/Heroes tab (can be deleted; buildings already show their skins grid)
    const myUnits = !isBldNow ? Object.entries(data.units || {}).filter(([, u]) => u?.importInfo) : [];
    const myGear = !isBldNow ? Object.entries(data.prefabs || {}).filter(([, p]) => p?.importInfo) : [];
    const row = (label, sub, attr) => `<div class="flex items-center gap-1.5 rounded bg-slate-950/60 border border-slate-800 px-2 py-1"><div class="min-w-0 flex-1"><div class="truncate text-slate-200">${esc(label)}</div><div class="truncate text-[10px] text-slate-500">${esc(sub)}</div></div><button type="button" ${attr} title="Delete imported model" class="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-rose-700 hover:bg-rose-600 text-[11px] font-bold text-white cursor-pointer">✕</button></div>`;
    const tgt = !isBldNow && (st.kind === 'weapon' || st.kind === 'gear') ? st.target : null;
    const kindTabsHtml = isBldNow
      ? seg('building', 'Import building skin', true)
      : tgt
        ? `<div class="flex flex-1 items-center gap-1.5 rounded bg-sky-500/15 border border-sky-500/50 px-2 py-1 text-[11px] text-sky-200"><span class="min-w-0 flex-1 truncate">Importing for: <b>${esc(tgt.label)}</b></span><button type="button" data-imp-clear-target class="rounded px-1.5 text-slate-300 hover:bg-slate-800" title="Show all import types">✕</button></div>`
        : `${seg('weapon', 'Weapon', st.kind === 'weapon')}${seg('unit', 'Base unit', st.kind === 'unit')}${seg('gear', 'Armour', st.kind === 'gear')}${seg('animations', 'Anims (.fbx/.glb)', st.kind === 'animations')}`;

    const canSubmit = Boolean(
      st.file &&
      !st.inspecting &&
      !st.inspectError &&
      (st.kind === 'animations'
        ? (st.clipMaps || []).some((c) => Boolean(c.slot))
        : (!st.inspect || st.inspect.hasMesh))
    );

    const inspectSummaryHtml = st.inspecting
      ? `<div class="rounded border border-sky-500/30 bg-sky-950/30 px-2 py-1 text-[10.5px] text-sky-300">Inspecting 3D file…</div>`
      : st.inspectError
        ? `<div class="rounded border border-rose-500/40 bg-rose-950/30 px-2 py-1 text-[10.5px] text-rose-300">${esc(st.inspectError)}</div>`
        : st.inspect
          ? `<div class="rounded border border-slate-700 bg-slate-950/70 px-2 py-1 text-[10.5px] text-slate-300 flex flex-wrap gap-x-2">
              <span>${st.inspect.originalTris.toLocaleString()} tris</span>
              <span>·</span>
              <span>${st.inspect.hasSkin ? `🦴 ${st.inspect.boneCount} bones (${st.inspect.canonicalBoneCount} std)` : 'No skin bones'}</span>
              <span>·</span>
              <span>${st.inspect.animations.length} anim${st.inspect.animations.length === 1 ? '' : 's'}</span>
            </div>`
          : '';

    host.innerHTML = `
      <div class="flex flex-col gap-2">
        ${cur?.importInfo ? `
          <div class="rounded-lg border border-sky-500/40 bg-sky-500/10 p-2 flex flex-col gap-1.5">
            <div class="font-bold text-sky-300">This unit was imported ${cur.type === 'skinned_3d' ? '🦴' : ''}</div>
            <div class="flex gap-1.5"><input id="imp-rename" class="${inp}" value="${esc(cur.displayName || curId)}" /><button type="button" id="imp-rename-btn" class="rounded bg-slate-700 hover:bg-slate-600 px-2 text-slate-100 font-bold">Rename</button></div>
            <div class="text-[10px] text-slate-400">${(cur.importInfo.originalTriangles || 0).toLocaleString()} → ${(cur.importInfo.lodTriangles || []).map((n) => n.toLocaleString()).join(' / ')} triangles (LOD0 / 1 / 2) · rig: ${esc(cur.importInfo.rigMode)}${cur.skeleton?.bones?.length ? ` (${cur.skeleton.bones.length} bones)` : ''}</div>
          </div>` : ''}

        <div class="flex gap-1">${kindTabsHtml}</div>

        <div class="flex gap-1.5 items-center">
          <button type="button" id="imp-pick" class="rounded bg-sky-600 hover:bg-sky-500 px-3 py-1.5 font-bold text-slate-950">Choose .glb / .fbx…</button>
          <span class="min-w-0 flex-1 truncate ${st.file ? 'text-emerald-300' : 'text-slate-500'}">${st.file ? esc(st.file.name) + ' (' + (st.file.size / 1048576).toFixed(1) + ' MB)' : 'no file chosen'}</span>
          <input id="imp-file" type="file" accept=".glb,.fbx,model/gltf-binary,application/octet-stream" class="hidden" />
        </div>
        ${inspectSummaryHtml}

        ${st.kind === 'unit' ? `
          <label class="flex flex-col gap-0.5"><span class="text-slate-400">Name of the new base unit</span><input id="imp-name" class="${inp}" placeholder="${esc(st.file ? st.file.name.replace(/\.[^.]+$/, '') : 'e.g. Royal Guard')}" value="${esc(st.name)}" /></label>
          ${st.inspect?.hasSkin ? `
            <div class="rounded-lg border border-slate-700 bg-slate-950/60 p-2 flex flex-col gap-1">
              <span class="text-[10.5px] font-bold text-sky-300">Rig / Deformation Mode</span>
              <div class="flex gap-1">
                <button type="button" data-imp-rig="skinned" class="flex-1 rounded px-2 py-1 text-[11px] font-bold ${st.rigMode === 'skinned' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700'}">🦴 Skinned Bones</button>
                <button type="button" data-imp-rig="procedural" class="flex-1 rounded px-2 py-1 text-[11px] font-bold ${st.rigMode === 'procedural' ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700'}">🧩 Rigid Parts</button>
              </div>
              <div class="text-[10px] text-slate-500">${st.rigMode === 'skinned'
                ? 'Smooth Blender/FBX-style triangle deformation driven directly by the bone skeleton.'
                : 'Cuts mesh into rigid joint pieces compatible with standard procedural rigs.'}</div>
            </div>
          ` : ''}
          <div class="text-[10px] text-slate-500">It becomes a new <b class="text-slate-300">base</b> for <b class="text-slate-300">${esc(this.currentFaction)}</b> — pick it as a unit's "Base Character"; it is not added to the Units Lab by itself. ${st.inspect?.hasSkin && st.rigMode === 'skinned' ? 'Its bones drive the mesh directly.' : 'It is cut into joints so you can pose, animate and rig it here.'}</div>
          ${st.rigMode !== 'skinned' || !st.inspect?.hasSkin ? `<label class="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" id="imp-skirts" class="accent-sky-400" ${st.skirts ? 'checked' : ''} /> <span class="text-slate-300">Joint overlap (stops joints opening when they bend)</span></label>` : ''}
          <label class="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" id="imp-flip" class="accent-sky-400" ${st.flip ? 'checked' : ''} /> <span class="text-slate-300">Model faces backwards → turn it 180°</span></label>
          ${this._clipMappingRowsHtml(st, inp)}
        ` : ''}

        ${st.kind === 'animations' ? `
          <div class="rounded-lg border border-slate-700 bg-slate-950/60 p-2 flex flex-col gap-1.5 text-[11px]">
            <div class="text-slate-300">Apply .fbx / .glb animations onto <b class="text-amber-300">${esc(cur?.displayName || curId)}</b> (${esc(this.currentFaction)}). Mixamo/Blender .fbx (With/Without Skin) & .glb files work.</div>
            <label class="flex flex-col gap-0.5"><span class="text-slate-400">Save to clip scope</span>
              <select id="imp-anim-scope" class="${inp}">
                <option value="unit" ${st.animScope === 'unit' ? 'selected' : ''}>This unit only (${esc(curId)}_${esc(this.currentFaction)}_*)</option>
                <option value="global" ${st.animScope === 'global' ? 'selected' : ''}>Global shared (*)</option>
              </select>
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" id="imp-flip" class="accent-sky-400" ${st.flip ? 'checked' : ''} /> <span class="text-slate-300">Extra turn 180° (only if the animation still faces the wrong way — the direction is measured automatically)</span></label>
            <label class="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" id="imp-ground" class="accent-sky-400" ${st.groundFeet !== false ? 'checked' : ''} /> <span class="text-slate-300">Snap feet to ground (walk / run)</span></label>
          </div>
          ${this._clipMappingRowsHtml(st, inp)}
        ` : ''}

        ${st.kind === 'weapon' ? `
          <label class="flex flex-col gap-0.5"><span class="text-slate-400">Name</span><input id="imp-name" class="${inp}" placeholder="${esc(st.file ? st.file.name.replace(/\.[^.]+$/, '') : 'e.g. Frost Blade')}" value="${esc(st.name)}" /></label>
          ${tgt ? `<div class="text-slate-300">Weapon type: <b class="text-sky-300">${esc(tgt.weaponType || 'any')}</b> <span class="text-slate-500">(${esc(tgt.label)})</span></div>`
            : `<label class="flex flex-col gap-0.5"><span class="text-slate-400">Weapon type</span><select id="imp-wtype" class="${inp}">${this._weaponTypeChoices().map((t) => `<option value="${esc(t.id)}" ${t.id === st.weaponType ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select></label>`}
          <label class="flex flex-col gap-0.5"><span class="text-slate-400">Length in metres (biggest dimension)</span><input id="imp-size" type="number" step="0.05" min="0.1" class="${inp}" placeholder="0.9" value="${esc(st.size)}" /></label>
          <label class="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" id="imp-equip" class="accent-sky-400" ${st.equip ? 'checked' : ''} /> <span class="text-slate-300">Put it on the current unit now</span></label>
          <label class="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" id="imp-flip" class="accent-sky-400" ${st.flip ? 'checked' : ''} /> <span class="text-slate-300">Turn it 180°</span></label>
          <div class="text-[10px] text-slate-500">Fine tuning: Gear tab → <b>Fit</b> moves / rotates the weapon in the hand.</div>
        ` : ''}

        ${st.kind === 'gear' ? `
          <label class="flex flex-col gap-0.5"><span class="text-slate-400">Name</span><input id="imp-name" class="${inp}" placeholder="${esc(st.file ? st.file.name.replace(/\.[^.]+$/, '') : 'e.g. Golden Helm')}" value="${esc(st.name)}" /></label>
          ${tgt ? `<div class="text-slate-300">Goes on: <b class="text-sky-300">${esc(slotDef.label)}</b></div>` : `<label class="flex flex-col gap-0.5"><span class="text-slate-400">Where does it go?</span>
            <select id="imp-slot" class="${inp}">${slots.map((s) => `<option value="${s.slot}" ${s.slot === st.slot ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label>`}
          ${slotDef.paired ? `<label class="flex flex-col gap-0.5"><span class="text-slate-400">Sides</span>
            <select id="imp-sides" class="${inp}"><option value="both" ${st.sides === 'both' ? 'selected' : ''}>Both (the left one is a mirror copy)</option><option value="R" ${st.sides === 'R' ? 'selected' : ''}>Right only</option><option value="L" ${st.sides === 'L' ? 'selected' : ''}>Left only</option></select></label>` : ''}
          <label class="flex flex-col gap-0.5"><span class="text-slate-400">Size in metres (biggest dimension)</span><input id="imp-size" type="number" step="0.01" min="0.02" class="${inp}" placeholder="${slotDef.size}" value="${esc(st.size)}" /></label>
          <label class="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" id="imp-equip" class="accent-sky-400" ${st.equip ? 'checked' : ''} /> <span class="text-slate-300">Put it on the current unit now</span></label>
          <label class="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" id="imp-flip" class="accent-sky-400" ${st.flip ? 'checked' : ''} /> <span class="text-slate-300">Turn it 180°</span></label>
          <div class="text-[10px] text-slate-500">Fine tuning: Gear tab → <b>Fit</b> moves / rotates the item on the body.</div>
        ` : ''}

        ${st.kind === 'building' ? `
          <label class="flex flex-col gap-0.5"><span class="text-slate-400">Which building gets this skin?</span>
            <select id="imp-building" class="${inp}">${blds.map((b) => `<option value="${esc(b)}" ${b === st.buildingId ? 'selected' : ''}>${esc(/^slotpad:/.test(b) ? `Slot floor of ${this.ubStateManager?.buildingsData?.buildings?.[b.slice(8)]?.name || b.slice(8)}` : this.ubStateManager?.buildingsData?.buildings?.[b]?.name || data.units?.[b]?.displayName || b)}</option>`).join('')}</select></label>
          <label class="flex flex-col gap-0.5"><span class="text-slate-400">Skin name</span><input id="imp-name" class="${inp}" placeholder="${esc(st.file ? st.file.name.replace(/\.[^.]+$/, '') : 'e.g. Winter Barracks')}" value="${esc(st.name)}" /></label>
          <label class="flex flex-col gap-0.5"><span class="text-slate-400">Scale (1 = fills the building's footprint)</span><input id="imp-scale" type="number" step="0.05" min="0.2" max="3" class="${inp}" value="${esc(st.scale)}" /></label>
          <label class="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" id="imp-flip" class="accent-sky-400" ${st.flip ? 'checked' : ''} /> <span class="text-slate-300">Turn it 180° (door side)</span></label>
          <div class="text-[10px] text-slate-500">The skin appears in the <b class="text-slate-300">Skins</b> tab of that building, next to the default look. Create new buildings in the Units & Buildings Lab.</div>
        ` : ''}

        ${st.kind !== 'animations' ? `
          <div class="rounded-lg border border-slate-700 bg-slate-950/50 p-2 flex flex-col gap-1.5">
            <div class="font-bold text-amber-300">Detail kit <span class="font-normal text-slate-500">(polygon budget)</span></div>
            <div class="flex gap-1">${['original', 'low', 'medium', 'high'].map((d) => `<button type="button" data-imp-detail="${d}" class="flex-1 rounded px-1 py-1 text-[11px] font-bold ${!st.custom && st.detail === d ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700'}">${d === 'original' ? 'Original' : `${d[0].toUpperCase() + d.slice(1)} · ${(DETAIL[st.kind] || DETAIL.unit)[d].toLocaleString()}`}</button>`).join('')}</div>
            <label class="flex items-center gap-1.5"><span class="text-slate-400 shrink-0">Custom triangles</span><input id="imp-custom" type="number" min="200" step="100" class="${inp}" placeholder="auto" value="${esc(st.custom)}" /></label>
            <div class="text-[10px] text-slate-500">${st.kind === 'unit'
              ? `Full detail <b class="text-slate-300">${budget.toLocaleString()}</b> triangles for close zoom; the game switches by itself to ${Math.round(budget * 0.3).toLocaleString()} (normal zoom) and ${Math.round(budget * 0.08).toLocaleString()} (far).`
              : `Reduced automatically to about <b class="text-slate-300">${budget.toLocaleString()}</b> triangles.`}
              ${st.detail === 'original' && !st.custom ? `<br>Original keeps the file's own polygons${st.inspect?.originalTris ? ` (${st.inspect.originalTris.toLocaleString()})` : ''}, up to ${ORIGINAL_TRI_CAP.toLocaleString()}. Heavy models make the project file big.` : ''}</div>
          </div>
        ` : ''}

        <button type="button" id="imp-go" class="rounded-lg ${canSubmit ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950' : 'bg-slate-800 text-slate-500 cursor-not-allowed'} px-3 py-2 font-extrabold" ${canSubmit ? '' : 'disabled'}>${st.kind === 'animations' ? 'Import Animations' : 'Import'}</button>

        ${myUnits.length || myGear.length ? `
          <div class="mt-1 flex flex-col gap-1.5">
            <div class="font-bold text-rose-300">Your imports</div>
            ${myUnits.map(([id, u]) => row(u.displayName || id, `${u.type === 'skinned_3d' ? 'skinned' : 'unit'} · ${id}`, `data-imp-del-unit="${esc(id)}"`)).join('')}
            ${myGear.map(([id, p]) => row(p.name || id, `gear · ${p.slot} · ${id}`, `data-imp-del-gear="${esc(id)}"`)).join('')}
          </div>` : ''}
      </div>`;
    this._bindImportPanel(host);
  },

  _bindImportPanel(host) {
    const st = this._impState();
    const q = (s) => host.querySelector(s);
    const rerender = () => this._renderImportPanel();
    host.querySelectorAll('[data-imp-kind]').forEach((b) => b.addEventListener('click', () => { st.kind = b.dataset.impKind; st.target = null; rerender(); }));
    q('[data-imp-clear-target]')?.addEventListener('click', () => { st.target = null; rerender(); });
    q('#imp-wtype')?.addEventListener('change', (e) => { st.weaponType = e.target.value; });
    host.querySelectorAll('[data-imp-detail]').forEach((b) => b.addEventListener('click', () => { st.detail = b.dataset.impDetail; st.custom = ''; rerender(); }));
    host.querySelectorAll('[data-imp-rig]').forEach((b) => b.addEventListener('click', () => { st.rigMode = b.dataset.impRig; rerender(); }));
    host.querySelectorAll('[data-imp-clip-slot]').forEach((s) => s.addEventListener('change', (e) => {
      const idx = Number(s.dataset.impClipSlot);
      if (st.clipMaps[idx]) st.clipMaps[idx].slot = e.target.value;
      const go = q('#imp-go');
      if (go && st.kind === 'animations') {
        const ok = Boolean(st.file && !st.inspecting && !st.inspectError && st.clipMaps.some((c) => Boolean(c.slot)));
        go.disabled = !ok;
        go.className = `rounded-lg ${ok ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950' : 'bg-slate-800 text-slate-500 cursor-not-allowed'} px-3 py-2 font-extrabold`;
      }
    }));
    host.querySelectorAll('[data-imp-clip-rm]').forEach((s) => s.addEventListener('change', (e) => {
      const idx = Number(s.dataset.impClipRm);
      if (st.clipMaps[idx]) st.clipMaps[idx].rootMotionMode = e.target.value;
    }));
    q('#imp-pick')?.addEventListener('click', () => q('#imp-file').click());
    q('#imp-file')?.addEventListener('change', (e) => {
      st.file = e.target.files?.[0] || null;
      this._inspectSelectedGlb(st.file);
    });
    const bindInput = (sel, key, num = false) => q(sel)?.addEventListener('input', (e) => { st[key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; if (num) st[key] = e.target.value; });
    bindInput('#imp-name', 'name'); bindInput('#imp-size', 'size', true); bindInput('#imp-scale', 'scale', true);
    q('#imp-custom')?.addEventListener('change', (e) => { st.custom = e.target.value; rerender(); });
    for (const [sel, key] of [['#imp-skirts', 'skirts'], ['#imp-flip', 'flip'], ['#imp-equip', 'equip'], ['#imp-ground', 'groundFeet']]) q(sel)?.addEventListener('change', (e) => { st[key] = e.target.checked; });
    q('#imp-anim-scope')?.addEventListener('change', (e) => { st.animScope = e.target.value; });
    q('#imp-slot')?.addEventListener('change', (e) => { st.slot = e.target.value; st.size = ''; rerender(); });
    q('#imp-sides')?.addEventListener('change', (e) => { st.sides = e.target.value; });
    q('#imp-building')?.addEventListener('change', (e) => { st.buildingId = e.target.value; });
    q('#imp-go')?.addEventListener('click', () => this._runImport());
    q('#imp-rename-btn')?.addEventListener('click', () => {
      const v = q('#imp-rename').value.trim();
      if (!v) return;
      this._beginEdit('rename-unit');
      this.unitsData.units[this.currentUnitId].displayName = v;
      if (this.entityCategory === 'units' && this.ubStateManager?.unitStatsData?.units?.[this.currentUnitId]) {
        this.ubStateManager.unitStatsData.units[this.currentUnitId].name = v;
      }
      this.stateManager.scheduleSave();
      this._flushCurrentCategory?.();
      this._refreshUnitList();
      this._toast(`Renamed to "${v}"`);
    });
    host.querySelectorAll('[data-imp-del-unit]').forEach((b) => b.addEventListener('click', () => this._deleteImportedUnit(b.dataset.impDelUnit)));
    host.querySelectorAll('[data-imp-del-gear]').forEach((b) => b.addEventListener('click', () => this._deleteImportedGear(b.dataset.impDelGear)));
  },

  // ------------------------------------------------------------------------------------------------ import
  async _runImport() {
    const st = this._impState();
    if (!st.file) return;
    const file = st.file;
    const stem = file.name.replace(/\.[^.]+$/, '');
    const name = (st.name || '').trim() || stem;
    const budget = this._budgetFor(st);
    this._toast('Importing… a large model can take several seconds', 12000);
    await new Promise((r) => setTimeout(r, 40));
    try {
      const [{ readModelBuffer }, conv, skinnedConv, animConv] = await Promise.all([
        import('../import/fbxReader.js'),
        import('../import/glbToUnit.js'),
        import('../import/glbToSkinnedUnit.js'),
        import('../import/glbAnimations.js')
      ]);
      const scene = this._impSceneCache?.file === file
        ? this._impSceneCache.scene
        : await readModelBuffer(await file.arrayBuffer(), { allowEmptyMeshes: st.kind === 'animations', fileName: file.name });
      const rotateYDeg = st.flip ? 180 : 0;
      if (st.kind === 'unit') this._importUnit(conv, skinnedConv, animConv, scene, name, budget, rotateYDeg, st);
      else if (st.kind === 'animations') this._importAnimationsOnly(animConv, scene, rotateYDeg, st);
      else if (st.kind === 'gear') this._importGear(conv, scene, name, budget, rotateYDeg, st);
      else if (st.kind === 'weapon') this._importWeapon(conv, scene, name, budget, rotateYDeg, st);
      else this._importBuildingSkin(conv, scene, name, budget, rotateYDeg, st);
      st.file = null; st.name = ''; st.inspect = null; st.clipMaps = []; st.inspectError = null;
      this._impSceneCache = null;
      this.stateManager.scheduleSave();
      this._renderImportPanel();
    } catch (e) {
      console.error(e);
      this._toast(`Import failed: ${e.message}`, 9000);
    }
  },

  _uniqueId(base, taken) {
    let id = base, n = 2;
    while (taken[id]) id = `${base}_${n++}`;
    return id;
  },

  _buildMappedClips(animConv, scene, mapped, unit, { unitId, faction, scope = 'unit', rotateYDeg = 0, extraYawDeg = 0 } = {}) {
    if (!mapped?.length || !animConv?.buildKeyframeClipsFromGlb) return { clips: {}, imported: [] };
    // A unit that borrows a skinned base must have the base's skeleton attached, or the retarget silently falls back to the
    // old local-axes formula (that gave the "weird walk" after a data refresh / when coming from another lab).
    attachSkinnedBases(this.unitsData);
    if (unit?.skinnedBase && !unit.skeleton && this.unitsData?.units?.[unitId]?.skeleton) unit = this.unitsData.units[unitId];
    const normMaps = mapped.map((c) => ({
      clipIndex: c.index ?? c.clipIndex,
      targetSlot: c.slot ?? c.targetSlot,
      rootMotionMode: c.rootMotionMode || 'bob_only'
    }));
    const slotByKey = new Map();
    const clips = animConv.buildKeyframeClipsFromGlb(scene, normMaps, unit, {
      clipKeyFn: (slot) => {
        const key = scope === 'global' ? slot : clipNameFor(unitId, faction, slot);
        slotByKey.set(key, slot);
        return key;
      },
      rotateYDeg,
      autoFacing: true,           // skinned characters: the facing is measured from the two rigs (no guessing by tick box)
      extraYawDeg,
      groundFeet: this._imp?.groundFeet !== false
    }) || {};
    const imported = Object.entries(clips).map(([key, clip]) => ({
      key,
      slot: slotByKey.get(key) || key,
      trackCount: Object.keys(clip?.tracks || {}).length
    }));
    return { clips, imported };
  },

  _importUnit(conv, skinnedConv, animConv, scene, name, budget, rotateYDeg, st) {
    // Support legacy 6-arg test callers: _importUnit(conv, scene, name, budget, rotateYDeg, st)
    if (typeof animConv === 'string') {
      st = rotateYDeg;
      rotateYDeg = budget;
      budget = name;
      name = animConv;
      scene = skinnedConv;
      skinnedConv = null;
      animConv = null;
    }
    const data = this.unitsData;
    const prevUnitId = this.currentUnitId;   // the unit being edited when the import started
    const id = this._uniqueId(slug(name), data.units);
    const useSkinned = Boolean(skinnedConv?.buildSkinnedUnitFromScene) && st.rigMode === 'skinned' && (st.inspect?.hasSkin || (scene.skins && scene.skins.length > 0));
    const budgets = [budget, Math.round(budget * 0.3), Math.round(budget * 0.08)];
    const sourceName = st.file?.name || 'imported.glb';

    const { unit, report } = useSkinned
      ? skinnedConv.buildSkinnedUnitFromScene(scene, {
          id, displayName: name, race: this.currentFaction, sourceName, rotateYDeg, budgets
        })
      : conv.buildUnitFromScene(scene, {
          id, displayName: name, race: this.currentFaction, sourceName, rotateYDeg,
          budgets, skirtRings: st.skirts ? 2 : 0
        });

    const mapped = (st.clipMaps || []).filter((c) => Boolean(c.slot));
    let importedClips = [];
    let firstSlot = null;
    if (mapped.length > 0 && animConv?.buildKeyframeClipsFromGlb) {
      const res = this._buildMappedClips(animConv, scene, mapped, unit, {
        unitId: id,
        faction: this.currentFaction,
        scope: 'unit',
        rotateYDeg
      });
      data.animations = data.animations || { keyframes: {}, procedural: {} };
      data.animations.keyframes = data.animations.keyframes || {};
      Object.assign(data.animations.keyframes, res.clips);
      importedClips = res.imported;
      firstSlot = importedClips[0]?.slot || null;
      if (this.entityCategory === 'heroes' && this.heroStateManager?.data?.animations?.keyframes) {
        Object.assign(this.heroStateManager.data.animations.keyframes, res.clips);
      }
    }

    this._beginEdit('import-unit');
    // An imported character is a BASE (a look + rig to build units from), not a game unit: it gets no stats and does not
    // appear in the Units Lab until a unit is created from it (pick it as "Base Character").
    unit.isBaseTemplate = true;
    data.units[id] = unit;
    if (this.ubStateManager) {
      this.ubStateManager.unitsVisualsData = data;
      this.ubStateManager.saveAll();
    }
    this.currentUnitId = id;
    this._rebindData();
    // Importing from inside a unit: the new model becomes THAT unit's Base Character right away (no trip to the Units Lab).
    const prevUnit = prevUnitId && prevUnitId !== id ? this.unitsData.units?.[prevUnitId] : null;
    const assignToPrev = Boolean(
      this.entityCategory === 'units' && this.ubStateManager?.unitStatsData?.units?.[prevUnitId] &&
      prevUnit && !prevUnit.isBaseTemplate && !prevUnit.isBuildingEntity && !prevUnit.isHero
    );
    let assignedTo = null;
    if (assignToPrev) {
      this.currentUnitId = prevUnitId;
      if (this._applyBaseCharacter(prevUnitId, id)) assignedTo = prevUnitId;
      else this.currentUnitId = id;
    }
    this._refreshBaseCharControl?.();
    const sel = this.rootContainer.querySelector('#st-unit-select'); if (sel) sel.value = this.currentUnitId;
    if (firstSlot && this.timelineEditor) {
      this.timelineEditor.showBase(firstSlot, 'unit');
    }
    const animMsg = importedClips.length ? ` · ${importedClips.length} anim(s)` : '';
    this._toast(
      `New ${useSkinned ? 'skinned ' : ''}base "${name}"${assignedTo ? ` set as the base of "${assignedTo}"` : ''}: ${report.originalTris.toLocaleString()} → ${report.lodTris.map((n) => n.toLocaleString()).join(' / ')} triangles, rig: ${report.rigMode}${animMsg}.` +
      (report.warnings?.length ? ` ⚠ ${report.warnings[report.warnings.length - 1]}` : ''),
      10000
    );
  },

  /** Make `wanted` the Base Character of the unit `unitId` (same path for the Base Character dropdown and for a fresh import). */
  _applyBaseCharacter(unitId, wanted) {
    this._beginEdit('rebase');
    this.ubStateManager.unitsVisualsData = this.unitStateManager.data;
    const res = this.ubStateManager.rebaseUnit(unitId, wanted);
    if (!res.ok) {
      this._toast(res.reason || 'Could not switch base character');
      this._refreshBaseCharControl();
      return false;
    }
    const uVis = this.ubStateManager.unitsVisualsData?.units?.[unitId];
    const newBaseVis = this.ubStateManager._baseVisual?.(wanted) || this.ubStateManager.unitsVisualsData?.units?.[wanted];
    if (uVis && newBaseVis) {
      if (newBaseVis.type === 'skinned_3d' && newBaseVis.skeleton && newBaseVis.skinnedMesh) {
        // reference the base's skeleton/mesh instead of copying them into every unit
        setSkinnedBase(this.ubStateManager.unitsVisualsData, unitId, wanted);
        if (newBaseVis.locomotionAnim) uVis.locomotionAnim = newBaseVis.locomotionAnim;
        for (const [slot, cfg] of Object.entries(uVis.equipment || {})) {
          if (cfg?.baseDress || /worn_(tunic|trousers|shoes)/.test(cfg?.prefab || '')) {
            delete uVis.equipment[slot];
          }
        }
      } else if (uVis.type === 'skinned_3d') {
        clearSkinnedBase(this.ubStateManager.unitsVisualsData, unitId);
      }
      this.ubStateManager.saveAll();
    }
    this.unitStateManager.data = this.ubStateManager.unitsVisualsData;
    this.modelFactory.visualsData = this.unitsData;
    this.unitStateManager.flush?.();
    this._spawnStudioUnit();
    this._renderGearPanel();
    this.timelineEditor?.refreshClipList();
    this._toast(`Updated base character to ${wanted}`);
    return true;
  },

  _importAnimationsOnly(animConv, scene, rotateYDeg, st) {
    const data = this.unitsData;
    const curId = this.currentUnitId;
    const unit = data.units?.[curId];
    if (!unit || unit.isBuildingEntity) throw new Error('Select a unit or hero first.');
    const mapped = (st.clipMaps || []).filter((c) => Boolean(c.slot));
    if (!mapped.length) throw new Error('Map at least one animation clip to a slot.');

    const res = this._buildMappedClips(animConv, scene, mapped, unit, {
      unitId: curId,
      faction: this.currentFaction,
      scope: st.animScope || 'unit',
      rotateYDeg,
      extraYawDeg: rotateYDeg      // the tick box is only a manual correction on top of the measured facing
    });
    if (!res.imported?.length) throw new Error('No animation tracks matched this unit’s bones.');

    this._beginEdit('import-anims');
    data.animations = data.animations || { keyframes: {}, procedural: {} };
    data.animations.keyframes = data.animations.keyframes || {};
    Object.assign(data.animations.keyframes, res.clips);
    if (this.entityCategory === 'heroes' && this.heroStateManager?.data?.animations?.keyframes) {
      Object.assign(this.heroStateManager.data.animations.keyframes, res.clips);
    }
    if (this.ubStateManager && this.entityCategory === 'units') {
      this.ubStateManager.unitsVisualsData = data;
      this.ubStateManager.saveAll();
    }
    this.sandboxArena?.setData(data);
    this.timelineEditor?.refreshClipList();
    const firstSlot = res.imported[0]?.slot;
    if (firstSlot && this.timelineEditor) {
      this.timelineEditor.showBase(firstSlot, st.animScope || 'unit');
    }
    this._syncClipSelection?.();
    this._toast(`Imported ${res.imported.length} animation${res.imported.length === 1 ? '' : 's'} onto ${curId}: ${res.imported.map((x) => `${x.slot} (${x.trackCount} bones)`).join(', ')}`, 7500);
  },

  _importGear(conv, scene, name, budget, rotateYDeg, st) {
    const data = this.unitsData;
    const slotDef = GEAR_SLOTS.find((s) => s.slot === st.slot) || GEAR_SLOTS[0];
    const size = Number(st.size) > 0 ? Number(st.size) : slotDef.size;
    const unit = data.units[this.currentUnitId];
    const race = unit?.race || this.currentFaction;
    this._beginEdit('import-gear');
    data.prefabs = data.prefabs || {};
    const sides = slotDef.paired ? (st.sides === 'both' ? ['R', 'L'] : [st.sides]) : [null];
    const made = [];
    for (const side of sides) {
      const joint = slotDef.paired ? slotDef.joints.find((j) => j.endsWith(`_${side}`)) : slotDef.joints[0];
      const off = slotDef.offset.slice();
      const mesh = conv.buildStaticMeshFromScene(scene, {
        rotateYDeg, budget, mirrorX: side === 'L', smoothNormals: true,
        fit: { mode: 'size', size, anchor: 'center', offset: off }
      });
      const id = this._uniqueId(`imp_${slug(name)}${side ? '_' + side : ''}`, data.prefabs);
      data.prefabs[id] = {
        id, name: side ? `${name} (${side})` : name, type: 'procedural_3d', gltfUrl: null, race, slot: slotDef.slot,
        defaultSocket: joint, gripOffset: [0, 0, 0], gripRotation: [0, 0, 0],
        parts: [{
          name: `${slug(name)}_mesh`, shape: 'mesh', pos: [0, 0, 0], vertices: mesh.vertices, faces: mesh.faces, colors: mesh.colors,
          ...(mesh.normals ? { smooth: true, normals: mesh.normals } : {}), color: '#ffffff', metalness: 0.15, roughness: 0.7
        }],
        importInfo: { source: st.file.name, originalTriangles: mesh.info.originalTriangles, triangles: mesh.info.triangles }
      };
      made.push({ id, joint, tris: mesh.info.triangles });
    }
    if (st.equip) {
      const eq = this._eq(true);
      for (const m of made) eq[m.joint] = { prefab: m.id, gripOffset: [0, 0, 0], gripRotation: [0, 0, 0] };
      this._restowAll();
    }
    this._spawnStudioUnit();
    this._toast(`Gear "${name}" → ${slotDef.label}: ${made.map((m) => m.tris.toLocaleString()).join(' + ')} triangles` + (st.equip ? ' · equipped (Gear tab → Fit to adjust)' : ''), 8000);
  },

  _weaponTypeChoices() {
    const wt = this.unitsData?.weaponTypes || dataRegistry.getWeaponTypesData?.() || {};
    return Object.entries(wt.types || {}).map(([id, t]) => ({ id, label: t?.label || id }));
  },

  /** Import a weapon: a hand prefab of the weapon type the character holds (or the one chosen in the panel). */
  _importWeapon(conv, scene, name, budget, rotateYDeg, st) {
    const data = this.unitsData;
    const size = Number(st.size) > 0 ? Number(st.size) : 0.9;
    const unit = data.units[this.currentUnitId];
    const race = unit?.race || this.currentFaction;
    const joint = st.target?.joint || 'weapon_socket_R';
    const weaponType = st.target?.weaponType || st.weaponType || '';
    this._beginEdit('import-weapon');
    data.prefabs = data.prefabs || {};
    const mesh = conv.buildStaticMeshFromScene(scene, {
      rotateYDeg, budget, smoothNormals: true,
      fit: { mode: 'size', size, anchor: 'center', offset: [0, 0, 0] }
    });
    const id = this._uniqueId(`imp_${slug(name)}`, data.prefabs);
    data.prefabs[id] = {
      id, name, type: 'procedural_3d', gltfUrl: null, race, slot: 'hand', defaultSocket: joint,
      ...(weaponType ? { weaponType } : {}),
      gripOffset: [0, 0, 0], gripRotation: [0, 0, 0],
      parts: [{
        name: `${slug(name)}_mesh`, shape: 'mesh', pos: [0, 0, 0], vertices: mesh.vertices, faces: mesh.faces, colors: mesh.colors,
        ...(mesh.normals ? { smooth: true, normals: mesh.normals } : {}), color: '#ffffff', metalness: 0.4, roughness: 0.5
      }],
      importInfo: { source: st.file.name, originalTriangles: mesh.info.originalTriangles, triangles: mesh.info.triangles }
    };
    if (st.equip) {
      this._eq(true)[joint] = { prefab: id, gripOffset: [0, 0, 0], gripRotation: [0, 0, 0] };
      this._restowAll();
    }
    this._spawnStudioUnit();
    this._toast(`Weapon "${name}"${weaponType ? ` (${weaponType})` : ''}: ${mesh.info.triangles.toLocaleString()} triangles` + (st.equip ? ' · equipped (Gear tab → Fit to adjust)' : ''), 8000);
  },

  _importBuildingSkin(conv, scene, name, budget, rotateYDeg, st) {
    const data = this.unitsData;
    const bid = st.buildingId;
    if (!bid) throw new Error('Choose which building gets the skin.');
    const bDef = this.ubStateManager?.buildingsData?.buildings?.[bid] || {};
    const padHost = /^slotpad:(.+)$/.exec(bid)?.[1] || '';   // a floor skin for the slots of a host building
    const radius = Number(bDef.footprintRadiusMeters) || (padHost ? 2.6 : 5);
    const mesh = conv.buildStaticMeshFromScene(scene, {
      rotateYDeg, budget, smoothNormals: false,
      fit: { mode: 'footprint', radius, anchor: 'base', scale: Number(st.scale) > 0 ? Number(st.scale) : 1 }
    });
    this._beginEdit('import-building-skin');
    const skinsRoot = dataRegistry.getBuildingSkins();
    const entry = skinsRoot[bid] || { active: 'default', items: {} };
    for (const [k, v] of Object.entries(entry.items)) if (v.isPlaceholderCube) delete entry.items[k];
    // built-in floor ids (and picture-only records) are reserved so an imported skin never shadows them
    const taken = { ...entry.items };
    if (padHost) for (const k of BUILTIN_SLOT_PAD_SKINS) taken[k.id] = true;
    const sid = this._uniqueId(slug(name), taken);
    entry.items[sid] = {
      name, fitRadius: radius, mesh: { vertices: mesh.vertices, faces: mesh.faces, colors: mesh.colors },
      importInfo: { source: st.file.name, originalTriangles: mesh.info.originalTriangles, triangles: mesh.info.triangles, size: mesh.info.size }
    };
    const slotT = st.slotTarget || (padHost ? { hostId: padHost, which: 'pad', aIdx: 0 } : null);   // imported from a slot-skin panel
    if (!slotT) { entry.active = sid; this._lastBuildingId = bid; }
    const saveRes = dataRegistry.saveBuildingSkin(bid, entry);
    if (!saveRes.ok) {
      this._toast(`Could not save skins (${saveRes.error})`, 6000);
      return;
    }
    if (slotT) {
      // stay on the host building and select the new skin for that slot, like picking it from the panel
      const hostSlots = this.ubStateManager?.buildingsData?.buildings?.[slotT.hostId]?.slots;
      if (hostSlots && !Array.isArray(hostSlots)) {
        if (slotT.which === 'pad') hostSlots.slotSkinId = sid;
        else if (hostSlots.allowed?.[slotT.aIdx]) hostSlots.allowed[slotT.aIdx].skinId = sid;
      }
      st.slotTarget = null;
      this.ubStateManager?.saveAll?.();
      this._renderGearPanel?.();
      this._renderGearGallery?.();
      this.inspectorPanel?.switchTab?.('gear');
      this._toast(`Skin "${name}" added to the slots of ${slotT.hostId} and selected.`, 8000);
      return;
    }
    this.ubStateManager?.saveAll?.();
    if (!this.isContextualMode && this.entityCategory !== 'buildings') {
      this._switchEntityCategory('buildings');
    }
    this._buildingsStudioView = buildBuildingsStudioViewData(
      this.ubStateManager?.buildingsData,
      this.ubStateManager?.buildingVisualsData,
      this.unitStateManager?.data
    );
    if (this._buildingsStateAdapter) this._buildingsStateAdapter._view = this._buildingsStudioView;
    if (this.entityCategory === 'buildings') {
      const bRace = bDef?.race && bDef.race !== 'shared' ? bDef.race : null;
      if (bRace && this._factions().includes(bRace)) {
        this.currentFaction = bRace;
        this._refreshFactionList();
      }
      this.currentUnitId = bid;
      this._refreshUnitList();
      const sel = this.rootContainer.querySelector('#st-unit-select');
      if (sel) sel.value = bid;
    } else if (data.units?.[bid]) {
      this.currentUnitId = bid;
      const sel = this.rootContainer.querySelector('#st-unit-select');
      if (sel) sel.value = bid;
    }
    this._spawnStudioUnit();
    this._renderGearPanel();
    this._toast(`Skin "${name}" for ${bid}: ${mesh.info.originalTriangles.toLocaleString()} → ${mesh.info.triangles.toLocaleString()} triangles. Pick skins in the Skins tab.`, 9000);
  },

  // ------------------------------------------------------------------------------------------------ delete

  _deleteImportedUnit(id) {
    const u = this.unitsData.units?.[id];
    if (!u || !u.importInfo) return;
    this._beginEdit('delete-unit');
    removeUnitAcrossLabs(this.ubStateManager?.unitStatsData, this.unitsData, this.ubStateManager?.buildingsData, id);
    if (this.ubStateManager?.unitStatsData?.units) {
      const fallbackBase = dataRegistry.DEFAULT_BASE_CHAR_ID || 'human_base_1';
      for (const stat of Object.values(this.ubStateManager.unitStatsData.units)) {
        if (stat?.baseCharId === id) stat.baseCharId = fallbackBase;
        if (stat?.baseModel === id) stat.baseModel = fallbackBase;
      }
    }
    if (this.ubStateManager) {
      this.ubStateManager.unitsVisualsData = this.unitsData;
      this.ubStateManager.saveAll();
    }
    if (this.currentUnitId === id) this.currentUnitId = this._unitsOfPeople(this.currentFaction)[0] || Object.keys(this.unitsData.units)[0];
    this.stateManager.scheduleSave();
    this._rebindData();
    this._refreshBaseCharControl?.();
    this._renderGearPanel?.();
    this._toast('Unit deleted');
  },

  _deleteImportedGear(id) {
    const p = this.unitsData.prefabs?.[id];
    if (!p || !p.importInfo) return;
    this._beginEdit('delete-gear');
    delete this.unitsData.prefabs[id];
    for (const u of Object.values(this.unitsData.units || {})) {
      const lists = [u.equipment, ...Object.values(u.loadouts || {}).map((l) => l.equipment)];
      for (const eq of lists) if (eq) for (const [j, e] of Object.entries(eq)) if (e?.prefab === id) delete eq[j];
    }
    this._restowAll();
    this.stateManager.scheduleSave();
    this._spawnStudioUnit();
    this._renderGearPanel?.();
    this._renderImportPanel();
    this._toast('Item deleted');
  },

  _deleteBuildingSkin(bid, sid) {
    const e = dataRegistry.getBuildingSkin(bid);
    const it = e?.items?.[sid];
    if (!it) return;
    this._beginEdit('delete-skin');
    const res = dataRegistry.deleteBuildingSkin(bid, sid);
    if (!res.ok) {
      this._toast(`Could not delete skin (${res.error})`, 6000);
      return;
    }
    this.ubStateManager?.saveAll?.();
    this.stateManager.scheduleSave();
    this._spawnStudioUnit();
    this._renderGearPanel?.();
    this._renderImportPanel();
    this._toast('Skin deleted');
  },

  // ------------------------------------------------------------------------------------------------ skins grid (buildings)
  /** Small front/side preview of a skin mesh, drawn on a 2D canvas (cached). */
  _skinThumb(skin) {
    this._thumbCache = this._thumbCache || new Map();
    const key = `${skin.name}|${skin.mesh.faces.length}|${skin.mesh.vertices.length}`;
    if (this._thumbCache.has(key)) return this._thumbCache.get(key);
    let url = '';
    try {
      const S = 96, cv = document.createElement('canvas'); cv.width = cv.height = S;
      const g = cv.getContext('2d');
      const { vertices: V, faces: F, colors: C } = skin.mesh;
      const a = 0.65, ca = Math.cos(a), sa = Math.sin(a);
      const P = V.map(([x, y, z]) => [x * ca - z * sa, y, x * sa + z * ca]);
      let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
      for (const p of P) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
      const k = (S - 12) / Math.max(maxX - minX, maxY - minY, 1e-6);
      const ox = (S - (maxX - minX) * k) / 2 - minX * k, oy = S - 6 + minY * k;
      const step = Math.max(1, Math.floor(F.length / 5000));
      const order = [];
      for (let i = 0; i < F.length; i += step) order.push(i);
      order.sort((i, j) => (P[F[i][0]][2] + P[F[i][1]][2] + P[F[i][2]][2]) - (P[F[j][0]][2] + P[F[j][1]][2] + P[F[j][2]][2]));
      for (const i of order) {
        const [a0, b0, c0] = F[i];
        const A = P[a0], B = P[b0], Cc = P[c0];
        const nz = (B[0] - A[0]) * (Cc[1] - A[1]) - (B[1] - A[1]) * (Cc[0] - A[0]);
        if (nz <= 0) continue;
        const col = C?.[a0] || [180, 180, 180], sh = 0.55 + 0.45 * Math.min(1, nz * k * k * 0.02 + 0.3);
        g.fillStyle = `rgb(${col[0] * sh | 0},${col[1] * sh | 0},${col[2] * sh | 0})`;
        g.beginPath(); g.moveTo(A[0] * k + ox, oy - A[1] * k); g.lineTo(B[0] * k + ox, oy - B[1] * k); g.lineTo(Cc[0] * k + ox, oy - Cc[1] * k); g.closePath(); g.fill();
      }
      url = cv.toDataURL('image/png');
    } catch (_) { /* no canvas: the square just shows the name */ }
    this._thumbCache.set(key, url);
    return url;
  },

  /** HTML of the skins grid for the building being edited (scrolls like the map editor palettes). */
  _skinsGridHtml() {
    const bid = this.unitsData.units?.[this.currentUnitId]?.buildingId || this.currentUnitId;
    const entry = dataRegistry.getBuildingSkin(bid);
    const realEntries = Object.entries(entry?.items || {}).filter(([, it]) => it && !it.pictureOnly && !it.isPlaceholderCube);
    const showDefault = hasBuiltinBuildingArchitecture(bid) || realEntries.length === 0;
    const active = !showDefault && (!entry?.active || entry.active === 'default')
      ? realEntries[0][0]
      : (entry?.active || 'default');
    const sq = (id, label, inner, on, del) => `<div class="relative group">
      <button type="button" data-skin-pick="${esc(id)}" title="${esc(label)}" style="aspect-ratio:1/1" class="relative w-full min-w-0 aspect-square rounded-lg overflow-hidden border-2 ${on ? 'border-emerald-400 ring-2 ring-emerald-400/40' : 'border-slate-700 hover:border-slate-400'} bg-slate-950 flex flex-col cursor-pointer">
        ${on ? `<span data-skin-check="true" class="pointer-events-none absolute top-1 left-1 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-slate-950 text-[11px] font-black shadow ring-2 ring-slate-950">✓</span>` : ''}
        <div class="relative flex-1 min-h-0 w-full overflow-hidden flex items-center justify-center">${inner}</div>
        <div class="truncate px-1 py-0.5 text-[10px] ${on ? 'bg-emerald-500 text-slate-950 font-bold' : 'bg-slate-800 text-slate-200'}">${esc(label)}</div>
      </button>${del ? `<button type="button" data-skin-del="${esc(id)}" title="Delete this skin" class="absolute top-0.5 right-0.5 z-20 flex h-5 w-5 items-center justify-center rounded bg-rose-700 hover:bg-rose-600 text-white text-[11px] font-bold shadow cursor-pointer">✕</button>` : ''}</div>`;
    const cells = [];
    if (showDefault) {
      const defIcon = hasBuiltinBuildingArchitecture(bid) ? '<span class="text-3xl">🏰</span>' : '<span class="text-3xl">⬜</span>';
      cells.push(sq('default', 'Default', defIcon, active === 'default', false));
    }
    for (const [sid, it] of Object.entries(entry?.items || {})) {
      if (it?.pictureOnly) continue;   // picture-only record of a built-in look, not a skin
      const t = it.thumbnailUrl || this._skinThumb(it);
      cells.push(sq(sid, it.name || sid, t ? `<img src="${t}" class="absolute inset-0 h-full w-full object-contain" alt="" />` : '<span class="text-2xl">🏠</span>', active === sid, true));
    }
    return `<div class="flex flex-col gap-1">
      <div class="flex items-center justify-between"><span class="text-[10.5px] text-sky-300 font-bold">Skins (${cells.length})</span><button type="button" id="skin-import" class="rounded bg-sky-600 hover:bg-sky-500 px-2 py-0.5 text-[10px] font-bold text-slate-950">+ Import skin</button></div>
      <div class="grid grid-cols-3 gap-1.5 max-h-52 overflow-y-auto pr-1" style="grid-template-columns:repeat(3,minmax(0,1fr))">${cells.join('')}</div>
    </div>`;
  },

  _bindSkinsGrid(host) {
    const bid = this.unitsData.units?.[this.currentUnitId]?.buildingId || this.currentUnitId;
    host.querySelectorAll('[data-skin-pick]').forEach((b) => {
      const id = b.dataset.skinPick;
      const apply = () => {
        const e = dataRegistry.getBuildingSkin(bid);
        if (id !== 'default' && !e?.items?.[id]) return;
        this._beginEdit('pick-skin');
        const r = dataRegistry.setActiveBuildingSkin(bid, id);
        if (r.ok) this._toast(id === 'default' ? 'Default look selected' : 'Skin selected - shown for all peoples');
        else this._toast(`Could not save skins (${r.error})`, 6000);
        this.stateManager.scheduleSave();
        this._spawnStudioUnit();
        this._renderGearPanel();
      };
      b.addEventListener('click', apply);
    });
    host.querySelectorAll('[data-skin-del]').forEach((b) => b.addEventListener('click', (ev) => { ev.stopPropagation(); this._deleteBuildingSkin(bid, b.dataset.skinDel); }));
    host.querySelector('#skin-import')?.addEventListener('click', () => {
      this._impState().kind = 'building'; this._imp.buildingId = bid; this._imp.slotTarget = null;
      this._renderImportPanel();
      this.inspectorPanel.switchTab('import');
    });
  }
};
