/**
 * Kings Lands — Multi-Layer Structure Navigation Graph (src/sim/nav/structureNavGraph.js)
 *
 * Manages walkable elevated structure layers (`wallTop`), ground <-> layer `accessPoints`,
 * and deterministic shortest-path routing across layers.
 *
 * Performance & Determinism:
 *  - Version-gated against `constructionSystem.structureNavVersion` (rebuilds only when
 *    structures are completed, modified, or destroyed; ZERO full-piece scans per query).
 *  - Indexes `wallTop` pieces in a fixed 16m bucket grid for O(1) containment lookups.
 *  - Uses pure fixed-point math and ascending ID ordering.
 */

import {
  FX_ONE,
  ANGLE_MASK,
  mulDiv,
  fxAbs,
  fxCos,
  fxSin,
  fxHypot
} from '../../core/fx.js';
import { GROUND_PLAN_EXTRA_FX } from './obstacleField.js';
import { canBeBaseOf, normalizeAccessPoints } from '../../data/linearStructureRules.js';

const CELL_SHIFT_FX = 14; // 16m cells (16 * 1024 = 16384 = 2^14)
const SEAM_PAD_LEN_FX = 460;
const SEAM_PAD_WIDTH_FX = 340;
const DEFAULT_WALL_TOP_HEIGHT_FX = Math.round(4.2 * FX_ONE) | 0;

function cellKey(cx, cz) {
  return `${cx | 0}:${cz | 0}`;
}

export class StructureNavGraph {
  constructor() {
    this._builtVersion = -1;
    this._dirty = true;
    this._rebuildCount = 0;

    /** @type {Map<number, object>} nodeId (buildingId) -> WallTopNode */
    this.wallTopNodes = new Map();
    /** @type {number[]} sorted nodeIds */
    this.sortedNodeIds = [];
    /** @type {Map<number, number[]>} nodeId -> sorted neighbor nodeIds */
    this.adjacency = new Map();
    /** @type {Map<string, object[]>} 16m bucket key -> WallTopNode[] */
    this._nodeBuckets = new Map();
    /** @type {Array<object>} resolved access points connecting ground <-> wallTop */
    this.accessPoints = [];
    /** @type {Map<number, object[]>} nodeId -> attached accessPoints */
    this._accessByNode = new Map();
    /** @type {Set<number>} buildingIds whose ground access point tiles should remain passable on ground A* */
    this.accessGroundHints = [];
  }

  markDirty() {
    this._dirty = true;
  }

  get rebuildCount() {
    return this._rebuildCount | 0;
  }

  ensureUpToDate(constructionSystem) {
    const curVer = constructionSystem ? (constructionSystem.structureNavVersion | 0) : 0;
    if (!this._dirty && this._builtVersion === curVer) {
      return false;
    }
    this._rebuild(constructionSystem);
    this._builtVersion = curVer;
    this._dirty = false;
    this._rebuildCount = (this._rebuildCount + 1) | 0;
    return true;
  }

  _addEdge(aId, bId) {
    const a = aId | 0;
    const b = bId | 0;
    if (a === b || !this.wallTopNodes.has(a) || !this.wallTopNodes.has(b)) return;
    let listA = this.adjacency.get(a);
    if (!listA) {
      listA = [];
      this.adjacency.set(a, listA);
    }
    if (!listA.includes(b)) listA.push(b);

    let listB = this.adjacency.get(b);
    if (!listB) {
      listB = [];
      this.adjacency.set(b, listB);
    }
    if (!listB.includes(a)) listB.push(a);
  }

