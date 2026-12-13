import * as THREE from 'three';
import { mat4FromTRS, mat4Mul, mat4Invert } from '../../src/tools/import/glbReader.js';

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
export function buildSyntheticRiggedGlb({ includeMesh = true, armatureTransform = true } = {}) {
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

