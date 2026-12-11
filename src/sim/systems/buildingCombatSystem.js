/**
 * Kings Lands — Phase 6: Building Turrets, Garrisoned Archers, Infirmary & Banner House Auras
 * (src/sim/systems/buildingCombatSystem.js)
 *
 * Implements:
 * 1. Fire points & garrisoned archers (range bonus + 'can shoot' are building data, see data/buildingRules.js).
 * 2. Banner House AoE Aura (`26m`): grants `isBuffed = true` / `hasBannerBuff = true` (+20% damage, +20% defense, morale regen).
 * 3. Infirmary AoE Healing & Squad Reinforcement (`22m`):
 *    - Requires company/units to be out of combat (`ticksSinceLastHit >= 60` / `ticksSinceLastCombat >= 60`, i.e., 3 seconds).
 *    - Step A (Heal Living): Restores HP to all living injured members of the company (`isHealing = true`).
 *    - Step B (Reinforce Dead Units at 50% Cost): Once all living members are at 100% HP, if `memberIds.length < maxMemberCount`,
 *      every 35 ticks (1.75s) deducts 50% of a single unit's resource cost and spawns 1 reinforced unit from the Infirmary door
 *      to rejoin the company's formation slots.
 * 4. Ammo Resupply: Archers out of combat near completed military/supply buildings replenish arrows.
 */

import { fireStatsAtLevel } from '../../data/buildingParts.js';
import { getAbility, abilityValue, abilityRadius, garrisonCanShoot, garrisonRangeBonusMeters } from '../../data/buildingRules.js';
import { FX_ONE, mulDiv, fxHypot, xorshift32, fxRandomRange } from '../../core/fx.js';
import { tryIgnite } from './ignition.js';
import { resolveCompanyAbilities, isHqBuildingDef } from '../../data/raceRuntimeRules.js';
import { simUnitStats, simUnitsVisuals, simWeaponTypes } from '../simConfig.js';


export class BuildingCombatSystem {
  constructor(constructionSystem) {
    this.cs = constructionSystem;
  }

  setTowerManualTarget(buildingId, targetEntityId, team = 1) {
    const b = this.cs.buildings.get(buildingId | 0);
    if (!b || b.team !== (team | 0) || !b.hasWatchtower) return false;
    b.manualTargetEntityId = targetEntityId | 0;
    return true;
  }

  _resolveActiveManualSquadMembers(gameState, b, maxRangeFx) {
    if (!b.manualTargetEntityId || b.manualTargetEntityId <= 0) return null;

    const entitiesMap = gameState.entities;
    const manualCand = entitiesMap.get(b.manualTargetEntityId);
    const manAllied = manualCand ? (gameState.areTeamsAllied ? gameState.areTeamsAllied(manualCand.team, b.team) : manualCand.team === b.team) : true;
    if (!manualCand || manAllied) {
      b.manualTargetEntityId = -1;
      return null;
    }

    const targetSquadIdx = manualCand.squadIndex | 0;
    const company = gameState.companies?.get(targetSquadIdx);
    const livingInRange = [];

    if (company && Array.isArray(company.memberIds)) {
      for (let i = 0; i < company.memberIds.length; i++) {
        const ent = entitiesMap.get(company.memberIds[i]);
        if (!ent || ent.hp <= 0 || ent.isGarrisoned) continue;
        const entAllied = gameState.areTeamsAllied ? gameState.areTeamsAllied(ent.team, b.team) : ent.team === b.team;
        if (entAllied) continue;
        const d = fxHypot((ent.x - b.xFx) | 0, (ent.z - b.zFx) | 0);
        if (d <= maxRangeFx) {
          livingInRange.push(ent);
        }
      }
    } else if (manualCand.hp > 0 && !manualCand.isGarrisoned) {
      const d = fxHypot((manualCand.x - b.xFx) | 0, (manualCand.z - b.zFx) | 0);
      if (d <= maxRangeFx) {
        livingInRange.push(manualCand);
      }
    }

    if (livingInRange.length === 0) {
      b.manualTargetEntityId = -1;
      return null;
    }

    if (manualCand.hp <= 0 || manualCand.isGarrisoned) {
      b.manualTargetEntityId = livingInRange[0].id;
    }

    return livingInRange;
  }

