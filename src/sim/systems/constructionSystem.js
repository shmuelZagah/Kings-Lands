import { requiresBuiltAnchors, walkableCrossesGaps } from '../../data/structureAnchorRules.js';
import { simBuildings, simLinearStructures, simUnitStats } from '../simConfig.js';
import { resolveRaceHqBuildingType } from '../../data/raceRuntimeRules.js';
import { companyCanBuild } from '../builderTraits.js';
import { hasColliders, normalizeColliders } from '../../data/colliders.js';
import { buildingFootprintsOf } from '../nav/obstacleField.js';
import { isPartEffectivelyActive, resolvePartPosition } from '../../data/buildingParts.js';
import {
  getBuildingSlots,
  getCircleSlots,
  getSlotDef,
  getPartialBaseMinLevel,
  getAllowedSlotEntry,
  resolveSlotSkinId,
  resolveSlotPositionFx
} from '../../data/slotRules.js';
import {
  canBeBaseOf,
  computeStretchSpanLayoutFx,
  computeSingleStretchLayoutFx,
  resolveContiguousSpanSegmentWindow,
  resolvePieceCostAndTime
} from '../../data/linearStructureRules.js';
import { unmetRequirements } from '../../data/buildingRules.js';
import { applyAnchorOverlapToLinearSlots } from '../linearOverlapHelper.js';
import { getActiveCustomMapState } from "../../tools/map_editor/mapStateManager.js";
import {
  FX_ONE,
  PERMILLE_ONE,
  ANGLE_MASK,
  mulDiv,
  fxAbs,
  fxClamp,
  fxSin,
  fxCos,
  fxAtan2,
  fxHypot
} from '../../core/fx.js';
import { NavTileType } from '../nav/grid.js';
import {
  CompanyOrderType,
  RUN_STAMINA_THRESHOLD_PERMILLE,
  WORKER_FATIGUE_THRESHOLD_PERMILLE
} from '../formations/company.js';
import { GarrisonSystem } from './garrisonSystem.js';
import { ProductionAndRallySystem } from './productionAndRallySystem.js';
import { BuildingCombatSystem } from './buildingCombatSystem.js';

export const MAX_SLOPE_HEIGHT_DIFF_FX = 2252;

/** Base construction work per tick for slot add-ons with no workers (full-speed builder ~= 1000). */
const SLOT_AUTO_BUILD_PERMILLE_PER_TICK = 250;

export class ConstructionSystem {
  constructor({ navGrid, economySystem, movementSystem }) {
    this.navGrid = navGrid;
    this.economySystem = economySystem;
    this.movementSystem = movementSystem;
    this.buildingDefs = simBuildings().buildings;
    this.linearStructureDefs = simLinearStructures().types || {};

    this.buildings = new Map();
    this.sortedBuildingIds = [];
    this.nextBuildingId = 1;

    this.linearSpans = new Map();
    this.nextLinearSpanId = 1;
    this.structureNavVersion = 1;
    this._collapsingSpanIds = new Set();

    this.workerBuildQueues = new Map();
    this._reachCache = new WeakMap(); // colliders array -> far edge of its hitboxes (metres), see _builderReachRadiusMeters

    this.garrisonSystem = new GarrisonSystem(this);
    this.productionSystem = new ProductionAndRallySystem(this);
    this.combatSystem = new BuildingCombatSystem(this);
  }

  get pendingGarrisonOrders() {
    return this.garrisonSystem.pendingGarrisonOrders;
  }

  _isBuildingActive(b) {
    if (!b || b.isDestroyed) return false;
    return b.hp > 0;
  }

  /**
   * Building parts (stage 2): the first part of `kind` ('fire_point' | 'exit_point') that exists at the building's level,
   * from the STORED `parts` of its definition. Buildings without stored parts return null (legacy behaviour).
   */
  _activeStoredParts(building, kind) {
    const parts = this.buildingDefs?.[building.type]?.parts;
    if (!Array.isArray(parts)) return [];
    const lv = Math.max(1, building.level | 0 || 1);
    return parts.filter((p) => p.kind === kind && isPartEffectivelyActive(parts, p, lv)).map((p) => ({ ...p, pos: resolvePartPosition(parts, p) }));
  }

  /** True when the building has at least one fire point active at its current level (this is what `hasWatchtower` means now). */
  _hasActiveFirePoint(building) {
    return this._activeStoredParts(building, 'fire_point').length > 0;
  }

  /** Part offset (metres, building-local: +Z = the facing direction, +X = to its right) -> world offset in fixed point. */
  _localOffsetToWorldFx(building, lx, lz) {
    const dir = (building.facingDir ?? (building.team === 1 ? 256 : 768)) & ANGLE_MASK;
    const c = fxCos(dir);
    const s = fxSin(dir);
    const xFx = Math.round((Number(lx) || 0) * FX_ONE) | 0;
    const zFx = Math.round((Number(lz) || 0) * FX_ONE) | 0;
    return {
      dxFx: (mulDiv(xFx, s, FX_ONE) + mulDiv(zFx, c, FX_ONE)) | 0,
      dzFx: (-mulDiv(xFx, c, FX_ONE) + mulDiv(zFx, s, FX_ONE)) | 0,
      dir
    };
  }

  _getBuildingDoorVectorFx(building, distanceMeters) {
    const distFx = Math.round(distanceMeters * FX_ONE) | 0;
    const dir = (building.facingDir ?? (building.team === 1 ? 256 : 768)) & ANGLE_MASK;
    return {
      dxFx: mulDiv(distFx, fxCos(dir), FX_ONE),
      dzFx: mulDiv(distFx, fxSin(dir), FX_ONE),
      dir
    };
  }

  /**
   * Returns the active occupant building in `(hostBuildingId, slotId, slotIndex)` or null.
   */
  getSlotOccupantBuilding(hostBuildingId, slotId, slotIndex) {
    const hid = hostBuildingId | 0;
    const sid = String(slotId || '');
    const sIdx = slotIndex | 0;
    for (let i = 0; i < this.sortedBuildingIds.length; i++) {
      const b = this.buildings.get(this.sortedBuildingIds[i]);
      if (!this._isBuildingActive(b) || !b.slotMeta) continue;
      if (
        (b.slotMeta.hostBuildingId | 0) === hid &&
        b.slotMeta.slotId === sid &&
        (b.slotMeta.slotIndex | 0) === sIdx
      ) {
        return b;
      }
    }
    return null;
  }

  /**
   * Returns resolved slot descriptors + occupant info for a host building (circle & onSpan).
   */
  getHostSlotsState(hostBuildingId) {
    const host = this.buildings.get(hostBuildingId | 0);
    if (!this._isBuildingActive(host)) return [];
    const hostDef = this.buildingDefs?.[host.type];
    const allSlots = getBuildingSlots(hostDef);
    const out = [];
    for (let s = 0; s < allSlots.length; s++) {
      const sd = allSlots[s];
      const shape = sd.shape || 'circle';
      if (shape === 'onSpan') {
        const span = host.spanMeta ? this.linearSpans.get(host.spanMeta.spanId | 0) : null;
        const structDef = span ? this.linearStructureDefs?.[span.typeId] : null;
        const targetSlotIdx = host.spanMeta ? host.spanMeta.slotIndex | 0 : 0;
        const occupiesSegments = Math.max(1, (sd.occupiesSegments | 0) || 1);
        const win = span
          ? resolveContiguousSpanSegmentWindow(
              span,
              targetSlotIdx,
              occupiesSegments,
              this.buildings,
              structDef?.segmentLength || 5
            )
          : { ok: false, reason: 'Piece is not attached to a linear span' };
        out.push({
          hostBuildingId: host.id,
          slotId: sd.id,
          label: sd.label || sd.id,
          shape: 'onSpan',
          occupiesSegments,
          slotIndex: targetSlotIdx,
          canConvert: Boolean(win.ok),
          reason: win.ok ? 'OK' : win.reason,
          xFx: win.ok ? win.centerXFx : host.xFx,
          zFx: win.ok ? win.centerZFx : host.zFx,
          facingDir: host.facingDir,
          allowed: Array.isArray(sd.allowed) ? sd.allowed : [],
          occupantBuildingId: host.id,
          occupantType: host.type,
          occupantName: host.name
        });
        continue;
      }

      const count = Math.max(1, (sd.count | 0) || 1);
      for (let slotIndex = 0; slotIndex < count; slotIndex++) {
        const pos = resolveSlotPositionFx(host.xFx, host.zFx, host.facingDir, sd, slotIndex);
        const occupant = this.getSlotOccupantBuilding(host.id, sd.id, slotIndex);
        out.push({
          hostBuildingId: host.id,
          slotId: sd.id,
          label: sd.label || sd.id,
          shape: 'circle',
          slotIndex,
          xFx: pos.xFx,
          zFx: pos.zFx,
          facingDir: pos.facingDir,
          allowed: Array.isArray(sd.allowed) ? sd.allowed : [],
          occupantBuildingId: occupant ? occupant.id : null,
          occupantType: occupant ? occupant.type : null,
          occupantName: occupant ? occupant.name : null
        });
      }
    }
    return out;
  }

  spawnStartingCitadels(matchSetup = null) {
    let teamCenters = null;
    if (matchSetup && matchSetup.useMatchSetup && Array.isArray(matchSetup.participants)) {
      teamCenters = matchSetup.participants
        .filter((p) => p && p.role !== 'closed' && p.controller !== 'closed' && (p.team | 0) > 0)
        .map((p) => ({
          team: p.team | 0,
          race: p.race || this.gameStateRef?.getTeamRace?.(p.team | 0) || 'human',
          x: Number(p.x) || 2048,
          z: Number(p.z) || 1660,
          facingDir: p.facingDir ?? ((p.team | 0) === 1 ? 256 : 768),
          aiSlotIndex: p.controller === 'ai' ? p.slotIndex : null
        }));
    }
    if (!teamCenters || teamCenters.length === 0) {
      const customMap = getActiveCustomMapState();
      const candidatePts = customMap?.isCustomMapActive && Array.isArray(customMap?.spawnPoints) ? customMap.spawnPoints : [];
      const s1 = candidatePts[0] || (customMap?.isCustomMapActive && customMap?.spawns?.team1 ? customMap.spawns.team1 : { x: 2048, z: 1660, facingDir: 256 });
      const s2 = candidatePts[1] || (customMap?.isCustomMapActive && customMap?.spawns?.team2 ? customMap.spawns.team2 : { x: 2048, z: 2420, facingDir: 768 });
      teamCenters = [
        { team: 1, race: this.gameStateRef?.getTeamRace?.(1) || 'human', x: s1.x, z: s1.z, facingDir: s1.facingDir ?? 256, aiSlotIndex: null },
        { team: 2, race: this.gameStateRef?.getTeamRace?.(2) || 'human', x: s2.x, z: s2.z, facingDir: s2.facingDir ?? 768, aiSlotIndex: 1 }
      ];
    }

    const unitStatsUnits = simUnitStats()?.units || null;
    for (let t = 0; t < teamCenters.length; t++) {
      const { team, race, x, z, facingDir, aiSlotIndex } = teamCenters[t];
      const cxFx = Math.round(x * FX_ONE) | 0;
      const czFx = Math.round(z * FX_ONE) | 0;
      const hqType = resolveRaceHqBuildingType(race || 'human', this.buildingDefs, unitStatsUnits);

      const bld = this.createBuilding({
        type: hqType,
        team,
        xFx: cxFx,
        zFx: czFx,
        facingDir,
        instantComplete: true,
        bypassValidation: true
      });
      if (bld && aiSlotIndex !== undefined && aiSlotIndex !== null) {
        bld.aiSlotIndex = aiSlotIndex;
      }
    }
  }

