/**
 * Map editor: graphic transform gizmo + multi-select actions for placed objects (Objects / Resources tabs).
 *
 * Mixed into MapEditorApp.prototype (like placedObjectsPanel.js). It reuses the lab's TransformControls look and its
 * Move / Rotate / Scale buttons (gizmoToolsHtml / paintGizmoTools from studio/gizmoController.js).
 *
 *   - gizmo sits on a pivot proxy: one object -> its own position/rotation/scale; many -> their centre
 *   - Ctrl/Shift+click toggles, drag on empty ground = box select, Ctrl+A selects the whole tab
 *   - Ctrl+C / Ctrl+V / Ctrl+D copy, paste (at the cursor) and duplicate; Ctrl+G groups, Ctrl+Shift+G ungroups
 *   - hotkeys: T move · E rotate · R scale (W/A/S/D keep panning the camera); V or ☝ in the top bar = pure selection mouse
 *   - right click (tree or map) = menu: group, rename, move to group, copy / paste, delete
 */
import * as THREE from 'three';
import { createTransformGizmo, gizmoToolsHtml, paintGizmoTools } from '../studio/gizmoController.js';

const KINDS = { props: ['prop'], resources: ['tree', 'mine'] };
const r2 = (v) => Math.round(v * 100) / 100;

/** Quaternion -> Euler angles for the 'YXZ' order the prop meshes use (plain numbers, so it can be unit-tested). */
export function quatToEulerYXZ({ x, y, z, w }) {
  const m13 = 2 * (x * z + w * y);
  const m23 = 2 * (y * z - w * x);
  const m33 = 1 - 2 * (x * x + y * y);
  const m21 = 2 * (x * y + w * z);
  const m22 = 1 - 2 * (x * x + z * z);
  const m31 = 2 * (x * z - w * y);
  const m11 = 1 - 2 * (y * y + z * z);
  const ex = Math.asin(-Math.max(-1, Math.min(1, m23)));
  if (Math.abs(m23) < 0.9999999) return { x: ex, y: Math.atan2(m13, m33), z: Math.atan2(m21, m22) };
  return { x: ex, y: Math.atan2(-m31, m11), z: 0 };
}

/** Pure maths: new data for every selected object after the pivot moved / rotated / scaled. `starts` = [{ kind, d }] snapshots. */
export function applyPivotDelta(starts, mode, pivot, startPivot) {
  const single = starts.length === 1;
  const out = starts.map((s) => ({ ...s.d }));
  const cx = startPivot.pos.x;
  const cz = startPivot.pos.z;
  if (mode === 'translate') {
    const dx = pivot.position.x - startPivot.pos.x;
    const dy = pivot.position.y - startPivot.pos.y;
    const dz = pivot.position.z - startPivot.pos.z;
    out.forEach((o, i) => {
      o.x = r2(starts[i].d.x + dx);
      o.z = r2(starts[i].d.z + dz);
      if (starts[i].kind === 'prop') o.yOffset = r2((Number(starts[i].d.yOffset) || 0) + dy);
    });
  } else if (mode === 'rotate') {
    const e = quatToEulerYXZ(pivot.quaternion);
    out.forEach((o, i) => {
      const s = starts[i];
      if (single) {
        o.rotY = e.y;
        if (s.kind === 'prop') { o.rotX = e.x; o.rotZ = e.z; }
      } else {
        const c = Math.cos(e.y);
        const sn = Math.sin(e.y);
        const ox = s.d.x - cx;
        const oz = s.d.z - cz;
        o.x = r2(cx + ox * c + oz * sn);
        o.z = r2(cz - ox * sn + oz * c);
        o.rotY = (Number(s.d.rotY) || 0) + e.y;
      }
    });
  } else if (mode === 'scale') {
    out.forEach((o, i) => {
      const s = starts[i];
      const base = Number(s.d.scale) || 1;
      const k = Array.isArray(s.d.scaleXYZ) ? s.d.scaleXYZ : [1, 1, 1];
      const dragged = [pivot.scale.x, pivot.scale.y, pivot.scale.z].reduce((a, b) => (Math.abs(b - 1) > Math.abs(a - 1) ? b : a));   // any handle gives a uniform size
      const f = s.kind === 'prop' && single ? [pivot.scale.x, pivot.scale.y, pivot.scale.z] : [dragged, dragged, dragged];
      const vec = [0, 1, 2].map((a) => Math.max(0.05, base * (Number(k[a]) || 1) * f[a]));
      if (!single) {
        const ox = s.d.x - cx;
        const oz = s.d.z - cz;
        o.x = r2(cx + ox * f[0]);
        o.z = r2(cz + oz * f[0]);
      }
      if (vec[0] === vec[1] && vec[1] === vec[2]) { o.scale = r2(vec[0]); delete o.scaleXYZ; }
      else { o.scale = r2(base); o.scaleXYZ = vec.map((v) => r2(v / base)); }
    });
  }
  for (const o of out) for (const key of ['yOffset', 'rotX', 'rotZ']) if (!o[key]) delete o[key];
  return out;
}