  _findClosestEnemyForTurret(gameState, b, rangeFx, maxLockRangeFx) {
    const entitiesMap = gameState.entities;

    const manualSquadMembers = this._resolveActiveManualSquadMembers(
      gameState,
      b,
      maxLockRangeFx
    );
    if (manualSquadMembers && manualSquadMembers.length > 0) {
      const pickIdx = xorshift32(gameState) % manualSquadMembers.length;
      return manualSquadMembers[pickIdx];
    }

    const nearbyIds = gameState.spatialHash.queryRadiusIds(b.xFx, b.zFx, rangeFx, entitiesMap);
    let targetEnemy = null;
    let bestDist = 0x7fffffff;

    for (let n = 0; n < nearbyIds.length; n++) {
      const enemy = entitiesMap.get(nearbyIds[n]);
      if (enemy && enemy.hp > 0 && !enemy.isGarrisoned && (gameState.areTeamsEnemy ? gameState.areTeamsEnemy(enemy.team, b.team) : enemy.team !== b.team)) {
        const d = fxHypot((enemy.x - b.xFx) | 0, (enemy.z - b.zFx) | 0);
        if (d < bestDist) {
          bestDist = d;
          targetEnemy = enemy;
        }
      }
    }

    return targetEnemy;
  }

  _pickDistributedTargetForGarrisonUnit(gameState, b, archerEnt, unitEffectiveRangeFx) {
    const entitiesMap = gameState.entities;

    const manualSquadMembers = this._resolveActiveManualSquadMembers(
      gameState,
      b,
      unitEffectiveRangeFx
    );
    if (manualSquadMembers && manualSquadMembers.length > 0) {
      if (archerEnt.targetEntityId > 0) {
        const kept = manualSquadMembers.find((m) => m.id === archerEnt.targetEntityId);
        if (kept) return kept;
      }
      manualSquadMembers.sort((a, bEnt) => a.id - bEnt.id);
      const chosen = manualSquadMembers[xorshift32(gameState) % manualSquadMembers.length];
      archerEnt.targetEntityId = chosen.id;
      return chosen;
    }

    if (archerEnt.targetEntityId > 0) {
      const personalTarget = entitiesMap.get(archerEnt.targetEntityId);
      if (
        personalTarget &&
        personalTarget.hp > 0 &&
        (gameState.areTeamsEnemy ? gameState.areTeamsEnemy(personalTarget.team, b.team) : personalTarget.team !== b.team) &&
        !personalTarget.isGarrisoned
      ) {
        const dPersonal = fxHypot(
          (personalTarget.x - b.xFx) | 0,
          (personalTarget.z - b.zFx) | 0
        );
        if (dPersonal <= unitEffectiveRangeFx) {
          return personalTarget;
        }
      }
      archerEnt.targetEntityId = -1;
    }

    const nearbyIds = gameState.spatialHash.queryRadiusIds(
      b.xFx,
      b.zFx,
      unitEffectiveRangeFx,
      entitiesMap
    );
    if (nearbyIds.length === 0) return null;

    const squadsInRange = new Map();
    const closestDistBySquad = new Map();

    for (let i = 0; i < nearbyIds.length; i++) {
      const enemy = entitiesMap.get(nearbyIds[i]);
      if (!enemy || enemy.hp <= 0 || enemy.isGarrisoned) continue;
      if (gameState.areTeamsAllied ? gameState.areTeamsAllied(enemy.team, b.team) : enemy.team === b.team) continue;

      const d = fxHypot((enemy.x - b.xFx) | 0, (enemy.z - b.zFx) | 0);
      if (d > unitEffectiveRangeFx) continue;

      const sqIdx = enemy.squadIndex | 0;
      let list = squadsInRange.get(sqIdx);
      if (!list) {
        list = [];
        squadsInRange.set(sqIdx, list);
        closestDistBySquad.set(sqIdx, d);
      } else if (d < closestDistBySquad.get(sqIdx)) {
        closestDistBySquad.set(sqIdx, d);
      }
      list.push(enemy);
    }

    if (squadsInRange.size === 0) return null;

    let bestSqIdx = -1;
    let bestSquadDist = 0x7fffffff;
    for (const [sqIdx, distFx] of closestDistBySquad.entries()) {
      if (distFx < bestSquadDist || (distFx === bestSquadDist && sqIdx < bestSqIdx)) {
        bestSquadDist = distFx;
        bestSqIdx = sqIdx;
      }
    }

    const targetMembers = squadsInRange.get(bestSqIdx);
    if (!targetMembers || targetMembers.length === 0) return null;

    targetMembers.sort((a, bEnt) => a.id - bEnt.id);
    const chosen = targetMembers[xorshift32(gameState) % targetMembers.length];
    archerEnt.targetEntityId = chosen.id;
    return chosen;
  }

