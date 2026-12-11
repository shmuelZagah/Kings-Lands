/**
 * Kings Lands — Fair-Play Economy, Base Construction & Counter-Recruitment Planner for Enemy AI
 * (src/sim/ai/aiEconomyPlanner.js)
 *
 * Strictly issues standard simulation commands (`GATHER_RESOURCE`, `PLACE_BUILDING`, `ASSIGN_BUILDERS`,
 * `QUEUE_PRODUCTION`) using only resources and terrain visible/explored in Team 2's Fog of War.
 * Balanced so the AI mines iron proactively and recruits a combined-arms army (Swordsmen, Spearmen,
 * Cavalry, Ballistas, and Archers) instead of spamming Archers when iron is low.
 */

import { unmetRequirements } from '../../data/buildingRules.js';
import { getCircleSlots, getAllowedSlotEntry } from '../../data/slotRules.js';
import { FX_ONE, fxHypot, fxRandomRange } from '../../core/fx.js';
import { CommandTypes } from '../../core/commandBus.js';
import { GathererState } from '../systems/economySystem.js';
import {
  resolveCompanyAbilities,
  resolveUnitTypeAbilities,
  isHqBuildingDef,
  isDropoffBuildingDef,
  hasHeroesMenuOption,
  resolveRaceBuildingByRole,
  resolveRaceHeroIds
} from '../../data/raceRuntimeRules.js';
import { companyCanBuild } from '../builderTraits.js';
import { simUnitStats, simUnitsVisuals, simWeaponTypes } from '../simConfig.js';

export const AiDoctrines = Object.freeze({
  BALANCED_COMMANDER: 'BALANCED_COMMANDER',
  RAIDER_CAVALRY: 'RAIDER_CAVALRY',
  RANGER_SIEGE: 'RANGER_SIEGE',
  IRON_VANGUARD: 'IRON_VANGUARD'
});

export class AiEconomyPlanner {
  constructor(team = 2, perception = null, slotSpec = null) {
    this.team = team | 0;
    this.perception = perception;
    this.slotIndex = slotSpec && slotSpec.slotIndex !== undefined ? slotSpec.slotIndex : null;
    this.race = slotSpec?.race || 'human';
    this.homeXFx = slotSpec && typeof slotSpec.x === 'number' ? Math.round(slotSpec.x * FX_ONE) : null;
    this.homeZFx = slotSpec && typeof slotSpec.z === 'number' ? Math.round(slotSpec.z * FX_ONE) : null;
    this._lastPlacementAttemptTick = -999;
    this.model = null;
  }

  setModel(model) {
    this.model = model || null;
  }

  _resolveTeamRace(gameState) {
    return gameState?.getTeamRace?.(this.team) || this.race || 'human';
  }

  findHomeBaseBuilding(gameState) {
    const cs = gameState.constructionSystem;
    if (!cs) return null;
    const unitUnits = simUnitStats()?.units;
    const visualsData = simUnitsVisuals();
    const weaponTypesData = simWeaponTypes();
    let best = null;
    let bestDist = 0x7fffffff;
    for (let i = 0; i < cs.sortedBuildingIds.length; i++) {
      const b = cs.buildings.get(cs.sortedBuildingIds[i]);
      if (!b || b.isDestroyed || b.hp <= 0 || b.team !== this.team) continue;
      if (!isHqBuildingDef(cs.buildingDefs?.[b.type], b.type, unitUnits, visualsData, weaponTypesData)) continue;
      if (this.slotIndex !== null && b.aiSlotIndex !== undefined && b.aiSlotIndex !== null) {
        if (b.aiSlotIndex === this.slotIndex) return b;
        continue;
      }
      if (this.homeXFx !== null && this.homeZFx !== null) {
        const d = fxHypot((b.xFx - this.homeXFx) | 0, (b.zFx - this.homeZFx) | 0);
        if (d < bestDist) {
          bestDist = d;
          best = b;
        }
      } else {
        return b;
      }
    }
    return best;
  }

  _isWorkerBusyBuilding(cs, wComp) {
    if (!wComp || !cs) return false;
    const buildQ = cs.workerBuildQueues.get(wComp.id);
    if (buildQ && buildQ.length > 0) {
      for (let i = 0; i < buildQ.length; i++) {
        const b = cs.buildings.get(buildQ[i]);
        if (b && !b.isDestroyed && b.hp > 0 && (!b.isCompleted || b.hp < b.maxHp)) {
          return true;
        }
      }
    }
    if (wComp.activeBuildTargetId > 0) {
      const b = cs.buildings.get(wComp.activeBuildTargetId);
      if (b && !b.isDestroyed && b.hp > 0 && (!b.isCompleted || b.hp < b.maxHp)) {
        return true;
      }
    }
    return false;
  }