  _registerWallTopNode(b, bDef, span = null) {
    if (!b || b.isDestroyed || b.hp <= 0 || !b.isCompleted) return null;
    let node = this.wallTopNodes.get(b.id | 0);
    if (!node) {
      const dir = (b.facingDir ?? (b.team === 1 ? 256 : 768)) & ANGLE_MASK;
      const c = fxCos(dir);
      const s = fxSin(dir);
      const rMeters = Number(b.footprintRadiusMeters ?? bDef?.footprintRadiusMeters) || 2.5;
      const lenMeters = typeof b.stretchLengthMeters === 'number' && b.stretchLengthMeters > 0
        ? b.stretchLengthMeters
        : Number(bDef?.footprintLength) > 0
          ? Number(bDef.footprintLength)
          : rMeters * 2;
      const widMeters = Number(bDef?.footprintWidth) > 0
        ? Number(bDef.footprintWidth)
        : Math.max(2.6, rMeters * 2);
      const halfLenFx = Math.max(FX_ONE, Math.round((lenMeters * 0.5) * FX_ONE)) | 0;
      const halfWidthFx = Math.max(FX_ONE, Math.round((widMeters * 0.5) * FX_ONE)) | 0;
      const topHeightMeters = Number(b.topHeightMeters ?? bDef?.topHeightMeters);
      const topHeightFx = Number.isFinite(topHeightMeters) && topHeightMeters > 0
        ? Math.round(topHeightMeters * FX_ONE) | 0
        : DEFAULT_WALL_TOP_HEIGHT_FX;

      node = {
        id: b.id | 0,
        buildingId: b.id | 0,
        team: b.team | 0,
        type: b.type,
        xFx: b.xFx | 0,
        zFx: b.zFx | 0,
        facingDir: dir,
        c,
        s,
        radiusFx: Math.round(rMeters * FX_ONE) | 0,
        halfLenFx,
        halfWidthFx,
        boundFx: ((halfLenFx + halfWidthFx) + SEAM_PAD_LEN_FX) | 0,
        topHeightFx,
        spanIds: [],
        freeEntryAtEnds: false
      };
      this.wallTopNodes.set(node.id, node);
      this.adjacency.set(node.id, []);
    }

    if (span) {
      if (!node.spanIds.includes(span.id | 0)) {
        node.spanIds.push(span.id | 0);
      }
      if (span.walkable?.freeEntryAtEnds) {
        node.freeEntryAtEnds = true;
      }
    }
    return node;
  }

  _rebuild(constructionSystem) {
    this.wallTopNodes.clear();
    this.sortedNodeIds.length = 0;
    this.adjacency.clear();
    this._nodeBuckets.clear();
    this.accessPoints.length = 0;
    this._accessByNode.clear();
    this.accessGroundHints.length = 0;

    if (!constructionSystem) return;
    const buildings = constructionSystem.buildings;
    const buildingDefs = constructionSystem.buildingDefs || {};
    const linearSpans = constructionSystem.linearSpans;
    if (!buildings || !linearSpans) return;

    const spanIdsSorted = Array.from(linearSpans.keys()).sort((a, b) => a - b);
    const activeWallTopSpans = [];
    for (let s = 0; s < spanIdsSorted.length; s++) {
      const span = linearSpans.get(spanIdsSorted[s]);
      if (!span || span.collapsed) continue;
      if (span.walkable?.layer !== 'wallTop') continue;
      activeWallTopSpans.push(span);

      let prevNodeId = null;
      const slots = Array.isArray(span.slots) ? span.slots : [];
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        const bid = slot?.entityBuildingId | 0;
        if (!bid) {
          prevNodeId = null;
          continue;
        }
        const b = buildings.get(bid);
        const bDef = b ? buildingDefs[b.type] : null;
        if (!b || b.isDestroyed || b.hp <= 0 || !b.isCompleted || !(b.walkableTop || bDef?.walkableTop)) {
          prevNodeId = null;
          continue;
        }
        const node = this._registerWallTopNode(b, bDef, span);
        if (!node) {
          prevNodeId = null;
          continue;
        }
        if (prevNodeId !== null && prevNodeId !== node.id) {
          this._addEdge(prevNodeId, node.id);
        }
        prevNodeId = node.id;
      }
    }

    if (activeWallTopSpans.length === 0) return;

    // Collect accessPoints from active completed buildings that are a base of at least one wallTop span
    const allSortedBIds = (constructionSystem.sortedBuildingIds || []).slice().sort((a, b) => a - b);
    let nextApId = 1;