  _stepGarrisonedArchers(gameState, b, AnimState, UnitTypeIndex, def) {
    if (!Array.isArray(b.garrisonCompanyIds) || b.garrisonCompanyIds.length === 0) return;
    const garrisonPoint = this.cs._activeStoredParts?.(b, 'garrison_point')[0] || null;

    const entitiesMap = gameState.entities;
    const companiesMap = gameState.companies;

    const uUnits = simUnitStats()?.units;
    const visData = simUnitsVisuals();
    const wtData = simWeaponTypes();

    for (let g = 0; g < b.garrisonCompanyIds.length; g++) {
      const gComp = companiesMap.get(b.garrisonCompanyIds[g]);
      if (!gComp) continue;
      const gAb = gComp.unitType
        ? resolveCompanyAbilities(gComp, uUnits, visData, wtData)
        : null;
      const canShootFromGarrison = gAb && (visData?.units?.[gComp.unitType] || gAb.weaponTypes?.length)
        ? Boolean(gAb.canRanged)
        : gComp.unitTypeIdx === UnitTypeIndex.archer;
      if (!canShootFromGarrison) continue;

      const prof = this.cs.movementSystem.getPhysicsProfile(gComp);

      for (let m = 0; m < gComp.memberIds.length; m++) {
        const archerEnt = entitiesMap.get(gComp.memberIds[m]);
        if (!archerEnt || archerEnt.hp <= 0 || !archerEnt.isGarrisoned) continue;

        const baseUnitRangeFx = (archerEnt.attackRangeFx || prof.attackRangeFx || 18432) | 0;
        const effectiveRangeFx = (baseUnitRangeFx + Math.round(garrisonRangeBonusMeters(def) * FX_ONE)) | 0;
        const baseUnitDamage = (archerEnt.damage || prof.damage || 5) | 0;
        const reloadMinTicks = (archerEnt.reloadMinTicks || prof.reloadMinTicks || 54) | 0;
        const reloadMaxTicks = (archerEnt.reloadMaxTicks || prof.reloadMaxTicks || 80) | 0;

        if (!archerEnt._garrisonTimerSynced) {
          archerEnt._garrisonTimerSynced = true;
          if ((archerEnt.actionCooldown | 0) <= 0) {
            archerEnt.actionCooldown = fxRandomRange(gameState, 12, reloadMaxTicks);
          }
        }

        if (archerEnt.actionCooldown > 0) {
          archerEnt.actionCooldown = (archerEnt.actionCooldown - 1) | 0;
          continue;
        }

        const targetEnemy = this._pickDistributedTargetForGarrisonUnit(
          gameState,
          b,
          archerEnt,
          effectiveRangeFx
        );
        if (!targetEnemy) {
          archerEnt.actionCooldown = fxRandomRange(gameState, 14, 34);
          continue;
        }

        // Team upgrades follow the archers into the building: ranged power, and fire arrows (every shot is a fire arrow).
        const upg = gameState.upgradeEffectsAll?.()?.[b.team] || null;
        const buffedDamage = archerEnt.isBuffed
          ? ((baseUnitDamage * ((archerEnt.buffAtkPermille | 0) || 1200)) / 1000) | 0
          : baseUnitDamage;
        const finalDamage = upg?.ranged_power ? mulDiv(buffedDamage, (1000 + upg.ranged_power) | 0, 1000) : buffedDamage;
        const fireIgnitePm = upg?.fire_arrows | 0;
        targetEnemy.hp = Math.max(0, (targetEnemy.hp - finalDamage) | 0);
        targetEnemy.ticksSinceLastHit = 0;
        if (targetEnemy.hp <= 0) {
          targetEnemy.animState = AnimState.DIE;
          archerEnt.targetEntityId = -1;
        }

        if (fireIgnitePm > 0 && targetEnemy.hp > 0) tryIgnite(gameState, targetEnemy, 60, fireIgnitePm / 10);
        archerEnt.actionCooldown = fxRandomRange(gameState, reloadMinTicks, reloadMaxTicks);

        const offsetSlot = ((archerEnt.id % 5) - 2) * 320;
        const offsetDepth = (((archerEnt.id >> 2) % 3) - 1) * 280;
        // Shot origin: the building's garrison shoot point (placed in the animation Studio) when it has one.
        let fromXFx = (b.xFx + offsetSlot) | 0;
        let fromYFx = (b.yFx + 7 * FX_ONE + 512) | 0;
        let fromZFx = (b.zFx + offsetDepth) | 0;
        if (garrisonPoint) {
          const o = this.cs._localOffsetToWorldFx(b, (Number(garrisonPoint.pos?.[0]) || 0) + offsetSlot / FX_ONE, (Number(garrisonPoint.pos?.[2]) || 0) + offsetDepth / FX_ONE);
          fromXFx = (b.xFx + o.dxFx) | 0;
          fromYFx = (b.yFx + Math.round((Number(garrisonPoint.pos?.[1]) || 0) * FX_ONE)) | 0;
          fromZFx = (b.zFx + o.dzFx) | 0;
        }

        gameState.pendingEvents.push({
          tick: gameState.tick,
          kind: 'TOWER_SHOT',
          fromXFx,
          fromYFx,
          fromZFx,
          toXFx: targetEnemy.x,
          toYFx: (targetEnemy.y + FX_ONE) | 0,
          toZFx: targetEnemy.z,
          isBallista: false,
          isFireArrow: gComp.ammoType === 'FIRE_ARROW' || fireIgnitePm > 0,
          extraArrows: 0
        });
      }
    }
  }

