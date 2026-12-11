import test from 'node:test';
import assert from 'node:assert/strict';
import { workerGatheringStepperMethods as m } from '../../src/sim/systems/workerGatheringStepper.js';

function host(def) {
  return { buildingDefs: { shed: def }, ...m };
}
const gs = (ids) => ({ companies: new Map(ids.map((id) => [id, { id, isWorking: true }])) });

test('a drop-off with a limit lets only that many companies hand in at once, entering or not', () => {
  for (const enter of [true, false]) {
    const h = host({ dropoffEntry: { enter, maxCompaniesInside: 1 } });
    const dropoff = { id: 7, type: 'shed' };
    const g = gs([1, 2]);
    assert.equal(h._claimDoorSlot(dropoff, { id: 1 }, g), true);
    assert.equal(h._claimDoorSlot(dropoff, { id: 2 }, g), false, 'second company waits');
    assert.equal(h._claimDoorSlot(dropoff, { id: 1 }, g), true, 'the first keeps its place');
    h._releaseDoorSlot(dropoff, { id: 1 });
    assert.equal(h._claimDoorSlot(dropoff, { id: 2 }, g), true, 'free after the first leaves');
  }
});

test('company is held at the door when it enters or when a limit exists; otherwise hand-in is instant', () => {
  const wg = { enterDoorOnDropoff: true };
  assert.equal(host({ dropoffEntry: { enter: false, maxCompaniesInside: 0 } })._dropoffHoldsCompany({ type: 'shed' }, wg), false);
  assert.equal(host({ dropoffEntry: { enter: false, maxCompaniesInside: 2 } })._dropoffHoldsCompany({ type: 'shed' }, wg), true);
  assert.equal(host({})._dropoffHoldsCompany({ type: 'shed' }, wg), true);
  assert.equal(host({})._dropoffEntersBuilding({ type: 'shed' }, { enterDoorOnDropoff: false }), false);
});
