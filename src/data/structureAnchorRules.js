/**
 * Kings Lands — anchor rules for partial buildings (src/data/structureAnchorRules.js)
 *
 * A partial building that falls when its anchors fall (collapseWhen != 'never') must stand on
 * anchors that are already finished: otherwise it would be built on air.
 * Data-driven: nothing here names a specific structure.
 */
export function requiresBuiltAnchors(structDef) {
  return Boolean(structDef) && (structDef.collapseWhen || 'never') !== 'never';
}

/**
 * Anything people can walk on at ground level may carry them over water or a gap: a bridge is just
 * walkable ground, so nobody has to list "water" as an override. (`walkable` = a structure's walkable config.)
 */
export function walkableCrossesGaps(walkable) {
  return Boolean(walkable) && walkable.layer !== 'wallTop';
}
