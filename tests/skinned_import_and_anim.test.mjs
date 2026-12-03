import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readGlb, mat4FromTRS, mat4Mul, mat4Invert } from '../src/tools/import/glbReader.js';
import { readFbx, readModelBuffer, isFbxBuffer } from '../src/tools/import/fbxReader.js';
import { weldByPosition, simplifyMesh } from '../src/tools/import/meshSimplify.js';
import { buildSkinnedUnitFromScene, inspectGlbScene } from '../src/tools/import/glbToSkinnedUnit.js';
import { buildKeyframeClipsFromGlb, guessAnimationSlot, sampleChannelAt } from '../src/tools/import/glbAnimations.js';
import { ModelFactory } from '../src/render/modelFactory.js';
import { Animator3D } from '../src/render/animator3d.js';
import { UnitRenderer } from '../src/render/unitRenderer.js';
import { runHealthCheck } from '../src/tools/studio/healthCheck.js';
import { studioImportMethods } from '../src/tools/studio/studioImport.js';
import { ensureUnitStatsForVisualUnit, listStudioBaseChoices } from '../src/tools/labSync.js';
import * as glbUnitConv from '../src/tools/import/glbToUnit.js';
import * as glbSkinnedConv from '../src/tools/import/glbToSkinnedUnit.js';
import * as glbAnimConv from '../src/tools/import/glbAnimations.js';
import { readUnitsJson } from './helpers/loadData.mjs';

