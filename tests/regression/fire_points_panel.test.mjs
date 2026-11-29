import test from 'node:test';
import assert from 'node:assert/strict';
import { newPart } from '../../src/data/buildingParts.js';
import { renderFirePointsHtml } from '../../src/tools/units_buildings/firePointsPanel.js';

test('fire points panel: modifiers are one dropdown + compact rows (only free levels offered)', () => {
  const fp = newPart('fire_point', { id: 'f1', name: 'Left window', damage: 10, levelStats: { 2: { damage: 20 } } });
  const html = renderFirePointsHtml({ canAutoLevel: true, maxLevel: 4, parts: [fp] }, null, 'f1');
  assert.ok(html.includes('data-fp-add-mod'), 'add-modifier dropdown');
  assert.ok(!html.includes('data-fp-add-mod="'), 'no per-level add buttons');
  assert.ok(html.includes('<option value="3">Level 3</option>') && html.includes('<option value="4">Level 4</option>'));
  assert.ok(!html.includes('<option value="2">Level 2</option>'), 'level 2 already has a modifier');
  assert.ok(html.includes('data-fp-del-mod="2"'));
  assert.ok(html.includes('data-fp-field="name"') && html.includes('Left window'), 'fire point can be renamed');
  assert.ok(!html.includes('data-fp-mod="range"'), 'only the changed stat is shown in the modifier row');
});

test('fire points panel: a 1-level building offers no modifiers', () => {
  const fp = newPart('fire_point', { id: 'f1' });
  const html = renderFirePointsHtml({ canAutoLevel: false, maxLevel: 3, parts: [fp] }, null, 'f1');
  assert.ok(!html.includes('data-fp-add-mod'));
});
