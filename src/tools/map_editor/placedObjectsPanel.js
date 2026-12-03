/**
 * Right-side "Placed objects" panel of the map editor (Objects and Resources tabs).
 *
 * Kept in its own file and mixed into MapEditorApp.prototype so the big editor file stays untouched in behaviour:
 *   - a tree of everything placed on the map (grouped by type), one row per object: click = select, ✕ = delete
 *   - the selected object can be moved (drag in the viewport in "Select" mode, or X/Z fields), rotated, scaled,
 *     labelled, recoloured (objects) and its model quality changed (custom .glb objects)
 * Selection = a set of { kind: 'prop' | 'tree' | 'mine', id } (id = prop.id / tree.uid / mine.uid); `selectedPlaced` is the last one picked.
The graphic gizmo, box select, copy / paste and groups live in placedGizmo.js.
 */
import * as THREE from 'three';
import { DECORATIVE_PROPS_CATALOG, RESOURCE_SKINS_CATALOG } from './mapStateManager.js';
import { escHtml as esc } from '../studio/buildingPartsOutliner.js';
import { hasColliders } from '../../data/colliders.js';
import { transformBarRow } from '../studio/inspectorPanel.js';
import { detailOptionsHtml, getGlbLibraryCategories, loadGlbLibrary, normalizeGlbCategory, upsertGlbLibraryEntry } from '../studio/buildingGlbLibrary.js';

const ROW_CAP = 150;
function tabKinds(tab) {
  if (tab === 'props') return ['prop'];
  if (tab === 'resources') return ['tree', 'mine'];
  return [];
}