function buildGlbFromJsonAndChunks(json, chunks) {
  const jsonBuf = Buffer.from(JSON.stringify(json));
  const jp = Buffer.concat([jsonBuf, Buffer.alloc((4 - (jsonBuf.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat(chunks);
  const bp = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4, 0x00)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jp.length + 8 + bp.length, 8);
  const chunk = (type, b) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(b.length, 0);
    h.writeUInt32LE(type, 4);
    return Buffer.concat([h, b]);
  };
  const glb = Buffer.concat([header, chunk(0x4e4f534a, jp), chunk(0x004e4942, bp)]);
  return glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
}

function makeAccessorBuilder() {
  const chunks = [];
  const bufferViews = [];
  const accessors = [];
  const add = (arr, type, componentType, count, target) => {
    const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    const pad = (4 - (buf.length % 4)) % 4;
    const byteOffset = chunks.reduce((s, c) => s + c.length, 0);
    chunks.push(Buffer.concat([buf, Buffer.alloc(pad)]));
    bufferViews.push({ buffer: 0, byteOffset, byteLength: buf.length, ...(target ? { target } : {}) });
    accessors.push({ bufferView: bufferViews.length - 1, componentType, count, type });
    return accessors.length - 1;
  };
  return { chunks, bufferViews, accessors, add };
}

/**
 * Builds a synthetic rigged humanoid GLB with:
 * - Armature parent having non-trivial 0.01 scale + 90deg X rotation (Mixamo-like cm units)
 * - Continuous multi-bone skinned mesh with smooth weights across pelvis/torso/head/arms/legs
 * - Embedded animations exercising LINEAR, STEP, and CUBICSPLINE + Hips root motion
 */
function buildSyntheticRiggedGlb({ includeMesh = true, armatureTransform = true } = {}) {
  // Bone specs in meters (world rest pose, Y-up, facing +Z)
  const bones = [
    ['mixamorig:Hips', -1, [0, 0.95, 0]],
    ['mixamorig:Spine', 0, [0, 1.15, 0]],
    ['mixamorig:Spine2', 1, [0, 1.38, 0]],
    ['mixamorig:Head', 2, [0, 1.68, 0]],
    ['mixamorig:LeftArm', 2, [0.22, 1.44, 0]],
    ['mixamorig:LeftForeArm', 4, [0.46, 1.25, 0]],
    ['mixamorig:RightArm', 2, [-0.22, 1.44, 0]],
    ['mixamorig:RightForeArm', 6, [-0.46, 1.25, 0]],
    ['mixamorig:LeftUpLeg', 0, [0.11, 0.92, 0]],
    ['mixamorig:LeftLeg', 8, [0.11, 0.48, 0]],
    ['mixamorig:RightUpLeg', 0, [-0.11, 0.92, 0]],
    ['mixamorig:RightLeg', 10, [-0.11, 0.48, 0]]
  ];

  // If armatureTransform is active, bone local positions are in Armature's rotated/scaled space:
  // Armature has rotation = +90deg around X: (x, y, z)_world = 0.01 * (x, -z, y)_armature -> so in armature space *100: (x, z, -y)
  const armS = armatureTransform ? 0.01 : 1.0;
  const qArmX90 = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  const worldToArm = (p) => (armatureTransform ? [p[0] / armS, p[2] / armS, -p[1] / armS] : [...p]);
  const qInvArm = armatureTransform ? [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] : [0, 0, 0, 1];

  const nodes = bones.map(([name, parent, wPos]) => {
    const t = parent >= 0
      ? wPos.map((v, k) => (v - bones[parent][2][k]) / armS)
      : worldToArm(wPos);
    return {
      name,
      translation: t,
      rotation: parent < 0 ? qInvArm : [0, 0, 0, 1],
      children: []
    };
  });
  bones.forEach(([, parent], i) => {
    if (parent >= 0) nodes[parent].children.push(i);
  });

  const { chunks, bufferViews, accessors, add } = makeAccessorBuilder();
  const rootChildren = [0];
  let meshIdx;
  const meshes = [];
  const skins = [];

  if (includeMesh) {
    // Build high-poly continuous tube geometry in world meters, then transform vertices into mesh local space
    const P = [];
    const I = [];
    const J = [];
    const W = [];
    const C = [];

    const addTube = (pts, boneIds, r, seg = 18, ringsPer = 14) => {
      const base = P.length / 3;
      const samples = [];
      for (let s = 0; s < pts.length - 1; s++) {
        for (let i = 0; i < ringsPer; i++) {
          const t = i / ringsPer;
          samples.push({
            p: pts[s].map((v, k) => v + (pts[s + 1][k] - v) * t),
            b0: boneIds[s],
            b1: boneIds[Math.min(boneIds.length - 1, s + 1)],
            t
          });
        }
      }
      samples.push({ p: pts[pts.length - 1], b0: boneIds[boneIds.length - 1], b1: boneIds[boneIds.length - 1], t: 1 });
      const N = samples.length;
      for (let i = 0; i < N; i++) {
        const a = samples[Math.max(0, i - 1)].p;
        const b = samples[Math.min(N - 1, i + 1)].p;
        let tg = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const tl = Math.hypot(...tg) || 1;
        tg = tg.map((v) => v / tl);
        const ref = Math.abs(tg[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
        let u = [tg[1] * ref[2] - tg[2] * ref[1], tg[2] * ref[0] - tg[0] * ref[2], tg[0] * ref[1] - tg[1] * ref[0]];
        const ul = Math.hypot(...u) || 1;
        u = u.map((v) => v / ul);
        const w = [tg[1] * u[2] - tg[2] * u[1], tg[2] * u[0] - tg[0] * u[2], tg[0] * u[1] - tg[1] * u[0]];
        const rr = r * (i === 0 || i === N - 1 ? 0.55 : 1);
        for (let j = 0; j < seg; j++) {
          const ang = (j / seg) * Math.PI * 2;
          P.push(
            samples[i].p[0] + (u[0] * Math.cos(ang) + w[0] * Math.sin(ang)) * rr,
            samples[i].p[1] + (u[1] * Math.cos(ang) + w[1] * Math.sin(ang)) * rr,
            samples[i].p[2] + (u[2] * Math.cos(ang) + w[2] * Math.sin(ang)) * rr
          );
          const blend = Math.max(0, Math.min(1, samples[i].t));
          J.push(samples[i].b0, samples[i].b1, 0, 0);
          W.push(1 - blend, blend, 0, 0);
          C.push(140, 175, 210);
        }
      }
      for (let i = 0; i < N - 1; i++) {
        for (let j = 0; j < seg; j++) {
          const a = base + i * seg + j;
          const b = base + i * seg + ((j + 1) % seg);
          const c = base + (i + 1) * seg + j;
          const d = base + (i + 1) * seg + ((j + 1) % seg);
          I.push(a, c, b, b, c, d);
        }
      }
    };

    addTube([[0, 0.9, 0], [0, 1.15, 0], [0, 1.42, 0], [0, 1.85, 0]], [0, 1, 2, 3], 0.14);
    addTube([[0.2, 1.44, 0], [0.46, 1.25, 0], [0.64, 1.04, 0]], [4, 5, 5], 0.055);
    addTube([[-0.2, 1.44, 0], [-0.46, 1.25, 0], [-0.64, 1.04, 0]], [6, 7, 7], 0.055);
    addTube([[0.11, 0.92, 0], [0.11, 0.48, 0], [0.11, 0.0, 0]], [8, 9, 9], 0.075);
    addTube([[-0.11, 0.92, 0], [-0.11, 0.48, 0], [-0.11, 0.0, 0]], [10, 11, 11], 0.075);

    const nV = P.length / 3;
    const aPos = add(new Float32Array(P), 'VEC3', 5126, nV, 34962);
    const aCol = add(new Uint8Array(C), 'VEC3', 5121, nV, 34962);
    accessors[aCol].normalized = true;
    const aJ = add(new Uint8Array(J), 'VEC4', 5121, nV, 34962);
    const aW = add(new Float32Array(W), 'VEC4', 5126, nV, 34962);
    const aI = add(new Uint32Array(I), 'SCALAR', 5125, I.length, 34963);

    // Compute exact inverseBindMatrices = mat4Invert(world(joint)) for the node hierarchy
    const armMat = armatureTransform
      ? mat4FromTRS([0, 0, 0], qArmX90, [armS, armS, armS])
      : mat4FromTRS([0, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
    const nodeWorlds = new Array(bones.length);
    for (let i = 0; i < bones.length; i++) {
      const local = mat4FromTRS(nodes[i].translation, nodes[i].rotation, [1, 1, 1]);
      const pIdx = bones[i][1];
      nodeWorlds[i] = pIdx >= 0 ? mat4Mul(nodeWorlds[pIdx], local) : mat4Mul(armMat, local);
    }
    const ibm = new Float32Array(bones.length * 16);
    for (let i = 0; i < bones.length; i++) {
      const inv = mat4Invert(nodeWorlds[i]);
      for (let k = 0; k < 16; k++) ibm[i * 16 + k] = inv[k];
    }
    const aIbm = add(ibm, 'MAT4', 5126, bones.length);

    meshIdx = nodes.length;
    nodes.push({ name: 'CharacterMesh', mesh: 0, skin: 0 });
    rootChildren.push(meshIdx);
    meshes.push({
      name: 'CharacterMesh',
      primitives: [{ attributes: { POSITION: aPos, COLOR_0: aCol, JOINTS_0: aJ, WEIGHTS_0: aW }, indices: aI, material: 0 }]
    });
    skins.push({ joints: bones.map((_, i) => i), inverseBindMatrices: aIbm, skeleton: 0 });
  }

  const rootNodeIdx = nodes.length;
  nodes.push({
    name: 'Armature',
    ...(armatureTransform ? { scale: [armS, armS, armS], rotation: qArmX90 } : {}),
    children: rootChildren
  });

  // Build animations:
  // Clip 0: "Walking Cycle" -> Hips translation (with XZ drift + Y bounce) + LeftArm LINEAR rotation + RightUpLeg STEP rotation
  const walkTimes = new Float32Array([0, 0.5, 1.0]);
  const hipsRestT = nodes[0].translation;
  // In Armature local space, world Y is -Z/armS and world Z is +Y/armS when armatureTransform=true!
  const hipsWalkT = new Float32Array([
    hipsRestT[0], hipsRestT[1], hipsRestT[2],
    hipsRestT[0] + (armatureTransform ? 5 : 0.05),
    hipsRestT[1] + (armatureTransform ? 25 : 0.08),
    hipsRestT[2] + (armatureTransform ? -8 : 0.08), // world +0.08m Y bounce when armatureTransform=true
    hipsRestT[0], hipsRestT[1], hipsRestT[2]
  ]);
  const legSwingPos = [Math.sin(0.35), 0, 0, Math.cos(0.35)];
  const legSwingNeg = [Math.sin(-0.35), 0, 0, Math.cos(-0.35)];
  const aWalkT = add(walkTimes, 'SCALAR', 5126, 3);
  const aHipsPos = add(hipsWalkT, 'VEC3', 5126, 3);
  const aLeftLegQ = add(new Float32Array([...legSwingPos, ...legSwingNeg, ...legSwingPos]), 'VEC4', 5126, 3);
  const aRightArmStepQ = add(new Float32Array([0, 0, 0, 1, ...legSwingNeg, 0, 0, 0, 1]), 'VEC4', 5126, 3);

  // Clip 1: "Sword Slash" -> RightArm CUBICSPLINE rotation to -0.8 rad around X at t=0.3s
  const slashTimes = new Float32Array([0, 0.3, 0.6]);
  const qRest = [0, 0, 0, 1];
  const qSlashPeak = [Math.sin(-0.4), 0, 0, Math.cos(-0.4)]; // angle = -0.8 rad around X
  // CUBICSPLINE packs [inTangent, value, outTangent] per keyframe
  const cubicVals = new Float32Array([
    0, 0, 0, 0, ...qRest, 0, 0, 0, 0,
    0, 0, 0, 0, ...qSlashPeak, 0, 0, 0, 0,
    0, 0, 0, 0, ...qRest, 0, 0, 0, 0
  ]);
  const aSlashT = add(slashTimes, 'SCALAR', 5126, 3);
  const aSlashQ = add(cubicVals, 'VEC4', 5126, 9);

  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [rootNodeIdx] }],
    nodes,
    ...(meshes.length ? { meshes, materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } }], skins } : {}),
    animations: [
      {
        name: 'Walking Cycle',
        samplers: [
          { input: aWalkT, output: aHipsPos, interpolation: 'LINEAR' },
          { input: aWalkT, output: aLeftLegQ, interpolation: 'LINEAR' },
          { input: aWalkT, output: aRightArmStepQ, interpolation: 'STEP' }
        ],
        channels: [
          { sampler: 0, target: { node: 0, path: 'translation' } },
          { sampler: 1, target: { node: 8, path: 'rotation' } },
          { sampler: 2, target: { node: 6, path: 'rotation' } }
        ]
      },
      {
        name: 'Sword Slash',
        samplers: [{ input: aSlashT, output: aSlashQ, interpolation: 'CUBICSPLINE' }],
        channels: [{ sampler: 0, target: { node: 6, path: 'rotation' } }]
      }
    ],
    accessors,
    bufferViews,
    buffers: [{ byteLength: chunks.reduce((s, c) => s + c.length, 0) }]
  };

  return buildGlbFromJsonAndChunks(json, chunks);
}

