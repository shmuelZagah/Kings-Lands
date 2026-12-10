/**
 * Kings Lands — Studio clip naming, variations & resolution (src/tools/studio/clipResolver.js)
 *
 * Phase 8 Update:
 * - Supports dynamic Hero spell animation slots (`spell_<spellId>`), resolving both
 *   hero-specific `${heroId}_${faction}_spell_<spellId>` and global `spell_<spellId>` clips.
 * - Resolves weapon-specific combat base (`getEquipmentCombatBase`) per active loadout so Set 1 and Set 2
 *    stay 100% synchronized across Animation Lab, Fighters Lab, Simulators, and Main Game.
 */

import { weaponTypeOf, weaponTypesOfData, resolveWeaponTypeId } from './weaponRules.js';

export const MOVE_CLIPS = Object.freeze([
  'idle',
  'walk',
  'run',
  'charge',
  'retreat_run',
  'gallop',
  'worker_build',
  'worker_chop',
  'worker_mine'
]);

export const ACTION_CLIPS = Object.freeze([
  'attack_slash',
  'attack_thrust',
  'shoot_bow',
  'throw_javelin',
  'attack_bash',
  'block',
  'worker_build',
  'worker_chop',
  'worker_mine',
  'switch_weapon',
  'take_damage',
  'knocked_down',
  'victory_cheer',
  'die'
]);

export const ATTACK_CLIPS = Object.freeze([
  'attack_slash',
  'attack_thrust',
  'shoot_bow',
  'throw_javelin',
  'attack_bash'
]);

export const BUILDING_CLIPS = Object.freeze([
  'build_construct',
  'idle',
  'recruit_spawn',
  'damage_stage_1',
  'damage_stage_2',
  'collapse_destroy'
]);

export function buildingClipKey(buildingType, clipBase, level = 1) {
  const clean = stripVariantSuffix(clipBase);
  const lv = Math.max(1, Number(level) | 0 || 1);
  const base = buildingType ? `building_${buildingType}_${clean}` : `building_${clean}`;
  return lv >= 2 ? `${base}_lv${lv}` : base;
}

export function sharedBuildingClipKey(clipBase, level = 1) {
  const clean = stripVariantSuffix(clipBase);
  const lv = Math.max(1, Number(level) | 0 || 1);
  return lv >= 2 ? `building_${clean}_lv${lv}` : `building_${clean}`;
}

/**
 * THE building clip resolver (Studio and game both use it). Returns the key in `keyframesMap`, or null.
 * Order: level version (`<type>_human_<clip>_lv<N>`, `<type>_<clip>_lv<N>`, `building_<clip>_lv<N>`; N >= 2) -> base
 * (`<type>_human_<clip>`, `<type>_<clip>`, `building_<clip>`) -> generic `<clip>`.
 * `levelOnly` = only the level's own version, no fallback (the "enter level N" animation).
 */
export function resolveBuildingClip(keyframesMap, buildingType, clipBase, level = 1, { levelOnly = false } = {}) {
  const kf = keyframesMap?.keyframes || keyframesMap || {};
  const clean = stripVariantSuffix(clipBase);
  if (!clean) return null;
  const lv = Math.max(1, Number(level) | 0 || 1);
  const own = lv >= 2 ? [`_lv${lv}`] : [];
  // The Studio names a building clip `<type>_<race>_<clip>` for whatever race the building belongs to (not only human),
  // so any race segment is accepted for this building.
  const raceKey = (sfx) => {
    if (!buildingType) return null;
    const head = `${buildingType}_`, tail = `_${clean}${sfx}`;
    for (const k of Object.keys(kf)) {
      if (k.length > head.length + tail.length && k.startsWith(head) && k.endsWith(tail) && !k.slice(head.length, k.length - tail.length).includes('_')) return k;
    }
    return null;
  };
  const candidates = [];
  for (const sfx of own) {
    if (buildingType) candidates.push(`${buildingType}_human_${clean}${sfx}`, `${buildingType}_${clean}${sfx}`, raceKey(sfx));
    candidates.push(`building_${clean}${sfx}`);
  }
  if (levelOnly) {
    for (const k of candidates) if (k && kf[k]) return k;
    return null;
  }
  if (buildingType) candidates.push(`${buildingType}_human_${clean}`, `${buildingType}_${clean}`, raceKey(''));
  candidates.push(`building_${clean}`, clean);
  for (const k of candidates) if (k && kf[k]) return k;
  return null;
}

