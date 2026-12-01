/**
 * Kings Lands — FBX & Unified Model Reader (wraps Three.js FBXLoader into the pure GLB scene schema).
 * (src/tools/import/fbxReader.js)
 *
 * Emits the exact same `{ nodes, skins, primitives, animations, warnings }` structure as `glbReader.js`
 * so `glbToSkinnedUnit.js`, `glbToUnit.js`, and `glbAnimations.js` process `.fbx` and `.glb` identically.
 */

import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { readGlb, mat4Identity } from './glbReader.js';
import { normalizeGlbBoneName } from './glbAnimations.js';

const GENERIC_CLIP_RE = /^(mixamo\.com|take[\s_]*\d+|clip[\s_]*\d+|armature\|?action|action|animation)$/i;
const linearToSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(Math.max(0, c), 1 / 2.4) - 0.055);
const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

export function isGlbBuffer(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength < 12) return false;
  return new DataView(arrayBuffer).getUint32(0, true) === 0x46546c67;
}

export function isFbxBuffer(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength < 20) return false;
  const bytes = new Uint8Array(arrayBuffer, 0, Math.min(arrayBuffer.byteLength, 4096));
  const head = new TextDecoder('latin1').decode(bytes);
  if (head.startsWith('Kaydara FBX Binary')) return true;
  return head.includes('FBXHeaderExtension') || head.includes('FBXVersion');
}

