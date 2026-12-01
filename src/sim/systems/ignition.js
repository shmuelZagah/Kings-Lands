/**
 * Fire immunity & ignition (src/sim/systems/ignition.js)
 *
 * A fire source has a BASE ignite chance (percent): a fire arrow uses the Fire-arrows upgrade value, spells/rushes use 100 unless their
 * data says `igniteChancePercent`. A unit's `fireImmunityPercent` (unit stats, 0-100) lowers it:
 *   chance = base x (100 - immunity) / 100      e.g. 20% base against 80% immunity -> 4%
 * The seeded rng is only consumed when the chance is strictly between 0 and 100, so a plain 100% source stays rng-neutral.
 */
import { fxRandomRange } from '../../core/fx.js';
import { simUnitStats } from '../simConfig.js';

export function fireImmunityPercent(ent) {
  const v = Number(simUnitStats()?.units?.[ent?.unitType]?.fireImmunityPercent);
  return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0;
}

/** Final ignite chance in permille (0..1000). */
export function ignitePermille(ent, basePercent = 100) {
  const base = Math.max(0, Math.min(100, Number(basePercent)));
  return Math.round(base * (100 - fireImmunityPercent(ent)) * 0.1);
}

/** Roll and, on success, set the burn (never shortens a longer burn). Returns true when the unit now burns from this hit. */
export function tryIgnite(gameState, ent, burnTicks, basePercent = 100) {
  const pm = ignitePermille(ent, basePercent);
  if (pm <= 0) return false;
  if (pm < 1000 && fxRandomRange(gameState, 0, 999) >= pm) return false;
  ent.burningTicks = Math.max(ent.burningTicks | 0, burnTicks | 0);
  return true;
}
