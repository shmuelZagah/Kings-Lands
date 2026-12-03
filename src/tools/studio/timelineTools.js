/**
 * Kings Lands — Timeline "Tools" menu, keyframe context menu, group keyframe editor, clear-all and ground-feet
 * (src/tools/studio/timelineTools.js). Mixed into TimelineEditor.
 */
import * as KT from './keyTracks.js';
import { createKeyOffsetSession } from './keyOffset.js';
import { computeFootGroundOffset } from '../import/glbAnimations.js';

const MENU_ITEM = 'w-full rounded px-2 py-1 text-left text-slate-200 hover:bg-slate-700';

export const timelineToolsMethods = {
  _bindToolsUI() {
    const el = this.el;
    if (!el.tools || !el.toolsMenu) return;
    const close = () => { el.toolsMenu.classList.add('hidden'); el.toolsMenu.classList.remove('flex'); };
    el.tools.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = el.toolsMenu.classList.contains('hidden');
      this._closeKeyContextMenu();
      el.toolsMenu.classList.toggle('hidden', !open);
      el.toolsMenu.classList.toggle('flex', open);
    });
    el.toolsMenu.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b && !b.disabled) setTimeout(close, 0);
    });
    if (this._toolsDocClose) document.removeEventListener('pointerdown', this._toolsDocClose, true);
    this._toolsDocClose = (e) => {
      if (!el.toolsMenu.classList.contains('hidden') && !e.target.closest('#tl-tools-menu, #tl-btn-tools')) close();
      if (this._ctxMenu && !e.target.closest('#tl-ctx-menu')) this._closeKeyContextMenu();
    };
    document.addEventListener('pointerdown', this._toolsDocClose, true);

    el.editKeys?.addEventListener('click', () => this.openOffsetPanel());
    el.clearAll?.addEventListener('click', () => this.clearAllKeyframes());
    el.groundFeet?.addEventListener('click', () => this.groundFeet());
    el.rows.addEventListener('contextmenu', (e) => this._onRowsContextMenu(e));
  },

  // ------------------------------------------------------------------ clear all

  /** Remove every keyframe of the current animation (events stay). */
  clearAllKeyframes() {
    if (!this.canKeyframe()) return false;
    const read = this.getReadClip();
    const joints = Object.keys(read?.tracks || {});
    if (!joints.length) { this.callbacks.onNotice?.('This animation has no keyframes'); return false; }
    if (!confirm(`Remove ALL keyframes of "${this.activeBaseName}" (${joints.length} joints)?\n\nEvents stay. You can undo with Ctrl+Z.`)) return false;
    this._before('clear-all');
    const clip = this.getWriteClip();
    clip.tracks = {};
    clip.cleared = true;   // keeps an emptied movement clip from falling back to the default one
    this.selectedKeys = new Set();
    this.refresh();
    this._modified();
    this.seek(this.scrubNormTime);
    this.callbacks.onNotice?.('All keyframes removed');
    return true;
  },

  // ------------------------------------------------------------------ ground feet

  /** Lift / lower the whole body so the lowest foot of the cycle touches the ground (rigged characters). */
  groundFeet() {
    const def = this.callbacks.getSkinnedDef?.();
    if (!def || !this.canKeyframe()) { this.callbacks.onNotice?.('Ground feet works on rigged (imported) characters'); return 0; }
    const clip = this.getReadClip();
    const bones = def.skeleton.bones;
    const rootBone = bones.find((b) => !b.parent || !bones.some((x) => x.name === b.parent));
    if (!clip?.tracks || !rootBone) return 0;
    const IDQ = [0, 0, 0, 1];
    const deltaAt = (name, t) => {
      const tr = clip.tracks[name];
      return tr && KT.isAnimated(tr, 'rot') ? KT.sampleRotQuat(tr, t) : (tr?.length && tr[0].q ? tr[0].q : IDQ);
    };
    const rootTrack = clip.tracks[rootBone.name];
    const samplePos = (_b, _root, t) => (rootTrack ? KT.sampleProp(rootTrack, 'pos', t) : [0, 0, 0]);
    const byBone = new Map([[rootBone.name, { posCh: true }]]);
    const off = computeFootGroundOffset(def, byBone, deltaAt, samplePos, 'full', 1);
    if (!off) { this.callbacks.onNotice?.('Feet already touch the ground'); return 0; }
    this._before('ground-feet');
    const track = this._writeTrack(rootBone.name);
    const owned = KT.ownedKeys(track, 'pos');
    if (!owned.length) {
      const base = track.length ? [...track[0].pos] : [0, 0, 0];
      KT.setKey(track, 'pos', 0, [base[0], base[1] + off, base[2]], { clampEnd: false });
      KT.setKey(track, 'pos', 1, [base[0], base[1] + off, base[2]], { clampEnd: false });
    } else {
      for (const k of owned) KT.setKey(track, 'pos', k.t, [k.pos[0], k.pos[1] + off, k.pos[2]], { clampEnd: false });
    }
    this.refresh();
    this._modified();
    this.seek(this.scrubNormTime);
    this.callbacks.onNotice?.(`Body ${off > 0 ? 'raised' : 'lowered'} by ${Math.abs(off * 100).toFixed(1)} cm so the feet touch the ground`);
    return off;
  },

  // ------------------------------------------------------------------ right-click on a keyframe

  _onRowsContextMenu(e) {
    const kf = e.target.closest('.kf');
    if (!kf) return;
    e.preventDefault();
    const id = `${kf.dataset.joint}|${kf.dataset.prop}|${Math.round(Number(kf.dataset.t) * 1000)}`;   // same as kid()
    if (!this.selectedKeys.has(id)) {
      this.selectedKeys = new Set([id]);
      this._applySelectionClasses();
    }
    this._openKeyContextMenu(e.clientX, e.clientY);
  },

  _openKeyContextMenu(x, y) {
    this._closeKeyContextMenu();
    const n = this._selectedItems().length;
    const m = document.createElement('div');
    m.id = 'tl-ctx-menu';
    m.className = 'fixed z-[70] flex w-60 flex-col gap-0.5 rounded-lg border border-slate-600 bg-slate-900 p-1.5 text-[12px] shadow-2xl';
    m.style.left = `${Math.min(x, window.innerWidth - 250)}px`;
    m.style.top = `${Math.min(y, window.innerHeight - 120)}px`;
    m.innerHTML = `<div class="px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">${n} keyframe${n === 1 ? '' : 's'} selected</div>
      <button data-act="edit" class="${MENU_ITEM}">✎ Edit…</button>
      <button data-act="delete" class="${MENU_ITEM} text-rose-300">🗑 Delete</button>`;
    m.addEventListener('click', (e) => {
      const act = e.target.closest('button')?.dataset.act;
      this._closeKeyContextMenu();
      if (act === 'edit') this.openOffsetPanel();
      else if (act === 'delete') this.deleteSelection();
    });
    document.body.appendChild(m);
    this._ctxMenu = m;
  },

  _closeKeyContextMenu() {
    this._ctxMenu?.remove();
    this._ctxMenu = null;
  },

  // ------------------------------------------------------------------ group keyframe editor

  closeOffsetPanel(commit = true) {
    const p = this._offsetPanel;
    if (!p) return;
    if (!commit) {
      p.session.restore();
      this._modified();
      this.seek(this.scrubNormTime);
    }
    p.root.remove();
    this._offsetPanel = null;
  },

  /** A small live-preview window that moves / rotates every selected keyframe by the same amount. */
  openOffsetPanel() {
    if (!this.canKeyframe()) return;
    this.closeOffsetPanel(true);
    const sel = this._selectedItems();
    if (!sel.length) { this.callbacks.onNotice?.('Select keyframes first: click one, or drag a box over several'); return; }
    this._before('offset-keys');
    const clip = this.getWriteClip();
    const items = [];
    for (const it of sel) {
      const track = clip?.tracks?.[it.joint];
      const key = track && KT.ownedKeys(track, it.prop).find((k) => Math.abs(k.t - it.t) < 0.0006);
      if (key) items.push({ joint: it.joint, prop: it.prop, key });
    }
    if (!items.length) return;
    const session = createKeyOffsetSession(items);
    const hasPos = items.some((i) => i.prop === 'pos');
    const hasRot = items.some((i) => i.prop === 'rot');
    const joints = [...new Set(items.map((i) => this._jointLabel(i.joint)))];
    const slider = (id, label, min, max, step, unit) => `
      <label class="flex items-center gap-2"><span class="w-12 text-slate-400">${label}</span>
        <input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="0" class="flex-1 accent-sky-400" />
        <span id="${id}-v" class="mono w-16 text-right text-sky-300">0 ${unit}</span></label>`;
    const root = document.createElement('div');
    root.id = 'tl-offset-panel';
    root.className = 'fixed right-4 bottom-28 z-[70] w-80 rounded-xl border border-slate-600 bg-slate-900/95 p-3 text-[12px] text-slate-200 shadow-2xl backdrop-blur';
    root.innerHTML = `
      <div class="mb-1 flex items-center"><b class="text-sky-300">Edit ${items.length} keyframe${items.length === 1 ? '' : 's'}</b>
        <span class="ml-auto truncate text-[11px] text-slate-500" title="${joints.join(', ')}">${joints.slice(0, 3).join(', ')}${joints.length > 3 ? '…' : ''}</span></div>
      ${hasPos ? `<div class="mt-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Move all</div>
        ${slider('ko-px', 'Side', -50, 50, 0.5, 'cm')}${slider('ko-py', 'Up', -50, 50, 0.5, 'cm')}${slider('ko-pz', 'Forward', -50, 50, 0.5, 'cm')}` : ''}
      ${hasRot ? `<div class="mt-1.5 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Rotate all</div>
        ${slider('ko-rx', 'X', -90, 90, 1, '°')}${slider('ko-ry', 'Y', -90, 90, 1, '°')}${slider('ko-rz', 'Z', -90, 90, 1, '°')}` : ''}
      <div class="mt-1.5 flex items-center gap-2" title="Soft edges: the first / last keys of the selection get a growing share, so the change blends in">
        <span class="text-slate-400">Soft edge</span>
        <input id="ko-fi" type="number" min="0" max="20" value="0" class="w-12 rounded border border-slate-600 bg-slate-800 px-1 py-0.5" /> in
        <input id="ko-fo" type="number" min="0" max="20" value="0" class="w-12 rounded border border-slate-600 bg-slate-800 px-1 py-0.5" /> out
      </div>
      <div class="mt-2 flex gap-2">
        <button id="ko-ok" class="flex-1 rounded bg-emerald-600 py-1 font-bold text-white hover:bg-emerald-500">Done</button>
        <button id="ko-reset" class="rounded border border-slate-600 bg-slate-800 px-2 py-1 hover:bg-slate-700">Reset</button>
        <button id="ko-cancel" class="rounded border border-slate-600 bg-slate-800 px-2 py-1 hover:bg-slate-700">Cancel</button>
      </div>`;
    document.body.appendChild(root);
    this._offsetPanel = { root, session };
    const v = (id) => Number(root.querySelector(id)?.value || 0);
    const update = () => {
      const pos = [v('#ko-px') / 100, v('#ko-py') / 100, v('#ko-pz') / 100];
      const rotDeg = [v('#ko-rx'), v('#ko-ry'), v('#ko-rz')];
      for (const id of ['px', 'py', 'pz']) { const o = root.querySelector(`#ko-${id}-v`); if (o) o.textContent = `${v('#ko-' + id)} cm`; }
      for (const id of ['rx', 'ry', 'rz']) { const o = root.querySelector(`#ko-${id}-v`); if (o) o.textContent = `${v('#ko-' + id)} °`; }
      session.apply({ pos, rotDeg, fadeIn: v('#ko-fi'), fadeOut: v('#ko-fo') });
      this._modified();
      this.seek(this.scrubNormTime);
      this._renderSheet();
    };
    root.addEventListener('input', update);
    root.querySelector('#ko-ok').addEventListener('click', () => this.closeOffsetPanel(true));
    root.querySelector('#ko-cancel').addEventListener('click', () => this.closeOffsetPanel(false));
    root.querySelector('#ko-reset').addEventListener('click', () => {
      root.querySelectorAll('input[type=range]').forEach((r) => { r.value = '0'; });
      root.querySelector('#ko-fi').value = '0'; root.querySelector('#ko-fo').value = '0';
      update();
    });
  }
};
