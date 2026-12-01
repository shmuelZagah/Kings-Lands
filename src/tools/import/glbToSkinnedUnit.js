/**
 * Kings Lands — Skinned Skeletal Character GLB Importer (Blender/Mixamo bone weights + LOD decimation).
 * (src/tools/import/glbToSkinnedUnit.js)
 *
 * Pure data in / pure data out: no THREE dependency, works in browser and Node tests.
 */

import { mat4Apply } from './glbReader.js';
import { weldByPosition, simplifyMesh } from './meshSimplify.js';
import { classifyBoneName, DEFAULT_IMPORT_OPTIONS } from './glbToUnit.js';
import { quatInvert, quatMultiply, quatNormalize, quatToEulerXYZ, quatCanonical } from '../studio/rotationMath.js';
import { guessAnimationSlot } from './glbAnimations.js';

const LIMB = new Set(['arm', 'forearm', 'hand', 'leg', 'shin', 'foot']);
const sideOf = (x) => (x > 0 ? 'R' : 'L');
const jointName = (part, side) => (LIMB.has(part) ? `${part}_${side}` : part);
const r4 = (n) => Math.round(n * 1e4) / 1e4 + 0;
const r5 = (n) => Math.round(n * 1e5) / 1e5 + 0;

function rotVecQuat(v, q) {
  const [vx, vy, vz] = v;
  const [qx, qy, qz, qw] = q;
  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx
  ];
}

function orthonormalMat3ToQuat(c0, c1, c2) {
  const l0 = Math.hypot(c0[0], c0[1], c0[2]) || 1;
  const x0 = c0[0] / l0, x1 = c0[1] / l0, x2 = c0[2] / l0;
  // Orthogonalize c2 against c0, derive c1
  let z0 = c2[0], z1 = c2[1], z2 = c2[2];
  const d02 = x0 * z0 + x1 * z1 + x2 * z2;
  z0 -= d02 * x0; z1 -= d02 * x1; z2 -= d02 * x2;
  let lz = Math.hypot(z0, z1, z2);
  if (lz < 1e-6) { z0 = 0; z1 = 0; z2 = 1; lz = 1; }
  z0 /= lz; z1 /= lz; z2 /= lz;
  // Cross product Y_cand = Z x X
  let y0 = z1 * x2 - z2 * x1;
  let y1 = z2 * x0 - z0 * x2;
  let y2 = z0 * x1 - z1 * x0;
  // Preserve handedness if reflected
  if (y0 * c1[0] + y1 * c1[1] + y2 * c1[2] < 0) {
    y0 = -y0; y1 = -y1; y2 = -y2;
  }
  const r00 = x0, r01 = y0, r02 = z0;
  const r10 = x1, r11 = y1, r12 = z1;
  const r20 = x2, r21 = y2, r22 = z2;
  const tr = r00 + r11 + r22;
  let qx, qy, qz, qw;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1.0) * 2;
    qw = 0.25 * s; qx = (r21 - r12) / s; qy = (r02 - r20) / s; qz = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    const s = Math.sqrt(1.0 + r00 - r11 - r22) * 2;
    qw = (r21 - r12) / s; qx = 0.25 * s; qy = (r01 + r10) / s; qz = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = Math.sqrt(1.0 + r11 - r00 - r22) * 2;
    qw = (r02 - r20) / s; qx = (r01 + r10) / s; qy = 0.25 * s; qz = (r12 + r21) / s;
  } else {
    const s = Math.sqrt(1.0 + r22 - r00 - r11) * 2;
    qw = (r10 - r01) / s; qx = (r02 + r20) / s; qy = (r12 + r21) / s; qz = 0.25 * s;
  }
  return quatNormalize([qx, qy, qz, qw]);
}

function cleanExtraBoneName(raw, taken) {
  let base = String(raw || 'bone')
    .replace(/^.*[:|]/, '')
    .replace(/^Armature[_-]?/i, '')
    .replace(/^mixamorig\d*_?/i, '')
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'bone';
  if (!taken.has(base)) { taken.add(base); return base; }
  let n = 2;
  while (taken.has(`${base}_${n}`)) n++;
  const unique = `${base}_${n}`;
  taken.add(unique);
  return unique;
}