  _stepInfirmaryAuraAndReinforcement(gameState, b, def, AnimState, UnitTypeIndex, ability) {
    const entitiesMap = gameState.entities;
    const companiesMap = gameState.companies;
    const healRadiusFx = Math.round(abilityRadius(def) * FX_ONE) | 0;
    const healStep = Math.max(1, abilityValue(ability, 'healPerTick') | 0);
    const isHealPulseTick = gameState.tick % Math.max(1, abilityValue(ability, 'healPulseIntervalTicks') | 0) === 0;
    const outOfCombatTicks = Math.round(abilityValue(ability, 'outOfCombatDelaySec') * 20) | 0;
    const reinforceInterval = Math.max(10, abilityValue(ability, 'reinforceIntervalTicks') | 0);

    const nearbyIds = gameState.spatialHash.queryRadiusIds(
      b.xFx,
      b.zFx,
      healRadiusFx,
      entitiesMap
    );

    const companiesInAura = new Set();

    for (let n = 0; n < nearbyIds.length; n++) {
      const ally = entitiesMap.get(nearbyIds[n]);
      if (!ally || ally.hp <= 0 || ally.team !== b.team || ally.isGarrisoned) continue;

      const comp = companiesMap?.get(ally.squadIndex);
      const isOutOfCombat =
        (ally.ticksSinceLastHit ?? 999) >= outOfCombatTicks &&
        (!comp || (comp.ticksSinceLastCombat ?? 999) >= outOfCombatTicks);

      if (!isOutOfCombat) continue;

      if (comp) {
        companiesInAura.add(comp.id);
      }

      if (ally.hp < ally.maxHp) {
        ally.isHealing = true;
        if (comp) comp.isHealing = true;
        if (isHealPulseTick) {
          ally.hp = Math.min(ally.maxHp, (ally.hp + healStep) | 0);
        }
      }
    }

    // Step B: Reinforce fallen soldiers at 50% single-unit cost once all living members are at 100% HP
    const unitUnits = simUnitStats()?.units;
    const visualsData = simUnitsVisuals();
    const weaponTypesData = simWeaponTypes();
    for (const cid of companiesInAura) {
      const comp = companiesMap.get(cid);
      if (!comp || comp.isBroken || comp.garrisonedBuildingId > 0) {
        continue;
      }
      const compAb = resolveCompanyAbilities(comp, unitUnits, visualsData, weaponTypesData);
      const hasWeaponAb = Boolean(visualsData?.units?.[comp.unitType] || compAb.weaponTypes?.length);
      if (hasWeaponAb ? !compAb.canFight : false) {
        continue;
      }

      comp.syncCasualtiesAndPromoteRear(entitiesMap);
      const currentCount = comp.memberIds.length;
      const maxCount = comp.maxMemberCount | 0;
      if (currentCount <= 0 || currentCount >= maxCount) {
        comp.reinforceTickTimer = 0;
        continue;
      }

      let allLivingFullHp = true;
      for (let m = 0; m < comp.memberIds.length; m++) {
        const member = entitiesMap.get(comp.memberIds[m]);
        if (member && member.hp > 0 && member.hp < member.maxHp) {
          allLivingFullHp = false;
          break;
        }
      }

      if (!allLivingFullHp) {
        comp.reinforceTickTimer = 0;
        continue;
      }

      comp.isHealing = true;
      for (let m = 0; m < comp.memberIds.length; m++) {
        const member = entitiesMap.get(comp.memberIds[m]);
        if (member && member.hp > 0) {
          member.isHealing = true;
        }
      }

      comp.reinforceTickTimer = ((comp.reinforceTickTimer | 0) + 1) | 0;
      const reinfInterval = reinforceInterval;
      if (comp.reinforceTickTimer >= reinfInterval) {
        if (!this.cs.productionSystem.hasPopulationRoomFor(gameState, b.team, 1)) {
          comp.reinforceTickTimer = (reinforceInterval - 1) | 0;
          continue;
        }
        comp.reinforceTickTimer = 0;
        // Replacing fallen soldiers is free: the healing house gives them back, nothing is charged.
        this.cs.productionSystem.spawnSingleReinforcedUnitFromBuilding(
          gameState,
          b,
          comp,
          UnitTypeIndex,
          AnimState
        );
      }
    }
  }

