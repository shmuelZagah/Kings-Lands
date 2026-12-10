import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('build rate percent is read from the company unit stats (default 100 keeps old behaviour)', () => {
  const src = readFileSync(new URL('../../src/sim/systems/constructionSystem.js', import.meta.url), 'utf8');
  assert.match(src, /builderStats\?\.\[comp\.unitType\]\?\.workStats\?\.buildRatePercent/);
  assert.match(src, /\|\| 100\)\) \| 0;/);
});
