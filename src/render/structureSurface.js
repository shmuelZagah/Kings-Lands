/**
 * Kings Lands — Shared Elevated Structure Surface Helpers (src/render/structureSurface.js)
 *
 * Pure deterministic helpers synchronizing visual building Y, unit deck/wallTop Y,
 * and order-line elevation with NavGrid's `_dynamicDecks` & `_dynamicWallTops`.
 */

import { toFx, toFloat } from '../core/fx.js';
import { sampleTerrainHeightFx, sampleTerrainMeshHeightMeters } from '../sim/gameState.js';

export function resolveBridgeDeckBaseY(b, bDef = null, worldSize = 4096) {
  const dir = (b.facingDir ?? (b.team === 1 ? 256 : 768)) & 1023;
  const rad = (dir / 1024) * Math.PI * 2;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rMeters = Number(b.footprintRadiusMeters ?? bDef?.footprintRadiusMeters) || 3.5;
  const lenMeters = typeof b.stretchLengthMeters === 'number' && b.stretchLengthMeters > 0
    ? b.stretchLengthMeters
    : Number(bDef?.footprintLength) > 0
      ? Number(bDef.footprintLength)
      : Math.max(8, rMeters * 2);
  const halfLen = lenMeters * 0.5;
  const hStart = toFloat(sampleTerrainHeightFx(toFx(b.x - halfLen * c), toFx(b.z - halfLen * s), true, worldSize));
  const hEnd = toFloat(sampleTerrainHeightFx(toFx(b.x + halfLen * c), toFx(b.z + halfLen * s), true, worldSize));
  return Math.max(0, hStart, hEnd);
}

export function resolveBuildingRenderBaseY(b, bDef = null, worldSize = 4096) {
  if (b?.walkableDeck || bDef?.walkableDeck) {
    return resolveBridgeDeckBaseY(b, bDef, worldSize);
  }
  return sampleTerrainMeshHeightMeters(b.x, b.z, true, worldSize);
}

export function sampleDynamicStructureSurfaceAt(xMeters, zMeters, buildings = null, buildingDefs = null, worldSize = 4096) {
  if (!Array.isArray(buildings) || buildings.length === 0) return null;
  let bestDeckY = -Infinity;
  let bestWallTopY = -Infinity;

  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    if (!b || b.hp <= 0 || !b.isCompleted || b.isDestroyed) continue;
    const bDef = buildingDefs?.[b.type] || null;
    const isDeck = Boolean(b.walkableDeck || bDef?.walkableDeck);
    const isWallTop = Boolean(b.walkableTop || bDef?.walkableTop);
    if (!isDeck && !isWallTop) continue;

    const rMeters = Number(b.footprintRadiusMeters ?? bDef?.footprintRadiusMeters) || (isDeck ? 3.5 : 2.5);
    const lenMeters = typeof b.stretchLengthMeters === 'number' && b.stretchLengthMeters > 0
      ? b.stretchLengthMeters
      : Number(bDef?.footprintLength) > 0
        ? Number(bDef.footprintLength)
        : rMeters * 2;
    const halfLen = lenMeters * 0.5 + 0.65;
    const halfWidth = (isDeck
      ? Math.max(3.5, rMeters)
      : Number(bDef?.footprintWidth) > 0
        ? Number(bDef.footprintWidth) * 0.5
        : rMeters) + 0.65;

    const dx = xMeters - b.x;
    const dz = zMeters - b.z;
    const bound = halfLen + halfWidth;
    if (Math.abs(dx) > bound || Math.abs(dz) > bound) continue;

    const dir = (b.facingDir ?? (b.team === 1 ? 256 : 768)) & 1023;
    const rad = (dir / 1024) * Math.PI * 2;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const u = dx * c + dz * s;
    const v = -dx * s + dz * c;
    if (Math.abs(u) > halfLen || Math.abs(v) > halfWidth) continue;

    if (isDeck) {
      const bankBase = resolveBridgeDeckBaseY(b, bDef, worldSize);
      const deckHeight = Number(b.deckHeightMeters ?? bDef?.deckHeightMeters) || 1.6;
      const surfaceY = bankBase + deckHeight;
      if (surfaceY > bestDeckY) bestDeckY = surfaceY;
    }
    if (isWallTop) {
      const baseTerrain = toFloat(sampleTerrainHeightFx(toFx(xMeters), toFx(zMeters), false, worldSize));
      const topHeight = Number(b.topHeightMeters ?? bDef?.topHeightMeters) || 4.2;
      const surfaceY = baseTerrain + topHeight;
      if (surfaceY > bestWallTopY) bestWallTopY = surfaceY;
    }
  }

  if (bestDeckY === -Infinity && bestWallTopY === -Infinity) return null;
  return {
    onDeck: bestDeckY > -Infinity,
    deckSurfaceY: bestDeckY,
    onWallTop: bestWallTopY > -Infinity,
    wallTopY: bestWallTopY
  };
}
