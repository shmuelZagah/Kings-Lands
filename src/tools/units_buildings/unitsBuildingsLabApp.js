/**
 * Kings Lands — Units & Buildings Lab Application (`Units & Buildings Lab`)
 * (src/tools/units_buildings/unitsBuildingsLabApp.js)
 *
 * 100% English UI with:
 * - `Units` tab:
 *   - Clean base character creation (`+ Create Base Unit`) + `Duplicate Selected Unit` (Fix 1)
 *   - Single toggle formation buttons (`Square ↔ Wedge`, `Square ↔ Shield Wall`, etc.) (Fix 2)
 *   - Vision Range (`visionRangeMeters`) (Fix 3)
 *   - Weapon Sets (Hand Weapons ONLY) vs. Visual Appearance (Cosmetic Helmet/Armor/Cape) (Fix 4)
 *   - 3D Mount Dropdown (`None`, `Warhorse`, `Dire Wolf`, `War Chameleon`) (Fix 5)
 *   - Live 1v1 / Squad DPS Duel Simulator in the viewport!
 *   - Contextual jump to Animation Lab (`contextualUnitId`) so only that unit opens and `Back` returns here (Fix 7 & Fix 9)
 * - `Buildings` tab:
 *   - Explicit `Has Levels` and `Has Watchtower` toggle buttons
 *   - Building-owned recruitment options (`Unlock Level`, `Train Time (s)`, `Building XP`, `Coins`) (Fix 11)
 *   - Fire points (stats / levels; positions in the animation lab)
 *   - Contextual jump to Animation Lab (`contextualBuildingId`) with Building Animation Session clips (`build_construct`, `idle`, `recruit_spawn`, `damage_stage_1`, `damage_stage_2`, `collapse_destroy`).
 */

import { bindBuildingRulesPanel } from './buildingRulesPanel.js';
import { getBuildingCategoriesForRace, setBuildingCategoriesForRace } from '../../data/buildingRules.js';
import { bindIconControls } from './iconPicker.js';
import { installHoverTips } from './hoverTips.js';
import { openHitboxLab } from '../hitbox/hitboxLab.js';
import { ANIMATION_LAB_NAME, UNITS_BUILDINGS_LAB_NAME, HEROES_LAB_NAME } from '../../data/labNames.js';
import { dataRegistry, DEFAULT_BASE_CHAR_ID } from '../../data/dataRegistry.js';
import * as THREE from 'three';
import { modelProvider } from '../../render/modelProvider.js';
import { Animator3D } from '../../render/animator3d.js';
import { disposeVisual } from '../studio/skinUtils.js';
import { createPortraitStudio } from '../studio/portraitRenderer.js';
import { bindFirePointsEvents, firePointsOf } from './firePointsPanel.js';
import { newPart, getBuildingLevelCount } from '../../data/buildingParts.js';
import { canBuildingRecruitUnits } from './buildingStudioAdapter.js';
import { computeCapabilitiesForLoadout } from '../../sim/combatCapabilitiesRegistry.js';
import { MAIN_LOADOUT, asLoadout, equipmentOf, restow, grantedActions } from '../studio/weaponRules.js';
import { ACTION_CLIPS, getCombatBase, getLocomotionBase, resolveClip } from '../studio/clipResolver.js';
import {
  UnitsBuildingsStateManager
} from './unitsBuildingsStateManager.js';
import {
  renderUnitsLeftListHtml,
  renderUnitRightInspectorHtml
} from './unitsTabRenderer.js';
import {
  buildingMatchesRace,
  getFirstBuildingId,
  getOrderedBuildingsList,
  renderBuildingsLeftListHtml,
  setBuildingListFilter,
  renderBuildingRightInspectorHtml
} from './buildingsTabRenderer.js';
import {
  renderWeaponsLeftListHtml,
  renderWeaponsRightInspectorHtml
} from './weaponsTabRenderer.js';
import {
  renderAddonsLeftListHtml,
  renderAddonsRightInspectorHtml
} from './addonsTabRenderer.js';
import {
  renderLinearStructuresLeftListHtml,
  renderLinearStructuresRightInspectorHtml,
  linearStructureMatchesRace
} from './linearStructuresTabRenderer.js';
import { listBaseBuildingIds, normalizeAccessPoints } from '../../data/linearStructureRules.js';
import { bindChipPickers } from './chipPicker.js';
import { renderBuildTraitsPanelHtml, bindBuildTraitsPanel } from './buildTraitsPanel.js';
import { getCircleSlots, normalizeIdList, resolveSlotPositionMeters } from '../../data/slotRules.js';
import {
  computeStretchSpanLayoutFx,
  computeSingleStretchLayoutFx
} from '../../data/linearStructureRules.js';
import { ANGLE_MASK, ANGLE_STEPS, FX_ONE } from '../../core/fx.js';
import { renderPersistChipHtml, renderBackupBannerHtml, bindPersistUi } from '../persistUiHelper.js';

function setNestedField(obj, pathStr, val) {
  const parts = String(pathStr).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (cur[k] === undefined || cur[k] === null || typeof cur[k] !== 'object') {
      cur[k] = Number.isInteger(Number(parts[i + 1])) ? [] : {};
    }
    cur = cur[k];
  }
  const lastKey = parts[parts.length - 1];
  cur[Array.isArray(cur) ? Number(lastKey) : lastKey] = val;
}

export class UnitsBuildingsLabApp {
  constructor(rootContainer, options = {}) {
    this.rootContainer = rootContainer;
    this.onExitLab = options.onExitLab || null;
    this.onOpenAnimationLab = options.onOpenAnimationLab || null;
    this.onOpenHallOfHeroes = options.onOpenHallOfHeroes || null;

    this.stateManager =
      options.stateManager ||
      new UnitsBuildingsStateManager({
        onStatus: (state, msg) => this._updateSaveChip(state, msg)
      });

    this.activeTab =
      options.initialTab === 'buildings'
        ? 'buildings'
        : options.initialTab === 'addons'
          ? 'addons'
          : options.initialTab === 'linearStructures'
            ? 'linearStructures'
            : options.initialTab === 'weapons'
              ? 'weapons'
              : options.initialTab === 'simulation'
                ? 'simulation'
                : 'units';
    const raceCards = dataRegistry.getRaceCards();
    const initialUnitRace =
      options.initialUnitId && this.stateManager.unitStatsData.units?.[options.initialUnitId]?.race;
    const initialBldRace =
      options.initialBuildingId && this.stateManager.buildingsData.buildings?.[options.initialBuildingId]?.race;
    this.selectedRaceId =
      options.initialRace ||
      options.initialRaceId ||
      (initialUnitRace && initialUnitRace !== 'shared' ? initialUnitRace : null) ||
      (initialBldRace && initialBldRace !== 'shared' ? initialBldRace : null) ||
      (raceCards.some((r) => r.id === 'human') ? 'human' : raceCards[0]?.id || 'human');

    const combatForRace = this.stateManager.getCombatUnitsForRace(this.selectedRaceId);
    this.selectedUnitId =
      options.initialUnitId && this.stateManager.isCombatUnitEntry(options.initialUnitId)
        ? options.initialUnitId
        : combatForRace.find((u) => u.id === 'swordsman')?.id || combatForRace[0]?.id || '';
    this.selectedBuildingId =
      options.initialBuildingId && this.stateManager.buildingsData.buildings[options.initialBuildingId]
        ? options.initialBuildingId
        : getFirstBuildingId(this.stateManager.buildingsData, false, this.selectedRaceId);
    this.selectedWeaponTypeId =
      options.initialWeaponTypeId && this.stateManager.weaponTypesData?.types?.[options.initialWeaponTypeId]
        ? options.initialWeaponTypeId
        : Object.keys(this.stateManager.weaponTypesData?.types || {})[0] || 'melee_one_hand';
    this.selectedWeaponPreviewSkinId = null;
    this.weaponDeleteError = '';
    const lsTypesMap = this.stateManager.linearStructuresData?.types || {};
    const bMap = this.stateManager.buildingsData?.buildings || {};
    this.selectedLinearStructureId =
      options.initialLinearStructureId && lsTypesMap[options.initialLinearStructureId]
        ? options.initialLinearStructureId
        : Object.values(lsTypesMap).find((t) => linearStructureMatchesRace(t, bMap, this.selectedRaceId))?.id || '';
    this.lsDeleteError = '';
    this.lsTagBuildingId = null;

    this.activeLoadoutId = options.initialLoadoutIdx === 1 ? 'loadout2' : MAIN_LOADOUT;
    this.activeUnitAnim = options.initialAnim || 'idle';
    this.duelOpponentId = combatForRace.find((u) => u.id === 'spearman')?.id || combatForRace[1]?.id || combatForRace[0]?.id || '';
    this.duelMode = 'squad'; // 'squad' | '1v1'
    this.bldPreviewLevel = 1;
    this.bldPreviewDoorOpen = false;
    this.bldPreviewScaffold = false;

    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.pedestalGroup = null;
    this.previewActorGroup = null;
    this.buildingActor = null;
    this.unitAnimator = null;
    this.buildingModelFactory = modelProvider.getBuildingModelFactory();

    this.camYaw = 0.42;
    this.camPitch = 0.28;
    this.camDist = 4.2;
    this.camTarget = new THREE.Vector3(0, 1.0, 0);
    this._isDragging = false;
    this._lastX = 0;
    this._lastY = 0;
    this._running = false;
    this._toastTimer = null;
    this._persistUi = null;
    this._onExternalUpdated = () => {
      if (this.stateManager?._isSavingAll) return;
      this._syncSelectionsForRace({ keepExisting: true });
      this._renderWorkspace();
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('kings_lands_units_buildings_updated', this._onExternalUpdated);
    }

    this._buildDOM();
    this._initThreeScene();
    this._renderWorkspace();
    this._startLoop();
  }

  _syncRaceSelect() {
    const sel = this.rootContainer?.querySelector('#ub-race-select');
    if (!sel) return;
    const cards = dataRegistry.getRaceCards();
    if (cards.length && !cards.some((c) => c.id === this.selectedRaceId)) {
      this.selectedRaceId = cards[0].id;
    }
    sel.innerHTML = cards
      .map((c) => `<option value="${c.id}" ${c.id === this.selectedRaceId ? 'selected' : ''}>${c.name || c.id}</option>`)
      .join('');
    sel.value = this.selectedRaceId;
  }

  _syncSelectionsForRace({ keepExisting = true } = {}) {
    const raceId = this.selectedRaceId;
    const combatUnits = this.stateManager.getCombatUnitsForRace(raceId);
    const hasSelectedUnit = keepExisting && combatUnits.some((u) => u.id === this.selectedUnitId);
    if (!hasSelectedUnit) {
      this.selectedUnitId = combatUnits[0]?.id || '';
      this.activeLoadoutId = MAIN_LOADOUT;
    }
    const hasOpp = keepExisting && combatUnits.some((u) => u.id === this.duelOpponentId);
    if (!hasOpp) {
      this.duelOpponentId = combatUnits.find((u) => u.id !== this.selectedUnitId)?.id || combatUnits[0]?.id || '';
    }

    const includePartials = this.activeTab === 'addons';
    const bList = getOrderedBuildingsList(this.stateManager.buildingsData, includePartials, raceId);
    if (!(keepExisting && bList.some((b) => b.id === this.selectedBuildingId))) {
      this.selectedBuildingId = bList[0]?.id || '';
    }

    const lsTypes = this.stateManager.linearStructuresData?.types || {};
    const bMap = this.stateManager.buildingsData?.buildings || {};
    const curLs = lsTypes[this.selectedLinearStructureId];
    if (!(keepExisting && curLs && linearStructureMatchesRace(curLs, bMap, raceId))) {
      this.selectedLinearStructureId =
        Object.values(lsTypes).find((t) => linearStructureMatchesRace(t, bMap, raceId))?.id || '';
    }
  }

  _updateSaveChip(state, msg = '') {
    const status = dataRegistry.getPersistStatus();
    if (status?.readOnly) {
      this._persistUi?.sync?.();
      return;
    }
    const chip = this.rootContainer?.querySelector('#ub-save-chip');
    if (!chip) return;
    if (state === 'dirty') {
      chip.className =
        'rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300 whitespace-nowrap';
      chip.textContent = msg || 'Saving…';
    } else if (state === 'error') {
      chip.className =
        'rounded-full border border-rose-500/50 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-rose-300 whitespace-nowrap';
      chip.textContent = msg || 'Save failed';
      if (msg) this._toast(msg, 4500);
    } else {
      chip.className =
        'rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300 whitespace-nowrap';
      chip.textContent = msg || 'Saved to files';
    }
  }