test('readGlb parses node TRS, skin skeleton root, animations, and allowEmptyMeshes', async () => {
  const riggedGlb = buildSyntheticRiggedGlb({ includeMesh: true, armatureTransform: true });
  const scene = await readGlb(riggedGlb);
  assert.equal(scene.skins.length, 1);
  assert.equal(scene.skins[0].skeleton, 0);
  assert.equal(scene.animations.length, 2);
  assert.equal(scene.animations[0].name, 'Walking Cycle');
  assert.equal(scene.animations[0].channels.length, 3);
  assert.equal(scene.animations[1].channels[0].interpolation, 'CUBICSPLINE');

  const armNode = scene.nodes.find((n) => n.name === 'Armature');
  assert.ok(armNode);
  assert.ok(Math.abs(armNode.scale[0] - 0.01) < 1e-6);

  const animOnlyGlb = buildSyntheticRiggedGlb({ includeMesh: false, armatureTransform: true });
  await assert.rejects(() => readGlb(animOnlyGlb), /no triangle meshes/i);
  const animOnlyScene = await readGlb(animOnlyGlb, { allowEmptyMeshes: true });
  assert.equal(animOnlyScene.primitives.length, 0);
  assert.equal(animOnlyScene.animations.length, 2);
});

test('weldByPosition and simplifyMesh preserve normalized 4-bone skin weights across decimation', () => {
  const scenePos = [];
  const sceneIdx = [];
  const si = [];
  const sw = [];
  const seg = 16;
  const rings = 20;
  for (let i = 0; i <= rings; i++) {
    const y = i / rings;
    for (let j = 0; j < seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      scenePos.push(Math.cos(a) * 0.2, y, Math.sin(a) * 0.2);
      si.push(0, 1, 2, 0);
      sw.push(1 - y * 0.7, y * 0.5, y * 0.2, 0);
    }
  }
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < seg; j++) {
      const a = i * seg + j;
      const b = i * seg + ((j + 1) % seg);
      const c = (i + 1) * seg + j;
      const d = (i + 1) * seg + ((j + 1) % seg);
      sceneIdx.push(a, c, b, b, c, d);
    }
  }

  const welded = weldByPosition(
    new Float32Array(scenePos),
    null,
    new Uint32Array(sceneIdx),
    1e-5,
    { skinIndices: new Uint16Array(si), skinWeights: new Float32Array(sw) }
  );
  assert.ok(welded.skinIndices && welded.skinWeights);

  const out = simplifyMesh(welded, 160);
  assert.ok(out.triangles <= 170 && out.triangles >= 100);
  assert.ok(out.skinIndices instanceof Uint16Array);
  assert.ok(out.skinWeights instanceof Float32Array);

  const nV = out.positions.length / 3;
  assert.equal(out.skinIndices.length, nV * 4);
  assert.equal(out.skinWeights.length, nV * 4);

  for (let v = 0; v < nV; v++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      const bIdx = out.skinIndices[v * 4 + k];
      const w = out.skinWeights[v * 4 + k];
      assert.ok(Number.isFinite(w) && w >= 0);
      assert.ok(bIdx >= 0 && bIdx <= 2);
      sum += w;
    }
    assert.ok(Math.abs(sum - 1) < 1e-4, `vertex ${v} weight sum was ${sum}`);
  }

  // Rigid mesh decimation continues to omit skin buffers
  const rigidOut = simplifyMesh({ positions: welded.positions, indices: welded.indices }, 160);
  assert.equal(rigidOut.skinIndices, undefined);
  assert.equal(rigidOut.skinWeights, undefined);
});