  stepWorkerGathering(gameState, outCommands) {
    const eco = gameState.economySystem;
    const cs = gameState.constructionSystem;
    if (!eco || !cs) return;

    const homeBld = this.findHomeBaseBuilding(gameState);
    const baseCenterXFx = homeBld ? homeBld.xFx : 2048 * FX_ONE;
    const baseCenterZFx = homeBld ? homeBld.zFx : 2420 * FX_ONE;
    const worldSizeFx = gameState.worldSizeFx || 4096 * FX_ONE;

    const unitUnits = simUnitStats()?.units;
    const visualsData = simUnitsVisuals();
    const weaponTypesData = simWeaponTypes();
    const workerComps = [];
    for (const comp of gameState.companies.values()) {
      if (!comp || comp.team !== this.team || comp.memberIds.length === 0) {
        continue;
      }
      if (this.slotIndex !== null && comp.aiSlotIndex !== undefined && comp.aiSlotIndex !== this.slotIndex) {
        continue;
      }
      const ab = resolveCompanyAbilities(comp, unitUnits, visualsData, weaponTypesData);
      if (!ab.canMine) continue;
      workerComps.push({ comp, ab });
    }
    if (workerComps.length === 0) return;

    const ledger = eco.getTeamLedger(this.team);

    for (let i = 0; i < workerComps.length; i++) {
      const { comp: wComp, ab } = workerComps[i];
      if (this._isWorkerBusyBuilding(cs, wComp)) continue;

      const gatherTask = eco.companyGatherTasks.get(wComp.id);
      const isActivelyGathering =
        gatherTask &&
        gatherTask.state !== GathererState.IDLE &&
        (wComp.isWorking || wComp.isActivelyMoving());
      if (isActivelyGathering) continue;

      const allowedRes = Array.isArray(ab.miningResources) ? ab.miningResources : [];
      const canWood = allowedRes.includes('wood');
      const canMineRes = (r) => allowedRes.includes(r);

      // Prioritize iron alongside coins & wood, respecting the company's allowed mine resources.
      let wantWood = canWood && (ledger.wood < 200 || (i === 0 && ledger.wood < 340));
      let targetMineType = null;
      if (!wantWood) {
        if (canMineRes('iron') && ledger.iron < 160 && (i % 2 === 1 || ledger.coins >= 220)) targetMineType = 'iron';
        else if (canMineRes('coins') && ledger.coins < 280) targetMineType = 'coins';
        else if (canMineRes('stone') && ledger.stone < 140) targetMineType = 'stone';
        else if (canMineRes('iron') && ledger.iron < 220) targetMineType = 'iron';
        else {
          const choices = [];
          if (canWood) choices.push('wood', 'wood');
          if (canMineRes('coins')) choices.push('coins', 'coins');
          if (canMineRes('iron')) choices.push('iron', 'iron');
          if (canMineRes('stone')) choices.push('stone');
          if (choices.length > 0) {
            const pick = choices[fxRandomRange(gameState, 0, choices.length - 1)];
            if (pick === 'wood') wantWood = true;
            else targetMineType = pick;
          }
        }
      }

      let targetNode = null;
      if (!wantWood && allowedRes.some((r) => r !== 'wood')) {
        let bestDist = 0x7fffffff;
        for (let mIdx = 0; mIdx < eco.sortedMineIds.length; mIdx++) {
          const m = eco.mines.get(eco.sortedMineIds[mIdx]);
          if (!m || !canMineRes(m.resourceType)) continue;
          if (targetMineType && m.resourceType !== targetMineType) continue;
          if (this.perception && !this.perception.isWorldPointExplored(m.xFx, m.zFx, worldSizeFx)) {
            continue;
          }
          const d = fxHypot((m.xFx - wComp.anchorXFx) | 0, (m.zFx - wComp.anchorZFx) | 0);
          if (d < bestDist && d <= 260 * FX_ONE) {
            bestDist = d;
            targetNode = m;
          }
        }
        // Retry any allowed mine type if the specific preferred type wasn't nearby
        if (!targetNode && targetMineType) {
          for (let mIdx = 0; mIdx < eco.sortedMineIds.length; mIdx++) {
            const m = eco.mines.get(eco.sortedMineIds[mIdx]);
            if (!m || !canMineRes(m.resourceType)) continue;
            if (this.perception && !this.perception.isWorldPointExplored(m.xFx, m.zFx, worldSizeFx)) {
              continue;
            }
            const d = fxHypot((m.xFx - wComp.anchorXFx) | 0, (m.zFx - wComp.anchorZFx) | 0);
            if (d < bestDist && d <= 260 * FX_ONE) {
              bestDist = d;
              targetNode = m;
            }
          }
        }
      }

      if (!targetNode && canWood) {
        const tree = eco.findNearestGrownTree(baseCenterXFx, baseCenterZFx, 160 * FX_ONE);
        if (tree && (!this.perception || this.perception.isWorldPointExplored(tree.xFx, tree.zFx, worldSizeFx))) {
          targetNode = tree;
        }
      }

      if (targetNode) {
        outCommands.push({
          type: CommandTypes.GATHER_RESOURCE,
          payload: {
            team: this.team,
            workerCompanyIds: [wComp.id],
            xFx: targetNode.xFx,
            zFx: targetNode.zFx,
            queue: false,
            isRunning: false
          }
        });
      }
    }
  }

