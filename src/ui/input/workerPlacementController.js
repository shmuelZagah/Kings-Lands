import { requiresBuiltAnchors, walkableCrossesGaps } from '../../data/structureAnchorRules.js';
import { unmetRequirements } from '../../data/buildingRules.js';
import { canBeBaseOf, canBuildWithTraits } from '../../data/slotRules.js';
import { computeSingleStretchLayoutFx, computeStretchSpanLayoutFx, resolvePieceCostAndTime } from '../../data/linearStructureRules.js';
import { applyAnchorOverlapToLinearSlots } from '../../sim/linearOverlapHelper.js';
import { isDropoffBuildingDef } from '../../data/raceRuntimeRules.js';
import * as THREE from 'three';
import { FX_ONE, ANGLE_STEPS, ANGLE_MASK, mulDiv, fxAtan2, fxHypot, toFx, toFloat } from '../../core/fx.js';
import { CommandTypes } from '../../core/commandBus.js';
import { EventTypes } from '../../core/eventBus.js';
import { sampleTerrainHeightFx, sampleTerrainMeshHeightMeters, classifyTileTypeFx } from '../../sim/gameState.js';
import { NavTileType } from '../../sim/nav/grid.js';
import { modelProvider } from '../../render/modelProvider.js';
import { resolveBuildingRenderBaseY } from '../../render/structureSurface.js';
import { dataRegistry } from '../../data/dataRegistry.js';
import { TopResourceBar } from '../hud/topResourceBar.js';
import { WorkerBuildChainMenu } from '../hud/workerBuildChainMenu.js';
import { unitBuildTraits } from './unitSelectionController.js';
import { WorldPicker } from './worldPicker.js';

const MAX_SLOPE_HEIGHT_DIFF_FX = 2252;
const RALLY_ENEMY_SNAP_RADIUS_METERS = 1.4;

export class WorkerPlacementController {
  constructor({
    scene,
    camera,
    domElement,
    simBridge,
    commandBus,
    eventBus,
    terrainRenderer,
    formationPreview,
    buildingRadialMenu,
    onFlashBuilding,
    synthAudio
  }) {
    this.scene = scene;
    this.camera = camera;
    this.domElement = domElement;
    this.simBridge = simBridge;
    this.commandBus = commandBus;
    this.eventBus = eventBus || simBridge?.eventBus || null;
    this.terrainRenderer = terrainRenderer;
    this.formationPreview = formationPreview;
    this.buildingRadialMenu = buildingRadialMenu;
    if (this.formationPreview) {
      this.formationPreview.workerPlacementRef = this;
      this.formationPreview.buildingRadialMenuRef = buildingRadialMenu;
    }
    if (this.buildingRadialMenu) {
      this.buildingRadialMenu.onStartLinearStructureFromBuilding = (typeId, bld) =>
        this.startLinearStructureFromBuilding(typeId, bld);
    }
    this.onFlashBuilding = onFlashBuilding || null;
    this.synthAudio = synthAudio;

    this.worldPicker =
      formationPreview?.worldPicker ||
      new WorldPicker({ scene, camera, domElement, simBridge, terrainRenderer });

    this.buildingDefs = dataRegistry.getBuildings().buildings;
    this.linearStructureDefs = dataRegistry.getLinearStructures()?.types || {};
    this.buildingModelFactory = modelProvider.getBuildingModelFactory();

    this.activePlacementType = null;
    this.activeLinearStructureId = null;
    this.placementFacingDir = 256;
    this._isPlacementMouseDown = false;
    this._placementDownWorldPos = new THREE.Vector3();
    this._placementDownClientX = 0;
    this._placementDownClientY = 0;
    this._lastContextualRightClickTime = 0;

    // Linear drag preview state
    this._isLinearDragging = false;
    this._linearClickToCommit = false;
    this._linearStartXFx = 0;
    this._linearStartZFx = 0;
    this._linearStartAnchorId = null;
    this._linearLastCheck = null;

    this.cursorWorldPos = new THREE.Vector3(2048, 1, 1300);
    this.isCurrentPlacementValid = false;
    this.lastInvalidReason = '';
    this.hoveredBuildingId = null;
    this._selectedWorkerCompanyIds = [];

    this.previewHolderGroup = new THREE.Group();
    this.previewHolderGroup.name = 'WorkerBuildingPlacementPreview';
    this.previewHolderGroup.visible = false;
    this.scene.add(this.previewHolderGroup);
    this._activePreviewActor = null;

    this.linearPreviewGroup = new THREE.Group();
    this.linearPreviewGroup.name = 'LinearStructureDragPreview';
    this.linearPreviewGroup.visible = false;
    this.scene.add(this.linearPreviewGroup);

    this.topResourceBar = new TopResourceBar();
    this.buildChainMenu = new WorkerBuildChainMenu({
      buildingDefs: this.buildingDefs,
      teamRace: this.simBridge?.getEconomyState?.()?.playerRace || 'human',
      canAffordBuildingFn: (def) => this._canAffordBuilding(def),
      getEconomyFn: () => this.simBridge.getEconomyState?.() || null,
      unmetRequirementsFn: (def) => this._unmetRequirements(def),
      onSelectBuildingType: (key) => this.startPlacementMode(key)
    });

    this._unsubRegistry = dataRegistry.subscribe(() => {
      this.buildingDefs = dataRegistry.getBuildings().buildings;
      this.linearStructureDefs = dataRegistry.getLinearStructures()?.types || {};
      this.buildChainMenu?.updateDefs?.(this.buildingDefs, this.linearStructureDefs);
      this._syncWorkerSelectionState();
    });

    this._buildLinearBadgeDom();
    this._bindBusEvents();
    this._syncWorkerSelectionState();
  }

  _buildLinearBadgeDom() {
    document.getElementById('phase5-linear-drag-badge')?.remove();
    const el = document.createElement('div');
    el.id = 'phase5-linear-drag-badge';
    el.className =
      'pointer-events-none fixed left-1/2 -translate-x-1/2 bottom-20 z-40 hidden rounded-lg border bg-slate-950/92 px-3 py-1.5 text-center text-xs shadow-2xl backdrop-blur-md';
    document.body.appendChild(el);
    this._linearBadgeEl = el;
  }

  _setLinearBadge(visible, text = '', valid = true, detail = '') {
    if (!this._linearBadgeEl) return;
    if (!visible) {
      this._linearBadgeEl.classList.add('hidden');
      return;
    }
    this._linearBadgeEl.className = `pointer-events-none fixed left-1/2 -translate-x-1/2 bottom-20 z-40 rounded-lg border ${
      valid ? 'border-emerald-400/70 text-emerald-200' : 'border-rose-400/70 text-rose-200'
    } bg-slate-950/92 px-3 py-1.5 text-center text-xs shadow-2xl backdrop-blur-md`;
    this._linearBadgeEl.innerHTML = `<div class="font-extrabold tracking-wide">${text}</div>${
      detail ? `<div class="text-[10.5px] text-slate-300 mt-0.5">${detail}</div>` : ''
    }`;
    this._linearBadgeEl.classList.remove('hidden');
  }

