import test from 'node:test';
import assert from 'node:assert/strict';
import { dataRegistry } from '../../src/data/dataRegistry.js';
import { applySimSnapshot } from '../../src/sim/simConfig.js';
import { MovementSystem } from '../../src/sim/systems/movementSystem.js';
import { renderUnitRightInspectorHtml } from '../../src/tools/units_buildings/unitsTabRenderer.js';

const profile = (id) => Object.create(MovementSystem.prototype).getPhysicsProfile({ unitTypeIdx: 1, unitType: id });

test('area damage is per-unit data: unset keeps the engine default, a value reaches the sim profile', () => {
  dataRegistry.resetToDefaults();
  applySimSnapshot(dataRegistry.getSimSnapshot());
  assert.equal(profile('ballista').splashRadiusFx, undefined, 'unset: the shot code falls back to the classic siege default');
  const st = dataRegistry.getUnitStats();
  st.units.ballista.splashRadiusMeters = 3;
  st.units.ballista.splashDamagePercent = 60;
  st.units.archer.splashRadiusMeters = 0;
  assert.equal(dataRegistry.saveUnitStats(st).ok, true);
  applySimSnapshot(dataRegistry.getSimSnapshot());
  assert.equal(profile('ballista').splashRadiusFx, 3072);
  assert.equal(profile('ballista').splashPermille, 600);
  assert.equal(profile('archer').splashRadiusFx, 0, '0 = single target');
  dataRegistry.resetToDefaults();
  applySimSnapshot(dataRegistry.getSimSnapshot());
});

const html = (id) => {
  dataRegistry.resetToDefaults();
  const sm = { unitStatsData: dataRegistry.getUnitStats(), unitsVisualsData: dataRegistry.getUnitsVisuals(), buildingsData: dataRegistry.getBuildings() };
  return renderUnitRightInspectorHtml(sm, id);
};

test('units lab: Size label, durations in seconds, no blacksmith block, sections follow the weapon', () => {
  const sword = html('swordsman');
  assert.match(sword, />Size</);
  assert.doesNotMatch(sword, />Radius \(m\)</);
  assert.doesNotMatch(sword, /Blacksmith/);
  assert.doesNotMatch(sword, /\(t\)/);
  assert.match(sword, /data-unit-field="windupTicks"[^>]*data-unit-scale="20"|data-unit-scale="20"[^>]*data-unit-field="windupTicks"|data-unit-field="windupTicks"\s+data-unit-scale="20"/);
  assert.match(sword, /value="0\.3"/, '6 ticks shown as 0.3 s');
  assert.match(sword, /<span>Shield<\/span>/, 'a shield unit gets the shield panel');
  assert.match(sword, /<span>Defence<\/span>/, 'general defence is its own panel');
  assert.doesNotMatch(sword, /<span>Ranged Weapon<\/span>/, 'no bow, no ranged panel');
  assert.match(sword, /<span>Melee Weapon<\/span>/);
  const archer = html('archer');
  assert.doesNotMatch(archer, /<span>Shield<\/span>/, 'a bow unit has no shield panel');
  assert.doesNotMatch(archer, /<span>Melee Weapon<\/span>/, 'a bow-only set has no melee panel');
  assert.match(archer, /Area Radius/);
  assert.match(archer, /data-tip="Walking speed of the unit\."/, 'labels carry a plain explanation');
  assert.match(archer, /data-tip="How much faster the unit moves when running/);
  const ballista = html('ballista');
  assert.match(ballista, /data-unit-field="splashRadiusMeters"[\s\S]{0,120}value="2\.15"/, 'siege default shown');
});