    for (let i = 0; i < allSortedBIds.length; i++) {
      const b = buildings.get(allSortedBIds[i]);
      if (!b || b.isDestroyed || b.hp <= 0 || !b.isCompleted) continue;
      const bDef = buildingDefs[b.type];
      const aps = normalizeAccessPoints(bDef?.accessPoints);
      if (aps.length === 0) continue;

      const matchingSpans = activeWallTopSpans.filter((sp) => {
        if ((sp.team | 0) !== (b.team | 0)) return false;
        // A building with accessPoints gives access to the partial buildings it is a base of.
        return canBeBaseOf(bDef, sp.typeId) || Boolean(sp.walkable?.freeEntryAtEnds);
      });
      if (matchingSpans.length === 0) continue;

      // Ensure an attached/adjacent access building with walkableTop participates in the wallTop graph
      let accessHostNode = this.wallTopNodes.get(b.id | 0) || null;
      if (!accessHostNode && (b.walkableTop || bDef?.walkableTop)) {
        const bRadFx = Math.round((Number(b.footprintRadiusMeters ?? bDef?.footprintRadiusMeters) || 3.5) * FX_ONE) | 0;
        const nearbyTouchNodes = [];
        for (const cand of this.wallTopNodes.values()) {
          if (cand.team !== (b.team | 0)) continue;
          const touchesSpan = cand.spanIds.some((sid) => matchingSpans.some((ms) => ms.id === sid));
          if (!touchesSpan) continue;
          const distFx = fxHypot((cand.xFx - b.xFx) | 0, (cand.zFx - b.zFx) | 0);
          const maxTouchFx = (cand.radiusFx + bRadFx + Math.round(2.5 * FX_ONE)) | 0;
          if (distFx <= maxTouchFx) {
            nearbyTouchNodes.push(cand.id);
          }
        }
        if (nearbyTouchNodes.length > 0) {
          accessHostNode = this._registerWallTopNode(b, bDef, matchingSpans[0]);
          if (accessHostNode) {
            for (let k = 0; k < nearbyTouchNodes.length; k++) {
              this._addEdge(accessHostNode.id, nearbyTouchNodes[k]);
            }
          }
        }
      }

      const dir = (b.facingDir ?? (b.team === 1 ? 256 : 768)) & ANGLE_MASK;
      const c = fxCos(dir);
      const s = fxSin(dir);
      const toWorld = (pt) => {
        const lxFx = Math.round((Number(pt[0]) || 0) * FX_ONE) | 0;
        const lzFx = Math.round((Number(pt[1]) || 0) * FX_ONE) | 0;
        return {
          xFx: (b.xFx + mulDiv(lxFx, s, FX_ONE) + mulDiv(lzFx, c, FX_ONE)) | 0,
          zFx: (b.zFx - mulDiv(lxFx, c, FX_ONE) + mulDiv(lzFx, s, FX_ONE)) | 0
        };
      };

      for (let a = 0; a < aps.length; a++) {
        const ap = aps[a];
        if (ap.layer !== 'wallTop') continue;
        const groundW = toWorld(ap.ground);
        const topW = toWorld(ap.top);

        let targetNode = accessHostNode;
        if (!targetNode) {
          let bestDist = 0x7fffffff;
          for (const cand of this.wallTopNodes.values()) {
            if (cand.team !== (b.team | 0)) continue;
            const d = fxHypot((cand.xFx - topW.xFx) | 0, (cand.zFx - topW.zFx) | 0);
            if (d < bestDist || (d === bestDist && targetNode && cand.id < targetNode.id)) {
              bestDist = d;
              targetNode = cand;
            }
          }
          if (!targetNode || bestDist > Math.round(9 * FX_ONE)) {
            continue;
          }
        }

        // Verify at least one span touching targetNode's connected component allows this access building
        const footprintFx = Math.round((Number(b.footprintRadiusMeters ?? bDef?.footprintRadiusMeters) || 4) * FX_ONE) | 0;
        const rec = {
          id: nextApId++,
          buildingId: b.id | 0,
          buildingXFx: b.xFx | 0,
          buildingZFx: b.zFx | 0,
          footprintFx,
          team: b.team | 0,
          layer: 'wallTop',
          groundXFx: groundW.xFx,
          groundZFx: groundW.zFx,
          topXFx: topW.xFx,
          topZFx: topW.zFx,
          targetNodeId: targetNode.id
        };
        this.accessPoints.push(rec);
        this.accessGroundHints.push({
          xFx: groundW.xFx,
          zFx: groundW.zFx,
          topXFx: topW.xFx,
          topZFx: topW.zFx,
          buildingXFx: b.xFx | 0,
          buildingZFx: b.zFx | 0,
          footprintFx
        });
        let list = this._accessByNode.get(targetNode.id);
        if (!list) {
          list = [];
          this._accessByNode.set(targetNode.id, list);
        }
        list.push(rec);
      }
    }

    // Handle freeEntryAtEnds spans (no tag restriction, ends accessible from ground)
    for (let s = 0; s < activeWallTopSpans.length; s++) {
      const span = activeWallTopSpans[s];
      if (!span.walkable?.freeEntryAtEnds) continue;
      const slots = span.slots || [];
      const endpoints = [slots[0], slots[slots.length - 1]].filter(Boolean);
      for (const endSlot of endpoints) {
        const node = endSlot?.entityBuildingId ? this.wallTopNodes.get(endSlot.entityBuildingId | 0) : null;
        if (!node) continue;
        const alreadyHasAp = this.accessPoints.some((ap) => ap.targetNodeId === node.id);
        if (alreadyHasAp) continue;
        const rec = {
          id: nextApId++,
          buildingId: node.buildingId,
          buildingXFx: node.xFx | 0,
          buildingZFx: node.zFx | 0,
          footprintFx: node.radiusFx | 0,
          team: node.team,
          layer: 'wallTop',
          groundXFx: node.xFx,
          groundZFx: node.zFx,
          topXFx: node.xFx,
          topZFx: node.zFx,
          targetNodeId: node.id,
          isFreeEnd: true
        };
        this.accessPoints.push(rec);
        this.accessGroundHints.push({
          xFx: rec.groundXFx,
          zFx: rec.groundZFx,
          topXFx: rec.topXFx,
          topZFx: rec.topZFx,
          buildingXFx: rec.buildingXFx,
          buildingZFx: rec.buildingZFx,
          footprintFx: rec.footprintFx
        });
        let list = this._accessByNode.get(node.id);
        if (!list) {
          list = [];
          this._accessByNode.set(node.id, list);
        }
        list.push(rec);
      }
    }

