/**
 * A unit that uses an imported skinned character as its base does NOT keep its own copy of the (big) skeleton and mesh.
 * It stores only `skinnedBase: '<base unit id>'`. This helper attaches the base's skeleton / mesh / LODs to the unit as
 * NON-ENUMERABLE properties pointing at the very same objects, so every reader keeps working unchanged
 * (`unit.skeleton`, `unit.skinnedMesh`) while JSON.stringify (saving) skips them.
 * Safe to call any number of times.
 */
export const SKINNED_SHARED_KEYS = Object.freeze(['skeleton', 'skinnedMesh', 'skinnedLods']);

export function resolveSkinnedBaseId(units, baseId, guard = 0) {
  const b = units?.[baseId];
  if (!b || guard > 8) return null;
  if (b.skinnedBase && b.skinnedBase !== baseId) return resolveSkinnedBaseId(units, b.skinnedBase, guard + 1);
  return b.type === 'skinned_3d' && b.skeleton && b.skinnedMesh ? baseId : null;
}

export function attachSkinnedBases(visualsData) {
  const units = visualsData?.units;
  if (!units) return;
  for (const [id, u] of Object.entries(units)) {
    if (!u || !u.skinnedBase || u.skinnedBase === id) continue;
    const rootId = resolveSkinnedBaseId(units, u.skinnedBase);
    const base = rootId ? units[rootId] : null;
    if (!base) continue;
    u.type = 'skinned_3d';
    for (const k of SKINNED_SHARED_KEYS) {
      if (Object.prototype.hasOwnProperty.call(u, k) && Object.getOwnPropertyDescriptor(u, k).enumerable) continue; // legacy own copy
      if (base[k] === undefined) { if (Object.prototype.hasOwnProperty.call(u, k)) delete u[k]; continue; }
      Object.defineProperty(u, k, { value: base[k], enumerable: false, configurable: true, writable: true });
    }
  }
}

/** Point a unit at a skinned base (drops any own copy). */
export function setSkinnedBase(visualsData, unitId, baseId) {
  const u = visualsData?.units?.[unitId];
  if (!u) return false;
  for (const k of SKINNED_SHARED_KEYS) delete u[k];
  u.skinnedBase = baseId;
  attachSkinnedBases(visualsData);
  return true;
}

export function clearSkinnedBase(visualsData, unitId) {
  const u = visualsData?.units?.[unitId];
  if (!u) return;
  delete u.skinnedBase;
  for (const k of SKINNED_SHARED_KEYS) delete u[k];
  if (u.type === 'skinned_3d') delete u.type;
}