  isPlacementValid(type, xFx, zFx, team = 1, checkResources = true) {
    const def = this.buildingDefs[type];
    if (!def) return { valid: false, reason: 'Unknown building type' };

    if (checkResources && !this.economySystem.canAfford(team, def.cost, 'building')) {
      return { valid: false, reason: 'Insufficient resources' };
    }

    const radiusMeters = Number(def.footprintRadiusMeters) || 5;
    const radiusFx = Math.round(radiusMeters * FX_ONE) | 0;
    const worldMinFx = (20 * FX_ONE) | 0;
    const worldMaxFx = (this.navGrid.worldSizeFx - 20 * FX_ONE) | 0;

    if (xFx < worldMinFx || xFx > worldMaxFx || zFx < worldMinFx || zFx > worldMaxFx) {
      return { valid: false, reason: 'Out of bounds' };
    }

    if (this.economySystem?.isOverlappingResourceNode?.(xFx, zFx, radiusFx)) {
      return { valid: false, reason: 'Cannot build on resource nodes' };
    }

    const minTx = this.navGrid.worldFxToTileX(xFx - radiusFx);
    const maxTx = this.navGrid.worldFxToTileX(xFx + radiusFx);
    const minTz = this.navGrid.worldFxToTileZ(zFx - radiusFx);
    const maxTz = this.navGrid.worldFxToTileZ(zFx + radiusFx);

    for (let tz = minTz; tz <= maxTz; tz++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        const tileType = this.navGrid.getTileType(tx, tz);
        if (
          tileType === NavTileType.BLOCKED ||
          tileType === NavTileType.MUD_WATER ||
          tileType === NavTileType.BRIDGE
        ) {
          return { valid: false, reason: 'Blocked terrain or water' };
        }
      }
    }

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
    for (let s = 0; s < sampleOffsets.length; s++) {
      const sxFx = (xFx + sampleOffsets[s][0]) | 0;
      const szFx = (zFx + sampleOffsets[s][1]) | 0;
      const hFx = this.navGrid.sampleHeightAtWorldFx(sxFx, szFx);
      if (hFx < minHeightFx) minHeightFx = hFx;
      if (hFx > maxHeightFx) maxHeightFx = hFx;
    }

    if (maxHeightFx - minHeightFx > MAX_SLOPE_HEIGHT_DIFF_FX) {
      return { valid: false, reason: 'Terrain slope is too steep' };
    }

    for (let i = 0; i < this.sortedBuildingIds.length; i++) {
      const other = this.buildings.get(this.sortedBuildingIds[i]);
      if (!this._isBuildingActive(other)) continue;
      const minSepFx = Math.round((radiusMeters + other.footprintRadiusMeters + 2) * FX_ONE) | 0;
      const distFx = fxHypot((xFx - other.xFx) | 0, (zFx - other.zFx) | 0);
      if (distFx < minSepFx) {
        return { valid: false, reason: 'Overlaps another building' };
      }
    }