function computeSmoothNormals(positions, indices) {
  const nV = positions.length / 3;
  const acc = new Float64Array(nV * 3);
  for (let f = 0; f < indices.length; f += 3) {
    const a = indices[f], b = indices[f + 1], c = indices[f + 2];
    const ux = positions[b * 3] - positions[a * 3], uy = positions[b * 3 + 1] - positions[a * 3 + 1], uz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const vx = positions[c * 3] - positions[a * 3], vy = positions[c * 3 + 1] - positions[a * 3 + 1], vz = positions[c * 3 + 2] - positions[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      acc[v * 3] += nx; acc[v * 3 + 1] += ny; acc[v * 3 + 2] += nz;
    }
  }
  const normals = new Array(nV);
  for (let v = 0; v < nV; v++) {
    const x = acc[v * 3], y = acc[v * 3 + 1], z = acc[v * 3 + 2];
    const l = Math.hypot(x, y, z) || 1;
    normals[v] = [+(x / l).toFixed(3), +(y / l).toFixed(3), +(z / l).toFixed(3)];
  }
  return normals;
}

/**
 * Inspect a parsed GLB scene for Import Panel preview without building LODs yet.
 */
export function inspectGlbScene(scene) {
  const originalTriangles = (scene?.primitives || []).reduce((s, p) => s + (p.indices?.length || 0) / 3, 0);
  const jointSet = new Set();
  for (const sk of scene?.skins || []) for (const j of sk.joints || []) jointSet.add(j);
  const jointNodes = [...jointSet];
  const rigHasThigh = jointNodes.some((jn) => /upleg|upperleg|thigh|femur/.test(classifyBoneName(scene?.nodes?.[jn]?.name || '').compact));
  let canonicalBoneCount = 0;
  for (const jn of jointNodes) {
    const cls = classifyBoneName(scene?.nodes?.[jn]?.name || '', rigHasThigh);
    if (cls.part) canonicalBoneCount++;
  }
  const animations = (scene?.animations || []).map((a, index) => ({
    index,
    name: a.name || `Clip ${index + 1}`,
    duration: Number(a.duration) || 1.0,
    channelCount: a.channels?.length || 0,
    suggestedSlot: guessAnimationSlot(a.name)
  }));
  return {
    hasMesh: originalTriangles > 0,
    originalTris: originalTriangles,
    originalTriangles,
    hasSkin: jointSet.size > 0,
    boneCount: jointSet.size,
    canonicalBoneCount,
    animations
  };
}

/**
 * Build a true weighted SkinnedMesh character (`type: 'skinned_3d'`) from a rigged GLB scene.
 */
