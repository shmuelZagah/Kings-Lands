import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuildingClip } from '../../src/tools/studio/clipResolver.js';

test('a building clip saved by the Studio under the building race is found by the game', () => {
  const kf = { building_build_construct: {}, house_katiler_build_construct: {}, house_katiler_build_construct_lv2: {} };
  assert.equal(resolveBuildingClip(kf, 'house', 'build_construct', 1), 'house_katiler_build_construct');
  assert.equal(resolveBuildingClip(kf, 'house', 'build_construct', 2), 'house_katiler_build_construct_lv2');
  assert.equal(resolveBuildingClip(kf, 'other', 'build_construct', 1), 'building_build_construct');
});
