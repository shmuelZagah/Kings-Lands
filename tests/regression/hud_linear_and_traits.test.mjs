import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';

function makeDomHarness() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    key: (i) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    }
  };

  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _sync(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...cls) {
      for (const c of cls) if (c) this._set.add(c);
      this._el._className = [...this._set].join(' ');
    }
    remove(...cls) {
      for (const c of cls) this._set.delete(c);
      this._el._className = [...this._set].join(' ');
    }
    contains(c) {
      return this._set.has(c);
    }
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.id = '';
      this._className = '';
      this.classList = new FakeClassList(this);
      this.style = { setProperty() {} };
      this.dataset = {};
      this.attributes = {};
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this._innerHTML = '';
      this.textContent = '';
      this.title = '';
      this.type = '';
    }
    get className() {
      return this._className;
    }
    set className(v) {
      this._className = String(v || '');
      this.classList._sync(this._className);
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(v) {
      this._innerHTML = String(v || '');
      // Rebuild minimal queryable placeholders for orb containers if present in HTML
      const ids = [];
      const re = /id=["']([^"']+)["']/g;
      let m;
      while ((m = re.exec(this._innerHTML)) !== null) ids.push(m[1]);
      this.children = ids.map((id) => {
        const c = new FakeElement('div');
        c.id = id;
        c.parentNode = this;
        return c;
      });
    }
    appendChild(child) {
      if (!child) return child;
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    }
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains?.(target));
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    }
    getAttribute(k) {
      return this.attributes[k] ?? null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(evt) {
      const e = evt || {};
      e.stopPropagation = e.stopPropagation || (() => {});
      e.preventDefault = e.preventDefault || (() => {});
      for (const fn of this.listeners.get(e.type) || []) {
        fn(e);
      }
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1280, height: 800, right: 1280, bottom: 800 };
    }
    querySelector(sel) {
      if (sel.startsWith('#')) {
        return this._find((el) => el.id === sel.slice(1));
      }
      return null;
    }
    _find(pred) {
      if (pred(this)) return this;
      for (const c of this.children) {
        if (typeof c._find === 'function') {
          const hit = c._find(pred);
          if (hit) return hit;
        }
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (el) => {
        if (sel.startsWith('#') && el.id === sel.slice(1)) out.push(el);
        for (const c of el.children || []) walk(c);
      };
      walk(this);
      return out;
    }
  }

  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const ctx2d = new Proxy({}, { get: () => () => {} });
  const dom = {
    head,
    body,
    hidden: false,
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {},
    createElement(tag) {
      const el = new FakeElement(tag);
      if (tag === 'canvas') {
        el.width = 64;
        el.height = 64;
        el.getContext = () => ctx2d;
      }
      return el;
    },
    getElementById(id) {
      return head._find((e) => e.id === id) || body._find((e) => e.id === id);
    }
  };
  globalThis.document = dom;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    localStorage: globalThis.localStorage
  };
  return { FakeElement };
}

makeDomHarness();

const { dataRegistry } = await import('../../src/data/dataRegistry.js');
const { BuildingRadialMenu } = await import('../../src/ui/hud/buildingRadialMenu.js');
const { WorkerBuildChainMenu } = await import('../../src/ui/hud/workerBuildChainMenu.js');
const { GameState } = await import('../../src/sim/gameState.js');
const { FX_ONE } = await import('../../src/core/fx.js');

const engineConfig = JSON.parse(
  fs.readFileSync(new URL('../../src/data/shared/engineConfig.json', import.meta.url), 'utf8')
);

function resetAll() {
  globalThis.localStorage.clear();
  dataRegistry.resetToDefaults();
}

function makeCamera() {
  const cam = new THREE.PerspectiveCamera(50, 1280 / 800, 0.1, 2000);
  cam.position?.set?.(2048, 80, 1740);
  cam.updateMatrixWorld?.();
  cam.updateProjectionMatrix?.();
  return cam;
}

