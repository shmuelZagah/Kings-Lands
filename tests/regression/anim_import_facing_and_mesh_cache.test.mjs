import test from 'node:test';
import assert from 'node:assert/strict';
import { readGlb } from '../../src/tools/import/glbReader.js';
import { buildSkinnedUnitFromScene } from '../../src/tools/import/glbToSkinnedUnit.js';
import { detectFacingYawDeg } from '../../src/tools/import/glbAnimations.js';
import { skinnedMeshContentKey } from '../../src/render/modelFactory.js';
import { buildSyntheticRiggedGlb } from '../helpers/syntheticRiggedGlb.mjs';

const opts = (rotateYDeg) => ({ id: 't', displayName: 't', race: 'human', sourceName: 'x.glb', rotateYDeg, budgets: [600, 200, 60] });

// The animation must be turned by the same angle the model was turned at import. It is measured from the two rigs, so nobody has to
// remember which box was ticked where (a wrong angle makes the limbs swing around wrong axes and the mesh explode).
test('measured animation facing follows the turn the model was imported with', async () => {
  const scene = await readGlb(buildSyntheticRiggedGlb({ includeMesh: true, armatureTransform: true }), { allowEmptyMeshes: true });
  const plain = buildSkinnedUnitFromScene(scene, opts(0)).unit;
  const turned = buildSkinnedUnitFromScene(scene, opts(180)).unit;
  const a = detectFacingYawDeg(scene, plain);
  const b = detectFacingYawDeg(scene, turned);
  assert.ok(a !== null && b !== null, 'facing can be measured');
  assert.equal(((b - a) % 360 + 360) % 360, 180, `turning the model by 180 changes the measured facing by 180 (got ${a} -> ${b})`);
});

// The geometry cache must not hand back an old mesh when a model is re-imported with the same vertex / face counts.
test('skinned mesh cache key changes when the mesh content changes but the counts do not', () => {
  const mk = (x) => ({ vertices: [[x, 0, 0], [1, 1, 0], [0, 1, 1]], faces: [[0, 1, 2]], skinIndices: [[0, 0, 0, 0]], skinWeights: [[1, 0, 0, 0]] });
  assert.notEqual(skinnedMeshContentKey(mk(0)), skinnedMeshContentKey(mk(-0.5)));
  assert.equal(skinnedMeshContentKey(mk(0)), skinnedMeshContentKey(mk(0)));
});