export const placedGizmoMethods = {
  // ------------------------------------------------------------------ gizmo
  _initPlacedGizmo() {
    if (this._placedGizmo || !this.camera || !this.renderer || !this.scene) return;
    const { transformControls: tc } = createTransformGizmo(this.camera, this.renderer.domElement, this.scene, { size: 0.9, space: 'world', mode: 'translate' });
    this._gizmoPivot = new THREE.Object3D();
    this.scene.add(this._gizmoPivot);
    tc.addEventListener('mode-changed', () => { this._syncGizmoToolButtons(); this._syncPlacedGizmo(); });
    tc.addEventListener('dragging-changed', (ev) => {
      this._gizmoDragging = Boolean(ev.value);
      if (ev.value) this._beginGizmoDrag();
      else this._endGizmoDrag();
    });
    tc.addEventListener('objectChange', () => this._onGizmoChange());
    this._placedGizmo = tc;

    // right-edge tool buttons (same markup + highlight as the animation lab)
    const box = document.createElement('div');
    box.className = 'absolute right-3 top-1/2 z-10 hidden -translate-y-1/2 flex-col gap-1 rounded-lg border border-slate-700 bg-slate-900/90 p-1 [&:not(.hidden)]:flex';
    box.innerHTML = gizmoToolsHtml({ keys: { translate: 'T', rotate: 'E', scale: 'R' } });
    box.addEventListener('mousedown', (e) => e.stopPropagation());
    box.addEventListener('click', (e) => {
      const b = e.target.closest('.st-gt');
      if (b) this._setGizmoMode(b.dataset.gizmo);
    });
    this.viewportEl.appendChild(box);
    this._gizmoToolsEl = box;
  },

  _setGizmoMode(mode) {
    this._placedGizmo?.setMode(mode);
    this._syncGizmoToolButtons();
  },

  _syncGizmoToolButtons() {
    paintGizmoTools(this._gizmoToolsEl, this._placedGizmo?.getMode?.());
  },

  /** True while the pointer is over (or dragging) a gizmo handle – the map must not react to that click. */
  _gizmoIsHot() {
    const tc = this._placedGizmo;
    return Boolean(tc && tc.object && (tc.dragging || tc.axis !== null));
  },

  _meshYOf(p) {
    return this._placedMeshMap(p.kind).get(p.id)?.position.y ?? this._sampleEditorGroundY(p.data.x, p.data.z);
  },

  /** Puts the pivot on the selection (centre of many / the object itself) and shows only the handles that make sense. */
  _syncPlacedGizmo() {
    const tc = this._placedGizmo;
    if (!tc) return;
    const list = KINDS[this.activeMainTab] ? this._selectedList() : [];
    if (this._gizmoToolsEl) {
      this._gizmoToolsEl.classList.toggle('hidden', !KINDS[this.activeMainTab]);
      this._syncGizmoToolButtons();
    }
    if (!list.length || this.isSinglePlacementRequested()) { tc.detach(); return; }
    if (this._gizmoDragging) return;
    const single = list.length === 1;
    const pivot = this._gizmoPivot;
    pivot.position.set(
      list.reduce((a, p) => a + p.data.x, 0) / list.length,
      list.reduce((a, p) => a + this._meshYOf(p), 0) / list.length,
      list.reduce((a, p) => a + p.data.z, 0) / list.length
    );
    pivot.scale.set(1, 1, 1);
    if (single && list[0].kind === 'prop') pivot.quaternion.setFromEuler(new THREE.Euler(Number(list[0].data.rotX) || 0, Number(list[0].data.rotY) || 0, Number(list[0].data.rotZ) || 0, 'YXZ'));
    else pivot.quaternion.setFromEuler(new THREE.Euler(0, single ? Number(list[0].data.rotY) || 0 : 0, 0, 'YXZ'));
    const full = single && list[0].kind === 'prop';      // objects: free 3-axis; resources / groups: ground plane + yaw + uniform scale
    tc.showX = tc.showZ = true;
    tc.showY = full || tc.getMode() === 'rotate';
    if (tc.getMode() === 'rotate' && !full) { tc.showX = false; tc.showZ = false; }
    if (tc.getMode() === 'translate' && !list.every((p) => p.kind === 'prop')) tc.showY = false;
    if (tc.getMode() === 'scale') { tc.showX = tc.showY = tc.showZ = true; }      // three hides the centre cube unless all axes are on
    tc.attach(pivot);
  },

  _beginGizmoDrag() {
    this.pushUndoSnapshot();
    const list = this._selectedList();
    const pv = this._gizmoPivot;
    this._gzStart = {
      pivot: { pos: pv.position.clone() },
      items: list.map((p) => ({ p, kind: p.kind, d: { ...p.data } }))
    };
  },

  _onGizmoChange() {
    const st = this._gzStart;
    if (!st) return;
    const mode = this._placedGizmo.getMode();
    const next = applyPivotDelta(st.items.map((i) => ({ kind: i.kind, d: i.d })), mode, this._gizmoPivot, st.pivot);
    st.items.forEach((it, i) => {
      for (const k of ['x', 'z', 'yOffset', 'rotX', 'rotY', 'rotZ', 'scale', 'scaleXYZ']) {
        if (k in next[i]) it.p.data[k] = next[i][k]; else delete it.p.data[k];
      }
      if (it.kind !== 'prop') for (const k of ['yOffset', 'rotX', 'rotZ', 'scaleXYZ']) delete it.p.data[k];
      this._refreshPlacedMesh(it.p);
    });
    this._updateSelectionRing();
    this._rebuildHitboxOverlay?.();
    if (st.items.length === 1) this._syncPlacedFields(st.items[0].p);
  },

  _endGizmoDrag() {
    this._gzStart = null;
    this._syncPlacedGizmo();
    this._updateStatsHud?.();
    this._renderRightPanel();
  },

  // ------------------------------------------------------------------ select tool (✋ in the top bar)
  _setSelectTool(on) {
    this.selectTool = Boolean(on);
    const btn = this.container?.querySelector('#btn-select-tool');
    if (btn) btn.className = `rounded-lg border px-2 py-1 text-xs font-extrabold cursor-pointer transition ${this.selectTool ? 'border-sky-400 bg-sky-500 text-slate-950' : 'border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700'}`;
    if (this.viewportEl) this.viewportEl.style.cursor = this.selectTool ? 'default' : '';
    this._rebuildGhostPreviewMesh?.();
    this._renderSidebarInspector?.();
    this._renderRightPanel?.();
  },

  // ------------------------------------------------------------------ box select
  _drawMarquee() {
    const m = this._marquee;
    if (!m || !this.viewportEl) return;
    const r = this.viewportEl.getBoundingClientRect();
    if (!this._marqueeEl) {
      this._marqueeEl = document.createElement('div');
      this._marqueeEl.className = 'pointer-events-none absolute z-10 border border-sky-400 bg-sky-400/15';
      this.viewportEl.appendChild(this._marqueeEl);
    }
    const x0 = Math.min(m.x0, this._lastMouseX) - r.left;
    const y0 = Math.min(m.y0, this._lastMouseY) - r.top;
    const w = Math.abs(this._lastMouseX - m.x0);
    const h = Math.abs(this._lastMouseY - m.y0);
    m.moved = m.moved || w > 4 || h > 4;
    Object.assign(this._marqueeEl.style, { display: m.moved ? 'block' : 'none', left: `${x0}px`, top: `${y0}px`, width: `${w}px`, height: `${h}px` });
  },

  _finishMarquee() {
    const m = this._marquee;
    this._marquee = null;
    if (this._marqueeEl) this._marqueeEl.style.display = 'none';
    if (!m) return;
    if (!m.moved) { if (!m.add) this._selectPlaced(null, null); return; }
    const r = this._canvasRect();
    const xa = Math.min(m.x0, this._lastMouseX);
    const xb = Math.max(m.x0, this._lastMouseX);
    const ya = Math.min(m.y0, this._lastMouseY);
    const yb = Math.max(m.y0, this._lastMouseY);
    const v = new THREE.Vector3();
    const hits = [];
    for (const kind of KINDS[this.activeMainTab] || []) {
      for (const o of this._placedArray(kind)) {
        v.set(o.x, this._meshYOf({ kind, id: this._placedIdOf(kind, o), data: o }), o.z).project(this.camera);
        const sx = (v.x * 0.5 + 0.5) * r.width + r.left;
        const sy = (-v.y * 0.5 + 0.5) * r.height + r.top;
        if (v.z < 1 && sx >= xa && sx <= xb && sy >= ya && sy <= yb) hits.push({ kind, id: this._placedIdOf(kind, o) });
      }
    }
    this._selectMany(m.add ? [...(this._selSet?.values() || []), ...hits] : hits);
  },

  // ------------------------------------------------------------------ copy / paste / groups
  _selectAllPlaced() {
    const all = [];
    for (const kind of KINDS[this.activeMainTab] || []) for (const o of this._placedArray(kind)) all.push({ kind, id: this._placedIdOf(kind, o) });
    this._selectMany(all);
  },

  _copySelection() {
    const list = this._selectedList();
    if (!list.length) return false;
    this._clipboard = list.map((p) => ({ kind: p.kind, d: JSON.parse(JSON.stringify(p.data)) }));
    return true;
  },

  /** Adds copies of the clipboard (centred on `at`, or shifted by `shift` when no point is given). */
  _pasteClipboard(at = null) {
    const clip = (this._clipboard || []).filter((c) => (KINDS[this.activeMainTab] || []).includes(c.kind));
    if (!clip.length) return false;
    const cx = clip.reduce((a, c) => a + c.d.x, 0) / clip.length;
    const cz = clip.reduce((a, c) => a + c.d.z, 0) / clip.length;
    const dx = at ? at.x - cx : 12;
    const dz = at ? at.z - cz : 12;
    const maxW = this.mapState.worldSizeMeters || 4096;
    const groupMap = new Map();
    this.pushUndoSnapshot();
    const made = [];
    for (const c of clip) {
      const d = JSON.parse(JSON.stringify(c.d));
      d.x = r2(Math.max(0, Math.min(maxW, d.x + dx)));
      d.z = r2(Math.max(0, Math.min(maxW, d.z + dz)));
      const stamp = `${Date.now()}_${this._nextUidCounter++}`;
      if (c.kind === 'prop') d.id = `prop_${stamp}`; else d.uid = `${c.kind}_${stamp}`;
      if (d.group) {
        if (!groupMap.has(d.group)) groupMap.set(d.group, this._uniqueGroupName(`${d.group} copy`));
        d.group = groupMap.get(d.group);
      }
      this._placedArray(c.kind).push(d);
      this._appendPlacedMesh(c.kind, d);
      made.push({ kind: c.kind, id: this._placedIdOf(c.kind, d) });
    }
    this._updateStatsHud?.();
    this._selectMany(made);
    return true;
  },

  _appendPlacedMesh(kind, d) {
    if (kind === 'prop') this._appendSinglePropMesh(d);
    else if (kind === 'tree') this._appendSingleTreeMesh(d);
    else this._appendSingleMineMesh(d);
  },

  _uniqueGroupName(base) {
    const names = this._placedGroupNames(true);
    if (!names.has(base)) return base;
    let i = 2;
    while (names.has(`${base} ${i}`)) i++;
    return `${base} ${i}`;
  },

  _setGroupOf(list, name) {
    if (!list.length) return;
    this.pushUndoSnapshot();
    for (const p of list) { if (name) p.data.group = name; else delete p.data.group; }
    if (name) this._emptyGroups?.delete(name);
    this._renderRightPanel();
  },

  _groupSelected() {
    const list = this._selectedList();
    if (!list.length) return;
    const name = this._uniqueGroupName('Group');
    this._setGroupOf(list, name);
    this._pendingRename = `group:${name}`;
    this._rightTab = 'tree';
    this._renderRightPanel();
  },

  _groupMembers(name) {
    const out = [];
    for (const kind of KINDS[this.activeMainTab] || []) for (const o of this._placedArray(kind)) if (o.group === name) out.push({ kind, id: this._placedIdOf(kind, o) });
    return out;
  },

  /** An empty folder (the + button) – lives until objects are put in or it is removed. */
  _newEmptyGroup() {
    const name = this._uniqueGroupName('Group');
    (this._emptyGroups = this._emptyGroups || new Map()).set(name, this.activeMainTab);
    this._rightTab = 'tree';
    this._pendingRename = `group:${name}`;
    return name;
  },

  _renameGroup(from, to) {
    const name = String(to || '').trim();
    if (!name || name === from) return;
    const tab = this._emptyGroups?.get(from);
    if (tab && this._emptyGroups.delete(from)) this._emptyGroups.set(name, tab);
    const members = this._groupMembers(from).map(({ kind, id }) => this._getPlaced({ kind, id }));
    if (members.length) this._setGroupOf(members, name);
  },

  /** Removes the folder; its objects go back to the loose list. */
  _dissolveGroup(name) {
    this._emptyGroups?.delete(name);
    const members = this._groupMembers(name).map(({ kind, id }) => this._getPlaced({ kind, id }));
    if (members.length) this._setGroupOf(members, '');
    else this._renderRightPanel();
  },

  /** Buttons of the right panel + hotkeys land here. */
  _placedAction(act) {
    if (act === 'newgroup') { this._newEmptyGroup(); this._renderRightPanel(); }
    else if (act === 'group') this._groupSelected();
    else if (act === 'ungroup') this._setGroupOf(this._selectedList(), '');
    else if (act === 'copy') this._copySelection();
    else if (act === 'paste') this._pasteClipboard(this._lastHoverWorldPt || null);
    else if (act === 'dup') { if (this._copySelection()) this._pasteClipboard(null); }
    else if (act === 'all') this._selectAllPlaced();
    else if (act === 'delete') this._deletePlaced();
  },

  /** Right-click menu (tree rows, folders, empty tree area, or the selection on the map). */
  _openPlacedMenu(x, y, ctx) {
    this._closePlacedMenu();
    const has = this._selectedList().length > 0;
    const inGroup = this._selectedList().some((p) => p.data.group);
    const groups = [...this._placedGroupNames()];
    const items = [];
    if (ctx.type === 'group') {
      items.push(['✎ Rename', () => this._startRename(`group:${ctx.name}`)], ['🗂 Dissolve group', () => this._dissolveGroup(ctx.name)]);
    } else if (ctx.type === 'row') {
      items.push(['✎ Rename', () => this._startRename(ctx.key)]);
    }
    if (has) items.push(['📁 Group selection', () => this._placedAction('group')]);
    items.push(['📁+ New empty group', () => { this._placedAction('newgroup'); }]);
    if (has) for (const g of groups.slice(0, 12)) items.push([`→ ${g}`, () => this._setGroupOf(this._selectedList(), g)]);
    if (inGroup) items.push(['🗂 Ungroup', () => this._placedAction('ungroup')]);
    if (has) items.push(['⧉ Copy', () => this._placedAction('copy')], ['➕ Duplicate', () => this._placedAction('dup')]);
    if (this._clipboard?.length) items.push(['📋 Paste', () => this._placedAction('paste')]);
    items.push(['☑ Select all', () => this._placedAction('all')]);
    if (has) items.push(['✕ Delete', () => this._placedAction('delete')]);
    const menu = document.createElement('div');
    menu.className = 'fixed z-50 min-w-[170px] rounded-lg border border-slate-600 bg-slate-900 py-1 text-[12px] font-semibold text-slate-100 shadow-xl';
    menu.style.left = `${Math.min(x, window.innerWidth - 190)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - 30 * items.length - 10)}px`;
    for (const [label, fn] of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.className = 'block w-full px-3 py-1 text-left hover:bg-sky-600 cursor-pointer';
      b.addEventListener('click', () => { this._closePlacedMenu(); fn(); });
      menu.appendChild(b);
    }
    menu.addEventListener('contextmenu', (e) => e.preventDefault());
    document.body.appendChild(menu);
    this._placedMenuEl = menu;
    this._placedMenuClose = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !menu.contains(e.target)) this._closePlacedMenu(); };
    setTimeout(() => { window.addEventListener('mousedown', this._placedMenuClose); window.addEventListener('keydown', this._placedMenuClose); }, 0);
  },

  _closePlacedMenu() {
    if (!this._placedMenuEl) return;
    this._placedMenuEl.remove();
    this._placedMenuEl = null;
    window.removeEventListener('mousedown', this._placedMenuClose);
    window.removeEventListener('keydown', this._placedMenuClose);
  },

  /** Keyboard shortcuts of the placed-object tools. Returns true when the key was used. */
  _placedKeyDown(e) {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod && e.code === 'KeyV') { e.preventDefault(); this._setSelectTool(!this.selectTool); return true; }
    if (!mod && e.code === 'KeyH' && this.activeMainTab === 'props') { e.preventDefault(); this._setShowHitboxes(!this.showHitboxes); return true; }
    if (!KINDS[this.activeMainTab]) return false;
    if (mod) {
      const act = { KeyC: 'copy', KeyV: 'paste', KeyD: 'dup', KeyA: 'all', KeyG: e.shiftKey ? 'ungroup' : 'group' }[e.code];
      if (!act) return false;
      e.preventDefault();
      this._placedAction(act);
      return true;
    }
    const mode = { KeyT: 'translate', KeyE: 'rotate', KeyR: 'scale' }[e.code];
    if (!mode) return false;
    e.preventDefault();
    this._setGizmoMode(mode);
    return true;
  }
};