test('buildSkinnedUnitFromScene + ModelFactory produce valid bind pose under non-trivial Armature transform', async () => {
  const glb = buildSyntheticRiggedGlb({ includeMesh: true, armatureTransform: true });
  const scene = await readGlb(glb);
  const info = inspectGlbScene(scene);
  assert.equal(info.hasSkin, true);
  assert.equal(info.boneCount, 12);
  assert.equal(info.animations[0].suggestedSlot, 'walk');
  assert.equal(info.animations[1].suggestedSlot, 'attack_slash');

  const { unit } = buildSkinnedUnitFromScene(scene, {
    id: 'test_knight',
    displayName: 'Test Knight',
    race: 'human',
    targetHeight: 1.9,
    budgets: [600, 300, 120]
  });

  assert.equal(unit.type, 'skinned_3d');
  assert.equal(unit.skeleton.bones.length, 12);
  assert.ok(unit.skeleton.sockets.some((s) => s.name === 'weapon_socket_R'));
  assert.ok(unit.skinnedMesh.faces.length <= 800, `LOD0 tris too high: ${unit.skinnedMesh.faces.length}`);
  assert.ok(unit.importInfo.lodTriangles[0] === unit.skinnedMesh.faces.length);
  assert.ok(unit.skinnedLods[1].faces.length <= unit.skinnedMesh.faces.length, `LOD1 (${unit.skinnedLods[1].faces.length}) must be <= LOD0 (${unit.skinnedMesh.faces.length})`);
  assert.ok(unit.skinnedLods[2].faces.length <= unit.skinnedLods[1].faces.length, `LOD2 (${unit.skinnedLods[2].faces.length}) must be <= LOD1 (${unit.skinnedLods[1].faces.length})`);

  // Check bounding height normalization (~1.9m)
  let minY = Infinity, maxY = -Infinity;
  for (const v of unit.skinnedMesh.vertices) {
    minY = Math.min(minY, v[1]);
    maxY = Math.max(maxY, v[1]);
  }
  assert.ok(Math.abs((maxY - minY) - 1.9) < 0.08, `height was ${maxY - minY}`);

  const factory = new ModelFactory({
    units: { test_knight: unit },
    prefabs: {},
    teamPalettes: { 1: { primary: '#2563eb', secondary: '#93c5fd', cloth: '#1e3a8a', metal: '#cbd5e1', darkMetal: '#334155' } }
  });
  const rootGroup = factory.createVisual('test_knight', { teamId: 1 });
  assert.equal(rootGroup.userData.isSkinnedUnit, true);
  assert.ok(rootGroup.userData.skinnedMesh.isSkinnedMesh);
  assert.ok(rootGroup.userData.skeleton);
  assert.equal(rootGroup.userData.bones.length, 12);

  // Verify bones[i].matrixWorld * boneInverses[i] == Identity (within tolerance)
  rootGroup.updateMatrixWorld(true);
  const prod = new THREE.Matrix4();
  const { bones, boneInverses } = rootGroup.userData.skeleton;
  for (let i = 0; i < bones.length; i++) {
    prod.multiplyMatrices(bones[i].matrixWorld, boneInverses[i]);
    const e = prod.elements;
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const expected = r === c ? 1 : 0;
        assert.ok(
          Math.abs(e[c * 4 + r] - expected) < 1e-3,
          `bind identity mismatch at bone ${i} (${bones[i].name}) [${r},${c}]: ${e[c * 4 + r]}`
        );
      }
    }
  }
});

