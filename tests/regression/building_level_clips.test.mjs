import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureKeyframeClip } from '../../src/tools/studio/clipEditing.js';
import { resolveBuildingClip } from '../../src/tools/studio/clipResolver.js';

const baseClip = () => ({ mode: 'keyframes', layer: 'lowerBody', duration: 2, loop: true, tracks: { torso: [{ t: 0, rot: [0, 0, 0] }, { t: 1, rot: [0.1, 0, 0] }] }, events: [] });

test('a level version of a building clip starts as a copy of the base clip and is stored under <type>_human_<clip>_lv<N>', () => {
  const data = { units: { barracks: { race: 'human' } }, animations: { keyframes: { barracks_human_idle: baseClip() }, procedural: {} } };
  const res = ensureKeyframeClip(data, 'barracks', 'human', 'idle_lv2', 'unit', 1);
  assert.equal(res.name, 'barracks_human_idle_lv2');
  assert.equal(res.created, true);
  assert.deepEqual(res.clip.tracks.torso, baseClip().tracks.torso, 'copied from base');
  res.clip.tracks.torso[1].rot = [0.5, 0, 0];
  assert.equal(data.animations.keyframes.barracks_human_idle.tracks.torso[1].rot[0], 0.1, 'base untouched');
});

test('resolver prefers the level version, falls back to the base', () => {
  const kf = { building_idle: {}, building_idle_lv2: {}, building_build_construct: {} };
  assert.equal(resolveBuildingClip(kf, 'barracks', 'idle', 2), 'building_idle_lv2');
  assert.equal(resolveBuildingClip({ barracks_human_idle_lv2: {}, building_idle_lv2: {} }, 'barracks', 'idle', 2), 'barracks_human_idle_lv2', 'type-specific level version first');
  assert.equal(resolveBuildingClip(kf, 'barracks', 'build_construct', 2, { levelOnly: true }), null, 'levelOnly: no fallback');
  assert.equal(resolveBuildingClip(kf, 'barracks', 'idle', 3), 'building_idle');
  assert.equal(resolveBuildingClip(kf, 'barracks', 'build_construct', 2), 'building_build_construct');
});

test('Studio level mapping: clip list has no _lv entries; skipParts is forwarded by modelProvider', async () => {
  const fs = await import('node:fs');
  const gp = fs.readFileSync(new URL('../../src/tools/studio/studioGearAndPose.js', import.meta.url), 'utf8');
  assert.ok(!gp.includes('_withLevelClips'), 'no level entries in the clip dropdown');
  const mp = fs.readFileSync(new URL('../../src/render/modelProvider.js', import.meta.url), 'utf8');
  assert.ok(/skipParts/.test(mp), 'modelProvider forwards skipParts (no double part in the Studio)');
});
