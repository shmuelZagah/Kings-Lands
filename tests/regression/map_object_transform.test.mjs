import test from 'node:test';
import assert from 'node:assert/strict';
import { decorativePropWorldY, createDecorativePropMesh } from '../../src/tools/map_editor/mapStateManager.js';

test('objects stand on the water surface, piers on the ground, yOffset sinks or raises them', () => {
  assert.equal(decorativePropWorldY({ propType: 'x' }, -3, 0), 0);          // under water -> sits on the surface
  assert.equal(decorativePropWorldY({ propType: 'x' }, 4, 0), 4);           // on land -> ground
  assert.equal(decorativePropWorldY({ propType: 'dock_pier' }, -3, 0), -3); // pier keeps ground level
  assert.equal(decorativePropWorldY({ propType: 'x', yOffset: -2.5 }, 4, 0), 1.5);
});

test('prop mesh gets full 3-axis rotation and per-axis scale (YXZ order)', () => {
  const m = createDecorativePropMesh({ propType: 'statue_king', scale: 2, rotY: 1, rotX: 0.5, rotZ: 0.25, scaleXYZ: [1, 2, 1] }, []);
  assert.equal(m.rotation.order, 'YXZ');
  assert.ok(Math.abs(m.rotation.x - 0.5) < 1e-9 && Math.abs(m.rotation.y - 1) < 1e-9 && Math.abs(m.rotation.z - 0.25) < 1e-9);
  assert.deepEqual([m.scale.x, m.scale.y, m.scale.z], [2, 4, 2]);
  const plain = createDecorativePropMesh({ propType: 'statue_king', scale: 1.5, rotY: 0.3 }, []);
  assert.deepEqual([plain.scale.x, plain.scale.y, plain.scale.z], [1.5, 1.5, 1.5]);
});

import { applyPivotDelta } from '../../src/tools/map_editor/placedGizmo.js';

const V = (x = 0, y = 0, z = 0) => ({ x, y, z });
const qMul = (a, b) => ({ w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z, x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x, z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w });
const qAxis = (ax, ang) => ({ w: Math.cos(ang / 2), x: ax === 'x' ? Math.sin(ang / 2) : 0, y: ax === 'y' ? Math.sin(ang / 2) : 0, z: ax === 'z' ? Math.sin(ang / 2) : 0 });
const qYXZ = (x, y, z) => qMul(qMul(qAxis('y', y), qAxis('x', x)), qAxis('z', z));   // same order as the prop meshes
const pivotAt = (x, y, z, q = { x: 0, y: 0, z: 0, w: 1 }, s = [1, 1, 1]) => ({ position: V(x, y, z), quaternion: q, scale: V(...s) });

test('gizmo move: every selected object shifts by the same delta, objects also lift/sink (yOffset)', () => {
  const starts = [{ kind: 'prop', d: { x: 10, z: 10 } }, { kind: 'tree', d: { x: 20, z: 30 } }];
  const out = applyPivotDelta(starts, 'translate', pivotAt(15, 2, 25), { pos: V(15, 0, 20) });
  assert.deepEqual([out[0].x, out[0].z, out[0].yOffset], [10, 15, 2]);
  assert.deepEqual([out[1].x, out[1].z, out[1].yOffset], [20, 35, undefined]);   // resources never leave the ground
});

test('gizmo rotate: one object gets 3-axis rotation, a group turns around its centre (yaw only)', () => {
  const one = applyPivotDelta([{ kind: 'prop', d: { x: 1, z: 1 } }], 'rotate', pivotAt(1, 0, 1, qYXZ(0.4, 1, 0.2)), { pos: V(1, 0, 1) });
  assert.ok(Math.abs(one[0].rotX - 0.4) < 1e-6 && Math.abs(one[0].rotY - 1) < 1e-6 && Math.abs(one[0].rotZ - 0.2) < 1e-6);
  const two = applyPivotDelta([{ kind: 'tree', d: { x: 0, z: 0 } }, { kind: 'tree', d: { x: 10, z: 0 } }], 'rotate', pivotAt(5, 0, 0, qAxis('y', Math.PI / 2)), { pos: V(5, 0, 0) });
  assert.ok(Math.abs(two[0].x - 5) < 0.01 && Math.abs(two[0].z - 5) < 0.01 && Math.abs(two[1].x - 5) < 0.01 && Math.abs(two[1].z + 5) < 0.01);
  assert.ok(Math.abs(two[0].rotY - Math.PI / 2) < 1e-6);
});

test('gizmo scale: per-axis for one object (uniform stays a number), uniform around the centre for many', () => {
  const one = applyPivotDelta([{ kind: 'prop', d: { x: 0, z: 0, scale: 2 } }], 'scale', pivotAt(0, 0, 0, undefined, [1, 3, 1]), { pos: V() });
  assert.deepEqual([one[0].scale, one[0].scaleXYZ], [2, [1, 3, 1]]);
  const uni = applyPivotDelta([{ kind: 'prop', d: { x: 0, z: 0, scale: 2 } }], 'scale', pivotAt(0, 0, 0, undefined, [2, 2, 2]), { pos: V() });
  assert.equal(uni[0].scale, 4); assert.equal(uni[0].scaleXYZ, undefined);
  const many = applyPivotDelta([{ kind: 'tree', d: { x: 0, z: 0, scale: 1 } }, { kind: 'tree', d: { x: 10, z: 0, scale: 1 } }], 'scale', pivotAt(5, 0, 0, undefined, [2, 2, 2]), { pos: V(5, 0, 0) });
  assert.deepEqual([many[0].x, many[1].x, many[0].scale], [-5, 15, 2]);
});