  findValidBuildingSpotFx(gameState, buildingType, centerXFx, centerZFx, minRadiusMeters = 18, maxRadiusMeters = 62) {
    const cs = gameState.constructionSystem;
    if (!cs) return null;
    const worldSizeFx = gameState.worldSizeFx || 4096 * FX_ONE;

    const anglesDeg = [0, 45, -45, 90, -90, 135, -135, 180, 22, -22, 67, -67, 112, -112, 157, -157];
    const rotOffset = fxRandomRange(gameState, 0, anglesDeg.length - 1);

    for (let rMeters = minRadiusMeters; rMeters <= maxRadiusMeters; rMeters += 7) {
      for (let a = 0; a < anglesDeg.length; a++) {
        const deg = anglesDeg[(a + rotOffset) % anglesDeg.length];
        const rad = (deg * Math.PI) / 180;
        const candXFx = (centerXFx + Math.round(Math.cos(rad) * rMeters * FX_ONE)) | 0;
        const candZFx = (centerZFx + Math.round(Math.sin(rad) * rMeters * FX_ONE)) | 0;

        if (this.perception && !this.perception.isWorldPointExplored(candXFx, candZFx, worldSizeFx)) {
          continue;
        }
        const check = cs.isPlacementValid(buildingType, candXFx, candZFx, this.team, true);
        if (check && check.valid) {
          return { xFx: candXFx, zFx: candZFx };
        }
      }
    }
    return null;
  }

  _cancelPendingGatherCommandForWorker(outCommands, workerCompanyId) {
    for (let i = outCommands.length - 1; i >= 0; i--) {
      const cmd = outCommands[i];
      if (
        cmd.type === CommandTypes.GATHER_RESOURCE &&
        Array.isArray(cmd.payload?.workerCompanyIds) &&
        cmd.payload.workerCompanyIds.includes(workerCompanyId)
      ) {
        outCommands.splice(i, 1);
      }
    }
  }

