import test from 'node:test';
import assert from 'node:assert/strict';
import { computeMusterForwardMeters, computeFormationLocalSlotsFx, FormationTypes } from '../../src/sim/formations/formations.js';

const FX = 1024;
const base = { footprintRadiusMeters: 4, unitCount: 20, isCavalry: false };

test('muster distance: the rear rank of the company clears the building wall, for every formation', () => {
  for (const formationType of Object.values(FormationTypes)) {
    for (const [count, isCavalry] of [[3, false], [20, false], [16, true], [60, false]]) {
      const d = computeMusterForwardMeters({ ...base, formationType, unitCount: count, isCavalry });
      const rear = Math.max(...computeFormationLocalSlotsFx(formationType, count, isCavalry).slots.map((s) => -s.localForwardFx / FX), 0);
      assert.ok(d - rear >= base.footprintRadiusMeters + 1.8 + 0.57, `${formationType} x${count}: rear rank at ${d - rear} m from centre`);
    }
  }
});

test('muster distance grows with company size, wider cavalry spacing and bigger unit radius', () => {
  const sq = { ...base, formationType: FormationTypes.SQUARE };
  assert.ok(computeMusterForwardMeters({ ...sq, unitCount: 80 }) > computeMusterForwardMeters(sq));
  assert.ok(computeMusterForwardMeters({ ...sq, isCavalry: true }) > computeMusterForwardMeters(sq));
  assert.ok(computeMusterForwardMeters({ ...sq, unitRadiusMeters: 1.5 }) > computeMusterForwardMeters(sq));
});

test('muster distance: the old fixed spot (footprint + 10.5) left a square of 20 with its rear rank against the wall; wide shallow lines already fit', () => {
  const classic = base.footprintRadiusMeters + 10.5;
  assert.ok(computeMusterForwardMeters({ ...base, formationType: FormationTypes.SQUARE }) > classic);
  assert.ok(computeMusterForwardMeters({ ...base, formationType: FormationTypes.SHIELD_WALL }) < classic);
});

test('formation spacing: shipped units keep their layouts, a big unit gets room for its own body', async () => {
  const { dataRegistry } = await import('../../src/data/dataRegistry.js');
  const { formationMinSpacingFx } = await import('../../src/sim/formations/formations.js');
  const units = dataRegistry.getUnitStats().units;
  for (const [id, u] of Object.entries(units)) {
    const rFx = Math.round((Number(u.radiusMeters) || 0.57) * FX);
    for (const f of Object.values(FormationTypes)) {
      for (const cav of [false, true]) {
        const a = computeFormationLocalSlotsFx(f, 20, cav);
        const b = computeFormationLocalSlotsFx(f, 20, cav, 0, 1000, rFx);
        const same = JSON.stringify(a.slots) === JSON.stringify(b.slots);
        if (!same) assert.ok(rFx * 2 * 1.08 > (cav ? 2662 : 1320), `${id} (${f}, cav=${cav}) changed although its radius fits the table`);
      }
    }
  }
  // a giant (2 m radius): neighbours in a rank / in a file are at least body + 8% apart
  const bigFx = 2 * FX;
  const lay = computeFormationLocalSlotsFx(FormationTypes.SQUARE, 20, false, 0, 1000, bigFx);
  const min = formationMinSpacingFx(bigFx);
  assert.equal(min, Math.ceil(2 * bigFx * 1.08));
  const s = lay.slots;
  const d = (p, q) => Math.hypot(p.localForwardFx - q.localForwardFx, p.localRightFx - q.localRightFx);
  let closest = Infinity;
  for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) closest = Math.min(closest, d(s[i], s[j]));
  assert.ok(closest >= min - 1, `closest neighbours ${closest} FX, needed ${min}`);
  // and the muster distance grows with it so the bigger formation still clears the wall
  assert.ok(computeMusterForwardMeters({ ...base, formationType: FormationTypes.SQUARE, unitRadiusMeters: 2 }) > computeMusterForwardMeters({ ...base, formationType: FormationTypes.SQUARE }));
});