test('buildKeyframeClipsFromGlb handles LINEAR/STEP/CUBICSPLINE, bob_only root motion, and drives Animator3D', async () => {
  const glb = buildSyntheticRiggedGlb({ includeMesh: true, armatureTransform: true });
  const scene = await readGlb(glb);
  const { unit } = buildSkinnedUnitFromScene(scene, {
    id: 'test_knight',
    displayName: 'Test Knight',
    race: 'human',
    targetHeight: 1.9,
    budgets: [400, 200, 100]
  });

  // Verify CUBICSPLINE midpoint sample
  const peakQ = sampleChannelAt(scene.animations[1].channels[0], 0.3);
  assert.ok(Math.abs(peakQ[0] - Math.sin(-0.4)) < 1e-4 && Math.abs(peakQ[3] - Math.cos(-0.4)) < 1e-4);
  assert.equal(guessAnimationSlot('Mixamo_Attack_Sword_01'), 'attack_slash');
  assert.equal(guessAnimationSlot('Armature|Run_Loop'), 'run');

  const clips = buildKeyframeClipsFromGlb(
    scene,
    [
      { clipIndex: 0, targetSlot: 'walk', rootMotionMode: 'bob_only' },
      { clipIndex: 1, targetSlot: 'attack_slash', rootMotionMode: 'full' }
    ],
    unit,
    { clipKeyFn: (slot) => `test_knight_human_${slot}` }
  );

  const walkClip = clips.test_knight_human_walk;
  const slashClip = clips.test_knight_human_attack_slash;
  assert.ok(walkClip && slashClip);
  assert.equal(walkClip.layer, 'lowerBody');
  assert.equal(walkClip.loop, true);
  assert.equal(slashClip.layer, 'upperBody');
  assert.ok(slashClip.events.some((e) => e.type === 'hit'));

  // Check bob_only: pelvis track keeps Y bounce (~0.08m) and zeroes XZ drift!
  const pelvisTrack = walkClip.tracks.pelvis;
  assert.ok(pelvisTrack && pelvisTrack.length >= 3);
  const midPelvis = pelvisTrack[1];
  assert.equal(midPelvis.pos[0], 0, 'bob_only must zero X drift');
  assert.equal(midPelvis.pos[2], 0, 'bob_only must zero Z drift');
  assert.ok(midPelvis.pos[1] > 0.05 && midPelvis.pos[1] < 0.12, `expected Y bounce ~0.08m, got ${midPelvis.pos[1]}`);

  // Drive Animator3D and check arm_L (mixamorig:RightArm at -X) reaches ~ -0.8 rad X rotation at slash midpoint
  const factory = new ModelFactory({
    units: { test_knight: unit },
    prefabs: {},
    teamPalettes: { 1: { primary: '#2563eb', secondary: '#93c5fd', cloth: '#1e3a8a', metal: '#cbd5e1', darkMetal: '#334155' } }
  });
  const rootGroup = factory.createVisual('test_knight', { teamId: 1 });
  const animator = new Animator3D(rootGroup, { procedural: {}, keyframes: clips }, { entityId: 1 });

  animator.setLocomotion('test_knight_human_walk', 1.0);
  animator.update(0.016);

  animator.playAction('test_knight_human_attack_slash', { restart: true });
  for (let s = 0; s < 6; s++) animator.update(0.05); // 0.30s = exact peak of 0.6s slash (avoids 0.08s per-frame clamp)
  const slashBone = rootGroup.userData.sockets.arm_L;
  assert.ok(slashBone, 'arm_L socket/bone exists');
  assert.ok(Math.abs(slashBone.rotation.x - (-0.8)) < 0.05, `expected arm_L rotation.x ~ -0.8, got ${slashBone.rotation.x}`);
});

test('UnitRenderer isolates cloned skeletons per actor and swaps lodGeometries cleanly', async () => {
  const glb = buildSyntheticRiggedGlb({ includeMesh: true, armatureTransform: false });
  const sceneData = await readGlb(glb);
  const { unit } = buildSkinnedUnitFromScene(sceneData, {
    id: 'swordsman',
    displayName: 'Skinned Swordsman',
    race: 'human',
    targetHeight: 1.9,
    budgets: [400, 200, 90]
  });

  const threeScene = new THREE.Scene();
  const factory = new ModelFactory({
    units: { swordsman: unit },
    prefabs: {},
    animations: { procedural: {}, keyframes: {} },
    teamPalettes: { 1: { primary: '#2563eb', secondary: '#93c5fd', cloth: '#1e3a8a', metal: '#cbd5e1', darkMetal: '#334155' } }
  });

  const cam = new THREE.PerspectiveCamera();
  cam.position.set(0, 10, 0);
  const renderer = new UnitRenderer({
    scene: threeScene,
    camera: cam,
    modelFactory: factory,
    animationsData: { procedural: {}, keyframes: {} }
  });
  const a1 = renderer._acquireUnitActor({ id: 1, team: 1, unitTypeIdx: 1, role: 0, hp: 100 });
  const a2 = renderer._acquireUnitActor({ id: 2, team: 1, unitTypeIdx: 1, role: 0, hp: 100 });

  assert.equal(a1.isSkinnedUnit, true);
  assert.equal(a2.isSkinnedUnit, true);
  assert.notEqual(a1.skinnedMesh, a2.skinnedMesh);
  assert.notEqual(a1.group.userData.skeleton, a2.group.userData.skeleton);
  assert.notEqual(a1.group.userData.sockets.arm_R, a2.group.userData.sockets.arm_R);

  // Mutating actor 1's bone does not mutate actor 2's bone
  a1.group.userData.sockets.arm_R.rotation.x = 1.1;
  assert.notEqual(a2.group.userData.sockets.arm_R.rotation.x, 1.1);

  // Runtime LOD geometry swap based on distance from camera
  const makeState = (id, x, z) => ({
    id, team: 1, unitTypeIdx: 1, role: 0, hp: 100, maxHp: 100,
    x, y: 0, z, fx: 0, fz: 1, animState: 0, garrisonedBuildingId: 0
  });
  renderer.update([makeState(1, 0, 0), makeState(2, 0, 250)], 0.016, null);
  const r1 = renderer.unitActors.get(1);
  const r2 = renderer.unitActors.get(2);
  assert.ok(r1 && r2);
  assert.equal(r1.skinnedMesh.geometry, r1.lodGeometries[0], 'near unit uses LOD0');
  assert.equal(r2.skinnedMesh.geometry, r2.lodGeometries[2], 'far unit swaps to LOD2');
  renderer.dispose?.();
});

test('runHealthCheck accepts skinned_3d units and catches invalid skinnedMesh weight lengths', async () => {
  const unitsJson = JSON.parse(JSON.stringify(readUnitsJson()));
  const glb = buildSyntheticRiggedGlb({ includeMesh: true, armatureTransform: false });
  const scene = await readGlb(glb);
  const { unit } = buildSkinnedUnitFromScene(scene, {
    id: 'skinned_guard',
    displayName: 'Skinned Guard',
    race: 'human',
    targetHeight: 1.9,
    budgets: [300, 160, 80]
  });
  const clips = buildKeyframeClipsFromGlb(
    scene,
    [
      { clipIndex: 0, targetSlot: 'walk', rootMotionMode: 'bob_only' },
      { clipIndex: 1, targetSlot: 'attack_slash', rootMotionMode: 'full' }
    ],
    unit
  );

  unitsJson.units.skinned_guard = unit;
  Object.assign(unitsJson.animations.keyframes, clips);

  const okReport = runHealthCheck(unitsJson);
  assert.equal(okReport.counts.error, 0, `unexpected healthCheck errors: ${JSON.stringify(okReport.issues.filter((i) => i.level === 'error'))}`);

  // Break skinWeights length and verify error is reported
  unitsJson.units.skinned_guard.skinnedMesh.skinWeights.length = 4;
  const badReport = runHealthCheck(unitsJson);
  assert.ok(badReport.counts.error >= 1);
  assert.ok(badReport.issues.some((i) => i.level === 'error' && /skinWeights/i.test(i.message)));
});