export function buildSkinnedUnitFromScene(scene, options = {}) {
  const o = { ...DEFAULT_IMPORT_OPTIONS, ...options };
  const warnings = [...(scene.warnings || [])];
  if (!scene.skins?.length || !scene.skins[0]?.joints?.length) {
    throw new Error('This GLB has no rigged skeleton bones for Skinned Mesh mode. Switch to "Rigid Joint Parts" mode.');
  }

  scene.skinMats = scene.skins.map((s) => s.joints.map((jn, i) => {
    const jw = scene.nodes[jn].world, ib = s.inverseBind[i], m = new Float64Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      let v = 0;
      for (let k = 0; k < 4; k++) v += jw[k * 4 + r] * ib[c * 4 + k];
      m[c * 4 + r] = v;
    }
    return m;
  }));

  const rotYRad = ((o.rotateYDeg || 0) * Math.PI) / 180;
  const cosY = Math.cos(rotYRad), sinY = Math.sin(rotYRad);
  const rotYVec = (v) => [v[0] * cosY + v[2] * sinY, v[1], -v[0] * sinY + v[2] * cosY];
  const rotYQuat = [0, Math.sin(rotYRad * 0.5), 0, Math.cos(rotYRad * 0.5)];

  // Gather vertices + skin weights in world rest pose
  let totalVerts = 0;
  for (const p of scene.primitives) totalVerts += p.positions.length / 3;
  const pos = new Float32Array(totalVerts * 3);
  const col = new Uint8Array(totalVerts * 3);
  const inflNode = new Int32Array(totalVerts * 4).fill(-1);
  const inflWeight = new Float32Array(totalVerts * 4);
  const idx = [];
  const tmp = [0, 0, 0];
  let vo = 0;

  // Fallback node for rigid sub-meshes attached to a bone
  const usedSkinNodes = new Set();
  for (const s of scene.skins) for (const j of s.joints) usedSkinNodes.add(j);

  for (const p of scene.primitives) {
    const n = p.positions.length / 3;
    const skin = p.skin >= 0 && p.joints && p.weights ? scene.skins[p.skin] : null;
    const nodeWorld = scene.nodes[p.node].world;
    // Find nearest skeleton ancestor if primitive has no skin
    let rigidAttachNode = p.node;
    while (rigidAttachNode >= 0 && !usedSkinNodes.has(rigidAttachNode)) {
      rigidAttachNode = scene.nodes[rigidAttachNode].parent;
    }
    if (rigidAttachNode < 0) rigidAttachNode = scene.skins[0].joints[0];

    for (let v = 0; v < n; v++) {
      const x = p.positions[v * 3], y = p.positions[v * 3 + 1], z = p.positions[v * 3 + 2];
      if (skin) {
        let ox = 0, oy = 0, oz = 0, wsum = 0;
        for (let k = 0; k < 4; k++) {
          const w = p.weights[v * 4 + k];
          if (!(w > 0)) continue;
          const j = p.joints[v * 4 + k];
          const m = scene.skinMats[p.skin][j];
          mat4Apply(m, x, y, z, tmp);
          ox += tmp[0] * w; oy += tmp[1] * w; oz += tmp[2] * w; wsum += w;
          inflNode[(vo + v) * 4 + k] = skin.joints[j];
          inflWeight[(vo + v) * 4 + k] = w;
        }
        if (wsum > 1e-6) {
          pos[(vo + v) * 3] = ox / wsum;
          pos[(vo + v) * 3 + 1] = oy / wsum;
          pos[(vo + v) * 3 + 2] = oz / wsum;
        } else {
          mat4Apply(nodeWorld, x, y, z, tmp);
          pos.set(tmp, (vo + v) * 3);
          inflNode[(vo + v) * 4] = rigidAttachNode;
          inflWeight[(vo + v) * 4] = 1;
        }
      } else {
        mat4Apply(nodeWorld, x, y, z, tmp);
        pos.set(tmp, (vo + v) * 3);
        inflNode[(vo + v) * 4] = rigidAttachNode;
        inflWeight[(vo + v) * 4] = 1;
      }
      const rx = pos[(vo + v) * 3], rz = pos[(vo + v) * 3 + 2];
      pos[(vo + v) * 3] = rx * cosY + rz * sinY;
      pos[(vo + v) * 3 + 2] = -rx * sinY + rz * cosY;

      col[(vo + v) * 3] = p.colors[v * 3];
      col[(vo + v) * 3 + 1] = p.colors[v * 3 + 1];
      col[(vo + v) * 3 + 2] = p.colors[v * 3 + 2];
    }
    for (let i = 0; i < p.indices.length; i++) idx.push(p.indices[i] + vo);
    vo += n;
  }

  let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    minX = Math.min(minX, pos[i]); maxX = Math.max(maxX, pos[i]);
    minY = Math.min(minY, pos[i + 1]); maxY = Math.max(maxY, pos[i + 1]);
    minZ = Math.min(minZ, pos[i + 2]); maxZ = Math.max(maxZ, pos[i + 2]);
  }
  const H0 = maxY - minY;
  if (!(H0 > 1e-6)) throw new Error('The model has no height.');
  const H = o.targetHeight;
  const S = H / H0;
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  const normPos = (p) => [(p[0] - cx) * S, (p[1] - minY) * S, (p[2] - cz) * S];
  for (let i = 0; i < pos.length; i += 3) {
    pos[i] = (pos[i] - cx) * S;
    pos[i + 1] = (pos[i + 1] - minY) * S;
    pos[i + 2] = (pos[i + 2] - cz) * S;
  }

  // Collect bone chain nodes (all skin joints + intermediate joint ancestors connecting them)
  const boneNodeSet = new Set(usedSkinNodes);
  for (const jn of usedSkinNodes) {
    // Check if an ancestor joins two separate bone subtrees
    let p = scene.nodes[jn]?.parent ?? -1;
    while (p >= 0) {
      const pname = scene.nodes[p]?.name || '';
      if (/^armature$/i.test(pname) || /^scene$/i.test(pname) || /^root$/i.test(pname)) break;
      if (scene.nodes[p].mesh == null && usedSkinNodes.has(p)) boneNodeSet.add(p);
      p = scene.nodes[p].parent;
    }
  }

  const depthOf = (n) => { let d = 0; for (let p = scene.nodes[n]?.parent ?? -1; p >= 0; p = scene.nodes[p].parent) d++; return d; };
  const boneNodes = [...boneNodeSet].sort((a, b) => depthOf(a) - depthOf(b) || a - b);

  // Assign canonical primary bone names (matching game conventions), keep extras cleanly
  const rigHasThigh = boneNodes.some((n) => /upleg|upperleg|thigh|femur/.test(classifyBoneName(scene.nodes[n].name).compact));
  const candidatesByCanon = new Map();
  const nodeMetaTemp = new Map();

  for (const n of boneNodes) {
    const wn = scene.nodes[n].world;
    const wp = normPos(rotYVec([wn[12], wn[13], wn[14]]));
    const wq = orthonormalMat3ToQuat(
      rotYVec([wn[0], wn[1], wn[2]]),
      rotYVec([wn[4], wn[5], wn[6]]),
      rotYVec([wn[8], wn[9], wn[10]])
    );
    const cls = classifyBoneName(scene.nodes[n].name, rigHasThigh);
    const side = LIMB.has(cls.part) ? sideOf(wp[0]) : '';
    const canon = cls.part ? jointName(cls.part, side) : null;
    // Prefer genuine head over neck for canonical 'head', and genuine spine/chest over clavicle for 'torso'
    const isNeck = /neck/.test(cls.compact);
    const isClavicle = /shoulder|clavicle|collar|scapula/.test(cls.compact);
    const priority = (canon === 'head' && isNeck) || (canon === 'torso' && isClavicle) ? 1 : 0;
    const info = { node: n, wp, wq, cls, canon, depth: depthOf(n), priority };
    nodeMetaTemp.set(n, info);
    if (canon) {
      if (!candidatesByCanon.has(canon)) candidatesByCanon.set(canon, []);
      candidatesByCanon.get(canon).push(info);
    }
  }

  const nodeToBoneName = new Map();
  const takenNames = new Set();
  for (const [canon, list] of candidatesByCanon.entries()) {
    list.sort((a, b) => a.priority - b.priority || a.depth - b.depth || b.wp[1] - a.wp[1]);
    const winner = list[0];
    // For clavicle-only torso or neck-only head fallback still works cleanly
    nodeToBoneName.set(winner.node, canon);
    takenNames.add(canon);
  }
  for (const n of boneNodes) {
    if (!nodeToBoneName.has(n)) {
      nodeToBoneName.set(n, cleanExtraBoneName(scene.nodes[n].name, takenNames));
    }
  }

  // Topological order among boneNodes (parent index always < child index)
  const boneParentNode = new Map();
  for (const n of boneNodes) {
    let p = scene.nodes[n]?.parent ?? -1;
    while (p >= 0 && !boneNodeSet.has(p)) p = scene.nodes[p].parent;
    boneParentNode.set(n, p >= 0 ? p : -1);
  }
  const orderedNodes = [];
  const visited = new Set();
  const visit = (n) => {
    if (visited.has(n)) return;
    const pn = boneParentNode.get(n);
    if (pn >= 0 && boneNodeSet.has(pn)) visit(pn);
    visited.add(n);
    orderedNodes.push(n);
  };
  for (const n of boneNodes) visit(n);

  const nodeToBoneIndex = new Map(orderedNodes.map((n, i) => [n, i]));
  const skeletonBones = orderedNodes.map((n) => {
    const info = nodeMetaTemp.get(n);
    const pn = boneParentNode.get(n);
    const pInfo = pn >= 0 ? nodeMetaTemp.get(pn) : null;
    const boneName = nodeToBoneName.get(n);

    // Raw parent world scale + pre-rotation (matters for root bone if under Armature 0.01 scale / X-rot)
    const rawParentIdx = scene.nodes[n]?.parent ?? -1;
    const rawParentNode = rawParentIdx >= 0 ? scene.nodes[rawParentIdx] : null;
    const rawParentScale = rawParentNode
      ? (Math.hypot(rawParentNode.world[0], rawParentNode.world[1], rawParentNode.world[2]) || 1)
      : 1;
    const parentScaleToMeters = S * rawParentScale;
    let posDeltaQuat = [0, 0, 0, 1];
    if (!pInfo && rawParentNode) {
      const pw = rawParentNode.world;
      posDeltaQuat = orthonormalMat3ToQuat(
        rotYVec([pw[0], pw[1], pw[2]]),
        rotYVec([pw[4], pw[5], pw[6]]),
        rotYVec([pw[8], pw[9], pw[10]])
      );
    }

    let localPos, localQ;
    if (pInfo) {
      const invPQ = quatInvert(pInfo.wq);
      localPos = rotVecQuat([info.wp[0] - pInfo.wp[0], info.wp[1] - pInfo.wp[1], info.wp[2] - pInfo.wp[2]], invPQ);
      localQ = quatCanonical(quatMultiply(invPQ, info.wq));
    } else {
      localPos = [...info.wp];
      localQ = quatCanonical(info.wq);
    }
    const localRot = quatToEulerXYZ(localQ);

    return {
      name: boneName,
      rawName: scene.nodes[n].name,
      parent: pInfo ? nodeToBoneName.get(pn) : null,
      pos: [r4(localPos[0]), r4(localPos[1]), r4(localPos[2])],
      rot: [r4(localRot[0]), r4(localRot[1]), r4(localRot[2])],
      q: [r5(localQ[0]), r5(localQ[1]), r5(localQ[2]), r5(localQ[3])],
      parentScaleToMeters: r5(parentScaleToMeters),
      ...(posDeltaQuat.some((v, i) => Math.abs(v - (i === 3 ? 1 : 0)) > 1e-4)
        ? { posDeltaQuat: posDeltaQuat.map(r5) }
        : {})
    };
  });

  // Remap vertex bone node indices -> skeletonBones indices
  const skinIndices = new Uint16Array(totalVerts * 4);
  const skinWeights = new Float32Array(totalVerts * 4);
  for (let v = 0; v < totalVerts; v++) {
    let wsum = 0;
    for (let k = 0; k < 4; k++) {
      const nodeIdx = inflNode[v * 4 + k];
      const bIdx = nodeIdx >= 0 ? nodeToBoneIndex.get(nodeIdx) : undefined;
      const w = bIdx !== undefined ? Math.max(0, inflWeight[v * 4 + k]) : 0;
      skinIndices[v * 4 + k] = bIdx !== undefined ? bIdx : 0;
      skinWeights[v * 4 + k] = w;
      wsum += w;
    }
    if (wsum > 1e-6) {
      for (let k = 0; k < 4; k++) skinWeights[v * 4 + k] /= wsum;
    } else {
      skinIndices[v * 4] = 0;
      skinWeights[v * 4] = 1;
    }
  }

  const originalTris = scene.primitives.reduce((s, p) => s + p.indices.length / 3, 0);
  const wd = weldByPosition(pos, col, Uint32Array.from(idx), 1e-5 * H, { skinIndices, skinWeights });

  // Continuous weight-preserving decimation across LOD0, LOD1, LOD2
  let cursor = {
    positions: wd.positions,
    colors: wd.colors,
    indices: wd.indices,
    skinIndices: wd.skinIndices,
    skinWeights: wd.skinWeights
  };
  const lodMeshes = o.budgets.map((budget) => {
    const target = Math.max(24, Math.min(budget, cursor.indices.length / 3));
    cursor = simplifyMesh(cursor, target);
    const normals = o.smoothNormals ? computeSmoothNormals(cursor.positions, cursor.indices) : null;
    const nV = cursor.positions.length / 3;
    const nF = cursor.indices.length / 3;
    return {
      vertices: Array.from({ length: nV }, (_, v) => [r4(cursor.positions[v * 3]), r4(cursor.positions[v * 3 + 1]), r4(cursor.positions[v * 3 + 2])]),
      faces: Array.from({ length: nF }, (_, f) => [cursor.indices[f * 3], cursor.indices[f * 3 + 1], cursor.indices[f * 3 + 2]]),
      colors: Array.from({ length: nV }, (_, v) => [cursor.colors[v * 3], cursor.colors[v * 3 + 1], cursor.colors[v * 3 + 2]]),
      ...(normals ? { smooth: true, normals } : {}),
      skinIndices: Array.from(cursor.skinIndices),
      skinWeights: Array.from(cursor.skinWeights, r4),
      triangles: nF
    };
  });

  // Compute world-aligned equipment/banner sockets on corresponding canonical bones
  const kScale = H / 1.9;
  const boneByName = new Map(skeletonBones.map((b, i) => [b.name, { b, node: orderedNodes[i] }]));
  const worldSocketOffset = (parentBoneName, worldOffset, targetName) => {
    const entry = boneByName.get(parentBoneName);
    if (!entry) return null;
    const pMeta = nodeMetaTemp.get(entry.node);
    const invQ = quatInvert(pMeta.wq);
    const localPos = rotVecQuat(worldOffset, invQ);
    const localRot = quatToEulerXYZ(invQ);
    return {
      name: targetName,
      parent: parentBoneName,
      pos: [r4(localPos[0]), r4(localPos[1]), r4(localPos[2])],
      rot: [r4(localRot[0]), r4(localRot[1]), r4(localRot[2])]
    };
  };

  const sockets = [];
  const addSock = (s) => { if (s) sockets.push(s); };
  for (const side of ['R', 'L']) {
    const handParent = boneByName.has(`hand_${side}`) ? `hand_${side}` : boneByName.has(`forearm_${side}`) ? `forearm_${side}` : boneByName.has(`arm_${side}`) ? `arm_${side}` : null;
    if (handParent) addSock(worldSocketOffset(handParent, [0, -0.09 * kScale, 0.045 * kScale], `weapon_socket_${side}`));
    const hipParent = boneByName.has('pelvis') ? 'pelvis' : skeletonBones[0]?.name;
    if (hipParent) addSock(worldSocketOffset(hipParent, [side === 'R' ? 0.2 * kScale : -0.2 * kScale, -0.02 * kScale, 0], `stow_hip_${side}`));
  }
  const torsoParent = boneByName.has('torso') ? 'torso' : skeletonBones[0]?.name;
  if (torsoParent) {
    addSock(worldSocketOffset(torsoParent, [0, 0.35 * kScale, -0.17 * kScale], 'stow_back'));
    addSock(worldSocketOffset(torsoParent, [0, 0.38 * kScale, -0.14 * kScale], 'cape_back'));
    addSock(worldSocketOffset(torsoParent, [0, 0.25 * kScale, -0.14 * kScale], 'quiver_back'));
  }

  const lodTris = lodMeshes.map((m) => m.triangles);
  const stripTris = (m) => {
    const { triangles: _t, ...rest } = m;
    return rest;
  };

  const buildLightweightHierarchy = (bones, sockList) => {
    const nodesByName = new Map();
    const roots = {};
    for (const b of bones || []) {
      nodesByName.set(b.name, { pos: [...b.pos], rot: [...b.rot] });
    }
    for (const b of bones || []) {
      const node = nodesByName.get(b.name);
      if (b.parent && nodesByName.has(b.parent)) {
        const pNode = nodesByName.get(b.parent);
        (pNode.children = pNode.children || {})[b.name] = node;
      } else {
        roots[b.name] = node;
      }
    }
    for (const s of sockList || []) {
      if (!s?.name || nodesByName.has(s.name)) continue;
      const sNode = { pos: [...s.pos], rot: [...s.rot] };
      if (s.parent && nodesByName.has(s.parent)) {
        const pNode = nodesByName.get(s.parent);
        (pNode.children = pNode.children || {})[s.name] = sNode;
      } else {
        roots[s.name] = sNode;
      }
    }
    return roots;
  };

  const unit = {
    id: o.id,
    race: o.race,
    displayName: o.displayName,
    type: 'skinned_3d',
    scale: o.scale,
    locomotionAnim: 'walk',
    combatAnim: 'attack_slash',
    equipment: {},
    hierarchy: buildLightweightHierarchy(skeletonBones, sockets),
    skeleton: {
      bones: skeletonBones,
      sockets
    },
    skinnedMesh: {
      ...stripTris(lodMeshes[0]),
      color: '#ffffff',
      metalness: o.metalness,
      roughness: o.roughness
    },
    skinnedLods: {
      1: stripTris(lodMeshes[1]),
      2: stripTris(lodMeshes[2])
    },
    importInfo: {
      source: o.sourceName || 'imported.glb',
      rigMode: 'skinned',
      boneCount: skeletonBones.length,
      originalTriangles: originalTris,
      lodTriangles: lodTris
    }
  };

  const warningsOut = [...warnings];
  const canonMissing = ['torso', 'head', 'arm_R', 'arm_L', 'leg_R', 'leg_L'].filter((b) => !boneByName.has(b));
  if (canonMissing.length) {
    warningsOut.push(`Preserved all ${skeletonBones.length} bones; custom bone names missing canonical: ${canonMissing.join(', ')}.`);
  }

  return {
    unit,
    report: {
      rigMode: 'skinned',
      originalTris,
      lodTris,
      boneCount: skeletonBones.length,
      warnings: warningsOut
    }
  };
}