  stepBaseConstruction(gameState, doctrine, adaptiveWeights, outCommands) {
    const cs = gameState.constructionSystem;
    const eco = gameState.economySystem;
    if (!cs || !eco) return;

    const homeBld = this.findHomeBaseBuilding(gameState);
    if (!homeBld) return;

    const unitUnits = simUnitStats()?.units;
    const visualsData = simUnitsVisuals();
    const weaponTypesData = simWeaponTypes();
    const teamRace = this._resolveTeamRace(gameState);
    const workerComps = [];
    for (const comp of gameState.companies.values()) {
      if (
        comp &&
        comp.team === this.team &&
        comp.memberIds.length > 0 &&
        (this.slotIndex === null || comp.aiSlotIndex === undefined || comp.aiSlotIndex === this.slotIndex) &&
        resolveCompanyAbilities(comp, unitUnits, visualsData, weaponTypesData).canBuild
      ) {
        workerComps.push(comp);
      }
    }
    if (workerComps.length === 0) return;

    const teamBlds = [];
    const countsByType = {};
    const completedCountsByType = {};
    for (let i = 0; i < cs.sortedBuildingIds.length; i++) {
      const b = cs.buildings.get(cs.sortedBuildingIds[i]);
      if (!b || b.isDestroyed || b.team !== this.team) continue;
      teamBlds.push(b);
      if (b.hp > 0) {
        countsByType[b.type] = (countsByType[b.type] || 0) + 1;
        if (b.isCompleted) {
          completedCountsByType[b.type] = (completedCountsByType[b.type] || 0) + 1;
        }
      }
    }

    for (let i = 0; i < teamBlds.length; i++) {
      const b = teamBlds[i];
      if (b.hp <= 0) continue;
      const needsWork = !b.isCompleted || b.hp < ((b.maxHp * 85) / 100);
      if (!needsWork) continue;
      const bReqs = cs.buildingDefs?.[b.type]?.buildRequirements;
      const eligibleBuilders = workerComps.filter((wc) => companyCanBuild(wc, bReqs));
      if (eligibleBuilders.length === 0) continue;

      const hasAssignedWorker =
        (b.activeBuildersCount | 0) > 0 ||
        eligibleBuilders.some((wc) => {
          const q = cs.workerBuildQueues.get(wc.id) || [];
          return wc.activeBuildTargetId === b.id || q.includes(b.id);
        });

      if (!hasAssignedWorker) {
        const freeWorker = eligibleBuilders.find((wc) => !this._isWorkerBusyBuilding(cs, wc));
        const chosenBuilder = freeWorker || eligibleBuilders[0];
        const shouldQueue = !freeWorker;
        if (!shouldQueue) {
          this._cancelPendingGatherCommandForWorker(outCommands, chosenBuilder.id);
        }
        outCommands.push({
          type: CommandTypes.ASSIGN_BUILDERS,
          payload: {
            team: this.team,
            workerCompanyIds: [chosenBuilder.id],
            buildingId: b.id,
            queue: shouldQueue,
            isRunning: false
          }
        });
        return;
      }
    }

    if (gameState.tick - this._lastPlacementAttemptTick < 50) return;

    const freeBuilders = workerComps.filter((wc) => !this._isWorkerBusyBuilding(cs, wc));
    if (freeBuilders.length === 0) return;

    const underConstructionCount = teamBlds.filter(
      (b) => !b.isCompleted && b.hp > 0
    ).length;
    if (underConstructionCount >= workerComps.length) return;

    const ledger = eco.getTeamLedger(this.team);
    const popUsedTotal = (ledger.popUsed || 0) + (ledger.reservedPop || 0);
    const popCap = ledger.popCap || 60;

    const houseType = resolveRaceBuildingByRole(teamRace, cs.buildingDefs, 'house', unitUnits, visualsData, weaponTypesData);
    const barracksType = resolveRaceBuildingByRole(teamRace, cs.buildingDefs, 'barracks', unitUnits, visualsData, weaponTypesData);
    const rangeType = resolveRaceBuildingByRole(teamRace, cs.buildingDefs, 'archery_range', unitUnits, visualsData, weaponTypesData);
    const stablesType = resolveRaceBuildingByRole(teamRace, cs.buildingDefs, 'stables', unitUnits, visualsData, weaponTypesData);
    const siegeType = resolveRaceBuildingByRole(teamRace, cs.buildingDefs, 'siege_works', unitUnits, visualsData, weaponTypesData);
    const infirmaryType = resolveRaceBuildingByRole(teamRace, cs.buildingDefs, 'infirmary', unitUnits, visualsData, weaponTypesData);
    const bannerType = resolveRaceBuildingByRole(teamRace, cs.buildingDefs, 'banner_house', unitUnits, visualsData, weaponTypesData);

    const houseCnt = houseType ? (countsByType[houseType] || 0) : 0;
    const barracksCnt = barracksType ? (countsByType[barracksType] || 0) : 0;
    const rangeCnt = rangeType ? (countsByType[rangeType] || 0) : 0;
    const stablesCnt = stablesType ? (countsByType[stablesType] || 0) : 0;
    const siegeCnt = siegeType ? (countsByType[siegeType] || 0) : 0;
    const infirmaryCnt = infirmaryType ? (countsByType[infirmaryType] || 0) : 0;
    const bannerCnt = bannerType ? (countsByType[bannerType] || 0) : 0;
    const completedMilitaryCore =
      (barracksType ? (completedCountsByType[barracksType] || 0) : 0) +
      (rangeType ? (completedCountsByType[rangeType] || 0) : 0);

    let desiredType = null;
    if (houseType && !houseCnt) {
      desiredType = houseType;
    } else if (barracksType && !barracksCnt) {
      desiredType = barracksType;
    } else if (houseType && houseCnt < 2) {
      desiredType = houseType;
    } else if (rangeType && !rangeCnt) {
      desiredType = rangeType;
    } else if (houseType && houseCnt < 4 && popUsedTotal + 16 >= popCap) {
      desiredType = houseType;
    } else if (
      stablesType &&
      !stablesCnt &&
      (doctrine === AiDoctrines.RAIDER_CAVALRY || adaptiveWeights.cavalry >= 20 || gameState.tick >= 1200)
    ) {
      desiredType = stablesType;
    } else if (houseType && popUsedTotal + 20 >= popCap && houseCnt < 8) {
      desiredType = houseType;
    } else if (
      siegeType &&
      !siegeCnt &&
      (doctrine === AiDoctrines.RANGER_SIEGE ||
        (this.perception?.observedEnemyComposition?.towers || 0) >= 1 ||
        gameState.tick >= 1900)
    ) {
      desiredType = siegeType;
    } else if (infirmaryType && !infirmaryCnt && completedMilitaryCore >= 2) {
      desiredType = infirmaryType;
    } else if (bannerType && !bannerCnt && gameState.tick >= 2400) {
      desiredType = bannerType;
    } else if (houseType && houseCnt < 6 && ledger.coins >= 420 && ledger.wood >= 240) {
      desiredType = houseType;
    }

    if (!desiredType) return;
    const def = cs.buildingDefs[desiredType];
    if (!def || !eco.canAfford(this.team, def.cost, 'building')) return;
    const freeBuilder = freeBuilders.find((wc) => companyCanBuild(wc, def.buildRequirements));
    if (!freeBuilder) return;
    if (unmetRequirements(def, cs.buildings.values(), this.team, cs.buildingDefs).length) return;   // the AI waits until it owns what this building needs

    const spot = this.findValidBuildingSpotFx(gameState, desiredType, homeBld.xFx, homeBld.zFx, 20, 62);
    if (!spot) return;

    this._lastPlacementAttemptTick = gameState.tick;
    this._cancelPendingGatherCommandForWorker(outCommands, freeBuilder.id);
    outCommands.push({
      type: CommandTypes.PLACE_BUILDING,
      payload: {
        team: this.team,
        buildingType: desiredType,
        xFx: spot.xFx,
        zFx: spot.zFx,
        facingDir: 768,
        workerCompanyIds: [freeBuilder.id],
        queue: false
      }
    });
  }

