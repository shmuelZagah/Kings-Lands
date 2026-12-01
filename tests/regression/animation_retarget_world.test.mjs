import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKeyframeClipsFromGlb } from '../../src/tools/import/glbAnimations.js';
import { quatMultiply } from '../../src/tools/studio/rotationMath.js';

const qAxis = (x, y, z, a) => { const s = Math.sin(a / 2); return [x * s, y * s, z * s, Math.cos(a / 2)]; };
const near = (a, b) => { const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]); assert.ok(d > 0.9999, `${a} vs ${b}`); };

function animScene(angle) {
  const n = (index, name, parent) => ({ index, name, parent, children: [], translation: [0, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
  const nodes = [n(0, 'mixamorig:Hips', -1), n(1, 'mixamorig:Spine', 0)];
  const [x, y, z, w] = qAxis(1, 0, 0, angle);
  return { nodes, animations: [{ name: 'Walking', duration: 1, channels: [{ targetNode: 1, targetName: 'mixamorig:Spine', path: 'rotation', interpolation: 'LINEAR', valueSize: 4, times: Float32Array.from([0, 1]), values: Float32Array.from([0, 0, 0, 1, x, y, z, w]) }] }] };
}
const charUnit = (spineRest) => ({ type: 'skinned_3d', skeleton: { bones: [
  { name: 'mixamorig:Hips', parent: null, q: [0, 0, 0, 1] },
  { name: 'mixamorig:Spine', parent: 'mixamorig:Hips', q: spineRest }
] } });
const spineQ = (clips) => clips.walk.tracks['mixamorig:Spine'].at(-1).q;
const run = (unit, opts) => buildKeyframeClipsFromGlb(animScene(0.4), [{ targetSlot: 'walk', clipIndex: 0 }], unit, opts);

test('same local axes: world retarget equals the plain local delta', () => {
  const clips = run(charUnit([0, 0, 0, 1]));
  near(spineQ(clips), qAxis(1, 0, 0, 0.4));
});

test('different local axes: the limb still moves about the same WORLD axis', () => {
  const rest = qAxis(0, 1, 0, Math.PI / 2);
  const rel = spineQ(run(charUnit(rest)));
  near(quatMultiply(rest, rel), quatMultiply(qAxis(1, 0, 0, 0.4), rest));
});

test('rotateYDeg turns the motion for skinned units too', () => {
  const rest = [0, 0, 0, 1];
  const rel = spineQ(run(charUnit(rest), { rotateYDeg: 180 }));
  near(quatMultiply(rest, rel), qAxis(-1, 0, 0, 0.4));
});