  _bindBusEvents() {
    if (this.eventBus) {
      this.eventBus.on(EventTypes.SELECTION_CHANGED, (payload) => {
        this._syncWorkerSelectionState(payload);
      });
    }
  }

  onWindowBlur() {
    this._isPlacementMouseDown = false;
    this._isLinearDragging = false;
  }

  _facingDirToThreeYaw(facingDir) {
    return Math.PI * 0.5 - ((facingDir & ANGLE_MASK) * (Math.PI * 2)) / ANGLE_STEPS;
  }

  _canAffordBuilding(def) {
    const eco = this.simBridge.getEconomyState?.() || { coins: 0, wood: 0, stone: 0, iron: 0 };
    const c = def?.cost || {};
    return (
      eco.coins >= (c.coins || 0) &&
      eco.wood >= (c.wood || 0) &&
      eco.stone >= (c.stone || 0) &&
      eco.iron >= (c.iron || 0)
    );
  }

  _canAffordLinearStructure(structDef) {
    if (!structDef) return false;
    const segDef = this.buildingDefs[structDef.segmentBuildingId];
    if (!segDef) return false;
    const { cost } = resolvePieceCostAndTime(structDef, segDef);
    const eco = this.simBridge.getEconomyState?.() || { coins: 0, wood: 0, stone: 0, iron: 0 };
    return (
      eco.coins >= (cost.coins || 0) &&
      eco.wood >= (cost.wood || 0) &&
      eco.stone >= (cost.stone || 0) &&
      eco.iron >= (cost.iron || 0)
    );
  }

  /** Buildings this team must still own (data: building.requires) before `def` can be placed. */
  _unmetRequirements(def) {
    if (!def?.requires?.length) return [];
    return unmetRequirements(def, this.simBridge.getInterpolatedBuildings?.() || [], 1, this.buildingDefs);
  }

  startPlacementMode(buildingType) {
    const def = this.buildingDefs[buildingType];
    if (!def || !this._canAffordBuilding(def) || this._unmetRequirements(def).length) return;
    this.activeLinearStructureId = null;
    this._isLinearDragging = false;
    this._clearLinearPreview();
    this._setLinearBadge(false);

    this.activePlacementType = buildingType;
    this.placementFacingDir = 256;
    this._isPlacementMouseDown = false;

    while (this.previewHolderGroup.children.length > 0) {
      this.previewHolderGroup.remove(this.previewHolderGroup.children[0]);
    }

    this._activePreviewActor = this.buildingModelFactory.createBuildingActor(
      {
        type: buildingType,
        team: 1,
        facingDir: this.placementFacingDir,
        footprintRadiusMeters: def.footprintRadiusMeters || 5,
        isCompleted: true,
        hasWatchtower: Array.isArray(def.parts) && def.parts.some((p) => p.kind === 'fire_point' && (p.minLevel | 0 || 1) <= 1)
      },
      { isGhost: true }
    );
    this.previewHolderGroup.rotation.y = this._facingDirToThreeYaw(this.placementFacingDir);
    this.previewHolderGroup.add(this._activePreviewActor.group);
    this.previewHolderGroup.visible = true;
    this.buildingRadialMenu?.close();
    this.buildChainMenu.refreshStyles(this.activePlacementType, null);
    this.formationPreview?.syncCursorState?.();
  }

  startLinearStructureMode(typeId) {
    const structDef = this.linearStructureDefs[typeId];
    if (!structDef || !this._canAffordLinearStructure(structDef)) return;
    this.activePlacementType = null;
    this._activePreviewActor = null;
    this.previewHolderGroup.visible = false;
    this._isPlacementMouseDown = false;

    this.activeLinearStructureId = typeId;
    this._isLinearDragging = false;
    this._linearClickToCommit = false;
    this._linearStartAnchorId = null;
    this._linearLastCheck = null;
    this._clearLinearPreview();
    this.buildingRadialMenu?.close();
    this.buildChainMenu.refreshStyles(null, this.activeLinearStructureId);
    this.formationPreview?.syncCursorState?.();
    this._setLinearBadge(
      true,
      `${structDef.label || typeId} — Drag from start anchor`,
      true,
      structDef.mode === 'single'
        ? 'Hover a completed base pillar and drag to another completed base'
        : 'Hover a base building and drag'
    );
  }

  /** Task 4: Starts straight linear stretch placement directly from a clicked base building. */
  startLinearStructureFromBuilding(typeId, anchorBuilding) {
    const structDef = this.linearStructureDefs[typeId];
    if (!structDef || !anchorBuilding || !anchorBuilding.isCompleted || !this._canAffordLinearStructure(structDef)) return;
    this.activePlacementType = null;
    this._activePreviewActor = null;
    this.previewHolderGroup.visible = false;
    this._isPlacementMouseDown = false;

    this.activeLinearStructureId = typeId;
    this._isLinearDragging = true;
    this._linearClickToCommit = true;
    this._linearStartAnchorId = anchorBuilding.id;
    this._linearStartXFx = toFx(anchorBuilding.x);
    this._linearStartZFx = toFx(anchorBuilding.z);
    this._linearLastCheck = null;
    this._clearLinearPreview();
    this.buildingRadialMenu?.close();
    this.buildChainMenu.refreshStyles(null, this.activeLinearStructureId);
    this.formationPreview?.syncCursorState?.();
    this._setLinearBadge(
      true,
      `${structDef.label || typeId} — From ${anchorBuilding.name}`,
      true,
      'Move cursor to stretch straight and Left-Click to build (Right-Click to cancel)'
    );
  }

  cancelPlacementMode() {
    this.activePlacementType = null;
    this.activeLinearStructureId = null;
    this._isPlacementMouseDown = false;
    this._isLinearDragging = false;
    this._linearClickToCommit = false;
    this._linearStartAnchorId = null;
    this._linearLastCheck = null;
    this.previewHolderGroup.visible = false;
    this._clearLinearPreview();
    this._setLinearBadge(false);
    this.buildChainMenu.refreshStyles(null, null);
    this.formationPreview?.syncCursorState?.();
  }

  _clearLinearPreview() {
    while (this.linearPreviewGroup.children.length > 0) {
      this.linearPreviewGroup.remove(this.linearPreviewGroup.children[0]);
    }
    this.linearPreviewGroup.visible = false;
  }