function fileStem(fileName) {
  return String(fileName || '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.[^.]+$/, '')
    .trim();
}

async function waitForImageReady(img, timeoutMs = 1500) {
  if (!img) return null;
  if (typeof img.width === 'number' && img.width > 0 && img.complete !== false) return img;
  if (typeof img.decode === 'function') {
    try {
      await Promise.race([
        img.decode(),
        new Promise((res) => setTimeout(res, timeoutMs))
      ]);
      if (img.width > 0) return img;
    } catch (_) {}
  }
  if (typeof img.addEventListener === 'function') {
    await new Promise((res) => {
      let done = false;
      const finish = () => { if (!done) { done = true; res(); } };
      img.addEventListener('load', finish, { once: true });
      img.addEventListener('error', finish, { once: true });
      setTimeout(finish, timeoutMs);
    });
  }
  return img.width > 0 ? img : null;
}

function readTexturePixels(img) {
  if (!img || !img.width || !img.height || typeof document === 'undefined') return null;
  try {
    const cv = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(img.width, img.height)
      : Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
    const g = cv.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(img, 0, 0);
    const id = g.getImageData(0, 0, img.width, img.height);
    return { width: id.width, height: id.height, data: id.data };
  } catch (_) {
    return null;
  }
}

function resolveNodeForTrackName(rawTrackTarget, nodes, nodeByExact, nodeBySanitized, nodeByNorm) {
  if (nodeByExact.has(rawTrackTarget)) return nodeByExact.get(rawTrackTarget);
  if (nodeBySanitized.has(rawTrackTarget)) return nodeBySanitized.get(rawTrackTarget);
  const sanitized = THREE.PropertyBinding.sanitizeNodeName(rawTrackTarget);
  if (nodeBySanitized.has(sanitized)) return nodeBySanitized.get(sanitized);
  const norm = normalizeGlbBoneName(rawTrackTarget);
  if (norm && nodeByNorm.has(norm)) return nodeByNorm.get(norm);
  return null;
}

/**
 * Parse a binary or ASCII `.fbx` ArrayBuffer into the pure `readGlb`-compatible scene schema.
 */
export async function readFbx(arrayBuffer, opts = {}) {
  const warnings = [];
  const loader = new FBXLoader();
  const fbxGroup = loader.parse(arrayBuffer, '');
  fbxGroup.updateMatrixWorld(true);

  // Measure world vertical span across meshes and bones to normalize centimeter FBX exports (e.g. Mixamo 170cm -> 1.7m)
  let minY = Infinity;
  let maxY = -Infinity;
  const vTmp = new THREE.Vector3();
  fbxGroup.traverse((obj) => {
    if (obj.isMesh && obj.geometry?.attributes?.position) {
      const pos = obj.geometry.attributes.position;
      const step = Math.max(1, Math.floor(pos.count / 200));
      for (let i = 0; i < pos.count; i += step) {
        vTmp.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
        if (vTmp.y < minY) minY = vTmp.y;
        if (vTmp.y > maxY) maxY = vTmp.y;
      }
    } else if (obj.isBone) {
      vTmp.setFromMatrixPosition(obj.matrixWorld);
      if (vTmp.y < minY) minY = vTmp.y;
      if (vTmp.y > maxY) maxY = vTmp.y;
    }
  });
  const spanY = Number.isFinite(minY) && Number.isFinite(maxY) ? maxY - minY : 0;
  const cmScale = spanY > 15 ? 0.01 : 1;

  // Build flat node list in traversal order
  const objList = [];
  const objToIdx = new Map();
  const addObj = (obj) => {
    if (objToIdx.has(obj)) return objToIdx.get(obj);
    const idx = objList.length;
    objToIdx.set(obj, idx);
    objList.push(obj);
    for (const ch of obj.children || []) addObj(ch);
    return idx;
  };
  addObj(fbxGroup);

  const nodes = objList.map((obj, index) => {
    obj.updateMatrix();
    const local = Float64Array.from(obj.matrix.elements);
    const world = Float64Array.from(obj.matrixWorld.elements);
    const translation = [obj.position.x, obj.position.y, obj.position.z];
    if (cmScale !== 1) {
      translation[0] *= cmScale;
      translation[1] *= cmScale;
      translation[2] *= cmScale;
      local[12] *= cmScale; local[13] *= cmScale; local[14] *= cmScale;
      world[12] *= cmScale; world[13] *= cmScale; world[14] *= cmScale;
    }
    return {
      index,
      name: obj.name || `node_${index}`,
      isBone: Boolean(obj.isBone),
      parent: obj.parent && objToIdx.has(obj.parent) ? objToIdx.get(obj.parent) : -1,
      children: (obj.children || []).map((c) => objToIdx.get(c)).filter((ci) => ci != null),
      local,
      translation,
      rotation: [obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w],
      scale: [obj.scale.x, obj.scale.y, obj.scale.z],
      world,
      mesh: undefined,
      skin: undefined
    };
  });

  // Collect skins from SkinnedMeshes
  const skins = [];
  const skeletonCache = new Map();
  for (let i = 0; i < objList.length; i++) {
    const obj = objList[i];
    if (!obj.isSkinnedMesh || !obj.skeleton || !obj.skeleton.bones?.length) continue;
    const skel = obj.skeleton;
    let skinIdx = skeletonCache.get(skel);
    if (skinIdx == null) {
      if (!skel.boneInverses || skel.boneInverses.length !== skel.bones.length) {
        skel.calculateInverses();
      }
      const joints = skel.bones.map((bone) => {
        if (objToIdx.has(bone)) return objToIdx.get(bone);
        const bi = nodes.length;
        objToIdx.set(bone, bi);
        objList.push(bone);
        const bw = Float64Array.from(bone.matrixWorld.elements);
        const bl = Float64Array.from(bone.matrix.elements);
        const tr = [bone.position.x, bone.position.y, bone.position.z];
        if (cmScale !== 1) {
          tr[0] *= cmScale; tr[1] *= cmScale; tr[2] *= cmScale;
          bl[12] *= cmScale; bl[13] *= cmScale; bl[14] *= cmScale;
          bw[12] *= cmScale; bw[13] *= cmScale; bw[14] *= cmScale;
        }
        nodes.push({
          index: bi,
          name: bone.name || `bone_${bi}`,
          isBone: true,
          parent: bone.parent && objToIdx.has(bone.parent) ? objToIdx.get(bone.parent) : -1,
          children: [],
          local: bl,
          translation: tr,
          rotation: [bone.quaternion.x, bone.quaternion.y, bone.quaternion.z, bone.quaternion.w],
          scale: [bone.scale.x, bone.scale.y, bone.scale.z],
          world: bw
        });
        return bi;
      });
      const inverseBind = skel.bones.map((_, bi) => {
        const m = skel.boneInverses[bi]?.elements ? Float64Array.from(skel.boneInverses[bi].elements) : mat4Identity();
        if (cmScale !== 1) {
          m[12] *= cmScale; m[13] *= cmScale; m[14] *= cmScale;
        }
        return m;
      });
      skinIdx = skins.length;
      skins.push({
        skeleton: joints[0] ?? -1,
        joints,
        inverseBind
      });
      skeletonCache.set(skel, skinIdx);
    }
    nodes[i].skin = skinIdx;
  }

  // Decode any embedded FBX material textures into pixel buffers
  const matTexCache = new Map();
  const getTexData = async (mat) => {
    if (!mat?.map) return null;
    if (matTexCache.has(mat.map)) return matTexCache.get(mat.map);
    const ready = await waitForImageReady(mat.map.image);
    const pixels = ready ? readTexturePixels(ready) : null;
    matTexCache.set(mat.map, pixels);
    return pixels;
  };

  // Extract triangle primitives & baked sRGB vertex colors
  const primitives = [];
  let meshCounter = 0;
  for (let i = 0; i < objList.length; i++) {
    const obj = objList[i];
    if (!obj.isMesh || !obj.geometry?.attributes?.position) continue;
    const geo = obj.geometry;
    const posAttr = geo.attributes.position;
    const nv = posAttr.count;
    if (nv <= 0) continue;

    nodes[i].mesh = meshCounter++;
    const positions = new Float32Array(nv * 3);
    for (let v = 0; v < nv; v++) {
      positions[v * 3] = posAttr.getX(v) * cmScale;
      positions[v * 3 + 1] = posAttr.getY(v) * cmScale;
      positions[v * 3 + 2] = posAttr.getZ(v) * cmScale;
    }

    const idx = geo.index
      ? Uint32Array.from(geo.index.array)
      : Uint32Array.from({ length: nv }, (_, k) => k);

    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const groups = Array.isArray(geo.groups) && geo.groups.length
      ? geo.groups
      : [{ start: 0, count: idx.length, materialIndex: 0 }];

    const colAttr = geo.attributes.color || null;
    const uvAttr = geo.attributes.uv || null;
    const colors = new Uint8Array(nv * 3);
    const vertexMatIdx = new Int16Array(nv).fill(0);

    for (const grp of groups) {
      const mIdx = Math.max(0, Math.min(mats.length - 1, grp.materialIndex || 0));
      const end = Math.min(idx.length, (grp.start || 0) + (grp.count || idx.length));
      for (let t = grp.start || 0; t < end; t++) {
        vertexMatIdx[idx[t]] = mIdx;
      }
    }

    const texByMat = new Array(mats.length);
    for (let m = 0; m < mats.length; m++) {
      texByMat[m] = await getTexData(mats[m]);
    }

    for (let v = 0; v < nv; v++) {
      const mIdx = vertexMatIdx[v] || 0;
      const mat = mats[mIdx] || mats[0];
      let r = mat?.color ? mat.color.r : 0.85;
      let g = mat?.color ? mat.color.g : 0.85;
      let b = mat?.color ? mat.color.b : 0.85;
      if (colAttr) {
        r *= colAttr.getX(v);
        g *= colAttr.getY(v);
        b *= colAttr.getZ(v);
      }
      const tex = texByMat[mIdx];
      if (tex && uvAttr) {
        const uu = uvAttr.getX(v) - Math.floor(uvAttr.getX(v));
        const vv = 1 - (uvAttr.getY(v) - Math.floor(uvAttr.getY(v)));
        const px = Math.min(tex.width - 1, Math.max(0, Math.floor(uu * tex.width)));
        const py = Math.min(tex.height - 1, Math.max(0, Math.floor(vv * tex.height)));
        const o = (py * tex.width + px) * 4;
        r *= srgbToLinear(tex.data[o] / 255);
        g *= srgbToLinear(tex.data[o + 1] / 255);
        b *= srgbToLinear(tex.data[o + 2] / 255);
      }
      colors[v * 3] = Math.round(255 * linearToSrgb(Math.min(1, r)));
      colors[v * 3 + 1] = Math.round(255 * linearToSrgb(Math.min(1, g)));
      colors[v * 3 + 2] = Math.round(255 * linearToSrgb(Math.min(1, b)));
    }

    const siAttr = geo.attributes.skinIndex || null;
    const swAttr = geo.attributes.skinWeight || null;
    let joints = null;
    let weights = null;
    if (siAttr && swAttr) {
      joints = new Uint16Array(nv * 4);
      weights = new Float32Array(nv * 4);
      for (let v = 0; v < nv; v++) {
        joints[v * 4] = siAttr.getX(v) | 0;
        joints[v * 4 + 1] = siAttr.getY(v) | 0;
        joints[v * 4 + 2] = siAttr.getZ(v) | 0;
        joints[v * 4 + 3] = siAttr.getW(v) | 0;
        weights[v * 4] = swAttr.getX(v);
        weights[v * 4 + 1] = swAttr.getY(v);
        weights[v * 4 + 2] = swAttr.getZ(v);
        weights[v * 4 + 3] = swAttr.getW(v);
      }
    }

    primitives.push({
      node: i,
      skin: nodes[i].skin ?? -1,
      name: obj.name || `mesh_${primitives.length + 1}`,
      positions,
      indices: idx,
      colors,
      joints,
      weights
    });
  }

  // Index nodes for animation track resolution
  const nodeByExact = new Map();
  const nodeBySanitized = new Map();
  const nodeByNorm = new Map();
  for (const n of nodes) {
    if (!nodeByExact.has(n.name)) nodeByExact.set(n.name, n);
    const san = THREE.PropertyBinding.sanitizeNodeName(n.name);
    if (!nodeBySanitized.has(san)) nodeBySanitized.set(san, n);
    const norm = normalizeGlbBoneName(n.name);
    if (norm && !nodeByNorm.has(norm)) nodeByNorm.set(norm, n);
  }

  const stem = fileStem(opts.fileName);
  const rawClips = Array.isArray(fbxGroup.animations) ? fbxGroup.animations : [];
  const animations = rawClips.map((clip, aIdx) => {
    const channels = [];
    let maxTime = 0;
    for (const track of clip.tracks || []) {
      const dot = track.name.lastIndexOf('.');
      if (dot <= 0) continue;
      const targetPart = track.name.slice(0, dot);
      const prop = track.name.slice(dot + 1);
      const path = prop === 'position' ? 'translation' : prop === 'quaternion' ? 'rotation' : prop === 'scale' ? 'scale' : null;
      if (!path) continue;
      const node = resolveNodeForTrackName(targetPart, nodes, nodeByExact, nodeBySanitized, nodeByNorm);
      if (!node) continue;

      const times = Float32Array.from(track.times || []);
      if (!times.length) continue;
      const values = Float32Array.from(track.values || []);
      if (path === 'translation' && cmScale !== 1) {
        for (let k = 0; k < values.length; k++) values[k] *= cmScale;
      }
      const tEnd = times[times.length - 1];
      if (Number.isFinite(tEnd) && tEnd > maxTime) maxTime = tEnd;
      channels.push({
        targetNode: node.index,
        targetName: node.name,
        path,
        interpolation: 'LINEAR',
        valueSize: path === 'rotation' ? 4 : 3,
        times,
        values
      });
    }

    const rawName = String(clip.name || '').trim();
    const useStem = Boolean(stem && rawClips.length === 1 && (!rawName || GENERIC_CLIP_RE.test(rawName)));
    const displayName = useStem ? stem : (rawName || stem || `clip_${aIdx + 1}`);
    return {
      name: displayName,
      duration: Math.max(0.05, Number(clip.duration) > 0 ? Number(clip.duration) : (maxTime > 1e-4 ? maxTime : 1.0)),
      channels
    };
  });

  if (!primitives.length && !(opts.allowEmptyMeshes && animations.length)) {
    throw new Error('The FBX has no triangle meshes.');
  }

  return { nodes, skins, primitives, animations, warnings };
}

/**
 * Auto-detect `.glb` vs `.fbx` by binary header / file extension and return unified scene data.
 */
export async function readModelBuffer(arrayBuffer, opts = {}) {
  if (isGlbBuffer(arrayBuffer)) {
    const scene = await readGlb(arrayBuffer, opts);
    // If single GLB animation has generic name like Mixamo/Blender Action, enrich with filename stem
    const stem = fileStem(opts.fileName);
    if (stem && scene.animations?.length === 1 && GENERIC_CLIP_RE.test(String(scene.animations[0].name || '').trim())) {
      scene.animations[0].name = stem;
    }
    return scene;
  }
  if (isFbxBuffer(arrayBuffer) || /\.fbx$/i.test(String(opts.fileName || ''))) {
    return readFbx(arrayBuffer, opts);
  }
  if (/\.glb$/i.test(String(opts.fileName || ''))) {
    return readGlb(arrayBuffer, opts);
  }
  throw new Error('Unsupported 3D file format. Choose a .glb or .fbx file.');
}
