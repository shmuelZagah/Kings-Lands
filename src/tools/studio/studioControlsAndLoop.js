/**
 * Kings Lands — Animation Lab Timeline Wiring, Undo/Redo, Viewport Picking, Shortcuts & Render Loop
 * (src/tools/studio/studioControlsAndLoop.js)
 */
/**
 * Kings Lands — Studio app (src/tools/studio/studioApp.js)
 *
 * Wires the studio together: viewport, gizmo, inspector, timeline, arena and the saved draft.
 *
 * How editing works
 *   - Everything you do is written straight into the working copy of units.json and auto-saved to a draft
 *     (debounced). There is no "Apply". "Restart Anim" resets one clip, "Restart All" resets everything,
 *     "Export JSON" gives you the file.
 *   - Two edit modes (left panel):
 *       Pose (default)  moving a joint edits the clip – the rest pose is never touched. A property with an EMPTY stopwatch
 *                       (◇) changes for the whole clip; with a FILLED one (◆) every change writes a keyframe at the playhead.
 *       Rig             moving a joint changes its REST pose (and the hierarchy in units.json). Affects every clip.
 *     Weapon grips (a weapon socket with a weapon in it) are always written to unit.equipment, in both modes.
 *   - The gizmo and the Inspector numbers/sliders edit the very same three.js object, so they stay in sync both ways.
 *   - Editing a clip never silently changes other units: the first edit copies the clip into
 *     `${unit}_${faction}_${clip}` (scope "This unit"); scope "Global" edits the shared clip.
 *   - walk / run / gallop are procedural (parameters only). idle may be procedural and/or keyframed.
 */

import { setSkinnedBase, clearSkinnedBase } from '../../data/skinnedBase.js';
import { deleteGlbCategory } from './buildingGlbLibrary.js';
import { modelProvider } from '../../render/modelProvider.js';
import * as THREE from 'three';
import { buildSculptedArrowGeometry, spawn3DSpellEffect } from '../../render/worldEffectsRenderer.js';
import { Animator3D } from '../../render/animator3d.js';
import { SynthAudio } from '../../audio/synthAudio.js';
import { GizmoController } from './gizmoController.js';
import { TimelineEditor } from './timelineEditor.js';
import { SandboxArena } from './sandboxArena.js';
import { StudioStateManager } from './studioStateManager.js';
import { HeroStateManager, getHeroSpellClipBases, findSpellDef } from '../heroes/heroStateManager.js';
import { InspectorPanel } from './inspectorPanel.js';
import { ACTION_CLIPS, clipNameFor, getCombatBase, resolveClip, resolveClipVariants, variantIndexOf, withVariantIndex } from './clipResolver.js';
import { EQUIPMENT_SOCKETS, HAND_SOCKETS, STOW_SOCKETS, STOW_DEFAULTS, MAIN_LOADOUT, asLoadout, restow, equipmentOf, grantedActions, isDualWield, isTwoHanded, loadoutsOf, lockedHand, weaponTypeOf } from './weaponRules.js';
import { runHealthCheck } from './healthCheck.js';
import { createPortraitStudio, canvasToPngBytes, makeZip, downloadBytes, PORTRAIT_DEFAULTS } from './portraitRenderer.js';
import * as KT from './keyTracks.js';
import { createClipVariation, deleteClipVariation, ensureKeyframeClip, ensureProceduralClip, readClipName } from './clipEditing.js';
import { FACTION_TEAM_COLORS, getFactions, getFactionLabel, getFactionColors, isSharedUnitsFaction, applySkinColors, disposeVisual, ownMaterial } from './skinUtils.js';

const ALLOWED_EQUIPMENT = {
  weapon_socket_R: ['sword', 'ravan_prince_sword', 'king_sovereign_sword', 'sisnat_double_axe', 'spear', 'pike', 'worker_hammer', 'javelin', 'bow', 'crossbow', 'wizard_staff'],
  weapon_socket_L: ['shield', 'tower_shield', 'royal_crest_shield', 'round_buckler', 'kite_shield', 'bow', 'wizard_tome'],
  head: ['helmet_iron', 'helmet_leather', 'hood', 'king_engraved_crown', 'sisnat_war_helm', 'wizard_hat'],
  torso: ['cape', 'surcoat', 'sisnat_chest_armor']
};
const MAX_ARENA_GROUPS = 4;   // per side, so the scene stays on screen
const HAND_WEAPONS = ['sword', 'ravan_prince_sword', 'king_sovereign_sword', 'sisnat_double_axe', 'wizard_staff', 'spear', 'pike', 'worker_hammer', 'javelin', 'bow', 'crossbow'];
const RANGED_WEAPONS = ['bow', 'crossbow', 'javelin'];

const DELTA_EPS = 1e-4;
const round4 = (v) => Math.round(v * 1e4) / 1e4 + 0;   // "+ 0" turns -0 into 0
const round3v = (a) => [round4(a[0]), round4(a[1]), round4(a[2])];
const hasKeys = (clip) => Object.values(clip?.tracks || {}).some((t) => Array.isArray(t) && t.length > 0);

const TAB_ON = 'rounded-md bg-amber-500 px-3 py-1 text-xs font-bold text-slate-950 transition';
const TAB_OFF = 'rounded-md px-3 py-1 text-xs font-semibold text-slate-300 hover:text-white transition';
const SEG_ON = 'flex-1 rounded bg-sky-500 py-1.5 text-xs font-bold text-slate-950';
const SEG_OFF = 'flex-1 rounded bg-slate-800 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-700';
const RIG_ON = 'flex-1 rounded bg-rose-500 py-1.5 text-xs font-bold text-slate-950';

const CHIP = {
  saved: { cls: 'rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300', text: 'Saved' },
  dirty: { cls: 'rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300', text: 'Saving…' },
  error: { cls: 'rounded-full border border-rose-500/50 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-300', text: 'Save failed' },
};