test('Task 4 & 5 BuildingRadialMenu: Citadel hides internal circle slots, shows inline garrison cells, and towers show Build linear buttons', () => {
  resetAll();
  const snapCfg = dataRegistry.getSimSnapshot();
  const gs = new GameState({ ...engineConfig, simSnapshot: snapCfg });
  const ledger = gs.economySystem.getTeamLedger(1);
  ledger.coins = 10000;
  ledger.wood = 10000;
  ledger.stone = 10000;
  ledger.iron = 10000;

  const issued = [];
  const commandBus = { issue: (type, payload) => issued.push({ type, payload }) };
  const simBridge = {
    getEconomyState: () => ({
      coins: ledger.coins,
      wood: ledger.wood,
      stone: ledger.stone,
      iron: ledger.iron,
      popUsed: 10,
      popCap: 80,
      teamUpgrades: {},
      companyStates: {},
      fallenHeroes: {},
      linearSpans: gs.packSnapshot().economy.linearSpans
    }),
    getInterpolatedBuildings: () => gs.packSnapshot().buildings
  };

  const domEl = document.createElement('canvas');
  const menu = new BuildingRadialMenu({
    camera: makeCamera(),
    domElement: domEl,
    simBridge,
    commandBus,
    synthAudio: null
  });

  const citadel = Array.from(gs.constructionSystem.buildings.values()).find((b) => b.team === 1 && b.type === 'citadel');
  assert.ok(citadel);

  // 1. Give Citadel garrison capacity (e.g. via data edit) and verify recruit options + empty cells appear WITHOUT circle slots menu
  citadel.maxGarrison = 2;
  menu.openForBuilding(citadel.id);
  menu.update();

  const orbNodes = menu.orbPanelEl.querySelector('#orb-action-nodes');
  assert.ok(orbNodes, 'citadel must render main orb action nodes');
  const titles = orbNodes.children.map((b) => b.title);
  assert.ok(titles.some((t) => /Royal Builders/i.test(t)), 'citadel shows recruit options');
  assert.ok(!titles.some((t) => /Add-ons/i.test(t)), 'Task 5: citadel must NOT show circle slots inside building options');
  assert.ok(orbNodes.children.some((b) => b.dataset.garrisonSlot === '0'), 'Task 5: shows empty garrison slot #1 inline');
  assert.ok(orbNodes.children.some((b) => b.dataset.garrisonSlot === '1'), 'Task 5: shows empty garrison slot #2 inline');

  // 2. Clicking external 3D slot pad (`openSlotForHost`) still opens the slot add-ons menu
  menu.openSlotForHost(citadel.id, 'slots', 0);
  menu.update();
  const slotAddons = menu.orbPanelEl.querySelector('#orb-slot-addons');
  assert.ok(slotAddons, 'clicking external 3D slot pad still opens host slot add-on selector');
  assert.ok(slotAddons.children.some((b) => b.dataset.slotAddonBuilding === 'watchtower'));

  // 3. Task 4: Watchtower (with maxGarrison: 2 + partialBases: fence, walkable_wall) shows empty cells + Build buttons
  const tower = gs.constructionSystem.createBuilding({
    type: 'watchtower',
    team: 1,
    xFx: 1920 * FX_ONE,
    zFx: 1860 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  assert.ok(tower);

  let startedLinear = null;
  menu.onStartLinearStructureFromBuilding = (typeId, bld) => {
    startedLinear = { typeId, bldId: bld.id, bldType: bld.type };
  };

  menu.openForBuilding(tower.id);
  menu.update();
  const towerOrb = menu.orbPanelEl.querySelector('#orb-action-nodes');
  assert.ok(towerOrb);
  const linearBtns = towerOrb.children.filter((b) => b.dataset.linearBuild);
  assert.ok(linearBtns.some((b) => b.dataset.linearBuild === 'walkable_wall'), 'watchtower must show Build Walkable Stone Wall button');
  assert.ok(linearBtns.some((b) => b.dataset.linearBuild === 'fence'), 'watchtower must show Build Timber Fence button');
  assert.equal(towerOrb.children.filter((b) => b.dataset.garrisonSlot !== undefined).length, 2, 'watchtower shows its 2 empty garrison cells inline alongside Build wall');

  const wallBtn = linearBtns.find((b) => b.dataset.linearBuild === 'walkable_wall');
  wallBtn.dispatchEvent({ type: 'mousedown', button: 0 });
  assert.deepEqual(startedLinear, { typeId: 'walkable_wall', bldId: tower.id, bldType: 'watchtower' });

  // 4. wall_tower & bridge_pillar (no garrison, no recruit options) show their Build partial buttons too
  const pillar = gs.constructionSystem.createBuilding({
    type: 'bridge_pillar',
    team: 1,
    xFx: 1938 * FX_ONE,
    zFx: 1860 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  assert.ok(pillar);
  menu.openForBuilding(pillar.id);
  menu.update();
  const pillarOrb = menu.orbPanelEl.querySelector('#orb-action-nodes');
  assert.ok(pillarOrb.children.some((b) => b.dataset.linearBuild === 'stone_bridge'), 'bridge_pillar must show Build Stone Bridge button');

  menu.close();
  resetAll();
});

test('Task 6 WorkerBuildChainMenu: lists all buildings allowed by build traits even when locked or unaffordable (styled unavailable)', () => {
  resetAll();
  const bData = dataRegistry.getBuildings();
  bData.buildingCategories = [{ id: 'military', name: 'Military' }];
  // House has requirement (citadel Lv 2 -> unmet) + barracks requires trait ['builder'] + custom fortress requires ['master_builder']
  bData.buildings.barracks.category = 'military';
  bData.buildings.barracks.requires = [{ building: 'citadel', level: 2 }];
  bData.buildings.siege_works.category = 'military';
  bData.buildings.siege_works.buildRequirements = ['master_builder'];

  let ecoState = { coins: 0, wood: 0, stone: 0, iron: 0 }; // cannot afford anything!
  const mockBuildings = [{ team: 1, type: 'citadel', isCompleted: true, level: 1 }];
  let pickedBuilding = null;

  const chain = new WorkerBuildChainMenu({
    buildingDefs: bData.buildings,
    canAffordBuildingFn: (def) => {
      const c = def?.cost || {};
      return ecoState.coins >= (c.coins || 0) && ecoState.wood >= (c.wood || 0);
    },
    unmetRequirementsFn: (def) => (def?.requires || []).filter((r) => !mockBuildings.some((b) => b.type === r.building && b.level >= r.level)),
    getEconomyFn: () => ecoState,
    onSelectBuildingType: (k) => { pickedBuilding = k; }
  });

  // Select standard builder (['builder']) -> sees barracks (locked AND unaffordable!) & walkable_wall, NOT siege_works (master_builder)
  chain.setBuilderTraits([['builder']]);
  assert.ok(chain.chainButtons.has('barracks'), 'locked + unaffordable building allowed by traits must be listed');
  assert.ok(chain.chainButtons.has('house'), 'affordable/unaffordable building allowed by traits must be listed');
  assert.equal(chain.chainButtons.has('siege_works'), false, 'building requiring unowned trait must NOT be listed');
  assert.equal(chain.chainRootEl.querySelector?.('[data-linear-structure]') ?? null, null, 'partial buildings are never offered in the worker bar (they grow out of a tower / pillar)');
  assert.equal(chain.chainButtons.has('fence_segment'), false, 'structure pieces are not listed');
  for (const id of ['wall_tower', 'wall_gate']) {
    assert.equal(chain.chainButtons.has(id), false, `${id} is built on another building, so workers never see it`);
  }
  for (const id of ['stairs_tower', 'bridge_pillar']) {
    assert.equal(chain.chainButtons.has(id), true, `${id} is a normal building workers can place (they have the build traits)`);
  }

  const barracksBtn = chain.chainButtons.get('barracks');
  assert.equal(barracksBtn.dataset.unavailable, 'true', 'locked/unaffordable button marked unavailable initially');
  assert.equal(barracksBtn.getAttribute('aria-disabled'), 'true');

  // Clicking unavailable button must NOT select placement
  barracksBtn.dispatchEvent({ type: 'click' });
  assert.equal(pickedBuilding, null);

  // Grant enough resources -> house unlocks, barracks STILL locked (Citadel Lv 1 < Lv 2)
  ecoState = { coins: 5000, wood: 5000, stone: 5000, iron: 5000 };
  chain.refreshStyles(null, null);
  assert.equal(chain.chainButtons.get('house').dataset.unavailable, 'false');
  assert.equal(barracksBtn.dataset.unavailable, 'true', 'barracks stays unavailable while requires unmet');

  // Now switch to unit with ['builder', 'master_builder'] -> siege_works appears!
  chain.setBuilderTraits([['builder', 'master_builder']]);
  assert.ok(chain.chainButtons.has('siege_works'), 'adding master_builder trait reveals siege_works immediately');

  chain.chainRootEl?.remove();
  chain.tooltipEl?.remove();
  resetAll();
});
