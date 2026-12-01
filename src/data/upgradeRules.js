import { isIconData } from './iconData.js';
/**
 * Kings Lands — global upgrades (src/data/upgradeRules.js). Pure helpers shared by the lab, the HUD and the simulation.
 *
 * Definitions live in `buildings.json -> upgrades` (edited in the Units & Buildings lab):
 *   { id, name, effect, mode: 'levels' | 'toggle', levels: [{ valuePercent, cost, trainTicks, requiresBuildingLevel }] }
 *   - effect  : what the upgrade does in the simulation (UPGRADE_EFFECTS - the behaviour is code, the numbers are data)
 *   - levels  : a 'levels' upgrade can be bought once per level, in order; level N holds the TOTAL bonus at level N.
 *               a 'toggle' upgrade is bought once (one entry in `levels`).
 *   - requiresBuildingLevel : the level the researching building must have for this step
 * A building says which upgrades it researches with `building.upgrades: [upgradeId]`.
 * Upgrades are global per team: researching one in any building raises it for the whole army.
 */

export const UPGRADE_EFFECTS = Object.freeze({
  melee_attack: { label: 'Melee attack', valueLabel: 'Damage (%)', hint: 'Extra damage of units fighting up close.' },
  all_defense: { label: 'Defense', valueLabel: 'Armor (%)', hint: 'Extra armor of every unit.' },
  ranged_power: { label: 'Ranged power', valueLabel: 'Damage (%)', hint: 'Extra damage of arrows and other missiles.' },
  fire_arrows: { label: 'Fire arrows', valueLabel: 'Ignite chance (%)', hint: 'Every arrow becomes a fire arrow. The value is the chance a hit sets the target on fire (lowered by the unit\'s fire immunity).' }
});

export const UPGRADE_MAX_LEVELS = 8;
const ZERO_COST = Object.freeze({ coins: 0, wood: 0, stone: 0, iron: 0 });

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

export function normalizeCost(c) {
  return {
    coins: Math.max(0, num(c?.coins, 0) | 0),
    wood: Math.max(0, num(c?.wood, 0) | 0),
    stone: Math.max(0, num(c?.stone, 0) | 0),
    iron: Math.max(0, num(c?.iron, 0) | 0)
  };
}

export function newUpgradeLevel(prev = null) {
  return {
    valuePercent: prev ? num(prev.valuePercent, 10) + 10 : 10,
    cost: prev ? normalizeCost(prev.cost) : { ...ZERO_COST },
    trainTicks: Math.max(20, num(prev?.trainTicks, 200) | 0),
    requiresBuildingLevel: Math.max(1, num(prev?.requiresBuildingLevel, 1) | 0)
  };
}

export function normalizeUpgrades(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const u of list) {
    const id = typeof u?.id === 'string' ? u.id : '';
    if (!id || seen.has(id) || !UPGRADE_EFFECTS[u.effect]) continue;
    seen.add(id);
    const mode = u.mode === 'toggle' ? 'toggle' : 'levels';
    let levels = (Array.isArray(u.levels) ? u.levels : []).slice(0, mode === 'toggle' ? 1 : UPGRADE_MAX_LEVELS).map((l) => ({
      valuePercent: Math.max(0, num(l?.valuePercent, 0)),
      cost: normalizeCost(l?.cost),
      trainTicks: Math.max(20, num(l?.trainTicks, 200) | 0),
      requiresBuildingLevel: Math.max(1, Math.min(10, num(l?.requiresBuildingLevel, 1) | 0)),
      ...(isIconData(l?.icon) ? { icon: l.icon } : {})
    }));
    if (!levels.length) levels = [newUpgradeLevel()];
    out.push({ id, name: String(u.name || id), effect: u.effect, mode, levels, ...(isIconData(u.icon) ? { icon: u.icon } : {}) });
  }
  return out;
}

export function getUpgrade(upgrades, id) {
  return (upgrades || []).find((u) => u.id === id) || null;
}

/** Bonus in percent at `level` (0 = not researched). */
export function upgradeValuePercent(up, level) {
  const lv = Math.max(0, Math.min((level | 0), up?.levels?.length || 0));
  return lv > 0 ? Number(up.levels[lv - 1].valuePercent) || 0 : 0;
}

/** The step bought next ({ level, ...levelData }) or null when everything is researched. */
export function nextUpgradeStep(up, level) {
  const lv = Math.max(0, level | 0);
  const step = up?.levels?.[lv];
  return step ? { level: lv + 1, ...step } : null;
}

/** Picture for a step: the level's own icon, else the upgrade's, else null (the UI then falls back to the effect SVG). */
export function upgradeIcon(up, level) {
  const lv = Math.max(1, level | 0);
  return up?.levels?.[lv - 1]?.icon || up?.icon || null;
}

/** Upgrades this building researches (ids that still exist). */
export function buildingUpgrades(def, upgrades) {
  const ids = Array.isArray(def?.upgrades) ? def.upgrades : [];
  const out = [];
  for (const id of ids) {
    const up = getUpgrade(upgrades, id);
    if (up && !out.includes(up)) out.push(up);
  }
  return out;
}

/** 'maxed' | 'queued' | 'locked' (building level too low) | 'ready' */
export function upgradeStepState(up, level, buildingLevel, queuedLevel = 0) {
  const step = nextUpgradeStep(up, level);
  if (!step) return 'maxed';
  if ((queuedLevel | 0) >= step.level) return 'queued';
  if ((buildingLevel | 0) < step.requiresBuildingLevel) return 'locked';
  return 'ready';
}

/** Total bonus (permille, 1000 = +100%) of an effect for a team's levels `{ id: level }`. */
export function effectPermille(upgrades, teamLevels, effect) {
  let pm = 0;
  for (const up of upgrades || []) {
    if (up.effect !== effect) continue;
    pm += Math.round(upgradeValuePercent(up, teamLevels?.[up.id] | 0) * 10);
  }
  return pm;
}
