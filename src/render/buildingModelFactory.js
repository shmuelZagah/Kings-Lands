import { dataRegistry } from '../data/dataRegistry.js';
import { createPrimitiveGeometry } from '../tools/studio/buildingGlbLibrary.js';
import { isPartEffectivelyActive } from '../data/buildingParts.js';
import { sampleClipPose } from './keyframeSampler.js';
import { resolveBuildingClip } from '../tools/studio/clipResolver.js';   // the one resolver (Studio uses it too)
/**
 * Kings Lands — 3D Building Actor Factory, Occluded Rings & Rally Flags
 * (src/render/buildingModelFactory.js)
 *
 * Refactored in Stage 4 & Optimized for High-Density Battles:
 * - Delegates building-specific procedural geometry to `src/render/buildingArchitectures.js`
 * - Merges static child meshes inside `bodyGroup` by shared material, reducing per-building WebGL
 *   draw calls from ~35-45 down to ~4-6 (and cutting shadow-pass draw calls by >85%).
 * - Merges `createOccludedDashedRingMesh` segments into a single BufferGeometry (1 draw call instead of 28).
 */

import * as THREE from 'three';
import { sampleTerrainMeshHeightMeters } from '../sim/gameState.js';
import { applyObjectQuat, composeQuat, eulerXYZToQuat } from '../tools/studio/rotationMath.js';
import { assetMemoryManager } from '../data/assetMemoryManager.js';
import {
  BUILDINGS_WITH_DOORS,
  addCourtyardGateFence,
  addBuildingDoorway,
  populateArchitectureByType
} from './buildingArchitectures.js';
import { hasBuiltinBuildingArchitecture } from '../data/builtinBuildingArchitectures.js';
import { isHqBuildingDef } from '../data/raceRuntimeRules.js';

const _tmpV = new THREE.Vector3();
const _tmpN = new THREE.Vector3();
const _tmpNormMat = new THREE.Matrix3();

/**
 * Merges all static child meshes inside `group` that share the same material into a single Mesh per material.
 * Preserves material references so `setBuildingSelectHighlight` and ghost opacity updates continue to work seamlessly.
 */
export function mergeStaticGroupMeshesByMaterial(group, { castShadow = true, receiveShadow = true } = {}) {
  group.updateMatrixWorld(true);

  const buckets = new Map();
  const meshesToRemove = [];

  group.traverse((child) => {
    if (!child.isMesh || !child.geometry || !child.material) return;
    const posAttr = child.geometry.attributes.position;
    if (!posAttr) return;
    let list = buckets.get(child.material);
    if (!list) {
      list = [];
      buckets.set(child.material, list);
    }
    list.push(child);
    meshesToRemove.push(child);
  });

  if (meshesToRemove.length <= 1) return;

  const mergedMeshes = [];
  for (const [mat, meshList] of buckets.entries()) {
    let totalVerts = 0;
    let totalIndices = 0;
    let anyCastShadow = false;
    let anyReceiveShadow = false;

    for (let i = 0; i < meshList.length; i++) {
      const m = meshList[i];
      const g = m.geometry;
      const p = g.attributes.position;
      totalVerts += p.count;
      totalIndices += g.index ? g.index.count : p.count;
      if (m.castShadow) anyCastShadow = true;
      if (m.receiveShadow) anyReceiveShadow = true;
    }

    if (totalVerts === 0) continue;

    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);

    let vOffset = 0;
    let iOffset = 0;

    for (let i = 0; i < meshList.length; i++) {
      const m = meshList[i];
      const g = m.geometry;
      const posAttr = g.attributes.position;
      const normAttr = g.attributes.normal;
      const idxAttr = g.index;
      const vCount = posAttr.count;

      const matWorld = m.matrixWorld;
      _tmpNormMat.getNormalMatrix(matWorld);

      for (let v = 0; v < vCount; v++) {
        const dst = (vOffset + v) * 3;
        _tmpV.fromBufferAttribute(posAttr, v).applyMatrix4(matWorld);
        positions[dst] = _tmpV.x;
        positions[dst + 1] = _tmpV.y;
        positions[dst + 2] = _tmpV.z;

        if (normAttr) {
          _tmpN.fromBufferAttribute(normAttr, v).applyMatrix3(_tmpNormMat).normalize();
          normals[dst] = _tmpN.x;
          normals[dst + 1] = _tmpN.y;
          normals[dst + 2] = _tmpN.z;
        } else {
          normals[dst] = 0;
          normals[dst + 1] = 1;
          normals[dst + 2] = 0;
        }
      }

      if (idxAttr) {
        const idxCount = idxAttr.count;
        for (let k = 0; k < idxCount; k++) {
          indices[iOffset + k] = idxAttr.getX(k) + vOffset;
        }
        iOffset += idxCount;
      } else {
        for (let k = 0; k < vCount; k++) {
          indices[iOffset + k] = vOffset + k;
        }
        iOffset += vCount;
      }

      vOffset += vCount;
    }

    const mergedGeom = new THREE.BufferGeometry();
    mergedGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    mergedGeom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    mergedGeom.setIndex(new THREE.BufferAttribute(indices, 1));
    mergedGeom.computeBoundingSphere();

    const mergedMesh = new THREE.Mesh(mergedGeom, mat);
    mergedMesh.castShadow = castShadow && anyCastShadow;
    mergedMesh.receiveShadow = receiveShadow && anyReceiveShadow;
    mergedMesh.matrixAutoUpdate = false;
    mergedMesh.updateMatrix();
    mergedMeshes.push(mergedMesh);
  }

  if (typeof group.clear === 'function') group.clear(); else if (Array.isArray(group.children)) group.children.length = 0;
  for (let i = 0; i < mergedMeshes.length; i++) {
    group.add(mergedMeshes[i]);
  }
}