  /** The team building near a point that can be a base for partial building `baseOfId` (any building when null). */
  _findTeamAnchorNearMeters(xMeters, zMeters, baseOfId = null, excludeBuildingId = null) {
    const buildings = this.simBridge.getInterpolatedBuildings?.() || [];
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (!b || b.hp <= 0 || b.team !== 1) continue;
      if (excludeBuildingId && b.id === excludeBuildingId) continue;
      const bDef = this.buildingDefs[b.type];
      if (baseOfId && !canBeBaseOf(bDef, baseOfId)) continue;
      const snapR = Math.max(4.5, (b.footprintRadiusMeters || 3) + 2.5);
      const d = Math.hypot(b.x - xMeters, b.z - zMeters);
      if (d <= snapR && d < bestDist) {
        best = b;
        bestDist = d;
      }
    }
    return best;
  }

  /**
   * Single-span structures (bridges) end on a finished base building. When the cursor is not on one, suggest the
   * best candidate in the drag direction so the player never has to guess where the end can be:
   * a finished base within the max length of the start, closest to the line start -> cursor.
   */
  _suggestSingleEndAnchor(structDef, startBld, xMeters, zMeters) {
    if (!startBld || structDef.mode !== 'single') return null;
    const maxL = Number(structDef.maxLength ?? structDef.anchors?.maxSpan) || 25;
    const dirX = xMeters - startBld.x;
    const dirZ = zMeters - startBld.z;
    const dirLen = Math.hypot(dirX, dirZ);
    if (dirLen < 1e-3) return null;
    let best = null;
    let bestScore = Infinity;
    for (const b of this.simBridge.getInterpolatedBuildings?.() || []) {
      if (!b || b.hp <= 0 || b.team !== 1 || b.id === startBld.id) continue;
      if (requiresBuiltAnchors(structDef) && !b.isCompleted) continue;
      if (!canBeBaseOf(this.buildingDefs[b.type], structDef.id)) continue;
      const dx = b.x - startBld.x;
      const dz = b.z - startBld.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 3 || dist > maxL) continue;
      const along = (dx * dirX + dz * dirZ) / dirLen;
      if (along <= 0) continue; // behind the start
      const side = Math.abs(dx * dirZ - dz * dirX) / dirLen; // distance from the drag line
      if (side > Math.max(6, dist * 0.35)) continue;
      const score = side + Math.abs(along - dirLen) * 0.25;
      if (score < bestScore) {
        best = b;
        bestScore = score;
      }
    }
    return best;
  }

  _checkLinearSlotTerrainAndOverlapClient({
    buildingId,
    xFx,
    zFx,
    overridesWater = false,
    exemptIds = null,
    otherSlots = []
  }) {
    const def = this.buildingDefs[buildingId];
    if (!def) return { valid: false, reason: `Unknown building "${buildingId}"` };
    const xMeters = toFloat(xFx);
    const zMeters = toFloat(zFx);
    const r = Number(def.footprintRadiusMeters) || 3;
    const worldSize = this.terrainRenderer?.worldSize || 4096;
    if (xMeters < 20 || xMeters > worldSize - 20 || zMeters < 20 || zMeters > worldSize - 20) {
      return { valid: false, reason: 'Out of bounds' };
    }
    if (this.worldPicker.overlapsResourceNodeClient(xMeters, zMeters, r)) {
      return { valid: false, reason: 'Blocked by resource node' };
    }

    const rFx = Math.round(r * FX_ONE) | 0;
    const sampleOffsets = [[0, 0], [rFx, 0], [-rFx, 0], [0, rFx], [0, -rFx]];
    for (let i = 0; i < sampleOffsets.length; i++) {
      const tileType = classifyTileTypeFx((xFx + sampleOffsets[i][0]) | 0, (zFx + sampleOffsets[i][1]) | 0, worldSize);
      if (tileType === NavTileType.BLOCKED || tileType === NavTileType.MUD_WATER) {
        if (!overridesWater) {
          return { valid: false, reason: 'Blocked terrain or water' };
        }
      } else if (tileType === NavTileType.BRIDGE && !overridesWater) {
        return { valid: false, reason: 'Cannot overlap another bridge' };
      }
    }

    const buildings = this.simBridge.getInterpolatedBuildings?.() || [];
    const spanNeighborRadiusSq = new Map();
    for (let i = 0; i < otherSlots.length; i++) {
      const os = otherSlots[i];
      if (!os.useExistingAnchor) continue;
      if (os.existingBuildingId) spanNeighborRadiusSq.set(os.existingBuildingId, true);
    }

    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (!b || b.hp <= 0) continue;
      if (exemptIds && exemptIds.has(b.id)) continue;
      const minSep = b.spanMeta
        ? Math.max(1.0, r * 0.35)
        : Math.max(1.5, r * 0.7 + (b.footprintRadiusMeters || 3) * 0.7);
      if (Math.hypot(xMeters - b.x, zMeters - b.z) < minSep) {
        return { valid: false, reason: `Overlaps ${b.name}` };
      }
    }

    return { valid: true, reason: 'OK' };
  }

  _evaluateAndRenderLinearDragPreview(structDef, endXFx, endZFx) {
    this._clearLinearPreview();
    const startBld = this._linearStartAnchorId
      ? (this.simBridge.getInterpolatedBuildings?.() || []).find((b) => b.id === this._linearStartAnchorId && b.hp > 0)
      : null;
    const endBld =
      this._findTeamAnchorNearMeters(toFloat(endXFx), toFloat(endZFx), structDef.id, startBld?.id ?? null) ||
      this._suggestSingleEndAnchor(structDef, startBld, toFloat(endXFx), toFloat(endZFx));

    const sx = startBld ? toFx(startBld.x) : this._linearStartXFx;
    const sz = startBld ? toFx(startBld.z) : this._linearStartZFx;
    const ex = endBld ? toFx(endBld.x) : (endXFx | 0);
    const ez = endBld ? toFx(endBld.z) : (endZFx | 0);
    const distFx = fxHypot((ex - sx) | 0, (ez - sz) | 0);

    let valid = true;
    let reason = 'OK';
    let slots = [];
    let clamped = false;
    let stretchMeters = null;

    if (distFx < 3 * FX_ONE) {
      valid = false;
      reason = 'Drag distance too short';
    } else if (!startBld) {
      valid = false;
      reason = structDef.mode === 'single'
        ? `Both ends must be built before placing ${structDef.label || structDef.id}`
        : 'Must start on a building that can be its base';
    } else if (structDef.mode === 'single') {
      if (requiresBuiltAnchors(structDef) && !startBld.isCompleted) {
        valid = false;
        reason = `Both ${structDef.label || structDef.id} ends must be fully built first`;
      } else if (!endBld) {
        valid = false;
        reason = `Both ${structDef.label || structDef.id} ends must exist and be built first`;
      } else if (requiresBuiltAnchors(structDef) && !endBld.isCompleted) {
        valid = false;
        reason = `Both ${structDef.label || structDef.id} ends must be fully built first`;
      }
      const layout = computeSingleStretchLayoutFx({
        startXFx: sx,
        startZFx: sz,
        endXFx: ex,
        endZFx: ez,
        structDef
      });
      clamped = Boolean(layout.clamped);
      if (clamped && valid) {
        valid = false;
        const maxL = structDef.maxLength ?? structDef.anchors?.maxSpan ?? 25;
        reason = `Exceeds max ${structDef.label || structDef.id} length (${maxL}m) — cannot reach end`;
      }
      stretchMeters = layout.stretchLengthMeters;
      slots = layout.slots.map((s) => ({ ...s }));
    } else {
      // A free end gets a copy of the building the structure started from (it is always a base for it).
      const layout = computeStretchSpanLayoutFx({
        startXFx: sx,
        startZFx: sz,
        endXFx: ex,
        endZFx: ez,
        structDef,
        buildingsMap: this.buildingDefs,
        startAnchorBuildingId: startBld?.type || null,
        endAnchorBuildingId: endBld?.type || null,
        placeStartAnchor: !startBld,
        placeEndAnchor: !endBld
      });
      slots = layout.slots.map((s) => ({
        ...s,
        existingBuildingId: s.anchorRole === 'start' ? startBld?.id : s.anchorRole === 'end' ? endBld?.id : undefined
      }));
      slots = applyAnchorOverlapToLinearSlots(slots, structDef);
    }

    const overridesWater = walkableCrossesGaps(structDef.walkable);
    const exemptIds = new Set();
    if (startBld) exemptIds.add(startBld.id);
    if (endBld) exemptIds.add(endBld.id);

    const totalCost = { coins: 0, wood: 0, stone: 0, iron: 0 };
    if (slots.length > 0) {
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        if (s.useExistingAnchor) continue;
        const pieceDef = this.buildingDefs[s.buildingId];
        if (!pieceDef) {
          valid = false;
          reason = `Unknown piece "${s.buildingId}"`;
          continue;
        }
        if (valid) {
          const check = this._checkLinearSlotTerrainAndOverlapClient({
            buildingId: s.buildingId,
            xFx: s.xFx,
            zFx: s.zFx,
            overridesWater: Boolean(overridesWater && !s.isAnchor),
            exemptIds,
            otherSlots: slots
          });
          if (!check.valid) {
            valid = false;
            reason = check.reason;
          }
        }
        const useStructOverride = s.buildingId === structDef.segmentBuildingId;
        const resolved = resolvePieceCostAndTime(useStructOverride ? structDef : null, pieceDef);
        totalCost.coins += resolved.cost.coins | 0;
        totalCost.wood += resolved.cost.wood | 0;
        totalCost.stone += resolved.cost.stone | 0;
        totalCost.iron += resolved.cost.iron | 0;
      }
    }

    const eco = this.simBridge.getEconomyState?.() || { coins: 0, wood: 0, stone: 0, iron: 0 };
    if (
      valid &&
      (eco.coins < totalCost.coins || eco.wood < totalCost.wood || eco.stone < totalCost.stone || eco.iron < totalCost.iron)
    ) {
      valid = false;
      reason = 'Insufficient resources';
    }

    // Render translucent ghosts along span
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (s.useExistingAnchor) continue;
      const bDef = this.buildingDefs[s.buildingId];
      if (!bDef) continue;
      const px = toFloat(s.xFx);
      const pz = toFloat(s.zFx);
      const py = resolveBuildingRenderBaseY(
        {
          type: s.buildingId,
          team: 1,
          x: px,
          z: pz,
          facingDir: s.facingDir,
          footprintRadiusMeters: bDef.footprintRadiusMeters || 3,
          footprintLength: bDef.footprintLength,
          stretchLengthMeters: s.stretchLengthMeters ?? null,
          walkableDeck: Boolean(bDef.walkableDeck)
        },
        bDef,
        this.terrainRenderer?.worldSize || 4096
      );
      const actor = this.buildingModelFactory.createBuildingActor(
        {
          type: s.buildingId,
          team: 1,
          facingDir: s.facingDir,
          footprintRadiusMeters: bDef.footprintRadiusMeters || 3,
          footprintLength: bDef.footprintLength,
          stretchLengthMeters: s.stretchLengthMeters ?? null,
          isCompleted: true
        },
        { isGhost: true, skipParts: true }
      );
      if (actor.ghostMat) {
        actor.ghostMat.color.setHex(valid ? 0x22c55e : 0xef4444);
      }
      actor.group.position.set(px, py, pz);
      actor.group.rotation.y = this._facingDirToThreeYaw(s.facingDir);
      this.linearPreviewGroup.add(actor.group);
    }
    this.linearPreviewGroup.visible = slots.some((s) => !s.useExistingAnchor);

    const lenMeters = Math.round(toFloat(distFx) * 10) / 10;
    const costStr = [
      totalCost.coins > 0 ? `${totalCost.coins}C` : '',
      totalCost.wood > 0 ? `${totalCost.wood}W` : '',
      totalCost.stone > 0 ? `${totalCost.stone}S` : '',
      totalCost.iron > 0 ? `${totalCost.iron}I` : ''
    ].filter(Boolean).join(' ') || 'Free';
    const pieceCount = slots.filter((s) => !s.useExistingAnchor).length;
    const title = structDef.mode === 'single' && stretchMeters
      ? `${structDef.label}: ${stretchMeters}m${clamped ? ' (Clamped to maxLength)' : ''}`
      : `${structDef.label}: ${lenMeters}m (${pieceCount} pieces)`;
    const detail = valid ? `${costStr} • Release to build` : reason;
    this._setLinearBadge(true, title, valid, detail);

    this._linearLastCheck = {
      valid,
      reason,
      startXFx: sx,
      startZFx: sz,
      endXFx: ex,
      endZFx: ez,
      startAnchorBuildingId: startBld?.id ?? null,
      endAnchorBuildingId: endBld?.id ?? null
    };
    return this._linearLastCheck;
  }

  _validatePlacementClient(type, xMeters, zMeters) {
    const def = this.buildingDefs[type];
    if (!def || !this._canAffordBuilding(def)) {
      this.lastInvalidReason = 'Insufficient resources';
      return false;
    }
    if (this._unmetRequirements(def).length) {
      this.lastInvalidReason = 'Required building missing';
      return false;
    }

    const r = Number(def.footprintRadiusMeters) || 5;
    const worldSize = this.terrainRenderer?.worldSize || 4096;
    if (xMeters < 20 || xMeters > worldSize - 20 || zMeters < 20 || zMeters > worldSize - 20) {
      this.lastInvalidReason = 'Out of bounds';
      return false;
    }

    if (this.worldPicker.overlapsResourceNodeClient(xMeters, zMeters, r)) {
      this.lastInvalidReason = 'Cannot build on resource nodes';
      return false;
    }

    const xFx = toFx(xMeters);
    const zFx = toFx(zMeters);
    const radiusFx = Math.round(r * FX_ONE) | 0;
    const diagFx = mulDiv(radiusFx, 724, FX_ONE);

    const sampleOffsets = [
      [0, 0],
      [radiusFx, 0],
      [-radiusFx, 0],
      [0, radiusFx],
      [0, -radiusFx],
      [diagFx, diagFx],
      [-diagFx, diagFx],
      [diagFx, -diagFx],
      [-diagFx, -diagFx]
    ];

    let minHeightFx = 0x7fffffff;
    let maxHeightFx = -0x7fffffff;

    for (let i = 0; i < sampleOffsets.length; i++) {
      const sxFx = (xFx + sampleOffsets[i][0]) | 0;
      const szFx = (zFx + sampleOffsets[i][1]) | 0;
      const tileType = classifyTileTypeFx(sxFx, szFx, this.terrainRenderer?.worldSize || 4096);
      if (
        tileType === NavTileType.BLOCKED ||
        tileType === NavTileType.MUD_WATER ||
        tileType === NavTileType.BRIDGE
      ) {
        this.lastInvalidReason = 'Blocked terrain or water';
        return false;
      }

      const hFx = sampleTerrainHeightFx(sxFx, szFx, false, this.terrainRenderer?.worldSize || 4096);
      if (hFx < minHeightFx) minHeightFx = hFx;
      if (hFx > maxHeightFx) maxHeightFx = hFx;
    }

    if (maxHeightFx - minHeightFx > MAX_SLOPE_HEIGHT_DIFF_FX) {
      this.lastInvalidReason = 'Terrain is too steep';
      return false;
    }

    const buildings = this.simBridge.getInterpolatedBuildings?.() || [];
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (b.hp <= 0) continue;
      const minSep = r + (b.footprintRadiusMeters || 5) + 2;
      if (Math.hypot(xMeters - b.x, zMeters - b.z) < minSep) {
        this.lastInvalidReason = 'Overlaps another building';
        return false;
      }
    }

    this.lastInvalidReason = '';
    return true;
  }

  /** Build traits of the selected builder companies, so the menu only lists what at least one of them can build. */
  _selectedBuilderTraitSets(workerIds) {
    if (!Array.isArray(workerIds) || workerIds.length === 0) return null;
    const types = this.formationPreview?.selection?.companyUnitTypes;
    const ecoStates = this.simBridge?.getEconomyState?.()?.companyStates || {};
    return workerIds.map((cid) => {
      const st = ecoStates[cid];
      if (st && Array.isArray(st.buildTraits)) {
        return st.buildTraits;
      }
      const uType = st?.unitType || types?.get?.(cid) || null;
      return unitBuildTraits(uType, st?.activeLoadoutIdx ?? 0);
    });
  }

  _syncWorkerSelectionState(eventPayload = null) {
    let workerIds = [];
    if (eventPayload && Array.isArray(eventPayload.workerCompanyIds)) {
      workerIds = eventPayload.workerCompanyIds;
    } else if (this.formationPreview?.getSelectedWorkerCompanyIds) {
      workerIds = this.formationPreview.getSelectedWorkerCompanyIds();
    }

    this._selectedWorkerCompanyIds = workerIds;
    const playerRace = this.simBridge?.getEconomyState?.()?.playerRace;
    if (playerRace) {
      this.buildChainMenu.setTeamRace?.(playerRace);
    }
    this.buildChainMenu.setBuilderTraits(this._selectedBuilderTraitSets(workerIds));

    if (workerIds.length > 0) {
      this.buildChainMenu.setVisible(true);
      this.buildChainMenu.refreshStyles(this.activePlacementType, this.activeLinearStructureId);
    } else {
      this.buildChainMenu.setVisible(false);
      if (this.activePlacementType || this.activeLinearStructureId) {
        this.cancelPlacementMode();
      }
    }
  }

  _commitBuildingPlacement(placePos, shiftKey) {
    if (!this.activePlacementType) return;
    const isValid = this._validatePlacementClient(
      this.activePlacementType,
      placePos.x,
      placePos.z
    );
    if (!isValid) return;

    const workerCompanyIds =
      this._selectedWorkerCompanyIds.length > 0
        ? this._selectedWorkerCompanyIds
        : this.formationPreview?.getSelectedWorkerCompanyIds() || [0];

    this.commandBus.issue(CommandTypes.PLACE_BUILDING, {
      team: 1,
      buildingType: this.activePlacementType,
      xFx: toFx(placePos.x),
      zFx: toFx(placePos.z),
      facingDir: this.placementFacingDir & ANGLE_MASK,
      workerCompanyIds,
      queue: Boolean(shiftKey)
    });

    this.formationPreview?.notifyWorkerBuildOrder?.(
      workerCompanyIds,
      placePos.x,
      placePos.z,
      Boolean(shiftKey)
    );

    if (this.synthAudio) this.synthAudio.playHornAlert();

    if (!shiftKey) {
      this.cancelPlacementMode();
    }
  }

  _commitLinearPlacement(shiftKey) {
    const check = this._linearLastCheck;
    if (!this.activeLinearStructureId || !check || !check.valid) return;
    const selectedWorkers =
      this._selectedWorkerCompanyIds.length > 0
        ? this._selectedWorkerCompanyIds
        : this.formationPreview?.getSelectedWorkerCompanyIds?.() || [];
    const hasExplicitWorkers = selectedWorkers.length > 0;

    this.commandBus.issue(CommandTypes.PLACE_LINEAR_STRUCTURE, {
      team: 1,
      typeId: this.activeLinearStructureId,
      startXFx: check.startXFx,
      startZFx: check.startZFx,
      endXFx: check.endXFx,
      endZFx: check.endZFx,
      startAnchorBuildingId: check.startAnchorBuildingId,
      endAnchorBuildingId: check.endAnchorBuildingId,
      placeEndAnchorIfMissing: true,
      workerCompanyIds: hasExplicitWorkers ? selectedWorkers : [],
      autoPickWorker: !hasExplicitWorkers,
      queue: Boolean(shiftKey)
    });

    if (hasExplicitWorkers) {
      this.formationPreview?.notifyWorkerBuildOrder?.(
        selectedWorkers,
        toFloat(check.endXFx),
        toFloat(check.endZFx),
        Boolean(shiftKey)
      );
    }
    if (this.synthAudio) this.synthAudio.playHornAlert();

    if (!shiftKey) {
      this.cancelPlacementMode();
    } else {
      this._isLinearDragging = false;
      this._linearClickToCommit = false;
      this._clearLinearPreview();
      this._linearLastCheck = null;
    }
  }

  onKeyDown(e) {
    if (e.code === 'Escape' && (this.activePlacementType || this.activeLinearStructureId)) {
      this.cancelPlacementMode();
      return true;
    }
    return false;
  }

  onWheel(e) {
    if (!this.activePlacementType) return false;
    e.preventDefault();
    const step = e.deltaY > 0 ? 64 : -64;
    this.placementFacingDir = (this.placementFacingDir + step) & ANGLE_MASK;
    this.previewHolderGroup.rotation.y = this._facingDirToThreeYaw(this.placementFacingDir);
    return true;
  }

  onMouseMove(e) {
    const hit = this.worldPicker.raycastTerrain(e);
    if (!hit) {
      this.hoveredBuildingId = null;
      this.hoveredSlotRef = null;
      return false;
    }

    const hoveredBld = this.worldPicker.findBuildingNear(hit.x, hit.z, 0.5);
    this.hoveredBuildingId = hoveredBld ? hoveredBld.id : null;
    this.hoveredSlotRef = !hoveredBld && !this.activePlacementType && !this.activeLinearStructureId
      ? (this.worldPicker.findEmptySlotNear?.(hit.x, hit.z, 1, 2.9) || null)
      : null;

    if (this.activeLinearStructureId) {
      const structDef = this.linearStructureDefs[this.activeLinearStructureId];
      if (!structDef) return false;
      if (this._isLinearDragging) {
        this._evaluateAndRenderLinearDragPreview(structDef, toFx(hit.x), toFx(hit.z));
        return true;
      }
      const snapAnchor = this._findTeamAnchorNearMeters(hit.x, hit.z, structDef.id);
      if (snapAnchor) {
        if (requiresBuiltAnchors(structDef) && !snapAnchor.isCompleted) {
          this._setLinearBadge(true, `${structDef.label} — Anchor Under Construction`, false, 'Wait for this base building to finish before building bridge');
        } else {
          this._setLinearBadge(true, `${structDef.label} — Anchor: ${snapAnchor.name}`, true, 'Click & drag to stretch span');
        }
      } else {
        this._setLinearBadge(true, `${structDef.label}`, false, 'Hover & drag from a building that can be its base');
      }
      return false;
    }

    if (!this.activePlacementType) return false;

    if (this._isPlacementMouseDown) {
      const dragPx = Math.hypot(
        e.clientX - this._placementDownClientX,
        e.clientY - this._placementDownClientY
      );
      if (dragPx > 8) {
        const dxFx = toFx(hit.x) - toFx(this._placementDownWorldPos.x);
        const dzFx = toFx(hit.z) - toFx(this._placementDownWorldPos.z);
        if (Math.abs(dxFx) + Math.abs(dzFx) > 256) {
          this.placementFacingDir = fxAtan2(dzFx, dxFx) & ANGLE_MASK;
          this.previewHolderGroup.rotation.y = this._facingDirToThreeYaw(this.placementFacingDir);
        }
      }
      return true;
    }

    const y = sampleTerrainMeshHeightMeters(hit.x, hit.z, false, this.terrainRenderer?.worldSize || 4096);
    this.cursorWorldPos.set(hit.x, y, hit.z);
    this.previewHolderGroup.position.copy(this.cursorWorldPos);

    this.isCurrentPlacementValid = this._validatePlacementClient(
      this.activePlacementType,
      hit.x,
      hit.z
    );
    if (this._activePreviewActor?.ghostMat) {
      this._activePreviewActor.ghostMat.color.setHex(
        this.isCurrentPlacementValid ? 0x22c55e : 0xef4444
      );
    }
    this.formationPreview?.syncCursorState?.(e);
    return false;
  }

  onMouseUp(e) {
    if (e.button === 0 && this._isLinearDragging && this.activeLinearStructureId) {
      if (this._linearClickToCommit) return false;
      e.preventDefault();
      this._isLinearDragging = false;
      this._commitLinearPlacement(Boolean(e.shiftKey));
      return true;
    }
    if (e.button === 0 && this._isPlacementMouseDown && this.activePlacementType) {
      e.preventDefault();
      this._isPlacementMouseDown = false;
      this._commitBuildingPlacement(this._placementDownWorldPos, Boolean(e.shiftKey));
      return true;
    }
    return false;
  }

  onDblClick(e) {
    if (e.button !== 0 || this.activePlacementType || this.activeLinearStructureId) return false;
    const directUnit = this.worldPicker.findNearestUnitOnScreen(e.clientX, e.clientY, 1, 24);
    if (directUnit) return false;

    const hit = this.worldPicker.raycastTerrain(e);
    if (!hit) return false;

    const clickedBld = this.worldPicker.findBuildingNear(hit.x, hit.z, 0.5);
    if (
      clickedBld &&
      clickedBld.team === 1 &&
      clickedBld.hp > 0
    ) {
      this.formationPreview?.clearSelection?.();
      this.buildingRadialMenu?.selectBuildingsOfSameTypeNear(
        clickedBld.id,
        Boolean(e.shiftKey)
      );
      if (this.onFlashBuilding) {
        const ids = this.buildingRadialMenu?.getSelectedBuildingIds?.() || [clickedBld.id];
        for (let i = 0; i < ids.length; i++) {
          this.onFlashBuilding(ids[i], 'select');
        }
      }
      if (this.synthAudio) this.synthAudio.playFocusWhoosh();
      return true;
    }
    return false;
  }

  onMouseDown(e) {
    if (this.formationPreview?.isRightDragging && e.button === 0) {
      return false;
    }

    if (this.activeLinearStructureId) {
      if (e.button === 2) {
        e.preventDefault();
        this.cancelPlacementMode();
        return true;
      }
      if (e.button === 0 && !e.altKey) {
        e.preventDefault();
        const structDef = this.linearStructureDefs[this.activeLinearStructureId];
        const hit = this.worldPicker.raycastTerrain(e);
        if (!structDef || !hit) return true;
        if (this._linearClickToCommit && this._isLinearDragging) {
          this._evaluateAndRenderLinearDragPreview(structDef, toFx(hit.x), toFx(hit.z));
          if (this._linearLastCheck?.valid) {
            this._isLinearDragging = false;
            this._linearClickToCommit = false;
            this._commitLinearPlacement(Boolean(e.shiftKey));
          }
          return true;
        }
        const startAnchor = this._findTeamAnchorNearMeters(hit.x, hit.z, structDef.id);
        if (!startAnchor) {
          this._setLinearBadge(true, `${structDef.label} — Invalid Start`, false, 'Must start from a building that can be its base');
          return true;
        }
        if (structDef.mode === 'single' && !startAnchor.isCompleted) {
          this._setLinearBadge(true, `${structDef.label} — Unfinished Anchor`, false, `Both ${structDef.label} ends must be fully built first`);
          return true;
        }
        this._isLinearDragging = true;
        this._linearStartAnchorId = startAnchor?.id ?? null;
        this._linearStartXFx = startAnchor ? toFx(startAnchor.x) : toFx(hit.x);
        this._linearStartZFx = startAnchor ? toFx(startAnchor.z) : toFx(hit.z);
        this._evaluateAndRenderLinearDragPreview(structDef, toFx(hit.x), toFx(hit.z));
        return true;
      }
    }

    if (this.activePlacementType) {
      if (e.button === 2) {
        e.preventDefault();
        this.cancelPlacementMode();
        return true;
      }
      if (e.button === 0 && !e.altKey) {
        e.preventDefault();
        const hit = this.worldPicker.raycastTerrain(e);
        if (hit) {
          const y = sampleTerrainMeshHeightMeters(hit.x, hit.z, false, this.terrainRenderer?.worldSize || 4096);
          this.cursorWorldPos.set(hit.x, y, hit.z);
          this.previewHolderGroup.position.copy(this.cursorWorldPos);
          this.isCurrentPlacementValid = this._validatePlacementClient(
            this.activePlacementType,
            hit.x,
            hit.z
          );
        }
        if (!this.isCurrentPlacementValid) return true;

        this._isPlacementMouseDown = true;
        this._placementDownWorldPos.copy(this.cursorWorldPos);
        this._placementDownClientX = e.clientX;
        this._placementDownClientY = e.clientY;
        return true;
      }
    }

    if (
      this.formationPreview?.targetingMode &&
      this.formationPreview.targetingMode !== 'NONE'
    ) {
      return false;
    }

    if (e.button === 0 && !e.altKey) {
      const directUnit = this.worldPicker.findNearestUnitOnScreen(
        e.clientX,
        e.clientY,
        1,
        24
      );
      if (directUnit) {
        this.buildingRadialMenu?.close();
        return false;
      }

      const hit = this.worldPicker.raycastTerrain(e);
      if (hit) {
        const clickedBld = this.worldPicker.findBuildingNear(hit.x, hit.z, 0.5);
        if (clickedBld && clickedBld.team === 1 && clickedBld.hp > 0) {
          this.formationPreview?.clearSelection?.();
          if (e.ctrlKey || e.metaKey) {
            this.buildingRadialMenu?.selectBuildingsOfSameTypeNear(
              clickedBld.id,
              Boolean(e.shiftKey)
            );
          } else {
            this.buildingRadialMenu?.openForBuilding(
              clickedBld.id,
              Boolean(e.shiftKey)
            );
          }
          if (this.onFlashBuilding) {
            const ids = this.buildingRadialMenu?.getSelectedBuildingIds?.() || [clickedBld.id];
            for (let i = 0; i < ids.length; i++) {
              this.onFlashBuilding(ids[i], 'select');
            }
          }
          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
          return true;
        }
        const clickedSlot = this.worldPicker.findEmptySlotNear?.(hit.x, hit.z, 1, 2.9);
        if (clickedSlot) {
          this.formationPreview?.clearSelection?.();
          this.buildingRadialMenu?.openSlotForHost?.(
            clickedSlot.hostBuilding.id,
            clickedSlot.slotDef.id,
            clickedSlot.slotIndex
          );
          if (this.onFlashBuilding) {
            this.onFlashBuilding(clickedSlot.hostBuilding.id, 'select');
          }
          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
          return true;
        } else if (!e.shiftKey) {
          this.buildingRadialMenu?.close();
        }
      }
      return false;
    }

    if (e.button === 2) {
      const terrainHit = this.worldPicker.raycastTerrain(e);
      const resourceNode = this.worldPicker.findResourceNodeAtMouse(e, terrainHit);
      const hit = resourceNode
        ? new THREE.Vector3(resourceNode.x, resourceNode.y, resourceNode.z)
        : terrainHit;
      if (!hit) return false;

      const now = performance.now();
      const isDoubleRightClick = now - this._lastContextualRightClickTime <= 340;
      this._lastContextualRightClickTime = now;

      const selectedBlds = this.buildingRadialMenu?.getSelectedBuildings?.() || [];

      if (selectedBlds.length > 0) {
        const activeWatchtowers = selectedBlds.filter(
          (b) => b.team === 1 && b.isCompleted && b.hasWatchtower
        );

        if (activeWatchtowers.length > 0) {
          const enemyTarget =
            this.worldPicker.findNearestUnitOnScreen(e.clientX, e.clientY, 2, 24) ||
            this.worldPicker.findEnemyEntityNearWorldPoint(hit.x, hit.z, 1.35);
          if (enemyTarget) {
            e.preventDefault();
            this.commandBus.issue(CommandTypes.SET_TOWER_TARGET, {
              team: 1,
              buildingId: activeWatchtowers[0].id,
              buildingIds: activeWatchtowers.map((b) => b.id),
              targetEntityId: enemyTarget.id
            });
            this.formationPreview?.spawnEphemeralClickMarker?.(
              new THREE.Vector3(enemyTarget.x, enemyTarget.y, enemyTarget.z),
              'ATTACK_MOVE',
              1.4
            );
            if (this.synthAudio) this.synthAudio.playHornAlert();
            return true;
          }
        }

        const rallyableBlds = selectedBlds.filter(
          (b) =>
            b.team === 1 &&
            !b.isPassiveAoE &&
            b.type !== 'ballista_tower' &&
            b.type !== 'house' &&
            !this.buildingDefs[b.type]?.structurePiece
        );

        if (rallyableBlds.length > 0) {
          e.preventDefault();

          const targetBldAtRally = this.worldPicker.findBuildingNear(hit.x, hit.z, 0.5);
          const enemyEntAtRally = !targetBldAtRally
            ? this.worldPicker.findNearestUnitOnScreen(e.clientX, e.clientY, 2, 22) ||
              this.worldPicker.findEnemyEntityNearWorldPoint(
                hit.x,
                hit.z,
                RALLY_ENEMY_SNAP_RADIUS_METERS
              )
            : null;

          const isSelfTarget =
            targetBldAtRally &&
            rallyableBlds.length === 1 &&
            targetBldAtRally.id === rallyableBlds[0].id;

          const rallyX =
            targetBldAtRally && !isSelfTarget
              ? targetBldAtRally.x
              : enemyEntAtRally
                ? enemyEntAtRally.x
                : hit.x;
          const rallyZ =
            targetBldAtRally && !isSelfTarget
              ? targetBldAtRally.z
              : enemyEntAtRally
                ? enemyEntAtRally.z
                : hit.z;

          this.commandBus.issue(CommandTypes.SET_BUILDING_RALLY, {
            team: 1,
            buildingId: rallyableBlds[0].id,
            buildingIds: rallyableBlds.map((b) => b.id),
            xFx: toFx(rallyX),
            zFx: toFx(rallyZ)
          });

          if (targetBldAtRally && !isSelfTarget) {
            if (this.onFlashBuilding) {
              this.onFlashBuilding(targetBldAtRally.id, 'command');
            }
            if (targetBldAtRally.team !== 1) {
              this.formationPreview?.spawnEphemeralClickMarker?.(
                new THREE.Vector3(targetBldAtRally.x, targetBldAtRally.y, targetBldAtRally.z),
                'ATTACK_MOVE',
                1.45
              );
            }
          } else if (enemyEntAtRally) {
            this.formationPreview?.spawnEphemeralClickMarker?.(
              new THREE.Vector3(enemyEntAtRally.x, enemyEntAtRally.y, enemyEntAtRally.z),
              'ATTACK_MOVE',
              1.35
            );
          } else if (!resourceNode) {
            this.formationPreview?.spawnEphemeralClickMarker?.(hit, 'MOVE', 1.25);
          }

          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
          return true;
        }
      }

      if (resourceNode) {
        const resType = resourceNode.isMine ? (resourceNode.resourceType || 'stone') : 'wood';
        const matchingMinerIds =
          this.formationPreview?.selection?.getSelectedMinerCompanyIds?.(resType) || [];
        if (matchingMinerIds.length > 0) {
          e.preventDefault();

          const queueShift = Boolean(e.shiftKey);
          this.commandBus.issue(CommandTypes.GATHER_RESOURCE, {
            team: 1,
            workerCompanyIds: matchingMinerIds,
            xFx: toFx(resourceNode.x),
            zFx: toFx(resourceNode.z),
            queue: queueShift,
            isRunning: Boolean(isDoubleRightClick)
          });

          this.formationPreview?.notifyWorkerGatherOrder?.(
            matchingMinerIds,
            resourceNode.x,
            resourceNode.z,
            queueShift,
            Boolean(isDoubleRightClick)
          );

          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
          return true;
        }
      }

      const clickedBld = this.worldPicker.findBuildingNear(hit.x, hit.z, 0.5);
      if (clickedBld && clickedBld.team === 1) {
        const selectedCompanyIds = Array.from(this.formationPreview?.selectedCompanyIds || []);
        const bReqs = this.buildingDefs?.[clickedBld.type]?.buildRequirements;
        const traitSets = this._selectedBuilderTraitSets(this._selectedWorkerCompanyIds);
        const matchingBuilderIds = this._selectedWorkerCompanyIds.filter((_cid, idx) =>
          canBuildWithTraits(traitSets?.[idx] || [], bReqs)
        );
        const carrierIds =
          this.formationPreview?.selection?.getSelectedCarrierCompanyIds?.() || [];
        const nonBuilderCompanyIds = selectedCompanyIds.filter(
          (cid) => !matchingBuilderIds.includes(cid)
        );

        let handledContextualBldOrder = false;

        if (
          matchingBuilderIds.length > 0 &&
          (!clickedBld.isCompleted || clickedBld.hp < clickedBld.maxHp)
        ) {
          e.preventDefault();
          this.commandBus.issue(CommandTypes.ASSIGN_BUILDERS, {
            team: 1,
            buildingId: clickedBld.id,
            workerCompanyIds: matchingBuilderIds,
            queue: Boolean(e.shiftKey),
            isRunning: Boolean(isDoubleRightClick)
          });
          this.formationPreview?.notifyWorkerBuildOrder?.(
            matchingBuilderIds,
            clickedBld.x,
            clickedBld.z,
            Boolean(e.shiftKey),
            Boolean(isDoubleRightClick)
          );
          handledContextualBldOrder = true;
        } else if (
          carrierIds.length > 0 &&
          clickedBld.isCompleted &&
          isDropoffBuildingDef(this.buildingDefs?.[clickedBld.type], clickedBld.type)
        ) {
          e.preventDefault();
          const queueShift = Boolean(e.shiftKey);
          this.commandBus.issue(CommandTypes.GATHER_RESOURCE, {
            team: 1,
            workerCompanyIds: carrierIds,
            xFx: toFx(clickedBld.x),
            zFx: toFx(clickedBld.z),
            queue: queueShift,
            isRunning: Boolean(isDoubleRightClick)
          });
          this.formationPreview?.notifyWorkerDropoffOrder?.(
            carrierIds,
            clickedBld.x,
            clickedBld.z,
            queueShift,
            Boolean(isDoubleRightClick)
          );
          handledContextualBldOrder = true;
        }

        const garrisonCandidates = clickedBld.isCompleted
          ? selectedCompanyIds
          : nonBuilderCompanyIds;

        if (
          garrisonCandidates.length > 0 &&
          (clickedBld.maxGarrison || 0) > 0 &&
          (clickedBld.garrisonCompanyIds?.length || 0) < clickedBld.maxGarrison
        ) {
          e.preventDefault();
          this.commandBus.issue(CommandTypes.GARRISON_BUILDING, {
            team: 1,
            buildingId: clickedBld.id,
            companyIds: garrisonCandidates,
            queue: Boolean(e.shiftKey),
            isRunning: Boolean(isDoubleRightClick)
          });
          this.formationPreview?.notifyGarrisonOrder?.(
            garrisonCandidates,
            clickedBld.x,
            clickedBld.z,
            Boolean(e.shiftKey),
            Boolean(isDoubleRightClick)
          );
          handledContextualBldOrder = true;
        }

        if (handledContextualBldOrder) {
          if (this.onFlashBuilding) {
            this.onFlashBuilding(clickedBld.id, 'command');
          }
          if (this.synthAudio) this.synthAudio.playHornAlert();
          return true;
        }
      }
    }

    return false;
  }

  update() {
    const eco = this.simBridge.getEconomyState?.();
    if (eco) {
      if (eco.playerRace) {
        this.buildChainMenu.setTeamRace?.(eco.playerRace);
      }
      this.topResourceBar.update(eco);
    }
    if ((this.formationPreview?.selectedCompanyIds?.size || 0) > 0 && this.formationPreview?.getSelectedWorkerCompanyIds) {
      const nextBuilderIds = this.formationPreview.getSelectedWorkerCompanyIds();
      const prevSig = this._lastLiveBuilderSig || '';
      const traitSig = (this._selectedBuilderTraitSets(nextBuilderIds) || []).map((t) => [...t].sort().join('+')).join('|');
      const nextSig = `${nextBuilderIds.join(',')}:${traitSig}`;
      if (nextSig !== prevSig) {
        this._lastLiveBuilderSig = nextSig;
        this._syncWorkerSelectionState({ workerCompanyIds: nextBuilderIds });
      }
    } else if (this._lastLiveBuilderSig) {
      this._lastLiveBuilderSig = '';
    }
    if (this._selectedWorkerCompanyIds.length > 0) {
      this.buildChainMenu.refreshStyles(this.activePlacementType, this.activeLinearStructureId);
    }
  }
}
