/**
 * Kings Lands — Studio & Game Weapon Rules (src/tools/studio/weaponRules.js)
 *
 * Pure helpers over the shared `weaponTypes.json` data record + prefab definitions.
 * Legacy ids (`melee_short`, `melee_long`, `bow`, `thrown`, `shield`) resolve transparently
 * through `weaponTypes.aliases` so existing data & prefabs keep working without modification.
 */

let _defaultWeaponTypes = null;
export function registerDefaultWeaponTypes(wt) {
  _defaultWeaponTypes = wt && wt.types ? wt : null;
}

export const HAND_SOCKETS = Object.freeze(['weapon_socket_R', 'weapon_socket_L']);
/** Body points an item is carried on while it is NOT in a hand. They are plain joints of the unit (no meshes). */
export const STOW_SOCKETS = Object.freeze(['stow_back', 'stow_hip_R', 'stow_hip_L']);
export const EQUIPMENT_SOCKETS = Object.freeze([...HAND_SOCKETS, ...STOW_SOCKETS]);

const QUIVER_DEFAULT = { socket: 'quiver_back', gripOffset: [0, 0.02, -0.06], gripRotation: [0, 0, 0.18] };

export function weaponTypesOfData(dataOrWt = null) {
  if (dataOrWt && typeof dataOrWt === 'object') {
    if (dataOrWt.types && typeof dataOrWt.types === 'object') return dataOrWt;
    if (dataOrWt.weaponTypes?.types && typeof dataOrWt.weaponTypes.types === 'object') return dataOrWt.weaponTypes;
  }
  return _defaultWeaponTypes || { aliases: {}, rules: {}, fallbacks: {}, capabilities: { actions: [], formations: [], modes: [], parameterGroups: [] }, types: {} };
}

export function resolveWeaponTypeId(rawId, dataOrWt = null) {
  if (!rawId || typeof rawId !== 'string') return null;
  const wt = weaponTypesOfData(dataOrWt);
  const types = wt?.types || {};
  if (types[rawId]) return rawId;
  const aliased = wt?.aliases?.[rawId];
  if (aliased && types[aliased]) return aliased;
  return null;
}

export function weaponTypeDefOf(typeId, dataOrWt = null) {
  const wt = weaponTypesOfData(dataOrWt);
  const resolved = resolveWeaponTypeId(typeId, wt);
  return resolved ? wt?.types?.[resolved] || null : null;
}

export function weaponTypesList(dataOrWt = null) {
  const wt = weaponTypesOfData(dataOrWt);
  return Object.values(wt?.types || {});
}

export function rulesOf(dataOrWt = null) {
  const wt = weaponTypesOfData(dataOrWt);
  const r = wt?.rules || {};
  const types = {};
  for (const [id, tDef] of Object.entries(wt?.types || {})) {
    types[id] = { grants: Array.isArray(tDef?.grantsActions) ? tDef.grantsActions : [] };
  }
  return {
    always: r.alwaysActions || ['take_damage', 'die', 'knocked_down', 'victory_cheer'],
    types,
    twoHandedGrants: r.twoHandedGrants || ['block'],
    defaultAttack: r.defaultAttack ?? 'attack_slash',
    switchGrants: r.switchGrants || ['switch_weapon'],
    attackIds: (wt?.capabilities?.actions || []).filter((a) => a?.isAttack).map((a) => a.id)
  };
}

export const weaponTypeOf = (prefabDef, dataOrWt = null) =>
  resolveWeaponTypeId(prefabDef?.weaponType, dataOrWt);

/** Hands are defined by the weapon GROUP (type). A prefab-level `twoHanded` flag is only the fallback for a prefab without a group. */
export const isTwoHanded = (prefabDef, dataOrWt = null) => {
  const tDef = weaponTypeDefOf(prefabDef?.weaponType, dataOrWt);
  if (tDef) return Number(tDef.hands) === 2;
  return prefabDef?.twoHanded === true;
};

export function getStowDefault(typeId, dataOrWt = null) {
  const tDef = weaponTypeDefOf(typeId, dataOrWt);
  if (tDef?.stow && typeof tDef.stow === 'object') {
    return {
      socket: tDef.stow.socket || 'stow_back',
      gripOffset: Array.isArray(tDef.stow.gripOffset) ? tDef.stow.gripOffset : [0, 0, 0],
      gripRotation: Array.isArray(tDef.stow.gripRotation) ? tDef.stow.gripRotation : [0, 0, 0]
    };
  }
  return { socket: 'stow_back', gripOffset: [0, 0, 0], gripRotation: [0, 0, 0] };
}

/** Build stow map from registered/default weaponTypes data (used as fallback by studioGearAndPose). */
export function buildStowDefaultsMap(dataOrWt = null) {
  const wt = weaponTypesOfData(dataOrWt);
  const out = {};
  for (const [id, tDef] of Object.entries(wt?.types || {})) {
    if (tDef?.stow) out[id] = tDef.stow;
  }
  for (const [alias, target] of Object.entries(wt?.aliases || {})) {
    if (out[target] && !out[alias]) out[alias] = out[target];
  }
  return out;
}