export class BuildingModelFactory {
  constructor() {
    this._sharedMaterials = assetMemoryManager.materials;
    this._skinGeoCache = assetMemoryManager.geometries;
    this.buildingsSource = null;
    this.buildingVisualsSource = null;
    this.skinsSource = null;
  }

  setDataSources({ buildingsSource = null, buildingVisualsSource = null, skinsSource = null } = {}) {
    if (buildingsSource) this.buildingsSource = buildingsSource;
    if (buildingVisualsSource) this.buildingVisualsSource = buildingVisualsSource;
    if (skinsSource) this.skinsSource = skinsSource;
  }

  clearCaches() {
    assetMemoryManager.invalidateGeometryPrefix('bldskin:');
  }

  _getBuildingsData() {
    if (!this.buildingsSource) {
      this.buildingsSource = dataRegistry.getBuildings();
    }
    return this.buildingsSource;
  }

  _getBuildingVisualsData() {
    if (!this.buildingVisualsSource) {
      this.buildingVisualsSource = dataRegistry.getBuildingVisuals();
    }
    return this.buildingVisualsSource;
  }

  /**
   * Building skins: `buildingSkins[buildingId] = { active: 'default' | skinId, items: { skinId: { name, fitRadius, mesh:{vertices,faces,colors} } } }`
   */
  getActiveSkin(type, skinIdOverride = null) {
    const entry = this.skinsSource
      ? this.skinsSource.buildingSkins?.[type]
      : dataRegistry.getBuildingSkin(type);
    if (!entry) return null;
    let targetSkinId = skinIdOverride || entry.active;
    if (!targetSkinId || targetSkinId === 'default') {
      if (!skinIdOverride && !hasBuiltinBuildingArchitecture(type)) {
        const firstReal = Object.entries(entry.items || {}).find(
          ([, v]) => v && !v.pictureOnly && !v.isPlaceholderCube && v.mesh?.faces?.length
        );
        if (firstReal) return { id: firstReal[0], ...firstReal[1] };
      }
      return null;
    }
    const item = entry.items?.[targetSkinId];
    return item?.mesh?.faces?.length ? { id: targetSkinId, ...item } : null;
  }