test('studioImportMethods inspects GLB cleanly, imports skinned unit + embedded anims, and imports animation-only GLB', async () => {
  const riggedGlb = buildSyntheticRiggedGlb({ includeMesh: true, armatureTransform: true });
  const riggedScene = await readGlb(riggedGlb, { allowEmptyMeshes: true });
  const riggedInfo = inspectGlbScene(riggedScene);
  assert.equal(riggedInfo.hasMesh, true);
  assert.ok(riggedInfo.originalTris > 500);
  assert.equal(riggedInfo.originalTris, riggedInfo.originalTriangles);
  assert.equal(riggedInfo.boneCount, 12);
  assert.equal(riggedInfo.canonicalBoneCount, 12);

  const animOnlyGlb = buildSyntheticRiggedGlb({ includeMesh: false, armatureTransform: true });
  const animOnlyScene = await readGlb(animOnlyGlb, { allowEmptyMeshes: true });
  const animOnlyInfo = inspectGlbScene(animOnlyScene);
  assert.equal(animOnlyInfo.hasMesh, false);
  assert.equal(animOnlyInfo.originalTris, 0);
  assert.equal(animOnlyInfo.animations.length, 2);

  const host = { innerHTML: '', querySelectorAll: () => [], querySelector: () => null };
  const el = () => ({ value: '', style: {}, classList: { toggle() {} }, textContent: '' });
  const toasts = [];
  const shownClips = [];
  const ctx = Object.assign(Object.create(null), studioImportMethods, {
    unitsData: { units: {}, prefabs: {}, animations: { procedural: {}, keyframes: {} } },
    entityCategory: 'units',
    currentUnitId: null,
    currentFaction: 'human',
    currentLoadout: 'main',
    currentUnitGroup: { userData: { sockets: {} } },
    rootContainer: { querySelector: (s) => (s === '#insp-import' ? host : el()) },
    stateManager: { scheduleSave() {} },
    inspectorPanel: { switchTab() {} },
    timelineEditor: {
      refreshClipList() {},
      showBase(slot, scope) { shownClips.push({ slot, scope }); }
    },
    sandboxArena: { setData() {} },
    _toast: (m) => toasts.push(m),
    _beginEdit() {},
    _rebindData() {},
    _syncClipSelection() {}
  });

  const st = ctx._impState();
  st.file = { name: 'Paladin.glb', size: riggedGlb.byteLength };
  st.inspect = riggedInfo;
  st.rigMode = 'skinned';
  st.clipMaps = riggedInfo.animations.map((a) => ({
    index: a.index,
    name: a.name,
    duration: a.duration,
    slot: a.suggestedSlot,
    rootMotionMode: 'bob_only'
  }));

  ctx._renderImportPanel();
  assert.ok(!host.innerHTML.includes('[object Object]'), 'IMPORTABLE_CLIP_SLOTS must render readable labels');
  assert.ok(host.innerHTML.includes('id="imp-go"'));
  assert.ok(!host.innerHTML.includes('disabled>Import</button>'));

  ctx._importUnit(glbUnitConv, glbSkinnedConv, glbAnimConv, riggedScene, 'Paladin', 600, 0, st);
  const imported = ctx.unitsData.units.paladin;
  assert.ok(imported);
  assert.equal(imported.type, 'skinned_3d');
  assert.equal(imported.isBaseTemplate, true, 'imported unit must be flagged as a Base Character');
  assert.ok(imported.hierarchy && imported.hierarchy.pelvis, 'skinned_3d base character exposes lightweight joint hierarchy');
  assert.ok(ctx.unitsData.animations.keyframes.paladin_human_walk);
  assert.ok(ctx.unitsData.animations.keyframes.paladin_human_attack_slash);
  assert.equal(shownClips[0]?.slot, 'walk');

  // Verify ensureUnitStatsForVisualUnit refuses to add imported Base Character to general unitStats.units
  const mockUnitStats = {
    units: { swordsman: { id: 'swordsman', name: 'Swordsman', race: 'human', baseCharId: 'human_base_1' } }
  };
  assert.equal(ensureUnitStatsForVisualUnit(mockUnitStats, ctx.unitsData, 'paladin', imported), false);
  assert.equal(mockUnitStats.units.paladin, undefined, 'imported model must NOT enter general unitStats.units');

  // Verify listStudioBaseChoices exposes the imported skinned base for same-race combat units
  const choices = listStudioBaseChoices(ctx.unitsData, mockUnitStats, 'swordsman', [
    { id: 'human_base_1', race: 'human', label: 'Human Base', bare: false }
  ]);
  assert.ok(choices.some((c) => c.id === 'paladin' && c.isImported), 'imported skinned model selectable under Base Character');

  // Standalone animation-only GLB mapped onto an existing unit ('run' global scope)
  st.kind = 'animations';
  st.animScope = 'global';
  st.inspect = animOnlyInfo;
  st.clipMaps = [{ index: 0, name: 'Running', duration: 1.0, slot: 'run', rootMotionMode: 'bob_only' }];
  ctx._importAnimationsOnly(glbAnimConv, animOnlyScene, 0, st);
  assert.ok(ctx.unitsData.animations.keyframes.run);
  assert.deepEqual(shownClips[shownClips.length - 1], { slot: 'run', scope: 'global' });
});