const ALL_BASES = Object.freeze([...new Set([...ACTION_CLIPS, ...MOVE_CLIPS, ...BUILDING_CLIPS])]);

export const isMoveClip = (base) => MOVE_CLIPS.includes(base);
export const isAttackClip = (base) => ATTACK_CLIPS.includes(base);
export const isSpellClip = (base) => typeof base === 'string' && base.startsWith('spell_');

export function stripVariantSuffix(name) {
  if (typeof name !== 'string') return '';
  return name.replace(/__v\d+$/, '');
}

export function variantIndexOf(name) {
  if (typeof name !== 'string') return 1;
  const m = /__v(\d+)$/.exec(name);
  return m ? Math.max(1, Number(m[1]) | 0) : 1;
}

export function withVariantIndex(baseClipName, variantIdx = 1) {
  const clean = stripVariantSuffix(baseClipName);
  const v = Number(variantIdx) | 0;
  return v > 1 ? `${clean}__v${v}` : clean;
}

export const clipNameFor = (unitId, faction, base, variantIdx = 1) =>
  withVariantIndex(`${unitId}_${faction}_${stripVariantSuffix(base)}`, variantIdx);

export const unitClipNameFor = (unitId, base, variantIdx = 1) =>
  withVariantIndex(`${unitId}_${stripVariantSuffix(base)}`, variantIdx);

/** "swordsman_human_attack_slash__v2" -> "attack_slash" or "wizard_human_spell_fireball" -> "spell_fireball". */
export function baseOfClip(name) {
  if (typeof name !== 'string' || !name) return null;
  const clean = stripVariantSuffix(name);
  const spellMatch = /(?:^|_)(spell_[a-z0-9_]+)$/i.exec(clean);
  if (spellMatch) return spellMatch[1];
  let best = null;
  for (const b of ALL_BASES) {
    if (clean === b || clean.endsWith(`_${b}`)) {
      if (!best || b.length > best.length) best = b;
    }
  }
  return best;
}

/** Does a clip called `name` exist for this kind of base clip? */
export function clipExists(anims, base, name) {
  if (!anims || !name) return false;
  if (isMoveClip(base)) {
    const kf = anims.keyframes?.[name];
    if (kf && kf.tracks && (Object.keys(kf.tracks).length > 0 || kf.cleared === true)) return true;   // `cleared`: the user emptied it on purpose
    if (anims.procedural?.[name]) return true;
    return false;
  }
  return Boolean(anims.keyframes?.[name]);
}

export function resolveClip(data, unitId, faction, base, variantIdx = 1) {
  const anims = data?.animations;
  const cleanBase = stripVariantSuffix(base);
  const specific = clipNameFor(unitId, faction, cleanBase, variantIdx);
  if (clipExists(anims, cleanBase, specific)) return specific;
  const unitWide = unitClipNameFor(unitId, cleanBase, variantIdx);
  if (clipExists(anims, cleanBase, unitWide)) return unitWide;
  const globalVar = withVariantIndex(cleanBase, variantIdx);
  if (clipExists(anims, cleanBase, globalVar)) return globalVar;
  if (variantIdx > 1) {
    return resolveClip(data, unitId, faction, cleanBase, 1);
  }
  return cleanBase;
}

/**
 * Returns all existing variation clip names [v1, v2, v3, ...] for (unitId, faction, base).
 * Used both by the Studio variation bar and by UnitRenderer for randomized live variation playback!
 */
export function resolveClipVariants(data, unitId, faction, base, scope = 'unit') {
  const anims = data?.animations;
  const kf = anims?.keyframes || {};
  const cleanBase = stripVariantSuffix(base);
  const v1 = scope === 'global' ? cleanBase : resolveClip(data, unitId, faction, cleanBase, 1);
  const out = [v1];

  const candidatePrefixes =
    scope === 'global'
      ? [cleanBase]
      : [
          `${unitId}_${faction}_${cleanBase}`,
          `${unitId}_${cleanBase}`,
          cleanBase
        ];

  const foundByIdx = new Map();
  for (const key of Object.keys(kf)) {
    const vIdx = variantIndexOf(key);
    if (vIdx <= 1) continue;
    const stripped = stripVariantSuffix(key);
    const pRank = candidatePrefixes.indexOf(stripped);
    if (pRank === -1) continue;
    if (!clipExists(anims, cleanBase, key)) continue;
    const prev = foundByIdx.get(vIdx);
    if (!prev || pRank < prev.pRank) {
      foundByIdx.set(vIdx, { key, pRank });
    }
  }

  const sortedVarNums = Array.from(foundByIdx.keys()).sort((a, b) => a - b);
  for (const vNum of sortedVarNums) {
    out.push(foundByIdx.get(vNum).key);
  }
  return out;
}