export const STOW_DEFAULTS = new Proxy({}, {
  get(_t, prop) {
    if (typeof prop !== 'string') return undefined;
    return buildStowDefaultsMap()[prop];
  },
  ownKeys() {
    return Object.keys(buildStowDefaultsMap());
  },
  getOwnPropertyDescriptor(_t, prop) {
    const map = buildStowDefaultsMap();
    if (!(prop in map)) return undefined;
    return { enumerable: true, configurable: true, value: map[prop] };
  }
});

/**
 * LOADOUTS: a unit can switch between named sets of equipment (shield + sword <-> spear, bow <-> knife ...).
 */
export const MAIN_LOADOUT = 'main';
export function loadoutsOf(unitDef) {
  const out = [{ id: MAIN_LOADOUT, label: 'Main', equipment: unitDef?.equipment || {} }];
  for (const [id, l] of Object.entries(unitDef?.loadouts || {})) out.push({ id, label: l?.label || id, equipment: l?.equipment || {} });
  return out;
}
export const equipmentOf = (unitDef, loadoutId) => (!loadoutId || loadoutId === MAIN_LOADOUT ? (unitDef?.equipment || {}) : (unitDef?.loadouts?.[loadoutId]?.equipment || {}));
/**
 * What a unit's tools give it, from its gear: { work: builds, mining: ['wood', ...], carryBonus }.
 * Everything in the Main gear set counts; items in the other gear sets count only when their weapon group is Passive
 * (a passive item helps all the time, an active one only while it is the set in use).
 */
export function workToolsOf(unitDef, prefabs, dataOrWt = null) {
  const wt = weaponTypesOfData(dataOrWt);
  let work = false;
  let carryBonus = 0;
  const mining = new Set();
  for (const ld of loadoutsOf(unitDef)) {
    for (const entry of Object.values(ld.equipment || {})) {
      if (!entry) continue;
      const id = (entry.weaponType && resolveWeaponTypeId(entry.weaponType, wt)) || weaponTypeOf(prefabs?.[entry.prefab], wt);
      const def = id ? wt?.types?.[id] : null;
      if (!def) continue;
      if (ld.id !== MAIN_LOADOUT && !def.isPassive) continue;
      if (def.isWorkTool) work = true;
      for (const r of def.miningTypes || []) mining.add(r);
      carryBonus += Math.max(0, Number(def.carryBonus) || 0);
    }
  }
  return { work, mining: [...mining], carryBonus };
}
/** A unit shaped as if `loadoutId` were its only equipment: lets the single-loadout helpers below work per loadout. */
export const asLoadout = (unitDef, loadoutId) => ({ ...unitDef, equipment: equipmentOf(unitDef, loadoutId) });

/** Items currently in the unit's hands: [{ socket, id, def, type, twoHanded }] */
export function heldItems(data, unitDef) {
  const wt = weaponTypesOfData(data);
  const out = [];
  for (const socket of HAND_SOCKETS) {
    const entry = unitDef?.equipment?.[socket];
    const id = entry?.prefab;
    const def = id ? data?.prefabs?.[id] : null;
    const explicitType = entry?.weaponType ? resolveWeaponTypeId(entry.weaponType, wt) : null;
    const type = explicitType || weaponTypeOf(def, wt);
    if (def || type) {
      const tDef = type ? wt?.types?.[type] : null;
      out.push({ socket, id: id || type, def, type, twoHanded: tDef ? Number(tDef.hands) === 2 : def?.twoHanded === true });
    }
  }
  return out;
}

/** The hand that cannot hold anything because the other one holds a two-handed weapon (or null). */
export function lockedHand(_data, _unitDef) {
  return null;
}

/** Two one-handed melee weapons of the same type, one per hand. */
export function isDualWield(data, unitDef) {
  const wt = weaponTypesOfData(data);
  const held = heldItems(data, unitDef);
  if (held.length !== 2) return false;
  if (held.some((h) => h.twoHanded || Number(wt?.types?.[h.type]?.hands) === 2)) return false;
  if (!held[0].type || held[0].type !== held[1].type) return false;
  const tDef = wt?.types?.[held[0].type];
  return Boolean(tDef && !tDef.isRanged && (tDef.parameterGroups || []).includes('melee'));
}

/**
 * Which actions does this unit have, and why?
 * Returns { actions: [base...] (ACTION order), why: { base: ['sword (melee_one_hand)', ...] } }
 */
