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

test('character in T-pose, animation file default pose arms-down: the arm still points where the animation points', () => {
  const n = (index, name, parent, t) => ({ index, name, parent, children: [], translation: t, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
  const nodes = [n(0, 'mixamorig:Hips', -1, [0, 1, 0]), n(1, 'mixamorig:LeftArm', 0, [0, 0.5, 0]), n(2, 'mixamorig:LeftForeArm', 1, [0, -1, 0])];
  const q90 = qAxis(0, 0, 1, Math.PI / 2);           // arm-down -> arm pointing +x
  const scene = { nodes, animations: [{ name: 'Walking', duration: 1, channels: [
    { targetNode: 1, path: 'rotation', interpolation: 'LINEAR', valueSize: 4, times: Float32Array.from([0, 1]), values: Float32Array.from([0, 0, 0, 1, ...q90]) },
    { targetNode: 2, path: 'rotation', interpolation: 'LINEAR', valueSize: 4, times: Float32Array.from([0, 1]), values: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1]) }] }] };
  const unit = { type: 'skinned_3d', skeleton: { bones: [
    { name: 'mixamorig:Hips', parent: null, q: [0, 0, 0, 1], pos: [0, 1, 0] },
    { name: 'mixamorig:LeftArm', parent: 'mixamorig:Hips', q: [0, 0, 0, 1], pos: [0, 0.5, 0] },
    { name: 'mixamorig:LeftForeArm', parent: 'mixamorig:LeftArm', q: [0, 0, 0, 1], pos: [1, 0, 0] }] } };
  const clips = buildKeyframeClipsFromGlb(scene, [{ targetSlot: 'walk', clipIndex: 0 }], unit, { simplify: false });
  const track = clips.walk.tracks['mixamorig:LeftArm'];
  const rot = (v, q) => { const [x, y, z, w] = q; const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])]; return [v[0] + w * t[0] + (y * t[2] - z * t[1]), v[1] + w * t[1] + (z * t[0] - x * t[2]), v[2] + w * t[2] + (x * t[1] - y * t[0])]; };
  const end = rot([1, 0, 0], track.at(-1).q);       // character's arm direction at the end of the clip
  assert.ok(Math.abs(end[0] - 1) < 1e-3 && Math.abs(end[1]) < 1e-3, `arm points ${end.map((v) => v.toFixed(2))}`);
  const start = rot([1, 0, 0], track[0].q);          // and at the start it hangs down like the animation's first pose
  assert.ok(Math.abs(start[1] + 1) < 1e-3, `start ${start.map((v) => v.toFixed(2))}`);
});

test('a hand that does not move relative to its forearm in the animation keeps the character\'s own rest bend (no twisted hands)', () => {
  const n = (index, name, parent, t, r = [0, 0, 0, 1]) => ({ index, name, parent, children: [], translation: t, rotation: r, scale: [1, 1, 1] });
  const nodes = [n(0, 'mixamorig:Hips', -1, [0, 1, 0]), n(1, 'mixamorig:LeftArm', 0, [0, 0.5, 0]), n(2, 'mixamorig:LeftForeArm', 1, [0, -1, 0]), n(3, 'mixamorig:LeftHand', 2, [0, -1, 0])];
  const swing = qAxis(0, 0, 1, 1.0);
  const ch = (node, vals) => ({ targetNode: node, path: 'rotation', interpolation: 'LINEAR', valueSize: 4, times: Float32Array.from([0, 1]), values: Float32Array.from(vals) });
  const scene = { nodes, animations: [{ name: 'Walking', duration: 1, channels: [ch(1, [0, 0, 0, 1, ...swing]), ch(2, [0, 0, 0, 1, 0, 0, 0, 1]), ch(3, [0, 0, 0, 1, 0, 0, 0, 1])] }] };
  const bend = qAxis(1, 0, 0, 1.0);                  // the character's hand is bent in its rest pose
  const unit = { type: 'skinned_3d', skeleton: { bones: [
    { name: 'mixamorig:Hips', parent: null, q: [0, 0, 0, 1], pos: [0, 1, 0] },
    { name: 'mixamorig:LeftArm', parent: 'mixamorig:Hips', q: [0, 0, 0, 1], pos: [0, 0.5, 0] },
    { name: 'mixamorig:LeftForeArm', parent: 'mixamorig:LeftArm', q: [0, 0, 0, 1], pos: [0, -1, 0] },
    { name: 'mixamorig:LeftHand', parent: 'mixamorig:LeftForeArm', q: bend, pos: [0, -1, 0] }] } };
  const clips = buildKeyframeClipsFromGlb(scene, [{ targetSlot: 'walk', clipIndex: 0 }], unit, { simplify: false });
  const hand = clips.walk.tracks['mixamorig:LeftHand'];
  assert.ok(!hand || hand.every((k) => Math.abs(k.q[3]) > 0.9999), 'hand adds no extra rotation on top of its forearm');
});
