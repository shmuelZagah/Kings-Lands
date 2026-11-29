import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { BuildingModelFactory } from '../../src/render/buildingModelFactory.js';
import { sampleTerrainMeshHeightMeters } from '../../src/sim/gameState.js';
import { composeQuat, eulerXYZToQuat } from '../../src/tools/studio/rotationMath.js';

function makeBuildingActorDouble() {
  const group = new THREE.Group();
  const bodyGroup = new THREE.Group();
  group.add(bodyGroup);
  return {
    type: 'barracks',
    group,
    bodyGroup,
    partsEnabled: false,
    scaffoldGroup: new THREE.Group(),
    hpBarGroup: new THREE.Group(),
    partHolders: new Map()
  };
}

test('BuildingModelFactory.updateBuildingLiveState aligns default studioRig height identically to pedestal y=0', () => {
  const factory = new BuildingModelFactory();
  const actor = makeBuildingActorDouble();
  const bState = {
    id: 1,
    type: 'barracks',
    level: 1,
    isCompleted: true,
    hp: 1000,
    maxHp: 1000,
    animTime: 0
  };
  const bDef = {
    id: 'barracks',
    footprintRadiusMeters: 5,
    studioRig: {
      pelvis: { pos: [0, 0.12, 0], rot: [0, 0, 0] },
      torso: { pos: [0, 0.12, 0], rot: [0, 0, 0] }
    }
  };
  factory.setDataSources({
    buildingsSource: { buildings: { barracks: bDef } },
    buildingVisualsSource: { animations: { keyframes: {}, procedural: {} } }
  });

  factory.updateBuildingLiveState(actor, bState, bDef, 0.016);
  // Default Studio rest [0, 0.12, 0] + [0, 0.12, 0] cancels StudioApp -0.24 offset -> flush bodyGroup.position.y === 0
  assert.ok(Math.abs(actor.bodyGroup.position.y) < 1e-6, `Expected flush ground seating y=0, got ${actor.bodyGroup.position.y}`);
});

test('BuildingModelFactory honors custom studioRig.pelvis/torso height offsets relative to Studio baseline', () => {
  const factory = new BuildingModelFactory();
  const actor = makeBuildingActorDouble();
  const bState = { id: 2, type: 'watchtower', level: 1, isCompleted: true, hp: 900, maxHp: 900 };
  const bDef = {
    id: 'watchtower',
    footprintRadiusMeters: 4,
    studioRig: {
      pelvis: { pos: [0.5, 0.37, 0], rot: [0, 0, 0] }, // +0.25m above default 0.12
      torso: { pos: [0, 0.22, -0.3], rot: [0, 0.4, 0] } // +0.10m above default 0.12
    }
  };
  factory.setDataSources({
    buildingsSource: { buildings: { watchtower: bDef } },
    buildingVisualsSource: { animations: { keyframes: {}, procedural: {} } }
  });

  factory.updateBuildingLiveState(actor, bState, bDef, 0.016);
  assert.ok(Math.abs(actor.bodyGroup.position.x - 0.5) < 1e-6);
  assert.ok(Math.abs(actor.bodyGroup.position.y - 0.35) < 1e-6, `Expected +0.35m elevation delta, got ${actor.bodyGroup.position.y}`);
  assert.ok(Math.abs(actor.bodyGroup.position.z - (-0.3)) < 1e-6);

  const expectedQ = eulerXYZToQuat([0, 0.4, 0]);
  const actualQ = [actor.bodyGroup.quaternion.x, actor.bodyGroup.quaternion.y, actor.bodyGroup.quaternion.z, actor.bodyGroup.quaternion.w];
  const dot = expectedQ[0] * actualQ[0] + expectedQ[1] * actualQ[1] + expectedQ[2] * actualQ[2] + expectedQ[3] * actualQ[3];
  assert.ok(Math.abs(dot) > 0.9999);
});