  _stepBannerHouseAura(gameState, b, def, ability) {
    const entitiesMap = gameState.entities;
    const companiesMap = gameState.companies;
    const buffRadiusFx = Math.round(abilityRadius(def) * FX_ONE) | 0;
    const atkPct = abilityValue(ability, 'attackPercent');
    const defPct = abilityValue(ability, 'defensePercent');
    const rangePct = abilityValue(ability, 'rangePercent');

    const nearbyIds = gameState.spatialHash.queryRadiusIds(
      b.xFx,
      b.zFx,
      buffRadiusFx,
      entitiesMap
    );
    for (let n = 0; n < nearbyIds.length; n++) {
      const ally = entitiesMap.get(nearbyIds[n]);
      if (ally && ally.hp > 0 && ally.team === b.team && !ally.isGarrisoned) {
        ally.isBuffed = true;
        // Percent -> permille; the strongest building wins when auras overlap.
        ally.buffAtkPermille = Math.max(ally.buffAtkPermille | 0, 1000 + Math.round(atkPct * 10));
        ally.buffDefPermille = Math.max(ally.buffDefPermille | 0, 1000 + Math.round(defPct * 10));
        ally.buffRangePermille = Math.max(ally.buffRangePermille | 0, 1000 + Math.round(rangePct * 10));
        const comp = companiesMap?.get(ally.squadIndex);
        if (comp) {
          comp.hasBannerBuff = true;
        }
      }
    }
  }