  /**
   * Queues unit recruitment, Hero recruitment/revival, and bastion slot watchtowers using `QUEUE_PRODUCTION`.
   * Enforces combined-arms army diversity so the AI never spams only Archers!
   */
  stepUnitAndHeroProduction(gameState, doctrine, adaptiveWeights, outCommands) {
    const cs = gameState.constructionSystem;
    const eco = gameState.economySystem;
    if (!cs || !eco) return;

    const ledger = eco.getTeamLedger(this.team);
    const popUsedTotal = (ledger.popUsed || 0) + (ledger.reservedPop || 0);
    const popCap = ledger.popCap || 60;

    const unitUnits = simUnitStats()?.units;
    const visualsData = simUnitsVisuals();
    const weaponTypesData = simWeaponTypes();
    const teamRace = this._resolveTeamRace(gameState);
    let workerSquads = 0;
    let heroCount = 0;
    const ownSquadCounts = {
      swordsman: 0,
      spearman: 0,
      archer: 0,
      cavalry: 0,
      ballista: 0
    };

    for (const comp of gameState.companies.values()) {
      if (!comp || comp.team !== this.team || comp.memberIds.length === 0) continue;
      const compAb = resolveCompanyAbilities(comp, unitUnits, visualsData, weaponTypesData);
      if (compAb.canWork && !compAb.canFight) workerSquads++;
      else if (comp.isHero) heroCount++;
      else {
        const uStat = unitUnits?.[comp.unitType];
        if (ownSquadCounts[comp.unitType] !== undefined) {
          ownSquadCounts[comp.unitType]++;
        } else if (uStat?.isSiege) {
          ownSquadCounts.ballista++;
        } else if (uStat?.isMounted || uStat?.roleType === 'cavalry') {
          ownSquadCounts.cavalry++;
        } else if (compAb.canRanged || uStat?.isRanged || uStat?.roleType === 'ranged') {
          ownSquadCounts.archer++;
        } else if (uStat?.roleType === 'spearman' || uStat?.roleType === 'pikeman') {
          ownSquadCounts.spearman++;
        } else {
          ownSquadCounts.swordsman++;
        }
      }
    }

    const completedProdBlds = [];
    const freeBastionSlots = [];
    let completedMilitaryBlds = 0;
    let watchtowerCount = 0;
    let hasBarracksOrStables = false;
    const watchtowerType = resolveRaceBuildingByRole(teamRace, cs.buildingDefs, 'watchtower', unitUnits, visualsData, weaponTypesData) || 'watchtower';

    for (let i = 0; i < cs.sortedBuildingIds.length; i++) {
      const b = cs.buildings.get(cs.sortedBuildingIds[i]);
      if (!b || b.isDestroyed || b.team !== this.team) continue;
      if (b.type === watchtowerType && b.hp > 0) {
        watchtowerCount++;
      }
      if (b.isCompleted && b.hp > 0) {
        const hostDef = cs.buildingDefs?.[b.type];
        const circleSlots = getCircleSlots(hostDef);
        for (let s = 0; s < circleSlots.length; s++) {
          const sd = circleSlots[s];
          if (!getAllowedSlotEntry(hostDef, sd.id, watchtowerType)) continue;
          const cnt = Math.max(1, (sd.count | 0) || 1);
          for (let idx = 0; idx < cnt; idx++) {
            if (!cs.getSlotOccupantBuilding?.(b.id, sd.id, idx)) {
              freeBastionSlots.push({ hostBuildingId: b.id, slotId: sd.id, slotIndex: idx });
            }
          }
        }
        const hostOpts = Array.isArray(hostDef?.options) ? hostDef.options : [];
        const hasNonWorkerMilitaryUnits = hostOpts.some((o) => {
          if (!o || o.kind !== 'unit') return false;
          const ut = o.unitType || o.id;
          return resolveUnitTypeAbilities(ut, unitUnits, visualsData, 0, weaponTypesData).canFight;
        });
        const trainsFrontline = hostOpts.some((o) => {
          if (!o || o.kind !== 'unit') return false;
          const ut = o.unitType || o.id;
          const ust = unitUnits?.[ut];
          const uAb = resolveUnitTypeAbilities(ut, unitUnits, visualsData, 0, weaponTypesData);
          return uAb.canMelee && !uAb.canRanged && !ust?.isSiege;
        });
        if (b.type === 'barracks' || b.type === 'stables' || trainsFrontline) {
          hasBarracksOrStables = true;
        }
        if (
          b.type === 'barracks' ||
          b.type === 'archery_range' ||
          b.type === 'stables' ||
          b.type === 'siege_works' ||
          (hasNonWorkerMilitaryUnits && !isHqBuildingDef(hostDef, b.type, unitUnits, visualsData, weaponTypesData))
        ) {
          completedMilitaryBlds++;
        }
        if (b.productionQueue.length === 0) {
          completedProdBlds.push(b);
        }
      }
    }

    // 1. Ensure target worker companies (driven by learned model) for steady economy once popCap allows
    const targetWorkers = Math.max(2, Math.min(5, (this.model?.targetWorkers | 0) || 2));
    const effectiveTargetWorkers = completedMilitaryBlds >= 1 || ledger.coins >= 550 ? targetWorkers : 2;
    if (workerSquads < effectiveTargetWorkers && ledger.coins >= 360) {
      let workerProdBld = null;
      let workerOpt = null;
      for (let i = 0; i < completedProdBlds.length; i++) {
        const b = completedProdBlds[i];
        const bDef = cs.buildingDefs?.[b.type];
        if (!bDef || (!isDropoffBuildingDef(bDef, b.type) && !isHqBuildingDef(bDef, b.type, unitUnits, visualsData, weaponTypesData))) continue;
        const unitOpts = (bDef.options || []).filter((o) => o && (o.kind === 'unit' || o.kind === 'worker'));
        const foundOpt =
          unitOpts.find((o) => {
            const ab = resolveUnitTypeAbilities(o.unitType || o.id, unitUnits, visualsData, 'any', weaponTypesData);
            return ab.canWork && !ab.canFight;
          }) ||
          unitOpts.find((o) => resolveUnitTypeAbilities(o.unitType || o.id, unitUnits, visualsData, 'any', weaponTypesData).canWork);
        if (foundOpt) {
          workerProdBld = b;
          workerOpt = foundOpt;
          break;
        }
      }
      if (workerProdBld && workerOpt) {
        outCommands.push({
          type: CommandTypes.QUEUE_PRODUCTION,
          payload: { team: this.team, buildingId: workerProdBld.id, optionId: workerOpt.id }
        });
        return;
      }
    }

    // 2. Combined-arms diversity multipliers: prevent Archer over-production when Melee/Cavalry counts are lower!
    const totalFrontlineSquads = ownSquadCounts.swordsman + ownSquadCounts.spearman + ownSquadCounts.cavalry;
    const archerOverflow = ownSquadCounts.archer - Math.max(1, totalFrontlineSquads);

    const effectiveWeights = {
      swordsman: adaptiveWeights.swordsman + (ownSquadCounts.swordsman === 0 ? 22 : 0),
      spearman: adaptiveWeights.spearman + (ownSquadCounts.spearman === 0 ? 18 : 0),
      cavalry: adaptiveWeights.cavalry + (ownSquadCounts.cavalry === 0 ? 24 : 0),
      siege: adaptiveWeights.siege + (ownSquadCounts.ballista === 0 ? 12 : 0),
      archer:
        archerOverflow >= 1
          ? Math.max(3, Math.round(adaptiveWeights.archer * 0.15))
          : ownSquadCounts.archer >= 2
            ? Math.max(8, Math.round(adaptiveWeights.archer * 0.45))
            : adaptiveWeights.archer
    };

    const militaryCandidates = [];
    for (let i = 0; i < completedProdBlds.length; i++) {
      const b = completedProdBlds[i];
      const bLevel = b.level || 1;
      const def = cs.buildingDefs[b.type];
      if (!def || !Array.isArray(def.options)) continue;

      for (const opt of def.options) {
        if (opt.kind !== 'unit') continue;
        if ((opt.unlockLevel || 1) > bLevel) continue;
        const uType = opt.unitType || opt.id;
        const uAb = resolveUnitTypeAbilities(uType, unitUnits, visualsData, 0, weaponTypesData);
        if (!uAb.canFight) continue;
        const uStat = unitUnits?.[uType];
        let w = effectiveWeights.swordsman;
        let popCost = (uStat?.popCost | 0) > 0 ? (uStat.popCost | 0) : 20;
        if (uType === 'spearman' || uStat?.roleType === 'spearman' || uStat?.roleType === 'pikeman') {
          w = effectiveWeights.spearman;
          popCost = (uStat?.popCost | 0) > 0 ? (uStat.popCost | 0) : 20;
        } else if (uType === 'archer' || ((uAb.canRanged || uStat?.isRanged) && !uStat?.isMounted && !uStat?.isSiege)) {
          // If the AI already has >= 2 archer squads and has a Barracks/Stables waiting for a tiny bit more iron,
          // hold off on spending coins on yet another Archer squad so Frontline/Cavalry can be recruited!
          if (hasBarracksOrStables && archerOverflow >= 1 && ledger.coins < 360) {
            continue;
          }
          w = effectiveWeights.archer;
          popCost = (uStat?.popCost | 0) > 0 ? (uStat.popCost | 0) : 20;
        } else if (uType === 'cavalry' || uStat?.isMounted) {
          w = effectiveWeights.cavalry;
          popCost = (uStat?.popCost | 0) > 0 ? (uStat.popCost | 0) : 16;
        } else if (uType === 'ballista' || uStat?.isSiege) {
          w = effectiveWeights.siege;
          popCost = (uStat?.popCost | 0) > 0 ? (uStat.popCost | 0) : 3;
        }
        militaryCandidates.push({
          bld: b,
          optionId: opt.id,
          popCost,
          weight: w
        });
      }
    }

    if (militaryCandidates.length > 0) {
      const affordable = [];
      let totalWeight = 0;
      const needHouseReserve = popUsedTotal + 20 > popCap;
      for (let i = 0; i < militaryCandidates.length; i++) {
        const c = militaryCandidates[i];
        if (popUsedTotal + c.popCost > popCap && (!needHouseReserve || ledger.coins < 420 || ledger.wood < 220)) {
          continue;
        }
        const def = cs.buildingDefs[c.bld.type];
        const opt = def?.options?.find((o) => o.id === c.optionId);
        if (opt && eco.canAfford(this.team, opt.cost, 'unit', opt.id)) {
          const w = Math.max(3, c.weight | 0);
          affordable.push({ ...c, weight: w });
          totalWeight += w;
        }
      }

      if (affordable.length > 0 && totalWeight > 0) {
        const mistakeProb = this.model?.mistakeProbPermille | 0;
        let chosen = affordable[0];
        if (affordable.length > 1 && mistakeProb > 0 && (((Math.imul((gameState.tick | 0) + 17, 2654435761) ^ Math.imul((this.team | 0) + 3, 1013904223)) >>> 0) % 1000) < mistakeProb) {
          chosen = affordable[fxRandomRange(gameState, 0, affordable.length - 1)];
        } else {
          let roll = fxRandomRange(gameState, 0, totalWeight - 1);
          for (let i = 0; i < affordable.length; i++) {
            if (roll < affordable[i].weight) {
              chosen = affordable[i];
              break;
            }
            roll -= affordable[i].weight;
          }
        }

        outCommands.push({
          type: CommandTypes.QUEUE_PRODUCTION,
          payload: {
            team: this.team,
            buildingId: chosen.bld.id,
            optionId: chosen.optionId
          }
        });
        return;
      }
    }

    // 3. Recruit or revive a Hero at the HQ ONLY after building at least 1 military production structure
    if (
      heroCount === 0 &&
      completedMilitaryBlds >= 1 &&
      popUsedTotal + 1 <= popCap &&
      ledger.coins >= 520
    ) {
      const cit = completedProdBlds.find((b) => {
        const bDef = cs.buildingDefs?.[b.type];
        return isHqBuildingDef(bDef, b.type, unitUnits, visualsData, weaponTypesData) || hasHeroesMenuOption(bDef);
      });
      if (cit && gameState.heroSystem) {
        const heroIds = resolveRaceHeroIds(teamRace, gameState.heroSystem.heroesData?.heroes || {});
        if (heroIds.length > 0) {
          const pickIdx = fxRandomRange(gameState, 0, heroIds.length - 1);
          const hid = heroIds[pickIdx];
          const status = gameState.heroSystem.isHeroActiveOrQueued(gameState, this.team, hid);
          const hOpt = gameState.heroSystem.getHeroRecruitmentOption(hid, this.team);
          if (!status.active && !status.queued && hOpt && eco.canAfford(this.team, hOpt.cost, 'hero', hOpt.id)) {
            outCommands.push({
              type: CommandTypes.QUEUE_PRODUCTION,
              payload: { team: this.team, buildingId: cit.id, optionId: `hero:${hid}` }
            });
            return;
          }
        }
      }
    }

    // 4. Build at most 2 Watchtowers on free host add-on slots (e.g. HQ bastion ring)
    if (
      freeBastionSlots.length > 0 &&
      watchtowerCount < 2 &&
      completedMilitaryBlds >= 2 &&
      ledger.coins >= 650 &&
      ledger.stone >= 220 &&
      gameState.tick >= 2400 &&
      cs.buildingDefs?.[watchtowerType]
    ) {
      const slotTarget = freeBastionSlots[0];
      const wtReqs = cs.buildingDefs[watchtowerType].buildRequirements;
      const builders = [];
      for (const comp of gameState.companies.values()) {
        if (
          comp &&
          comp.team === this.team &&
          comp.memberIds.length > 0 &&
          (this.slotIndex === null || comp.aiSlotIndex === undefined || comp.aiSlotIndex === this.slotIndex) &&
          companyCanBuild(comp, wtReqs)
        ) {
          builders.push(comp);
        }
      }
      const chosenWorker = builders.find((wc) => !this._isWorkerBusyBuilding(cs, wc)) || builders[0];
      if (chosenWorker) {
        outCommands.push({
          type: CommandTypes.BUILD_IN_SLOT,
          payload: {
            team: this.team,
            hostBuildingId: slotTarget.hostBuildingId,
            slotId: slotTarget.slotId,
            slotIndex: slotTarget.slotIndex,
            buildingType: watchtowerType,
            workerCompanyIds: [chosenWorker.id]
          }
        });
      }
    }
  }
}
