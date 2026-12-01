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