function buildSyntheticAsciiFbx({ includeMesh = true, clipName = 'mixamo.com' } = {}) {
  // Cm-scale Mixamo-style ASCII FBX 7.400 skeleton + skinned cube-column mesh + animation curves
  const FBX_SEC = 46186158000;
  const bones = [
    { id: 1001, parentId: 0, name: 'mixamorig:Hips', pos: [0, 95, 0], rot: [0, 0, 0] },
    { id: 1002, parentId: 1001, name: 'mixamorig:Spine', pos: [0, 20, 0], rot: [0, 0, 0] },
    { id: 1003, parentId: 1002, name: 'mixamorig:Head', pos: [0, 45, 0], rot: [0, 0, 0] },
    { id: 1004, parentId: 1002, name: 'mixamorig:RightArm', pos: [-20, 30, 0], rot: [0, 0, 0] },
    { id: 1005, parentId: 1002, name: 'mixamorig:LeftArm', pos: [20, 30, 0], rot: [0, 0, 0] },
    { id: 1006, parentId: 1001, name: 'mixamorig:RightUpLeg', pos: [-10, -5, 0], rot: [0, 0, 0] },
    { id: 1007, parentId: 1001, name: 'mixamorig:LeftUpLeg', pos: [10, -5, 0], rot: [0, 0, 0] }
  ];

  // Build simple multi-ring cylinder mesh from Y=0..175 cm (spans feet at 0 up to head top at 175cm)
  const rings = [0, 45, 95, 130, 175];
  const segs = 6;
  const verts = [];
  const pvi = [];
  for (let ri = 0; ri < rings.length; ri++) {
    const y = rings[ri];
    const r = ri === 4 ? 14 : 22;
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      verts.push(+(Math.cos(a) * r).toFixed(3), y, +(Math.sin(a) * r).toFixed(3));
    }
  }
  for (let ri = 0; ri < rings.length - 1; ri++) {
    for (let s = 0; s < segs; s++) {
      const a = ri * segs + s;
      const b = ri * segs + ((s + 1) % segs);
      const c = (ri + 1) * segs + s;
      const d = (ri + 1) * segs + ((s + 1) % segs);
      pvi.push(a, b, -(d + 1));
      pvi.push(a, d, -(c + 1));
    }
  }

  const meshSection = includeMesh ? `
  Geometry: 2001, "Geometry::BodyMesh", "Mesh" {
    Vertices: *${verts.length} {
      a: ${verts.join(',')}
    }
    PolygonVertexIndex: *${pvi.length} {
      a: ${pvi.join(',')}
    }
    GeometryVersion: 124
    LayerElementNormal: 0 {
      Version: 102
      Name: ""
      MappingInformationType: "ByPolygonVertex"
      ReferenceInformationType: "Direct"
      Normals: *${pvi.length * 3} {
        a: ${Array.from({ length: pvi.length }, () => '0,0,1').join(',')}
      }
    }
    Layer: 0 {
      Version: 100
      LayerElement:  {
        Type: "LayerElementNormal"
        TypedIndex: 0
      }
    }
  }
  Model: 2000, "Model::BodyMesh", "Mesh" {
    Version: 232
    Properties70:  {
      P: "RotationActive", "bool", "", "",1
      P: "InheritType", "enum", "", "",1
      P: "ScalingMax", "Vector3D", "Vector", "",0,0,0
      P: "DefaultAttributeIndex", "int", "Integer", "",0
    }
    Shading: T
    Culling: "CullingOff"
  }
  Material: 2500, "Material::BodyMat", "" {
    Version: 102
    ShadingModel: "phong"
    MultiLayer: 0
    Properties70:  {
      P: "DiffuseColor", "ColorRGB", "Color", "",0.72,0.55,0.42
    }
  }
  Deformer: 3000, "Deformer::BodySkin", "Skin" {
    Version: 101
    Link_DeformAcuracy: 50
  }
  ${bones.map((b, bi) => {
    const idxs = Array.from({ length: verts.length / 3 }, (_, vi) => vi);
    const wts = idxs.map(() => (bi === 0 ? 1 : 0));
    // Give each bone direct weights on its vertical band so all 7 bones are genuinely bound
    for (let vi = 0; vi < idxs.length; vi++) {
      const y = verts[vi * 3 + 1];
      if (bi === 0) wts[vi] = y >= 70 && y <= 110 ? 1 : 0.2;
      else if (bi === 1) wts[vi] = y > 95 && y <= 145 ? 0.8 : 0.05;
      else if (bi === 2) wts[vi] = y >= 150 ? 1 : 0;
      else if (bi === 5 || bi === 6) wts[vi] = y < 80 ? 0.8 : 0;
      else wts[vi] = 0.05;
    }
    const worldY = b.id === 1001 ? 95 : b.id === 1002 ? 115 : b.id === 1003 ? 160 : b.id >= 1006 ? 90 : 145;
    const worldX = b.id === 1004 ? -20 : b.id === 1005 ? 20 : b.id === 1006 ? -10 : b.id === 1007 ? 10 : 0;
    const mat = `1,0,0,0,0,1,0,0,0,0,1,0,${worldX},${worldY},0,1`;
    return `
  Deformer: ${3100 + bi}, "Deformer::Cluster_${b.name}", "Cluster" {
    Version: 100
    UserData: "", ""
    Indexes: *${idxs.length} {
      a: ${idxs.join(',')}
    }
    Weights: *${wts.length} {
      a: ${wts.join(',')}
    }
    Transform: *16 {
      a: ${mat}
    }
    TransformLink: *16 {
      a: ${mat}
    }
  }`;
  }).join('\n')}` : '';

  const meshConns = includeMesh ? `
  C: "OO",2000,0
  C: "OO",2001,2000
  C: "OO",2500,2000
  C: "OO",3000,2001
  ${bones.map((b, bi) => `
  C: "OO",${3100 + bi},3000
  C: "OO",${b.id},${3100 + bi}`).join('\n')}` : '';

  const limbDecls = bones.map((b) => `
  NodeAttribute: ${b.id + 500}, "NodeAttribute::${b.name}", "LimbNode" {
    TypeFlags: "Skeleton"
  }
  Model: ${b.id}, "Model::${b.name}", "LimbNode" {
    Version: 232
    Properties70:  {
      P: "Lcl Translation", "Lcl Translation", "", "A",${b.pos[0]},${b.pos[1]},${b.pos[2]}
      P: "Lcl Rotation", "Lcl Rotation", "", "A",${b.rot[0]},${b.rot[1]},${b.rot[2]}
    }
  }`).join('\n');

  const limbConns = bones.map((b) => `
  C: "OO",${b.id + 500},${b.id}
  C: "OO",${b.id},${b.parentId}`).join('\n');

  const t0 = 0;
  const t1 = Math.round(0.5 * FBX_SEC);
  const t2 = FBX_SEC;

  const txt = `; FBX 7.4.0 project file
; Copyright (C) 1997-2010 Autodesk Inc. and/or its licensors.
; All rights reserved.
; ----------------------------------------------------

FBXHeaderExtension:  {
  FBXHeaderVersion: 1003
  FBXVersion: 7400
}
GlobalSettings:  {
  Version: 1000
  Properties70:  {
    P: "UnitScaleFactor", "double", "Number", "",1
  }
}
Objects:  {
  ${limbDecls}
  ${meshSection}
  AnimationStack: 5000, "AnimStack::${clipName}", "" {
    Properties70:  {
      P: "LocalStop", "KTime", "Time", "",${t2}
      P: "ReferenceStop", "KTime", "Time", "",${t2}
    }
  }
  AnimationLayer: 5001, "AnimLayer::BaseLayer", "" {
  }
  AnimationCurveNode: 6001, "AnimationCurveNode::T", "" {
    Properties70:  {
      P: "d|X", "Number", "", "A",0
      P: "d|Y", "Number", "", "A",95
      P: "d|Z", "Number", "", "A",0
    }
  }
  AnimationCurve: 6101, "AnimationCurve::", "" {
    KeyTime: *3 {
      a: ${t0},${t1},${t2}
    }
    KeyValueFloat: *3 {
      a: 95,103,95
    }
  }
  AnimationCurveNode: 6002, "AnimationCurveNode::R", "" {
    Properties70:  {
      P: "d|X", "Number", "", "A",0
      P: "d|Y", "Number", "", "A",0
      P: "d|Z", "Number", "", "A",0
    }
  }
  AnimationCurve: 6102, "AnimationCurve::", "" {
    KeyTime: *3 {
      a: ${t0},${t1},${t2}
    }
    KeyValueFloat: *3 {
      a: 0,35,0
    }
  }
}
Connections:  {
  ${limbConns}
  ${meshConns}
  C: "OO",5001,5000
  C: "OO",6001,5001
  C: "OP",6001,1001,"Lcl Translation"
  C: "OP",6101,6001,"d|Y"
  C: "OO",6002,5001
  C: "OP",6002,1006,"Lcl Rotation"
  C: "OP",6102,6002,"d|X"
}
`;
  return new TextEncoder().encode(txt).buffer;
}

