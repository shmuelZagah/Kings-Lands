/**
 * Kings Lands — Units & Buildings Lab State Manager
 * (src/tools/units_buildings/unitsBuildingsStateManager.js)
 *
 * Thin state manager backed 100% by `dataRegistry` (`src/data/dataRegistry.js`):
 *  - Zero direct `.json` imports and zero `localStorage` reads/writes.
 *  - Base character templates are derived dynamically from `dataRegistry.getBases()`.
 *  - All saves validate cross-references inside `dataRegistry` before committing.
 */

import { dataRegistry, DEFAULT_BASE_CHAR_ID, resolveBaseCharId } from '../../data/dataRegistry.js';
import { computeCapabilitiesForLoadout } from '../../sim/combatCapabilitiesRegistry.js';
import { StudioStateManager } from '../studio/studioStateManager.js';
import {
  MAIN_LOADOUT,
  HAND_SOCKETS,
  heldItems,
  loadoutsOf,
  asLoadout,
  restow,
  weaponTypeOf,
  weaponTypeDefOf,
  resolveWeaponTypeId,
  resolveWeaponFeatures,
  migrateWeaponTypeDef,
  setWeaponTypeFeature,
  syncWeaponTypeDerivedFields
} from '../studio/weaponRules.js';
import { getEquipmentCombatBase } from '../studio/clipResolver.js';
import { downloadBytes } from '../studio/portraitRenderer.js';
import { listStudioBaseChoices, removeUnitAcrossLabs, isNonCombatBaseOrMountVisual } from '../labSync.js';

export function getBaseCharacterTemplates(race = null) {
  return dataRegistry.getBases(race);
}

export const MOUNT_TYPES = Object.freeze([
  { id: 'none', label: 'None (On Foot)' },
  { id: 'human_horse', label: 'Warhorse (human_horse)' },
  { id: 'katiler_wolf', label: 'Dire Wolf (katiler_wolf)' },
  { id: 'war_chameleon', label: 'War Chameleon (sisnat_chameleon)' }
]);

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

const GEAR_REFERENCE_BASE = Object.freeze({ human: 'human_base_1' });
const NON_BODY_SOCKET_RE = /^(weapon_socket|stow_|cape_|quiver_|arrow_|bowstring)/;

function restWorldPos(tree, name, acc = [0, 0, 0]) {
  for (const [k, n] of Object.entries(tree || {})) {
    const p = Array.isArray(n?.pos) ? n.pos : [0, 0, 0];
    const here = [acc[0] + (p[0] || 0), acc[1] + (p[1] || 0), acc[2] + (p[2] || 0)];
    if (k === name) return here;
    const r = restWorldPos(n?.children, name, here);
    if (r) return r;
  }
  return null;
}

function collectNodeNames(tree, out = new Set()) {
  for (const [k, n] of Object.entries(tree || {})) {
    out.add(k);
    collectNodeNames(n?.children, out);
  }
  return out;
}

function findHierarchyNode(tree, name) {
  for (const [k, n] of Object.entries(tree || {})) {
    if (k === name) return n;
    const r = findHierarchyNode(n?.children, name);
    if (r) return r;
  }
  return null;
}

function gearShift(fromHier, toHier, slot) {
  const a = restWorldPos(fromHier, slot);
  const b = restWorldPos(toHier, slot);
  if (!a || !b) return null;
  const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  if (slot === 'torso' || slot === 'pelvis') {
    const d = sub(a, b);
    const ha = restWorldPos(fromHier, 'head');
    const hb = restWorldPos(toHier, 'head');
    if (slot === 'torso' && ha && hb) {
      const neckAligned = (hb[1] - b[1]) - (ha[1] - a[1]);
      d[1] = (d[1] + neckAligned) / 2;
    }
    return d;
  }
  if (/^foot_/.test(slot)) return [0, a[1] - b[1], 0];
  return [0, 0, 0];
}

function realignWornGear(unitVis, fromHier, toHier) {
  if (!unitVis || !fromHier || !toHier) return 0;
  const maps = [unitVis.equipment, ...Object.values(unitVis.loadouts || {}).map((l) => l?.equipment)];
  let moved = 0;
  for (const eq of maps) {
    for (const [sock, cfg] of Object.entries(eq || {})) {
      if (!cfg || cfg.auto || NON_BODY_SOCKET_RE.test(sock)) continue;
      const d = gearShift(fromHier, toHier, sock);
      if (!d || Math.hypot(d[0], d[1], d[2]) < 1e-6) continue;
      const g = Array.isArray(cfg.gripOffset) ? cfg.gripOffset : [0, 0, 0];
      cfg.gripOffset = [0, 1, 2].map((i) => +((g[i] || 0) + d[i]).toFixed(4));
      moved++;
    }
  }
  return moved;
}

/**
 * Determines which formations are naturally eligible for a unit given its mount state and equipped weapons
 * across its loadouts, and returns both the eligible list and the user-enabled `allowedFormations`.
 */
export function computeEligibleFormationsForUnit(
  unitStatDef,
  unitVisualDef,
  visualsData,
  formationRules = null,
  weaponTypesData = null
) {
  const wtData = weaponTypesData || visualsData?.weaponTypes || dataRegistry.getWeaponTypesData();
  const lds = unitVisualDef ? loadoutsOf(unitVisualDef) : [{ id: MAIN_LOADOUT }];
  const byId = new Map();
  const order = [];

  for (const ld of lds) {
    const caps = computeCapabilitiesForLoadout(
      unitStatDef,
      unitVisualDef,
      visualsData,
      ld.id,
      formationRules,
      wtData
    );
    for (const f of caps.formations) {
      if (!byId.has(f.id)) {
        byId.set(f.id, { ...f });
        order.push(f.id);
      } else {
        const cur = byId.get(f.id);
        cur.eligible = cur.eligible || f.eligible;
        cur.enabled = cur.enabled || f.enabled;
      }
    }
  }

  return order.map((id) => byId.get(id));
}

