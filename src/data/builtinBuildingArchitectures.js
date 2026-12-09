/**
 * Built-in procedural 3D building architectures (`src/data/builtinBuildingArchitectures.js`).
 * Pure module (no Three.js / DOM dependencies) so both rendering and data/UI layers can share it.
 */
export const BUILTIN_BUILDING_ARCHITECTURES = new Set([
  'citadel',
  'stables',
  'gathering_camp',
  'house',
  'barracks',
  'archery_range',
  'siege_works',
  'blacksmith',
  'watchtower',
  'ballista_tower',
  'infirmary',
  'guard_tower',
  'fence_segment',
  'wall_tower',
  'wall_segment',
  'wall_gate',
  'stairs_tower',
  'bridge_pillar',
  'bridge_segment',
  'banner_house'
]);

export function hasBuiltinBuildingArchitecture(type) {
  return Boolean(type && BUILTIN_BUILDING_ARCHITECTURES.has(type));
}