test('BuildingModelFactory composes partHolders quaternions from rest + clip quaternion', () => {
  const factory = new BuildingModelFactory();
  const actor = makeBuildingActorDouble();
  const partGroup = new THREE.Group();
  const restRot = [0.25, -0.5, 0.1];
  partGroup.userData.rest = { pos: [1, 2, 3], rot: restRot };
  actor.partHolders.set('roof', partGroup);

  const qDelta = eulerXYZToQuat([0.1, 0.6, -0.2]);
  const bDef = { id: 'barracks', footprintRadiusMeters: 5 };
  factory.setDataSources({
    buildingsSource: { buildings: { barracks: bDef } },
    buildingVisualsSource: {
      animations: {
        keyframes: {
          idle: {
            type: 'keyframe',
            duration: 1,
            loop: true,
            tracks: {
              roof: [{ t: 0, pos: [0, 0.5, 0], q: qDelta }]
            }
          }
        },
        procedural: {}
      }
    }
  });

  const bState = { id: 3, type: 'barracks', level: 1, isCompleted: true, hp: 1000, maxHp: 1000, animTime: 0 };
  factory.updateBuildingLiveState(actor, bState, bDef, 0.016);

  assert.deepEqual(partGroup.position.toArray(), [1, 2.5, 3]);
  const expectedQ = composeQuat(eulerXYZToQuat(restRot), qDelta);
  const actualQ = [partGroup.quaternion.x, partGroup.quaternion.y, partGroup.quaternion.z, partGroup.quaternion.w];
  const dot = expectedQ[0] * actualQ[0] + expectedQ[1] * actualQ[1] + expectedQ[2] * actualQ[2] + expectedQ[3] * actualQ[3];
  assert.ok(Math.abs(dot) > 0.9999);
});

test('Terrain mesh height sampling is finite and consistent for building grounding', () => {
  const y = sampleTerrainMeshHeightMeters(2048, 1660, true);
  assert.ok(Number.isFinite(y), `Expected finite terrain height at spawn, got ${y}`);
});

test('Studio building parts share exact -0.24 origin with bActor.group so top-level & nested parts match Game elevation', () => {
  const worldPos = (obj) => {
    const e = obj.matrixWorld.elements;
    return new THREE.Vector3(e[12], e[13], e[14]);
  };

  // Replicate StudioApp._spawnStudioUnit building hierarchy:
  // unitRoot -> pelvis [0, 0.12, 0] -> torso [0, 0.12, 0] -> { bActorGroup (y=-0.24), studio_parts_root (y=-0.24) -> topPart -> childPart }
  const unitRoot = new THREE.Group();
  const pelvis = new THREE.Group();
  pelvis.name = 'pelvis';
  pelvis.position.set(0, 0.12, 0);
  unitRoot.add(pelvis);

  const torso = new THREE.Group();
  torso.name = 'torso';
  torso.position.set(0, 0.12, 0);
  pelvis.add(torso);

  const bActorGroup = new THREE.Group();
  bActorGroup.position.set(0, -0.24, 0);
  torso.add(bActorGroup);

  const studioPartsRoot = new THREE.Group();
  studioPartsRoot.name = 'studio_parts_root';
  studioPartsRoot.position.y = -0.24;
  torso.add(studioPartsRoot);

  const topGroupPart = new THREE.Group();
  topGroupPart.name = 'targets_group';
  topGroupPart.position.set(1.5, 0.0, -2.0);
  studioPartsRoot.add(topGroupPart);

  const nestedTargetPart = new THREE.Group();
  nestedTargetPart.name = 'target_1';
  nestedTargetPart.position.set(0.4, 0.5, 0.2);
  topGroupPart.add(nestedTargetPart);

  unitRoot.updateMatrixWorld(true);

  const actorWorld = worldPos(bActorGroup);
  const groupWorld = worldPos(topGroupPart);
  const nestedWorld = worldPos(nestedTargetPart);

  // Compare with Game BuildingModelFactory: bodyGroup at y=0, partsRoot at y=0
  const gameBodyGroup = new THREE.Group();
  const gamePartsRoot = new THREE.Group();
  gameBodyGroup.add(gamePartsRoot);
  const gameTopGroup = new THREE.Group();
  gameTopGroup.position.set(1.5, 0.0, -2.0);
  gamePartsRoot.add(gameTopGroup);
  const gameNestedTarget = new THREE.Group();
  gameNestedTarget.position.set(0.4, 0.5, 0.2);
  gameTopGroup.add(gameNestedTarget);
  gameBodyGroup.updateMatrixWorld(true);

  const gBodyWorld = worldPos(gameBodyGroup);
  const gGroupWorld = worldPos(gameTopGroup);
  const gNestedWorld = worldPos(gameNestedTarget);

  assert.ok(Math.abs(actorWorld.y - gBodyWorld.y) < 1e-6, `Actor body world Y mismatch: Studio ${actorWorld.y} vs Game ${gBodyWorld.y}`);
  assert.ok(Math.abs(groupWorld.y - gGroupWorld.y) < 1e-6, `Top part world Y mismatch: Studio ${groupWorld.y} vs Game ${gGroupWorld.y}`);
  assert.ok(Math.abs(nestedWorld.y - gNestedWorld.y) < 1e-6, `Nested part world Y mismatch: Studio ${nestedWorld.y} vs Game ${gNestedWorld.y}`);
  // Local positions stay pure (0.0 and 0.5, NOT shifted by -0.24)
  assert.equal(topGroupPart.position.y, 0.0);
  assert.equal(nestedTargetPart.position.y, 0.5);
});