export class UnitsBuildingsStateManager {
  constructor({ onStatus = null, studioStateManager = null } = {}) {
    this.onStatus = onStatus;
    this.studioStateManager =
      studioStateManager ||
      new StudioStateManager({
        onStatus: (s, m) => this.onStatus?.(s, m)
      });
    this._saveTimer = null;
    this._isSavingAll = false;

    this._reloadFromRegistry();

    this._unsubRegistry = dataRegistry.subscribe(() => {
      if (this._isSavingAll) return;
      // Unsaved local edits are written first (three-way merge, they never overwrite what another lab saved), then we reload.
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
        this.saveAll();
        return;
      }
      this._reloadFromRegistry();
    });
  }

  _reloadFromRegistry() {
    this.unitStatsData = dataRegistry.getUnitStats();
    this.buildingsData = dataRegistry.getBuildings();
    this.buildingVisualsData = dataRegistry.getBuildingVisuals();
    this.unitsVisualsData = dataRegistry.getUnitsVisuals();
    this.weaponTypesData = dataRegistry.getWeaponTypesData();
    this.linearStructuresData = dataRegistry.getLinearStructures();

    const heroPrefabs = dataRegistry.getHeroesData()?.prefabs;
    this.heroesData = dataRegistry.getHeroesData();
    if (heroPrefabs && this.unitsVisualsData?.prefabs) {
      this.unitsVisualsData.prefabs = {
        ...heroPrefabs,
        ...this.unitsVisualsData.prefabs
      };
      dataRegistry.markClean(this.unitsVisualsData); // the hero-prefab view is not a local edit
    }

    if (this.studioStateManager && !this.studioStateManager._dirty) {
      this.studioStateManager.data = this.unitsVisualsData;
    }
  }

  _buildDireWolfMountHierarchy() {
    const baselineUnits = dataRegistry.getBaselineSnapshot().unitsVisuals;
    const wolfTorso = deepClone(
      baselineUnits?.units?.katiler_wolf?.hierarchy?.torso ||
      this.unitsVisualsData?.units?.katiler_wolf?.hierarchy?.torso
    );
    if (!wolfTorso) {
      return deepClone(baselineUnits.units.cavalry.mountHierarchy);
    }
    const ch = wolfTorso.children || {};
    const mountChildren = {};
    if (ch.neck) {
      const mHead = deepClone(ch.neck);
      if (mHead.children?.head) {
        mHead.children.mount_skull = mHead.children.head;
        delete mHead.children.head;
      }
      mountChildren.mount_head = mHead;
    }
    if (ch.tail) {
      mountChildren.mount_tail = deepClone(ch.tail);
    }
    const legMap = [
      ['front_leg_L', 'mount_leg_FL', 'front_shin_L', 'mount_shin_FL', 'front_paw_L', 'mount_hoof_FL'],
      ['front_leg_R', 'mount_leg_FR', 'front_shin_R', 'mount_shin_FR', 'front_paw_R', 'mount_hoof_FR'],
      ['back_leg_L', 'mount_leg_BL', 'back_shin_L', 'mount_shin_BL', 'back_paw_L', 'mount_hoof_BL'],
      ['back_leg_R', 'mount_leg_BR', 'back_shin_R', 'mount_shin_BR', 'back_paw_R', 'mount_hoof_BR']
    ];
    for (const [srcLeg, dstLeg, srcShin, dstShin, srcPaw, dstPaw] of legMap) {
      if (ch[srcLeg]) {
        const legNode = deepClone(ch[srcLeg]);
        if (legNode.children?.[srcShin]) {
          const shinNode = legNode.children[srcShin];
          delete legNode.children[srcShin];
          if (shinNode.children?.[srcPaw]) {
            shinNode.children[dstPaw] = shinNode.children[srcPaw];
            delete shinNode.children[srcPaw];
          }
          legNode.children[dstShin] = shinNode;
        }
        mountChildren[dstLeg] = legNode;
      }
    }
    return {
      mount_torso: {
        pos: wolfTorso.pos || [0, 1.05, 0],
        rot: wolfTorso.rot || [0, 0, 0],
        meshes: wolfTorso.meshes || [],
        children: mountChildren
      }
    };
  }

  setUnitMount(unitId, mountType = 'none', { save = true } = {}) {
    const uStat = this.unitStatsData.units?.[unitId];
    const uVis = this.unitsVisualsData.units?.[unitId];
    if (!uStat || !uVis) return false;

    const baseline = dataRegistry.getBaselineSnapshot();
    const baselineUnits = baseline.unitsVisuals;
    const baselineHeroes = baseline.heroes;

    const cleanMount = MOUNT_TYPES.some((m) => m.id === mountType) ? mountType : 'none';
    uStat.mountType = cleanMount;
    uStat.isMounted = cleanMount !== 'none';
    uVis.isMounted = cleanMount !== 'none';
    uVis._gearConfiguredInLab = true;

    if (cleanMount === 'none') {
      delete uVis.mountHierarchy;
      uVis.locomotionAnim = 'walk';
      if (uVis.skins) {
        for (const sk of Object.values(uVis.skins)) {
          if (sk && typeof sk === 'object') delete sk.locomotionAnim;
        }
      }
      const standId = this._standSkeletonId(unitId);
      const standPelvis =
        baselineUnits.units?.[standId]?.hierarchy?.pelvis ||
        this.unitsVisualsData.units?.[standId]?.hierarchy?.pelvis ||
        baselineUnits.units?.[DEFAULT_BASE_CHAR_ID]?.hierarchy?.pelvis;
      if (uVis.hierarchy?.pelvis) {
        uVis.hierarchy.pelvis.pos = standPelvis?.pos ? deepClone(standPelvis.pos) : [0, 0.92, 0];
      }
      if (standPelvis && uVis.hierarchy?.pelvis?.children) {
        if (standPelvis.children?.leg_L && uVis.hierarchy.pelvis.children.leg_L) {
          uVis.hierarchy.pelvis.children.leg_L.pos = deepClone(standPelvis.children.leg_L.pos);
          uVis.hierarchy.pelvis.children.leg_L.rot = [0, 0, 0];
          if (uVis.hierarchy.pelvis.children.leg_L.children?.shin_L) {
            uVis.hierarchy.pelvis.children.leg_L.children.shin_L.rot = [0, 0, 0];
          }
        }
        if (standPelvis.children?.leg_R && uVis.hierarchy.pelvis.children.leg_R) {
          uVis.hierarchy.pelvis.children.leg_R.pos = deepClone(standPelvis.children.leg_R.pos);
          uVis.hierarchy.pelvis.children.leg_R.rot = [0, 0, 0];
          if (uVis.hierarchy.pelvis.children.leg_R.children?.shin_R) {
            uVis.hierarchy.pelvis.children.leg_R.children.shin_R.rot = [0, 0, 0];
          }
        }
      }
      if (uVis.restPoses) {
        delete uVis.restPoses.leg_L;
        delete uVis.restPoses.leg_R;
        delete uVis.restPoses.shin_L;
        delete uVis.restPoses.shin_R;
      }
    } else {
      uVis.locomotionAnim = 'gallop';
      if (uVis.skins) {
        for (const sk of Object.values(uVis.skins)) {
          if (sk && typeof sk === 'object') sk.locomotionAnim = 'gallop';
        }
      }
      if (cleanMount === 'war_chameleon' && (dataRegistry.getHero('sisnat')?.mountHierarchy || baselineHeroes?.heroes?.sisnat?.mountHierarchy)) {
        uVis.mountHierarchy = deepClone(
          dataRegistry.getHero('sisnat')?.mountHierarchy || baselineHeroes.heroes.sisnat.mountHierarchy
        );
        if (uVis.hierarchy?.pelvis) {
          uVis.hierarchy.pelvis.pos = [0, 1.62, 0.05];
        }
      } else if (cleanMount === 'katiler_wolf') {
        uVis.mountHierarchy = this._buildDireWolfMountHierarchy();
        if (uVis.hierarchy?.pelvis) {
          uVis.hierarchy.pelvis.pos = [0, 1.38, 0.02];
        }
      } else {
        uVis.mountHierarchy = deepClone(
          baselineUnits.units?.cavalry?.mountHierarchy ||
          this.unitsVisualsData.units?.cavalry?.mountHierarchy
        );
        if (uVis.hierarchy?.pelvis) {
          uVis.hierarchy.pelvis.pos = [0, 1.44, 0.02];
        }
      }

      const cavPelvis =
        baselineUnits.units?.cavalry?.hierarchy?.pelvis ||
        this.unitsVisualsData.units?.cavalry?.hierarchy?.pelvis;
      const standId = this._standSkeletonId(unitId);
      const refStand = baselineUnits.units?.[DEFAULT_BASE_CHAR_ID]?.hierarchy?.pelvis;
      const ownStand = standId === DEFAULT_BASE_CHAR_ID ? null : baselineUnits.units?.[standId]?.hierarchy?.pelvis;
      const ridePos = (side) => {
        const ride = cavPelvis?.children?.[`leg_${side}`]?.pos;
        const own = ownStand?.children?.[`leg_${side}`]?.pos;
        const ref = refStand?.children?.[`leg_${side}`]?.pos;
        if (!ride) return null;
        if (!own || !ref) return deepClone(ride);
        return ride.map((v, i) => +(v - ref[i] + own[i]).toFixed(4));
      };
      if (cavPelvis?.children && uVis.hierarchy?.pelvis?.children) {
        if (cavPelvis.children.leg_L && uVis.hierarchy.pelvis.children.leg_L) {
          uVis.hierarchy.pelvis.children.leg_L.pos = ridePos('L');
          uVis.hierarchy.pelvis.children.leg_L.rot = deepClone(cavPelvis.children.leg_L.rot || [-0.65, 0.32, -0.35]);
          if (uVis.hierarchy.pelvis.children.leg_L.children?.shin_L && cavPelvis.children.leg_L.children?.shin_L) {
            uVis.hierarchy.pelvis.children.leg_L.children.shin_L.rot = deepClone(
              cavPelvis.children.leg_L.children.shin_L.rot || [0.85, 0, 0]
            );
          }
        }
        if (cavPelvis.children.leg_R && uVis.hierarchy.pelvis.children.leg_R) {
          uVis.hierarchy.pelvis.children.leg_R.pos = ridePos('R');
          uVis.hierarchy.pelvis.children.leg_R.rot = deepClone(cavPelvis.children.leg_R.rot || [-0.65, -0.32, 0.35]);
          if (uVis.hierarchy.pelvis.children.leg_R.children?.shin_R && cavPelvis.children.leg_R.children?.shin_R) {
            uVis.hierarchy.pelvis.children.leg_R.children.shin_R.rot = deepClone(
              cavPelvis.children.leg_R.children.shin_R.rot || [0.85, 0, 0]
            );
          }
        }
      }
    }

    delete uStat.loadoutCapabilities;
    delete uStat.allowedFormations;
    delete uStat.allowedModes;
    const elig = computeEligibleFormationsForUnit(
      { ...uStat, allowedFormations: null },
      uVis,
      this.unitsVisualsData,
      this.unitStatsData.formationRules
    );
    uStat.allowedFormations = elig.filter((f) => f.eligible && f.enabled).map((f) => f.id);
    if (!uStat.allowedFormations.includes('square')) uStat.allowedFormations.unshift('square');

    if (save) this.saveAll();
    return true;
  }

  getUnitBaseId(unitId) {
    const uStat = this.unitStatsData.units?.[unitId];
    const uVis = this.unitsVisualsData.units?.[unitId];
    const raw = uStat?.baseCharId || uStat?.baseModel;
    if (raw) return resolveBaseCharId(raw, raw);
    const race = uVis?.race || uStat?.race || 'human';
    return getBaseCharacterTemplates().find((b) => b.race === race)?.id || DEFAULT_BASE_CHAR_ID;
  }

  _standSkeletonId(unitId) {
    const id = this.getUnitBaseId(unitId);
    return getBaseCharacterTemplates().find((b) => b.id === id)?.race === 'human' ? id : DEFAULT_BASE_CHAR_ID;
  }

  _baseVisual(baseId) {
    const baselineUnits = dataRegistry.getBaselineSnapshot().unitsVisuals;
    return (
      this.unitsVisualsData.units?.[baseId] ||
      baselineUnits?.units?.[baseId] ||
      null
    );
  }

  listBasesForUnit(unitId) {
    return listStudioBaseChoices(
      this.unitsVisualsData,
      this.unitStatsData,
      unitId,
      getBaseCharacterTemplates()
    );
  }

  rebaseUnit(unitId, newBaseId) {
    const uStat = this.unitStatsData.units?.[unitId];
    const uVis = this.unitsVisualsData.units?.[unitId];
    const resolvedNewId = resolveBaseCharId(newBaseId, newBaseId);
    const bases = getBaseCharacterTemplates();
    const target = bases.find((b) => b.id === resolvedNewId) || null;
    if (!uStat || !uVis || !target) return { ok: false, reason: 'unknown unit or base character' };

    const oldId = this.getUnitBaseId(unitId);
    if (oldId === target.id) return { ok: true, unchanged: true, from: oldId, to: oldId };
    const oldMeta = bases.find((b) => b.id === oldId) || null;
    if (!oldMeta) return { ok: false, reason: 'this unit is not built on a base character' };
    if (oldMeta.race && target.race && oldMeta.race !== target.race) {
      return { ok: false, reason: 'a unit can only switch between base characters of its own race' };
    }
    const oldBase = this._baseVisual(oldId);
    const newBase = this._baseVisual(target.id);
    if (!oldBase?.hierarchy || !newBase?.hierarchy) return { ok: false, reason: 'base character data is missing' };

    const newHier = deepClone(newBase.hierarchy);
    const baseNames = collectNodeNames(oldBase.hierarchy);
    const shiftOf = (bone) => {
      const a = restWorldPos(oldBase.hierarchy, bone);
      const b = restWorldPos(newBase.hierarchy, bone);
      return a && b ? [a[0] - b[0], a[1] - b[1], a[2] - b[2]] : [0, 0, 0];
    };

    const carried = [];
    const visit = (tree, parentName) => {
      for (const [k, n] of Object.entries(tree || {})) {
        if (baseNames.has(k)) { visit(n?.children, k); continue; }
        const host = parentName ? findHierarchyNode(newHier, parentName) : null;
        if (!host || findHierarchyNode(newHier, k)) continue;
        const node = deepClone(n);
        const d = shiftOf(parentName);
        const p = Array.isArray(node.pos) ? node.pos : [0, 0, 0];
        node.pos = [0, 1, 2].map((i) => +((p[i] || 0) + d[i]).toFixed(4));
        (host.children = host.children || {})[k] = node;
        carried.push(k);
      }
    };
    visit(uVis.hierarchy, null);

    const dressed = [];
    uVis.equipment = uVis.equipment || {};
    if (target.bare && !oldMeta.bare) {
      for (const [slot, id] of [['torso', 'worn_tunic'], ['leg_R', 'worn_trousers_R'], ['leg_L', 'worn_trousers_L'], ['foot_R', 'worn_shoes_R'], ['foot_L', 'worn_shoes_L']]) {
        const prefab = `${target.race}_${id}`;
        if (!uVis.equipment[slot] && this.unitsVisualsData.prefabs?.[prefab]) {
          uVis.equipment[slot] = { prefab, gripOffset: [0, 0, 0], gripRotation: [0, 0, 0], baseDress: true };
          dressed.push(slot);
        }
      }
    } else if (!target.bare && oldMeta.bare) {
      for (const [slot, cfg] of Object.entries(uVis.equipment)) {
        if (cfg?.baseDress) { delete uVis.equipment[slot]; dressed.push(`-${slot}`); }
      }
    }
    const movedGear = realignWornGear(uVis, oldBase.hierarchy, newBase.hierarchy);
    const keepMount = uVis.mountHierarchy;
    const sOld = Number(oldBase.scale) || 1;
    const sNew = Number(newBase.scale) || 1;
    uVis.hierarchy = newHier;
    uVis.scale = +((Number(uVis.scale) || sOld) * (sNew / sOld)).toFixed(4);
    uStat.baseCharId = target.id;
    uVis._gearConfiguredInLab = true;

    if (uStat.mountType && uStat.mountType !== 'none') {
      this.setUnitMount(unitId, uStat.mountType, { save: false });
      if (keepMount) uVis.mountHierarchy = keepMount;
    }
    restow(this.unitsVisualsData, uVis);
    this.saveAll();
    return { ok: true, from: oldId, to: target.id, carried, movedGear, dressed };
  }

  isCombatUnitEntry(unitId) {
    if (!unitId) return false;
    const uStat = this.unitStatsData?.units?.[unitId];
    if (!uStat) return false;
    const uVis = this.unitsVisualsData?.units?.[unitId];
    if (isNonCombatBaseOrMountVisual(unitId, uVis)) return false;
    if (/(^|_)base(_\d+)?$/.test(unitId)) return false;
    if (uVis?.isBaseCharacter || uVis?.isBuildingEntity || uVis?.isHero) return false;
    return true;
  }

  getCombatUnitsForRace(raceId = null) {
    const units = this.unitStatsData?.units || {};
    return Object.values(units).filter((u) => {
      if (!u || !this.isCombatUnitEntry(u.id)) return false;
      if (!raceId) return true;
      const uRace = u.race || this.unitsVisualsData?.units?.[u.id]?.race || 'human';
      return uRace === raceId || uRace === 'shared';
    });
  }

  createNewUnit({
    id,
    name,
    race = null,
    baseCharId = DEFAULT_BASE_CHAR_ID,
    mountType = 'none',
    weaponR = 'none',
    weaponL = 'none'
  } = {}) {
    const cleanId =
      String(id || name || `unit_${Date.now().toString(36).slice(-4)}`)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '_') || `unit_${Date.now()}`;

    const bases = getBaseCharacterTemplates();
    const wantedBaseId = resolveBaseCharId(baseCharId);
    const requestedRace = race && race !== 'shared' ? race : null;
    const matchedWanted = bases.find((b) => b.id === wantedBaseId);
    const baseTemplateMeta =
      (requestedRace && matchedWanted && matchedWanted.race === requestedRace ? matchedWanted : null) ||
      (requestedRace ? bases.find((b) => b.race === requestedRace) : null) ||
      matchedWanted ||
      bases[0] || { id: DEFAULT_BASE_CHAR_ID, race: requestedRace || 'human' };
    const baselineUnits = dataRegistry.getBaselineSnapshot().unitsVisuals;
    const baseVis =
      this.unitsVisualsData.units[baseTemplateMeta.id] ||
      baselineUnits.units[baseTemplateMeta.id] ||
      baselineUnits.units[DEFAULT_BASE_CHAR_ID];

    const newVis = deepClone(baseVis);
    newVis.displayName = name || cleanId;
    newVis.race = requestedRace || baseTemplateMeta.race || 'human';
    delete newVis.isBaseTemplate;
    delete newVis.isBaseCharacter;
    delete newVis.bare;
    const eq = {};
    for (const [slot, suffix] of [
      ['torso', 'worn_tunic'],
      ['leg_R', 'worn_trousers_R'],
      ['leg_L', 'worn_trousers_L'],
      ['foot_R', 'worn_shoes_R'],
      ['foot_L', 'worn_shoes_L']
    ]) {
      const pid = `${newVis.race}_${suffix}`;
      if (this.unitsVisualsData.prefabs?.[pid]) {
        eq[slot] = { prefab: pid, gripOffset: [0, 0, 0], gripRotation: [0, 0, 0] };
      }
    }
    newVis.equipment = eq;

    const refBaseId = GEAR_REFERENCE_BASE[newVis.race];
    if (refBaseId && refBaseId !== baseTemplateMeta.id) {
      realignWornGear(newVis, this._baseVisual(refBaseId)?.hierarchy, newVis.hierarchy);
    }

    const wtData = this.weaponTypesData || dataRegistry.getWeaponTypesData();
    const resolveEquipChoice = (choice) => {
      if (!choice || choice === 'none') return null;
      if (this.unitsVisualsData.prefabs?.[choice]) {
        const pWt = weaponTypeOf(this.unitsVisualsData.prefabs[choice], wtData);
        return { prefab: choice, ...(pWt ? { weaponType: pWt } : {}), gripOffset: [0, 0, 0], gripRotation: [0, 0, 0] };
      }
      const wtId = resolveWeaponTypeId(choice, wtData);
      if (!wtData?.types?.[wtId]) return null;
      const firstSkin = this.getWeaponTypeSkins(wtId, newVis.race)[0];
      return firstSkin
        ? { prefab: firstSkin.id, weaponType: wtId, gripOffset: [0, 0, 0], gripRotation: [0, 0, 0] }
        : { weaponType: wtId };
    };
    const eqR = resolveEquipChoice(weaponR);
    if (eqR) newVis.equipment.weapon_socket_R = eqR;
    const eqL = resolveEquipChoice(weaponL);
    if (eqL) newVis.equipment.weapon_socket_L = eqL;

    restow(this.unitsVisualsData, newVis);
    this.unitsVisualsData.units[cleanId] = newVis;

    const wTypeR =
      newVis.equipment.weapon_socket_R?.weaponType ||
      weaponTypeOf(this.unitsVisualsData.prefabs?.[newVis.equipment.weapon_socket_R?.prefab], wtData);
    const wTypeL =
      newVis.equipment.weapon_socket_L?.weaponType ||
      weaponTypeOf(this.unitsVisualsData.prefabs?.[newVis.equipment.weapon_socket_L?.prefab], wtData);
    const isRangedUnit = Boolean(
      weaponTypeDefOf(wTypeR, wtData)?.isRanged ||
      weaponTypeDefOf(wTypeL, wtData)?.isRanged
    );
    const isMounted = mountType && mountType !== 'none';

    const baseStat = deepClone(
      this.unitStatsData.units?.swordsman ||
      dataRegistry.getBaselineSnapshot().unitStats.units.swordsman
    );
    const newStat = {
      ...baseStat,
      id: cleanId,
      name: name || cleanId,
      baseCharId: baseTemplateMeta.id,
      race: newVis.race,
      mountType: isMounted ? mountType : 'none',
      isMounted: Boolean(isMounted),
      isRanged: isRangedUnit,
      isSiege: false,
      roleType: isMounted ? 'cavalry' : isRangedUnit ? 'ranged' : 'infantry',
      squadSize: isMounted ? 16 : 20,
      popCost: isMounted ? 16 : 20,
      visionRangeMeters: isMounted ? 118 : isRangedUnit ? 112 : 96,
      cost: { coins: 150, wood: 0, stone: 0, iron: 30 },
      blacksmithBonuses: {
        forged_blades: 20,
        heavy_plate: 20,
        bodkin_arrows: isRangedUnit ? 25 : 0,
        barding: isMounted ? 25 : 0
      }
    };
    delete newStat.labelHe;
    delete newStat.loadoutCapabilities;
    delete newStat.allowedModes;
    delete newStat.allowedFormations;
    delete newStat.recruitedIn;
    delete newStat.unlockLevel;
    delete newStat.trainTimeSec;
    delete newStat.xpReward;

    this.unitStatsData.units[cleanId] = newStat;
    if (isMounted) {
      this.setUnitMount(cleanId, mountType);
    } else {
      const eligList = computeEligibleFormationsForUnit(
        { ...newStat, allowedFormations: null },
        newVis,
        this.unitsVisualsData,
        this.unitStatsData.formationRules
      );
      newStat.allowedFormations = eligList.filter((f) => f.eligible && f.enabled).map((f) => f.id);
      if (!newStat.allowedFormations.includes('square')) {
        newStat.allowedFormations.unshift('square');
      }
      this.saveAll();
    }
    return cleanId;
  }

  duplicateUnit(sourceUnitId, customName = '') {
    const srcStat = this.unitStatsData.units?.[sourceUnitId];
    const srcVis = this.unitsVisualsData.units?.[sourceUnitId];
    if (!srcStat || !srcVis) return null;

    const baseName = customName?.trim() || `${srcStat.name} Copy`;
    const cleanId =
      String(baseName)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '_') +
      '_' +
      Date.now().toString(36).slice(-3);

    const clonedVis = deepClone(srcVis);
    clonedVis.displayName = baseName;
    this.unitsVisualsData.units[cleanId] = clonedVis;

    const clonedStat = deepClone(srcStat);
    clonedStat.id = cleanId;
    clonedStat.name = baseName;
    delete clonedStat.labelHe;
    delete clonedStat.recruitedIn;
    delete clonedStat.unlockLevel;
    delete clonedStat.trainTimeSec;
    delete clonedStat.xpReward;

    this.unitStatsData.units[cleanId] = clonedStat;
    this.saveAll();
    return cleanId;
  }

  simulateUnitDuel(unitAId, unitBId, mode = 'squad') {
    const uA = this.unitStatsData.units?.[unitAId];
    const uB = this.unitStatsData.units?.[unitBId];
    if (!uA || !uB) return null;

    const countA = mode === '1v1' ? 1 : Math.max(1, uA.squadSize | 0);
    const countB = mode === '1v1' ? 1 : Math.max(1, uB.squadSize | 0);

    const calcSingleUnitDpsAgainst = (atk, def) => {
      const isRanged = Boolean(atk.isRanged && (atk.rangedDamage | 0) > 0);
      const rawDmg = isRanged ? Number(atk.rangedDamage) || 8 : Number(atk.meleeDamage) || 10;
      const armor = Number(def.armor) || 0;
      const netHit = Math.max(1, rawDmg - armor * 0.65);
      const avgReloadTicks = Math.max(
        4,
        ((Number(atk.reloadMinTicks) || 15) + (Number(atk.reloadMaxTicks) || 22)) * 0.5 +
          (Number(atk.windupTicks) || 6) * 0.35
      );
      const attacksPerSec = 20 / avgReloadTicks;
      const hitChance = isRanged
        ? Math.min(0.95, Math.max(0.25, ((Number(atk.accuracy) || 75) - (Number(def.missileBlockRating) || 0) * 0.4) / 100))
        : Math.min(0.95, Math.max(0.3, (100 - Math.max(0, (Number(def.meleeBlockRating) || 20) - (Number(atk.attackRating) || 40))) / 100));
      const chargeBurst = atk.canCharge ? (Number(atk.chargeBonusDamage) || 0) * 0.15 : 0;
      return Math.max(0.5, netHit * attacksPerSec * hitChance + chargeBurst);
    };

    const singleDpsA = calcSingleUnitDpsAgainst(uA, uB);
    const singleDpsB = calcSingleUnitDpsAgainst(uB, uA);

    const totalHpA = countA * (Number(uA.hp) || 100);
    const totalHpB = countB * (Number(uB.hp) || 100);

    const totalDpsA = singleDpsA * countA;
    const totalDpsB = singleDpsB * countB;

    const ttkAonB = totalHpB / Math.max(0.1, totalDpsA);
    const ttkBonA = totalHpA / Math.max(0.1, totalDpsB);

    const winnerId = ttkAonB <= ttkBonA ? uA.id : uB.id;
    const winnerName = ttkAonB <= ttkBonA ? uA.name : uB.name;
    const durationSec = Math.min(ttkAonB, ttkBonA);

    const remHpPctA = Math.max(0, Math.round(((totalHpA - totalDpsB * durationSec) / totalHpA) * 100));
    const remHpPctB = Math.max(0, Math.round(((totalHpB - totalDpsA * durationSec) / totalHpB) * 100));

    return {
      mode,
      unitA: { id: uA.id, name: uA.name, count: countA, dps: Math.round(totalDpsA * 10) / 10, ttkSec: Math.round(ttkAonB * 10) / 10, remHpPct: remHpPctA },
      unitB: { id: uB.id, name: uB.name, count: countB, dps: Math.round(totalDpsB * 10) / 10, ttkSec: Math.round(ttkBonA * 10) / 10, remHpPct: remHpPctB },
      winnerId,
      winnerName,
      durationSec: Math.round(durationSec * 10) / 10
    };
  }

  setUnitPortraits(
    unitId,
    {
      recruitPortraitUrl,
      recruitIconKey,
      squadCardIconUrl,
      squadCardIconKey,
      placeholderIconKey,
      placeholderIconUrl,
      placeholderIconKeySet2,
      placeholderIconUrlSet2
    } = {}
  ) {
    const uStat = this.unitStatsData.units?.[unitId];
    if (!uStat) return false;
    if (recruitPortraitUrl !== undefined) {
      if (recruitPortraitUrl) uStat.recruitPortraitUrl = recruitPortraitUrl;
      else delete uStat.recruitPortraitUrl;
    }
    if (recruitIconKey !== undefined) {
      if (recruitIconKey && recruitIconKey !== 'auto') uStat.recruitIconKey = recruitIconKey;
      else delete uStat.recruitIconKey;
    }
    if (squadCardIconUrl !== undefined) {
      if (squadCardIconUrl) uStat.squadCardIconUrl = squadCardIconUrl;
      else delete uStat.squadCardIconUrl;
    }
    if (squadCardIconKey !== undefined) {
      if (squadCardIconKey && squadCardIconKey !== 'auto') uStat.squadCardIconKey = squadCardIconKey;
      else delete uStat.squadCardIconKey;
    }
    if (placeholderIconKey !== undefined) {
      if (placeholderIconKey && placeholderIconKey !== 'auto') uStat.placeholderIconKey = placeholderIconKey;
      else delete uStat.placeholderIconKey;
    }
    if (placeholderIconUrl !== undefined) {
      if (placeholderIconUrl) uStat.placeholderIconUrl = placeholderIconUrl;
      else delete uStat.placeholderIconUrl;
    }
    if (placeholderIconKeySet2 !== undefined) {
      if (placeholderIconKeySet2 && placeholderIconKeySet2 !== 'auto') uStat.placeholderIconKeySet2 = placeholderIconKeySet2;
      else delete uStat.placeholderIconKeySet2;
    }
    if (placeholderIconUrlSet2 !== undefined) {
      if (placeholderIconUrlSet2) uStat.placeholderIconUrlSet2 = placeholderIconUrlSet2;
      else delete uStat.placeholderIconUrlSet2;
    }
    this.saveAll();
    return true;
  }

  addCustomPlaceholderIcon(arg1 = {}, maybeDataUrl = null) {
    const opts = typeof arg1 === 'string' ? { label: arg1, dataUrl: maybeDataUrl } : (arg1 || {});
    const { id, label, dataUrl } = opts;
    if (!dataUrl) return null;
    if (!Array.isArray(this.unitStatsData.customPlaceholderIcons)) {
      this.unitStatsData.customPlaceholderIcons = [];
    }
    const cleanId = id || `custom_icon_${Date.now().toString(36).slice(-4)}_${Math.floor(Math.random() * 90 + 10)}`;
    const cleanLabel = label || `Custom Icon #${this.unitStatsData.customPlaceholderIcons.length + 1}`;
    this.unitStatsData.customPlaceholderIcons.push({ id: cleanId, label: cleanLabel, dataUrl });
    this.saveAll();
    return cleanId;
  }

  toggleUnitLoadoutCapability(unitId, loadoutId = MAIN_LOADOUT, kind = 'formation', capId = '') {
    const uStat = this.unitStatsData.units?.[unitId];
    const uVis = this.unitsVisualsData.units?.[unitId];
    if (!uStat || !capId) return false;
    const effLd = loadoutId || MAIN_LOADOUT;
    if (!uStat.loadoutCapabilities) uStat.loadoutCapabilities = {};
    const curCaps = computeCapabilitiesForLoadout(uStat, uVis, this.unitsVisualsData, effLd);
    if (!uStat.loadoutCapabilities[effLd]) {
      uStat.loadoutCapabilities[effLd] = {
        allowedFormations: [...curCaps.allowedFormations],
        allowedModes: [...curCaps.allowedModes]
      };
    }
    const targetEntry = uStat.loadoutCapabilities[effLd];
    if (kind === 'mode') {
      const mSet = new Set(targetEntry.allowedModes || curCaps.allowedModes || []);
      if (mSet.has(capId)) mSet.delete(capId);
      else mSet.add(capId);
      targetEntry.allowedModes = Array.from(mSet);
      if (effLd === MAIN_LOADOUT) {
        uStat.allowedModes = [...targetEntry.allowedModes];
      }
    } else {
      if (capId === 'square') return true;
      const fSet = new Set(targetEntry.allowedFormations || curCaps.allowedFormations || ['square']);
      fSet.add('square');
      if (fSet.has(capId)) fSet.delete(capId);
      else fSet.add(capId);
      targetEntry.allowedFormations = Array.from(fSet);
      if (effLd === MAIN_LOADOUT) {
        uStat.allowedFormations = [...targetEntry.allowedFormations];
      }
    }
    this.saveAll();
    return true;
  }

  setUnitLoadoutWeaponType(unitId, loadoutId = MAIN_LOADOUT, socket = 'weapon_socket_R', typeId = 'none') {
    const uVis = this.unitsVisualsData.units?.[unitId];
    const uStat = this.unitStatsData.units?.[unitId];
    if (!uVis || !uStat || !HAND_SOCKETS.includes(socket)) return false;

    const wtData = this.weaponTypesData || dataRegistry.getWeaponTypesData();
    const effLd = loadoutId || MAIN_LOADOUT;
    let targetEq = uVis.equipment || (uVis.equipment = {});
    if (effLd !== MAIN_LOADOUT) {
      if (!uVis.loadouts) uVis.loadouts = {};
      if (!uVis.loadouts[effLd]) {
        if (!typeId || typeId === 'none') return true;
        uVis.loadouts[effLd] = { label: 'Set 2', combatAnim: 'attack_slash', equipment: {} };
      }
      targetEq =
        uVis.loadouts[effLd].equipment ||
        (uVis.loadouts[effLd].equipment = {});
    }

    if (!typeId || typeId === 'none') {
      delete targetEq[socket];
    } else {
      const resolvedType = resolveWeaponTypeId(typeId, wtData);
      const tDef = weaponTypeDefOf(resolvedType, wtData);
      if (!tDef) return false;

      if (Number(tDef.hands) === 2) {
        const otherSocket = HAND_SOCKETS.find((h) => h !== socket);
        if (otherSocket) delete targetEq[otherSocket];
      }

      const existingEntry = targetEq[socket];
      const existingPid = existingEntry?.prefab;
      const existingPDef = existingPid ? this.unitsVisualsData.prefabs?.[existingPid] : null;
      const existingMatches =
        existingPDef && resolveWeaponTypeId(existingPDef.weaponType, wtData) === resolvedType;

      if (existingMatches) {
        targetEq[socket] = {
          ...existingEntry,
          prefab: existingPid,
          weaponType: resolvedType
        };
      } else {
        const firstSkin = this.getWeaponTypeSkins(resolvedType)[0] || null;
        if (firstSkin) {
          const skinDef = firstSkin.def || firstSkin.prefab;
          const isBowL =
            socket === 'weapon_socket_L' &&
            (firstSkin.id === 'bow' || skinDef?.weaponType === 'bow');
          const defaultOffset = isBowL
            ? [0, 0.0726, -0.1077]
            : Array.isArray(skinDef?.gripOffset)
              ? [...skinDef.gripOffset]
              : [0, 0, 0];
          const defaultRot = isBowL
            ? [1.4437, 0, 0]
            : Array.isArray(skinDef?.gripRotation)
              ? [...skinDef.gripRotation]
              : [0, 0, 0];
          targetEq[socket] = {
            prefab: firstSkin.id,
            weaponType: resolvedType,
            gripOffset: defaultOffset,
            gripRotation: defaultRot
          };
        } else {
          targetEq[socket] = { weaponType: resolvedType };
        }
      }
    }

    restow(this.unitsVisualsData, uVis);

    const dataVis = this.unitsVisualsData;
    const resolvedCombatBase =
      getEquipmentCombatBase(targetEq, dataVis.prefabs, unitId, wtData) || 'attack_slash';
    const faction = uStat.race || uVis.race || 'human';
    const customClipName = `${unitId}_${faction}_${resolvedCombatBase}`;
    const effectiveCombatClip = dataVis.animations?.keyframes?.[customClipName]
      ? customClipName
      : resolvedCombatBase;
    uVis._gearConfiguredInLab = true;

    const caps = computeCapabilitiesForLoadout(
      uStat,
      uVis,
      dataVis,
      effLd,
      this.unitStatsData.formationRules,
      wtData
    );

    if (effLd === MAIN_LOADOUT) {
      uVis.combatAnim = effectiveCombatClip;
      if (uVis.skins && uVis.skins[faction]) {
        uVis.skins[faction].combatAnim = effectiveCombatClip;
      }
      if (caps.isRangedLoadout) {
        uStat.isRanged = true;
        if ((uStat.maxAmmo | 0) <= 0) uStat.maxAmmo = 30;
        if ((uStat.attackRangeMeters | 0) <= 5) uStat.attackRangeMeters = 90;
        if ((uStat.rangedDamage | 0) <= 0) uStat.rangedDamage = 9;
      } else {
        uStat.isRanged = false;
      }
    } else if (uVis.loadouts?.[effLd]) {
      uVis.loadouts[effLd].combatAnim = effectiveCombatClip;
    }

    if (uStat.loadoutCapabilities) {
      delete uStat.loadoutCapabilities[effLd];
    }
    const elig = computeEligibleFormationsForUnit(
      { ...uStat, allowedFormations: null },
      uVis,
      this.unitsVisualsData,
      this.unitStatsData.formationRules,
      wtData
    );
    uStat.allowedFormations = elig.filter((f) => f.eligible && f.enabled).map((f) => f.id);
    if (!uStat.allowedFormations.includes('square')) uStat.allowedFormations.unshift('square');

    this.saveAll();
    return true;
  }

  _existingBuildTrait(id) {
    return (this.buildingsData?.buildTraits || []).some((t) => t.id === id);
  }

  createNewBuilding({
    name = '',
    race = null,
    footprintLength = 8,
    footprintWidth = 8
  } = {}) {
    const buildingsMap = this.buildingsData?.buildings || (this.buildingsData.buildings = {});
    const rawSlug =
      String(name || 'new_building')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'new_building';
    let cleanId = rawSlug;
    let n = 2;
    while (buildingsMap[cleanId]) cleanId = `${rawSlug}_${n++}`;

    const len = Math.max(1, Number(footprintLength) || 8);
    const wid = Math.max(1, Number(footprintWidth) || 8);
    const radius = Math.max(1.5, Math.min(14, Math.round(Math.max(len, wid) * 0.5 * 10) / 10));
    const cleanRace = race && race !== 'shared' ? race : null;

    const newBDef = {
      id: cleanId,
      name: name?.trim() || `New Building ${Object.keys(buildingsMap).length + 1}`,
      ...(cleanRace ? { race: cleanRace } : {}),
      isCustom: true,
      // Only ask for a builder trait that still exists (it can be deleted in Weapons & Tools): a stale id would block saving.
      ...(this._existingBuildTrait('builder') ? { buildRequirements: ['builder'] } : {}),
      isResourceDropoff: false,
      cost: { coins: 100, wood: 60, stone: 0, iron: 0 },
      description: '',
      footprintRadiusMeters: radius,
      footprintLength: len,
      footprintWidth: wid,
      buildTimeTicks: 900,
      maxHp: 650,
      canAutoLevel: false,
      maxLevel: 3,
      trainSpeedBonusPctPerLevel: 0,
      hpPerLevelBonus: 200,
      damageStages: [70, 35],
      options: [],
      arrowProtectionPermille: 700,
      meleeProtectionPermille: 350
    };

    buildingsMap[cleanId] = newBDef;
    const res = this.saveAll();
    if (!res?.ok) {
      delete buildingsMap[cleanId];
      return null;
    }
    return cleanId;
  }

  deleteBuilding(buildingId) {
    const bDef = this.buildingsData?.buildings?.[buildingId];
    if (!bDef || !bDef.isCustom) return false;
    this._isSavingAll = true;
    try {
      const res = dataRegistry.deleteBuilding(buildingId);
      if (!res.ok) {
        this.onStatus?.('error', res.error || 'Delete rejected');
        return false;
      }
      this._reloadFromRegistry();
      this.onStatus?.('saved', 'Saved');
      return true;
    } finally {
      this._isSavingAll = false;
    }
  }

  deleteUnit(unitId) {
    const unitsObj = this.unitStatsData.units || {};
    const uStat = unitsObj[unitId];
    if (!uStat || Object.keys(unitsObj).length <= 1) {
      return false;
    }
    this._isSavingAll = true;
    try {
      const res = dataRegistry.deleteUnit(unitId);
      if (!res.ok) {
        this.onStatus?.('error', res.error || 'Delete rejected');
        return false;
      }
      this._reloadFromRegistry();
      this.onStatus?.('saved', 'Saved');
      return true;
    } finally {
      this._isSavingAll = false;
    }
  }

  /** Create a build trait from a free name. Returns {ok, id} or {ok:false, error}. */
  addBuildTrait(rawName) {
    const name = String(rawName || '').trim();
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!id) return { ok: false, error: 'Trait name cannot be empty.' };
    const list = (this.buildingsData.buildTraits ||= []);
    if (list.some((t) => t.id === id)) return { ok: false, error: `Trait "${id}" already exists.` };
    list.push({ id, name });
    this.saveAll();
    return { ok: true, id };
  }

  /** Delete a build trait and remove it from every unit, building and partial building that used it. */
  deleteBuildTrait(id) {
    const bd = this.buildingsData;
    bd.buildTraits = (bd.buildTraits || []).filter((t) => t.id !== id);
    const strip = (obj, field) => {
      if (!Array.isArray(obj?.[field])) return;
      obj[field] = obj[field].filter((x) => x !== id);
      if (!obj[field].length) delete obj[field];
    };
    for (const b of Object.values(bd.buildings || {})) strip(b, 'buildRequirements');
    for (const t of Object.values(this.linearStructuresData?.types || {})) strip(t, 'buildRequirements');
    for (const u of Object.values(this.unitStatsData?.units || {})) strip(u, 'buildTraits');
    for (const tDef of Object.values(this.weaponTypesData?.types || {})) {
      if (Array.isArray(tDef?.features?.build?.traits)) {
        tDef.features.build.traits = tDef.features.build.traits.filter((x) => x !== id);
        syncWeaponTypeDerivedFields(tDef);
      }
    }
    return this.saveAll();
  }

  saveAll() {
    if (this._isSavingAll) return { ok: true };
    this._isSavingAll = true;
    try {
      const res = dataRegistry.commitWorking({
        unitStats: this.unitStatsData,
        buildings: this.buildingsData,
        buildingVisuals: this.buildingVisualsData,
        unitsVisuals: this.unitsVisualsData,
        weaponTypes: this.weaponTypesData,
        linearStructures: this.linearStructuresData
      }, { reason: 'unitsBuildingsSaveAll' });

      if (!res.ok) {
        this.onStatus?.('error', res.error || 'Validation failed');
        return res;
      }

      this._reloadFromRegistry();
      if (this.studioStateManager) {
        this.studioStateManager._dirty = false;
      }
      this.onStatus?.('saved', 'Saved');
      return res;
    } finally {
      this._isSavingAll = false;
    }
  }

  scheduleSave(delayMs = 200) {
    this.onStatus?.('dirty', 'Saving…');
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveAll(), delayMs);
  }

  resetAllToDefaults() {
    clearTimeout(this._saveTimer);
    this._isSavingAll = true;
    try {
      const res = dataRegistry.resetToDefaults();
      this._reloadFromRegistry();
      if (this.studioStateManager) {
        this.studioStateManager._dirty = false;
        this.studioStateManager.data = this.unitsVisualsData;
      }
      this.onStatus?.('saved', 'Reset to defaults');
      return res.ok;
    } finally {
      this._isSavingAll = false;
    }
  }

  exportCombinedBundleJson(filename = 'units_and_buildings_config.json') {
    this.saveAll();
    const payload = {
      version: 2,
      unitStats: this.unitStatsData,
      buildings: this.buildingsData,
      buildingVisuals: this.buildingVisualsData,
      linearStructures: this.linearStructuresData,
      unitEquipment: Object.fromEntries(
        Object.entries(this.unitsVisualsData.units || {}).map(([k, u]) => [
          k,
          {
            equipment: u.equipment || {},
            loadouts: u.loadouts || null,
            race: u.race || null,
            mountHierarchy: u.mountHierarchy || null,
            locomotionAnim: u.locomotionAnim || 'walk'
          }
        ])
      )
    };
    const bytes = new TextEncoder().encode(JSON.stringify(payload, null, 2));
    downloadBytes(bytes, filename, 'application/json');
  }

  importCombinedBundleText(jsonText) {
    try {
      const parsed = JSON.parse(jsonText);
      const prevU = deepClone(this.unitStatsData);
      const prevB = deepClone(this.buildingsData);
      const prevBV = deepClone(this.buildingVisualsData);
      const prevUV = deepClone(this.unitsVisualsData);
      const prevLS = deepClone(this.linearStructuresData);

      if (parsed.unitStats?.units) this.unitStatsData = parsed.unitStats;
      if (parsed.buildings?.buildings) this.buildingsData = parsed.buildings;
      if (parsed.buildingVisuals?.animations) this.buildingVisualsData = parsed.buildingVisuals;
      if (parsed.linearStructures?.types) this.linearStructuresData = parsed.linearStructures;
      if (parsed.unitEquipment) {
        for (const [uid, eqObj] of Object.entries(parsed.unitEquipment)) {
          if (this.unitsVisualsData.units[uid]) {
            this.unitsVisualsData.units[uid].equipment = eqObj.equipment || {};
            if (eqObj.loadouts) this.unitsVisualsData.units[uid].loadouts = eqObj.loadouts;
            if (eqObj.mountHierarchy) this.unitsVisualsData.units[uid].mountHierarchy = eqObj.mountHierarchy;
          }
        }
      }
      const res = this.saveAll();
      if (!res?.ok) {
        this.unitStatsData = prevU;
        this.buildingsData = prevB;
        this.buildingVisualsData = prevBV;
        this.unitsVisualsData = prevUV;
        this.linearStructuresData = prevLS;
        return { ok: false, error: res?.error || 'Validation failed' };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || 'Invalid JSON' };
    }
  }

  // ---- Weapon Types & Capabilities (Stage 2) ----

  getWeaponTypeSkins(typeId, raceId = null) {
    const wt = this.weaponTypesData;
    const resolvedTarget = resolveWeaponTypeId(typeId, wt) || typeId;
    const prefabs = this.unitsVisualsData?.prefabs || {};
    const out = [];
    for (const [pid, pf] of Object.entries(prefabs)) {
      if (!pf || !pf.weaponType) continue;
      if (resolveWeaponTypeId(pf.weaponType, wt) !== resolvedTarget) continue;
      const pfRace = pf.race || null;
      const isShared = !pfRace || pfRace === 'shared';
      if (raceId && !isShared && pfRace !== raceId) continue;
      out.push({ id: pid, def: pf, race: pfRace, isShared });
    }
    return out;
  }

  findWeaponTypeUsages(typeId) {
    const wt = this.weaponTypesData;
    const prefabs = this.unitsVisualsData?.prefabs || {};
    const matchedPrefabs = new Set();
    for (const [pid, pf] of Object.entries(prefabs)) {
      if (pf?.weaponType && resolveWeaponTypeId(pf.weaponType, wt) === typeId) {
        matchedPrefabs.add(pid);
      }
    }

    const usedByUnits = [];
    for (const [uid, uVis] of Object.entries(this.unitsVisualsData?.units || {})) {
      if (!uVis) continue;
      let matched = false;
      for (const ld of loadoutsOf(uVis)) {
        for (const sock of HAND_SOCKETS) {
          const entry = ld.equipment?.[sock];
          const pid = entry?.prefab;
          if (pid && matchedPrefabs.has(pid)) matched = true;
          if (entry?.weaponType && resolveWeaponTypeId(entry.weaponType, wt) === typeId) matched = true;
        }
      }
      if (matched) usedByUnits.push(this.unitStatsData?.units?.[uid]?.name || uVis.displayName || uid);
    }

    const usedByHeroes = [];
    for (const [hid, hDef] of Object.entries(this.heroesData?.heroes || {})) {
      if (!hDef) continue;
      let matched = false;
      for (const ld of loadoutsOf(hDef)) {
        for (const sock of HAND_SOCKETS) {
          const pid = ld.equipment?.[sock]?.prefab;
          if (pid && matchedPrefabs.has(pid)) matched = true;
        }
      }
      if (hDef.mountedConfig?.equipment) {
        for (const sock of HAND_SOCKETS) {
          const pid = hDef.mountedConfig.equipment[sock]?.prefab;
          if (pid && matchedPrefabs.has(pid)) matched = true;
        }
      }
      if (matched) usedByHeroes.push(hDef.name || hDef.displayName || hid);
    }

    const fb = wt?.fallbacks || {};
    for (const [uid, list] of Object.entries(fb.byUnitId || {})) {
      if (Array.isArray(list) && list.some((t) => resolveWeaponTypeId(t, wt) === typeId)) {
        const label = this.unitStatsData?.units?.[uid]?.name || uid;
        if (!usedByUnits.includes(label)) usedByUnits.push(label);
      }
    }

    const prefabList = Array.from(matchedPrefabs);
    const inUse = prefabList.length > 0 || usedByUnits.length > 0 || usedByHeroes.length > 0;
    const typeLabel = wt?.types?.[typeId]?.label || typeId;
    const parts = [];
    if (prefabList.length) parts.push(`skins (${prefabList.join(', ')})`);
    if (usedByUnits.length) parts.push(`units (${usedByUnits.join(', ')})`);
    if (usedByHeroes.length) parts.push(`heroes (${usedByHeroes.join(', ')})`);
    const summaryText = inUse
      ? `Cannot delete "${typeLabel}": still used by ${parts.join('; ')}.`
      : '';

    return { inUse, prefabs: prefabList, units: usedByUnits, heroes: usedByHeroes, summaryText };
  }

  createWeaponType({ label = 'New Weapon Type', hands = 1, isRanged = false } = {}) {
    if (!this.weaponTypesData) this.weaponTypesData = dataRegistry.getWeaponTypesData();
    const typesMap = (this.weaponTypesData.types ||= {});
    const aliases = this.weaponTypesData.aliases || {};
    const baseLabel = String(label || 'New Weapon Type').trim() || 'New Weapon Type';
    const rawSlug = baseLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'weapon_type';
    let id = rawSlug;
    let n = 2;
    while (typesMap[id] || aliases[id]) id = `${rawSlug}_${n++}`;

    const cleanHands = Number(hands) === 2 ? 2 : 1;
    const ranged = Boolean(isRanged);
    typesMap[id] = migrateWeaponTypeDef({
      id,
      label: baseLabel,
      hands: cleanHands,
      isRanged: ranged,
      features: {
        melee: !ranged,
        ranged,
        block: false,
        build: false,
        mine: false,
        carry: false
      },
      grantsActions: [ranged ? 'shoot_bow' : 'attack_slash'],
      opensFormations: ranged ? ['skirmishCircle'] : [],
      opensModes: ranged ? ['fireAtWill', 'holdGround'] : ['holdGround'],
      parameterGroups: [ranged ? 'ranged' : 'melee'],
      iconKey: ranged ? 'archer' : 'swordsman',
      stow: {
        socket: cleanHands === 2 ? 'stow_back' : 'stow_hip_R',
        gripOffset: [0, 0, 0],
        gripRotation: [0, 0, 0]
      }
    });
    this.saveAll();
    return id;
  }

  renameWeaponType(typeId, newLabel) {
    const tDef = this.weaponTypesData?.types?.[typeId];
    if (!tDef) return false;
    const clean = String(newLabel || '').trim();
    if (!clean) return false;
    tDef.label = clean;
    this.scheduleSave();
    return true;
  }

  deleteWeaponType(typeId) {
    const typesMap = this.weaponTypesData?.types || {};
    if (!typesMap[typeId]) return { ok: false, error: `Unknown weapon type "${typeId}".` };
    if (Object.keys(typesMap).length <= 1) {
      return { ok: false, error: 'Cannot delete the last remaining weapon type.' };
    }
    const usage = this.findWeaponTypeUsages(typeId);
    if (usage.inUse) {
      return { ok: false, error: usage.summaryText };
    }
    delete typesMap[typeId];
    const aliases = this.weaponTypesData.aliases || {};
    for (const [k, v] of Object.entries(aliases)) {
      if (v === typeId) delete aliases[k];
    }
    this.saveAll();
    return { ok: true };
  }

  setWeaponTypeFeature(typeId, featureKey, enabled, config = null) {
    const tDef = this.weaponTypesData?.types?.[typeId];
    if (!tDef) return false;
    setWeaponTypeFeature(tDef, featureKey, enabled, config);
    this.saveAll();
    return true;
  }

  setWeaponTypeBuildLabel(typeId, label) {
    const tDef = this.weaponTypesData?.types?.[typeId];
    if (!tDef) return false;
    migrateWeaponTypeDef(tDef);
    if (!tDef.features.build) return false;
    tDef.features.build.label = String(label ?? '').trim() || 'Builder';
    this.scheduleSave();
    return true;
  }

  toggleWeaponTypeBuildTrait(typeId, traitId) {
    const tDef = this.weaponTypesData?.types?.[typeId];
    if (!tDef || !traitId) return false;
    migrateWeaponTypeDef(tDef);
    if (!tDef.features.build) return false;
    const set = new Set(tDef.features.build.traits || []);
    if (set.has(traitId)) set.delete(traitId);
    else set.add(traitId);
    tDef.features.build.traits = Array.from(set);
    this.saveAll();
    return true;
  }

  toggleWeaponTypeMineResource(typeId, resId) {
    const tDef = this.weaponTypesData?.types?.[typeId];
    if (!tDef || !resId) return false;
    migrateWeaponTypeDef(tDef);
    const f = resolveWeaponFeatures(tDef);
    const cur = new Set(f.mine?.resources || []);
    if (cur.has(resId)) cur.delete(resId);
    else cur.add(resId);
    setWeaponTypeFeature(tDef, 'mine', true, { resources: Array.from(cur) });
    this.saveAll();
    return true;
  }

  setWeaponTypeCarry(typeId, { bonus, passive } = {}) {
    const tDef = this.weaponTypesData?.types?.[typeId];
    if (!tDef) return false;
    migrateWeaponTypeDef(tDef);
    const cur = tDef.features.carry && typeof tDef.features.carry === 'object' ? tDef.features.carry : { enabled: true, bonus: 40, passive: true };
    const nextBonus = bonus !== undefined ? Math.max(0, Math.round(Number(bonus) || 0)) : cur.bonus;
    const nextPassive = passive !== undefined ? Boolean(passive) : cur.passive;
    setWeaponTypeFeature(tDef, 'carry', true, { bonus: nextBonus, passive: nextPassive });
    this.saveAll();
    return true;
  }

  toggleWeaponTypeCapability(typeId, listField, itemId) {
    const tDef = this.weaponTypesData?.types?.[typeId];
    if (!tDef || !itemId) return false;
    if (listField === 'parameterGroups') {
      const f = resolveWeaponFeatures(tDef);
      const map = { melee: 'melee', ranged: 'ranged', block: 'block', builds: 'build', mine: 'mine', carry: 'carry' };
      const fk = map[itemId];
      if (!fk) return false;
      setWeaponTypeFeature(tDef, fk, !f[fk]);
      this.saveAll();
      return true;
    }
    if (listField === 'grantsActions') {
      // Actions come from code: only combat / work actions that exist in the catalog can be ticked (never the common ones).
      const act = (this.weaponTypesData?.capabilities?.actions || []).find((a) => a.id === itemId);
      if (!act || act.category === 'common') return false;
    }
    if (!Array.isArray(tDef[listField])) tDef[listField] = [];
    const idx = tDef[listField].indexOf(itemId);
    if (idx >= 0) tDef[listField].splice(idx, 1);
    else tDef[listField].push(itemId);
    this.saveAll();
    return true;
  }

  /**
   * Move one weapon (prefab) into another weapon group. The group decides hands, actions, formations and modes,
   * so nothing else is stored on the weapon. Works for unit weapons and hero weapons.
   */
  setWeaponPrefabType(prefabId, typeId) {
    const wt = this.weaponTypesData;
    const resolved = resolveWeaponTypeId(typeId, wt);
    if (!resolved) return { ok: false, error: `Unknown weapon group "${typeId}".` };
    const heroPf = dataRegistry.getHeroesData()?.prefabs?.[prefabId];
    const domain = heroPf ? 'heroes' : 'units';
    const cur = heroPf || dataRegistry.getUnitsVisuals()?.prefabs?.[prefabId];
    if (!cur) return { ok: false, error: `Unknown weapon "${prefabId}".` };
    if (cur.weaponType === resolved) return { ok: true, unchanged: true };
    // Save pending lab edits first so the registry write below cannot clobber them.
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
      this.saveAll();
    }
    this._isSavingAll = true;
    try {
      const res = dataRegistry.savePrefab(prefabId, { ...cur, weaponType: resolved }, domain);
      if (!res.ok) {
        this.onStatus?.('error', res.error || 'Save rejected');
        return { ok: false, error: res.error || 'Save rejected' };
      }
      this._reloadFromRegistry();
      this.onStatus?.('saved', 'Saved');
      return { ok: true };
    } finally {
      this._isSavingAll = false;
    }
  }

  // ---- Linear Structures ----

  /** A brand-new partial building made from scratch: its own segment piece (stored once in buildings.buildings with partialOnly: true). */
  createLinearStructureType({ race = null } = {}) {
    if (!this.linearStructuresData) this.linearStructuresData = dataRegistry.getLinearStructures();
    const typesMap = (this.linearStructuresData.types ||= {});
    const bMap = (this.buildingsData.buildings ||= {});
    let n = 1;
    while (typesMap[`partial_${n}`] || bMap[`partial_${n}`] || bMap[`partial_${n}_piece`]) n++;
    const id = `partial_${n}`;
    const segId = `${id}_piece`;
    const cleanRace = race && race !== 'shared' ? race : null;
    const segDef = {
      id: segId,
      name: `New Partial Building ${n}`,
      ...(cleanRace ? { race: cleanRace } : {}),
      partialOnly: true,
      isCustom: true,
      ...(this._existingBuildTrait('builder') ? { buildRequirements: ['builder'] } : {}),
      isResourceDropoff: false,
      cost: { coins: 20, wood: 20, stone: 0, iron: 0 },
      description: '',
      footprintRadiusMeters: 2.5,
      footprintLength: 5,
      footprintWidth: 2,
      buildTimeTicks: 300,
      maxHp: 400,
      canAutoLevel: false,
      maxLevel: 1,
      damageStages: [70, 35],
      options: [],
      arrowProtectionPermille: 700,
      meleeProtectionPermille: 350
    };
    bMap[segId] = segDef;
    typesMap[id] = {
      id,
      label: segDef.name,
      kind: 'segment',
      ...(cleanRace ? { race: cleanRace } : {}),
      mode: 'stretch',
      stretchToFit: false,
      segmentBuildingId: segId,
      segmentLength: 5,
      hpScope: 'perSegment',
      anchors: { maxSpan: 25 },
      collapseWhen: 'never',
      walkable: null
    };
    const res = this.saveAll();
    if (!res?.ok) {
      delete typesMap[id];
      delete bMap[segId];
      return null;
    }
    return id;
  }

  renameLinearStructureId(oldId, newIdRaw) {
    const typesMap = this.linearStructuresData?.types;
    if (!typesMap || !typesMap[oldId]) return { ok: false, error: `Unknown structure "${oldId}".` };
    const nextId = String(newIdRaw || '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    if (!nextId) return { ok: false, error: 'Structure ID cannot be empty.' };
    if (nextId === oldId) return { ok: true, id: oldId };
    if (typesMap[nextId]) return { ok: false, error: `Structure ID "${nextId}" already exists.` };
    const prevSnapshot = deepClone(typesMap);
    const moved = { ...deepClone(typesMap[oldId]), id: nextId };
    delete typesMap[oldId];
    typesMap[nextId] = moved;
    const res = this.saveAll();
    if (!res?.ok) {
      this.linearStructuresData.types = prevSnapshot;
      return { ok: false, error: res?.error || 'Rename failed' };
    }
    return { ok: true, id: nextId };
  }

  findLinearStructureUsages(typeId) {
    const usages = [];
    const target = String(typeId || '').trim();
    if (!target) return usages;
    for (const [bid, bDef] of Object.entries(this.buildingsData?.buildings || {})) {
      if (!bDef) continue;
      if (bDef.linearStructureId === target) {
        usages.push(`Building "${bDef.name || bid}"`);
      }
      if (Array.isArray(bDef.slots)) {
        for (const s of bDef.slots) {
          if (s?.linearStructureId === target || (Array.isArray(s?.allowed) && s.allowed.some((a) => a?.linearStructureId === target))) {
            usages.push(`Slot "${s.label || s.id}" on "${bDef.name || bid}"`);
          }
        }
      }
    }
    return usages;
  }

  deleteLinearStructureType(typeId) {
    const typesMap = this.linearStructuresData?.types || {};
    const target = typesMap[typeId];
    if (!target) return { ok: false, error: `Unknown linear structure "${typeId}".` };
    if (Object.keys(typesMap).length <= 1) {
      return { ok: false, error: 'Cannot delete the last remaining linear structure type.' };
    }
    const usages = this.findLinearStructureUsages(typeId);
    if (usages.length > 0) {
      return {
        ok: false,
        error: `Cannot delete "${target.label || typeId}": still used by ${usages.join(', ')}.`
      };
    }
    const backup = deepClone(target);
    const pieceId = target.kind === 'building' ? target.id : target.segmentBuildingId;
    const bMap = this.buildingsData?.buildings || {};
    const pieceBackup = pieceId && bMap[pieceId]?.partialOnly ? deepClone(bMap[pieceId]) : null;
    delete typesMap[typeId];
    if (pieceBackup) {
      const stillReferenced =
        Object.values(typesMap).some((t) => (t.kind === 'building' ? t.id : t.segmentBuildingId) === pieceId) ||
        Object.values(bMap).some((b) => b && (b.slots?.allowed || []).some((a) => a?.buildingId === pieceId));
      if (!stillReferenced) delete bMap[pieceId];
    }
    const res = this.saveAll();
    if (!res?.ok) {
      typesMap[typeId] = backup;
      if (pieceBackup) bMap[pieceId] = pieceBackup;
      return { ok: false, error: res?.error || 'Delete rejected' };
    }
    return { ok: true };
  }

  destroy() {
    clearTimeout(this._saveTimer);
    if (this._unsubRegistry) {
      this._unsubRegistry();
      this._unsubRegistry = null;
    }
  }
}