  _stepSupplyAmmoResupply(gameState, b) {
    const bDef = this.cs.buildingDefs?.[b.type];
    const isAmmoSupplyBuilding =
      isHqBuildingDef(bDef, b.type, simUnitStats()?.units) ||
      b.type === 'archery_range' ||
      b.type === 'watchtower' ||
      b.type === 'ballista_tower' ||
      Boolean(b.hasWatchtower);

    if (!isAmmoSupplyBuilding) {
      return;
    }
    if (gameState.tick % 20 !== 0) return;

    const entitiesMap = gameState.entities;
    const companiesMap = gameState.companies;

    // 1. Replenish ammo for archers garrisoned inside this watchtower/building
    if (Array.isArray(b.garrisonedCompanyIds) && companiesMap) {
      for (let g = 0; g < b.garrisonedCompanyIds.length; g++) {
        const comp = companiesMap.get(b.garrisonedCompanyIds[g]);
        if (!comp) continue;
        for (let m = 0; m < comp.memberIds.length; m++) {
          const ent = entitiesMap.get(comp.memberIds[m]);
          if (ent && ent.hp > 0 && (ent.maxAmmo | 0) > 0 && (ent.ammo | 0) < (ent.maxAmmo | 0)) {
            ent.ammo = Math.min(ent.maxAmmo | 0, ((ent.ammo | 0) + 3) | 0);
          }
        }
      }
    }

    // 2. Replenish ammo for friendly archers standing within 22m of Citadel, Archery Range, or Watchtower
    const resupplyRadiusFx = 22 * FX_ONE;
    const nearbyIds = gameState.spatialHash.queryRadiusIds(
      b.xFx,
      b.zFx,
      resupplyRadiusFx,
      entitiesMap
    );

    for (let n = 0; n < nearbyIds.length; n++) {
      const ally = entitiesMap.get(nearbyIds[n]);
      if (
        ally &&
        ally.hp > 0 &&
        ally.team === b.team &&
        (ally.maxAmmo | 0) > 0 &&
        (ally.ammo | 0) < (ally.maxAmmo | 0) &&
        (ally.ticksSinceLastHit ?? 999) >= 30
      ) {
        ally.ammo = Math.min(ally.maxAmmo | 0, ((ally.ammo | 0) + 2) | 0);
      }
    }
  }

