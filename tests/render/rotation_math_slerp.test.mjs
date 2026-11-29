import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  applyOrthogonalAxisDelta,
  composeQuat,
  eulerXYZToQuat,
  quatDot,
  quatToEulerXYZ,
  relativeQuat,
  rotateVecByQuat,
  quatSlerp,
  unwrapDegNear
} from '../../src/tools/studio/rotationMath.js';
import { sampleClipPose } from '../../src/render/keyframeSampler.js';
import { Animator3D } from '../../src/render/animator3d.js';

function applyQuatToVec(q, v) {
  const res = rotateVecByQuat(v, q);
  return new THREE.Vector3(res[0], res[1], res[2]);
}

test('Issue B (Gimbal Lock): Y and Z orthogonal deltas remain distinct even at +/-90 deg gimbal lock', () => {
  const lockedQuat = eulerXYZToQuat([0, Math.PI / 2, 0]);
  const afterY = applyOrthogonalAxisDelta(lockedQuat, 'y', (15 * Math.PI) / 180, 'local');
  const afterZ = applyOrthogonalAxisDelta(lockedQuat, 'z', (15 * Math.PI) / 180, 'local');

  // Local Y delta rotates the X/Z forward vector, while local Z delta tilts the Y up vector — never identical!
  const fwdY = applyQuatToVec(afterY, [0, 0, 1]);
  const fwdZ = applyQuatToVec(afterZ, [0, 0, 1]);
  const upY = applyQuatToVec(afterY, [0, 1, 0]);
  const upZ = applyQuatToVec(afterZ, [0, 1, 0]);

  const diffFwd = fwdY.distanceTo(fwdZ);
  const diffUp = upY.distanceTo(upZ);
  assert.ok(diffFwd > 0.2 || diffUp > 0.2, `Expected Y and Z deltas at +90 deg pitch to diverge (diffFwd=${diffFwd}, diffUp=${diffUp})`);

  // Negative gimbal lock (-90 deg) also keeps Y and Z distinct
  const negLocked = eulerXYZToQuat([0, -Math.PI / 2, 0]);
  const negY = applyOrthogonalAxisDelta(negLocked, 'y', (20 * Math.PI) / 180, 'local');
  const negZ = applyQuatToVec(applyOrthogonalAxisDelta(negLocked, 'z', (20 * Math.PI) / 180, 'local'), [0, 1, 0]);
  const negUpY = applyQuatToVec(negY, [0, 1, 0]);
  assert.ok(negUpY.distanceTo(negZ) > 0.25, 'Expected Y and Z deltas at -90 deg pitch to diverge');
});

test('unwrapDegNear preserves continuous degree angles near wraparound', () => {
  assert.ok(Math.abs(unwrapDegNear(-175, 179) - 185) < 1e-6);
  assert.ok(Math.abs(unwrapDegNear(175, -179) - (-185)) < 1e-6);
});

test('Issue C (Gizmo vs Playback): relative quaternion + shortest-arc SLERP avoids multi-axis distortion', () => {
  // Non-trivial skewed rest pose (common for weapon sockets, shoulder joints, or diagonal building turrets)
  const qRest = eulerXYZToQuat([0.65, 1.15, -0.45]);

  // Pose at t=0 and t=1 authored in 3D viewport (multi-axis rotation)
  const qPose0 = composeQuat(qRest, eulerXYZToQuat([0.2, -0.5, 0.8]));
  const qPose1 = composeQuat(qRest, eulerXYZToQuat([-0.9, 1.2, -1.1]));

  const qRel0 = relativeQuat(qRest, qPose0);
  const qRel1 = relativeQuat(qRest, qPose1);

  const clip = {
    type: 'keyframe',
    duration: 1.0,
    loop: false,
    tracks: {
      arm_R: [
        { t: 0.0, rot: quatToEulerXYZ(qRel0), q: qRel0 },
        { t: 1.0, rot: quatToEulerXYZ(qRel1), q: qRel1 }
      ]
    }
  };

  // Sample at midpoint t=0.5: must match exact shortest-arc quaternion composition, NOT naive Euler average
  const sampled = sampleClipPose(clip, 0.5);
  assert.equal(sampled.arm_R.hasQuat, true);
  const qSampled = [sampled.arm_R.qx, sampled.arm_R.qy, sampled.arm_R.qz, sampled.arm_R.qw];
  const expectedMidRel = quatSlerp(qRel0, qRel1, 0.5);
  assert.ok(Math.abs(quatDot(qSampled, expectedMidRel)) > 0.99999, 'Sampled midpoint quaternion matches shortest-arc SLERP');

  // Verify Animator3D applies q_rest * q_rel cleanly onto the Three.js socket
  const anim = new Animator3D();
  const joint = new THREE.Group();
  const restEuler = quatToEulerXYZ(qRest);
  const actor = {
    sockets: { arm_R: joint },
    restPoses: { arm_R: { pos: [0, 0, 0], rot: restEuler, scale: [1, 1, 1] } }
  };
  anim._applyKeyframeClip(clip, 0.5, 1.0, actor.sockets, actor.restPoses);

  const expectedWorld = composeQuat(qRest, expectedMidRel);
  const actualWorld = [joint.quaternion.x, joint.quaternion.y, joint.quaternion.z, joint.quaternion.w];
  assert.ok(Math.abs(quatDot(actualWorld, expectedWorld)) > 0.9999, 'Animator3D world quaternion matches q_rest * SLERP(qRel)');
});

test('Euler-only legacy keyframes remain backward compatible alongside quaternion clips', () => {
  const legacyClip = {
    type: 'keyframe',
    duration: 1.0,
    loop: true,
    tracks: {
      torso: [
        { t: 0.0, rot: [0, 0, 0] },
        { t: 1.0, rot: [0, 0.4, 0] }
      ]
    }
  };
  const mid = sampleClipPose(legacyClip, 0.5);
  assert.ok(Math.abs(mid.torso.rot[1] - 0.2) < 1e-6);
});
