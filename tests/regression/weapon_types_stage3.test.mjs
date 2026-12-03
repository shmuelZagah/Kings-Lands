import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { dataRegistry } from "../../src/data/dataRegistry.js";
import { applySimSnapshot, buildSimSnapshot } from "../../src/sim/simConfig.js";
import { UnitsBuildingsStateManager } from "../../src/tools/units_buildings/unitsBuildingsStateManager.js";
import { renderUnitRightInspectorHtml } from "../../src/tools/units_buildings/unitsTabRenderer.js";
import { computeCapabilitiesForLoadout } from "../../src/sim/combatCapabilitiesRegistry.js";
import { getEquipmentCombatBase } from "../../src/tools/studio/clipResolver.js";
import { resolveAutoUnitIconKey } from "../../src/ui/hud/unitIconsCatalog.js";

function createFakeEl() {
  return {
    innerHTML: "",
    textContent: "",
    className: "",
    dataset: {},
    style: {},
    title: "",
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() { return false; }
    },
    appendChild() {},
    addEventListener() {},
    removeAttribute() {},
    setAttribute() {},
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
}

describe("Stage 3: Units Lab single weapon-type selector, parameterGroups, Studio skin filter, and consumers", () => {
  it("Units Tab renders single weapon-type selectors per hand (no prefab dropdowns) and enforces 2H hand lock", () => {
    dataRegistry.resetToDefaults();
    const sm = new UnitsBuildingsStateManager();

    const swordsmanHtml = renderUnitRightInspectorHtml(sm, "swordsman", "main");
    assert.ok(swordsmanHtml.includes('data-unit-weapon-type="weapon_socket_R"'), "Right hand weapon-type selector must exist");
    assert.ok(swordsmanHtml.includes('data-unit-weapon-type="weapon_socket_L"'), "Left hand weapon-type selector must exist");
    assert.ok(!swordsmanHtml.includes("data-unit-weapon="), "Legacy per-prefab [data-unit-weapon] dropdown must be gone");
    assert.ok(!swordsmanHtml.includes('<option value="ravan_prince_sword"'), "Individual prefab skins must not appear in Units Lab dropdown");
    assert.ok(swordsmanHtml.includes('<option value="melee_one_hand" selected>'), "Swordsman R hand defaults to melee_one_hand");
    assert.ok(swordsmanHtml.includes('<option value="shield" selected>'), "Swordsman L hand defaults to shield");

    const archerHtml = renderUnitRightInspectorHtml(sm, "archer", "main");
    assert.match(archerHtml, /data-unit-weapon-type="weapon_socket_R"[^>]*disabled/, "Archer R hand must be disabled while holding 2H ranged in L");

    const testUnitId = sm.createNewUnit({ name: "Stage3 Test Guard", weaponR: "melee_one_hand", weaponL: "shield" });
    assert.ok(testUnitId, "Created test unit using weapon type IDs");
    assert.equal(sm.unitsVisualsData.units[testUnitId].equipment.weapon_socket_R.weaponType, "melee_one_hand");
    assert.ok(sm.unitsVisualsData.units[testUnitId].equipment.weapon_socket_R.prefab, "First skin of melee_one_hand auto-assigned");

    sm.setUnitLoadoutWeaponType(testUnitId, "main", "weapon_socket_R", "melee_two_hand");
    const visAfter2H = sm.unitsVisualsData.units[testUnitId];
    assert.equal(visAfter2H.equipment.weapon_socket_R.weaponType, "melee_two_hand");
    assert.equal(visAfter2H.equipment.weapon_socket_L, undefined, "2H type clears the other hand");
    const htmlAfter2H = renderUnitRightInspectorHtml(sm, testUnitId, "main");
    assert.match(htmlAfter2H, /data-unit-weapon-type="weapon_socket_L"[^>]*disabled/, "L hand selector disabled while R holds 2H type");

    dataRegistry.resetToDefaults();
  });

  it("Parameter panels (Melee / Ranged / Shield / Anti-Charge) are driven dynamically by parameterGroups and opensFormations", () => {
    dataRegistry.resetToDefaults();
    const sm = new UnitsBuildingsStateManager();
    const customId = sm.createWeaponType({ label: "Glaive Custom", hands: 1, isRanged: false });
    const customType = sm.weaponTypesData.types[customId];
    customType.parameterGroups = ["melee", "block"];
    customType.opensFormations = ["spearWall"];
    sm.saveAll();

    const unitId = sm.createNewUnit({ name: "Stage3 Glaive Unit" });
    sm.setUnitLoadoutWeaponType(unitId, "main", "weapon_socket_R", customId);

    const eq = sm.unitsVisualsData.units[unitId].equipment;
    assert.equal(eq.weapon_socket_R.weaponType, customId);
    assert.equal(eq.weapon_socket_R.prefab, undefined, "0-skin custom type stores weaponType cleanly without crashing");

    const caps = computeCapabilitiesForLoadout(
      sm.unitStatsData.units[unitId],
      sm.unitsVisualsData.units[unitId],
      sm.unitsVisualsData,
      "main",
      sm.unitStatsData.formationRules,
      sm.weaponTypesData
    );
    assert.ok(caps.weaponTypes.includes(customId), "computeCapabilitiesForLoadout recognizes 0-skin custom weapon type");
    assert.ok(caps.formations.some((f) => f.id === "spearWall" && f.eligible), "Custom type unlocks spearWall");

    const html = renderUnitRightInspectorHtml(sm, unitId, "main");
    assert.ok(html.includes("<span>Melee Weapon</span>"), "parameterGroups ['melee','block'] renders Melee Weapon panel");
    assert.ok(html.includes("<span>Shield</span>"), "parameterGroups ['melee','block'] renders Shield panel");
    assert.ok(html.includes("Anti-Charge"), "opensFormations ['spearWall'] shows Anti-Charge inside Shield panel");
    assert.ok(!html.includes("<span>Ranged Weapon</span>"), "Non-ranged parameterGroups omits Ranged Weapon panel");

    // Verify custom melee+ranged hybrid shows both panels without duplicating windupTicks
    sm.weaponTypesData.types[customId].parameterGroups = ["melee", "ranged"];
    sm.weaponTypesData.types[customId].isRanged = true;
    sm.saveAll();
    const hybridHtml = renderUnitRightInspectorHtml(sm, unitId, "main");
    assert.ok(hybridHtml.includes("<span>Melee Weapon</span>"), "Hybrid parameterGroups includes Melee Weapon");
    assert.ok(hybridHtml.includes("<span>Ranged Weapon</span>"), "Hybrid parameterGroups includes Ranged Weapon");
    const windupCount = (hybridHtml.match(/data-unit-field="windupTicks"/g) || []).length;
    assert.equal(windupCount, 1, "windupTicks must render only once when both Melee & Ranged panels are visible");

    dataRegistry.resetToDefaults();
  });

  it("Animation Lab filters hand weapon skins to the type assigned in Units Lab and preserves weaponType", async () => {
    dataRegistry.resetToDefaults();
    const origDoc = globalThis.document;
    globalThis.document = {
      getElementById: () => null,
      createElement: () => createFakeEl(),
      body: createFakeEl(),
      addEventListener: () => {}
    };
    try {
      const { studioGearAndPoseMethods } = await import("../../src/tools/studio/studioGearAndPose.js");
      const gearHost = createFakeEl();
      const sm = new UnitsBuildingsStateManager();
      const ctx = {
        entityCategory: "units",
        currentUnitId: "swordsman",
        currentFaction: "human",
        currentLoadout: "main",
        unitsData: dataRegistry.getCombinedVisuals({ includeWeaponTypes: true }),
        selectedSocketName: "weapon_socket_R",
        gripJoint: null,
        currentUnitGroup: {
          userData: {
            sockets: {
              weapon_socket_R: {},
              weapon_socket_L: {},
              head: {},
              torso: {}
            }
          }
        },
        _slotOf(j) {
          if (j === "weapon_socket_R" || j === "weapon_socket_L") return "hand";
          if (j === "head") return "head";
          if (j === "torso") return "chest";
          return null;
        },
        _prefabSlot(pf) {
          return pf?.slot || (pf?.weaponType ? "hand" : null);
        },
        _pairedCounterpartJoint() { return null; },
        _pairedCounterpartPrefab() { return null; },
        _friendlyPrefabLabel(id, pf) { return pf?.name || id; },
        _ensureArrowConfig() { return { style: "bodkin" }; },
        _hasBowEquipped() { return false; },
        _actionList() { return { list: [], notes: {}, why: {} }; },
        _restowAll() {},
        _markHeroVisualDirty() {},
        _spawnStudioUnit() {},
        _selectJoint() {},
        _beginEdit() {},
        _toast() {},
        _eq() { return ctx.unitsData.units[ctx.currentUnitId].equipment; },
        timelineEditor: { refreshClipList() {} },
        stateManager: sm,
        rootContainer: { querySelector: (sel) => (sel === "#insp-gear" ? gearHost : null) },
        _renderGearPanel: studioGearAndPoseMethods._renderGearPanel,
        _equipSlot: studioGearAndPoseMethods._equipSlot
      };

      ctx._renderGearPanel();
      const rSelectMatch = gearHost.innerHTML.match(/id="gear-sel-weapon_socket_R"[^>]*>([\s\S]*?)<\/select>/);
      assert.ok(rSelectMatch, "Right hand selector rendered in Studio");
      assert.ok(!/id="gear-sel-weapon_socket_R"[^>]*disabled/.test(gearHost.innerHTML), "Right hand skin selector must be enabled when a weapon type is set");
      assert.ok(rSelectMatch[1].includes('value="sword"'), "Includes sword skin (melee_one_hand)");
      assert.ok(rSelectMatch[1].includes('value="ravan_prince_sword"'), "Includes other melee_one_hand skins");
      assert.ok(!rSelectMatch[1].includes('value="bow"'), "Excludes bow skin from melee_one_hand slot");
      assert.ok(!rSelectMatch[1].includes('value="shield"'), "Excludes shield skin from melee_one_hand slot");

      // Archer R hand has no weapon type -> remains disabled
      ctx.currentUnitId = "archer";
      ctx._renderGearPanel();
      assert.match(gearHost.innerHTML, /id="gear-sel-weapon_socket_R"[^>]*disabled/, "Empty hand with no weapon type stays disabled in Studio");

      // Switching R skin on swordsman preserves weaponType
      ctx.currentUnitId = "swordsman";
      ctx._equipSlot("weapon_socket_R", "ravan_prince_sword");
      assert.equal(ctx.unitsData.units.swordsman.equipment.weapon_socket_R.prefab, "ravan_prince_sword");
      assert.equal(ctx.unitsData.units.swordsman.equipment.weapon_socket_R.weaponType, "melee_one_hand");
    } finally {
      globalThis.document = origDoc;
      dataRegistry.resetToDefaults();
    }
  });

  it("Consumers (clipResolver, unitIconsCatalog, unitTacticalOrb) resolve weapon types and custom formations from data", async () => {
    dataRegistry.resetToDefaults();
    const sm = new UnitsBuildingsStateManager();
    const customId = sm.createWeaponType({ label: "Throwing Spear", hands: 1, isRanged: true });
    sm.weaponTypesData.types[customId].grantsActions = ["throw_javelin"];
    sm.weaponTypesData.capabilities.formations.push({
      id: "ringWall",
      labelEn: "Ring Wall",
      toggleLabel: "Square ↔ Ring Wall",
      requiresMounted: false,
      defaultEnabled: true
    });
    const snap = buildSimSnapshot({
      unitStats: sm.unitStatsData,
      buildings: sm.buildingsData,
      unitsVisuals: sm.unitsVisualsData,
      heroes: dataRegistry.getHeroes(),
      weaponTypes: sm.weaponTypesData
    }, 99);
    applySimSnapshot(snap);

    const clipBase = getEquipmentCombatBase(
      { weapon_socket_R: { weaponType: customId } },
      sm.unitsVisualsData.prefabs,
      null,
      sm.weaponTypesData
    );
    assert.equal(clipBase, "throw_javelin", "clipResolver resolves attack clip base from entry.weaponType");

    assert.equal(resolveAutoUnitIconKey({}, "", ["ranged"], sm.weaponTypesData), "archer");
    assert.equal(resolveAutoUnitIconKey({}, "", ["melee_long_one_hand", "shield"], sm.weaponTypesData), "spearman");
    assert.equal(resolveAutoUnitIconKey({}, "", ["melee_two_hand"], sm.weaponTypesData), "axe");
    assert.equal(resolveAutoUnitIconKey({}, "", ["shield"], sm.weaponTypesData), "shield");

    const origDoc = globalThis.document;
    const fakeFormBtn = createFakeEl();
    const fakeEls = {
      "phase4-orb-dial-panel": null
    };
    const rootFake = {
      ...createFakeEl(),
      querySelector: (s) => {
        if (s === "#rp-btn-formation") return fakeFormBtn;
        return fakeEls[s] || createFakeEl();
      },
      querySelectorAll: () => []
    };
    globalThis.document = {
      getElementById: (id) => (id === "phase4-orb-dial-panel" ? null : createFakeEl()),
      createElement: () => rootFake,
      body: createFakeEl(),
      addEventListener: () => {}
    };
    try {
      const { UnitTacticalOrb } = await import("../../src/ui/hud/unitTacticalOrb.js");
      const orb = new UnitTacticalOrb({});
      orb._els = { formBtn: fakeFormBtn };
      const map = new Map([[1, "square"]]);
      orb.refreshFormationButtonOnly(
        [{ companyId: 1, unitType: "swordsman", formation: "square" }],
        map,
        { 1: { formation: "square", secondaryFormation: "ringWall" } }
      );
      assert.ok(fakeFormBtn.title.includes("Ring Wall"), `Orb title must read custom formation labelEn ("Ring Wall"), got "${fakeFormBtn.title}"`);
    } finally {
      globalThis.document = origDoc;
      applySimSnapshot(buildSimSnapshot(dataRegistry.getBundle ? dataRegistry.getBundle() : {
        unitStats: dataRegistry.getUnitStats(),
        buildings: dataRegistry.getBuildings(),
        unitsVisuals: dataRegistry.getCombinedVisuals(),
        heroes: dataRegistry.getHeroes(),
        weaponTypes: dataRegistry.getWeaponTypesData()
      }, 1));
      dataRegistry.resetToDefaults();
    }
  });
});
