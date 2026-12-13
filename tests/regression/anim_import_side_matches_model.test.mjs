import test from 'node:test';
import assert from 'node:assert/strict';
import { readGlb } from '../../src/tools/import/glbReader.js';
import { buildSkinnedUnitFromScene } from '../../src/tools/import/glbToSkinnedUnit.js';
import { buildKeyframeClipsFromGlb } from '../../src/tools/import/glbAnimations.js';
import { buildSyntheticRiggedGlb } from '../helpers/syntheticRiggedGlb.mjs';

// The model import names a limb by where it SITS (+x = "_R"). The animation import's name-based fallback must use the same side,
// otherwise a clip for the character's "LeftArm" drives the opposite arm (swapped arms / legs after an import).
test('animation fallback mapping puts each clip track on the same bone the model import gave that limb', async () => {
  const scene = await readGlb(buildSyntheticRiggedGlb({ includeMesh: true, armatureTransform: true }), { allowEmptyMeshes: true });
  const { unit } = buildSkinnedUnitFromScene(scene, { id: 't', displayName: 't', race: 'human', sourceName: 'x.glb', rotateYDeg: 0, budgets: [600, 200, 60] });
  const truth = new Map(unit.skeleton.bones.map((b) => [b.rawName, b.name]));
  // animated limb nodes of the clip, expressed in the model import's own naming
  const wanted = new Set();
  for (const ch of scene.animations[0].channels) {
    const raw = ch.targetName;
    if (truth.has(raw)) wanted.add(truth.get(raw));
  }
  assert.ok([...wanted].some((n) => /_[RL]$/.test(n)), 'the test clip animates at least one limb');

  // Force the name-based fallback: the target skeleton no longer knows the file's bone names.
  const noRaw = JSON.parse(JSON.stringify(unit));
  for (const b of noRaw.skeleton.bones) delete b.rawName;
  const clips = buildKeyframeClipsFromGlb(scene, [{ clipIndex: 0, targetSlot: 'walk' }], noRaw, { clipKeyFn: (s) => s, rotateYDeg: 0 });
  const tracks = Object.keys(Object.values(clips)[0]?.tracks || {});
  for (const w of wanted) assert.ok(tracks.includes(w), `${w} must receive its own animation (got ${tracks.join(',')})`);
});