  _skinGeometry(type, skin) {
    this._skinGeoCache = this._skinGeoCache || assetMemoryManager.geometries;
    const key = `bldskin:${type}:${skin.id}:${skin.mesh.faces.length}:${skin.mesh.vertices.length}`;
    let geo = this._skinGeoCache.get(key);
    if (geo) return geo;
    const { vertices, faces, colors } = skin.mesh;
    const cosCrease = Math.cos((55 * Math.PI) / 180);
    // per-face normals, then per-corner normals averaged over the faces of the vertex that are within the crease angle
    const fn = faces.map(([a, b, c]) => {
      const A = vertices[a], B = vertices[b], C = vertices[c];
      const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
      const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const l = Math.hypot(n[0], n[1], n[2]) || 1;
      return [n[0] / l, n[1] / l, n[2] / l, l];
    });
    const vf = vertices.map(() => []);
    faces.forEach((f, i) => f.forEach((v) => vf[v].push(i)));
    const pos = new Float32Array(faces.length * 9), nor = new Float32Array(faces.length * 9), col = new Float32Array(faces.length * 9);
    const tmp = new THREE.Color();
    faces.forEach((f, i) => {
      for (let k = 0; k < 3; k++) {
        const v = f[k];
        let nx = 0, ny = 0, nz = 0;
        for (const j of vf[v]) {
          const d = fn[i][0] * fn[j][0] + fn[i][1] * fn[j][1] + fn[i][2] * fn[j][2];
          if (d >= cosCrease) { nx += fn[j][0] * fn[j][3]; ny += fn[j][1] * fn[j][3]; nz += fn[j][2] * fn[j][3]; }
        }
        const l = Math.hypot(nx, ny, nz) || 1;
        const o = i * 9 + k * 3;
        pos[o] = vertices[v][0]; pos[o + 1] = vertices[v][1]; pos[o + 2] = vertices[v][2];
        nor[o] = nx / l; nor[o + 1] = ny / l; nor[o + 2] = nz / l;
        const c = colors?.[v] || [200, 200, 200];
        tmp.setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);
        col[o] = tmp.r; col[o + 1] = tmp.g; col[o + 2] = tmp.b;
      }
    });
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.computeBoundingSphere();
    this._skinGeoCache.set(key, geo);
    return geo;
  }

  _createActorMaterials(team = 1, isGhost = false, isAlly = false) {
    if (isGhost) {
      const ghostMat = new THREE.MeshStandardMaterial({
        color: 0x22c55e,
        roughness: 0.35,
        metalness: 0.15,
        transparent: true,
        opacity: 0.86
      });
      return {
        isGhost: true,
        ghostMat,
        stone: ghostMat,
        darkStone: ghostMat,
        whiteStone: ghostMat,
        pureWhite: ghostMat,
        wood: ghostMat,
        darkWood: ghostMat,
        teamRoof: ghostMat,
        gold: ghostMat,
        iron: ghostMat,
        thatch: ghostMat,
        ember: ghostMat,
        water: ghostMat,
        orbGlow: ghostMat,
        doorRecess: ghostMat,
        cloth: ghostMat,
        standardMats: []
      };
    }

    const teamColor = team === 1 ? 0x2563eb : isAlly ? 0x059669 : team === 3 ? 0xd97706 : team === 4 ? 0x7e22ce : 0xdc2626;
    const teamAccent = team === 1 ? 0x38bdf8 : isAlly ? 0x34d399 : team === 3 ? 0xfbbf24 : team === 4 ? 0xe879f9 : 0xf87171;

    const stone = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.82 });
    const darkStone = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.88 });
    const whiteStone = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.72 });
    const pureWhite = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.68 });
    const wood = new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.85 });
    const darkWood = new THREE.MeshStandardMaterial({ color: 0x5c2808, roughness: 0.9 });
    const teamRoof = new THREE.MeshStandardMaterial({
      color: teamColor,
      roughness: 0.52,
      metalness: 0.12
    });
    const gold = new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      roughness: 0.32,
      metalness: 0.65
    });
    const iron = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.45,
      metalness: 0.7
    });
    const thatch = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.92 });

    return {
      isGhost: false,
      stone,
      darkStone,
      whiteStone,
      pureWhite,
      wood,
      darkWood,
      teamRoof,
      gold,
      iron,
      thatch,
      ember: new THREE.MeshBasicMaterial({ color: 0xf97316 }),
      water: new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        roughness: 0.15,
        metalness: 0.3,
        emissive: 0x0284c7,
        emissiveIntensity: 0.35
      }),
      orbGlow: new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        roughness: 0.1,
        metalness: 0.5,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.75
      }),
      doorRecess: new THREE.MeshBasicMaterial({ color: 0x090d16 }),
      cloth: new THREE.MeshStandardMaterial({
        color: teamAccent,
        roughness: 0.6,
        side: THREE.DoubleSide
      }),
      standardMats: [
        stone,
        darkStone,
        whiteStone,
        pureWhite,
        wood,
        darkWood,
        teamRoof,
        gold,
        iron,
        thatch
      ]
    };
  }

  createOccludedDashedRingMesh(
    radius,
    material,
    dashCount = 24,
    worldCenterX = null,
    worldCenterZ = null,
    centerGroundY = null
  ) {
    const ringGroup = new THREE.Group();
    const innerR = Math.max(0.8, radius * 0.97);
    const outerR = innerR + 0.13;
    const stepAngle = (Math.PI * 2) / dashCount;
    const arcSpan = stepAngle * 0.64;

    const hasWorldCoords =
      typeof worldCenterX === 'number' &&
      typeof worldCenterZ === 'number' &&
      typeof centerGroundY === 'number';

    for (let i = 0; i < dashCount; i++) {
      const startAngle = i * stepAngle;
      const midAngle = startAngle + arcSpan * 0.5;
      const segGeom = new THREE.RingGeometry(innerR, outerR, 6, 1, startAngle, arcSpan);
      segGeom.rotateX(-Math.PI * 0.5);
      const segMesh = new THREE.Mesh(segGeom, material);

      if (hasWorldCoords) {
        const sx = worldCenterX + Math.cos(midAngle) * innerR;
        const sz = worldCenterZ - Math.sin(midAngle) * innerR;
        const segGroundY = sampleTerrainMeshHeightMeters(sx, sz, true);
        segMesh.position.y = segGroundY - centerGroundY + 0.22;
      }

      ringGroup.add(segMesh);
    }

    // Merge all 24-28 ring segments into a single draw call
    mergeStaticGroupMeshesByMaterial(ringGroup, { castShadow: false, receiveShadow: false });
    return ringGroup;
  }

  updateBuildingLiveState(actor, bldState, bDefOverride = null, dtSeconds = 0.016) {
    if (!actor || !bldState) return;
    if (typeof bDefOverride === "number") {
      dtSeconds = bDefOverride;
      bDefOverride = null;
    }
    const bDef = (bDefOverride && typeof bDefOverride === "object" ? bDefOverride : null) || this._getBuildingsData()?.buildings?.[actor.type] || null;

    // 1. Recruitment / Door Open Animation (recruit_spawn)
    const shouldOpenDoor = Boolean(
      bldState.isDoorOpen ||
      (Array.isArray(bldState.activeDoorSpawns) && bldState.activeDoorSpawns.length > 0) ||
      (bldState.doorOpenTicks | 0) > 0
    );
    this.updateDoorAnimation(actor, shouldOpenDoor, dtSeconds);

    // 2. Cumulative Level Upgrades & Level-Up Celebration Animation
    const curLevel = Math.max(1, (bldState.level | 0) || 1);
    // Sample synchronized building keyframe animation from buildingVisuals.json / Studio edits
    const kfBag = this._getBuildingVisualsData()?.animations?.keyframes || {};
    // Clip lookup per building level: `<type>_human_<clip>_lv<N>` / `<type>_<clip>_lv<N>` / `building_<clip>_lv<N>` first (N >= 2),
    // then the base clip. `levelOnly` = only the level's own version (no fallback), used for the "enter level N" animation.
    const resolveBldClip = (clipBase, levelOnly = false, level = curLevel) => {
      const key = resolveBuildingClip(kfBag, actor.type, clipBase, level, { levelOnly });
      return key ? kfBag[key] : null;
    };

    // Upgrade in progress: the level entry clip (`build_construct_lv<N+1>`) plays over the whole upgrade time (start -> finish).
    const upgrading = bldState.activeOptionId === '__instant_upgrade__' && bldState.isCompleted !== false;
    const entryLv = curLevel + 1;
    const entryClip = upgrading ? resolveBldClip('build_construct', true, entryLv) : null;
    if (entryClip) actor.entryPlayedLevel = entryLv;
    if (curLevel > (actor.lastRenderedLevel || 1) && actor.entryPlayedLevel !== curLevel) {
      actor.levelUpAnimTimer = 1.1;
    }
    actor.lastRenderedLevel = curLevel;
    const partsLv = entryClip ? entryLv : curLevel;   // the new level's parts exist while their entry animation plays
    if (actor.partsEnabled && actor.partsRoot && partsLv !== actor.partsLevel) {   // parts appear / disappear with the building level
      actor.partsRoot.clear();
      actor.partsLevel = partsLv;
      actor.partHolders = this._addModelParts(actor.partsRoot, actor.type, partsLv, actor.partMats, false);
    }


    // 3. Construction, Level-Up Pulse & Damage Stage Visuals
    const isComp = bldState.isCompleted !== undefined ? Boolean(bldState.isCompleted) : !bldState.isConstructing;
    const baseProgress = isComp
      ? 1.0
      : Math.max(0.12, (bldState.buildProgressPermille || 0) / 1000);
    // The old level-up scale pulse is gone: what the Studio shows (the clip) is exactly what the game shows.
    // While under construction the body is squashed by the progress only when there is NO build_construct clip (the clip then rises it itself, like the Studio).
    const hasBuildClip = !isComp && Boolean(resolveBldClip('build_construct'));
    const scaleXZ = 1.0;
    const scaleY = hasBuildClip ? 1.0 : baseProgress;
    if ((actor.levelUpAnimTimer || 0) > 0) actor.levelUpAnimTimer = Math.max(0, actor.levelUpAnimTimer - dtSeconds);

    const hpRatio = (bldState.maxHp | 0) > 0 ? (bldState.hp || 0) / bldState.maxHp : 1.0;
    let activeClipBase = 'idle';
    let levelEntryClip = 0;
    let normT = 0;
    actor._animClock = ((actor._animClock || 0) + dtSeconds) % 60;

    if (!isComp) {
      activeClipBase = 'build_construct';
      // The clip plays over the true progress 0..1 (starts exactly at its first key, like the Studio); the 0.12 floor is only for the no-clip squash fallback.
      normT = hasBuildClip ? Math.max(0, Math.min(1, (bldState.buildProgressPermille || 0) / 1000)) : Math.max(0, Math.min(1, baseProgress));
    } else if (bldState.isVictoryCheer || bldState.playVictoryCheer) {
      activeClipBase = 'victory_cheer';
      const c = resolveBldClip('victory_cheer');
      const dur = Math.max(0.2, Number(c?.duration) || 1.4);
      normT = (actor._animClock % dur) / dur;
    } else if (entryClip) {
      activeClipBase = 'build_construct';
      normT = Math.max(0, Math.min(1, (bldState.progressPermille | 0) / 1000));
      levelEntryClip = entryLv;
    } else if ((actor.levelUpAnimTimer || 0) > 0 && resolveBldClip('build_construct', true)) {
      // Entering level N plays that level's own `build_construct` version (there is no separate level_up clip any more).
      activeClipBase = 'build_construct';
      normT = Math.max(0, Math.min(1, 1.0 - (actor.levelUpAnimTimer / 1.1)));
      levelEntryClip = curLevel;
    } else if (hpRatio < 0.35) {
      activeClipBase = 'damage_stage_2';
      normT = 1.0;
    } else if (hpRatio < 0.7) {
      activeClipBase = 'damage_stage_1';
      normT = 1.0;
    } else {
      activeClipBase = 'idle';
      const c = resolveBldClip('idle');
      const dur = Math.max(0.2, Number(c?.duration) || 2.0);
      normT = (actor._animClock % dur) / dur;
    }

    const activeBldClip = resolveBldClip(activeClipBase, Boolean(levelEntryClip), levelEntryClip || curLevel);
    actor._activeClipKey = `building_${activeClipBase}`;
    const sampledPose = activeBldClip ? sampleClipPose(activeBldClip, normT) : null;

    if (actor.bodyGroup) {
      if (typeof bldState.stretchLengthMeters === 'number' && bldState.stretchLengthMeters > 0) {
        actor.stretchLengthMeters = bldState.stretchLengthMeters;
      }
      const zStretch = actor.stretchLengthMeters
        ? actor.stretchLengthMeters / Math.max(1, actor.baseFootprintLength || Number(bDef?.footprintLength) || 10)
        : 1;
      // Rig-mode edits from the Studio (pelvis + torso `studioRig` relative to default [0, 0.12, 0]): rest transform of the whole body.
      const rigP = bDef?.studioRig?.pelvis;
      const rigT = bDef?.studioRig?.torso;
      const rigPS = rigP?.scale || [1, 1, 1];
      const rigTS = rigT?.scale || [1, 1, 1];
      actor.bodyGroup.scale.set(
        scaleXZ * (rigPS[0] ?? 1) * (rigTS[0] ?? 1),
        scaleY * (rigPS[1] ?? 1) * (rigTS[1] ?? 1),
        scaleXZ * (rigPS[2] ?? 1) * (rigTS[2] ?? 1) * zStretch
      );
      if (actor.partsRoot) {   // parts keep their proportions while the body rises (the body is squashed in Y by the build progress)
        actor.partsRoot.scale.set(1, 1 / Math.max(0.05, scaleY), 1);
        actor.partsRoot.visible = isComp || hasBuildClip || baseProgress >= 0.7;   // they appear when the building is nearly done
      }
      const rigPPos = rigP?.pos ? [rigP.pos[0] || 0, (rigP.pos[1] ?? 0.12) - 0.12, rigP.pos[2] || 0] : [0, 0, 0];
      const rigTPos = rigT?.pos ? [rigT.pos[0] || 0, (rigT.pos[1] ?? 0.12) - 0.12, rigT.pos[2] || 0] : [0, 0, 0];
      const pPos = sampledPose?.pelvis?.pos || [0, 0, 0];
      const tPos = sampledPose?.torso?.pos || [0, 0, 0];
      actor.bodyGroup.position.set(
        (rigPPos[0] || 0) + (rigTPos[0] || 0) + (pPos[0] || 0) + (tPos[0] || 0),
        (rigPPos[1] || 0) + (rigTPos[1] || 0) + (pPos[1] || 0) + (tPos[1] || 0),
        (rigPPos[2] || 0) + (rigTPos[2] || 0) + (pPos[2] || 0) + (tPos[2] || 0)
      );   // no clamp: matches Studio exact offset relative to ground

      const qRigP = rigP?.rot ? eulerXYZToQuat(rigP.rot) : [0, 0, 0, 1];
      const qRigT = rigT?.rot ? eulerXYZToQuat(rigT.rot) : [0, 0, 0, 1];
      const qPelvis = sampledPose?.pelvis?.hasQuat
        ? [sampledPose.pelvis.qx, sampledPose.pelvis.qy, sampledPose.pelvis.qz, sampledPose.pelvis.qw]
        : sampledPose?.pelvis?.rot ? eulerXYZToQuat(sampledPose.pelvis.rot) : [0, 0, 0, 1];
      const qTorso = sampledPose?.torso?.hasQuat
        ? [sampledPose.torso.qx, sampledPose.torso.qy, sampledPose.torso.qz, sampledPose.torso.qw]
        : sampledPose?.torso?.rot ? eulerXYZToQuat(sampledPose.torso.rot) : [0, 0, 0, 1];
      const qBody = composeQuat(composeQuat(qRigP, qPelvis), composeQuat(qRigT, qTorso));
      applyObjectQuat(actor.bodyGroup, qBody);
      if (!sampledPose && bldState.isCompleted) {
        if (hpRatio < 0.35) {
          actor.bodyGroup.rotation.z = 0.045;
          actor.bodyGroup.rotation.x = 0.03;
        } else if (hpRatio < 0.7) {
          actor.bodyGroup.rotation.z = 0.02;
          actor.bodyGroup.rotation.x = 0.01;
        }
      }
    }

    // Model parts / groups: the clip's tracks are keyed by part id and are deltas from the part's rest transform (exactly the Studio's rule)
    if (actor.partHolders) {
      for (const [id, holder] of actor.partHolders) {
        const rest = holder.userData.rest;
        const tr = sampledPose?.[id];
        holder.position.set(rest.pos[0] + (tr?.pos?.[0] || 0), rest.pos[1] + (tr?.pos?.[1] || 0), rest.pos[2] + (tr?.pos?.[2] || 0));
        const qRest = eulerXYZToQuat(rest.rot);
        const qDelta = tr?.hasQuat
          ? [tr.qx, tr.qy, tr.qz, tr.qw]
          : eulerXYZToQuat(tr?.rot || [0, 0, 0]);
        const qOut = composeQuat(qRest, qDelta);
        applyObjectQuat(holder, qOut);
      }
    }

    // Also sync recruit_spawn door leaf rotations if customized in Studio
    if (shouldOpenDoor) {
      const doorClip = resolveBldClip('recruit_spawn');
      if (doorClip && (doorClip.tracks?.arm_L || doorClip.tracks?.arm_R)) {
        const doorPose = sampleClipPose(doorClip, 0.5);
        if (actor.doorLeafL && doorPose?.arm_L?.rot) {
          actor.doorLeafL.rotation.y = doorPose.arm_L.rot[1] * actor.doorOpenAmount;
        }
        if (actor.doorLeafR && doorPose?.arm_R?.rot) {
          actor.doorLeafR.rotation.y = doorPose.arm_R.rot[1] * actor.doorOpenAmount;
        }
      }
    }
  }

  updateDoorAnimation(actor, isOpen = false, dtSeconds = 0.016) {
    if (!actor) return;
    const targetOpen = isOpen ? 1.0 : 0.0;
    const currentOpen = Number(actor.doorOpenAmount || 0);
    const step = Math.min(1, Math.max(0.05, dtSeconds * 8.0));
    actor.doorOpenAmount = Math.abs(targetOpen - currentOpen) < 0.01
      ? targetOpen
      : currentOpen + (targetOpen - currentOpen) * step;
    const targetRot = 0.18 + actor.doorOpenAmount * (1.35 - 0.18);
    if (actor.doorLeafL) {
      actor.doorLeafL.rotation.y = -targetRot;
      actor.doorLeafL.updateMatrixWorld?.(true);
    }
    if (actor.doorLeafR) {
      actor.doorLeafR.rotation.y = targetRot;
      actor.doorLeafR.updateMatrixWorld?.(true);
    }
  }

  setBuildingSelectHighlight(actor, intensity = 0) {
    const mats = actor?.standardMats;
    if (!Array.isArray(mats)) return;
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (intensity > 0.001) {
        m.emissive.setHex(0xfef08a);
        m.emissiveIntensity = intensity * 0.38;
      } else {
        m.emissive.setHex(0x000000);
        m.emissiveIntensity = 0;
      }
    }
  }

  /** Building parts of kind 'model' (src/data/buildingParts.js) drawn on the body. Stage 2: primitive models; glb / prefab parts are not drawn yet. */
  _addModelParts(bodyGroup, type, level, mats, isGhost) {
    const parts = this.buildingsSource?.buildings?.[type]?.parts;
    const holders = new Map();   // part id -> holder group (rest transform in userData.rest); the clip poses these like the Studio does
    if (!Array.isArray(parts)) return holders;
    const holderOf = (p) => {
      if (holders.has(p.id)) return holders.get(p.id);
      const h = new THREE.Group();
      h.name = `part_${p.id}`;
      h.position.set(...(p.pos || [0, 0, 0]));
      h.rotation.set(...(p.rot || [0, 0, 0]));
      h.scale.set(...(p.scale || [1, 1, 1]));
      h.userData.rest = { pos: [...(p.pos || [0, 0, 0])], rot: [...(p.rot || [0, 0, 0])] };
      const par = p.parent ? parts.find((q) => q.id === p.parent) : null;
      (par ? holderOf(par) : bodyGroup).add(h);
      holders.set(p.id, h);
      return h;
    };
    for (const p of parts) {
      if (p.kind !== 'model' || !isPartEffectivelyActive(parts, p, level)) continue;
      const holder = holderOf(p);
      if (p.model?.type === 'glb') {
        // textured template is parsed asynchronously (same loader as the map editor's objects).
        // The placement ghost shows the same parts as the real building, drawn with the shared translucent ghost material
        // (so the green / red validity tint keeps working).
        import('../tools/studio/buildingGlbRender.js')   // render-time detail reduction (the stored glb is never degraded)
          .then((m) => m.loadBuildingGlbTemplate(p.model))
          .then((tpl) => {
            if (!tpl) return;
            const copy = tpl.clone(true);
            if (isGhost) {
              copy.traverse((o) => {
                if (!o.isMesh) return;
                o.material = mats.ghostMat;
                o.castShadow = false;
                o.receiveShadow = false;
              });
            }
            holder.add(copy);
          })
          .catch(() => {});
        continue;
      }
      if (p.model?.type === 'primitive' && p.model.ref === 'watchtower') {   // the old guard tower, now an ordinary part
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.35, 8.2, 8), mats.stone);
        shaft.position.y = 4.1;
        const roof = new THREE.Mesh(new THREE.ConeGeometry(1.65, 2.5, 8), mats.teamRoof);
        roof.position.y = 9.4;
        shaft.castShadow = roof.castShadow = !isGhost;
        holder.add(shaft, roof);
        continue;
      }
      const prim = p.model?.type === 'primitive' ? p.model.primitive : null;
      if (!prim) continue;
      const { geometry, yOffset } = createPrimitiveGeometry(prim);   // same shapes (box, sphere, cylinder, cone, prism, pyramid) as the Studio
      const mat = isGhost ? mats.ghostMat : new THREE.MeshStandardMaterial({ color: prim.color || '#94a3b8', roughness: 0.78, metalness: 0.08 });
      if (!isGhost && Array.isArray(mats.standardMats)) mats.standardMats.push(mat);
      const m = new THREE.Mesh(geometry, mat);
      m.position.y = yOffset;
      m.castShadow = !isGhost;
      holder.add(m);
    }
    return holders;
  }

  createBuildingActor(bld, options = {}) {
    const isGhost = Boolean(options.isGhost);
    const type = bld.type || 'barracks';
    const r = bld.footprintRadiusMeters || 5;
    const mats = this._createActorMaterials(bld.team || 1, isGhost, Boolean(options?.isAlly));

    const group = new THREE.Group();
    group.name = `Building_${type}`;

    const doorSign = 1;
    const bodyGroup = new THREE.Group();
    const skin = this.getActiveSkin(type, options.skinId || options.skin || null);       // imported GLB skin replaces the procedural architecture
    let skinMesh = null;
    let doorLeaves = null;
    if (skin) {
      const skinMat = isGhost
        ? mats.ghostMat
        : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.04 });
      if (!isGhost && Array.isArray(mats.standardMats)) mats.standardMats.push(skinMat); // select highlight keeps working
      skinMesh = new THREE.Mesh(this._skinGeometry(type, skin), skinMat);
      const k = r / (skin.fitRadius || r);
      skinMesh.scale.set(k, k, k);
      bodyGroup.add(skinMesh);
    } else {
      const bDef = bld.buildingDefOverride || this._getBuildingsData()?.buildings?.[type] || null;
      populateArchitectureByType(type, r, mats, bodyGroup, doorSign, {
        length: bDef?.footprintLength,
        width: bDef?.footprintWidth
      });
      if (BUILDINGS_WITH_DOORS.has(type)) {
        doorLeaves = addBuildingDoorway(bodyGroup, r, mats, doorSign, type);
      }
      addCourtyardGateFence(bodyGroup, type, r, mats, doorSign);
    }

    if (!isGhost) {
      bodyGroup.traverse((child) => {
        if (child.isMesh) {
          // Only cast shadows from primary structural materials (stone, wood, roof, thatch, white cube)
          const m = child.material;
          child.castShadow =
            m === mats.stone ||
            m === mats.darkStone ||
            m === mats.whiteStone ||
            m === mats.pureWhite ||
            m === mats.wood ||
            m === mats.teamRoof ||
            m === mats.thatch;
          child.receiveShadow = true;
        }
      });
    }

    if (skinMesh) { skinMesh.castShadow = !isGhost; skinMesh.receiveShadow = !isGhost; }

    // Merge all static architecture parts sharing the same material (~38 meshes -> ~5 meshes per building)
    mergeStaticGroupMeshesByMaterial(bodyGroup, {
      castShadow: !isGhost,
      receiveShadow: !isGhost
    });

    if (doorLeaves?.doorLeafL) bodyGroup.add(doorLeaves.doorLeafL);
    if (doorLeaves?.doorLeafR) bodyGroup.add(doorLeaves.doorLeafR);
    group.add(bodyGroup);
    if (isGhost) {
      // The ghost shows the building exactly as it stands in the game: the Studio rig edits (pelvis + torso) move/scale/rotate the whole body.
      const rigDef = bld.buildingDefOverride || this._getBuildingsData()?.buildings?.[type] || null;
      const rP = rigDef?.studioRig?.pelvis, rT = rigDef?.studioRig?.torso;
      const sP = rP?.scale || [1, 1, 1], sT = rT?.scale || [1, 1, 1];
      bodyGroup.scale.set((sP[0] ?? 1) * (sT[0] ?? 1), (sP[1] ?? 1) * (sT[1] ?? 1), (sP[2] ?? 1) * (sT[2] ?? 1));
      const off = (o) => (o?.pos ? [o.pos[0] || 0, (o.pos[1] ?? 0.12) - 0.12, o.pos[2] || 0] : [0, 0, 0]);
      const oP = off(rP), oT = off(rT);
      bodyGroup.position.set(oP[0] + oT[0], oP[1] + oT[1], oP[2] + oT[2]);
      applyObjectQuat(bodyGroup, composeQuat(rP?.rot ? eulerXYZToQuat(rP.rot) : [0, 0, 0, 1], rT?.rot ? eulerXYZToQuat(rT.rot) : [0, 0, 0, 1]));
    }
    const partsRoot = new THREE.Group();
    partsRoot.name = 'parts_root';
    bodyGroup.add(partsRoot);
    const partsLevel = Math.max(1, bld.level | 0 || 1);
    const partHolders = options.skipParts ? null : this._addModelParts(partsRoot, type, partsLevel, mats, isGhost);

    const flashRingMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.0,
      depthTest: true,
      depthWrite: false
    });
    const flashRingGroup = this.createOccludedDashedRingMesh(
      r * 1.06,
      flashRingMat,
      28,
      bld.x,
      bld.z,
      bld.y
    );
    if (typeof bld.x !== 'number') {
      flashRingGroup.position.y = 0.32;
    }
    flashRingGroup.visible = false;
    group.add(flashRingGroup);

    const bDef = this._getBuildingsData()?.buildings?.[type] || null;
    const baseFootprintLength = Number(bld.footprintLength ?? bDef?.footprintLength) || r * 2;
    const stretchLengthMeters =
      typeof bld.stretchLengthMeters === 'number' && bld.stretchLengthMeters > 0
        ? bld.stretchLengthMeters
        : null;
    if (stretchLengthMeters) {
      bodyGroup.scale.z = stretchLengthMeters / Math.max(1, baseFootprintLength);
    }
    const initLevel = Math.max(1, (bld.level | 0) || 1);
    const scaffoldGroup = new THREE.Group();
    let progressBarFill = null;
    const h = isHqBuildingDef(bDef, type) ? 8.5 : 5.2;

    if (!isGhost) {
      const polesGroup = new THREE.Group();
      const corners = [
        [-r * 0.65, -r * 0.55],
        [r * 0.65, -r * 0.55],
        [-r * 0.65, r * 0.55],
        [r * 0.65, r * 0.55]
      ];
      for (let c = 0; c < corners.length; c++) {
        const pole = new THREE.Mesh(
          new THREE.CylinderGeometry(0.12, 0.12, h + 1.2, 6),
          mats.wood
        );
        pole.position.set(corners[c][0], (h + 1.2) * 0.5, corners[c][1]);
        polesGroup.add(pole);
      }
      mergeStaticGroupMeshesByMaterial(polesGroup, { castShadow: false, receiveShadow: false });
      scaffoldGroup.add(polesGroup);

      const barWidth = Math.max(4.5, r * 1.1);
      const barBg = new THREE.Mesh(
        new THREE.BoxGeometry(barWidth, 0.42, 0.25),
        new THREE.MeshBasicMaterial({ color: 0x0f172a })
      );
      barBg.position.set(0, h + 2.6, 0);
      scaffoldGroup.add(barBg);

      progressBarFill = new THREE.Mesh(
        new THREE.BoxGeometry(barWidth - 0.16, 0.28, 0.3),
        new THREE.MeshBasicMaterial({ color: 0x22c55e })
      );
      progressBarFill.position.set(0, h + 2.6, 0);
      scaffoldGroup.add(progressBarFill);
    }

    scaffoldGroup.visible = !isGhost && !bld.isCompleted;
    group.add(scaffoldGroup);

    const hpBarGroup = new THREE.Group();
    let hpBarFill = null;
    if (!isGhost) {
      const hpBarWidth = Math.max(4.8, r * 1.15);
      const hpBg = new THREE.Mesh(
        new THREE.BoxGeometry(hpBarWidth, 0.46, 0.26),
        new THREE.MeshBasicMaterial({ color: 0x0f172a })
      );
      hpBg.position.set(0, h + 4.8, 0);
      hpBarGroup.add(hpBg);

      hpBarFill = new THREE.Mesh(
        new THREE.BoxGeometry(hpBarWidth - 0.16, 0.32, 0.32),
        new THREE.MeshBasicMaterial({ color: 0x22c55e })
      );
      hpBarFill.position.set(0, h + 4.8, 0);
      hpBarGroup.add(hpBarFill);
    }
    hpBarGroup.visible = false;
    group.add(hpBarGroup);

    return {
      group,
      bodyGroup,
      partsRoot,
      partHolders,
      partsLevel,
      partMats: mats,
      partsEnabled: !options.skipParts && !isGhost,
      doorLeafL: doorLeaves?.doorLeafL || null,
      doorLeafR: doorLeaves?.doorLeafR || null,
      lastRenderedLevel: initLevel,
      levelUpAnimTimer: 0,
      scaffoldGroup,
      progressBarFill,
      hpBarGroup,
      hpBarFill,
      flashRingGroup,
      flashRingMat,
      flashTimer: 0,
      selectFlashTimer: 0,
      standardMats: mats.standardMats,
      type,
      skinId: options.skinId || options.skin || null,
      stretchLengthMeters,
      baseFootprintLength,
      ghostMat: mats.ghostMat || null
    };
  }

  createMineOutcropMesh(mine) {
    const resType = mine.resourceType;
    const isIron = resType === 'iron';
    const isGold = resType === 'coins';
    const group = new THREE.Group();
    group.name = `Mine_${resType}_${mine.id}`;

    const rockMat = new THREE.MeshStandardMaterial({
      color: isIron ? 0x334155 : isGold ? 0x57534e : 0x94a3b8,
      roughness: 0.78,
      metalness: isIron ? 0.45 : 0.15
    });
    const veinMat = new THREE.MeshStandardMaterial({
      color: isGold ? 0xfbbf24 : isIron ? 0x38bdf8 : 0xe2e8f0,
      roughness: 0.22,
      metalness: 0.85,
      emissive: isGold ? 0xb45309 : isIron ? 0x0284c7 : 0x475569,
      emissiveIntensity: 0.28
    });

    const baseMound = new THREE.Mesh(new THREE.DodecahedronGeometry(3.2, 1), rockMat);
    baseMound.scale.set(1.2, 0.75, 1.1);
    baseMound.position.y = 1.2;
    baseMound.castShadow = true;
    baseMound.receiveShadow = true;
    group.add(baseMound);

    for (let c = 0; c < 5; c++) {
      const angle = (c / 5) * Math.PI * 2;
      const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.95, 0), veinMat);
      crystal.scale.set(0.7, 1.6, 0.7);
      crystal.position.set(Math.cos(angle) * 1.6, 2.1, Math.sin(angle) * 1.6);
      crystal.rotation.set(Math.sin(angle) * 0.35, angle, Math.cos(angle) * 0.35);
      crystal.castShadow = false;
      group.add(crystal);
    }

    mergeStaticGroupMeshesByMaterial(group, { castShadow: true, receiveShadow: true });
    return group;
  }

  createRallyFlagMesh() {
    const group = new THREE.Group();
    group.name = 'BuildingRallyPointFlag';
    group.visible = false;

    const poleMat = new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      metalness: 0.7,
      roughness: 0.3
    });
    const flagMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide
    });

    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 4.2, 8), poleMat);
    pole.position.y = 2.1;
    group.add(pole);

    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 8), poleMat);
    finial.position.y = 4.3;
    group.add(finial);

    const pennant = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.95), flagMat);
    pennant.position.set(0.82, 3.65, 0);
    group.add(pennant);

    return group;
  }
}