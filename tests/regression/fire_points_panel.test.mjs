import test from 'node:test';
import assert from 'node:assert/strict';
import { newPart } from '../../src/data/buildingParts.js';
import { renderFirePointsHtml } from '../../src/tools/units_buildings/firePointsPanel.js';

test('fire points panel: ONE stat grid + scope dropdown (base / modifiers), add-modifier lists only free levels', () => {
  const fp = newPart('fire_point', { id: 'f1', name: 'Left window', damage: 10, levelStats: { 2: { damage: 20 } } });
  const b = { canAutoLevel: true, maxLevel: 4, parts: [fp] };
  const base = renderFirePointsHtml(b, null, 'f1', 'base');
  assert.ok(base.includes('data-fp-scope') && base.includes('Modifier · Lv 2'));
  assert.ok(base.includes('<option value="3">Lv 3</option>') && base.includes('<option value="4">Lv 4</option>'));
  assert.ok(!base.includes('<option value="2">Lv 2</option>'), 'level 2 already has a modifier');
  assert.ok(base.includes('data-fp-field="name"') && base.includes('Left window'), 'fire point can be renamed');
  assert.ok(!base.includes('data-fp-mod='), 'base scope edits the base stats');
  const mod = renderFirePointsHtml(b, null, 'f1', '2');
  assert.ok(mod.includes('data-fp-del-mod="2"'));
  assert.equal((mod.match(/data-fp-mod="/g) || []).length, 6, 'the same 6 fields, now editing the modifier');
  assert.ok(!mod.includes('data-fp-field="range"'));
});

test('fire points panel: a 1-level building offers no modifiers', () => {
  const fp = newPart('fire_point', { id: 'f1' });
  const html = renderFirePointsHtml({ canAutoLevel: false, maxLevel: 3, parts: [fp] }, null, 'f1');
  assert.ok(html.includes('data-fp-add-mod') && /data-fp-add-mod[^>]*disabled/.test(html), 'no free level: add-modifier disabled');
});