export function grantedActions(data, unitDef, actionOrder = [], { allLoadouts = false } = {}) {
  const wt = weaponTypesOfData(data);
  const rules = rulesOf(wt);
  const why = {};
  const give = (action, reason) => { if (!(why[action] = why[action] || []).includes(reason)) why[action].push(reason); };
  for (const a of rules.always || []) give(a, 'everyone');
  const sets = allLoadouts ? loadoutsOf(unitDef).map((l) => asLoadout(unitDef, l.id)) : [unitDef];
  for (const u of sets) {
    for (const h of heldItems({ prefabs: data?.prefabs, weaponTypes: wt }, u)) {
      for (const a of rules.types?.[h.type]?.grants || []) give(a, `${h.id} (${h.type})`);
      if (h.twoHanded) for (const a of rules.twoHandedGrants || []) give(a, `${h.id} (two-handed)`);
    }
  }
  const ATTACKS = rules.attackIds?.length ? rules.attackIds : ['attack_slash', 'attack_thrust', 'shoot_bow', 'throw_javelin', 'attack_bash'];
  const dflt = rules.defaultAttack;
  if (dflt && !Object.keys(why).some((a) => ATTACKS.includes(a))) give(dflt, 'default attack');
  if (allLoadouts && loadoutsOf(unitDef).length > 1) for (const a of rules.switchGrants || ['switch_weapon']) give(a, 'several loadouts');
  const keys = Object.keys(why);
  const actions = [...actionOrder.filter((a) => keys.includes(a)), ...keys.filter((a) => !actionOrder.includes(a))];
  return { actions, why };
}

/** Does the unit's body already have a mesh whose name matches (e.g. an archer's built-in quiver)? */
export function bodyHasMesh(unitDef, re) {
  const walk = (tree) => Object.values(tree || {}).some((n) => n && ((n.meshes || []).some((m) => re.test(m?.name || '')) || walk(n.children)));
  return walk(unitDef?.hierarchy) || walk(unitDef?.mountHierarchy);
}

/**
 * Work out what each loadout carries on its body (back / hips) and write it into the equipment as `auto: true` entries:
 *   - the weapons the OTHER loadout holds in its hands, and
 *   - any companion configured on a weapon type in hand (e.g. companion: 'quiver').
 */
export function restow(data, unitDef) {
  const wt = weaponTypesOfData(data);
  const added = [];
  const lds = loadoutsOf(unitDef);
  for (const l of lds) {
    const eq = l.equipment;
    const prev = {};
    for (const sk of [...STOW_SOCKETS, 'quiver_back']) if (eq[sk]?.auto) { prev[`${sk}|${eq[sk].prefab}`] = eq[sk]; delete eq[sk]; }
    if (eq.stow_back && /^quiver/i.test(eq.stow_back.prefab || '')) {
      if (!eq.quiver_back) eq.quiver_back = { ...eq.stow_back };
      delete eq.stow_back;
    }
    const wanted = [];
    const companionOfEntry = (entry) => {
      if (!entry) return null;
      const tId = entry.weaponType
        ? resolveWeaponTypeId(entry.weaponType, wt)
        : (entry.prefab ? weaponTypeOf(data?.prefabs?.[entry.prefab], wt) : null);
      return tId ? wt?.types?.[tId]?.companion || null : null;
    };
    const needsQuiver = lds.some((anyLd) =>
      HAND_SOCKETS.some((hs) => companionOfEntry(anyLd.equipment?.[hs]) === 'quiver')
    );
    if (needsQuiver) {
      const existingQuiver = eq.quiver_back?.prefab || '';
      if (!existingQuiver && data?.prefabs?.quiver) {
        eq.quiver_back = {
          prefab: 'quiver',
          gripOffset: [...QUIVER_DEFAULT.gripOffset],
          gripRotation: [...QUIVER_DEFAULT.gripRotation],
          auto: true
        };
      }
    } else if (eq.quiver_back?.auto) {
      delete eq.quiver_back;
    }
    for (const o of lds) {
      if (o.id === l.id) continue;
      for (const hs of HAND_SOCKETS) {
        const id = o.equipment?.[hs]?.prefab;
        const def = id && data?.prefabs?.[id];
        if (def) {
          const tId = weaponTypeOf(def, wt);
          wanted.push({ id, d: getStowDefault(tId, wt) });
        }
      }
    }
    const have = new Set(Object.values(eq).map((e) => e?.prefab).filter(Boolean));
    for (const w of wanted) {
      if (have.has(w.id)) continue;
      const socket = [w.d.socket, ...STOW_SOCKETS].find((sk) => !eq[sk]);
      if (!socket) continue;
      const old = prev[`${socket}|${w.id}`];
      eq[socket] = { prefab: w.id, gripOffset: [...(old?.gripOffset || w.d.gripOffset)], gripRotation: [...(old?.gripRotation || w.d.gripRotation)], auto: true };
      have.add(w.id);
      if (!old) added.push({ loadout: l.id, socket, id: w.id });
    }
  }
  return added;
}

/** Kept for older callers: re-stow everything, report what was added to `loadoutId`. */
export function autoStow(data, unitDef, loadoutId) {
  return restow(data, unitDef).filter((a) => a.loadout === (loadoutId || MAIN_LOADOUT));
}
