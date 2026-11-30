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
import { DECORATIVE_PROPS_CATALOG } from './mapStateManager.js';
import { escHtml as esc, renderTransformGridHtml } from '../studio/buildingPartsOutliner.js';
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
    return kind === 'tree' ? `🌲 ${o.skinId || 'tree'}` : `⛏ ${o.type || 'mine'} · ${o.skinId || ''}`;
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

  _applyTransformField(d, group, axis, value) {
    const v = Number(value) || 0;
    if (group === 'pos') { if (axis === 0) d.x = v; else if (axis === 1) d.yOffset = v; else d.z = v; }
    else if (group === 'rot') { d[['rotX', 'rotY', 'rotZ'][axis]] = (v * Math.PI) / 180; }
    else {
      const cur = this._placedTransform({ data: d }).scale;
      cur[axis] = Math.max(0.05, v);
      if (cur[0] === cur[1] && cur[1] === cur[2]) { d.scale = cur[0]; delete d.scaleXYZ; }   // uniform stays a plain number
      else { const base = Number(d.scale) || 1; d.scaleXYZ = cur.map((c) => c / base); }
    }
    for (const key of ['yOffset', 'rotX', 'rotZ']) if (!d[key]) delete d[key];
  },

  /** Moves an object type to another library category (shared with the animation lab). */
  _setPropAssetCategory(assetId, category) {
    const a = (this.mapState.customPropAssets || []).find((x) => x.id === assetId);
    if (!a) return;
    a.category = normalizeGlbCategory(category);
    const lib = loadGlbLibrary().find((e) => e.id === assetId);
    if (lib) upsertGlbLibraryEntry({ ...lib, category: a.category });
    this._renderSidebarInspector?.();
  },

  _placedGroupNames() {
    const out = new Set();
    for (const kind of ['prop', 'tree', 'mine']) for (const o of this._placedArray(kind)) if (o.group) out.add(o.group);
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

  _pickPlacedAt(wx, wz) {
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
      const i = el.querySelector(`[data-rig-tr="${group}"][data-axis="${a}"]`);
      if (i && document.activeElement !== i) i.value = Number(v).toFixed(group === 'rot' ? 1 : 3);
    });
    put('pos', t.pos); put('rot', t.rotDeg); put('scl', t.scale);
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
    if (!kinds.length) return;
    const picked = this._selectedList();
    const sel = picked.length === 1 ? picked[0] : null;

    const inp = 'w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[11px] font-bold text-slate-100 outline-none focus:border-amber-400';
    const delBtn = '<button type="button" data-po-del title="Delete (Del)" class="rounded border border-rose-500/60 bg-rose-950/60 px-2 py-0.5 text-[11px] font-extrabold text-rose-200 hover:bg-rose-800/70 cursor-pointer">✕</button>';
    const groupInput = (v) => `<input type="text" data-po-grp-input value="${esc(v)}" list="po-groups" placeholder="Group…" title="Group name" class="${inp}">
          <datalist id="po-groups">${[...this._placedGroupNames()].map((n) => `<option value="${esc(n)}">`).join('')}</datalist>`;
    let selHtml = '<div class="rounded-lg border border-dashed border-slate-700 p-2 text-center text-[11px] text-slate-500">☝ Click an object · drag on the ground = box select</div>';
    if (picked.length > 1) {
      const gs = new Set(picked.map((p) => p.data.group || ''));
      selHtml = `<div class="space-y-1.5 rounded-lg border border-amber-400/50 bg-slate-950/80 p-2">
          <div class="flex items-center justify-between"><span class="text-[11px] font-extrabold text-amber-200">☑ ${picked.length} selected</span>${delBtn}</div>
          ${groupInput(gs.size === 1 ? [...gs][0] : '')}</div>`;
    } else if (sel) {
      const d = sel.data;
      const asset = sel.kind === 'prop' ? (this.mapState.customPropAssets || []).find((a) => a.id === d.propType && a.kind === 'glb_textured') : null;
      selHtml = `
        <div class="space-y-1.5 rounded-lg border border-amber-400/50 bg-slate-950/80 p-2">
          <div class="flex items-center gap-1.5">
            <input type="text" data-po-label value="${esc(d.label || '')}" placeholder="${esc(this._placedTypeName(sel.kind, d))}" title="Label" class="${inp}">
            ${delBtn}
          </div>
          ${renderTransformGridHtml(this._placedTransform(sel), { title: 'Move · rotate · scale', locked: sel.kind === 'prop' ? null : (g, a) => !((g === 'pos' && a !== 1) || (g === 'rot' && a === 1) || (g === 'scl' && a === 0)) })}
          ${groupInput(d.group || '')}
          ${sel.kind === 'prop' ? `<div class="flex items-center justify-between text-[10px] text-slate-400">🎨<input type="color" data-po-color value="${esc(d.colorHex || '#cbd5e1')}" class="h-6 w-12 rounded border border-slate-700 bg-slate-900 cursor-pointer"></div>` : ''}
          ${asset ? `<label class="flex items-center justify-between gap-2 text-[10px] text-slate-400">Category<select data-po-cat class="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-[11px] font-bold text-slate-100">${getGlbLibraryCategories(loadGlbLibrary()).map((c) => `<option ${normalizeGlbCategory(asset.category) === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
          <label class="flex items-center justify-between gap-2 text-[10px] text-slate-400">Quality<select data-po-detail class="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-[11px] font-bold text-slate-100">${detailOptionsHtml(asset.detail, { custom: false })}</select></label>` : ''}
        </div>`;
    }

    const actions = [['group', '📁', 'Group the selection (Ctrl+G)'], ['ungroup', '🗂', 'Ungroup (Ctrl+Shift+G)'], ['copy', '⧉', 'Copy (Ctrl+C)'], ['paste', '📋', 'Paste at the cursor (Ctrl+V)'], ['dup', '➕', 'Duplicate (Ctrl+D)'], ['all', '☑', 'Select all (Ctrl+A)']]
      .map(([act, icon, tip]) => `<button type="button" data-po-act="${act}" title="${tip}" class="flex h-7 flex-1 items-center justify-center rounded border border-slate-700 bg-slate-900 text-sm hover:bg-slate-700 cursor-pointer">${icon}</button>`).join('');

    // tree: your groups first, then objects by type
    const groups = new Map();
    for (const kind of kinds) {
      for (const o of this._placedArray(kind)) {
        const key = o.group ? `group|${o.group}` : `${kind}|${this._placedTypeName(kind, o)}`;
        if (!groups.has(key)) groups.set(key, { kind, name: o.group ? o.group : this._placedTypeName(kind, o), user: Boolean(o.group), items: [] });
        groups.get(key).items.push({ kind, o });
      }
    }
    if (!this._collapsedPlaced) this._collapsedPlaced = new Set();
    const ordered = [...groups.entries()].sort((a, b) => Number(b[1].user) - Number(a[1].user));
    const total = ordered.reduce((n, [, g]) => n + g.items.length, 0);
    const treeHtml = ordered.map(([key, g]) => {
      const open = !this._collapsedPlaced.has(key);
      const rows = open ? g.items.slice(0, ROW_CAP).map(({ kind, o }, i) => {
        const id = this._placedIdOf(kind, o);
        const on = this._isSelected(kind, id);
        return `<div class="flex items-center gap-1 rounded px-1.5 py-0.5 ${on ? 'bg-amber-500/25 text-amber-100' : 'text-slate-300 hover:bg-slate-800'} cursor-pointer" draggable="true" data-po-row="${esc(kind)}|${esc(id)}">
          <span class="min-w-0 flex-1 truncate text-[11px]">${esc(o.label || `#${i + 1}`)}</span>
          <button type="button" data-po-row-del="${esc(kind)}|${esc(id)}" class="px-1 text-[10px] font-bold text-slate-500 hover:text-rose-400 cursor-pointer" title="Delete">✕</button></div>`;
      }).join('') + (g.items.length > ROW_CAP ? `<div class="px-2 text-[10px] text-slate-500">+${g.items.length - ROW_CAP} more</div>` : '') : '';
      return `<div>
        <div data-po-head="${esc(key)}" ${g.user ? `data-po-drop="${esc(g.name)}"` : 'data-po-drop=""'} class="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-[11px] font-extrabold ${g.user ? 'text-amber-200' : 'text-slate-200'} hover:bg-slate-800 cursor-pointer"><span data-po-fold="${esc(key)}" class="w-4 text-slate-500">${open ? '▾' : '▸'}</span><span class="min-w-0 flex-1 truncate" data-po-name="${esc(g.user ? g.name : '')}">${g.user ? '📁 ' : ''}${esc(g.name)}</span><span class="font-normal text-slate-500">${g.items.length}</span></div>
        <div class="ml-3">${rows}</div></div>`;
    }).join('') || '<div class="p-2 text-[11px] text-slate-500">Nothing placed yet.</div>';

    el.innerHTML = `
      <div class="flex items-center justify-between"><h3 class="text-xs font-extrabold uppercase tracking-wider text-amber-300">${this.activeMainTab === 'props' ? '🗿 Placed objects' : '🌲 Placed resources'}</h3><span class="text-[11px] text-slate-500">${total}</span></div>
      <div class="flex gap-1">${actions}</div>
      ${selHtml}
      <div class="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">${treeHtml}<div data-po-drop="__new__" class="mt-1 rounded border border-dashed border-slate-700 p-1.5 text-center text-[10px] text-slate-500">📁 drop here = new group</div></div>`;
    this._bindRightPanel(el);
  },

  _bindRightPanel(el) {
    const parse = (v) => { const i = String(v).indexOf('|'); return [v.slice(0, i), v.slice(i + 1)]; };
    el.querySelectorAll('[data-po-act]').forEach((b) => b.addEventListener('click', () => this._placedAction(b.getAttribute('data-po-act'))));
    el.querySelectorAll('[data-po-row]').forEach((r) => {
      r.addEventListener('click', (e) => {
        const [k, id] = parse(r.getAttribute('data-po-row'));
        this._selectPlaced(k, id, { focus: !(e.ctrlKey || e.shiftKey), toggle: e.ctrlKey || e.shiftKey || e.metaKey });
      });
      r.addEventListener('dragstart', (e) => {
        const [k, id] = parse(r.getAttribute('data-po-row'));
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
    // headers: arrow folds, click selects everything inside, double click renames your own group, drop = move the selection here
    el.querySelectorAll('[data-po-head]').forEach((h) => {
      const key = h.getAttribute('data-po-head');
      h.addEventListener('click', (e) => {
        if (e.target.closest('[data-po-fold]')) {
          if (this._collapsedPlaced.has(key)) this._collapsedPlaced.delete(key); else this._collapsedPlaced.add(key);
          this._renderRightPanel();
          return;
        }
        const [kind, name] = parse(key);
        const all = [];
        for (const k of tabKinds(this.activeMainTab)) for (const o of this._placedArray(k)) {
          if (kind === 'group' ? o.group === name : (k === kind && !o.group && this._placedTypeName(k, o) === name)) all.push({ kind: k, id: this._placedIdOf(k, o) });
        }
        this._selectMany(all);
      });
      const label = h.querySelector('[data-po-name]');
      if (label?.getAttribute('data-po-name')) h.addEventListener('dblclick', () => {
        const from = label.getAttribute('data-po-name');
        const input = document.createElement('input');
        input.value = from;
        input.className = 'min-w-0 flex-1 rounded border border-amber-400 bg-slate-900 px-1 text-[11px] text-slate-100 outline-none';
        label.replaceWith(input);
        input.focus();
        input.select();
        input.addEventListener('click', (e) => e.stopPropagation());
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); if (e.key === 'Escape') { input.value = from; input.blur(); } });
        input.addEventListener('blur', () => { this._renameGroup(from, input.value); this._renderRightPanel(); });
      });
    });
    el.querySelectorAll('[data-po-drop]').forEach((t) => {
      t.addEventListener('dragover', (e) => { e.preventDefault(); t.classList.add('ring-1', 'ring-sky-400'); });
      t.addEventListener('dragleave', () => t.classList.remove('ring-1', 'ring-sky-400'));
      t.addEventListener('drop', (e) => {
        e.preventDefault();
        const to = t.getAttribute('data-po-drop');
        this._setGroupOf(this._selectedList(), to === '__new__' ? this._uniqueGroupName('Group') : to);
      });
    });
    on_(el, '[data-po-grp-input]', 'change', (e) => this._setGroupOf(this._selectedList(), e.target.value.trim()));
    on_(el, '[data-po-del]', 'click', () => this._deletePlaced());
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
    el.querySelectorAll('[data-rig-tr]').forEach((i) => i.addEventListener('change', () => { edit((d) => this._applyTransformField(d, i.getAttribute('data-rig-tr'), Number(i.getAttribute('data-axis')), i.value)); snapped = false; this._renderRightPanel(); }));
    on_(el, '[data-po-color]', 'input', (e) => edit((d) => { d.colorHex = e.target.value; }));
    on_(el, '[data-po-detail]', 'change', (e) => this._setPropAssetDetail(p.data.propType, e.target.value));
    on_(el, '[data-po-cat]', 'change', (e) => this._setPropAssetCategory(p.data.propType, e.target.value));
    on_(el, '[data-po-color]', 'change', () => { snapped = false; });
  }
};

function on_(el, sel, ev, fn) { el.querySelector(sel)?.addEventListener(ev, fn); }