test('readFbx & readModelBuffer parse rigged cm FBX and Mixamo animation-only FBX into playable Base Character + walk clip', async () => {
  const riggedFbxBuf = buildSyntheticAsciiFbx({ includeMesh: true, clipName: 'mixamo.com' });
  assert.equal(isFbxBuffer(riggedFbxBuf), true);

  const fbxScene = await readModelBuffer(riggedFbxBuf, { fileName: 'Knight.fbx', allowEmptyMeshes: true });
  assert.ok(fbxScene.primitives.length >= 1);
  assert.ok(fbxScene.skins.length >= 1);

  // Confirm cm-to-meter scaling normalized height (~1.75m instead of 175cm)
  const pos = fbxScene.primitives[0].positions;
  let minY = Infinity, maxY = -Infinity;
  for (let i = 1; i < pos.length; i += 3) { minY = Math.min(minY, pos[i]); maxY = Math.max(maxY, pos[i]); }
  assert.ok(maxY - minY > 1.0 && maxY - minY < 3.0, `expected meter scale height, got ${(maxY - minY).toFixed(2)}`);

  const { unit } = buildSkinnedUnitFromScene(fbxScene, {
    id: 'fbx_knight_base',
    displayName: 'FBX Knight Base',
    race: 'human',
    sourceName: 'Knight.fbx',
    targetHeight: 1.9,
    budgets: [400, 200, 80]
  });
  assert.equal(unit.type, 'skinned_3d');
  assert.ok(unit.hierarchy && unit.hierarchy.pelvis, 'FBX skinned base unit also builds joint hierarchy');
  assert.ok(unit.skeleton.bones.some((b) => b.name === 'leg_R'));

  // Animation-only ("Without Skin") FBX named Walking.fbx with generic internal stack "mixamo.com"
  const animOnlyFbxBuf = buildSyntheticAsciiFbx({ includeMesh: false, clipName: 'mixamo.com' });
  const animScene = await readFbx(animOnlyFbxBuf, { fileName: 'Walking.fbx', allowEmptyMeshes: true });
  assert.equal(animScene.primitives.length, 0);
  assert.equal(animScene.animations.length, 1);
  assert.equal(animScene.animations[0].name, 'Walking', 'generic mixamo.com clip falls back to filename stem');
  assert.equal(guessAnimationSlot(animScene.animations[0].name), 'walk');

  const clips = buildKeyframeClipsFromGlb(
    animScene,
    [{ clipIndex: 0, targetSlot: 'walk', rootMotionMode: 'bob_only' }],
    unit
  );
  const walkClip = clips.fbx_knight_base_human_walk;
  assert.ok(walkClip && walkClip.tracks.pelvis && walkClip.tracks.leg_R);
  // Check normalized Y bounce is ~0.08m (8cm), NOT 8m!
  const midY = walkClip.tracks.pelvis[1].pos[1];
  assert.ok(midY > 0.04 && midY < 0.14, `expected ~0.08m pelvis Y bounce from 8cm FBX keyframe, got ${midY}`);
});