export function getEquipmentCombatBase(eq, prefabs = null, unitId = '', weaponTypesData = null) {
  if (!eq || typeof eq !== 'object') return null;
  const wt = weaponTypesOfData(weaponTypesData);
  const typesMap = wt?.types || {};
  const attackList = (wt?.capabilities?.actions || []).filter((a) => a?.isAttack).map((a) => a.id);
  const attackIds = new Set(attackList.length ? attackList : ATTACK_CLIPS);
  const workerWeapons = new Set(wt?.fallbacks?.workerWeaponPrefabs || []);

  const rPrefab = typeof eq.weapon_socket_R === 'string' ? eq.weapon_socket_R : eq.weapon_socket_R?.prefab;

  const typeFor = (entryOrPid) => {
    if (!entryOrPid) return null;
    const pid = typeof entryOrPid === 'string' ? entryOrPid : entryOrPid.prefab;
    const explicitType = typeof entryOrPid === 'object' ? entryOrPid.weaponType : null;
    if (explicitType) {
      const resolved = resolveWeaponTypeId(explicitType, wt);
      if (resolved) return resolved;
    }
    if (!pid || pid === 'none') return null;
    if (prefabs && prefabs[pid]) return weaponTypeOf(prefabs[pid], wt);
    return resolveWeaponTypeId(pid, wt);
  };

  const rType = typeFor(eq.weapon_socket_R);
  const lType = typeFor(eq.weapon_socket_L);

  if (unitId === 'worker' && rPrefab && workerWeapons.has(rPrefab)) {
    return null;
  }

  const firstAttackForType = (tId) => {
    const def = tId ? typesMap[tId] : null;
    if (!def) return null;
    for (const a of def.grantsActions || []) {
      if (attackIds.has(a)) return a;
    }
    return null;
  };

  for (const tId of [lType, rType]) {
    if (tId && typesMap[tId]?.isRanged) {
      const rangedAtk = firstAttackForType(tId);
      if (rangedAtk) return rangedAtk;
    }
  }
  for (const tId of [rType, lType]) {
    const atk = firstAttackForType(tId);
    if (atk) return atk;
  }
  for (const tId of [rType, lType]) {
    if (tId && typesMap[tId]?.fallbackAttackClip) {
      return typesMap[tId].fallbackAttackClip;
    }
  }
  return null;
}

/** Which BASE clip does this unit attack with? (attack_slash / attack_thrust / shoot_bow / ...) */
export function getCombatBase(unitDef, faction, prefabs = null, weaponTypesData = null) {
  if (!unitDef) return 'attack_slash';
  const eqBase = getEquipmentCombatBase(
    unitDef.equipment,
    prefabs,
    unitDef.id || unitDef.baseHeroId || '',
    weaponTypesData
  );
  const skinOrUnitBase =
    baseOfClip(unitDef?.skins?.[faction]?.combatAnim) ||
    baseOfClip(unitDef?.combatAnim);
  if (eqBase) {
    if (skinOrUnitBase && skinOrUnitBase === eqBase) return skinOrUnitBase;
    return eqBase;
  }
  return skinOrUnitBase || 'attack_slash';
}

/** Which BASE clip does this unit move with? (walk / gallop / ...) */
export function getLocomotionBase(unitDef, faction) {
  if (unitDef?.isMounted) return 'gallop';
  return (
    baseOfClip(unitDef?.skins?.[faction]?.locomotionAnim) ||
    baseOfClip(unitDef?.locomotionAnim) ||
    'walk'
  );
}

export const resolveCombatClip = (data, unitId, faction) =>
  resolveClip(
    data,
    unitId,
    faction,
    getCombatBase(data?.units?.[unitId] || data?.heroes?.[unitId], faction, data?.prefabs, data?.weaponTypes || null)
  );

export const resolveLocomotionClip = (data, unitId, faction) =>
  resolveClip(data, unitId, faction, getLocomotionBase(data?.units?.[unitId] || data?.heroes?.[unitId], faction));

export const resolveIdleClip = (data, unitId, faction) =>
  resolveClip(data, unitId, faction, 'idle');
