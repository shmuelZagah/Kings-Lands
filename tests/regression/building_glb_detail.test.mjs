import test from 'node:test';
import assert from 'node:assert/strict';
import { newPart, validateParts, getBuildingLevelCount } from '../../src/data/buildingParts.js';

const glbPart = (model) => newPart('model', { id: 'm', model: { type: 'glb', glbBase64: 'AAAA', fitSize: 4, ...model } });

test('glb detail presets validate; custom needs >= 200', () => {
  for (const d of ['original', 'high', 'medium', 'low']) assert.deepEqual(validateParts({ parts: [glbPart({ detail: d })] }), [], d);
  assert.deepEqual(validateParts({ parts: [glbPart({ detail: 'custom', customBudget: 3000 })] }), []);
  assert.ok(validateParts({ parts: [glbPart({ detail: 'custom', customBudget: 50 })] }).some((i) => i.level === 'error'));
  assert.ok(validateParts({ parts: [glbPart({ detail: 'ultra' })] }).some((i) => i.level === 'error'));
});

test('level count: no "Has levels" means 1; no minimum of 3', () => {
  assert.equal(getBuildingLevelCount({ canAutoLevel: false, maxLevel: 3 }), 1);
  assert.equal(getBuildingLevelCount({ canAutoLevel: true, maxLevel: 1 }), 1);
  assert.equal(getBuildingLevelCount({ canAutoLevel: true, maxLevel: 2 }), 2);
  assert.equal(getBuildingLevelCount({ canAutoLevel: true, maxLevel: 99 }), 10);
  assert.equal(getBuildingLevelCount({}), 1);
});