export const studioControlsAndLoopMethods = {
  _initTimelineEditor() {
    const mount = this.rootContainer.querySelector('#st-timeline-mount');
    const data = () => this.unitsData;

    this.timelineEditor = new TimelineEditor(mount, this.unitsData.animations, {
      isBuildingMode: () => this.entityCategory === 'buildings' || Boolean(this.unitsData.units?.[this.currentUnitId]?.isBuildingEntity),
      isSkinnedUnit: () => this.unitsData.units?.[this.currentUnitId]?.type === 'skinned_3d',
      getSkinnedDef: () => { const u = this.unitsData.units?.[this.currentUnitId]; return u?.type === 'skinned_3d' && u.skeleton?.bones ? u : null; },
      hasKeyframeClip: (base) => {
        const c = this._readKeyframeClip(this._lvBase(base));
        return Boolean(c?.tracks && Object.keys(c.tracks).length > 0);
      },
      getClipLabel: (base) => {
        if (this.entityCategory === 'buildings' || this.unitsData.units?.[this.currentUnitId]?.isBuildingEntity) {
          const map = {
            build_construct: 'Construction (build_construct)',
            idle: 'Standing Idle (idle)',
            recruit_spawn: 'Recruiting / Gate Open (recruit_spawn)',
            damage_stage_1: 'Damaged Stage 1 (damage_stage_1)',
            damage_stage_2: 'Damaged Stage 2 (damage_stage_2)',
            collapse_destroy: 'Collapse / Destroyed (collapse_destroy)',
            victory_cheer: 'Victory Cheer! 🎉 (victory_cheer)'
          };
          const lvm = /^(.+)_lv(\d+)$/.exec(base);
          if (lvm) return `${map[lvm[1]] || lvm[1]} · Level ${lvm[2]} version${lvm[1] === 'build_construct' ? ' (entering Lv.' + lvm[2] + ')' : ''}`;
          const lvNow = Math.max(1, this.buildingPreviewLevel | 0 || 1);
          if (base === 'build_construct' && lvNow >= 2) return `Level ${lvNow} entry (build_construct)`;
          return map[base] || base;
        }
        return base;
      },
      getMoveList: () => this._moveList(),
      getActionList: () => this._actionList().list,
      getActionNote: (base) => this._actionList().notes[base] || '',
      getClipName: (base) => this._readName(this._lvBase(base)),
      getClip: (base) => this._readKeyframeClip(this._lvBase(base)),
      getVariantIndices: (base) => {
        base = this._lvBase(base);
        const vars = resolveClipVariants(data(), this.currentUnitId, this.currentFaction, base, this._scope());
        const indices = vars.map((v) => variantIndexOf(v));
        const activeV = this.timelineEditor?.activeVariantIdx || 1;
        if (!indices.includes(activeV)) indices.push(activeV);
        return [...new Set(indices)].sort((a, b) => a - b);
      },
      getVariantWeight: (base, varIdx) => {
        base = this._lvBase(base);
        const clip = this._readKeyframeClip(base, varIdx);
        const w = Number(clip?.weight);
        return w > 0 ? w : (varIdx === 1 ? 70 : 30);
      },
      getVariantProbabilityPct: (base, varIdx) => {
        base = this._lvBase(base);
        const vars = resolveClipVariants(data(), this.currentUnitId, this.currentFaction, base, this._scope());
        if (vars.length <= 1) return 100;
        const kf = data().animations?.keyframes || {};
        let totalW = 0;
        let targetW = varIdx === 1 ? 70 : 30;
        for (const vName of vars) {
          const idx = variantIndexOf(vName);
          const w = Number(kf[vName]?.weight);
          const effW = w > 0 ? w : (idx === 1 ? 70 : 30);
          totalW += effW;
          if (idx === varIdx) targetW = effW;
        }
        return totalW > 0 ? Math.round((targetW * 100) / totalW) : 100;
      },
      onVariantWeightChanged: (base, varIdx, newWeight) => {
        base = this._lvBase(base);
        this._beginEdit('var-weight');
        const res = ensureKeyframeClip(data(), this.currentUnitId, this.currentFaction, base, this._scope(), varIdx);
        if (res?.clip) {
          res.clip.weight = Math.max(1, Math.min(1000, Math.round(Number(newWeight) || 50)));
          this.stateManager.scheduleSave();
        }
      },
      onAddVariant: (base, fromVarIdx) => {
        base = this._lvBase(base);
        this._beginEdit('add-variant');
        const res = createClipVariation(data(), this.currentUnitId, this.currentFaction, base, this._scope(), fromVarIdx || 1);
        this.stateManager.scheduleSave();
        this._toast(`נוצרה וריאציה חדשה: v${res.variantIdx} (${res.name})`);
        return res.variantIdx;
      },
      onDeleteVariant: (base, varIdx) => {
        base = this._lvBase(base);
        if ((varIdx | 0) <= 1) return false;
        this._beginEdit('del-variant');
        const ok = deleteClipVariation(data(), this.currentUnitId, this.currentFaction, base, this._scope(), varIdx);
        if (ok) {
          this.stateManager.scheduleSave();
          this._toast(`נמחקה וריאציה v${varIdx}`);
        }
        return ok;
      },
      getLevelVersionInfo: (base) => {
        const lv = Math.max(1, this.buildingPreviewLevel | 0 || 1);
        if (lv < 2) return null;
        const exists = Boolean(this.unitsData.animations?.keyframes?.[`${this.currentUnitId}_${this.currentFaction}_${base}_lv${lv}`]);
        return { level: lv, exists };
      },
      ensureClip: (base) => {
        base = this._lvBase(base);
        const tl = this.timelineEditor;
        const res = ensureKeyframeClip(data(), this.currentUnitId, this.currentFaction, base, tl?.scope || 'unit', tl?.activeVariantIdx || 1);
        if (res.created) {
          this.stateManager.scheduleSave();
          this.timelineEditor?.refresh();
          this._toast(`Created ${res.name}`);
        }
        return res.clip;
      },
      getProceduralClip: (base) => this._readProceduralClip(this._lvBase(base)),
      getDefaultEventSocket: (type) => this._getDefaultEventSocket(type),
      getJointNames: () => {
        const names = Object.keys(this.currentUnitGroup?.userData?.sockets || {});
        const u = this.unitsData?.units?.[this.currentUnitId];
        if (!u?.isBuildingEntity) return names;
        const hidden = new Set(u.hiddenJoints || []);
        const locked = this._poseLockedPartIds(u);
        return names.filter((n) => !hidden.has(n) && !locked.has(n));
      },
      getJointLabel: (joint) => {
        const u = this.unitsData?.units?.[this.currentUnitId];
        return (u?.isBuildingEntity && (u.jointLabels?.[joint] || (u.parts || []).find((q) => q.id === joint)?.name)) || joint;
      },
      isPosLocked: (joint) => this._jointRules(joint).lockPos,
      getJointParents: () => {
        const socks = this.currentUnitGroup?.userData?.sockets || {};
        const out = {};
        for (const [n, g] of Object.entries(socks)) {
          let p = g.parent;
          while (p && p !== this.currentUnitGroup && (!socks[p.name] || p.name === n)) p = p.parent;
          out[n] = p && p !== this.currentUnitGroup && socks[p.name] && p.name !== n ? p.name : null;
        }
        return out;
      },
      getJointPose: (joint) => this._getJointPose(joint),
      onBeforeEdit: (tag) => this._beginEdit(tag),
      onRowSelected: (joint, prop) => {
        if (prop) this.gizmoController.setGizmoMode(prop === 'pos' ? 'translate' : 'rotate');
        this._selectJoint(joint);
      },
      onResetJoint: () => this._resetSelectedJoint(),

      onClipChanged: () => this._syncClipSelection(),
      onScopeChanged: (scope) => {
        const base = this._base();
        const own = clipNameFor(this.currentUnitId, this.currentFaction, base);
        const anims = this.unitsData.animations;
        if (scope === 'global' && (anims.keyframes?.[own] || anims.procedural?.[own])) {
          this._toast(`Editing the GLOBAL ${base}. ${this.currentUnitId}/${this.currentFaction} has its own copy, so it will not show these changes.`, 4500);
        }
        this._syncClipSelection();
      },
      onPlayStateChanged: (playing) => {
        if (playing) {
          this._cleaned = false;
          this.currentAnimator.lowerLayer.normTime = this.timelineEditor.scrubNormTime;
          this.inspectorPanel.setKeyContext(null);
        } else {
          this._applyPoseAt(this.timelineEditor.scrubNormTime);
          this._updateKeyContext();
        }
      },
      onNotice: (msg) => this._toast(msg, 3200),
      onScrub: (t) => {
        this._cleaned = false;
        this._applyPoseAt(t);
        this._updateKeyContext();
      },
      onRestartAnim: (base) => this._onRestartAnim(base),
      onTimelineModified: () => {
        this.stateManager.scheduleSave();
        this._updateKeyContext();
      }
    });
  },

  _keyGuard() {
    if (this.editMode === 'rig') { this._toast('Switch to Pose mode to edit keyframes.'); return false; }
    if (!this.timelineEditor.canKeyframe()) { this._toast('Walk / Run / Gallop are procedural – no keyframes.'); return false; }
    return true;
  },

  // ================================================================== undo / redo (snapshots of the whole working copy)

  /** Call right BEFORE a change. Continuous edits (dragging, typing) are merged into one step. */
  _beginEdit(tag) {
    const now = performance.now();
    const ctx = `${this.entityCategory || ''}|${this.currentUnitId || ''}|${this.selectedSocketName || ''}|${this.editMode || ''}`;
    const merge = (tag === 'pose' || tag === 'proc') && tag === this._undoTag && ctx === this._undoCtx && now - this._undoTime < 700;
    this._undoTag = tag;
    this._undoCtx = ctx;
    this._undoTime = now;
    if (merge) return;
    this._undoStack.push(this.stateManager.snapshot());
    if (this._undoStack.length > 60) this._undoStack.shift();
    this._redoStack.length = 0;
  },

  _stepHistory(from, to, label) {
    const current = this.stateManager.snapshot();
    let target;
    do { target = from.pop(); } while (target !== undefined && target === current);   // skip "nothing changed" steps
    if (target === undefined) { this._toast(`Nothing to ${label}.`); return; }
    to.push(current);
    this._undoTag = '';
    const keepUnitId = this.currentUnitId;
    const keepFaction = this.currentFaction;
    this.stateManager.restoreSnapshot(target);
    if (this.unitsData?.units?.[keepUnitId] && this.currentUnitId !== keepUnitId) {
      this.currentUnitId = keepUnitId;
    }
    const unitRace = this._raceOf(this.currentUnitId);
    if (unitRace && this._factions().includes(unitRace)) {
      this.currentFaction = unitRace;
    } else if (keepFaction && this._factions().includes(keepFaction)) {
      this.currentFaction = keepFaction;
    }
    this._rebindData();
    if (this.ubStateManager && this.entityCategory === 'units' && this.unitStateManager?.data) {
      this.ubStateManager.unitsVisualsData = this.unitStateManager.data;
      this.ubStateManager.saveAll();
    }
    this._toast(label === 'undo' ? 'Undo' : 'Redo');
  },

  _undo() { this.timelineEditor.forcePause(); this._stepHistory(this._undoStack, this._redoStack, 'undo'); },
  _redo() { this.timelineEditor.forcePause(); this._stepHistory(this._redoStack, this._undoStack, 'redo'); },

  _onRestartAnim(base) {
    this._beginEdit('restart-anim');
    const res = this.stateManager.resetClip(this.currentUnitId, this.currentFaction, base, this._scope());
    if (res.cancelled) return;
    this.timelineEditor.selectedEventIdx = null;
    this._syncClipSelection();
    this._toast(res.ok ? `Reset ${base} (${this._scope() === 'global' ? 'global' : 'this unit'})` : 'Nothing to reset – this clip is already the default.');
  },

  // ================================================================== sidebar / header

  _renderModeHelp() {
    const help = this.rootContainer.querySelector('#st-mode-help');
    if (!help) return;
    if (this.editMode === 'rig') {
      help.className = 'rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 leading-snug text-rose-200';
      help.textContent = 'RIG: you are editing the character itself. Moving a joint changes its rest pose (saved in units.json) and every animation of this unit is relative to it.';
    } else {
      help.className = 'leading-snug text-slate-400';
      help.textContent = 'POSE: you are editing the animation. Moving a joint changes the clip (a static value, or a keyframe if the property is animated). The character body is never touched.';
    }
  },

  /** Scale changes the character itself (its rest pose), so it is only available in Rig mode. */
  _setGizmoModeChecked(mode) {
    if (this._viewAlone && mode !== 'rotate') return;   // viewing an item alone: only Rotate
    if (mode === 'scale' && this.editMode !== 'rig') {
      this._toast('Scale changes the size of the part itself: switch to Rig mode first.', 3200);
      return;
    }
    this.gizmoController.setGizmoMode(mode);
  },

  /** Scale button and inspector scale fields exist only in Rig mode. */
  _syncScaleUi() {
    const rig = this.editMode === 'rig';
    this.rootContainer?.querySelector('button[data-gizmo="scale"]')?.style.setProperty('display', rig ? 'flex' : 'none');
    this.inspectorPanel?.setScaleVisible(rig);
  },

  _setEditMode(mode) {
    if (this.editMode === mode) return;
    this.editMode = mode;
    if (mode !== 'rig' && this.gizmoController.getMode() === 'scale') this.gizmoController.setGizmoMode('rotate');
    if (mode !== 'rig') {
      this.selectedPartIds?.clear?.();
      this._multiDragSnapshot = null;
      const u = this.unitsData?.units?.[this.currentUnitId];
      if (u?.isBuildingEntity) {
        const partIds = mode === 'pose' ? this._poseLockedPartIds(u) : new Set((u.parts || []).map((p) => p.id));
        const hidden = new Set(u.hiddenJoints || []);
        if (partIds.has(this.selectedSocketName) || hidden.has(this.selectedSocketName)) {
          this.selectedSocketName = 'torso';
        }
      }
    }
    this._syncScaleUi();
    this._syncCaptureButton?.();
    const qs = (s) => this.rootContainer.querySelector(s);
    qs('#st-edit-pose').className = mode === 'pose' ? SEG_ON : SEG_OFF;
    qs('#st-edit-rig').className = mode === 'rig' ? RIG_ON : SEG_OFF;
    this._renderModeHelp();
    this._applyBottomPanel();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => this._resizeHandler?.());

    this.timelineEditor.forcePause();
    this._cleaned = false;
    this._applyPoseAt(this.timelineEditor.scrubNormTime);
    this._selectJoint(this.selectedSocketName);
    this._toast(
      mode === 'rig'
        ? (this._isBuildingNow?.() ? 'Rig mode: editing building parts and rest rig.' : 'Rig mode: you are editing the REST pose.')
        : 'Pose mode: moving a joint writes keyframes.'
    );
  },

  /** Bottom panel: keyframe sheet in Pose mode, part list in Rig mode, nothing in the arena. */
  _applyBottomPanel() {
    const qs = (s) => this.rootContainer.querySelector(s);
    const arena = this.view === 'arena';
    qs('#st-timeline-mount').classList.toggle('hidden', arena || this.editMode === 'rig');
    qs('#st-rig-mount').classList.toggle('hidden', arena || this.editMode !== 'rig');
  },

  _showView(view) {
    const qs = (s) => this.rootContainer.querySelector(s);
    this.view = view;
    const arena = view === 'arena';
    qs('#st-mode-arena').className = arena ? TAB_ON : TAB_OFF;
    qs('#st-mode-rig').className = arena ? TAB_OFF : TAB_ON;
    qs('#st-left-panel').classList.toggle('hidden', arena);
    qs('#st-arena-toolbar').classList.toggle('hidden', !arena);
    this.studioPedestalGroup.visible = !arena;
    this.sandboxArena.setVisible(arena);

    if (arena) {
      this.timelineEditor.forcePause();
      this._restoreColorPreview();
      this.gizmoController.detach();
      qs('#st-inspector-mount').classList.add('hidden');
      this.gizmoController.snapToRtsGameView(26, new THREE.Vector3(0, 0, 0));
    } else {
      if (this._isBuildingNow?.()) this._frameBuildingCamera?.();
      else this.gizmoController.snapToCloseupView();
      this._selectJoint(this.selectedSocketName);
    }
    this._applyBottomPanel();
    this._refreshSkeletonHelper?.();
    qs('#st-gizmo-tools').classList.toggle('hidden', arena);
    setTimeout(() => this._resizeHandler(), 20);
  },

  /** The working data object was replaced (Restart All / Import). */
  _rebindData() {
    const data = this.unitsData;
    this.modelFactory.visualsData = data;
    this.sandboxArena.setData(data);
    this.timelineEditor.animations = data.animations;
    if (!data.units[this.currentUnitId]) this.currentUnitId = Object.keys(data.units)[0];
    const unitRace = this._raceOf(this.currentUnitId);
    if (unitRace && this._factions().includes(unitRace)) {
      this.currentFaction = unitRace;
    }
    for (const u of Object.values(data.units)) restow(data, u);

    const qs = (s) => this.rootContainer.querySelector(s);
    this._refreshFactionList();
    this._refreshUnitList();
    this._renderArenaLists();

    this.timelineEditor.selectedEventIdx = null;
    this._updateHealthBadge();
    this._spawnStudioUnit();
  },

  _bindSidebarControls() {
    const qs = (sel) => this.rootContainer.querySelector(sel);

    qs('#st-mode-rig').addEventListener('click', () => this._showView('studio'));
    qs('#st-mode-arena').addEventListener('click', () => this._showView('arena'));
    qs("#st-tab-units")?.addEventListener("click", () => this._switchEntityCategory("units"));
    qs("#st-tab-heroes")?.addEventListener("click", () => this._switchEntityCategory("heroes"));
    qs("#st-tab-buildings")?.addEventListener("click", () => this._switchEntityCategory("buildings"));
    qs("#st-btn-open-units-lab")?.addEventListener("click", () => {
      this._flushCurrentCategory();
      if (this.onOpenUnitsBuildingsLab) {
        const bId = this.entityCategory === "buildings" ? this.currentUnitId : (this._lastBuildingId || undefined);
        const tab = this.entityCategory === "buildings" ? "buildings" : "units";
        this.onOpenUnitsBuildingsLab({
          initialTab: tab,
          initialRace: this.currentFaction,
          initialUnitId: tab === "units" ? this.currentUnitId : undefined,
          initialBuildingId: bId
        });
      }
    });
    qs('#st-btn-open-heroes')?.addEventListener('click', () => {
      this._flushCurrentCategory();
      if (this.onOpenHallOfHeroes) this.onOpenHallOfHeroes();
    });

    qs('#st-unit-select').addEventListener('change', (e) => {
      this.currentUnitId = e.target.value;
      this.currentLoadout = MAIN_LOADOUT;
      this.selectedPartIds?.clear?.();
      this._hiddenPartIds?.clear?.();
      this._renamingPartId = null;
      this._lastClickedPartId = null;
      this._multiDragSnapshot = null;
      this._rigTargetParentId = undefined;
      this._rigRightTab = 'add';
      this.selectedSocketName = 'torso';
      const race = this._raceOf(this.currentUnitId);
      if (race && this._factions().includes(race)) { this.currentFaction = race; qs('#st-faction-select').value = race; }
      this._spawnStudioUnit();
    });
    qs('#st-btn-del-unit')?.addEventListener('click', () => {
      if (this.unitsData.units?.[this.currentUnitId]?.importInfo) {
        this._deleteImportedUnit(this.currentUnitId);
      }
    });
    qs('#st-btn-del-base')?.addEventListener('click', () => {
      const baseId = qs('#st-base-char-select')?.value;
      if (baseId && this.unitsData.units?.[baseId]?.importInfo) {
        this._deleteImportedUnit(baseId);
      }
    });
    qs('#st-base-char-select')?.addEventListener('change', (e) => {
      const wanted = e.target.value;
      if (!wanted || !this.ubStateManager || this.entityCategory !== 'units') return;
      this._beginEdit('rebase');
      this.ubStateManager.unitsVisualsData = this.unitStateManager.data;
      const res = this.ubStateManager.rebaseUnit(this.currentUnitId, wanted);
      if (!res.ok) {
        this._toast(res.reason || 'Could not switch base character');
        this._refreshBaseCharControl();
        return;
      }
      const uVis = this.ubStateManager.unitsVisualsData?.units?.[this.currentUnitId];
      const newBaseVis = this.ubStateManager._baseVisual?.(wanted) || this.ubStateManager.unitsVisualsData?.units?.[wanted];
      if (uVis && newBaseVis) {
        if (newBaseVis.type === 'skinned_3d' && newBaseVis.skeleton && newBaseVis.skinnedMesh) {
          // reference the base's skeleton/mesh instead of copying them into every unit
          setSkinnedBase(this.ubStateManager.unitsVisualsData, this.currentUnitId, wanted);
          if (newBaseVis.locomotionAnim) uVis.locomotionAnim = newBaseVis.locomotionAnim;
          for (const [slot, cfg] of Object.entries(uVis.equipment || {})) {
            if (cfg?.baseDress || /worn_(tunic|trousers|shoes)/.test(cfg?.prefab || '')) {
              delete uVis.equipment[slot];
            }
          }
        } else if (uVis.type === 'skinned_3d') {
          clearSkinnedBase(this.ubStateManager.unitsVisualsData, this.currentUnitId);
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
    });
    qs('#st-faction-select').addEventListener('change', (e) => {
      this.currentFaction = e.target.value;
      this._refreshUnitList();
      this._spawnStudioUnit();
    });
    qs('#st-team-select').addEventListener('change', (e) => { this.currentTeamId = Number(e.target.value) || 1; this._spawnStudioUnit(); });
    qs('#st-banner-toggle').addEventListener('change', (e) => { this.isBannerCarrier = e.target.checked; this._spawnStudioUnit(); });

    qs('#st-gizmo-tools').addEventListener('click', (e) => {
      if (e.target.closest('#st-toggle-bones')) {
        this._toggleBonesOverlay?.();
        return;
      }
      const b = e.target.closest('.st-gt');
      if (b) this._setGizmoModeChecked(b.dataset.gizmo);
    });
    this.gizmoController.transformControls.addEventListener('mode-changed', () => this._syncGizmoTools());
    this._syncGizmoTools();
    const rigMount = qs('#st-rig-mount');
    const clearDropHighlights = () => {
      rigMount.querySelectorAll('.st-drop-hover').forEach((el) => el.classList.remove('st-drop-hover', 'ring-1', 'ring-sky-400', 'bg-sky-500/15'));
    };
    rigMount.addEventListener('click', (e) => {
      if (e.target.closest('[data-part-rename-input]')) return;
      if (e.target.closest('#st-rig-collapse')) { this._toggleRigPanelCollapse(); return; }
      const tabBtn = e.target.closest('[data-rig-tab]');
      if (tabBtn) { this._setRigRightTab(tabBtn.dataset.rigTab); return; }
      if (e.target.closest('[data-rig-back-add]')) { this._setRigRightTab('add'); return; }
      const addSubBtn = e.target.closest('[data-rig-add-sub]');
      if (addSubBtn) { this._setRigAddSubTab(addSubBtn.dataset.rigAddSub); return; }
      const impSubBtn = e.target.closest('[data-rig-imp-sub]');
      if (impSubBtn) { this._setRigImportSubTab(impSubBtn.dataset.rigImpSub); return; }
      const primBtn = e.target.closest('[data-add-primitive]');
      if (primBtn) { this._addPrimitivePart(primBtn.dataset.addPrimitive); return; }
      if (e.target.closest('#st-rig-imp-pick')) { rigMount.querySelector('#st-part-glb')?.click(); return; }
      const detBtn = e.target.closest('[data-rig-imp-detail]');
      if (detBtn) {
        const st = this._getRigImportState();
        st.detail = detBtn.dataset.rigImpDetail;
        st.custom = '';
        this._renderRigPanel();
        return;
      }
      if (e.target.closest('#st-rig-imp-go')) {
        this._importPartGlb(this._getRigImportState().file);
        return;
      }
      const libCatBtn = e.target.closest('[data-lib-cat]');
      if (libCatBtn) {
        this._rigLibCategoryFilter = libCatBtn.dataset.libCat || 'All';
        this._renderRigPanel();
        return;
      }
      const catDel = e.target.closest('[data-lib-cat-del]');
      if (catDel) {
        const c = catDel.dataset.libCatDel;
        deleteGlbCategory(c);
        this._rigLibCategoryFilter = 'All';
        this._renderRigPanel();
        return;
      }
      const libDelBtn = e.target.closest('[data-lib-del]');
      if (libDelBtn) {
        this._deleteLibraryGlbItem(libDelBtn.dataset.libDel);
        return;
      }
      const libAddBtn = e.target.closest('[data-lib-add]');
      if (libAddBtn) {
        this._addLibraryGlbPart(libAddBtn.dataset.libAdd);
        return;
      }
      const toggleBtn = e.target.closest('[data-outliner-toggle]');
      if (toggleBtn) { this._toggleOutlinerNode(toggleBtn.dataset.outlinerToggle); return; }
      const eyeBtn = e.target.closest('[data-part-eye]');
      if (eyeBtn) { this._togglePartEye(eyeBtn.dataset.partEye); return; }
      const delBtn = e.target.closest('[data-part-delete]');
      if (delBtn) { this._deletePart(delBtn.dataset.partDelete); return; }
      const partBtn = e.target.closest('[data-part-select]');
      if (partBtn) {
        const pid = partBtn.dataset.partSelect;
        const now = performance.now();
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey && this._lastPartTap?.id === pid && now - this._lastPartTap.time < 420) {
          this._lastPartTap = null;
          this._startRenamePart(pid);
          return;
        }
        this._lastPartTap = (!e.ctrlKey && !e.metaKey && !e.shiftKey) ? { id: pid, time: now } : null;
        this._selectOutlinerPart(pid, {
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey
        });
        return;
      }
      const b = e.target.closest('.rig-part');
      if (b) {
        this.selectedPartIds?.clear?.();
        this._lastClickedPartId = null;
        this._multiDragSnapshot = null;
        if (this._isBuildingNow?.()) this._rigRightTab = 'data';
        this._selectJoint(b.dataset.joint);
        this._renderRigPanel();
        return;
      }
      const add = e.target.closest('[data-part-add]');
      if (add && !add.disabled) { this._addPart(add.dataset.partAdd); return; }
      if (e.target.closest('[data-part-import]')) { rigMount.querySelector('#st-part-glb')?.click(); return; }
      if (e.target.closest('[data-multi-enable]')) { this._setMultiPartsEnabled(true); return; }
      if (e.target.closest('[data-multi-disable]')) { this._setMultiPartsEnabled(false); return; }
      if (e.target.closest('[data-multi-delete]')) { this._deleteSelectedParts(); return; }
      if (e.target.closest('[data-multi-apply-levels]')) {
        const minEl = rigMount.querySelector('#st-multi-min-lv');
        const maxEl = rigMount.querySelector('#st-multi-max-lv');
        this._setMultiPartsLevels(minEl?.value ?? '', maxEl?.value ?? '');
      }
    });
    rigMount.addEventListener('dblclick', (e) => {
      const partBtn = e.target.closest('[data-part-select]');
      if (partBtn) this._startRenamePart(partBtn.dataset.partSelect);
    });
    rigMount.addEventListener('keydown', (e) => {
      const inp = e.target.closest('[data-part-rename-input]');
      if (!inp) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        inp.dataset.renameHandled = '1';
        this._commitRenamePart(inp.dataset.partRenameInput, inp.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        inp.dataset.renameHandled = '1';
        this._renamingPartId = null;
        this._renderRigPanel();
      }
    });
    rigMount.addEventListener('focusout', (e) => {
      const inp = e.target.closest('[data-part-rename-input]');
      if (!inp || inp.dataset.renameHandled === '1') return;
      if (this._renamingPartId === inp.dataset.partRenameInput) {
        this._commitRenamePart(inp.dataset.partRenameInput, inp.value);
      }
    });
    rigMount.addEventListener('input', (e) => {
      const tr = e.target.closest('[data-rig-tr]');
      if (tr) {
        this._applyRigTransformInput(tr.dataset.rigTr, Number(tr.dataset.axis), tr.value);
        return;
      }
      if (e.target.id === 'st-rig-prim-color') {
        this._rigPrimitiveColor = e.target.value;
        return;
      }
      if (e.target.closest('[data-part-color]')) {
        this._setPartColor(e.target.value);
        return;
      }
      if (e.target.id === 'st-rig-imp-name') { this._getRigImportState().name = e.target.value; return; }
      if (e.target.id === 'st-rig-imp-size') { this._getRigImportState().fitSize = e.target.value; return; }
      if (e.target.id === 'st-rig-imp-new-cat') { this._getRigImportState().newCategory = e.target.value; return; }
      if (e.target.id === 'st-rig-imp-custom') { this._getRigImportState().custom = e.target.value; }
    });
    rigMount.addEventListener('change', (e) => {
      if (e.target.id === 'st-part-glb') {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) {
          const st = this._getRigImportState();
          st.file = file;
          if (!st.name) st.name = file.name.replace(/\.[^.]+$/, '');
          this._renderRigPanel();
        }
        return;
      }
      if (e.target.matches('[data-rig-target-parent]')) {
        this._rigTargetParentId = e.target.value || null;
        return;
      }
      if (e.target.id === 'st-rig-imp-category') {
        const st = this._getRigImportState();
        if (e.target.value === '__new__') {
          st.newCategory = '';
          rigMount.querySelector('#st-rig-imp-new-cat')?.focus();
        } else {
          st.category = e.target.value || 'General';
          st.newCategory = '';
        }
        return;
      }
      if (e.target.id === 'st-rig-imp-custom') {
        this._getRigImportState().custom = e.target.value;
        this._renderRigPanel();
        return;
      }
      if (e.target.id === 'st-rig-prim-color') {
        this._rigPrimitiveColor = e.target.value;
        return;
      }
      if (e.target.closest('[data-part-color]')) {
        this._setPartColor(e.target.value);
        return;
      }
      if (e.target.id === 'st-rig-bld-lv-select') {
        this.buildingPreviewLevel = Number(e.target.value) || 1;
        this._spawnStudioUnit();
        this._renderRigPanel();
        this._renderGearPanel();
        this._actionListMemo = null;
        this.timelineEditor?.refresh?.();
        return;
      }
      const en = e.target.closest('[data-part-enabled]');
      if (en) { this._setPartEnabledById(en.dataset.partEnabled, en.checked); return; }
      const f = e.target.closest('[data-part-field]');
      if (f) this._setPartField(f.dataset.partField, f.type === 'checkbox' ? f.checked : f.value);
    });
    rigMount.addEventListener('dragstart', (e) => {
      const dragRow = e.target.closest('[data-part-drag]');
      if (!dragRow) return;
      this._draggingPartId = dragRow.dataset.partDrag;
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', this._draggingPartId);
      }
    });
    rigMount.addEventListener('dragover', (e) => {
      const dropEl = e.target.closest('[data-part-drop]');
      if (!dropEl || !this._draggingPartId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      clearDropHighlights();
      dropEl.classList.add('st-drop-hover', 'ring-1', 'ring-sky-400', 'bg-sky-500/15');
    });
    rigMount.addEventListener('dragleave', (e) => {
      const dropEl = e.target.closest('[data-part-drop]');
      if (dropEl && !dropEl.contains(e.relatedTarget)) {
        dropEl.classList.remove('st-drop-hover', 'ring-1', 'ring-sky-400', 'bg-sky-500/15');
      }
    });
    rigMount.addEventListener('drop', (e) => {
      const dropEl = e.target.closest('[data-part-drop]');
      clearDropHighlights();
      const movingId = this._draggingPartId || e.dataTransfer?.getData('text/plain') || null;
      this._draggingPartId = null;
      if (!dropEl || !movingId) return;
      e.preventDefault();
      const rawTarget = dropEl.dataset.partDrop;
      this._reparentPart(movingId, rawTarget === 'torso' ? null : rawTarget);
    });
    rigMount.addEventListener('dragend', () => {
      this._draggingPartId = null;
      clearDropHighlights();
    });
    qs('#st-edit-pose').addEventListener('click', () => this._setEditMode('pose'));
    qs('#st-edit-rig').addEventListener('click', () => this._setEditMode('rig'));


    const hand = this.rootContainer.querySelector('#insp-hand');
    const handSide = () => hand.dataset.side;
    hand.querySelector('#hand-curl').addEventListener('input', (e) => this._setCurl(handSide(), 'fingers', Number(e.target.value) / 100));
    hand.querySelector('#hand-thumb').addEventListener('input', (e) => this._setCurl(handSide(), 'thumb', Number(e.target.value) / 100));
    for (const [id, v] of [['hand-open', 0], ['hand-relax', 0.3], ['hand-fist', 1]]) {
      hand.querySelector('#' + id).addEventListener('click', () => { this._setCurl(handSide(), 'fingers', v); this._setCurl(handSide(), 'thumb', v * 0.8); });
    }

    const gear = this.rootContainer.querySelector('#insp-gear');
    gear.addEventListener('click', (e) => {
      if (e.target.closest('#btn-select-arrow-socket')) {
        this._selectJoint("arrow_socket", { fit: false });
        return;
      }
      if (e.target.closest('#btn-select-bowstring')) {
        this.gizmoController.setGizmoMode("translate");
        this._selectJoint("bowstring_mid", { fit: false });
        return;
      }
      const presetBtn = e.target.closest('.arrow-preset');
      if (presetBtn) {
        this._beginEdit('arrow-config');
        const ac = this._ensureArrowConfig();
        ac.shaftHex = presetBtn.dataset.shaft || "#f8fafc";
        ac.headHex = presetBtn.dataset.head || "#ffffff";
        ac.fletchHex = presetBtn.dataset.fletch || "#e2e8f0";
        this.stateManager.scheduleSave();
        this._spawnStudioUnit();
        this._renderGearPanel();
        return;
      }
      const delImp = e.target.closest('.gear-del-imp');
      if (delImp && delImp.dataset.delPrefab) {
        e.stopPropagation();
        this._deleteImportedGear(delImp.dataset.delPrefab);
        return;
      }
      const pick = e.target.closest('.gear-pick'), fit = e.target.closest('.gear-grip');
      if (e.target.closest('#loadout-new')) { this._newLoadout(); return; }
      if (e.target.closest('#loadout-stow')) { this._autoStow(); return; }
      if (e.target.closest('#loadout-del')) { this._deleteLoadout(); return; }
      const tabBtn = e.target.closest('.loadout-tab');
      if (tabBtn) { this._setLoadout(tabBtn.dataset.loadout); return; }
      if (pick) { this._selectJoint(pick.dataset.joint); this._openGearGallery?.(pick.dataset.joint); }
      else if (fit && !fit.disabled) this._selectJoint(fit.dataset.joint, { fit: true });
    });
    gear.addEventListener('input', (e) => {
      const id = e.target.id;
      if (id === 'arrow-len-range' || id === 'arrow-col-shaft' || id === 'arrow-col-head' || id === 'arrow-col-fletch') {
        this._beginEdit('arrow-config');
        const ac = this._ensureArrowConfig();
        if (id === 'arrow-len-range') ac.length = parseFloat(e.target.value) || 0.68;
        if (id === 'arrow-col-shaft') ac.shaftHex = e.target.value;
        if (id === 'arrow-col-head') ac.headHex = e.target.value;
        if (id === 'arrow-col-fletch') ac.fletchHex = e.target.value;
        this.stateManager.scheduleSave();
        this._refreshStudioArrowPreview();
      }
    });
    gear.addEventListener('change', (e) => {
      if (e.target.id === 'arrow-preview-toggle') {
        this._showArrowPreviewForce = e.target.checked;
        this._refreshStudioArrowPreview();
        return;
      }
      if (e.target.id === 'arrow-quiver-sel') {
        this._equipSlot("quiver_back", e.target.value);
        return;
      }
      if (e.target.id === 'arrow-style-sel' || e.target.id === 'arrow-len-range' || e.target.id === 'arrow-col-shaft' || e.target.id === 'arrow-col-head' || e.target.id === 'arrow-col-fletch') {
        this._beginEdit('arrow-config');
        const ac = this._ensureArrowConfig();
        if (e.target.id === 'arrow-style-sel') {
          ac.style = e.target.value;
          const STYLE_PALETTES = {
            bodkin: { shaftHex: "#f8fafc", headHex: "#cbd5e1", fletchHex: "#ffffff" },
            broadhead: { shaftHex: "#d97706", headHex: "#e2e8f0", fletchHex: "#ef4444" },
            needle: { shaftHex: "#334155", headHex: "#38bdf8", fletchHex: "#bae6fd" },
            royal: { shaftHex: "#fefce8", headHex: "#facc15", fletchHex: "#fde047" }
          };
          const pal = STYLE_PALETTES[ac.style];
          if (pal) {
            ac.shaftHex = pal.shaftHex;
            ac.headHex = pal.headHex;
            ac.fletchHex = pal.fletchHex;
          }
        }
        this.stateManager.scheduleSave();
        this._spawnStudioUnit();
        this._renderGearPanel();
        return;
      }
      if (e.target.id === 'loadout-sel') { this._setLoadout(e.target.value); return; }
      const typeSel = e.target.closest('.gear-type');
      if (typeSel) {
        if (typeSel.value) { this._beginEdit('weapon type'); this.unitsData.prefabs[typeSel.dataset.prefab].weaponType = typeSel.value; this.stateManager.scheduleSave(); this._renderGearPanel(); this.timelineEditor?.refreshClipList(); }
        return;
      }
      const toolBox = e.target.closest('.gear-tool');
      const toolType = e.target.closest('.gear-tool-type');
      if (toolBox || toolType) {
        const el = toolBox || toolType;
        const pf = this.unitsData.prefabs[el.dataset.prefab];
        if (!pf) return;
        this._beginEdit('work tool');
        if (toolType) pf.miningType = toolType.value;
        else if (el.dataset.tool === 'workTool') { if (el.checked) pf.workTool = true; else delete pf.workTool; }
        else if (el.checked) pf.miningType = pf.miningType || 'wood'; else delete pf.miningType;
        this.stateManager.scheduleSave();
        this._renderGearPanel();
        return;
      }
      const sel = e.target.closest('.gear-sel');
      if (sel) this._equipSlot(sel.dataset.joint, sel.value);
    });

    
    const iconsPanelEl = this.rootContainer.querySelector('#insp-icons');
    if (iconsPanelEl) {
      iconsPanelEl.addEventListener('click', (e) => {
        if (e.target.closest('#st-btn-capture-hero-pose')) {
          const dataUrl = this._captureCurrentPosedUnitDataUrl({ transparent: true });
          if (dataUrl) {
            this.heroStateManager.setHeroPortrait(this.currentUnitId, dataUrl);
            this._renderIconsPanel();
            this._toast('Captured posed Hero portrait!');
          }
          return;
        }
        if (e.target.closest('#st-btn-capture-recruit')) {
          const dataUrl = this._captureCurrentPosedUnitDataUrl({ transparent: Boolean(this._iconsCaptureTransparent) });
          if (dataUrl && this.ubStateManager) {
            this.ubStateManager.setUnitPortraits(this.currentUnitId, { recruitPortraitUrl: dataUrl });
            this._renderIconsPanel();
            this._toast('Captured posed 3D portrait for Building Recruitment!');
          }
          return;
        }
        if (e.target.closest('#st-btn-capture-squad')) {
          const dataUrl = this._captureCurrentPosedUnitDataUrl({ transparent: Boolean(this._iconsCaptureTransparent) });
          if (dataUrl && this.ubStateManager) {
            this.ubStateManager.setUnitPortraits(this.currentUnitId, { squadCardIconUrl: dataUrl });
            this._renderIconsPanel();
            this._toast('Captured posed 3D icon for Multi-Squad Selection Bar!');
          }
          return;
        }
        if (e.target.closest('#st-btn-clear-recruit')) {
          this.ubStateManager?.setUnitPortraits(this.currentUnitId, { recruitPortraitUrl: '' });
          this._renderIconsPanel();
          return;
        }
        if (e.target.closest('#st-btn-clear-squad')) {
          this.ubStateManager?.setUnitPortraits(this.currentUnitId, { squadCardIconUrl: '' });
          this._renderIconsPanel();
          return;
        }
        if (e.target.closest('#st-btn-upload-recruit')) {
          iconsPanelEl.querySelector('#st-input-upload-recruit')?.click();
          return;
        }
        if (e.target.closest('#st-btn-upload-squad')) {
          iconsPanelEl.querySelector('#st-input-upload-squad')?.click();
          return;
        }
        if (e.target.closest('#st-btn-upload-placeholder')) {
          iconsPanelEl.querySelector('#st-input-upload-placeholder')?.click();
          return;
        }
      });

      iconsPanelEl.addEventListener('change', (e) => {
        if (e.target.id === 'st-chk-icons-transparent') {
          this._iconsCaptureTransparent = Boolean(e.target.checked);
          return;
        }
        if (e.target.id === 'st-select-recruit-icon') {
          this.ubStateManager?.setUnitPortraits(this.currentUnitId, {
            recruitIconKey: e.target.value,
            recruitPortraitUrl: ''
          });
          this._renderIconsPanel();
          return;
        }
        if (e.target.id === 'st-select-squad-icon') {
          this.ubStateManager?.setUnitPortraits(this.currentUnitId, {
            squadCardIconKey: e.target.value,
            squadCardIconUrl: ''
          });
          this._renderIconsPanel();
          return;
        }
        if (e.target.id === 'st-select-placeholder-icon') {
          const val = e.target.value;
          const customEntry = (this.ubStateManager?.unitStatsData?.customPlaceholderIcons || []).find((c) => c.id === val);
          this.ubStateManager?.setUnitPortraits(this.currentUnitId, {
            placeholderIconKey: val,
            placeholderIconUrl: customEntry ? customEntry.dataUrl : ''
          });
          this._spawnStudioUnit();
          this._renderIconsPanel();
          return;
        }
        if (e.target.id === 'st-input-upload-recruit') {
          const file = e.target.files?.[0];
          if (!file || typeof FileReader === 'undefined') return;
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === 'string') {
              this.ubStateManager?.setUnitPortraits(this.currentUnitId, { recruitPortraitUrl: reader.result });
              this._renderIconsPanel();
            }
          };
          reader.readAsDataURL(file);
          return;
        }
        if (e.target.id === 'st-input-upload-squad') {
          const file = e.target.files?.[0];
          if (!file || typeof FileReader === 'undefined') return;
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === 'string') {
              this.ubStateManager?.setUnitPortraits(this.currentUnitId, { squadCardIconUrl: reader.result });
              this._renderIconsPanel();
            }
          };
          reader.readAsDataURL(file);
          return;
        }
        if (e.target.id === 'st-input-upload-placeholder') {
          const file = e.target.files?.[0];
          if (!file || typeof FileReader === 'undefined') return;
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === 'string') {
              const cleanName = file.name.replace(/.[^.]+$/, '').slice(0, 18) || 'Custom Symbol';
              const newId = this.ubStateManager?.addCustomPlaceholderIcon({ label: cleanName, dataUrl: reader.result });
              const resolvedId = typeof newId === 'object' && newId ? newId.id : newId;
              if (resolvedId) {
                this.ubStateManager?.setUnitPortraits(this.currentUnitId, {
                  placeholderIconKey: resolvedId,
                  placeholderIconUrl: reader.result
                });
                this._spawnStudioUnit();
                this._renderIconsPanel();
              }
            }
          };
          reader.readAsDataURL(file);
        }
      });
    }

    qs('#st-btn-health').addEventListener('click', () => this._openHealth());
    qs('#st-btn-portraits').addEventListener('click', () => {
      if (this.entityCategory === 'units' && this.inspectorPanel) {
        this._renderIconsPanel?.();
        this.inspectorPanel.switchTab('icons');
        this._toast('Switched to 📸 Icons tab — pose the unit on the timeline and click Capture Pose!');
        return;
      }
      if (this.entityCategory === 'heroes') {
        const prevVis = this.modelFactory.visualsData;
        this.modelFactory.visualsData = this.unitsData;
        let dataUrl = '';
        const studio = createPortraitStudio(this.modelFactory, this.unitsData);
        try {
          const canvas = studio.render(this.currentUnitId, this.currentFaction, {
            size: 256,
            view: 'bust',
            angle: 'three_quarter',
            background: 'transparent'
          });
          dataUrl = canvas.toDataURL('image/png');
        } finally {
          studio.dispose();
          this.modelFactory.visualsData = prevVis;
        }
        this.heroStateManager.setHeroPortrait(this.currentUnitId, dataUrl);
        this._toast('Captured transparent portrait');
        return;
      }
      this._openPortraits();
    });
    qs('#st-modal').addEventListener('pointerdown', (e) => { if (e.target.id === 'st-modal') this._closeModal(); });
    qs('#st-btn-export-json').addEventListener('click', () => { this.stateManager.exportCustomJson(); this._toast(this.entityCategory === 'heroes' ? 'heroes_export.json downloaded' : 'units_export.json downloaded'); });

    const fileInput = qs('#st-import-file');
    qs('#st-btn-import-json').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      this._beginEdit('import');
      const res = this.stateManager.importJsonText(await file.text());
      if (!res.ok) { this._toast(res.error, 5000); return; }
      this._rebindData();
      this._flushCurrentCategory();
      this._toast(this.stateManager.notice || 'Imported', 4000);
    });

    qs('#st-btn-reset-all').addEventListener('click', () => {
      this._beginEdit('reset-all');
      if (!this.stateManager.resetToDefault()) return;
      this._rebindData();
      this._flushCurrentCategory();
      this._toast('Everything was reset to the shipped units.json');
    });

    qs('#st-btn-exit').addEventListener('click', () => {
      this._flushCurrentCategory();
      if (this.onExitStudio) {
        const currentLoadoutIdx = this.currentLoadout && this.currentLoadout !== 'main' ? 1 : 0;
        const currentAnim = this.timelineEditor?.activeBaseName || this._initialRequestedAnim || 'idle';
        this.onExitStudio({
          unitId: this.currentUnitId,
          raceId: this.currentFaction,
          anim: currentAnim,
          loadoutIdx: currentLoadoutIdx,
          loadoutId: this.currentLoadout || 'main'
        });
      } else {
        window.location.href = '/';
      }
    });

    this._bindArenaPanel();

    const factionSel = qs('#st-faction-select');
    factionSel.value = this.currentFaction;
  },

  _resetSelectedJoint() {
    const obj = this.gizmoController.selectedObject;
    if (!obj) return;
    this._beginEdit('pose');
    if (this.gizmoController.gizmoTargetType === 'weapon_grip') {
      const eq = this._eq()[this.selectedSocketName];
      const def = this.unitsData.prefabs[eq?.prefab];
      obj.position.set(...(def?.gripOffset || [0, 0, 0]));
      obj.rotation.set(...(def?.gripRotation || [0, 0, 0]));
      this._onPoseEdited();
      return;
    }
    if (this.editMode === 'rig') { this._toast('In Rig mode the pose IS the rest pose. Use Restart All to get the shipped rig back.'); return; }
    if (!this._poseEditable()) return;
    this._prepareEdit();
    const rest = this.currentUnitGroup.userData.restPoses[this.selectedSocketName];
    obj.position.set(...rest.pos);
    obj.rotation.set(...rest.rot);
    this._onPoseEdited();
  },

  // ================================================================== click a body part to select its joint

  _bindViewportPick() {
    const canvas = this.renderer.domElement;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let start = null;

    this._onPickDown = (e) => {
      start = { x: e.clientX, y: e.clientY, button: e.button, onGizmo: this.gizmoController.transformControls.axis !== null };
    };
    this._onPickUp = (e) => {
      const s = start;
      start = null;
      if (!s || s.button !== 0 || s.onGizmo || this.view !== 'studio' || !this.currentUnitGroup) return;
      if (this.gizmoController.isDragging || Math.hypot(e.clientX - s.x, e.clientY - s.y) > 5) return;   // a drag orbits the camera

      const rect = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, this.camera);
      const joints = new Set(Object.values(this.currentUnitGroup.userData.sockets));
      const attachedMap = this.currentUnitGroup.userData.attachedPrefabs || {};
      const prefabToSocket = new Map();
      for (const [sockName, pfGroup] of Object.entries(attachedMap)) {
        if (pfGroup) prefabToSocket.set(pfGroup, sockName);
      }
      const unitDef = this.unitsData?.units?.[this.currentUnitId];
      const isB = Boolean(unitDef?.isBuildingEntity);
      const hidden = new Set(isB ? (unitDef.hiddenJoints || []) : []);
      const partIds = new Set(isB ? (unitDef.parts || []).map((p) => p.id) : []);
      const isObjectVisible = (obj) => {
        for (let cur = obj; cur; cur = cur.parent) {
          if (cur.visible === false) return false;
          if (cur === this.currentUnitGroup) break;
        }
        return true;
      };
      let sawBlockedPart = false;

      for (const hit of raycaster.intersectObject(this.currentUnitGroup, true)) {
        if (!hit.object.isMesh || hit.object.name === 'selection_ring') continue;
        if (!isObjectVisible(hit.object)) continue;
        let p = hit.object;
        let clickedWeaponSocket = null;
        while (p && p !== this.currentUnitGroup) {
          if (prefabToSocket.has(p)) {
            clickedWeaponSocket = prefabToSocket.get(p);
            break;
          }
          p = p.parent;
        }
        const isFitEligibleSocket =
          clickedWeaponSocket === "weapon_socket_R" ||
          clickedWeaponSocket === "weapon_socket_L" ||
          clickedWeaponSocket === "quiver_back" ||
          clickedWeaponSocket === "hip_L" ||
          clickedWeaponSocket === "back_R" ||
          clickedWeaponSocket === "back_L";
        if (this.editMode === "rig" && isFitEligibleSocket) {
          this._selectJoint(clickedWeaponSocket, { fit: true });
          return;
        }
        if (hit.object.isSkinnedMesh && hit.face) {
          const geom = hit.object.geometry;
          const skIdx = geom?.attributes?.skinIndex;
          const skWt = geom?.attributes?.skinWeight;
          const skBones = hit.object.skeleton?.bones;
          if (skIdx && skWt && skBones?.length) {
            const totals = new Map();
            const verts = [hit.face.a, hit.face.b, hit.face.c];
            for (const vi of verts) {
              for (let k = 0; k < 4; k++) {
                const bIdx = skIdx.array[vi * 4 + k] | 0;
                const w = skWt.array[vi * 4 + k] || 0;
                if (w > 0 && skBones[bIdx]?.name) {
                  totals.set(skBones[bIdx].name, (totals.get(skBones[bIdx].name) || 0) + w);
                }
              }
            }
            let bestName = null;
            let bestW = 0;
            for (const [bName, wSum] of totals.entries()) {
              if (wSum > bestW && this.currentUnitGroup.userData.sockets?.[bName]) {
                bestW = wSum;
                bestName = bName;
              }
            }
            if (bestName) {
              this._selectJoint(bestName);
              return;
            }
          }
        }
        let o = hit.object;
        while (o && !joints.has(o)) o = o.parent;
        if (o) {
          if (isB && hidden.has(o.name)) continue;
          if (isB && this.editMode === 'pose' && partIds.has(o.name)) {
            if (this._poseLockedPartIds(unitDef).has(o.name)) { sawBlockedPart = true; continue; }
          } else if (isB && partIds.has(o.name)) {
            const clickedPart = (unitDef.parts || []).find((q) => q.id === o.name);
            if (clickedPart && (clickedPart.kind === 'group' || clickedPart.kind === 'model')) {
              this._rigTargetParentId = o.name;
            }
            this._rigRightTab = 'data';
            if (e.ctrlKey || e.metaKey) {
              this._toggleMultiPartSelect(o.name);
              return;
            }
          } else if (isB && this.editMode === 'rig') {
            this._rigRightTab = 'data';
          }
          this._selectJoint(o.name);
          return;
        }
      }
      if (sawBlockedPart) {
        this._toast('Fire points / exit point are fixed in Pose (move them in Rig).', 2200);
      }
    };
    canvas.addEventListener('pointerdown', this._onPickDown);
    canvas.addEventListener('pointerup', this._onPickUp);
  },

  // ================================================================== keyboard

  _bindKeyboard() {
    this._onKeyDown = (e) => {
      if (this.view !== 'studio' || e.altKey || e.metaKey) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      const inputType = tag === 'input' ? String(e.target?.type || 'text').toLowerCase() : '';
      const isFreeText =
        tag === 'textarea' ||
        Boolean(e.target?.isContentEditable) ||
        (tag === 'input' && /^(text|search|url|tel|email|password)$/.test(inputType));
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
      const tl = this.timelineEditor;

      const ctrl = e.ctrlKey && !e.shiftKey;
      const code = e.code;   // physical key: works with a Hebrew (or any other) keyboard layout

      if (e.ctrlKey && code === 'KeyS') {
        e.preventDefault();
        this.stateManager.saveDraft();
        this._toast('Draft saved');
        return;
      }

      if (!isFreeText && e.ctrlKey && (code === 'KeyY' || (code === 'KeyZ' && e.shiftKey))) {
        e.preventDefault();
        if (typing) e.target?.blur?.();
        this._redo();
        return;
      }
      if (!isFreeText && ctrl && code === 'KeyZ') {
        e.preventDefault();
        if (typing) e.target?.blur?.();
        this._undo();
        return;
      }
      if (typing) return;   // inside inputs keep browser text editing shortcuts and ignore single-key tools
      const rigParts = this.editMode === 'rig' && this._isBuildingNow?.();
      if (ctrl && code === 'KeyD') {
        e.preventDefault();   // the browser would bookmark the page
        if (rigParts) this._duplicateSelectedParts();
        return;
      }
      if (ctrl && code === 'KeyC') {
        if (rigParts) { e.preventDefault(); this._copySelectedParts(); return; }
        if (this.editMode === 'pose') {
          const n = tl.copyAtPlayhead();
          if (n) { e.preventDefault(); this._toast(`Copied ${n} keyframe${n === 1 ? '' : 's'}`); }
        }
        return;
      }
      if (ctrl && code === 'KeyV') {
        if (rigParts) { e.preventDefault(); this._pasteParts(); return; }
        if (this.editMode === 'pose' && this._keyGuard()) {
          e.preventDefault();
          this._prepareEdit();
          const n = tl.pasteAtPlayhead();
          this._toast(n ? `Pasted ${n} keyframe${n === 1 ? '' : 's'} at the playhead` : 'Nothing copied yet (Ctrl+C first).');
        }
        return;
      }
      if (e.ctrlKey) return;

      switch (code) {
        case 'Space':
          e.preventDefault();
          if (this.editMode === 'pose') tl.togglePlay();
          break;
        case 'ArrowLeft': if (this.editMode === 'pose') { e.preventDefault(); tl.step(-1, e.shiftKey); } break;
        case 'ArrowRight': if (this.editMode === 'pose') { e.preventDefault(); tl.step(1, e.shiftKey); } break;
        case 'Delete':
        case 'Backspace':
          if (this.editMode === 'pose') {
            if (code === 'Delete') { e.preventDefault(); tl.deleteSelection(); }
          } else if (this.editMode === 'rig' && this._isBuildingNow?.()) {
            e.preventDefault();
            this._deleteSelectedParts?.();
          }
          break;
        case 'Escape': if (this._modalOpen()) this._closeModal(); else tl.clearSelection(); break;
        case 'KeyW': this.gizmoController.setGizmoMode('translate'); break;
        case 'KeyR': this._setGizmoModeChecked('scale'); break;
        case 'KeyE': this.gizmoController.setGizmoMode('rotate'); break;
        case 'KeyB':
          if (!this._isBuildingNow?.()) this._toggleBonesOverlay?.();
          break;
        default: break;
      }
    };
    window.addEventListener('keydown', this._onKeyDown);
  },

  // ================================================================== frame loop

  _tickStudio(dt) {
    const tl = this.timelineEditor;
    const anim = this.currentAnimator;
    if (!tl || !anim || !tl.isPlaying) return;

    const kind = this._previewKind();
    if (kind === 'keys') {
      const prevT = tl.scrubNormTime;
      let t = prevT + (dt * tl.playbackSpeed) / Math.max(0.05, tl.getDuration());
      const wrapped = t >= 1;
      if (wrapped) t %= 1;
      tl.syncPlayhead(t);
      this._applyPoseAt(t);
      const base = this._base();
      if (base.startsWith("spell_") && ((prevT < 0.44 && t >= 0.44) || (wrapped && prevT < 0.44))) {
        const spellId = base.replace(/^spell_/, "");
        const spDef = findSpellDef(this.heroStateManager?.data, spellId);
        spawn3DSpellEffect({
          fxGroup: this.studioSpellFxGroup,
          activeFxPulses: this.studioFxPulses,
          activeProjectiles: this.studioProjectiles,
          spellId,
          vfxStyle: spDef?.vfxStyle || null,
          fromPos: new THREE.Vector3(0, 1.15, 0.25),
          toPos: new THREE.Vector3(0, 0.1, spDef?.targetMode === "self" || spDef?.targetMode === "self_aoe" ? 0 : 2.6),
          radiusScale: 3.0,
          isPreview: true
        });
      }
    } else if (kind === 'procedural') {
      anim.update(dt * tl.playbackSpeed);
      tl.syncPlayhead(anim.lowerLayer.normTime);
      this.inspectorPanel.syncUI();
    }
  },

  _startLoop() {
    this._running = true;
    this._lastTime = performance.now();
    const frame = (now) => {
      if (!this._running) return;
      this._raf = requestAnimationFrame(frame);
      const dt = Math.min((now - this._lastTime) / 1000, 0.1);
      this._lastTime = now;

      this.gizmoController.update();
      if (this.view === 'studio') {
        this._tickStudio(dt);
        for (let i = this.studioProjectiles.length - 1; i >= 0; i--) {
          const p = this.studioProjectiles[i];
          p.age += dt;
          if (p.age < 0) continue;
          const u = Math.min(1, p.age / p.duration);
          p.mesh.position.lerpVectors(p.start, p.end, u);
          p.mesh.position.y += Math.sin(u * Math.PI) * p.arcHeight;
          if (u >= 1) {
            if (typeof p.onArrival === 'function') p.onArrival();
            this.studioSpellFxGroup.remove(p.mesh);
            this.studioProjectiles.splice(i, 1);
          }
        }
        for (let i = this.studioFxPulses.length - 1; i >= 0; i--) {
          const fx = this.studioFxPulses[i];
          fx.age += dt;
          if (fx.age < 0) continue;
          if (fx.age >= fx.maxAge) {
            this.studioSpellFxGroup.remove(fx.mesh);
            this.studioFxPulses.splice(i, 1);
          } else {
            const u = fx.age / fx.maxAge;
            if (typeof fx.customUpdate === 'function') {
              fx.customUpdate(fx, dt, u);
            } else if (fx.isRisingHealRing) {
              fx.mesh.position.y += dt * (fx.riseSpeed || 1.35);
              if (fx.mat) fx.mat.opacity = (1 - u) * 0.88;
            } else {
              const s = 1 + u * 1.6;
              fx.mesh.scale.set(s, s, s);
              if (fx.mat) fx.mat.opacity = (1 - u) * 0.88;
            }
          }
        }
        if (this._arrowPreviewGroup) {
          const arrowMesh = this._arrowPreviewGroup.getObjectByName("studio_arrow_mesh");
          if (arrowMesh) arrowMesh.rotation.y += dt * 0.85;
        }
      } else {
        this.sandboxArena.update(dt, this.camera);
        const el = this.rootContainer.querySelector('#st-arena-metrics');
        if (el) {
          const s = this.sandboxArena.getDpsSummary();
          el.textContent = `Time: ${s.elapsed}s | Team 1 DPS: ${s.team1Dps} | Team 2 DPS: ${s.team2Dps}`;
        }
      }
      this.renderer.render(this.scene, this.camera);
    };
    this._raf = requestAnimationFrame(frame);
  },

  _flushCurrentCategory() {
    this.stateManager?.flush?.();
    if (this.entityCategory === 'heroes' && this.heroStateManager) {
      this.heroStateManager.syncFromStudioView();
      this.heroStateManager.saveDraft();
    } else if (this.ubStateManager && this.unitStateManager?.data) {
      this.ubStateManager.unitsVisualsData = this.unitStateManager.data;
      this.ubStateManager.saveAll();
    }
  },

  destroy() {
    this._running = false;
    cancelAnimationFrame(this._raf);
    clearTimeout(this._toastTimer);
    window.removeEventListener('keydown', this._onKeyDown);
    this.renderer?.domElement?.removeEventListener('pointerdown', this._onPickDown);
    this.renderer?.domElement?.removeEventListener('pointerup', this._onPickUp);
    const cv = this.renderer?.domElement;
    cv?.removeEventListener('pointerdown', this._onArenaDown, true);
    cv?.removeEventListener('pointermove', this._onArenaMove);
    cv?.removeEventListener('pointerup', this._onArenaUp);
    cv?.removeEventListener('pointercancel', this._onArenaUp);
    window.removeEventListener('resize', this._resizeHandler);
    this._resizeObserver?.disconnect();

    this._persistUi?.destroy();
    this._persistUi = null;
    this._unsubUnitState?.();
    this._unsubUnitState = null;
    this._unsubRegistry?.();
    this._unsubRegistry = null;
    if (typeof window !== 'undefined' && this._onStorageSync) {
      window.removeEventListener('storage', this._onStorageSync);
      this._onStorageSync = null;
    }
    this._flushCurrentCategory();
    if (this._ownsUnitStateManager) this.unitStateManager?.destroy();
    else this.unitStateManager?.flush?.();
    if (this._ownsHeroStateManager) this.heroStateManager?.destroy();
    else this.heroStateManager?.flush?.();

    try { modelProvider.refreshFromRegistry?.(); } catch (_) {} // back to the registry state (a draft building preview may have pointed the shared factory at this lab's copy)
    this.timelineEditor?.destroy();
    this.sandboxArena?.dispose();
    this.gizmoController?.dispose();
    this._clearBuildingFootprintDisplay?.();
    this._clearSkeletonHelper?.();
    if (this._multiPivot?.parent) this._multiPivot.parent.remove(this._multiPivot);
    if (this.currentUnitGroup) disposeVisual(this.currentUnitGroup);
    this.renderer?.dispose();
    this.renderer?.domElement?.remove();
    this.rootContainer.innerHTML = '';
  },
};
