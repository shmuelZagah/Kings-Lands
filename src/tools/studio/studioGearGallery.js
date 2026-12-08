/**
 * Kings Lands — Animation Lab visual gear picker (src/tools/studio/studioGearGallery.js)
 *
 * Mixed into StudioApp. Clicking a row of the Gear panel opens a gallery on the LEFT of the viewport with one small
 * card per item (picture + name). Picking a card equips it through `_equipSlot` (same path as the dropdown).
 * The eye on a card shows the item alone (rotate / zoom) without changing the equipment; the floating camera button
 * captures the picture and saves it on the prefab through dataRegistry.
 */

import * as THREE from 'three';
import { dataRegistry } from '../../data/dataRegistry.js';
import { FACTION_TEAM_COLORS, disposeVisual } from './skinUtils.js';
import {
  GEAR_THUMB_PX, GEAR_THUMB_DIR, readGearThumbnail, gearThumbnailSource, writeGearThumbnail, clearGearThumbnail,
  measureObject, fitDistance, renderGearThumbnail, encodeThumbnail
} from './gearThumbnails.js';

const EYE_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const THUMBS_PER_TICK = 3;

export const studioGearGalleryMethods = {
  _galleryHost() { return this.rootContainer?.querySelector?.('#st-gear-gallery') || null; },

  /** Items that can go on a joint (same list as the dropdown). */
  _galleryItemIds(joint) {
    if (!joint || typeof this._gearItemsFor !== 'function') return [];
    return this._gearItemsFor(this._slotOf(joint), joint) || [];
  },

  /** One card (shared by gear and slot-skin pickers). `eye` adds the "view alone" button. */
  _galleryCardHtml({ id, label, pic, on, eye = false }) {
    return `<div data-gallery-card="${esc(id)}" class="cursor-pointer rounded border ${on ? 'border-emerald-400 bg-emerald-500/15' : 'border-slate-700 bg-slate-900 hover:border-slate-500'} p-1" title="${esc(label)}">
        <div class="relative aspect-square w-full overflow-hidden rounded bg-slate-950">${pic}
          ${eye ? `<button type="button" data-gallery-eye="${esc(id)}" class="absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded bg-slate-900/80 text-slate-200 hover:bg-sky-600" title="View alone">${EYE_SVG}</button>` : ''}
        </div>
        <div class="mt-0.5 truncate text-center text-[10px] ${on ? 'font-bold text-emerald-300' : 'text-slate-300'}">${esc(label)}</div>
      </div>`;
  },

  /** Panel frame: title, optional Import button, close, and the card grid. */
  _galleryShellHtml({ title, cardsHtml, importLabel = '' }) {
    return `<div class="flex items-center gap-1 border-b border-slate-700 px-2 py-1.5">
        <span class="min-w-0 flex-1 truncate text-[11px] font-bold text-slate-200">${esc(title)}</span>
        ${importLabel ? `<button type="button" data-gallery-import class="rounded bg-sky-600 hover:bg-sky-500 px-2 py-0.5 text-[10px] font-bold text-slate-950">${esc(importLabel)}</button>` : ''}
        <button type="button" data-gallery-close class="rounded px-1.5 text-slate-400 hover:bg-slate-800 hover:text-white" title="Close">✕</button>
      </div>
      <div class="grid flex-1 min-h-0 grid-cols-2 gap-1.5 overflow-y-auto p-1.5">${cardsHtml}</div>`;
  },

  _noneCardHtml(on, label = 'None') {
    return `<div data-gallery-card="" class="cursor-pointer rounded border ${on ? 'border-emerald-400 bg-emerald-500/15' : 'border-slate-700 bg-slate-900 hover:border-slate-500'} p-1 flex items-center justify-center text-[10px] text-slate-300 min-h-[64px]">${esc(label)}</div>`;
  },

  _gearGalleryHtml() {
    if (this._gearGallery?.skin) return this._skinGalleryHtml();
    const joint = this._gearGallery?.joint;
    if (!joint) return '';
    const prefabs = this.unitsData?.prefabs || {};
    const ids = this._galleryItemIds(joint);
    const cur = this._eq()?.[joint]?.prefab || '';
    const card = (id) => {
      const url = readGearThumbnail(prefabs, id);
      const pic = url
        ? `<img data-gear-img="${esc(id)}" src="${url}" alt="" class="h-full w-full object-contain" draggable="false">`
        : `<div data-gear-img="${esc(id)}" class="flex h-full w-full items-center justify-center text-[10px] text-slate-600">…</div>`;
      return this._galleryCardHtml({ id, label: this._friendlyPrefabLabel(id, prefabs[id]), pic, on: id === cur, eye: true });
    };
    return this._galleryShellHtml({
      title: this._galleryTitle(joint),
      cardsHtml: this._noneCardHtml(!cur) + ids.map(card).join(''),
      importLabel: 'Import'
    });
  },

  // ------------------------------------------------------------- slot skins (same panel, other items)

  /**
   * Skin choices for the open slot-skin panel. `which` is 'pad' (the slot floor) or 'addon' (a building that can
   * stand in the slot; `aIdx` is its position in `slots.allowed`). Data fields: `slots.slotSkinId`, `slots.allowed[i].skinId`.
   */
  _slotSkinOptions(which, aIdx = 0) {
    const slots = this.ubStateManager?.buildingsData?.buildings?.[this.currentUnitId]?.slots;
    if (!slots || Array.isArray(slots)) return null;
    if (which === 'pad') {
      const list = [['default', 'Default Slate'], ['stone_pad', 'Stone Pad'], ['wood_platform', 'Wood Platform'], ['marble_pad', 'Marble Pad'], ['gold_trim', 'Gold Trim']];
      const cur = slots.slotSkinId || 'default';
      return { title: 'Slot Pad Skin', cur, none: null, items: list.map(([id, label]) => ({ id, label, thumb: '' })), importBuildingId: '' };
    }
    const entry = slots.allowed?.[aIdx];
    if (!entry) return null;
    const bid = entry.buildingId;
    const doc = dataRegistry.getBuildingSkins?.()?.[bid];
    const name = this.ubStateManager?.buildingsData?.buildings?.[bid]?.name || bid;
    const items = [{ id: 'default', label: 'Default look', thumb: '' }];
    for (const [id, sk] of Object.entries(doc?.items || {})) items.push({ id, label: sk?.name || id, thumb: this._skinThumb?.(sk) || '' });
    return { title: `${name} skin in slot`, cur: entry.skinId || '', none: 'Follow active skin', items, importBuildingId: bid };
  },

  _skinGalleryHtml() {
    const ref = this._gearGallery.skin;
    const opt = this._slotSkinOptions(ref.which, ref.aIdx);
    if (!opt) return '';
    const card = (it) => this._galleryCardHtml({
      id: it.id, label: it.label, on: it.id === opt.cur,
      pic: it.thumb
        ? `<img src="${it.thumb}" alt="" class="h-full w-full object-contain" draggable="false">`
        : `<div class="flex h-full w-full items-center justify-center text-[10px] text-slate-500">${esc(it.label)}</div>`
    });
    return this._galleryShellHtml({
      title: opt.title,
      cardsHtml: (opt.none ? this._noneCardHtml(opt.cur === '', opt.none) : '') + opt.items.map(card).join(''),
      importLabel: opt.importBuildingId ? 'Import skin' : ''
    });
  },

  _openSkinGallery(which, aIdx = 0) {
    this._gearGallery = { joint: null, skin: { which, aIdx: aIdx | 0 } };
    this._renderGearGallery();
  },

  _pickSkinFromGallery(id) {
    const ref = this._gearGallery?.skin;
    const slots = this.ubStateManager?.buildingsData?.buildings?.[this.currentUnitId]?.slots;
    if (!ref || !slots || Array.isArray(slots)) return;
    if (ref.which === 'pad') {
      if (id && id !== 'default') slots.slotSkinId = id; else delete slots.slotSkinId;
    } else {
      const entry = slots.allowed?.[ref.aIdx];
      if (!entry) return;
      if (id) entry.skinId = id; else delete entry.skinId;
    }
    this.ubStateManager?.saveAll?.();
    this._renderGearPanel?.();   // refreshes the button label and re-renders this panel
  },

  /** The gallery's Import button: gear opens the Import tab on the joint's slot kind; skins open it for the add-on building. */
  _galleryImport() {
    const ref = this._gearGallery?.skin;
    if (ref) {
      const opt = this._slotSkinOptions(ref.which, ref.aIdx);
      if (!opt?.importBuildingId) return;
      this._impState().kind = 'building';
      this._imp.buildingId = opt.importBuildingId;
    } else {
      const joint = this._gearGallery?.joint;
      if (!joint) return;
      const st = this._impState();
      st.kind = 'gear';
      const slot = this._slotOf?.(joint);
      if (slot) st.slot = slot;
    }
    this._renderImportPanel?.();
    this.inspectorPanel?.switchTab?.('import');
  },

  _galleryTitle(joint) {
    const btn = this.rootContainer?.querySelector?.(`.gear-pick[data-joint="${joint}"]`);
    return btn?.textContent?.trim() || joint;
  },

  _renderGearGallery() {
    const host = this._galleryHost();
    if (!host) return;
    const open = this._gearGallery?.skin
      ? Boolean(this._slotSkinOptions(this._gearGallery.skin.which, this._gearGallery.skin.aIdx))
      : Boolean(this._gearGallery?.joint) && this._galleryItemIds(this._gearGallery.joint).length > 0;
    host.classList.toggle('hidden', !open);
    host.classList.toggle('flex', open);
    if (!open) { host.innerHTML = ''; return; }
    host.innerHTML = this._gearGalleryHtml();
    if (!host._galleryBound && typeof host.addEventListener === 'function') {
      host.addEventListener('click', (e) => this._onGearGalleryClick(e));
      host._galleryBound = true;
    }
    if (!this._gearGallery.skin) this._queueGearThumbs(this._galleryItemIds(this._gearGallery.joint));
  },

  _openGearGallery(joint) {
    this._gearGallery = { joint, skin: null };
    this._renderGearGallery();
  },

  _closeGearGallery() {
    this._exitViewAlone?.();
    this._gearGallery = { joint: null, skin: null };
    this._renderGearGallery();
  },

  _onGearGalleryClick(e) {
    const t = e.target;
    if (t.closest?.('[data-gallery-close]')) { this._closeGearGallery(); return; }
    if (t.closest?.('[data-gallery-import]')) { this._galleryImport(); return; }
    const eye = t.closest?.('[data-gallery-eye]');
    if (eye) {
      e.stopPropagation?.();
      const id = eye.dataset.galleryEye;
      if (this._viewAlone?.id === id) this._exitViewAlone();   // second click on the same eye = back to the unit
      else this._enterViewAlone(id);
      return;
    }
    const cardEl = t.closest?.('[data-gallery-card]');
    if (cardEl) {
      if (this._gearGallery?.skin) this._pickSkinFromGallery(cardEl.dataset.galleryCard || '');
      else this._pickGearFromGallery(cardEl.dataset.galleryCard || '');
    }
  },

  _pickGearFromGallery(prefabId) {
    const joint = this._gearGallery?.joint;
    if (!joint) return;
    this._exitViewAlone();
    this._equipSlot(joint, prefabId);
  },

  // ---------------------------------------------------------------- pictures

  /** Build the item alone and take the fixed-angle picture. Replaceable in tests. */
  _makeGearThumb(id) {
    const g = this.modelFactory?.createPrefab?.(id, FACTION_TEAM_COLORS[this.currentFaction] || null);
    if (!g) return '';
    try { return renderGearThumbnail(g); } finally { disposeVisual?.(g); }
  },

  _queueGearThumbs(ids) {
    const prefabs = this.unitsData?.prefabs || {};
    this._gearThumbQueue = this._gearThumbQueue || [];
    for (const id of ids) {
      if (!readGearThumbnail(prefabs, id) && !this._gearThumbQueue.includes(id)) this._gearThumbQueue.push(id);
    }
    if (this._gearThumbQueue.length && !this._gearThumbRaf) this._scheduleGearThumbPump();
  },

  _scheduleGearThumbPump() {
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
    this._gearThumbRaf = raf(() => {
      this._gearThumbRaf = null;
      this._pumpGearThumbs();
      if (this._gearThumbQueue?.length) this._scheduleGearThumbPump();
    });
  },

  /** Make at most a few pictures per call so the editor never stalls. Returns how many were made. */
  _pumpGearThumbs(max = THUMBS_PER_TICK) {
    const prefabs = this.unitsData?.prefabs || {};
    const made = [];
    while (this._gearThumbQueue?.length && made.length < max) {
      const id = this._gearThumbQueue.shift();
      if (readGearThumbnail(prefabs, id) || !prefabs[id]) continue;
      let url = '';
      try { url = this._makeGearThumb(id); } catch (_) { url = ''; }
      if (writeGearThumbnail(prefabs, id, url, 'auto')) {
        made.push(id);
        this._setGearCardImage(id, url);
      }
    }
    if (made.length) {
      this._gearThumbDirty = true;
      if (!this._gearThumbQueue.length) this._persistGearThumbs();
    }
    return made.length;
  },

  _setGearCardImage(id, url) {
    const host = this._galleryHost();
    const el = host?.querySelector?.(`[data-gear-img="${id}"]`);
    if (!el) return;
    if (el.tagName === 'IMG') { el.src = url; return; }
    const img = el.ownerDocument.createElement('img');
    img.setAttribute('data-gear-img', id);
    img.className = 'h-full w-full object-contain';
    img.src = url;
    el.replaceWith(img);
  },

  /**
   * Save pictures straight into dataRegistry, one prefab at a time (shared gear in the units file, hero items in the
   * heroes file), so no other lab's save can bring the old picture back. Returns false when browser storage refused it.
   */
  _persistGearThumbs(ids = null) {
    this._gearThumbDirty = false;
    this.stateManager?.flush?.();            // pending Animation Lab edits go first
    const prefabs = this.unitsData?.prefabs || {};
    const heroPrefabs = dataRegistry.getHeroesData?.()?.prefabs || {};
    const unitPrefabs = dataRegistry.getUnitsVisuals?.()?.prefabs || {};
    const list = (ids || Object.keys(prefabs).filter((id) => prefabs[id]?.thumbnailUrl)).filter((id) => prefabs[id]);
    let ok = true;
    for (const id of list) {
      const local = prefabs[id];
      const hero = heroPrefabs[id];
      const base = hero || unitPrefabs[id] || local;
      if (base.thumbnailUrl === local.thumbnailUrl && base.thumbnailSource === local.thumbnailSource) continue;
      const def = { ...base };
      if (local.thumbnailUrl) { def.thumbnailUrl = local.thumbnailUrl; def.thumbnailSource = local.thumbnailSource; }
      else { delete def.thumbnailUrl; delete def.thumbnailSource; }
      const res = dataRegistry.savePrefab(id, def, hero ? 'heroes' : 'units');
      if (res?.ok === false) ok = false;
      // keep every open copy of the data in step, so a later save from another lab cannot bring the old picture back
      for (const view of [this.unitStateManager?.data, this._heroesStudioView, this._buildingsStudioView]) {
        const pf = view?.prefabs?.[id];
        if (!pf || pf === local) continue;
        if (local.thumbnailUrl) { pf.thumbnailUrl = local.thumbnailUrl; pf.thumbnailSource = local.thumbnailSource; }
        else { delete pf.thumbnailUrl; delete pf.thumbnailSource; }
      }
    }
    if (dataRegistry.diagnostics?.()?.persist?.ok === false) {
      this._toast?.('Browser storage is full: the picture will be lost when you reload', 5000);
      ok = false;
    }
    return ok;
  },

  // ---------------------------------------------------------------- view alone + capture

  _setViewAloneUi(on) {
    const q = (s) => this.rootContainer?.querySelector?.(s);
    const moveBtn = q('button[data-gizmo="translate"]');
    if (moveBtn) moveBtn.style.display = on ? 'none' : '';
    const cap0 = q('#st-gear-capture');
    cap0?.classList.toggle('hidden', !on);
    cap0?.classList.toggle('flex', on);
    q('#st-gear-capture-sep')?.classList.toggle('hidden', !on);
    const bar = q('#st-gear-alone-bar');
    bar?.classList.toggle('hidden', !on);
    bar?.classList.toggle('flex', on);
    if (on && bar) {
      const name = this._friendlyPrefabLabel(this._viewAlone.id, this.unitsData?.prefabs?.[this._viewAlone.id]);
      const label = bar.querySelector('#st-gear-alone-name');
      if (label) label.textContent = name;
      const cap = q('#st-gear-capture');
      if (cap) cap.title = gearThumbnailSource(this.unitsData?.prefabs, this._viewAlone.id) === 'captured' ? 'Re-capture picture' : 'Capture picture';
    }
    if (!this._galleryControlsBound) {
      q('#st-gear-capture')?.addEventListener('click', () => this._captureGearAlone());
      q('#st-gear-alone-reset')?.addEventListener('click', () => this._resetGearPicture());
      this._galleryControlsBound = true;
    }
  },

  _enterViewAlone(prefabId) {
    const pf = this.unitsData?.prefabs?.[prefabId];
    if (!pf) return false;
    if (this._viewAlone) this._exitViewAlone();
    const g = this.modelFactory.createPrefab(prefabId, FACTION_TEAM_COLORS[this.currentFaction] || null);
    if (!g) return false;
    g.matrixAutoUpdate = true;
    g.position.set(0, 0, 0);
    g.rotation.set(0, 0, 0);
    const m = measureObject(g);
    const orbit = this.gizmoController?.orbit;
    const cam = this.gizmoController?.camera || this.camera;
    const prev = {
      camPos: cam?.position?.clone?.(),
      target: orbit?.target?.clone?.(),
      pedestal: this.studioPedestalGroup ? this.studioPedestalGroup.visible : true
    };
    if (m) g.position.copy(m.center).negate();
    // The item sits in a pivot at the world origin (= the middle of the item), so rotating the pivot turns it in place.
    const pivot = new THREE.Group();
    pivot.name = 'gear_view_alone_pivot';
    pivot.add(g);
    prev.mode = this.gizmoController?.getMode?.();
    prev.joint = this.selectedSocketName;
    this.currentUnitGroup && (this.currentUnitGroup.visible = false);
    if (this.studioPedestalGroup) this.studioPedestalGroup.visible = false;
    this.gizmoController?.detach?.();
    this.scene.add(pivot);
    this.gizmoController?.attachToObject?.(pivot, 'rotate');
    if (m && orbit && cam) {
      orbit.target.set(0, 0, 0);
      const d = fitDistance(m.radius, 45);
      const dir = [GEAR_THUMB_DIR[0], GEAR_THUMB_DIR[1], GEAR_THUMB_DIR[2]];
      const len = Math.hypot(...dir);
      cam.position.set((dir[0] / len) * d, (dir[1] / len) * d, (dir[2] / len) * d);
      cam.lookAt(orbit.target);
      orbit.update();
    }
    this._viewAlone = { id: prefabId, group: pivot, item: g, prev };
    this._setViewAloneUi(true);
    return true;
  },

  _exitViewAlone() {
    const v = this._viewAlone;
    if (!v) return false;
    this._viewAlone = null;
    this.gizmoController?.detach?.();
    this.scene?.remove(v.group);
    disposeVisual?.(v.group);
    if (this.currentUnitGroup) this.currentUnitGroup.visible = true;
    if (this.studioPedestalGroup) this.studioPedestalGroup.visible = v.prev.pedestal;
    const orbit = this.gizmoController?.orbit;
    const cam = this.gizmoController?.camera || this.camera;
    if (orbit && cam && v.prev.camPos && v.prev.target) {
      orbit.target.copy(v.prev.target);
      cam.position.copy(v.prev.camPos);
      cam.lookAt(orbit.target);
      orbit.update();
    }
    this._setViewAloneUi(false);
    if (v.prev.mode) this.gizmoController?.setGizmoMode?.(v.prev.mode);
    if (v.prev.joint) this._selectJoint?.(v.prev.joint);
    return true;
  },

  /** Square picture of what the viewport shows right now (the item alone, at the angle the user chose). */
  _gearCaptureDataUrl() {
    const gizmoRoot = this.gizmoController?.gizmoRoot;
    const hadGizmo = gizmoRoot ? gizmoRoot.visible : false;
    if (gizmoRoot) gizmoRoot.visible = false;
    const tc = this.gizmoController?.transformControls;
    const attached = tc?.object || null;
    if (attached) tc.detach();
    const prevBg = this.scene.background;
    this.scene.background = null;
    this.renderer.setClearColor?.(0x000000, 0);
    try {
      this.renderer.render(this.scene, this.camera);
      const src = this.renderer.domElement;
      const sw = src.width || 512, sh = src.height || 512;
      const side = Math.min(sw, sh);
      const out = document.createElement('canvas');
      out.width = GEAR_THUMB_PX; out.height = GEAR_THUMB_PX;
      const ctx = out.getContext('2d');
      ctx.drawImage(src, Math.floor((sw - side) / 2), Math.floor((sh - side) / 2), side, side, 0, 0, GEAR_THUMB_PX, GEAR_THUMB_PX);
      const url = encodeThumbnail(out);
      return url && url.startsWith('data:image/') ? url : '';
    } catch (_) {
      return '';
    } finally {
      this.scene.background = prevBg;
      if (gizmoRoot) gizmoRoot.visible = hadGizmo;
      if (attached) tc.attach(attached);
    }
  },

  _captureGearAlone() {
    const v = this._viewAlone;
    if (!v) return { ok: false };
    const url = this._gearCaptureDataUrl();
    if (!url) { this._toast('Capture failed'); return { ok: false }; }
    writeGearThumbnail(this.unitsData.prefabs, v.id, url, 'captured');
    const saved = this._persistGearThumbs([v.id]);
    this._setGearCardImage(v.id, url);
    this._setViewAloneUi(true);
    this._toast(saved ? 'Picture captured' : 'Picture captured but could not be saved');
    return { ok: saved, url };
  },

  /** Forget a captured picture; the automatic one is made again. */
  _resetGearPicture() {
    const id = this._viewAlone?.id;
    if (!id) return false;
    const prefabs = this.unitsData.prefabs;
    clearGearThumbnail(prefabs, id);
    this._persistGearThumbs([id]);
    this._gearThumbQueue = this._gearThumbQueue || [];
    this._gearThumbQueue.push(id);
    this._pumpGearThumbs(1);
    this._setViewAloneUi(true);
    return true;
  }
};