  /** Damage of one turret volley on `targetEnemy` (and distinct members of its squad). Same rules as the legacy tower shot. */
  _applyTurretVolley(gameState, b, targetEnemy, baseDamage, volleyCount, maxLockRangeFx, AnimState) {
    const entitiesMap = gameState.entities;
    const targetComp = gameState.companies?.get(targetEnemy.squadIndex);
    const maxHits = targetEnemy.isHero || targetEnemy.unitTypeIdx === 5 || (targetComp && targetComp.memberIds.length <= 1) ? 1 : volleyCount;
    for (let v = 0; v < maxHits; v++) {
      let victim = targetEnemy;
      if (v > 0 && targetComp && targetComp.memberIds.length > 0) {
        const candId = targetComp.memberIds[(gameState.tick + v * 3) % targetComp.memberIds.length];
        const candEnt = entitiesMap.get(candId);
        if (candEnt && candEnt.hp > 0 && !candEnt.isGarrisoned) {
          const dCand = fxHypot((candEnt.x - b.xFx) | 0, (candEnt.z - b.zFx) | 0);
          if (dCand <= maxLockRangeFx) victim = candEnt;
        }
      }
      if (victim && victim.hp > 0) {
        const isHeroVictim = Boolean(victim.isHero || victim.unitTypeIdx === 5);
        const armorPct = isHeroVictim ? Math.max(0, Math.min(80, (victim.armor ?? 15) | 0)) : 0;
        const dmg = isHeroVictim ? Math.max(4, Math.round((baseDamage * 0.55 * (100 - armorPct)) / 100)) : baseDamage;
        victim.hp = Math.max(0, (victim.hp - dmg) | 0);
        victim.ticksSinceLastHit = 0;
        if (targetComp) targetComp.ticksSinceLastCombat = 0;
        if (victim.hp <= 0) victim.animState = AnimState.DIE;
      }
    }
  }

  stepBuildingTurretAndAuras(gameState, b, AnimState, UnitTypeIndex = { archer: 3 }) {
    const def = this.cs.buildingDefs[b.type];
    // 1. Fire points (the only way a building shoots) - see src/data/buildingParts.js
    const firePoints = this.cs._activeStoredParts?.(b, 'fire_point') || [];
    {
      if (!b.fireCooldowns) b.fireCooldowns = {};
      for (const fp of firePoints) {
        const st = fireStatsAtLevel(fp, b.level | 0 || 1);
        const cd = b.fireCooldowns[fp.id] | 0;
        if (cd > 0) { b.fireCooldowns[fp.id] = (cd - 1) | 0; continue; }
        const rangeFx = ((st.range | 0) * FX_ONE) | 0;
        const lockFx = (rangeFx + Math.round((st.elevationRangeBonus || 0) * FX_ONE)) | 0;
        const target = this._findClosestEnemyForTurret(gameState, b, rangeFx, lockFx);
        if (!target) continue;
        const volley = Math.max(1, st.volleyCount | 0);
        this._applyTurretVolley(gameState, b, target, st.damage | 0, volley, lockFx, AnimState);
        b.fireCooldowns[fp.id] = fxRandomRange(gameState, Math.max(1, st.reloadMinTicks | 0), Math.max(1, st.reloadMaxTicks | 0));
        const off = this.cs._localOffsetToWorldFx(b, fp.pos?.[0], fp.pos?.[2]);
        gameState.pendingEvents.push({
          tick: gameState.tick, kind: 'TOWER_SHOT',
          fromXFx: (b.xFx + off.dxFx) | 0, fromYFx: (b.yFx + Math.round((Number(fp.pos?.[1]) || 0) * FX_ONE)) | 0, fromZFx: (b.zFx + off.dzFx) | 0,
          toXFx: target.x, toYFx: (target.y + FX_ONE) | 0, toZFx: target.z,
          isBallista: b.type === 'ballista_tower', extraArrows: Math.max(0, volley - 1)
        });
      }
    }

    // 2. Individual Garrisoned Archers (unless the building says nobody shoots from inside)
    if (garrisonCanShoot(def)) this._stepGarrisonedArchers(gameState, b, AnimState, UnitTypeIndex, def);

    // 3. Area abilities (data: building.abilities) - healing + squad reinforcement, battle boost
    const healAbility = getAbility(def, 'heal_aura');
    if (healAbility) this._stepInfirmaryAuraAndReinforcement(gameState, b, def, AnimState, UnitTypeIndex, healAbility);
    const buffAbility = getAbility(def, 'buff_aura');
    if (buffAbility) this._stepBannerHouseAura(gameState, b, def, buffAbility);

    // 5. Ammo Resupply at Military/Supply Buildings
    this._stepSupplyAmmoResupply(gameState, b);
  }
}