export const placedObjectsMethods = {
  _placedIdOf(kind, o) { return kind === 'prop' ? o.id : o.uid; },

  _placedArray(kind) {
    const m = this.mapState;
    return kind === 'prop' ? m.decorativeProps : kind === 'tree' ? m.trees : m.mines;
  },

  _placedMeshMap(kind) {
    return kind === 'prop' ? this._propMeshById : kind === 'tree' ? this._treeMeshByUid : this._mineMeshByUid;
  },

  _getPlaced(sel = this.selectedPlaced) {
    if (!sel) return null;
    const data = this._placedArray(sel.kind).find((o) => this._placedIdOf(sel.kind, o) === sel.id);
    return data ? { kind: sel.kind, id: sel.id, data } : null;
  },

  _placedTypeName(kind, o) {
    if (kind === 'prop') {
      const a = (this.mapState.customPropAssets || []).find((x) => x.id === o.propType);
      return a?.name || DECORATIVE_PROPS_CATALOG.find((p) => p.id === o.propType)?.name || o.propType;
    }
    return this._placedFolderName(kind, o);
  },

  /** Default folder of a resource: kind + skin (e.g. "🌲 Royal Emerald Pine"). */
  _placedFolderName(kind, o) {
    const type = kind === 'tree' ? 'wood' : (o.type || 'coins');
    const skins = [...(RESOURCE_SKINS_CATALOG[type] || []), ...(this.mapState.customResourceSkins?.[type] || [])];
    const skin = skins.find((k) => k.id === o.skinId);
    const name = skin?.name || o.skinId || '';
    return kind === 'tree' ? `🌲 ${name || 'Trees'}` : `⛏ ${type}${name ? ` · ${name}` : ''}`;
  },

  /** Esc: drop the object in hand (place / scatter / erase mode -> select mode). Returns true if something was put down. */
  _putObjectDown() {
    const tab = this.activeMainTab;
    if (tab === 'props' && this.propPlacementMode !== 'select') this.propPlacementMode = 'select';
    else if (tab === 'resources' && this.resourcePlacementMode !== 'select') this.resourcePlacementMode = 'select';
    else return false;
    this._rebuildGhostPreviewMesh?.();
    this._renderSidebarInspector?.();
    return true;
  },

  /** Data -> the position / rotation / scale grid (degrees, per axis). Resources only use X, Z, yaw and one scale. */
  _placedTransform(p) {
    const d = p.data;
    const k = Array.isArray(d.scaleXYZ) ? d.scaleXYZ : [1, 1, 1];
    const sc = Number(d.scale) || 1;
    const deg = (r) => ((Number(r) || 0) * 180) / Math.PI;
    return { pos: [d.x, Number(d.yOffset) || 0, d.z], rotDeg: [deg(d.rotX), deg(d.rotY), deg(d.rotZ)], scale: [sc * (Number(k[0]) || 1), sc * (Number(k[1]) || 1), sc * (Number(k[2]) || 1)] };
  },

  /** `uniform` (resources): the single scale bar sets one plain number. */
  _applyTransformField(d, group, axis, value, uniform = false) {
    const v = Number(value) || 0;
    if (group === 'pos') { if (axis === 0) d.x = v; else if (axis === 1) d.yOffset = v; else d.z = v; }
    else if (group === 'rot') { d[['rotX', 'rotY', 'rotZ'][axis]] = (v * Math.PI) / 180; }
    else if (uniform) { d.scale = Math.max(0.05, v); delete d.scaleXYZ; }
    else {
      const cur = this._placedTransform({ data: d }).scale;
      cur[axis] = Math.max(0.05, v);
      if (cur[0] === cur[1] && cur[1] === cur[2]) { d.scale = cur[0]; delete d.scaleXYZ; }   // uniform stays a plain number
      else { const base = Number(d.scale) || 1; d.scaleXYZ = cur.map((c) => c / base); }
    }
    for (const key of ['yOffset', 'rotX', 'rotZ']) if (!d[key]) delete d[key];
  },

  /** Adds `delta` to the scale of every axis (x 0 / y 1 / z 0.5 + 1 -> 1 / 2 / 1.5). `base` = the three scales before the change. */
  _growAllAxes(d, base, delta) {
    const cur = base.map((b) => Math.max(0.05, Math.round((b + delta) * 1000) / 1000));
    if (cur[0] === cur[1] && cur[1] === cur[2]) { d.scale = cur[0]; delete d.scaleXYZ; }
    else { const b = Number(d.scale) || 1; d.scaleXYZ = cur.map((c) => Math.round((c / b) * 10000) / 10000); }
  },

  /** Moves an object type to another library category (shared with the animation lab). Works for objects not yet in the map too. */
  _setPropAssetCategory(assetId, category) {
    const cat = normalizeGlbCategory(category);
    const a = (this.mapState.customPropAssets || []).find((x) => x.id === assetId);
    if (a) a.category = cat;
    const lib = loadGlbLibrary().find((e) => e.id === assetId);
    if (lib) upsertGlbLibraryEntry({ ...lib, category: cat });
    this._renderSidebarInspector?.();
    this._renderRightPanel?.();
  },

  /** Quality of the selected objects only (each placed object keeps its own, the source object's default is untouched). */
  _setPlacedDetail(list, detail) {
    const value = ['high', 'medium', 'low'].includes(detail) ? detail : 'original';
    const targets = list.filter((p) => p.kind === 'prop' && this._glbAssetOf(p.data));
    if (!targets.length) return;
    this.pushUndoSnapshot();
    for (const p of targets) { p.data.detail = value; this._refreshPlacedMesh(p); }
    this._renderRightPanel();
  },

  _glbAssetOf(d) {
    return (this.mapState.customPropAssets || []).find((a) => a.id === d.propType && a.kind === 'glb_textured') || null;
  },

  /** Group names of the current tab (Objects and Resources keep separate folders). `all` also counts the other tab, for unique names. */
  _placedGroupNames(all = false) {
    const out = new Set();
    for (const kind of all ? ['prop', 'tree', 'mine'] : tabKinds(this.activeMainTab)) for (const o of this._placedArray(kind)) if (o.group) out.add(o.group);
    for (const [g, tab] of this._emptyGroups || []) if (all || tab === this.activeMainTab) out.add(g);   // made with the + button, still without members
    return out;
  },

  _pk(kind, id) { return `${kind}|${id}`; },

  _selectedList() {
    const out = [];
    for (const sel of (this._selSet || new Map()).values()) { const p = this._getPlaced(sel); if (p) out.push(p); }
    return out;
  },

  _isSelected(kind, id) { return Boolean(this._selSet?.has(this._pk(kind, id))); },

  /** toggle = Ctrl/Shift click (add / remove one); otherwise this object becomes the only selection. */
  _selectPlaced(kind, id, { focus = false, toggle = false } = {}) {
    if (!this._selSet) this._selSet = new Map();
    if (kind == null || id == null) this._selSet.clear();
    else {
      const k = this._pk(kind, id);
      if (toggle && this._selSet.has(k)) this._selSet.delete(k);
      else {
        if (!toggle) this._selSet.clear();
        this._selSet.set(k, { kind, id });
      }
    }
    this.selectedPlaced = [...this._selSet.values()].pop() || null;
    const p = this._getPlaced();
    if (p && focus && this.camTarget) {
      this.camTarget.x = p.data.x;
      this.camTarget.z = p.data.z;
      this._syncCameraFromSpherical?.();
    }
    this._renderRightPanel();
  },

  _selectMany(list) {
    this._selSet = new Map();
    for (const { kind, id } of list) this._selSet.set(this._pk(kind, id), { kind, id });
    this.selectedPlaced = [...this._selSet.values()].pop() || null;
    this._renderRightPanel();
  },

  /** What is under the mouse: a ray through the object meshes first, then the nearest object centre within a few pixels. undefined = no screen to measure on. */
  _pickPlacedOnScreen() {
    const rect = this._canvasRect?.();
    if (!rect || !rect.width || !this.camera || !this.raycaster || !Number.isFinite(this._lastMouseX)) return undefined;
    const kinds = tabKinds(this.activeMainTab);
    const owner = new Map();
    for (const kind of kinds) for (const [id, mesh] of this._placedMeshMap(kind)) owner.set(mesh, { kind, id });
    if (!owner.size) return null;
    this.mouseNdc.x = ((this._lastMouseX - rect.left) / rect.width) * 2 - 1;
    this.mouseNdc.y = -((this._lastMouseY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.mouseNdc, this.camera);
    const hits = this.raycaster.intersectObjects([...owner.keys()], true);
    for (const h of hits) {
      let n = h.object;
      while (n && !owner.has(n)) n = n.parent;
      if (n) return owner.get(n);
    }
    // thin / far objects: closest projected centre within 22 px
    let best = null;
    let bestD = 22;
    const v = new THREE.Vector3();
    for (const [mesh, ref] of owner) {
      v.copy(mesh.position).y += 1.5;
      v.project(this.camera);
      if (v.z > 1) continue;
      const d = Math.hypot((v.x * 0.5 + 0.5) * rect.width + rect.left - this._lastMouseX, (-v.y * 0.5 + 0.5) * rect.height + rect.top - this._lastMouseY);
      if (d < bestD) { best = ref; bestD = d; }
    }
    return best;
  },

  _pickPlacedAt(wx, wz) {
    const onScreen = this._pickPlacedOnScreen();
    if (onScreen !== undefined) return onScreen;
    let best = null;
    let bestD = Infinity;
    for (const kind of tabKinds(this.activeMainTab)) {
      for (const o of this._placedArray(kind)) {
        const d = Math.hypot(o.x - wx, o.z - wz);
        const reach = Math.max(8, 5 * (Number(o.scale) || 1));
        if (d <= reach && d < bestD) { best = { kind, id: this._placedIdOf(kind, o) }; bestD = d; }
      }
    }
    return best;
  },

  /** Viewport click / drag in "Select" mode: click = pick (Ctrl/Shift adds), drag an object = move the selection, drag on ground = box select. */
  _placedPointerAction(wx, wz, isInitialClick) {
    if (isInitialClick) {
      const hit = this._pickPlacedAt(wx, wz);
      const add = Boolean(this._lastModifiers?.shift || this._lastModifiers?.ctrl);
      this._draggingPlaced = false;
      this._marquee = null;
      if (hit) {
        if (add) this._selectPlaced(hit.kind, hit.id, { toggle: true });
        else if (!this._isSelected(hit.kind, hit.id)) this._selectPlaced(hit.kind, hit.id);
        if (this._isSelected(hit.kind, hit.id)) {
          this.pushUndoSnapshot();
          this._draggingPlaced = true;
          this._dragAnchor = { x: wx, z: wz };
          this._dragStarts = this._selectedList().map((p) => ({ p, x: p.data.x, z: p.data.z }));
        }
      } else {
        this._marquee = { x0: this._lastMouseX, y0: this._lastMouseY, add, moved: false };
      }
      return;
    }
    if (this._marquee) { this._drawMarquee(); return; }
    if (!this._draggingPlaced || !this._dragStarts) return;
    for (const s of this._dragStarts) {
      s.p.data.x = Math.round((s.x + wx - this._dragAnchor.x) * 10) / 10;
      s.p.data.z = Math.round((s.z + wz - this._dragAnchor.z) * 10) / 10;
      this._refreshPlacedMesh(s.p);
    }
    this._updateSelectionRing();
    this._syncPlacedGizmo();
    if (this._dragStarts.length === 1) this._syncPlacedFields(this._dragStarts[0].p);
  },

  _refreshPlacedMesh(p) {
    const map = this._placedMeshMap(p.kind);
    const old = map.get(p.id);
    const group = p.kind === 'prop' ? this.propsGroup : this.resourcesGroup;
    if (old && group) group.remove(old);
    map.delete(p.id);
    if (p.kind === 'prop') this._appendSinglePropMesh(p.data);
    else if (p.kind === 'tree') this._appendSingleTreeMesh(p.data);
    else this._appendSingleMineMesh(p.data);
    if (p.kind === 'prop' && this.showHitboxes) this._rebuildHitboxOverlay?.();
  },

  /** One object when `sel` is given (✕ in the list), otherwise everything selected. */
  _deletePlaced(sel = null) {
    const list = sel ? [this._getPlaced(sel)].filter(Boolean) : this._selectedList();
    if (!list.length) return;
    this.pushUndoSnapshot();
    for (const p of list) {
      const arr = this._placedArray(p.kind);
      const i = arr.indexOf(p.data);
      if (i >= 0) arr.splice(i, 1);
      const map = this._placedMeshMap(p.kind);
      const mesh = map.get(p.id);
      const group = p.kind === 'prop' ? this.propsGroup : this.resourcesGroup;
      if (mesh && group) group.remove(mesh);
      map.delete(p.id);
      this._selSet?.delete(this._pk(p.kind, p.id));
    }
    this.selectedPlaced = [...(this._selSet?.values() || [])].pop() || null;
    this._updateStatsHud();
    this._renderRightPanel();
  },

  /** Amber ring under every selected object. */
  _updateSelectionRing() {
    if (!this.scene) return;
    if (!this._selRings) { this._selRings = new THREE.Group(); this.scene.add(this._selRings); }
    const list = tabKinds(this.activeMainTab).length ? this._selectedList().slice(0, 80) : [];
    const rings = this._selRings.children;
    while (rings.length < list.length) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.88, 1, 48),
        new THREE.MeshBasicMaterial({ color: 0xfbbf24, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.95 })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.renderOrder = 999;
      this._selRings.add(ring);
    }
    rings.forEach((ring, i) => {
      const p = list[i];
      ring.visible = Boolean(p);
      if (!p) return;
      const mesh = this._placedMeshMap(p.kind).get(p.id);
      const r = Math.max(4, 3.2 * (Number(p.data.scale) || 1));
      ring.scale.set(r, r, r);
      ring.position.set(p.data.x, (mesh?.position.y ?? this._sampleEditorGroundY(p.data.x, p.data.z)) + 0.6, p.data.z);
    });
  },

  _scheduleRightPanel() {
    if (this._rightPanelQueued) return;
    this._rightPanelQueued = true;
    const later = globalThis.requestAnimationFrame || ((fn) => fn());   // no rAF outside the browser (tests)
    later(() => { this._rightPanelQueued = false; this._renderRightPanel(); });
  },

  _syncPlacedFields(p) {
    const el = this.rightPanelEl;
    if (!el) return;
    const t = this._placedTransform(p);
    const put = (group, vals) => vals.forEach((v, a) => {
      const dec = group === 'rot' ? 1 : 3;
      el.querySelectorAll(`[data-rig-tr="${group}"][data-axis="${a}"]`).forEach((i) => {
        if (document.activeElement === i) return;
        i.value = group === 'rot' ? Number(v).toFixed(dec) : Number(v).toFixed(dec);
      });
    });
    put('pos', t.pos); put('rot', t.rotDeg); put('scl', t.scale);
  },

  /** Position / rotation / scale as sliders + numbers (the lab inspector's rows). Resources only get X, Z, yaw and one size. */
  _placedBarsHtml(p) {
    const t = this._placedTransform(p);
    const isProp = p.kind === 'prop';
    const locked = (g, a) => !isProp && !((g === 'pos' && a !== 1) || (g === 'rot' && a === 1) || (g === 'scl' && a === 0));
    const rangeOf = (g, a, v) => (g === 'pos' ? (a === 1 ? { min: -10, max: 10, step: 0.1 } : { min: v - 50, max: v + 50, step: 0.1 }) : g === 'rot' ? { min: -180, max: 180, step: 1 } : { min: 0.1, max: 6, step: 0.05 });
    const block = (title, g, vals) => `<div class="mt-1"><div class="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">${title}</div>${[0, 1, 2].map((a) => {
      const v = vals[a];
      return transformBarRow(g, a, { id: `po-${g}${a}`, range: rangeOf(g, a, v), value: Number(v).toFixed(g === 'rot' ? 1 : 2), attrs: `data-rig-tr="${g}" data-axis="${a}"`, disabled: locked(g, a) });
    }).join('')}</div>`;
    const grow = isProp ? `<div class="mt-1 flex items-center gap-2 text-[11px] text-slate-300"><span class="w-24 shrink-0" title="Adds this number to the scale of X, Y and Z (each keeps its own value)">Add to all axes</span><input type="range" data-po-grow data-po-grow-bar min="-3" max="3" step="0.05" value="0" class="flex-1"><input type="number" data-po-grow data-po-grow-num step="0.05" value="0" class="w-16 rounded bg-slate-800 px-1 py-0.5 text-right"></div>` : '';
    return block('Position', 'pos', t.pos) + block('Rotation °', 'rot', t.rotDeg) + block('Scale', 'scl', t.scale) + grow;
  },

  _renderRightPanel() {
    const el = this.rightPanelEl;
    if (!el) return;
    const kinds = tabKinds(this.activeMainTab);
    el.classList.toggle('hidden', kinds.length === 0);
    // forget selected things that no longer exist or belong to the other tab
    if (this._selSet) for (const [k, s] of this._selSet) if (!kinds.includes(s.kind) || !this._getPlaced(s)) this._selSet.delete(k);
    this.selectedPlaced = [...(this._selSet?.values() || [])].pop() || null;
    this._updateSelectionRing();
    this._syncPlacedGizmo?.();
    this._rebuildHitboxOverlay?.();
    if (!kinds.length) return;
    const picked = this._selectedList();
    const sel = picked.length === 1 ? picked[0] : null;
    const tab = this._rightTab === 'tree' ? 'tree' : 'info';
    let total = 0;
    for (const k of kinds) total += this._placedArray(k).length;

    const inp = 'w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[11px] font-bold text-slate-100 outline-none focus:border-amber-400';
    const delBtn = '<button type="button" data-po-del title="Delete (Del)" class="rounded border border-rose-500/60 bg-rose-950/60 px-2 py-0.5 text-[11px] font-extrabold text-rose-200 hover:bg-rose-800/70 cursor-pointer">✕</button>';
    const groupInput = (v) => `<input type="text" data-po-grp-input value="${esc(v)}" list="po-groups" placeholder="📁 Group…" title="Group name" class="${inp}">
          <datalist id="po-groups">${[...this._placedGroupNames()].map((n) => `<option value="${esc(n)}">`).join('')}</datalist>`;
    const glbPicked = picked.filter((p) => p.kind === 'prop' && this._glbAssetOf(p.data));
    const qualityHtml = glbPicked.length
      ? `<label class="flex items-center justify-between gap-2 text-[10px] text-slate-400">Quality<select data-po-detail class="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-[11px] font-bold text-slate-100">${detailOptionsHtml(glbPicked[0].data.detail ?? this._glbAssetOf(glbPicked[0].data).detail, { custom: false })}</select></label>`
      : '';

    let infoHtml = '';
    if (picked.length > 1) {
      const gs = new Set(picked.map((p) => p.data.group || ''));
      infoHtml = `<div class="space-y-1.5 rounded-lg border border-amber-400/50 bg-slate-950/80 p-2">
          <div class="flex items-center justify-between"><span class="text-[11px] font-extrabold text-amber-200">☑ ${picked.length}</span>${delBtn}</div>
          ${groupInput(gs.size === 1 ? [...gs][0] : '')}${qualityHtml}</div>`;
    } else if (sel) {
      const d = sel.data;
      infoHtml = `
        <div class="space-y-1.5 rounded-lg border border-amber-400/50 bg-slate-950/80 p-2">
          <div class="flex items-center gap-1.5">
            <input type="text" data-po-label value="${esc(d.label || '')}" placeholder="${esc(this._placedTypeName(sel.kind, d))}" title="Label" class="${inp}">
            ${delBtn}
          </div>
          ${this._placedBarsHtml(sel)}
          ${groupInput(d.group || '')}
          ${sel.kind === 'prop' ? `<div class="flex items-center justify-between text-[10px] text-slate-400">🎨<input type="color" data-po-color value="${esc(d.colorHex || '#cbd5e1')}" class="h-6 w-12 rounded border border-slate-700 bg-slate-900 cursor-pointer"></div>` : ''}
          ${qualityHtml}
          ${sel.kind === 'prop' ? `<button type="button" data-po-hitbox="${esc(d.propType)}" class="w-full rounded border ${hasColliders(this._propColliders(d.propType)) ? 'border-sky-500/60 text-sky-200' : 'border-slate-600 text-slate-300'} bg-slate-900 py-1 text-[11px] font-bold hover:bg-slate-700 cursor-pointer">▣ Hitbox ${hasColliders(this._propColliders(d.propType)) ? `(${this._propColliders(d.propType).length})` : ''}</button>` : ''}
        </div>`;
    }

    else if (this.activeMainTab === 'props' && this.propPlacementMode === 'place' && this.activePropType) infoHtml = this._handCardHtml(this.activePropType, inp);

    // tree: your own groups (folders, also empty ones) first, then every other object in a flat list
    const byGroup = new Map();
    for (const name of this._placedGroupNames()) byGroup.set(name, []);
    const loose = [];
    const auto = new Map();       // resources: default folders by kind + skin until the player moves them into a group of their own
    for (const kind of kinds) for (const o of this._placedArray(kind)) {
      if (o.group) { if (!byGroup.has(o.group)) byGroup.set(o.group, []); byGroup.get(o.group).push({ kind, o }); }
      else if (kind === 'prop') loose.push({ kind, o });
      else { const n = this._placedFolderName(kind, o); if (!auto.has(n)) auto.set(n, []); auto.get(n).push({ kind, o }); }
    }
    if (!this._collapsedPlaced) this._collapsedPlaced = new Set();
    const rowHtml = ({ kind, o }) => {
      const id = this._placedIdOf(kind, o);
      const on = this._isSelected(kind, id);
      return `<div class="flex items-center gap-1 rounded px-1.5 py-0.5 ${on ? 'bg-amber-500/25 text-amber-100' : 'text-slate-300 hover:bg-slate-800'} cursor-pointer" draggable="true" data-po-row="${esc(kind)}|${esc(id)}">
          <span class="min-w-0 flex-1 truncate text-[11px]" data-po-rename="row:${esc(kind)}|${esc(id)}">${esc(o.label || this._placedTypeName(kind, o))}</span>
          <button type="button" data-po-row-del="${esc(kind)}|${esc(id)}" class="px-1 text-[10px] font-bold text-slate-500 hover:text-rose-400 cursor-pointer" title="Delete">✕</button></div>`;
    };
    const cap = (items) => items.slice(0, ROW_CAP).map(rowHtml).join('') + (items.length > ROW_CAP ? `<div class="px-2 text-[10px] text-slate-500">+${items.length - ROW_CAP} more</div>` : '');
    const groupsHtml = [...byGroup.entries()].map(([name, items]) => {
      const open = !this._collapsedPlaced.has(name);
      return `<div>
        <div data-po-head="${esc(name)}" data-po-drop="${esc(name)}" class="flex w-full items-center gap-1 rounded px-1 py-0.5 text-[11px] font-extrabold text-amber-200 hover:bg-slate-800 cursor-pointer"><span data-po-fold="${esc(name)}" class="w-4 text-slate-500">${open ? '▾' : '▸'}</span><span class="min-w-0 flex-1 truncate" data-po-rename="group:${esc(name)}">📁 ${esc(name)}</span><span class="font-normal text-slate-500">${items.length}</span></div>
        <div class="ml-3">${open ? cap(items) : ''}</div></div>`;
    }).join('');
    const autoHtml = [...auto.entries()].map(([name, items]) => {
      const key = `auto:${name}`;
      const open = !this._collapsedPlaced.has(key);
      return `<div>
        <div data-po-auto="${esc(name)}" data-po-drop="" class="flex w-full items-center gap-1 rounded px-1 py-0.5 text-[11px] font-extrabold text-slate-200 hover:bg-slate-800 cursor-pointer"><span data-po-fold="${esc(key)}" class="w-4 text-slate-500">${open ? '▾' : '▸'}</span><span class="min-w-0 flex-1 truncate">${esc(name)}</span><span class="font-normal text-slate-500">${items.length}</span></div>
        <div class="ml-3">${open ? cap(items) : ''}</div></div>`;
    }).join('');
    const actions = [['newgroup', '📁+', 'New group'], ['group', '📁', 'Group the selection (Ctrl+G)'], ['ungroup', '🗂', 'Ungroup (Ctrl+Shift+G)'], ['copy', '⧉', 'Copy (Ctrl+C)'], ['paste', '📋', 'Paste at the cursor (Ctrl+V)'], ['dup', '➕', 'Duplicate (Ctrl+D)'], ['all', '☑', 'Select all (Ctrl+A)']]
      .map(([act, icon, tip]) => `<button type="button" data-po-act="${act}" title="${tip}" class="flex h-7 flex-1 items-center justify-center rounded border border-slate-700 bg-slate-900 text-xs hover:bg-slate-700 cursor-pointer">${icon}</button>`).join('');
    const treeHtml = `<div class="flex gap-1">${actions}</div>
      <div data-po-drop="" data-po-tree class="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">${groupsHtml}${autoHtml}${cap(loose)}</div>`;

    const tabBtn = (id, label) => `<button type="button" data-po-tab="${id}" class="flex-1 border-b-2 py-1 text-[11px] font-extrabold cursor-pointer ${tab === id ? 'border-amber-400 text-amber-300' : 'border-transparent text-slate-500 hover:text-slate-300'}">${label}</button>`;
    el.innerHTML = `
      <div class="flex items-center border-b border-slate-800">${tabBtn('info', '🛈 Info')}${tabBtn('tree', `🌳 Tree <span class="font-normal text-slate-500">${total}</span>`)}${this.activeMainTab === 'props' ? `<button type="button" data-po-showhb title="Show / hide hitboxes on the map (H)" class="mx-1 rounded border px-1.5 py-0.5 text-[11px] font-bold cursor-pointer ${this.showHitboxes ? 'border-sky-400 bg-sky-500 text-slate-950' : 'border-slate-600 text-slate-400 hover:bg-slate-800'}">▣</button>` : ''}</div>
      ${tab === 'info' ? `<div class="min-h-0 flex-1 overflow-y-auto pr-1">${infoHtml}</div>` : treeHtml}`;
    this._bindRightPanel(el);
  },

  /** Info card of the object type held in the hand (picked in the palette, not placed yet): hitbox, category, delete everywhere. */
  _handCardHtml(propId, inp) {
    const lib = loadGlbLibrary();
    const asset = (this.mapState.customPropAssets || []).find((a) => a.id === propId);
    const entry = lib.find((e) => e.id === propId);
    const own = Boolean(asset || entry);                      // built-in catalog objects can't be recategorised or deleted
    const cat = normalizeGlbCategory(asset?.category || entry?.category);
    const cats = [...new Set([...getGlbLibraryCategories(lib), ...(this._customEmptyCategories || []), cat])];
    const n = this._propColliders(propId).length;
    return `<div class="space-y-1.5 rounded-lg border border-amber-400/50 bg-slate-950/80 p-2">
        <div class="flex items-center gap-1.5"><span class="min-w-0 flex-1 truncate text-[12px] font-extrabold text-amber-200">${esc(this._propDisplayName(propId))}</span>
          ${own ? `<button type="button" data-po-hand-del="${esc(propId)}" title="Delete from this map, the shared library and every placed copy" class="rounded border border-rose-500/60 bg-rose-950/60 px-2 py-0.5 text-[11px] font-extrabold text-rose-200 hover:bg-rose-800/70 cursor-pointer">✕</button>` : ''}</div>
        ${own ? `<select data-po-hand-cat title="Category" class="${inp}">${cats.map((c) => `<option ${c === cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>` : ''}
        <button type="button" data-po-hitbox="${esc(propId)}" class="w-full rounded border ${n ? 'border-sky-500/60 text-sky-200' : 'border-slate-600 text-slate-300'} bg-slate-900 py-1 text-[11px] font-bold hover:bg-slate-700 cursor-pointer">▣ Hitbox ${n ? `(${n})` : ''}</button>
      </div>`;
  },

  /** Swaps a name for a text field; Enter / click away keeps it, Esc cancels. */
  _inlineRename(node, current, commit) {
    const input = document.createElement('input');
    input.value = current;
    input.className = 'min-w-0 flex-1 rounded border border-amber-400 bg-slate-900 px-1 text-[11px] text-slate-100 outline-none';
    node.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (ok) => { if (done) return; done = true; if (ok) commit(input.value.trim()); this._renderRightPanel(); };
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
    input.addEventListener('blur', () => finish(true));
  },

  /** key = "row:kind|id" or "group:name" (used by double click, Rename in the menu). */
  _startRename(key, retry = true) {
    const node = [...(this.rightPanelEl?.querySelectorAll('[data-po-rename]') || [])].find((n) => n.getAttribute('data-po-rename') === key);
    if (!node) { if (retry) { this._rightTab = 'tree'; this._pendingRename = key; this._renderRightPanel(); } return; }
    const [type, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (type === 'group') { this._inlineRename(node, rest, (v) => this._renameGroup(rest, v)); return; }
    const i = rest.indexOf('|');
    const p = this._getPlaced({ kind: rest.slice(0, i), id: rest.slice(i + 1) });
    if (p) this._inlineRename(node, p.data.label || '', (v) => this._setLabel(p, v));
  },

  _setLabel(p, v) {
    this.pushUndoSnapshot();
    if (v) p.data.label = v; else delete p.data.label;
  },

  _bindRightPanel(el) {
    const parse = (v) => { const i = String(v).indexOf('|'); return [v.slice(0, i), v.slice(i + 1)]; };
    const tap = (key) => { const now = Date.now(); const dbl = this._lastTap?.key === key && now - this._lastTap.t < 450; this._lastTap = dbl ? null : { key, t: now }; return dbl; };
    el.querySelectorAll('[data-po-tab]').forEach((b) => b.addEventListener('click', () => { this._rightTab = b.getAttribute('data-po-tab'); this._renderRightPanel(); }));
    el.querySelectorAll('[data-po-act]').forEach((b) => b.addEventListener('click', () => this._placedAction(b.getAttribute('data-po-act'))));
    el.querySelectorAll('[data-po-row]').forEach((r) => {
      const rowKey = r.getAttribute('data-po-row');
      r.addEventListener('click', (e) => {
        const [k, id] = parse(rowKey);
        if (tap(`row:${rowKey}`) && !(e.ctrlKey || e.shiftKey)) this._pendingRename = `row:${rowKey}`;
        this._selectPlaced(k, id, { focus: !(e.ctrlKey || e.shiftKey), toggle: e.ctrlKey || e.shiftKey || e.metaKey });
      });
      r.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        const [k, id] = parse(rowKey);
        if (!this._isSelected(k, id)) this._selectPlaced(k, id);
        this._openPlacedMenu(e.clientX, e.clientY, { type: 'row', key: `row:${rowKey}` });
      });
      r.addEventListener('dragstart', (e) => {
        const [k, id] = parse(rowKey);
        if (!this._isSelected(k, id)) this._selectPlaced(k, id);
        e.dataTransfer.setData('text/plain', 'po');
        e.dataTransfer.effectAllowed = 'move';
      });
    });
    el.querySelectorAll('[data-po-row-del]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const [k, id] = parse(b.getAttribute('data-po-row-del'));
      this._deletePlaced({ kind: k, id });
    }));
    // group folders: arrow folds, click selects the members, double click renames, right click = menu, drop = move the selection in
    el.querySelectorAll('[data-po-head]').forEach((h) => {
      const name = h.getAttribute('data-po-head');
      h.addEventListener('click', (e) => {
        if (e.target.closest('[data-po-fold]')) {
          if (this._collapsedPlaced.has(name)) this._collapsedPlaced.delete(name); else this._collapsedPlaced.add(name);
          this._renderRightPanel();
          return;
        }
        if (tap(`group:${name}`)) this._pendingRename = `group:${name}`;
        this._selectMany(this._groupMembers(name));
      });
      h.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this._selectMany(this._groupMembers(name));
        this._openPlacedMenu(e.clientX, e.clientY, { type: 'group', name });
      });
    });
    el.querySelectorAll('[data-po-auto]').forEach((h) => {
      const name = h.getAttribute('data-po-auto');
      h.addEventListener('click', (e) => {
        const fold = e.target.closest('[data-po-fold]');
        if (fold) {
          const k = fold.getAttribute('data-po-fold');
          if (this._collapsedPlaced.has(k)) this._collapsedPlaced.delete(k); else this._collapsedPlaced.add(k);
          this._renderRightPanel();
          return;
        }
        const all = [];
        for (const kind of tabKinds(this.activeMainTab)) for (const o of this._placedArray(kind)) if (!o.group && this._placedFolderName(kind, o) === name) all.push({ kind, id: this._placedIdOf(kind, o) });
        this._selectMany(all);
      });
      h.addEventListener('contextmenu', (e) => { e.preventDefault(); h.click(); this._openPlacedMenu(e.clientX, e.clientY, { type: 'blank' }); });
    });
    el.querySelector('[data-po-tree]')?.addEventListener('contextmenu', (e) => {
      if (e.target.closest('[data-po-row],[data-po-head]')) return;
      e.preventDefault();
      this._openPlacedMenu(e.clientX, e.clientY, { type: 'blank' });
    });
    el.querySelectorAll('[data-po-drop]').forEach((t) => {
      t.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); t.classList.add('ring-1', 'ring-sky-400'); });
      t.addEventListener('dragleave', () => t.classList.remove('ring-1', 'ring-sky-400'));
      t.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._setGroupOf(this._selectedList(), t.getAttribute('data-po-drop'));   // empty name = back to the loose list
      });
    });
    on_(el, '[data-po-grp-input]', 'change', (e) => this._setGroupOf(this._selectedList(), e.target.value.trim()));
    on_(el, '[data-po-del]', 'click', () => this._deletePlaced());
    on_(el, '[data-po-showhb]', 'click', () => this._setShowHitboxes(!this.showHitboxes));
    on_(el, '[data-po-hitbox]', 'click', (e) => this._openHitboxLab(e.currentTarget.getAttribute('data-po-hitbox')));
    on_(el, '[data-po-hand-cat]', 'change', (e) => this._setPropAssetCategory(this.activePropType, e.target.value));
    on_(el, '[data-po-hand-del]', 'click', (e) => this.deleteObjectEverywhere(e.currentTarget.getAttribute('data-po-hand-del')));
    on_(el, '[data-po-detail]', 'change', (e) => this._setPlacedDetail(this._selectedList(), e.target.value));
    if (this._pendingRename) { const k = this._pendingRename; this._pendingRename = null; this._startRename(k, false); return; }
    const p = this._getPlaced();
    if (!p || this._selectedList().length !== 1) return;
    let snapped = false;
    const edit = (fn, { redraw = true } = {}) => {
      if (!snapped) { this.pushUndoSnapshot(); snapped = true; }
      fn(p.data);
      if (redraw) this._refreshPlacedMesh(p);
      this._updateSelectionRing();
      this._syncPlacedGizmo();
    };
    on_(el, '[data-po-label]', 'change', (e) => { edit((d) => { const v = e.target.value.trim(); if (v) d.label = v; else delete d.label; }, { redraw: false }); this._renderRightPanel(); });
    el.querySelectorAll('[data-rig-tr]').forEach((i) => {
      const apply = () => edit((d) => this._applyTransformField(d, i.getAttribute('data-rig-tr'), Number(i.getAttribute('data-axis')), i.value, p.kind !== 'prop'));
      if (i.hasAttribute('data-rig-bar')) {
        i.addEventListener('input', () => { apply(); this._syncPlacedFields(p); });   // live while dragging the bar
        i.addEventListener('change', () => { snapped = false; this._renderRightPanel(); });
      } else {
        i.addEventListener('change', () => { apply(); snapped = false; this._renderRightPanel(); });
      }
    });
    let growBase = null;
    el.querySelectorAll('[data-po-grow]').forEach((i) => {
      const isBar = i.hasAttribute('data-po-grow-bar');
      i.addEventListener('input', () => {
        if (!growBase) growBase = this._placedTransform(p).scale.slice();
        const v = Number(i.value) || 0;
        const other = el.querySelector(isBar ? '[data-po-grow-num]' : '[data-po-grow-bar]');
        if (other) other.value = v;
        edit((d) => this._growAllAxes(d, growBase, v));
        this._syncPlacedFields(p);
      });
      i.addEventListener('change', () => { growBase = null; snapped = false; this._renderRightPanel(); });
    });
    on_(el, '[data-po-color]', 'input', (e) => edit((d) => { d.colorHex = e.target.value; }));
    on_(el, '[data-po-color]', 'change', () => { snapped = false; });
  }
};

function on_(el, sel, ev, fn) { el.querySelector(sel)?.addEventListener(ev, fn); }