    this.sortedNodeIds = Array.from(this.wallTopNodes.keys()).sort((a, b) => a - b);
    for (const list of this.adjacency.values()) {
      list.sort((a, b) => a - b);
    }

    // Populate O(1) 16m spatial buckets
    for (let i = 0; i < this.sortedNodeIds.length; i++) {
      const n = this.wallTopNodes.get(this.sortedNodeIds[i]);
      const cx0 = ((n.xFx - n.boundFx) >> CELL_SHIFT_FX) | 0;
      const cx1 = ((n.xFx + n.boundFx) >> CELL_SHIFT_FX) | 0;
      const cz0 = ((n.zFx - n.boundFx) >> CELL_SHIFT_FX) | 0;
      const cz1 = ((n.zFx + n.boundFx) >> CELL_SHIFT_FX) | 0;
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cellKey(cx, cz);
          let arr = this._nodeBuckets.get(key);
          if (!arr) {
            arr = [];
            this._nodeBuckets.set(key, arr);
          }
          arr.push(n);
        }
      }
    }
  }

  _nodeContainsPointFx(n, xFx, zFx, padLenFx = SEAM_PAD_LEN_FX, padWidthFx = SEAM_PAD_WIDTH_FX) {
    const dx = ((xFx | 0) - n.xFx) | 0;
    const dz = ((zFx | 0) - n.zFx) | 0;
    const u = (mulDiv(dx, n.c, FX_ONE) + mulDiv(dz, n.s, FX_ONE)) | 0;
    const v = (-mulDiv(dx, n.s, FX_ONE) + mulDiv(dz, n.c, FX_ONE)) | 0;
    return fxAbs(u) <= ((n.halfLenFx + padLenFx) | 0) && fxAbs(v) <= ((n.halfWidthFx + padWidthFx) | 0);
  }

  isPointOnWallTopFx(xFx, zFx) {
    if (this.sortedNodeIds.length === 0) return false;
    const key = cellKey((xFx | 0) >> CELL_SHIFT_FX, (zFx | 0) >> CELL_SHIFT_FX);
    const bucket = this._nodeBuckets.get(key);
    if (!bucket || bucket.length === 0) return false;
    for (let i = 0; i < bucket.length; i++) {
      if (this._nodeContainsPointFx(bucket[i], xFx, zFx)) {
        return true;
      }
    }
    return false;
  }

  findWallTopNodeAtWorldFx(xFx, zFx) {
    if (this.sortedNodeIds.length === 0) return null;
    const key = cellKey((xFx | 0) >> CELL_SHIFT_FX, (zFx | 0) >> CELL_SHIFT_FX);
    const bucket = this._nodeBuckets.get(key);
    if (!bucket || bucket.length === 0) return null;
    let best = null;
    let bestDist = 0x7fffffff;
    for (let i = 0; i < bucket.length; i++) {
      const n = bucket[i];
      if (!this._nodeContainsPointFx(n, xFx, zFx)) continue;
      const d = fxHypot((n.xFx - (xFx | 0)) | 0, (n.zFx - (zFx | 0)) | 0);
      if (d < bestDist || (d === bestDist && best && n.id < best.id)) {
        best = n;
        bestDist = d;
      }
    }
    return best;
  }

  findNearestWallTopNode(xFx, zFx, maxDistFx = 12 * FX_ONE, team = null) {
    const inside = this.findWallTopNodeAtWorldFx(xFx, zFx);
    if (inside && (team === null || inside.team === (team | 0))) return inside;
    if (this.sortedNodeIds.length === 0) return null;

    const minCx = (((xFx | 0) - maxDistFx) >> CELL_SHIFT_FX) | 0;
    const maxCx = (((xFx | 0) + maxDistFx) >> CELL_SHIFT_FX) | 0;
    const minCz = (((zFx | 0) - maxDistFx) >> CELL_SHIFT_FX) | 0;
    const maxCz = (((zFx | 0) + maxDistFx) >> CELL_SHIFT_FX) | 0;

    let best = null;
    let bestDist = maxDistFx | 0;
    const seen = new Set();
    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this._nodeBuckets.get(cellKey(cx, cz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const n = bucket[i];
          if (seen.has(n.id)) continue;
          seen.add(n.id);
          if (team !== null && n.team !== (team | 0)) continue;
          const d = fxHypot((n.xFx - (xFx | 0)) | 0, (n.zFx - (zFx | 0)) | 0);
          if (d <= bestDist && (d < bestDist || (best && n.id < best.id) || !best)) {
            best = n;
            bestDist = d;
          }
        }
      }
    }
    return best;
  }

  clampPointToWallTopFx(xFx, zFx, fallbackXFx = xFx, fallbackZFx = zFx) {
    if (this.isPointOnWallTopFx(xFx, zFx)) {
      return { xFx: xFx | 0, zFx: zFx | 0 };
    }
    const near = this.findNearestWallTopNode(xFx, zFx, 16 * FX_ONE) ||
      this.findNearestWallTopNode(fallbackXFx, fallbackZFx, 16 * FX_ONE);
    if (!near) return { xFx: fallbackXFx | 0, zFx: fallbackZFx | 0 };

    // Clamp (xFx, zFx) onto `near`'s OBB surface (within 85% of halfWidth so units don't sit on edge)
    const dx = ((xFx | 0) - near.xFx) | 0;
    const dz = ((zFx | 0) - near.zFx) | 0;
    const u = (mulDiv(dx, near.c, FX_ONE) + mulDiv(dz, near.s, FX_ONE)) | 0;
    const v = (-mulDiv(dx, near.s, FX_ONE) + mulDiv(dz, near.c, FX_ONE)) | 0;
    const capU = Math.max(256, near.halfLenFx - 200);
    const capV = Math.max(256, near.halfWidthFx - 250);
    const cu = Math.max(-capU, Math.min(capU, u)) | 0;
    const cv = Math.max(-capV, Math.min(capV, v)) | 0;
    const outX = (near.xFx + mulDiv(cu, near.c, FX_ONE) - mulDiv(cv, near.s, FX_ONE)) | 0;
    const outZ = (near.zFx + mulDiv(cu, near.s, FX_ONE) + mulDiv(cv, near.c, FX_ONE)) | 0;
    return { xFx: outX, zFx: outZ };
  }

  /**
   * Deterministic shortest path exclusively on the `wallTop` graph.
   * Returns `{ nodes: Array<WallTopNode>, totalDistFx: number }` or `null` if disconnected (e.g., across a destroyed piece gap).
   */
  findWallTopPath(startNodeId, goalNodeId) {
    const startId = startNodeId | 0;
    const goalId = goalNodeId | 0;
    if (!this.wallTopNodes.has(startId) || !this.wallTopNodes.has(goalId)) return null;
    if (startId === goalId) {
      return { nodes: [this.wallTopNodes.get(startId)], totalDistFx: 0 };
    }

    const dist = new Map();
    const prev = new Map();
    const visited = new Set();
    const frontier = [startId];
    dist.set(startId, 0);

    while (frontier.length > 0) {
      // Deterministic min-dist pop with ascending ID tie-break
      let bestIdx = 0;
      for (let i = 1; i < frontier.length; i++) {
        const a = frontier[i];
        const b = frontier[bestIdx];
        const da = dist.get(a) ?? 0x7fffffff;
        const db = dist.get(b) ?? 0x7fffffff;
        if (da < db || (da === db && a < b)) {
          bestIdx = i;
        }
      }
      const curId = frontier.splice(bestIdx, 1)[0];
      if (visited.has(curId)) continue;
      visited.add(curId);
      if (curId === goalId) break;

      const curNode = this.wallTopNodes.get(curId);
      const curDist = dist.get(curId) ?? 0;
      const neighbors = this.adjacency.get(curId) || [];
      for (let i = 0; i < neighbors.length; i++) {
        const nId = neighbors[i];
        if (visited.has(nId)) continue;
        const nNode = this.wallTopNodes.get(nId);
        if (!nNode) continue;
        const edgeLen = fxHypot((nNode.xFx - curNode.xFx) | 0, (nNode.zFx - curNode.zFx) | 0);
        const candDist = (curDist + edgeLen) | 0;
        const oldDist = dist.get(nId);
        if (oldDist === undefined || candDist < oldDist) {
          dist.set(nId, candDist);
          prev.set(nId, curId);
          frontier.push(nId);
        }
      }
    }

    if (!dist.has(goalId)) return null;
    const chain = [];
    let walk = goalId;
    while (walk !== undefined) {
      chain.push(this.wallTopNodes.get(walk));
      if (walk === startId) break;
      walk = prev.get(walk);
    }
    chain.reverse();
    return {
      nodes: chain,
      totalDistFx: dist.get(goalId) | 0
    };
  }

  /**
   * Computes a multi-layer route between `'ground'` and `'wallTop'`.
   * Ground <-> wallTop transitions happen ONLY through registered `accessPoints`
   * of a base building of the structure.
   */
  planLayerRoute({
    startXFx,
    startZFx,
    startLayer = 'ground',
    goalXFx,
    goalZFx,
    goalLayer = 'ground',
    team = null,
    astar,
    navGrid,
    radiusFx = 0,
    isCavalry = false,
    mass = 0,
    maxIterations = 32768
  }) {
    const sx = startXFx | 0;
    const sz = startZFx | 0;
    const gx = goalXFx | 0;
    const gz = goalZFx | 0;
    const planRad = radiusFx > 0 ? radiusFx | 0 : ((navGrid?.defaultPlanRadiusFx || 700) + GROUND_PLAN_EXTRA_FX) | 0;

    if (startLayer !== 'wallTop' && goalLayer !== 'wallTop') {
      const groundWps = astar.findPath(sx, sz, gx, gz, { isCavalry, mass, radiusFx: planRad, maxIterations });
      const out = (groundWps || []).map((w) => ({
        xFx: w.xFx | 0,
        zFx: w.zFx | 0,
        navLayer: 'ground'
      }));
      if (groundWps?.unreachable) {
        out.unreachable = true;
        return { ok: false, unreachable: true, waypoints: out };
      }
      return { ok: true, unreachable: false, waypoints: out };
    }

    const goalWallNode = goalLayer === 'wallTop'
      ? this.findNearestWallTopNode(gx, gz, 10 * FX_ONE, team)
      : null;
    const startWallNode = startLayer === 'wallTop'
      ? this.findNearestWallTopNode(sx, sz, 10 * FX_ONE, team)
      : null;

    if (goalLayer === 'wallTop' && !goalWallNode) {
      return { ok: false, unreachable: true, waypoints: [{ xFx: sx, zFx: sz, navLayer: startLayer }] };
    }

    // 1. wallTop -> wallTop direct graph route (fails across destroyed segment gaps unless routed via accessPoints)
    if (startLayer === 'wallTop' && goalLayer === 'wallTop') {
      if (!startWallNode) {
        return { ok: false, unreachable: true, waypoints: [{ xFx: sx, zFx: sz, navLayer: 'wallTop' }] };
      }
      const direct = this.findWallTopPath(startWallNode.id, goalWallNode.id);
      if (direct) {
        const clampedGoal = this.clampPointToWallTopFx(gx, gz, goalWallNode.xFx, goalWallNode.zFx);
        const wps = [];
        for (let i = 1; i < direct.nodes.length; i++) {
          const nd = direct.nodes[i];
          wps.push({ xFx: nd.xFx, zFx: nd.zFx, navLayer: 'wallTop', nodeId: nd.id });
        }
        wps.push({ xFx: clampedGoal.xFx, zFx: clampedGoal.zFx, navLayer: 'wallTop', nodeId: goalWallNode.id });
        return { ok: true, unreachable: false, waypoints: wps };
      }
      // Disconnected top graph (e.g. destroyed piece in middle): cannot cross gap on top!
      // Only check down-and-around route if BOTH start side and goal side have connected access points.
      let bestDetour = null;
      let bestCost = 0x7fffffff;
      const apsTeam = this.accessPoints.filter((ap) => team === null || ap.team === (team | 0));
      for (const exitAp of apsTeam) {
        const topExitPath = this.findWallTopPath(startWallNode.id, exitAp.targetNodeId);
        if (!topExitPath) continue;
        for (const enterAp of apsTeam) {
          if (enterAp.id === exitAp.id) continue;
          const topEnterPath = this.findWallTopPath(enterAp.targetNodeId, goalWallNode.id);
          if (!topEnterPath) continue;
          const groundLeg = astar.findPath(exitAp.groundXFx, exitAp.groundZFx, enterAp.groundXFx, enterAp.groundZFx, {
            isCavalry,
            mass,
            radiusFx: planRad,
            maxIterations
          });
          if (!groundLeg || groundLeg.unreachable) continue;
          const gDist = fxHypot((enterAp.groundXFx - exitAp.groundXFx) | 0, (enterAp.groundZFx - exitAp.groundZFx) | 0);
          const total = (topExitPath.totalDistFx + gDist + topEnterPath.totalDistFx) | 0;
          if (total < bestCost) {
            bestCost = total;
            bestDetour = { topExitPath, exitAp, groundLeg, enterAp, topEnterPath };
          }
        }
      }
      if (!bestDetour) {
        return { ok: false, unreachable: true, waypoints: [{ xFx: sx, zFx: sz, navLayer: 'wallTop' }] };
      }
      const clampedGoal = this.clampPointToWallTopFx(gx, gz, goalWallNode.xFx, goalWallNode.zFx);
      const wps = [];
      for (let i = 1; i < bestDetour.topExitPath.nodes.length; i++) {
        const nd = bestDetour.topExitPath.nodes[i];
        wps.push({ xFx: nd.xFx, zFx: nd.zFx, navLayer: 'wallTop', accessBuildingId: bestDetour.exitAp.buildingId });
      }
      wps.push({
        xFx: bestDetour.exitAp.topXFx,
        zFx: bestDetour.exitAp.topZFx,
        navLayer: 'wallTop',
        transitionToLayer: 'ground',
        accessBuildingId: bestDetour.exitAp.buildingId
      });
      wps.push({
        xFx: bestDetour.exitAp.groundXFx,
        zFx: bestDetour.exitAp.groundZFx,
        navLayer: 'ground',
        accessBuildingId: bestDetour.exitAp.buildingId
      });
      for (const gw of bestDetour.groundLeg) {
        wps.push({ xFx: gw.xFx | 0, zFx: gw.zFx | 0, navLayer: 'ground' });
      }
      wps.push({
        xFx: bestDetour.enterAp.groundXFx,
        zFx: bestDetour.enterAp.groundZFx,
        navLayer: 'ground',
        accessBuildingId: bestDetour.enterAp.buildingId
      });
      wps.push({
        xFx: bestDetour.enterAp.topXFx,
        zFx: bestDetour.enterAp.topZFx,
        navLayer: 'wallTop',
        transitionToLayer: 'wallTop',
        accessBuildingId: bestDetour.enterAp.buildingId
      });
      for (let i = 0; i < bestDetour.topEnterPath.nodes.length; i++) {
        const nd = bestDetour.topEnterPath.nodes[i];
        wps.push({ xFx: nd.xFx, zFx: nd.zFx, navLayer: 'wallTop', nodeId: nd.id });
      }
      wps.push({ xFx: clampedGoal.xFx, zFx: clampedGoal.zFx, navLayer: 'wallTop', nodeId: goalWallNode.id });
      return { ok: true, unreachable: false, waypoints: wps };
    }

    // 2. ground -> wallTop (MUST enter via an accessPoint connected to goalWallNode)
    if (startLayer !== 'wallTop' && goalLayer === 'wallTop') {
      let bestPlan = null;
      let bestScore = 0x7fffffff;
      const aps = this.accessPoints.filter((ap) => team === null || ap.team === (team | 0));
      for (let i = 0; i < aps.length; i++) {
        const ap = aps[i];
        const wallPath = this.findWallTopPath(ap.targetNodeId, goalWallNode.id);
        if (!wallPath) continue;
        const groundLeg = astar.findPath(sx, sz, ap.groundXFx, ap.groundZFx, {
          isCavalry,
          mass,
          radiusFx: planRad,
          maxIterations
        });
        if (!groundLeg || groundLeg.unreachable) continue;
        const gDist = fxHypot((ap.groundXFx - sx) | 0, (ap.groundZFx - sz) | 0);
        const total = (gDist + wallPath.totalDistFx) | 0;
        if (total < bestScore || (total === bestScore && bestPlan && ap.id < bestPlan.ap.id)) {
          bestScore = total;
          bestPlan = { ap, wallPath, groundLeg };
        }
      }

      if (!bestPlan) {
        return { ok: false, unreachable: true, waypoints: [{ xFx: sx, zFx: sz, navLayer: 'ground' }] };
      }

      const clampedGoal = this.clampPointToWallTopFx(gx, gz, goalWallNode.xFx, goalWallNode.zFx);
      const apRef = bestPlan.ap;
      const approachRadFx = ((apRef.footprintFx || 4 * FX_ONE) + 5 * FX_ONE) | 0;
      const bxFx = (apRef.buildingXFx ?? apRef.topXFx) | 0;
      const bzFx = (apRef.buildingZFx ?? apRef.topZFx) | 0;
      const wps = [];
      for (let i = 0; i < bestPlan.groundLeg.length; i++) {
        const gw = bestPlan.groundLeg[i];
        const isLastGround = i === bestPlan.groundLeg.length - 1;
        const nearStair = isLastGround || fxHypot((gw.xFx - bxFx) | 0, (gw.zFx - bzFx) | 0) <= approachRadFx;
        wps.push({
          xFx: gw.xFx | 0,
          zFx: gw.zFx | 0,
          navLayer: 'ground',
          ...(nearStair ? { accessBuildingId: apRef.buildingId } : {})
        });
      }
      // Explicit stair-foot & stair-top transition waypoints (avoid pushing exact duplicate ground point)
      const lastW = wps[wps.length - 1];
      if (!lastW || fxHypot((lastW.xFx - apRef.groundXFx) | 0, (lastW.zFx - apRef.groundZFx) | 0) > 256) {
        wps.push({
          xFx: apRef.groundXFx,
          zFx: apRef.groundZFx,
          navLayer: 'ground',
          accessBuildingId: apRef.buildingId
        });
      }
      wps.push({
        xFx: apRef.topXFx,
        zFx: apRef.topZFx,
        navLayer: 'wallTop',
        transitionToLayer: 'wallTop',
        accessBuildingId: apRef.buildingId
      });
      for (let i = 0; i < bestPlan.wallPath.nodes.length; i++) {
        const nd = bestPlan.wallPath.nodes[i];
        if (nd.xFx === apRef.topXFx && nd.zFx === apRef.topZFx && i === 0) continue;
        wps.push({ xFx: nd.xFx, zFx: nd.zFx, navLayer: 'wallTop', nodeId: nd.id });
      }
      wps.push({ xFx: clampedGoal.xFx, zFx: clampedGoal.zFx, navLayer: 'wallTop', nodeId: goalWallNode.id });
      return { ok: true, unreachable: false, waypoints: wps };
    }

    // 3. wallTop -> ground (MUST descend via an accessPoint reachable on wallTop from startWallNode)
    if (startLayer === 'wallTop' && goalLayer !== 'wallTop') {
      if (!startWallNode) {
        return { ok: false, unreachable: true, waypoints: [{ xFx: sx, zFx: sz, navLayer: 'wallTop' }] };
      }
      let bestPlan = null;
      let bestScore = 0x7fffffff;
      const aps = this.accessPoints.filter((ap) => team === null || ap.team === (team | 0));
      for (let i = 0; i < aps.length; i++) {
        const ap = aps[i];
        const wallPath = this.findWallTopPath(startWallNode.id, ap.targetNodeId);
        if (!wallPath) continue;
        const groundLeg = astar.findPath(ap.groundXFx, ap.groundZFx, gx, gz, {
          isCavalry,
          mass,
          radiusFx: planRad,
          maxIterations
        });
        if (!groundLeg || groundLeg.unreachable) continue;
        const gDist = fxHypot((gx - ap.groundXFx) | 0, (gz - ap.groundZFx) | 0);
        const total = (wallPath.totalDistFx + gDist) | 0;
        if (total < bestScore || (total === bestScore && bestPlan && ap.id < bestPlan.ap.id)) {
          bestScore = total;
          bestPlan = { ap, wallPath, groundLeg };
        }
      }

      if (!bestPlan) {
        return { ok: false, unreachable: true, waypoints: [{ xFx: sx, zFx: sz, navLayer: 'wallTop' }] };
      }

      const apRef = bestPlan.ap;
      const departRadFx = ((apRef.footprintFx || 4 * FX_ONE) + 5 * FX_ONE) | 0;
      const bxFx = (apRef.buildingXFx ?? apRef.topXFx) | 0;
      const bzFx = (apRef.buildingZFx ?? apRef.topZFx) | 0;
      const wps = [];
      for (let i = 1; i < bestPlan.wallPath.nodes.length; i++) {
        const nd = bestPlan.wallPath.nodes[i];
        wps.push({ xFx: nd.xFx, zFx: nd.zFx, navLayer: 'wallTop', accessBuildingId: apRef.buildingId });
      }
      wps.push({
        xFx: apRef.topXFx,
        zFx: apRef.topZFx,
        navLayer: 'wallTop',
        transitionToLayer: 'ground',
        accessBuildingId: apRef.buildingId
      });
      wps.push({
        xFx: apRef.groundXFx,
        zFx: apRef.groundZFx,
        navLayer: 'ground',
        accessBuildingId: apRef.buildingId
      });
      for (let i = 0; i < bestPlan.groundLeg.length; i++) {
        const gw = bestPlan.groundLeg[i];
        const nearStair = i === 0 || fxHypot((gw.xFx - bxFx) | 0, (gw.zFx - bzFx) | 0) <= departRadFx;
        wps.push({
          xFx: gw.xFx | 0,
          zFx: gw.zFx | 0,
          navLayer: 'ground',
          ...(nearStair ? { accessBuildingId: apRef.buildingId } : {})
        });
      }
      return { ok: true, unreachable: false, waypoints: wps };
    }

    return { ok: false, unreachable: true, waypoints: [] };
  }
}