    return { valid: true, reason: 'OK' };
  }

  _getLockedBuilderCompanyForBuilding(buildingId, companiesMap) {
    if (!companiesMap) return null;
    const bid = buildingId | 0;
    for (const [cid, q] of this.workerBuildQueues.entries()) {
      const comp = companiesMap.get(cid);
      if (!comp || comp.memberIds.length === 0) continue;
      if (comp.activeBuildTargetId === bid && q.length > 0 && q[0] === bid) {
        return cid;
      }
    }
    return null;
  }

  _pickLeastBusyWorkerCompany(workerCompanyIds) {
    let bestCid = workerCompanyIds[0] | 0;
    let bestQueueLen = 0x7fffffff;

    for (let i = 0; i < workerCompanyIds.length; i++) {
      const cid = workerCompanyIds[i] | 0;
      const q = this.workerBuildQueues.get(cid) || [];
      const activeLen = q.filter((bid) => {
        const b = this.buildings.get(bid);
        return Boolean(b && !b.isDestroyed && b.hp > 0 && (!b.isCompleted || b.hp < b.maxHp));
      }).length;

      if (activeLen < bestQueueLen) {
        bestQueueLen = activeLen;
        bestCid = cid;
      }
    }
    return [bestCid];
  }

  createBuilding({
    type,
    team = 1,
    xFx,
    zFx,
    facingDir = null,
    workerCompanyIds = [],
    queueBuild = false,
    instantComplete = false,
    bypassValidation = false,
    slotMeta = null,
    spanMeta = null,
    stretchLengthMeters = null,
    costOverride = null,
    buildTimeTicksOverride = null,
    skinId = null,
    gameState = null
  }) {
    const def = this.buildingDefs[type];
    if (!def) return null;

    const effectiveCost = costOverride || def.cost;
    if (!instantComplete && !bypassValidation) {
      const check = this.isPlacementValid(type, xFx, zFx, team, true);
      if (!check.valid) return null;
      this.economySystem.spendResources(team, effectiveCost, 'building');
    }

    const id = this.nextBuildingId++;
    const buildTimeTicks = Math.max(100, (buildTimeTicksOverride | 0) || (def.buildTimeTicks | 0) || 900);
    const totalWorkPermille = (buildTimeTicks * PERMILLE_ONE) | 0;
    const yFx = this.navGrid.sampleHeightAtWorldFx(xFx | 0, zFx | 0);
    const radiusMeters = Number(def.footprintRadiusMeters) || 5;
    const resolvedFacingDir =
      facingDir !== null && facingDir !== undefined
        ? facingDir & ANGLE_MASK
        : (team | 0) === 1
          ? 256
          : 768;

    const defaultMusterOffset = type === 'stables' ? radiusMeters + 13.5 : radiusMeters + 10.5;
    const defaultMusterDistFx = Math.round(defaultMusterOffset * FX_ONE) | 0;
    const defaultRallyXFx =
      ((xFx | 0) + mulDiv(defaultMusterDistFx, fxCos(resolvedFacingDir), FX_ONE)) | 0;
    const defaultRallyZFx =
      ((zFx | 0) + mulDiv(defaultMusterDistFx, fxSin(resolvedFacingDir), FX_ONE)) | 0;

    const maxHp = Math.max(1, def.maxHp | 0);
    const initHp = instantComplete
      ? maxHp
      : Math.max(50, (maxHp >> 3) | 0);

    const normalizedSlotMeta = slotMeta && typeof slotMeta === 'object'
      ? {
          hostBuildingId: slotMeta.hostBuildingId | 0,
          slotId: String(slotMeta.slotId || ''),
          slotIndex: slotMeta.slotIndex | 0,
          ...(Array.isArray(slotMeta.occupiedSlotIndices) ? { occupiedSlotIndices: slotMeta.occupiedSlotIndices.map((v) => v | 0) } : {})
        }
      : null;

    const normalizedSpanMeta = spanMeta && typeof spanMeta === 'object'
      ? {
          spanId: spanMeta.spanId | 0,
          slotIndex: spanMeta.slotIndex | 0,
          ...(Array.isArray(spanMeta.occupiedSlotIndices) ? { occupiedSlotIndices: spanMeta.occupiedSlotIndices.map((v) => v | 0) } : {}),
          isAnchor: Boolean(spanMeta.isAnchor),
          anchorRole: spanMeta.anchorRole || null
        }
      : null;

    const normalizedStretch =
      typeof stretchLengthMeters === 'number' && Number.isFinite(stretchLengthMeters) && stretchLengthMeters > 0
        ? Math.round(stretchLengthMeters * 100) / 100
        : null;

    const building = {
      id,
      type,
      name: def.name,
      team: team | 0,
      xFx: xFx | 0,
      yFx: yFx | 0,
      zFx: zFx | 0,
      facingDir: resolvedFacingDir,
      footprintRadiusMeters: radiusMeters,
      colliders: hasColliders(def.colliders) ? normalizeColliders(def.colliders) : null,
      skinId: typeof skinId === 'string' && skinId.trim() ? skinId.trim() : null,
      slotMeta: normalizedSlotMeta,
      spanMeta: normalizedSpanMeta,
      attachedSpanIds: [],
      stretchLengthMeters: normalizedStretch,
      passable: Boolean(def.passable),
      isGate: Boolean(def.isGate),
      walkableTop: Boolean(def.walkableTop),
      topHeightMeters: Number(def.topHeightMeters) || 0,
      walkableDeck: Boolean(def.walkableDeck),
      deckHeightMeters: Number(def.deckHeightMeters) || 0,
      hp: initHp,
      maxHp,
      isDestroyed: false,
      isCompleted: Boolean(instantComplete),
      workDonePermille: instantComplete ? totalWorkPermille : 0,
      totalWorkPermille,
      activeBuildersCount: 0,
      level: 1,
      xp: 0,
      xpToNextLevel: (def.xpPerLevel | 0) || 600,
      hasWatchtower: false,
      manualTargetEntityId: -1,
      garrisonCompanyIds: [],
      maxGarrison: (def.maxGarrison | 0) || 0,
      productionQueue: [],
      productionProgressTicks: 0,
      productionTotalTicks: 0,
      hasCustomRallyPoint: false,
      rallyXFx: fxClamp(defaultRallyXFx, 20 * FX_ONE, this.navGrid.worldSizeFx - 20 * FX_ONE),
      rallyZFx: fxClamp(defaultRallyZFx, 20 * FX_ONE, this.navGrid.worldSizeFx - 20 * FX_ONE),
      rallyTargetBuildingId: -1,
      rallyTargetEnemyEntityId: -1,
      activeDoorSpawns: [],
      activeGarrisonExits: []
    };

    building.hasWatchtower = this._hasActiveFirePoint(building);
    this.buildings.set(id, building);
    this.sortedBuildingIds.push(id);
    this.sortedBuildingIds.sort((a, b) => a - b);

    if (instantComplete) {
      this._onStructureTopologyChanged(gameState);
    }

    if (!instantComplete && Array.isArray(workerCompanyIds) && workerCompanyIds.length > 0) {
      const singleBuilderSquad = this._pickLeastBusyWorkerCompany(workerCompanyIds);
      const comp = gameState?.companies?.get(singleBuilderSquad[0]);
      const preserveRun = Boolean(comp && comp.wantsToRun);
      this.assignWorkerCompaniesToBuilding(
        singleBuilderSquad,
        id,
        queueBuild,
        gameState,
        preserveRun
      );
    }

    return building;
  }

  _onStructureTopologyChanged(gameState = null) {
    this.structureNavVersion = (this.structureNavVersion + 1) | 0;
    const gs = gameState || this.gameStateRef || null;
    if (typeof this.navGrid?.rebuildDynamicStructureOverrides === 'function') {
      this.navGrid.rebuildDynamicStructureOverrides(this.linearSpans, this.buildings);
    }
    if (gs?.structureNavGraph?.markDirty) {
      gs.structureNavGraph.markDirty();
    }
  }

  _findAnchorBuildingAtPoint(team, xFx, zFx, explicitBuildingId = null, excludeId = null) {
    const t = team | 0;
    const exId = excludeId !== null && excludeId !== undefined ? excludeId | 0 : null;
    if (explicitBuildingId !== null && explicitBuildingId !== undefined) {
      const eb = this.buildings.get(explicitBuildingId | 0);
      if (this._isBuildingActive(eb) && eb.team === t && (exId === null || eb.id !== exId)) {
        return eb;
      }
      return null;
    }

    let best = null;
    let bestDist = 0x7fffffff;
    for (let i = 0; i < this.sortedBuildingIds.length; i++) {
      const b = this.buildings.get(this.sortedBuildingIds[i]);
      if (!this._isBuildingActive(b) || b.team !== t) continue;
      if (exId !== null && b.id === exId) continue;
      const snapRadiusFx = Math.round((Math.max(5, Number(b.footprintRadiusMeters) || 3) + 3.5) * FX_ONE) | 0;
      const d = fxHypot((b.xFx - (xFx | 0)) | 0, (b.zFx - (zFx | 0)) | 0);
      if (d <= snapRadiusFx && (d < bestDist || (d === bestDist && (!best || b.id < best.id)))) {
        best = b;
        bestDist = d;
      }
    }
    return best;
  }

  _checkLinearSlotTerrainAndOverlap({
    buildingId,
    xFx,
    zFx,
    facingDir,
    stretchLengthMeters = null,
    overridesWater = false,
    exemptIds = null,
    otherSlots = null
  }) {
    const def = this.buildingDefs?.[buildingId];
    if (!def) return { valid: false, reason: `Unknown building "${buildingId}"` };

    const radiusMeters = Number(def.footprintRadiusMeters) || 3;
    const radiusFx = Math.round(radiusMeters * FX_ONE) | 0;
    const worldMinFx = (20 * FX_ONE) | 0;
    const worldMaxFx = (this.navGrid.worldSizeFx - 20 * FX_ONE) | 0;
    if (xFx < worldMinFx || xFx > worldMaxFx || zFx < worldMinFx || zFx > worldMaxFx) {
      return { valid: false, reason: 'Out of bounds' };
    }

    const halfSpanMeters =
      typeof stretchLengthMeters === 'number' && stretchLengthMeters > 0
        ? stretchLengthMeters * 0.5
        : (Number(def.footprintLength) || radiusMeters * 2) * 0.5;
    const c = fxCos(facingDir & ANGLE_MASK);
    const s = fxSin(facingDir & ANGLE_MASK);
    const sampleStep = Math.max(2, Math.min(4, halfSpanMeters));
    const numSamples = Math.max(1, Math.ceil((halfSpanMeters * 2) / sampleStep));

    let minHeightFx = 0x7fffffff;
    let maxHeightFx = -0x7fffffff;
    for (let k = 0; k <= numSamples; k++) {
      const offsetMeters = -halfSpanMeters + (halfSpanMeters * 2 * k) / numSamples;
      const offFx = Math.round(offsetMeters * FX_ONE) | 0;
      const sxFx = (xFx + mulDiv(offFx, c, FX_ONE)) | 0;
      const szFx = (zFx + mulDiv(offFx, s, FX_ONE)) | 0;
      if (sxFx < worldMinFx || sxFx > worldMaxFx || szFx < worldMinFx || szFx > worldMaxFx) {
        return { valid: false, reason: 'Span extends out of bounds' };
      }
      const tx = this.navGrid.worldFxToTileX(sxFx);
      const tz = this.navGrid.worldFxToTileZ(szFx);
      const tileType = this.navGrid.getTileType(tx, tz);
      const isWater =
        tileType === NavTileType.BLOCKED ||
        tileType === NavTileType.MUD_WATER ||
        tileType === NavTileType.BRIDGE;
      if (isWater && !overridesWater) {
        return { valid: false, reason: 'Blocked terrain or water' };
      }
      const hFx = this.navGrid.sampleHeightAtWorldFx(sxFx, szFx);
      if (hFx < minHeightFx) minHeightFx = hFx;
      if (hFx > maxHeightFx) maxHeightFx = hFx;
    }

    if (!overridesWater && maxHeightFx - minHeightFx > MAX_SLOPE_HEIGHT_DIFF_FX * 1.4) {
      return { valid: false, reason: 'Terrain slope is too steep' };
    }

    if (this.economySystem?.isOverlappingResourceNode?.(xFx, zFx, Math.min(radiusFx, 3 * FX_ONE))) {
      return { valid: false, reason: 'Cannot build on resource nodes' };
    }

    for (let i = 0; i < this.sortedBuildingIds.length; i++) {
      const other = this.buildings.get(this.sortedBuildingIds[i]);
      if (!this._isBuildingActive(other)) continue;
      if (exemptIds && exemptIds.has(other.id)) continue;
      const otherSpan = other.spanMeta ? this.linearSpans.get(other.spanMeta.spanId | 0) : null;
      const minSepMeters = overridesWater
        ? Math.max(1.5, Number(other.footprintRadiusMeters) || 2.5)
        : Math.max(1.5, radiusMeters * 0.7 + (Number(other.footprintRadiusMeters) || 2.5) * 0.7);
      const minSepFx = Math.round(minSepMeters * FX_ONE) | 0;
      const dFx = fxHypot((xFx - other.xFx) | 0, (zFx - other.zFx) | 0);
      if (dFx < minSepFx && (!otherSpan || dFx < FX_ONE)) {
        return { valid: false, reason: 'Overlaps another building' };
      }
    }

    void otherSlots;
    return { valid: true, reason: 'OK' };
  }

  /**
   * Validates placing a Linear Structure along `(startXFx, startZFx) -> (endXFx, endZFx)`.
   * Enforces anchor tags, stretch vs single stretchToFit clamping, terrain/water rules, and cost.
   */
  validateLinearStructurePlacement({
    typeId,
    team = 1,
    startXFx,
    startZFx,
    endXFx,
    endZFx,
    startAnchorBuildingId = null,
    endAnchorBuildingId = null,
    placeEndAnchorIfMissing = true,
    checkResources = true
  }) {
    const t = team | 0;
    const structDef = this.linearStructureDefs?.[typeId];
    if (!structDef) {
      return { valid: false, reason: `Unknown linear structure "${typeId}"` };
    }

    const segDef = this.buildingDefs?.[structDef.segmentBuildingId];
    if (!segDef) {
      return { valid: false, reason: `Missing segment building "${structDef.segmentBuildingId}"` };
    }

    // A partial building starts at (and, for a single piece, ends at) buildings that declare themselves a base for it.
    const startBld = this._findAnchorBuildingAtPoint(t, startXFx, startZFx, startAnchorBuildingId);
    if (!startBld) {
      const msg = structDef.mode === 'single'
        ? `Both ends must be built before placing ${structDef.label || typeId}`
        : `${structDef.label || typeId} must start from a building that can be its base`;
      return { valid: false, reason: msg };
    }
    const startDef = this.buildingDefs?.[startBld.type];
    if (!canBeBaseOf(startDef, typeId)) {
      return { valid: false, reason: `${startBld.name} cannot be a base for ${structDef.label || typeId}` };
    }
    if ((startBld.level || 1) < getPartialBaseMinLevel(startDef, typeId)) {
      return { valid: false, reason: `${startBld.name} must be level ${getPartialBaseMinLevel(startDef, typeId)} to start ${structDef.label || typeId}` };
    }
    if (requiresBuiltAnchors(structDef) && !startBld.isCompleted) {
      return { valid: false, reason: `Both ${structDef.label || typeId} ends must be fully built first` };
    }

    const endBld = this._findAnchorBuildingAtPoint(t, endXFx, endZFx, endAnchorBuildingId, startBld?.id ?? null);
    if (endBld) {
      const endDef = this.buildingDefs?.[endBld.type];
      if (!canBeBaseOf(endDef, typeId)) {
        return { valid: false, reason: `${endBld.name} cannot be a base for ${structDef.label || typeId}` };
      }
      if ((endBld.level || 1) < getPartialBaseMinLevel(endDef, typeId)) {
        return { valid: false, reason: `${endBld.name} must be level ${getPartialBaseMinLevel(endDef, typeId)} to end ${structDef.label || typeId}` };
      }
      if (requiresBuiltAnchors(structDef) && !endBld.isCompleted) {
        return { valid: false, reason: `Both ${structDef.label || typeId} ends must be fully built first` };
      }
    } else if (structDef.mode === 'single') {
      return { valid: false, reason: `Both ${structDef.label || typeId} ends must exist and be built first` };
    } else if (!placeEndAnchorIfMissing) {
      return { valid: false, reason: `${structDef.label || typeId} must end on a base building` };
    }
    const sx = startBld ? startBld.xFx : (startXFx | 0);
    const sz = startBld ? startBld.zFx : (startZFx | 0);
    const ex = endBld ? endBld.xFx : (endXFx | 0);
    const ez = endBld ? endBld.zFx : (endZFx | 0);

    const distFx = fxHypot((ex - sx) | 0, (ez - sz) | 0);
    if (distFx < 3 * FX_ONE) {
      return { valid: false, reason: 'Drag distance too short' };
    }

    const overridesWater = walkableCrossesGaps(structDef.walkable);
    let layout = null;
    let slots = [];

    if (structDef.mode === 'single') {
      const single = computeSingleStretchLayoutFx({
        startXFx: sx,
        startZFx: sz,
        endXFx: ex,
        endZFx: ez,
        structDef
      });
      if (single.clamped) {
        const maxL = structDef.maxLength ?? structDef.anchors?.maxSpan ?? 25;
        return { valid: false, reason: `Exceeds max ${structDef.label || typeId} length (${maxL}m) — cannot reach end` };
      }
      layout = single;
      slots = [];
      if (startBld) {
        slots.push({
          index: 0,
          isAnchor: true,
          anchorRole: 'start',
          useExistingAnchor: true,
          existingBuildingId: startBld.id,
          buildingId: startBld.type,
          xFx: startBld.xFx,
          zFx: startBld.zFx,
          facingDir: single.facingDir,
          stretchLengthMeters: null
        });
      }
      for (let i = 0; i < single.slots.length; i++) {
        slots.push({
          ...single.slots[i],
          index: slots.length
        });
      }
      if (endBld) {
        slots.push({
          index: slots.length,
          isAnchor: true,
          anchorRole: 'end',
          useExistingAnchor: true,
          existingBuildingId: endBld.id,
          buildingId: endBld.type,
          xFx: endBld.xFx,
          zFx: endBld.zFx,
          facingDir: single.facingDir,
          stretchLengthMeters: null
        });
      }
    } else {
      layout = computeStretchSpanLayoutFx({
        startXFx: sx,
        startZFx: sz,
        endXFx: ex,
        endZFx: ez,
        structDef,
        buildingsMap: this.buildingDefs,
        startAnchorBuildingId: startBld?.type || null,
        endAnchorBuildingId: endBld?.type || null,
        placeStartAnchor: !startBld,
        placeEndAnchor: !endBld && Boolean(placeEndAnchorIfMissing)
      });
      slots = layout.slots.map((s) => {
        if (s.useExistingAnchor && s.anchorRole === 'start' && startBld) {
          return { ...s, existingBuildingId: startBld.id };
        }
        if (s.useExistingAnchor && s.anchorRole === 'end' && endBld) {
          return { ...s, existingBuildingId: endBld.id };
        }
        return { ...s };
      });
      slots = applyAnchorOverlapToLinearSlots(slots, structDef);
    }

    const newPieceSlots = slots.filter((s) => !s.useExistingAnchor);
    if (newPieceSlots.length === 0) {
      return { valid: false, reason: 'Span has no segments to place' };
    }

    const exemptIds = new Set();
    if (startBld) exemptIds.add(startBld.id);
    if (endBld) exemptIds.add(endBld.id);

    const totalCost = { coins: 0, wood: 0, stone: 0, iron: 0 };
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (s.useExistingAnchor) continue;
      const pieceDef = this.buildingDefs?.[s.buildingId];
      if (!pieceDef) {
        return { valid: false, reason: `Unknown piece "${s.buildingId}"` };
      }
      const pieceTerrainCheck = this._checkLinearSlotTerrainAndOverlap({
        buildingId: s.buildingId,
        xFx: s.xFx,
        zFx: s.zFx,
        facingDir: s.facingDir,
        stretchLengthMeters: s.stretchLengthMeters,
        overridesWater: Boolean(overridesWater && !s.isAnchor),
        exemptIds,
        otherSlots: slots
      });
      if (!pieceTerrainCheck.valid) {
        return pieceTerrainCheck;
      }
      const useStructOverride = s.buildingId === structDef.segmentBuildingId;
      const resolved = resolvePieceCostAndTime(useStructOverride ? structDef : null, pieceDef);
      totalCost.coins += resolved.cost.coins | 0;
      totalCost.wood += resolved.cost.wood | 0;
      totalCost.stone += resolved.cost.stone | 0;
      totalCost.iron += resolved.cost.iron | 0;
    }

    if (checkResources && !this.economySystem.canAfford(t, totalCost, 'building')) {
      return { valid: false, reason: 'Insufficient resources' };
    }

    return {
      valid: true,
      reason: 'OK',
      structDef,
      startBld: startBld || null,
      endBld: endBld || null,
      startXFx: sx,
      startZFx: sz,
      endXFx: layout.endXFx ?? ex,
      endZFx: layout.endZFx ?? ez,
      facingDir: layout.facingDir,
      clamped: Boolean(layout.clamped),
      stretchLengthMeters: layout.stretchLengthMeters ?? null,
      totalCost,
      slots
    };
  }

  /**
   * Places an entire linear structure span (auto-anchors + segments) atomically and deterministically.
   */
  placeLinearStructure({
    typeId,
    team = 1,
    startXFx,
    startZFx,
    endXFx,
    endZFx,
    startAnchorBuildingId = null,
    endAnchorBuildingId = null,
    placeEndAnchorIfMissing = true,
    workerCompanyIds = [],
    queueBuild = false,
    instantComplete = false,
    bypassValidation = false,
    gameState = null
  }) {
    const t = team | 0;
    const check = this.validateLinearStructurePlacement({
      typeId,
      team: t,
      startXFx,
      startZFx,
      endXFx,
      endZFx,
      startAnchorBuildingId,
      endAnchorBuildingId,
      placeEndAnchorIfMissing,
      checkResources: !instantComplete && !bypassValidation
    });
    if (!check.valid) {
      return { ok: false, reason: check.reason };
    }

    if (!instantComplete && !bypassValidation) {
      const paid = this.economySystem.spendResources(t, check.totalCost, 'building');
      if (!paid) {
        return { ok: false, reason: 'Insufficient resources' };
      }
    }

    const structDef = check.structDef;
    const spanId = this.nextLinearSpanId++;
    const spanSlots = [];
    const createdBuildings = [];

    for (let i = 0; i < check.slots.length; i++) {
      const s = check.slots[i];
      if (s.useExistingAnchor && s.existingBuildingId) {
        const anchorBld = this.buildings.get(s.existingBuildingId | 0);
        if (anchorBld) {
          if (!Array.isArray(anchorBld.attachedSpanIds)) anchorBld.attachedSpanIds = [];
          anchorBld.attachedSpanIds.push({
            spanId,
            slotIndex: s.index | 0,
            anchorRole: s.anchorRole || 'anchor'
          });
        }
        spanSlots.push({
          index: s.index | 0,
          isAnchor: true,
          anchorRole: s.anchorRole || 'anchor',
          useExistingAnchor: true,
          buildingId: s.buildingId,
          baseBuildingId: s.buildingId,
          entityBuildingId: s.existingBuildingId | 0,
          xFx: s.xFx | 0,
          zFx: s.zFx | 0,
          facingDir: s.facingDir | 0,
          stretchLengthMeters: null,
          baseStretchLengthMeters: null
        });
        continue;
      }

      const pieceDef = this.buildingDefs?.[s.buildingId];
      const useStructOverride = s.buildingId === structDef.segmentBuildingId;
      const { cost, buildTimeTicks } = resolvePieceCostAndTime(useStructOverride ? structDef : null, pieceDef);
      const bld = this.createBuilding({
        type: s.buildingId,
        team: t,
        xFx: s.xFx,
        zFx: s.zFx,
        facingDir: s.facingDir,
        workerCompanyIds,
        queueBuild: queueBuild || createdBuildings.length > 0,
        instantComplete,
        bypassValidation: true,
        costOverride: cost,
        buildTimeTicksOverride: buildTimeTicks,
        stretchLengthMeters: s.stretchLengthMeters ?? null,
        spanMeta: {
          spanId,
          slotIndex: s.index | 0,
          isAnchor: Boolean(s.isAnchor),
          anchorRole: s.anchorRole || null
        },
        gameState
      });

      if (bld && s.isAnchor) {
        bld.attachedSpanIds.push({
          spanId,
          slotIndex: s.index | 0,
          anchorRole: s.anchorRole || 'anchor'
        });
      }
      if (bld) createdBuildings.push(bld);

      spanSlots.push({
        index: s.index | 0,
        isAnchor: Boolean(s.isAnchor),
        anchorRole: s.anchorRole || null,
        useExistingAnchor: false,
        buildingId: s.buildingId,
        baseBuildingId: s.buildingId,
        entityBuildingId: bld ? bld.id : null,
        xFx: s.xFx | 0,
        zFx: s.zFx | 0,
        facingDir: s.facingDir | 0,
        stretchLengthMeters: s.stretchLengthMeters ?? null,
        baseStretchLengthMeters: s.stretchLengthMeters ?? null
      });
    }

    const spanRecord = {
      id: spanId,
      typeId: structDef.id,
      label: structDef.label || structDef.id,
      team: t,
      mode: structDef.mode,
      hpScope: structDef.hpScope || 'perSegment',
      segmentBuildingId: structDef.segmentBuildingId,
      segmentLength: Number(structDef.segmentLength) || 5,
      startXFx: check.startXFx | 0,
      startZFx: check.startZFx | 0,
      endXFx: check.endXFx | 0,
      endZFx: check.endZFx | 0,
      facingDir: check.facingDir | 0,
      collapseWhen: structDef.collapseWhen || 'never',
      collapsed: false,
      walkable: structDef.walkable
        ? {
            layer: structDef.walkable.layer || 'ground',
            overridesBlockers: Array.isArray(structDef.walkable.overridesBlockers) ? [...structDef.walkable.overridesBlockers] : [],
            freeEntryAtEnds: Boolean(structDef.walkable.freeEntryAtEnds),
            maxUnitMass: Number(structDef.maxUnitMass) > 0 ? Number(structDef.maxUnitMass) | 0 : 0
          }
        : null,
      slots: spanSlots
    };

    this.linearSpans.set(spanId, spanRecord);
    this._onStructureTopologyChanged(gameState);

    return {
      ok: true,
      spanId,
      span: spanRecord,
      createdBuildings,
      clamped: check.clamped,
      totalCost: check.totalCost
    };
  }

  /**
   * Lists empty / destroyed slots inside a non-collapsed span that can be rebuilt.
   */
  getSpanMissingSlots(spanId) {
    const span = this.linearSpans.get(spanId | 0);
    if (!span || span.collapsed) return [];
    const missing = [];
    for (let i = 0; i < span.slots.length; i++) {
      const slot = span.slots[i];
      const existing = slot.entityBuildingId ? this.buildings.get(slot.entityBuildingId | 0) : null;
      if (!this._isBuildingActive(existing)) {
        missing.push({
          spanId: span.id,
          slotIndex: slot.index | 0,
          buildingId: slot.baseBuildingId || slot.buildingId,
          isAnchor: Boolean(slot.isAnchor),
          xFx: slot.xFx,
          zFx: slot.zFx,
          facingDir: slot.facingDir,
          stretchLengthMeters: slot.baseStretchLengthMeters ?? slot.stretchLengthMeters ?? null
        });
      }
    }
    return missing;
  }

  /**
   * Rebuilds a destroyed gap slot in a span back to its original piece type & position.
   */
  rebuildSpanGap({
    team = 1,
    spanId,
    slotIndex,
    workerCompanyIds = [],
    queueBuild = false,
    instantComplete = false,
    bypassValidation = false,
    gameState = null
  }) {
    const t = team | 0;
    const span = this.linearSpans.get(spanId | 0);
    if (!span || span.team !== t || span.collapsed) return null;

    const idx = slotIndex | 0;
    const slot = span.slots.find((s) => (s.index | 0) === idx);
    if (!slot) return null;

    const current = slot.entityBuildingId ? this.buildings.get(slot.entityBuildingId | 0) : null;
    if (this._isBuildingActive(current)) return null;

    const structDef = this.linearStructureDefs?.[span.typeId];
    const rebuildBid = slot.baseBuildingId || slot.buildingId || structDef?.segmentBuildingId;
    const def = this.buildingDefs?.[rebuildBid];
    if (!def) return null;

    const useStructOverride = structDef && rebuildBid === structDef.segmentBuildingId;
    const { cost, buildTimeTicks } = resolvePieceCostAndTime(useStructOverride ? structDef : null, def);

    if (!instantComplete && !bypassValidation && !this.economySystem.canAfford(t, cost, 'building')) {
      return null;
    }
    if (!instantComplete && !bypassValidation) {
      const paid = this.economySystem.spendResources(t, cost, 'building');
      if (!paid) return null;
    }

    const rebuildStretch = slot.baseStretchLengthMeters ?? slot.stretchLengthMeters ?? null;
    const newBld = this.createBuilding({
      type: rebuildBid,
      team: t,
      xFx: slot.xFx,
      zFx: slot.zFx,
      facingDir: slot.facingDir,
      workerCompanyIds,
      queueBuild,
      instantComplete,
      bypassValidation: true,
      costOverride: cost,
      buildTimeTicksOverride: buildTimeTicks,
      stretchLengthMeters: rebuildStretch,
      spanMeta: {
        spanId: span.id,
        slotIndex: slot.index | 0,
        isAnchor: Boolean(slot.isAnchor),
        anchorRole: slot.anchorRole || null
      },
      gameState
    });
    if (!newBld) return null;

    if (slot.isAnchor) {
      newBld.attachedSpanIds.push({
        spanId: span.id,
        slotIndex: slot.index | 0,
        anchorRole: slot.anchorRole || 'anchor'
      });
    }
    slot.buildingId = rebuildBid;
    slot.stretchLengthMeters = rebuildStretch;
    slot.entityBuildingId = newBld.id;

    // Clear stale references to destroyed multi-slot buildings if another sibling slot still points to dead id
    for (let i = 0; i < span.slots.length; i++) {
      const s = span.slots[i];
      if (s.index !== slot.index && s.entityBuildingId) {
        const b = this.buildings.get(s.entityBuildingId | 0);
        if (!this._isBuildingActive(b)) {
          s.entityBuildingId = null;
          s.buildingId = s.baseBuildingId || s.buildingId;
          s.stretchLengthMeters = s.baseStretchLengthMeters ?? s.stretchLengthMeters ?? null;
        }
      }
    }

    this._onStructureTopologyChanged(gameState);
    return newBld;
  }

  _collectImpactedSpanRefsForBuilding(b) {
    const refs = new Map();
    if (b?.spanMeta?.spanId) {
      refs.set(`${b.spanMeta.spanId}:${b.spanMeta.slotIndex}`, {
        spanId: b.spanMeta.spanId | 0,
        slotIndex: b.spanMeta.slotIndex | 0
      });
    }
    if (Array.isArray(b?.attachedSpanIds)) {
      for (let i = 0; i < b.attachedSpanIds.length; i++) {
        const ref = b.attachedSpanIds[i];
        if (ref?.spanId) {
          refs.set(`${ref.spanId}:${ref.slotIndex ?? -1}`, {
            spanId: ref.spanId | 0,
            slotIndex: ref.slotIndex !== undefined ? ref.slotIndex | 0 : -1
          });
        }
      }
    }
    // Safety scan across linearSpans for shared entityBuildingId (e.g. existing anchors or multi-segment occupants)
    for (const span of this.linearSpans.values()) {
      for (let i = 0; i < span.slots.length; i++) {
        if ((span.slots[i].entityBuildingId | 0) === (b.id | 0)) {
          refs.set(`${span.id}:${span.slots[i].index}`, {
            spanId: span.id,
            slotIndex: span.slots[i].index | 0
          });
        }
      }
    }
    return Array.from(refs.values());
  }

  _handleUnitsOnDestroyedPiece(b, gameState) {
    if (!b || !gameState?.entities) return;
    const isWalkableTop = Boolean(b.walkableTop);
    const isBridgeDeck = Boolean(b.walkableDeck);
    if (!isWalkableTop && !isBridgeDeck) return;

    const dir = (b.facingDir ?? (b.team === 1 ? 256 : 768)) & ANGLE_MASK;
    const c = fxCos(dir);
    const s = fxSin(dir);
    const halfLenMeters = (typeof b.stretchLengthMeters === 'number' && b.stretchLengthMeters > 0
      ? b.stretchLengthMeters * 0.5
      : Number(b.footprintRadiusMeters) || 3) + 1.5;
    const halfWidthMeters = Math.max(Number(b.footprintRadiusMeters) || 2.5, 2.5) + 1.5;
    const halfLenFx = Math.round(halfLenMeters * FX_ONE) | 0;
    const halfWidthFx = Math.round(halfWidthMeters * FX_ONE) | 0;
    const affectedCompanies = new Set();

    const ids = gameState.sortedEntityIds || [];
    for (let i = 0; i < ids.length; i++) {
      const ent = gameState.entities.get(ids[i]);
      if (!ent || ent.hp <= 0) continue;

      const dx = (ent.x - b.xFx) | 0;
      const dz = (ent.z - b.zFx) | 0;
      const u = (mulDiv(dx, c, FX_ONE) + mulDiv(dz, s, FX_ONE)) | 0;
      const v = (-mulDiv(dx, s, FX_ONE) + mulDiv(dz, c, FX_ONE)) | 0;
      if (fxAbs(u) > halfLenFx || fxAbs(v) > halfWidthFx) continue;

      // Units walking on a wallTop piece deterministically fall to ground (if walkable) and take non-lethal fall damage,
      // or drown if dropped into deep blocked water. Units on a collapsed bridge deck over deep water drown deterministically.
      if (isWalkableTop && ent.navLayer === 'wallTop') {
        ent.navLayer = 'ground';
        ent.pathWaypoints = null;
        ent.pathIndex = 0;
        if (typeof ent.squadIndex === 'number') affectedCompanies.add(ent.squadIndex | 0);
        const groundTile = this.navGrid.getTileTypeAtWorldFx(ent.x, ent.z);
        if (groundTile === NavTileType.BLOCKED) {
          ent.hp = 0;
        } else {
          ent.y = this.navGrid.sampleHeightAtWorldFx(ent.x, ent.z);
          const fallDmg = Math.max(10, Math.round((ent.maxHp || 100) * 0.25));
          ent.hp = Math.max(1, (ent.hp - fallDmg) | 0);
        }
      } else if (isBridgeDeck) {
        ent.navLayer = 'ground';
        ent.pathWaypoints = null;
        ent.pathIndex = 0;
        const tx = this.navGrid.worldFxToTileX(ent.x);
        const tz = this.navGrid.worldFxToTileZ(ent.z);
        const baseTile = typeof this.navGrid.getBaseTileType === 'function'
          ? this.navGrid.getBaseTileType(tx, tz)
          : this.navGrid.getTileType(tx, tz);
        if (baseTile === NavTileType.BLOCKED) {
          ent.hp = 0;
        } else {
          ent.y = this.navGrid.sampleHeightAtWorldFx(ent.x, ent.z);
        }
      }
    }

    if (affectedCompanies.size > 0 && gameState.companies) {
      for (const cid of affectedCompanies) {
        const comp = gameState.companies.get(cid);
        if (!comp) continue;
        const anyStillTop = comp.memberIds.some((mid) => {
          const me = gameState.entities.get(mid);
          return Boolean(me && me.hp > 0 && me.navLayer === 'wallTop');
        });
        if (!anyStillTop && comp.anchorNavLayer === 'wallTop') {
          comp.anchorNavLayer = 'ground';
          comp.targetNavLayer = 'ground';
          comp.pathWaypoints = null;
          comp.pathIndex = 0;
        }
      }
    }
  }

  _recordPieceDestroyedForSpans(b, gameState, { skipCollapseCheck = false, skipUnitHandling = false } = {}) {
    if (!b) return;
    const refs = this._collectImpactedSpanRefsForBuilding(b);
    if (!skipUnitHandling) {
      this._handleUnitsOnDestroyedPiece(b, gameState);
    }

    if (refs.length === 0) return;

    const spansToCheckCollapse = new Set();
    for (let r = 0; r < refs.length; r++) {
      const span = this.linearSpans.get(refs[r].spanId);
      if (!span) continue;
      for (let i = 0; i < span.slots.length; i++) {
        const s = span.slots[i];
        if ((s.entityBuildingId | 0) === (b.id | 0)) {
          s.entityBuildingId = null;
          s.buildingId = s.baseBuildingId || s.buildingId;
          s.stretchLengthMeters = s.baseStretchLengthMeters ?? s.stretchLengthMeters ?? null;
          if (!skipCollapseCheck && s.isAnchor) {
            spansToCheckCollapse.add(span.id);
          }
        }
      }
    }

    if (skipCollapseCheck || spansToCheckCollapse.size === 0) return;

    for (const spanId of spansToCheckCollapse) {
      this._evaluateSpanCollapse(spanId, gameState);
    }
  }

  _evaluateSpanCollapse(spanId, gameState) {
    const span = this.linearSpans.get(spanId | 0);
    if (!span || span.collapsed || this._collapsingSpanIds.has(span.id)) return;
    if (span.collapseWhen === 'never') return;

    const anchorSlots = span.slots.filter((s) => s.isAnchor);
    if (anchorSlots.length === 0) return;

    let aliveAnchors = 0;
    let deadAnchors = 0;
    for (let i = 0; i < anchorSlots.length; i++) {
      const ab = anchorSlots[i].entityBuildingId
        ? this.buildings.get(anchorSlots[i].entityBuildingId | 0)
        : null;
      if (this._isBuildingActive(ab)) {
        aliveAnchors++;
      } else {
        deadAnchors++;
      }
    }

    const shouldCollapse =
      (span.collapseWhen === 'anyAnchor' && deadAnchors > 0) ||
      (span.collapseWhen === 'allAnchors' && aliveAnchors === 0);

    if (!shouldCollapse) return;

    this._collapsingSpanIds.add(span.id);
    span.collapsed = true;
    try {
      for (let i = 0; i < span.slots.length; i++) {
        const s = span.slots[i];
        if (!s.entityBuildingId) continue;
        const member = this.buildings.get(s.entityBuildingId | 0);
        s.entityBuildingId = null;
        s.buildingId = s.baseBuildingId || s.buildingId;
        s.stretchLengthMeters = s.baseStretchLengthMeters ?? s.stretchLengthMeters ?? null;
        if (member && !member.isDestroyed) {
          this._handleUnitsOnDestroyedPiece(member, gameState);
          member.hp = 0;
          member.isDestroyed = true;
          member.slotMeta = null;
          this._detachSlotOccupantsOfHost(member.id);
          this.buildings.delete(member.id);
          this.sortedBuildingIds = this.sortedBuildingIds.filter((id) => id !== member.id);
          this._clearBuildingReferences(member, gameState);
          this._recordPieceDestroyedForSpans(member, gameState, { skipUnitHandling: true });
        }
      }
      const midX = ((span.startXFx + span.endXFx) >> 1) | 0;
      const midZ = ((span.startZFx + span.endZFx) >> 1) | 0;
      const midY = this.navGrid.sampleHeightAtWorldFx(midX, midZ);
      gameState?.recordWorldEvent?.(midX, midY, midZ, `${span.label} Collapsed!`);
      if (Array.isArray(gameState?.pendingEvents)) {
        gameState.pendingEvents.push({
          tick: gameState.tick | 0,
          kind: 'SPAN_COLLAPSED',
          spanId: span.id | 0,
          typeId: span.typeId,
          collapseWhen: span.collapseWhen,
          xFx: midX,
          yFx: midY,
          zFx: midZ,
          label: `${span.label} Collapsed!`
        });
      }
    } finally {
      this._collapsingSpanIds.delete(span.id);
    }
  }

  /**
   * Atomically builds an allowed add-on building into a host building's slot (`circle` or `onSpan`).
   * If the slot(s) already hold occupants, all replaced pieces are destroyed with NO refund after all
   * validation/cost checks pass, and the new building takes their place.
   */
  buildInSlot({
    team = 1,
    hostBuildingId,
    slotId,
    slotIndex = 0,
    buildingType,
    workerCompanyIds = [],
    queueBuild = false,
    instantComplete = false,
    bypassRequirements = false,
    gameState = null
  }) {
    const t = team | 0;
    const host = this.buildings.get(hostBuildingId | 0);
    if (!this._isBuildingActive(host) || !host.isCompleted || host.team !== t) return null;

    const hostDef = this.buildingDefs?.[host.type];
    const slotDef = getSlotDef(hostDef, slotId);
    if (!slotDef) return null;

    const allowedEntry = getAllowedSlotEntry(hostDef, slotDef.id, buildingType);
    if (!allowedEntry) return null;
    const targetDef = this.buildingDefs?.[buildingType];
    if (!targetDef) return null;

    if (!bypassRequirements && unmetRequirements(targetDef, this.buildings.values(), t, this.buildingDefs).length > 0) {
      return null;
    }

    if (!instantComplete && !this.economySystem.canAfford(t, targetDef.cost, 'building')) {
      return null;
    }

    const shape = slotDef.shape || 'circle';
    const resolvedSkinId = resolveSlotSkinId(allowedEntry);

    if (shape === 'onSpan') {
      if (!host.spanMeta || !host.spanMeta.spanId) return null;
      const span = this.linearSpans.get(host.spanMeta.spanId | 0);
      if (!span || span.collapsed || span.team !== t) return null;

      const structDef = this.linearStructureDefs?.[span.typeId];
      const occupiesSegments = Math.max(1, (slotDef.occupiesSegments | 0) || 1);
      const win = resolveContiguousSpanSegmentWindow(
        span,
        host.spanMeta.slotIndex | 0,
        occupiesSegments,
        this.buildings,
        structDef?.segmentLength || span.segmentLength || 5
      );
      if (!win.ok) return null;

      // "N segments of at least level L": every replaced piece must reach the entry's minSegmentLevel.
      const minSegLv = Math.max(1, allowedEntry.minSegmentLevel | 0 || 1);
      if (minSegLv > 1) {
        for (let i = 0; i < win.slots.length; i++) {
          const piece = this.buildings.get(win.slots[i].entityBuildingId | 0);
          if (!piece || (piece.level || 1) < minSegLv) return null;
        }
      }

      if (!instantComplete) {
        const paid = this.economySystem.spendResources(t, targetDef.cost, 'building');
        if (!paid) return null;
      }

      // Atomically destroy every replaced segment with ZERO refund
      const destroyedIds = new Set();
      for (let i = 0; i < win.slots.length; i++) {
        const oldId = win.slots[i].entityBuildingId | 0;
        if (!oldId || destroyedIds.has(oldId)) continue;
        destroyedIds.add(oldId);
        const oldBld = this.buildings.get(oldId);
        if (oldBld) {
          this._handleUnitsOnDestroyedPiece(oldBld, gameState);
          this._destroyReplacedSlotOccupant(oldBld, gameState);
        }
      }

      const newBld = this.createBuilding({
        type: buildingType,
        team: t,
        xFx: win.centerXFx,
        zFx: win.centerZFx,
        facingDir: win.facingDir,
        workerCompanyIds,
        queueBuild,
        instantComplete,
        bypassValidation: true,
        stretchLengthMeters: win.stretchLengthMeters ?? null,
        slotMeta: {
          hostBuildingId: host.id,
          slotId: slotDef.id,
          slotIndex: win.slotIndices[0],
          occupiedSlotIndices: win.slotIndices
        },
        spanMeta: {
          spanId: span.id,
          slotIndex: win.slotIndices[0],
          occupiedSlotIndices: win.slotIndices,
          isAnchor: false,
          anchorRole: null
        },
        skinId: resolvedSkinId,
        gameState
      });
      if (!newBld) return null;

      for (let i = 0; i < win.slots.length; i++) {
        win.slots[i].entityBuildingId = newBld.id;
        win.slots[i].buildingId = buildingType;
        win.slots[i].stretchLengthMeters = win.stretchLengthMeters ?? null;
      }

      this._onStructureTopologyChanged(gameState);
      return newBld;
    }

    if (shape !== 'circle') return null;

    const count = Math.max(1, (slotDef.count | 0) || 1);
    const idx = slotIndex | 0;
    if (idx < 0 || idx >= count) return null;

    const { xFx, zFx, facingDir } = resolveSlotPositionFx(host.xFx, host.zFx, host.facingDir, slotDef, idx);
    const worldMinFx = (20 * FX_ONE) | 0;
    const worldMaxFx = (this.navGrid.worldSizeFx - 20 * FX_ONE) | 0;
    if (xFx < worldMinFx || xFx > worldMaxFx || zFx < worldMinFx || zFx > worldMaxFx) {
      return null;
    }

    // All validation passed -> atomically replace any existing occupant with ZERO refund.
    const existing = this.getSlotOccupantBuilding(host.id, slotDef.id, idx);
    if (existing) {
      this._destroyReplacedSlotOccupant(existing, gameState);
    }

    if (!instantComplete) {
      const paid = this.economySystem.spendResources(t, targetDef.cost, 'building');
      if (!paid) return null;
    }

    return this.createBuilding({
      type: buildingType,
      team: t,
      xFx,
      zFx,
      facingDir,
      workerCompanyIds,
      queueBuild,
      instantComplete,
      bypassValidation: true,
      slotMeta: {
        hostBuildingId: host.id,
        slotId: slotDef.id,
        slotIndex: idx
      },
      skinId: resolvedSkinId,
      gameState
    });
  }

  /**
   * Replaces a finished base building with a partial building of kind 'building' (e.g. a watchtower turned into
   * a variant). The partial id must be listed in the base's `partialBases`; the partial's building def may demand
   * a minimum base level (`partialBaseLevels` on the base). Like slot replacement, the old building is removed with ZERO refund,
   * after every check and the payment succeeded. Everything that depended on the old building is handed over to
   * the new one (the span it anchors, the slot it occupies, the add-ons built on its slots), so nothing is
   * special-cased per structure type.
   */
  replaceBuilding({
    team = 1,
    hostBuildingId,
    partialId,
    workerCompanyIds = [],
    queueBuild = false,
    instantComplete = false,
    bypassRequirements = false,
    gameState = null
  }) {
    const t = team | 0;
    const host = this.buildings.get(hostBuildingId | 0);
    if (!this._isBuildingActive(host) || !host.isCompleted || host.team !== t) return null;
    const hostDef = this.buildingDefs?.[host.type];
    const structDef = this.linearStructureDefs?.[partialId];
    const targetDef = this.buildingDefs?.[partialId];
    if (!hostDef || !structDef || structDef.kind !== 'building' || !targetDef) return null;
    if (!canBeBaseOf(hostDef, partialId)) return null;
    if ((host.level || 1) < getPartialBaseMinLevel(hostDef, partialId)) return null;

    if (!bypassRequirements && unmetRequirements(targetDef, this.buildings.values(), t, this.buildingDefs).length > 0) return null;
    if (!instantComplete && !this.economySystem.canAfford(t, targetDef.cost, 'building')) return null;
    if (!instantComplete && !this.economySystem.spendResources(t, targetDef.cost, 'building')) return null;

    const oldId = host.id | 0;
    const pos = { xFx: host.xFx, zFx: host.zFx, facingDir: host.facingDir };
    const spanMeta = host.spanMeta ? { ...host.spanMeta } : null;
    const slotMeta = host.slotMeta ? { ...host.slotMeta } : null;
    const hadAddOns = [];
    for (let i = 0; i < this.sortedBuildingIds.length; i++) {
      const other = this.buildings.get(this.sortedBuildingIds[i]);
      if (other?.slotMeta && (other.slotMeta.hostBuildingId | 0) === oldId) hadAddOns.push(other);
    }
    this._destroyReplacedSlotOccupant(host, gameState);
    const nb = this.createBuilding({
      type: partialId,
      team: t,
      ...pos,
      workerCompanyIds,
      queueBuild,
      instantComplete,
      bypassValidation: true,
      spanMeta,
      slotMeta,
      gameState
    });
    if (!nb) return null;
    // Hand over dependants: span slots that pointed at the old building, and add-ons built on its slots.
    for (const span of this.linearSpans.values()) {
      for (let i = 0; i < span.slots.length; i++) {
        if ((span.slots[i].entityBuildingId | 0) === oldId) {
          span.slots[i].entityBuildingId = nb.id;
          span.slots[i].buildingId = partialId;
        }
      }
    }
    for (let i = 0; i < hadAddOns.length; i++) {
      const slotId = hadAddOns[i].slotMeta?.slotId;
      if (hadAddOns[i].isDestroyed || !getSlotDef(this.buildingDefs?.[partialId], slotId)) continue;
      hadAddOns[i].slotMeta.hostBuildingId = nb.id;
    }
    if (spanMeta) this._onStructureTopologyChanged(gameState);
    return nb;
  }

  _clearBuildingReferences(b, gameState) {
    if (!b) return;
    if (Array.isArray(b.garrisonCompanyIds) && b.garrisonCompanyIds.length > 0) {
      for (let g = 0; g < b.garrisonCompanyIds.length; g++) {
        const gComp = gameState?.companies?.get(b.garrisonCompanyIds[g]);
        if (!gComp) continue;
        gComp.garrisonedBuildingId = -1;
        for (let m = 0; m < gComp.memberIds.length; m++) {
          const ent = gameState.entities.get(gComp.memberIds[m]);
          if (ent && ent.hp > 0) {
            ent.isGarrisoned = false;
            ent.x = b.xFx;
            ent.z = b.zFx;
            ent.y = this.navGrid.sampleHeightAtWorldFx(ent.x, ent.z);
          }
        }
        gComp.updateSlotTargets(this.navGrid, gameState.entities);
      }
      b.garrisonCompanyIds.length = 0;
    }

    for (const [cid, q] of this.workerBuildQueues.entries()) {
      const qIdx = q.indexOf(b.id);
      if (qIdx !== -1) {
        q.splice(qIdx, 1);
        const comp = gameState?.companies?.get(cid);
        if (comp) {
          comp.isWorking = false;
          if (comp.activeBuildTargetId === b.id) {
            comp.activeBuildTargetId = 0;
            comp.stopInPlace(this.navGrid, gameState.entities);
          }
        }
      }
    }

    if (gameState?.companies) {
      for (const comp of gameState.companies.values()) {
        if (
          comp &&
          !comp.isBroken &&
          (comp.targetEnemyBuildingId === b.id || comp.engagedTargetBuildingId === b.id)
        ) {
          const wasExplicitTarget = comp.targetEnemyBuildingId === b.id;
          comp.targetEnemyBuildingId = -1;
          comp.engagedTargetBuildingId = -1;
          if (wasExplicitTarget && (!comp.commandQueue || comp.commandQueue.length === 0)) {
            comp.stopInPlace(this.navGrid, gameState.entities);
          }
        }
      }
    }
  }

  _detachSlotOccupantsOfHost(hostId) {
    const hid = hostId | 0;
    for (let i = 0; i < this.sortedBuildingIds.length; i++) {
      const other = this.buildings.get(this.sortedBuildingIds[i]);
      if (other?.slotMeta && (other.slotMeta.hostBuildingId | 0) === hid) {
        other.slotMeta = null;
      }
    }
  }

  _destroyReplacedSlotOccupant(oldBld, gameState) {
    if (!oldBld || oldBld.isDestroyed) return;
    // Replacement in a slot NEVER refunds resources.
    oldBld.productionQueue.length = 0;
    oldBld.hp = 0;
    oldBld.isDestroyed = true;
    oldBld.slotMeta = null;
    this._clearBuildingReferences(oldBld, gameState);
    this._detachSlotOccupantsOfHost(oldBld.id);
    this.buildings.delete(oldBld.id);
    this.sortedBuildingIds = this.sortedBuildingIds.filter((id) => id !== oldBld.id);
  }

  assignWorkerCompaniesToBuilding(
    workerCompanyIds,
    buildingId,
    appendQueue = false,
    gameState = null,
    isRunning = false
  ) {
    const b = this.buildings.get(buildingId | 0);
    if (!b || b.isDestroyed || b.hp <= 0) return;
    if (b.isCompleted && b.hp >= b.maxHp) return;

    const bReqs = this.buildingDefs?.[b.type]?.buildRequirements;
    const eligibleWorkerIds = (workerCompanyIds || []).filter((id) => {
      const comp = gameState?.companies?.get(id | 0);
      return comp && companyCanBuild(comp, bReqs);
    });
    if (eligibleWorkerIds.length === 0) return;

    let chosenCids = eligibleWorkerIds;

    if (!b.isCompleted) {
      const lockedByCid = this._getLockedBuilderCompanyForBuilding(b.id, gameState?.companies);
      if (lockedByCid !== null && !eligibleWorkerIds.includes(lockedByCid)) {
        return;
      }
      chosenCids = this._pickLeastBusyWorkerCompany(eligibleWorkerIds);
    }

    for (let i = 0; i < chosenCids.length; i++) {
      const cid = chosenCids[i] | 0;
      const comp = gameState?.companies?.get(cid);
      const interruptedPatrol = comp?.clearPatrolIfActive?.() || false;
      const effectiveAppend = Boolean(appendQueue) && !interruptedPatrol;

      if (!effectiveAppend) {
        this.economySystem.cancelGatheringForCompanies(
          [cid],
          gameState?.entities,
          gameState?.companies
        );
      }

      if (!this.workerBuildQueues.has(cid)) {
        this.workerBuildQueues.set(cid, []);
      }
      const q = this.workerBuildQueues.get(cid);

      if (!effectiveAppend) {
        q.length = 0;
        if (comp) {
          const shouldRun = Boolean(isRunning || comp.wantsToRun);
          comp.commandQueue.length = 0;
          comp.isWorking = false;
          comp.activeDropoffBuildingId = 0;
          comp.activeBuildTargetId = b.id;
          const { appXFx, appZFx } = this._computeBuilderApproachPointFx(b, comp.anchorXFx, comp.anchorZFx);
          this.movementSystem.issueArmyDragOrder(
            [comp],
            gameState.entities,
            { xFx: appXFx, zFx: appZFx },
            { xFx: appXFx, zFx: appZFx },
            CompanyOrderType.MOVE,
            gameState.tick,
            { queue: false, isRunning: shouldRun, gameState }
          );
        }
      } else if (comp && isRunning) {
        comp.wantsToRun = true;
        if (
          comp.isActivelyMoving() &&
          !comp.isWorking &&
          (comp.staminaPermille | 0) >= RUN_STAMINA_THRESHOLD_PERMILLE
        ) {
          comp.isRunning = true;
        }
      }

      if (!q.includes(b.id)) {
        q.push(b.id);
      }
    }
  }

  handleBuildingDestroyedInCombat(b, gameState) {
    if (!b || b.isDestroyed) return;

    b.hp = 0;
    b.isDestroyed = true;
    b.slotMeta = null;
    this._detachSlotOccupantsOfHost(b.id);
    this.buildings.delete(b.id);
    this.sortedBuildingIds = this.sortedBuildingIds.filter((id) => id !== b.id);
    this._clearBuildingReferences(b, gameState);
    this._recordPieceDestroyedForSpans(b, gameState);
    this._onStructureTopologyChanged(gameState);

    gameState.recordWorldEvent(b.xFx, b.yFx, b.zFx, `${b.name} Destroyed!`);
  }

  demolishBuilding(buildingId, team = 1, gameState = null) {
    const b = this.buildings.get(buildingId | 0);
    if (!b || b.team !== (team | 0) || b.isDestroyed) return false;

    const def = this.buildingDefs[b.type];
    if (def && def.cost) {
      const refund = {
        coins: mulDiv(def.cost.coins | 0, 450, 1000),
        wood: mulDiv(def.cost.wood | 0, 450, 1000),
        stone: mulDiv(def.cost.stone | 0, 450, 1000),
        iron: mulDiv(def.cost.iron | 0, 450, 1000)
      };
      this.economySystem.refundResources(team, refund, 'building');
    }

    if (b.productionQueue && b.productionQueue.length > 0) {
      for (const item of b.productionQueue) {
        if (item.cost) {
          const category = item.kind === 'unit' ? 'unit' : 'research';
          this.economySystem.refundResources(team, item.cost, category, item.optionId);
        }
      }
    }

    b.hp = 0;
    b.isDestroyed = true;
    b.slotMeta = null;
    this._detachSlotOccupantsOfHost(b.id);
    this.buildings.delete(b.id);
    this.sortedBuildingIds = this.sortedBuildingIds.filter((id) => id !== b.id);
    this._clearBuildingReferences(b, gameState);
    this._recordPieceDestroyedForSpans(b, gameState);
    this._onStructureTopologyChanged(gameState);

    return true;
  }

  orderCompaniesToGarrison(companyIds, buildingId, team, gameState, queue = false, isRunning = false) {
    return this.garrisonSystem.orderCompaniesToGarrison(
      companyIds,
      buildingId,
      team,
      gameState,
      queue,
      isRunning
    );
  }

  ungarrisonBuilding(buildingId, team, gameState, targetCompanyId = null) {
    return this.garrisonSystem.ungarrisonBuilding(buildingId, team, gameState, targetCompanyId);
  }

  setTowerManualTarget(buildingId, targetEntityId, team = 1) {
    return this.combatSystem.setTowerManualTarget(buildingId, targetEntityId, team);
  }

  setBuildingRallyPoint(buildingId, rallyXFx, rallyZFx, team = 1, gameState = null) {
    return this.productionSystem.setBuildingRallyPoint(
      buildingId,
      rallyXFx,
      rallyZFx,
      team,
      gameState
    );
  }

  getInstantUpgradeCostCoins(building) {
    return this.productionSystem.getInstantUpgradeCostCoins(building);
  }

  addBuildingXp(building, xpAmount) {
    return this.productionSystem.addBuildingXp(building, xpAmount);
  }

  instantUpgradeBuilding(buildingId, team = 1) {
    return this.productionSystem.instantUpgradeBuilding(buildingId, team);
  }

  queueProductionOption(buildingId, optionId, team = 1) {
    return this.productionSystem.queueProductionOption(buildingId, optionId, team);
  }

  cancelProductionOption(buildingId, optionId, team = 1) {
    return this.productionSystem.cancelProductionOption(buildingId, optionId, team);
  }

  /**
   * How far from the building's centre builders have to stand, in metres: the footprint radius, or - when the building's
   * hitboxes reach further out - the far edge of its hitboxes. Builders walk up to the hitbox and build the hitbox, so
   * an inexact (too big) hitbox can never leave them circling a spot they cannot reach.
   */
  _builderReachRadiusMeters(building) {
    const base = Number(building?.footprintRadiusMeters) || 3;
    if (!building || !Array.isArray(building.colliders) || building.colliders.length === 0) return base;
    const key = building.colliders;
    const cached = this._reachCache.get(key);
    if (cached !== undefined) return Math.max(base, cached);
    let maxFx = 0;
    const fps = buildingFootprintsOf(building.colliders, 0, 0, 0, 0);
    for (let i = 0; i < fps.length; i++) {
      const fp = fps[i];
      const far = (fxHypot(fp.cxFx | 0, fp.czFx | 0) + (fp.bound | 0)) | 0;
      if (far > maxFx) maxFx = far;
    }
    const meters = maxFx / FX_ONE;
    this._reachCache.set(key, meters);
    return Math.max(base, meters);
  }

  _computeBuilderApproachPointFx(building, refXFx, refZFx) {
    if (!building) {
      return { appXFx: refXFx | 0, appZFx: refZFx | 0 };
    }
    const rx = refXFx | 0;
    const rz = refZFx | 0;
    const snapWalkable = (candXFx, candZFx, maxR = 10) => {
      if (this.navGrid.isWalkableWorldFx(candXFx, candZFx)) {
        return { appXFx: candXFx | 0, appZFx: candZFx | 0 };
      }
      const tx = this.navGrid.worldFxToTileX(candXFx);
      const tz = this.navGrid.worldFxToTileZ(candZFx);
      const found = this.navGrid.findNearestWalkableTile(tx, tz, maxR);
      return {
        appXFx: ((found.tx * this.navGrid.tileSizeFx + this.navGrid.halfTileFx) | 0),
        appZFx: ((found.tz * this.navGrid.tileSizeFx + this.navGrid.halfTileFx) | 0)
      };
    };

    if (building.walkableDeck) {
      const dir = (building.facingDir ?? (building.team === 1 ? 256 : 768)) & ANGLE_MASK;
      const c = fxCos(dir);
      const s = fxSin(dir);
      const halfSpanMeters = Math.max(
        Number(building.footprintRadiusMeters) || 3,
        typeof building.stretchLengthMeters === 'number' && building.stretchLengthMeters > 0
          ? building.stretchLengthMeters * 0.5
          : 0
      );
      const endOffsetFx = (Math.round(halfSpanMeters * FX_ONE) + 2048) | 0;
      const cand1 = snapWalkable(
        (building.xFx + mulDiv(endOffsetFx, c, FX_ONE)) | 0,
        (building.zFx + mulDiv(endOffsetFx, s, FX_ONE)) | 0,
        10
      );
      const cand2 = snapWalkable(
        (building.xFx - mulDiv(endOffsetFx, c, FX_ONE)) | 0,
        (building.zFx - mulDiv(endOffsetFx, s, FX_ONE)) | 0,
        10
      );
      const d1 = fxHypot((cand1.appXFx - rx) | 0, (cand1.appZFx - rz) | 0);
      const d2 = fxHypot((cand2.appXFx - rx) | 0, (cand2.appZFx - rz) | 0);
      return d1 <= d2 ? cand1 : cand2;
    }

    const appDir = fxAtan2((rz - building.zFx) | 0, (rx - building.xFx) | 0);
    const appDistFx = (Math.round(this._builderReachRadiusMeters(building) * FX_ONE) + 1200) | 0;
    const rawX = (building.xFx + mulDiv(appDistFx, fxCos(appDir), FX_ONE)) | 0;
    const rawZ = (building.zFx + mulDiv(appDistFx, fxSin(appDir), FX_ONE)) | 0;
    return snapWalkable(rawX, rawZ, 8);
  }

  _assignCircularPerimeterSlotsToBuilders(building, assignedComps, entitiesMap) {
    const allWorkerIds = [];
    for (let c = 0; c < assignedComps.length; c++) {
      const comp = assignedComps[c];
      comp.isWorking = true;
      for (let m = 0; m < comp.memberIds.length; m++) {
        const id = comp.memberIds[m];
        const ent = entitiesMap.get(id);
        if (ent && ent.hp > 0) allWorkerIds.push(ent);
      }
    }
    if (allWorkerIds.length === 0) return;

    const firstEnt = allWorkerIds[0];
    if (building.walkableDeck) {
      const { appXFx, appZFx } = this._computeBuilderApproachPointFx(
        building,
        firstEnt ? firstEnt.x : building.xFx,
        firstEnt ? firstEnt.z : building.zFx
      );
      const baseAngle = fxAtan2((appZFx - building.zFx) | 0, (appXFx - building.xFx) | 0);
      const perpAngle = (baseAngle + 256) & ANGLE_MASK;
      const pCos = fxCos(perpAngle);
      const pSin = fxSin(perpAngle);

      for (let i = 0; i < allWorkerIds.length; i++) {
        const ent = allWorkerIds[i];
        const lateralIdx = i === 0 ? 0 : ((i & 1) === 1 ? 1 : -1) * ((i + 1) >> 1);
        const lateralFx = (lateralIdx * 1200) | 0;
        let slotXFx = (appXFx + mulDiv(lateralFx, pCos, FX_ONE)) | 0;
        let slotZFx = (appZFx + mulDiv(lateralFx, pSin, FX_ONE)) | 0;
        if (!this.navGrid.isWalkableWorldFx(slotXFx, slotZFx)) {
          slotXFx = appXFx;
          slotZFx = appZFx;
        }
        const faceCenterDir = fxAtan2((building.zFx - slotZFx) | 0, (building.xFx - slotXFx) | 0);
        ent.role = 0;
        ent.slotTargetXFx = slotXFx;
        ent.slotTargetZFx = slotZFx;
        ent.targetX = slotXFx;
        ent.targetZ = slotZFx;
        ent.desiredFacingDir = faceCenterDir;

        const distToSlot = fxHypot((ent.x - slotXFx) | 0, (ent.z - slotZFx) | 0);
        if (distToSlot <= 1600) {
          ent.x = slotXFx;
          ent.z = slotZFx;
          ent.y = this.navGrid.sampleHeightAtWorldFx(ent.x, ent.z);
          ent.dir = faceCenterDir;
          ent.isMoving = false;
          ent.pathWaypoints = null;
        } else {
          ent.isMoving = true;
        }
      }
      return;
    }

    const ringRadiusFx = (Math.round(this._builderReachRadiusMeters(building) * FX_ONE) + 870) | 0;
    const total = allWorkerIds.length;
    const baseApproachAngle = fxAtan2(
      ((firstEnt ? firstEnt.z : building.zFx + FX_ONE) - building.zFx) | 0,
      ((firstEnt ? firstEnt.x : building.xFx) - building.xFx) | 0
    );

    for (let i = 0; i < total; i++) {
      const ent = allWorkerIds[i];
      const offsetSteps = i === 0 ? 0 : ((i & 1) === 1 ? 1 : -1) * (((i + 1) >> 1) * 76);
      const angleIdx = (baseApproachAngle + offsetSteps) & ANGLE_MASK;
      const slotXFx = (building.xFx + mulDiv(ringRadiusFx, fxCos(angleIdx), FX_ONE)) | 0;
      const slotZFx = (building.zFx + mulDiv(ringRadiusFx, fxSin(angleIdx), FX_ONE)) | 0;
      const faceCenterDir = fxAtan2((building.zFx - slotZFx) | 0, (building.xFx - slotXFx) | 0);

      ent.role = 0;
      ent.slotTargetXFx = slotXFx;
      ent.slotTargetZFx = slotZFx;
      ent.targetX = slotXFx;
      ent.targetZ = slotZFx;
      ent.desiredFacingDir = faceCenterDir;

      const distToPerimeterSlot = fxHypot((ent.x - slotXFx) | 0, (ent.z - slotZFx) | 0);
      if (distToPerimeterSlot <= 850) {
        ent.x = slotXFx;
        ent.z = slotZFx;
        ent.y = this.navGrid.sampleHeightAtWorldFx(ent.x, ent.z);
        ent.dir = faceCenterDir;
        ent.isMoving = false;
        ent.pathWaypoints = null;
      } else {
        ent.isMoving = true;
      }
    }
  }

  _isCompanyStillExecutingPriorTask(comp, targetBldId, gameState) {
    if (comp.activeBuildTargetId === targetBldId) return false;
    if (comp.activeDropoffBuildingId > 0) return true;

    const gatherTask = this.economySystem?.companyGatherTasks?.get(comp.id);
    if (gatherTask) {
      if (!gatherTask.queuedAfterBuild) {
        return true;
      }
      return false;
    }

    if (comp.isActivelyMoving()) return true;
    return false;
  }

  _completeBuildingForAssignedBuilders(buildingId, assignedComps, gameState) {
    const entitiesMap = gameState.entities;
    for (let c = 0; c < assignedComps.length; c++) {
      const comp = assignedComps[c];
      comp.isWorking = false;
      comp.activeBuildTargetId = 0;

      const bq = this.workerBuildQueues.get(comp.id);
      if (bq) {
        const idx = bq.indexOf(buildingId);
        if (idx !== -1) bq.splice(idx, 1);
        if (bq.length === 0) {
          this.workerBuildQueues.delete(comp.id);
        }
      }

      const remainingBuilds = this.workerBuildQueues.get(comp.id);
      if ((!remainingBuilds || remainingBuilds.length === 0) && comp.commandQueue.length > 0) {
        comp.advanceCommandQueue(gameState.astar, this.navGrid, entitiesMap);
      }
    }
  }

  update(gameState, { AnimState, UnitTypeIndex }) {
    const entitiesMap = gameState.entities;
    const companiesMap = gameState.companies;

    this.garrisonSystem.processPendingGarrisonOrders(gameState);

    for (let i = 0; i < gameState.sortedEntityIds.length; i++) {
      const ent = entitiesMap.get(gameState.sortedEntityIds[i]);
      if (ent) {
        ent.isBuffed = false;
        ent.isHealing = false;
      }
    }
    for (const comp of companiesMap.values()) {
      if (comp) {
        comp.hasBannerBuff = false;
        comp.isHealing = false;
      }
    }

    const arrivedBuildersMap = new Map();
    const assignedCountPerBuilding = new Map();

    for (const [cid, buildQueue] of Array.from(this.workerBuildQueues.entries())) {
      const comp = companiesMap.get(cid);
      if (!comp || comp.memberIds.length === 0) {
        this.workerBuildQueues.delete(cid);
        continue;
      }

      while (buildQueue.length > 0) {
        const headBld = this.buildings.get(buildQueue[0]);
        const needsWork =
          headBld &&
          !headBld.isDestroyed &&
          headBld.hp > 0 &&
          (!headBld.isCompleted || headBld.hp < headBld.maxHp) &&
          companyCanBuild(comp, this.buildingDefs?.[headBld.type]?.buildRequirements);

        if (!needsWork) {
          buildQueue.shift();
          comp.isWorking = false;
          comp.activeBuildTargetId = 0;
          continue;
        }

        if (!headBld.isCompleted) {
          const lockedByOther = this._getLockedBuilderCompanyForBuilding(headBld.id, companiesMap);
          if (lockedByOther !== null && lockedByOther !== cid) {
            buildQueue.shift();
            if (comp.activeBuildTargetId === headBld.id) {
              comp.activeBuildTargetId = 0;
            }
            comp.isWorking = false;
            continue;
          }
        }
        break;
      }

      if (buildQueue.length === 0) {
        comp.isWorking = false;
        comp.activeBuildTargetId = 0;
        this.workerBuildQueues.delete(cid);
        if (comp.commandQueue.length > 0 && !comp.isActivelyMoving()) {
          comp.advanceCommandQueue(gameState.astar, this.navGrid, entitiesMap);
        }
        continue;
      }

      const targetBld = this.buildings.get(buildQueue[0]);

      if (this._isCompanyStillExecutingPriorTask(comp, targetBld.id, gameState)) {
        continue;
      }

      const alreadyAssignedCount = assignedCountPerBuilding.get(targetBld.id) || 0;
      if (!targetBld.isCompleted && alreadyAssignedCount >= 1) {
        buildQueue.shift();
        comp.isWorking = false;
        comp.activeBuildTargetId = 0;
        continue;
      }
      assignedCountPerBuilding.set(targetBld.id, alreadyAssignedCount + 1);

      const halfSpanMeters = Math.max(
        this._builderReachRadiusMeters(targetBld),
        typeof targetBld.stretchLengthMeters === 'number' && targetBld.stretchLengthMeters > 0
          ? targetBld.stretchLengthMeters * 0.5
          : 0
      );
      const interactRadiusFx = Math.round((halfSpanMeters + 4.8) * FX_ONE) | 0;
      let distToSiteFx = fxHypot(
        (comp.anchorXFx - targetBld.xFx) | 0,
        (comp.anchorZFx - targetBld.zFx) | 0
      );
      for (let m = 0; m < comp.memberIds.length; m++) {
        const wEnt = entitiesMap.get(comp.memberIds[m]);
        if (wEnt && wEnt.hp > 0) {
          const dMem = fxHypot((wEnt.x - targetBld.xFx) | 0, (wEnt.z - targetBld.zFx) | 0);
          if (dMem < distToSiteFx) distToSiteFx = dMem;
        }
      }

      if (comp.activeBuildTargetId !== targetBld.id) {
        comp.activeBuildTargetId = targetBld.id;
        comp.isWorking = false;
        const { appXFx, appZFx } = this._computeBuilderApproachPointFx(targetBld, comp.anchorXFx, comp.anchorZFx);
        const savedAfterBuildQueue = comp.commandQueue.slice();
        this.movementSystem.issueArmyDragOrder(
          [comp],
          entitiesMap,
          { xFx: appXFx, zFx: appZFx },
          { xFx: appXFx, zFx: appZFx },
          CompanyOrderType.MOVE,
          gameState.tick,
          { queue: false, isRunning: Boolean(comp.wantsToRun), gameState }
        );
        comp.commandQueue.push(...savedAfterBuildQueue);
      } else if (distToSiteFx <= interactRadiusFx) {
        // Only set `comp.isWorking = true` and fan workers around the perimeter once they ARRIVE at the site!
        comp.orderType = CompanyOrderType.IDLE;
        comp.pathWaypoints = null;
        comp.pathIndex = 0;
        comp.wantsToRun = false;
        comp.isRunning = false;
        comp.isWorking = true;
        if (!arrivedBuildersMap.has(targetBld.id)) {
          arrivedBuildersMap.set(targetBld.id, []);
        }
        arrivedBuildersMap.get(targetBld.id).push(comp);
      } else {
        // Still marching to the building site: keep `comp.isWorking = false` so they can RUN!
        comp.isWorking = false;
        if (!comp.isActivelyMoving()) {
          const { appXFx, appZFx } = this._computeBuilderApproachPointFx(targetBld, comp.anchorXFx, comp.anchorZFx);
          const savedAfterBuildQueue = comp.commandQueue.slice();
          this.movementSystem.issueArmyDragOrder(
            [comp],
            entitiesMap,
            { xFx: appXFx, zFx: appZFx },
            { xFx: appXFx, zFx: appZFx },
            CompanyOrderType.MOVE,
            gameState.tick,
            { queue: false, isRunning: Boolean(comp.wantsToRun), gameState }
          );
          comp.commandQueue.push(...savedAfterBuildQueue);
        }
      }
    }

    const activeIdsSnapshot = this.sortedBuildingIds.slice();
    for (let i = 0; i < activeIdsSnapshot.length; i++) {
      const b = this.buildings.get(activeIdsSnapshot[i]);
      if (!b || b.isDestroyed) continue;
      if (b.hp <= 0) {
        this.handleBuildingDestroyedInCombat(b, gameState);
        continue;
      }
      if (!this._isBuildingActive(b)) continue;

      const arrivedComps = arrivedBuildersMap.get(b.id) || [];

      if (!b.isCompleted) {
        const singleSquadComps = arrivedComps.slice(0, 1);
        let arrivedWorkerUnits = 0;
        let totalStaminaPermille = 0;
        let buildRateSumPercent = 0;
        const builderStats = simUnitStats()?.units || null;

        if (singleSquadComps.length > 0) {
          this._assignCircularPerimeterSlotsToBuilders(b, singleSquadComps, entitiesMap);

          const comp = singleSquadComps[0];
          for (let m = 0; m < comp.memberIds.length; m++) {
            const ent = entitiesMap.get(comp.memberIds[m]);
            if (ent && ent.hp > 0 && !ent.isMoving) {
              arrivedWorkerUnits = (arrivedWorkerUnits + 1) | 0;
              buildRateSumPercent = (buildRateSumPercent + (Number(builderStats?.[comp.unitType]?.workStats?.buildRatePercent) | 0 || 100)) | 0;
              totalStaminaPermille = (totalStaminaPermille + (comp.staminaPermille ?? 1000)) | 0;
              ent.dir = fxAtan2((b.zFx - ent.z) | 0, (b.xFx - ent.x) | 0);
              ent.desiredFacingDir = ent.dir;
              ent.animState = AnimState.BUILD ?? AnimState.ATTACK;
            }
          }
        }

        b.activeBuildersCount = arrivedWorkerUnits;
        let workStepPermille = 0;

        if (arrivedWorkerUnits > 0) {
          const avgStamina = (totalStaminaPermille / arrivedWorkerUnits) | 0;
          const staminaEfficiencyPermille = (350 + mulDiv(650, avgStamina, 1000)) | 0;
          const presenceFactorPermille = fxClamp(
            mulDiv(arrivedWorkerUnits, 1000, 3),
            333,
            1000
          );
          let builderContribution = Math.max(
            200,
            mulDiv(presenceFactorPermille, staminaEfficiencyPermille, PERMILLE_ONE)
          );
          if (avgStamina < WORKER_FATIGUE_THRESHOLD_PERMILLE) {
            builderContribution = mulDiv(builderContribution, 600, 1000);
          }
          // Per-unit build rate (percent, default 100) configured in the Units lab.
          if (buildRateSumPercent > 0) builderContribution = mulDiv(builderContribution, (buildRateSumPercent / arrivedWorkerUnits) | 0, 100);
          workStepPermille = (workStepPermille + builderContribution) | 0;
        }

        // Slot add-ons build themselves at a slow base rate; workers only speed it up.
        if (b.slotMeta) workStepPermille = (workStepPermille + SLOT_AUTO_BUILD_PERMILLE_PER_TICK) | 0;

        if (workStepPermille > 0) {
          b.workDonePermille = Math.min(
            b.totalWorkPermille,
            (b.workDonePermille + workStepPermille) | 0
          );

          const progressRatioPermille = mulDiv(
            b.workDonePermille,
            PERMILLE_ONE,
            b.totalWorkPermille
          );
          b.hp = Math.max(50, mulDiv(b.maxHp, progressRatioPermille, PERMILLE_ONE));

          if (b.workDonePermille >= b.totalWorkPermille) {
            b.isCompleted = true;
            b.hp = b.maxHp;
            b.activeBuildersCount = 0;
            this._completeBuildingForAssignedBuilders(b.id, singleSquadComps, gameState);
            this._onStructureTopologyChanged(gameState);
            gameState.recordWorldEvent(b.xFx, b.yFx, b.zFx, `${b.name} Completed`);
          }
        }
        continue;
      }

      if (b.hp < b.maxHp && arrivedComps.length > 0) {
        this._assignCircularPerimeterSlotsToBuilders(b, arrivedComps, entitiesMap);

        let repairingWorkers = 0;
        let totalStaminaPermille = 0;
        for (let c = 0; c < arrivedComps.length; c++) {
          const comp = arrivedComps[c];
          for (let m = 0; m < comp.memberIds.length; m++) {
            const ent = entitiesMap.get(comp.memberIds[m]);
            if (ent && ent.hp > 0 && !ent.isMoving) {
              repairingWorkers++;
              totalStaminaPermille += comp.staminaPermille ?? 1000;
              ent.dir = fxAtan2((b.zFx - ent.z) | 0, (b.xFx - ent.x) | 0);
              ent.desiredFacingDir = ent.dir;
              ent.animState = AnimState.BUILD ?? AnimState.ATTACK;
            }
          }
        }

        b.activeBuildersCount = repairingWorkers;
        if (repairingWorkers > 0) {
          const avgStamina = (totalStaminaPermille / repairingWorkers) | 0;
          const staminaEff = (350 + mulDiv(650, avgStamina, 1000)) | 0;
          let healStep = Math.max(1, mulDiv(repairingWorkers * 2, staminaEff, 1000));
          if (avgStamina < WORKER_FATIGUE_THRESHOLD_PERMILLE) {
            healStep = Math.max(1, mulDiv(healStep, 600, 1000));
          }
          b.hp = Math.min(b.maxHp, (b.hp + healStep) | 0);
          if (b.hp >= b.maxHp) {
            b.activeBuildersCount = 0;
            this._completeBuildingForAssignedBuilders(b.id, arrivedComps, gameState);
          }
        }
      } else {
        b.activeBuildersCount = 0;
      }

      this.productionSystem.stepBuildingDoorSpawns(gameState, b, AnimState);
      this.garrisonSystem.stepBuildingGarrisonExits(gameState, b, AnimState);
      this.productionSystem.stepBuildingProduction(gameState, b, UnitTypeIndex);
      this.combatSystem.stepBuildingTurretAndAuras(gameState, b, AnimState, UnitTypeIndex);
    }

    this.productionSystem.flushPendingLevelUpEvents(gameState);
  }
}