import test from 'node:test';
import assert from 'node:assert/strict';
import { dataRegistry } from '../../src/data/dataRegistry.js';
import { normalizeUpgrades, upgradeIcon } from '../../src/data/upgradeRules.js';
import { normalizeCategories } from '../../src/data/buildingRules.js';
import { isIconData } from '../../src/data/iconData.js';
import { ignitePermille, tryIgnite, fireImmunityPercent } from '../../src/sim/systems/ignition.js';
import { applySimSnapshot } from '../../src/sim/simConfig.js';

const PNG = 'data:image/png;base64,AAAA';

test('icons: only small data:image strings survive (category, upgrade, level); level icon beats upgrade icon', () => {
  assert.equal(isIconData(PNG), true);
  assert.equal(isIconData('http://x/y.png'), false);
  assert.equal(isIconData('data:text/html;base64,AAAA'), false);
  assert.equal(normalizeCategories([{ id: 'a', name: 'A', icon: PNG }, { id: 'b', name: 'B', icon: 'javascript:1' }]).map((c) => !!c.icon).join(), 'true,false');
  const [u] = normalizeUpgrades([{ id: 'x', effect: 'melee_attack', icon: PNG, levels: [{ valuePercent: 10, icon: 'bad' }, { valuePercent: 20, icon: PNG + 'B' }] }]);
  assert.equal(u.icon, PNG);
  assert.equal(u.levels[0].icon, undefined);
  assert.equal(upgradeIcon(u, 1), PNG, 'falls back to the upgrade icon');
  assert.equal(upgradeIcon(u, 2), PNG + 'B', 'level icon wins');
  assert.equal(upgradeIcon({ levels: [{}] }, 1), null);
});

test('ignition: chance = base x (1 - immunity); a plain 100% source does not consume rng', () => {
  dataRegistry.resetToDefaults();
  const unitId = 'swordsman';
  const setImmunity = (v) => {
    const st = dataRegistry.getUnitStats();
    st.units[unitId].fireImmunityPercent = v;
    assert.equal(dataRegistry.saveUnitStats(st).ok, true);
    applySimSnapshot(dataRegistry.getSimSnapshot());
  };
  setImmunity(80);
  applySimSnapshot(dataRegistry.getSimSnapshot());
  try {
    assert.equal(fireImmunityPercent({ unitType: unitId }), 80, 'the sim reads the unit stat through the snapshot');
    assert.equal(ignitePermille({ unitType: unitId }, 20), 40, '20% source vs 80% immunity = 4%');
    assert.equal(ignitePermille({ unitType: unitId }, 100), 200);
    // statistics: 4% over many rolls, deterministic with the seeded rng
    const gs = { rngState: 12345 };
    let hits = 0;
    for (let i = 0; i < 5000; i++) if (tryIgnite(gs, { unitType: unitId, burningTicks: 0 }, 60, 20)) hits++;
    assert.ok(hits > 100 && hits < 320, `~4% of 5000 (got ${hits})`);
    const gs2 = { rngState: 12345 };
    let hits2 = 0;
    for (let i = 0; i < 5000; i++) if (tryIgnite(gs2, { unitType: unitId, burningTicks: 0 }, 60, 20)) hits2++;
    assert.equal(hits2, hits, 'same seed, same result');
    units_full: {
      setImmunity(100);
      const e = { unitType: unitId, burningTicks: 0 };
      for (let i = 0; i < 200; i++) assert.equal(tryIgnite(gs, e, 60, 100), false);
      assert.equal(e.burningTicks, 0, '100% immunity never ignites');
    }
  } finally {
    dataRegistry.resetToDefaults();
    applySimSnapshot(dataRegistry.getSimSnapshot());
  }
  assert.equal(ignitePermille({ unitType: '__none__' }, 100), 1000);
  const gs = { rngState: 0 };
  const e = { unitType: '__none__', burningTicks: 0 };
  assert.equal(tryIgnite(gs, e, 60, 100), true);
  assert.equal(gs.rngState, 0, 'a 100% source does not consume rng');
  assert.equal(tryIgnite(gs, e, 30, 100), true);
  assert.equal(e.burningTicks, 60, 'never shortens a longer burn');
  assert.equal(tryIgnite(gs, { unitType: '__none__' }, 60, 0), false);
});