  _toast(msg, ms = 2200) {
    const el = this.rootContainer?.querySelector('#ub-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  _buildDOM() {
    const isUnits = this.activeTab === 'units';
    this.rootContainer.innerHTML = `
      <div class="fixed inset-0 z-40 flex flex-col bg-slate-950 text-slate-100 select-none overflow-hidden">
        <!-- Header (100% English — Fix 10) -->
        <header class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/95 px-4 py-2">
          <div class="flex items-center gap-3">
            <h1 class="text-sm font-black uppercase tracking-wider text-amber-400">
              ⚔️ Kings Lands • ${UNITS_BUILDINGS_LAB_NAME} Lab
            </h1>
            <div class="flex rounded-lg bg-slate-950 p-0.5 border border-slate-700">
              <button type="button" id="ub-tab-units" class="rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
                this.activeTab === 'units' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
              }">
                ⚔️ Units
              </button>
              <button type="button" id="ub-tab-buildings" class="rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
                this.activeTab === 'buildings' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
              }">
                🏰 Buildings
              </button>
              <button type="button" id="ub-tab-addons" class="rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
                this.activeTab === 'addons' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
              }">
                🧩 Add-ons
              </button>
              <button type="button" id="ub-tab-linear-structures" class="rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
                this.activeTab === 'linearStructures' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
              }">
                🧱 Partial Buildings
              </button>
              <button type="button" id="ub-tab-weapons" class="rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
                this.activeTab === 'weapons' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
              }">
                🗡️ Weapons & Tools
              </button>
              <button type="button" id="ub-tab-simulation" class="rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
                this.activeTab === 'simulation' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
              }">
                📊 Simulation
              </button>
            </div>
          </div>

          <div class="flex items-center gap-1.5">
            ${renderPersistChipHtml('ub-save-chip')}
            <button type="button" id="ub-btn-open-studio" class="${this.activeTab === 'weapons' ? 'hidden' : ''} rounded-lg border border-sky-400/60 bg-sky-500/15 hover:bg-sky-500/25 px-3 py-1 text-xs font-bold text-sky-300 cursor-pointer">
              🎬 ${ANIMATION_LAB_NAME}
            </button>
            <button type="button" id="ub-btn-open-heroes" class="rounded-lg border border-amber-400/60 bg-amber-500/15 hover:bg-amber-500/25 px-3 py-1 text-xs font-bold text-amber-300 cursor-pointer">
              👑 ${HEROES_LAB_NAME}
            </button>
            <button type="button" id="ub-btn-export" class="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1 text-xs font-bold text-slate-950 shadow cursor-pointer">
              Export JSON
            </button>
            <button type="button" id="ub-btn-import" class="rounded-lg border border-slate-600 bg-slate-800 hover:bg-slate-700 px-3 py-1 text-xs font-semibold text-slate-200 cursor-pointer">
              Import JSON
            </button>
            <input id="ub-import-input" type="file" accept=".json,application/json" class="hidden" />
            <button type="button" id="ub-btn-reset" class="rounded-lg bg-rose-950/90 hover:bg-rose-800 border border-rose-500/40 px-2.5 py-1 text-xs font-bold text-rose-200 cursor-pointer">
              Reset
            </button>
            <button type="button" id="ub-btn-exit" class="rounded-lg border border-slate-600 bg-slate-800 hover:bg-slate-700 px-3 py-1 text-xs font-semibold text-slate-200 cursor-pointer">
              Back
            </button>
          </div>
        </header>
        ${renderBackupBannerHtml('ub')}

        <!-- Main Workspace -->
        <div class="relative flex flex-1 min-h-0 overflow-hidden">
          <!-- Left List Sidebar (with persistent Race Scope selector at top) -->
          <aside class="w-64 shrink-0 border-r border-slate-800 bg-slate-900/90 flex flex-col overflow-hidden">
            <div class="p-3 pb-2 border-b border-slate-800 bg-slate-900/95 shrink-0">
              <label class="flex flex-col gap-1">
                <span class="text-[10px] font-black uppercase tracking-wider text-amber-300">Race Scope</span>
                <select id="ub-race-select" class="w-full rounded-lg bg-slate-950 border border-slate-700 focus:border-amber-400 px-2.5 py-1.5 text-xs font-extrabold text-slate-100 outline-none cursor-pointer"></select>
              </label>
            </div>
            <div id="ub-left-sidebar" class="flex-1 min-h-0 p-3 pt-2 flex flex-col gap-2 overflow-y-auto"></div>
          </aside>

          <!-- Center 3D Viewport -->
          <main class="relative flex-1 min-w-0 h-full bg-slate-950 flex flex-col overflow-hidden">
            <div id="ub-viewport" class="w-full flex-1 min-h-0 cursor-grab active:cursor-grabbing"></div>

            <!-- Top Title, Required Animations & Duel Simulator Bar -->
            <div id="ub-viewport-top-bar" class="absolute top-3 left-3 right-3 z-10 flex flex-wrap items-start justify-between gap-2 pointer-events-none"></div>

            <!-- Bottom 3D Preview Controls & Edit Animations Button -->
            <div id="ub-viewport-bottom-bar" class="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2 backdrop-blur-md shadow-xl"></div>

            <div id="ub-toast" class="hidden absolute top-20 left-1/2 -translate-x-1/2 z-30 rounded-xl border border-amber-400/60 bg-slate-900/95 px-4 py-2 text-xs font-bold text-amber-200 shadow-2xl"></div>
          </main>

          <!-- Right Inspector Sidebar -->
          <aside id="ub-right-inspector" class="w-96 shrink-0 border-l border-slate-800 bg-slate-900/95 flex flex-col overflow-y-auto"></aside>
        </div>
      </div>
    `;

    installHoverTips(this.rootContainer);
    this._syncRaceSelect();
    this._persistUi = bindPersistUi({
      rootContainer: this.rootContainer,
      chipSelector: '#ub-save-chip',
      prefix: 'ub',
      onRestored: (action) => {
        this.stateManager._reloadFromRegistry();
        this._syncSelectionsForRace({ keepExisting: true });
        this._renderWorkspace({ preserveCamera: false });
        this._toast(action === 'restore' ? 'Unsaved local changes restored.' : 'Unsaved crash backup discarded.');
      }
    });

    this.rootContainer.querySelector('#ub-race-select')?.addEventListener('change', (e) => {
      this.selectedRaceId = e.target.value;
      this._syncSelectionsForRace({ keepExisting: false });
      this.bldPreviewLevel = 1;
      this._renderWorkspace({ preserveCamera: false });
    });

    this.rootContainer.querySelector('#ub-tab-units')?.addEventListener('click', () => {
      this.activeTab = 'units';
      this._syncSelectionsForRace({ keepExisting: true });
      this._syncTabButtons();
      this._renderWorkspace();
    });
    this.rootContainer.querySelector('#ub-tab-buildings')?.addEventListener('click', () => {
      this.activeTab = 'buildings';
      this._syncSelectionsForRace({ keepExisting: true });
      this.bldPreviewLevel = 1;
      this._syncTabButtons();
      this._renderWorkspace();
    });
    this.rootContainer.querySelector('#ub-tab-addons')?.addEventListener('click', () => {
      this.activeTab = 'addons';
      this._syncSelectionsForRace({ keepExisting: true });
      this._syncTabButtons();
      this._renderWorkspace({ preserveCamera: false });
    });
    this.rootContainer.querySelector('#ub-tab-linear-structures')?.addEventListener('click', () => {
      this.activeTab = 'linearStructures';
      this.lsDeleteError = '';
      this._syncSelectionsForRace({ keepExisting: true });
      this._syncTabButtons();
      this._renderWorkspace({ preserveCamera: false });
    });
    this.rootContainer.querySelector('#ub-tab-weapons')?.addEventListener('click', () => {
      this.activeTab = 'weapons';
      this.weaponDeleteError = '';
      if (!this.stateManager.weaponTypesData?.types?.[this.selectedWeaponTypeId]) {
        this.selectedWeaponTypeId = Object.keys(this.stateManager.weaponTypesData?.types || {})[0] || 'melee_one_hand';
      }
      this._syncTabButtons();
      this._renderWorkspace();
    });
    this.rootContainer.querySelector('#ub-tab-simulation')?.addEventListener('click', () => {
      this.activeTab = 'simulation';
      this._syncSelectionsForRace({ keepExisting: true });
      this._syncTabButtons();
      this._renderWorkspace();
    });
    this.rootContainer.querySelector('#ub-btn-open-studio')?.addEventListener('click', () => {
      this._openContextualAnimationLab();
    });
    this.rootContainer.querySelector('#ub-btn-open-heroes')?.addEventListener('click', () => {
      this.stateManager.saveAll();
      this.onOpenHallOfHeroes?.();
    });
    this.rootContainer.querySelector('#ub-btn-export')?.addEventListener('click', () => {
      this.stateManager.exportCombinedBundleJson();
    });
    const impInput = this.rootContainer.querySelector('#ub-import-input');
    this.rootContainer.querySelector('#ub-btn-import')?.addEventListener('click', () => {
      impInput?.click();
    });
    impInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const txt = await file.text();
      const res = this.stateManager.importCombinedBundleText(txt);
      if (res.ok) {
        this._renderWorkspace();
        this._toast('Configuration imported!');
      } else {
        this._toast(`Import error: ${res.error}`);
      }
    });
    this.rootContainer.querySelector('#ub-btn-reset')?.addEventListener('click', () => {
      this.stateManager.resetAllToDefaults();
      this._renderWorkspace();
      this._toast('All units & buildings reset to default');
    });
    this.rootContainer.querySelector('#ub-btn-exit')?.addEventListener('click', () => {
      this.stateManager.saveAll();
      this.onExitLab?.();
    });
  }

  _openContextualAnimationLab(opts = {}) {
    this.stateManager.saveAll();
    if (this.activeTab === 'buildings' || this.activeTab === 'addons') {
      const bRace = this.stateManager.buildingsData?.buildings?.[this.selectedBuildingId]?.race;
      const bFaction = bRace && bRace !== 'shared' ? bRace : (this.selectedRaceId || 'human');
      this.onOpenAnimationLab?.({
        contextualBuildingId: this.selectedBuildingId,
        initialCategory: 'buildings',
        initialUnitId: this.selectedBuildingId,
        initialFaction: bFaction,
        ...(opts.initialInspectorTab ? { initialInspectorTab: opts.initialInspectorTab } : {})
      });
    } else if (this.activeTab === 'linearStructures') {
      const st = this.stateManager.linearStructuresData?.types?.[this.selectedLinearStructureId];
      const targetBid = opts.buildingId || st?.segmentBuildingId || listBaseBuildingIds(st?.id, this.stateManager.buildingsData?.buildings || {})[0] || this.selectedBuildingId;
      const bRace = st?.race || this.stateManager.buildingsData?.buildings?.[targetBid]?.race;
      const bFaction = bRace && bRace !== 'shared' ? bRace : (this.selectedRaceId || 'human');
      this.onOpenAnimationLab?.({
        contextualBuildingId: targetBid,
        initialCategory: 'buildings',
        initialUnitId: targetBid,
        initialFaction: bFaction,
        ...(opts.initialInspectorTab ? { initialInspectorTab: opts.initialInspectorTab } : {})
      });
    } else {
      const ldIdx = this.activeLoadoutId && this.activeLoadoutId !== MAIN_LOADOUT ? 1 : 0;
      const uStat = this.stateManager.unitStatsData.units?.[this.selectedUnitId];
      const activeSkin =
        uStat?.activeSkin && uStat.activeSkin !== 'default' ? uStat.activeSkin : (uStat?.race || 'human');
      this.onOpenAnimationLab?.({
        contextualUnitId: this.selectedUnitId,
        initialCategory: 'units',
        initialUnitId: this.selectedUnitId,
        initialFaction: activeSkin,
        initialAnim: this.activeUnitAnim || 'idle',
        initialLoadoutIdx: ldIdx,
        ...(opts.initialInspectorTab ? { initialInspectorTab: opts.initialInspectorTab } : {})
      });
    }
  }

  _syncTabButtons() {
    // Skins are arranged in the Animation Lab itself, so the jump button is not offered while editing weapon groups.
    this.rootContainer.querySelector('#ub-btn-open-studio')?.classList.toggle('hidden', this.activeTab === 'weapons');
    const bU = this.rootContainer.querySelector('#ub-tab-units');
    const bB = this.rootContainer.querySelector('#ub-tab-buildings');
    const bA = this.rootContainer.querySelector('#ub-tab-addons');
    const bL = this.rootContainer.querySelector('#ub-tab-linear-structures');
    const bW = this.rootContainer.querySelector('#ub-tab-weapons');
    const bS = this.rootContainer.querySelector('#ub-tab-simulation');
    if (bU) {
      bU.className = `rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
        this.activeTab === 'units' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
      }`;
    }
    if (bB) {
      bB.className = `rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
        this.activeTab === 'buildings' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
      }`;
    }
    if (bA) {
      bA.className = `rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
        this.activeTab === 'addons' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
      }`;
    }
    if (bL) {
      bL.className = `rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
        this.activeTab === 'linearStructures' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
      }`;
    }
    if (bW) {
      bW.className = `rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
        this.activeTab === 'weapons' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
      }`;
    }
    if (bS) {
      bS.className = `rounded-md px-3.5 py-1 text-xs font-extrabold transition cursor-pointer ${
        this.activeTab === 'simulation' ? 'bg-amber-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
      }`;
    }
  }

  _initThreeScene() {
    this.viewportEl = this.rootContainer.querySelector('#ub-viewport');
    if (!this.viewportEl) return;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x090f1d);
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 400);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.viewportEl.appendChild(this.renderer.domElement);

    const hemi = new THREE.HemisphereLight(0xe0f2fe, 0x1e293b, 0.9);
    hemi.position.set(0, 22, 0);
    this.scene.add(hemi);
    const dir = new THREE.DirectionalLight(0xfffbeb, 1.3);
    dir.position.set(8, 14, 10);
    this.scene.add(dir);

    this.pedestalGroup = new THREE.Group();
    const grid = new THREE.GridHelper(18, 18, 0x38bdf8, 0x1e293b);
    grid.position.y = 0.01;
    this.pedestalGroup.add(grid);
    this.scene.add(this.pedestalGroup);

    this.viewportEl.addEventListener('contextmenu', (e) => e.preventDefault());
    this.viewportEl.addEventListener('mousedown', (e) => {
      this._isDragging = true;
      this._dragButton = e.button;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
    });
    window.addEventListener('mouseup', () => {
      this._isDragging = false;
      this._dragButton = 0;
    });
    window.addEventListener('mousemove', (e) => {
      if (!this._isDragging) return;
      const dx = e.clientX - this._lastX;
      const dy = e.clientY - this._lastY;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
      if (this._dragButton === 2 || (e.buttons & 2) !== 0) {
        // Right Mouse Drag: Pan camera left/right and up/down (same as Animation Lab!)
        const panScale = Math.max(0.002, this.camDist * 0.0018);
        const rightX = Math.cos(this.camYaw);
        const rightZ = -Math.sin(this.camYaw);
        this.camTarget.x -= dx * panScale * rightX;
        this.camTarget.z -= dx * panScale * rightZ;
        this.camTarget.y = Math.max(-2.0, Math.min(12.0, this.camTarget.y + dy * panScale));
      } else {
        // Left Mouse Drag: Orbit camera
        this.camYaw -= dx * 0.008;
        this.camPitch = Math.max(0.08, Math.min(1.35, this.camPitch + dy * 0.006));
      }
      this._updateCameraOrbit();
    });
    this.viewportEl.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.camDist = Math.max(1.8, Math.min(72, this.camDist + (e.deltaY > 0 ? 1.2 : -1.2)));
        this._updateCameraOrbit();
      },
      { passive: false }
    );

    this._resizeHandler = () => {
      if (!this.viewportEl || !this.renderer) return;
      const w = this.viewportEl.clientWidth || 800;
      const h = this.viewportEl.clientHeight || 600;
      if (w > 0 && h > 0) {
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(w, h);
      }
    };
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(() => this._resizeHandler());
      this._ro.observe(this.viewportEl);
    }
    this._resizeHandler();
  }

  _updateCameraOrbit() {
    if (!this.camera) return;
    const cx = this.camTarget.x + this.camDist * Math.cos(this.camPitch) * Math.sin(this.camYaw);
    const cy = this.camTarget.y + this.camDist * Math.sin(this.camPitch);
    const cz = this.camTarget.z + this.camDist * Math.cos(this.camPitch) * Math.cos(this.camYaw);
    this.camera.position.set(cx, cy, cz);
    this.camera.lookAt(this.camTarget);
  }

  _renderWorkspace({ preserveCamera = true } = {}) {
    const leftEl = this.rootContainer.querySelector('#ub-left-sidebar');
    const rightEl = this.rootContainer.querySelector('#ub-right-inspector');
    if (!leftEl || !rightEl) return;

    const prevLeftScroll = leftEl.scrollTop || 0;
    const prevRightScroll = rightEl.scrollTop || 0;

    this._syncRaceSelect();
    this._syncSelectionsForRace({ keepExisting: true });
    const raceOpts = { raceId: this.selectedRaceId };

    if (this.activeTab === 'units') {
      leftEl.innerHTML = renderUnitsLeftListHtml(this.stateManager, this.selectedUnitId, raceOpts);
      rightEl.innerHTML = renderUnitRightInspectorHtml(
        this.stateManager,
        this.selectedUnitId,
        this.activeLoadoutId,
        raceOpts
      );
      this._bindUnitsEvents();
      this._spawnPreview3D({ preserveCamera });
    } else if (this.activeTab === 'buildings') {
      leftEl.innerHTML = renderBuildingsLeftListHtml(this.stateManager, this.selectedBuildingId, raceOpts);
      rightEl.innerHTML = renderBuildingRightInspectorHtml(
        this.stateManager,
        this.selectedBuildingId,
        this.bldPreviewLevel || 1,
        { ...(this.fpState || (this.fpState = { selectedFirePointId: null })), raceId: this.selectedRaceId }
      );
      this._bindBuildingsEvents();
      this._spawnPreview3D({ preserveCamera });
    } else if (this.activeTab === 'addons') {
      leftEl.innerHTML = renderAddonsLeftListHtml(this.stateManager, this.selectedBuildingId, raceOpts);
      const bId = this.selectedBuildingId;
      const fpSt = this.fpState || (this.fpState = { selectedFirePointId: null });
      const rulesUi = fpSt.rules || (fpSt.rules = { reqIdx: 0 });
      const enMap = this.addonsEnabledFeatures || (this.addonsEnabledFeatures = {});
      const openMap = this.addonsOpenFeatures || (this.addonsOpenFeatures = {});
      rightEl.innerHTML = renderAddonsRightInspectorHtml(this.stateManager, bId, {
        selectedFirePointId: fpSt.selectedFirePointId,
        fpScope: 'base',
        rules: rulesUi,
        enabledFeatures: enMap[bId] || {},
        openFeatureCards: openMap,
        raceId: this.selectedRaceId
      });
      this._bindAddonsEvents();
      this._spawnPreview3D({ preserveCamera });
    } else if (this.activeTab === 'linearStructures') {
      leftEl.innerHTML = renderLinearStructuresLeftListHtml(
        this.stateManager,
        this.selectedLinearStructureId,
        this.lsDeleteError,
        raceOpts
      );
      rightEl.innerHTML = renderLinearStructuresRightInspectorHtml(
        this.stateManager,
        this.selectedLinearStructureId,
        this.lsTagBuildingId,
        raceOpts
      );
      this._bindLinearStructuresEvents();
      this._spawnPreview3D({ preserveCamera });
    } else if (this.activeTab === 'weapons') {
      const typesMap = this.stateManager.weaponTypesData?.types || {};
      if (!typesMap[this.selectedWeaponTypeId]) {
        this.selectedWeaponTypeId = Object.keys(typesMap)[0] || '';
      }
      leftEl.innerHTML = renderWeaponsLeftListHtml(
        this.stateManager,
        this.selectedWeaponTypeId,
        this.weaponDeleteError,
        raceOpts
      ) + renderBuildTraitsPanelHtml(this.stateManager);
      rightEl.innerHTML = renderWeaponsRightInspectorHtml(
        this.stateManager,
        this.selectedWeaponTypeId,
        this.selectedWeaponPreviewSkinId,
        raceOpts
      );
      this._bindWeaponsEvents();
      bindBuildTraitsPanel(leftEl, this.stateManager, () => this._renderWorkspace({ preserveCamera: true }), (m, ms) => this._toast(m, ms));
      this._spawnPreview3D({ preserveCamera });
    } else {
      this._renderSimulationWorkspace(leftEl, rightEl);
      this._spawnPreview3D({ preserveCamera });
    }

    leftEl.scrollTop = prevLeftScroll;
    rightEl.scrollTop = prevRightScroll;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        leftEl.scrollTop = prevLeftScroll;
        rightEl.scrollTop = prevRightScroll;
      });
    }
  }

  _renderSimulationWorkspace(leftEl, rightEl) {
    const allUnits = this.stateManager.getCombatUnitsForRace(this.selectedRaceId);
    const uA = allUnits.find((u) => u.id === this.selectedUnitId) || allUnits[0] || null;
    const uB = allUnits.find((u) => u.id === this.duelOpponentId) || allUnits[1] || allUnits[0] || null;
    if (!uA || !uB) {
      leftEl.innerHTML = `<div class="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-4 text-center text-xs text-slate-400">No combat units for this race yet.</div>`;
      rightEl.innerHTML = `<div class="p-4 text-xs text-slate-400">Create a unit in the Units tab for this race to run battle simulations.</div>`;
      return;
    }

    leftEl.innerHTML = `
      <div class="flex flex-col gap-3">
        <div class="rounded-xl border border-sky-500/50 bg-slate-950/85 p-3 flex flex-col gap-2">
          <span class="text-xs font-black text-sky-300 uppercase">🔵 Challenger A (Blue)</span>
          <select id="ub-sim-select-a" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-bold text-slate-100">
            ${allUnits.map((u) => `<option value="${u.id}" ${u.id === uA.id ? 'selected' : ''}>${u.name} (${u.id})</option>`).join('')}
          </select>
          <div class="grid grid-cols-2 gap-1.5 text-[10px] text-slate-300 mono pt-1">
            <span>HP: <b class="text-sky-300">${uA.hp}</b></span>
            <span>Squad: <b class="text-sky-300">${uA.squadSize}</b></span>
            <span>Armor: <b class="text-sky-300">${uA.armor}</b></span>
            <span>Speed: <b class="text-sky-300">${uA.speedMetersPerSec}m/s</b></span>
          </div>
        </div>

        <div class="rounded-xl border border-rose-500/50 bg-slate-950/85 p-3 flex flex-col gap-2">
          <span class="text-xs font-black text-rose-300 uppercase">🔴 Opponent B (Red)</span>
          <select id="ub-sim-select-b" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-bold text-slate-100">
            ${allUnits.map((u) => `<option value="${u.id}" ${u.id === uB.id ? 'selected' : ''}>${u.name} (${u.id})</option>`).join('')}
          </select>
          <div class="grid grid-cols-2 gap-1.5 text-[10px] text-slate-300 mono pt-1">
            <span>HP: <b class="text-rose-300">${uB.hp}</b></span>
            <span>Squad: <b class="text-rose-300">${uB.squadSize}</b></span>
            <span>Armor: <b class="text-rose-300">${uB.armor}</b></span>
            <span>Speed: <b class="text-rose-300">${uB.speedMetersPerSec}m/s</b></span>
          </div>
        </div>

        <div class="rounded-xl border border-slate-800 bg-slate-950/85 p-3 flex flex-col gap-2">
          <span class="text-xs font-black text-amber-300 uppercase">⚙️ Simulation Mode</span>
          <button type="button" id="ub-sim-left-squad" class="w-full rounded-lg py-1.5 text-xs font-extrabold cursor-pointer ${
            this.duelMode === 'squad' ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-300'
          }">⚔️ Full Squad vs Squad</button>
          <button type="button" id="ub-sim-left-1v1" class="w-full rounded-lg py-1.5 text-xs font-extrabold cursor-pointer ${
            this.duelMode === '1v1' ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-300'
          }">🤺 1v1 Single Soldier</button>
        </div>
      </div>
    `;

    const duelRes = this.stateManager.simulateUnitDuel(uA.id, uB.id, this.duelMode);
    const matrixRows = allUnits
      .map((opp) => {
        const res = this.stateManager.simulateUnitDuel(uA.id, opp.id, this.duelMode);
        if (!res) return '';
        const won = res.winnerId === uA.id;
        return `
          <tr class="border-b border-slate-800/80 hover:bg-slate-900/60 cursor-pointer" data-sim-pick-opp="${opp.id}">
            <td class="py-1.5 px-2 font-bold text-slate-200">${opp.name}</td>
            <td class="py-1.5 px-2 text-center font-black ${won ? 'text-emerald-400' : 'text-rose-400'}">${won ? 'WIN' : 'LOSS'}</td>
            <td class="py-1.5 px-2 text-right mono text-slate-300">${res.durationSec}s</td>
            <td class="py-1.5 px-2 text-right mono ${won ? 'text-emerald-300' : 'text-rose-300'}">${won ? res.unitA.remHpPct : res.unitB.remHpPct}%</td>
          </tr>
        `;
      })
      .join('');

    rightEl.innerHTML = `
      <div class="flex flex-col gap-3 p-3 text-left" dir="ltr">
        ${
          duelRes
            ? `
          <div class="rounded-xl border border-emerald-500/50 bg-emerald-950/20 p-3 flex flex-col gap-1.5">
            <div class="text-xs font-black uppercase text-emerald-300">🏆 Matchup Outcome (${this.duelMode === '1v1' ? '1v1 Duel' : 'Full Squad Battle'})</div>
            <div class="text-sm font-black text-amber-200">${duelRes.winnerName} Wins in ${duelRes.durationSec}s</div>
            <div class="grid grid-cols-2 gap-2 pt-1 text-xs mono">
              <div class="rounded bg-slate-950/90 border border-sky-500/40 p-2">
                <div class="font-bold text-sky-300">${duelRes.unitA.name}</div>
                <div>Total DPS: <b>${duelRes.unitA.dps}</b></div>
                <div>Time to Kill B: <b>${duelRes.unitA.ttkSec}s</b></div>
                <div>Remaining HP: <b>${duelRes.unitA.remHpPct}%</b></div>
              </div>
              <div class="rounded bg-slate-950/90 border border-rose-500/40 p-2">
                <div class="font-bold text-rose-300">${duelRes.unitB.name}</div>
                <div>Total DPS: <b>${duelRes.unitB.dps}</b></div>
                <div>Time to Kill A: <b>${duelRes.unitB.ttkSec}s</b></div>
                <div>Remaining HP: <b>${duelRes.unitB.remHpPct}%</b></div>
              </div>
            </div>
          </div>
        `
            : ''
        }

        <div class="rounded-xl border border-slate-800 bg-slate-950/80 p-3 flex flex-col gap-2">
          <span class="text-xs font-black text-amber-300">📊 Full Roster Matchup Matrix (${uA.name} vs All Units)</span>
          <table class="w-full text-[11px] border-collapse">
            <thead>
              <tr class="border-b border-slate-700 text-slate-400">
                <th class="py-1 px-2 text-left">Opponent</th>
                <th class="py-1 px-2 text-center">Result</th>
                <th class="py-1 px-2 text-right">TTK</th>
                <th class="py-1 px-2 text-right">Winner HP</th>
              </tr>
            </thead>
            <tbody>
              ${matrixRows}
            </tbody>
          </table>
        </div>
      </div>
    `;

    leftEl.querySelector('#ub-sim-select-a')?.addEventListener('change', (e) => {
      this.selectedUnitId = e.target.value;
      this._renderWorkspace();
    });
    leftEl.querySelector('#ub-sim-select-b')?.addEventListener('change', (e) => {
      this.duelOpponentId = e.target.value;
      this._renderWorkspace();
    });
    leftEl.querySelector('#ub-sim-left-squad')?.addEventListener('click', () => {
      this.duelMode = 'squad';
      this._renderWorkspace();
    });
    leftEl.querySelector('#ub-sim-left-1v1')?.addEventListener('click', () => {
      this.duelMode = '1v1';
      this._renderWorkspace();
    });
    rightEl.querySelectorAll('[data-sim-pick-opp]').forEach((row) => {
      row.addEventListener('click', () => {
        this.duelOpponentId = row.getAttribute('data-sim-pick-opp');
        this._renderWorkspace();
      });
    });
  }

  _captureUnit3DPortraitDataUrl(unitId, viewMode = 'bust') {
    if (this.renderer && this.scene && this.camera) {
      const gridChild = this.pedestalGroup?.children?.find((c) => c.type === 'GridHelper' || c.isGridHelper);
      const prevGridVis = gridChild ? gridChild.visible : true;
      if (gridChild) gridChild.visible = false;
      try {
        this.renderer.render(this.scene, this.camera);
        const srcCanvas = this.renderer.domElement;
        const sw = srcCanvas.width || 512;
        const sh = srcCanvas.height || 512;
        const side = Math.min(sw, sh);
        const sx = Math.floor((sw - side) * 0.5);
        const sy = Math.floor((sh - side) * 0.5);
        const outCanvas = document.createElement('canvas');
        outCanvas.width = 256;
        outCanvas.height = 256;
        const ctx = outCanvas.getContext('2d');
        if (ctx && typeof ctx.drawImage === 'function') {
          ctx.drawImage(srcCanvas, sx, sy, side, side, 0, 0, 256, 256);
          const url = outCanvas.toDataURL('image/png');
          if (url && url.startsWith('data:image/')) {
            return url;
          }
        }
        if (typeof srcCanvas.toDataURL === 'function') {
          const fallbackUrl = srcCanvas.toDataURL('image/png');
          if (fallbackUrl && fallbackUrl.startsWith('data:image/')) {
            return fallbackUrl;
          }
        }
      } catch (_) {
      } finally {
        if (gridChild) gridChild.visible = prevGridVis;
        this.renderer.render(this.scene, this.camera);
      }
    }
    const factory = modelProvider.getModelFactory();
    const prevVisuals = factory.visualsData;
    let studio = null;
    try {
      const uStat = this.stateManager.unitStatsData.units?.[unitId];
      const faction =
        uStat?.activeSkin && uStat.activeSkin !== 'default' ? uStat.activeSkin : (uStat?.race || 'human');
      factory.visualsData = this.stateManager.unitsVisualsData;
      studio = createPortraitStudio(factory, this.stateManager.unitsVisualsData);
      const canvas = studio.render(unitId, faction, {
        size: 256,
        view: viewMode,
        angle: 'three_quarter',
        background: 'transparent'
      });
      return canvas.toDataURL('image/png');
    } catch (_) {
      return null;
    } finally {
      studio?.dispose?.();
      factory.visualsData = prevVisuals;
    }
  }

  _spawnPreview3D({ preserveCamera = true } = {}) {
    const camCtxKey = `${this.activeTab}:${this.selectedUnitId}:${this.selectedBuildingId}:${this.selectedLinearStructureId}:${this.selectedWeaponTypeId}:${this.selectedWeaponPreviewSkinId || ''}`;
    const shouldResetCam = !preserveCamera || this._lastCameraContextKey !== camCtxKey;
    this._lastCameraContextKey = camCtxKey;
    if (!this.pedestalGroup) return;
    if (this.previewActorGroup) {
      this.pedestalGroup.remove(this.previewActorGroup);
      disposeVisual(this.previewActorGroup);
      this.previewActorGroup = null;
    }
    this.unitAnimator = null;
    this.buildingActor = null;

    const topBar = this.rootContainer.querySelector('#ub-viewport-top-bar');
    const bottomBar = this.rootContainer.querySelector('#ub-viewport-bottom-bar');
    const partialBuildingId =
      this.activeTab === 'linearStructures' &&
      this.stateManager.linearStructuresData?.types?.[this.selectedLinearStructureId]?.kind === 'building'
        ? this.selectedLinearStructureId
        : null;

    if (this.activeTab === 'units') {
      const uStat = this.selectedUnitId ? this.stateManager.unitStatsData.units?.[this.selectedUnitId] : null;
      const uVis = this.selectedUnitId ? this.stateManager.unitsVisualsData.units?.[this.selectedUnitId] : null;
      if (!uStat || !uVis) {
        if (topBar) topBar.innerHTML = `<div class="pointer-events-auto rounded-2xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2 backdrop-blur-md shadow-xl"><div class="text-xs font-bold text-slate-300">No combat units for ${this.selectedRaceId} yet.</div></div>`;
        if (bottomBar) bottomBar.innerHTML = '';
        return;
      }

      const activeSkin =
        uStat.activeSkin && uStat.activeSkin !== 'default' ? uStat.activeSkin : (uStat.race || 'human');
      const grp = modelProvider.createUnitModel(this.selectedUnitId, {
        skin: activeSkin,
        team: 1,
        loadoutId: this.activeLoadoutId,
        equipmentOverride: equipmentOf(uVis, this.activeLoadoutId),
        isBannerCarrier: false,
        visualsOverride: this.stateManager.unitsVisualsData
      });
      this.previewActorGroup = grp;
      this.pedestalGroup.add(grp);

      this.unitAnimator = new Animator3D(grp, this.stateManager.unitsVisualsData.animations, {
        entityId: 1
      });
      this._applyUnitPreviewAnim(this.activeUnitAnim);

      if (shouldResetCam) {
        this.camDist = uStat.isMounted || uStat.isSiege ? 5.2 : 3.8;
        this.camTarget.set(0, uStat.isMounted ? 1.35 : 1.0, 0);
      }
      this._updateCameraOrbit();

      const asLd = asLoadout(uVis, this.activeLoadoutId);
      const { actions } = grantedActions(this.stateManager.unitsVisualsData, asLd, ACTION_CLIPS);
      const reqAnims = ['idle', uStat.isMounted ? 'gallop' : 'walk', ...actions];

      const activeCaps = computeCapabilitiesForLoadout(
        uStat,
        uVis,
        this.stateManager.unitsVisualsData,
        this.activeLoadoutId
      );

      if (topBar) {
        topBar.innerHTML = `
          <div class="pointer-events-auto rounded-2xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2 backdrop-blur-md shadow-xl">
            <div class="text-sm font-black text-amber-300">${uStat.name} <span class="text-xs text-slate-400 mono">(${uStat.id})</span></div>
            <div class="text-[10px] text-sky-300 mt-0.5">Weapon Clips: <span class="mono font-bold text-slate-200">${reqAnims.join(' • ')}</span></div>
            <div class="text-[10px] text-emerald-300 mt-0.5">Active Set Capabilities: <span class="mono font-bold text-slate-200">${[...activeCaps.allowedFormations, ...activeCaps.allowedModes].join(' • ')}</span></div>
          </div>

          <button type="button" id="ub-btn-open-sim-tab" class="pointer-events-auto rounded-xl border border-amber-400/70 bg-amber-500/20 hover:bg-amber-500/30 px-3 py-1.5 text-xs font-extrabold text-amber-200 shadow-lg cursor-pointer transition">
            📊 Open Battle Simulation Page →
          </button>
        `;
        topBar.querySelector('#ub-btn-open-sim-tab')?.addEventListener('click', () => {
          this.activeTab = 'simulation';
          this._syncTabButtons();
          this._renderWorkspace();
        });
      }

      if (bottomBar) {
        const previewAnims = [
          { id: 'idle', label: 'Idle' },
          { id: 'walk', label: uStat.isMounted ? 'Gallop' : 'Walk' },
          { id: 'run', label: 'Run' },
          { id: 'attack', label: 'Attack' },
          { id: 'switch_weapon', label: 'Switch Weapon' },
          { id: 'block', label: 'Block' },
          { id: 'die', label: 'Die' }
        ];
        bottomBar.innerHTML = `
          ${previewAnims
            .map(
              (a) => `
            <button type="button" data-preview-unit-anim="${a.id}" class="rounded-lg px-2.5 py-1 text-xs font-bold transition cursor-pointer ${
              this.activeUnitAnim === a.id
                ? 'bg-amber-500 text-slate-950 shadow'
                : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
            }">${a.label}</button>
          `
            )
            .join('')}
          <div class="h-4 w-px bg-slate-700 mx-1"></div>
          <button type="button" id="ub-btn-jump-unit-anim" class="rounded-lg bg-sky-500 hover:bg-sky-400 px-3.5 py-1 text-xs font-black text-slate-950 shadow cursor-pointer">
            🎬 Edit Unit Animations
          </button>
        `;
        bottomBar.querySelectorAll('[data-preview-unit-anim]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.activeUnitAnim = btn.getAttribute('data-preview-unit-anim');
            this._spawnPreview3D();
          });
        });
        bottomBar.querySelector('#ub-btn-jump-unit-anim')?.addEventListener('click', () => {
          this._openContextualAnimationLab();
        });
      }
    } else if (this.activeTab === 'weapons') {
      const typesMap = this.stateManager.weaponTypesData?.types || {};
      const tDef = typesMap[this.selectedWeaponTypeId] || Object.values(typesMap)[0];
      const skins = tDef ? this.stateManager.getWeaponTypeSkins(tDef.id, this.selectedRaceId) : [];
      const activeSkin = skins.find((s) => s.id === this.selectedWeaponPreviewSkinId) || skins[0] || null;
      if (activeSkin) {
        this.selectedWeaponPreviewSkinId = activeSkin.id;
      }

      const holder = new THREE.Group();
      if (activeSkin) {
        const factory = modelProvider.getModelFactory();
        const prevVisuals = factory.visualsData;
        try {
          factory.visualsData = this.stateManager.unitsVisualsData;
          const prefabGrp = factory.createPrefab(
            activeSkin.id,
            { primary: '#38bdf8', accent: '#f59e0b', metal: '#94a3b8' },
            null,
            { gripOffset: [0, 0, 0], gripRotation: [0, 0, 0] }
          );
          if (prefabGrp) {
            const box = new THREE.Box3().setFromObject(prefabGrp);
            if (!box.isEmpty()) {
              const center = new THREE.Vector3();
              box.getCenter(center);
              prefabGrp.position.set(-center.x, Math.max(0.25, 0.9 - center.y), -center.z);
              prefabGrp.updateMatrix();
            }
            holder.add(prefabGrp);
          }
        } finally {
          factory.visualsData = prevVisuals;
        }
      }
      this.previewActorGroup = holder;
      this.pedestalGroup.add(holder);

      if (shouldResetCam) {
        this.camDist = 2.4;
        this.camTarget.set(0, 0.9, 0);
      }
      this._updateCameraOrbit();

      if (topBar && tDef) {
        const grantsText = (tDef.grantsActions || []).join(' • ') || 'None';
        const capsText = [...(tDef.opensFormations || []), ...(tDef.opensModes || [])].join(' • ') || 'Default only';
        topBar.innerHTML = `
          <div class="pointer-events-auto rounded-2xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2 backdrop-blur-md shadow-xl">
            <div class="text-sm font-black text-amber-300">${tDef.label || tDef.id} <span class="text-xs text-slate-400 mono">(${tDef.id})</span></div>
            <div class="text-[10px] text-sky-300 mt-0.5">Actions: <span class="mono font-bold text-slate-200">${grantsText}</span></div>
            <div class="text-[10px] text-emerald-300 mt-0.5">Capabilities: <span class="mono font-bold text-slate-200">${capsText}</span></div>
          </div>
        `;
      }

      if (bottomBar) {
        bottomBar.innerHTML = `
          <span class="text-xs font-bold text-slate-300 px-1">${activeSkin ? `Skin: ${activeSkin.def?.name || activeSkin.id}` : 'No linked skin prefab yet'}</span>
          <div class="h-4 w-px bg-slate-700 mx-1"></div>
          <button type="button" id="ub-btn-jump-weapon-studio" class="rounded-lg bg-sky-500 hover:bg-sky-400 px-3.5 py-1 text-xs font-black text-slate-950 shadow cursor-pointer">
            🎬 Import / Edit Skins in ${ANIMATION_LAB_NAME}
          </button>
        `;
        bottomBar.querySelector('#ub-btn-jump-weapon-studio')?.addEventListener('click', () => {
          this._openContextualAnimationLab({ initialInspectorTab: 'gear' });
        });
      }
    } else if (this.activeTab === 'simulation') {
      const uStatA = this.selectedUnitId ? this.stateManager.unitStatsData.units?.[this.selectedUnitId] : null;
      const uVisA = this.selectedUnitId ? this.stateManager.unitsVisualsData.units?.[this.selectedUnitId] : null;
      const uStatB = this.duelOpponentId ? this.stateManager.unitStatsData.units?.[this.duelOpponentId] : null;
      const uVisB = this.duelOpponentId ? this.stateManager.unitsVisualsData.units?.[this.duelOpponentId] : null;
      if (!uStatA || !uVisA || !uStatB || !uVisB) {
        if (topBar) topBar.innerHTML = '';
        if (bottomBar) bottomBar.innerHTML = '';
        return;
      }

      const duelGroup = new THREE.Group();

      const activeSkinA =
        uStatA.activeSkin && uStatA.activeSkin !== 'default' ? uStatA.activeSkin : (uStatA.race || 'human');
      const asLdA = asLoadout(uVisA, this.activeLoadoutId);
      const grpA = modelProvider.createUnitModel(this.selectedUnitId, {
        skin: activeSkinA,
        team: 1,
        loadoutId: this.activeLoadoutId,
        equipmentOverride: asLdA.equipment || uVisA.equipment,
        isBannerCarrier: false,
        visualsOverride: this.stateManager.unitsVisualsData
      });
      grpA.position.set(-1.35, 0, 0);
      grpA.rotation.y = Math.PI * 0.5;
      duelGroup.add(grpA);

      const activeSkinB =
        uStatB.activeSkin && uStatB.activeSkin !== 'default' ? uStatB.activeSkin : (uStatB.race || 'human');
      const grpB = modelProvider.createUnitModel(this.duelOpponentId, {
        skin: activeSkinB,
        team: 2,
        isBannerCarrier: false,
        visualsOverride: this.stateManager.unitsVisualsData
      });
      grpB.position.set(1.35, 0, 0);
      grpB.rotation.y = -Math.PI * 0.5;
      duelGroup.add(grpB);

      this.previewActorGroup = duelGroup;
      this.pedestalGroup.add(duelGroup);

      this.unitAnimator = new Animator3D(grpA, this.stateManager.unitsVisualsData.animations, { entityId: 1 });
      this.simOpponentAnimator = new Animator3D(grpB, this.stateManager.unitsVisualsData.animations, { entityId: 2 });
      const data = this.stateManager.unitsVisualsData;
      const raceA = activeSkinA;
      const raceB = activeSkinB;
      this.unitAnimator.setLocomotion(resolveClip(data, this.selectedUnitId, raceA, 'idle'), 1.0);
      this.simOpponentAnimator.setLocomotion(resolveClip(data, this.duelOpponentId, raceB, 'idle'), 1.0);
      const cBaseA = getCombatBase(asLdA, raceA, data.prefabs);
      const cBaseB = getCombatBase(uVisB, raceB, data.prefabs);
      this.unitAnimator.playAction(resolveClip(data, this.selectedUnitId, raceA, cBaseA), { restart: true, loop: true });
      this.simOpponentAnimator.playAction(resolveClip(data, this.duelOpponentId, raceB, cBaseB), { restart: true, loop: true });

      this.camDist = 5.4;
      this.camTarget.set(0, 1.15, 0);
      this._updateCameraOrbit();

      const duelRes = this.stateManager.simulateUnitDuel(this.selectedUnitId, this.duelOpponentId, this.duelMode);
      if (topBar && duelRes) {
        topBar.innerHTML = `
          <div class="pointer-events-auto rounded-2xl border border-amber-400/60 bg-slate-900/95 px-4 py-2.5 backdrop-blur-md shadow-2xl flex items-center gap-4">
            <div class="text-xs font-black text-sky-300">🔵 ${duelRes.unitA.name} (${duelRes.unitA.count}x • ${duelRes.unitA.dps} DPS)</div>
            <span class="text-xs font-extrabold text-amber-400">VS</span>
            <div class="text-xs font-black text-rose-300">🔴 ${duelRes.unitB.name} (${duelRes.unitB.count}x • ${duelRes.unitB.dps} DPS)</div>
          </div>
          <div class="pointer-events-auto rounded-2xl border border-emerald-400/60 bg-slate-900/95 px-4 py-2.5 backdrop-blur-md shadow-2xl">
            <span class="text-xs font-black text-emerald-300">🏆 Winner: ${duelRes.winnerName} in ${duelRes.durationSec}s (${duelRes.winnerId === this.selectedUnitId ? duelRes.unitA.remHpPct : duelRes.unitB.remHpPct}% HP remaining)</span>
          </div>
        `;
      }
      if (bottomBar) {
        bottomBar.innerHTML = `
          <button type="button" id="ub-sim-mode-squad" class="rounded-lg px-3.5 py-1 text-xs font-extrabold cursor-pointer ${
            this.duelMode === 'squad' ? 'bg-amber-500 text-slate-950 shadow' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
          }">⚔️ Full Squad vs Squad</button>
          <button type="button" id="ub-sim-mode-1v1" class="rounded-lg px-3.5 py-1 text-xs font-extrabold cursor-pointer ${
            this.duelMode === '1v1' ? 'bg-amber-500 text-slate-950 shadow' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
          }">🤺 1v1 Single Soldier</button>
          <button type="button" id="ub-sim-swap-btn" class="rounded-lg bg-sky-600 hover:bg-sky-500 px-3.5 py-1 text-xs font-black text-slate-950 cursor-pointer">⇄ Swap Units</button>
        `;
        bottomBar.querySelector('#ub-sim-mode-squad')?.addEventListener('click', () => {
          this.duelMode = 'squad';
          this._renderWorkspace();
        });
        bottomBar.querySelector('#ub-sim-mode-1v1')?.addEventListener('click', () => {
          this.duelMode = '1v1';
          this._renderWorkspace();
        });
        bottomBar.querySelector('#ub-sim-swap-btn')?.addEventListener('click', () => {
          const tmp = this.selectedUnitId;
          this.selectedUnitId = this.duelOpponentId;
          this.duelOpponentId = tmp;
          this._renderWorkspace();
        });
      }
    } else if (this.activeTab === 'addons') {
      const bDef = this.selectedBuildingId ? this.stateManager.buildingsData.buildings?.[this.selectedBuildingId] : null;
      if (!bDef || (this.selectedRaceId && !buildingMatchesRace(bDef, this.selectedRaceId))) {
        if (topBar) topBar.innerHTML = `<div class="pointer-events-auto rounded-2xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2 backdrop-blur-md shadow-xl"><div class="text-xs font-bold text-slate-300">No buildings for ${this.selectedRaceId} yet.</div></div>`;
        if (bottomBar) bottomBar.innerHTML = '';
        return;
      }
      this.buildingModelFactory = modelProvider.getBuildingModelFactory();
      this.buildingModelFactory.buildingsSource = this.stateManager.buildingsData;

      const holder = new THREE.Group();
      const hostActor = modelProvider.createBuildingModel(bDef.id, {
        buildingDefOverride: bDef,
        team: 1,
        level: 1,
        footprintRadiusMeters: bDef.footprintRadiusMeters || 5,
        isCompleted: true,
        hp: bDef.maxHp || 1200,
        maxHp: bDef.maxHp || 1200,
        isGhost: false
      });
      holder.add(hostActor.group);

      const circleSlots = getCircleSlots(bDef);
      let maxRingRadius = Math.max(8, Number(bDef.footprintRadiusMeters) || 5);
      const padGeo = new THREE.CylinderGeometry(2.3, 2.5, 0.22, 20);
      const padMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.85, metalness: 0.14 });

      for (let s = 0; s < circleSlots.length; s++) {
        const slot = circleSlots[s];
        const rad = Math.max(1, Number(slot.radiusMeters) || 10);
        if (rad > maxRingRadius) maxRingRadius = rad;

        const segs = 64;
        const ringPts = [];
        for (let k = 0; k < segs; k++) {
          const a = (k / segs) * Math.PI * 2;
          ringPts.push(new THREE.Vector3(Math.cos(a) * rad, 0.08, Math.sin(a) * rad));
        }
        const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
        const ringMat = new THREE.LineBasicMaterial({ color: s === 0 ? 0x2dd4bf : 0xf59e0b });
        holder.add(new THREE.LineLoop(ringGeo, ringMat));

        const firstAllowed = slot.allowed?.[0] || null;
        const firstDef = firstAllowed ? this.stateManager.buildingsData.buildings?.[firstAllowed.buildingId] : null;
        const count = Math.max(1, (slot.count | 0) || 1);

        for (let idx = 0; idx < count; idx++) {
          const pos = resolveSlotPositionMeters(0, 0, 256, slot, idx);
          const pad = new THREE.Mesh(padGeo, padMat);
          pad.position.set(pos.x, 0.11, pos.z);
          holder.add(pad);

          if (firstDef) {
            const subActor = modelProvider.createBuildingModel(firstDef.id, {
              buildingDefOverride: firstDef,
              skin: firstAllowed.skinId || null,
              team: 1,
              level: 1,
              footprintRadiusMeters: firstDef.footprintRadiusMeters || 3.2,
              isCompleted: true,
              hp: firstDef.maxHp || 600,
              maxHp: firstDef.maxHp || 600,
              isGhost: false,
              skipParts: true
            });
            subActor.group.position.set(pos.x, 0.2, pos.z);
            subActor.group.rotation.y = Math.PI * 0.5 - ((pos.facingDir & ANGLE_MASK) * (Math.PI * 2)) / ANGLE_STEPS;
            holder.add(subActor.group);
          }
        }
      }

      this.previewActorGroup = holder;
      this.pedestalGroup.add(holder);

      if (shouldResetCam) {
        this.camDist = Math.max(14, maxRingRadius * 2.55);
        this.camTarget.set(0, 2.5, 0);
      }
      this._updateCameraOrbit();

      if (topBar) {
        const totalPos = circleSlots.reduce((sum, s) => sum + Math.max(1, (s.count | 0) || 1), 0);
        topBar.innerHTML = `
          <div class="pointer-events-auto rounded-2xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2 backdrop-blur-md shadow-xl">
            <div class="text-sm font-black text-amber-300">${bDef.name || bDef.id} <span class="text-xs text-slate-400 mono">(${bDef.id})</span></div>
            <div class="text-[10px] text-teal-300 mt-0.5">Circle Rings: <span class="mono font-bold text-slate-200">${circleSlots.length}</span> • Positions: <span class="mono font-bold text-slate-200">${totalPos}</span></div>
          </div>
        `;
      }
      if (bottomBar) {
        bottomBar.innerHTML = `
          <button type="button" id="ub-btn-jump-addon-studio" class="rounded-lg bg-sky-500 hover:bg-sky-400 px-3.5 py-1 text-xs font-black text-slate-950 shadow cursor-pointer">🎬 Edit Skins in ${ANIMATION_LAB_NAME}</button>
        `;
        bottomBar.querySelector('#ub-btn-jump-addon-studio')?.addEventListener('click', () => {
          this._openContextualAnimationLab({ initialInspectorTab: 'gear' });
        });
      }
    } else if (this.activeTab === 'linearStructures' && !partialBuildingId) {
      const st = this.selectedLinearStructureId ? this.stateManager.linearStructuresData?.types?.[this.selectedLinearStructureId] : null;
      const bMap = this.stateManager.buildingsData?.buildings || {};
      if (!st || (this.selectedRaceId && !linearStructureMatchesRace(st, bMap, this.selectedRaceId))) {
        if (topBar) topBar.innerHTML = `<div class="pointer-events-auto rounded-2xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2 backdrop-blur-md shadow-xl"><div class="text-xs font-bold text-slate-300">No partial buildings for ${this.selectedRaceId} yet.</div></div>`;
        if (bottomBar) bottomBar.innerHTML = '';
        return;
      }
      this.buildingModelFactory = modelProvider.getBuildingModelFactory();
      this.buildingModelFactory.buildingsSource = this.stateManager.buildingsData;

      const previewSpanMeters = st.mode === 'single'
        ? Math.max(8, Math.min(28, Number(st.maxLength || st.segmentLength || 16)))
        : Math.max(18, Math.min(44, (Number(st.anchors?.maxSpan) || 20) * 1.45));
      const halfSpanFx = Math.round((previewSpanMeters * 0.5) * FX_ONE) | 0;
      const layout = st.mode === 'single'
        ? computeSingleStretchLayoutFx({
            startXFx: -halfSpanFx,
            startZFx: 0,
            endXFx: halfSpanFx,
            endZFx: 0,
            structDef: st
          })
        : computeStretchSpanLayoutFx({
            startXFx: -halfSpanFx,
            startZFx: 0,
            endXFx: halfSpanFx,
            endZFx: 0,
            structDef: st,
            buildingsMap: bMap,
            placeStartAnchor: true,
            placeEndAnchor: true
          });

      const holder = new THREE.Group();
      const previewSlots = [...(layout.slots || [])];
      // Show flanking pillars in single mode using the first building that is a base for this partial building
      const previewBaseId = listBaseBuildingIds(st.id, bMap)[0] || '';
      if (st.mode === 'single' && previewBaseId && bMap[previewBaseId]) {
        const ancId = previewBaseId;
        const ancDef = bMap[ancId];
        const halfEffFx = Math.round((Number(layout.stretchLengthMeters || st.segmentLength || 12) * 0.5) * FX_ONE) | 0;
        const ancRadiusFx = Math.round((Number(ancDef.footprintRadiusMeters) || 2) * FX_ONE) | 0;
        previewSlots.push(
          { buildingId: ancId, xFx: (-halfEffFx - ancRadiusFx) | 0, zFx: 0, facingDir: layout.facingDir },
          { buildingId: ancId, xFx: (halfEffFx + ancRadiusFx) | 0, zFx: 0, facingDir: layout.facingDir }
        );
      }

      for (const s of previewSlots) {
        const pieceDef = bMap[s.buildingId];
        if (!pieceDef) continue;
        const actor = modelProvider.createBuildingModel(pieceDef.id, {
          buildingDefOverride: pieceDef,
          team: 1,
          level: 1,
          footprintRadiusMeters: pieceDef.footprintRadiusMeters || 3,
          isCompleted: true,
          hp: pieceDef.maxHp || 600,
          maxHp: pieceDef.maxHp || 600,
          stretchLengthMeters: s.stretchLengthMeters ?? null,
          isGhost: false,
          skipParts: true
        });
        actor.group.position.set(s.xFx / FX_ONE, 0, s.zFx / FX_ONE);
        actor.group.rotation.y = Math.PI * 0.5 - (((s.facingDir | 0) & ANGLE_MASK) * (Math.PI * 2)) / ANGLE_STEPS;
        holder.add(actor.group);
      }

      this.previewActorGroup = holder;
      this.pedestalGroup.add(holder);

      if (shouldResetCam) {
        this.camDist = Math.max(18, previewSpanMeters * 0.85);
        this.camTarget.set(0, 2.0, 0);
      }
      this._updateCameraOrbit();

      if (topBar) {
        const ancDef = bMap[listBaseBuildingIds(st.id, bMap)[0]];
        const segDef = bMap[st.segmentBuildingId];
        const walkText = st.walkable
          ? `Walkable (${st.walkable.layer}${st.walkable.overridesBlockers?.length ? `, overrides: ${st.walkable.overridesBlockers.join(',')}` : ''})`
          : 'Not walkable';
        topBar.innerHTML = `
          <div class="pointer-events-auto rounded-2xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2 backdrop-blur-md shadow-xl">
            <div class="text-sm font-black text-amber-300">${st.label || st.id} <span class="text-xs text-slate-400 mono">(${st.id})</span></div>
            <div class="text-[10px] text-sky-300 mt-0.5">Segment: <span class="mono font-bold text-slate-200">${segDef?.name || st.segmentBuildingId}</span> · Anchor: <span class="mono font-bold text-slate-200">${ancDef?.name || 'None'}</span></div>
            <div class="text-[10px] text-emerald-300 mt-0.5">${walkText} · Collapse: <span class="mono font-bold text-slate-200">${st.collapseWhen}</span></div>
          </div>
        `;
      }
      if (bottomBar) {
        bottomBar.innerHTML = `
          <button type="button" id="ub-btn-ls-edit-seg-building" class="rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 px-3 py-1 text-xs font-bold text-slate-200 cursor-pointer">🏛️ Inspect Segment Building</button>
          <div class="h-4 w-px bg-slate-700 mx-1"></div>
          <button type="button" id="ub-btn-jump-ls-studio" class="rounded-lg bg-sky-500 hover:bg-sky-400 px-3.5 py-1 text-xs font-black text-slate-950 shadow cursor-pointer">🎬 Design Piece in ${ANIMATION_LAB_NAME}</button>
        `;
        bottomBar.querySelector('#ub-btn-ls-edit-seg-building')?.addEventListener('click', () => {
          if (st.segmentBuildingId && bMap[st.segmentBuildingId]) {
            this.activeTab = 'buildings';
            this.selectedBuildingId = st.segmentBuildingId;
            this._syncTabButtons();
            this._renderWorkspace({ preserveCamera: false });
          }
        });
        bottomBar.querySelector('#ub-btn-jump-ls-studio')?.addEventListener('click', () => {
          this._openContextualAnimationLab({ buildingId: st.segmentBuildingId });
        });
      }
    } else {
      // A partial building of kind "building" (tower, gate, pillar...) is shown exactly like a normal building.
      const bId = partialBuildingId || this.selectedBuildingId;
      const bDef = bId ? this.stateManager.buildingsData.buildings?.[bId] : null;
      if (!bDef || (!partialBuildingId && this.selectedRaceId && !buildingMatchesRace(bDef, this.selectedRaceId))) {
        if (topBar) topBar.innerHTML = `<div class="pointer-events-auto rounded-2xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2 backdrop-blur-md shadow-xl"><div class="text-xs font-bold text-slate-300">No buildings for ${this.selectedRaceId} yet.</div></div>`;
        if (bottomBar) bottomBar.innerHTML = '';
        return;
      }
      const canRecruit = canBuildingRecruitUnits(bDef);
      if (!canRecruit) {
        this.bldPreviewDoorOpen = false;
      }

      const previewLv = Math.max(1, Math.min(getBuildingLevelCount(bDef), this.bldPreviewLevel || 1));
      this.buildingModelFactory = modelProvider.getBuildingModelFactory();
      this.buildingModelFactory.buildingsSource = this.stateManager.buildingsData;
      const actor = modelProvider.createBuildingModel(bDef.id, {
        buildingDefOverride: bDef,
        team: 1,
        level: previewLv,
        footprintRadiusMeters: bDef.footprintRadiusMeters || 5,
        isCompleted: !this.bldPreviewScaffold,
        doorOpen: this.bldPreviewDoorOpen,
        hp: bDef.maxHp || 1200,
        maxHp: bDef.maxHp || 1200,
        isGhost: false
      });
      this.buildingActor = actor;
      this.previewActorGroup = actor.group;
      this.pedestalGroup.add(actor.group);

      const r = Number(bDef.footprintRadiusMeters) || 5;
      if (shouldResetCam) {
        this.camDist = Math.max(12, r * 2.5);
        this.camTarget.set(0, 2.8, 0);
      }
      this._updateCameraOrbit();

      if (topBar) {
        const garrisonNote =
          bDef.id === 'watchtower' || bDef.id === 'ballista_tower'
            ? ` • Arrow Slits: ${(bDef.maxGarrison | 0) > 0 ? `Active (${bDef.maxGarrison} squads)` : 'Hidden (0 squads)'}`
            : '';
        topBar.innerHTML = `
          <div class="pointer-events-auto rounded-2xl border border-slate-700/80 bg-slate-900/90 px-3.5 py-2 backdrop-blur-md shadow-xl">
            <div class="text-sm font-black text-amber-300">${bDef.name} <span class="text-xs text-slate-400 mono">(${bDef.id})</span></div>
            <div class="text-[10px] text-emerald-300 mt-0.5">Levels: ${getBuildingLevelCount(bDef) > 1 ? `1–${getBuildingLevelCount(bDef)} (+${bDef.trainSpeedBonusPctPerLevel ?? 0}% speed/lv)` : 'Fixed Lv.1'} • Fire points: ${firePointsOf(bDef).length}${garrisonNote}</div>
          </div>
        `;
      }

      if (bottomBar) {
        bottomBar.innerHTML = `
          ${
            canRecruit
              ? `<button type="button" id="ub-bld-toggle-door" class="rounded-lg px-3 py-1 text-xs font-bold transition cursor-pointer ${
                  this.bldPreviewDoorOpen ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                }">🚪 ${this.bldPreviewDoorOpen ? 'Gate Open' : 'Gate Closed'}</button>`
              : ''
          }
          <button type="button" id="ub-bld-toggle-scaf" class="rounded-lg px-3 py-1 text-xs font-bold transition cursor-pointer ${
            this.bldPreviewScaffold ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
          }">🏗️ Construction View</button>
          <div class="h-4 w-px bg-slate-700 mx-1"></div>
          <button type="button" id="ub-btn-jump-bld-anim" class="rounded-lg bg-sky-500 hover:bg-sky-400 px-3.5 py-1 text-xs font-black text-slate-950 shadow cursor-pointer">
            🎬 Edit Building Animations
          </button>
        `;
        bottomBar.querySelector('#ub-bld-toggle-door')?.addEventListener('click', () => {
          this.bldPreviewDoorOpen = !this.bldPreviewDoorOpen;
          this._spawnPreview3D();
        });
        bottomBar.querySelector('#ub-bld-toggle-scaf')?.addEventListener('click', () => {
          this.bldPreviewScaffold = !this.bldPreviewScaffold;
          this._spawnPreview3D();
        });
        bottomBar.querySelector('#ub-btn-jump-bld-anim')?.addEventListener('click', () => {
          this._openContextualAnimationLab(partialBuildingId ? { buildingId: partialBuildingId } : undefined);
        });
      }
    }
  }

  _applyUnitPreviewAnim(animMode) {
    if (!this.unitAnimator) return;
    const uStat = this.stateManager.unitStatsData.units?.[this.selectedUnitId];
    const uVis = this.stateManager.unitsVisualsData.units?.[this.selectedUnitId];
    const faction =
      uStat?.activeSkin && uStat.activeSkin !== 'default'
        ? uStat.activeSkin
        : (uStat?.race || uVis?.race || 'human');
    const data = this.stateManager.unitsVisualsData;
    const asLd = asLoadout(uVis, this.activeLoadoutId);
    if (animMode === 'walk' || animMode === 'gallop') {
      this.unitAnimator.cancelAction?.();
      const locoBase = uStat?.isMounted || uVis?.mountHierarchy ? 'gallop' : getLocomotionBase(asLd, faction);
      const clip = resolveClip(data, this.selectedUnitId, faction, locoBase);
      this.unitAnimator.setLocomotion(clip, 1.0);
    } else if (animMode === 'run' || animMode === 'charge' || animMode === 'retreat_run') {
      this.unitAnimator.cancelAction?.();
      const moveBase = uStat?.isMounted || uVis?.mountHierarchy ? 'gallop' : animMode;
      const clip = resolveClip(data, this.selectedUnitId, faction, moveBase);
      this.unitAnimator.setLocomotion(clip, 1.0);
    } else if (animMode === 'attack') {
      const idleClip = resolveClip(data, this.selectedUnitId, faction, 'idle');
      this.unitAnimator.setLocomotion(idleClip, 1.0);
      const cBase = getCombatBase(asLd, faction, data.prefabs);
      const clip = resolveClip(data, this.selectedUnitId, faction, cBase);
      this.unitAnimator.playAction(clip, { restart: true, loop: true });
    } else if (
      animMode === 'switch_weapon' ||
      animMode === 'block' ||
      animMode === 'die' ||
      animMode === 'take_damage' ||
      animMode === 'victory_cheer'
    ) {
      const idleClip = resolveClip(data, this.selectedUnitId, faction, 'idle');
      this.unitAnimator.setLocomotion(idleClip, 1.0);
      const clip = resolveClip(data, this.selectedUnitId, faction, animMode);
      this.unitAnimator.playAction(clip, { restart: true, loop: true });
    } else {
      this.unitAnimator.cancelAction?.();
      const idleClip = resolveClip(data, this.selectedUnitId, faction, 'idle');
      this.unitAnimator.setLocomotion(idleClip, 1.0);
    }
  }

  _bindUnitsEvents() {
    const leftEl = this.rootContainer.querySelector('#ub-left-sidebar');
    const rightEl = this.rootContainer.querySelector('#ub-right-inspector');

    leftEl?.querySelectorAll('[data-select-unit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedUnitId = btn.getAttribute('data-select-unit');
        this.activeLoadoutId = MAIN_LOADOUT;
        this._renderWorkspace();
      });
    });

    // Fix 1 (Part A): Create New Unit starting from default appearance (unarmed; Base Character & skins edited in Studio)
    leftEl?.querySelector('#ub-btn-create-unit')?.addEventListener('click', () => {
      const count = Object.keys(this.stateManager.unitStatsData.units || {}).length + 1;
      const newId = this.stateManager.createNewUnit({
        name: `New Unit #${count}`,
        race: this.selectedRaceId,
        baseCharId: DEFAULT_BASE_CHAR_ID,
        mountType: 'none',
        weaponR: 'none',
        weaponL: 'none'
      });
      this.selectedUnitId = newId;
      this.activeLoadoutId = MAIN_LOADOUT;
      this._renderWorkspace();
      this._toast(`Created new base unit "${newId}"`);
    });

    // Fix 1 (Part B): Copy Selected Unit (e.g. `swordsman`) with all its gear, mount & stats
    leftEl?.querySelector('#ub-btn-duplicate-unit')?.addEventListener('click', () => {
      const dupId = this.stateManager.duplicateUnit(this.selectedUnitId);
      if (dupId) {
        this.selectedUnitId = dupId;
        this.activeLoadoutId = MAIN_LOADOUT;
        this._renderWorkspace();
        this._toast(`Copied unit as "${dupId}"`);
      }
    });

    const handleDeleteUnitById = (delId) => {
      if (!this.stateManager.deleteUnit(delId)) return;
      const remaining = this.stateManager.getCombatUnitsForRace(this.selectedRaceId);
      if (!remaining.some((u) => u.id === this.selectedUnitId)) {
        this.selectedUnitId = remaining[0]?.id || '';
      }
      this._renderWorkspace();
      this._toast(`Deleted unit "${delId}"`);
    };

    rightEl?.querySelector('#ub-btn-delete-unit')?.addEventListener('click', () => {
      handleDeleteUnitById(this.selectedUnitId);
    });
    leftEl?.querySelector('#ub-btn-delete-unit-left')?.addEventListener('click', () => {
      handleDeleteUnitById(this.selectedUnitId);
    });
    leftEl?.querySelectorAll('[data-delete-unit-row]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleDeleteUnitById(btn.getAttribute('data-delete-unit-row'));
      });
    });

    // Portrait 1: Building Recruitment Portrait (Capture 3D / Upload / Clear)
    rightEl?.querySelector('#ub-btn-pose-capture-studio')?.addEventListener('click', () => {
      this.stateManager.saveAll();
      if (this.onOpenAnimationLab) {
        this.onOpenAnimationLab({
          contextualUnitId: this.selectedUnitId,
          initialCategory: 'units',
          initialAnim: this.previewAnimBase || 'idle',
          initialLoadoutIdx: this.activeLoadoutId && this.activeLoadoutId !== 'main' ? 1 : 0,
          initialInspectorTab: 'icons'
        });
      }
    });
    rightEl?.querySelector('#ub-btn-capture-recruit-portrait')?.addEventListener('click', () => {
      const dataUrl = this._captureUnit3DPortraitDataUrl(this.selectedUnitId, 'bust');
      if (dataUrl) {
        this.stateManager.setUnitPortraits(this.selectedUnitId, { recruitPortraitUrl: dataUrl });
        this._renderWorkspace();
        this._toast('Captured 3D Building Recruitment Portrait!');
      }
    });
    const recUploadInp = rightEl?.querySelector('#ub-input-upload-recruit-portrait');
    rightEl?.querySelector('#ub-btn-upload-recruit-portrait')?.addEventListener('click', () => recUploadInp?.click());
    recUploadInp?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        this.stateManager.setUnitPortraits(this.selectedUnitId, { recruitPortraitUrl: String(reader.result) });
        this._renderWorkspace();
        this._toast('Uploaded Building Recruitment Portrait!');
      };
      reader.readAsDataURL(file);
    });
    rightEl?.querySelector('#ub-btn-clear-recruit-portrait')?.addEventListener('click', () => {
      this.stateManager.setUnitPortraits(this.selectedUnitId, { recruitPortraitUrl: null });
      this._renderWorkspace();
    });

    // Portrait 2: Multi-Squad Selection Bar Icon (Capture 3D / Upload / Clear)
    rightEl?.querySelector('#ub-btn-capture-squad-icon')?.addEventListener('click', () => {
      const dataUrl = this._captureUnit3DPortraitDataUrl(this.selectedUnitId, 'bust');
      if (dataUrl) {
        this.stateManager.setUnitPortraits(this.selectedUnitId, { squadCardIconUrl: dataUrl });
        this._renderWorkspace();
        this._toast('Captured 3D Multi-Squad Selection Icon!');
      }
    });
    const sqUploadInp = rightEl?.querySelector('#ub-input-upload-squad-icon');
    rightEl?.querySelector('#ub-btn-upload-squad-icon')?.addEventListener('click', () => sqUploadInp?.click());
    sqUploadInp?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        this.stateManager.setUnitPortraits(this.selectedUnitId, { squadCardIconUrl: String(reader.result) });
        this._renderWorkspace();
        this._toast('Uploaded Multi-Squad Selection Icon!');
      };
      reader.readAsDataURL(file);
    });
    rightEl?.querySelector('#ub-btn-clear-squad-icon')?.addEventListener('click', () => {
      this.stateManager.setUnitPortraits(this.selectedUnitId, { squadCardIconUrl: null });
      this._renderWorkspace();
    });

    // Visual Icon Picker Grid Buttons (Recruit, Squad Bar, Map & Flag Placeholder)
    rightEl?.querySelectorAll('[data-ub-pick-icon-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = btn.getAttribute('data-ub-pick-icon-slot');
        const key = btn.getAttribute('data-ub-pick-icon-key') || 'auto';
        const customEntry = (this.stateManager.unitStatsData.customPlaceholderIcons || []).find((c) => c.id === key);
        if (slot === 'recruit') {
          this.stateManager.setUnitPortraits(this.selectedUnitId, {
            recruitIconKey: key,
            recruitPortraitUrl: customEntry ? customEntry.dataUrl : null
          });
        } else if (slot === 'squad') {
          this.stateManager.setUnitPortraits(this.selectedUnitId, {
            squadCardIconKey: key,
            squadCardIconUrl: customEntry ? customEntry.dataUrl : null
          });
        } else if (slot === 'placeholder') {
          if (this.activeLoadoutId && this.activeLoadoutId !== MAIN_LOADOUT) {
            this.stateManager.setUnitPortraits(this.selectedUnitId, {
              placeholderIconKeySet2: key,
              placeholderIconUrlSet2: customEntry ? customEntry.dataUrl : null
            });
          } else {
            this.stateManager.setUnitPortraits(this.selectedUnitId, {
              placeholderIconKey: key,
              placeholderIconUrl: customEntry ? customEntry.dataUrl : null
            });
          }
        }
        this._renderWorkspace();
      });
    });

    const addLibInp = rightEl?.querySelector('#ub-input-add-default-library-icon');
    rightEl?.querySelector('#ub-btn-add-default-library-icon')?.addEventListener('click', () => addLibInp?.click());
    addLibInp?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result);
        const baseLabel = file.name.replace(/\.[^.]+$/, '') || 'Custom Icon';
        const iconId = this.stateManager.addCustomPlaceholderIcon({ label: baseLabel, dataUrl });
        if (iconId) {
          this._renderWorkspace();
          this._toast(`Added "${baseLabel}" to Default Icon Library!`);
        }
      };
      reader.readAsDataURL(file);
    });

    rightEl?.querySelector('#ub-select-recruit-icon')?.addEventListener('change', (e) => {
      this.stateManager.setUnitPortraits(this.selectedUnitId, {
        recruitIconKey: e.target.value,
        recruitPortraitUrl: null
      });
      this._renderWorkspace();
    });

    rightEl?.querySelector('#ub-select-squad-icon')?.addEventListener('change', (e) => {
      this.stateManager.setUnitPortraits(this.selectedUnitId, {
        squadCardIconKey: e.target.value,
        squadCardIconUrl: null
      });
      this._renderWorkspace();
    });

    rightEl?.querySelector('#ub-select-placeholder-icon')?.addEventListener('change', (e) => {
      const val = e.target.value;
      const customEntry = (this.stateManager.unitStatsData.customPlaceholderIcons || []).find((c) => c.id === val);
      this.stateManager.setUnitPortraits(this.selectedUnitId, {
        placeholderIconKey: val,
        placeholderIconUrl: customEntry ? customEntry.dataUrl : null
      });
      this._renderWorkspace();
    });

    const phUploadInp = rightEl?.querySelector('#ub-input-upload-placeholder-icon');
    rightEl?.querySelector('#ub-btn-upload-placeholder-icon')?.addEventListener('click', () => phUploadInp?.click());
    phUploadInp?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result);
        const baseLabel = file.name.replace(/\.[^.]+$/, '') || 'Custom Symbol';
        const iconId = this.stateManager.addCustomPlaceholderIcon({ label: baseLabel, dataUrl });
        if (iconId) {
          this.stateManager.setUnitPortraits(this.selectedUnitId, {
            placeholderIconKey: iconId,
            placeholderIconUrl: dataUrl
          });
          this._renderWorkspace();
          this._toast(`Added "${baseLabel}" to Placeholder Symbols!`);
        }
      };
      reader.readAsDataURL(file);
    });

    // Fix 5: Mount dropdown (`None`, `Warhorse`, `Dire Wolf`, `War Chameleon`)
    rightEl?.querySelector('#ub-unit-mount-select')?.addEventListener('change', (e) => {
      const mountType = e.target.value;
      this.stateManager.setUnitMount(this.selectedUnitId, mountType);
      this._renderWorkspace();
    });

    // Loadout switch / add / delete
    rightEl?.querySelectorAll('[data-unit-loadout]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeLoadoutId = btn.getAttribute('data-unit-loadout') || MAIN_LOADOUT;
        this._renderWorkspace();
      });
    });

    rightEl?.querySelector('#ub-btn-add-loadout')?.addEventListener('click', () => {
      const uVis = this.stateManager.unitsVisualsData.units[this.selectedUnitId];
      if (!uVis) return;
      if (!uVis.loadouts) uVis.loadouts = {};
      uVis.loadouts.loadout2 = {
        label: 'Set 2',
        equipment: JSON.parse(JSON.stringify(uVis.equipment || {}))
      };
      this.activeLoadoutId = 'loadout2';
      restow(this.stateManager.unitsVisualsData, uVis);
      this.stateManager.saveAll();
      this._renderWorkspace();
    });

    rightEl?.querySelector('#ub-btn-del-loadout')?.addEventListener('click', () => {
      const uVis = this.stateManager.unitsVisualsData.units[this.selectedUnitId];
      if (!uVis?.loadouts) return;
      delete uVis.loadouts;
      this.activeLoadoutId = MAIN_LOADOUT;
      restow(this.stateManager.unitsVisualsData, uVis);
      this.stateManager.saveAll();
      this._renderWorkspace();
    });

    // Fix 4: Equip Hand Weapon Types (`weapon_socket_R`, `weapon_socket_L`) on the active Weapon Set
    rightEl?.querySelectorAll('[data-unit-weapon-type]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const socket = sel.getAttribute('data-unit-weapon-type');
        this.stateManager.setUnitLoadoutWeaponType(
          this.selectedUnitId,
          this.activeLoadoutId,
          socket,
          sel.value
        );
        this._renderWorkspace();
      });
    });

    // Fix 2 & Per-Set Capabilities: Single toggle button for each secondary formation & combat mode
    rightEl?.querySelectorAll('[data-unit-formation-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fId = btn.getAttribute('data-unit-formation-toggle');
        this.stateManager.toggleUnitLoadoutCapability(this.selectedUnitId, this.activeLoadoutId, 'formation', fId);
        this._renderWorkspace();
      });
    });

    rightEl?.querySelectorAll('[data-unit-mode-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mId = btn.getAttribute('data-unit-mode-toggle');
        this.stateManager.toggleUnitLoadoutCapability(this.selectedUnitId, this.activeLoadoutId, 'mode', mId);
        this._renderWorkspace();
      });
    });

    rightEl?.querySelectorAll('[data-unit-bool]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const key = chk.getAttribute('data-unit-bool');
        const uStat = this.stateManager.unitStatsData.units[this.selectedUnitId];
        if (!uStat) return;
        uStat[key] = Boolean(chk.checked);
        this.stateManager.saveAll();
        this._renderWorkspace();
      });
    });

    const unitTraitChange = (fn) => {
      const uStat = this.stateManager.unitStatsData.units[this.selectedUnitId];
      if (!uStat) return;
      const next = fn(new Set(normalizeIdList(uStat.buildTraits)));
      if (next.size) uStat.buildTraits = Array.from(next);
      else delete uStat.buildTraits;
      this.stateManager.saveAll();
      this._renderWorkspace({ preserveCamera: true });
    };
    bindChipPickers(rightEl, {
      'unit-trait': {
        add: (id) => unitTraitChange((cur) => cur.add(id)),
        remove: (id) => unitTraitChange((cur) => (cur.delete(id), cur))
      }
    });

    rightEl?.querySelectorAll('[data-worker-bool]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const key = chk.getAttribute('data-worker-bool');
        const uStat = this.stateManager.unitStatsData.units[this.selectedUnitId];
        if (!uStat) return;
        if (!uStat.workerGathering) uStat.workerGathering = {};
        uStat.workerGathering[key] = Boolean(chk.checked);
        this.stateManager.scheduleSave();
      });
    });

    rightEl?.querySelectorAll('[data-worker-resource]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const resKey = chk.getAttribute('data-worker-resource');
        const uStat = this.stateManager.unitStatsData.units[this.selectedUnitId];
        if (!uStat) return;
        if (!uStat.workerGathering) uStat.workerGathering = {};
        if (!uStat.workerGathering.allowedResources) {
          uStat.workerGathering.allowedResources = { wood: true, stone: true, iron: true, coins: true };
        }
        uStat.workerGathering.allowedResources[resKey] = Boolean(chk.checked);
        this.stateManager.saveAll();
        this._renderWorkspace();
      });
    });

    rightEl?.querySelectorAll('[data-unit-str]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const key = inp.getAttribute('data-unit-str');
        const uStat = this.stateManager.unitStatsData.units[this.selectedUnitId];
        if (!uStat) return;
        uStat[key] = inp.value;
        if (key === 'name' && this.stateManager.unitsVisualsData?.units?.[this.selectedUnitId]) {
          this.stateManager.unitsVisualsData.units[this.selectedUnitId].displayName = inp.value;
        }
        this.stateManager.scheduleSave();
      });
    });

    installHoverTips(rightEl);
    rightEl?.querySelectorAll('[data-unit-field]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const pathStr = inp.getAttribute('data-unit-field');
        const val = Number(inp.value);
        if (!Number.isFinite(val)) return;
        const uStat = this.stateManager.unitStatsData.units[this.selectedUnitId];
        if (!uStat) return;
        // Duration fields are typed in seconds and stored as sim ticks.
        const unitScale = Number(inp.getAttribute('data-unit-scale')) || 1;
        const stored = unitScale !== 1 ? Math.max(1, Math.round(val * unitScale)) : val;
        if (pathStr === 'radiusMeters') {
          if (val <= 0) return;
          // Size drives the model too: its scale (and the selection circle inside it) follows the same ratio.
          const vis = this.stateManager.unitsVisualsData?.units?.[this.selectedUnitId];
          const before = Number(uStat.radiusMeters) || 0.57;
          if (vis && before > 0) vis.scale = Math.round((Number(vis.scale ?? 1) * (val / before)) * 10000) / 10000;
        }
        setNestedField(uStat, pathStr, stored);
        this.stateManager.scheduleSave();
        if (pathStr.startsWith('workerGathering.')) this._refreshWorkStatsCaptions(rightEl, uStat);
        if (pathStr === 'radiusMeters') this._spawnPreview3D?.();
      });
    });
  }

  /** Keeps the green captions of the Work Stats panel (rate per second, carry total) in step with the numbers being typed. */
  _refreshWorkStatsCaptions(root, uStat) {
    const wg = uStat?.workerGathering || {};
    const defaults = { wood: 3.5, stone: 4.8, iron: 5.5, coins: 5.0 };
    const batch = Number(wg.batchYield ?? 15) || 15;
    root?.querySelectorAll('[data-rate-for]').forEach((el) => {
      const k = el.getAttribute('data-rate-for');
      const sec = Math.max(0.5, Number(wg.harvestTimeSecByResource?.[k] ?? defaults[k]) || 3.5);
      el.textContent = `${(batch / sec).toFixed(1)}/s`;
    });
    const tot = root?.querySelector('#ub-carry-total');
    if (tot) {
      const bonus = Number(tot.getAttribute('data-carry-bonus')) || 0;
      tot.textContent = bonus ? `+${bonus} from gear = ${(Number(wg.carryCapacity ?? 45) || 45) + bonus} total` : 'no gear bonus';
    }
  }

  /** Square crop of the current 3D building view (grid hidden) as a small PNG for the build-menu icon. */
  _captureBuildingIconDataUrl() {
    if (!this.renderer || !this.scene || !this.camera) return null;
    const grid = this.pedestalGroup?.children?.find((c) => c.isGridHelper);
    const prev = grid ? grid.visible : true;
    if (grid) grid.visible = false;
    try {
      this.renderer.render(this.scene, this.camera);
      const src = this.renderer.domElement;
      const side = Math.min(src.width, src.height) || 0;
      if (!side) return null;
      const cv = document.createElement('canvas');
      cv.width = cv.height = 96;
      cv.getContext('2d').drawImage(src, Math.floor((src.width - side) / 2), Math.floor((src.height - side) / 2), side, side, 0, 0, 96, 96);
      const url = cv.toDataURL('image/png');
      if (url.startsWith('data:image/')) this._toast('Captured building icon');
      return url.startsWith('data:image/') ? url : null;
    } catch (_) {
      return null;
    } finally {
      if (grid) grid.visible = prev;
      this.renderer.render(this.scene, this.camera);
    }
  }

  /** @param {string} [partialTargetId] bind to this building instead of the Buildings-tab selection (Partial Buildings tab). */
  _bindBuildingsEvents(partialTargetId) {
    let boundBuildingId = partialTargetId || this.selectedBuildingId;
    const syncSelection = () => { if (!partialTargetId) this.selectedBuildingId = boundBuildingId; };
    const leftEl = this.rootContainer.querySelector('#ub-left-sidebar');
    const rightEl = this.rootContainer.querySelector('#ub-right-inspector');

    const rulesUi = (this.fpState || (this.fpState = { selectedFirePointId: null })).rules || (this.fpState.rules = { reqIdx: 0 });
    rulesUi.raceId = this.selectedRaceId;
    bindBuildingRulesPanel(rightEl, {
      ui: rulesUi,
      getBDef: () => this.stateManager.buildingsData.buildings[boundBuildingId],
      getBuildingsData: () => this.stateManager.buildingsData,
      getBuildingId: () => boundBuildingId,
      save: () => this.stateManager.scheduleSave(),
      saveSoon: () => this.stateManager.scheduleSave(),
      render: () => this._renderWorkspace(),
      previewChanged: () => this._spawnPreview3D(),
      captureBuildingIcon: () => this._captureBuildingIconDataUrl()
    });

    bindIconControls(leftEl, {
      accept: (key) => String(key).startsWith('cat:'),
      set: (key, url) => {
        const cid = key.slice(4);
        const list = getBuildingCategoriesForRace(this.stateManager.buildingsData, this.selectedRaceId);
        const cat = list.find((c) => c.id === cid);
        if (cat) {
          cat.icon = url;
          setBuildingCategoriesForRace(this.stateManager.buildingsData, this.selectedRaceId, list);
          this.stateManager.scheduleSave();
          this._renderWorkspace({ preserveCamera: true });
        }
      },
      clear: (key) => {
        const cid = key.slice(4);
        const list = getBuildingCategoriesForRace(this.stateManager.buildingsData, this.selectedRaceId);
        const cat = list.find((c) => c.id === cid);
        if (cat) {
          delete cat.icon;
          setBuildingCategoriesForRace(this.stateManager.buildingsData, this.selectedRaceId, list);
          this.stateManager.scheduleSave();
          this._renderWorkspace({ preserveCamera: true });
        }
      }
    });

    bindFirePointsEvents(rightEl, {
      getBDef: () => this.stateManager.buildingsData.buildings[boundBuildingId],
      getShared: () => null,
      getState: () => this.fpState || (this.fpState = { selectedFirePointId: null }),
      save: () => this.stateManager.scheduleSave(),
      rerender: () => this._renderWorkspace(),
      toast: (m) => this._toast(m, 3500)
    });

    leftEl?.querySelectorAll('[data-bld-list-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setBuildingListFilter(btn.getAttribute('data-bld-list-filter'));
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    leftEl?.querySelectorAll('[data-select-building]').forEach((btn) => {
      btn.addEventListener('click', () => {
        boundBuildingId = btn.getAttribute('data-select-building');
        syncSelection();
        this.bldPreviewLevel = 1;
        this._renderWorkspace({ preserveCamera: false });
      });
    });

    leftEl?.querySelector('#ub-btn-create-building')?.addEventListener('click', () => {
      const count = getOrderedBuildingsList(this.stateManager.buildingsData, false, this.selectedRaceId).length + 1;
      const newId = this.stateManager.createNewBuilding({
        name: `New Building #${count}`,
        race: this.selectedRaceId
      });
      if (newId) {
        boundBuildingId = newId;
        syncSelection();
        this.bldPreviewLevel = 1;
        this._renderWorkspace({ preserveCamera: false });
        this._toast(`Created new building "${newId}"`);
      } else {
        this._toast('Could not create building', 4500);
      }
    });

    const handleDeleteBuildingById = (delId) => {
      if (!this.stateManager.deleteBuilding(delId)) return;
      if (!this.stateManager.buildingsData.buildings?.[boundBuildingId]) {
        boundBuildingId = getFirstBuildingId(this.stateManager.buildingsData, false, this.selectedRaceId);
        syncSelection();
        this.bldPreviewLevel = 1;
      }
      this._renderWorkspace({ preserveCamera: false });
      this._toast(`Deleted building "${delId}"`);
    };

    leftEl?.querySelector('#ub-btn-delete-building-left')?.addEventListener('click', () => {
      handleDeleteBuildingById(boundBuildingId);
    });

    leftEl?.querySelectorAll('[data-delete-building-row]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleDeleteBuildingById(btn.getAttribute('data-delete-building-row'));
      });
    });

    rightEl?.querySelectorAll('[data-bld-preview-level]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.bldPreviewLevel = Number(btn.getAttribute('data-bld-preview-level')) || 1;
        this._renderWorkspace();
      });
    });

    rightEl?.querySelector('#ub-btn-edit-bld-skins-studio')?.addEventListener('click', () => {
      this._openContextualAnimationLab({ initialInspectorTab: 'gear' });
    });

    const applyBuildingSkin = (sid) => {
      const sk = dataRegistry.getBuildingSkin(boundBuildingId);
      if (!sk && (!sid || sid === 'default')) {
        this._renderWorkspace();
        return;
      }
      if (!sk) return;
      const res = dataRegistry.setActiveBuildingSkin(boundBuildingId, sid || 'default');
      if (!res.ok) {
        this._toast(res.error || 'Could not apply building skin', 4500);
        return;
      }
      this._renderWorkspace();
    };
    rightEl?.querySelector('[data-bld-skin-select]')?.addEventListener('change', (e) => {
      applyBuildingSkin(e.target.value);
    });
    rightEl?.querySelectorAll('[data-bld-skin-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyBuildingSkin(btn.getAttribute('data-bld-skin-pick'));
      });
    });

    rightEl?.querySelector('#ub-bld-preview-level-select')?.addEventListener('change', (e) => {
      this.bldPreviewLevel = Number(e.target.value) || 1;
      this._renderWorkspace();
    });

    // Two Explicit Toggles: Has Levels & Has fire points
    rightEl?.querySelector('#ub-bld-toggle-has-levels')?.addEventListener('click', () => {
      const bDef = this.stateManager.buildingsData.buildings[boundBuildingId];
      if (!bDef) return;
      bDef.canAutoLevel = !bDef.canAutoLevel;
      if (bDef.canAutoLevel && (bDef.maxLevel | 0) < 2) {
        bDef.maxLevel = 3;
      }
      this.stateManager.saveAll();
      this._renderWorkspace();
    });

    rightEl?.querySelector('[data-bld-hitbox]')?.addEventListener('click', () => {
      const id = boundBuildingId;
      const bDef = this.stateManager.buildingsData.buildings[id];
      if (!bDef || this._hitboxLab) return;
      this._hitboxLab = openHitboxLab({
        title: bDef.name || id,
        colliders: bDef.colliders || [],
        createModel: () => modelProvider.createBuildingModel(id, { level: 1, isCompleted: true, team: 1, buildingDefOverride: bDef }).group,
        onSave: (list) => {
          if (list.length) bDef.colliders = list; else delete bDef.colliders;
          this.stateManager.saveAll();
          this._renderWorkspace();
        },
        onClose: () => { this._hitboxLab = null; }
      });
    });

    rightEl?.querySelector('[data-bld-race-select]')?.addEventListener('change', (e) => {
      const bDef = this.stateManager.buildingsData.buildings?.[boundBuildingId];
      if (!bDef) return;
      const nextRace = e.target.value;
      if (!nextRace || nextRace === 'shared') delete bDef.race;
      else bDef.race = nextRace;
      this.stateManager.saveAll();
      this._renderWorkspace({ preserveCamera: true });
    });

    rightEl?.querySelectorAll('[data-bld-str]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const key = inp.getAttribute('data-bld-str');
        const bDef = this.stateManager.buildingsData.buildings[boundBuildingId];
        if (!bDef) return;
        bDef[key] = inp.value;
        this.stateManager.scheduleSave();
        if (key === 'mountedBallistaUnitId') {
          this._spawnPreview3D();
        }
      });
    });

    rightEl?.querySelectorAll('[data-bld-bool]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const key = chk.getAttribute('data-bld-bool');
        const bDef = this.stateManager.buildingsData.buildings[boundBuildingId];
        if (!bDef) return;
        bDef[key] = Boolean(chk.checked);
        this.stateManager.scheduleSave();
      });
    });

    // Which partial buildings this building is a base for, and which build traits it needs.
    const chipHandlers = (field) => ({
      add: (id) => {
        const bDef = this.stateManager.buildingsData.buildings[boundBuildingId];
        if (!bDef) return;
        bDef[field] = Array.from(new Set([...normalizeIdList(bDef[field]), id]));
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      },
      remove: (id) => {
        const bDef = this.stateManager.buildingsData.buildings[boundBuildingId];
        if (!bDef) return;
        const next = normalizeIdList(bDef[field]).filter((x) => x !== id);
        if (next.length) bDef[field] = next;
        else delete bDef[field];
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      }
    });
    bindChipPickers(rightEl, { 'bld-req': chipHandlers('buildRequirements') });

    rightEl?.querySelectorAll('[data-bld-field]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const field = inp.getAttribute('data-bld-field');
        const val = Number(inp.value);
        if (!Number.isFinite(val)) return;
        const bDef = this.stateManager.buildingsData.buildings[boundBuildingId];
        if (!bDef) return;

        if (field === 'buildTimeSec') {
          bDef.buildTimeTicks = Math.max(20, Math.round(val * 20));
        } else if (field === 'arrowProtectionPct') {
          bDef.arrowProtectionPermille = Math.max(0, Math.min(950, Math.round(val * 10)));
        } else if (field === 'meleeProtectionPct') {
          bDef.meleeProtectionPermille = Math.max(0, Math.min(950, Math.round(val * 10)));
        } else {
          setNestedField(bDef, field, val);
        }

        this.stateManager.scheduleSave();
        if (
          field === 'footprintLength' ||
          field === 'footprintWidth' ||
          field === 'footprintRadiusMeters' ||
          field === 'maxGarrison' ||
          field === 'maxLevel'
        ) {
          this._spawnPreview3D();
        }
      });
    });

    // Per-option unlockLevel / trainTimeSec / xpReward / cost.coins edits
    rightEl?.querySelectorAll('[data-bld-opt-idx]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const idx = Number(inp.getAttribute('data-bld-opt-idx'));
        const key = inp.getAttribute('data-bld-opt-key');
        const val = Number(inp.value);
        const bDef = this.stateManager.buildingsData.buildings[boundBuildingId];
        const opt = bDef?.options?.[idx];
        if (!opt || !Number.isFinite(val)) return;

        if (key === 'unlockLevel') {
          opt.unlockLevel = Math.max(1, val | 0);
        } else if (key === 'trainTimeSec') {
          opt.trainTicks = Math.max(20, Math.round(val * 20));
        } else if (key === 'xpReward') {
          opt.xpReward = Math.max(0, val | 0);
        } else if (key === 'cost.coins') {
          if (!opt.cost) opt.cost = { coins: 0, wood: 0, stone: 0, iron: 0 };
          opt.cost.coins = Math.max(0, val | 0);
        }
        this.stateManager.scheduleSave();
      });
    });

    // Remove recruitment option from building
    rightEl?.querySelectorAll('[data-bld-del-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-bld-del-opt'));
        const bDef = this.stateManager.buildingsData.buildings[boundBuildingId];
        if (!bDef || !Array.isArray(bDef.options)) return;
        bDef.options.splice(idx, 1);
        this.stateManager.saveAll();
        this._renderWorkspace();
      });
    });

    // Add unit recruitment option to this building at chosen unlock level
    rightEl?.querySelector('#ub-btn-add-unit-to-bld')?.addEventListener('click', () => {
      const uid = rightEl.querySelector('#ub-bld-add-unit-select')?.value;
      const unlockLv = Number(rightEl.querySelector('#ub-bld-add-unit-level')?.value) || 1;
      const bDef = this.stateManager.buildingsData.buildings[boundBuildingId];
      const uStat = this.stateManager.unitStatsData.units?.[uid];
      if (!bDef || !uStat) return;

      if (!Array.isArray(bDef.options)) bDef.options = [];
      bDef.options.push({
        id: uid,
        name: uStat.name || uid,
        kind: 'unit',
        unitType: uid,
        unlockLevel: Math.max(1, unlockLv | 0),
        cost: JSON.parse(JSON.stringify(uStat.cost || { coins: 150, wood: 0, stone: 0, iron: 30 })),
        trainTicks: 120,
        xpReward: 40
      });
      this.stateManager.saveAll();
      this._renderWorkspace();
      this._toast(`Added ${uStat.name} to ${bDef.name} at Level ${unlockLv}`);
    });
  }

  _bindAddonsEvents() {
    const leftEl = this.rootContainer.querySelector('#ub-left-sidebar');
    const rightEl = this.rootContainer.querySelector('#ub-right-inspector');

    leftEl?.querySelectorAll('[data-addon-select-building]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedBuildingId = btn.getAttribute('data-addon-select-building');
        this._renderWorkspace({ preserveCamera: false });
      });
    });



    rightEl?.querySelectorAll('[data-addon-del-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sIdx = Number(btn.getAttribute('data-addon-del-slot'));
        const bDef = this.stateManager.buildingsData.buildings?.[this.selectedBuildingId];
        if (!bDef) return;
        delete bDef.slots;
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: false });
      });
    });

    rightEl?.querySelectorAll('[data-addon-slot-num]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const [sIdxStr, field] = inp.getAttribute('data-addon-slot-num').split(':');
        const bDef = this.stateManager.buildingsData.buildings?.[this.selectedBuildingId];
        const slot = bDef?.slots && !Array.isArray(bDef.slots) ? bDef.slots : null;
        if (!slot) return;
        const raw = Number(inp.value);
        if (!Number.isFinite(raw)) {
          inp.value = String(slot[field] ?? 1);
          return;
        }
        const val = field === 'count' ? Math.max(1, Math.min(24, Math.round(raw))) : Math.max(1, Math.min(60, raw));
        slot[field] = val;
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-addon-add-allowed]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const sIdx = Number(sel.getAttribute('data-addon-add-allowed'));
        const bId = sel.value;
        const bDef = this.stateManager.buildingsData.buildings?.[this.selectedBuildingId];
        const slot = bDef?.slots && !Array.isArray(bDef.slots) ? bDef.slots : null;
        if (!slot || !bId) return;
        if (!Array.isArray(slot.allowed)) slot.allowed = [];
        if (!slot.allowed.some((a) => a.buildingId === bId)) {
          slot.allowed.push({ buildingId: bId });
        }
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-addon-del-allowed]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [sIdxStr, aIdxStr] = btn.getAttribute('data-addon-del-allowed').split(':');
        const bDef = this.stateManager.buildingsData.buildings?.[this.selectedBuildingId];
        const slot = bDef?.slots && !Array.isArray(bDef.slots) ? bDef.slots : null;
        if (!slot || !Array.isArray(slot.allowed) || slot.allowed.length <= 1) return;
        slot.allowed.splice(Number(aIdxStr), 1);
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-addon-allowed-segs]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const [, aIdxStr] = inp.getAttribute('data-addon-allowed-segs').split(':');
        const bDef = this.stateManager.buildingsData.buildings?.[this.selectedBuildingId];
        const entry = !Array.isArray(bDef?.slots) ? bDef?.slots?.allowed?.[Number(aIdxStr)] : null;
        if (!entry) return;
        const v = Math.max(1, Math.min(6, Math.round(Number(inp.value) || 1)));
        if (v > 1) entry.occupiesSegments = v;
        else delete entry.occupiesSegments;
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-addon-allowed-minlv]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const [, aIdxStr] = inp.getAttribute('data-addon-allowed-minlv').split(':');
        const bDef = this.stateManager.buildingsData.buildings?.[this.selectedBuildingId];
        const entry = !Array.isArray(bDef?.slots) ? bDef?.slots?.allowed?.[Number(aIdxStr)] : null;
        if (!entry) return;
        const v = Math.max(1, Math.min(10, Math.round(Number(inp.value) || 1)));
        if (v > 1) entry.minSegmentLevel = v;
        else delete entry.minSegmentLevel;
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    const getBDef = () => this.stateManager.buildingsData.buildings?.[this.selectedBuildingId];
    const fpSt = this.fpState || (this.fpState = { selectedFirePointId: null });
    const rulesUi = fpSt.rules || (fpSt.rules = { reqIdx: 0 });
    rulesUi.raceId = this.selectedRaceId;
    const enMap = this.addonsEnabledFeatures || (this.addonsEnabledFeatures = {});
    const openMap = this.addonsOpenFeatures || (this.addonsOpenFeatures = {});

    rightEl?.querySelector('#ub-addon-feature-add')?.addEventListener('click', () => {
      const sel = rightEl.querySelector('#ub-addon-feature-select');
      const key = sel?.value;
      const bDef = getBDef();
      if (!key || !bDef) return;
      const bId = this.selectedBuildingId;
      if (key === 'slots' && !bDef.slots) {
        const scopeRace = bDef.race && bDef.race !== 'shared' ? bDef.race : this.selectedRaceId;
        const candidates = getOrderedBuildingsList(this.stateManager.buildingsData, true, scopeRace).filter(
          (cand) => cand.id !== bDef.id
        );
        const defaultAllowed =
          candidates.find((c) => c.id === 'watchtower')?.id || candidates[0]?.id || '';
        if (!defaultAllowed) {
          this._toast('No other building available for this race to assign to slot.', 3500);
          return;
        }
        const isSpanPiece = !!bDef.partialOnly && (bDef.partialBases || []).length === 0 && /wall|fence|bridge/.test(bDef.id);
        bDef.slots = {
          shape: isSpanPiece ? 'onSpan' : 'circle',
          ...(isSpanPiece
            ? {}
            : { count: 4, radiusMeters: Math.max(6, Math.round((Number(bDef.footprintRadiusMeters) || 5) + 4)) }),
          allowed: [{ buildingId: defaultAllowed }]
        };
      }
      if (!enMap[bId]) enMap[bId] = {};
      enMap[bId][key] = true;
      openMap[key] = true;
      if (key === 'firePoints' && firePointsOf(bDef).length === 0) {
        if (!Array.isArray(bDef.parts)) bDef.parts = [];
        const np = newPart('fire_point', { id: 'fire', name: 'Fire point', pos: [0, 6.5, 0] }, bDef.parts);
        bDef.parts.push(np);
        fpSt.selectedFirePointId = np.id;
      } else if (key === 'garrison' && !(bDef.maxGarrison > 0)) {
        bDef.maxGarrison = 2;
      } else if (key === 'walkable' && !(bDef.walkableTop || bDef.walkableDeck)) {
        bDef.walkableTop = true;
        bDef.topHeightMeters = Number(bDef.topHeightMeters) || 4.2;
      } else if (key === 'dropoffEntry') {
        bDef.isResourceDropoff = true;
        if (!bDef.dropoffEntry) bDef.dropoffEntry = { enter: true, maxCompaniesInside: 0 };
      } else if (key === 'accessPoints' && !(bDef.accessPoints?.length > 0)) {
        bDef.accessPoints = normalizeAccessPoints([{ ground: [0, 5], top: [0, 0], layer: 'wallTop' }]);
      }
      this.stateManager.saveAll();
      this._renderWorkspace({ preserveCamera: true });
    });

    rightEl?.querySelectorAll('[data-addon-del-feature]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const key = btn.getAttribute('data-addon-del-feature');
        const bDef = getBDef();
        if (!key || !bDef) return;
        const bId = this.selectedBuildingId;
        if (enMap[bId]) delete enMap[bId][key];
        if (key === 'slots') {
          delete bDef.slots;
        } else if (key === 'firePoints') {
          if (Array.isArray(bDef.parts)) {
            bDef.parts = bDef.parts.filter((q) => q.kind !== 'fire_point');
            for (const q of bDef.parts) if (q.parent && !bDef.parts.some((x) => x.id === q.parent)) q.parent = null;
          }
          fpSt.selectedFirePointId = null;
        } else if (key === 'partialSegments' || key === 'replaceVariants') {
          const kind = key === 'partialSegments' ? 'segment' : 'building';
          const types = this.stateManager.linearStructuresData?.types || {};
          const keep = normalizeIdList(bDef.partialBases).filter((id) => (types[id]?.kind || 'segment') !== kind);
          for (const id of Object.keys(bDef.partialBaseLevels || {})) if (!keep.includes(id)) delete bDef.partialBaseLevels[id];
          if (keep.length) bDef.partialBases = keep; else delete bDef.partialBases;
        } else if (key === 'garrison') {
          bDef.maxGarrison = 0;
        } else if (key === 'envAbilities') {
          delete bDef.abilities;
          delete bDef.abilityRadiusMeters;
        } else if (key === 'walkable') {
          delete bDef.walkableTop;
          delete bDef.walkableDeck;
          delete bDef.topHeightMeters;
        } else if (key === 'accessPoints') {
          delete bDef.accessPoints;
        } else if (key === 'dropoffEntry') {
          bDef.isResourceDropoff = false;
          delete bDef.dropoffEntry;
        }
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-addon-walkable]').forEach((el) => {
      el.addEventListener('change', () => {
        const bDef = getBDef();
        if (!bDef) return;
        if (el.getAttribute('data-addon-walkable') === 'type') {
          const deck = el.value === 'deck';
          bDef.walkableDeck = deck || undefined;
          bDef.walkableTop = !deck || undefined;
          if (deck) delete bDef.topHeightMeters; else bDef.topHeightMeters = Number(bDef.topHeightMeters) || 4.2;
          if (!bDef.walkableDeck) delete bDef.walkableDeck;
          if (!bDef.walkableTop) delete bDef.walkableTop;
        } else {
          bDef.topHeightMeters = Math.max(0.5, Math.min(30, Number(el.value) || 4.2));
        }
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-addon-dropoff]').forEach((el) => {
      el.addEventListener('change', () => {
        const bDef = getBDef();
        if (!bDef) return;
        const e = (bDef.dropoffEntry = { enter: true, maxCompaniesInside: 0, ...(bDef.dropoffEntry || {}) });
        if (el.getAttribute('data-addon-dropoff') === 'enter') e.enter = Boolean(el.checked);
        else e.maxCompaniesInside = Math.max(0, Math.min(20, Math.round(Number(el.value) || 0)));
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    // Access points: only how many there are. Each one's position is placed in the Animation Lab.
    const changeAccessPointCount = (delta) => {
      const bDef = getBDef();
      if (!bDef) return;
      const list = Array.isArray(bDef.accessPoints) ? bDef.accessPoints.slice() : [];
      if (delta > 0) list.push({ ground: [0, 5], top: [0, 0], layer: 'wallTop' });
      else if (list.length > 1) list.pop(); // removing the feature itself deletes the last one
      bDef.accessPoints = normalizeAccessPoints(list);
      this.stateManager.saveAll();
      this._renderWorkspace({ preserveCamera: true });
    };
    rightEl?.querySelector('#ub-btn-ap-plus')?.addEventListener('click', () => changeAccessPointCount(1));
    rightEl?.querySelector('#ub-btn-ap-minus')?.addEventListener('click', () => changeAccessPointCount(-1));

    rightEl?.querySelectorAll('[data-addon-feature-fold]').forEach((d) => {
      d.addEventListener('toggle', () => {
        openMap[d.getAttribute('data-addon-feature-fold')] = d.open;
      });
    });

    const partialBaseHandlers = {
      add: (id) => {
        const bDef = getBDef();
        if (!bDef) return;
        bDef.partialBases = Array.from(new Set([...normalizeIdList(bDef.partialBases), id]));
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      },
      remove: (id) => {
        const bDef = getBDef();
        if (!bDef) return;
        const next = normalizeIdList(bDef.partialBases).filter((x) => x !== id);
        if (next.length) bDef.partialBases = next;
        else delete bDef.partialBases;
        if (bDef.partialBaseLevels) delete bDef.partialBaseLevels[id];
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      }
    };
    bindChipPickers(rightEl, { 'bld-base-seg': partialBaseHandlers, 'bld-base-var': partialBaseHandlers });
    rightEl?.querySelectorAll('[data-partial-base-level]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const bDef = getBDef();
        if (!bDef) return;
        const id = inp.getAttribute('data-partial-base-level');
        const v = Math.max(1, Math.min(10, Math.round(Number(inp.value) || 1)));
        const lv = { ...(bDef.partialBaseLevels || {}) };
        if (v > 1) lv[id] = v; else delete lv[id];
        if (Object.keys(lv).length) bDef.partialBaseLevels = lv; else delete bDef.partialBaseLevels;
        this.stateManager.saveAll();
      });
    });

    bindFirePointsEvents(rightEl, {
      getState: () => fpSt,
      getDef: getBDef,
      save: () => { this.stateManager.saveAll(); },
      saveSoon: () => { this.stateManager.scheduleSave(); },
      render: () => { this._renderWorkspace({ preserveCamera: true }); }
    });

    bindBuildingRulesPanel(rightEl, {
      getBDef,
      getBuildingsData: () => this.stateManager.buildingsData,
      getBuildingId: () => this.selectedBuildingId,
      ui: rulesUi,
      save: () => this.stateManager.saveAll(),
      saveSoon: () => this.stateManager.scheduleSave(),
      render: () => this._renderWorkspace({ preserveCamera: true }),
      previewChanged: () => this._spawnPreview3D()
    });

    rightEl?.querySelectorAll('[data-bld-field]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const bDef = getBDef();
        const val = Number(inp.value);
        if (!bDef || !Number.isFinite(val)) return;
        setNestedField(bDef, inp.getAttribute('data-bld-field'), val);
        this.stateManager.scheduleSave();
      });
    });
    rightEl?.querySelectorAll('[data-bld-bool]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const bDef = getBDef();
        if (!bDef) return;
        bDef[chk.getAttribute('data-bld-bool')] = Boolean(chk.checked);
        this.stateManager.scheduleSave();
      });
    });
  }

  _bindLinearStructuresEvents() {
    const leftEl = this.rootContainer.querySelector('#ub-left-sidebar');
    const rightEl = this.rootContainer.querySelector('#ub-right-inspector');

    leftEl?.querySelectorAll('[data-select-linear-structure]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedLinearStructureId = btn.getAttribute('data-select-linear-structure');
        this.lsDeleteError = '';
        this.lsTagBuildingId = null;
        this._renderWorkspace({ preserveCamera: false });
      });
    });

    leftEl?.querySelector('#ub-btn-create-linear-structure')?.addEventListener('click', () => {
      const newId = this.stateManager.createLinearStructureType({ race: this.selectedRaceId });
      if (newId) {
        this.selectedLinearStructureId = newId;
        this.lsDeleteError = '';
        this.lsTagBuildingId = null;
        this._renderWorkspace({ preserveCamera: false });
        this._toast(`Created partial building "${newId}"`);
      }
    });

    leftEl?.querySelectorAll('[data-delete-linear-structure]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const delId = btn.getAttribute('data-delete-linear-structure');
        const res = this.stateManager.deleteLinearStructureType(delId);
        if (!res.ok) {
          this.lsDeleteError = res.error;
          this._renderWorkspace({ preserveCamera: true });
          this._toast(res.error, 4500);
          return;
        }
        this.lsDeleteError = '';
        const lsMap = this.stateManager.linearStructuresData?.types || {};
        const bMap = this.stateManager.buildingsData?.buildings || {};
        if (!lsMap[this.selectedLinearStructureId]) {
          this.selectedLinearStructureId =
            Object.values(lsMap).find((t) => linearStructureMatchesRace(t, bMap, this.selectedRaceId))?.id || '';
        }
        this._renderWorkspace({ preserveCamera: false });
        this._toast(`Deleted partial building "${delId}"`);
      });
    });

    const getSt = () => this.stateManager.linearStructuresData?.types?.[this.selectedLinearStructureId] || null;

    rightEl?.querySelectorAll('[data-ls-select]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const st = getSt();
        if (!st) return;
        const field = sel.getAttribute('data-ls-select');
        const prev = st[field];
        st[field] = sel.value;
        if (field === 'mode' && sel.value === 'single' && !st.maxLength) {
          st.maxLength = st.anchors?.maxSpan || 24;
        }
        const res = this.stateManager.saveAll();
        if (!res?.ok) st[field] = prev;
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-ls-bool]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const st = getSt();
        if (!st) return;
        st[chk.getAttribute('data-ls-bool')] = Boolean(chk.checked);
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-ls-num]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const st = getSt();
        if (!st) return;
        const field = inp.getAttribute('data-ls-num');
        const val = Number(inp.value);
        if (!Number.isFinite(val) || val <= 0) {
          this._renderWorkspace({ preserveCamera: true });
          return;
        }
        const prev = st[field];
        st[field] = val;
        const res = this.stateManager.saveAll();
        if (!res?.ok) st[field] = prev;
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-ls-anchor-select]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const st = getSt();
        if (!st) return;
        const field = sel.getAttribute('data-ls-anchor-select');
        if (!st.anchors) st.anchors = { maxSpan: 25 };
        const prev = st.anchors[field];
        st.anchors[field] = sel.value;
        const res = this.stateManager.saveAll();
        if (!res?.ok) st.anchors[field] = prev;
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-ls-anchor-num]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const st = getSt();
        if (!st) return;
        const field = inp.getAttribute('data-ls-anchor-num');
        const val = Number(inp.value);
        if (!Number.isFinite(val) || val <= 0) {
          this._renderWorkspace({ preserveCamera: true });
          return;
        }
        if (!st.anchors) st.anchors = { maxSpan: 25 };
        const prev = st.anchors[field];
        st.anchors[field] = val;
        const res = this.stateManager.saveAll();
        if (!res?.ok) st.anchors[field] = prev;
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-ls-walkable-bool]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const st = getSt();
        if (!st?.walkable) return;
        st.walkable[chk.getAttribute('data-ls-walkable-bool')] = Boolean(chk.checked);
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-ls-opt-num]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const st = getSt();
        if (!st) return;
        const field = inp.getAttribute('data-ls-opt-num');
        const raw = String(inp.value || '').trim();
        const n = Number(raw);
        if (!raw || !Number.isFinite(n) || n <= 0) delete st[field];
        else st[field] = Math.round(n);
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: true });
      });
    });

    rightEl?.querySelectorAll('[data-ls-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const st = getSt();
        const nextKind = btn.getAttribute('data-ls-kind');
        if (!st || !nextKind || st.kind === nextKind) return;
        // Both kinds share the single building entry in buildingsData.buildings; switching kind only switches its id/role.
        const bMap = this.stateManager.buildingsData.buildings;
        const clone = (o) => JSON.parse(JSON.stringify(o));
        st.kind = nextKind;
        if (nextKind === 'segment') {
          const segId = st.segmentBuildingId || `${st.id}_piece`;
          if (!bMap[segId]) {
            bMap[segId] = { ...clone(bMap[st.id] || {}), id: segId, partialOnly: true };
          }
          if (segId !== st.id && bMap[st.id]?.partialOnly) delete bMap[st.id];
          st.segmentBuildingId = segId;
          delete st.buildingDef;
          delete st.segmentBuildingDef;
        } else {
          const oldSegId = st.segmentBuildingId;
          const src = (oldSegId && bMap[oldSegId]) || bMap[st.id];
          const def = src
            ? { ...clone(src), id: st.id, partialOnly: true }
            : { id: st.id, name: st.label || st.id, partialOnly: true, maxHp: 1000, buildTimeTicks: 600, cost: { coins: 100, wood: 50, stone: 50, iron: 0 }, footprintRadiusMeters: 3.5 };
          if (oldSegId && oldSegId !== st.id && bMap[oldSegId]?.partialOnly) delete bMap[oldSegId];
          bMap[st.id] = def;
          delete st.segmentBuildingId;
          delete st.buildingDef;
          delete st.segmentBuildingDef;
        }
        this.stateManager.saveAll();
        this._renderWorkspace({ preserveCamera: false });
      });
    });

    rightEl?.querySelector('[data-ls-category]')?.addEventListener('change', (e) => {
      const st = getSt();
      if (!st) return;
      const cat = e.target.value;
      if (cat) st.category = cat; else delete st.category;
      const targetBid = st.kind === 'building' ? st.id : st.segmentBuildingId;
      const bDef = this.stateManager.buildingsData?.buildings?.[targetBid];
      if (bDef) {
        if (cat) bDef.category = cat; else delete bDef.category;
      }
      this.stateManager.saveAll();
      this._renderWorkspace({ preserveCamera: true });
    });

    rightEl?.querySelector('[data-ls-race-select]')?.addEventListener('change', (e) => {
      const st = getSt();
      if (!st) return;
      const nextRace = e.target.value;
      const targetBid = st.kind === 'building' ? st.id : st.segmentBuildingId;
      const bDef = this.stateManager.buildingsData?.buildings?.[targetBid];
      if (!nextRace || nextRace === 'shared') {
        delete st.race;
        if (bDef) delete bDef.race;
      } else {
        st.race = nextRace;
        if (bDef) bDef.race = nextRace;
      }
      this.stateManager.saveAll();
      this._renderWorkspace({ preserveCamera: true });
    });

    rightEl?.querySelector('#ub-ls-cross-depth-inf')?.addEventListener('change', (e) => {
      const st = getSt();
      if (!st) return;
      st.maxCrossDepth = e.target.checked ? null : 10;
      this.stateManager.saveAll();
      this._renderWorkspace({ preserveCamera: true });
    });

    rightEl?.querySelector('[data-ls-cross-depth]')?.addEventListener('change', (e) => {
      const st = getSt();
      if (!st) return;
      const v = Number(e.target.value);
      st.maxCrossDepth = Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
      this.stateManager.saveAll();
      this._renderWorkspace({ preserveCamera: true });
    });

    // Reuse general building inspector bindings for the single piece entry in buildingsData.buildings
    const stNow = getSt();
    const targetBid = stNow?.kind === 'building' ? stNow.id : stNow?.segmentBuildingId;
    if (targetBid && this.stateManager.buildingsData?.buildings?.[targetBid]) {
      this._bindBuildingsEvents(targetBid);
      const syncLabel = () => {
        const cur = getSt();
        const bDefNow = this.stateManager.buildingsData?.buildings?.[targetBid];
        if (!cur || !bDefNow) return;
        bDefNow.partialOnly = true;
        if (cur.kind === 'building' && bDefNow.name) {
          cur.label = bDefNow.name;
        }
      };
      rightEl?.addEventListener('input', syncLabel);
      rightEl?.addEventListener('change', syncLabel);
    }
  }

  _bindWeaponsEvents() {
    const leftEl = this.rootContainer.querySelector('#ub-left-sidebar');
    const rightEl = this.rootContainer.querySelector('#ub-right-inspector');

    leftEl?.querySelectorAll('[data-select-weapon-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedWeaponTypeId = btn.getAttribute('data-select-weapon-type');
        this.selectedWeaponPreviewSkinId = null;
        this.weaponDeleteError = '';
        this._renderWorkspace({ preserveCamera: false });
      });
    });

    leftEl?.querySelector('#ub-btn-create-weapon-type')?.addEventListener('click', () => {
      const count = Object.keys(this.stateManager.weaponTypesData?.types || {}).length + 1;
      const newId = this.stateManager.createWeaponType({ label: `Weapon Type #${count}` });
      this.selectedWeaponTypeId = newId;
      this.selectedWeaponPreviewSkinId = null;
      this.weaponDeleteError = '';
      this._renderWorkspace({ preserveCamera: false });
      const labelInp = this.rootContainer.querySelector('#ub-wt-label-input');
      labelInp?.focus();
      labelInp?.select();
      this._toast(`Created weapon type "${newId}"`);
    });

    leftEl?.querySelectorAll('[data-delete-weapon-type]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const delId = btn.getAttribute('data-delete-weapon-type');
        const res = this.stateManager.deleteWeaponType(delId);
        if (!res.ok) {
          this.weaponDeleteError = res.error;
          this._renderWorkspace();
          this._toast(res.error, 4500);
          return;
        }
        this.weaponDeleteError = '';
        if (!this.stateManager.weaponTypesData?.types?.[this.selectedWeaponTypeId]) {
          this.selectedWeaponTypeId = Object.keys(this.stateManager.weaponTypesData?.types || {})[0] || '';
          this.selectedWeaponPreviewSkinId = null;
        }
        this._renderWorkspace({ preserveCamera: false });
        this._toast(`Deleted weapon type "${delId}"`);
      });
    });

    rightEl?.querySelector('#ub-wt-label-input')?.addEventListener('input', (e) => {
      const val = e.target.value;
      const tId = this.selectedWeaponTypeId;
      if (!this.stateManager.renameWeaponType(tId, val)) return;
      const clean = val.trim();
      const rowLabel = leftEl?.querySelector(`[data-select-weapon-type="${tId}"] .text-xs`);
      if (rowLabel) rowLabel.textContent = clean;
      const leftDelBtn = leftEl?.querySelector('#ub-btn-delete-weapon-type-left');
      if (leftDelBtn && leftDelBtn.getAttribute('data-delete-weapon-type') === tId) {
        leftDelBtn.textContent = `🗑 Delete "${clean}"`;
      }
    });

    rightEl?.querySelectorAll('[data-wt-hands]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tDef = this.stateManager.weaponTypesData?.types?.[this.selectedWeaponTypeId];
        if (!tDef) return;
        tDef.hands = Number(btn.getAttribute('data-wt-hands')) === 2 ? 2 : 1;
        this.stateManager.saveAll();
        this._renderWorkspace();
      });
    });

    rightEl?.querySelector('#ub-wt-ranged-toggle')?.addEventListener('click', () => {
      const tDef = this.stateManager.weaponTypesData?.types?.[this.selectedWeaponTypeId];
      if (!tDef) return;
      tDef.isRanged = !tDef.isRanged;
      this.stateManager.saveAll();
      this._renderWorkspace();
    });

    rightEl?.querySelector('#ub-wt-worktool-toggle')?.addEventListener('click', () => {
      const tDef = this.stateManager.weaponTypesData?.types?.[this.selectedWeaponTypeId];
      if (!tDef) return;
      if (tDef.isWorkTool) delete tDef.isWorkTool; else tDef.isWorkTool = true;
      this.stateManager.saveAll();
      this._renderWorkspace();
    });
    rightEl?.querySelector('#ub-wt-passive-toggle')?.addEventListener('click', () => {
      const tDef = this.stateManager.weaponTypesData?.types?.[this.selectedWeaponTypeId];
      if (!tDef) return;
      if (tDef.isPassive) delete tDef.isPassive; else tDef.isPassive = true;
      this.stateManager.saveAll();
      this._renderWorkspace();
    });
    rightEl?.querySelector('#ub-wt-carry-bonus')?.addEventListener('change', (e) => {
      const tDef = this.stateManager.weaponTypesData?.types?.[this.selectedWeaponTypeId];
      if (!tDef) return;
      const v = Math.max(0, Math.round(Number(e.target.value) || 0));
      if (v) tDef.carryBonus = v; else delete tDef.carryBonus;
      this.stateManager.saveAll();
      this._renderWorkspace();
    });
    rightEl?.querySelectorAll('[data-wt-mining]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tDef = this.stateManager.weaponTypesData?.types?.[this.selectedWeaponTypeId];
        if (!tDef) return;
        const r = btn.getAttribute('data-wt-mining');
        const set = new Set(tDef.miningTypes || []);
        if (set.has(r)) set.delete(r); else set.add(r);
        if (set.size) tDef.miningTypes = [...set]; else delete tDef.miningTypes;
        this.stateManager.saveAll();
        this._renderWorkspace();
      });
    });

    rightEl?.querySelectorAll('[data-wt-toggle-list]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const listField = btn.getAttribute('data-wt-toggle-list');
        const capId = btn.getAttribute('data-cap-id');
        if (this.stateManager.toggleWeaponTypeCapability(this.selectedWeaponTypeId, listField, capId)) {
          this._renderWorkspace();
        }
      });
    });

    // Move a weapon (skin) to another weapon group. The group decides hands, actions, formations and modes.
    rightEl?.querySelectorAll('[data-wt-move-skin]').forEach((sel) => {
      sel.addEventListener('click', (e) => e.stopPropagation());
      sel.addEventListener('change', (e) => {
        e.stopPropagation();
        const prefabId = sel.getAttribute('data-wt-move-skin');
        const targetId = sel.value;
        const res = this.stateManager.setWeaponPrefabType(prefabId, targetId);
        if (!res.ok) {
          this._toast(res.error, 3500);
          this._renderWorkspace();
          return;
        }
        this._renderWorkspace({ preserveCamera: false });
        this._toast(`Moved "${prefabId}" to "${this.stateManager.weaponTypesData?.types?.[targetId]?.label || targetId}"`);
      });
    });

    rightEl?.querySelectorAll('[data-wt-preview-skin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedWeaponPreviewSkinId = btn.getAttribute('data-wt-preview-skin');
        this._renderWorkspace({ preserveCamera: false });
      });
    });
  }

  _startLoop() {
    this._running = true;
    let last = performance.now();
    const step = (now) => {
      if (!this._running) return;
      const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000));
      last = now;

      try {
        if (this.viewportEl && this.renderer) {
          const cw = this.viewportEl.clientWidth;
          const ch = this.viewportEl.clientHeight;
          if (cw > 0 && ch > 0 && (this.renderer.domElement.width !== Math.floor(cw * this.renderer.getPixelRatio()) || this.renderer.domElement.height !== Math.floor(ch * this.renderer.getPixelRatio()))) {
            this._resizeHandler();
          }
        }
        if ((this.activeTab === 'units' || this.activeTab === 'simulation') && this.unitAnimator) {
          this.unitAnimator.update(dt);
          if (this.activeTab === 'simulation' && this.simOpponentAnimator) {
            this.simOpponentAnimator.update(dt);
          }
        } else if (this.activeTab === 'buildings' && this.buildingActor) {
          this.buildingModelFactory.updateDoorAnimation?.(
            this.buildingActor,
            this.bldPreviewDoorOpen,
            dt
          );
        } else if (this.activeTab === 'weapons' && this.previewActorGroup) {
          this.previewActorGroup.rotation.y += dt * 0.45;
        }
      } catch (err) {
        console.warn('UnitsBuildingsLab preview update error:', err);
      }

      if (this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(step);
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(step);
    }
  }

  destroy() {
    this._running = false;
    try {
      if (this.stateManager?._saveTimer) {
        clearTimeout(this.stateManager._saveTimer);
        this.stateManager._saveTimer = null;
      }
      this.stateManager?.saveAll?.();
    } catch (_) {}
    try { modelProvider.refreshFromRegistry?.(); } catch (_) {}
    clearTimeout(this._toastTimer);
    this._persistUi?.destroy?.();
    this._persistUi = null;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function' && this._onExternalUpdated) {
      window.removeEventListener('kings_lands_units_buildings_updated', this._onExternalUpdated);
    }
    this._ro?.disconnect?.();
    if (this.previewActorGroup) {
      disposeVisual(this.previewActorGroup);
      this.previewActorGroup = null;
    }
    this.renderer?.dispose?.();
    if (this.rootContainer) {
      this.rootContainer.innerHTML = '';
    }
  }
}
